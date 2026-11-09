import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

test('U3 central Fluig tasks: explicit comparison query, exclusive import/export, receipts and native diagram continuity', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 180_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'workbench-fluig-')), root = join(home, 'project'), configFile = join(home, 'config/servers.json');
  mkdirSync(join(root, 'datasets'), { recursive: true });
  mkdirSync(join(root, 'workflow/diagrams'), { recursive: true });
  mkdirSync(join(root, 'workflow/scripts'));
  mkdirSync(join(home, 'config'));
  copyFileSync(new URL('./fixtures/diagrams/processoTeste.process', import.meta.url), join(root, 'workflow/diagrams/flow.process'));
  const local = {
    'datasets/dsDiff.js': 'const version = "local";\nsecond line\n',
    'datasets/dsEqual.js': 'const same = true;\n',
    'datasets/dsNormalized.js': 'const same = true;\r\n',
    'datasets/dsReceipt.js': 'local receipt\n',
  };
  const remote: Record<string, string> = {
    dsDiff: 'const version = "remote";\nsecond line\n',
    dsEqual: 'const same = true;\n',
    dsNormalized: 'const same = true;\n',
    dsReceipt: 'remote receipt\n',
  };
  for (const [path, code] of Object.entries(local)) writeFileSync(join(root, path), code);
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  const server = { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic-user', companyId: 1, userCode: 'fixture', passwordEnv };
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { fluig: server, production: { ...server, host: 'production.invalid', prod: true } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), `export ${passwordEnv}='synthetic-password'\n`, { mode: 0o600 });

  let catalogLists = 0, catalogLoads = 0, importLists = 0, importLoads = 0, exportLists = 0, exportLoads = 0, writes = 0;
  const reader = { list: async () => { catalogLists++; return Object.keys(remote); }, load: async (_s: unknown, _p: string, id: string) => { catalogLoads++; return { tipo: 'CUSTOM', impl: remote[id]!, description: 'synthetic description' }; } };
  const importReader = { list: async () => { importLists++; return Object.keys(remote); }, load: async (_s: unknown, _p: string, id: string) => { importLoads++; return { tipo: 'CUSTOM', impl: remote[id]!, description: 'synthetic description' }; } };
  const exportReader = {
    list: async () => { exportLists++; return Object.keys(remote); },
    load: async (_s: unknown, _p: string, id: string) => { exportLoads++; return { tipo: 'CUSTOM', impl: remote[id]!, description: 'synthetic description' }; },
    connect: async () => ({ update: async (id: string, _description: string, code: string) => { writes++; remote[id] = code; } }),
  };
  const app = await startWebApp(root, {
    servers: { configFile },
    catalog: { datasets: reader },
    imports: { backupDirectory: join(home, 'import-backups'), datasets: importReader },
    exports: { backupDirectory: join(home, 'export-backups'), datasets: exportReader },
  });
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => { await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await (process.env['FLUIGCTL_WEB_COMPARE_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url);
  const b = browser;
  const task = () => b.evaluate<string>('document.querySelector("#work-task").dataset.task');
  const selectServer = async (name: string) => {
    await b.evaluate(`(()=>{const field=document.querySelector('#catalog-server');field.value=${JSON.stringify(name)};field.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await b.waitFor(`!document.querySelector('#catalog-server').disabled && document.querySelector('#catalog-server').value === ${JSON.stringify(name)} && document.querySelector('#workspace-context').getAttribute('aria-busy') === 'false'`);
  };
  const openFile = async (path: string) => {
    const dataset = path.startsWith('datasets/');
    await b.click(`[data-file="${path}"]`);
    // The previous panel can already satisfy task/file + enabled reload; the path
    // and the action under test must belong to the file that is actually open.
    await b.waitFor(`document.querySelector('#file-path').textContent === ${JSON.stringify(path)} && !document.querySelector('#reload-file').disabled && document.querySelector('#work-task').dataset.task === 'file'${dataset ? ' && !document.querySelector("#compare-dataset").hidden && !document.querySelector("#compare-dataset").disabled' : ''}`);
  };
  const openComparison = async () => {
    await b.click('#compare-dataset');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "comparison" && !document.querySelector("#dataset-comparison").hidden && !document.querySelector("#catalog-query").disabled');
  };
  // Proves the control has a real box, is inside the viewport and is the topmost
  // element at its center after scrolling: sticky header/footer must not cover it.
  const assertClickable = async (selector: string) => {
    const result = JSON.parse(await b.evaluate<string>(`(async()=>{
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return JSON.stringify({ ok: false, reason: 'missing' });
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rect = el.getBoundingClientRect();
      const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2);
      const hit = document.elementFromPoint(x, y);
      return JSON.stringify({
        ok: rect.width >= 8 && rect.height >= 8 && rect.top >= 0 && rect.bottom <= innerHeight && !!hit && (hit === el || el.contains(hit)),
        hidden: el.hidden, disabled: el.disabled === true,
        rect: { top: Math.round(rect.top), bottom: Math.round(rect.bottom), width: Math.round(rect.width), height: Math.round(rect.height) },
        hit: hit ? (hit.id || hit.className || hit.tagName) : null, viewport: innerHeight,
      });
    })()`, true)) as { ok: boolean; hidden: boolean; disabled: boolean; rect: { top: number; bottom: number; width: number; height: number }; hit: string | null; viewport: number; reason?: string };
    assert.equal(result.ok, true, `${selector} is physically clickable: ${JSON.stringify(result)}`);
  };
  const queryComparison = async (state = 'result') => {
    await b.click('#catalog-query');
    await b.waitFor(`document.querySelector("#comparison-state").dataset.state === ${JSON.stringify(state)} && !document.querySelector("#catalog-comparison").hidden && !document.querySelector("#catalog-query").disabled`);
  };
  await b.waitFor('document.querySelector("#files button")');
  await b.evaluate('[...document.querySelectorAll("#files button")].find(button=>button.textContent.includes("datasets")).click()');
  await b.waitFor('document.querySelector(\'[data-file="datasets/dsDiff.js"]\')');
  await b.waitFor('!document.querySelector("#context-project").disabled');
  await selectServer('fluig');
  await openFile('datasets/dsDiff.js');

  await t.test('entering comparison never queries; connection changes invalidate without reading remotely', async () => {
    assert.equal(catalogLists + catalogLoads, 0);
    await openComparison();
    assert.equal(await task(), 'comparison');
    assert.equal(await b.evaluate('document.querySelector("#task-file").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#comparison-state").dataset.state'), 'idle');
    assert.equal(await b.evaluate('document.querySelector("#comparison-local-path").textContent'), 'datasets/dsDiff.js');
    assert.match(await b.evaluate<string>('document.querySelector("#comparison-remote-address").textContent'), /example\.invalid/);
    assert.deepEqual([catalogLists, catalogLoads], [0, 0]);
    await b.click('#servers-tab');
    await b.click('#project-tab');
    assert.equal(await task(), 'comparison');
    assert.equal(await b.evaluate('document.querySelector("#dataset-comparison").hidden'), false);
    assert.deepEqual([catalogLists, catalogLoads], [0, 0]);
    await selectServer('production');
    assert.equal(await task(), 'comparison');
    assert.equal(await b.evaluate('document.querySelector("#comparison-state").dataset.state'), 'idle');
    assert.match(await b.evaluate<string>('document.querySelector("#comparison-state-message").textContent'), /não inicia a consulta/);
    assert.deepEqual([catalogLists, catalogLoads], [0, 0]);
    await selectServer('fluig');
  });

  await t.test('explicit query renders bounded side-by-side comparison and keeps one central task', async () => {
    await queryComparison();
    assert.equal(await b.evaluate('document.querySelector("#comparison-state-title").textContent'), 'Diferenças encontradas');
    assert.deepEqual([catalogLists, catalogLoads], [1, 1]);
    assert.equal(await b.evaluate('document.querySelector("#dataset-comparison").hidden'), false);
    assert.equal(await b.evaluate('document.querySelector("#task-file").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#diff-lines").classList.contains("diff-side-by-side")'), true);
    assert.equal(await b.evaluate('document.querySelectorAll("#diff-lines .diff-side-header").length'), 2);
    assert.equal(await b.evaluate('document.querySelectorAll("#diff-lines [data-side=local]").length > 0 && document.querySelectorAll("#diff-lines [data-side=fluig]").length > 0'), true);
    assert.equal(await b.evaluate('document.querySelectorAll("#diff-lines .diff-delete").length'), 1);
    assert.equal(await b.evaluate('document.querySelectorAll("#diff-lines .diff-insert").length'), 1);
    assert.equal(await b.evaluate('document.querySelector("#code-diff").hidden'), false);
    assert.equal(await b.evaluate('document.querySelector("#comparison-actions").hidden'), false);
    assert.equal(await b.evaluate('document.querySelector("#review-export").hidden'), false);
    assert.equal(await b.evaluate('document.querySelector("#review-export").textContent'), 'Publicar versão local…');
    assert.equal(await b.evaluate('document.querySelector("#comparison-import").textContent'), 'Trazer versão do Fluig…');
    // Compact approved layout: dataset name + read-only badge as the title, no
    // repeated full-path sentence above the identity strip, and the details
    // explanation collapsed on demand.
    assert.equal(await b.evaluate('document.querySelector("#review-title").textContent'), 'dsDiff.js');
    assert.equal(await b.evaluate('document.querySelector("#review-kind").textContent'), 'Somente leitura');
    assert.equal(await b.evaluate('document.querySelector("#review-destination").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#comparison-help").closest("details") !== null'), true);
    assert.equal(await b.evaluate('document.querySelector("#comparison-help").closest("details").open'), false);
    // Context + explorer are both open at 1440x1000. Both code panes and the
    // first real local/remote rows must be visible and clickable without any
    // scrolling, above the transfer row and the sticky return/query toolbar.
    const layout = JSON.parse(await b.evaluate<string>(`(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) }; };
      const onTop = (el) => { const r = el.getBoundingClientRect(); if (r.width < 8 || r.height < 8 || r.top < 0 || r.bottom > innerHeight) return false; const hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)); return !!hit && (hit === el || el.contains(hit)); };
      const lines = document.querySelector('#diff-lines');
      const firstLocal = lines.querySelector('.diff-side-cell.diff-delete');
      const firstRemote = lines.querySelector('.diff-side-cell.diff-insert');
      const headers = [...lines.querySelectorAll('.diff-side-header')];
      const diff = document.querySelector('#code-diff'), actions = document.querySelector('#comparison-actions'), footer = document.querySelector('#dataset-review .review-actions');
      return JSON.stringify({
        context: !document.querySelector('#context-summary').hidden,
        explorer: document.querySelector('#project-panel').dataset.sidebar === 'open' && !document.querySelector('#project-sidebar').hidden,
        localText: firstLocal?.textContent || '', remoteText: firstRemote?.textContent || '',
        localVisible: !!firstLocal && onTop(firstLocal), remoteVisible: !!firstRemote && onTop(firstRemote),
        headersVisible: headers.length === 2 && headers.every(onTop),
        diffBeforeActions: (diff.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        actionsBeforeFooter: actions.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top + 1,
        actionsVisible: onTop(actions), footerVisible: onTop(footer),
        actionsBox: box(actions), diffBox: box(diff), footerBox: box(footer), linesHeight: box(lines).height,
        docScroll: document.documentElement.scrollTop, workspaceScroll: document.querySelector('#workspace').scrollTop, viewerScroll: document.querySelector('.viewer').scrollTop,
      });
    })()`)) as Record<string, number | boolean | string | { top: number; bottom: number; height: number }>;
    assert.equal(layout['context'], true, 'context summary open');
    assert.equal(layout['explorer'], true, 'explorer open');
    assert.match(String(layout['localText']), /version = "local"/);
    assert.match(String(layout['remoteText']), /version = "remote"/);
    assert.equal(layout['localVisible'], true, 'first local code row visible without scrolling');
    assert.equal(layout['remoteVisible'], true, 'first remote code row visible without scrolling');
    assert.equal(layout['headersVisible'], true, 'both code pane headers visible');
    assert.equal(layout['diffBeforeActions'], true, 'diff is rendered before the transfer row');
    assert.equal(layout['actionsVisible'], true, 'transfer row not covered');
    assert.equal(layout['actionsBeforeFooter'], true, 'sticky toolbar does not overlap the transfer row');
    assert.equal(layout['footerVisible'], true, 'return/query toolbar visible');
    assert.equal(layout['docScroll'], 0);
    assert.equal(layout['workspaceScroll'], 0);
    assert.equal(layout['viewerScroll'], 0);
    assert.ok(Number(layout['linesHeight']) >= 180, 'bounded diff keeps a meaningful height');
    await b.screenshot('u3-comparison-side-by-side');
  });

  await t.test('comparison to import preserves the artifact but performs a new preparation, and explicit back returns to comparison', async () => {
    const before = [catalogLists, catalogLoads, importLists, importLoads, writes];
    await b.click('#comparison-import');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && !document.querySelector("#import-review").hidden && !document.querySelector("#import-execute").disabled');
    assert.equal(await b.evaluate('document.querySelector("#import-action").textContent').then((text) => String(text).includes("Sobrescrever")), true);
    assert.match(await b.evaluate<string>('document.querySelector("#import-target").textContent'), /datasets\/dsDiff\.js/);
    assert.match(await b.evaluate<string>('document.querySelector("#import-target").textContent'), /example\.invalid/);
    assert.deepEqual([catalogLists, catalogLoads, importLists, importLoads, writes], [before[0], before[1], before[2]! + 1, before[3]! + 1, 0]);
    assert.equal(await b.evaluate('document.querySelector("#task-file").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#dataset-import").hidden'), false);
    assert.equal(await b.evaluate('document.querySelector("#import-close").textContent'), 'Voltar à comparação');
    await b.click('#import-close');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "comparison" && !document.querySelector("#dataset-comparison").hidden');
    assert.equal(await b.evaluate('document.querySelector("#dataset-import").hidden'), true);
    assert.deepEqual([catalogLists, catalogLoads, importLists, importLoads, writes], [before[0], before[1], before[2]! + 1, before[3]! + 1, 0]);
  });

  await t.test('comparison to export starts a fresh preparation; cancelling its modal never writes', async () => {
    const before = [catalogLists, catalogLoads, exportLists, exportLoads, writes];
    await b.click('#review-export');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "export" && !document.querySelector("#export-execute").hidden && !document.querySelector("#export-execute").disabled');
    assert.equal(await b.evaluate('document.querySelector("#task-file").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#dataset-export").hidden'), false);
    assert.deepEqual([catalogLists, catalogLoads, exportLists, exportLoads, writes], [before[0], before[1], before[2]! + 1, before[3]! + 1, 0]);
    assert.match(await b.evaluate<string>('document.querySelector("#review-destination").textContent'), /Origem: .*datasets\/dsDiff\.js → Destino: Fluig \/ fluig .*example\.invalid \/ dsDiff/);
    assert.match(await b.evaluate<string>('document.querySelector("#diff-title").textContent'), /Servidor atual → Código local a enviar/);
    assert.equal(await b.evaluate('document.querySelector("#diff-lines").classList.contains("diff-side-by-side")'), false);
    const cancelled = await b.confirmAction(() => b.click('#export-execute'), false);
    assert.match(cancelled.message, /Publicar dataset/);
    assert.equal(writes, before[4]);
    await b.click('#export-close');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "file" && !document.querySelector("#code").hidden');
  });

  await t.test('exact equality offers nothing; normalized-only differences still expose byte-level transfer', async () => {
    await openFile('datasets/dsEqual.js');
    await openComparison();
    await queryComparison('equal');
    assert.equal(await b.evaluate('document.querySelector("#comparison-state").dataset.state'), 'equal');
    assert.equal(await b.evaluate('document.querySelector("#comparison-state-title").textContent'), 'Nada a transferir');
    assert.equal(await b.evaluate('document.querySelector("#comparison-actions").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#review-export").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#comparison-import").hidden'), true);
    await b.click('#comparison-close');
    await openFile('datasets/dsNormalized.js');
    await openComparison();
    await queryComparison();
    assert.equal(await b.evaluate('document.querySelector("#comparison-state").dataset.state'), 'result');
    assert.equal(await b.evaluate('document.querySelector("#catalog-result").textContent'), 'Há diferenças no código');
    assert.equal(await b.evaluate('document.querySelector("#catalog-normalization").hidden'), false);
    assert.equal(await b.evaluate('document.querySelector("#comparison-actions").hidden'), false);
    const before = [exportLists, exportLoads];
    await b.click('#review-export');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "export" && !document.querySelector("#export-execute").hidden && !document.querySelector("#export-execute").disabled');
    assert.deepEqual([exportLists, exportLoads], [before[0]! + 1, before[1]! + 1]);
    await b.click('#export-close');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "file"');
  });

  await t.test('production remains textually blocked after comparison, without web publication', async () => {
    await selectServer('production');
    await openComparison();
    await queryComparison();
    const before = [exportLists, exportLoads, writes];
    await b.click('#review-export');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "export" && !document.querySelector("#export-command").hidden');
    assert.match(await b.evaluate<string>('document.querySelector("#export-command").textContent'), /--dry-run/);
    assert.equal(await b.evaluate('document.querySelector("#export-execute").disabled'), true);
    assert.deepEqual([exportLists, exportLoads, writes], before);
    await b.click('#export-close');
    await selectServer('fluig');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "file"');
  });

  await t.test('native diagram iframe is not recreated when central tasks and areas change', async () => {
    await b.evaluate('[...document.querySelectorAll("#files button")].find(button=>button.textContent.includes("workflow")).click()');
    await b.waitFor('[...document.querySelectorAll("#files button")].some(button=>button.textContent.includes("diagrams"))');
    await b.evaluate('[...document.querySelectorAll("#files button")].find(button=>button.textContent.includes("diagrams")).click()');
    await b.waitFor('document.querySelector(\'[data-file="workflow/diagrams/flow.process"]\')');
    await b.click('[data-file="workflow/diagrams/flow.process"]');
    await b.waitFor('!document.querySelector("#diagram-viewer").hidden && document.querySelector("#work-task").dataset.task === "file"');
    const src = await b.evaluate<string>('document.querySelector("#diagram-frame").src');
    await b.evaluate('window.__u3DiagramFrame=document.querySelector("#diagram-frame");window.__u3DiagramFrame.dataset.u3="kept"');
    await b.click('#servers-tab');
    await b.click('#project-tab');
    await b.click('#import-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && !document.querySelector("#dataset-import").hidden');
    await b.click('#import-close');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "file" && !document.querySelector("#diagram-viewer").hidden');
    assert.equal(await b.evaluate('document.querySelector("#diagram-frame") === window.__u3DiagramFrame'), true);
    assert.equal(await b.evaluate('document.querySelector("#diagram-frame").dataset.u3'), 'kept');
    assert.equal(await b.evaluate('document.querySelector("#diagram-frame").src'), src);
  });

  await t.test('receipt navigation reopens the actual import result without replay or remote reads', async () => {
    await b.click('#import-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import"');
    await b.click('#import-list');
    await b.waitFor('document.querySelector(\'#import-results [data-id="dsReceipt"]\') && !document.querySelector("#import-list").disabled');
    await b.click('#import-results [data-id="dsReceipt"]');
    await b.waitFor('!document.querySelector("#import-review").hidden && !document.querySelector("#import-execute").disabled');
    const before = [importLists, importLoads, writes];
    await b.evaluate('window.__u3Fetch=window.fetch;window.__u3Posts=0;window.fetch=async(...args)=>{const response=await window.__u3Fetch(...args);if(args[0]==="/api/imports/dataset/execute"){window.__u3Posts++;return{ok:true,json:async()=>{throw new TypeError("synthetic lost body")}}}return response}');
    try {
      await b.confirmAction(() => b.click('#import-execute'));
      await b.waitFor('document.querySelector("#import-receipt").dataset.state === "verified" && document.querySelector("#dataset-import").getAttribute("aria-busy") === "false"');
      assert.equal(await b.evaluate('window.__u3Posts'), 1);
      assert.equal(readFileSync(join(root, 'datasets/dsReceipt.js'), 'utf8'), remote.dsReceipt);
      assert.equal(await b.evaluate('document.querySelector("#import-receipt-open").hidden'), false);
    } finally { await b.evaluate('window.fetch=window.__u3Fetch'); }
    const afterExecute = [importLists, importLoads, writes];
    await b.click('#import-close');
    await b.click('#servers-tab');
    await b.click('#operations-open');
    await b.waitFor('!document.querySelector("#operations-panel").hidden');
    await b.click('#import-receipt-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && !document.querySelector("#import-receipt").hidden && document.querySelector("#import-receipt").dataset.state === "verified"');
    assert.match(await b.evaluate<string>('document.querySelector("#import-receipt-target").textContent'), /datasets\/dsReceipt\.js/);
    assert.deepEqual([importLists, importLoads, writes], afterExecute);
    assert.equal(await b.evaluate('window.__u3Posts'), 1);
    await b.click('#import-close');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "file"');
    // Operações restores the area that was active before "Ver resultado".
    await b.click('#project-tab');
    await b.waitFor('!document.querySelector("#project-panel").hidden');
    assert.ok(before[0]! <= importLists);
  });

  await t.test('mobile comparison stacks labeled sides and explicit query works from the keyboard', async () => {
    await b.viewport(390, 844);
    // The wide session started with the context summary open. Collapse it as a
    // narrow-layout user would before reaching file actions.
    if (await b.evaluate('document.querySelector("#context-summary").hidden') === false) await b.click('#context-toggle');
    await openFile('datasets/dsDiff.js');
    // The dataset action must be rendered before the test clicks it: waiting for
    // the previous diagram/file state is what produced the misleading obstruction.
    await assertClickable('#compare-dataset');
    await openComparison();
    await assertClickable('#catalog-query');
    await b.evaluate('document.querySelector("#catalog-query").focus()');
    await b.key('\uE007');
    await b.waitFor('document.querySelector("#comparison-state").dataset.state === "result" && !document.querySelector("#code-diff").hidden');
    assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    assert.equal(await b.evaluate('getComputedStyle(document.querySelector("#diff-lines")).gridTemplateColumns.split(" ").length'), 1);
    assert.equal(await b.evaluate('document.querySelector("#diff-lines [data-side=local]").dataset.label'), 'LOCAL · WORKSPACE');
    assert.equal(await b.evaluate('document.querySelector("#diff-lines [data-side=fluig]").dataset.label'), 'FLUIG · CONEXÃO');
    assert.match(await b.evaluate<string>('getComputedStyle(document.querySelector("#diff-lines [data-side=local]"), "::before").content'), /LOCAL/);
    // Sticky footer/header must not cover any real action target on mobile.
    for (const selector of ['#diff-change', '#comparison-import', '#review-export', '#comparison-close', '#catalog-query']) await assertClickable(selector);
    await b.screenshot('u3-comparison-mobile-stack');
    assert.deepEqual(b.nativePrompts(), []);
    await b.viewport(1440, 1000);
  });
});
