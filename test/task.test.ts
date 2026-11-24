import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { fakeFluig, type FakeFluig, type Requisicao } from './helpers/fake-fluig.js';
import { agrupar, assumirTarefa, comandoTask, deItem, filaDeTarefas, lerPool, resumoDeTarefas } from '../src/commands/task.js';
import type { Server } from '../src/config.js';
import { efeitoDoComando } from '../src/diario.js';
import { ErroFluigctl } from '../src/errors.js';

/**
 * A fila de tarefas contra um Fluig de mentira que responde como o homolog do Sebrae AM respondeu: /v2/tasks com `items` e `hasNext`,
 * `fields` só funcionando repetido, o /count com no prazo, a vencer e vencidas, a central em `fillTypeTasks` e o login desconhecido
 * voltando 200 com tudo em null.
 */

const WSDL = readFileSync(new URL('./fixtures/wsdl/ECMWorkflowEngineService.wsdl', import.meta.url), 'utf8');
const EU = '75795e3a';
const AGORA = Date.parse('2026-11-24T12:00:00.000-04:00');

const item = (id: number, mov: number, quem: { code: string; login?: string }, extra: Record<string, unknown> = {}) => ({
  processInstanceId: id, movementSequence: mov, transferSequence: 1, threadSequence: 0,
  assignee: { code: quem.code, name: quem.code, ...(quem.login ? { login: quem.login } : {}) },
  requester: { code: 'r1', name: 'Rita', login: 'rita' },
  status: 'NOT_COMPLETED', slaStatus: 'ON_TIME', startDate: '2026-11-23T08:00:00.000-0400',
  processId: 'SolicitacoesUCOF', processVersion: 9, processDescription: 'Solicitações UCOF',
  state: { sequence: 116, stateName: 'Erro - Movimento de Venda' },
  ...extra,
});

interface Mundo { tarefas: Array<ReturnType<typeof item>>; tomar: (corpo: string) => string; usuarios: Record<string, string> }

async function fluig(m: Mundo): Promise<FakeFluig> {
  const qs = (r: Requisicao) => new URL(r.url, 'http://x').searchParams;
  return fakeFluig({
    '/portal/api/servlet/login.do': { headers: { 'set-cookie': 'JSESSIONID=abc; Path=/' } },
    '/portal/api/rest/wcmservice/rest/user/findUserByLogin': (r) => {
      const codigo = m.usuarios[qs(r).get('login') ?? ''];
      return { body: JSON.stringify({ content: codigo ? { tenantId: 1, userCode: codigo } : { tenantId: null, userCode: null, state: 'UNCONFIRMED' } }) };
    },
    '/process-management/api/v2/tasks': (r) => {
      const q = qs(r);
      if (q.get('status') !== 'NOT_COMPLETED') return { status: 400, body: JSON.stringify({ code: 'BPMUnexpectedErrorException', message: 'javax.persistence.PersistenceException: could not extract ResultSet', detailedMessage: 'Erro inesperado.' }) };
      let l = m.tarefas.filter((t) => (!q.get('assignee') || t.assignee.code === q.get('assignee'))
        && (!q.get('processId') || t.processId === q.get('processId'))
        && (!q.get('slaStatus') || t.slaStatus === q.get('slaStatus'))
        && (!q.get('processInstanceId') || String(t.processInstanceId) === q.get('processInstanceId')));
      const pagina = Number(q.get('page') ?? 1), tamanho = Number(q.get('pageSize') ?? 1000);
      const fatia = l.slice((pagina - 1) * tamanho, pagina * tamanho);
      // Como o servidor: `fields` em CSV devolve cada item vazio.
      const items = q.getAll('fields').some((f) => f.includes(',')) ? fatia.map(() => ({})) : fatia;
      l = l.slice(pagina * tamanho);
      return { body: JSON.stringify({ items, hasNext: l.length > 0 }) };
    },
    '/process-management/api/v2/tasks/count': (r) => {
      const q = qs(r);
      const l = m.tarefas.filter((t) => t.assignee.code === q.get('assignee') && (!q.get('processId') || t.processId === q.get('processId')));
      return { body: JSON.stringify({ onTime: l.filter((t) => t.slaStatus === 'ON_TIME').length, approachingExpiration: l.filter((t) => t.slaStatus === 'WARNING').length, expired: l.filter((t) => t.slaStatus === 'EXPIRED').length }) };
    },
    '/ecm/api/rest/ecm/centralTasks/fillTypeTasks': {
      body: JSON.stringify([
        { type: 'root', description: 'Resumo de Tarefas', totalTask: 0, children: null },
        { type: 'open', description: 'Tarefas a concluir', totalTask: 3, children: null },
        { type: 'poolgroup', description: 'Tarefas em pool: Grupo', totalTask: 40, children: [{ type: 'pool', taskId: 'Pool:Group:UCOF', description: 'UCOF', totalTask: 40 }] },
      ]),
    },
    '/webdesk/ECMWorkflowEngineService': (r) => {
      if (r.method === 'GET') return { headers: { 'content-type': 'text/xml' }, body: WSDL };
      const resultado = m.tomar(r.body);
      return { headers: { 'content-type': 'text/xml' }, body: `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><ns1:takeProcessTaskResponse xmlns:ns1="http://ws.workflow.ecm.technology.totvs.com/"><result>${resultado}</result></ns1:takeProcessTaskResponse></soap:Body></soap:Envelope>` };
    },
  });
}

const servidor = (f: FakeFluig, extra: Partial<Server> = {}): Server => {
  const u = new URL(f.url);
  return { host: u.hostname, port: Number(u.port), ssl: false, username: 'adm.fluig', companyId: 1, userCode: EU, passwordEnv: 'X', ...extra };
};
const semPrompt = async (): Promise<string> => { throw new Error('sem terminal'); };

test('lerPool aceita Group:x, Role:x e Pool:Group:x, e recusa o resto', () => {
  assert.deepEqual(['Group:UCOF', 'role:controladoria', 'Pool:Group:UCOF'].map(lerPool), ['Pool:Group:UCOF', 'Pool:Role:controladoria', 'Pool:Group:UCOF']);
  for (const ruim of ['UCOF', 'Group:', 'Group:a,b', 'User:x']) assert.throws(() => lerPool(ruim), (e) => e instanceof ErroFluigctl && e.codigo === 2, ruim);
});

test('ls: a fila do cadastro pelo userCode, com fields repetido, pageSize explícito e da mais antiga para a mais nova', async () => {
  const m: Mundo = { tarefas: [item(1, 6, { code: EU, login: 'adm.fluig' }), item(2, 3, { code: 'outro' }), item(3, 4, { code: EU, login: 'adm.fluig' }, { slaStatus: 'EXPIRED' })], tomar: () => 'OK', usuarios: {} };
  const f = await fluig(m);
  try {
    const fila = await filaDeTarefas({ server: servidor(f), senha: 's' }, { limite: 50 });
    assert.deepEqual(fila.tarefas.map((t) => [t.solicitacao, t.sla]), [[1, 'ON_TIME'], [3, 'EXPIRED']]);
    assert.equal(fila.temMais, false);
    const pedido = new URL(f.requests.find((r) => r.url.startsWith('/process-management/api/v2/tasks?'))!.url, 'http://x').searchParams;
    assert.equal(pedido.get('assignee'), EU, 'filtra pelo userCode, não pelo login');
    assert.equal(pedido.get('pageSize'), '50');
    assert.equal(pedido.get('order'), 'startDate');
    assert.ok(pedido.getAll('fields').length > 5 && pedido.getAll('fields').every((c) => !c.includes(',')), 'fields repetido, nunca em CSV');
    assert.equal(f.requests.filter((r) => r.url.includes('findUserByLogin')).length, 0, 'o userCode do cadastro basta');
    const atrasadas = await filaDeTarefas({ server: servidor(f), senha: 's' }, { limite: 50, atrasadas: true });
    assert.deepEqual(atrasadas.tarefas.map((t) => t.solicitacao), [3]);
  } finally { await f.close(); }
});

test('ls: --user resolve o login; login desconhecido é erro (o /v2/tasks devolveria a fila de todo mundo com assignee vazio)', async () => {
  const m: Mundo = { tarefas: [item(1, 6, { code: 'u-rita', login: 'rita' }), item(2, 3, { code: EU })], tomar: () => 'OK', usuarios: { rita: 'u-rita' } };
  const f = await fluig(m);
  try {
    const fila = await filaDeTarefas({ server: servidor(f), senha: 's' }, { user: 'rita', limite: 50 });
    assert.deepEqual([fila.dono, fila.tarefas.map((t) => t.solicitacao)], [{ tipo: 'usuario', codigo: 'u-rita', login: 'rita' }, [1]]);
    await assert.rejects(filaDeTarefas({ server: servidor(f), senha: 's' }, { user: 'naoexiste.x', limite: 50 }), (e) => e instanceof ErroFluigctl && e.codigo === 3 && /não conhece o login "naoexiste\.x"/.test(e.message));
  } finally { await f.close(); }
});

test('ls: --pool e --limit com paginação; temMais quando o servidor tem mais', async () => {
  const m: Mundo = { tarefas: Array.from({ length: 5 }, (_, i) => item(10 + i, 2, { code: 'Pool:Group:UCOF' })), tomar: () => 'OK', usuarios: {} };
  const f = await fluig(m);
  try {
    const fila = await filaDeTarefas({ server: servidor(f), senha: 's' }, { pool: 'Group:UCOF', limite: 3 });
    assert.deepEqual([fila.dono, fila.tarefas.length, fila.temMais], [{ tipo: 'pool', codigo: 'Pool:Group:UCOF' }, 3, true]);
  } finally { await f.close(); }
});

test('ls: o erro do servidor vira código 7 com a mensagem do Fluig', async () => {
  const f = await fakeFluig({
    '/portal/api/servlet/login.do': { headers: { 'set-cookie': 'JSESSIONID=abc' } },
    '/process-management/api/v2/tasks': { status: 500, body: JSON.stringify({ code: 'BPMUnexpectedErrorException', message: 'falhou no banco', detailedMessage: 'Erro inesperado.' }) },
  });
  try {
    await assert.rejects(filaDeTarefas({ server: servidor(f), senha: 's' }, { limite: 5 }), (e) => e instanceof ErroFluigctl && e.codigo === 7 && /falhou no banco — Erro inesperado\. \(HTTP 500\)/.test(e.message));
  } finally { await f.close(); }
});

test('summary: contagem do servidor, central com os pools e a lista contada por processo, etapa e prazo', async () => {
  const outra = { processId: 'Pedido', processDescription: 'Pedido', state: { sequence: 3, stateName: 'Ajuste' } };
  const m: Mundo = {
    tarefas: [item(1, 6, { code: EU }), item(2, 6, { code: EU }, { slaStatus: 'EXPIRED' }), item(3, 2, { code: EU }, { ...outra, slaStatus: 'WARNING' }), item(4, 1, { code: 'outro' })],
    tomar: () => 'OK', usuarios: {},
  };
  const f = await fluig(m);
  try {
    const r = await resumoDeTarefas({ server: servidor(f), senha: 's' }, {});
    assert.deepEqual(r.contagem, { noPrazo: 1, aVencer: 1, vencidas: 1 });
    assert.deepEqual(r.central, [{ tipo: 'open', descricao: 'Tarefas a concluir', total: 3 }, { tipo: 'poolgroup', descricao: 'Tarefas em pool: Grupo', total: 40, pools: [{ codigo: 'Pool:Group:UCOF', descricao: 'UCOF', total: 40 }] }]);
    assert.deepEqual(r.porProcesso.map((p) => [p.processo, p.total, p.vencidas, p.etapas.map((e) => [e.etapa, e.noPrazo, e.aVencer, e.vencidas])]), [
      ['SolicitacoesUCOF', 2, 1, [['Erro - Movimento de Venda', 1, 0, 1]]],
      ['Pedido', 1, 0, [['Ajuste', 0, 1, 0]]],
    ]);
    assert.equal(r.parcial, false);
    assert.ok(!f.requests.some((r) => r.url.includes('/activities/resume')), 'o /resume do produto não é chamado');
    // Com --process, a central (que não filtra) fica de fora.
    const so = await resumoDeTarefas({ server: servidor(f), senha: 's' }, { processo: 'Pedido' });
    assert.deepEqual([so.central, so.contagem, so.porProcesso.map((p) => p.processo)], [undefined, { noPrazo: 0, aVencer: 1, vencidas: 0 }, ['Pedido']]);
  } finally { await f.close(); }
});

test('agrupar: dado incompleto do servidor não derruba (sem state, sla desconhecido)', () => {
  const t = deItem({ processInstanceId: 9, processId: 'p', slaStatus: 'OUTRO' });
  assert.equal(t.sla, 'ON_TIME');
  assert.deepEqual(agrupar([t]).map((p) => [p.processo, p.total]), [['p', 1]]);
});

test('assume: --dry-run mostra o que faria e não chama o SOAP', async () => {
  const m: Mundo = { tarefas: [item(37339, 10, { code: 'Pool:Group:UCOF' })], tomar: () => { throw new Error('não devia assumir'); }, usuarios: {} };
  const f = await fluig(m);
  try {
    const r = await assumirTarefa({ server: servidor(f), senha: 's', prompt: semPrompt }, 37339, { dryRun: true });
    assert.deepEqual(r, { solicitacao: 37339, movimento: 10, etapa: 'Erro - Movimento de Venda', pool: 'Pool:Group:UCOF', estado: 'simulacao' });
    assert.ok(!f.requests.some((q) => q.method === 'POST' && q.url.includes('webdesk')));
  } finally { await f.close(); }
});

test('assume: chama takeProcessTask com a thread e o userCode e confere relendo; já sua é sucesso sem escrever', async () => {
  const m: Mundo = { tarefas: [item(37339, 10, { code: 'Pool:Group:UCOF' }, { threadSequence: 2 })], usuarios: {}, tomar: () => '' };
  m.tomar = (corpo) => { m.tarefas = [item(37339, 10, { code: EU, login: 'adm.fluig' }, { threadSequence: 2 })]; assert.match(corpo, /<threadSequence>2<\/threadSequence>/); assert.match(corpo, new RegExp(`<userId>${EU}</userId>`)); return 'OK'; };
  const f = await fluig(m);
  try {
    const r = await assumirTarefa({ server: servidor(f), senha: 's', prompt: semPrompt }, 37339, { dryRun: false });
    assert.equal(r.estado, 'assumida');
    const posts = f.requests.filter((q) => q.method === 'POST' && q.url.includes('webdesk')).length;
    assert.equal(posts, 1);
    assert.equal((await assumirTarefa({ server: servidor(f), senha: 's', prompt: semPrompt }, 37339, { dryRun: false })).estado, 'ja-era-sua');
    assert.equal(f.requests.filter((q) => q.method === 'POST' && q.url.includes('webdesk')).length, posts, 'a segunda vez não escreve');
  } finally { await f.close(); }
});

test('assume: recusa do servidor é 7 com a dica do pool; OK que não muda nada também é 7', async () => {
  const m: Mundo = { tarefas: [item(5, 4, { code: 'Pool:Role:controladoria' })], usuarios: {}, tomar: () => 'Tarefa não encontrada' };
  const f = await fluig(m);
  try {
    await assert.rejects(assumirTarefa({ server: servidor(f), senha: 's', prompt: semPrompt }, 5, { dryRun: false }), (e) => e instanceof ErroFluigctl && e.codigo === 7 && /Tarefa não encontrada/.test(e.message) && /precisa ser do papel controladoria/.test(e.message));
    m.tomar = () => 'OK';
    await assert.rejects(assumirTarefa({ server: servidor(f), senha: 's', prompt: semPrompt }, 5, { dryRun: false }), (e) => e instanceof ErroFluigctl && e.codigo === 7 && /respondeu OK, mas/.test(e.message));
  } finally { await f.close(); }
});

test('assume: sem tarefa, tarefa com pessoa, etapa automática e duas de pool em paralelo são 6, antes de escrever', async () => {
  const m: Mundo = {
    tarefas: [item(1, 4, { code: 'u-rita', login: 'rita' }), item(2, 3, { code: 'System:Auto' }), item(3, 5, { code: 'Pool:Group:A' }), item(3, 6, { code: 'Pool:Group:B' })],
    usuarios: {}, tomar: () => { throw new Error('não devia assumir'); },
  };
  const f = await fluig(m);
  try {
    const c = { server: servidor(f), senha: 's', prompt: semPrompt };
    const seis = (padrao: RegExp) => (e: unknown) => e instanceof ErroFluigctl && e.codigo === 6 && padrao.test(e.message);
    await assert.rejects(assumirTarefa(c, 999, { dryRun: false }), seis(/não tem tarefa aberta/));
    await assert.rejects(assumirTarefa(c, 1, { dryRun: false }), seis(/está com rita, não num pool/));
    await assert.rejects(assumirTarefa(c, 2, { dryRun: false }), seis(/etapa automática/));
    await assert.rejects(assumirTarefa(c, 3, { dryRun: false }), seis(/2 tarefas de pool abertas .*--movement/));
    assert.equal((await assumirTarefa(c, 3, { movimento: 6, dryRun: true })).pool, 'Pool:Group:B');
  } finally { await f.close(); }
});

test('assume em produção: sem terminal para a senha, nada é enviado (código 5)', async () => {
  const m: Mundo = { tarefas: [item(7, 2, { code: 'Pool:Group:UCOF' })], usuarios: {}, tomar: () => { throw new Error('não devia assumir'); } };
  const f = await fluig(m);
  try {
    await assert.rejects(assumirTarefa({ server: servidor(f, { prod: true }), senha: 's', prompt: semPrompt }, 7, { dryRun: false }), (e) => e instanceof ErroFluigctl && e.codigo === 5);
    assert.ok(!f.requests.some((q) => q.method === 'POST' && q.url.includes('webdesk')));
    // A simulação em produção não pede senha.
    assert.equal((await assumirTarefa({ server: servidor(f, { prod: true }), senha: 's', prompt: semPrompt }, 7, { dryRun: true })).estado, 'simulacao');
  } finally { await f.close(); }
});

test('comando: texto e --json de ls, summary e assume; as recusas de uso; assume é escrita no diário', async () => {
  const m: Mundo = { tarefas: [item(1, 6, { code: EU }, { slaStatus: 'EXPIRED' }), item(8, 2, { code: 'Pool:Group:UCOF' })], usuarios: {}, tomar: () => 'OK' };
  const f = await fluig(m);
  const casa = mkdtempSync(join(tmpdir(), 'task-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['TASK_PW'] };
  const log = console.log;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { ...servidor(f), passwordEnv: 'TASK_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['TASK_PW'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    const deps = { agora: () => AGORA, prompt: semPrompt };

    await comandoTask(['ls', '--server', 'hml'], deps);
    assert.match(saidas.join('\n'), /^1 tarefa\(s\) aberta\(s\) com adm\.fluig em hml/);
    assert.match(saidas.join('\n'), /\n +1 {2}mov 6 +SolicitacoesUCOF v9 {2}Erro - Movimento de Venda {2}há 28 h 0 min {2}vencida/);
    saidas.length = 0;
    await comandoTask(['ls', '--server', 'hml', '--pool', 'Group:UCOF', '--json'], deps);
    const j = JSON.parse(saidas.join('\n')) as { dono: { codigo: string }; tarefas: Array<{ solicitacao: number }> };
    assert.deepEqual([j.dono.codigo, j.tarefas.map((t) => t.solicitacao)], ['Pool:Group:UCOF', [8]]);
    saidas.length = 0;
    await comandoTask(['summary', '--server', 'hml'], deps);
    assert.match(saidas.join('\n'), /^Tarefas abertas com adm\.fluig em hml: 1 \(no prazo 0 · a vencer 0 · vencidas 1\)/);
    assert.match(saidas.join('\n'), /Pool:Group:UCOF +40 {2}UCOF/);
    saidas.length = 0;
    await comandoTask(['assume', '8', '--server', 'hml', '--dry-run'], deps);
    assert.match(saidas.join('\n'), /^Simulação: assumiria para adm\.fluig a tarefa da solicitação 8 no movimento 2/);

    for (const [args, padrao] of [
      [['ls'], /uso:/], [['lista', '--server', 'hml'], /uso:/], [['ls', '--server', 'hml', 'extra'], /uso:/],
      [['ls', '--server', 'hml', '--limit', '0'], /--limit vai de 1 a 5000/], [['ls', '--server', 'hml', '--user', 'a', '--pool', 'Group:b'], /só um entre --user e --pool/],
      [['ls', '--server', 'hml', '--process', 'a,b'], /um código de processo só/], [['ls', '--server', 'hml', '--movement', '2'], /não aceita --movement/],
      [['summary', '--server', 'hml', '--atrasadas'], /não aceita --atrasadas/], [['assume', '--server', 'hml'], /uso:/], [['assume', 'x', '--server', 'hml'], /número da solicitação/],
      [['assume', '8', '--server', 'hml', '--pool', 'Group:x'], /não aceita --pool/],
    ] as const) {
      await assert.rejects(comandoTask([...args], deps), (e) => e instanceof ErroFluigctl && e.codigo === 2 && padrao.test(e.message), args.join(' '));
    }
    assert.deepEqual(['task assume', 'task ls', 'task summary'].map(efeitoDoComando), ['servidor', 'leitura', 'leitura']);
  } finally {
    console.log = log;
    if (antes.xdg === undefined) delete process.env['XDG_CONFIG_HOME']; else process.env['XDG_CONFIG_HOME'] = antes.xdg;
    if (antes.pw === undefined) delete process.env['TASK_PW']; else process.env['TASK_PW'] = antes.pw;
    rmSync(casa, { recursive: true, force: true });
    await f.close();
  }
});
