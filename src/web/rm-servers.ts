import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { configPath } from '../config.js';
import { atualizarConteudoEnv } from '../env-file.js';
import { leDoArquivo } from '../config.js';
import { defaultRmPasswordEnv, DATASERVER_SENTENCAS, validarUrlRm, type ConfigRm, type ServidorRm } from '../rm/config.js';
import { criarClienteRm } from '../rm/dataserver.js';
import { directories, envName, fail, object, regular, slug, text } from './servers.js';
import { ProjectError } from './project.js';

export interface RmProbeResult { ok: boolean; consultas: number }
export type RmProbe = (rm: ServidorRm, password: string, signal: AbortSignal) => Promise<RmProbeResult>;

export interface RmServerOptions {
  /** Backend-only seams. Never accepted from HTTP. */
  directory?: string;
  probe?: RmProbe;
  rename?: typeof renameSync;
}

const defaultProbe: RmProbe = async (rm, password, signal) => {
  const linhas = await criarClienteRm(rm, password, fetch, signal).listar({ coligada: 0, aplicacao: 'T', prefixo: '00.' });
  return { ok: true, consultas: linhas.length };
};

function normalizedUrl(value: unknown): string {
  if (!text(value, 2048)) return fail(400, 'URL do RM inválida. Informe o endereço do wsDataServer.');
  try { return validarUrlRm(value); }
  catch (error) { return fail(400, (error as Error).message); }
}

function parseConfig(bytes: Buffer | null): ConfigRm {
  if (!bytes) return { version: 1, rms: {} };
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!object(value) || value.version !== 1 || !object(value.rms)) throw new Error();
    for (const [name, s] of Object.entries(value.rms)) {
      if (!slug(name) || !object(s) || !text(s.url, 2048) || !text(s.username) || !envName(s.passwordEnv) || (s.prod !== undefined && typeof s.prod !== 'boolean') || (s.dataServer !== undefined && !text(s.dataServer, 80))) throw new Error();
      validarUrlRm(s.url);
    }
    return value as unknown as ConfigRm;
  } catch { return fail(409, 'Cadastro de RM inválido. Corrija a configuração pelo terminal antes de continuar.'); }
}

/** Cadastro de servidores RM da web: mesma política do cadastro Fluig (revisão, duas gravações, produção só no terminal). */
export function rmSettings(options: RmServerOptions = {}) {
  const directory = resolve(options.directory ?? dirname(configPath()));
  const configFile = join(directory, 'rm.json'), envFile = join(directory, 'env'), fluigFile = join(directory, 'servers.json');
  const key = randomBytes(32);
  const probe = options.probe ?? defaultProbe, rename = options.rename ?? renameSync;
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
    if (revision !== state.revision) fail(409, 'O cadastro ou as credenciais mudaram. Recarregue os servidores RM e revise os campos antes de tentar novamente.');
    return state;
  }
  function list() {
    const state = snapshot();
    return { revision: state.revision, servers: Object.entries(state.value.rms).sort(([a], [b]) => a.localeCompare(b)).map(([name, s]) => ({
      name, url: s.url, username: s.username, passwordEnv: s.passwordEnv, prod: !!s.prod,
    })) };
  }
  function fluigEnvNames(): string[] {
    try {
      const bytes = regular(fluigFile);
      if (!bytes) return [];
      const lido: unknown = JSON.parse(bytes.toString('utf8'));
      return object(lido) && object(lido.servers) ? Object.values(lido.servers).map((s) => (object(s) ? String(s.passwordEnv) : '')) : [];
    } catch { return []; }
  }

  function input(body: unknown, state: Snapshot) {
    if (!object(body) || Object.keys(body).some((k) => !['revision', 'mode', 'name', 'url', 'username', 'passwordEnv', 'prod', 'password'].includes(k))) return fail(400, 'Campos de servidor RM inválidos.');
    if (!slug(body.name)) return fail(400, 'Nome inválido: use só minúsculas, números e hífen, começando por letra ou número (ex.: exemplo-hml).');
    if (!['create', 'edit'].includes(String(body.mode))) return fail(400, 'Operação inválida.');
    if (!text(body.username)) return fail(400, 'Informe o usuário do RM.');
    if (body.prod !== undefined && typeof body.prod !== 'boolean') return fail(400, 'Campo de produção inválido.');
    if (body.passwordEnv !== undefined && !envName(body.passwordEnv)) return fail(400, 'Variável de senha inválida: use letras maiúsculas, números e sublinhado (ex.: RM_EXEMPLO_HML_PASSWORD).');
    if (body.password !== undefined && !text(body.password, 4096)) return fail(400, 'Senha inválida: não pode ter quebra de linha.');
    const name = body.name;
    const old = Object.hasOwn(state.value.rms, name) ? state.value.rms[name] : undefined;
    if (body.mode === 'create' && old) return fail(409, 'Já existe um servidor RM com esse nome.');
    if (body.mode === 'edit' && !old) return fail(404, 'Servidor RM não encontrado.');
    const url = normalizedUrl(body.url);
    const knownProd = Object.values(state.value.rms).some((s) => s.prod && s.url === url);
    if ((old?.prod || knownProd) && body.prod === false) return fail(403, 'Produção não pode ser desmarcada pela interface web. Use o terminal.');
    const rm: ServidorRm = {
      url, username: body.username,
      passwordEnv: body.passwordEnv as string | undefined ?? old?.passwordEnv ?? defaultRmPasswordEnv(name),
      ...(old?.dataServer && old.dataServer !== DATASERVER_SENTENCAS ? { dataServer: old.dataServer } : {}),
      ...((old?.prod || knownProd || body.prod) ? { prod: true } : {}),
    };
    const password = body.password as string | undefined;
    let env = state.env;
    if (password !== undefined) {
      if (Object.entries(state.value.rms).some(([n, s]) => n !== name && s.passwordEnv === rm.passwordEnv) || fluigEnvNames().includes(rm.passwordEnv)) return fail(409, 'A referência de senha é compartilhada. Escolha uma variável exclusiva antes de substituir a senha.');
      if (process.env[rm.passwordEnv] && process.env[rm.passwordEnv] !== password) return fail(409, 'Uma variável do processo prevalece sobre a senha do arquivo. Ajuste-a pelo terminal ou use outra referência.');
      try { env = Buffer.from(atualizarConteudoEnv(state.env?.toString('utf8') ?? '', rm.passwordEnv, password).conteudo); }
      catch { return fail(400, 'Senha não representável no arquivo: não use quebra de linha nem os dois tipos de aspas juntos.'); }
    }
    let credential: string;
    try { credential = password ?? process.env[rm.passwordEnv] ?? leDoArquivo(envFile, rm.passwordEnv) ?? ''; }
    catch { credential = ''; }
    if (!credential) return fail(400, 'Senha indisponível. Informe uma senha ou configure a referência no ambiente/arquivo de senhas do fluigctl.');
    return { name, rm, credential, env, mode: body.mode };
  }

  function persist(before: Snapshot, config: ConfigRm, env: Buffer | null) {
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
      let result: RmProbeResult;
      try { result = await probe(candidate.rm, candidate.credential, AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])); }
      catch (error) {
        if (error instanceof ProjectError) throw error;
        return fail(502, 'Não foi possível validar o acesso ao RM. Confira URL, VPN, usuário, senha e permissão no GlbConsSqlData. Nenhuma alteração foi gravada.');
      }
      if (!result.ok) return fail(502, 'O RM não confirmou o acesso. Nenhuma alteração foi gravada.');
      fresh(state.revision);
      if (save) {
        const config: ConfigRm = { version: 1, rms: { ...state.value.rms, [candidate.name]: candidate.rm } };
        persist(state, config, candidate.env);
      }
      return { ok: true, saved: save, consultas: result.consultas, prod: !!candidate.rm.prod };
    } catch (error) {
      if (error instanceof ProjectError) throw error;
      return fail(500, 'Falha local ao acessar o cadastro. Confira permissões e espaço em disco pelo terminal.');
    } finally { busy = false; }
  }

  function destination(name: unknown, revision: unknown) {
    const state = fresh(revision);
    if (!slug(name)) return fail(400, 'Servidor RM inválido.');
    const s = Object.hasOwn(state.value.rms, name) ? state.value.rms[name] : undefined;
    if (!s) return fail(404, 'Servidor RM não encontrado.');
    const prod = !!s.prod || Object.values(state.value.rms).some((other) => other.prod && other.url === s.url);
    const rm: ServidorRm = { ...s, ...(prod ? { prod: true } : {}) };
    return { rm, validate: () => { fresh(revision); } };
  }
  function access(name: unknown, revision: unknown) {
    const { rm, validate } = destination(name, revision);
    const password = process.env[rm.passwordEnv] ?? leDoArquivo(envFile, rm.passwordEnv);
    if (!password) return fail(400, 'Senha indisponível. Configure a credencial pelo cadastro RM ou pelo terminal antes de consultar.');
    // Backend-only access. Never serialize this object or pass it to an HTTP reply.
    return { rm, password, validate };
  }
  return { list, destination, access, test: (body: unknown) => run(body, false), save: (body: unknown) => run(body, true), close: () => controller.abort() };
}
