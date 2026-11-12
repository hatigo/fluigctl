import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

test('contextual import in Project: review, confirmation, conflicts and receipt-only recovery', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 90000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'import-browser-')), root = join(home, 'project'), configFile = join(home, 'config/servers.json');
  mkdirSync(join(root, 'datasets/nested'), { recursive: true }); mkdirSync(join(home, 'config'));
  const file = join(root, 'datasets/nested/dsExisting.js'); writeFileSync(file, 'unpublished local\r\n');
  const envName = 'FIXTURE_' + randomBytes(8).toString('hex').toUpperCase();
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { fixture: { host: 'synthetic.invalid', port: 443, ssl: true, username: 'fixture-user', companyId: 1, userCode: 'fake', passwordEnv: envName, prod: true } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), `export ${envName}='fake-password'\n`, { mode: 0o600 });
  let lists = 0, loads = 0;
  const source = new Map([['dsNew', '\ufeffglobalThis.fixtureExecuted=true;\r\n// </script><img src=x onerror=alert(1)>\r\n'], ['dsExisting', 'remote published\n']]);
  const app = await startWebApp(root, { servers: { configFile }, imports: { backupDirectory: join(home, 'backups'), datasets: {
    list: async () => { lists++; return ['dsExisting', 'dsNew', '../hostile']; },
    load: async (_s, _p, id) => { loads++; return { tipo: 'CUSTOM', impl: source.get(id)!, description: 'synthetic' }; },
  } } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => { await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await (process.env['FLUIGCTL_WEB_IMPORT_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url); const b = browser;
  const selectServer = async (value: string) => {
    await b.waitFor('!document.querySelector("#catalog-server").disabled');
    await b.evaluate(`(()=>{const e=document.querySelector('#catalog-server');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change'))})()`);
    await b.waitFor('!document.querySelector("#context-project").disabled');
  };
  const choose = async (id: string) => {
    await b.click(`#import-results [data-id="${id}"]`);
    await b.waitFor('!document.querySelector("#import-review").hidden && !document.querySelector("#import-execute").disabled');
  };
  const result = (state: string) => b.waitFor(`document.querySelector('#import-receipt').dataset.state === ${JSON.stringify(state)} && document.querySelector('#dataset-import').getAttribute('aria-busy') === 'false'`);
  await b.waitFor('!document.querySelector("#context-project").disabled'); await selectServer('fixture');

  await t.test('entry remains in Project; opening is metadata-only and unsafe names cannot become paths', async () => {
    await b.click('#import-open'); assert.deepEqual([lists, loads], [0, 0]);
    await b.click('#import-list'); await b.waitFor('document.querySelector("#import-results button") && !document.querySelector("#import-list").disabled');
    assert.match(await b.evaluate<string>('document.querySelector("#import-count").textContent'), /^\d+ resultado\(s\)$/, 'abaixo do limite não pede para refinar a busca');
    assert.equal(await b.evaluate('document.querySelectorAll(".workspace-nav [role=tab]").length'), 10);
    assert.equal(await b.evaluate('document.querySelector(\'#import-results [data-id="../hostile"]\').disabled'), true);
  });
  await t.test('create preview is inert; cancelling preserves disk and confirming creates reviewed exact bytes', async () => {
    await choose('dsNew'); assert.equal(existsSync(join(root, 'datasets/dsNew.js')), false);
    assert.equal(await b.evaluate('Boolean(window.fixtureExecuted)'), false);
    assert.equal(await b.evaluate('document.querySelectorAll("#dataset-import img").length'), 0);
    await b.confirmAction(() => b.click('#import-execute'), false); assert.equal(existsSync(join(root, 'datasets/dsNew.js')), false);
    const expected = source.get('dsNew')!; source.set('dsNew', 'changed after review'); const before = [lists, loads];
    const modal = await b.confirmAction(() => b.click('#import-execute')); assert.match(modal.message, /dsNew/); assert.ok(modal.message.includes(root));
    await result('verified'); assert.equal(readFileSync(join(root, 'datasets/dsNew.js'), 'utf8'), expected); assert.deepEqual([lists, loads], before);
    const history = readFileSync(join(process.env['XDG_STATE_HOME']!, 'fluigctl', 'operations', 'history.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { domain: string; action: string });
    assert.deepEqual(history.filter((entry) => entry.domain === 'Workspace · importação').map((entry) => entry.action), ['import'], 'importação registrada como import, não publish');
    await b.waitFor('document.querySelector(\'#files [data-file="datasets/dsNew.js"]\')');
    assert.equal(await b.evaluate('Boolean(sessionStorage.getItem("fluigctl-import-operation"))'), false);
  });
  await t.test('local edits while the modal is open are refused, never silently overwritten', async () => {
    await choose('dsExisting'); await b.click('#import-execute'); await b.waitFor('document.querySelector("#confirmation-dialog").open');
    assert.equal(await b.evaluate('document.activeElement.id'), 'confirmation-cancel');
    writeFileSync(file, 'changed while reviewing'); await b.click('#confirmation-accept'); await result('failed'); assert.equal(readFileSync(file, 'utf8'), 'changed while reviewing');
  });
  await t.test('overwrite needs its own modal, backs up local work and recovers a lost body without replay/network reread', async () => {
    await choose('dsExisting'); const before = [lists, loads];
    await b.evaluate('window.importFetch=window.fetch;window.importPosts=0;window.importStatus=0;window.fetch=async(...args)=>{const r=await window.importFetch(...args);if(String(args[0]).includes("/api/imports/dataset/status"))window.importStatus++;if(args[0]==="/api/imports/dataset/execute"){window.importPosts++;return{ok:true,json:async()=>{throw new TypeError("synthetic lost body")}}}return r}');
    const modal = await b.confirmAction(() => b.click('#import-execute')); assert.match(modal.message, /Sobrescrever/);
    await result('verified'); assert.equal(readFileSync(file, 'utf8'), source.get('dsExisting')); assert.deepEqual([lists, loads], before);
    assert.equal(await b.evaluate('window.importPosts'), 1); assert.equal(await b.evaluate('window.importStatus'), 1);
    const backup = await b.evaluate<string>('document.querySelector("#import-backup").textContent.replace("Backup local anterior: ", "")');
    assert.equal(JSON.parse(readFileSync(backup, 'utf8')).source, 'changed while reviewing'); assert.equal(statSync(backup).mode & 0o777, 0o600);
    await b.evaluate('window.fetch=window.importFetch');
  });
  await t.test('lost status remains pending and reload restores only the receipt, not a write authorization', async () => {
    source.set('dsExisting', 'remote updated for reload\r\n'); await choose('dsExisting'); const before = [lists, loads];
    await b.evaluate('window.unknownImportFetch=window.fetch;window.fetch=async(...args)=>{if(String(args[0]).includes("/api/imports/dataset/status"))throw new TypeError("synthetic status lost");const r=await window.unknownImportFetch(...args);if(args[0]==="/api/imports/dataset/execute")return{ok:true,json:async()=>{throw new TypeError("synthetic body lost")}};return r}');
    await b.confirmAction(() => b.click('#import-execute')); await result('unknown');
    assert.equal(await b.evaluate('document.querySelector("#context-project").disabled && Boolean(sessionStorage.getItem("fluigctl-import-operation"))'), true);
    assert.equal(b.nativePrompts().length, 0, 'all application confirmations use styled modals');
    await b.reload(); await result('verified');
    assert.deepEqual([lists, loads], before); assert.equal(readFileSync(file, 'utf8'), source.get('dsExisting'));
    assert.equal(await b.evaluate('Boolean(sessionStorage.getItem("fluigctl-import-operation"))'), false);
    await b.click('#import-list'); await b.waitFor('document.querySelector("#import-results button") && !document.querySelector("#import-list").disabled');
  });
  await t.test('exact equality offers no overwrite; changing the active server revokes the previous review', async () => {
    await choose('dsExisting'); assert.equal(await b.evaluate('document.querySelector("#import-execute").hidden'), true);
    await selectServer(''); assert.equal(await b.evaluate('document.querySelector("#import-review").hidden && !document.querySelector("#import-results button")'), true);
    assert.match(await b.evaluate<string>('document.querySelector("#import-receipt-target").textContent'), /fixture/);
    assert.equal(b.nativePrompts().length, 1, 'only the native beforeunload during the explicit pending reload');
    for (const width of [320, 390, 1440]) { await b.viewport(width, 900); assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true); await b.screenshot('dataset-import-' + width); }
  });
});
