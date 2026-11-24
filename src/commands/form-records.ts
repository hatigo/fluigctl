import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { cardIndexClient, type FormNoServidor } from '../fluig/cardindex-service.js';
import { login } from '../fluig/session.js';
import { fluigSoapClient, invoke, itens } from '../fluig/soap.js';
import { confirmProduction, type PromptSenha } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { decideForm } from '../push/form-resolve.js';
import { nomeDaPasta } from '../push/form-source.js';
import { semControle } from '../saida-segura.js';
import { formatarTabela } from './dataset-run.js';
import { erroDoRest, lerCampo } from './request.js';

/**
 * Registros (cards) de um formulário, sem BPM: os nomes de campo válidos, listar, ver um registro com as tabelas
 * pai-filho, criar, atualizar e apagar. Leitura e escrita pela REST `ecm-forms/api/v2/cardindex`; os nomes de campo
 * pelo SOAP `getFormFields`.
 *
 * O que foi medido no homolog do Sebrae AM (formulário 118989, card 119099 com a tabela `dadosrateio`):
 * - `hasNext` vem sempre `false`, mesmo com mais páginas. Pagina-se até vir uma página incompleta;
 * - `pageSize=1` devolve TODOS os registros na página 1 (e nada na 2): nunca se pede página de 1;
 * - card que não existe responde 400 `ECMDocumentNotFoundException`; card pedido debaixo do formulário errado responde
 *   **200** com `cardId: null` e um valor `Mensagem` ("Usuário sem permissão para consultar esse dataset.");
 * - campo que o formulário não tem, no `$filter`, responde 500 `NullPointerException` sem mensagem;
 * - as linhas pai-filho (`/childrens`, plural; a escrita é `/children`) trazem `rowId` e `tableId` DENTRO de `values`,
 *   e os demais campos com o sufixo `___N`. Nos campos de controle da linha, `cardid___N` traz o documentId do
 *   formulário e `documentid___N` o id do card (trocados). A ordem das linhas não é garantida: ordena-se por `rowId`.
 *
 * O que vem de fora (fluigcli e fluig-mcp):
 * - o campo se chama `field` no SOAP e `fieldId` no REST v2;
 * - o DELETE apaga pelo id sem conferir o formulário (a fluigcli viu apagar documento do GED e responder 204): só se
 *   apaga depois de reler o card debaixo do formulário pedido;
 * - o PUT só muda os campos enviados, mas APAGA as linhas pai-filho que não forem no corpo (relatado no Fluiggers e
 *   explicado pela TOTVS: o update cria versão nova do registro, e as linhas são da versão). O update relê as linhas
 *   e as manda junto, guarda o registro de antes num arquivo e confere depois que as linhas continuam lá;
 * - os eventos do formulário (displayFields, validateForm etc.) NÃO rodam por este caminho: os dados entram como
 *   enviados, sem crítica.
 */

export const USO_FORM_RECORDS = `  fluigctl form fields <documentId|pasta|nome> --server <nome> [--json]
      os nomes de campo válidos do formulário (SOAP getFormFields), inclusive os das tabelas pai-filho, sem o ___N.
      É o que se confere antes de escrever um registro: o servidor não avisa de campo errado (no filtro, responde 500)
  fluigctl form records ls <documentId|pasta|nome> --server <nome> [--fields a,b] [--where campo=valor]... [--filter EXPR]
                              [--limit N] [--json]
      os registros (cards) do formulário, sem BPM e sem SQL. --where campo=valor vira o $filter da API (repita para "and");
      --filter passa uma expressão $filter crua ("campo eq 'x' or campo eq 'y'", '%x%' para conter). Os campos de --fields
      e --where são conferidos antes. --limit padrão 50, 0 = todos
  fluigctl form records show <documentId|pasta|nome> <cardId> --server <nome> [--no-children] [--json]
      um registro com os campos do pai e as linhas das tabelas pai-filho, agrupadas por tabela e em ordem de rowId
  fluigctl form records create <documentId|pasta|nome> --server <nome> --field campo=valor... [--fields-file arq.json|-] [--dry-run]
  fluigctl form records update <documentId|pasta|nome> <cardId> --server <nome> --field campo=valor... [--fields-file arq.json|-] [--dry-run]
  fluigctl form records delete <documentId|pasta|nome> <cardId>... --server <nome> [--dry-run]
      escrevem no formulário pelo porteiro de produção, conferindo os nomes de campo antes e relendo o servidor depois.
      Os eventos do formulário (displayFields, validateForm) NÃO rodam por aqui: os dados entram como enviados.
      O update só muda os campos dados e reenvia as linhas pai-filho (o PUT da API apaga as que não vão no corpo); o
      registro de antes fica em ~/.local/state/fluigctl/form-records/. Linhas pai-filho não se escrevem por aqui`;

/** Um par `fieldId`/`value` da REST v2 (no SOAP é `field`/`value`). */
export interface CampoRest {
  fieldId: string;
  value: string | null;
}

export interface CardRest {
  cardId: number | null;
  version?: number;
  parentDocumentId?: number | null;
  activeVersion?: boolean;
  values?: CampoRest[];
  children?: Array<{ values?: CampoRest[] }>;
}

/** O que toca o servidor; os testes trocam por um Fluig de mentira ou por um falso. */
export interface PortaRegistros {
  nomesDeCampo(documentId: number): Promise<string[]>;
  formularios(): Promise<FormNoServidor[]>;
  listar(documentId: number, q: { filtro?: string; campos?: string[]; pagina: number; porPagina: number }): Promise<CardRest[]>;
  /** `undefined` quando o card não existe; o motivo do servidor vai junto quando ele deu um. */
  ler(documentId: number, cardId: number): Promise<{ card: CardRest } | { ausente: string }>;
  filhos(documentId: number, cardId: number, pagina: number, porPagina: number): Promise<Array<{ values?: CampoRest[] }>>;
  criar(documentId: number, valores: CampoRest[]): Promise<CardRest>;
  atualizar(documentId: number, cardId: number, valores: CampoRest[]): Promise<CardRest>;
  apagar(documentId: number, cardId: number): Promise<void>;
  /** O formulário e o card de uma solicitação; `undefined` se ela não tem formulário. */
  daSolicitacao(id: number): Promise<{ documentId: number; cardId: number } | undefined>;
}

export interface OpcoesRegistros {
  server: Server;
  senha: string;
  prompt: PromptSenha;
  porta?: PortaRegistros;
  /** Para testes: onde guardar o registro de antes de um update. */
  pastaDeCopias?: string;
}

export interface LinhaFilha {
  rowId: number;
  campos: Record<string, string>;
}

export interface Tabela {
  tableId: string;
  linhas: LinhaFilha[];
}

export interface Registro {
  documentId: number;
  cardId: number;
  versao: number;
  ativo: boolean;
  campos: Record<string, string>;
  tabelas?: Tabela[];
}

const POR_PAGINA = 100;
/** Trava contra um servidor que repete a mesma página para sempre. */
const MAX_PAGINAS = 1000;
const SUFIXO = /___(\d+)$/;
/** Campos de controle que o Fluig põe em cada linha pai-filho; o modo humano os esconde, o --json mostra. */
const CONTROLE_DA_LINHA = /^(cardid|companyid|documentid|masterid|tableid|version|anonymization_.*)$/i;

function cardAusente(texto: string, status: number): string | undefined {
  try {
    const e = JSON.parse(texto) as { code?: string; message?: string };
    if (e.code === 'ECMDocumentNotFoundException') return e.message || 'documento não encontrado';
  } catch {
    // não é JSON: não é a recusa de "não encontrado"
  }
  return status === 404 ? 'não encontrado' : undefined;
}

export function portaReal(server: Server, senha: string): PortaRegistros {
  const url = serverUrl(server);
  let cookie: Promise<string> | undefined;
  const sessao = () => (cookie ??= login(url, server.username, senha));
  const base = (documentId: number) => `/ecm-forms/api/v2/cardindex/${documentId}/cards`;

  const pedir = async (metodo: string, caminho: string, contexto: string, corpo?: unknown) => {
    const r = await fetch(`${url}${caminho}`, {
      method: metodo,
      headers: { cookie: await sessao(), accept: 'application/json', ...(corpo === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
      redirect: 'manual',
    });
    return { status: r.status, ok: r.ok, texto: await r.text(), contexto };
  };
  const json = <T>(r: { status: number; ok: boolean; texto: string; contexto: string }): T => {
    if (!r.ok) throw erroDoRest(r.texto, r.status, r.contexto);
    try {
      return JSON.parse(r.texto) as T;
    } catch {
      // Sessão perdida: o Fluig responde 200 com a tela de login.
      throw new ErroFluigctl(`o servidor não respondeu JSON ao ${r.contexto} (HTTP ${r.status}); a sessão pode ter caído`, 7);
    }
  };

  return {
    async nomesDeCampo(documentId) {
      const cliente = await fluigSoapClient(url, 'ECMCardIndexService');
      const r = await invoke<{ result?: { item?: string | string[] } | null }>(cliente, 'getFormFields', {
        username: server.username,
        password: senha,
        companyId: server.companyId,
        documentId,
      });
      return itens<string>(r?.result ?? undefined).map(String);
    },
    async formularios() {
      return (await cardIndexClient(url, server.companyId, server.username, senha, server.userCode)).listForms();
    },
    async listar(documentId, q) {
      const p = new URLSearchParams();
      if (q.filtro) p.set('$filter', q.filtro);
      for (const c of q.campos ?? []) p.append('fields', c);
      p.set('page', String(q.pagina));
      p.set('pageSize', String(q.porPagina));
      const r = await pedir('GET', `${base(documentId)}?${p}`, `listar os registros do formulário ${documentId}`);
      return json<{ items?: CardRest[] }>(r).items ?? [];
    },
    async ler(documentId, cardId) {
      const r = await pedir('GET', `${base(documentId)}/${cardId}`, `ler o registro ${cardId} do formulário ${documentId}`);
      if (!r.ok) {
        const motivo = cardAusente(r.texto, r.status);
        if (motivo !== undefined) return { ausente: motivo };
      }
      return { card: json<CardRest>(r) };
    },
    async filhos(documentId, cardId, pagina, porPagina) {
      const r = await pedir('GET', `${base(documentId)}/${cardId}/childrens?page=${pagina}&pageSize=${porPagina}`, `ler as linhas pai-filho do registro ${cardId}`);
      return json<{ items?: Array<{ values?: CampoRest[] }> }>(r).items ?? [];
    },
    async criar(documentId, valores) {
      return json<CardRest>(await pedir('POST', base(documentId), `criar um registro no formulário ${documentId}`, { values: valores }));
    },
    async atualizar(documentId, cardId, valores) {
      return json<CardRest>(await pedir('PUT', `${base(documentId)}/${cardId}`, `atualizar o registro ${cardId} do formulário ${documentId}`, { values: valores }));
    },
    async apagar(documentId, cardId) {
      const r = await pedir('DELETE', `${base(documentId)}/${cardId}`, `apagar o registro ${cardId} do formulário ${documentId}`);
      if (!r.ok) throw erroDoRest(r.texto, r.status, r.contexto);
    },
    async daSolicitacao(id) {
      // A REST v2 de solicitações traz `formId` e `formRecordId` (o cardId) sem expand.
      const r = await pedir('GET', `/process-management/api/v2/requests?processInstanceId=${id}`, `ler o formulário da solicitação ${id}`);
      const item = json<{ items?: Array<{ formId?: number | null; formRecordId?: number | null }> }>(r).items?.[0];
      return item?.formId && item.formRecordId ? { documentId: Number(item.formId), cardId: Number(item.formRecordId) } : undefined;
    },
  };
}

const porta = (o: OpcoesRegistros) => (o.porta ??= portaReal(o.server, o.senha));

/** Pagina até a página vir incompleta: o `hasNext` do servidor não é confiável. */
async function todasAsPaginas<T>(buscar: (pagina: number) => Promise<T[]>, limite = Infinity): Promise<T[]> {
  const saida: T[] = [];
  for (let pagina = 1; pagina <= MAX_PAGINAS && saida.length < limite; pagina++) {
    const itens = await buscar(pagina);
    saida.push(...itens);
    // Página maior que a pedida: o servidor ignorou a paginação e mandou tudo.
    if (itens.length !== POR_PAGINA) break;
  }
  return saida.slice(0, limite);
}

const valor = (v: string | null | undefined) => (v === null || v === undefined ? '' : String(v));

function paraCampos(values: CampoRest[] | undefined): Record<string, string> {
  return Object.fromEntries((values ?? []).filter((v) => typeof v.fieldId === 'string').map((v) => [v.fieldId, valor(v.value)]));
}

/** Agrupa as linhas pai-filho por tabela, sem o sufixo `___N`, em ordem de rowId. */
export function agruparLinhas(itens: Array<{ values?: CampoRest[] }>): Tabela[] {
  const tabelas = new Map<string, LinhaFilha[]>();
  for (const item of itens) {
    const campos: Record<string, string> = {};
    let rowId: number | undefined;
    let tableId = '';
    for (const v of item.values ?? []) {
      if (typeof v.fieldId !== 'string') continue;
      if (v.fieldId === 'rowId') { rowId = Number(v.value); continue; }
      if (v.fieldId === 'tableId') { tableId = valor(v.value); continue; }
      const m = SUFIXO.exec(v.fieldId);
      if (m && rowId === undefined) rowId = Number(m[1]);
      campos[v.fieldId.replace(SUFIXO, '')] = valor(v.value);
    }
    tableId ||= campos['tableid'] ?? '';
    const linhas = tabelas.get(tableId) ?? [];
    linhas.push({ rowId: Number.isFinite(rowId) ? rowId! : 0, campos });
    tabelas.set(tableId, linhas);
  }
  return [...tabelas]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([tableId, linhas]) => ({ tableId, linhas: linhas.sort((a, b) => a.rowId - b.rowId) }));
}

/** O alvo da linha de comando: documentId, pasta local do formulário ou o nome (descrição ou dataset) no servidor. */
export async function resolverFormulario(o: OpcoesRegistros, alvo: string): Promise<number> {
  if (/^\d+$/.test(alvo)) return Number(alvo);
  let ehPasta = false;
  try { ehPasta = statSync(alvo).isDirectory(); } catch { ehPasta = false; }
  const catalogo = await porta(o).formularios();
  if (ehPasta) {
    const { nome, documentIdDaPasta } = nomeDaPasta(alvo);
    const decisao = decideForm({ nome, catalogo, ...(documentIdDaPasta === undefined ? {} : { documentIdDaPasta }) });
    if (decisao.acao === 'update') return decisao.documentId;
    throw new ErroFluigctl(`a pasta ${alvo} ("${nome}") não corresponde a um formulário publicado em ${serverUrl(o.server)}; use o documentId`, 6);
  }
  const achados = catalogo.filter((f) => f.documentDescription === alvo || f.datasetName === alvo);
  if (achados.length === 1) return achados[0]!.documentId;
  if (achados.length === 0) throw new ErroFluigctl(`nenhum formulário chamado "${alvo}" (descrição ou dataset) em ${serverUrl(o.server)}; use o documentId`, 6);
  throw new ErroFluigctl(`há ${achados.length} formulários chamados "${alvo}": ${achados.map((f) => `${f.documentId} (${f.datasetName})`).join(', ')}; use o documentId`, 6);
}

export async function nomesDeCampo(o: OpcoesRegistros, documentId: number): Promise<string[]> {
  const nomes = await porta(o).nomesDeCampo(documentId);
  if (nomes.length === 0) throw new ErroFluigctl(`o servidor não devolveu campos para o formulário ${documentId}: ele existe e é um formulário?`, 3);
  return [...nomes].sort((a, b) => a.localeCompare(b));
}

/** Recusa nomes que o formulário não tem, antes de qualquer chamada que dependa deles. */
async function conferirCampos(o: OpcoesRegistros, documentId: number, nomes: string[], onde: string): Promise<void> {
  if (nomes.length === 0) return;
  const validos = new Set(await nomesDeCampo(o, documentId));
  const errados = nomes.filter((n) => !validos.has(n.replace(SUFIXO, '')));
  if (errados.length === 0) return;
  const parecidos = errados.map((e) => {
    const p = [...validos].find((v) => v.toLowerCase() === e.replace(SUFIXO, '').toLowerCase());
    return p ? `${e} (seria ${p}?)` : e;
  });
  throw new ErroFluigctl(`${onde}: o formulário ${documentId} não tem o(s) campo(s) ${parecidos.join(', ')}. Os nomes válidos: fluigctl form fields ${documentId} --server <nome>`, 6);
}

/** `--where campo=valor` para o `$filter` da API, juntando com `and`. */
export function filtroDe(where: string[], cru: string | undefined): { filtro?: string; campos: string[] } {
  const partes: string[] = [];
  const campos: string[] = [];
  for (const w of where) {
    const i = w.indexOf('=');
    const campo = i > 0 ? w.slice(0, i).trim() : '';
    if (!/^[\w.[\]]+$/.test(campo)) throw new ErroFluigctl(`--where "${w}": use campo=valor`, 2);
    const v = w.slice(i + 1);
    // A API só aceita aspas simples em volta do valor e não documenta escape.
    if (v.includes("'")) throw new ErroFluigctl(`--where "${w}": o $filter do Fluig não aceita aspas simples no valor; use --filter`, 2);
    partes.push(`${campo} eq '${v}'`);
    campos.push(campo.replace(/\[.*$/, ''));
  }
  if (cru) partes.push(partes.length ? `(${cru})` : cru);
  return { ...(partes.length ? { filtro: partes.join(' and ') } : {}), campos };
}

export interface ConsultaRegistros {
  where?: string[];
  filtro?: string;
  campos?: string[];
  /** 0 = todos. */
  limite?: number;
}

export async function listarRegistros(o: OpcoesRegistros, documentId: number, c: ConsultaRegistros = {}): Promise<Registro[]> {
  const { filtro, campos: doWhere } = filtroDe(c.where ?? [], c.filtro);
  await conferirCampos(o, documentId, [...(c.campos ?? []), ...doWhere], '--fields/--where');
  const limite = c.limite === undefined ? 50 : c.limite === 0 ? Infinity : c.limite;
  let cards: CardRest[];
  try {
    cards = await todasAsPaginas(
      (pagina) => porta(o).listar(documentId, { ...(filtro ? { filtro } : {}), ...(c.campos?.length ? { campos: c.campos } : {}), pagina, porPagina: POR_PAGINA }),
      limite,
    );
  } catch (erro) {
    // O $filter com nome errado (ou expressão que o servidor não entende) volta 500 NullPointerException, sem mensagem.
    if (filtro && erro instanceof ErroFluigctl && /NullPointerException/.test(erro.message)) {
      throw new ErroFluigctl(`${erro.message}. Com $filter, isso costuma ser campo que o formulário não tem ou expressão fora do que a API aceita (aspas simples, eq/ne/ge/le, and/or)`, 7);
    }
    throw erro;
  }
  return cards.map((card) => ({
    documentId,
    cardId: Number(card.cardId),
    versao: Number(card.version ?? 0),
    ativo: card.activeVersion !== false,
    campos: paraCampos(card.values),
  }));
}

async function lerCard(o: OpcoesRegistros, documentId: number, cardId: number): Promise<CardRest> {
  const r = await porta(o).ler(documentId, cardId);
  if ('ausente' in r) throw new ErroFluigctl(`o registro ${cardId} não existe no formulário ${documentId} em ${serverUrl(o.server)} (${r.ausente})`, 3);
  const card = r.card;
  // Debaixo do formulário errado o servidor responde 200 com cardId nulo e a explicação num campo "Mensagem".
  if (card.cardId === null || card.cardId === undefined || Number(card.cardId) !== cardId || (card.parentDocumentId != null && Number(card.parentDocumentId) !== documentId)) {
    const mensagem = (card.values ?? []).find((v) => v.fieldId === 'Mensagem')?.value;
    throw new ErroFluigctl(
      `o registro ${cardId} não é do formulário ${documentId}` +
        (card.parentDocumentId != null && card.cardId != null ? ` (é do ${card.parentDocumentId})` : '') +
        (mensagem ? ` — o servidor respondeu: "${mensagem}"` : ''),
      3,
    );
  }
  return card;
}

async function linhasDoCard(o: OpcoesRegistros, documentId: number, cardId: number): Promise<Array<{ values?: CampoRest[] }>> {
  return todasAsPaginas((pagina) => porta(o).filhos(documentId, cardId, pagina, POR_PAGINA));
}

export async function verRegistro(o: OpcoesRegistros, documentId: number, cardId: number, comFilhos = true): Promise<Registro> {
  const card = await lerCard(o, documentId, cardId);
  return {
    documentId,
    cardId,
    versao: Number(card.version ?? 0),
    ativo: card.activeVersion !== false,
    campos: paraCampos(card.values),
    ...(comFilhos ? { tabelas: agruparLinhas(await linhasDoCard(o, documentId, cardId)) } : {}),
  };
}

/** As tabelas pai-filho do formulário de uma solicitação (o `request show --form`); `undefined` se ela não tem formulário. */
export async function tabelasDaSolicitacao(o: OpcoesRegistros, id: number): Promise<Tabela[] | undefined> {
  const alvo = await porta(o).daSolicitacao(id);
  return alvo && agruparLinhas(await linhasDoCard(o, alvo.documentId, alvo.cardId));
}

/** `campo=valor` da linha de comando, mais um JSON plano de `--fields-file`; o `--field` ganha. */
export function juntarCampos(doArquivo: unknown, campos: Array<[string, string]>): Record<string, string> {
  const saida: Record<string, string> = {};
  if (doArquivo !== undefined) {
    if (doArquivo === null || typeof doArquivo !== 'object' || Array.isArray(doArquivo)) throw new ErroFluigctl('--fields-file: use um objeto JSON plano {"campo":"valor"}', 2);
    for (const [k, v] of Object.entries(doArquivo)) {
      if (v !== null && typeof v === 'object') throw new ErroFluigctl(`--fields-file: o campo "${k}" não é texto nem número`, 2);
      saida[k] = v === null ? '' : String(v);
    }
  }
  for (const [k, v] of campos) saida[k] = v;
  return saida;
}

async function prepararEscrita(o: OpcoesRegistros, documentId: number, campos: Record<string, string>, comando: string): Promise<void> {
  const nomes = Object.keys(campos);
  if (nomes.length === 0) throw new ErroFluigctl(`${comando}: diga os campos com --field campo=valor (ou --fields-file)`, 2);
  const filhos = nomes.filter((n) => SUFIXO.test(n));
  if (filhos.length > 0) {
    throw new ErroFluigctl(
      `${comando}: ${filhos.join(', ')} é campo de linha pai-filho, e este comando não escreve linhas (a API pede uma chamada por linha e o PUT apaga as que não vão). ` +
        'Para testar um processo com tabela, use request start/move com campo___N',
      2,
    );
  }
  await conferirCampos(o, documentId, nomes, comando);
}

/** O que mudou: só os campos cujo valor no servidor é diferente. */
export interface Mudanca {
  campo: string;
  antes: string;
  depois: string;
}

export interface ResultadoCriar {
  documentId: number;
  cardId?: number;
  campos: Record<string, string>;
}

export async function criarRegistro(o: OpcoesRegistros, documentId: number, campos: Record<string, string>, dryRun: boolean): Promise<ResultadoCriar> {
  await prepararEscrita(o, documentId, campos, 'form records create');
  if (dryRun) return { documentId, campos };
  await confirmProduction(o.server, o.senha, `criar um registro no formulário ${documentId}`, o.prompt);
  const card = await porta(o).criar(documentId, Object.entries(campos).map(([fieldId, value]) => ({ fieldId, value })));
  const cardId = Number(card.cardId);
  if (!Number.isInteger(cardId) || cardId <= 0) throw new ErroFluigctl(`o servidor não devolveu o número do registro criado no formulário ${documentId}`, 7);
  const lido = paraCampos((await lerCard(o, documentId, cardId)).values);
  const diferentes = Object.entries(campos).filter(([k, v]) => lido[k] !== v).map(([k]) => k);
  if (diferentes.length) throw new ErroFluigctl(`o registro ${cardId} foi criado, mas o servidor não gravou ${diferentes.join(', ')} como enviado`, 7);
  return { documentId, cardId, campos };
}

export interface ResultadoAtualizar {
  documentId: number;
  cardId: number;
  mudancas: Mudanca[];
  /** Linhas pai-filho que vão de volta no PUT, por tabela. */
  linhas: Record<string, number>;
  versaoAntes: number;
  versaoDepois?: number;
  /** Onde ficou o registro de antes (campos e linhas), em JSON. */
  copia?: string;
}

function pastaDeCopias(o: OpcoesRegistros): string {
  if (o.pastaDeCopias) return o.pastaDeCopias;
  const estado = process.env['XDG_STATE_HOME'] || join(homedir(), '.local', 'state');
  return join(estado, 'fluigctl', 'form-records');
}

function guardarCopia(o: OpcoesRegistros, documentId: number, card: CardRest, linhas: Array<{ values?: CampoRest[] }>): string {
  const pasta = pastaDeCopias(o);
  mkdirSync(pasta, { recursive: true, mode: 0o700 });
  const nome = join(pasta, `${o.server.host}-${documentId}-${card.cardId}-v${card.version ?? 0}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(nome, JSON.stringify({ servidor: serverUrl(o.server), documentId, card: { ...card, children: linhas } }, null, 2), { mode: 0o600 });
  chmodSync(nome, 0o600);
  return nome;
}

const contarLinhas = (tabelas: Tabela[]) => Object.fromEntries(tabelas.map((t) => [t.tableId, t.linhas.length]));

export async function atualizarRegistro(o: OpcoesRegistros, documentId: number, cardId: number, campos: Record<string, string>, dryRun: boolean): Promise<ResultadoAtualizar> {
  await prepararEscrita(o, documentId, campos, 'form records update');
  const card = await lerCard(o, documentId, cardId);
  const atuais = paraCampos(card.values);
  const mudancas = Object.entries(campos)
    .filter(([k, v]) => atuais[k] !== v)
    .map(([campo, depois]) => ({ campo, antes: atuais[campo] ?? '', depois }));
  const linhasCruas = await linhasDoCard(o, documentId, cardId);
  const antes = agruparLinhas(linhasCruas);
  const base = { documentId, cardId, mudancas, linhas: contarLinhas(antes), versaoAntes: Number(card.version ?? 0) };
  if (dryRun || mudancas.length === 0) return base;

  await confirmProduction(o.server, o.senha, `atualizar o registro ${cardId} do formulário ${documentId}`, o.prompt);
  const copia = guardarCopia(o, documentId, card, linhasCruas);
  // O PUT apaga as linhas pai-filho que não vão no corpo: elas vão junto, como o /childrens as devolveu (é a receita
  // conferida no Fluiggers). O que vai do pai é só o que muda; o resto o servidor mantém.
  const valores: CampoRest[] = [
    ...mudancas.map((m) => ({ fieldId: m.campo, value: m.depois })),
    ...linhasCruas.flatMap((l) => l.values ?? []),
  ];
  const resposta = await porta(o).atualizar(documentId, cardId, valores);

  const depois = await verRegistro(o, documentId, cardId);
  const naoGravados = mudancas.filter((m) => depois.campos[m.campo] !== m.depois).map((m) => m.campo);
  const perdidas = antes
    .map((t) => ({ tableId: t.tableId, antes: t.linhas.length, depois: depois.tabelas?.find((d) => d.tableId === t.tableId)?.linhas.length ?? 0 }))
    .filter((t) => t.depois < t.antes);
  if (perdidas.length) {
    throw new ErroFluigctl(
      `o servidor atualizou o registro ${cardId}, mas sumiram linhas pai-filho (${perdidas.map((p) => `${p.tableId}: ${p.antes} → ${p.depois}`).join(', ')}). ` +
        `O registro de antes, com as linhas, está em ${copia}`,
      7,
    );
  }
  if (naoGravados.length) throw new ErroFluigctl(`o servidor respondeu ao update do registro ${cardId}, mas não gravou ${naoGravados.join(', ')}. O registro de antes está em ${copia}`, 7);
  return { ...base, versaoDepois: Number(resposta.version ?? depois.versao) || depois.versao, copia };
}

export interface ResultadoApagar {
  documentId: number;
  registros: Array<{ cardId: number; versao: number; apagado: boolean }>;
}

export async function apagarRegistros(o: OpcoesRegistros, documentId: number, cardIds: number[], dryRun: boolean): Promise<ResultadoApagar> {
  if (cardIds.length === 0) throw new ErroFluigctl('form records delete: diga o(s) cardId', 2);
  // O DELETE apaga pelo id sem conferir o formulário: cada par é relido antes, e um que não bate cancela tudo.
  const cards = [];
  for (const cardId of cardIds) cards.push(await lerCard(o, documentId, cardId));
  const registros = cards.map((c) => ({ cardId: Number(c.cardId), versao: Number(c.version ?? 0), apagado: false }));
  if (dryRun) return { documentId, registros };
  await confirmProduction(o.server, o.senha, `apagar ${cardIds.length} registro(s) do formulário ${documentId} (${cardIds.join(', ')})`, o.prompt);
  for (const r of registros) {
    await porta(o).apagar(documentId, r.cardId);
    const depois = await porta(o).ler(documentId, r.cardId);
    if ('card' in depois && depois.card.cardId != null) throw new ErroFluigctl(`o servidor respondeu ao DELETE, mas o registro ${r.cardId} continua no formulário ${documentId}`, 7);
    r.apagado = true;
  }
  return { documentId, registros };
}

// ── Saída para gente ─────────────────────────────────────────────────────────

const limpo = (t: string) => semControle(t);

export function formatarCampos(documentId: number, nomes: string[]): string {
  return [`formulário ${documentId}: ${nomes.length} campo(s)`, ...nomes.map((n) => `  ${limpo(n)}`)].join('\n');
}

export function formatarLista(documentId: number, registros: Registro[], colunas: string[]): string {
  if (registros.length === 0) return `nenhum registro no formulário ${documentId}`;
  const tabela = formatarTabela({
    colunas: ['card', 'versão', ...colunas],
    linhas: registros.map((r) => ({ card: r.cardId, versão: r.versao, ...Object.fromEntries(colunas.map((c) => [c, limpo(r.campos[c] ?? '')])) })),
  });
  return tabela + (colunas.length ? '' : '\n(escolha colunas com --fields campo1,campo2; --json traz todos os campos)');
}

export function formatarTabelas(tabelas: Tabela[]): string {
  if (tabelas.length === 0) return 'tabelas pai-filho: nenhuma linha';
  const blocos: string[] = [];
  for (const t of tabelas) {
    const colunas = [...new Set(t.linhas.flatMap((l) => Object.keys(l.campos)))].filter((c) => !CONTROLE_DA_LINHA.test(c)).sort((a, b) => a.localeCompare(b));
    blocos.push(`tabela ${limpo(t.tableId) || '(sem tableId)'}: ${t.linhas.length} linha(s)`);
    blocos.push(
      formatarTabela({
        colunas: ['rowId', ...colunas],
        linhas: t.linhas.map((l) => ({ rowId: l.rowId, ...Object.fromEntries(colunas.map((c) => [c, limpo(l.campos[c] ?? '')])) })),
      }).replace(/^/gm, '  '),
    );
  }
  return blocos.join('\n');
}

export function formatarRegistro(r: Registro): string {
  const linhas = [`registro ${r.cardId} do formulário ${r.documentId}  versão ${r.versao}${r.ativo ? '' : '  (versão inativa)'}`];
  const preenchidos = Object.entries(r.campos).filter(([, v]) => v !== '').sort(([a], [b]) => a.localeCompare(b));
  linhas.push(preenchidos.length ? 'campos preenchidos:' : 'campos: (todos vazios)');
  for (const [k, v] of preenchidos) linhas.push(`  ${limpo(k)} = ${limpo(v)}`);
  if (r.tabelas) linhas.push('', formatarTabelas(r.tabelas));
  return linhas.join('\n');
}

// ── Linha de comando ─────────────────────────────────────────────────────────

function lerArquivoDeCampos(caminho: string): unknown {
  let texto: string;
  try {
    texto = readFileSync(caminho === '-' ? 0 : caminho, 'utf8');
  } catch {
    throw new ErroFluigctl(`--fields-file: não consegui ler ${caminho}`, 3);
  }
  try {
    return JSON.parse(texto) as unknown;
  } catch {
    throw new ErroFluigctl(`--fields-file: ${caminho === '-' ? 'a entrada' : caminho} não é JSON`, 2);
  }
}

const inteiro = (v: string | undefined, nome: string): number => {
  if (!v || !/^\d+$/.test(v) || Number(v) <= 0) throw new ErroFluigctl(`${nome} "${v ?? ''}": use um número inteiro positivo`, 2);
  return Number(v);
};

/** `form fields` e `form records <ls|show|create|update|delete>`; `argv` começa no `fields`/`records`. */
export async function comandoFormRecords(argv: string[], opcoesDe: (server: Server, senha: string) => OpcoesRegistros = (server, senha) => ({ server, senha, prompt: promptPassword })): Promise<void> {
  const uso = `uso:\n${USO_FORM_RECORDS}`;
  const sub = argv[0] === 'fields' ? 'fields' : argv[1];
  const { values, positionals } = parseArgs({
    args: argv.slice(argv[0] === 'fields' ? 1 : 2),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      json: { type: 'boolean', default: false },
      fields: { type: 'string' },
      where: { type: 'string', multiple: true },
      filter: { type: 'string' },
      limit: { type: 'string' },
      'no-children': { type: 'boolean', default: false },
      field: { type: 'string', multiple: true },
      'fields-file': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const alvo = positionals[0];
  if (!values.server || !alvo || !['fields', 'ls', 'list', 'show', 'create', 'update', 'delete'].includes(sub ?? '')) throw new ErroFluigctl(uso, 2);
  const servidor = resolveServer(loadConfig(), values.server);
  const o = opcoesDe(servidor, resolvePassword(servidor));
  const documentId = await resolverFormulario(o, alvo);
  const onde = `${values.server} (${serverUrl(servidor)})`;
  const dry = values['dry-run'];
  const saida = (dados: unknown, texto: () => string) => console.log(values.json ? JSON.stringify(dados, null, 2) : texto());

  if (sub === 'fields') {
    if (positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    const nomes = await nomesDeCampo(o, documentId);
    return saida({ documentId, total: nomes.length, campos: nomes }, () => formatarCampos(documentId, nomes));
  }
  if (sub === 'ls' || sub === 'list') {
    if (positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    const colunas = (values.fields ?? '').split(',').map((c) => c.trim()).filter(Boolean);
    const limite = values.limit === undefined ? 50 : /^\d+$/.test(values.limit) ? Number(values.limit) : NaN;
    if (!Number.isInteger(limite)) throw new ErroFluigctl(`--limit "${values.limit}": use um inteiro (0 = todos)`, 2);
    const registros = await listarRegistros(o, documentId, { where: values.where ?? [], ...(values.filter ? { filtro: values.filter } : {}), campos: colunas, limite });
    return saida({ documentId, total: registros.length, registros }, () => formatarLista(documentId, registros, colunas));
  }
  if (sub === 'show') {
    if (positionals.length !== 2) throw new ErroFluigctl(uso, 2);
    const r = await verRegistro(o, documentId, inteiro(positionals[1], 'cardId'), !values['no-children']);
    return saida(r, () => formatarRegistro(r));
  }
  if (sub === 'delete') {
    if (positionals.length < 2) throw new ErroFluigctl(uso, 2);
    const r = await apagarRegistros(o, documentId, positionals.slice(1).map((c) => inteiro(c, 'cardId')), dry);
    const lista = r.registros.map((x) => x.cardId).join(', ');
    return saida(r, () => (dry ? `[dry-run] apagaria do formulário ${documentId} em ${onde}: ${lista} (conferidos no servidor). Nada foi enviado.` : `apagado(s) do formulário ${documentId}: ${lista} (conferido no servidor)`));
  }

  const campos = juntarCampos(values['fields-file'] === undefined ? undefined : lerArquivoDeCampos(values['fields-file']), (values.field ?? []).map(lerCampo));
  const aviso = 'os eventos do formulário (displayFields, validateForm) não rodam por este caminho: os dados entram sem crítica';
  if (sub === 'create') {
    if (positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    const r = await criarRegistro(o, documentId, campos, dry);
    if (!values.json) console.error(`aviso: ${aviso}`);
    return saida(r, () => (dry ? `[dry-run] criaria um registro no formulário ${documentId} em ${onde} com ${Object.keys(campos).length} campo(s) (nomes conferidos). Nada foi enviado.` : `registro ${r.cardId} criado no formulário ${documentId} (conferido no servidor)`));
  }
  if (positionals.length !== 2) throw new ErroFluigctl(uso, 2);
  const r = await atualizarRegistro(o, documentId, inteiro(positionals[1], 'cardId'), campos, dry);
  if (!values.json) console.error(`aviso: ${aviso}`);
  return saida(r, () => {
    const linhasPaiFilho = Object.entries(r.linhas).map(([t, n]) => `${t}: ${n}`).join(', ');
    const mudancas = r.mudancas.map((m) => `  ${limpo(m.campo)}: "${limpo(m.antes)}" → "${limpo(m.depois)}"`);
    if (r.mudancas.length === 0) return `o registro ${r.cardId} já tem esses valores; nada foi enviado`;
    if (dry) return [`[dry-run] o registro ${r.cardId} (versão ${r.versaoAntes}) mudaria:`, ...mudancas, linhasPaiFilho ? `  e as linhas pai-filho iriam junto (${linhasPaiFilho})` : '', 'Nada foi enviado.'].filter(Boolean).join('\n');
    return [`registro ${r.cardId} atualizado (versão ${r.versaoAntes} → ${r.versaoDepois}, conferido no servidor):`, ...mudancas, linhasPaiFilho ? `  linhas pai-filho mantidas (${linhasPaiFilho})` : '', `  o registro de antes ficou em ${r.copia}`].filter(Boolean).join('\n');
  });
}
