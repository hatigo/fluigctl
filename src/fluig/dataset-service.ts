import { fluigSoapClient, invoke, itens, type SoapReadLimits } from './soap.js';

export interface DatasetClient {
  listCustom(): Promise<string[]>;
  add(nome: string, descricao: string, impl: string): Promise<void>;
  update(nome: string, descricao: string, impl: string): Promise<void>;
  /** Apaga de vez (físico). Só serve a CUSTOM: quem chama confere o tipo antes. */
  delete(nome: string): Promise<void>;
}

interface FormDatasetDTO {
  datasetId?: string;
  type?: string;
}

export async function datasetClient(
  baseUrl: string,
  companyId: number,
  username: string,
  password: string,
  limits?: SoapReadLimits,
): Promise<DatasetClient> {
  const cliente = await fluigSoapClient(baseUrl, 'ECMDatasetService', limits);
  const credencial = { username, password };

  return {
    async listCustom(): Promise<string[]> {
      const r = await invoke<{ dataset?: { item?: FormDatasetDTO | FormDatasetDTO[] } }>(
        cliente,
        'findAllFormulariesDatasets',
        { companyId, ...credencial },
        !!limits,
      );
      if (limits) {
        const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
        const body: unknown = r, wrapper: unknown = r?.dataset;
        if ((body != null && body !== '' && !object(body)) ||
          (object(body) && Object.keys(body).length > 0 && !Object.hasOwn(body, 'dataset')) ||
          (wrapper != null && wrapper !== '' && (!object(wrapper) || (Object.keys(wrapper).length > 0 && !Object.hasOwn(wrapper, 'item')))) ||
          itens<FormDatasetDTO>(r?.dataset).some((d) => !d || typeof d.type !== 'string' || typeof d.datasetId !== 'string')) {
          throw new Error('Catálogo de datasets inválido.');
        }
      }
      return itens<FormDatasetDTO>(r?.dataset)
        .filter((d) => d.type === 'CUSTOM')
        .map((d) => d.datasetId)
        .filter((id): id is string => typeof id === 'string');
    },

    async add(nome, descricao, impl): Promise<void> {
      await invoke(cliente, 'addDataset', {
        companyId,
        ...credencial,
        name: nome,
        description: descricao,
        impl,
      });
    },

    async update(nome, descricao, impl): Promise<void> {
      await invoke(cliente, 'updateDataset', {
        companyId,
        ...credencial,
        name: nome,
        description: descricao,
        impl,
      });
    },

    async delete(nome): Promise<void> {
      // companyId primeiro e o dataset em `name` (não `datasetId`), como no WSDL.
      await invoke(cliente, 'deleteDataset', { companyId, ...credencial, name: nome });
    },
  };
}

export interface DatasetNoServidor {
  description?: string;
  impl?: string;
  /** `CUSTOM` (o código JavaScript); os de fábrica são `BUILTIN` e o `impl` é uma lista de classes Java. */
  tipo?: string;
}

/**
 * Lê descrição e código de um dataset pelo REST (`loadDataset`).
 *
 * O SOAP não devolve nenhum dos dois. Serve para preservar a descrição, guardar
 * uma cópia antes de sobrescrever e conferir depois o que o servidor gravou.
 */
export async function loadDataset(
  baseUrl: string,
  cookie: string,
  nome: string,
  limits?: SoapReadLimits,
): Promise<DatasetNoServidor> {
  const url =
    `${baseUrl}/ecm/api/rest/ecm/dataset/loadDataset` +
    `?datasetId=${encodeURIComponent(nome)}`;

  const resposta = await fetch(url, { headers: { cookie }, redirect: 'manual', ...(limits ? { signal: limits.signal } : {}) });
  let texto: string;
  if (limits) {
    if (!resposta.ok || !resposta.body) { await resposta.body?.cancel(); throw new Error('Falha ao ler o dataset.'); }
    const reader = resposta.body.getReader(), chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > limits.maxBytes) throw new Error('Resposta de dataset acima do limite.');
        chunks.push(part.value);
      }
      texto = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  } else texto = await resposta.text();

  try {
    const lido = JSON.parse(texto) as {
      datasetDescription?: string;
      datasetImpl?: string;
      type?: string;
      content?: { datasetDescription?: string; datasetImpl?: string; type?: string } | null;
    };
    const d = lido.datasetImpl !== undefined || lido.datasetDescription !== undefined ? lido : lido.content ?? {};
    return {
      ...(d.datasetDescription === undefined ? {} : { description: d.datasetDescription }),
      ...(d.datasetImpl === undefined ? {} : { impl: d.datasetImpl }),
      ...(d.type === undefined ? {} : { tipo: d.type }),
    };
  } catch {
    if (limits) throw new Error('Resposta de dataset inválida.');
    return {};
  }
}

/**
 * Lê a descrição atual de um dataset.
 *
 * `updateDataset` grava a descrição que receber, então mandar a errada apaga a
 * do servidor — medido no homolog da CETENCO. Não há como obter a descrição
 * pelo SOAP (`findAllFormulariesDatasets` não a devolve), daí o REST.
 */
export async function loadDatasetDescription(
  baseUrl: string,
  cookie: string,
  nome: string,
): Promise<string | undefined> {
  const url =
    `${baseUrl}/ecm/api/rest/ecm/dataset/loadDataset` +
    `?datasetId=${encodeURIComponent(nome)}`;

  const resposta = await fetch(url, { headers: { cookie }, redirect: 'manual' });
  const texto = await resposta.text();

  // O formato varia por servidor: o CETENCO HML devolve o dataset na raiz,
  // outros embrulham em `content`. Aceita os dois.
  try {
    const lido = JSON.parse(texto) as {
      datasetDescription?: string;
      content?: { datasetDescription?: string } | null;
    };
    return lido.datasetDescription ?? lido.content?.datasetDescription;
  } catch {
    return undefined;
  }
}
