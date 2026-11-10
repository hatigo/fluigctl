import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sentencasDoXml, type Sentenca } from '../src/rm/sentenca.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

const sql = (code = '00.ONE', select = 'SELECT 1 AS VALOR') => `-- codigo: ${code}\n-- titulo: Fixture ${code}\n-- campo: VALOR System.Int32\n\n${select}\n`;

test('U4 workbench RM and connections: one central RM task, explicit return and retained receipts', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 240_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'workbench-rm-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(join(root, 'sentencas'), { recursive: true });
  mkdirSync(join(root, 'datasets'), { recursive: true });
  mkdirSync(join(root, 'workflow/diagrams'), { recursive: true });
  mkdirSync(config);
  copyFileSync(new URL('./fixtures/diagrams/processoTeste.process', import.meta.url), join(root, 'workflow/diagrams/flow.process'));
  const local = join(root, 'sentencas/00.ONE.sql');
  writeFileSync(local, sql());
  writeFileSync(join(root, 'sentencas/00.HTML.sql'), sql('00.HTML', "SELECT '<script>window.__rmSqlExecuted=1</script>' AS VALOR"));
  writeFileSync(join(root, 'datasets/dsDemo.js'), 'const local = "workbench";\n');
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  const rmServer = { url: 'https://alpha.invalid/wsDataServer', username: 'fake-user', passwordEnv };
  const configFile = join(config, 'rm.json'), envFile = join(config, 'env');
  writeFileSync(configFile, JSON.stringify({ version: 1, rms: {
    alpha: rmServer,
    beta: { ...rmServer, passwordEnv: passwordEnv + '_BETA', url: 'https://beta.invalid/wsDataServer' },
    production: { ...rmServer, passwordEnv: passwordEnv + '_PROD', url: 'https://production.invalid/wsDataServer', prod: true },
  } }), { mode: 0o600 });
  writeFileSync(join(config, 'servers.json'), JSON.stringify({ version: 1, servers: {
    fluig: { host: 'fluig.invalid', port: 443, ssl: true, username: 'fluig-user', companyId: 1, userCode: 'fixture', passwordEnv: passwordEnv + '_FLUIG' },
  } }), { mode: 0o600 });
  writeFileSync(envFile, [passwordEnv, passwordEnv + '_BETA', passwordEnv + '_PROD', passwordEnv + '_FLUIG'].map((name) => `export ${name}='fixture-rm-password'\n`).join(''), { mode: 0o600 });

  let writes = 0, reads = 0, lists = 0, probes = 0, exportLists = 0, exportLoads = 0, failAfterWrite = false;
  const stored = new Map<string, { sentenca: Sentenca; xml: string }>();
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json') },
    rm: {
      servers: { directory: config, probe: async () => { probes++; return { ok: true, consultas: 0 }; } },
      sentences: { backupDirectory: join(home, 'backups'), client: (rm: { url: string }) => ({
        listar: async () => { lists++; return [...stored.entries()].filter(([key]) => key.startsWith(rm.url + '|')).map(([, { sentenca: value }]) => ({ codigo: value.codigo, coligada: value.coligada, aplicacao: value.aplicacao, titulo: value.titulo })); },
        ler: async (_col: number, _app: string, code: string) => { reads++; return stored.get(rm.url + '|' + code); },
        executar: async () => ({ colunas: [], linhas: [], tempoMs: 0 }),
        gravar: async (_col: number, _app: string, xml: string) => {
          writes++;
          const value = sentencasDoXml(xml)[0]!;
          stored.set(rm.url + '|' + value.codigo, { sentenca: value, xml });
          if (failAfterWrite) throw new Error('fixture-rm-password');
          return `0;T;${value.codigo}`;
        },
      }) },
    },
    exports: { backupDirectory: join(home, 'export-backups'), datasets: {
      list: async () => { exportLists++; return ['dsDemo']; },
      load: async () => { exportLoads++; return { tipo: 'CUSTOM', impl: 'const remote = "workbench";\n', description: 'synthetic' }; },
      connect: async () => ({ update: async () => { throw new Error('unexpected synthetic write'); } }),
    } },
  });
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => { await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await (process.env['FLUIGCTL_WEB_RM_BRAVE'] === '1' || process.env['FLUIGCTL_WEB_WORKBENCH_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url);
  const b = browser;

  const fill = (id: string, value: string) => b.evaluate(`(()=>{const field=document.getElementById(${JSON.stringify(id)});field.value=${JSON.stringify(value)};field.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const selectRm = async (name: string) => {
    await b.evaluate(`(()=>{const field=document.querySelector('#rmf-server');field.value=${JSON.stringify(name)};field.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await b.waitFor(`!document.querySelector('#rmf-server').disabled && document.querySelector('#rmf-server').value === ${JSON.stringify(name)}`);
  };
  const openLocal = async (code = '00.ONE') => {
    await b.waitFor(`document.querySelector('#rmf-locals [data-code="${code}"]') && !document.querySelector('#rmf-server').disabled`);
    await b.click(`#rmf-locals [data-code="${code}"]`);
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=detail]") && !document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
  };
  const prepare = async (code = '00.ONE') => {
    await openLocal(code);
    await b.click('#rmf-prepare');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=review]") && !document.querySelector("#rmf-plan").hidden && !document.querySelector("#rmf-execute").hidden && !document.querySelector("#rmf-execute").disabled');
  };
  const verified = () => b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "verified" && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false" && document.querySelector(".viewer[data-rmf-task=receipt]")');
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
  const delayResponse = (suffix: string) => b.evaluate(`window.originalRmFetch=window.fetch;window.releaseRmResponse=null;window.rmHeld=false;window.rmHeldDone=false;window.fetch=async(...args)=>{const response=await window.originalRmFetch(...args);if(String(args[0]).endsWith(${JSON.stringify(suffix)})&&!window.rmHeld){window.rmHeld=true;return{ok:response.ok,status:response.status,json:async()=>{const body=await response.json();await new Promise(resolve=>{window.releaseRmResponse=resolve;document.body.dataset.rmHeld='ready'});window.rmHeldDone=true;document.body.dataset.rmHeld='done';return body}}}return response}`);
  const releaseResponse = async () => {
    await b.evaluate('window.fetch=window.originalRmFetch;window.releaseRmResponse()');
    await b.waitFor('window.rmHeldDone');
    await b.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))', true);
  };

  await b.waitFor('!document.querySelector("#context-project").disabled');
  await b.click('#rm-tab');
  await b.waitFor('!document.querySelector("#rmf-server").disabled && document.querySelector("#rmf-locals button")');
  assert.equal(await b.evaluate('document.querySelector("#rmf-server").value'), '', 'nenhum RM vem pré-selecionado');
  await selectRm('alpha');

  await t.test('RM detail, review and connections share the shell; return restores the exact review without reopening it', async () => {
    await openLocal();
    assert.equal(await b.evaluate('document.querySelector(".viewer[data-rmf-task=detail]") !== null'), true);
    assert.equal(await b.evaluate('document.querySelector("#rmf-detail").hidden'), false);
    assert.equal(await b.evaluate('document.querySelector("#rmf-plan").hidden && document.querySelector("#rmf-receipt").hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#rmf-remote").closest("section").textContent.includes("RM")'), true);
    assert.equal(await b.evaluate('document.querySelector("#rmf-local").closest("section").textContent.includes("SQL LOCAL")'), true);
    assert.equal(await b.evaluate('document.querySelector("#rmf-local").tagName'), 'PRE');
    assert.equal(await b.evaluate('document.querySelector("#summary-rm-name").textContent'), 'alpha');
    assert.match(await b.evaluate<string>('document.querySelector("#summary-rm-address").textContent'), /alpha\.invalid/);
    assert.equal(await b.evaluate('document.querySelector("#summary-rm-badge").textContent'), 'Não marcado como produção');
    assert.equal(await b.evaluate('document.querySelector("#context-summary").textContent.includes("fixture-rm-password")'), false);
    await prepare();
    const before = [writes, reads, lists];
    const target = await b.evaluate<string>('document.querySelector("#rmf-plan-target").textContent');
    const localText = await b.evaluate<string>('document.querySelector("#rmf-local").textContent');
    assert.match(target, /alpha.*alpha\.invalid/);
    assert.equal(await b.evaluate('document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-receipt").hidden'), true);

    await b.click('#servers-tab');
    await b.waitFor('!document.querySelector("#servers-panel").hidden');
    assert.equal(await b.evaluate('document.querySelector("#servers-return").textContent'), 'Voltar ao trabalho');
    assert.equal(await b.evaluate('!document.querySelector("#servers-kind-fluig").hidden && document.querySelector("#servers-kind-fluig").getAttribute("role")'), 'tab');
    assert.equal(await b.evaluate('document.querySelector("#servers-kind-rm").getAttribute("aria-controls")'), 'servers-rm-section');
    assert.equal(await b.evaluate('document.querySelector("#servers-return").textContent.includes("Arquivos")'), false);
    await b.click('#servers-kind-rm');
    await b.waitFor('document.querySelector(\'#rms-list [data-server="alpha"]\') && !document.querySelector("#rms-refresh").disabled');
    await b.click('#rms-list [data-server="alpha"]');
    await fill('rms-username', 'unsaved-user');
    await b.evaluate('(()=>{const field=document.querySelector("#rms-password");field.value="draft-secret";field.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await b.waitFor('!document.querySelector("#rms-draft").hidden');
    await b.click('#servers-return');
    await b.waitFor('!document.querySelector("#rm-panel").hidden && document.querySelector(".viewer[data-rmf-task=review]") && !document.querySelector("#rmf-plan").hidden');
    assert.equal(await b.evaluate<string>('document.querySelector("#rmf-plan-target").textContent'), target);
    assert.equal(await b.evaluate<string>('document.querySelector("#rmf-local").textContent'), localText);
    assert.deepEqual([writes, reads, lists], before, 'returning from settings must not write, list or reread the RM');

    await b.click('#summary-open-connections');
    await b.waitFor('!document.querySelector("#servers-panel").hidden && !document.querySelector("#rms-draft").hidden');
    assert.equal(await b.evaluate('document.querySelector("#rms-username").value'), 'unsaved-user');
    assert.equal(await b.evaluate('document.querySelector("#rms-password").value'), 'draft-secret');
    const discarded = await b.confirmAction(() => b.click('#rms-cancel'));
    assert.match(discarded.message, /Descartar/);
    await b.click('#servers-return');
    await b.waitFor('!document.querySelector("#rm-panel").hidden && !document.querySelector("#rmf-plan").hidden');
    await b.click('#project-tab');
    await b.click('#rm-tab');
    await b.waitFor('!document.querySelector("#rm-panel").hidden && !document.querySelector("#rmf-plan").hidden');
    assert.equal(await b.evaluate<string>('document.querySelector("#rmf-plan-target").textContent'), target);
    assert.equal(await b.evaluate<string>('document.querySelector("#rmf-local").textContent'), localText);
  });

  await t.test('changing RM while the confirmation modal is open prevents the old write', async () => {
    await b.click('#rmf-execute');
    await b.waitFor('document.querySelector("#confirmation-dialog").open');
    await selectRm('beta');
    await b.click('#confirmation-accept');
    await b.waitFor('!document.querySelector("#confirmation-dialog").open && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
    assert.equal(writes, 0, 'an invalidated modal must not publish to its previous RM');
    assert.equal(await b.evaluate('document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-plan").hidden && document.querySelector("#rmf-receipt").hidden'), true);
    await selectRm('alpha');
  });

  await t.test('late RM reads are discarded instead of entering a newly selected RM', async () => {
    await delayResponse('/read');
    await b.click('#rmf-locals [data-code="00.ONE"]');
    await b.waitFor('typeof window.releaseRmResponse === "function"');
    await selectRm('beta');
    await releaseResponse();
    assert.equal(await b.evaluate('document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-plan").hidden && document.querySelector("#rmf-receipt").hidden'), true);
    assert.equal(writes, 0);
    await selectRm('alpha');
  });

  await t.test('local SQL stays inert text and explicit back returns to the query/list task', async () => {
    await openLocal('00.HTML');
    assert.equal(await b.evaluate('document.querySelector("#rmf-local").querySelector("script") === null'), true);
    assert.equal(await b.evaluate('document.querySelector("#rmf-local").textContent.includes("<script>window.__rmSqlExecuted=1</script>")'), true);
    assert.equal(await b.evaluate('window.__rmSqlExecuted === undefined'), true);
    const before = [writes, reads, lists];
    await b.click('#rmf-back');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=empty]") && !document.querySelector("#rmf-empty").hidden');
    assert.equal(await b.evaluate('document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-plan").hidden && document.querySelector("#rmf-receipt").hidden'), true);
    assert.deepEqual([writes, reads, lists], before, 'explicit back to the list must not query or write');
    await selectRm('alpha');
  });

  await t.test('production remains a textual terminal block and is visible in the RM context summary', async () => {
    await selectRm('production');
    await b.waitFor('document.querySelector("#summary-rm-name").textContent === "production" && document.querySelector("#summary-rm-badge").textContent.includes("PRODUÇÃO")');
    assert.match(await b.evaluate<string>('document.querySelector("#summary-rm-address").textContent'), /production\.invalid/);
    await openLocal();
    const before = [writes, reads, lists];
    await b.click('#rmf-prepare');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=review]") && !document.querySelector("#rmf-command").hidden');
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-command").textContent'), /--dry-run/);
    assert.equal(await b.evaluate('document.querySelector("#rmf-execute").hidden'), true);
    assert.deepEqual([writes, reads, lists], before, 'production is refused before any RM write or catalog read');
    await b.click('#rmf-plan-close');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=detail]") && !document.querySelector("#rmf-detail").hidden');
    await selectRm('alpha');
  });

  await t.test('settings return restores diagram, import and export tasks without reopening or querying', async () => {
    await b.click('#project-tab');
    await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("workflow")).click()');
    await b.waitFor('[...document.querySelectorAll("#files button")].some((button) => button.textContent.includes("diagrams"))');
    await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("diagrams")).click()');
    await b.waitFor('document.querySelector(\'[data-file="workflow/diagrams/flow.process"]\')');
    await b.click('[data-file="workflow/diagrams/flow.process"]');
    await b.waitFor('!document.querySelector("#diagram-viewer").hidden && document.querySelector("#work-task").dataset.task === "file"');
    await b.evaluate('window.__u4Frame=document.querySelector("#diagram-frame");window.__u4Frame.dataset.u4="kept"');
    const src = await b.evaluate<string>('document.querySelector("#diagram-frame").src');
    await b.click('#servers-tab');
    await b.click('#servers-return');
    await b.waitFor('!document.querySelector("#project-panel").hidden && !document.querySelector("#diagram-viewer").hidden');
    assert.equal(await b.evaluate('document.querySelector("#diagram-frame") === window.__u4Frame'), true);
    assert.equal(await b.evaluate('document.querySelector("#diagram-frame").dataset.u4'), 'kept');
    assert.equal(await b.evaluate('document.querySelector("#diagram-frame").src'), src);

    await b.click('#import-open');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && !document.querySelector("#dataset-import").hidden');
    await b.click('#servers-tab');
    await b.click('#servers-return');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "import" && !document.querySelector("#dataset-import").hidden');
    await b.click('#import-close');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "file" && !document.querySelector("#diagram-viewer").hidden');

    await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("datasets")).click()');
    await b.waitFor('document.querySelector(\'[data-file="datasets/dsDemo.js"]\')');
    await b.click('[data-file="datasets/dsDemo.js"]');
    await b.waitFor('!document.querySelector("#export-dataset").hidden && !document.querySelector("#export-dataset").disabled');
    await b.click('#export-dataset');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "export" && !document.querySelector("#dataset-export").hidden');
    await b.click('#servers-tab');
    await b.click('#servers-return');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "export" && !document.querySelector("#dataset-export").hidden');
    assert.deepEqual([exportLists, exportLoads], [0, 0], 'opening export and returning from settings must not prepare or read remotely');
    await b.click('#export-close');
    await b.waitFor('document.querySelector("#work-task").dataset.task === "file" && !document.querySelector("#code").hidden');
  });

  await t.test('narrow RM review and connection controls stay visible and clickable without horizontal overflow', async () => {
    await b.viewport(390, 844);
    if (await b.evaluate('document.querySelector("#context-summary").hidden') === false) await b.click('#context-toggle');
    await b.click('#rm-tab');
    await b.waitFor('!document.querySelector("#rm-panel").hidden');
    await prepare();
    for (const selector of ['#rmf-plan-close', '#rmf-execute']) await clickable(selector);
    await b.click('#rmf-plan-close');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=detail]") && !document.querySelector("#rmf-detail").hidden');
    for (const selector of ['#rmf-back', '#rmf-prepare']) await clickable(selector);
    await b.click('#servers-tab');
    await b.waitFor('!document.querySelector("#servers-panel").hidden');
    for (const selector of ['#servers-return', '#servers-kind-fluig', '#servers-kind-rm']) await clickable(selector);
    assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await b.screenshot('u4-rm-connections-mobile');
    await b.click('#servers-return');
    await b.waitFor('!document.querySelector("#rm-panel").hidden && !document.querySelector("#rmf-detail").hidden');
    assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    assert.deepEqual(b.nativePrompts(), []);
    await b.viewport(1440, 1000);
  });

  await t.test('a pending receipt recovers by status only; an uncertain receipt keeps the original target while selection changes', async () => {
    await selectRm('alpha');
    await prepare();
    const before = [writes, reads, lists];
    await b.evaluate('window.u4BaseFetch=window.fetch;window.u4ExecutePosts=0;window.u4StatusGets=0;window.fetch=async(...args)=>{if(String(args[0]).includes("/api/rm/sentences/status"))window.u4StatusGets++;if(args[0]==="/api/rm/sentences/execute"){window.u4ExecutePosts++;const response=await window.u4BaseFetch(...args);return{ok:response.ok,status:response.status,json:async()=>{throw new TypeError("synthetic interrupted execute body")}}}return window.u4BaseFetch(...args)}');
    await b.confirmAction(() => b.click('#rmf-execute'));
    await verified();
    assert.deepEqual([writes, reads], [before[0]! + 1, before[1]! + 2]);
    assert.equal(lists, before[2]);
    assert.equal(await b.evaluate('window.u4ExecutePosts'), 1);
    assert.equal(await b.evaluate('window.u4StatusGets'), 1);
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /alpha.*alpha\.invalid/);
    assert.equal(await b.evaluate('document.querySelector("#rm-receipt-open").hidden'), false);
    const afterRecovery = [writes, reads, lists];
    await b.click('#project-tab');
    await b.click('#servers-tab');
    await b.click('#operations-open');
    await b.waitFor('!document.querySelector("#operations-panel").hidden');
    await b.click('#rm-receipt-open');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=receipt]") && document.querySelector("#rmf-receipt").dataset.state === "verified"');
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /alpha.*alpha\.invalid/);
    assert.equal(await b.evaluate('window.u4ExecutePosts'), 1);
    assert.deepEqual([writes, reads, lists], afterRecovery);
    await b.evaluate('window.fetch=window.u4BaseFetch');

    writeFileSync(local, sql('00.ONE', 'SELECT 8 AS VALOR'));
    await selectRm('alpha');
    failAfterWrite = true;
    await prepare();
    await b.confirmAction(() => b.click('#rmf-execute'));
    await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "uncertain" && document.querySelector(".viewer[data-rmf-task=receipt]")');
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /alpha.*alpha\.invalid/);
    assert.equal(await b.evaluate('document.querySelector("#rmf-receipt-kind").textContent'), 'Resultado incerto');
    const afterUncertain = [writes, reads, lists];
    await selectRm('beta');
    await b.waitFor('document.querySelector("#summary-rm-name").textContent === "beta" && document.querySelector("#summary-rm-address").textContent.includes("beta.invalid")');
    assert.equal(await b.evaluate('document.querySelector("#rmf-prepare").disabled'), true);
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /alpha.*alpha\.invalid/);
    await b.click('#project-tab');
    await b.click('#servers-tab');
    await b.click('#operations-open');
    await b.waitFor('!document.querySelector("#operations-panel").hidden');
    await b.click('#rm-receipt-open');
    await b.waitFor('document.querySelector(".viewer[data-rmf-task=receipt]") && document.querySelector("#rmf-receipt").dataset.state === "uncertain"');
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /alpha.*alpha\.invalid/);
    assert.deepEqual([writes, reads, lists], afterUncertain);
    assert.equal(await b.evaluate('document.body.textContent.includes("fixture-rm-password")'), false);
    failAfterWrite = false;
  });
});
