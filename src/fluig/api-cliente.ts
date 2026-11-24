import { serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { efeitoDaRequisicao, type EfeitoDaApi } from './api-catalogo.js';
import { login } from './session.js';

/**
 * Chama uma API do Fluig à mão, com a sessão da conexão cadastrada (a pessoa nunca informa credencial: o fluigctl abre a
 * sessão e manda o cookie). A chamada só sai para o endereço da própria conexão: o caminho começa em `/` e não escapa dele.
 */

export const METODOS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export type Metodo = (typeof METODOS)[number];

export const LIMITE_DO_CORPO_ENVIADO = 1024 * 1024;
export const LIMITE_DA_RESPOSTA = 2 * 1024 * 1024;
export const TEMPO_PADRAO_MS = 60_000;

/** O cabeçalho que a sessão ou o transporte controlam: a pessoa não os troca. */
const CABECALHOS_PROIBIDOS = new Set(['cookie', 'host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'te', 'expect', 'proxy-authorization']);

export interface RequisicaoApi {
  metodo: string;
  caminho: string;
  query?: ReadonlyArray<readonly [string, string]>;
  cabecalhos?: Readonly<Record<string, string>>;
  corpo?: string | undefined;
}

export interface RequisicaoMontada {
  metodo: Metodo;
  /** O caminho + a query, o que sai depois do endereço do servidor. */
  alvo: string;
  url: string;
  cabecalhos: Record<string, string>;
  corpo?: string;
  efeito: EfeitoDaApi;
}

export interface RespostaApi {
  status: number;
  statusTexto: string;
  ms: number;
  cabecalhos: Record<string, string>;
  tipo: string;
  corpo: string;
  bytes: number;
  cortado: boolean;
  binario: boolean;
}

const recusa = (msg: string): never => { throw new ErroFluigctl(msg, 2); };
const TEXTO = /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|soap\+xml|problem\+json)|.*[+/](json|xml)(;|$))/i;

/** Valida e monta a chamada; não faz rede. Quem escreve, mostra isto no `--dry-run`. */
export function montarRequisicao(server: Server, req: RequisicaoApi): RequisicaoMontada {
  return montarRequisicaoEm(serverUrl(server), req, efeitoDaRequisicao);
}

/** A mesma montagem para qualquer base: o Fluig e o RM só trocam o endereço, o efeito de cada chamada e o exemplo da mensagem. */
export function montarRequisicaoEm(base: string, req: RequisicaoApi, efeitoDe: (metodo: string, alvo: string) => EfeitoDaApi, exemplo = '/process-management/api/v2/requests'): RequisicaoMontada {
  const metodo = req.metodo.trim().toUpperCase();
  if (!(METODOS as readonly string[]).includes(metodo)) return recusa(`método "${req.metodo}" não é aceito (${METODOS.join(', ')})`);
  const caminho = req.caminho.trim();
  if (!caminho.startsWith('/') || caminho.startsWith('//') || /[\s\\\x00-\x1f\x7f]/.test(caminho) || /^\/[a-z][a-z0-9+.-]*:/i.test(caminho)) {
    return recusa(`o caminho começa em "/" (por exemplo ${exemplo}), sem endereço de servidor, espaço ou barra invertida: a chamada só vai para a conexão escolhida`);
  }
  const [semQuery = '', queryDoCaminho] = (() => { const i = caminho.indexOf('?'); return i < 0 ? [caminho] : [caminho.slice(0, i), caminho.slice(i + 1)]; })();
  if (semQuery.includes('#') || (queryDoCaminho ?? '').includes('#')) return recusa('o caminho não leva "#"');
  let segmentos: string[];
  try { segmentos = semQuery.split('/').map((s) => decodeURIComponent(s)); } catch { return recusa('o caminho tem uma codificação % inválida'); }
  if (segmentos.some((s) => s === '..' || s === '.' || s.includes('/'))) return recusa('o caminho não pode conter "." ou ".." como parte (nem codificado)');

  const params = new URLSearchParams(queryDoCaminho ?? '');
  for (const [k, v] of req.query ?? []) { if (k.trim() === '') continue; params.append(k.trim(), v); }
  // `?wsdl` é chave sem valor: o Fluig não aceita `wsdl=`.
  const textoQuery = [...params.entries()].map(([k, v]) => (v === '' && k.toLowerCase() === 'wsdl' ? 'wsdl' : `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)).join('&');
  const alvo = semQuery + (textoQuery ? `?${textoQuery}` : '');
  const url = base + alvo;
  if (new URL(url).origin !== new URL(base).origin) return recusa('o caminho aponta para fora da conexão');

  const cabecalhos: Record<string, string> = {};
  for (const [nome, valor] of Object.entries(req.cabecalhos ?? {})) {
    const n = nome.trim();
    if (n === '') continue;
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(n)) return recusa(`nome de cabeçalho inválido: ${n.slice(0, 40)}`);
    if (/[\r\n\x00]/.test(valor)) return recusa(`o valor do cabeçalho ${n} tem quebra de linha`);
    if (CABECALHOS_PROIBIDOS.has(n.toLowerCase())) return recusa(`o cabeçalho ${n} é do fluigctl (a sessão da conexão), não é enviado por aqui`);
    cabecalhos[n] = valor;
  }

  const temCorpo = req.corpo !== undefined && req.corpo !== '';
  if (temCorpo && (metodo === 'GET' || metodo === 'HEAD')) return recusa(`${metodo} não leva corpo`);
  if (temCorpo && Buffer.byteLength(req.corpo!) > LIMITE_DO_CORPO_ENVIADO) return recusa('o corpo passa de 1 MB');
  if (temCorpo && !Object.keys(cabecalhos).some((n) => n.toLowerCase() === 'content-type')) {
    const t = req.corpo!.trimStart();
    cabecalhos['Content-Type'] = t.startsWith('{') || t.startsWith('[') ? 'application/json' : t.startsWith('<') ? 'text/xml; charset=utf-8' : 'text/plain; charset=utf-8';
  }
  if (!Object.keys(cabecalhos).some((n) => n.toLowerCase() === 'accept')) cabecalhos['Accept'] = 'application/json, text/xml;q=0.9, */*;q=0.5';

  return { metodo: metodo as Metodo, alvo, url, cabecalhos, ...(temCorpo ? { corpo: req.corpo! } : {}), efeito: efeitoDe(metodo, alvo) };
}

async function lerLimitado(resposta: Response, limite: number): Promise<{ bytes: Uint8Array; total: number; cortado: boolean }> {
  const leitor = resposta.body?.getReader();
  if (!leitor) return { bytes: new Uint8Array(), total: 0, cortado: false };
  const partes: Uint8Array[] = [];
  let guardado = 0, total = 0, cortado = false;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (guardado < limite) {
      const resta = limite - guardado;
      partes.push(value.byteLength > resta ? value.subarray(0, resta) : value);
      guardado += Math.min(value.byteLength, resta);
    }
    if (total > limite) { cortado = true; await leitor.cancel(); break; }
  }
  return { bytes: Buffer.concat(partes), total, cortado };
}

/** Abre a sessão e envia. Nunca devolve o cookie (nem o `Set-Cookie` do servidor). */
export async function executarRequisicao(server: Server, senha: string, montada: RequisicaoMontada, opcoes: { tempoMs?: number; sinal?: AbortSignal } = {}): Promise<RespostaApi> {
  const base = serverUrl(server);
  return enviarRequisicao(base, montada, async (sinal, tempo) => {
    try { return { cookie: await login(base, server.username, senha, sinal) }; }
    catch (erro) {
      if (erro instanceof ErroFluigctl) throw erro;
      throw tempo.aborted ? new ErroFluigctl(`o servidor não respondeu em ${Math.round((opcoes.tempoMs ?? TEMPO_PADRAO_MS) / 1000)} s`, 7) : new ErroFluigctl(`não consegui abrir a sessão em ${base}: ${(erro as Error).message}`, 7);
    }
  }, opcoes);
}

/** Envia a chamada montada; `acesso` devolve os cabeçalhos de autenticação (o cookie do Fluig, o Basic do RM). Nunca devolve o `Set-Cookie`. */
export async function enviarRequisicao(base: string, montada: RequisicaoMontada, acesso: (sinal: AbortSignal, tempo: AbortSignal) => Promise<Record<string, string>>, opcoes: { tempoMs?: number; sinal?: AbortSignal } = {}): Promise<RespostaApi> {
  const tempo = AbortSignal.timeout(opcoes.tempoMs ?? TEMPO_PADRAO_MS);
  const sinal = opcoes.sinal ? AbortSignal.any([tempo, opcoes.sinal]) : tempo;
  const tempoEsgotado = (): ErroFluigctl => new ErroFluigctl(`o servidor não respondeu em ${Math.round((opcoes.tempoMs ?? TEMPO_PADRAO_MS) / 1000)} s`, 7);
  const autenticacao = await acesso(sinal, tempo);
  const inicio = performance.now();
  let resposta: Response;
  try {
    resposta = await fetch(montada.url, {
      method: montada.metodo,
      headers: { ...montada.cabecalhos, ...autenticacao },
      ...(montada.corpo !== undefined ? { body: montada.corpo } : {}),
      redirect: 'manual',
      signal: sinal,
    });
  } catch (erro) {
    if (tempo.aborted) throw tempoEsgotado();
    throw new ErroFluigctl(`não consegui falar com ${base}: ${(erro as Error).message}`, 7);
  }
  const tipo = resposta.headers.get('content-type') ?? '';
  const lido = await lerLimitado(resposta, LIMITE_DA_RESPOSTA);
  const ms = Math.round(performance.now() - inicio);
  const cabecalhos: Record<string, string> = {};
  resposta.headers.forEach((v, k) => { if (k.toLowerCase() !== 'set-cookie') cabecalhos[k] = v; });
  const binario = tipo !== '' && !TEXTO.test(tipo);
  return {
    status: resposta.status, statusTexto: resposta.statusText, ms, cabecalhos, tipo,
    corpo: binario ? '' : new TextDecoder('utf-8', { fatal: false }).decode(lido.bytes),
    bytes: lido.total, cortado: lido.cortado, binario,
  };
}
