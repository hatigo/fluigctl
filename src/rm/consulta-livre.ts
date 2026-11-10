import { createHash } from 'node:crypto';
import { hostname, userInfo } from 'node:os';

import { ErroFluigctl } from '../errors.js';
import type { ServidorRm } from './config.js';
import { ErroExecucaoRm, type ClienteRm, type ResultadoExecucao } from './dataserver.js';
import { diferencas, lerArquivoSentenca, montarXmlSentenca, parametrosNoSql, validarSomenteConsulta, EXTRAS, type Sentenca } from './sentenca.js';

/**
 * SQL livre no RM. O RM só executa por REST uma sentença que já está gravada, então a consulta livre grava o
 * SQL numa sentença de trabalho do próprio fluigctl e a executa em seguida. É uma escrita no RM (uma sentença
 * por pessoa e máquina, sempre a mesma), por isso só roda fora de produção e só com SELECT/WITH de um comando.
 */
export const MARCA_TRABALHO = 'fluigctl: consulta de trabalho';

/** `ZZ.FLCTL.<6 hex>`: o mesmo código para a mesma pessoa, máquina e RM, e outro para as demais (não disputam a sentença). */
export function codigoDeTrabalho(rm: Pick<ServidorRm, 'url' | 'username'>): string {
  let usuario = 'anon';
  try { usuario = userInfo().username; } catch { /* sem usuário do sistema */ }
  const hash = createHash('sha256').update(`${hostname()}|${usuario}|${rm.username}|${rm.url}`).digest('hex').slice(0, 6).toUpperCase();
  return `ZZ.FLCTL.${hash}`;
}

/** Uma consulta livre por vez por sentença de trabalho: duas gravações seguidas executariam o SQL uma da outra. */
const filas = new Map<string, Promise<unknown>>();
function emFila<T>(chave: string, trabalho: () => Promise<T>): Promise<T> {
  const anterior = filas.get(chave) ?? Promise.resolve();
  const atual = anterior.catch(() => undefined).then(trabalho);
  filas.set(chave, atual);
  return atual.finally(() => { if (filas.get(chave) === atual) filas.delete(chave); });
}

export interface OpcoesSqlLivreRm {
  rm: ServidorRm;
  cliente: ClienteRm;
  sql: string;
  coligada?: number;
  aplicacao?: string;
}
export interface ResultadoSqlLivreRm extends ResultadoExecucao { codigo: string }

export function validarSqlLivre(codigo: string, sql: string): void {
  validarSomenteConsulta(codigo, sql);
  const parametros = parametrosNoSql(sql);
  if (parametros.length > 0) {
    throw new ErroFluigctl(`${codigo}: a consulta livre não aceita parâmetros (:${parametros[0]}). Escreva o valor no SQL ou grave uma sentença e use sentence run`, 2);
  }
}

export async function executarSqlLivreRm(o: OpcoesSqlLivreRm): Promise<ResultadoSqlLivreRm> {
  if (o.rm.prod) {
    throw new ErroFluigctl('SQL livre não roda em RM de produção: ele grava uma sentença de trabalho no RM. Grave a consulta como sentença (push sentence) e use sentence run.', 5);
  }
  const codigo = codigoDeTrabalho(o.rm), coligada = o.coligada ?? 0, aplicacao = o.aplicacao ?? 'T';
  validarSqlLivre(codigo, o.sql);
  return emFila(`${o.rm.url}|${codigo}`, async () => {
    const desejada: Sentenca = lerArquivoSentenca(`-- codigo: ${codigo}\n-- titulo: ${MARCA_TRABALHO} (pode ser removida)\n-- coligada: ${coligada}\n-- aplicacao: ${aplicacao}\n\n${o.sql}`);
    const atual = await o.cliente.ler(coligada, aplicacao, codigo);
    // Nunca sobrescreve uma sentença que não seja a de trabalho: o código por pessoa só colide por azar.
    if (atual && !atual.sentenca.titulo.startsWith(MARCA_TRABALHO)) {
      throw new ErroExecucaoRm(`o código ${codigo} já é de outra sentença no RM ("${atual.sentenca.titulo}"); a consulta livre não a sobrescreve`, 7);
    }
    if (!atual || diferencas(desejada, atual.sentenca).length > 0) {
      const extras: Record<string, string> = {};
      if (atual) for (const k of EXTRAS) if (atual.sentenca.extras[k] !== undefined) extras[k] = atual.sentenca.extras[k]!;
      await o.cliente.gravar(coligada, aplicacao, montarXmlSentenca({ ...desejada, extras: { ...extras, ...desejada.extras } }, atual !== undefined));
      const depois = await o.cliente.ler(coligada, aplicacao, codigo);
      const dif = depois ? diferencas(desejada, depois.sentenca) : ['ausente depois da gravação'];
      if (dif.length > 0) throw new ErroExecucaoRm(`o RM aceitou a consulta de trabalho ${codigo}, mas devolve outra (${dif.join(', ')}). Nada foi executado.`, 7);
    }
    const resultado = await o.cliente.executar(coligada, aplicacao, codigo, []);
    return { ...resultado, codigo };
  });
}
