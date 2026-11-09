import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('global project/server context in Firefox: reuse, safe folder changes, drafts and lost acknowledgement', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 120_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'context-ui-')), a = join(home, 'project-a'), bRoot = join(home, 'project-b'), configFile = join(home, 'config/servers.json');
  for (const path of [a, bRoot]) { mkdirSync(join(path, 'datasets'), { recursive: true }); writeFileSync(join(path, 'datasets/dsOne.js'), path === a ? 'first project' : 'second project'); writeFileSync(join(path, 'datasets/dsTwo.js'), 'another dataset'); }
  mkdirSync(join(a, 'workflow/diagrams'), { recursive: true }); mkdirSync(join(a, 'workflow/scripts')); mkdirSync(join(home, 'config'));
  const diagram = join(a, 'workflow/diagrams/flow.process'); copyFileSync(new URL('./fixtures/diagrams/processoTeste.process', import.meta.url), diagram);
  const originalDiagram = readFileSync(diagram);
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  const server = { host: 'example.invalid', port: 443, ssl: true, username: 'fixture-user', companyId: 1, userCode: 'fake', passwordEnv };
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { homolog: server, production: { ...server, prod: true, host: 'production.invalid' } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), `export ${passwordEnv}='fixture-password'\n`, { mode: 0o600 });
  let lists = 0, loads = 0;
  const app = await startWebApp(a, { servers: { configFile }, catalog: { datasets: { list: async () => { lists++; return ['dsOne', 'dsTwo']; }, load: async () => { loads++; return { tipo: 'CUSTOM', impl: 'remote fixture' }; } } } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | undefined;
  t.after(async () => { await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await webBrowser(t, home, app.url); const b = browser;
  const select = async (name: string) => { await b.evaluate(`(()=>{const field=document.querySelector('#catalog-server');field.value=${JSON.stringify(name)};field.dispatchEvent(new Event('change'))})()`); await b.waitFor(`!document.querySelector('#catalog-server').disabled && document.querySelector('#catalog-server').value === ${JSON.stringify(name)}`); };
  const expand = async (name: string) => { await b.evaluate(`[...document.querySelectorAll('#files button')].find(button=>button.textContent.includes(${JSON.stringify(name)})).click()`); };
  const file = async (name: string) => { await b.click(`[data-file="${name}"]`); await b.waitFor(`document.querySelector('#file-path').textContent === ${JSON.stringify(name)} && !document.querySelector('#reload-file').disabled`); };
  const compare = async () => {
    await b.click('#compare-dataset');
    await b.waitFor('!document.querySelector("#dataset-comparison").hidden && !document.querySelector("#catalog-query").disabled');
    await b.click('#catalog-query');
    await b.waitFor('!document.querySelector("#catalog-query").disabled && !document.querySelector("#catalog-comparison").hidden');
  };
  const folderForm = async (path: string) => { await b.click('#context-open'); await b.waitFor('document.querySelector("#workspace-dialog").open'); await b.fill('context-folder', path); };
  const currentProject = (path: string) => `document.querySelector('#context-project').value === ${JSON.stringify(path)} && !document.querySelector('#context-project').disabled && document.querySelector('#files button') && document.querySelector('#files').getAttribute('aria-busy') === 'false'`;
  await b.waitFor(currentProject(a));

  await t.test('local work needs no server; one selection is reused across files and areas', async () => {
    assert.equal(await b.evaluate('document.querySelector("#catalog-server").value'), ''); assert.equal(lists, 0);
    await expand('datasets'); await b.waitFor('document.querySelector(\'[data-file="datasets/dsOne.js"]\')'); await file('datasets/dsOne.js');
    await b.evaluate('window.selectionFetch=window.fetch;window.fetch=async(...args)=>{if(args[0]==="/api/context"&&args[1]?.method==="POST")await new Promise(resolve=>{window.releaseSelection=resolve});return window.selectionFetch(...args)}');
    await b.evaluate('(()=>{const field=document.querySelector("#catalog-server");field.value="homolog";field.dispatchEvent(new Event("change"))})()');
    await b.waitFor('typeof window.releaseSelection === "function" && document.querySelector("#workspace-context").getAttribute("aria-busy") === "true"');
    assert.equal(await b.evaluate('document.querySelector("#context-project").disabled && document.querySelector("#catalog-query").disabled'), true);
    assert.equal(await b.evaluate('document.querySelector("#context-status").textContent'), 'Selecionando servidor ativo…');
    assert.equal(lists, 0); assert.equal(loads, 0);
    await b.evaluate('window.releaseSelection();window.fetch=window.selectionFetch');
    await b.waitFor('!document.querySelector("#catalog-server").disabled'); await compare();
    assert.match(await b.evaluate<string>('document.querySelector("#catalog-local").textContent'), /first project/);
    await file('datasets/dsTwo.js'); assert.equal(await b.evaluate('document.querySelector("#catalog-server").value'), 'homolog'); await compare();
    assert.equal(lists, 2); assert.equal(loads, 2);
    await b.click('#servers-tab'); await b.waitFor('!document.querySelector("#server-new").disabled'); await b.click('#server-new'); await b.fill('server-name', 'global-draft'); await b.click('#project-tab');
    await select('production');
    assert.equal(await b.evaluate('document.querySelector("#context-environment").textContent'), 'PRODUÇÃO');
    assert.equal(await b.evaluate('document.querySelector("#catalog-comparison").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#content").textContent'), 'another dataset');
    assert.equal(lists, 2); assert.equal(loads, 2);
    await b.screenshot('context-production');
  });
  await t.test('invalid folder keeps current project/file and globals; cancelled switch does nothing', async () => {
    await folderForm('relative/path'); await b.confirmAction(() => b.click('#context-folder-submit'));
    await b.waitFor('document.querySelector("#context-status").textContent.includes("Confira o contexto") && !document.querySelector("#context-project").disabled');
    assert.equal(await b.evaluate('document.querySelector("#context-project").value'), a);
    assert.equal(await b.evaluate('document.querySelector("#content").textContent'), 'another dataset');
    await folderForm(bRoot); await b.confirmAction(() => b.click('#context-folder-submit'), false);
    await b.waitFor('!document.querySelector("#context-project").disabled');
    assert.equal(await b.evaluate('document.querySelector("#context-project").value'), a);
    await b.click('#context-open'); await b.waitFor('document.querySelector("#workspace-dialog").open');
    await b.click('#context-folder-cancel'); await b.waitFor('!document.querySelector("#workspace-dialog").open');
  });
  await t.test('new folder clears old source/server, retains global connection draft and remembers both folders', async () => {
    await folderForm(bRoot); const prompt = await b.confirmAction(() => b.click('#context-folder-submit')); assert.ok(prompt.message.includes(bRoot));
    await b.waitFor(currentProject(bRoot));
    assert.equal(await b.evaluate('document.querySelector("#catalog-server").value'), '');
    assert.equal(await b.evaluate('document.querySelector("#content").textContent'), '');
    assert.equal(await b.evaluate('document.querySelector("#context-project").options.length'), 2);
    await b.click('#servers-tab'); assert.equal(await b.evaluate('document.querySelector("#server-name").value'), 'global-draft'); await b.click('#project-tab');
    await expand('datasets'); await b.waitFor('document.querySelector(\'[data-file="datasets/dsOne.js"]\')'); await file('datasets/dsOne.js'); await select('homolog'); await compare();
    assert.equal(await b.evaluate('document.querySelector("#catalog-local").textContent'), 'second project');
    for (const width of [320, 390, 1440]) { await b.viewport(width, 900); assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true); }
    await b.screenshot('context-project-comparison');
    await b.confirmAction(() => b.evaluate(`(()=>{const field=document.querySelector('#context-project');field.value=${JSON.stringify(a)};field.dispatchEvent(new Event('change'))})()`)); await b.waitFor(currentProject(a));
  });
  await t.test('server changes keep native diagram drafts; project changes require a second discard confirmation', async () => {
    await expand('workflow'); await b.waitFor('[...document.querySelectorAll("#files button")].some(button=>button.textContent.includes("diagrams"))'); await expand('diagrams'); await b.waitFor('document.querySelector(\'[data-file="workflow/diagrams/flow.process"]\')'); await file('workflow/diagrams/flow.process');
    const tree = await b.command<{ contexts: { children: { context: string }[] }[] }>('browsingContext.getTree', { root: b.context, maxDepth: 1 });
    const child = tree.contexts[0]?.children[0]?.context; assert.ok(child);
    await b.waitFor('document.querySelector("#canvas svg .fluig-hit[data-id=task5]")', child);
    await b.evaluate('document.querySelector(".fluig-hit[data-id=task5]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))', false, child);
    await b.waitFor('document.querySelector("#inspector").classList.contains("open")', child); await b.evaluate('document.querySelector("#edit-toggle").click()', false, child); await b.fill('name-input', 'unsaved context draft', child);
    await b.waitFor('document.querySelector("#project-tab-state").textContent.includes("rascunho")');
    const shutdown = await b.confirmAction(() => b.evaluate('document.querySelector("#shutdown-viewer").click()', false, child), false);
    assert.match(shutdown.message, /Descartar alterações do diagrama/);
    assert.equal(await b.evaluate('document.querySelector("#name-input").value', false, child), 'unsaved context draft');
    await b.waitFor('!document.querySelector("#shutdown-viewer").disabled', child);
    assert.deepEqual(b.nativePrompts(), []);
    const before = await b.evaluate('document.querySelector("#diagram-frame").src');
    await select('production');
    assert.equal(await b.evaluate('document.querySelector("#diagram-frame").src'), before);
    assert.equal(await b.evaluate('document.querySelector("#name-input").value', false, child), 'unsaved context draft');
    await folderForm(bRoot); await b.confirmAction(() => b.click('#context-folder-submit'));
    const discard = await b.confirmAction(async () => undefined, false); assert.match(discard.message, /Descart/); assert.match(discard.message, /trocar o projeto/);
    await b.waitFor('!document.querySelector("#context-project").disabled'); assert.equal(await b.evaluate('document.querySelector("#context-project").value'), a);
    assert.equal(await b.evaluate('document.querySelector("#name-input").value', false, child), 'unsaved context draft');
    await folderForm(bRoot); await b.confirmAction(() => b.click('#context-folder-submit')); await b.confirmAction(async () => undefined);
    await b.waitFor(currentProject(bRoot)); assert.deepEqual(readFileSync(diagram), originalDiagram);
  });
  await t.test('explicitly reopening the same folder starts a fresh project context rather than leaving stale source/editor state', async () => {
    await expand('datasets'); await b.waitFor('document.querySelector(\'[data-file="datasets/dsOne.js"]\')'); await file('datasets/dsOne.js'); await select('homolog'); await compare();
    await folderForm(bRoot); await b.confirmAction(() => b.click('#context-folder-submit')); await b.waitFor(currentProject(bRoot));
    assert.equal(await b.evaluate('document.querySelector("#content").textContent'), '');
    assert.equal(await b.evaluate('document.querySelector("#catalog-server").value'), '');
    assert.equal(await b.evaluate('document.querySelector("#context-project").options.length'), 2);
  });
  await t.test('lost project-switch acknowledgement recovers metadata only and never repeats selection', async () => {
    await b.evaluate('window.contextFetch=window.fetch;window.contextPosts=0;window.fetch=async(...args)=>{const response=await window.contextFetch(...args);if(args[0]==="/api/context"&&args[1]?.method==="POST"){window.contextPosts++;return{ok:true,json:async()=>{throw new Error("fixture lost acknowledgement")}}}return response}');
    await folderForm(a); await b.confirmAction(() => b.click('#context-folder-submit'));
    await b.waitFor(currentProject(a)); await b.waitFor('document.querySelector("#context-status").textContent.includes("Confira o contexto")');
    assert.equal(await b.evaluate('window.contextPosts'), 1); assert.equal(await b.evaluate('document.querySelector("#catalog-server").value'), '');
    await b.evaluate('window.fetch=window.contextFetch'); assert.deepEqual(readFileSync(diagram), originalDiagram);
  });
});
