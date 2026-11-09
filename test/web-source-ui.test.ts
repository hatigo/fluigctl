import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

test('local source editing uses explicit save, revision conflict and discard confirmation', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 240_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-source-ui-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'datasets'), { recursive: true });
  mkdirSync(join(root, 'workflow/diagrams'), { recursive: true });
  copyFileSync(new URL('./fixtures/diagrams/processoTeste.process', import.meta.url), join(root, 'workflow/diagrams/flow.process'));
  const file = join(root, 'datasets/ds.js');
  writeFileSync(file, 'const old = true;\n');
  writeFileSync(join(root, 'datasets/other.js'), 'const other = true;\n');
  const backupDirectory = join(home, 'backups');
  const app = await startWebApp(root, { sourceBackupDirectory: backupDirectory });
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => {
    await browser?.close();
    await app.close();
    rmSync(home, { recursive: true, force: true });
  });
  browser = await (process.env['FLUIGCTL_WEB_SOURCE_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url);
  const b = browser;
  const setEditor = (value: string) => b.evaluate(`(()=>{const field=document.querySelector("#source-editor");field.value=${JSON.stringify(value)};field.dispatchEvent(new Event("input",{bubbles:true}))})()`);

  await b.waitFor('document.querySelector("#files button")');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("datasets")).click()');
  await b.waitFor('document.querySelector(\'[data-file="datasets/ds.js"]\')');
  await b.click('[data-file="datasets/ds.js"]');
  await b.waitFor('!document.querySelector("#code").hidden && !document.querySelector("#source-edit").hidden');
  assert.equal(await b.evaluate('document.querySelector("#content").textContent'), 'const old = true;\n');
  assert.equal(await b.evaluate('document.querySelector("#source-editor").hidden'), true);

  await b.click('#source-edit');
  await b.waitFor('!document.querySelector("#source-editor").hidden && document.querySelector("#code").hidden');
  assert.equal(await b.evaluate('document.querySelector("#source-editor").value'), 'const old = true;\n');
  await setEditor('const next = true;\n');
  await b.screenshot('source-editing');
  assert.equal(await b.evaluate('document.querySelector("#source-save").disabled'), false);
  assert.match(await b.evaluate<string>('document.querySelector("#mode").textContent'), /alteraç/);
  await b.click('#source-save');
  await b.waitFor('document.querySelector("#source-save").disabled && document.querySelector("#mode").textContent === "Código editável"');
  assert.equal(readFileSync(file, 'utf8'), 'const next = true;\n');
  assert.equal(readdirSync(backupDirectory).length, 1);
  await b.click('#source-done');
  await b.waitFor('!document.querySelector("#code").hidden && document.querySelector("#source-editor").hidden');
  assert.equal(await b.evaluate('document.querySelector("#content").textContent'), 'const next = true;\n');

  await b.click('#source-edit');
  await b.waitFor('!document.querySelector("#source-editor").hidden');
  await setEditor('const draft = true;\n');
  writeFileSync(file, 'const external = true;\n');
  await b.click('#source-save');
  await b.waitFor('document.querySelector("#mode").textContent.includes("conflito") && document.querySelector("#source-save").disabled');
  assert.equal(readFileSync(file, 'utf8'), 'const external = true;\n');
  assert.equal(await b.evaluate('document.querySelector("#source-editor").value'), 'const draft = true;\n');

  await b.confirmAction(() => b.click('#reload-file'), false);
  assert.equal(await b.evaluate('document.querySelector("#source-editor").value'), 'const draft = true;\n');
  await b.confirmAction(() => b.click('#reload-file'));
  await b.waitFor('!document.querySelector("#code").hidden && document.querySelector("#source-editor").hidden');
  assert.equal(await b.evaluate('document.querySelector("#content").textContent'), 'const external = true;\n');

  await b.click('#source-edit');
  await b.waitFor('!document.querySelector("#source-editor").hidden');
  await setEditor('const unsaved = true;\n');
  await b.click('[data-file="datasets/other.js"]');
  await b.waitFor('document.querySelector("#file-path").textContent === "datasets/other.js" && !document.querySelector("#code").hidden');
  assert.equal(await b.evaluate('document.querySelector("#content").textContent'), 'const other = true;\n');
  assert.equal(await b.evaluate('document.querySelector("#document-tabs").textContent.includes("ds.js •")'), true);
  await b.screenshot('source-tabs');

  await b.evaluate('[...document.querySelectorAll("#document-tabs .doc-tab")].find((button) => button.textContent.includes("ds.js")).click()');
  await b.waitFor('document.querySelector("#file-path").textContent === "datasets/ds.js" && !document.querySelector("#source-editor").hidden');
  assert.equal(await b.evaluate('document.querySelector("#source-editor").value'), 'const unsaved = true;\n');

  await b.confirmAction(() => b.evaluate('[...document.querySelectorAll("#document-tabs .doc-close")].find((button) => button.getAttribute("aria-label") === "Fechar ds.js").click()'), false);
  assert.equal(await b.evaluate('document.querySelector("#document-tabs").textContent.includes("ds.js")'), true);
  await b.confirmAction(() => b.evaluate('[...document.querySelectorAll("#document-tabs .doc-close")].find((button) => button.getAttribute("aria-label") === "Fechar ds.js").click()'));
  await b.waitFor('!document.querySelector("#document-tabs").textContent.includes("ds.js") && document.querySelector("#file-path").textContent === "datasets/other.js"');

  await b.click('#source-edit');
  await setEditor('const otherDraft = true;\n');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("workflow")).click()');
  await b.waitFor('[...document.querySelectorAll("#files button")].some((button) => button.textContent.includes("diagrams"))');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("diagrams")).click()');
  await b.waitFor('document.querySelector(\'[data-file="workflow/diagrams/flow.process"]\')');
  await b.click('[data-file="workflow/diagrams/flow.process"]');
  await b.waitFor('!document.querySelector("#diagram-viewer").hidden && document.querySelector("#document-tabs").hidden');
  await b.click('[data-file="datasets/other.js"]');
  await b.waitFor('!document.querySelector("#source-editor").hidden && !document.querySelector("#document-tabs").hidden');
  assert.equal(await b.evaluate('document.querySelector("#source-editor").value'), 'const otherDraft = true;\n');

  await b.viewport(390, 844);
  if (await b.evaluate('document.querySelector("#source-editor").hidden')) await b.click('#source-edit');
  await b.waitFor('!document.querySelector("#source-editor").hidden');
  assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  await b.screenshot('source-editing-mobile');
});
