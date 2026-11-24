import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { findUserByLogin, login } from '../fluig/session.js';
import { confirmProduction, type PromptSenha } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { semControle } from '../saida-segura.js';
import { erroDoRest, portaReal } from './request.js';
import { duracao } from './request-diagnose.js';

/**
 * A fila de tarefas do workflow, sem a central de tarefas do portal: a de quem está cadastrado, a de outra pessoa ou a de um pool; os
 * números dela; e assumir a tarefa de pool que trava o `request move`.
 *
 * O que foi medido no homolog do Sebrae AM (e que o fluigcli e o fluig-mcp já tinham aprendido):
 * - `GET /process-management/api/v2/tasks` filtra pelo **userCode** em `assignee`, não pelo login. Um login ali devolve 200 com a lista
 *   vazia, sem erro: por isso o `--user` é resolvido antes (`findUserByLogin`) e login desconhecido é erro, não "fila vazia";
 * - em `/v2/tasks` o `processId` é um texto que o servidor parte na vírgula (o fluig-mcp viu no bytecode); `fields` é o contrário: tem de
 *   vir repetido (`fields=a&fields=b`). Em CSV o servidor devolve cada item como `{}`;
 * - o `pageSize` padrão do BPM v2 é 1000 (o máximo): vai sempre explícito;
 * - `/v2/tasks/count` sem filtro varre a base inteira (passou de 120 s num homolog, segundo o fluig-mcp); com `assignee` responde em 1 s
 *   e já separa no prazo, a vencer e vencidas;
 * - a contagem por etapa do produto (`/processes/{id}/process-versions/{v}/states/activities/resume`) não é usada: precisa de processo e
 *   versão, conta também o que já foi concluído, levou 15 s para um processo no homolog e, em alguns processos, falha com
 *   `javax.ejb.EJBException` qualquer que seja o parâmetro (bug do produto, medido em produção pelo fluig-mcp). A lista contada aqui dá a
 *   mesma resposta para as tarefas abertas, em uma ou duas chamadas;
 * - os contadores da central (a concluir, pools, solicitações, sob gerência) vêm de `/ecm/api/rest/ecm/centralTasks/fillTypeTasks`, a
 *   rota que a própria central usa (a mesma do `fluigcli task summary`);
 * - assumir é o `takeProcessTask` do SOAP, sempre para o usuário do cadastro. Não há API para devolver a tarefa ao pool (o
 *   `releaseProcess` do SOAP, apesar do nome, libera VERSÃO de processo).
 */

export const USO_TASK = `  fluigctl task ls --server <nome> [--user <login> | --pool Group:<código>|Role:<código>] [--process <id>] [--atrasadas]
                              [--limit 50] [--json]
      a fila de tarefas abertas, da mais antiga para a mais nova: a sua (o usuário do cadastro), a de outra pessoa (--user) ou a de
      um pool (--pool, o código vem do task summary). Cada linha traz a solicitação, o movimento, a etapa, há quanto tempo e o prazo
      (no prazo, a vencer, vencida). --atrasadas mostra só as vencidas. Só lê
  fluigctl task summary --server <nome> [--user <login> | --pool Group:<código>|Role:<código>] [--process <id>] [--json]
      a fila em números: os contadores da central de tarefas (a concluir, solicitações, sob gerência e os pools com o código) e as
      tarefas abertas por processo, etapa e prazo. Só lê
  fluigctl task assume <número> --server <nome> [--movement N] [--dry-run] [--json]
      assume para o usuário do cadastro a tarefa de pool da solicitação: é o que destrava o request move. O usuário precisa ser do
      grupo ou papel do pool. Não há como devolver ao pool pela API: assuma com critério. Em produção pede a senha`;

export type Sla = 'ON_TIME' | 'WARNING' | 'EXPIRED';
const NOME_DO_SLA: Record<Sla, string> = { ON_TIME: 'no prazo', WARNING: 'a vencer', EXPIRED: 'vencida' };

export interface TarefaAberta {
  solicitacao: number;
  movimento: number;
  thread: number;
  processo: string;
  descricaoProcesso: string;
  versao: number;
  etapa: string;
  sequenciaEtapa: number;
  /** O código do responsável: o userCode de uma pessoa, `Pool:Group:x`, `Pool:Role:x` ou `System:Auto`. */
  responsavel: string;
  responsavelLogin?: string;
  responsavelNome: string;
  solicitante?: string;
  sla: Sla;
  /** Quando a tarefa começou (ISO), se o servidor mandou. */
  desde?: string;
}

export interface Contagem { noPrazo: number; aVencer: number; vencidas: number }
export interface ItemDaCentral { tipo: string; descricao: string; total: number; pools?: Array<{ codigo: string; descricao: string; total: number }> }

export interface ResumoPorEtapa { etapa: string; sequencia: number; total: number; noPrazo: number; aVencer: number; vencidas: number }
export interface ResumoPorProcesso { processo: string; descricao: string; total: number; vencidas: number; etapas: ResumoPorEtapa[] }

/** O que vai em `fields` (repetido). Só o que a fila mostra: com tudo, cada tarefa passa de 1 KB. */
const CAMPOS = ['processInstanceId', 'movementSequence', 'threadSequence', 'assignee', 'requester', 'status', 'slaStatus', 'startDate', 'processId', 'processVersion', 'processDescription', 'state'];
const POR_PAGINA = 1000;
/** O resumo conta até 20 mil tarefas (20 páginas); passou disso, diz que contou só parte. */
const MAX_RESUMO = 20_000;

export interface Contexto { server: Server; senha: string; prompt?: PromptSenha }

interface Sessao {
  url: string;
  cookie(): Promise<string>;
  get<T>(caminho: string, params: URLSearchParams, contexto: string): Promise<T>;
}

function abrirSessao(c: Contexto): Sessao {
  const url = serverUrl(c.server);
  let cookie: Promise<string> | undefined;
  const sessao = (): Promise<string> => (cookie ??= login(url, c.server.username, c.senha));
  return {
    url,
    cookie: sessao,
    async get<T>(caminho: string, params: URLSearchParams, contexto: string): Promise<T> {
      const qs = params.toString();
      const r = await fetch(`${url}${caminho}${qs ? `?${qs}` : ''}`, { headers: { cookie: await sessao(), accept: 'application/json' }, redirect: 'manual' });
      const texto = await r.text();
      if (!r.ok) throw erroDoRest(texto, r.status, contexto);
      try { return JSON.parse(texto) as T; } catch { throw new ErroFluigctl(`o servidor respondeu ${contexto} com algo que não é JSON (HTTP ${r.status}): a sessão pode ter caído`, 7); }
    },
  };
}

/** Quem é a fila: uma pessoa (pelo userCode) ou um pool. */
export type Dono = { tipo: 'usuario'; codigo: string; login: string } | { tipo: 'pool'; codigo: string };

/** `Group:UCOF`, `Role:x` ou já `Pool:Group:UCOF`. */
export function lerPool(texto: string): string {
  const m = /^(?:Pool:)?(Group|Role):([^\s,:]+)$/i.exec(texto.trim());
  if (!m) throw new ErroFluigctl(`--pool "${texto}": use Group:<código> ou Role:<código> (o código aparece no task summary)`, 2);
  return `Pool:${m[1]!.toLowerCase() === 'group' ? 'Group' : 'Role'}:${m[2]}`;
}

async function resolverDono(c: Contexto, s: Sessao, opc: { user?: string; pool?: string }): Promise<Dono> {
  if (opc.pool !== undefined) return { tipo: 'pool', codigo: lerPool(opc.pool) };
  const alvo = opc.user ?? c.server.username;
  if (opc.user === undefined && c.server.userCode) return { tipo: 'usuario', codigo: c.server.userCode, login: alvo };
  try {
    return { tipo: 'usuario', codigo: (await findUserByLogin(s.url, await s.cookie(), alvo)).userCode, login: alvo };
  } catch (e) {
    // O /v2/tasks com um login (e não o userCode) devolve a fila vazia: o "não existe" tem de vir daqui.
    if (e instanceof ErroFluigctl && e.codigo === 4 && opc.user !== undefined) throw new ErroFluigctl(`o Fluig em ${s.url} não conhece o login "${opc.user}"`, 3);
    throw e;
  }
}

const texto = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
const SLAS: Sla[] = ['ON_TIME', 'WARNING', 'EXPIRED'];

export function deItem(i: Record<string, unknown>): TarefaAberta {
  const assignee = (i['assignee'] ?? {}) as Record<string, unknown>;
  const requester = (i['requester'] ?? {}) as Record<string, unknown>;
  const state = (i['state'] ?? {}) as Record<string, unknown>;
  const sla = SLAS.includes(i['slaStatus'] as Sla) ? (i['slaStatus'] as Sla) : 'ON_TIME';
  return {
    solicitacao: Number(i['processInstanceId']),
    movimento: Number(i['movementSequence']),
    thread: Number(i['threadSequence'] ?? 0),
    processo: texto(i['processId']),
    descricaoProcesso: texto(i['processDescription']),
    versao: Number(i['processVersion']),
    etapa: texto(state['stateName']).trim(),
    sequenciaEtapa: Number(state['sequence']),
    responsavel: texto(assignee['code']),
    ...(assignee['login'] ? { responsavelLogin: texto(assignee['login']) } : {}),
    responsavelNome: texto(assignee['name']),
    ...(requester['login'] ? { solicitante: texto(requester['login']) } : {}),
    sla,
    ...(i['startDate'] ? { desde: texto(i['startDate']) } : {}),
  };
}

function parametros(filtro: { assignee?: string; processo?: string; atrasadas?: boolean; solicitacao?: number }): URLSearchParams {
  const p = new URLSearchParams({ status: 'NOT_COMPLETED' });
  if (filtro.assignee) p.set('assignee', filtro.assignee);
  if (filtro.solicitacao !== undefined) p.set('processInstanceId', String(filtro.solicitacao));
  // Um processo só: o /v2/tasks parte o processId na vírgula, então uma vírgula aqui viraria dois filtros.
  if (filtro.processo) p.set('processId', filtro.processo);
  if (filtro.atrasadas) p.set('slaStatus', 'EXPIRED');
  return p;
}

/** As tarefas abertas que casam com o filtro, da mais antiga para a mais nova, até `limite`. `temMais`: o servidor tinha mais. */
async function listar(s: Sessao, filtro: Parameters<typeof parametros>[0], limite: number): Promise<{ tarefas: TarefaAberta[]; temMais: boolean }> {
  const tarefas: TarefaAberta[] = [];
  const porPagina = Math.min(limite, POR_PAGINA);
  for (let pagina = 1; ; pagina++) {
    const p = parametros(filtro);
    p.set('order', 'startDate');
    p.set('page', String(pagina));
    p.set('pageSize', String(porPagina));
    for (const f of CAMPOS) p.append('fields', f);
    const r = await s.get<{ items?: Array<Record<string, unknown>>; hasNext?: boolean }>('/process-management/api/v2/tasks', p, 'a lista de tarefas');
    tarefas.push(...(r.items ?? []).map(deItem));
    if (!r.hasNext) return { tarefas: tarefas.slice(0, limite), temMais: tarefas.length > limite };
    if (tarefas.length >= limite) return { tarefas: tarefas.slice(0, limite), temMais: true };
  }
}

// ---------------------------------------------------------------------------------------------------------------------------- task ls

export interface Fila { dono: Dono; tarefas: TarefaAberta[]; temMais: boolean }

export async function filaDeTarefas(c: Contexto, opc: { user?: string; pool?: string; processo?: string; atrasadas?: boolean; limite: number }): Promise<Fila> {
  const s = abrirSessao(c);
  const dono = await resolverDono(c, s, opc);
  const r = await listar(s, { assignee: dono.codigo, ...(opc.processo ? { processo: opc.processo } : {}), ...(opc.atrasadas ? { atrasadas: true } : {}) }, opc.limite);
  return { dono, ...r };
}

const nomeDoDono = (d: Dono): string => (d.tipo === 'pool' ? d.codigo : d.login);
const idade = (desde: string | undefined, agora: number): string => {
  const t = desde ? Date.parse(desde) : NaN;
  return Number.isFinite(t) ? duracao(agora - t) : '?';
};

export function formatarFila(f: Fila, opc: { servidor: string; limite: number; atrasadas: boolean; agora: number }): string {
  const quem = nomeDoDono(f.dono);
  if (f.tarefas.length === 0) return `Nenhuma tarefa aberta${opc.atrasadas ? ' vencida' : ''} com ${semControle(quem)} em ${opc.servidor}.`;
  const l = [`${f.tarefas.length}${f.temMais ? '+' : ''} tarefa(s) aberta(s)${opc.atrasadas ? ' vencida(s)' : ''} com ${semControle(quem)} em ${opc.servidor}, da mais antiga para a mais nova:`, ''];
  for (const t of f.tarefas) {
    // Num pool o responsável é o próprio pool; o que interessa é quem pediu.
    const extra = f.dono.tipo === 'pool' ? `pedida por ${t.solicitante ?? '?'}` : t.responsavel.startsWith('Pool:') ? t.responsavel : '';
    l.push(`  ${String(t.solicitacao).padStart(6)}  mov ${String(t.movimento).padEnd(3)}  ${semControle(t.processo)} v${t.versao}  ${semControle(t.etapa)}  há ${idade(t.desde, opc.agora)}  ${NOME_DO_SLA[t.sla]}${extra ? `  ${semControle(extra)}` : ''}`);
  }
  if (f.temMais) l.push('', `  ... há mais (use --limit ${Math.min(opc.limite * 2, 5000)}, ou task summary para os números)`);
  if (f.dono.tipo === 'pool') l.push('', `Para tirar uma do pool: fluigctl task assume <número> --server ${opc.servidor}`);
  return l.join('\n');
}

// ----------------------------------------------------------------------------------------------------------------------- task summary

/** `parcial`: havia mais de 20 mil tarefas, e o por processo contou só as 20 mil mais antigas (a contagem do topo é do servidor, inteira). */
export interface Resumo { dono: Dono; central?: ItemDaCentral[]; contagem: Contagem; porProcesso: ResumoPorProcesso[]; parcial: boolean }

export function agrupar(tarefas: TarefaAberta[]): ResumoPorProcesso[] {
  const processos = new Map<string, ResumoPorProcesso & { mapa: Map<number, ResumoPorEtapa> }>();
  for (const t of tarefas) {
    let p = processos.get(t.processo);
    if (!p) processos.set(t.processo, (p = { processo: t.processo, descricao: t.descricaoProcesso, total: 0, vencidas: 0, etapas: [], mapa: new Map() }));
    let e = p.mapa.get(t.sequenciaEtapa);
    if (!e) p.mapa.set(t.sequenciaEtapa, (e = { etapa: t.etapa, sequencia: t.sequenciaEtapa, total: 0, noPrazo: 0, aVencer: 0, vencidas: 0 }));
    p.total++; e.total++;
    if (t.sla === 'EXPIRED') { p.vencidas++; e.vencidas++; } else if (t.sla === 'WARNING') e.aVencer++; else e.noPrazo++;
  }
  return [...processos.values()]
    .map(({ mapa, ...p }) => ({ ...p, etapas: [...mapa.values()].sort((a, b) => b.total - a.total || a.sequencia - b.sequencia) }))
    .sort((a, b) => b.total - a.total || a.processo.localeCompare(b.processo));
}

function daCentral(nos: Array<Record<string, unknown>>): ItemDaCentral[] {
  return nos
    .filter((n) => n['type'] !== 'root')
    .map((n) => {
      const filhos = Array.isArray(n['children']) ? (n['children'] as Array<Record<string, unknown>>) : [];
      return {
        tipo: texto(n['type']), descricao: texto(n['description']), total: Number(n['totalTask'] ?? 0),
        ...(filhos.length ? { pools: filhos.map((f) => ({ codigo: texto(f['taskId']), descricao: texto(f['description']), total: Number(f['totalTask'] ?? 0) })) } : {}),
      };
    });
}

export async function resumoDeTarefas(c: Contexto, opc: { user?: string; pool?: string; processo?: string }): Promise<Resumo> {
  const s = abrirSessao(c);
  const dono = await resolverDono(c, s, opc);
  const filtro = { assignee: dono.codigo, ...(opc.processo ? { processo: opc.processo } : {}) };
  // As três leituras não dependem uma da outra. A central só existe para pessoas, e só faz sentido sem --process (ela não filtra).
  const [central, contagem, lista] = await Promise.all([
    dono.tipo === 'usuario' && !opc.processo
      ? s.get<unknown>('/ecm/api/rest/ecm/centralTasks/fillTypeTasks', new URLSearchParams({ taskUserId: dono.codigo }), 'os contadores da central de tarefas')
      : Promise.resolve(undefined),
    s.get<Record<string, unknown>>('/process-management/api/v2/tasks/count', parametros(filtro), 'a contagem de tarefas'),
    listar(s, filtro, MAX_RESUMO),
  ]);
  return {
    dono,
    // Usuário que nunca abriu a central no portal volta vazio, sem erro (fluigcli).
    ...(Array.isArray(central) ? { central: daCentral(central as Array<Record<string, unknown>>) } : {}),
    contagem: { noPrazo: Number(contagem['onTime'] ?? 0), aVencer: Number(contagem['approachingExpiration'] ?? 0), vencidas: Number(contagem['expired'] ?? 0) },
    porProcesso: agrupar(lista.tarefas),
    parcial: lista.temMais,
  };
}

export function formatarResumo(r: Resumo, opc: { servidor: string; processo?: string }): string {
  const quem = semControle(nomeDoDono(r.dono));
  const total = r.contagem.noPrazo + r.contagem.aVencer + r.contagem.vencidas;
  const l = [`Tarefas abertas com ${quem} em ${opc.servidor}${opc.processo ? ` no processo ${semControle(opc.processo)}` : ''}: ${total} (no prazo ${r.contagem.noPrazo} · a vencer ${r.contagem.aVencer} · vencidas ${r.contagem.vencidas})`];
  if (r.central?.length) {
    l.push('', 'Central de tarefas:');
    for (const i of r.central) {
      l.push(`  ${semControle(i.descricao).padEnd(32)} ${String(i.total).padStart(6)}`);
      for (const p of i.pools ?? []) l.push(`    ${semControle(p.codigo).padEnd(30)} ${String(p.total).padStart(6)}  ${semControle(p.descricao)}`);
    }
    if (r.central.some((i) => i.pools?.length)) l.push(`  (a fila de um pool: fluigctl task ls --server ${opc.servidor} --pool <Group:código>)`);
  }
  if (r.porProcesso.length) {
    l.push('', `Por processo e etapa${r.parcial ? ` (só as ${MAX_RESUMO} mais antigas: restrinja com --process)` : ''}:`);
    for (const p of r.porProcesso) {
      l.push(`  ${semControle(p.processo)}${p.descricao && p.descricao !== p.processo ? ` (${semControle(p.descricao)})` : ''}: ${p.total}${p.vencidas ? `, ${p.vencidas} vencida(s)` : ''}`);
      for (const e of p.etapas) {
        const prazos = [e.noPrazo && `${e.noPrazo} no prazo`, e.aVencer && `${e.aVencer} a vencer`, e.vencidas && `${e.vencidas} vencida(s)`].filter(Boolean).join(' · ');
        l.push(`    ${String(e.total).padStart(5)}  ${semControle(e.etapa)} [${e.sequencia}]  ${prazos}`);
      }
    }
  }
  return l.join('\n');
}

// ------------------------------------------------------------------------------------------------------------------------ task assume

export interface ResultadoAssume {
  solicitacao: number;
  movimento: number;
  etapa: string;
  pool: string;
  /** `simulacao`: --dry-run, nada enviado; `assumida`: feito e conferido; `ja-era-sua`: nada a fazer. */
  estado: 'simulacao' | 'assumida' | 'ja-era-sua';
}

export interface DepsAssume { assumir?: (id: number, thread: number) => Promise<void> }

export async function assumirTarefa(c: Contexto & { prompt: PromptSenha }, id: number, opc: { movimento?: number; dryRun: boolean }, deps: DepsAssume = {}): Promise<ResultadoAssume> {
  const s = abrirSessao(c);
  const eu = c.server.userCode ?? c.server.username;
  const abertas = async () => (await listar(s, { solicitacao: id }, 200)).tarefas.filter((t) => opc.movimento === undefined || t.movimento === opc.movimento);
  const tarefas = await abertas();
  if (tarefas.length === 0) {
    throw new ErroFluigctl(`a solicitação ${id} não tem tarefa aberta${opc.movimento === undefined ? '' : ` no movimento ${opc.movimento}`} em ${s.url} (não existe, já terminou ou foi cancelada): confira com fluigctl request show ${id}`, 6);
  }
  const pools = tarefas.filter((t) => t.responsavel.startsWith('Pool:'));
  if (pools.length === 0) {
    const minha = tarefas.find((t) => t.responsavel === eu);
    if (minha) return { solicitacao: id, movimento: minha.movimento, etapa: minha.etapa, pool: '', estado: 'ja-era-sua' };
    const t = tarefas[0]!;
    const com = t.responsavel === 'System:Auto' ? 'numa etapa automática (System:Auto): não há o que assumir; se travou, veja fluigctl request diagnose' : `com ${t.responsavelLogin ?? t.responsavel}, não num pool: só quem tem a tarefa (ou o gestor, pelo portal) a transfere`;
    throw new ErroFluigctl(`a tarefa da solicitação ${id} (movimento ${t.movimento}, ${t.etapa}) está ${com}`, 6);
  }
  // Duas tarefas de pool em movimentos diferentes: um gateway paralelo. Cada uma tem a sua thread, e assumir a errada não destrava o move.
  if (new Set(pools.map((t) => t.movimento)).size > 1) {
    throw new ErroFluigctl(`a solicitação ${id} tem ${pools.length} tarefas de pool abertas (${pools.map((t) => `movimento ${t.movimento} "${t.etapa}" em ${t.responsavel}`).join(', ')}): diga qual com --movement <N>`, 6);
  }
  const alvo = pools[0]!;
  const base = { solicitacao: id, movimento: alvo.movimento, etapa: alvo.etapa, pool: alvo.responsavel };
  if (opc.dryRun) return { ...base, estado: 'simulacao' };
  await confirmProduction(c.server, c.senha, `assumir para ${c.server.username} a tarefa de pool da solicitação ${id} (movimento ${alvo.movimento}, ${alvo.responsavel})`, c.prompt);
  try {
    await (deps.assumir ?? ((n, t) => portaReal(c.server, c.senha).assumir(n, t)))(id, alvo.thread);
  } catch (e) {
    // "Tarefa não encontrada" é a resposta do Fluig tanto para quem não é do pool quanto para a tarefa que alguém assumiu antes.
    if (e instanceof ErroFluigctl && e.codigo === 7) throw new ErroFluigctl(`${e.message}. ${c.server.username} precisa ser do ${alvo.responsavel.replace(/^Pool:(Group|Role):/, (_, t: string) => (t === 'Group' ? 'grupo ' : 'papel '))}; e a tarefa pode ter sido assumida por outra pessoa agora (confira com fluigctl request show ${id})`, 7);
    throw e;
  }
  // O OK do SOAP não basta: a tarefa do movimento tem de estar com o usuário do cadastro.
  const depois = (await abertas()).filter((t) => t.movimento === alvo.movimento);
  if (!depois.some((t) => t.responsavel === eu)) {
    throw new ErroFluigctl(`o servidor respondeu OK, mas a tarefa do movimento ${alvo.movimento} da solicitação ${id} continua com ${depois.map((t) => t.responsavelLogin ?? t.responsavel).join(', ') || 'ninguém'}`, 7);
  }
  return { ...base, estado: 'assumida' };
}

// ------------------------------------------------------------------------------------------------------------------------- o comando

export interface DepsTask extends DepsAssume { agora?: () => number; prompt?: PromptSenha }

const inteiro = (v: string, nome: string, min: number, max: number): number => {
  const n = Number(v);
  if (!/^\d+$/.test(v.trim()) || !Number.isInteger(n) || n < min || n > max) throw new ErroFluigctl(`${nome} vai de ${min} a ${max}`, 2);
  return n;
};

export async function comandoTask(argv: string[], deps: DepsTask = {}): Promise<void> {
  const sub = argv[0];
  const uso = `uso:\n${USO_TASK}`;
  if (sub !== 'ls' && sub !== 'summary' && sub !== 'assume') throw new ErroFluigctl(uso, 2);
  const { values, positionals } = parseArgs({
    args: argv.slice(1), allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' }, user: { type: 'string' }, pool: { type: 'string' }, process: { type: 'string' },
      atrasadas: { type: 'boolean', default: false }, limit: { type: 'string' }, movement: { type: 'string' },
      json: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false },
    },
  });
  if (!values.server) throw new ErroFluigctl(uso, 2);
  const so = (permitidas: string[]): void => {
    const sobra = Object.keys(values).filter((k) => !['server', 'json', ...permitidas].includes(k) && values[k as keyof typeof values] !== false);
    if (sobra.length) throw new ErroFluigctl(`task ${sub} não aceita --${sobra.join(', --')}\n\n${uso}`, 2);
  };
  if (values.user !== undefined && values.pool !== undefined) throw new ErroFluigctl('use só um entre --user e --pool', 2);
  if (values.process !== undefined && !/^[\w.-]+$/.test(values.process)) throw new ErroFluigctl(`--process "${values.process}": um código de processo só (sem vírgula nem espaço)`, 2);
  if (values.pool !== undefined) lerPool(values.pool);

  const server = resolveServer(loadConfig(), values.server);
  const contexto = { server, senha: resolvePassword(server), prompt: deps.prompt ?? promptPassword };
  const agora = (deps.agora ?? Date.now)();
  const filtros = { ...(values.user ? { user: values.user } : {}), ...(values.pool ? { pool: values.pool } : {}), ...(values.process ? { processo: values.process } : {}) };

  if (sub === 'ls') {
    so(['user', 'pool', 'process', 'atrasadas', 'limit']);
    if (positionals.length) throw new ErroFluigctl(uso, 2);
    const limite = values.limit === undefined ? 50 : inteiro(values.limit, '--limit', 1, 5000);
    const f = await filaDeTarefas(contexto, { ...filtros, atrasadas: values.atrasadas, limite });
    if (values.json) { console.log(JSON.stringify({ servidor: values.server, dono: f.dono, temMais: f.temMais, tarefas: f.tarefas }, null, 2)); return; }
    console.log(formatarFila(f, { servidor: values.server, limite, atrasadas: values.atrasadas, agora }));
    return;
  }

  if (sub === 'summary') {
    so(['user', 'pool', 'process']);
    if (positionals.length) throw new ErroFluigctl(uso, 2);
    const r = await resumoDeTarefas(contexto, filtros);
    if (values.json) { console.log(JSON.stringify({ servidor: values.server, ...r }, null, 2)); return; }
    console.log(formatarResumo(r, { servidor: values.server, ...(values.process ? { processo: values.process } : {}) }));
    return;
  }

  so(['movement', 'dry-run']);
  if (positionals.length !== 1) throw new ErroFluigctl(uso, 2);
  const id = inteiro(positionals[0]!, 'o número da solicitação', 1, 2_147_483_647);
  const movimento = values.movement === undefined ? undefined : inteiro(values.movement, '--movement', 1, 100_000);
  const r = await assumirTarefa(contexto, id, { ...(movimento === undefined ? {} : { movimento }), dryRun: values['dry-run'] }, deps);
  if (values.json) { console.log(JSON.stringify({ servidor: values.server, ...r }, null, 2)); return; }
  if (r.estado === 'ja-era-sua') console.log(`A tarefa da solicitação ${id} (movimento ${r.movimento}, ${semControle(r.etapa)}) já é de ${server.username}: nada a fazer.`);
  else if (r.estado === 'simulacao') console.log(`Simulação: assumiria para ${server.username} a tarefa da solicitação ${id} no movimento ${r.movimento} (${semControle(r.etapa)}), hoje em ${semControle(r.pool)}. Nada foi enviado.`);
  else console.log(`Assumida: a tarefa da solicitação ${id} no movimento ${r.movimento} (${semControle(r.etapa)}) saiu de ${semControle(r.pool)} e é de ${server.username}. Agora: fluigctl request move ${id} --to <estado> --server ${values.server}`);
}
