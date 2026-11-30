import { ErroFluigctl } from '../errors.js';
import { DATASERVER_SENTENCAS, type ServidorRm } from './config.js';
import { decodificarXml, linhasDaTabela, sentencasDoXml, validarCodigo, type Sentenca } from './sentenca.js';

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
  /** Executa a consulta já salva no RM (REST `RealizaConsulta`) e devolve as linhas. Só lê. */
  executar(coligada: number, aplicacao: string, codigo: string, parametros: ParametroExecucao[]): Promise<ResultadoExecucao>;
}

export interface ParametroExecucao {
  nome: string;
  valor: string;
}

export interface ResultadoExecucao {
  /** Na ordem em que aparecem nas linhas; vazio se o RM não devolveu linha nenhuma. */
  colunas: string[];
  linhas: Array<Record<string, unknown>>;
  tempoMs: number;
}

/**
 * Falha da execução cuja mensagem pode ser mostrada como está (ao contrário dos erros do SOAP, que a
 * tela mascara porque podem repetir credenciais): é o texto que o RM dá para o SQL ou para os
 * parâmetros, cortado em 300 caracteres.
 */
export class ErroExecucaoRm extends ErroFluigctl {}

const MAX_PARAMETROS = 200;
const MAX_URL = 64 * 1024;

/**
 * `NOME=VALOR;NOME=VALOR` é o formato nativo dos parâmetros do RM: um `;`, `=` no nome ou quebra de
 * linha num valor quebraria a lista, então são recusados em vez de escapados.
 */
export function validarParametrosExecucao(parametros: readonly ParametroExecucao[]): void {
  if (parametros.length > MAX_PARAMETROS) throw new ErroFluigctl(`no máximo ${MAX_PARAMETROS} parâmetros`, 2);
  const vistos = new Set<string>();
  for (const { nome, valor } of parametros) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(nome)) throw new ErroFluigctl(`nome de parâmetro inválido: "${nome}"`, 2);
    if (vistos.has(nome.toUpperCase())) throw new ErroFluigctl(`o parâmetro ${nome} aparece mais de uma vez`, 2);
    vistos.add(nome.toUpperCase());
    if (valor.length > 10_000 || /[;\r\n]/.test(valor)) {
      throw new ErroFluigctl(`valor inválido para ${nome}: o formato nativo do RM não aceita ponto e vírgula nem quebra de linha, e vai até 10.000 caracteres`, 2);
    }
  }
}

/** A URL REST de execução: a base do wsDataServer sem o `/wsDataServer` final. */
export function urlDeExecucao(rmUrl: string, coligada: number, aplicacao: string, codigo: string, parametros: readonly ParametroExecucao[]): URL {
  const base = new URL(rmUrl);
  const prefixo = base.pathname.replace(/\/wsDataServer\/?$/i, '').replace(/\/+$/, '');
  const url = new URL(
    `${base.origin}${prefixo}/api/framework/v1/consultaSQLServer/RealizaConsulta/${encodeURIComponent(codigo)}/${coligada}/${encodeURIComponent(aplicacao)}`,
  );
  if (parametros.length) url.searchParams.set('parameters', parametros.map((p) => `${p.nome}=${p.valor}`).join(';'));
  return url;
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

export function resultado(soap: string, operacao: string): string {
  const falha = falhaSoap(soap);
  if (falha) throw new ErroFluigctl(`o RM recusou ${operacao}: ${falha}`, 7);
  const m = new RegExp(`<(?:[\\w.-]+:)?${operacao}Result(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</(?:[\\w.-]+:)?${operacao}Result>)`).exec(soap);
  if (!m) throw new ErroFluigctl(`o RM não devolveu ${operacao}Result`, 7);
  return decodificarXml(m[1] ?? '');
}

export type OperacaoDataServer = 'GetSchema' | 'ReadView' | 'ReadRecord' | 'SaveRecord';
export type ChamadaDataServer = (operacao: OperacaoDataServer, dataServer: string, carga: string, contexto: string) => Promise<string>;

/**
 * Uma chamada SOAP ao wsDataServer do RM, para qualquer DataServer: devolve o envelope da resposta.
 *
 * Só fala com a URL cadastrada, sem seguir redirecionamentos, e nunca devolve nem registra a
 * senha — nem nas mensagens de erro.
 */
export function criarChamadaDataServer(rm: ServidorRm, senha: string, buscar: Fetch = fetch, sinal?: AbortSignal): ChamadaDataServer {
  const basico = `Basic ${Buffer.from(`${rm.username}:${senha}`).toString('base64')}`;

  return async (operacao, dataServer, carga, contexto) => {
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
          ? `o RM não respondeu em ${TEMPO_MS / 1000} s.${operacao === 'SaveRecord' ? ' Antes de reenviar, confira se a gravação ocorreu (uma leitura do registro).' : ''}`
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
  };
}

/**
 * Cliente do wsDataServer do RM para o DataServer das consultas SQL (GlbConsSqlData).
 */
export function criarClienteRm(rm: ServidorRm, senha: string, buscar: Fetch = fetch, sinal?: AbortSignal): ClienteRm {
  const dataServer = rm.dataServer ?? DATASERVER_SENTENCAS;
  const basico = `Basic ${Buffer.from(`${rm.username}:${senha}`).toString('base64')}`;
  const soap = criarChamadaDataServer(rm, senha, buscar, sinal);
  const chamar = (operacao: OperacaoDataServer, carga: string, coligada: number, sistema: string): Promise<string> =>
    soap(operacao, dataServer, carga, `CODCOLIGADA=${coligada};CODSISTEMA=${sistema};CODUSUARIO=${rm.username}`);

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

    async executar(coligada, aplicacao, codigo, parametros) {
      validarCodigo(codigo);
      if (!Number.isInteger(coligada) || coligada < 0 || coligada > 32767) throw new ErroFluigctl(`coligada inválida: ${coligada}`, 2);
      if (!/^[A-Za-z0-9]$/.test(aplicacao)) throw new ErroFluigctl(`aplicação inválida: "${aplicacao}"`, 2);
      validarParametrosExecucao(parametros);
      const url = urlDeExecucao(rm.url, coligada, aplicacao, codigo, parametros);
      if (url.href.length > MAX_URL) throw new ErroFluigctl('os parâmetros passam do tamanho que a URL de execução aceita', 2);

      const inicio = performance.now();
      let resposta: Response;
      try {
        resposta = await buscar(url.toString(), {
          method: 'GET',
          redirect: 'error',
          signal: sinal ? AbortSignal.any([AbortSignal.timeout(TEMPO_MS), sinal]) : AbortSignal.timeout(TEMPO_MS),
          headers: { Accept: 'application/json', Authorization: basico },
        });
      } catch (erro) {
        const nome = (erro as Error).name;
        throw new ErroFluigctl(
          nome === 'TimeoutError' || nome === 'AbortError'
            ? `o RM não respondeu em ${TEMPO_MS / 1000} s ao executar ${codigo}.`
            : `não foi possível falar com a API REST do RM em ${url.origin}. Confira a URL, a VPN e se /api/framework/v1 está publicada.`,
          7,
        );
      }
      if (resposta.status === 401 || resposta.status === 403) {
        throw new ErroFluigctl(`o RM recusou a autenticação ou a execução desta consulta (HTTP ${resposta.status}).`, 4);
      }
      if (resposta.status === 204) return { colunas: [], linhas: [], tempoMs: performance.now() - inicio };

      const texto = await lerCorpo(resposta);
      let dados: unknown;
      try {
        dados = JSON.parse(texto);
      } catch {
        throw new ErroFluigctl(
          resposta.ok
            ? `o RM não devolveu JSON. Confira se a API REST (/api/framework/v1) está publicada em ${url.origin}.`
            : `o RM respondeu HTTP ${resposta.status} ao executar ${codigo}.`,
          7,
        );
      }
      if (!resposta.ok) {
        const d = dados && typeof dados === 'object' ? (dados as Record<string, unknown>) : {};
        const motivo = [d['message'], d['detail'], d['detailedMessage']].filter((v): v is string => typeof v === 'string' && v !== '').join(' — ');
        throw new ErroExecucaoRm(`o RM recusou a execução de ${codigo}: ${(motivo || `HTTP ${resposta.status}`).replace(/\s+/g, ' ').slice(0, 300)}`, 7);
      }
      const linhas = Array.isArray(dados) ? dados : dados && typeof dados === 'object' ? (dados as { items?: unknown }).items : undefined;
      if (!Array.isArray(linhas) || linhas.some((l) => !l || typeof l !== 'object' || Array.isArray(l))) {
        throw new ErroFluigctl('o resultado do RM não é uma lista de registros', 7);
      }
      const colunas = [...new Set(linhas.flatMap((l) => Object.keys(l as object)))];
      return { colunas, linhas: linhas as Array<Record<string, unknown>>, tempoMs: performance.now() - inicio };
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
