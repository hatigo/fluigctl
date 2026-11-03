import { ErroFluigctl } from '../errors.js';
import { DATASERVER_SENTENCAS, type ServidorRm } from './config.js';
import { decodificarXml, linhasDaTabela, sentencasDoXml, type Sentenca } from './sentenca.js';

export type Fetch = typeof fetch;

const LIMITE_BYTES = 8 * 1024 * 1024;
const TEMPO_MS = 60_000;

export interface ClienteRm {
  /** Cabeçalhos (sem parâmetros e campos) das consultas que casam com o filtro. */
  listar(filtro: FiltroSentencas): Promise<Array<{ coligada: number; aplicacao: string; codigo: string; titulo: string }>>;
  /** A consulta completa, ou `undefined` se a chave não existe. */
  ler(coligada: number, aplicacao: string, codigo: string): Promise<{ sentenca: Sentenca; xml: string } | undefined>;
  /** Grava o XML `<GlbConsSql>` e devolve a chave que o RM confirmou. */
  gravar(coligada: number, aplicacao: string, xml: string): Promise<string>;
}

export interface FiltroSentencas {
  coligada?: number;
  aplicacao?: string;
  prefixo?: string;
  codigo?: string;
}

function escapaXml(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function filtroSql(f: FiltroSentencas): string {
  const partes = ['1=1'];
  if (f.aplicacao !== undefined) {
    if (!/^[A-Za-z0-9]$/.test(f.aplicacao)) throw new ErroFluigctl(`aplicação inválida: ${f.aplicacao}`, 2);
    partes.push(`APLICACAO='${f.aplicacao}'`);
  }
  if (f.codigo !== undefined) {
    if (!/^[A-Za-z0-9._-]{1,16}$/.test(f.codigo)) throw new ErroFluigctl(`código inválido: ${f.codigo}`, 2);
    partes.push(`CODSENTENCA='${f.codigo}'`);
  }
  if (f.prefixo !== undefined) {
    if (!/^[A-Za-z0-9._-]{1,40}$/.test(f.prefixo)) throw new ErroFluigctl(`prefixo inválido: ${f.prefixo}`, 2);
    partes.push(`CODSENTENCA LIKE '${f.prefixo.replace(/_/g, '[_]')}%'`);
  }
  if (f.coligada !== undefined) {
    if (!Number.isInteger(f.coligada) || f.coligada < 0 || f.coligada > 32767) throw new ErroFluigctl(`coligada inválida: ${f.coligada}`, 2);
    partes.push(`GCONSSQL.CODCOLIGADA=${f.coligada}`);
  }
  return partes.join(' AND ');
}

async function lerCorpo(resposta: Response): Promise<string> {
  const declarado = Number(resposta.headers.get('content-length') ?? 0);
  if (declarado > LIMITE_BYTES) throw new ErroFluigctl('a resposta do RM passou do limite de 8 MB', 7);
  const texto = await resposta.text();
  if (Buffer.byteLength(texto) > LIMITE_BYTES) throw new ErroFluigctl('a resposta do RM passou do limite de 8 MB', 7);
  return texto;
}

function falhaSoap(soap: string): string | undefined {
  if (!/<(?:[\w.-]+:)?Fault\b/.test(soap)) return undefined;
  const m = /<faultstring[^>]*>([\s\S]*?)<\/faultstring>/.exec(soap);
  return decodificarXml((m?.[1] ?? 'falha SOAP do RM').trim()).split('\n')[0]!.slice(0, 300);
}

function resultado(soap: string, operacao: string): string {
  const falha = falhaSoap(soap);
  if (falha) throw new ErroFluigctl(`o RM recusou ${operacao}: ${falha}`, 7);
  const m = new RegExp(`<(?:[\\w.-]+:)?${operacao}Result(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</(?:[\\w.-]+:)?${operacao}Result>)`).exec(soap);
  if (!m) throw new ErroFluigctl(`o RM não devolveu ${operacao}Result`, 7);
  return decodificarXml(m[1] ?? '');
}

/**
 * Cliente do wsDataServer do RM para o DataServer das consultas SQL (GlbConsSqlData).
 *
 * Só fala com a URL cadastrada, sem seguir redirecionamentos, e nunca devolve nem registra a
 * senha — nem nas mensagens de erro.
 */
export function criarClienteRm(rm: ServidorRm, senha: string, buscar: Fetch = fetch, sinal?: AbortSignal): ClienteRm {
  const dataServer = rm.dataServer ?? DATASERVER_SENTENCAS;
  const basico = `Basic ${Buffer.from(`${rm.username}:${senha}`).toString('base64')}`;

  async function chamar(operacao: 'ReadView' | 'ReadRecord' | 'SaveRecord', carga: string, coligada: number, sistema: string): Promise<string> {
    const contexto = `CODCOLIGADA=${coligada};CODSISTEMA=${sistema};CODUSUARIO=${rm.username}`;
    const corpo =
      `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tot="http://www.totvs.com/"><s:Body>` +
      `<tot:${operacao}><tot:DataServerName>${escapaXml(dataServer)}</tot:DataServerName>${carga}` +
      `<tot:Contexto>${escapaXml(contexto)}</tot:Contexto></tot:${operacao}></s:Body></s:Envelope>`;

    const enviar = async (alvo: string): Promise<Response> =>
      buscar(alvo, {
        method: 'POST',
        redirect: 'error',
        signal: sinal ? AbortSignal.any([AbortSignal.timeout(TEMPO_MS), sinal]) : AbortSignal.timeout(TEMPO_MS),
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          SOAPAction: `"http://www.totvs.com/IwsDataServer/${operacao}"`,
          Authorization: basico,
        },
        body: corpo,
      });

    let resposta: Response;
    try {
      resposta = await enviar(rm.url);
      if (resposta.status === 404 && /\/wsDataServer$/i.test(new URL(rm.url).pathname)) {
        resposta = await enviar(`${rm.url}/IwsDataServer`);
      }
    } catch (erro) {
      const nome = (erro as Error).name;
      throw new ErroFluigctl(
        nome === 'TimeoutError' || nome === 'AbortError'
          ? `o RM não respondeu em ${TEMPO_MS / 1000} s. Antes de reenviar, confira se a gravação ocorreu (fluigctl sentence ls).`
          : `não foi possível falar com o wsDataServer em ${rm.url}. Confira a URL, a VPN e a disponibilidade do serviço.`,
        7,
      );
    }

    if (resposta.status === 401 || resposta.status === 403) {
      throw new ErroFluigctl('o RM recusou a autenticação ou o acesso ao DataServer (HTTP ' + resposta.status + ').', 4);
    }
    const soap = await lerCorpo(resposta);
    if (!resposta.ok && !/<(?:[\w.-]+:)?Fault\b/.test(soap)) {
      throw new ErroFluigctl(`o RM respondeu HTTP ${resposta.status}.`, 7);
    }
    return soap;
  }

  return {
    async listar(filtro) {
      const soap = await chamar('ReadView', `<tot:Filtro>${escapaXml(filtroSql(filtro))}</tot:Filtro>`, filtro.coligada ?? 0, filtro.aplicacao ?? 'T');
      const texto = resultado(soap, 'ReadView');
      return linhasDaTabela(texto, 'GConsSql').map((l) => ({
        coligada: Number(l['CODCOLIGADA'] ?? 0),
        aplicacao: l['APLICACAO'] ?? '',
        codigo: l['CODSENTENCA'] ?? '',
        titulo: l['TITULO'] ?? '',
      }));
    },

    async ler(coligada, aplicacao, codigo) {
      const soap = await chamar('ReadRecord', `<tot:PrimaryKey>${escapaXml(`${coligada};${aplicacao};${codigo}`)}</tot:PrimaryKey>`, coligada, aplicacao);
      const texto = resultado(soap, 'ReadRecord');
      if (texto.trim() === '') return undefined;
      if (!texto.trim().startsWith('<')) {
        throw new ErroFluigctl(`o RM respondeu ao ReadRecord: ${texto.trim().split('\n')[0]!.slice(0, 300)}`, 7);
      }
      const lida = sentencasDoXml(texto).find((s) => s.codigo === codigo && s.coligada === coligada && s.aplicacao === aplicacao);
      return lida ? { sentenca: lida, xml: texto } : undefined;
    },

    async gravar(coligada, aplicacao, xml) {
      const soap = await chamar('SaveRecord', `<tot:XML>${escapaXml(xml)}</tot:XML>`, coligada, aplicacao);
      const texto = resultado(soap, 'SaveRecord').trim();
      if (!/^\d+;[A-Za-z0-9];\S+$/.test(texto)) {
        throw new ErroFluigctl(`o RM não confirmou a gravação: ${texto.split('\n')[0]!.slice(0, 300) || '(resposta vazia)'}`, 7);
      }
      return texto;
    },
  };
}
