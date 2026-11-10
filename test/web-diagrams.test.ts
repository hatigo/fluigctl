import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import type { ResultadoPushDiagram } from '../src/commands/push-diagram.js';

async function fixture(t: test.TestContext, prod = false, existing = true, exported?: () => Promise<Buffer>, generatedXml = '') {
  const home = mkdtempSync(join(tmpdir(), 'web-diagrams-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'workflow/diagrams'), { recursive: true });
  copyFileSync(new URL('./fixtures/diagrams/processoTeste.process', import.meta.url), join(root, 'workflow/diagrams/flow.process'));
  mkdirSync(join(home, 'config'));
  writeFileSync(join(home, 'config/servers.json'), JSON.stringify({ version: 1, servers: { fixture: { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic', companyId: 1, userCode: 'fixture', passwordEnv: 'FIXTURE_PASSWORD', ...(prod ? { prod: true } : {}) } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), "export FIXTURE_PASSWORD='synthetic-password'\n", { mode: 0o600 });
  const calls: { dryRun?: boolean; criar?: boolean; liberar?: boolean }[] = [];
  const publish = async (options: { dryRun?: boolean; criar?: boolean; liberar?: boolean }) => {
    calls.push({ ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }), ...(options.criar === undefined ? {} : { criar: options.criar }), ...(options.liberar === undefined ? {} : { liberar: options.liberar }) });
    const base = { xml: generatedXml, cardIndex: '1', subprocessos: [], avisos: ['synthetic warning'], imagem: { origem: 'gerada', nome: 'flow.processimage.svg', bytes: 1 }, publicado: false, criado: false, liberado: null } as unknown as ResultadoPushDiagram;
    return options.dryRun ? base : { ...base, publicado: true, criado: !!options.criar, liberado: options.liberar === false ? null : true };
  };
  const app = await startWebApp(root, { servers: { configFile: join(home, 'config/servers.json') }, diagrams: { publish, processIds: async () => existing ? ['processoTeste'] : [], exportProcess: exported ?? (async () => { throw new Error('sem exportação no teste'); }) } });
  const url = new URL(app.url);
  const headers: Record<string, string> = { authorization: `Bearer ${url.hash.slice(1)}`, origin: url.origin, 'content-type': 'application/json' };
  let context = await (await fetch(url.origin + '/api/context', { headers })).json() as { revision: string; serversRevision: string };
  context = await (await fetch(url.origin + '/api/context', { method: 'POST', headers, body: JSON.stringify({ revision: context.revision, kind: 'server', value: 'fixture', serversRevision: context.serversRevision }) })).json() as typeof context;
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const post = (path: string, body: unknown) => fetch(url.origin + path, { method: 'POST', headers: { ...headers, 'x-fluigctl-context': context.revision }, body: JSON.stringify(body) });
  return { root, calls, post };
}

test('diagram update prepares, imports and releases an existing process', async (t) => {
  const h = await fixture(t);
  const prepared = await h.post('/api/diagrams/prepare', { path: 'workflow/diagrams/flow.process' });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const plan = await prepared.json() as { operation: string; type: string; processId: string };
  assert.equal(plan.type, 'diagram');
  assert.equal(plan.processId, 'processoTeste');
  const executed = await h.post('/api/diagrams/execute', { operation: plan.operation });
  assert.equal(executed.status, 200, await executed.clone().text());
  assert.equal((await executed.json() as { state: string }).state, 'verified');
  assert.deepEqual(h.calls, [{ dryRun: true, criar: false, liberar: true }, { dryRun: false, criar: false, liberar: true }]);
});

test('a missing process is created, imported and released after review', async (t) => {
  const h = await fixture(t, false, false);
  const prepared = await h.post('/api/diagrams/prepare', { path: 'workflow/diagrams/flow.process' });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const plan = await prepared.json() as { operation: string; action: string };
  assert.equal(plan.action, 'create');
  const executed = await h.post('/api/diagrams/execute', { operation: plan.operation });
  assert.equal(executed.status, 200, await executed.clone().text());
  assert.equal((await executed.json() as { state: string }).state, 'verified');
  assert.deepEqual(h.calls, [{ dryRun: true, criar: true, liberar: true }, { dryRun: false, criar: true, liberar: true }]);
});

test('a new process can be imported without release and stays in edition', async (t) => {
  const h = await fixture(t, false, false);
  const prepared = await h.post('/api/diagrams/prepare', { path: 'workflow/diagrams/flow.process', liberar: false });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const plan = await prepared.json() as { operation: string; liberar: boolean };
  assert.equal(plan.liberar, false);
  const executed = await h.post('/api/diagrams/execute', { operation: plan.operation });
  assert.equal(executed.status, 200, await executed.clone().text());
  const result = await executed.json() as { state: string; message: string };
  assert.equal(result.state, 'verified');
  assert.match(result.message, /em edição/);
  assert.equal(h.calls.at(-1)?.liberar, false);
});

test('diagram publication blocks production and changed local files', async (t) => {
  const prod = await fixture(t, true);
  const blocked = await prod.post('/api/diagrams/prepare', { path: 'workflow/diagrams/flow.process' });
  assert.equal(blocked.status, 200);
  assert.equal((await blocked.json() as { blocked: boolean }).blocked, true);
  assert.equal(prod.calls.length, 0);

  const h = await fixture(t);
  const prepared = await h.post('/api/diagrams/prepare', { path: 'workflow/diagrams/flow.process' });
  const plan = await prepared.json() as { operation: string };
  writeFileSync(join(h.root, 'workflow/diagrams/flow.process'), 'changed');
  const changed = await h.post('/api/diagrams/execute', { operation: plan.operation });
  assert.equal(changed.status, 200);
  assert.equal((await changed.json() as { state: string }).state, 'failed');
  assert.equal(h.calls.length, 1);
});

test('diagram update returns a review against the version exported from the server', async (t) => {
  const remote = '<?xml version="1.0" encoding="UTF-8"?><list><ProcessState><processStatePK><sequence>1</sequence></processStatePK><stateName>Antes</stateName></ProcessState><WorkflowProcessEvent><workflowProcessEventPK><eventId>beforeTaskSave</eventId></workflowProcessEventPK><eventDescription>old</eventDescription></WorkflowProcessEvent></list>';
  const local = '<list><ProcessState><processStatePK><sequence>1</sequence></processStatePK><stateName>Depois</stateName></ProcessState><WorkflowProcessEvent><workflowProcessEventPK><eventId>beforeTaskSave</eventId></workflowProcessEventPK><eventDescription>new</eventDescription></WorkflowProcessEvent></list>';
  const h = await fixture(t, false, true, async () => Buffer.from(remote), local);
  const plan = await (await h.post('/api/diagrams/prepare', { path: 'workflow/diagrams/flow.process' })).json() as { review: { states: { renamed: unknown[] }; scripts: { changed: { id: string }[] } } };
  assert.deepEqual(plan.review.states.renamed, [{ from: 'Antes (#1)', to: 'Depois (#1)' }]);
  assert.deepEqual(plan.review.scripts.changed.map((c) => c.id), ['beforeTaskSave']);
});

test('diagram review failure does not block the publication and explains why', async (t) => {
  const h = await fixture(t);
  const prepared = await h.post('/api/diagrams/prepare', { path: 'workflow/diagrams/flow.process' });
  assert.equal(prepared.status, 200);
  const plan = await prepared.json() as { review?: unknown; reviewError?: string; operation: string };
  assert.equal(plan.review, undefined);
  assert.match(plan.reviewError ?? '', /Não foi possível exportar/);
  assert.equal((await h.post('/api/diagrams/execute', { operation: plan.operation })).status, 200);
});
