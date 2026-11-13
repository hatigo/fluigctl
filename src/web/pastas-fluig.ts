import { serverUrl, type Server } from '../config.js';
import { consultarDataset, type Restricao } from '../fluig/dataset-rest.js';
import { login } from '../fluig/session.js';

/**
 * As pastas de documentos do Fluig (a árvore em que os formulários ficam), lidas pelo dataset `document`: pasta é `documentType` 1. Só lê.
 * A raiz tem id 0 e não é uma pasta em que se possa criar nada.
 */
export interface PastaFluig { id: number; nome: string; pai: number }

const CAMPOS = ['documentPK.documentId', 'documentDescription', 'parentDocumentId', 'documentType', 'activeVersion', 'deleted'];
const igual = (campo: string, valor: string): Restricao => ({ campo, inicial: valor, final: valor, tipo: 1 });
const MAX_PASTAS = 500;

const daLinha = (l: Record<string, unknown>): PastaFluig => ({ id: Number(l['documentPK.documentId']), nome: String(l['documentDescription'] ?? ''), pai: Number(l['parentDocumentId'] ?? 0) });
const valida = (l: Record<string, unknown>): boolean => l['deleted'] !== true && Number.isInteger(Number(l['documentPK.documentId']));

async function consultar(server: Server, senha: string, restricoes: Restricao[]): Promise<Array<Record<string, unknown>>> {
  const url = serverUrl(server);
  const cookie = await login(url, server.username, senha);
  return (await consultarDataset(url, cookie, { nome: 'document', campos: CAMPOS, restricoes: [...restricoes, igual('documentType', '1'), igual('activeVersion', 'true')] }))?.linhas ?? [];
}

/** As subpastas de uma pasta (`pai` 0 = a raiz), por nome. */
export async function listarPastasFluig(server: Server, senha: string, pai: number): Promise<PastaFluig[]> {
  const linhas = await consultar(server, senha, [igual('parentDocumentId', String(pai))]);
  return linhas.filter(valida).map(daLinha).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).slice(0, MAX_PASTAS);
}

/** Uma pasta pelo id; `undefined` se não existe, não é pasta ou foi apagada. */
export async function lerPastaFluig(server: Server, senha: string, id: number): Promise<PastaFluig | undefined> {
  const linhas = await consultar(server, senha, [igual('documentPK.documentId', String(id))]);
  const achada = linhas.filter(valida).map(daLinha).find((p) => p.id === id);
  return achada;
}
