import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pastaBackups } from '../commands/push-dataset.js';
import type { ServidorRm } from '../rm/config.js';
import { criarClienteRm, ErroExecucaoRm, type ClienteRm } from '../rm/dataserver.js';
import { diferencas, escreverArquivoSentenca, EXTRAS, lerArquivoSentenca, montarXmlSentenca, validarCodigo, validarPrefixo, validarSomenteConsulta, type Sentenca } from '../rm/sentenca.js';
import { casarParametros } from '../commands/sentence.js';
import { codigoDeTrabalho, executarSqlLivreRm, validarSqlLivre } from '../rm/consulta-livre.js';
import { ErroFluigctl } from '../errors.js';
import { ProjectError, type openProject } from './project.js';
import type { rmSettings } from './rm-servers.js';

export type RmClientFactory = (rm: ServidorRm, password: string, signal: AbortSignal) => ClienteRm;
export interface RmSentenceOptions {
  client?: RmClientFactory;
  backupDirectory?: string;
  timeoutMs?: number;
  now?: () => number;
}
export const RM_LIST_LIMIT = 500;
/** Linhas de uma execução que vão para a tela (e para o CSV/JSON baixado); o resto só é contado. */
export const RM_RUN_LIMIT = 5000;

const defaultClient: RmClientFactory = (rm, password, signal) => criarClienteRm(rm, password, fetch, signal);
const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const valid = <T>(work: () => T): T => {
  try { return work(); } catch (error) { return error instanceof ErroFluigctl ? fail(400, error.message) : (() => { throw error; })(); }
};
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
type Project = ReturnType<typeof openProject>;
type Settings = ReturnType<typeof rmSettings>;

function shape(body: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  const keys = Object.keys(body);
  if (required.some((k) => !keys.includes(k)) || keys.some((k) => !required.includes(k) && !optional.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
}
const str = (value: unknown, limit = 64): string => typeof value === 'string' && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value) ? value : fail(400, 'Campos inválidos.');
function coligada(value: unknown): number {
  const n = typeof value === 'string' && /^\d{1,5}$/.test(value) ? Number(value) : typeof value === 'number' ? value : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 32767 ? n : fail(400, 'Coligada inválida.');
}
function aplicacao(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z0-9]$/.test(value) ? value : fail(400, 'Aplicação inválida.');
}

type Receipt = { operation: string; codigo: string; path: string; project: string; server: { name: string; url: string; username: string }; state: 'executing' | 'verified' | 'failed' | 'uncertain'; action: 'create' | 'update' | 'igual'; message: string; backup?: string };

/** Consultas SQL (sentenças) do RM na interface local: leitura livre; escrita em duas etapas e só fora de produção. */
export function rmSentences(settings: Settings, options: RmSentenceOptions = {}) {
  const factory = options.client ?? defaultClient, now = options.now ?? Date.now, closing = new AbortController();
  let busy = false, uncertain = false;
  type Plan = { operation: string; project: Project; server: string; revision: string; sentenca: Sentenca; path: string; local: string; localRevision: string; remote: string | null; expiresAt: number; target: Receipt['server']; action: 'create' | 'update' };
  let plan: Plan | undefined, receipt: Receipt | undefined;

  async function request<T>(operation: () => Promise<T>, signal: AbortSignal) {
    let abort!: () => void;
    const interruption = new Promise<never>((_resolve, reject) => { abort = () => reject(new Error('interrupted')); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); });
    try { return await Promise.race([operation(), interruption]); }
    catch (error) {
      if (error instanceof ProjectError) throw error;
      // O texto que o RM dá para o SQL ou para os parâmetros (cortado em 300) é o que a pessoa precisa ver.
      if (error instanceof ErroExecucaoRm) return fail(422, error.message);
      const known = error as { codigo?: number };
      // RM SOAP faultstrings/ReadRecord errors can echo credentials or payloads.
      // A known CLI error code is not permission to serialize its remote message.
      const detail = known.codigo === 4 ? 'O RM recusou a autenticação ou o acesso ao DataServer.' : 'Não foi possível concluir a comunicação com o RM. Confira URL, VPN, credenciais e acesso ao DataServer.';
      return fail(signal.aborted ? 504 : 502, detail);
    } finally { signal.removeEventListener('abort', abort); }
  }
  async function guarded<T>(work: (signal: AbortSignal) => Promise<T>, write = false) {
    if (closing.signal.aborted) return fail(503, 'A sessão está encerrando.');
    if (busy) return fail(409, 'Há uma consulta ou envio ao RM em andamento. Aguarde ou consulte o resultado.');
    if (write && uncertain) return fail(503, 'O envio anterior ao RM tem resultado incerto. Confira o destino antes de reiniciar esta sessão; não há reenvio automático.');
    busy = true;
    const controller = new AbortController(), signal = AbortSignal.any([closing.signal, controller.signal]);
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);
    try { return await work(signal); } finally { clearTimeout(timer); controller.abort(); busy = false; }
  }
  const target = (name: string, rm: ServidorRm) => ({ name, url: rm.url, username: rm.username });

  function localSentence(project: Project, codigo: string) {
    const file = project.sentenceFile(codigo);
    if (file.local === null || file.revision === null) return { ...file, sentenca: null as Sentenca | null, error: 'Não há arquivo local para esta sentença.' };
    try { return { ...file, sentenca: lerArquivoSentenca(file.local, file.path), error: null as string | null }; }
    catch (error) { return { ...file, sentenca: null as Sentenca | null, error: (error as Error).message.slice(0, 300) }; }
  }
  const sameIdentity = (a: Sentenca, codigo: string, col: number, app: string) => a.codigo === codigo && a.coligada === col && a.aplicacao === app;

  function backup(snapshot: Plan) {
    const directory = resolve(options.backupDirectory ?? join(pastaBackups(), 'web-sentencas'));
    function directories(path: string) {
      const parent = dirname(path); if (parent !== path) directories(parent);
      try { const info = lstatSync(path); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; mkdirSync(path, { mode: 0o700 }); }
    }
    try {
      directories(directory);
      const identity = lstatSync(directory), path = join(directory, `${snapshot.sentenca.codigo}.${randomBytes(16).toString('hex')}.xml`);
      if (process.getuid && (identity.uid !== process.getuid() || (identity.mode & 0o077) !== 0)) throw new Error();
      const fd = openSync(path, 'wx', 0o600);
      try { writeFileSync(fd, snapshot.remote ?? ''); fsyncSync(fd); } finally { closeSync(fd); }
      return path;
    } catch { return fail(500, 'Não foi possível guardar a cópia privada da consulta remota. Nenhum envio foi realizado.'); }
  }

  return {
    list(body: unknown) {
      const b = shape(body, ['server', 'revision'], ['prefix', 'coligada', 'aplicacao']);
      const filtro = {
        ...(typeof b.prefix === 'string' && b.prefix !== '' ? { prefixo: valid(() => validarPrefixo(str(b.prefix, 40))) } : {}),
        ...(b.coligada !== undefined && b.coligada !== '' ? { coligada: coligada(b.coligada) } : {}),
        ...(b.aplicacao !== undefined && b.aplicacao !== '' ? { aplicacao: aplicacao(b.aplicacao) } : {}),
      };
      return guarded(async (signal) => {
        const access = settings.access(b.server, b.revision);
        const rows = await request(() => factory(access.rm, access.password, signal).listar(filtro), signal);
        access.validate();
        const ordered = [...rows].sort((x, y) => x.codigo.localeCompare(y.codigo) || x.coligada - y.coligada);
        return { server: target(String(b.server), access.rm), prod: !!access.rm.prod, rows: ordered.slice(0, RM_LIST_LIMIT), total: ordered.length, truncated: ordered.length > RM_LIST_LIMIT };
      });
    },

    read(project: Project, body: unknown) {
      const b = shape(body, ['server', 'revision', 'codigo', 'coligada', 'aplicacao']);
      const codigo = valid(() => validarCodigo(str(b.codigo, 16))), col = coligada(b.coligada), app = aplicacao(b.aplicacao);
      return guarded(async (signal) => {
        const access = settings.access(b.server, b.revision);
        const lida = await request(() => factory(access.rm, access.password, signal).ler(col, app, codigo), signal);
        access.validate();
        if (!lida) return fail(404, 'A sentença não existe neste RM.');
        const local = localSentence(project, codigo);
        const remote = escreverArquivoSentenca(lida.sentenca);
        const dif = local.sentenca ? (sameIdentity(local.sentenca, codigo, col, app) ? diferencas(local.sentenca, lida.sentenca) : ['código, coligada ou aplicação do arquivo local']) : null;
        return {
          server: target(String(b.server), access.rm), prod: !!access.rm.prod, codigo, coligada: col, aplicacao: app,
          titulo: lida.sentenca.titulo, params: lida.sentenca.params.map((p) => ({ nome: p.nome, tipo: p.tipo })), remote, local: local.local, localPath: local.path, localError: local.local === null ? null : local.error,
          equal: dif ? dif.length === 0 : null, differences: dif,
        };
      });
    },

    /**
     * Executa a sentença que já está no RM e devolve as linhas. Só lê. Em RM de produção a tela não
     * executa: devolve o comando do terminal, que pede a senha (mesma regra do envio).
     */
    run(body: unknown) {
      const b = shape(body, ['server', 'revision', 'codigo', 'coligada', 'aplicacao'], ['params']);
      const codigo = valid(() => validarCodigo(str(b.codigo, 16))), col = coligada(b.coligada), app = aplicacao(b.aplicacao);
      const lista = b.params === undefined ? [] : Array.isArray(b.params) && b.params.length <= 200 ? b.params : fail(400, 'Parâmetros inválidos.');
      const params = lista.map((item) => {
        const p = shape(item, ['nome', 'valor']);
        return { nome: str(p.nome, 100), valor: str(p.valor, 10_000) };
      });
      return guarded(async (signal) => {
        const access = settings.access(b.server, b.revision);
        const alvo = target(String(b.server), access.rm);
        if (access.rm.prod) {
          const command = `fluigctl sentence run ${quote(codigo)} --rm ${quote(String(b.server))} --coligada ${col} --application ${quote(app)}${params.map((p) => ` --param ${quote(`${p.nome}=${p.valor}`)}`).join('')}`;
          return { blocked: true as const, message: 'Produção: execute pelo terminal, que pede a senha. A tela não executa neste destino.', server: alvo, command };
        }
        const client = factory(access.rm, access.password, signal);
        const lida = await request(() => client.ler(col, app, codigo), signal);
        if (!lida) return fail(404, 'A sentença não existe neste RM.');
        valid(() => validarSomenteConsulta(codigo, lida.sentenca.sql));
        const parametros = valid(() => casarParametros(lida.sentenca, params));
        const r = await request(() => client.executar(col, app, codigo, parametros), signal);
        access.validate();
        return {
          blocked: false as const, server: alvo, codigo, coligada: col, aplicacao: app,
          columns: r.colunas.length ? r.colunas : lida.sentenca.campos.map((c) => c.nome),
          rows: r.linhas.slice(0, RM_RUN_LIMIT), total: r.linhas.length, truncated: r.linhas.length > RM_RUN_LIMIT, executionTime: Math.round(r.tempoMs),
        };
      });
    },

    /**
     * SQL livre: grava o SQL na sentença de trabalho do fluigctl e a executa (uma escrita no RM, por isso
     * fora de produção e uma de cada vez). Em produção a tela não executa e diz o que fazer.
     */
    runSql(body: unknown) {
      const b = shape(body, ['server', 'revision', 'sql']);
      const sql = typeof b.sql === 'string' && b.sql.length <= 100_000 ? b.sql : fail(400, 'Campos inválidos.');
      return guarded(async (signal) => {
        const access = settings.access(b.server, b.revision);
        const alvo = target(String(b.server), access.rm);
        if (access.rm.prod) return { blocked: true as const, message: 'Produção: a consulta livre grava uma sentença de trabalho no RM e não roda aqui. Grave a consulta como sentença (push sentence) e execute com sentence run.', server: alvo };
        const client = factory(access.rm, access.password, signal);
        valid(() => validarSqlLivre(codigoDeTrabalho(access.rm), sql));
        const r = await request(() => executarSqlLivreRm({ rm: access.rm, cliente: client, sql }), signal);
        access.validate();
        return {
          blocked: false as const, server: alvo, workSentence: r.codigo, columns: r.colunas,
          rows: r.linhas.slice(0, RM_RUN_LIMIT), total: r.linhas.length, truncated: r.linhas.length > RM_RUN_LIMIT, executionTime: Math.round(r.tempoMs),
        };
      }, true);
    },

    local(project: Project, body: unknown) {
      const b = shape(body, ['codigo']);
      const codigo = valid(() => validarCodigo(str(b.codigo, 16)));
      const local = localSentence(project, codigo);
      return { codigo, path: local.path, local: local.local, error: local.local === null ? null : local.error, coligada: local.sentenca?.coligada ?? null, aplicacao: local.sentenca?.aplicacao ?? null, titulo: local.sentenca?.titulo ?? null };
    },

    prepare(project: Project, body: unknown) {
      const b = shape(body, ['server', 'revision', 'codigo']);
      const codigo = valid(() => validarCodigo(str(b.codigo, 16)));
      return guarded(async (signal) => {
        plan = undefined;
        const local = localSentence(project, codigo);
        if (!local.sentenca || local.local === null || local.revision === null) return fail(422, local.error ?? 'Arquivo local inválido.');
        if (local.sentenca.codigo !== codigo) return fail(422, 'O código do cabeçalho do arquivo não é o do nome do arquivo.');
        const sentenca = local.sentenca;
        const destination = settings.destination(b.server, b.revision);
        const alvo = target(String(b.server), destination.rm);
        if (destination.rm.prod) {
          const command = `cd ${quote(project.root)} && fluigctl push sentence ${quote(local.path)} --rm ${quote(String(b.server))}`;
          return { blocked: true as const, message: 'Produção: publique pessoalmente pelo terminal. A web não publica neste destino.', server: alvo, dryRunCommand: command + ' --dry-run', command };
        }
        const access = settings.access(b.server, b.revision);
        const remote = await request(() => factory(access.rm, access.password, signal).ler(sentenca.coligada, sentenca.aplicacao, sentenca.codigo), signal);
        access.validate();
        const dif = remote ? diferencas(sentenca, remote.sentenca) : null;
        const action: 'create' | 'update' | 'igual' = !remote ? 'create' : dif!.length === 0 ? 'igual' : 'update';
        if (project.sentenceFile(codigo).revision !== local.revision) return fail(409, 'O arquivo mudou durante a preparação. Prepare novamente.');
        const operation = randomBytes(16).toString('hex'), expiresAt = now() + 5 * 60_000;
        if (action !== 'igual') plan = { operation, project, server: String(b.server), revision: String(b.revision), sentenca, path: local.path, local: local.local, localRevision: local.revision, remote: remote?.xml ?? null, expiresAt, target: alvo, action };
        return {
          blocked: false as const, operation, codigo, path: local.path, project: project.root, server: alvo, action, differences: dif ?? [],
          local: escreverArquivoSentenca(sentenca), remote: remote ? escreverArquivoSentenca(remote.sentenca) : null, expiresAt, equal: action === 'igual',
        };
      });
    },

    execute(project: Project, body: unknown) {
      const b = shape(body, ['operation']);
      const operation = str(b.operation, 32);
      return guarded(async (signal) => {
        const snapshot = plan;
        if (!snapshot || operation !== snapshot.operation || snapshot.project !== project || snapshot.expiresAt <= now()) return fail(409, 'Preparação ausente, usada, expirada ou de outro contexto. Prepare novamente, sem repetir o envio anterior.');
        plan = undefined;
        receipt = { operation, codigo: snapshot.sentenca.codigo, path: snapshot.path, project: project.root, server: { ...snapshot.target }, state: 'executing', action: snapshot.action, message: 'Revalidando a preparação e enviando ao RM…' };
        const result = receipt;
        let dispatched = false;
        const validate = () => {
          if (signal.aborted) return fail(504, 'A operação excedeu o prazo antes do envio.');
          if (snapshot.expiresAt <= now()) return fail(409, 'A preparação expirou. Prepare novamente.');
          const destination = settings.destination(snapshot.server, snapshot.revision);
          if (destination.rm.prod) return fail(403, 'Produção só pode ser publicada pelo terminal.');
          if (project.sentenceFile(snapshot.sentenca.codigo).revision !== snapshot.localRevision) return fail(409, 'O arquivo local mudou. Nenhum envio foi realizado.');
        };
        try {
          validate();
          const access = settings.access(snapshot.server, snapshot.revision);
          const client = factory(access.rm, access.password, signal);
          const s = snapshot.sentenca;
          const current = await request(() => client.ler(s.coligada, s.aplicacao, s.codigo), signal);
          if ((current?.xml ?? null) !== snapshot.remote) return fail(409, 'A consulta remota mudou desde a preparação. Nada foi enviado; prepare e revise novamente.');
          validate();
          if (current) result.backup = backup(snapshot);
          const completa: Sentenca = { ...s, extras: { ...Object.fromEntries(EXTRAS.filter((k) => current?.sentenca.extras[k] !== undefined).map((k) => [k, current!.sentenca.extras[k]!])), ...s.extras } };
          const xml = montarXmlSentenca(completa, current !== undefined);
          validate();
          dispatched = true;
          await request(() => client.gravar(s.coligada, s.aplicacao, xml), signal);
          const after = await request(() => client.ler(s.coligada, s.aplicacao, s.codigo), signal);
          const dif = after ? diferencas(s, after.sentenca) : ['ausente depois da gravação'];
          if (dif.length) throw new Error('verification failed');
          result.state = 'verified'; result.message = `Sentença ${snapshot.action === 'create' ? 'criada' : 'atualizada'} no RM e conferida pelo que o RM devolveu.`;
        } catch (error) {
          if (dispatched) {
            uncertain = true; result.state = 'uncertain'; result.message = 'O envio pode ter sido aplicado, mas não foi possível confirmar o resultado. Não reenvie: confira o RM antes de reiniciar a sessão. Novos envios estão bloqueados.';
          } else {
            result.state = 'failed';
            const reason = error instanceof ProjectError ? error.message : 'Não foi possível revalidar a preparação.';
            result.message = reason.includes('Nenhum envio') ? reason : `${reason} Nenhum envio foi realizado.`;
          }
        }
        return { ...result };
      }, true);
    },

    invalidate() { plan = undefined; },
    discard(body: unknown) {
      const operation = str(shape(body, ['operation']).operation, 32);
      if (!/^[a-f0-9]{32}$/.test(operation)) return fail(400, 'Identificador de operação inválido.');
      if (plan?.operation === operation) plan = undefined;
      return { discarded: true };
    },
    status(operation: string) {
      if (!/^[a-f0-9]{32}$/.test(operation)) return fail(400, 'Identificador de operação inválido.');
      if (receipt?.operation === operation) return { ...receipt, server: { ...receipt.server } };
      if (plan?.operation === operation) {
        const metadata = { operation, codigo: plan.sentenca.codigo, path: plan.path, project: plan.project.root, server: { ...plan.target } };
        if (plan.expiresAt <= now()) return { ...metadata, state: 'failed' as const, message: 'Preparação expirada sem início do envio. Prepare novamente.' };
        return { ...metadata, state: 'prepared' as const, message: 'Preparação existente, sem confirmação de início do envio. Não reenvie automaticamente.' };
      }
      return fail(409, 'Operação não encontrada nesta sessão. Confira o RM antes de preparar um novo envio.');
    },
    close() { plan = undefined; closing.abort(); },
  };
}
