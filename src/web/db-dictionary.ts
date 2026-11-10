import { fluigParaTela } from '../dicionario/fluig.js';
import { listarTabelasRm, ligacoesRm, tabelaRm } from '../dicionario/rm.js';
import { ProjectError } from './project.js';

const NOME_TABELA = /^[A-Za-z0-9_$#]{1,64}$/;

/**
 * Dados do autocomplete da tela de consulta SQL: o dicionário do Fluig inteiro (cerca de 700 KB, enviado de
 * uma vez), a lista de tabelas do RM e, sob demanda, as colunas e ligações de uma tabela do RM. Só lê arquivos
 * do próprio fluigctl; não fala com servidor nenhum. A tela guarda o que recebe: nada é consultado por tecla.
 */
export function dicionarioDaTela() {
  return {
    fluig: () => ({ tables: fluigParaTela() }),
    rmTables: async () => ({ tables: await listarTabelasRm() }),
    async rmTable(nome: string | null) {
      if (nome === null || !NOME_TABELA.test(nome)) throw new ProjectError(400, 'Parâmetros inválidos.');
      const tabela = await tabelaRm(nome);
      if (!tabela) throw new ProjectError(404, 'A tabela não está no dicionário do RM.');
      return { table: tabela.tabela, description: tabela.descricao, columns: tabela.colunas.map((c) => [c.coluna, c.descricao]), links: (await ligacoesRm(tabela.tabela)).map((l) => ({ master: l.mestre, child: l.filha, masterFields: l.camposMestre, childFields: l.camposFilha })) };
    },
  };
}
