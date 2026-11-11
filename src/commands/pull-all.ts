import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { lerArtefatos, TIPOS, type Lido, type Tipo } from '../fluig/leitura.js';
import { lintarArquivo } from '../lint/lint.js';
import { semControle } from '../saida-segura.js';
import { raizDoRepositorio } from './changed.js';

export const USO_PULL_ALL = `  fluigctl pull all --server <nome> --into <pasta> [--only datasets,eventos,mecanismos,processos] [--dry-run] [--allow-git]
      backup de tudo o que é código customizado do servidor: datasets, eventos globais, mecanismos de atribuição e os
      scripts de cada processo, no layout do projeto (datasets/, events/, mechanisms/, workflow/scripts/) mais um
      manifesto.json (o que veio, o hash de cada arquivo, a descrição dos datasets e o que não deu para ler). Só lê o
      servidor, produção inclusive. A pasta tem que ser nova ou vazia e fora de um repositório git (--allow-git libera),
      porque o código pode ter senha escrita: os arquivos saem com permissão 600. Não baixa diagramas, formulários nem widgets`;

export interface ArquivoDoBackup { caminho: string; conteudo: string }
export interface Manifesto {
  versao: 1;
  criadoEm: string;
  servidor: string;
  tipos: Tipo[];
  datasets: Array<{ nome: string; arquivo: string; sha256: string; descricao?: string }>;
  eventos: Array<{ id: string; arquivo: string; sha256: string }>;
  mecanismos: Array<{ id: string; arquivo: string; sha256: string; nome: string; descricao: string }>;
  processos: Array<{ id: string; eventos: Array<{ evento: string; arquivo: string; sha256: string }> }>;
  ilegiveis: Array<{ tipo: Tipo; nome: string }>;
}
export interface PlanoDeBackup { arquivos: ArquivoDoBackup[]; manifesto: Manifesto }

const sha256 = (texto: string): string => createHash('sha256').update(texto, 'utf8').digest('hex');

/** Um nome do servidor como nome de arquivo: nada de `/`, `..` ou caracteres de controle; o nome original fica no manifesto. */
function nomeDeArquivo(nome: string, usados: Set<string>): string {
  let base = nome.replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^\.+/, '_');
  if (base === '') base = '_';
  let candidato = base, n = 2;
  while (usados.has(candidato.toLowerCase())) candidato = `${base}~${n++}`;
  usados.add(candidato.toLowerCase());
  return candidato;
}

/** O que gravar, sem gravar: um arquivo por dataset, evento, mecanismo e script de processo, e o manifesto. */
export function planejarBackup(lido: Lido, tipos: readonly Tipo[], servidor: string, criadoEm: string): PlanoDeBackup {
  const arquivos: ArquivoDoBackup[] = [];
  const manifesto: Manifesto = { versao: 1, criadoEm, servidor, tipos: [...tipos], datasets: [], eventos: [], mecanismos: [], processos: [], ilegiveis: [] };
  const guardar = (caminho: string, conteudo: string): { arquivo: string; sha256: string } => { arquivos.push({ caminho, conteudo }); return { arquivo: caminho, sha256: sha256(conteudo) }; };

  const nomesDs = new Set<string>();
  for (const [nome, d] of [...(lido.datasets ?? [])].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (d.codigo === undefined) { manifesto.ilegiveis.push({ tipo: 'datasets', nome }); continue; }
    manifesto.datasets.push({ nome, ...guardar(`datasets/${nomeDeArquivo(nome, nomesDs)}.js`, d.codigo), ...(d.descricao === undefined ? {} : { descricao: d.descricao }) });
  }
  const nomesEv = new Set<string>();
  for (const [id, codigo] of [...(lido.eventos ?? [])].sort((a, b) => (a[0] < b[0] ? -1 : 1))) manifesto.eventos.push({ id, ...guardar(`events/${nomeDeArquivo(id, nomesEv)}.js`, codigo) });
  const nomesMec = new Set<string>();
  for (const [id, m] of [...(lido.mecanismos ?? [])].sort((a, b) => (a[0] < b[0] ? -1 : 1))) manifesto.mecanismos.push({ id, ...guardar(`mechanisms/${nomeDeArquivo(id, nomesMec)}.js`, m.codigo), nome: m.nome, descricao: m.descricao });
  const nomesProc = new Set<string>();
  for (const [id, eventos] of [...(lido.processos ?? [])].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (eventos === undefined) { manifesto.ilegiveis.push({ tipo: 'processos', nome: id }); continue; }
    const prefixo = nomeDeArquivo(id, nomesProc);
    const usados = new Set<string>();
    manifesto.processos.push({ id, eventos: [...eventos].sort((a, b) => (a.eventId < b.eventId ? -1 : 1)).map((e) => ({ evento: e.eventId, ...guardar(`workflow/scripts/${prefixo}.${nomeDeArquivo(e.eventId, usados)}.js`, e.codigo) })) });
  }
  arquivos.push({ caminho: 'manifesto.json', conteudo: `${JSON.stringify(manifesto, null, 2)}\n` });
  return { arquivos, manifesto };
}

/** Os arquivos do backup que parecem ter senha escrita: só caminho, linha e o nome da variável, nunca o valor. */
export function achadosDeCredencial(arquivos: readonly ArquivoDoBackup[]): Array<{ arquivo: string; linha: number; mensagem: string }> {
  return arquivos.flatMap((a) => lintarArquivo(a.caminho, a.conteudo).filter((x) => x.regra === 'credencial-no-codigo').map((x) => ({ arquivo: a.caminho, linha: x.linha, mensagem: x.mensagem.replace(/ recebe um texto fixo.*$/, '') })));
}

/** A pasta é nova ou vazia, e (sem --allow-git) fora de um repositório: o código do servidor pode ter senha escrita. */
export function conferirPasta(pasta: string, permitirGit: boolean): void {
  if (existsSync(pasta)) {
    if (!statSync(pasta).isDirectory()) throw new ErroFluigctl(`${pasta} existe e não é uma pasta`, 2);
    if (readdirSync(pasta).length > 0) throw new ErroFluigctl(`${pasta} não está vazia: o backup não se mistura com o que já existe. Use uma pasta nova (por exemplo com a data)`, 2);
  }
  if (permitirGit) return;
  let existente = pasta;
  while (!existsSync(existente)) existente = dirname(existente);
  let raiz: string | undefined;
  try { raiz = raizDoRepositorio(existente); } catch { raiz = undefined; }
  if (raiz !== undefined) throw new ErroFluigctl(`${pasta} está dentro do repositório git ${raiz}. O código do servidor pode ter senha escrita e um commit a publicaria: escolha uma pasta fora do repositório, ou use --allow-git sabendo disso`, 2);
}

export function gravarBackup(pasta: string, plano: PlanoDeBackup): void {
  for (const a of plano.arquivos) {
    const destino = join(pasta, a.caminho);
    mkdirSync(dirname(destino), { recursive: true, mode: 0o700 });
    writeFileSync(destino, a.conteudo, { encoding: 'utf8', mode: 0o600 });
  }
}

export type LeitorDeBackup = typeof lerArtefatos;

export async function comandoPullAll(argv: string[], leitor: LeitorDeBackup = lerArtefatos): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { server: { type: 'string', short: 's' }, into: { type: 'string' }, only: { type: 'string' }, 'dry-run': { type: 'boolean', default: false }, 'allow-git': { type: 'boolean', default: false } } });
  if (positionals.length > 0 || !values.server || !values.into) throw new ErroFluigctl(`uso: fluigctl pull all --server <nome> --into <pasta> [--only ...] [--dry-run] [--allow-git]\n\n${USO_PULL_ALL}`, 2);
  const tipos = values.only === undefined ? [...TIPOS] : values.only.split(',').map((t) => t.trim());
  for (const t of tipos) if (!(TIPOS as readonly string[]).includes(t)) throw new ErroFluigctl(`tipo desconhecido em --only: "${t}". Use ${TIPOS.join(', ')}`, 2);
  const pasta = resolve(values.into);
  conferirPasta(pasta, values['allow-git']);
  const server = resolveServer(loadConfig(), values.server);
  const url = serverUrl(server);
  const progresso = (m: string): void => { console.error(m); };
  const lido = await leitor(server, resolvePassword(server), tipos as Tipo[], progresso, { soListar: values['dry-run'] });

  if (values['dry-run']) {
    const n = (m: Map<string, unknown> | undefined): number => m?.size ?? 0;
    console.log(`[dry-run] ${url} → ${pasta}: baixaria ${n(lido.datasets)} dataset(s), ${n(lido.eventos)} evento(s) global(is), ${n(lido.mecanismos)} mecanismo(s) e os scripts de ${n(lido.processos)} processo(s). Nada foi gravado.`);
    return;
  }
  const plano = planejarBackup(lido, tipos as Tipo[], url, new Date().toISOString());
  gravarBackup(pasta, plano);
  const m = plano.manifesto;
  const scripts = m.processos.reduce((soma, p) => soma + p.eventos.length, 0);
  console.log(`backup de ${url} em ${pasta}: ${m.datasets.length} dataset(s), ${m.eventos.length} evento(s) global(is), ${m.mecanismos.length} mecanismo(s), ${m.processos.length} processo(s) com ${scripts} script(s)`);
  if (m.ilegiveis.length > 0) console.log(`não deu para ler ${m.ilegiveis.length} item(ns), listados no manifesto: ${m.ilegiveis.slice(0, 8).map((i) => `${i.tipo}:${semControle(i.nome)}`).join(', ')}${m.ilegiveis.length > 8 ? ', ...' : ''}`);
  console.log(`manifesto: ${join(pasta, 'manifesto.json')}`);
  const credenciais = achadosDeCredencial(plano.arquivos);
  if (credenciais.length > 0) {
    console.log(`\naviso: ${credenciais.length} possível(is) credencial(is) escrita(s) no código (só o nome da variável, nunca o valor): ${credenciais.slice(0, 8).map((c) => `${c.arquivo}:${c.linha} (${c.mensagem})`).join(', ')}${credenciais.length > 8 ? ', ...' : ''}.`);
    console.log('A pasta tem permissão 700 e os arquivos 600. Não a coloque no git nem a compartilhe sem tirar isso.');
  }
}
