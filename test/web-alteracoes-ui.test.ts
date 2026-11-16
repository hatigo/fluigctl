import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('A tela acompanha o disco: arquivo novo aparece na árvore e na lista, o aberto é relido, e com rascunho só avisa', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'alt-ui-')), root = join(home, 'project');
  mkdirSync(join(root, 'datasets'), { recursive: true });
  writeFileSync(join(root, 'datasets', 'dsA.js'), 'function createDataset() { return 1; }\n');
  const app = await startWebApp(root, {
    servers: { configFile: join(home, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
  });
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });

  await b.waitFor('document.querySelector("#files button")');
  await b.evaluate('[...document.querySelectorAll("#files button")].find(x=>x.textContent.includes("datasets")).click()');
  await b.waitFor('document.querySelector(\'[data-file="datasets/dsA.js"]\')');
  await b.click('[data-file="datasets/dsA.js"]');
  await b.waitFor('document.getElementById("content").textContent.includes("return 1")');
  assert.equal(await b.evaluate('document.getElementById("alt-painel").hidden'), true, 'nada mudou ainda');

  // O agente (outro processo) altera o arquivo aberto e cria outro.
  writeFileSync(join(root, 'datasets', 'dsA.js'), 'function createDataset() { return 2222; }\n');
  writeFileSync(join(root, 'datasets', 'dsNovo.js'), 'function createDataset() { return 3; }\n');
  await b.waitFor('document.querySelector(\'[data-file="datasets/dsNovo.js"]\')');
  await b.waitFor('document.getElementById("content").textContent.includes("return 2222")');
  assert.match(await b.evaluate<string>('document.getElementById("status").textContent'), /dsA\.js foi alterado no disco; a tela releu/);
  assert.equal(await b.evaluate('document.getElementById("alt-painel").hidden'), false);
  assert.equal(await b.evaluate('document.getElementById("alt-total").textContent'), '2');
  assert.equal(await b.evaluate<string>('[...document.querySelectorAll("#alt-lista .badge")].map(x=>x.textContent).join(",")'), 'alterado,novo');

  // Com rascunho, o disco muda de novo e a tela não encosta no que a pessoa digitou.
  await b.click('#source-edit');
  await b.waitFor('!document.getElementById("source-editor").hidden');
  await b.evaluate('(()=>{const e=document.getElementById("source-editor");e.value+="// rascunho\\n";e.dispatchEvent(new Event("input",{bubbles:true}));})()');
  writeFileSync(join(root, 'datasets', 'dsA.js'), 'function createDataset() { return 9999; }\n');
  await b.waitFor('/mudou no disco enquanto você edita/.test(document.getElementById("status").textContent)');
  assert.ok((await b.evaluate<string>('document.getElementById("source-editor").value')).includes('// rascunho'), 'o rascunho continua');
  assert.ok(!(await b.evaluate<string>('document.getElementById("source-editor").value')).includes('9999'), 'e não foi sobrescrito');
});
