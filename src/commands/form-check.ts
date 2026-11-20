import { serverUrl, type Server } from '../config.js';
import { cardIndexClient, type FormNoServidor } from '../fluig/cardindex-service.js';

/**
 * Diagnóstico só de leitura: quais formulários do servidor estão sem tabela no banco. Um formulário criado com persistência "form" fica
 * com metaListId 0 (COD_LISTA 0): não existe a tabela ML001xxx, o dataset dele não expõe documentid, tableid e id, e consulta por
 * documentid e tablename é ignorada e devolve as linhas de todas as solicitações. Não se corrige por atualização: o formulário tem de ser
 * recriado. Usa o mesmo getCardIndexesWithoutApprover do push (uma leitura), sem permissão nova.
 */
export interface ResultadoFormCheck {
  total: number;
  /** metaListId 0: sem tabela. */
  semTabela: FormNoServidor[];
  /** O servidor não informou o metaListId: não dá para afirmar nada sobre estes. */
  semInformacao: FormNoServidor[];
}

export async function formCheck(server: Server, senha: string): Promise<ResultadoFormCheck> {
  const cliente = await cardIndexClient(serverUrl(server), server.companyId, server.username, senha, server.userCode);
  const formularios = await cliente.listForms();
  return {
    total: formularios.length,
    semTabela: formularios.filter((f) => f.metaListId === 0),
    semInformacao: formularios.filter((f) => f.metaListId === undefined),
  };
}

export function textoDoFormCheck(r: ResultadoFormCheck, servidor: string): string {
  const linhas: string[] = [];
  const item = (f: FormNoServidor) => `  ${f.documentId}  ${f.documentDescription}  (dataset ${f.datasetName || '-'})`;
  if (r.semTabela.length === 0) linhas.push(`${servidor}: nenhum dos ${r.total} formulário(s) está sem tabela no banco.`);
  else {
    linhas.push(`${servidor}: ${r.semTabela.length} de ${r.total} formulário(s) SEM tabela no banco (metaListId 0 / COD_LISTA 0):`, ...r.semTabela.map(item));
    linhas.push('', 'Neles, consulta por documentid e tablename é ignorada e devolve as linhas de todas as solicitações. A persistência só se escolhe na criação: não se corrige por atualização (recriar o formulário, com --persistence-type list).');
  }
  if (r.semInformacao.length) linhas.push('', `${r.semInformacao.length} formulário(s) em que o servidor não informou o metaListId (não dá para afirmar nada):`, ...r.semInformacao.map(item));
  return linhas.join('\n');
}
