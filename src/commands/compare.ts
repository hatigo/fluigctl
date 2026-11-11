import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { compararLados, codigoDoProcesso, trechosDeDiferenca, type Lado, type ResultadoGrupo } from '../compare/compare.js';
import { ErroFluigctl } from '../errors.js';
import { datasetClient, loadDataset } from '../fluig/dataset-service.js';
import { globalEventClient } from '../fluig/global-event-service.js';
import { mechanismClient } from '../fluig/mechanism-service.js';
import { login } from '../fluig/session.js';
import { workflowEngineClient } from '../fluig/workflow-service.js';
import { eventosDoProcesso } from '../push/process-events.js';
import { lineDiff } from '../web/diff.js';

export const TIPOS = ['datasets', 'eventos', 'mecanismos', 'processos'] as const;
export type Tipo = (typeof TIPOS)[number];
export type Lados = Partial<Record<Tipo, Lado>>;
/** Lê do servidor o que o `compare` pediu; injetável nos testes. Só lê. */
export type Leitor = (server: Server, senha: string, tipos: readonly Tipo[], progresso: (mensagem: string) => void) => Promise<Lados>;

export const USO_COMPARE = `  fluigctl compare --from <servidor> --to <servidor> [--only datasets,eventos,mecanismos,processos] [--show [tipo:]nome] [--json]
      lê dos dois servidores (só lê, produção inclusive) e diz o que difere: dataset, evento global, mecanismo e,
      com --only processos, os scripts de cada processo. "só na origem" é o que falta no destino; "diferente" é
      o código que muda (fim de linha e espaço no fim não contam). --show mostra a diferença de um item, no
      estilo do git (- na origem, + no destino); o código mostrado pode ter dados sensíveis. Padrão: datasets,
      eventos e mecanismos`;

async function emLotes<T>(itens: readonly T[], simultaneos: number, trabalho: (item: T) => Promise<void>): Promise<void> {
  let proximo = 0;
  await Promise.all(Array.from({ length: Math.min(simultaneos, itens.length) }, async () => {
    while (proximo < itens.length) await trabalho(itens[proximo++]!);
  }));
}

export const lerServidor: Leitor = async (server, senha, tipos, progresso) => {
  const url = serverUrl(server);
  const saida: Lados = {};
  let falhas = 0;
  /** O item vira "ilegível" na tabela, e o motivo das primeiras falhas vai para o erro padrão. */
  const falha = (o: string, erro: unknown): void => {
    if (++falhas <= 5) progresso(`${url}: não consegui ler ${o}: ${erro instanceof Error ? erro.message : String(erro)}`);
  };
  if (tipos.includes('datasets')) {
    const cookie = await login(url, server.username, senha);
    const nomes = await (await datasetClient(url, server.companyId, server.username, senha)).listCustom();
    const lado: Lado = new Map();
    let feitos = 0;
    // Quatro por vez: o servidor atende poucas requisições ao mesmo tempo.
    await emLotes(nomes, 4, async (nome) => {
      try {
        const d = await loadDataset(url, cookie, nome);
        lado.set(nome, { codigo: d.impl, ...(d.description === undefined ? {} : { descricao: d.description }) });
      } catch (erro) { lado.set(nome, { codigo: undefined }); falha(`dataset ${nome}`, erro); }
      if (++feitos % 25 === 0) progresso(`${url}: ${feitos}/${nomes.length} datasets`);
    });
    saida.datasets = lado;
  }
  if (tipos.includes('eventos')) {
    saida.eventos = new Map((await (await globalEventClient(url, server.companyId, server.username, senha)).listar()).map((e) => [e.eventId, { codigo: e.codigo }]));
  }
  if (tipos.includes('mecanismos')) {
    saida.mecanismos = new Map((await (await mechanismClient(url, server.companyId, server.username, senha)).listar()).map((m) => [m.mecanismoId, { codigo: m.codigo, descricao: m.descricao }]));
  }
  if (tipos.includes('processos')) {
    const motor = await workflowEngineClient(url, server.companyId, server.username, senha, server.userCode);
    const ids = await motor.listProcessIds();
    const lado: Lado = new Map();
    let feitos = 0;
    // Um por vez: duas exportações ao mesmo tempo falham ou se misturam (medido no homolog da Cetenco: 10 de 16 processos
    // ilegíveis e um diferente do próprio servidor, contra 16 de 16 estáveis em fila).
    await emLotes(ids, 1, async (id) => {
      try { lado.set(id, { codigo: codigoDoProcesso(eventosDoProcesso((await motor.exportProcess(id)).toString('latin1'))) }); } catch (erro) { lado.set(id, { codigo: undefined }); falha(`processo ${id}`, erro); }
      if (++feitos % 10 === 0) progresso(`${url}: ${feitos}/${ids.length} processos`);
    });
    saida.processos = lado;
  }
  return saida;
};

const ROTULOS: Array<[keyof ResultadoGrupo, string]> = [['diferentes', 'diferente'], ['soDescricao', 'só a descrição'], ['soNaOrigem', 'só na origem'], ['soNoDestino', 'só no destino'], ['ilegiveis', 'ilegível']];

function mostrarDiferenca(nome: string, tipo: Tipo, origem: Item0, destino: Item0, de: string, para: string): void {
  if (origem?.codigo === undefined || destino?.codigo === undefined) throw new ErroFluigctl(`${tipo}:${nome} não pôde ser lido em um dos servidores`, 7);
  const d = lineDiff(origem.codigo.replace(/\r\n?/g, '\n'), destino.codigo.replace(/\r\n?/g, '\n'));
  if (d.limited) throw new ErroFluigctl(`${tipo}:${nome} é grande demais para mostrar a diferença aqui; use pull nos dois servidores e compare os arquivos`, 7);
  console.log(`--- ${de} ${tipo}:${nome}\n+++ ${para} ${tipo}:${nome}`);
  const trechos = trechosDeDiferenca(d.rows);
  if (trechos.length === 0) console.log('(o código é igual; só a descrição difere)');
  trechos.forEach((t, i) => { if (i > 0) console.log('...'); for (const l of t) console.log(`${l.marca}${l.texto}`); });
}
type Item0 = { codigo: string | undefined } | undefined;

export async function comandoCompare(argv: string[], leitor: Leitor = lerServidor): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: { from: { type: 'string' }, to: { type: 'string' }, only: { type: 'string' }, show: { type: 'string' }, json: { type: 'boolean', default: false } },
  });
  if (!values.from || !values.to) throw new ErroFluigctl('informe --from <servidor> e --to <servidor>', 2);
  if (values.from === values.to) throw new ErroFluigctl('--from e --to são o mesmo servidor', 2);
  const tipos = values.only === undefined ? (['datasets', 'eventos', 'mecanismos'] as Tipo[]) : values.only.split(',').map((t) => t.trim());
  for (const t of tipos) if (!(TIPOS as readonly string[]).includes(t)) throw new ErroFluigctl(`tipo desconhecido em --only: "${t}". Use ${TIPOS.join(', ')}`, 2);
  const config = loadConfig();
  const origem = resolveServer(config, values.from), destino = resolveServer(config, values.to);
  const progresso = (m: string): void => { console.error(m); };

  const ler = async (servidor: Server, papel: string): Promise<Lados> => {
    try { return await leitor(servidor, resolvePassword(servidor), tipos as Tipo[], progresso); } catch (erro) {
      const causa = erro instanceof Error ? (erro.cause instanceof Error && erro.cause.message !== erro.message ? `${erro.message} (${erro.cause.message})` : erro.message) : String(erro);
      throw new ErroFluigctl(`não consegui ler o ${papel} ${serverUrl(servidor)}: ${causa}`, erro instanceof ErroFluigctl ? erro.codigo : 7);
    }
  };
  const a = await ler(origem, 'servidor de origem');
  const b = await ler(destino, 'servidor de destino');
  const resultado = Object.fromEntries((tipos as Tipo[]).map((t) => [t, compararLados(a[t] ?? new Map(), b[t] ?? new Map())])) as Record<Tipo, ResultadoGrupo>;

  if (values.show !== undefined) {
    const [prefixo, ...resto] = values.show.includes(':') ? values.show.split(':') : [undefined, values.show];
    const nome = resto.join(':');
    const candidatos = (tipos as Tipo[]).filter((t) => (prefixo === undefined || prefixo === t) && (a[t]?.has(nome) || b[t]?.has(nome)));
    if (candidatos.length === 0) throw new ErroFluigctl(`"${values.show}" não existe em nenhum dos dois servidores, nos tipos ${tipos.join(', ')}`, 6);
    if (candidatos.length > 1) throw new ErroFluigctl(`"${nome}" existe em mais de um tipo (${candidatos.join(', ')}): use tipo:nome`, 6);
    const tipo = candidatos[0]!;
    if (!a[tipo]?.has(nome) || !b[tipo]?.has(nome)) throw new ErroFluigctl(`${tipo}:${nome} existe só em ${a[tipo]?.has(nome) ? values.from : values.to}`, 6);
    mostrarDiferenca(nome, tipo, a[tipo]?.get(nome), b[tipo]?.get(nome), values.from, values.to);
    return;
  }

  if (values.json) { console.log(JSON.stringify({ origem: values.from, destino: values.to, ...resultado }, null, 2)); return; }
  console.log(`origem ${values.from} (${serverUrl(origem)}) → destino ${values.to} (${serverUrl(destino)})`);
  for (const t of tipos as Tipo[]) {
    const r = resultado[t];
    const partes = [`${r.iguais.length} iguais`, ...ROTULOS.filter(([c]) => r[c].length > 0).map(([c, rotulo]) => `${r[c].length} ${rotulo}${c === 'diferentes' && r[c].length > 1 ? 's' : ''}`)];
    console.log(`\n${t.padEnd(11)} ${partes.join(' · ')}`);
    for (const [campo, rotulo] of ROTULOS) for (const nome of r[campo]) console.log(`  ${rotulo.padEnd(15)} ${nome}`);
  }
}
