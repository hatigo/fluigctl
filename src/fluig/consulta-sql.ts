import { readFileSync } from 'node:fs';

import { serverUrl, type Server } from '../config.js';
import { arquivoDeDados } from '../dicionario/dados.js';
import { ErroFluigctl } from '../errors.js';
import { validarSomenteConsulta } from '../rm/sentenca.js';
import { consultarDataset, type ResultadoDataset } from './dataset-rest.js';
import { login } from './session.js';

/**
 * SQL no banco do Fluig. O Fluig não expõe SQL, então o fluigctl instala um dataset customizado
 * (`data/fluig/dsFluigctlSql.js`) que executa um SELECT na conexão do próprio Fluig (`java:/jdbc/AppDS`) e
 * o consulta pelo REST de datasets. O dataset não tem chave nem restrição de usuário (decisão de quem
 * instala): veja o aviso no topo do script.
 */
export const DATASET_SQL = 'dsFluigctlSql';
export const DESCRICAO_DATASET_SQL = 'fluigctl: consulta SQL somente leitura (instalado pelo fluigctl; nao edite)';
/** Linhas que a tela e o CSV guardam; o dataset recebe este valor + 1 para saber se houve corte. */
export const LIMITE_PADRAO_FLUIG = 5000;

export const caminhoDoDataset = (): string => arquivoDeDados(`fluig/${DATASET_SQL}.js`);

/** A versão que o script declara (`VERSAO_FLUIGCTL_SQL`): o dataset instalado tem que dizer a mesma. */
export function versaoDoScript(script: string = readFileSync(caminhoDoDataset(), 'utf8')): string {
  const m = /var VERSAO_FLUIGCTL_SQL = "([^"]+)";/.exec(script);
  if (!m) throw new ErroFluigctl('o script do dataset de consulta SQL não declara a versão', 7);
  return m[1]!;
}

/** Falha da execução no Fluig, com a mensagem do dataset (mostrada como veio, cortada). */
export class ErroConsultaFluig extends ErroFluigctl {}

export interface OpcoesConsultaFluig {
  server: Server;
  /** O nome cadastrado do servidor, para a mensagem que diz como instalar. */
  nome?: string | undefined;
  senha: string;
  sql: string;
  limite?: number | undefined;
  /** Para testes: troca o REST de datasets. */
  consultar?: (restricoes: Array<{ campo: string; inicial: string; final: string; tipo: 1 }>) => Promise<ResultadoDataset | undefined>;
}
export interface ResultadoConsultaFluig extends ResultadoDataset { total: number; truncado: boolean; tempoMs: number }

const restricao = (campo: string, valor: string) => ({ campo, inicial: valor, final: valor, tipo: 1 as const });

export async function consultarSqlFluig(o: OpcoesConsultaFluig): Promise<ResultadoConsultaFluig> {
  validarSomenteConsulta('consulta', o.sql);
  const limite = o.limite ?? LIMITE_PADRAO_FLUIG;
  const url = serverUrl(o.server);
  let cookie: string | undefined;
  const consultar = o.consultar ?? (async (restricoes) => {
    cookie ??= await login(url, o.server.username, o.senha);
    return consultarDataset(url, cookie, { nome: DATASET_SQL, restricoes });
  });

  const instalar = `Instale com: fluigctl sql install --server ${o.nome ?? '<nome>'}`;
  const versao = await consultar([restricao('OPERACAO', 'VERSAO')]);
  if (!versao || !versao.colunas.includes('VERSAO')) {
    throw new ErroConsultaFluig(`o dataset ${DATASET_SQL} não está instalado em ${url}. ${instalar}`, 3);
  }
  const instalada = String(versao.linhas[0]?.['VERSAO'] ?? '');
  const esperada = versaoDoScript();
  if (instalada !== esperada) {
    throw new ErroConsultaFluig(`o ${DATASET_SQL} instalado em ${url} é a versão ${instalada || '(desconhecida)'}; o fluigctl usa a ${esperada}. ${instalar}`, 3);
  }

  const inicio = Date.now();
  const r = await consultar([restricao('QUERY_B64', Buffer.from(o.sql, 'utf8').toString('base64')), restricao('LIMIT', String(limite + 1))]);
  if (!r) throw new ErroConsultaFluig(`o ${DATASET_SQL} em ${url} não devolveu colunas: veja o log do servidor`, 7);
  if (r.colunas.length === 2 && r.colunas[0] === 'STATUS' && r.colunas[1] === 'MESSAGE' && String(r.linhas[0]?.['STATUS']) === 'ERROR') {
    throw new ErroConsultaFluig(`o Fluig recusou a consulta: ${String(r.linhas[0]?.['MESSAGE'] ?? '').slice(0, 300)}`, 7);
  }
  const truncado = r.linhas.length > limite;
  return { colunas: r.colunas, linhas: truncado ? r.linhas.slice(0, limite) : r.linhas, total: r.linhas.length, truncado, tempoMs: Date.now() - inicio };
}
