import { createHmac, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, parse, resolve, sep } from 'node:path';
import { configPath, resolvePassword, serverUrl, type Config, type Server } from '../config.js';
import { addServer, defaultPasswordEnv } from '../commands/server.js';
import { testServer } from '../commands/server-test.js';
import { atualizarConteudoEnv } from '../env-file.js';
import { ProjectError } from './project.js';

export interface ServerOptions {
  /** Backend-only seams. Never accepted from HTTP. */
  configFile?: string;
  probe?: typeof testServer;
  rename?: typeof renameSync;
}

export const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
export const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export const text = (value: unknown, limit = 256): value is string => typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
export const slug = (value: unknown): value is string => text(value, 80) && value !== 'constructor' && /^[a-z0-9][a-z0-9-]*$/.test(value);
export const envName = (value: unknown): value is string => text(value, 160) && /^[A-Z_][A-Z0-9_]*$/.test(value);

function host(value: unknown): string {
  if (!text(value) || /[\s/@?#\\]/.test(value) || (value.includes(':') && !/^\[[0-9a-fA-F:.]+\]$/.test(value))) return fail(400, 'Host inválido. Informe somente o nome ou IP, sem protocolo, porta ou caminho.');
  try {
    const url = new URL(`http://${value}`);
    if (url.port || url.username || url.password || url.pathname !== '/' || !url.hostname) throw new Error();
    return url.hostname.toLowerCase().replace(/\.$/, '');
  } catch { return fail(400, 'Host inválido. Informe somente o nome ou IP, sem protocolo, porta ou caminho.'); }
}

export function regular(path: string): Buffer | null {
  // Configuration is outside the project, but must not follow credential symlinks.
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) return fail(409, 'Configuração insegura ou grande demais. Corrija pelo terminal.');
    return readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function directories(path: string): void {
  let current = parse(path).root;
  for (const part of path.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    try { if (!lstatSync(current).isDirectory()) fail(409, 'A pasta de configuração contém um link ou não é uma pasta.'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}

function parseConfig(bytes: Buffer | null): Config {
  if (!bytes) return { version: 1, servers: {} };
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!object(value) || value.version !== 1 || !object(value.servers)) throw new Error();
    for (const [name, s] of Object.entries(value.servers)) {
      if (!slug(name) || !object(s) || !text(s.host) || !Number.isInteger(s.port) || Number(s.port) < 1 || Number(s.port) > 65535 || typeof s.ssl !== 'boolean' || !text(s.username) || !envName(s.passwordEnv) || !Number.isSafeInteger(s.companyId) || Number(s.companyId) < 1 || !text(s.userCode) || (s.prod !== undefined && typeof s.prod !== 'boolean')) throw new Error();
      host(s.host);
    }
    return value as unknown as Config;
  } catch { return fail(409, 'Cadastro inválido. Corrija a configuração pelo terminal antes de continuar.'); }
}

/** Small, finite interface: all credential, revision and two-file write policy lives here. */
export function serverSettings(options: ServerOptions = {}) {
  const configFile = resolve(options.configFile ?? configPath());
  const directory = dirname(configFile), envFile = join(directory, 'env');
  const key = randomBytes(32);
  const probe = options.probe ?? testServer, rename = options.rename ?? renameSync;
  const controller = new AbortController();
  let busy = false, poisoned = false;

  function snapshot() {
    if (poisoned) fail(503, 'Falha ao compensar gravação. Confira cadastro e senhas no terminal e reinicie a interface.');
    if (controller.signal.aborted) fail(503, 'A sessão está encerrando.');
    directories(directory);
    const config = regular(configFile), env = regular(envFile);
    try { if (env) new TextDecoder('utf-8', { fatal: true }).decode(env); }
    catch { return fail(409, 'O arquivo de senhas não é UTF-8 válido. Corrija pelo terminal.'); }
    const revision = createHmac('sha256', key).update(JSON.stringify([config?.toString('base64') ?? null, env?.toString('base64') ?? null])).digest('hex');
    return { config, env, revision, value: parseConfig(config) };
  }
  type Snapshot = ReturnType<typeof snapshot>;
  function fresh(revision: unknown): Snapshot {
    const state = snapshot();
    if (revision !== state.revision) fail(409, 'O cadastro ou as credenciais mudaram. Recarregue os servidores e revise os campos antes de tentar novamente.');
    return state;
  }
  function list() {
    const state = snapshot();
    return { revision: state.revision, servers: Object.entries(state.value.servers).sort(([a], [b]) => a.localeCompare(b)).map(([name, s]) => ({
      name, host: s.host, port: s.port, ssl: s.ssl, username: s.username,
      companyId: s.companyId, userCode: s.userCode, passwordEnv: s.passwordEnv,
      prod: !!s.prod, url: serverUrl(s),
    })) };
  }

  function input(body: unknown, state: Snapshot) {
    if (!object(body) || Object.keys(body).some((k) => !['revision', 'mode', 'name', 'host', 'port', 'ssl', 'username', 'passwordEnv', 'prod', 'password'].includes(k))) return fail(400, 'Campos de servidor inválidos.');
    if (!slug(body.name) || !['create', 'edit'].includes(String(body.mode)) || typeof body.ssl !== 'boolean' || !Number.isInteger(body.port) || Number(body.port) < 1 || Number(body.port) > 65535 || !text(body.username) || (body.prod !== undefined && typeof body.prod !== 'boolean') || (body.passwordEnv !== undefined && !envName(body.passwordEnv)) || (body.password !== undefined && !text(body.password, 4096))) return fail(400, 'Campos de servidor inválidos.');
    const name = body.name;
    const old = Object.hasOwn(state.value.servers, name) ? state.value.servers[name] : undefined;
    if (body.mode === 'create' && old) return fail(409, 'Já existe um servidor com esse nome.');
    if (body.mode === 'edit' && !old) return fail(404, 'Servidor não encontrado.');
    const normalizedHost = host(body.host);
    const knownProd = Object.values(state.value.servers).some((s) => s.prod && host(s.host) === normalizedHost && s.port === body.port && s.ssl === body.ssl);
    if ((old?.prod || knownProd) && body.prod === false) return fail(403, 'Produção não pode ser desmarcada pela interface web. Use o terminal.');
    const server: Server = {
      host: normalizedHost, port: Number(body.port), ssl: body.ssl, username: body.username,
      companyId: old?.companyId ?? 1, userCode: old?.userCode ?? body.username,
      passwordEnv: body.passwordEnv as string | undefined ?? old?.passwordEnv ?? defaultPasswordEnv(name),
      ...((old?.prod || knownProd || body.prod) ? { prod: true } : {}),
    };
    const password = body.password as string | undefined;
    let env = state.env;
    if (password !== undefined) {
      if (Object.entries(state.value.servers).some(([n, s]) => n !== name && s.passwordEnv === server.passwordEnv)) return fail(409, 'A referência de senha é compartilhada. Escolha uma variável exclusiva antes de substituir a senha.');
      if (process.env[server.passwordEnv] && process.env[server.passwordEnv] !== password) return fail(409, 'Uma variável do processo prevalece sobre a senha do arquivo. Ajuste-a pelo terminal ou use outra referência.');
      try { env = Buffer.from(atualizarConteudoEnv(state.env?.toString('utf8') ?? '', server.passwordEnv, password).conteudo); }
      catch { return fail(400, 'Senha não representável no arquivo: não use quebra de linha nem os dois tipos de aspas juntos.'); }
    }
    let credential: string;
    try { credential = password ?? resolvePassword(server, envFile, false); }
    catch { return fail(400, 'Senha indisponível. Informe uma senha ou configure a referência no ambiente/arquivo de senhas do fluigctl.'); }
    return { name, server, credential, env, mode: body.mode };
  }

  function persist(before: Snapshot, config: Config, env: Buffer | null) {
    fresh(before.revision);
    const serialized = JSON.stringify(config, null, 2) + '\n';
    if (Buffer.byteLength(serialized) > 1024 * 1024 || (env && env.length > 1024 * 1024)) return fail(413, 'Cadastro ou arquivo de senhas excederia 1 MiB. Nada foi gravado.');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const lock = join(directory, '.web-servers-lock');
    try { mkdirSync(lock, { mode: 0o700 }); }
    catch { return fail(409, 'Outro cadastro está sendo gravado. Tente novamente; se a sessão anterior caiu, confira o lock pelo terminal.'); }
    const files: string[] = [];
    const stage = (content: Buffer | string) => {
      const path = join(directory, `.web-servers-${randomBytes(16).toString('hex')}`);
      files.push(path);
      writeFileSync(path, content, { mode: 0o600, flag: 'wx' });
      return path;
    };
    try {
      fresh(before.revision);
      const configTmp = stage(serialized);
      const changeEnv = env !== before.env;
      const envTmp = changeEnv && env ? stage(env) : undefined;
      const rollback = changeEnv && before.env ? stage(before.env) : undefined;
      // Staging can take time: check again immediately before the first effect.
      fresh(before.revision);
      if (envTmp) rename(envTmp, envFile);
      try { rename(configTmp, configFile); }
      catch {
        if (envTmp) {
          try {
            if (!regular(envFile)?.equals(env!)) throw new Error();
            if (rollback) rename(rollback, envFile);
            else rmSync(envFile);
          } catch { poisoned = true; return fail(503, 'Falha parcial ao gravar cadastro e compensar senha. Confira ambos pelo terminal e reinicie a interface.'); }
        }
        return fail(500, 'Não foi possível gravar o cadastro. A senha anterior foi preservada.');
      }
    } finally {
      for (const path of files) rmSync(path, { force: true });
      rmSync(lock, { recursive: true, force: true });
    }
  }

  async function run(body: unknown, save: boolean) {
    if (busy) return fail(409, 'Há um teste/cadastro em andamento. Aguarde antes de tentar novamente.');
    busy = true;
    try {
      if (!object(body)) return fail(400, 'Corpo inválido.');
      const state = fresh(body.revision), candidate = input(body, state);
      let result;
      try { result = await probe(candidate.server, candidate.credential, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])); }
      catch { return fail(502, 'Não foi possível validar login, sessão e usuário. Confira credenciais, endereço, TLS e conectividade. Nenhuma alteração foi gravada.'); }
      // Never reflect arbitrary network errors, response bodies, cookies or divergence strings.
      if (!result.pingOk || !Number.isSafeInteger(result.companyId) || result.companyId < 1 || !text(result.userCode)) return fail(502, 'O servidor não confirmou sessão e identidade válidas. Nenhuma alteração foi gravada.');
      fresh(state.revision);
      const server = { ...candidate.server, companyId: result.companyId, userCode: result.userCode };
      if (save) {
        const config = candidate.mode === 'create' ? addServer(state.value, candidate.name, server) : { ...state.value, servers: { ...state.value.servers, [candidate.name]: server } };
        persist(state, config, candidate.env);
      }
      return { ok: true, saved: save, companyId: server.companyId, userCode: server.userCode, prod: !!server.prod };
    } catch (error) {
      if (error instanceof ProjectError) throw error;
      return fail(500, 'Falha local ao acessar o cadastro. Confira permissões e espaço em disco pelo terminal.');
    } finally { busy = false; }
  }
  function destination(name: unknown, revision: unknown) {
    const state = fresh(revision);
    if (!slug(name)) return fail(400, 'Servidor inválido.');
    const s = Object.hasOwn(state.value.servers, name) ? state.value.servers[name] : undefined;
    if (!s) return fail(404, 'Servidor não encontrado.');
    const normalizedHost = host(s.host);
    const prod = !!s.prod || Object.values(state.value.servers).some((other) => other.prod && host(other.host) === normalizedHost && other.port === s.port && other.ssl === s.ssl);
    const server: Server = { host: normalizedHost, port: s.port, ssl: s.ssl, username: s.username,
      companyId: s.companyId, userCode: s.userCode, passwordEnv: s.passwordEnv,
      ...(s.passwordCmd ? { passwordCmd: s.passwordCmd } : {}), ...(prod ? { prod: true } : {}) };
    return { server, validate: () => { fresh(revision); } };
  }
  function access(name: unknown, revision: unknown) {
    const { server, validate } = destination(name, revision);
    let password: string;
    try { password = resolvePassword(server, envFile, false); }
    catch { return fail(400, 'Senha indisponível. Configure a credencial pelo cadastro/terminal antes de consultar o catálogo.'); }
    // Backend-only access. Never serialize this object or pass it to an HTTP reply.
    return { server, password, validate };
  }
  return { list, destination, access, test: (body: unknown) => run(body, false), save: (body: unknown) => run(body, true), close: () => controller.abort() };
}
