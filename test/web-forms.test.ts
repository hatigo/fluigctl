import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext, prod = false) {
  const home = mkdtempSync(join(tmpdir(), 'web-forms-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'forms/formTeste'), { recursive: true });
  mkdirSync(join(home, 'config'));
  writeFileSync(join(root, 'forms/formTeste/index.html'), '<form name="form"><input name="campo"></form>\n');
  writeFileSync(join(home, 'config/servers.json'), JSON.stringify({ version: 1, servers: { fixture: { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic', companyId: 1, userCode: 'fixture', passwordEnv: 'FIXTURE_PASSWORD', ...(prod ? { prod: true } : {}) } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), "export FIXTURE_PASSWORD='synthetic-password'\n", { mode: 0o600 });
  const calls: { dryRun?: boolean; versionOption?: string; pasta: string }[] = [];
  let camposNovos: string[] = [], missing = false, creates = 0, published: Buffer | undefined;
  const publish = async (options: { dryRun?: boolean; create?: boolean; versionOption?: string; pasta: string; parentId?: number; datasetName?: string; persistenceType?: 'form' | 'list' }) => {
    calls.push({ ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }), ...(options.versionOption === undefined ? {} : { versionOption: options.versionOption }), pasta: options.pasta });
    if (!options.create && missing) throw new Error('o formulário "formTeste" não existe neste servidor.');
    if (options.create) {
      const criacao = { pasta: options.parentId ?? 5, dataset: options.datasetName ?? 'dsformTeste', persistencia: options.persistenceType ?? 'list' as const };
      if (options.dryRun) return { nome: 'formTeste', acao: 'create' as const, anexos: 1, eventos: 0, avisos: [], criacao };
      creates++;
      return { nome: 'formTeste', acao: 'create' as const, documentId: 99, anexos: 1, eventos: 0, avisos: [], criacao };
    }
    return { nome: 'formTeste', acao: 'update' as const, documentId: 42, anexos: 1, eventos: 0, avisos: [], nomeEnviado: 'formTeste', descritorEnviado: '', camposNovos, ...(published ? { principalPublicado: { nome: 'index.html', conteudo: published } } : {}) };
  };
  const app = await startWebApp(root, { servers: { configFile: join(home, 'config/servers.json') }, forms: { publish } });
  const url = new URL(app.url);
  const headers: Record<string, string> = { authorization: `Bearer ${url.hash.slice(1)}`, origin: url.origin, 'content-type': 'application/json' };
  let context = await (await fetch(url.origin + '/api/context', { headers })).json() as { revision: string; serversRevision: string };
  context = await (await fetch(url.origin + '/api/context', { method: 'POST', headers, body: JSON.stringify({ revision: context.revision, kind: 'server', value: 'fixture', serversRevision: context.serversRevision }) })).json() as typeof context;
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const post = (path: string, body: unknown) => fetch(url.origin + path, { method: 'POST', headers: { ...headers, 'x-fluigctl-context': context.revision }, body: JSON.stringify(body) });
  return { root, calls, setPublished: (value: Buffer | undefined) => { published = value; }, setCampos: (value: string[]) => { camposNovos = value; }, setMissing: (value: boolean) => { missing = value; }, creates: () => creates, post };
}

test('form update keeps the active version when there are no new fields', async (t) => {
  const h = await fixture(t);
  const prepared = await h.post('/api/forms/prepare', { path: 'forms/formTeste' });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const plan = await prepared.json() as { operation: string; version: string; documentId: number };
  assert.equal(plan.version, '0');
  assert.equal(plan.documentId, 42);
  const executed = await h.post('/api/forms/execute', { operation: plan.operation });
  assert.equal(executed.status, 200, await executed.clone().text());
  assert.equal((await executed.json() as { state: string }).state, 'verified');
  assert.deepEqual(h.calls.map((call) => [call.dryRun, call.versionOption]), [[true, undefined], [true, undefined], [false, '0']]);
});

test('form update uses a new version when a field was added', async (t) => {
  const h = await fixture(t);
  h.setCampos(['novoCampo']);
  const prepared = await h.post('/api/forms/prepare', { path: 'forms/formTeste' });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const plan = await prepared.json() as { operation: string; version: string; camposNovos: string[] };
  assert.equal(plan.version, '2');
  assert.deepEqual(plan.camposNovos, ['novoCampo']);
  const executed = await h.post('/api/forms/execute', { operation: plan.operation });
  assert.equal(executed.status, 200, await executed.clone().text());
  assert.equal((await executed.json() as { state: string }).state, 'verified');
  assert.equal(h.calls.at(-1)?.versionOption, '2');
});

test('a missing form is created with the reviewed folder, dataset and persistence', async (t) => {
  const h = await fixture(t);
  h.setMissing(true);
  const prepared = await h.post('/api/forms/prepare', { path: 'forms/formTeste', parentId: 7, datasetName: 'dsCustom', persistenceType: 'list' });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const plan = await prepared.json() as { operation: string; action: string; criacao: { pasta: number; dataset: string; persistencia: string } };
  assert.equal(plan.action, 'create');
  assert.deepEqual(plan.criacao, { pasta: 7, dataset: 'dsCustom', persistencia: 'list' });
  const executed = await h.post('/api/forms/execute', { operation: plan.operation });
  assert.equal(executed.status, 200, await executed.clone().text());
  const result = await executed.json() as { state: string; documentId: number };
  assert.equal(result.state, 'verified');
  assert.equal(result.documentId, 99);
  assert.equal(h.creates(), 1);
  assert.deepEqual(h.calls.map((call) => [call.dryRun, call.versionOption]), [[true, undefined], [true, undefined], [true, undefined], [false, undefined]]);
});

test('form preparation blocks production, and rejects a changed folder', async (t) => {
  const prod = await fixture(t, true);
  const blocked = await prod.post('/api/forms/prepare', { path: 'forms/formTeste' });
  assert.equal(blocked.status, 200);
  assert.equal((await blocked.json() as { blocked: boolean }).blocked, true);
  assert.equal(prod.calls.length, 0);

  const h = await fixture(t);
  h.setCampos([]);
  const prepared = await h.post('/api/forms/prepare', { path: 'forms/formTeste' });
  const plan = await prepared.json() as { operation: string };
  writeFileSync(join(h.root, 'forms/formTeste/index.html'), '<form name="form"><input name="outro"></form>\n');
  const changed = await h.post('/api/forms/execute', { operation: plan.operation });
  assert.equal(changed.status, 200);
  assert.equal((await changed.json() as { state: string }).state, 'failed');
  assert.equal(h.calls.length, 1);
});

test('form update returns a review of the main HTML against the published version', async (t) => {
  const h = await fixture(t);
  mkdirSync(join(h.root, 'forms/formTeste/events'));
  writeFileSync(join(h.root, 'forms/formTeste/events/validateForm.js'), 'function validateForm(form) {}\n');
  h.setPublished(Buffer.from('<form name="form"><input name="antigo"></form>\n', 'latin1'));
  const plan = await (await h.post('/api/forms/prepare', { path: 'forms/formTeste' })).json() as { review: { file: string; equal: boolean; limited: boolean; local: string; remote: string; localEncoding: string; remoteEncoding: string; events: string[] } };
  assert.equal(plan.review.file, 'index.html');
  assert.equal(plan.review.limited, false);
  assert.equal(plan.review.equal, false);
  assert.equal(plan.review.local, '<form name="form"><input name="campo"></form>\n');
  assert.equal(plan.review.remote, '<form name="form"><input name="antigo"></form>\n');
  assert.deepEqual(plan.review.events, ['validateForm']);

  h.setPublished(Buffer.from('<form name="form"><input name="campo"></form>\n'));
  const same = await (await h.post('/api/forms/prepare', { path: 'forms/formTeste' })).json() as { review: { equal: boolean } };
  assert.equal(same.review.equal, true);

  h.setPublished(Buffer.from('<p>Descri\xe7\xe3o</p>', 'latin1'));
  const latin = await (await h.post('/api/forms/prepare', { path: 'forms/formTeste' })).json() as { review: { remote: string; remoteEncoding: string } };
  assert.equal(latin.review.remoteEncoding, 'Latin-1');
  assert.equal(latin.review.remote, '<p>Descrição</p>');
});

test('form update without a readable published version has no review', async (t) => {
  const h = await fixture(t);
  const plan = await (await h.post('/api/forms/prepare', { path: 'forms/formTeste' })).json() as Record<string, unknown>;
  assert.equal('review' in plan, false);
});
