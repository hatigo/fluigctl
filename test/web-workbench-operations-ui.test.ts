import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sentencasDoXml, type Sentenca } from '../src/rm/sentenca.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

const sql = (code = '00.ONE', select = 'SELECT 1 AS VALOR') => `-- codigo: ${code}\n-- titulo: Fixture ${code}\n-- campo: VALOR System.Int32\n\n${select}\n`;

test('U5 common Operations surface: retained receipts, truthful states, presentation-only navigation and exact return', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 300_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'workbench-operations-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(join(root, 'datasets'), { recursive: true });
  mkdirSync(join(root, 'sentencas'), { recursive: true });
  mkdirSync(join(root, 'workflow/diagrams'), { recursive: true });
  mkdirSync(config);
  copyFileSync(new URL('./fixtures/diagrams/processoTeste.process', import.meta.url), join(root, 'workflow/diagrams/flow.process'));
  writeFileSync(join(root, 'datasets/dsExport.js'), 'local export v1\n');
  writeFileSync(join(root, 'datasets/dsOther.js'), 'other local\n');
  writeFileSync(join(root, 'sentencas/00.ONE.sql'), sql());
  writeFileSync(join(root, 'sentencas/00.TWO.sql'), sql('00.TWO', 'SELECT 2 AS VALOR'));

  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  const fluig = { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic-user', companyId: 1, userCode: 'fixture', passwordEnv };
  const rmBase = { url: 'https://alpha.invalid/wsDataServer', username: 'fake-user', passwordEnv };
  writeFileSync(join(config, 'servers.json'), JSON.stringify({ version: 1, servers: { fluig } }), { mode: 0o600 });
  writeFileSync(join(config, 'rm.json'), JSON.stringify({ version: 1, rms: {
    alpha: rmBase,
    beta: { ...rmBase, passwordEnv: passwordEnv + '_BETA', url: 'https://beta.invalid/wsDataServer' },
  } }), { mode: 0o600 });
  writeFileSync(join(config, 'env'), [passwordEnv, passwordEnv + '_BETA'].map((name) => `export ${name}='synthetic-password'\n`).join(''), { mode: 0o600 });

  let importRemote = 'remote import v1\n';
  let exportSource = 'remote export v1\n';
  let importLists = 0, importLoads = 0;
  let exportLists = 0, exportLoads = 0, exportWrites = 0;
  let rmLists = 0, rmReads = 0, rmWrites = 0;
  const stored = new Map<string, { sentenca: Sentenca; xml: string }>();
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json') },
    history: { directory: join(home, 'history') },
    imports: { backupDirectory: join(home, 'import-backups'), datasets: {
      list: async () => { importLists++; return ['dsImport']; },
      load: async () => { importLoads++; return { tipo: 'CUSTOM', impl: importRemote, description: 'synthetic' }; },
    } },
    exports: { backupDirectory: join(home, 'export-backups'), datasets: {
      list: async () => { exportLists++; return ['dsExport']; },
      load: async () => { exportLoads++; return { tipo: 'CUSTOM', impl: exportSource, description: 'synthetic' }; },
      connect: async () => ({ update: async (_id: string, _description: string, code: string) => { exportWrites++; exportSource = code; } }),
    } },
    rm: {
      servers: { directory: config },
      sentences: { backupDirectory: join(home, 'rm-backups'), client: (rm: { url: string }) => ({
        listar: async () => {
          rmLists++;
          return [...stored.entries()].filter(([key]) => key.startsWith(rm.url + '|')).map(([, { sentenca: value }]) => ({ codigo: value.codigo, coligada: value.coligada, aplicacao: value.aplicacao, titulo: value.titulo }));
        },
        ler: async (_col: number, _app: string, code: string) => { rmReads++; return stored.get(rm.url + '|' + code); },
        executar: async () => ({ colunas: [], linhas: [], tempoMs: 0 }),
        gravar: async (_col: number, _app: string, xml: string) => {
          rmWrites++;
          const value = sentencasDoXml(xml)[0]!;
          stored.set(rm.url + '|' + value.codigo, { sentenca: value, xml });
          return `0;T;${value.codigo}`;
        },
      }) },
    },
  });

  // Transparent loopback proxy: same app origin checks, but lets the test fail a
  // status request after an explicit reload without touching app internals.
  const target = new URL(app.url);
  let proxyStatusRequests = 0, proxyImportPosts = 0, failStatusOnce = false;
  const proxy = createServer((incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', target.origin);
    if (url.pathname === '/api/imports/dataset/status') {
      proxyStatusRequests++;
      if (failStatusOnce) {
        failStatusOnce = false;
        outgoing.writeHead(503, { 'content-type': 'application/json' });
        outgoing.end(JSON.stringify({ error: 'synthetic status outage' }));
        return;
      }
    }
    if (incoming.method === 'POST' && url.pathname === '/api/imports/dataset/execute') proxyImportPosts++;
    const headers = { ...incoming.headers, host: target.host };
    if (headers.origin) headers.origin = target.origin;
    const upstream = request({ hostname: target.hostname, port: target.port, path: incoming.url, method: incoming.method, headers }, (response) => {
      outgoing.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(outgoing);
    });
    upstream.on('error', () => {
      if (!outgoing.headersSent) outgoing.writeHead(502, { 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({ error: 'synthetic proxy failure' }));
    });
    incoming.pipe(upstream);
  });
  await new Promise<void>((resolve, reject) => {
    proxy.once('error', reject);
    proxy.listen(0, '127.0.0.1', () => { proxy.removeListener('error', reject); resolve(); });
  });
  const address = proxy.address();
  if (!address || typeof address === 'string') throw new Error('proxy did not listen');
  const proxyUrl = `http://127.0.0.1:${address.port}/#${target.hash.slice(1)}`;

  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => {
    await browser?.close();
    await new Promise<void>((resolve) => { proxy.close(() => resolve()); proxy.closeAllConnections(); });
    await app.close();
    rmSync(home, { recursive: true, force: true });
  });
  browser = await (process.env['FLUIGCTL_WEB_OPERATIONS_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, proxyUrl);
  const b = browser;

  const selectServer = async (value: string) => {
    await b.evaluate(`(()=>{const field=document.querySelector('#catalog-server');field.value=${JSON.stringify(value)};field.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await b.waitFor(`!document.querySelector('#catalog-server').disabled && document.querySelector('#catalog-server').value === ${JSON.stringify(value)} && document.querySelector('#workspace-context').getAttribute('aria-busy') === 'false'`);
  };
  const selectRm = async (name: string) => {
    await b.evaluate(`(()=>{const field=document.querySelector('#rmf-server');field.value=${JSON.stringify(name)};field.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await b.waitFor(`!document.querySelector('#rmf-server').disabled && document.querySelector('#rmf-server').value === ${JSON.stringify(name)}`);
  };
  const openOperations = async () => {
    if (await b.evaluate('document.querySelector("#operations-panel").hidden')) await b.click('#operations-open');
    await b.waitFor('!document.querySelector("#operations-panel").hidden');
  };
  const closeOperations = async () => {
    if (!(await b.evaluate('document.querySelector("#operations-panel").hidden'))) await b.click('#operations-close');
    await b.waitFor('document.querySelector("#operations-panel").hidden');
  };
  const rowText = (domain: string) => b.evaluate<string>(`document.querySelector('#${domain}-receipt-open')?.closest('.operations-item')?.textContent || ''`);
  const expandFolder = async (label: string, parentSelector: string, ariaLabel: string) => {
    await b.waitFor(`[...document.querySelectorAll(${JSON.stringify(parentSelector)} + ' > li > button')].some((button)=>button.textContent.trim()===${JSON.stringify(label)})`);
    const already = await b.evaluate<boolean>(`[...document.querySelectorAll(${JSON.stringify(parentSelector)} + ' > li > button')].find((button)=>button.textContent.trim()===${JSON.stringify(label)})?.getAttribute('aria-expanded') === 'true'`);
    if (!already) await b.evaluate(`[...document.querySelectorAll(${JSON.stringify(parentSelector)} + ' > li > button')].find((button)=>button.textContent.trim()===${JSON.stringify(label)})?.click()`);
    await b.waitFor(`!document.querySelector(${JSON.stringify(parentSelector + ' [aria-label="' + ariaLabel + '"]')})?.hidden`);
  };
  const openProjectFile = async (path: string) => {
    const parts = path.split('/');
    if (parts[0] === 'datasets') await expandFolder('datasets', '#files', 'datasets');
    if (parts[0] === 'workflow') {
      await expandFolder('workflow', '#files', 'workflow');
      await expandFolder('diagrams', '#files [aria-label="workflow"]', 'workflow/diagrams');
    }
    await b.waitFor(`document.querySelector(${JSON.stringify('[data-file="' + path + '"]')})`);
    await b.click(`[data-file="${path}"]`);
    // Leaving a diagram can legitimately ask to discard pending fields. The
    // fixture diagram has none; accept only the navigation prompt if it appears.
    await b.waitFor(`document.querySelector("#file-path").textContent === ${JSON.stringify(path)} || document.querySelector("#confirmation-dialog").open`);
    if (await b.evaluate('document.querySelector("#confirmation-dialog").open')) {
      await b.click('#confirmation-accept');
      await b.waitFor(`document.querySelector("#file-path").textContent === ${JSON.stringify(path)}`);
    }
  };
  const clickable = async (selector: string) => {
    const result = JSON.parse(await b.evaluate<string>(`(async()=>{
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return JSON.stringify({ ok: false, reason: 'missing' });
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rect = el.getBoundingClientRect();
      const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2);
      const hit = document.elementFromPoint(x, y);
      return JSON.stringify({ ok: rect.width >= 8 && rect.height >= 8 && rect.top >= 0 && rect.bottom <= innerHeight && !!hit && (hit === el || el.contains(hit)), rect: { top: Math.round(rect.top), bottom: Math.round(rect.bottom), width: Math.round(rect.width), height: Math.round(rect.height) }, hit: hit ? (hit.id || hit.className || hit.tagName) : null });
    })()`, true)) as { ok: boolean; rect: { top: number; bottom: number; width: number; height: number }; hit: string | null; reason?: string };
    assert.equal(result.ok, true, `${selector} must be physically clickable: ${JSON.stringify(result)}`);
  };

  await b.waitFor('document.querySelector("#files button") && !document.querySelector("#context-project").disabled');

  await t.test('empty Operations is meaningful, opens without network and closes with focus/aria restored', async () => {
    await b.evaluate('window.u5Calls=0;window.u5BaseFetch=window.fetch;window.fetch=(...args)=>{window.u5Calls++;return window.u5BaseFetch(...args)}');
    try {
      assert.equal(await b.evaluate('document.querySelector("#operations-open").getAttribute("aria-controls")'), 'operations-panel');
      assert.equal(await b.evaluate('document.querySelector("#operations-open").getAttribute("aria-expanded")'), 'false');
      await b.click('#operations-open');
      await b.waitFor('!document.querySelector("#operations-panel").hidden');
      assert.equal(await b.evaluate('document.querySelector("#operations-open").getAttribute("aria-expanded")'), 'true');
      assert.equal(await b.evaluate('document.activeElement.id'), 'operations-heading');
      assert.equal(await b.evaluate('document.querySelector("#operations-count").textContent'), '0');
      assert.match(await b.evaluate<string>('document.querySelector("#operations-empty").textContent'), /Nenhum recibo retido/);
      assert.match(await b.evaluate<string>('document.querySelector("#operations-summary").textContent'), /Nenhum recibo retido/);
      assert.equal(await b.evaluate('window.u5Calls'), 0, 'opening Operations must not request anything');
      await b.key('\uE00C');
      await b.waitFor('document.querySelector("#operations-panel").hidden');
      assert.equal(await b.evaluate('document.querySelector("#operations-open").getAttribute("aria-expanded")'), 'false');
      assert.equal(await b.evaluate('document.activeElement.id'), 'operations-open');
      assert.deepEqual(b.nativePrompts(), []);
    } finally { await b.evaluate('window.fetch=window.u5BaseFetch'); }
  });

  await t.test('an import receipt keeps its original target and closing it restores the native diagram and prior area without reads', async () => {
    await openProjectFile('workflow/diagrams/flow.process');
    await b.waitFor('!document.querySelector("#diagram-viewer").hidden && document.querySelector("#diagram-frame").src');
    await b.evaluate('window.u5DiagramFrame=document.querySelector("#diagram-frame");window.u5DiagramFrame.dataset.u5="kept"');
    const src = await b.evaluate<string>('document.querySelector("#diagram-frame").src');
    await selectServer('fluig');
    await b.click('#import-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && !document.querySelector("#dataset-import").hidden');
    await b.click('#import-list');
    await b.waitFor('document.querySelector(\'#import-results [data-id="dsImport"]\') && !document.querySelector("#import-list").disabled');
    await b.click('#import-results [data-id="dsImport"]');
    await b.waitFor('!document.querySelector("#import-review").hidden && !document.querySelector("#import-execute").disabled');
    await b.confirmAction(() => b.click('#import-execute'));
    await b.waitFor('document.querySelector("#import-receipt").dataset.state === "verified" && document.querySelector("#dataset-import").getAttribute("aria-busy") === "false"');
    const afterImport = [importLists, importLoads, proxyImportPosts];
    await b.click('#import-close');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "file" && !document.querySelector("#diagram-viewer").hidden');
    await b.click('#servers-tab');
    await b.waitFor('!document.querySelector("#servers-panel").hidden');

    await openOperations();
    assert.equal(await b.evaluate('document.querySelector("#operations-count").textContent'), '1');
    assert.match(await b.evaluate<string>('document.querySelector("#operations-indicator").textContent'), /Sem pendências/);
    const row = await rowText('import');
    assert.match(row, /Importação de dataset/);
    assert.match(row, /dsImport/);
    assert.match(row, /Fluig \/ fluig/);
    assert.match(row, /→/);
    assert.match(row, /Conferido/);
    assert.match(row, /Operação [a-f0-9]{32}/);
    assert.equal(row.includes('remote import v1'), false, 'the common summary must not render source code');
    await b.click('#import-receipt-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && document.querySelector("#import-receipt").dataset.state === "verified"');
    assert.match(await b.evaluate<string>('document.querySelector("#import-receipt-target").textContent'), /dsImport\.js/);
    assert.equal(await b.evaluate('document.activeElement.id'), 'import-receipt-heading');
    assert.deepEqual([importLists, importLoads, proxyImportPosts], afterImport, 'viewing the receipt must not replay or reread');

    await b.click('#import-close');
    await b.waitFor('!document.querySelector("#servers-panel").hidden && document.querySelector("#work-task").dataset.task === "file"');
    assert.equal(await b.evaluate('document.activeElement.id'), 'operations-open');
    assert.equal(await b.evaluate('document.querySelector("#diagram-frame") === window.u5DiagramFrame'), true);
    assert.equal(await b.evaluate('document.querySelector("#diagram-frame").dataset.u5'), 'kept');
    assert.equal(await b.evaluate('document.querySelector("#diagram-frame").src'), src);
    assert.deepEqual([importLists, importLoads, proxyImportPosts], afterImport, 'returning must not reopen, re-prepare or read');
    await b.click('#project-tab');
    await b.waitFor('!document.querySelector("#project-panel").hidden && !document.querySelector("#diagram-viewer").hidden');
  });

  await t.test('export and RM receipts coexist independently and keep original targets after connection changes', async () => {
    await openProjectFile('datasets/dsExport.js');
    await b.waitFor('document.querySelector("#file-path").textContent === "datasets/dsExport.js" && !document.querySelector("#export-dataset").hidden && !document.querySelector("#reload-file").disabled');
    await selectServer('fluig');
    await b.click('#export-dataset');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "export" && !document.querySelector("#dataset-export").hidden && !document.querySelector("#export-prepare").disabled');
    await b.click('#export-prepare');
    await b.waitFor('!document.querySelector("#export-execute").hidden && !document.querySelector("#export-execute").disabled');
    await b.confirmAction(() => b.click('#export-execute'));
    await b.waitFor('document.querySelector("#export-status").dataset.tone === "success" && document.querySelector("#dataset-export").getAttribute("aria-busy") === "false"');
    const afterExport = [exportLists, exportLoads, exportWrites];
    // Changing the selected Fluig connection revokes previews, not the receipt.
    await selectServer('');
    await openOperations();
    const exportRow = await rowText('export');
    assert.match(exportRow, /Exportação de dataset/);
    assert.match(exportRow, /dsExport/);
    assert.match(exportRow, /Fluig \/ fluig · https:\/\/example\.invalid/);
    assert.match(exportRow, /Conferido/);
    await closeOperations();
    assert.deepEqual([exportLists, exportLoads, exportWrites], afterExport);

    await b.click('#rm-tab');
    await b.waitFor("!document.querySelector('#rmf-server').disabled && document.querySelector(\"#rmf-locals [data-code='00.ONE']\")");
    await selectRm('alpha');
    await b.click('#rmf-locals [data-code="00.ONE"]');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=detail]") && !document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
    await b.click('#rmf-prepare');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=review]") && !document.querySelector("#rmf-execute").hidden && !document.querySelector("#rmf-execute").disabled');
    await b.confirmAction(() => b.click('#rmf-execute'));
    await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "verified" && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
    const afterRm = [rmLists, rmReads, rmWrites];
    await selectRm('beta');
    await b.waitFor('document.querySelector("#summary-rm-name").textContent === "beta"');

    await openOperations();
    assert.equal(await b.evaluate('document.querySelector("#operations-count").textContent'), '3');
    const importRow = await rowText('import');
    const rmRow = await rowText('rm');
    assert.match(importRow, /dsImport/);
    assert.match(rmRow, /RM · sentença SQL/);
    assert.match(rmRow, /00\.ONE/);
    assert.match(rmRow, /RM \/ alpha · https:\/\/alpha\.invalid/);
    assert.match(rmRow, /Conferido/);
    assert.match(await rowText('export'), /Fluig \/ fluig · https:\/\/example\.invalid/, 'the export target must remain the original connection');
    assert.equal(await b.evaluate('document.querySelector("#operations-panel").textContent.includes("remote import v1")'), false);
    await b.click('#rm-receipt-open');
    await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "verified" && !document.querySelector("#rm-panel").hidden');
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /alpha.*alpha\.invalid/);
    assert.deepEqual([rmLists, rmReads, rmWrites], afterRm, 'viewing the retained RM receipt must not list, read or write');
    await b.click('#rmf-receipt-back');
    await b.waitFor('document.querySelector("#operations-panel").hidden && !document.querySelector("#rm-panel").hidden');
    assert.equal(await b.evaluate('document.activeElement.id'), 'operations-open');
    assert.deepEqual([rmLists, rmReads, rmWrites], afterRm);
  });

  await t.test('switching receipt domains restores the single original review without reads, prepares or writes', async () => {
    exportSource = 'remote export v2\n';
    await b.click('#project-tab');
    await openProjectFile('datasets/dsExport.js');
    await b.waitFor('document.querySelector("#file-path").textContent === "datasets/dsExport.js" && !document.querySelector("#export-dataset").hidden && !document.querySelector("#reload-file").disabled');
    await selectServer('fluig');
    await b.click('#export-dataset');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "export" && !document.querySelector("#export-prepare").disabled');
    await b.click('#export-prepare');
    await b.waitFor('!document.querySelector("#export-execute").hidden && !document.querySelector("#export-execute").disabled');
    const target = await b.evaluate<string>('document.querySelector("#export-target").textContent');
    const before = [importLists, importLoads, exportLists, exportLoads, exportWrites, rmLists, rmReads, rmWrites, proxyImportPosts];

    await openOperations();
    await b.click('#import-receipt-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && document.querySelector("#import-receipt").dataset.state === "verified"');
    await openOperations();
    await b.click('#rm-receipt-open');
    await b.waitFor('!document.querySelector("#rm-panel").hidden && document.querySelector("#work-task").dataset.task === "export" && document.querySelector("#rmf-receipt").dataset.state === "verified"');
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /alpha.*alpha\.invalid/);
    await openOperations();
    await b.click('#export-receipt-open');
    await b.waitFor('!document.querySelector("#project-panel").hidden && document.querySelector("#work-task").dataset.task === "export" && document.querySelector("#dataset-export").dataset.state === "verified"');
    assert.match(await b.evaluate<string>('document.querySelector("#export-target").textContent'), /dsExport\.js/);
    await b.click('#export-close');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "export" && !document.querySelector("#export-execute").hidden && !document.querySelector("#export-execute").disabled');
    assert.equal(await b.evaluate<string>('document.querySelector("#export-target").textContent'), target, 'the original reviewed plan is restored exactly');
    assert.deepEqual([importLists, importLoads, exportLists, exportLoads, exportWrites, rmLists, rmReads, rmWrites, proxyImportPosts], before, 'switching and returning must not list, prepare, read or write');
  });

  await t.test('explicit navigation during a receipt detour restores the owner plan instead of orphaning it', async () => {
    const target = await b.evaluate<string>('document.querySelector("#export-target").textContent');
    const before = [exportLists, exportLoads, exportWrites, importLists, importLoads];
    await openOperations();
    await b.click('#import-receipt-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && document.querySelector("#import-receipt").dataset.state === "verified"');
    await b.click('#servers-tab');
    await b.waitFor('!document.querySelector("#servers-panel").hidden');
    await b.click('#servers-return');
    await b.waitFor('!document.querySelector("#project-panel").hidden && document.querySelector("#work-task").dataset.task === "export" && !document.querySelector("#export-execute").hidden && !document.querySelector("#export-execute").disabled');
    assert.equal(await b.evaluate<string>('document.querySelector("#export-target").textContent'), target, 'explicit navigation settles the hidden plan instead of dropping its restore handle');
    assert.deepEqual([exportLists, exportLoads, exportWrites, importLists, importLoads], before);
  });

  await t.test('a workspace change while viewing a receipt refuses the old RM review instead of resurrecting it', async () => {
    await b.click('#export-close');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "file" && document.querySelector("#dataset-export").hidden');
    await b.click('#rm-tab');
    await b.waitFor('!document.querySelector("#rmf-server").disabled && document.querySelector(\'#rmf-locals [data-code="00.TWO"]\')');
    await selectRm('alpha');
    await b.click('#rmf-locals [data-code="00.TWO"]');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=detail]") && !document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
    await b.click('#rmf-prepare');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=review]") && !document.querySelector("#rmf-execute").hidden && !document.querySelector("#rmf-execute").disabled');
    const reviewTarget = await b.evaluate<string>('document.querySelector("#rmf-plan-target").textContent');
    const before = [rmLists, rmReads, rmWrites, exportLists, exportLoads, exportWrites, importLists, importLoads];

    await openOperations();
    await b.click('#import-receipt-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && document.querySelector("#import-receipt").dataset.state === "verified"');
    await openOperations();
    await b.click('#rm-receipt-open');
    await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "verified" && !document.querySelector("#rm-panel").hidden');
    await selectServer('');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=empty]") && document.querySelector("#rmf-plan").hidden && document.querySelector("#rmf-execute").hidden');
    assert.equal(await b.evaluate('document.querySelector("#rmf-receipt").hidden'), true, 'terminal receipt is not used as a stale selection');
    const afterContext = [rmLists, rmReads, rmWrites, exportLists, exportLoads, exportWrites, importLists, importLoads];

    await openOperations();
    await b.click('#export-receipt-open');
    await b.waitFor('!document.querySelector("#project-panel").hidden && document.querySelector("#dataset-export").dataset.state === "verified"');
    assert.equal(await b.evaluate('document.querySelector("#rmf-plan").hidden'), true, 'the old review must not be resurrected');
    assert.equal(await b.evaluate('document.querySelector("#rmf-execute").hidden'), true, 'the old authorization must stay hidden');
    assert.equal(await b.evaluate<string>('document.querySelector(".viewer[data-rmf-task]").dataset.rmfTask'), 'empty');
    assert.deepEqual([rmLists, rmReads, rmWrites, exportLists, exportLoads, exportWrites, importLists, importLoads], afterContext, 'switching after invalidation must not query or prepare');
    await b.click('#export-close');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "file"');
    assert.equal(await b.evaluate('document.querySelector("#rmf-plan").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#rmf-execute").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#rmf-detail").hidden'), true);
    assert.notEqual(reviewTarget, '');
  });

  await t.test('an import review that expires during a receipt detour is discarded instead of shown stale', async () => {
    await b.click('#project-tab');
    await b.waitFor('!document.querySelector("#project-panel").hidden && document.querySelector("#work-task").dataset.task === "file"');
    await selectServer('fluig');
    importRemote = 'remote import ttl\n';
    await b.click('#import-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && !document.querySelector("#dataset-import").hidden');
    await b.click('#import-list');
    await b.waitFor('document.querySelector(\'#import-results [data-id="dsImport"]\') && !document.querySelector("#import-list").disabled');
    await b.click('#import-results [data-id="dsImport"]');
    await b.waitFor('!document.querySelector("#import-review").hidden && !document.querySelector("#import-execute").disabled');
    const before = [importLists, importLoads, exportLists, exportLoads, exportWrites, rmLists, rmReads, proxyImportPosts];

    await openOperations();
    await b.click('#import-receipt-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && document.querySelector("#import-receipt").dataset.state === "verified"');
    await b.evaluate('window.u5TtlClock=Date.now;Date.now=()=>window.u5TtlClock()+360000');
    try {
      await openOperations();
      await b.click('#rm-receipt-open');
      await b.waitFor('!document.querySelector("#rm-panel").hidden && document.querySelector("#rmf-receipt").dataset.state === "verified"');
    } finally {
      await b.evaluate('Date.now=window.u5TtlClock');
    }
    assert.match(await b.evaluate<string>('document.querySelector("#import-status").textContent'), /expirou/i);
    assert.equal(await b.evaluate('document.querySelector("#import-review").hidden'), true, 'an expired review is not rendered');
    assert.equal(await b.evaluate('document.querySelector("#import-execute").hidden'), true, 'an expired review exposes no write action');
    assert.equal(await b.evaluate('document.querySelector("#dataset-import").hidden'), true);
    assert.deepEqual([importLists, importLoads, exportLists, exportLoads, exportWrites, rmLists, rmReads, proxyImportPosts], before, 'expiry during the detour must not list, prepare or execute');
    await b.click('#rmf-receipt-back');
    await b.waitFor('!document.querySelector("#project-panel").hidden && document.querySelector("#work-task").dataset.task === "file" && document.querySelector("#import-review").hidden');
    assert.equal(await b.evaluate('document.querySelector("#import-execute").hidden'), true);
  });

  await t.test('narrow and dark layouts keep Operations rows and actions physically clickable without native dialogs', async () => {
    await openOperations();
    const lightBackground = await b.evaluate('getComputedStyle(document.querySelector("#operations-panel")).backgroundColor');
    for (const selector of ['#operations-close', '#import-receipt-open', '#export-receipt-open', '#rm-receipt-open']) await clickable(selector);
    await b.screenshot('u5-operations-desktop-light');
    await closeOperations();
    await b.click('#theme-toggle');
    await openOperations();
    assert.notEqual(await b.evaluate('getComputedStyle(document.querySelector("#operations-panel")).backgroundColor'), lightBackground);
    for (const width of [320, 390, 1440]) {
      await b.viewport(width, 900);
      await b.waitFor('document.documentElement.scrollWidth <= innerWidth');
      for (const selector of ['#operations-close', '#import-receipt-open', '#export-receipt-open', '#rm-receipt-open']) await clickable(selector);
      assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    }
    await b.screenshot('u5-operations-desktop-dark');
    await b.viewport(390, 844);
    await b.screenshot('u5-operations-mobile-dark');
    await closeOperations();
    await b.click('#theme-toggle');
    await b.viewport(1440, 1000);
    assert.deepEqual(b.nativePrompts(), []);
  });

  await t.test('a lost dispatch body surfaces unknown/pending; recovery uses the explicit receipt status only and never replays', async () => {
    await b.click('#project-tab');
    await openProjectFile('datasets/dsExport.js');
    await b.waitFor('document.querySelector("#file-path").textContent === "datasets/dsExport.js" && !document.querySelector("#export-dataset").hidden && !document.querySelector("#reload-file").disabled');
    await selectServer('fluig');
    exportSource = 'remote export v2\n';
    await b.click('#export-dataset');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "export" && !document.querySelector("#export-prepare").disabled');
    await b.click('#export-prepare');
    await b.waitFor('!document.querySelector("#export-execute").hidden && !document.querySelector("#export-execute").disabled');
    const before = [exportLists, exportLoads, exportWrites];
    await b.evaluate('window.u5RealFetch=window.fetch;window.u5ExecutePosts=0;window.u5StatusGets=0;window.u5FailStatus=true;window.fetch=async(...args)=>{if(args[0]==="/api/exports/dataset/execute"){window.u5ExecutePosts++;const response=await window.u5RealFetch(...args);return{ok:response.ok,status:response.status,json:async()=>{throw new TypeError("synthetic lost execute body")}}}if(String(args[0]).includes("/api/exports/dataset/status")){window.u5StatusGets++;if(window.u5FailStatus){window.u5FailStatus=false;return{ok:false,status:503,json:async()=>({error:"synthetic status outage"})}}}return window.u5RealFetch(...args)}');
    try {
      await b.confirmAction(() => b.click('#export-execute'));
      await b.waitFor('document.querySelector("#dataset-export").dataset.state === "unknown" && document.querySelector("#dataset-export").getAttribute("aria-busy") === "false"');
      assert.equal(await b.evaluate('window.u5ExecutePosts'), 1);
      assert.equal(await b.evaluate('window.u5StatusGets'), 1);
      assert.equal(await b.evaluate('Boolean(sessionStorage.getItem("fluigctl-export-operation"))'), true);
      await openOperations();
      const row = await rowText('export');
      assert.match(row, /Sem confirmação/);
      assert.match(row, /Pendente/);
      assert.match(row, /Operação [a-f0-9]{32}/);
      assert.match(row, /Fluig \/ fluig · https:\/\/example\.invalid/, 'same-operation metadata may retain the original target');
      await b.click('#export-receipt-open');
      await b.waitFor('document.querySelector("#dataset-export").dataset.state === "unknown" && !document.querySelector("#export-recover").hidden');
      await b.click('#export-recover');
      await b.waitFor('document.querySelector("#export-status").dataset.tone === "success" && document.querySelector("#dataset-export").getAttribute("aria-busy") === "false"');
      assert.equal(await b.evaluate('window.u5ExecutePosts'), 1, 'recovery must never POST execute again');
      assert.equal(await b.evaluate('window.u5StatusGets'), 2);
      assert.equal(await b.evaluate('Boolean(sessionStorage.getItem("fluigctl-export-operation"))'), false);
      assert.deepEqual([exportLists, exportLoads, exportWrites], [before[0]! + 1, before[1]! + 2, before[2]! + 1]);
    } finally { await b.evaluate('window.fetch=window.u5RealFetch'); }
  });

  await t.test('reload with an unavailable status keeps an Operations entry, an operation identity and an unavailable target', async () => {
    await b.click('#project-tab');
    await b.click('#import-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && !document.querySelector("#dataset-import").hidden');
    await b.click('#import-list');
    await b.waitFor('document.querySelector(\'#import-results [data-id="dsImport"]\') && !document.querySelector("#import-list").disabled');
    importRemote = 'remote import v2\n';
    await b.click('#import-results [data-id="dsImport"]');
    await b.waitFor('!document.querySelector("#import-review").hidden && !document.querySelector("#import-execute").disabled');
    const before = [importLists, importLoads, proxyImportPosts];
    failStatusOnce = true;
    await b.evaluate('window.u5RealImportFetch=window.fetch;window.fetch=async(...args)=>{if(args[0]==="/api/imports/dataset/execute"){const response=await window.u5RealImportFetch(...args);return{ok:response.ok,status:response.status,json:async()=>{throw new TypeError("synthetic lost import body")}}}return window.u5RealImportFetch(...args)}');
    try {
      await b.confirmAction(() => b.click('#import-execute'));
      await b.waitFor('document.querySelector("#import-receipt").dataset.state === "unknown" && document.querySelector("#dataset-import").getAttribute("aria-busy") === "false"');
      assert.equal(await b.evaluate('Boolean(sessionStorage.getItem("fluigctl-import-operation"))'), true);
    } finally { await b.evaluate('window.fetch=window.u5RealImportFetch'); }
    assert.equal(proxyImportPosts, before[2]! + 1);
    const retained = JSON.parse(await b.evaluate<string>('sessionStorage.getItem("fluigctl-import-operation")')) as { operation: string };
    assert.match(retained.operation, /^[a-f0-9]{32}$/);

    failStatusOnce = true;
    await b.reload();
    await b.waitFor('document.querySelector("#import-receipt").dataset.state === "unknown" && document.querySelector("#dataset-import").getAttribute("aria-busy") === "false"');
    await openOperations();
    assert.equal(await b.evaluate('document.querySelector("#operations-count").textContent'), '1');
    const row = await rowText('import');
    assert.match(row, /Sem confirmação/);
    assert.match(row, /Pendente/);
    assert.match(row, new RegExp(retained.operation));
    assert.match(row, /Alvo original indisponível/);
    assert.equal(row.includes('Fluig /'), false, 'an unavailable receipt must not borrow the current Fluig connection');
    await b.click('#import-receipt-open');
    await b.waitFor('document.querySelector("#import-receipt").dataset.state === "unknown" && !document.querySelector("#import-recover").hidden');
    assert.match(await b.evaluate<string>('document.querySelector("#import-receipt-target").textContent'), /Alvo original indisponível/);
    const statusBefore = proxyStatusRequests;
    await b.click('#import-recover');
    await b.waitFor('document.querySelector("#import-receipt").dataset.state === "verified" && document.querySelector("#dataset-import").getAttribute("aria-busy") === "false"');
    assert.equal(proxyImportPosts, before[2]! + 1, 'recovery after reload must not repeat the local write');
    assert.equal(proxyStatusRequests, statusBefore + 1);
    assert.equal(await b.evaluate('Boolean(sessionStorage.getItem("fluigctl-import-operation"))'), false);
    assert.deepEqual([importLists, importLoads], before.slice(0, 2));
    assert.equal(await b.evaluate('document.body.textContent.includes("synthetic-password")'), false);
  });
});
