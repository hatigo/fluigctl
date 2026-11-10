import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

test('form creation reviews parent folder, dataset and persistence before creating', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 180_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-form-create-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'forms/formNovo'), { recursive: true });
  mkdirSync(join(home, 'config'));
  writeFileSync(join(root, 'forms/formNovo/index.html'), '<form name="form"><input name="campo"></form>\n');
  writeFileSync(join(home, 'config/servers.json'), JSON.stringify({ version: 1, servers: { fixture: { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic', companyId: 1, userCode: 'fixture', passwordEnv: 'FIXTURE_PASSWORD' } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), "export FIXTURE_PASSWORD='synthetic-password'\n", { mode: 0o600 });
  const calls: { dryRun?: boolean; create?: boolean }[] = [];
  let creates = 0;
  const publish = async (options: { dryRun?: boolean; create?: boolean }) => {
    calls.push({ ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }), ...(options.create === undefined ? {} : { create: options.create }) });
    if (!options.create) throw new Error('o formulário "formNovo" não existe neste servidor.');
    const criacao = { pasta: 5, dataset: 'dsformNovo', persistencia: 'form' as const };
    if (options.dryRun) return { nome: 'formNovo', acao: 'create' as const, anexos: 1, eventos: 0, avisos: [], criacao };
    creates++;
    return { nome: 'formNovo', acao: 'create' as const, documentId: 99, anexos: 1, eventos: 0, avisos: [], criacao };
  };
  const app = await startWebApp(root, { servers: { configFile: join(home, 'config/servers.json') }, forms: { publish } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => { await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await (process.env['FLUIGCTL_WEB_FORM_CREATE_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url);
  const b = browser;

  await b.waitFor('document.querySelector("#files button") && !document.querySelector("#catalog-server").disabled');
  await b.evaluate('(()=>{const field=document.querySelector("#catalog-server");field.value="fixture";field.dispatchEvent(new Event("change",{bubbles:true}))})()');
  await b.waitFor('document.querySelector("#catalog-server").value === "fixture" && !document.querySelector("#catalog-server").disabled');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("forms")).click()');
  await b.waitFor('[...document.querySelectorAll("#files button")].some((button) => button.textContent.includes("formNovo"))');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("formNovo")).click()');
  await b.waitFor('document.querySelector(\'[data-file="forms/formNovo/index.html"]\')');
  await b.click('[data-file="forms/formNovo/index.html"]');
  await b.waitFor('!document.querySelector("#artifact-publish").hidden && !document.querySelector("#artifact-publish").disabled');
  const prompt = await b.confirmAction(() => b.click('#artifact-publish'));
  assert.match(prompt.message, /Criar formulário/);
  assert.match(await b.evaluate<string>('document.querySelector("#confirmation-dialog").textContent'), /dsformNovo/);
  await b.waitFor('document.querySelector("#artifact-status").textContent.includes("Formulário criado")');
  assert.equal(creates, 1);
  assert.deepEqual(calls, [{ dryRun: true, create: false }, { dryRun: true, create: true }, { dryRun: true, create: true }, { dryRun: false, create: true }]);
});
