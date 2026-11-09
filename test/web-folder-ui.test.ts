import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

test('workspace switcher combines recent workspaces and directory navigation', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 180_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-folder-ui-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'alpha', 'nested'), { recursive: true });
  mkdirSync(join(root, 'beta'));
  writeFileSync(join(root, 'segredo.txt'), 'synthetic-secret');
  const app = await startWebApp(root);
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => {
    await browser?.close();
    await app.close();
    rmSync(home, { recursive: true, force: true });
  });
  browser = await (process.env['FLUIGCTL_WEB_FOLDER_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url);
  const b = browser;
  const setValue = (id: string, value: string) => b.evaluate(`(()=>{const field=document.getElementById(${JSON.stringify(id)});field.value=${JSON.stringify(value)};field.dispatchEvent(new Event("input",{bubbles:true}))})()`);

  await b.waitFor('document.querySelector("#context-open") && !document.querySelector("#context-open").disabled');
  await b.click('#context-open');
  await b.waitFor('document.querySelector("#workspace-dialog").open && !document.querySelector("#context-folder-form").hidden');
  await b.waitFor('document.querySelectorAll("#folder-list .folder-entry").length >= 2');
  assert.equal(await b.evaluate('document.querySelectorAll("#folder-list .folder-entry").length'), 2);
  const names = await b.evaluate<string>('document.querySelector("#folder-list").textContent');
  assert.match(names, /alpha/);
  assert.match(names, /beta/);
  assert.equal(await b.evaluate('document.querySelector("#folder-list").textContent.includes("segredo.txt")'), false);
  assert.equal(await b.evaluate('document.querySelector("#workspace-recent-list").textContent.includes("project")'), true);
  assert.equal(await b.evaluate('document.querySelector("#workspace-recent-list").textContent.includes("Atual")'), true);
  assert.equal(await b.evaluate('document.querySelector("#project-name").textContent'), 'project');
  await b.screenshot('workspace-switcher');

  await b.evaluate('[...document.querySelectorAll("#folder-list .folder-entry")].find((button) => button.textContent.includes("alpha")).click()');
  await b.waitFor('document.querySelector("#context-folder").value.endsWith("/alpha")');
  assert.equal(await b.evaluate('document.querySelector("#workspace-breadcrumb").textContent.includes("alpha")'), true);
  assert.equal(await b.evaluate('document.querySelector("#folder-list").textContent.includes("nested")'), true);

  await setValue('folder-filter', 'nested');
  assert.equal(await b.evaluate('document.querySelectorAll("#folder-list .folder-entry").length'), 1);
  assert.equal(await b.evaluate('document.querySelector("#folder-list .folder-entry").textContent.includes("nested")'), true);

  await b.evaluate('[...document.querySelectorAll("#workspace-breadcrumb button")].find((button) => button.textContent === "project").click()');
  await b.waitFor('document.querySelector("#context-folder").value.endsWith("/project")');
  assert.equal(await b.evaluate('document.querySelector("#folder-list").textContent.includes("alpha")'), true);

  await setValue('workspace-search', 'nada-corresponde');
  assert.equal(await b.evaluate('document.querySelector("#workspace-recent-empty").hidden'), false);
  await setValue('workspace-search', 'project');
  assert.equal(await b.evaluate('document.querySelector("#workspace-recent-list").textContent.includes("project")'), true);

  await b.evaluate('[...document.querySelectorAll("#folder-list .folder-entry")].find((button) => button.textContent.includes("alpha")).click()');
  await b.waitFor('document.querySelector("#context-folder").value.endsWith("/alpha")');
  await b.click('#context-folder-submit');
  await b.waitFor('!document.querySelector("#workspace-dialog").open && document.querySelector("#confirmation-dialog").open');
  assert.match(await b.evaluate<string>('document.querySelector("#confirmation-dialog").textContent'), /\/project\/alpha/);
  await b.click('#confirmation-cancel');
  await b.waitFor('!document.querySelector("#confirmation-dialog").open');
  assert.equal(await b.evaluate('document.querySelector("#project-name").textContent'), 'project');

  await b.click('#context-open');
  await b.waitFor('document.querySelector("#workspace-dialog").open');
  await b.key('\uE00C');
  await b.waitFor('!document.querySelector("#workspace-dialog").open');
  assert.equal(await b.evaluate('document.activeElement.id'), 'context-open');

  await b.viewport(390, 844);
  await b.click('#context-open');
  await b.waitFor('document.querySelector("#workspace-dialog").open');
  assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.equal(await b.evaluate('document.querySelector("#workspace-dialog").scrollWidth <= innerWidth'), true);
  await b.screenshot('workspace-switcher-mobile');
  await b.key('\uE00C');
  await b.waitFor('!document.querySelector("#workspace-dialog").open');
});
