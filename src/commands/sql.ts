import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { ErroFluigctl } from '../errors.js';
import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { datasetClient } from '../fluig/dataset-service.js';
import { caminhoDoDataset, consultarSqlFluig, DATASET_SQL, DESCRICAO_DATASET_SQL, versaoDoScript } from '../fluig/consulta-sql.js';
import { promptPassword } from '../prompt.js';
import { pushDataset } from './push-dataset.js';
import { loadRmConfig, resolveRm, resolveRmPassword } from '../rm/config.js';
import { executarSqlLivreRm } from '../rm/consulta-livre.js';
import { criarClienteRm } from '../rm/dataserver.js';
import { paraCsv, paraJson, paraTexto, type Tabela } from '../rm/tabela.js';
import { paraXlsx } from '../rm/xlsx.js';

export const USO_SQL = `  fluigctl sql run (--rm <nome> | --server <nome>) (--query "SELECT ..." | --file consulta.sql) [--limit N] [--json|--csv [--sep ;]|--xlsx arquivo.xlsx]
      executa um SELECT livre e mostra as linhas.
      --rm: o RM só executa sentenças gravadas, então o fluigctl grava o SQL numa sentença de trabalho
      (ZZ.FLCTL.<6 letras>, uma por pessoa e máquina) e a executa. Não roda em RM de produção (é escrita);
      para ler produção, grave a consulta como sentença e use "sentence run", que é livre
      --server: no banco do Fluig, por um dataset (dsFluigctlSql) que o "sql install" instala. Esse dataset
      não tem chave nem restrição de usuário: quem consulta datasets do servidor consegue rodar SELECT nele
  fluigctl sql install --server <nome> [--dry-run]
      instala (ou atualiza) o dataset dsFluigctlSql no servidor Fluig. É um dataset do próprio fluigctl e só lê:
      não pede senha, nem em produção (o "sql run --server" em produção também só lê)`;

/** Grava a planilha no arquivo (sobrescreve, como um redirecionamento `>`) e avisa se algo foi cortado. */
export function gravarXlsx(arquivo: string, tabela: Tabela): void {
  const { bytes, cortado } = paraXlsx(tabela);
  try { writeFileSync(arquivo, bytes); } catch { throw new ErroFluigctl(`não consegui gravar ${arquivo}`, 6); }
  console.error(`planilha gravada em ${arquivo}${cortado ? ' — ATENÇÃO: passou do limite do Excel (linhas, colunas ou 32767 caracteres por célula) e foi cortada' : ''}`);
}

export interface DatasetDoFluigctl { nome: string; descricao: string; caminho: string; versao: string }

/** `install` de um dataset que o fluigctl instala (o de SQL e o de log): publica o script e diz a versão. */
export async function instalarDataset(argv: string[], dataset: DatasetDoFluigctl): Promise<void> {
  const { values } = parseArgs({ args: argv, allowPositionals: false, options: { server: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } });
  if (!values.server) throw new ErroFluigctl('informe --server <nome>', 2);
  const server = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(server);
  const existentes = await (await datasetClient(serverUrl(server), server.companyId, server.username, senha)).listCustom();
  const r = await pushDataset({
    server, senha, arquivo: dataset.caminho, create: !existentes.includes(dataset.nome), description: dataset.descricao,
    dryRun: values['dry-run'], proprioDoFluigctl: true, prompt: promptPassword,
  });
  const verbo = r.acao === 'create' ? 'instalaria' : 'atualizaria';
  if (values['dry-run']) { console.log(`${dataset.nome} (versão ${dataset.versao}): ${r.jaIgual ? 'já está igual no servidor' : `${verbo} em ${serverUrl(server)}`}`); return; }
  console.log(`${dataset.nome} (versão ${dataset.versao}) ${r.acao === 'create' ? 'instalado' : r.jaIgual ? 'já estava igual' : 'atualizado'} em ${serverUrl(server)}${r.conferido === false ? ' — ATENÇÃO: o servidor devolveu um conteúdo diferente' : ''}`);
}

export async function comandoSql(argv: string[]): Promise<void> {
  const [sub, ...resto] = argv;
  if (sub === 'install') return instalarDataset(resto, { nome: DATASET_SQL, descricao: DESCRICAO_DATASET_SQL, caminho: caminhoDoDataset(), versao: versaoDoScript() });
  if (sub !== 'run') throw new ErroFluigctl(`uso: fluigctl sql run (--rm <nome> | --server <nome>) ...\n\n${USO_SQL}`, 2);
  const { values } = parseArgs({
    args: resto,
    allowPositionals: false,
    options: {
      rm: { type: 'string' }, server: { type: 'string' }, query: { type: 'string' }, file: { type: 'string' }, limit: { type: 'string' },
      json: { type: 'boolean', default: false }, csv: { type: 'boolean', default: false }, xlsx: { type: 'string' }, sep: { type: 'string' },
    },
  });
  if ((values.rm === undefined) === (values.server === undefined)) throw new ErroFluigctl('informe a base com --rm <nome> (RM) ou --server <nome> (Fluig), um dos dois', 2);
  if ((values.query === undefined) === (values.file === undefined)) throw new ErroFluigctl('informe o SQL com --query ou com --file (um dos dois)', 2);
  if ([values.json, values.csv, values.xlsx !== undefined].filter(Boolean).length > 1) throw new ErroFluigctl('use só um entre --json, --csv e --xlsx', 2);
  if (values.sep !== undefined && (!values.csv || values.sep.length !== 1)) throw new ErroFluigctl('--sep vale só com --csv e é um caractere', 2);
  const limite = values.limit === undefined ? undefined : Number(values.limit);
  if (limite !== undefined && (!Number.isInteger(limite) || limite < 1)) throw new ErroFluigctl('--limit precisa ser um inteiro positivo', 2);
  let sql = values.query;
  if (values.file !== undefined) {
    try { sql = readFileSync(values.file, 'utf8'); } catch { throw new ErroFluigctl(`não consegui ler ${values.file}`, 6); }
  }
  let tabela: { colunas: string[]; linhas: Array<Record<string, unknown>> };
  let total: number, tempoMs: number, resumo: string, cortado = false;
  if (values.rm !== undefined) {
    const rm = resolveRm(loadRmConfig(), values.rm);
    const r = await executarSqlLivreRm({ rm, cliente: criarClienteRm(rm, resolveRmPassword(rm)), sql: sql! });
    tabela = { colunas: r.colunas, linhas: limite === undefined ? r.linhas : r.linhas.slice(0, limite) };
    total = r.linhas.length; cortado = tabela.linhas.length < total; tempoMs = r.tempoMs; resumo = `${rm.url} · sentença de trabalho ${r.codigo}`;
  } else {
    const server = resolveServer(loadConfig(), values.server!);
    const senha = resolvePassword(server);
    const r = await consultarSqlFluig({ server, nome: values.server, senha, sql: sql!, limite });
    tabela = { colunas: r.colunas, linhas: r.linhas };
    total = r.linhas.length; cortado = r.truncado; tempoMs = r.tempoMs; resumo = serverUrl(server);
  }
  if (values.xlsx !== undefined) gravarXlsx(values.xlsx, tabela);
  else process.stdout.write(values.json ? paraJson(tabela) : values.csv ? paraCsv(tabela, values.sep === undefined ? {} : { separador: values.sep }) : paraTexto(tabela));
  console.error(`${cortado && values.server !== undefined ? `mais de ${total}` : total} linha(s)${cortado && values.rm !== undefined ? `, mostrando ${tabela.linhas.length}` : ''} em ${Math.round(tempoMs)} ms · ${resumo}`);
}
