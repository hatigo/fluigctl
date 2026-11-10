import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import type { ResultadoPushDiagram } from '../src/commands/push-diagram.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

test('diagram publication from the file view uses explicit review and release', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 180_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-diagram-publish-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'workflow/diagrams'), { recursive: true });
  copyFileSync(new URL('./fixtures/diagrams/processoTeste.process', import.meta.url), join(root, 'workflow/diagrams/flow.process'));
  mkdirSync(join(home, 'config'));
  writeFileSync(join(home, 'config/servers.json'), JSON.stringify({ version: 1, servers: { fixture: { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic', companyId: 1, userCode: 'fixture', passwordEnv: 'FIXTURE_PASSWORD' } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), "export FIXTURE_PASSWORD='synthetic-password'\n", { mode: 0o600 });
  const calls: { dryRun?: boolean; liberar?: boolean }[] = [];
  const event = (code: string) => `<WorkflowProcessEvent><workflowProcessEventPK><eventId>beforeTaskSave</eventId></workflowProcessEventPK><eventDescription>${code}</eventDescription></WorkflowProcessEvent>`;
  const generated = `<list><ProcessState><processStatePK><sequence>2</sequence></processStatePK><stateName>Aprovar pedido</stateName></ProcessState>${event('return true;')}</list>`;
  const exported = `<list><ProcessState><processStatePK><sequence>2</sequence></processStatePK><stateName>Aprovar</stateName></ProcessState>${event('return false;')}</list>`;
  const publish = async (options: { dryRun?: boolean; liberar?: boolean }) => {
    calls.push({ ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }), ...(options.liberar === undefined ? {} : { liberar: options.liberar }) });
    const base = { xml: generated, cardIndex: '1', subprocessos: [], avisos: ['aviso sintético'], imagem: { origem: 'gerada', nome: 'flow.processimage.svg', bytes: 1 }, publicado: false, criado: false, liberado: null } as unknown as ResultadoPushDiagram;
    return options.dryRun ? base : { ...base, publicado: true, liberado: true };
  };
  const app = await startWebApp(root, { servers: { configFile: join(home, 'config/servers.json') }, diagrams: { publish, processIds: async () => ['processoTeste'], exportProcess: async () => Buffer.from(exported) } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => { await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await (process.env['FLUIGCTL_WEB_DIAGRAM_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url);
  const b = browser;

  await b.waitFor('document.querySelector("#files button") && !document.querySelector("#catalog-server").disabled');
  await b.evaluate('(()=>{const field=document.querySelector("#catalog-server");field.value="fixture";field.dispatchEvent(new Event("change",{bubbles:true}))})()');
  await b.waitFor('document.querySelector("#catalog-server").value === "fixture" && !document.querySelector("#catalog-server").disabled');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("workflow")).click()');
  await b.waitFor('[...document.querySelectorAll("#files button")].some((button) => button.textContent.includes("diagrams"))');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("diagrams")).click()');
  await b.waitFor('document.querySelector(\'[data-file="workflow/diagrams/flow.process"]\')');
  await b.click('[data-file="workflow/diagrams/flow.process"]');
  await b.waitFor('!document.querySelector("#diagram-viewer").hidden && !document.querySelector("#artifact-publish").hidden');
  // Review first: what this version changes against the one on the server.
  await b.click('#artifact-publish');
  await b.waitFor('!document.querySelector("#artifact-review").hidden');
  assert.match(await b.evaluate<string>('document.querySelector("#artifact-review-summary").textContent'), /1 renomeada\(s\).*1 script\(s\) alterado\(s\)/);
  const lines = await b.evaluate<string>('document.querySelector("#artifact-review-lines").textContent');
  assert.match(lines, /Aprovar \(#2\) → Aprovar pedido \(#2\)/); assert.match(lines, /script beforeTaskSave/); assert.match(lines, /return false;/); assert.match(lines, /return true;/);
  assert.deepEqual(calls, [{ dryRun: true, liberar: true }], 'nada enviado durante a revisão');
  const prompt = await b.confirmAction(() => b.click('#artifact-review-publish'));
  assert.match(prompt.message, /nova versão/);
  await b.waitFor('document.querySelector("#artifact-status").textContent.includes("Processo importado e liberado")');
  assert.deepEqual(calls, [{ dryRun: true, liberar: true }, { dryRun: false, liberar: true }]);
});
