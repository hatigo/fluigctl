import { readFileSync } from 'node:fs';

import { serverUrl, type Server } from '../config.js';
import { arquivoDeDados } from '../dicionario/dados.js';
import { ErroFluigctl } from '../errors.js';
import { consultarDataset, type ResultadoDataset } from './dataset-rest.js';
import { login } from './session.js';

/**
 * O server.log do Fluig. O Fluig não expõe o log por API, então o fluigctl instala um dataset customizado
 * (`data/fluig/dsFluigctlLog.js`) que lê o fim do `server.log` e o consulta pelo REST de datasets. O dataset não
 * tem chave nem restrição de usuário (decisão de quem instala): veja o aviso no topo do script.
 */
export const DATASET_LOG = 'dsFluigctlLog';
export const DESCRICAO_DATASET_LOG = 'fluigctl: leitura do server.log (instalado pelo fluigctl; nao edite)';
export const NIVEIS_DE_LOG = ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'] as const;
export const LINHAS_PADRAO_LOG = 200;
export const LINHAS_MAXIMO_LOG = 5000;

export const caminhoDoDatasetLog = (): string => arquivoDeDados(`fluig/${DATASET_LOG}.js`);

export function versaoDoScriptLog(script: string = readFileSync(caminhoDoDatasetLog(), 'utf8')): string {
  const m = /var VERSAO_FLUIGCTL_LOG = "([^"]+)";/.exec(script);
  if (!m) throw new ErroFluigctl('o script do dataset de log não declara a versão', 7);
  return m[1]!;
}

export class ErroLogFluig extends ErroFluigctl {}

export interface ParametrosDeLog {
  /** As últimas N entradas (uma entrada é a linha com data mais as linhas de continuação, como uma pilha). */
  linhas?: number | undefined;
  /** Só as entradas com este texto, sem diferenciar maiúsculas. */
  grep?: string | undefined;
  /** Só este nível ou acima. */
  nivel?: string | undefined;
  /** Só os últimos N minutos. */
  desdeMin?: number | undefined;
  /** A posição que a chamada anterior devolveu: só o que foi escrito depois. */
  aPartirDe?: number | undefined;
}

export interface ResultadoLog {
  entradas: string[];
  /** Passe em `aPartirDe` na chamada seguinte. */
  posicao: number;
  tamanho: number;
  /** O arquivo foi trocado desde `aPartirDe`: a leitura recomeçou pelo fim do novo. */
  rotacionado: boolean;
  /** Bytes que não couberam no limite de 4 MB desta leitura e foram pulados. */
  pulado: number;
  arquivo: string;
}

type Restricoes = Array<{ campo: string; inicial: string; final: string; tipo: 1 }>;
const restricao = (campo: string, valor: string) => ({ campo, inicial: valor, final: valor, tipo: 1 as const });

export interface OpcoesLeitorDeLog {
  server: Server;
  /** O nome cadastrado do servidor, para a mensagem que diz como instalar. */
  nome?: string | undefined;
  senha: string;
  /** Para testes: troca o REST de datasets. */
  consultar?: (restricoes: Restricoes) => Promise<ResultadoDataset | undefined>;
}

function restricoesDe(p: ParametrosDeLog): Restricoes {
  const r: Restricoes = [];
  if (p.linhas !== undefined) {
    if (!Number.isInteger(p.linhas) || p.linhas < 1 || p.linhas > LINHAS_MAXIMO_LOG) throw new ErroFluigctl(`--lines vai de 1 a ${LINHAS_MAXIMO_LOG}`, 2);
    r.push(restricao('LINHAS', String(p.linhas)));
  }
  if (p.grep !== undefined && p.grep !== '') {
    if (p.grep.length > 200) throw new ErroFluigctl('--grep aceita até 200 caracteres', 2);
    r.push(restricao('GREP', p.grep));
  }
  if (p.nivel !== undefined) {
    const nivel = p.nivel.toUpperCase();
    if (!(NIVEIS_DE_LOG as readonly string[]).includes(nivel)) throw new ErroFluigctl(`--level deve ser ${NIVEIS_DE_LOG.join(', ')}`, 2);
    r.push(restricao('NIVEL', nivel));
  }
  if (p.desdeMin !== undefined) {
    if (!Number.isInteger(p.desdeMin) || p.desdeMin < 1) throw new ErroFluigctl('--since precisa de pelo menos 1 minuto', 2);
    r.push(restricao('DESDE_MIN', String(p.desdeMin)));
  }
  if (p.aPartirDe !== undefined) r.push(restricao('A_PARTIR_DE', String(p.aPartirDe)));
  return r;
}

/**
 * Abre um leitor: confere uma vez que o dataset está instalado e na versão do fluigctl, e guarda a sessão
 * para as leituras seguintes (o `--follow` lê a cada poucos segundos).
 */
export function abrirLeitorDeLog(o: OpcoesLeitorDeLog): { ler: (p: ParametrosDeLog) => Promise<ResultadoLog> } {
  const url = serverUrl(o.server);
  let cookie: string | undefined;
  const consultar = o.consultar ?? (async (restricoes) => {
    cookie ??= await login(url, o.server.username, o.senha);
    return consultarDataset(url, cookie, { nome: DATASET_LOG, restricoes });
  });
  const instalar = `Instale com: fluigctl logs install --server ${o.nome ?? '<nome>'}`;
  let conferido = false;
  const conferir = async (): Promise<void> => {
    const versao = await consultar([restricao('OPERACAO', 'VERSAO')]);
    if (!versao || !versao.colunas.includes('VERSAO')) throw new ErroLogFluig(`o dataset ${DATASET_LOG} não está instalado em ${url}. ${instalar}`, 3);
    const instalada = String(versao.linhas[0]?.['VERSAO'] ?? '');
    const esperada = versaoDoScriptLog();
    if (instalada !== esperada) throw new ErroLogFluig(`o ${DATASET_LOG} instalado em ${url} é a versão ${instalada || '(desconhecida)'}; o fluigctl usa a ${esperada}. ${instalar}`, 3);
    conferido = true;
  };
  return {
    async ler(p) {
      const restricoes = restricoesDe(p);
      if (!conferido) await conferir();
      const r = await consultar(restricoes);
      if (!r) throw new ErroLogFluig(`o ${DATASET_LOG} em ${url} não devolveu colunas`, 7);
      if (r.colunas.length === 2 && r.colunas[0] === 'STATUS' && r.colunas[1] === 'MESSAGE' && String(r.linhas[0]?.['STATUS']) === 'ERROR') {
        throw new ErroLogFluig(`o Fluig recusou a leitura do log: ${String(r.linhas[0]?.['MESSAGE'] ?? '').slice(0, 300)}`, 7);
      }
      const meta = r.linhas.find((l) => String(l['TIPO']) === 'META');
      if (!meta) throw new ErroLogFluig(`o ${DATASET_LOG} em ${url} devolveu uma resposta sem a posição do arquivo`, 7);
      return {
        entradas: r.linhas.filter((l) => String(l['TIPO']) === 'LOG').map((l) => String(l['TEXTO'] ?? '')),
        posicao: Number(meta['POSICAO']),
        tamanho: Number(meta['TAMANHO']),
        rotacionado: String(meta['ROTACIONADO']) === '1',
        pulado: Number(meta['PULADO']) || 0,
        arquivo: String(meta['ARQUIVO'] ?? ''),
      };
    },
  };
}
