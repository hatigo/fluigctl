import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { ErroFluigctl } from '../errors.js';
import { confirmProduction, type PromptSenha } from '../guard.js';
import { comoServidorParaPorteiro, type ServidorRm } from '../rm/config.js';
import type { ClienteRm, ParametroExecucao, ResultadoExecucao } from '../rm/dataserver.js';
import {
  diferencas,
  escreverArquivoSentenca,
  EXTRAS,
  lerArquivoSentenca,
  montarXmlSentenca,
  validarSomenteConsulta,
  type Sentenca,
} from '../rm/sentenca.js';
import { pastaBackups } from './push-dataset.js';

export interface OpcoesPushSentenca {
  rm: ServidorRm;
  senha: string;
  cliente: ClienteRm;
  caminho: string;
  create?: boolean;
  dryRun?: boolean;
  prompt: PromptSenha;
  salvarBackup?: (codigo: string, xml: string) => string;
}

export interface ResultadoPushSentenca {
  codigo: string;
  acao: 'create' | 'update' | 'igual';
  diferencas?: string[];
  backup?: string;
  conferido?: boolean;
}

/** Os `.sql` de um arquivo ou de uma pasta, em ordem alfabética. */
export function arquivosDeSentenca(caminho: string): string[] {
  const alvo = resolve(caminho);
  if (!existsSync(alvo)) throw new ErroFluigctl(`não encontrei ${caminho}`, 3);
  if (statSync(alvo).isFile()) return [alvo];
  const arquivos = readdirSync(alvo)
    .filter((n) => n.toLowerCase().endsWith('.sql'))
    .sort()
    .map((n) => join(alvo, n));
  if (arquivos.length === 0) throw new ErroFluigctl(`nenhum arquivo .sql em ${caminho}`, 3);
  return arquivos;
}

export function lerSentencas(caminho: string): Array<{ arquivo: string; sentenca: Sentenca }> {
  const lidas = arquivosDeSentenca(caminho).map((arquivo) => ({
    arquivo,
    sentenca: lerArquivoSentenca(readFileSync(arquivo, 'utf8'), arquivo),
  }));
  const vistos = new Set<string>();
  for (const { arquivo, sentenca } of lidas) {
    const chave = `${sentenca.coligada};${sentenca.aplicacao};${sentenca.codigo}`;
    if (vistos.has(chave)) throw new ErroFluigctl(`${arquivo}: a sentença ${sentenca.codigo} aparece em mais de um arquivo`, 2);
    vistos.add(chave);
  }
  return lidas;
}

function gravaBackupPadrao(host: string): (codigo: string, xml: string) => string {
  return (codigo, xml) => {
    const pasta = join(pastaBackups(), host, 'sentencas');
    mkdirSync(pasta, { recursive: true, mode: 0o700 });
    const quando = new Date().toISOString().replace(/[:.]/g, '-');
    const arquivo = join(pasta, `${codigo}.${quando}.xml`);
    writeFileSync(arquivo, xml, 'utf8');
    return arquivo;
  };
}

/**
 * Sobe uma sentença (ou todas as de uma pasta).
 *
 * Valida todos os arquivos antes de falar com o RM, consulta o que já existe, passa pelo porteiro de
 * produção e só então grava, uma por vez, conferindo no RM o que foi gravado. Criar uma sentença
 * nova exige `create`, para um código digitado errado não virar uma consulta nova.
 */
export async function pushSentencas(opcoes: OpcoesPushSentenca): Promise<ResultadoPushSentenca[]> {
  const { rm, senha, cliente } = opcoes;
  const lidas = lerSentencas(opcoes.caminho);
  const backup = opcoes.salvarBackup ?? gravaBackupPadrao(new URL(rm.url).hostname);

  const planos: Array<{ sentenca: Sentenca; atual: Awaited<ReturnType<ClienteRm['ler']>> }> = [];
  for (const { sentenca } of lidas) {
    const atual = await cliente.ler(sentenca.coligada, sentenca.aplicacao, sentenca.codigo);
    if (!atual && !(opcoes.create ?? false)) {
      throw new ErroFluigctl(
        `a sentença ${sentenca.codigo} não existe no RM (coligada ${sentenca.coligada}, aplicação ${sentenca.aplicacao}). ` +
          `Use --create para criá-la. Nada foi enviado.`,
        6,
      );
    }
    planos.push({ sentenca, atual });
  }

  const resultados: ResultadoPushSentenca[] = [];
  const pendentes: typeof planos = [];
  for (const plano of planos) {
    const { sentenca, atual } = plano;
    if (!atual) {
      resultados.push({ codigo: sentenca.codigo, acao: 'create' });
      pendentes.push(plano);
      continue;
    }
    const dif = diferencas(sentenca, atual.sentenca);
    if (dif.length === 0) {
      resultados.push({ codigo: sentenca.codigo, acao: 'igual' });
    } else {
      resultados.push({ codigo: sentenca.codigo, acao: 'update', diferencas: dif });
      pendentes.push(plano);
    }
  }

  if (opcoes.dryRun || pendentes.length === 0) return resultados;

  await confirmProduction(
    comoServidorParaPorteiro(rm),
    senha,
    `push sentence ${pendentes.map((p) => p.sentenca.codigo).join(', ')}`,
    opcoes.prompt,
  );

  for (const { sentenca, atual } of pendentes) {
    const resultado = resultados.find((r) => r.codigo === sentenca.codigo)!;
    const completa: Sentenca = { ...sentenca, extras: { ...(atual ? preservados(atual.sentenca) : {}), ...sentenca.extras } };

    if (atual) resultado.backup = backup(sentenca.codigo, atual.xml);
    await cliente.gravar(sentenca.coligada, sentenca.aplicacao, montarXmlSentenca(completa, atual !== undefined));

    const depois = await cliente.ler(sentenca.coligada, sentenca.aplicacao, sentenca.codigo);
    const dif = depois ? diferencas(sentenca, depois.sentenca) : ['ausente depois da gravação'];
    resultado.conferido = dif.length === 0;
    if (!resultado.conferido) {
      throw new ErroFluigctl(
        `o RM aceitou ${sentenca.codigo}, mas o que ele devolve difere do arquivo (${dif.join(', ')}).` +
          (resultado.backup ? ` A versão anterior está em ${resultado.backup}.` : '') +
          ' As demais sentenças não foram enviadas.',
        7,
      );
    }
  }
  return resultados;
}

/**
 * Os valores dados contra os parâmetros que a sentença declara no RM: o nome vale sem diferenciar
 * maiúsculas e sai como o RM o declara, parâmetro desconhecido ou repetido é erro, e falta nenhum.
 */
export function casarParametros(sentenca: Sentenca, dados: readonly ParametroExecucao[]): ParametroExecucao[] {
  const declarados = sentenca.params.map((p) => p.nome);
  const lista = declarados.length ? declarados.join(', ') : 'a sentença não declara parâmetros';
  const valores = new Map<string, string>();
  for (const { nome, valor } of dados) {
    const certo = declarados.find((d) => d.toUpperCase() === nome.toUpperCase());
    if (!certo) throw new ErroFluigctl(`o parâmetro ${nome} não existe na sentença ${sentenca.codigo} (${lista})`, 2);
    if (valores.has(certo)) throw new ErroFluigctl(`o parâmetro ${certo} aparece mais de uma vez`, 2);
    valores.set(certo, valor);
  }
  const faltam = declarados.filter((d) => !valores.has(d));
  if (faltam.length) {
    throw new ErroFluigctl(`faltam parâmetros da sentença ${sentenca.codigo}: ${faltam.join(', ')}. Informe com --param NOME=VALOR`, 2);
  }
  return declarados.map((nome) => ({ nome, valor: valores.get(nome)! }));
}

export interface OpcoesExecutarSentenca {
  rm: ServidorRm;
  senha: string;
  cliente: ClienteRm;
  codigo: string;
  coligada: number;
  aplicacao: string;
  parametros: ParametroExecucao[];
  prompt: PromptSenha;
}

export interface ResultadoExecutarSentenca extends ResultadoExecucao {
  sentenca: Sentenca;
}

/**
 * Executa uma sentença que já está no RM. Lê a sentença, recusa a que não seja uma única consulta
 * (SELECT ou WITH, sem comando de escrita), confere os parâmetros, passa pelo porteiro de produção e
 * só então executa. Nada é gravado: nem o RM nem o projeto mudam.
 */
export async function executarSentenca(opcoes: OpcoesExecutarSentenca): Promise<ResultadoExecutarSentenca> {
  const { rm, senha, cliente, codigo, coligada, aplicacao } = opcoes;
  const lida = await cliente.ler(coligada, aplicacao, codigo);
  if (!lida) throw new ErroFluigctl(`a sentença ${codigo} não existe no RM (coligada ${coligada}, aplicação ${aplicacao}).`, 6);
  validarSomenteConsulta(lida.sentenca.codigo, lida.sentenca.sql);
  const parametros = casarParametros(lida.sentenca, opcoes.parametros);
  await confirmProduction(comoServidorParaPorteiro(rm), senha, `sentence run ${codigo}`, opcoes.prompt);
  const resultado = await cliente.executar(coligada, aplicacao, codigo, parametros);
  return { ...resultado, sentenca: lida.sentenca };
}

function preservados(s: Sentenca): Record<string, string> {
  const extras: Record<string, string> = {};
  for (const k of EXTRAS) if (s.extras[k] !== undefined) extras[k] = s.extras[k]!;
  return extras;
}

export interface OpcoesPullSentenca {
  cliente: ClienteRm;
  codigo: string;
  coligada: number;
  aplicacao: string;
  pasta: string;
  overwrite?: boolean;
  stdout?: boolean;
}

export async function pullSentenca(opcoes: OpcoesPullSentenca): Promise<{ arquivo?: string; conteudo: string }> {
  const lida = await opcoes.cliente.ler(opcoes.coligada, opcoes.aplicacao, opcoes.codigo);
  if (!lida) {
    throw new ErroFluigctl(`a sentença ${opcoes.codigo} não existe no RM (coligada ${opcoes.coligada}, aplicação ${opcoes.aplicacao}).`, 6);
  }
  const conteudo = escreverArquivoSentenca(lida.sentenca);
  if (opcoes.stdout) return { conteudo };

  const arquivo = join(resolve(opcoes.pasta), `${opcoes.codigo}.sql`);
  if (existsSync(arquivo) && !(opcoes.overwrite ?? false)) {
    throw new ErroFluigctl(`${arquivo} já existe. Use --overwrite para substituir.`, 3);
  }
  mkdirSync(resolve(opcoes.pasta), { recursive: true });
  writeFileSync(arquivo, conteudo, 'utf8');
  return { arquivo, conteudo };
}

export function formatarListaSentencas(linhas: Array<{ coligada: number; aplicacao: string; codigo: string; titulo: string }>): string {
  if (linhas.length === 0) return 'nenhuma sentença encontrada.';
  const ordenadas = [...linhas].sort((a, b) => a.codigo.localeCompare(b.codigo) || a.coligada - b.coligada);
  const larguraCodigo = Math.max(...ordenadas.map((l) => l.codigo.length));
  return ordenadas.map((l) => `${l.codigo.padEnd(larguraCodigo)}  col ${String(l.coligada).padEnd(3)}  ${l.aplicacao}  ${l.titulo.trim()}`).join('\n');
}
