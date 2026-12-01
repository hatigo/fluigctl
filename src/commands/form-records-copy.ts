import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { confirmProduction } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { semControle } from '../saida-segura.js';
import {
  contarTabelas,
  criarSemPorteiro,
  listarRegistros,
  nomesDeCampo,
  resolverFormulario,
  semSistema,
  tabelasParaEscrever,
  USO_COPY,
  verRegistro,
  type OpcoesRegistros,
  type TabelaNova,
} from './form-records.js';

/**
 * Cópia de registros de formulário entre servidores (ou formulários): lê na origem cada registro com as linhas pai-filho, tira os
 * campos de sistema e cria no destino pelo mesmo caminho do `form records create` (que confere relendo). Com uma chave, o que já
 * existe no destino com o mesmo valor é pulado, para que repetir a cópia não duplique.
 *
 * A proposta (`propose form records copy`) guarda o que foi lido na origem — o instantâneo — e a impressão digital dele: o que a
 * pessoa aprova é exatamente o que vai ser escrito, mesmo que a origem mude depois.
 */

/** Um registro lido na origem, pronto para criar: só campos do formulário, as tabelas na ordem das linhas. */
export interface RegistroDaCopia {
  /** O cardId na origem (só para a pessoa reconhecer). */
  origem: number;
  campos: Record<string, string>;
  tabelas: TabelaNova[];
}

export interface PlanoDeCopia {
  documentId: number;
  chave?: string;
  criar: RegistroDaCopia[];
  /** Registros cuja chave já existe no destino: o valor e o card que já está lá. */
  pular: Array<{ origem: number; valor: string; cardId: number }>;
}

export interface ResultadoDaCopia extends PlanoDeCopia {
  criados: Array<{ origem: number; cardId: number; linhas: Record<string, number> }>;
}

/** Limite de registros numa cópia: o instantâneo vai inteiro na proposta. */
export const MAX_REGISTROS_NA_COPIA = 1000;

/** Os registros da origem (todos os que o filtro pega), com as linhas pai-filho, sem campos de sistema, em ordem de cardId. */
export async function lerParaCopia(o: OpcoesRegistros, documentId: number, where: string[] = []): Promise<RegistroDaCopia[]> {
  const lista = await listarRegistros(o, documentId, { where, limite: MAX_REGISTROS_NA_COPIA + 1 });
  if (lista.length > MAX_REGISTROS_NA_COPIA) throw new ErroFluigctl(`mais de ${MAX_REGISTROS_NA_COPIA} registros no formulário ${documentId}: filtre com --where e copie em partes`, 6);
  const saida: RegistroDaCopia[] = [];
  for (const r of [...lista].sort((a, b) => a.cardId - b.cardId)) {
    const completo = await verRegistro(o, documentId, r.cardId);
    saida.push({ origem: r.cardId, campos: semSistema(completo.campos), tabelas: tabelasParaEscrever(completo.tabelas ?? []) });
  }
  return saida;
}

function canonico(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonico);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonico((v as Record<string, unknown>)[k])]));
  return v;
}

/** Impressão digital do instantâneo: muda se qualquer campo, linha ou a ordem dos registros mudar. */
export function digitalDaCopia(registros: RegistroDaCopia[]): string {
  return createHash('sha256').update(JSON.stringify(canonico(registros))).digest('hex');
}

/** Confere, no destino, os nomes de campo e quem já existe pela chave; não escreve. */
export async function planejarCopia(o: OpcoesRegistros, documentId: number, registros: RegistroDaCopia[], chave?: string): Promise<PlanoDeCopia> {
  const validos = new Set(await nomesDeCampo(o, documentId));
  const usados = new Set(registros.flatMap((r) => [...Object.keys(r.campos), ...r.tabelas.flatMap((t) => t.linhas.flatMap((l) => Object.keys(l)))]));
  const faltam = [...usados].filter((n) => !validos.has(n)).sort();
  if (faltam.length) throw new ErroFluigctl(`o formulário de destino ${documentId} não tem o(s) campo(s) ${faltam.join(', ')}, que os registros da origem têm. É o mesmo formulário, na mesma versão?`, 6);
  if (!chave) return { documentId, criar: registros, pular: [] };

  if (!validos.has(chave)) throw new ErroFluigctl(`--key ${chave}: o formulário de destino ${documentId} não tem esse campo`, 6);
  const semChave = registros.filter((r) => !r.campos[chave]);
  if (semChave.length) throw new ErroFluigctl(`--key ${chave}: o(s) registro(s) ${semChave.map((r) => r.origem).join(', ')} da origem não têm valor nesse campo; sem ele não dá para saber se já existem no destino`, 6);
  const vistos = new Map<string, number>();
  for (const r of registros) {
    const v = r.campos[chave]!;
    if (vistos.has(v)) throw new ErroFluigctl(`--key ${chave}: o valor "${semControle(v)}" aparece em mais de um registro da origem (${vistos.get(v)} e ${r.origem}); escolha uma chave única`, 6);
    vistos.set(v, r.origem);
  }
  const noDestino = new Map<string, number>();
  for (const r of await listarRegistros(o, documentId, { campos: [chave], limite: 0 })) if (r.campos[chave] && !noDestino.has(r.campos[chave]!)) noDestino.set(r.campos[chave]!, r.cardId);
  const criar: RegistroDaCopia[] = [];
  const pular: PlanoDeCopia['pular'] = [];
  for (const r of registros) {
    const existente = noDestino.get(r.campos[chave]!);
    if (existente === undefined) criar.push(r); else pular.push({ origem: r.origem, valor: r.campos[chave]!, cardId: existente });
  }
  return { documentId, chave, criar, pular };
}

/** Cria os registros do plano, um a um (cada um conferido relendo campos e linhas); o porteiro de produção pergunta uma vez. */
export async function executarCopia(o: OpcoesRegistros, plano: PlanoDeCopia): Promise<ResultadoDaCopia> {
  const criados: ResultadoDaCopia['criados'] = [];
  if (plano.criar.length === 0) return { ...plano, criados };
  const linhas = plano.criar.reduce((n, r) => n + r.tabelas.reduce((m, t) => m + t.linhas.length, 0), 0);
  await confirmProduction(o.server, o.senha, `criar ${plano.criar.length} registro(s) com ${linhas} linha(s) pai-filho no formulário ${plano.documentId}`, o.prompt);
  for (const r of plano.criar) {
    try {
      const cardId = await criarSemPorteiro(o, plano.documentId, r.campos, r.tabelas);
      criados.push({ origem: r.origem, cardId, linhas: contarTabelas(r.tabelas) });
    } catch (erro) {
      const feitos = criados.length ? ` Já criados antes da falha: ${criados.map((c) => `${c.cardId} (origem ${c.origem})`).join(', ')}.` : ' Nenhum registro tinha sido criado antes.';
      const chave = plano.chave ? ` Com --key ${plano.chave}, repetir a cópia pula os já criados.` : '';
      // Sempre 7: o POST deste registro pode ter ido, e a proposta não pode continuar pendente como se nada tivesse sido escrito.
      throw new ErroFluigctl(`a cópia parou no registro ${r.origem} da origem: ${(erro as Error).message}.${feitos}${chave}`, 7);
    }
  }
  // No fim, relê cada registro criado: o que vale é o que está no servidor, por registro e por tabela.
  const divergentes: string[] = [];
  for (const c of criados) {
    const lido = await verRegistro(o, plano.documentId, c.cardId);
    const contagem = Object.fromEntries((lido.tabelas ?? []).map((t) => [t.tableId, t.linhas.length]));
    const erradas = Object.entries(c.linhas).filter(([t, n]) => (contagem[t] ?? 0) !== n).map(([t, n]) => `${t}: ${n} → ${contagem[t] ?? 0}`);
    if (erradas.length) divergentes.push(`${c.cardId} (${erradas.join(', ')})`);
  }
  if (divergentes.length) throw new ErroFluigctl(`os ${criados.length} registro(s) foram criados, mas na releitura final as linhas pai-filho não batem: ${divergentes.join('; ')}`, 7);
  return { ...plano, criados };
}

// ── Saída para gente ─────────────────────────────────────────────────────────

const curto = (t: string, n = 40): string => { const l = semControle(t); return l.length > n ? `${l.slice(0, n - 1)}…` : l; };

/** Uma linha que a pessoa reconhece: a chave e até dois campos que pareçam nome ou descrição. */
export function resumoDoRegistro(r: RegistroDaCopia, chave?: string): string {
  const preenchidos = Object.entries(r.campos).filter(([k, v]) => v !== '' && k !== chave);
  const nomes = [...preenchidos.filter(([k]) => /nome|descri|titulo|title|name/i.test(k)), ...preenchidos.filter(([k]) => !/nome|descri|titulo|title|name/i.test(k)).sort(([a], [b]) => a.localeCompare(b))].slice(0, 2);
  const campos = [...(chave && r.campos[chave] ? [[chave, r.campos[chave]!] as const] : []), ...nomes].map(([k, v]) => `${k}=${curto(v)}`).join(', ');
  const linhas = r.tabelas.map((t) => `${t.tableId}: ${t.linhas.length} linha(s)`).join(', ');
  return `card ${r.origem}${campos ? ` (${campos})` : ''} — ${linhas || 'sem linhas pai-filho'}`;
}

export function descreverPlano(plano: PlanoDeCopia, destino: string, origem?: string): string {
  const linhas = plano.criar.reduce((n, r) => n + r.tabelas.reduce((m, t) => m + t.linhas.length, 0), 0);
  const saida = [`${plano.criar.length} registro(s) a criar no formulário ${plano.documentId} em ${destino}${origem ? `, de ${origem}` : ''}, com ${linhas} linha(s) pai-filho:`];
  for (const r of plano.criar) saida.push(`  ${resumoDoRegistro(r, plano.chave)}`);
  if (plano.pular.length) {
    saida.push(`${plano.pular.length} pulado(s): ${plano.chave} já existe no destino:`);
    for (const p of plano.pular) saida.push(`  ${plano.chave}=${curto(p.valor)} (origem ${p.origem}, destino card ${p.cardId})`);
  }
  return saida.join('\n');
}

// ── Linha de comando ─────────────────────────────────────────────────────────

export type OpcoesDe = (server: Server, senha: string) => OpcoesRegistros;

/** `form records copy`; `argv` começa depois do `copy`. */
export async function comandoCopiarRegistros(argv: string[], opcoesDe: OpcoesDe = (server, senha) => ({ server, senha, prompt: promptPassword })): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      from: { type: 'string' },
      'from-form': { type: 'string' },
      to: { type: 'string' },
      'to-form': { type: 'string' },
      where: { type: 'string', multiple: true },
      key: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  if (positionals.length || !values.from || !values['from-form'] || !values.to || !values['to-form']) throw new ErroFluigctl(`uso:\n${USO_COPY}`, 2);
  if (values.key !== undefined && !/^[\w]+$/.test(values.key)) throw new ErroFluigctl(`--key "${values.key}": use o nome de um campo do formulário`, 2);
  const config = loadConfig();
  const deServidor = resolveServer(config, values.from);
  const paraServidor = resolveServer(config, values.to);
  const origem = opcoesDe(deServidor, resolvePassword(deServidor));
  const destino = opcoesDe(paraServidor, resolvePassword(paraServidor));
  const formOrigem = await resolverFormulario(origem, values['from-form']);
  const formDestino = await resolverFormulario(destino, values['to-form']);
  if (values.from === values.to && formOrigem === formDestino) throw new ErroFluigctl('origem e destino são o mesmo formulário no mesmo servidor', 2);

  const registros = await lerParaCopia(origem, formOrigem, values.where ?? []);
  if (registros.length === 0) throw new ErroFluigctl(`nenhum registro no formulário ${formOrigem} de ${values.from}${values.where?.length ? ' com esse filtro' : ''}`, 3);
  const plano = await planejarCopia(destino, formDestino, registros, values.key);
  const onde = `${values.to}`;
  const de = `${values.from} (formulário ${formOrigem})`;
  if (values['dry-run']) {
    if (values.json) console.log(JSON.stringify({ simulado: true, origem: { servidor: values.from, documentId: formOrigem }, destino: { servidor: values.to, documentId: formDestino }, ...plano }, null, 2));
    else console.log(`[dry-run] ${descreverPlano(plano, onde, de)}\nNada foi enviado.`);
    return;
  }
  const r = await executarCopia(destino, plano);
  if (values.json) { console.log(JSON.stringify({ simulado: false, origem: { servidor: values.from, documentId: formOrigem }, destino: { servidor: values.to, documentId: formDestino }, ...r }, null, 2)); return; }
  console.error('aviso: os eventos do formulário (displayFields, validateForm) não rodam por este caminho: os dados entram sem crítica');
  const feitos = r.criados.map((c) => `  ${c.cardId} (origem ${c.origem})${Object.keys(c.linhas).length ? ` — ${Object.entries(c.linhas).map(([t, n]) => `${t}: ${n}`).join(', ')}` : ''}`);
  console.log([`${r.criados.length} registro(s) criado(s) no formulário ${formDestino} em ${onde}, conferidos relendo campos e linhas:`, ...feitos, ...(r.pular.length ? [`${r.pular.length} pulado(s) (${r.chave} já existia): ${r.pular.map((p) => curto(p.valor, 20)).join(', ')}`] : [])].join('\n'));
}
