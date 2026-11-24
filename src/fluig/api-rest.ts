import { serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { login } from './session.js';

/**
 * Chamada autenticada a uma rota REST do Fluig com o cookie do login do portal — o que a tela usa. Serve ao
 * `api get|post` (o escape hatch) e às rotas do `process-management/api/v2` e do `/ecm/api/rest` que os
 * comandos de processo chamam.
 *
 * Duas armadilhas que vieram do fluig-mcp:
 * - sessão recusada não é erro HTTP: o Fluig responde 200 com a página de login (ou o desvio SAML do Fluig
 *   Identity). Uma escrita que olhasse só o status tomaria isso por sucesso, então a página de login vira erro 4;
 * - o caminho é sempre relativo ao servidor cadastrado. Um caminho com esquema ou host (`//outro`, `https://`)
 *   mandaria o cookie da sessão para outro lugar, e é recusado antes de abrir a sessão.
 */

export interface RespostaApi {
  status: number;
  tipo: string;
  texto: string;
}

export interface PedidoApi {
  metodo: 'GET' | 'POST' | 'DELETE' | 'PUT';
  caminho: string;
  corpo?: string;
  /** `content-type` do corpo; padrão `application/json`. */
  tipoDoCorpo?: string;
  accept?: string;
}

/** O que toca o servidor; os testes trocam por um falso. */
export type ChamadaApi = (p: PedidoApi) => Promise<RespostaApi>;

/** Recusa o caminho que sairia do servidor cadastrado e devolve-o normalizado (com a barra inicial). */
export function caminhoDaApi(caminho: string): string {
  const c = caminho.trim();
  if (c === '' || /^[a-z][a-z0-9+.-]*:/i.test(c) || c.startsWith('//') || /[\s\\]/.test(c.split('?')[0]!)) {
    throw new ErroFluigctl(`caminho inválido: "${caminho}". Use o caminho no servidor, como /api/public/ecm/dataset/datasets ou /process-management/api/v2/processes`, 2);
  }
  return c.startsWith('/') ? c : `/${c}`;
}

/** A página de login (ou o desvio SAML) no lugar da resposta: a sessão não valeu. */
export function ehPaginaDeLogin(status: number, tipo: string, texto: string): boolean {
  if (status === 401) return true;
  const corpo = texto.trimStart();
  const html = /text\/html/i.test(tipo) || /^<(!doctype\s+html|html|head|body|form)\b/i.test(corpo);
  return html && /<form\b[^>]*(SAMLRequest|j_security_check|login\.do)|name=["'](SAMLRequest|j_username)["']|<title>\s*Login/i.test(corpo);
}

/** Uma sessão por comando: o login é feito na primeira chamada e reaproveitado nas seguintes. */
export function apiDoServidor(server: Server, senha: string): ChamadaApi {
  const url = serverUrl(server);
  let cookie: Promise<string> | undefined;
  return async (p) => {
    const caminho = caminhoDaApi(p.caminho);
    const headers: Record<string, string> = { cookie: await (cookie ??= login(url, server.username, senha)), accept: p.accept ?? 'application/json' };
    if (p.corpo !== undefined) headers['content-type'] = p.tipoDoCorpo ?? 'application/json';
    const r = await fetch(`${url}${caminho}`, { method: p.metodo, headers, redirect: 'manual', ...(p.corpo === undefined ? {} : { body: p.corpo }) });
    const texto = await r.text();
    const tipo = r.headers.get('content-type') ?? '';
    if (ehPaginaDeLogin(r.status, tipo, texto)) {
      throw new ErroFluigctl(`${p.metodo} ${caminho.split('?')[0]}: o servidor devolveu a página de login, a sessão de ${server.username} não valeu. Nada foi confirmado; confira com fluigctl server test`, 4);
    }
    return { status: r.status, tipo, texto };
  };
}

/** A mensagem de erro do REST do Fluig: v2 `{code,message,detailedMessage}`, ECM `{message:{message}}`, ou o texto. */
export function mensagemDeErro(texto: string): string {
  try {
    const e = JSON.parse(texto) as { code?: unknown; message?: unknown; detailedMessage?: unknown };
    const m = typeof e.message === 'string' ? e.message : e.message && typeof e.message === 'object' ? (e.message as { message?: unknown }).message : undefined;
    const partes = [typeof m === 'string' && m ? m : typeof e.code === 'string' ? e.code : undefined, typeof e.detailedMessage === 'string' ? e.detailedMessage : undefined].filter(Boolean);
    if (partes.length) return partes.join(' — ');
  } catch {
    // não é JSON: segue com o texto
  }
  const t = texto.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return t === '' ? 'resposta vazia' : t.slice(0, 400);
}

/** Exige 2xx; senão, erro 7 com a mensagem do servidor. */
export function exigir2xx(r: RespostaApi, contexto: string): void {
  if (r.status >= 200 && r.status < 300) return;
  throw new ErroFluigctl(`o servidor recusou ${contexto}: ${mensagemDeErro(r.texto)} (HTTP ${r.status})`, 7);
}

/** 2xx com JSON; o REST v2 às vezes responde 200 com `{code:"...Exception"}`, o que também é recusa. */
export function jsonDe<T>(r: RespostaApi, contexto: string): T {
  exigir2xx(r, contexto);
  let lido: unknown;
  try { lido = JSON.parse(r.texto); } catch { throw new ErroFluigctl(`o servidor não devolveu JSON ao ${contexto} (HTTP ${r.status}): ${r.texto.trim().slice(0, 200)}`, 7); }
  const code = (lido as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /Exception/.test(code)) throw new ErroFluigctl(`o servidor recusou ${contexto}: ${mensagemDeErro(r.texto)}`, 7);
  return lido as T;
}

/** Query string com parâmetros repetidos para listas (`a=1&a=2`), como o Fluig espera; vazios ficam de fora. */
export function consulta(params: Record<string, string | number | boolean | ReadonlyArray<string | number> | undefined>): string {
  const partes: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '') continue;
    for (const x of Array.isArray(v) ? v : [v]) partes.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(x))}`);
  }
  return partes.length ? `?${partes.join('&')}` : '';
}

/** Uma restrição de igualdade (MUST) ou de faixa, no formato do REST de datasets. */
export interface RestricaoApi { campo: string; inicial: string | number; final?: string | number }

/**
 * As linhas de um dataset pelo REST público (`/api/public/ecm/dataset/datasets`), na mesma sessão da `ChamadaApi`.
 * Dataset que não existe volta `content` vazio, sem erro: aqui isso vira lista vazia.
 */
export async function linhasDoDataset(chamar: ChamadaApi, nome: string, restricoes: RestricaoApi[], campos?: string[]): Promise<Record<string, unknown>[]> {
  const r = await chamar({
    metodo: 'POST', caminho: '/api/public/ecm/dataset/datasets',
    corpo: JSON.stringify({
      name: nome, fields: campos?.length ? campos : null, order: null,
      constraints: restricoes.map((c) => ({ _field: c.campo, _initialValue: String(c.inicial), _finalValue: String(c.final ?? c.inicial), _type: 1, _likeSearch: false })),
    }),
  });
  const corpo = jsonDe<{ content?: { values?: unknown } | null; message?: unknown }>(r, `ler o dataset ${nome}`);
  if (corpo.message) throw new ErroFluigctl(`o dataset ${nome} falhou: ${mensagemDeErro(r.texto)}`, 7);
  return Array.isArray(corpo.content?.values) ? (corpo.content!.values as Record<string, unknown>[]) : [];
}
