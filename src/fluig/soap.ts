import { createClientAsync, HttpClient, type Client } from 'soap';

import { ErroFluigctl } from '../errors.js';

export interface SoapReadLimits { signal: AbortSignal; maxBytes: number }

/**
 * Cria um cliente SOAP para um serviço do Fluig.
 *
 * O endpoint é sempre forçado para o servidor alvo: o `soap:address` publicado
 * no WSDL aponta para o host que gerou o arquivo, e confiar nele faria um push
 * destinado a um servidor chegar em outro.
 */
export async function fluigSoapClient(
  baseUrl: string,
  servico:
    | 'ECMDatasetService'
    | 'ECMCardIndexService'
    | 'ECMWorkflowEngineService'
    | 'ECMGlobalParamService'
    | 'ECMBusinessPeriodService'
    | 'ECMGroupService'
    | 'ECMColleagueGroupService'
    | 'ECMColleagueReplacementService'
    | 'ECMDocumentService',
  limits?: SoapReadLimits,
): Promise<Client> {
  const endpoint = `${baseUrl}/webdesk/${servico}`;
  // Opt-in web reads: bound WSDL/imports and calls, reject redirects and foreign origins.
  let imports = 0;
  function target(path: string) {
    const url = new URL(path);
    if (url.origin !== new URL(baseUrl).origin || url.username || url.password) throw new Error('Destino SOAP não permitido.');
    return path;
  }
  class ReadHttpClient extends HttpClient {
    private received = 0;
    override request(...args: Parameters<HttpClient['request']>) {
      const [url, data, callback, headers, extra] = args;
      return super.request(url, data, (error, response, body) => {
        if (!error) {
          this.received += typeof body === 'string' ? Buffer.byteLength(body) : limits!.maxBytes;
          if (this.received > limits!.maxBytes) return callback(new Error('Respostas SOAP acima do limite agregado.'));
        }
        return callback(error, response, body);
      }, headers, extra);
    }
    override buildRequest(...args: Parameters<HttpClient['buildRequest']>) {
      target(args[0]);
      return { ...super.buildRequest(...args), signal: limits!.signal, timeout: 20_000,
        maxContentLength: limits!.maxBytes, maxBodyLength: limits!.maxBytes, maxRedirects: 0,
        validateStatus: (status: number) => status >= 200 && status < 300 };
    }
  }
  const cliente = await createClientAsync(`${endpoint}?wsdl`, {
    endpoint, ...(limits ? { disableCache: true, httpClient: new ReadHttpClient(), wsdl_options: {
      overrideImportLocation: (path: string) => {
        if (++imports > 32) throw new Error('WSDL com imports demais.');
        return target(path); // Called before node-soap can interpret a non-HTTP import as a local file.
      },
    } } : {}),
  });
  cliente.setEndpoint(endpoint);
  return cliente;
}

/**
 * Invoca uma operação e devolve o primeiro elemento da resposta.
 *
 * Confere antes se a operação existe e quais parâmetros ela aceita, para que um
 * servidor com versão de Fluig diferente produza uma mensagem precisa em vez de
 * um HTTP 500 opaco. Nenhuma mensagem de erro carrega os argumentos, porque
 * entre eles vai a senha.
 */
export async function invoke<T>(
  cliente: Client,
  operacao: string,
  argumentos: Record<string, unknown>,
  strictResponse = false,
): Promise<T> {
  const metodo = (cliente as unknown as Record<string, unknown>)[`${operacao}Async`];
  if (typeof metodo !== 'function') {
    throw new ErroFluigctl(
      `este servidor não expõe a operação "${operacao}". ` +
        `Pode ser uma versão de Fluig incompatível.`,
      7,
    );
  }

  try {
    const [resultado, xml] = (await (
      metodo as (a: unknown) => Promise<unknown[]>
    ).call(cliente, argumentos)) as [T, unknown];
    if (strictResponse && (typeof xml !== 'string' || !/<(?:[\w.-]+:)?Envelope[\s>]/.test(xml) || !new RegExp(`<(?:[\\w.-]+:)?${operacao}Response[\\s/>]`).test(xml))) {
      throw new Error('Resposta SOAP inválida.');
    }
    return resultado;
  } catch (erro) {
    throw new ErroFluigctl(`o servidor recusou "${operacao}": ${resumoErro(erro)}`, 7);
  }
}

/** Extrai só a mensagem do erro — nunca o envelope, que contém a senha. */
function resumoErro(erro: unknown): string {
  const e = erro as { root?: unknown; message?: string };
  const fault = (e.root as { Envelope?: { Body?: { Fault?: { faultstring?: string } } } })
    ?.Envelope?.Body?.Fault?.faultstring;
  if (typeof fault === 'string' && fault.length > 0) return fault;
  const primeiraLinha = (e.message ?? String(erro)).split('\n')[0] ?? '';
  return primeiraLinha.slice(0, 300);
}

/**
 * Normaliza um `*Array` do Fluig para lista.
 *
 * O node-soap devolve `item` como array quando há vários elementos e como
 * objeto quando há um só — e omite o campo quando não há nenhum.
 */
export function itens<T>(array: { item?: T | T[] } | undefined | null): T[] {
  const item = array?.item;
  if (item === undefined || item === null) return [];
  return Array.isArray(item) ? item : [item];
}
