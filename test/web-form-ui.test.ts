import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

test('form publication reviews a new version and publishes from a form file', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 180_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-form-ui-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'forms/formTeste'), { recursive: true });
  mkdirSync(join(home, 'config'));
  writeFileSync(join(root, 'forms/formTeste/index.html'), '<form name="form"><input name="campo"></form>\n');
  writeFileSync(join(home, 'config/servers.json'), JSON.stringify({ version: 1, servers: { fixture: { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic', companyId: 1, userCode: 'fixture', passwordEnv: 'FIXTURE_PASSWORD' } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), "export FIXTURE_PASSWORD='synthetic-password'\n", { mode: 0o600 });
  const calls: { dryRun?: boolean; versionOption?: string }[] = [];
  const publish = async (options: { dryRun?: boolean; versionOption?: string }) => {
    calls.push({ ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }), ...(options.versionOption === undefined ? {} : { versionOption: options.versionOption }) });
    return { nome: 'formTeste', acao: 'update' as const, documentId: 42, anexos: 1, eventos: 0, avisos: [], nomeEnviado: 'formTeste', descritorEnviado: '', camposNovos: ['novoCampo'] };
  };
  const app = await startWebApp(root, { servers: { configFile: join(home, 'config/servers.json') }, forms: { publish } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => { await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await (process.env['FLUIGCTL_WEB_FORM_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url);
  const b = browser;

  await b.waitFor('document.querySelector("#files button") && !document.querySelector("#catalog-server").disabled');
  await b.evaluate('(()=>{const field=document.querySelector("#catalog-server");field.value="fixture";field.dispatchEvent(new Event("change",{bubbles:true}))})()');
  await b.waitFor('document.querySelector("#catalog-server").value === "fixture" && !document.querySelector("#catalog-server").disabled');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("forms")).click()');
  await b.waitFor('[...document.querySelectorAll("#files button")].some((button) => button.textContent.includes("formTeste"))');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("formTeste")).click()');
  await b.waitFor('document.querySelector(\'[data-file="forms/formTeste/index.html"]\')');
  await b.click('[data-file="forms/formTeste/index.html"]');
  await b.waitFor('!document.querySelector("#artifact-publish").hidden && !document.querySelector("#artifact-publish").disabled');
  const prompt = await b.confirmAction(() => b.click('#artifact-publish'));
  assert.match(prompt.message, /nova versão/);
  assert.match(await b.evaluate<string>('document.querySelector("#confirmation-dialog").textContent'), /Formulário formTeste/);
  await b.waitFor('document.querySelector("#artifact-status").textContent.includes("Formulário publicado")');
  // The publication is also a receipt in Operações, like dataset transfers and RM.
  await b.click('#operations-open');
  await b.waitFor('document.querySelector("#artifact-receipt-open")');
  assert.match(await b.evaluate<string>('document.querySelector("#operations-list").textContent'), /Publicação · Formulário formTeste[\s\S]*Conferido/);
  await b.click('#artifact-receipt-open');
  await b.waitFor('document.querySelector("#operations-panel").hidden && document.activeElement?.id === "artifact-status" && document.querySelector("#artifact-status").textContent.includes("Formulário publicado")');
  assert.deepEqual(calls.map((call) => [call.dryRun, call.versionOption]), [[true, undefined], [true, undefined], [false, '2']]);
});
