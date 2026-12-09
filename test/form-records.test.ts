import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fakeFluig, type Requisicao, type RotaResposta } from './helpers/fake-fluig.js';
import {
  agruparLinhas,
  apagarRegistros,
  atualizarRegistro,
  criarRegistro,
  filtroDe,
  formatarRegistro,
  listarRegistros,
  nomesDeCampo,
  portaReal,
  resolverFormulario,
  tabelasDaSolicitacao,
  verRegistro,
  type CampoRest,
  type OpcoesRegistros,
} from '../src/commands/form-records.js';
import type { Server } from '../src/config.js';
import { efeitoDoComando, descreverComando } from '../src/diario.js';
import { ErroFluigctl } from '../src/errors.js';

/**
 * Registros de formulário contra um Fluig de mentira que responde como o homolog do Sebrae AM respondeu: `hasNext`
 * sempre falso, `rowId`/`tableId` dentro de `values`, 400 para card que não existe e 200 com `cardId: null` para card
 * pedido debaixo do formulário errado.
 */

const WSDL = readFileSync(new URL('./fixtures/wsdl/ECMCardIndexService.wsdl', import.meta.url), 'utf8');
const env = (c: string) => `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${c}</soap:Body></soap:Envelope>`;
const json = (corpo: unknown, status = 200): RotaResposta => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) });
const naoAchado = (id: number) => json({ code: 'ECMDocumentNotFoundException', message: `Documento não encontrado. Documento: ${id}`, detailedMessage: '' }, 400);

const DOC = 118989;
const BASE = `/ecm-forms/api/v2/cardindex/${DOC}/cards`;
const CAMPOS = ['processo', 'tpSol', 'txt_descricao_NF', 'txt_codrecurso', 'txt_valorUtil'];

/** Uma linha pai-filho como o `/childrens` devolve: rowId e tableId soltos, o resto com ___N, controle trocado. */
const linha = (tabela: string, row: number, campos: Record<string, string>) => ({
  values: [
    { fieldId: 'rowId', value: String(row) },
    { fieldId: `cardid___${row}`, value: String(DOC) },
    { fieldId: `documentid___${row}`, value: '119099' },
    { fieldId: `tableid___${row}`, value: tabela },
    { fieldId: 'tableId', value: tabela },
    ...Object.entries(campos).map(([k, v]) => ({ fieldId: `${k}___${row}`, value: v })),
  ],
});

interface Estado {
  cards: Map<number, { version: number; values: Record<string, string>; filhos: Array<{ values: CampoRest[] }> }>;
  /** O PUT apaga as linhas que não vão no corpo (o comportamento relatado). */
  putApagaFilhos?: boolean;
  /** Para a paginação: quantos cards extras gerar. */
  extras?: number;
}

function servidorDeMentira(e: Estado): Record<string, RotaResposta | ((r: Requisicao) => RotaResposta)> {
  const cardJson = (id: number) => {
    const c = e.cards.get(id)!;
    return { cardId: id, version: c.version, companyId: 0, parentDocumentId: DOC, activeVersion: true, values: Object.entries(c.values).map(([fieldId, value]) => ({ fieldId, value })), children: [] };
  };
  const rotas: Record<string, RotaResposta | ((r: Requisicao) => RotaResposta)> = {
    '/portal/api/servlet/login.do': { headers: { 'set-cookie': 'JSESSIONID=abc; Path=/' }, body: '' },
    '/webdesk/ECMCardIndexService': (req) => (req.method === 'GET'
      ? { headers: { 'content-type': 'text/xml' }, body: WSDL }
      : { headers: { 'content-type': 'text/xml' }, body: env(`<ns2:getFormFieldsResponse xmlns:ns2="http://ws.dm.ecm.technology.totvs.com/"><result>${CAMPOS.map((c) => `<item>${c}</item>`).join('')}</result></ns2:getFormFieldsResponse>`) }),
    [BASE]: (req) => {
      if (req.method === 'POST') {
        const id = 200000 + e.cards.size;
        const enviados = (JSON.parse(req.body) as { values: CampoRest[] }).values;
        const values = Object.fromEntries(enviados.filter((v) => !/___\d+$/.test(v.fieldId)).map((v) => [v.fieldId, v.value ?? '']));
        // As linhas do corpo (tableid___N + campo___N) viram linhas, como o /childrens as devolve.
        const ns = [...new Set(enviados.map((v) => /___(\d+)$/.exec(v.fieldId)?.[1]).filter((n): n is string => !!n))];
        const filhos = ns.map((n) => linha(enviados.find((v) => v.fieldId === `tableid___${n}`)?.value ?? '', Number(n), Object.fromEntries(enviados.filter((v) => v.fieldId.endsWith(`___${n}`) && !v.fieldId.startsWith('tableid___')).map((v) => [v.fieldId.replace(/___\d+$/, ''), v.value ?? '']))));
        e.cards.set(id, { version: 1000, values, filhos });
        return json(cardJson(id));
      }
      const q = new URL(req.url, 'http://x').searchParams;
      if ((q.get('$filter') ?? '').includes('naoexiste')) return json({ code: 'NullPointerException', message: '', detailedMessage: '' }, 500);
      for (let i = 0; i < (e.extras ?? 0); i++) if (!e.cards.has(300000 + i)) e.cards.set(300000 + i, { version: 1000, values: { processo: String(i) }, filhos: [] });
      const todos = [...e.cards.keys()];
      const pagina = Number(q.get('page')), tamanho = Number(q.get('pageSize'));
      return json({ items: todos.slice((pagina - 1) * tamanho, pagina * tamanho).map(cardJson), hasNext: false });
    },
    '/ecm-forms/api/v2/cardindex/1/cards/119099': json({ cardId: null, version: 0, parentDocumentId: null, values: [{ fieldId: 'Mensagem', value: 'Usuário sem permissão para consultar esse dataset.' }], children: [] }),
    '/process-management/api/v2/requests': json({ items: [{ processInstanceId: 37350, formId: DOC, formRecordId: 119099 }], hasNext: false }),
  };
  for (const id of [119099, 1, 200000, 200001, 200002]) {
    rotas[`${BASE}/${id}`] = (req) => {
      const c = e.cards.get(id);
      if (!c) return naoAchado(id);
      if (req.method === 'DELETE') { e.cards.delete(id); return { status: 204 }; }
      if (req.method === 'PUT') {
        const enviados = (JSON.parse(req.body) as { values: CampoRest[] }).values;
        const doPai = enviados.filter((v) => !/___\d+$/.test(v.fieldId) && v.fieldId !== 'rowId' && v.fieldId !== 'tableId');
        for (const v of doPai) c.values[v.fieldId] = v.value ?? '';
        c.version += 1000;
        if (e.putApagaFilhos) c.filhos = [];
        return json(cardJson(id));
      }
      return json(cardJson(id));
    };
    rotas[`${BASE}/${id}/childrens`] = () => {
      const c = e.cards.get(id);
      return c ? json({ items: c.filhos, hasNext: false }) : naoAchado(id);
    };
  }
  return rotas;
}

const SERVER: Server = { host: '127.0.0.1', port: 0, ssl: false, username: 'admin', companyId: 1, userCode: 'admin', passwordEnv: 'X' };

async function montar(t: test.TestContext, e: Estado, server: Partial<Server> = {}, prompt = async () => 'segredo') {
  const fluig = await fakeFluig(servidorDeMentira(e));
  t.after(() => fluig.close());
  const porta = Number(new URL(fluig.url).port);
  const copias = mkdtempSync(join(tmpdir(), 'form-records-'));
  t.after(() => rmSync(copias, { recursive: true, force: true }));
  const s = { ...SERVER, port: porta, ...server };
  const o: OpcoesRegistros = { server: s, senha: 'segredo', prompt, porta: portaReal(s, 'segredo'), pastaDeCopias: copias };
  const escritas = () => fluig.requests.filter((r) => r.url.startsWith('/ecm-forms') && r.method !== 'GET');
  return { fluig, o, copias, escritas };
}

const estadoBase = (): Estado => ({
  cards: new Map([[119099, {
    version: 1000,
    values: { processo: '37350', tpSol: 'emissaoNF', txt_descricao_NF: '' },
    // Fora de ordem, como o servidor às vezes devolve.
    filhos: [linha('dadosrateio', 3, { txt_codrecurso: 'C', txt_valorUtil: '3,00' }), linha('itens', 1, { txt_codrecurso: 'X' }), linha('dadosrateio', 1, { txt_codrecurso: 'A', txt_valorUtil: '1,00' }), linha('dadosrateio', 2, { txt_codrecurso: 'B', txt_valorUtil: '2,00' })],
  }]]),
});

test('form fields: SOAP getFormFields com o documentId, em ordem', async (t) => {
  const { fluig, o } = await montar(t, estadoBase());
  assert.deepEqual(await nomesDeCampo(o, DOC), [...CAMPOS].sort((a, b) => a.localeCompare(b)));
  const soap = fluig.requests.find((r) => r.method === 'POST' && r.url === '/webdesk/ECMCardIndexService')!.body;
  assert.match(soap, /<documentId>118989<\/documentId>/);
  assert.match(soap, /<username>admin<\/username>/);
});

test('ls: pagina até a página incompleta (o hasNext do servidor mente) e respeita o limite', async (t) => {
  const { fluig, o } = await montar(t, { ...estadoBase(), extras: 150 });
  assert.equal((await listarRegistros(o, DOC, { limite: 0 })).length, 151);
  const paginas = fluig.requests.filter((r) => r.url.startsWith(`${BASE}?`)).map((r) => new URL(r.url, 'http://x').searchParams);
  assert.deepEqual(paginas.map((p) => [p.get('page'), p.get('pageSize')]), [['1', '100'], ['2', '100']], 'nunca pageSize=1, que devolve tudo');
  assert.equal((await listarRegistros(o, DOC)).length, 50, 'limite padrão');
  assert.equal((await listarRegistros(o, DOC, { limite: 3 })).length, 3);
});

test('ls: --where vira $filter, e campo que o formulário não tem é recusado antes de consultar', async (t) => {
  const { fluig, o } = await montar(t, estadoBase());
  await listarRegistros(o, DOC, { where: ['processo=37350', 'tpSol=emissaoNF'], campos: ['processo'] });
  const url = new URL(fluig.requests.filter((r) => r.url.startsWith(`${BASE}?`)).at(-1)!.url, 'http://x');
  assert.equal(url.searchParams.get('$filter'), "processo eq '37350' and tpSol eq 'emissaoNF'");
  assert.deepEqual(url.searchParams.getAll('fields'), ['processo']);
  const antes = fluig.requests.length;
  await assert.rejects(listarRegistros(o, DOC, { where: ['tpsol=x'] }), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 6 && /tpsol \(seria tpSol\?\)/.test(e.message));
  assert.ok(!fluig.requests.slice(antes).some((r) => r.url.startsWith(BASE)), 'não consultou');
  assert.throws(() => filtroDe(["nome=d'avila"], undefined), /aspas simples/);
  assert.equal(filtroDe(['a=1'], "b eq '2' or b eq '3'").filtro, "a eq '1' and (b eq '2' or b eq '3')");
});

test('ls: o 500 NullPointerException do $filter cru vem com a explicação', async (t) => {
  const { o } = await montar(t, estadoBase());
  await assert.rejects(listarRegistros(o, DOC, { filtro: "naoexiste eq '1'" }), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 7 && /NullPointerException.*campo que o formulário não tem/.test(e.message));
});

test('show: linhas pai-filho agrupadas por tabela e em ordem de rowId, sem o ___N', async (t) => {
  const { o } = await montar(t, estadoBase());
  const r = await verRegistro(o, DOC, 119099);
  assert.deepEqual(r.tabelas!.map((tb) => [tb.tableId, tb.linhas.map((l) => l.rowId)]), [['dadosrateio', [1, 2, 3]], ['itens', [1]]]);
  assert.deepEqual(r.tabelas![0]!.linhas.map((l) => l.campos['txt_codrecurso']), ['A', 'B', 'C']);
  assert.equal(r.tabelas![0]!.linhas[0]!.campos['documentid'], '119099', 'o --json mantém os campos de controle');
  const texto = formatarRegistro(r);
  assert.match(texto, /tabela dadosrateio: 3 linha\(s\)/);
  assert.doesNotMatch(texto, /documentid|cardid/, 'o modo humano esconde o controle');
  assert.match(texto, /processo = 37350/);
  assert.equal((await verRegistro(o, DOC, 119099, false)).tabelas, undefined);
});

test('show: card que não existe e card debaixo do formulário errado são "não encontrado" (3)', async (t) => {
  const { o } = await montar(t, estadoBase());
  await assert.rejects(verRegistro(o, DOC, 1), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 3 && /Documento não encontrado/.test(e.message));
  await assert.rejects(verRegistro(o, 1, 119099), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 3 && /não é do formulário 1.*sem permissão/.test(e.message));
});

test('agrupar: sem tableId solto, vale o tableid___N; sem rowId, o sufixo', () => {
  const t = agruparLinhas([{ values: [{ fieldId: 'tableid___2', value: 't' }, { fieldId: 'x___2', value: 'b' }] }, { values: [{ fieldId: 'tableid___1', value: 't' }, { fieldId: 'x___1', value: 'a' }] }]);
  assert.deepEqual(t, [{ tableId: 't', linhas: [{ rowId: 1, campos: { tableid: 't', x: 'a' } }, { rowId: 2, campos: { tableid: 't', x: 'b' } }] }]);
});

test('create: dry-run e nome errado não escrevem; o real confere relendo', async (t) => {
  const e = estadoBase();
  const { o, escritas } = await montar(t, e);
  assert.deepEqual(await criarRegistro(o, DOC, { tpSol: 'x' }, true), { documentId: DOC, campos: { tpSol: 'x' }, linhas: {} });
  await assert.rejects(criarRegistro(o, DOC, { tpsol: 'x' }, false), (x: unknown) => x instanceof ErroFluigctl && x.codigo === 6);
  await assert.rejects(criarRegistro(o, DOC, { 'txt_valorUtil___1': '1' }, false), (x: unknown) => x instanceof ErroFluigctl && x.codigo === 2 && /linha pai-filho/.test(x.message));
  await assert.rejects(criarRegistro(o, DOC, {}, false), (x: unknown) => x instanceof ErroFluigctl && x.codigo === 2);
  assert.deepEqual(escritas(), []);
  const r = await criarRegistro(o, DOC, { tpSol: 'novo', processo: '1' }, false);
  assert.equal(r.cardId, 200001);
  assert.deepEqual(JSON.parse(escritas()[0]!.body), { values: [{ fieldId: 'tpSol', value: 'novo' }, { fieldId: 'processo', value: '1' }] });
});

test('create com linhas pai-filho: vão no corpo do POST como tableid___N e campo___N, numeradas no registro todo, e são relidas', async (t) => {
  const e = estadoBase();
  const { o, escritas } = await montar(t, e);
  const r = await criarRegistro(o, DOC, { tpSol: 'novo' }, false, [
    { tableId: 'dadosrateio', linhas: [{ txt_codrecurso: 'A', txt_valorUtil: '1,00' }, { txt_codrecurso: 'B', txt_valorUtil: '2,00' }] },
    { tableId: 'itens', linhas: [{ txt_codrecurso: 'X' }] },
  ]);
  assert.deepEqual(r.linhas, { dadosrateio: 2, itens: 1 });
  assert.equal(escritas().length, 1, 'um POST só');
  assert.deepEqual(JSON.parse(escritas()[0]!.body), { values: [
    { fieldId: 'tpSol', value: 'novo' },
    { fieldId: 'tableid___1', value: 'dadosrateio' }, { fieldId: 'txt_codrecurso___1', value: 'A' }, { fieldId: 'txt_valorUtil___1', value: '1,00' },
    { fieldId: 'tableid___2', value: 'dadosrateio' }, { fieldId: 'txt_codrecurso___2', value: 'B' }, { fieldId: 'txt_valorUtil___2', value: '2,00' },
    { fieldId: 'tableid___3', value: 'itens' }, { fieldId: 'txt_codrecurso___3', value: 'X' },
  ] });
  const lido = await verRegistro(o, DOC, r.cardId!);
  assert.deepEqual(lido.tabelas!.map((tb) => [tb.tableId, tb.linhas.length]), [['dadosrateio', 2], ['itens', 1]]);
});

test('create em produção: senha digitada errada não escreve (5)', async (t) => {
  const { o, escritas } = await montar(t, estadoBase(), { prod: true }, async () => 'errada');
  await assert.rejects(criarRegistro(o, DOC, { tpSol: 'x' }, false), (x: unknown) => x instanceof ErroFluigctl && x.codigo === 5);
  assert.deepEqual(escritas(), []);
});

test('update: só o que muda vai do pai, as linhas pai-filho vão junto e o registro de antes fica guardado', async (t) => {
  const e = estadoBase();
  const { o, escritas, copias } = await montar(t, e);
  const seco = await atualizarRegistro(o, DOC, 119099, { tpSol: 'emissaoNF', txt_descricao_NF: 'novo' }, true);
  assert.deepEqual(seco.mudancas, [{ campo: 'txt_descricao_NF', antes: '', depois: 'novo' }]);
  assert.deepEqual(seco.linhas, { dadosrateio: 3, itens: 1 });
  assert.deepEqual(escritas(), [], 'dry-run');
  assert.deepEqual((await atualizarRegistro(o, DOC, 119099, { tpSol: 'emissaoNF' }, false)).mudancas, []);
  assert.deepEqual(escritas(), [], 'nada muda, nada vai');

  const r = await atualizarRegistro(o, DOC, 119099, { txt_descricao_NF: 'novo' }, false);
  assert.deepEqual([r.versaoAntes, r.versaoDepois], [1000, 2000]);
  const corpo = JSON.parse(escritas()[0]!.body) as { values: CampoRest[] };
  assert.deepEqual(corpo.values[0], { fieldId: 'txt_descricao_NF', value: 'novo' });
  assert.ok(corpo.values.some((v) => v.fieldId === 'txt_codrecurso___3' && v.value === 'C'), 'as linhas foram junto');
  assert.ok(!corpo.values.some((v) => v.fieldId === 'processo'), 'campo que não muda não vai');
  assert.ok(r.copia?.startsWith(copias) && existsSync(r.copia));
  const copia = JSON.parse(readFileSync(r.copia!, 'utf8')) as { card: { values: CampoRest[]; children: unknown[] } };
  assert.equal(copia.card.children.length, 4);
});

test('update: se o servidor apagar as linhas pai-filho, é erro com o caminho da cópia', async (t) => {
  const { o } = await montar(t, { ...estadoBase(), putApagaFilhos: true });
  await assert.rejects(atualizarRegistro(o, DOC, 119099, { txt_descricao_NF: 'x' }, false), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 7 && /sumiram linhas pai-filho \(dadosrateio: 3 → 0, itens: 1 → 0\).*form-records-/.test(e.message));
});

test('delete: confere o par antes (a API apaga pelo id sem conferir o formulário), dry-run não apaga', async (t) => {
  const e = estadoBase();
  const { o, escritas } = await montar(t, e);
  await assert.rejects(apagarRegistros(o, 1, [119099], false), (x: unknown) => x instanceof ErroFluigctl && x.codigo === 3);
  await assert.rejects(apagarRegistros(o, DOC, [119099, 1], false), (x: unknown) => x instanceof ErroFluigctl && x.codigo === 3, 'um par errado cancela todos');
  assert.deepEqual((await apagarRegistros(o, DOC, [119099], true)).registros, [{ cardId: 119099, versao: 1000, apagado: false }]);
  assert.deepEqual(escritas(), []);
  assert.deepEqual((await apagarRegistros(o, DOC, [119099], false)).registros, [{ cardId: 119099, versao: 1000, apagado: true }]);
  assert.deepEqual(escritas().map((r) => [r.method, r.url]), [['DELETE', `${BASE}/119099`]]);
  assert.equal(e.cards.has(119099), false);
});

test('request show --form: as tabelas vêm do card da solicitação', async (t) => {
  const { o, fluig } = await montar(t, estadoBase());
  const tabelas = await tabelasDaSolicitacao(o, 37350);
  assert.deepEqual(tabelas!.map((tb) => tb.tableId), ['dadosrateio', 'itens']);
  assert.ok(fluig.requests.some((r) => r.url === '/process-management/api/v2/requests?processInstanceId=37350'));
});

test('diário: create/update/delete são escrita no servidor; fields, ls e show são leitura', () => {
  for (const c of ['create', 'update', 'delete']) {
    const d = descreverComando(['form', 'records', c, '118989', '--server', 'hml', '--dry-run']);
    assert.deepEqual([d.comando, d.efeito, d.simulacao, d.servidor], [`form records ${c}`, 'servidor', true, 'hml']);
  }
  for (const c of ['form records ls', 'form records show', 'form fields']) assert.equal(efeitoDoComando(c), 'leitura', c);
});

test('o formulário pelo documentId, pela pasta local ou pelo nome (descrição ou dataset); dúvida é 6', async (t) => {
  const pasta = mkdtempSync(join(tmpdir(), 'form-alvo-'));
  t.after(() => rmSync(pasta, { recursive: true, force: true }));
  const catalogo = [
    { documentId: 118989, documentDescription: 'SolicitacoesUCOF', datasetName: 'dsSolicitacoesUCOF' },
    { documentId: 5, documentDescription: 'duplo', datasetName: 'dsA' },
    { documentId: 6, documentDescription: 'duplo', datasetName: 'dsB' },
  ];
  const o = { server: SERVER, senha: 's', prompt: async () => 's', porta: { formularios: async () => catalogo } as unknown as OpcoesRegistros['porta'] } as OpcoesRegistros;
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(pasta, 'SolicitacoesUCOF'));
  assert.equal(await resolverFormulario(o, '42'), 42);
  assert.equal(await resolverFormulario(o, 'SolicitacoesUCOF'), 118989);
  assert.equal(await resolverFormulario(o, 'dsSolicitacoesUCOF'), 118989);
  assert.equal(await resolverFormulario(o, join(pasta, 'SolicitacoesUCOF')), 118989);
  await assert.rejects(resolverFormulario(o, 'duplo'), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 6 && /5 \(dsA\), 6 \(dsB\)/.test(e.message));
  await assert.rejects(resolverFormulario(o, 'nenhum'), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 6);
});
