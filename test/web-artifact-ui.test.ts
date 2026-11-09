import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

test('event publication uses explicit prepare, confirmation and verified receipt', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 180_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-artifact-ui-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'events'), { recursive: true });
  mkdirSync(join(home, 'config'));
  writeFileSync(join(root, 'events/afterProcessCreate.js'), 'global code v1\n');
  writeFileSync(join(home, 'config/servers.json'), JSON.stringify({ version: 1, servers: { fixture: { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic', companyId: 1, userCode: 'fixture', passwordEnv: 'FIXTURE_PASSWORD' } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), "export FIXTURE_PASSWORD='synthetic-password'\n", { mode: 0o600 });
  let writes = 0, lists = 0;
  let events = [{ eventId: 'afterProcessCreate', codigo: 'old event\n' }];
  const eventClient = { async listar() { lists++; return events.map((item) => ({ ...item })); }, async gravar(value: { eventId: string; codigo: string }[]) { writes++; events = value.map((item) => ({ ...item })); }, async remover() {} };
  const backupDirectory = join(home, 'backups');
  const app = await startWebApp(root, { servers: { configFile: join(home, 'config/servers.json') }, artifacts: { backupDirectory, eventClient: async () => eventClient } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => { await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await (process.env['FLUIGCTL_WEB_ARTIFACT_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url);
  const b = browser;

  await b.waitFor('document.querySelector("#files button") && !document.querySelector("#catalog-server").disabled');
  await b.evaluate('(()=>{const field=document.querySelector("#catalog-server");field.value="fixture";field.dispatchEvent(new Event("change",{bubbles:true}))})()');
  await b.waitFor('document.querySelector("#catalog-server").value === "fixture" && !document.querySelector("#catalog-server").disabled');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("events")).click()');
  await b.waitFor('document.querySelector(\'[data-file="events/afterProcessCreate.js"]\')');
  await b.click('[data-file="events/afterProcessCreate.js"]');
  await b.waitFor('!document.querySelector("#artifact-publish").hidden && !document.querySelector("#artifact-publish").disabled');
  assert.equal(await b.evaluate('document.querySelector("#file-path").textContent'), 'events/afterProcessCreate.js');
  assert.equal(writes, 0);

  const prompt = await b.confirmAction(() => b.click('#artifact-publish'));
  assert.match(prompt.message, /lista de eventos/);
  assert.match(await b.evaluate<string>('document.querySelector("#confirmation-dialog").textContent'), /Evento global afterProcessCreate/);
  await b.waitFor('document.querySelector("#artifact-status").textContent.includes("publicado") && document.querySelector("#artifact-status").dataset.tone === "success"');
  assert.equal(writes, 1);
  assert.equal(events[0]?.codigo, 'global code v1\n');
  assert.equal(readdirSync(backupDirectory).length, 1);
});
