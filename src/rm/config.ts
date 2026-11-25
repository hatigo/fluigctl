import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { configPath, envFilePath, leDoArquivo, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';

export const DATASERVER_SENTENCAS = 'GlbConsSqlData';

export interface ServidorRm {
  url: string;
  username: string;
  passwordEnv: string;
  dataServer?: string;
  prod?: boolean;
}

export interface ConfigRm {
  version: 1;
  rms: Record<string, ServidorRm>;
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

export function rmConfigPath(): string {
  return join(dirname(configPath()), 'rm.json');
}

export function defaultRmPasswordEnv(nome: string): string {
  return `RM_${nome.toUpperCase().replace(/-/g, '_')}_PASSWORD`;
}

export function loadRmConfig(caminho: string = rmConfigPath()): ConfigRm {
  let bruto: string;
  try {
    bruto = readFileSync(caminho, 'utf8');
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, rms: {} };
    throw erro;
  }
  try {
    const lido = JSON.parse(bruto) as Partial<ConfigRm>;
    return { version: 1, rms: lido.rms ?? {} };
  } catch (erro) {
    throw new ErroFluigctl(`${caminho} não é JSON válido: ${(erro as Error).message}`, 3);
  }
}

export function saveRmConfig(config: ConfigRm, caminho: string = rmConfigPath()): void {
  mkdirSync(dirname(caminho), { recursive: true, mode: 0o700 });
  const tmp = `${caminho}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  renameSync(tmp, caminho);
  chmodSync(caminho, 0o600);
}

/** O endereço do wsDataServer, sem `/MEX`, sem `?wsdl` e sem usuário ou senha embutidos. */
export function validarUrlRm(bruta: string): string {
  let url: URL;
  try {
    url = new URL(bruta);
  } catch {
    throw new ErroFluigctl(`URL do RM inválida: ${bruta}`, 2);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ErroFluigctl('a URL do RM deve começar com http:// ou https://', 2);
  }
  if (url.username || url.password) {
    throw new ErroFluigctl('a URL do RM não deve conter usuário nem senha', 2);
  }
  if (url.search || url.hash || /\/MEX\/?$/i.test(url.pathname)) {
    throw new ErroFluigctl('informe a URL do wsDataServer sem /MEX, sem ?wsdl e sem parâmetros', 2);
  }
  return url.toString().replace(/\/+$/, '');
}

export function addRm(
  config: ConfigRm,
  nome: string,
  entrada: { url: string; username: string; passwordEnv?: string; dataServer?: string; prod?: boolean },
): ConfigRm {
  if (!SLUG.test(nome)) {
    throw new ErroFluigctl(`nome de RM inválido: "${nome}". Use minúsculas, números e hífen (ex.: cetenco-hml).`, 2);
  }
  if (config.rms[nome]) {
    throw new ErroFluigctl(`o RM "${nome}" já existe. Remova-o antes de recadastrar.`, 2);
  }
  if (!entrada.username) throw new ErroFluigctl('informe o usuário do RM', 2);

  const servidor: ServidorRm = {
    url: validarUrlRm(entrada.url),
    username: entrada.username,
    passwordEnv: entrada.passwordEnv ?? defaultRmPasswordEnv(nome),
    ...(entrada.dataServer && entrada.dataServer !== DATASERVER_SENTENCAS ? { dataServer: entrada.dataServer } : {}),
    ...(entrada.prod ? { prod: true } : {}),
  };
  return { version: 1, rms: { ...config.rms, [nome]: servidor } };
}

export function removeRm(config: ConfigRm, nome: string): ConfigRm {
  if (!config.rms[nome]) throw new ErroFluigctl(`o RM "${nome}" não está cadastrado.`, 3);
  const rms = { ...config.rms };
  delete rms[nome];
  return { version: 1, rms };
}

export function setProdRm(config: ConfigRm, nome: string, prod: boolean): ConfigRm {
  const atual = config.rms[nome];
  if (!atual) throw new ErroFluigctl(`o RM "${nome}" não está cadastrado.`, 3);
  const { prod: _antes, ...resto } = atual;
  return { version: 1, rms: { ...config.rms, [nome]: { ...resto, ...(prod ? { prod: true } : {}) } } };
}

export function listRms(config: ConfigRm): string {
  const nomes = Object.keys(config.rms).sort();
  if (nomes.length === 0) return 'nenhum RM cadastrado. Use "fluigctl rm add".';
  const largura = Math.max(...nomes.map((n) => n.length));
  return nomes
    .map((nome) => {
      const r = config.rms[nome]!;
      return `${nome.padEnd(largura)}  ${r.url}  ${r.username}  ${r.passwordEnv}${r.prod ? '  PRODUÇÃO' : ''}`;
    })
    .join('\n');
}

export function resolveRm(config: ConfigRm, nome: string): ServidorRm {
  const rm = config.rms[nome];
  if (!rm) {
    const lista = Object.keys(config.rms).join(', ') || '(nenhum cadastrado)';
    throw new ErroFluigctl(`o RM "${nome}" não está cadastrado. Disponíveis: ${lista}`, 3);
  }
  return comProducaoDoIrmao(config, nome, rm);
}

/** host:porta de uma URL, sem diferenciar maiúsculas e com a porta padrão: duas entradas para o mesmo serviço têm a mesma chave. */
export function chaveDoServico(url: string): string | undefined {
  try {
    const u = new URL(url);
    return `${u.hostname.toLowerCase()}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`;
  } catch { return undefined; }
}

/**
 * Um RM cadastrado duas vezes (um alias sem `prod`, outro com) é produção nos dois: o portão de produção não pode
 * depender de qual nome a pessoa digitou. Compara host e porta; um IP no lugar do nome não se resolve sem DNS.
 */
function comProducaoDoIrmao(config: ConfigRm, nome: string, rm: ServidorRm): ServidorRm {
  if (rm.prod) return rm;
  const chave = chaveDoServico(rm.url);
  if (chave === undefined) return rm;
  const irmaoProd = Object.entries(config.rms).some(([outro, o]) => outro !== nome && o.prod && chaveDoServico(o.url) === chave);
  return irmaoProd ? { ...rm, prod: true } : rm;
}

/** Variável de ambiente primeiro, depois o arquivo de senhas do fluigctl. Nada aqui imprime a senha. */
export function resolveRmPassword(rm: ServidorRm, envPath: string = envFilePath()): string {
  const doAmbiente = process.env[rm.passwordEnv];
  if (doAmbiente) return doAmbiente;
  const doArquivo = leDoArquivo(envPath, rm.passwordEnv);
  if (doArquivo) return doArquivo;
  throw new ErroFluigctl(
    `não encontrei a senha do RM: a variável ${rm.passwordEnv} não está definida e ${envPath} não a contém. ` +
      `Defina-a com: fluigctl rm password <nome>`,
    4,
  );
}

/** O porteiro de produção trabalha com `Server`; este é o equivalente do RM, só com o que ele usa. */
export function comoServidorParaPorteiro(rm: ServidorRm): Server {
  const url = new URL(rm.url);
  const ssl = url.protocol === 'https:';
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : ssl ? 443 : 80,
    ssl,
    username: rm.username,
    companyId: 0,
    userCode: '',
    passwordEnv: rm.passwordEnv,
    ...(rm.prod ? { prod: true } : {}),
  };
}
