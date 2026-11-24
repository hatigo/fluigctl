import { ErroFluigctl } from '../errors.js';
import { enviarRequisicao, montarRequisicaoEm, type RequisicaoApi, type RequisicaoMontada, type RespostaApi } from '../fluig/api-cliente.js';
import type { ServidorRm } from './config.js';
import { efeitoDaRequisicaoRm } from './api-catalogo.js';

/**
 * Chama a API REST do RM à mão, com a credencial da conexão RM cadastrada (a pessoa nunca a informa: o fluigctl manda o Basic).
 * A base é a do wsDataServer sem o `/wsDataServer` final, a mesma que a execução de consulta SQL usa; a chamada não sai dela.
 */

/** O endereço da API REST do RM: o do wsDataServer sem o `/wsDataServer` final. */
export function baseRest(rm: ServidorRm): string {
  const url = new URL(rm.url);
  return `${url.origin}${url.pathname.replace(/\/wsDataServer\/?$/i, '').replace(/\/+$/, '')}`;
}

export function montarRequisicaoRm(rm: ServidorRm, req: RequisicaoApi): RequisicaoMontada {
  return montarRequisicaoEm(baseRest(rm), req, efeitoDaRequisicaoRm, '/api/framework/v1/consultaSQLServer/RealizaConsulta/COD/1/T');
}

export async function executarRequisicaoRm(rm: ServidorRm, senha: string, montada: RequisicaoMontada, opcoes: { tempoMs?: number; sinal?: AbortSignal } = {}): Promise<RespostaApi> {
  const resposta = await enviarRequisicao(baseRest(rm), montada, async () => ({ Authorization: `Basic ${Buffer.from(`${rm.username}:${senha}`).toString('base64')}` }), opcoes);
  if (resposta.status === 401) throw new ErroFluigctl('o RM recusou a autenticação (HTTP 401)', 4);
  return resposta;
}
