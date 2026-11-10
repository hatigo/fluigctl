import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

test('dataset creation is an explicit review with default description and one create call', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 180_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-dataset-create-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'datasets'), { recursive: true });
  mkdirSync(join(home, 'config'));
  writeFileSync(join(root, 'datasets/dsNovo.js'), 'const novo = true;\n');
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  const server = { host: 'example.invalid', port: 443, ssl: true, username: 'fixture', companyId: 1, userCode: 'fixture', passwordEnv };
  writeFileSync(join(home, 'config/servers.json'), JSON.stringify({ version: 1, servers: { fixture: server } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), `export ${passwordEnv}='synthetic-password'\n`, { mode: 0o600 });
  let source = '', description = '', creates = 0, updates = 0;
  const ids: string[] = [];
  const datasets = {
    list: async () => [...ids],
    load: async () => ({ tipo: 'CUSTOM', impl: source, description }),
    connect: async () => ({
      update: async (_id: string, value: string, code: string) => { updates++; source = code; description = value; },
      create: async (id: string, value: string, code: string) => { creates++; source = code; description = value; ids.push(id); },
    }),
  };
  const app = await startWebApp(root, { servers: { configFile: join(home, 'config/servers.json') }, exports: { datasets } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => { await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await (process.env['FLUIGCTL_WEB_DATASET_CREATE_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url);
  const b = browser;

  await b.waitFor('document.querySelector("#files button") && !document.querySelector("#catalog-server").disabled');
  await b.evaluate('(()=>{const field=document.querySelector("#catalog-server");field.value="fixture";field.dispatchEvent(new Event("change",{bubbles:true}))})()');
  await b.waitFor('document.querySelector("#catalog-server").value === "fixture" && !document.querySelector("#catalog-server").disabled');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("datasets")).click()');
  await b.waitFor('document.querySelector(\'[data-file="datasets/dsNovo.js"]\')');
  await b.click('[data-file="datasets/dsNovo.js"]');
  await b.waitFor('!document.querySelector("#export-dataset").hidden');
  await b.click('#export-dataset');
  await b.waitFor('!document.querySelector("#dataset-export").hidden && !document.querySelector("#export-prepare").disabled');
  await b.evaluate('(()=>{const field=document.getElementById("export-create-description");field.value="Descrição UI";field.dispatchEvent(new Event("input",{bubbles:true}))})()');
  await b.click('#export-prepare');
  await b.waitFor('!document.querySelector("#export-execute").disabled && !document.querySelector("#export-execute").hidden');
  assert.match(await b.evaluate<string>('document.querySelector("#export-description").textContent'), /Dataset novo/);
  const prompt = await b.confirmAction(() => b.click('#export-execute'));
  assert.match(prompt.message, /Criar dataset/);
  await b.waitFor('document.querySelector("#export-status").dataset.tone === "success"');
  assert.equal(creates, 1);
  assert.equal(updates, 0);
  assert.equal(source, 'const novo = true;\n');
  assert.equal(description, 'Descrição UI');
});
