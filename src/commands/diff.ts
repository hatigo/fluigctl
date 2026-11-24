import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { trechosDeDiferenca, type LinhaDeDiferenca } from '../compare/compare.js';
import { ErroFluigctl } from '../errors.js';
import { cardIndexClient, type CardIndexClient } from '../fluig/cardindex-service.js';
import { datasetClient, loadDataset } from '../fluig/dataset-service.js';
import { versaoAtiva } from '../fluig/document-service.js';
import { globalEventClient } from '../fluig/global-event-service.js';
import { mechanismClient } from '../fluig/mechanism-service.js';
import { login } from '../fluig/session.js';
import { workflowEngineClient } from '../fluig/workflow-service.js';
import { alvoDoArquivo, arquivosSob, PASTAS_DE_CODIGO, type AlvoLocal } from '../push/alvo-local.js';
import { eventosDoProcesso, normalizar } from '../push/process-events.js';
import { semControle } from '../saida-segura.js';
import { lineDiff } from '../web/diff.js';
import { raizDoRepositorio } from './changed.js';
import { pullForm } from './pull.js';

export const USO_DIFF = `  fluigctl diff [arquivo|pasta...] --server <nome> [--patch] [--json]
      compara o local com o publicado no servidor (só lê, produção inclusive): datasets, eventos globais,
      mecanismos, formulários (anexos e eventos) e scripts de processo. Sem caminho, varre datasets/, events/,
      mechanisms/, forms/ e workflow/scripts/; a pasta inteira de um tipo (ou a raiz) também lista o que só existe
      no servidor (menos processos). Fim de linha e espaço no fim não contam. --patch mostra a diferença de cada
      arquivo no estilo do git (- no servidor, + no local); o código mostrado pode ter dados sensíveis`;

export type StatusDiff = 'igual' | 'diferente' | 'so-local' | 'so-servidor' | 'erro';

export interface ItemDiff {
  tipo: AlvoLocal['tipo'];
  /** O artefato: dataset, evento, mecanismo, pasta do formulário ou id do processo. */
  nome: string;
  /** O arquivo, relativo à raiz (para o que só existe no servidor, onde o pull o gravaria). */
  arquivo: string;
  status: StatusDiff;
  motivo?: string;
}

/** O que o `diff` lê do servidor; injetável nos testes. Só lê. */
export interface FontesDoServidor {
  datasets(): Promise<string[]>;
  /** O código do dataset customizado; `undefined` quando não existe. */
  dataset(nome: string): Promise<string | undefined>;
  eventos(): Promise<Map<string, string>>;
  mecanismos(): Promise<Map<string, string>>;
  processos(): Promise<string[]>;
  /** A definição publicada, em latin1 (como o export devolve). */
  exportar(processId: string): Promise<string>;
  formularios(): Promise<CardIndexClient>;
  versao(documentId: number): Promise<number>;
}

const umaVez = <T>(f: () => Promise<T>): (() => Promise<T>) => { let p: Promise<T> | undefined; return () => (p ??= f()); };

export function fontesDoServidor(server: Server, senha: string): FontesDoServidor {
  const url = serverUrl(server);
  const cookie = umaVez(() => login(url, server.username, senha));
  const motor = umaVez(() => workflowEngineClient(url, server.companyId, server.username, senha, server.userCode));
  return {
    datasets: umaVez(async () => (await datasetClient(url, server.companyId, server.username, senha)).listCustom()),
    dataset: async (nome) => (await loadDataset(url, await cookie(), nome)).impl,
    eventos: umaVez(async () => new Map((await (await globalEventClient(url, server.companyId, server.username, senha)).listar()).map((e) => [e.eventId, e.codigo]))),
    mecanismos: umaVez(async () => new Map((await (await mechanismClient(url, server.companyId, server.username, senha)).listar()).map((m) => [m.mecanismoId, m.codigo]))),
    processos: umaVez(async () => (await motor()).listProcessIds()),
    exportar: async (id) => (await (await motor()).exportProcess(id)).toString('latin1'),
    // O catálogo de formulários é lido uma vez: o pull form o lê a cada formulário, e são centenas numa varredura.
    formularios: umaVez(async () => { const c = await cardIndexClient(url, server.companyId, server.username, senha, server.userCode); return { ...c, listForms: umaVez(() => c.listForms()) }; }),
    versao: async (documentId) => versaoAtiva(url, await cookie(), documentId),
  };
}

export interface ResultadoDiff {
  itens: ItemDiff[];
  /** Conteúdo dos dois lados de cada item `diferente`, para o `--patch` (chave: o arquivo). */
  conteudos: Map<string, { servidor: string | Buffer; local: Buffer }>;
}

const posix = (p: string): string => p.split(sep).join('/');
/** `n` por vez, com o resultado na ordem da entrada; `aoTerminar` conta o progresso. */
async function emParalelo<T, R>(itens: readonly T[], n: number, f: (item: T) => Promise<R>, aoTerminar: (feitos: number) => void = () => {}): Promise<R[]> {
  const saida: R[] = [];
  let proximo = 0, feitos = 0;
  await Promise.all(Array.from({ length: Math.min(n, itens.length) }, async () => {
    while (proximo < itens.length) { const i = proximo++; saida[i] = await f(itens[i]!); aoTerminar(++feitos); }
  }));
  return saida;
}
const msg = (erro: unknown): string => (erro instanceof Error ? erro.message : String(erro)).replace(/\s*\n\s*/g, ' ');
const ordem = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const binario = (b: Buffer): boolean => b.includes(0);
/** O texto de um anexo: UTF-8 quando é válido, senão latin1 (o Studio grava formulário nos dois). */
const comoTexto = (b: Buffer): string => { const u = b.toString('utf8'); return u.includes('�') ? b.toString('latin1') : u; };
const iguaisComoTexto = (local: Buffer, servidor: string | Buffer): boolean =>
  typeof servidor === 'string'
    ? normalizar(local.toString('utf8')) === normalizar(servidor)
    : !binario(local) && !binario(servidor) && normalizar(comoTexto(local)) === normalizar(comoTexto(servidor));

/**
 * Compara o que está no disco com o que está publicado. Os caminhos podem ser arquivos ou pastas (varridas inteiras); a
 * raiz, ou a pasta de convenção inteira de um tipo, também lista o que só existe no servidor. Cada artefato que não dá
 * para ler vira `erro` com o motivo, sem parar a varredura.
 */
export async function compararComServidor(raiz: string, caminhos: readonly string[], fontes: FontesDoServidor, server: Server, senha: string, progresso: (mensagem: string) => void = () => {}): Promise<ResultadoDiff> {
  const contar = (total: number, rotulo: string, cada: number) => (feitos: number): void => { if (feitos % cada === 0 && feitos < total) progresso(`${feitos}/${total} ${rotulo}`); };
  const abs = caminhos.length ? caminhos.map((c) => resolve(c)) : [raiz];
  for (const c of abs) if (!existsSync(c)) throw new ErroFluigctl(`${c} não existe`, 3);
  const rel = (a: string): string => posix(relative(raiz, a));
  for (const c of abs) if (rel(c).startsWith('..')) throw new ErroFluigctl(`${c} está fora do projeto ${raiz}`, 2);

  // A varredura de uma convenção inteira: o caminho é a pasta do tipo ou está acima dela.
  const inteira = (pasta: string): boolean => abs.some((c) => { const p = join(raiz, pasta); return p === c || p.startsWith(c + sep); });
  const varre = { dataset: inteira('datasets'), event: inteira('events'), mechanism: inteira('mechanisms'), form: inteira('forms') };

  const arquivos = [...new Set(abs.flatMap((c) => (statSync(c).isDirectory() ? arquivosSob(c) : [c])))].map(rel);
  const datasets: Array<{ nome: string; arquivo: string }> = [];
  const eventos: Array<{ nome: string; arquivo: string }> = [];
  const mecanismos: Array<{ nome: string; arquivo: string }> = [];
  const forms = new Set<string>();
  const processos = new Map<string, { processId: string; scripts: Map<string, string> }>();
  for (const arquivo of arquivos) {
    const alvo = alvoDoArquivo(raiz, arquivo);
    if (!alvo) continue;
    if (alvo.tipo === 'dataset') datasets.push(alvo);
    else if (alvo.tipo === 'event') eventos.push(alvo);
    else if (alvo.tipo === 'mechanism') mecanismos.push(alvo);
    else if (alvo.tipo === 'form') forms.add(alvo.pasta);
    else {
      const p = processos.get(alvo.prefixo) ?? { processId: alvo.nome, scripts: new Map<string, string>() };
      p.scripts.set(arquivo.split('/').pop()!.slice(alvo.prefixo.length + 1, -3), arquivo);
      processos.set(alvo.prefixo, p);
    }
  }

  const itens: ItemDiff[] = [];
  const conteudos: ResultadoDiff['conteudos'] = new Map();
  const comparar = (tipo: AlvoLocal['tipo'], nome: string, arquivo: string, servidor: string | Buffer): void => {
    const local = readFileSync(join(raiz, arquivo));
    if (iguaisComoTexto(local, servidor) || (Buffer.isBuffer(servidor) && local.equals(servidor))) itens.push({ tipo, nome, arquivo, status: 'igual' });
    else { itens.push({ tipo, nome, arquivo, status: 'diferente' }); conteudos.set(arquivo, { servidor, local }); }
  };
  const erro = (tipo: AlvoLocal['tipo'], nome: string, arquivo: string, e: unknown): void => { itens.push({ tipo, nome, arquivo, status: 'erro', motivo: msg(e) }); };

  // Datasets: um a um (o código só vem pelo REST de cada um); a lista do servidor, só quando a pasta inteira foi pedida.
  if (datasets.length || varre.dataset) {
    let nomes: Set<string> | undefined;
    try { if (varre.dataset) nomes = new Set(await fontes.datasets()); } catch (e) { erro('dataset', '*', 'datasets/', e); }
    // O id de dataset no servidor não diferencia maiúsculas (o loadDataset de dsTESTE devolve o dsteste, medido no homolog do
    // AM), mas o push sim: ele recusa o arquivo cujo nome só difere na capitalização. Compara com o do servidor e avisa.
    const doServidor = new Map([...(nomes ?? [])].map((n) => [n.toLowerCase(), n]));
    const nomeNoServidor = (nome: string): string | undefined => (nomes ? (nomes.has(nome) ? nome : doServidor.get(nome.toLowerCase())) : nome);
    // Quatro por vez, como o compare: o servidor atende poucas requisições ao mesmo tempo. As linhas saem na ordem dos arquivos.
    const lidos = await emParalelo(datasets, 4, async (d): Promise<{ codigo?: string; falha?: unknown }> => {
      const n = nomeNoServidor(d.nome);
      try { return n === undefined ? {} : await fontes.dataset(n).then((codigo) => (codigo === undefined ? {} : { codigo })); } catch (falha) { return { falha }; }
    }, contar(datasets.length, 'datasets', 50));
    const vistos = new Set<string>();
    datasets.forEach((d, i) => {
      const l = lidos[i]!, n = nomeNoServidor(d.nome);
      if (n !== undefined) vistos.add(n);
      const caixa = n !== undefined && n !== d.nome ? { motivo: `no servidor é "${n}": só a capitalização difere, e o push recusa; renomeie o arquivo` } : {};
      if ('falha' in l) erro('dataset', d.nome, d.arquivo, l.falha);
      else if (l.codigo === undefined) itens.push({ ...d, tipo: 'dataset', status: 'so-local', motivo: 'não existe no servidor (ou não é customizado)' });
      else { comparar('dataset', d.nome, d.arquivo, l.codigo); Object.assign(itens.at(-1)!, caixa); }
    });
    for (const n of [...(nomes ?? [])].filter((n) => !vistos.has(n)).sort(ordem)) itens.push({ tipo: 'dataset', nome: n, arquivo: `datasets/${n}.js`, status: 'so-servidor' });
  }

  // Eventos globais e mecanismos: uma lista com o código de todos.
  for (const [tipo, locais, ler, pasta] of [['event', eventos, fontes.eventos, 'events'], ['mechanism', mecanismos, fontes.mecanismos, 'mechanisms']] as const) {
    if (!locais.length && !varre[tipo]) continue;
    let noServidor: Map<string, string>;
    try { noServidor = await ler(); } catch (e) { for (const l of locais) erro(tipo, l.nome, l.arquivo, e); if (!locais.length) erro(tipo, '*', `${pasta}/`, e); continue; }
    for (const l of locais) {
      const codigo = noServidor.get(l.nome);
      if (codigo === undefined) itens.push({ tipo, nome: l.nome, arquivo: l.arquivo, status: 'so-local', motivo: 'não existe no servidor' });
      else comparar(tipo, l.nome, l.arquivo, codigo);
    }
    if (varre[tipo]) {
      const nomes = new Set(locais.map((l) => l.nome));
      for (const n of [...noServidor.keys()].filter((n) => !nomes.has(n)).sort(ordem)) itens.push({ tipo, nome: n, arquivo: `${pasta}/${n}.js`, status: 'so-servidor' });
    }
  }

  // Scripts de processo: um export por vez (dois ao mesmo tempo falham ou se misturam), comparados evento a evento.
  let processosLidos = 0;
  for (const [prefixo, p] of [...processos].sort(([a], [b]) => ordem(a, b))) {
    if (++processosLidos % 10 === 0 && processosLidos < processos.size) progresso(`${processosLidos}/${processos.size} processos`);
    try {
      if (!(await fontes.processos()).includes(p.processId)) {
        for (const arquivo of p.scripts.values()) itens.push({ tipo: 'process', nome: p.processId, arquivo, status: 'so-local', motivo: 'o processo não existe no servidor' });
        continue;
      }
      const noServidor = new Map(eventosDoProcesso(await fontes.exportar(p.processId)).map((e) => [e.eventId, e.codigo]));
      for (const [evento, arquivo] of [...p.scripts].sort(([a], [b]) => ordem(a, b))) {
        const codigo = noServidor.get(evento);
        if (codigo === undefined) itens.push({ tipo: 'process', nome: p.processId, arquivo, status: 'so-local', motivo: 'o processo publicado não tem este evento (evento novo vai pelo push diagram)' });
        else comparar('process', p.processId, arquivo, codigo);
      }
      // Só no servidor é o evento sem arquivo no disco; o que tem arquivo, mas ficou fora dos caminhos pedidos, não entra.
      for (const evento of [...noServidor.keys()].filter((e) => !p.scripts.has(e)).sort(ordem)) {
        const arquivo = `workflow/scripts/${prefixo}.${evento}.js`;
        if (!existsSync(join(raiz, arquivo))) itens.push({ tipo: 'process', nome: p.processId, arquivo, status: 'so-servidor' });
      }
    } catch (e) { for (const arquivo of p.scripts.values()) erro('process', p.processId, arquivo, e); }
  }

  // Formulários: a pasta inteira é a unidade, resolvida e comparada como o pull form faria (anexos pelo nome, eventos em events/).
  // Quatro por vez: cada formulário é o catálogo (lido uma vez) e uma leitura por anexo.
  const resolvidos = new Set<number>();
  const pastas = [...forms].sort(ordem);
  if (pastas.length > 10) progresso(`lendo ${pastas.length} formulários (uma leitura por anexo)`);
  type FormLido = { doServidor: Map<string, string | Buffer>; r: Awaited<ReturnType<typeof pullForm>> } | { falha: unknown };
  const lidosForms = await emParalelo(pastas, 4, async (pasta): Promise<FormLido> => {
    const doServidor = new Map<string, string | Buffer>();
    try { return { doServidor, r: await pullForm({ server, senha, pasta: join(raiz, pasta), dryRun: true, doServidor, cliente: await fontes.formularios(), versao: fontes.versao }) }; } catch (falha) { return { falha }; }
  }, contar(pastas.length, 'formulários', 25));
  pastas.forEach((pasta, i) => {
    const nome = pasta.split('/').pop()!;
    const l = lidosForms[i]!;
    if (!('r' in l)) {
      const e = l.falha;
      if (e instanceof ErroFluigctl && e.codigo === 3) itens.push({ tipo: 'form', nome, arquivo: `${pasta}/`, status: 'so-local', motivo: msg(e) });
      else erro('form', nome, `${pasta}/`, e);
      return;
    }
    const { r, doServidor } = l;
    resolvidos.add(r.documentId);
    const daRaiz = (c: string): string => rel(resolve(c));
    for (const c of r.iguais) itens.push({ tipo: 'form', nome, arquivo: daRaiz(c), status: 'igual' });
    for (const c of r.diferentes) comparar('form', nome, daRaiz(c), doServidor.get(c)!);
    for (const c of r.novos) itens.push({ tipo: 'form', nome, arquivo: daRaiz(c), status: 'so-servidor' });
    for (const c of r.soLocais) itens.push({ tipo: 'form', nome, arquivo: `${pasta}/${c}`, status: 'so-local', motivo: 'anexo que o formulário publicado não tem' });
    const eventosDoServidor = new Set([...doServidor.keys()].map(daRaiz));
    for (const e of arquivosSob(join(raiz, pasta, 'events')).map(rel)) {
      if (!eventosDoServidor.has(e) && e.endsWith('.js')) itens.push({ tipo: 'form', nome, arquivo: e, status: 'so-local', motivo: 'evento que o formulário publicado não tem' });
    }
  });
  if (varre.form) {
    try {
      for (const f of (await (await fontes.formularios()).listForms()).filter((f) => !resolvidos.has(f.documentId)).sort((a, b) => a.documentId - b.documentId)) {
        itens.push({ tipo: 'form', nome: f.documentDescription, arquivo: `forms/${f.documentDescription}/`, status: 'so-servidor', motivo: `documentId ${f.documentId}` });
      }
    } catch (e) { erro('form', '*', 'forms/', e); }
  }

  return { itens, conteudos };
}

/** A diferença de um arquivo, no estilo do git: `-` no servidor, `+` no local. `undefined` quando não dá para mostrar (binário, grande). */
export function patchDe(servidor: string | Buffer, local: Buffer): { linhas: LinhaDeDiferenca[][] } | { motivo: string } {
  if (Buffer.isBuffer(servidor) && (binario(servidor) || binario(local))) return { motivo: 'binário: os bytes diferem' };
  const a = (Buffer.isBuffer(servidor) ? comoTexto(servidor) : servidor).replace(/\r\n?/g, '\n');
  const b = (Buffer.isBuffer(servidor) ? comoTexto(local) : local.toString('utf8')).replace(/\r\n?/g, '\n');
  const d = lineDiff(a, b);
  if (d.limited) return { motivo: 'grande demais para mostrar aqui' };
  return { linhas: trechosDeDiferenca(d.rows) };
}

const ROTULO: Record<StatusDiff, string> = { igual: 'igual', diferente: 'diferente', 'so-local': 'só local', 'so-servidor': 'só no servidor', erro: 'erro' };

export async function comandoDiff(argv: string[], fontes?: (server: Server, senha: string) => FontesDoServidor): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { server: { type: 'string', short: 's' }, patch: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } },
  });
  if (!values.server) throw new ErroFluigctl(`informe --server <nome>\n\n${USO_DIFF}`, 2);
  const servidor = resolveServer(loadConfig(), values.server);
  let raiz = process.cwd();
  try { raiz = raizDoRepositorio(raiz); } catch { /* fora de um repositório git: a pasta atual é a raiz */ }
  if (positionals.length === 0 && !PASTAS_DE_CODIGO.some((p) => existsSync(join(raiz, p)))) {
    throw new ErroFluigctl(`nenhuma pasta de código em ${raiz} (${PASTAS_DE_CODIGO.join(', ')}): rode na raiz do projeto Fluig ou passe os caminhos`, 3);
  }
  const senha = resolvePassword(servidor);
  const { itens, conteudos } = await compararComServidor(raiz, positionals, (fontes ?? fontesDoServidor)(servidor, senha), servidor, senha, (m) => { console.error(`${values.server}: ${m}`); });

  const total = Object.fromEntries((Object.keys(ROTULO) as StatusDiff[]).map((s) => [s, itens.filter((i) => i.status === s).length])) as Record<StatusDiff, number>;
  const erros = total.erro;
  const patches = values.patch ? new Map([...conteudos].map(([arquivo, c]) => [arquivo, patchDe(c.servidor, c.local)])) : undefined;

  if (values.json) {
    console.log(JSON.stringify({
      servidor: values.server, url: serverUrl(servidor), total,
      itens: itens.map((i) => {
        const p = patches?.get(i.arquivo);
        return p === undefined ? i : { ...i, ...('motivo' in p ? { patch: null, motivo: p.motivo } : { patch: p.linhas.map((t) => t.map((l) => `${l.marca}${l.texto}`)) }) };
      }),
    }, null, 2));
  } else {
    console.log(`local × ${values.server} (${serverUrl(servidor)}): ${(Object.keys(ROTULO) as StatusDiff[]).filter((s) => total[s] > 0).map((s) => `${total[s]} ${ROTULO[s]}`).join(' · ') || 'nada a comparar'}`);
    for (const i of itens.filter((i) => i.status !== 'igual')) {
      console.log(`  ${ROTULO[i.status].padEnd(15)} ${i.tipo.padEnd(9)} ${semControle(i.arquivo)}${i.motivo ? `  (${semControle(i.motivo)})` : ''}`);
    }
    for (const [arquivo, p] of patches ?? []) {
      console.log(`\n--- ${values.server} ${semControle(arquivo)}\n+++ local ${semControle(arquivo)}`);
      if ('motivo' in p) { console.log(`(${p.motivo})`); continue; }
      p.linhas.forEach((t, n) => { if (n > 0) console.log('...'); for (const l of t) console.log(`${l.marca}${semControle(l.texto, true)}`); });
    }
  }
  if (erros > 0) throw new ErroFluigctl(`${erros} artefato(s) não puderam ser comparados (veja "erro" acima)`, 7);
}
