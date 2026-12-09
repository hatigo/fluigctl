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
 *
 * Linhas pai-filho na escrita: vão no mesmo corpo do pai, cada linha com `tableid___N` (o nome da tabela) e os campos com
 * o mesmo `___N` — o formato que o `/childrens` devolve e que o PUT aceita (é assim que o update as preserva). O `___N`
 * é do registro inteiro, não da tabela: numeram-se as linhas de todas as tabelas em sequência. O POST de criação não é
 * documentado para linhas; se o servidor criar o registro sem elas, elas vão num PUT logo em seguida, e o registro só
 * conta como criado quando a releitura do `/childrens` traz as linhas como foram enviadas.
 */

export const USO_COPY = `  fluigctl form records copy --from <servidor> --from-form <id|nome> --to <servidor> --to-form <id|nome> [--where campo=valor]...
                              [--key campo] [--dry-run] [--json]
      copia os registros de um formulário para outro (de homolog para produção, por exemplo), com as linhas pai-filho e sem os
      campos de sistema; os nomes de campo são conferidos no destino antes. --key campo pula (e lista) os registros cujo valor
      desse campo já existe no destino: rodar de novo não duplica. --dry-run mostra o que seria criado (cada registro e as
      linhas por tabela). Um agente não copia para produção: propõe com fluigctl propose form records copy (mesmas flags)`;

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
      registro de antes fica em ~/.local/state/fluigctl/form-records/.
      Linhas pai-filho vão no --fields-file: {"campo":"valor","tabela":[{"campoDaLinha":"v"},...]} (lista = linhas da tabela)
      ou a própria saída de form records show --json (campos de sistema são descartados). No create, as linhas entram
      com o registro; no update, a tabela dada SUBSTITUI as linhas dela e as outras tabelas continuam como estão
${USO_COPY}`;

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
/** Campos que o Fluig preenche sozinho (no pai e em cada linha): numa cópia ou num registro novo eles não vão. */
export const CAMPO_DE_SISTEMA = /^(companyid|masterid|documentid|cardid|version|tableid|rowid|anonymization_.*|metadata#.*)$/i;
const NOME_DE_TABELA = /^[A-Za-z_][\w-]{0,99}$/;

/** Uma tabela pai-filho a escrever: as linhas na ordem em que vão, só os campos do formulário (sem `___N`). */
export interface TabelaNova {
  tableId: string;
  linhas: Array<Record<string, string>>;
}

/** Tira os campos de sistema (os que o servidor preenche) de um registro ou de uma linha. */
export function semSistema(campos: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(campos).filter(([k]) => !CAMPO_DE_SISTEMA.test(k)));
}

/** As linhas lidas (`show`) como tabelas para escrever: sem campos de sistema, na ordem de rowId. */
export function tabelasParaEscrever(tabelas: Tabela[]): TabelaNova[] {
  return tabelas.filter((t) => t.linhas.length > 0).map((t) => ({ tableId: t.tableId, linhas: t.linhas.map((l) => semSistema(l.campos)) }));
}

/** As linhas no corpo da REST: `tableid___N` e `campo___N`, numeradas em sequência a partir de `inicio` (o N é do registro, não da tabela). */
export function valoresDasLinhas(tabelas: TabelaNova[], inicio = 1): CampoRest[] {
  const valores: CampoRest[] = [];
  let n = inicio;
  for (const t of tabelas) {
    for (const linha of t.linhas) {
      valores.push({ fieldId: `tableid___${n}`, value: t.tableId });
      for (const [k, v] of Object.entries(linha)) valores.push({ fieldId: `${k}___${n}`, value: v });
      n++;
    }
  }
  return valores;
}

/** O que falta no servidor em relação às tabelas enviadas: contagem por tabela e, linha a linha, os valores. */
export function diferencasDasLinhas(enviadas: TabelaNova[], lidas: Tabela[]): string[] {
  const problemas: string[] = [];
  for (const t of enviadas) {
    const lida = lidas.find((x) => x.tableId === t.tableId)?.linhas ?? [];
    if (lida.length !== t.linhas.length) { problemas.push(`${t.tableId}: ${t.linhas.length} linha(s) enviada(s), ${lida.length} no servidor`); continue; }
    t.linhas.forEach((linha, i) => {
      const errados = Object.entries(linha).filter(([k, v]) => (lida[i]!.campos[k] ?? '') !== v).map(([k]) => k);
      if (errados.length) problemas.push(`${t.tableId} linha ${i + 1}: ${errados.join(', ')} diferente(s)`);
    });
  }
  return problemas;
}

export const contarTabelas = (tabelas: TabelaNova[]): Record<string, number> => Object.fromEntries(tabelas.map((t) => [t.tableId, t.linhas.length]));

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

const textoDoCampo = (k: string, v: unknown, onde: string): string => {
  if (v !== null && typeof v === 'object') throw new ErroFluigctl(`${onde}: o campo "${k}" não é texto nem número`, 2);
  return v === null || v === undefined ? '' : String(v);
};

function linhaDoArquivo(tabela: string, linha: unknown, i: number): Record<string, string> {
  if (!linha || typeof linha !== 'object' || Array.isArray(linha)) throw new ErroFluigctl(`--fields-file: a linha ${i + 1} da tabela ${tabela} não é um objeto {"campo":"valor"}`, 2);
  // A saída do show traz {rowId, campos}; uma linha escrita à mão é o próprio objeto de campos.
  const o = linha as Record<string, unknown>;
  const campos = o['campos'] && typeof o['campos'] === 'object' && !Array.isArray(o['campos']) ? (o['campos'] as Record<string, unknown>) : o;
  return semSistema(Object.fromEntries(Object.entries(campos).map(([k, v]) => [k, textoDoCampo(k, v, `--fields-file (tabela ${tabela})`)])));
}

/**
 * `campo=valor` da linha de comando, mais o `--fields-file`; o `--field` ganha. O arquivo é um objeto plano (`{"campo":"valor"}`, e
 * uma lista de objetos é uma tabela pai-filho: `{"tabela":[{"campo":"v"}]}`) ou a saída de `form records show --json` (`campos` e
 * `tabelas`). Campos de sistema (companyid, cardid, version, tableid, anonymization_*...) são descartados.
 */
export function juntarEntrada(doArquivo: unknown, campos: Array<[string, string]>): { campos: Record<string, string>; tabelas: TabelaNova[] } {
  const saida: Record<string, string> = {};
  const tabelas: TabelaNova[] = [];
  if (doArquivo !== undefined) {
    if (doArquivo === null || typeof doArquivo !== 'object' || Array.isArray(doArquivo)) throw new ErroFluigctl('--fields-file: use um objeto JSON ({"campo":"valor","tabela":[{...}]}) ou a saída de form records show --json', 2);
    const o = doArquivo as Record<string, unknown>;
    const doShow = o['campos'] !== null && typeof o['campos'] === 'object' && !Array.isArray(o['campos']);
    const pai = doShow ? (o['campos'] as Record<string, unknown>) : o;
    for (const [k, v] of Object.entries(pai)) {
      if (Array.isArray(v)) { tabelas.push({ tableId: k, linhas: v.map((l, i) => linhaDoArquivo(k, l, i)) }); continue; }
      if (CAMPO_DE_SISTEMA.test(k)) continue;
      saida[k] = textoDoCampo(k, v, '--fields-file');
    }
    if (doShow && o['tabelas'] !== undefined) {
      if (!Array.isArray(o['tabelas'])) throw new ErroFluigctl('--fields-file: "tabelas" deve ser a lista do form records show --json', 2);
      for (const t of o['tabelas'] as unknown[]) {
        const tb = t as { tableId?: unknown; linhas?: unknown };
        if (!tb || typeof tb.tableId !== 'string' || !Array.isArray(tb.linhas)) throw new ErroFluigctl('--fields-file: cada item de "tabelas" tem tableId e linhas', 2);
        tabelas.push({ tableId: tb.tableId, linhas: tb.linhas.map((l, i) => linhaDoArquivo(tb.tableId as string, l, i)) });
      }
    }
  }
  for (const [k, v] of campos) saida[k] = v;
  return { campos: saida, tabelas };
}

/** Só os campos do pai (sem tabelas); continua para quem já usava. */
export function juntarCampos(doArquivo: unknown, campos: Array<[string, string]>): Record<string, string> {
  return juntarEntrada(doArquivo, campos).campos;
}

async function prepararEscrita(o: OpcoesRegistros, documentId: number, campos: Record<string, string>, comando: string, tabelas: TabelaNova[] = []): Promise<void> {
  const nomes = Object.keys(campos);
  if (nomes.length === 0 && tabelas.length === 0) throw new ErroFluigctl(`${comando}: diga os campos com --field campo=valor (ou --fields-file)`, 2);
  const filhos = nomes.filter((n) => SUFIXO.test(n));
  if (filhos.length > 0) {
    throw new ErroFluigctl(
      `${comando}: ${filhos.join(', ')} é campo de linha pai-filho com o ___N; as linhas vão no --fields-file como lista ` +
        '({"tabela":[{"campo":"valor"}]}), e o fluigctl numera e diz a tabela de cada uma',
      2,
    );
  }
  const repetidas = tabelas.map((t) => t.tableId).filter((t, i, a) => a.indexOf(t) !== i);
  if (repetidas.length) throw new ErroFluigctl(`${comando}: a tabela ${repetidas[0]} aparece duas vezes`, 2);
  for (const t of tabelas) {
    if (!NOME_DE_TABELA.test(t.tableId)) throw new ErroFluigctl(`${comando}: "${t.tableId}" não é nome de tabela pai-filho`, 2);
    for (const linha of t.linhas) {
      const ruim = Object.keys(linha).find((k) => SUFIXO.test(k) || CAMPO_DE_SISTEMA.test(k));
      if (ruim) throw new ErroFluigctl(`${comando}: na tabela ${t.tableId}, "${ruim}" não vai numa linha (sem ___N e sem campos de sistema)`, 2);
    }
  }
  await conferirCampos(o, documentId, [...nomes, ...tabelas.flatMap((t) => t.linhas.flatMap((l) => Object.keys(l)))], comando);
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
  /** Linhas pai-filho por tabela (enviadas e, sem dry-run, conferidas no servidor). */
  linhas: Record<string, number>;
}

export async function criarRegistro(o: OpcoesRegistros, documentId: number, campos: Record<string, string>, dryRun: boolean, tabelas: TabelaNova[] = []): Promise<ResultadoCriar> {
  await prepararEscrita(o, documentId, campos, 'form records create', tabelas);
  if (dryRun) return { documentId, campos, linhas: contarTabelas(tabelas) };
  const linhas = tabelas.reduce((n, t) => n + t.linhas.length, 0);
  await confirmProduction(o.server, o.senha, `criar um registro no formulário ${documentId}${linhas ? ` com ${linhas} linha(s) pai-filho` : ''}`, o.prompt);
  const cardId = await criarSemPorteiro(o, documentId, campos, tabelas);
  return { documentId, cardId, campos, linhas: contarTabelas(tabelas) };
}

/**
 * Cria e confere um registro, sem perguntar a senha de produção (quem chama já passou pelo porteiro uma vez, para todos).
 * As linhas vão no corpo do POST; se o servidor criar sem elas, vão num PUT; o registro só vale com as linhas relidas iguais.
 */
export async function criarSemPorteiro(o: OpcoesRegistros, documentId: number, campos: Record<string, string>, tabelas: TabelaNova[] = []): Promise<number> {
  const doPai = Object.entries(campos).map(([fieldId, value]) => ({ fieldId, value }));
  const dasLinhas = valoresDasLinhas(tabelas);
  const card = await porta(o).criar(documentId, [...doPai, ...dasLinhas]);
  const cardId = Number(card.cardId);
  if (!Number.isInteger(cardId) || cardId <= 0) throw new ErroFluigctl(`o servidor não devolveu o número do registro criado no formulário ${documentId}`, 7);
  const lido = paraCampos((await lerCard(o, documentId, cardId)).values);
  const diferentes = Object.entries(campos).filter(([k, v]) => lido[k] !== v).map(([k]) => k);
  if (diferentes.length) throw new ErroFluigctl(`o registro ${cardId} foi criado, mas o servidor não gravou ${diferentes.join(', ')} como enviado`, 7);
  if (dasLinhas.length === 0) return cardId;
  const cruas = await linhasDoCard(o, documentId, cardId);
  let problemas = diferencasDasLinhas(tabelas, agruparLinhas(cruas));
  if (problemas.length && cruas.length === 0) {
    // O POST ignorou as linhas: o PUT com elas no corpo é o caminho conferido (o mesmo que preserva as linhas no update).
    await porta(o).atualizar(documentId, cardId, dasLinhas);
    problemas = diferencasDasLinhas(tabelas, agruparLinhas(await linhasDoCard(o, documentId, cardId)));
  }
  if (problemas.length) throw new ErroFluigctl(`o registro ${cardId} foi criado no formulário ${documentId}, mas as linhas pai-filho não ficaram como enviadas (${problemas.slice(0, 5).join('; ')}). Confira com form records show ${documentId} ${cardId}`, 7);
  return cardId;
}

export interface ResultadoAtualizar {
  documentId: number;
  cardId: number;
  mudancas: Mudanca[];
  /** Linhas pai-filho que vão de volta no PUT, por tabela (as substituídas, com a contagem nova). */
  linhas: Record<string, number>;
  /** Tabelas cujas linhas o update substitui: antes → depois. */
  tabelasTrocadas: Array<{ tableId: string; antes: number; depois: number }>;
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

/** A tabela de uma linha crua do `/childrens`: o `tableId` solto ou o `tableid___N`. */
function tabelaDaLinha(item: { values?: CampoRest[] }): string {
  const v = item.values ?? [];
  return valor(v.find((x) => x.fieldId === 'tableId')?.value) || valor(v.find((x) => /^tableid___\d+$/i.test(x.fieldId))?.value);
}

const iguaisAsLinhas = (a: Array<Record<string, string>>, b: Array<Record<string, string>>): boolean =>
  a.length === b.length && a.every((l, i) => {
    const m = b[i]!;
    return [...new Set([...Object.keys(l), ...Object.keys(m)])].every((k) => (l[k] ?? '') === (m[k] ?? ''));
  });

export async function atualizarRegistro(o: OpcoesRegistros, documentId: number, cardId: number, campos: Record<string, string>, dryRun: boolean, tabelas: TabelaNova[] = []): Promise<ResultadoAtualizar> {
  await prepararEscrita(o, documentId, campos, 'form records update', tabelas);
  const card = await lerCard(o, documentId, cardId);
  const atuais = paraCampos(card.values);
  const mudancas = Object.entries(campos)
    .filter(([k, v]) => atuais[k] !== v)
    .map(([campo, depois]) => ({ campo, antes: atuais[campo] ?? '', depois }));
  const linhasCruas = await linhasDoCard(o, documentId, cardId);
  const antes = agruparLinhas(linhasCruas);
  const trocadas = tabelas
    .filter((t) => !iguaisAsLinhas(t.linhas, (antes.find((x) => x.tableId === t.tableId)?.linhas ?? []).map((l) => semSistema(l.campos))))
    .map((t) => ({ tableId: t.tableId, antes: antes.find((x) => x.tableId === t.tableId)?.linhas.length ?? 0, depois: t.linhas.length }));
  const novas = tabelas.filter((t) => trocadas.some((x) => x.tableId === t.tableId));
  const linhas = { ...contarLinhas(antes), ...contarTabelas(novas) };
  const base = { documentId, cardId, mudancas, linhas, tabelasTrocadas: trocadas, versaoAntes: Number(card.version ?? 0) };
  if (dryRun || (mudancas.length === 0 && trocadas.length === 0)) return base;

  await confirmProduction(o.server, o.senha, `atualizar o registro ${cardId} do formulário ${documentId}`, o.prompt);
  const copia = guardarCopia(o, documentId, card, linhasCruas);
  // O PUT apaga as linhas pai-filho que não vão no corpo: as que ficam vão junto, como o /childrens as devolveu (é a receita
  // conferida no Fluiggers); as das tabelas trocadas saem e entram as novas, numeradas depois da maior linha que já existe.
  // O que vai do pai é só o que muda; o resto o servidor mantém.
  const mantidas = linhasCruas.filter((l) => !novas.some((t) => t.tableId === tabelaDaLinha(l)));
  const maior = antes.flatMap((t) => t.linhas.map((l) => l.rowId)).reduce((m, n) => Math.max(m, n), 0);
  const valores: CampoRest[] = [
    ...mudancas.map((m) => ({ fieldId: m.campo, value: m.depois })),
    ...mantidas.flatMap((l) => l.values ?? []),
    ...valoresDasLinhas(novas, maior + 1),
  ];
  const resposta = await porta(o).atualizar(documentId, cardId, valores);

  const depois = await verRegistro(o, documentId, cardId);
  const naoGravados = mudancas.filter((m) => depois.campos[m.campo] !== m.depois).map((m) => m.campo);
  const perdidas = antes
    .filter((t) => !novas.some((x) => x.tableId === t.tableId))
    .map((t) => ({ tableId: t.tableId, antes: t.linhas.length, depois: depois.tabelas?.find((d) => d.tableId === t.tableId)?.linhas.length ?? 0 }))
    .filter((t) => t.depois < t.antes);
  if (perdidas.length) {
    throw new ErroFluigctl(
      `o servidor atualizou o registro ${cardId}, mas sumiram linhas pai-filho (${perdidas.map((p) => `${p.tableId}: ${p.antes} → ${p.depois}`).join(', ')}). ` +
        `O registro de antes, com as linhas, está em ${copia}`,
      7,
    );
  }
  const trocaErrada = diferencasDasLinhas(novas, depois.tabelas ?? []);
  if (trocaErrada.length) throw new ErroFluigctl(`o servidor atualizou o registro ${cardId}, mas as linhas trocadas não ficaram como enviadas (${trocaErrada.slice(0, 5).join('; ')}). O registro de antes está em ${copia}`, 7);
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

  const { campos, tabelas } = juntarEntrada(values['fields-file'] === undefined ? undefined : lerArquivoDeCampos(values['fields-file']), (values.field ?? []).map(lerCampo));
  const aviso = 'os eventos do formulário (displayFields, validateForm) não rodam por este caminho: os dados entram sem crítica';
  const porTabela = (l: Record<string, number>) => Object.entries(l).map(([t, n]) => `${t}: ${n}`).join(', ');
  if (sub === 'create') {
    if (positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    const r = await criarRegistro(o, documentId, campos, dry, tabelas);
    if (!values.json) console.error(`aviso: ${aviso}`);
    const comLinhas = tabelas.length ? ` e linhas pai-filho (${porTabela(r.linhas)})` : '';
    return saida(r, () => (dry ? `[dry-run] criaria um registro no formulário ${documentId} em ${onde} com ${Object.keys(campos).length} campo(s)${comLinhas} (nomes conferidos). Nada foi enviado.` : `registro ${r.cardId} criado no formulário ${documentId}${comLinhas} (conferido no servidor)`));
  }
  if (positionals.length !== 2) throw new ErroFluigctl(uso, 2);
  const r = await atualizarRegistro(o, documentId, inteiro(positionals[1], 'cardId'), campos, dry, tabelas);
  if (!values.json) console.error(`aviso: ${aviso}`);
  return saida(r, () => {
    const linhasPaiFilho = porTabela(r.linhas);
    const mudancas = r.mudancas.map((m) => `  ${limpo(m.campo)}: "${limpo(m.antes)}" → "${limpo(m.depois)}"`);
    const trocas = r.tabelasTrocadas.map((t) => `  tabela ${limpo(t.tableId)}: ${t.antes} → ${t.depois} linha(s) (substituídas)`);
    if (r.mudancas.length === 0 && r.tabelasTrocadas.length === 0) return `o registro ${r.cardId} já tem esses valores; nada foi enviado`;
    if (dry) return [`[dry-run] o registro ${r.cardId} (versão ${r.versaoAntes}) mudaria:`, ...mudancas, ...trocas, linhasPaiFilho ? `  e as linhas pai-filho iriam junto (${linhasPaiFilho})` : '', 'Nada foi enviado.'].filter(Boolean).join('\n');
    return [`registro ${r.cardId} atualizado (versão ${r.versaoAntes} → ${r.versaoDepois}, conferido no servidor):`, ...mudancas, ...trocas, linhasPaiFilho ? `  linhas pai-filho no registro (${linhasPaiFilho})` : '', `  o registro de antes ficou em ${r.copia}`].filter(Boolean).join('\n');
  });
}
