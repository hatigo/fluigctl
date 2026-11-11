import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { compararLados, codigoDoProcesso, trechosDeDiferenca, type Lado, type ResultadoGrupo } from '../compare/compare.js';
import { ErroFluigctl } from '../errors.js';
import { lerArtefatos, TIPOS, type Tipo } from '../fluig/leitura.js';
import { semControle } from '../saida-segura.js';
import { lineDiff } from '../web/diff.js';

export { TIPOS, type Tipo };
export type Lados = Partial<Record<Tipo, Lado>>;
/** Lê do servidor o que o `compare` pediu; injetável nos testes. Só lê. */
export type Leitor = (server: Server, senha: string, tipos: readonly Tipo[], progresso: (mensagem: string) => void) => Promise<Lados>;

export const USO_COMPARE = `  fluigctl compare --from <servidor> --to <servidor> [--only datasets,eventos,mecanismos,processos] [--show [tipo:]nome] [--json]
      lê dos dois servidores (só lê, produção inclusive) e diz o que difere: dataset, evento global, mecanismo e,
      com --only processos, os scripts de cada processo. "só na origem" é o que falta no destino; "diferente" é
      o código que muda (fim de linha e espaço no fim não contam). --show mostra a diferença de um item, no
      estilo do git (- na origem, + no destino); o código mostrado pode ter dados sensíveis. Padrão: datasets,
      eventos e mecanismos`;

export const lerServidor: Leitor = async (server, senha, tipos, progresso) => {
  const lido = await lerArtefatos(server, senha, tipos, progresso);
  const saida: Lados = {};
  if (lido.datasets) saida.datasets = new Map([...lido.datasets].map(([nome, d]) => [nome, d]));
  if (lido.eventos) saida.eventos = new Map([...lido.eventos].map(([id, codigo]) => [id, { codigo }]));
  if (lido.mecanismos) saida.mecanismos = new Map([...lido.mecanismos].map(([id, m]) => [id, { codigo: m.codigo, descricao: m.descricao }]));
  if (lido.processos) saida.processos = new Map([...lido.processos].map(([id, eventos]) => [id, { codigo: eventos === undefined ? undefined : codigoDoProcesso(eventos) }]));
  return saida;
};

const ROTULOS: Array<[keyof ResultadoGrupo, string]> = [['diferentes', 'diferente'], ['soDescricao', 'só a descrição'], ['soNaOrigem', 'só na origem'], ['soNoDestino', 'só no destino'], ['ilegiveis', 'ilegível']];

function mostrarDiferenca(nome: string, tipo: Tipo, origem: Item0, destino: Item0, de: string, para: string): void {
  if (origem?.codigo === undefined || destino?.codigo === undefined) throw new ErroFluigctl(`${tipo}:${nome} não pôde ser lido em um dos servidores`, 7);
  const d = lineDiff(origem.codigo.replace(/\r\n?/g, '\n'), destino.codigo.replace(/\r\n?/g, '\n'));
  if (d.limited) throw new ErroFluigctl(`${tipo}:${nome} é grande demais para mostrar a diferença aqui; use pull nos dois servidores e compare os arquivos`, 7);
  console.log(`--- ${de} ${tipo}:${semControle(nome)}\n+++ ${para} ${tipo}:${semControle(nome)}`);
  const trechos = trechosDeDiferenca(d.rows);
  if (trechos.length === 0) console.log('(o código é igual; só a descrição difere)');
  trechos.forEach((t, i) => { if (i > 0) console.log('...'); for (const l of t) console.log(`${l.marca}${semControle(l.texto, true)}`); });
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
    for (const [campo, rotulo] of ROTULOS) for (const nome of r[campo]) console.log(`  ${rotulo.padEnd(15)} ${semControle(nome)}`);
  }
}
