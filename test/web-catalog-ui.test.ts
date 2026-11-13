import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('project dataset comparison in Firefox: contextual action, no catalog tab or transfers', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 120_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'project-compare-')), root = join(home, 'project');
  const configFile = join(home, 'config/servers.json'), env = join(home, 'config/env');
  mkdirSync(join(root, 'datasets/nested'), { recursive: true }); mkdirSync(join(home, 'config'));
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`, secret = 'synthetic-comparison-password';
  const safeCode = 'const text = "<script>window.catalogExecuted = true</script>";';
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { fixture: { host: 'example.invalid', port: 443, ssl: true, username: 'fixture-login', companyId: 1, userCode: 'fake', passwordEnv, prod: true } } }), { mode: 0o600 });
  writeFileSync(env, `export ${passwordEnv}='${secret}'\n`, { mode: 0o600 });
  writeFileSync(join(root, 'datasets/dsEqual.js'), safeCode + '\r\n');
  writeFileSync(join(root, 'datasets/nested/dsDifferent.js'), 'const localOnly = true;');
  writeFileSync(join(root, 'datasets/dsMissing.js'), 'const missingRemotely = true;');
  writeFileSync(join(root, 'note.txt'), 'ordinary text');
  let lists = 0, probes = 0, listMode = 'normal', remoteCode = safeCode;
  const loaded: string[] = [];
  let gate: { promise: Promise<void>; release(): void; started(): void; entered: Promise<void> } | undefined;
  const pause = () => {
    let release!: () => void, started!: () => void;
    gate = { promise: new Promise<void>((resolve) => { release = resolve; }), entered: new Promise<void>((resolve) => { started = resolve; }), release: () => release(), started: () => started() };
    return gate;
  };
  const app = await startWebApp(root, { servers: { configFile, probe: async (_server, password) => { assert.equal(password, secret); probes++; return { pingOk: true, companyId: 1, userCode: 'fake', divergencias: [] }; } }, catalog: { datasets: {
    async list(_server, password) { assert.equal(password, secret); lists++; if (listMode === 'error') throw new Error(secret); return listMode === 'empty' ? [] : ['dsEqual', 'dsDifferent', 'remoteOnly']; },
    async load(_server, password, id) { assert.equal(password, secret); loaded.push(id); if (gate) { const current = gate; gate = undefined; current.started(); await current.promise; } return { tipo: 'CUSTOM', impl: remoteCode, description: '<img src=x onerror=evil>' }; },
  } } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | undefined;
  t.after(async () => { gate?.release(); await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await webBrowser(t, home, app.url);
  const b = browser;
  const file = async (path: string) => {
    await b.click(`[data-file="${path}"]`);
    await b.waitFor(`document.querySelector('#file-path').textContent === ${JSON.stringify(path)} && !document.querySelector('#reload-file').disabled`);
  };
  const openComparison = async () => {
    // U3 central tasks hide the file header while comparison is already active.
    // Re-entering comparison is explicit; metadata changes may deselect the server.
    if (await b.evaluate<string>('document.querySelector("#work-task").dataset.task') === 'comparison') {
      await b.click('#comparison-close');
      await b.waitFor('document.querySelector("#work-task").dataset.task === "file"');
    }
    await b.click('#compare-dataset');
    await b.waitFor('!document.querySelector("#dataset-comparison").hidden && document.querySelector("#catalog-server option[value=fixture]") && !document.querySelector("#catalog-server").disabled');
    await b.evaluate('(()=>{const field=document.querySelector("#catalog-server");if(field.value!=="fixture"){field.value="fixture";field.dispatchEvent(new Event("change",{bubbles:true}))}})()');
    await b.waitFor('!document.querySelector("#catalog-query").disabled');
  };
  const compare = () => b.click('#catalog-query');
  const compared = () => b.waitFor('!document.querySelector("#catalog-comparison").hidden && document.querySelector("#catalog-status").dataset.tone === "success" && !document.querySelector("#catalog-query").disabled');
  const failed = () => b.waitFor('document.querySelector("#catalog-status").dataset.tone === "error" && document.querySelector("#catalog-source").getAttribute("aria-busy") === "false"');

  await t.test('Project/RM/Servers areas; dataset comparison stays contextual in Project', async () => {
    await b.waitFor('document.querySelector("#files button")');
    assert.equal(await b.evaluate('document.querySelectorAll(".workspace-nav [role=tab]").length'), 13);
    assert.equal(await b.evaluate('Boolean(document.querySelector("#catalog-tab, #catalog-panel, #catalog-items"))'), false);
    await b.evaluate('document.querySelector("#project-tab").focus()'); await b.key('\uE010');
    assert.equal(await b.evaluate('document.activeElement.id'), 'servers-tab');
    await b.click('#project-tab'); await file('note.txt');
    assert.equal(await b.evaluate('document.querySelector("#compare-dataset").hidden'), true);
    await b.evaluate('[...document.querySelectorAll("#files button")].find(button=>button.textContent.includes("datasets")).click()');
    await b.waitFor(`document.querySelector('[data-file="datasets/dsEqual.js"]')`);
    await file('datasets/dsEqual.js');
    assert.equal(await b.evaluate('document.querySelector("#compare-dataset").hidden'), false);
    assert.equal(lists, 0); assert.deepEqual(loaded, []);
    await b.evaluate('window.metadataFetch=window.fetch;window.fetch=async (...args)=>{if(args[0]==="/api/context")await new Promise(resolve=>{window.releaseMetadata=resolve});return window.metadataFetch(...args)}');
    await b.click('#compare-dataset');
    await b.waitFor('typeof window.releaseMetadata === "function" && document.querySelector("#catalog-source").getAttribute("aria-busy") === "true"');
    assert.equal(await b.evaluate('document.querySelector("#compare-dataset").dataset.loading'), 'true');
    assert.equal(await b.evaluate('document.querySelector("#catalog-query").textContent'), 'Carregando contexto…');
    assert.equal(lists, 0);
    await b.evaluate('window.releaseMetadata();window.fetch=window.metadataFetch');
    await b.waitFor('document.querySelector("#catalog-server option[value=fixture]") && !document.querySelector("#catalog-server").disabled');
    await b.evaluate('(()=>{const field=document.querySelector("#catalog-server");field.value="fixture";field.dispatchEvent(new Event("change"))})()');
    await b.waitFor('!document.querySelector("#catalog-query").disabled');
    assert.equal(await b.evaluate('Boolean(document.querySelector("#catalog-servers-refresh"))'), false);
    assert.equal(lists, 0);
    assert.match(await b.evaluate<string>('document.querySelector("#review-destination").textContent'), /fixture.*PRODUÇÃO/);
    assert.equal(await b.evaluate('document.querySelector("#confirmation-dialog").open'), false);
    assert.equal(lists, 0);
    await compare(); await compared();
    assert.equal(lists, 1); assert.deepEqual(loaded, ['dsEqual']);
    assert.equal(await b.evaluate('document.querySelector("#catalog-result").textContent'), 'Há diferenças no código');
    assert.equal(await b.evaluate('document.querySelector("#catalog-normalization").hidden'), false);
    assert.equal(await b.evaluate('Boolean(window.catalogExecuted || document.querySelector("#catalog-remote script") || document.querySelector("#catalog-description img"))'), false);
    assert.equal(await b.evaluate('document.querySelector("#catalog-remote").textContent'), safeCode);
    assert.equal(await b.evaluate('document.querySelector("#code-diff").hidden'), false);
    assert.equal(await b.evaluate('document.querySelectorAll("#diff-lines .diff-delete").length'), 1);
    assert.equal(await b.evaluate('document.querySelectorAll("#diff-lines .diff-insert").length'), 1);
    assert.match(await b.evaluate<string>('document.querySelector("#diff-lines").textContent'), /CRLF/);
    assert.equal(await b.evaluate('Boolean(document.querySelector("#diff-lines script, #diff-lines img"))'), false);
  });
  await t.test('comparison belongs to the selected file; closing restores the source view', async () => {
    await b.click('#comparison-close');
    assert.equal(await b.evaluate('document.querySelector("#dataset-comparison").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#code").hidden'), false);
    assert.equal(await b.evaluate('document.activeElement.id'), 'compare-dataset');
    await b.evaluate('[...document.querySelectorAll("#files button")].find(button=>button.textContent.includes("nested")).click()');
    await b.waitFor(`document.querySelector('[data-file="datasets/nested/dsDifferent.js"]')`);
    await file('datasets/nested/dsDifferent.js'); await openComparison(); await compare(); await compared();
    assert.equal(await b.evaluate('document.querySelector("#catalog-result").textContent'), 'Há diferenças no código');
    assert.equal(await b.evaluate('document.querySelector("#catalog-path").textContent'), 'Arquivo do projeto: datasets/nested/dsDifferent.js');
    await b.screenshot('project-dataset-comparison');
    for (const width of [390, 320]) { await b.viewport(width, 844); assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true); }
    await b.screenshot('project-dataset-comparison-320'); await b.viewport(1440, 1000);
  });
  await t.test('a late response cannot replace the newly selected file; server drafts survive navigation', async () => {
    const pending = pause(); await compare(); await pending.entered;
    assert.equal(await b.evaluate('document.querySelector("#catalog-query").disabled'), true);
    assert.equal(await b.evaluate('document.querySelector("#catalog-query").textContent'), 'Comparando…');
    assert.equal(await b.evaluate('document.querySelector("#catalog-query").dataset.loading'), 'true');
    assert.equal(await b.evaluate('getComputedStyle(document.querySelector("#catalog-query"),"::before").animationName'), 'spin');
    await b.click('#comparison-close');
    assert.equal(await b.evaluate('document.activeElement.id'), 'reload-file');
    assert.equal(await b.evaluate('document.querySelector("#dataset-comparison").hidden'), true);
    await b.click('#servers-tab');
    await b.waitFor('!document.querySelector("#server-new").disabled');
    await b.click('#server-new'); await b.fill('server-name', 'unwritten-draft');
    await b.click('#project-tab'); await file('datasets/dsEqual.js');
    pending.release();
    await b.waitFor('!document.querySelector("#compare-dataset").disabled');
    assert.equal(await b.evaluate('document.querySelector("#dataset-comparison").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#catalog-remote").textContent'), '');
    assert.equal(await b.evaluate('document.querySelector("#content").textContent'), safeCode + '\r\n');
    await b.click('#servers-tab'); assert.equal(await b.evaluate('document.querySelector("#server-name").value'), 'unwritten-draft'); await b.click('#project-tab');
  });
  await t.test('moved files and changed configuration reject old previews; recovery never retries remote reads', async () => {
    await file('datasets/nested/dsDifferent.js'); await openComparison();
    const moved = pause(); await compare(); await moved.entered;
    renameSync(join(root, 'datasets/nested/dsDifferent.js'), join(root, 'datasets/dsDifferent.js')); moved.release(); await failed();
    assert.match(await b.evaluate<string>('document.querySelector("#catalog-status").textContent'), /mudou de destino/);
    assert.equal(await b.evaluate('document.querySelector("#catalog-comparison").hidden'), true);
    renameSync(join(root, 'datasets/dsDifferent.js'), join(root, 'datasets/nested/dsDifferent.js'));
    const changed = pause(); await compare(); await changed.entered;
    writeFileSync(env, readFileSync(env, 'utf8') + '# external fixture change\n'); changed.release(); await failed();
    const reads = [lists, loaded.length];
    await openComparison();
    assert.deepEqual([lists, loaded.length], reads);
    await compare(); await compared();
  });
  await t.test('unavailable remote datasets and connection errors do not offer import or fallback paths', async () => {
    await file('datasets/dsMissing.js'); await openComparison();
    const sources = loaded.length;
    await compare(); await failed();
    assert.match(await b.evaluate<string>('document.querySelector("#catalog-status").textContent'), /dsMissing não está disponível/);
    assert.equal(loaded.length, sources);
    listMode = 'error'; await compare(); await failed();
    const message = await b.evaluate<string>('document.querySelector("#catalog-status").textContent');
    assert.match(message, /Falha ao consultar/); assert.ok(!message.includes(secret));
    listMode = 'normal';
    // U3 adds explicit comparison-origin transfer actions only after a successful
    // differing result. A failed query still exposes neither preparation action.
    assert.equal(await b.evaluate('document.querySelector("#comparison-actions").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#review-export").hidden'), true);
  });
  await t.test('diff pages and next-change navigation keep DOM bounded; oversized line counts show complete fallback texts', async () => {
    const local = Array.from({ length: 450 }, (_, i) => `line${i}\n`).join('');
    writeFileSync(join(root, 'datasets/dsEqual.js'), local);
    remoteCode = local.replace('line250\n', 'changed250\n');
    try {
      await file('datasets/dsEqual.js'); await openComparison(); await compare(); await compared();
      assert.ok((await b.evaluate<number>('document.querySelectorAll("#diff-lines .diff-line").length')) <= 200);
      await b.click('#diff-next');
      assert.match(await b.evaluate<string>('document.querySelector("#diff-page").textContent'), /Página 2/);
      assert.match(await b.evaluate<string>('document.querySelector("#diff-lines .diff-insert").textContent'), /changed250/);
      await b.click('#diff-previous'); await b.click('#diff-change');
      assert.match(await b.evaluate<string>('document.querySelector("#diff-page").textContent'), /Página 2/);
      await b.screenshot('project-diff-lines');
      writeFileSync(join(root, 'datasets/dsEqual.js'), '\n'.repeat(20001)); remoteCode = '';
      await compare(); await compared();
      assert.equal(await b.evaluate('document.querySelector("#diff-texts").hidden'), false);
      assert.match(await b.evaluate<string>('document.querySelector("#diff-warning").textContent'), /20.000/);
      assert.equal(await b.evaluate('document.querySelector("#catalog-local").textContent.length'), 20001);
    } finally { writeFileSync(join(root, 'datasets/dsEqual.js'), safeCode + '\r\n'); remoteCode = safeCode; }
  });
  await t.test('side-by-side diff wraps long lines inside each column instead of painting over the other side', async () => {
    const longLine = `var x = "${'abcdefghij'.repeat(40)}";\n`;
    writeFileSync(join(root, 'datasets/dsEqual.js'), longLine + 'a\n');
    remoteCode = longLine + 'b\n';
    try {
      await file('datasets/dsEqual.js'); await openComparison(); await compare(); await compared();
      const geometry = JSON.parse(await b.evaluate<string>(`JSON.stringify((()=>{const l=document.querySelector('#diff-lines .diff-side-cell[data-side="local"] .diff-text'),r=document.querySelector('#diff-lines .diff-side-cell[data-side="fluig"]');const cell=l.closest('.diff-side-cell').getBoundingClientRect();return {localRight:cell.right,remoteLeft:r.getBoundingClientRect().left,textRight:l.getBoundingClientRect().right,overflow:l.scrollWidth>l.clientWidth+1}})())`)) as { localRight: number; remoteLeft: number; textRight: number; overflow: boolean };
      assert.ok(geometry.textRight <= geometry.remoteLeft + 1, `texto local invade a coluna remota: ${JSON.stringify(geometry)}`);
      assert.equal(geometry.overflow, false, 'linha longa não pode ficar cortada');
    } finally { writeFileSync(join(root, 'datasets/dsEqual.js'), safeCode + '\r\n'); remoteCode = safeCode; }
  });
  await t.test('file and explorer loading indicators persist until their delayed reads complete', async () => {
    // U3 requires an explicit back from the comparison task before file controls
    // are visible again; this is navigation, not a change to loading semantics.
    if (await b.evaluate<string>('document.querySelector("#work-task").dataset.task') !== 'file') {
      await b.click('#comparison-close');
      await b.waitFor('document.querySelector("#work-task").dataset.task === "file"');
    }
    for (const [button, prefix] of [['reload-file', '/api/file?'], ['refresh', '/api/tree?']]) {
      await b.evaluate(`window.loadingFetch=window.fetch;window.loadingOnce=true;window.releaseLoading=null;window.fetch=async (...args)=>{if(window.loadingOnce&&String(args[0]).startsWith(${JSON.stringify(prefix)})){window.loadingOnce=false;await new Promise(resolve=>{window.releaseLoading=resolve})}return window.loadingFetch(...args)}`);
      await b.click('#' + button);
      await b.waitFor(`typeof window.releaseLoading === 'function' && document.querySelector('#${button}').dataset.loading === 'true'`);
      assert.equal(await b.evaluate(`document.querySelector('#${button}').disabled`), true);
      await b.evaluate('window.releaseLoading();window.fetch=window.loadingFetch');
      await b.waitFor(`document.querySelector('#${button}').dataset.loading === 'false' && !document.querySelector('#${button}').disabled`);
    }
  });
  await t.test('uncertain server saves revoke project comparisons without repeating any remote operation', async () => {
    await file('datasets/dsEqual.js'); await openComparison(); await compare(); await compared();
    const reads = [lists, loaded.length];
    await b.click('#servers-tab'); await b.confirmAction(() => b.click('#servers-refresh'));
    await b.waitFor('document.querySelector("#servers-status").textContent.includes("Cadastro carregado") && !document.querySelector("#servers-refresh").disabled');
    await b.click('[data-server="fixture"]'); await b.fill('server-username', 'changed-fixture-login');
    await b.evaluate('window.originalComparisonFetch=window.fetch;window.fetch=async (...args)=>{const result=await window.originalComparisonFetch(...args);if(String(args[0]).endsWith("/api/servers/save"))throw new TypeError("synthetic lost acknowledgement");return result}');
    try {
      await b.confirmAction(() => b.click('#server-save')); await b.waitFor('document.querySelector("#servers-status").textContent.includes("incerto")');
      await b.click('#project-tab');
      assert.equal(await b.evaluate('document.querySelector("#dataset-comparison").hidden'), true);
      assert.equal(await b.evaluate('document.querySelector("#catalog-remote").textContent'), '');
      assert.deepEqual([lists, loaded.length], reads); assert.equal(probes, 1);
    } finally { await b.evaluate('window.fetch=window.originalComparisonFetch'); }
    assert.equal(readFileSync(join(root, 'datasets/nested/dsDifferent.js'), 'utf8'), 'const localOnly = true;');
    assert.equal(readFileSync(join(root, 'datasets/dsMissing.js'), 'utf8'), 'const missingRemotely = true;');
  });
});
