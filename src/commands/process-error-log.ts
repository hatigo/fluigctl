import type { Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { consultarSqlFluig, type OpcoesConsultaFluig, type ResultadoConsultaFluig } from '../fluig/consulta-sql.js';

/**
 * O log de erro do motor de workflow (`PROCES_WORKFLOW_ERROR_LOG`): o que o Fluig tentou fazer numa solicitação
 * (enviar, mover, cancelar, temporizador) e falhou, com a mensagem curta e, com --full, o stack trace. É a primeira
 * parada quando uma solicitação parou sem explicação na tela.
 *
 * Vem do fluig-mcp (fluig_process_error_log), com duas diferenças:
 * - lê pelo dataset de SQL que o `sql install` deixa no servidor. O MCP gravava um dataset descartável a cada
 *   chamada (e deixava o SQL no histórico de datasets); aqui a leitura não escreve nada;
 * - o SQL é portável (sem TOP nem WITH(NOLOCK), que só o SQL Server entende) e o limite é o do dataset.
 * O payload (`DATA`) fica de fora: é o formulário serializado e pode ter dado pessoal.
 */

export interface OpcoesErrosDoProcesso {
  server: Server;
  nome?: string | undefined;
  senha: string;
  /** Nome do processo, ou o número de UMA solicitação. */
  alvo: string | number;
  completo?: boolean;
  limite?: number | undefined;
  /** Para testes: troca o REST de datasets. */
  consultar?: OpcoesConsultaFluig['consultar'];
}

const texto = (v: string): string => `'${v.replace(/'/g, "''")}'`;

export function sqlDosErros(companyId: number, alvo: string | number, completo = false): string {
  if (typeof alvo === 'string' && (alvo.trim() === '' || alvo.length > 50 || /[\u0000-\u001f]/.test(alvo))) throw new ErroFluigctl(`id de processo inválido: "${alvo}"`, 2);
  const filtro = typeof alvo === 'number' ? `E.INSTANCE_ID = ${alvo}` : `W.COD_DEF_PROCES = ${texto(alvo)}`;
  return [
    'SELECT E.INSTANCE_ID, W.COD_DEF_PROCES, W.NUM_VERS, W.LOG_ATIV, E.STATE_SEQUENCE, E.METHOD, E.EXECUTOR_USER_CODE, E.ERROR_MESSAGE, E.CREATED_AT' + (completo ? ', E.ERROR_LOG' : ''),
    'FROM PROCES_WORKFLOW_ERROR_LOG E',
    'JOIN PROCES_WORKFLOW W ON W.COD_EMPRESA = E.TENANT_ID AND W.NUM_PROCES = E.INSTANCE_ID',
    `WHERE E.TENANT_ID = ${Math.trunc(companyId)} AND ${filtro}`,
    'ORDER BY E.CREATED_AT DESC',
  ].join('\n');
}

export async function errosDoProcesso(o: OpcoesErrosDoProcesso): Promise<ResultadoConsultaFluig> {
  return consultarSqlFluig({ server: o.server, nome: o.nome, senha: o.senha, sql: sqlDosErros(o.server.companyId, o.alvo, o.completo), limite: o.limite ?? 50, ...(o.consultar ? { consultar: o.consultar } : {}) });
}
