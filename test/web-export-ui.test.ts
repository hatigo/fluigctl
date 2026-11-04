import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('dataset export in Firefox: frozen preview, explicit update, production, stale plans and lost acknowledgements', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 120_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'export-ui-')), root = join(home, 'project'), configFile = join(home, 'config/servers.json'), backupDirectory = join(home, 'backups');
  mkdirSync(join(root, 'datasets'), { recursive: true }); mkdirSync(join(home, 'config'));
  const file = join(root, 'datasets/dsOne.js'), initial = 'const source = "<script>window.exportExecuted = true</script>";\r\n'; writeFileSync(file, initial); writeFileSync(join(root, 'datasets/dsTwo.js'), 'other local');
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`, server = { host: 'example.invalid', port: 443, ssl: true, username: 'fixture-login', companyId: 1, userCode: 'fake', passwordEnv };
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { fixture: server, production: { ...server, host: 'production.invalid', prod: true } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), `export ${passwordEnv}='synthetic-export-password'\n`, { mode: 0o600 });
  const config = readFileSync(configFile), env = readFileSync(join(home, 'config/env'));
  let source = 'old remote\n', description = '<img src=x onerror=evil> preserved', writes = 0, lists = 0, loads = 0, failAfterWrite = false;
  let gate: { promise: Promise<void>; release(): void; entered: Promise<void>; started(): void } | undefined;
  const pause = () => { let release!: () => void, started!: () => void; gate = { promise: new Promise<void>((r) => { release = r; }), entered: new Promise<void>((r) => { started = r; }), release: () => release(), started: () => started() }; return gate; };
  const reader = {
    list: async () => { lists++; return ['dsOne', 'dsTwo']; }, load: async () => { loads++; return { tipo: 'CUSTOM', impl: source, description }; },
  };
  const app = await startWebApp(root, { servers: { configFile }, catalog: { datasets: reader }, exports: { backupDirectory, datasets: { ...reader,
    connect: async (_s, password) => {
      assert.equal(password, 'synthetic-export-password');
      if (gate) { const current = gate; gate = undefined; current.started(); await current.promise; }
      return { update: async (id, d, code) => { assert.equal(id, 'dsOne'); writes++; source = code; description = d; if (failAfterWrite) throw new Error('synthetic-export-password cookie=fixture'); } };
    },
  } } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | undefined;
  t.after(async () => { gate?.release(); await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await webBrowser(t, home, app.url); const b = browser;
  const select = async (value: string) => { await b.evaluate(`(()=>{const field=document.querySelector('#catalog-server');field.value=${JSON.stringify(value)};field.dispatchEvent(new Event('change'))})()`); await b.waitFor('!document.querySelector("#catalog-server").disabled'); };
  const open = async () => {
    // U3 central tasks: reopening from an active export review must not reach for
    // the file panel button, which is intentionally hidden in that task.
    if (await b.evaluate<string>('document.querySelector("#work-task").dataset.task') !== 'export') await b.click('#export-dataset');
    await b.waitFor('!document.querySelector("#dataset-export").hidden && !document.querySelector("#export-prepare").disabled');
  };
  const prepare = async () => { await open(); await b.click('#export-prepare'); await b.waitFor('!document.querySelector("#export-execute").disabled && !document.querySelector("#export-execute").hidden'); };
  const done = () => b.waitFor('document.querySelector("#export-status").dataset.tone === "success" && document.querySelector("#dataset-export").getAttribute("aria-busy") === "false"');
  await b.waitFor('document.querySelector("#files button")');
  await b.evaluate('[...document.querySelectorAll("#files button")].find(button=>button.textContent.includes("datasets")).click()');
  await b.waitFor('document.querySelector(\'[data-file="datasets/dsOne.js"]\')'); await b.click('[data-file="datasets/dsOne.js"]'); await b.waitFor('!document.querySelector("#export-dataset").hidden && !document.querySelector("#reload-file").disabled'); await select('fixture');

  await t.test('one review area: metadata-only opening, read-only preparation, modal only for publication', async () => {
    await open(); assert.equal(lists + loads + writes, 0);
    assert.equal(await b.evaluate('document.querySelector("#dataset-review").hidden || !document.querySelector("#dataset-comparison").hidden'), false);
    assert.equal(await b.evaluate('document.querySelector("#export-execute").hidden'), true);
    await b.click('#export-prepare');
    assert.equal(await b.evaluate('document.querySelector("#confirmation-dialog").open'), false);
    await b.waitFor('!document.querySelector("#export-execute").disabled');
    assert.equal(writes, 0); assert.equal(lists, 1); assert.equal(loads, 1);
    assert.match(await b.evaluate<string>('document.querySelector("#diff-title").textContent'), /Servidor atual → Código local a enviar/);
    assert.match(await b.evaluate<string>('document.querySelector("#diff-lines .diff-delete").textContent'), /old remote/);
    assert.match(await b.evaluate<string>('document.querySelector("#diff-lines .diff-insert").textContent'), /window.exportExecuted/);
    assert.equal(await b.evaluate('Boolean(window.exportExecuted || document.querySelector("#diff-lines script, #export-description img"))'), false);
    const publish = await b.confirmAction(() => b.click('#export-execute'), false); assert.match(publish.message, /Publicar dataset/); assert.ok(publish.message.includes(root)); assert.match(publish.message, /fixture-login/); assert.equal(writes, 0);
    for (const width of [320, 390, 1440]) { await b.viewport(width, 1000); assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true); }
    await b.screenshot('dataset-export-preview');
  });
  await t.test('modal is inert, keyboard accessible, defaults to cancel and rechecks expiration after confirmation', async () => {
    await b.click('#export-execute'); await b.waitFor('document.querySelector("#confirmation-dialog").open');
    assert.equal(await b.evaluate('document.activeElement.id'), 'confirmation-cancel');
    assert.equal(await b.evaluate('document.querySelector("#confirmation-dialog").matches(":modal")'), true);
    await b.evaluate('document.querySelector("#export-execute").dispatchEvent(new MouseEvent("click",{bubbles:true}))');
    assert.equal(await b.evaluate('document.querySelector("#confirmation-dialog").open'), true); assert.equal(writes, 0);
    assert.match(await b.evaluate<string>('document.querySelector("#confirmation-details").textContent'), /datasets\/dsOne.js.*fixture/);
    assert.equal(await b.evaluate('Boolean(document.querySelector("#confirmation-dialog script, #confirmation-dialog img"))'), false);
    await b.key('\uE007'); // Enter must cancel, never publish by default.
    await b.waitFor('!document.querySelector("#confirmation-dialog").open'); assert.equal(writes, 0);
    assert.equal(await b.evaluate('document.activeElement.id'), 'export-execute');
    await b.click('#export-execute'); await b.waitFor('document.querySelector("#confirmation-dialog").open');
    for (let i = 0; i < 5; i++) { await b.key('\uE004'); assert.equal(await b.evaluate('Boolean(document.activeElement.closest("#confirmation-dialog")) || document.activeElement === document.body'), true); }
    await b.key('\uE00C'); await b.waitFor('!document.querySelector("#confirmation-dialog").open'); assert.equal(writes, 0);
    await b.click('#export-execute'); await b.waitFor('document.querySelector("#confirmation-dialog").open');
    for (const width of [320, 390, 1440]) { await b.viewport(width, 900); assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth && document.querySelector("#confirmation-dialog").scrollWidth <= document.querySelector("#confirmation-dialog").clientWidth'), true); }
    await b.screenshot('dataset-export-confirmation');
    await b.evaluate('window.realNow=Date.now;Date.now=()=>window.realNow()+360000');
    await b.click('#confirmation-accept'); await b.waitFor('!document.querySelector("#confirmation-dialog").open && document.querySelector("#export-status").textContent.includes("expirou")');
    await b.evaluate('Date.now=window.realNow'); assert.equal(writes, 0); assert.equal(await b.evaluate('document.querySelector("#export-execute").hidden'), true);
    assert.deepEqual(b.nativePrompts(), []);
    await prepare();
  });
  await t.test('comparison flows into a freshly prepared outgoing diff, never reusing the read-only snapshot as permission', async () => {
    // U3 keeps one central task: leave the export review before opening comparison.
    await b.click('#export-close');
    await b.waitFor('document.querySelector("#dataset-export").hidden && !document.querySelector("#code").hidden');
    await b.click('#compare-dataset');
    await b.waitFor('!document.querySelector("#dataset-comparison").hidden && !document.querySelector("#catalog-query").disabled');
    await b.click('#catalog-query');
    await b.waitFor('!document.querySelector("#catalog-comparison").hidden && !document.querySelector("#catalog-query").disabled');
    assert.equal(await b.evaluate('document.querySelector("#dataset-export").hidden && !document.querySelector("#dataset-review").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#export-actions").hidden'), true);
    source = 'changed since comparison\n'; const before = [lists, loads];
    await b.click('#review-export'); await b.waitFor('!document.querySelector("#export-execute").hidden && !document.querySelector("#export-execute").disabled');
    assert.deepEqual([lists, loads], [before[0]! + 1, before[1]! + 1]); assert.equal(writes, 0);
    assert.match(await b.evaluate<string>('document.querySelector("#diff-lines .diff-delete").textContent'), /changed since comparison/);
    assert.equal(await b.evaluate('document.querySelector("#dataset-comparison").hidden && !document.querySelector("#export-actions").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#export-steps [aria-current=step]").dataset.step'), 'review');
    assert.deepEqual(b.nativePrompts(), []);
  });
  await t.test('one confirmed update blocks duplicate clicks/context changes and preserves global drafts', async () => {
    await b.click('#servers-tab'); await b.waitFor('!document.querySelector("#server-new").disabled'); await b.click('#server-new'); await b.fill('server-name', 'retained-draft'); await b.click('#project-tab');
    const pending = pause(); await b.confirmAction(() => b.click('#export-execute')); await pending.entered;
    assert.equal(await b.evaluate('document.querySelector("#export-execute").dataset.loading'), 'true');
    assert.equal(await b.evaluate('document.querySelector("#catalog-server").disabled && document.querySelector("#context-project").disabled && document.querySelector("#reload-file").disabled'), true);
    await b.evaluate('document.querySelector("#export-execute").dispatchEvent(new MouseEvent("click",{bubbles:true}))');
    await b.click('[data-file="datasets/dsTwo.js"]'); assert.equal(await b.evaluate('document.querySelector("#file-path").textContent'), 'datasets/dsOne.js');
    await b.click('#servers-tab'); assert.equal(await b.evaluate('document.querySelector("#server-fields").disabled'), true); assert.equal(await b.evaluate('document.querySelector("#server-name").value'), 'retained-draft'); await b.click('#project-tab');
    pending.release(); await done(); assert.equal(writes, 1); assert.equal(source, initial); assert.equal(description, '<img src=x onerror=evil> preserved');
    assert.equal(readFileSync(file, 'utf8'), initial); assert.equal(readdirSync(backupDirectory).length, 1);
    assert.deepEqual(readFileSync(configFile), config); assert.deepEqual(readFileSync(join(home, 'config/env')), env);
    assert.equal(await b.evaluate('document.querySelector("#export-execute").disabled'), true); await b.screenshot('dataset-export-verified');
  });
  await t.test('changed local code invalidates the prepared update without sending', async () => {
    writeFileSync(file, 'local version 2'); await prepare(); writeFileSync(file, 'local version 3');
    await b.confirmAction(() => b.click('#export-execute')); await b.waitFor('document.querySelector("#export-status").dataset.tone === "error" && document.querySelector("#dataset-export").getAttribute("aria-busy") === "false"');
    assert.match(await b.evaluate<string>('document.querySelector("#export-status").textContent'), /arquivo local mudou/); assert.equal(writes, 1); assert.equal(source, initial);
    await b.click('#export-close'); assert.equal(await b.evaluate('document.querySelector("#dataset-export").hidden'), true); assert.equal(await b.evaluate('document.querySelector("#code").hidden'), false);
  });
  await t.test('production prepares no remote request and offers terminal commands, never an execute button', async () => {
    await select('production'); await open(); const before = [lists, loads, writes]; await b.click('#export-prepare');
    await b.waitFor('!document.querySelector("#export-command").hidden && document.querySelector("#dataset-export").getAttribute("aria-busy") === "false"');
    assert.match(await b.evaluate<string>('document.querySelector("#export-command").textContent'), /--dry-run/); assert.equal(await b.evaluate('document.querySelector("#export-execute").disabled'), true); assert.deepEqual([lists, loads, writes], before);
    await select('fixture');
  });
  await t.test('lost response body recovers the receipt without repeating publication or remote verification', async () => {
    await prepare(); const before = [lists, loads, writes];
    await b.evaluate('window.exportFetch=window.fetch;window.exportPosts=0;window.exportStatusReads=0;window.fetch=async(...args)=>{const response=await window.exportFetch(...args);if(String(args[0]).includes("/api/exports/dataset/status"))window.exportStatusReads++;if(args[0]==="/api/exports/dataset/execute"){window.exportPosts++;return{ok:true,json:async()=>{throw new Error("fixture body interrupted")}}}return response}');
    await b.confirmAction(() => b.click('#export-execute')); await done();
    assert.equal(writes, before[2]! + 1); assert.equal(loads, before[1]! + 2); assert.equal(lists, before[0]! + 1);
    assert.equal(await b.evaluate('window.exportPosts'), 1); assert.equal(await b.evaluate('window.exportStatusReads'), 1);
    assert.equal(await b.evaluate('Boolean(sessionStorage.getItem("fluigctl-export-operation"))'), false);
    await b.evaluate('window.fetch=window.exportFetch');
  });
  await t.test('an ambiguous post-write result blocks new exports and survives page reload through status only', async () => {
    writeFileSync(file, 'local version 4'); await prepare(); failAfterWrite = true; await b.confirmAction(() => b.click('#export-execute'));
    await b.waitFor('document.querySelector("#export-status").textContent.includes("resultado") && document.querySelector("#export-status").dataset.tone === "error" && document.querySelector("#dataset-export").getAttribute("aria-busy") === "false"');
    assert.equal(await b.evaluate('document.querySelector("#export-prepare").disabled && document.querySelector("#export-execute").disabled'), true);
    const before = [lists, loads, writes];
    // The unrelated server draft has its own beforeunload guard: explicitly discard it.
    await b.click('#servers-tab'); await b.confirmAction(() => b.click('#server-cancel')); await b.click('#project-tab');
    await b.command('browsingContext.reload', { context: b.context, wait: 'complete' });
    await b.waitFor('!document.querySelector("#dataset-export").hidden && document.querySelector("#export-status").dataset.tone === "error"');
    assert.match(await b.evaluate<string>('document.querySelector("#export-status").textContent'), /incerto|confirmar o resultado/); assert.deepEqual([lists, loads, writes], before);
    assert.equal(await b.evaluate('document.querySelector("#export-prepare").disabled'), true);
    assert.equal(await b.evaluate('document.querySelector("#export-target").textContent.includes("datasets/dsOne.js")'), true);
    assert.ok(!String(await b.evaluate('document.body.textContent')).includes('synthetic-export-password'));
  });
});
