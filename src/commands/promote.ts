import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { lerArtefatos, TIPOS, type Lido, type Tipo } from '../fluig/leitura.js';
import { indexarLocal, lerArquivoLocal } from '../promote/local.js';
import { planejar, type Plano } from '../promote/plano.js';
import { semControle } from '../saida-segura.js';
import { raizDoRepositorio } from './changed.js';

export const USO_PROMOTE = `  fluigctl promote --from <origem> --to <destino> [--only datasets,eventos,mecanismos,processos] [--root <pasta>] [--json]
      o que falta ou mudou no destino em relação à origem (homologação → produção) e o comando exato de push de cada item, com o
      arquivo local que seria enviado. Só lê os dois servidores e o repositório: NADA é enviado, e os comandos saem com --dry-run
      para você rodar no terminal, um por vez (produção pede a senha digitada). Avisa quando o arquivo local difere do que está na
      origem, porque aí você promoveria outra coisa que não o que foi testado. Padrão: datasets, eventos e mecanismos; com
      --only processos, os scripts de cada processo. Não compara formulários, diagramas nem widgets`;

export type LeitorDePromocao = (server: Server, senha: string, tipos: readonly Tipo[], progresso: (m: string) => void) => Promise<Lido>;
const ROTULO: Record<Tipo, string> = { datasets: 'datasets', eventos: 'eventos', mecanismos: 'mecanismos', processos: 'processos' };

function imprimir(plano: Plano, tipos: readonly Tipo[], de: string, para: string, producao: boolean): void {
  console.log(`promover ${de} → ${para} (só leitura: nada é enviado)`);
  for (const tipo of ['datasets', 'mecanismos', 'eventos', 'processos'] as const) {
    if (!tipos.includes(tipo)) continue;
    const itens = plano.itens.filter((i) => i.tipo === tipo), sem = plano.semArquivo.filter((i) => i.tipo === tipo), amb = plano.ambiguos.filter((i) => i.tipo === tipo);
    const resumo = [`${itens.filter((i) => i.acao === 'atualizar').length} a atualizar`, `${itens.filter((i) => i.acao === 'criar').length} a criar`, `${sem.length} sem arquivo local`, ...(amb.length ? [`${amb.length} ambíguo(s)`] : []), `${plano.iguais[tipo] ?? 0} iguais`].join(' · ');
    console.log(`\n${ROTULO[tipo].padEnd(11)} ${resumo}`);
    for (const i of itens) {
      console.log(`  ${i.acao.padEnd(9)} ${semControle(i.nome)}   ${semControle(i.arquivo)}`);
      for (const a of i.avisos) console.log(`      AVISO: ${semControle(a)}`);
    }
    for (const i of sem) console.log(`  sem arquivo local: ${semControle(i.nome)} (${i.acao}); baixe com ${i.dica}`);
    for (const i of amb) console.log(`  ambíguo: ${semControle(i.nome)} existe em mais de um lugar: ${i.caminhos.map((c) => semControle(c)).join(', ')}`);
  }
  if (plano.itens.length) {
    console.log(`\nRode no terminal, um por vez, conferindo o que o --dry-run mostra e tirando o --dry-run de cada um depois${producao ? ' (produção pede a senha digitada)' : ''}:`);
    for (const i of plano.itens) console.log(`  ${i.comando}`);
  } else console.log('\nNada a promover entre os arquivos que existem localmente.');
  if (plano.ilegiveis.length) console.log(`\nnão deu para ler: ${plano.ilegiveis.slice(0, 8).map((i) => `${i.tipo}:${semControle(i.nome)}`).join(', ')}${plano.ilegiveis.length > 8 ? ', ...' : ''} (não entram no plano)`);
  if (plano.soNoDestino.length) console.log(`\nsó em ${para} (não mexo): ${plano.soNoDestino.slice(0, 12).map((i) => semControle(i.nome)).join(', ')}${plano.soNoDestino.length > 12 ? `, ... (${plano.soNoDestino.length})` : ''}`);
  console.log('\nNão compara: formulários, diagramas (o desenho), widgets e layouts. Confira esses à parte.');
}

export async function comandoPromote(argv: string[], leitor: LeitorDePromocao = (s, p, t, pr) => lerArtefatos(s, p, t, pr)): Promise<void> {
  const { values } = parseArgs({ args: argv, allowPositionals: false, options: { from: { type: 'string' }, to: { type: 'string' }, only: { type: 'string' }, root: { type: 'string' }, json: { type: 'boolean', default: false } } });
  if (!values.from || !values.to) throw new ErroFluigctl(`informe --from <origem> e --to <destino>\n\n${USO_PROMOTE}`, 2);
  if (values.from === values.to) throw new ErroFluigctl('--from e --to são o mesmo servidor', 2);
  const tipos = values.only === undefined ? (['datasets', 'eventos', 'mecanismos'] as Tipo[]) : values.only.split(',').map((t) => t.trim());
  for (const t of tipos) if (!(TIPOS as readonly string[]).includes(t)) throw new ErroFluigctl(`tipo desconhecido em --only: "${t}". Use ${TIPOS.join(', ')}`, 2);
  const config = loadConfig();
  const origem = resolveServer(config, values.from), destino = resolveServer(config, values.to);
  const progresso = (m: string): void => { console.error(m); };
  const ler = async (servidor: Server, papel: string): Promise<Lido> => {
    try { return await leitor(servidor, resolvePassword(servidor), tipos as Tipo[], progresso); } catch (erro) {
      const causa = erro instanceof Error ? (erro.cause instanceof Error && erro.cause.message !== erro.message ? `${erro.message} (${erro.cause.message})` : erro.message) : String(erro);
      throw new ErroFluigctl(`não consegui ler o ${papel} ${serverUrl(servidor)}: ${causa}`, erro instanceof ErroFluigctl ? erro.codigo : 7);
    }
  };
  const lidoOrigem = await ler(origem, 'servidor de origem');
  const lidoDestino = await ler(destino, 'servidor de destino');
  let raiz = values.root ? resolve(values.root) : process.cwd();
  if (!values.root) { try { raiz = raizDoRepositorio(raiz); } catch { /* fora de um repositório git: a pasta atual */ } }
  const plano = planejar(lidoOrigem, lidoDestino, tipos as Tipo[], indexarLocal(raiz), lerArquivoLocal(raiz), { servidor: values.to, producao: !!destino.prod }, values.from);
  if (values.json) { console.log(JSON.stringify({ origem: values.from, destino: values.to, raiz, ...plano }, null, 2)); return; }
  imprimir(plano, tipos as Tipo[], values.from, values.to, !!destino.prod);
}
