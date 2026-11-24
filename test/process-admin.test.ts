import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fakeFluig, type Requisicao, type RotaResposta } from './helpers/fake-fluig.js';
import { apiGet, apiPost, comandoApi } from '../src/commands/api.js';
import { apagarVersao, comandoProcessAdmin, retirarVersao } from '../src/commands/process-admin.js';
import { converter, lerMapa, lerSolicitacoes, planejarConversao } from '../src/commands/process-convert.js';
import { calcularPrazo, dataParaOServidor, segundosDa } from '../src/commands/process-deadline.js';
import { errosDoProcesso, sqlDosErros } from '../src/commands/process-error-log.js';
import { definicaoDoProcesso } from '../src/commands/process-states.js';
import type { Server } from '../src/config.js';
import { efeitoDoComando } from '../src/diario.js';
import { ErroFluigctl } from '../src/errors.js';
import { apiDoServidor, caminhoDaApi } from '../src/fluig/api-rest.js';

/**
 * Administração de processo (versões, conversão, definição, log de erro, prazo) e o escape hatch `api`, contra um
 * Fluig de mentira em 127.0.0.1 que responde como o homolog do Sebrae AM respondeu.
 */

const LOGIN = '/portal/api/servlet/login.do';
const V2 = '/process-management/api/v2/processes/compras';
const json = (corpo: unknown, status = 200): RotaResposta => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) });
const erroV2 = (status: number, message: string): RotaResposta => json({ code: 'BPMException', message, detailedMessage: '' }, status);
const falhou = (codigo: number) => (e: unknown) => e instanceof ErroFluigctl && e.codigo === codigo;

interface Estado {
  versoes: Array<{ version: number; active: boolean; editing: boolean }>;
  /** número → { versão, etapa ativa, aberta } */
  solicitacoes: Map<number, { versao: number; etapas: number[]; aberta: boolean }>;
  etapas: Record<number, Array<{ sequence: number; stateName: string; bpmnType: string; deadline?: number; mecanismo?: [string, string, string] }>>;
  custom: string[];
}

function estadoPadrao(): Estado {
  const tarefa = (sequence: number, stateName: string, mecanismo?: [string, string, string], deadline = 0) => ({ sequence, stateName, bpmnType: 'TASK_NORMAL', deadline, ...(mecanismo ? { mecanismo } : {}) });
  return {
    versoes: [{ version: 1, active: false, editing: false }, { version: 2, active: true, editing: false }, { version: 3, active: false, editing: true }],
    solicitacoes: new Map([[101, { versao: 1, etapas: [5], aberta: true }], [102, { versao: 1, etapas: [7], aberta: true }], [103, { versao: 2, etapas: [5], aberta: true }], [104, { versao: 1, etapas: [5], aberta: false }]]),
    etapas: {
      1: [{ sequence: 4, stateName: 'Início', bpmnType: 'START_EVENT_NORMAL' }, tarefa(5, 'Aprovar', ['Pool Grupo', 'Atribuição para um Grupo', '<AssignmentController><Group>compras</Group></AssignmentController>']), tarefa(7, 'Conferir')],
      2: [{ sequence: 4, stateName: 'Início', bpmnType: 'START_EVENT_NORMAL' }, tarefa(5, 'Aprovar', ['resp_compras', 'resp_compras', ''], 28800), tarefa(9, 'Conferir nota'), { sequence: 12, stateName: 'Integrar', bpmnType: 'TASK_SERVICE' }],
      3: [],
    },
    custom: ['resp_compras'],
  };
}

/** O Fluig de mentira: lê e escreve no `Estado`, e registra cada pedido. */
async function fluigDeMentira(e: Estado, extra: Record<string, RotaResposta | ((r: Requisicao) => RotaResposta)> = {}) {
  const estados = (v: number): RotaResposta => json({
    hasNext: false,
    items: (e.etapas[v] ?? []).map((s) => ({
      processId: 'compras', processVersion: v, sequence: s.sequence, stateName: s.stateName, bpmnType: s.bpmnType,
      configuration: { deadline: s.deadline ?? 0, assignmentConfiguration: s.mecanismo ? { assignment: { id: s.mecanismo[0], name: s.mecanismo[1] }, configuration: s.mecanismo[2] } : { assignment: {} } },
    })),
  });
  const rotas: Record<string, RotaResposta | ((r: Requisicao) => RotaResposta)> = {
    [LOGIN]: { headers: { 'set-cookie': 'JSESSIONID=abc; Path=/' } },
    [`${V2}/process-versions`]: () => json({ items: e.versoes.map((v) => ({ processId: 'compras', ...v })) }),
    [`${V2}/process-versions/1/states`]: () => estados(1),
    [`${V2}/process-versions/2/states`]: () => estados(2),
    [`${V2}/process-versions/3/states`]: () => estados(3),
    '/ecm/api/rest/ecm/mechanism/getCustomAttributionMechanismList': () => json(e.custom.map((id) => ({ attributionMecanismPK: { companyId: 1, attributionMecanismId: id }, name: id }))),
    [`${V2}/process-versions/2/withdraw`]: () => { e.versoes.find((v) => v.version === 2)!.active = false; return { status: 204 }; },
    [`${V2}/process-versions/3`]: (r) => { if (r.method === 'DELETE') e.versoes = e.versoes.filter((v) => v.version !== 3); return { status: 204 }; },
    '/process-management/api/v2/processes/convertProcess': (r) => {
      const q = new URL(r.url, 'http://x').searchParams;
      const s = e.solicitacoes.get(Number(q.get('processInstanceId')));
      if (!s) return erroV2(500, 'Solicitação não encontrada');
      s.versao = Number(q.get('newVersion'));
      s.etapas = q.getAll('newStates').map(Number);
      return { status: 200, body: '' };
    },
    '/api/public/ecm/dataset/datasets': (r) => {
      const c = JSON.parse(r.body) as { name: string; constraints: Array<{ _field: string; _initialValue: string; _finalValue: string }> | null };
      const valor = (campo: string) => c.constraints?.find((x) => x._field === campo);
      const todas = [...e.solicitacoes].map(([n, s]) => ({ n, ...s }));
      if (c.name === 'workflowProcess') {
        const num = valor('workflowProcessPK.processInstanceId'), versao = valor('version');
        const linhas = todas
          .filter((s) => (!num || s.n === Number(num._initialValue)) && (!versao || s.versao === Number(versao._initialValue)) && (!valor('status') || s.aberta))
          .map((s) => ({ 'workflowProcessPK.processInstanceId': s.n, processId: 'compras', version: s.versao, status: s.aberta ? 0 : 2, endDateProcess: s.aberta ? null : 1 }));
        return json({ content: { columns: ['processId'], values: linhas } });
      }
      if (c.name === 'processHistory') {
        const faixa = valor('processHistoryPK.processInstanceId')!;
        const linhas = todas.filter((s) => s.n >= Number(faixa._initialValue) && s.n <= Number(faixa._finalValue))
          .flatMap((s) => s.etapas.map((st) => ({ 'processHistoryPK.processInstanceId': s.n, stateSequence: st, active: true })));
        return json({ content: { columns: ['stateSequence'], values: linhas } });
      }
      return json({ content: {} });
    },
    ...extra,
  };
  const fluig = await fakeFluig(rotas);
  const u = new URL(fluig.url);
  const server: Server = { host: u.hostname, port: Number(u.port), ssl: false, username: 'admin', companyId: 1, userCode: 'admin', passwordEnv: 'X' };
  const escritas = () => fluig.requests.filter((r) => r.method !== 'GET' && r.url !== LOGIN && !r.url.startsWith('/api/public/ecm/dataset'));
  return { fluig, server, escritas, chamar: apiDoServidor(server, 'segredo') };
}

const semPrompt = async (): Promise<string> => { throw new Error('sem terminal'); };

test('states: cada etapa com tipo, prazo e atribuição; o customizado vem marcado; os três expands vão na rota', async () => {
  const f = await fluigDeMentira(estadoPadrao());
  try {
    const d = await definicaoDoProcesso(f.chamar, f.server, 'compras');
    assert.equal(d.versao, 2, 'sem --version, a em uso');
    assert.equal(d.emUso, true);
    const aprovar = d.etapas.find((e) => e.sequencia === 5)!;
    assert.deepEqual(aprovar.atribuicao, { mecanismo: 'resp_compras', id: 'resp_compras', customizado: true, configuracao: {} });
    assert.equal(aprovar.prazoSegundos, 28800);
    assert.equal(d.etapas.find((e) => e.sequencia === 12)!.tipo, 'service task');
    const v1 = await definicaoDoProcesso(f.chamar, f.server, 'compras', 1);
    assert.deepEqual(v1.etapas.find((e) => e.sequencia === 5)!.atribuicao, { mecanismo: 'Atribuição para um Grupo', id: 'Pool Grupo', customizado: false, configuracao: { Group: 'compras' } });
    const pedido = f.fluig.requests.find((r) => r.url.startsWith(`${V2}/process-versions/2/states`))!.url;
    for (const x of ['configuration', 'configuration.assignmentConfiguration', 'configuration.assignmentConfiguration.configuration']) assert.ok(pedido.includes(`expand=${encodeURIComponent(x)}&`) || pedido.includes(`expand=${encodeURIComponent(x)}`), `expand ${x}`);
    assert.ok(!pedido.includes('interactives'), 'todas as etapas, inclusive service task');
    await assert.rejects(definicaoDoProcesso(f.chamar, f.server, 'compras', 9), falhou(6));
  } finally { await f.fluig.close(); }
});

test('states: processo que não existe é 6; a lista de customizados que falha não derruba a leitura', async () => {
  const e = estadoPadrao();
  const f = await fluigDeMentira(e, {
    [`${V2}/process-versions`]: erroV2(404, 'Definição do Processo não encontrada'),
  });
  try { await assert.rejects(definicaoDoProcesso(f.chamar, f.server, 'compras'), falhou(6)); } finally { await f.fluig.close(); }
  const g = await fluigDeMentira(estadoPadrao(), { '/ecm/api/rest/ecm/mechanism/getCustomAttributionMechanismList': erroV2(500, 'sem permissão') });
  try {
    const d = await definicaoDoProcesso(g.chamar, g.server, 'compras');
    assert.equal(d.etapas.find((x) => x.sequencia === 5)!.atribuicao!.customizado, undefined);
  } finally { await g.fluig.close(); }
});

test('withdraw: dry-run não envia; a escrita é conferida relendo; OK que não mudou nada é 7; erro do servidor é 7; produção sem terminal é 5', async () => {
  const f = await fluigDeMentira(estadoPadrao());
  const o = (server: Server) => ({ server, senha: 'segredo', prompt: semPrompt, chamar: f.chamar });
  try {
    const dry = await retirarVersao(o(f.server), 'compras', 2, true);
    assert.equal(dry.abertas, 1);
    assert.equal(f.escritas().length, 0, 'dry-run não envia');
    await assert.rejects(retirarVersao(o(f.server), 'compras', 1), falhou(6), 'versão antiga não está liberada');
    await assert.rejects(retirarVersao(o({ ...f.server, prod: true }), 'compras', 2), falhou(5));
    assert.equal(f.escritas().length, 0, 'o porteiro barra antes de enviar');
    const r = await retirarVersao(o(f.server), 'compras', 2);
    assert.equal(r.depois!.ativa, false);
    assert.equal(r.emUsoDepois, undefined);
    assert.deepEqual(f.escritas().map((x) => `${x.method} ${x.url}`), [`POST ${V2}/process-versions/2/withdraw`]);
  } finally { await f.fluig.close(); }

  const teimoso = await fluigDeMentira(estadoPadrao(), { [`${V2}/process-versions/2/withdraw`]: { status: 204 } });
  try { await assert.rejects(retirarVersao({ server: teimoso.server, senha: 's', prompt: semPrompt, chamar: teimoso.chamar }, 'compras', 2), (e) => falhou(7)(e) && /continua liberada/.test((e as Error).message)); } finally { await teimoso.fluig.close(); }
  const recusa = await fluigDeMentira(estadoPadrao(), { [`${V2}/process-versions/2/withdraw`]: erroV2(500, 'Versão possui solicitações') });
  try { await assert.rejects(retirarVersao({ server: recusa.server, senha: 's', prompt: semPrompt, chamar: recusa.chamar }, 'compras', 2), (e) => falhou(7)(e) && /Versão possui solicitações \(HTTP 500\)/.test((e as Error).message)); } finally { await recusa.fluig.close(); }
});

test('delete-version: recusa a liberada, a única e a que tem aberta antes de enviar; dry-run não envia; apaga e confere', async () => {
  const e = estadoPadrao();
  const f = await fluigDeMentira(e);
  const o = { server: f.server, senha: 's', prompt: semPrompt, chamar: f.chamar };
  try {
    await assert.rejects(apagarVersao(o, 'compras', 2), (x) => falhou(6)(x) && /process withdraw compras --version 2/.test((x as Error).message));
    await assert.rejects(apagarVersao(o, 'compras', 1), (x) => falhou(6)(x) && /2 solicitação\(ões\) aberta\(s\) \(101, 102\)/.test((x as Error).message));
    await apagarVersao(o, 'compras', 3, true);
    assert.equal(f.escritas().length, 0);
    await apagarVersao(o, 'compras', 3);
    assert.deepEqual(f.escritas().map((x) => `${x.method} ${x.url}`), [`DELETE ${V2}/process-versions/3`]);
    assert.deepEqual(e.versoes.map((v) => v.version), [1, 2]);
    e.versoes = [{ version: 3, active: false, editing: true }];
    await assert.rejects(apagarVersao(o, 'compras', 3), (x) => falhou(6)(x) && /apaga o processo inteiro/.test((x as Error).message));
  } finally { await f.fluig.close(); }
  const recusa = await fluigDeMentira(estadoPadrao(), { [`${V2}/process-versions/3`]: erroV2(500, 'BPMProcessDefinitionVersionReleasedException') });
  try { await assert.rejects(apagarVersao({ server: recusa.server, senha: 's', prompt: semPrompt, chamar: recusa.chamar }, 'compras', 3), falhou(7)); } finally { await recusa.fluig.close(); }
});

test('convert-requests: plano pela mesma sequence; etapa ocupada sem destino recusa sem enviar; --map resolve; uma por vez e conferida', async () => {
  const e = estadoPadrao();
  const f = await fluigDeMentira(e);
  const o = { server: f.server, senha: 's', prompt: semPrompt, chamar: f.chamar };
  try {
    const plano = await planejarConversao(f.chamar, f.server, { processId: 'compras', de: 1, para: 2 });
    assert.deepEqual(plano.abertas, [101, 102], 'a 104 está finalizada e a 103 já é da v2');
    assert.deepEqual(plano.pares.map((p) => [p.de, p.para, p.solicitacoes]), [[5, 5, [101]], [7, undefined, [102]]]);
    assert.match(plano.problemas.join('\n'), /a etapa 7 \(Conferir\) tem solicitação aberta e não existe na versão 2: diga para onde com --map 7=<etapa da v2>/);
    assert.match(plano.avisos.join('\n'), /etapa 5 → 5: a atribuição muda de Pool Grupo para resp_compras/);
    await assert.rejects(converter(o, plano), falhou(6));
    assert.equal(f.escritas().length, 0, 'problema no plano: nada é enviado');

    const comMapa = await planejarConversao(f.chamar, f.server, { processId: 'compras', de: 1, para: 2, selecao: 'todas', mapa: lerMapa(['7=9']) });
    assert.deepEqual(comMapa.problemas, []);
    assert.match(comMapa.avisos.join('\n'), /etapa 7 → 9: o nome muda de "Conferir" para "Conferir nota"/);
    const feitas: number[] = [];
    const r = await converter(o, comMapa, (x) => feitas.push(x.numero));
    assert.deepEqual(r, [{ numero: 101, convertida: true }, { numero: 102, convertida: true }]);
    assert.deepEqual(feitas, [101, 102]);
    const posts = f.escritas().map((x) => x.url);
    assert.deepEqual(posts, [
      '/process-management/api/v2/processes/convertProcess?processInstanceId=101&newVersion=2&actualStates=5&newStates=5',
      '/process-management/api/v2/processes/convertProcess?processInstanceId=102&newVersion=2&actualStates=7&newStates=9',
    ], 'tudo na query string, sem corpo');
    assert.ok(f.escritas().every((x) => x.body === ''));
    assert.deepEqual([e.solicitacoes.get(101)!.versao, e.solicitacoes.get(102)!.etapas], [2, [9]]);

    await assert.rejects(planejarConversao(f.chamar, f.server, { processId: 'compras', de: 1, para: 2, selecao: [103] }), (x) => falhou(6)(x) && /103/.test((x as Error).message));
    await assert.rejects(planejarConversao(f.chamar, f.server, { processId: 'compras', de: 1, para: 3 }), (x) => falhou(6)(x) && /em edição/.test((x as Error).message));
    await assert.rejects(planejarConversao(f.chamar, f.server, { processId: 'compras', de: 2, para: 2 }), falhou(2));
    const mapaRuim = await planejarConversao(f.chamar, f.server, { processId: 'compras', de: 2, para: 1, mapa: lerMapa(['5=99']) });
    assert.match(mapaRuim.problemas.join('\n'), /--map 5=99: a versão 1 não tem a etapa 99/);
  } finally { await f.fluig.close(); }
});

test('convert-requests: OK do servidor sem a versão mudar, ou erro, para o lote na primeira; produção sem terminal é 5', async () => {
  const e = estadoPadrao();
  const f = await fluigDeMentira(e, { '/process-management/api/v2/processes/convertProcess': { status: 200 } });
  try {
    const plano = await planejarConversao(f.chamar, f.server, { processId: 'compras', de: 1, para: 2, selecao: 'todas', mapa: lerMapa(['7=9']) });
    const r = await converter({ server: f.server, senha: 's', prompt: semPrompt, chamar: f.chamar }, plano);
    assert.deepEqual(r, [{ numero: 101, convertida: false, mensagem: 'o servidor respondeu OK, mas a solicitação continua na versão 1' }]);
    assert.equal(f.escritas().length, 1, 'a 102 não foi enviada');
    await assert.rejects(converter({ server: { ...f.server, prod: true }, senha: 's', prompt: semPrompt, chamar: f.chamar }, plano), falhou(5));
  } finally { await f.fluig.close(); }
  const g = await fluigDeMentira(estadoPadrao(), { '/process-management/api/v2/processes/convertProcess': erroV2(500, 'Atividade destino inválida') });
  try {
    const plano = await planejarConversao(g.chamar, g.server, { processId: 'compras', de: 1, para: 2, selecao: [101] });
    const r = await converter({ server: g.server, senha: 's', prompt: semPrompt, chamar: g.chamar }, plano);
    assert.equal(r[0]!.convertida, false);
    assert.match(r[0]!.mensagem!, /Atividade destino inválida \(HTTP 500\)/);
  } finally { await g.fluig.close(); }
});

test('opções de conversão: --map e --requests recusam o que não é número', () => {
  assert.deepEqual([...lerMapa(['66=29,72=13', '5=6'])], [[66, 29], [72, 13], [5, 6]]);
  assert.throws(() => lerMapa(['66->29']), falhou(2));
  assert.throws(() => lerMapa(['5=6', '5=7']), falhou(2));
  assert.deepEqual(lerSolicitacoes('3, 1,3'), [3, 1]);
  assert.throws(() => lerSolicitacoes('1,a'), falhou(2));
});

test('deadline: duração com unidade em segundos, Z reescrito como +00:00 e o + codificado; número solto recusado', async () => {
  assert.equal(segundosDa('8h'), 28800);
  assert.equal(segundosDa('1h30m'), 5400);
  assert.equal(segundosDa('45min'), 2700);
  assert.equal(segundosDa('28800s'), 28800);
  assert.throws(() => segundosDa('480'), (e) => falhou(2)(e) && /480s, 480m ou 480h/.test((e as Error).message));
  assert.throws(() => segundosDa('2d'), falhou(2));
  assert.equal(dataParaOServidor('2026-11-24T10:00:00Z'), '2026-11-24T10:00:00+00:00');
  assert.equal(dataParaOServidor('2026-11-24T08:00-0400'), '2026-11-24T08:00:00-04:00');
  assert.equal(dataParaOServidor('2026-11-24'), '2026-11-24T00:00:00');
  assert.match(dataParaOServidor('agora', new Date('2026-11-24T12:00:00Z')), /^2026-11-24T\d{2}:00:00[+-]\d{2}:\d{2}$/);
  assert.throws(() => dataParaOServidor('24/11/2026'), falhou(2));

  const f = await fluigDeMentira(estadoPadrao(), {
    '/process-management/api/v2/date-calculator/end-date': json({ date: '2026-11-24T17:00:00.000-0400' }),
    '/process-management/api/v2/date-calculator/start-date': erroV2(500, 'NullPointerException'),
    '/process-management/api/v2/date-calculator/duration': json({ totalInSeconds: 28800, totalInMinutes: 480, totalInHours: 8, totalInDays: 1 }),
  });
  try {
    const fim = await calcularPrazo(f.chamar, { de: '2026-11-24T08:00:00+00:00', duracao: '8h', local: '3' });
    assert.equal(fim.data, '2026-11-24T17:00:00.000-0400');
    assert.equal(f.fluig.requests.at(-1)!.url, '/process-management/api/v2/date-calculator/end-date?startDate=2026-11-24T08%3A00%3A00%2B00%3A00&seconds=28800&localId=3');
    const dur = await calcularPrazo(f.chamar, { de: '2026-11-24', ate: '2026-11-25' });
    assert.equal(dur.duracao!['totalInHours'], 8);
    await assert.rejects(calcularPrazo(f.chamar, { ate: '2026-11-24', duracao: '1h' }), (e) => falhou(7)(e) && /NullPointerException/.test((e as Error).message));
    await assert.rejects(calcularPrazo(f.chamar, { de: '2026-11-24' }), falhou(2));
    await assert.rejects(calcularPrazo(f.chamar, { de: '2026-11-24', ate: '2026-11-25', duracao: '1h' }), falhou(2));
  } finally { await f.fluig.close(); }
});

test('error-log: SQL portável, por processo ou por solicitação, sem o payload; lê pelo dsFluigctlSql', async () => {
  const porProcesso = sqlDosErros(1, "o'brien");
  assert.match(porProcesso, /W\.COD_DEF_PROCES = 'o''brien'/);
  assert.match(porProcesso, /E\.TENANT_ID = 1/);
  assert.doesNotMatch(porProcesso, /\bTOP\b|NOLOCK|E\.DATA\b|E\.ERROR_LOG/i, 'sem dialeto do SQL Server, sem o payload e, sem --full, sem o stack trace');
  assert.match(sqlDosErros(1, 37341), /E\.INSTANCE_ID = 37341/);
  assert.match(sqlDosErros(1, 'compras', true), /E\.ERROR_LOG\nFROM/);
  assert.throws(() => sqlDosErros(1, 'a\nb'), falhou(2));

  const consultas: string[] = [];
  const server: Server = { host: 'x.invalid', port: 80, ssl: false, username: 'u', companyId: 7, userCode: 'u', passwordEnv: 'X' };
  const r = await errosDoProcesso({
    server, senha: 's', alvo: 'compras',
    consultar: async (restricoes) => {
      if (restricoes[0]!.campo === 'OPERACAO') {
        const { versaoDoScript } = await import('../src/fluig/consulta-sql.js');
        return { colunas: ['VERSAO'], linhas: [{ VERSAO: versaoDoScript() }] };
      }
      consultas.push(Buffer.from(restricoes[0]!.inicial, 'base64').toString('utf8'));
      return { colunas: ['INSTANCE_ID', 'ERROR_MESSAGE'], linhas: [{ INSTANCE_ID: 37341, ERROR_MESSAGE: 'NullPointerException' }] };
    },
  });
  assert.equal(r.linhas[0]!['ERROR_MESSAGE'], 'NullPointerException');
  assert.match(consultas[0]!, /E\.TENANT_ID = 7 AND W\.COD_DEF_PROCES = 'compras'/);
  await assert.rejects(errosDoProcesso({ server, senha: 's', alvo: 'compras', consultar: async () => undefined }), (e) => falhou(3)(e) && /sql install/.test((e as Error).message));
});

test('api: o caminho fica no servidor cadastrado; get lê; post passa pelo porteiro e o dry-run não envia; página de login é 4', async () => {
  for (const ruim of ['https://outro/x', '//outro/x', 'javascript:alert(1)', '/a b', '']) assert.throws(() => caminhoDaApi(ruim), falhou(2), ruim);
  assert.equal(caminhoDaApi('api/public/x?a=1'), '/api/public/x?a=1');
  const f = await fluigDeMentira(estadoPadrao(), {
    '/eco': (r) => json({ metodo: r.method, corpo: r.body, tipo: r.headers['content-type'] ?? null }),
    '/sessao-morta': { status: 200, headers: { 'content-type': 'text/html' }, body: '<html><head><title>Login</title></head><form action="j_security_check"><input name="j_username"></form></html>' },
  });
  const o = (server: Server) => ({ server, senha: 's', prompt: semPrompt, chamar: apiDoServidor(server, 's') });
  try {
    const g = await apiGet(o(f.server), '/ecm/api/rest/ecm/mechanism/getCustomAttributionMechanismList');
    assert.equal(g.status, 200);
    assert.equal(f.fluig.requests.at(-1)!.headers['cookie'], 'JSESSIONID=abc');
    const dry = await apiPost(o(f.server), '/eco', '{"a":1}', { dryRun: true });
    assert.deepEqual([dry.enviado, dry.bytes], [false, 7]);
    assert.ok(!f.fluig.requests.some((r) => r.url === '/eco'), 'dry-run não envia');
    await assert.rejects(apiPost(o(f.server), '/eco', '{a:1}'), falhou(2), 'JSON quebrado não sai');
    await assert.rejects(apiPost(o({ ...f.server, prod: true }), '/eco', '{"a":1}'), falhou(5));
    const p = await apiPost(o(f.server), '/eco', 'a=1&b=2', { form: true });
    assert.deepEqual(JSON.parse(p.resposta!.texto), { metodo: 'POST', corpo: 'a=1&b=2', tipo: 'application/x-www-form-urlencoded' });
    await assert.rejects(apiGet(o(f.server), '/sessao-morta'), falhou(4));
  } finally { await f.fluig.close(); }
});

test('cli: api get imprime o corpo, fora de 2xx sai 7; process deadline e states pela linha de comando; dry-run do convert não envia', async () => {
  const f = await fluigDeMentira(estadoPadrao(), {
    '/nao-ha': erroV2(404, 'Recurso não encontrado'),
    '/process-management/api/v2/date-calculator/end-date': json({ date: '2026-11-24T17:00:00.000-0400' }),
  });
  const casa = mkdtempSync(join(tmpdir(), 'process-admin-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['PA_PW'] };
  const log = console.log;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { ...f.server, passwordEnv: 'PA_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['PA_PW'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    await comandoApi(['get', '/ecm/api/rest/ecm/mechanism/getCustomAttributionMechanismList', '--server', 'hml'], semPrompt);
    assert.match(saidas.join('\n'), /"attributionMecanismId": "resp_compras"/);
    await assert.rejects(comandoApi(['get', '/nao-ha', '--server', 'hml'], semPrompt), (e) => falhou(7)(e) && /HTTP 404 — Recurso não encontrado/.test((e as Error).message));
    await assert.rejects(comandoApi(['get', '/x', '--server', 'hml', '--dry-run'], semPrompt), falhou(2));
    await assert.rejects(comandoApi(['post', '/x', '--server', 'hml'], semPrompt), falhou(2), 'post sem --body');
    saidas.length = 0;
    await comandoProcessAdmin('states', ['compras', '--server', 'hml'], semPrompt);
    assert.match(saidas.join('\n'), /resp_compras \[CUSTOMIZADO: resp_compras\]\s+prazo 8h/);
    assert.match(saidas.join('\n'), /fluigctl pull mechanism resp_compras --server hml/);
    saidas.length = 0;
    await comandoProcessAdmin('deadline', ['--server', 'hml', '--from', '2026-11-24T08:00-04:00', '--duration', '8h'], semPrompt);
    assert.match(saidas.join('\n'), /^2026-11-24T17:00:00\.000-0400 {2}\(fim: 2026-11-24T08:00:00-04:00 \+ 8h de expediente\)$/);
    saidas.length = 0;
    await comandoProcessAdmin('convert-requests', ['compras', '--from', '1', '--to', '2', '--server', 'hml', '--map', '7=9', '--all', '--dry-run'], semPrompt);
    assert.match(saidas.join('\n'), /\[dry-run\] Nada foi enviado\. Para converter: fluigctl process convert-requests compras --from 1 --to 2 --server hml --all/);
    saidas.length = 0;
    await comandoProcessAdmin('convert-requests', ['compras', '--from', '1', '--to', '2', '--server', 'hml', '--json'], semPrompt);
    const plano = JSON.parse(saidas.join('\n')) as { executado: boolean; problemas: string[] };
    assert.equal(plano.executado, false);
    assert.equal(plano.problemas.length, 1);
    assert.equal(f.escritas().length, 0, 'plano e dry-run não enviam nada');
    process.exitCode = 0;
    await assert.rejects(comandoProcessAdmin('withdraw', ['compras', '--server', 'hml'], semPrompt), falhou(2), 'sem --version');
    await assert.rejects(comandoProcessAdmin('states', ['compras', '--server', 'hml', '--dry-run'], semPrompt), falhou(2));
    await assert.rejects(comandoProcessAdmin('withdraw', ['compras', '--server', 'hml', '--version', '2', '--all'], semPrompt), (e) => falhou(2)(e) && /não aceita --all/.test((e as Error).message));
  } finally {
    console.log = log;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['PA_PW', antes.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
    await f.fluig.close();
  }
});

test('diário: as escritas novas são escrita no servidor (o agente em produção propõe), as leituras não', () => {
  for (const c of ['process withdraw', 'process delete-version', 'process convert-requests', 'api post']) assert.equal(efeitoDoComando(c), 'servidor', c);
  for (const c of ['process states', 'process error-log', 'process deadline', 'api get']) assert.equal(efeitoDoComando(c), 'leitura', c);
});
