import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sentencasDoXml, type Sentenca } from '../src/rm/sentenca.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

const sql = (code = '00.ONE', select = 'SELECT 1 AS VALOR') => `-- codigo: ${code}\n-- titulo: Fixture ${code}\n-- campo: VALOR System.Int32\n\n${select}\n`;

test('RM browser: context invalidation and receipt-only recovery', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 120_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rm-ui-')), root = join(home, 'project'), other = join(home, 'other'), config = join(home, 'config');
  for (const path of [root, other]) mkdirSync(join(path, 'sentencas'), { recursive: true });
  mkdirSync(config);
  const file = join(root, 'sentencas/00.ONE.sql');
  writeFileSync(file, sql()); writeFileSync(join(root, 'sentencas/00.NEW.sql'), sql('00.NEW'));
  writeFileSync(join(other, 'sentencas/00.OTHER.sql'), sql('00.OTHER'));
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  const server = { url: 'https://alpha.invalid/wsDataServer', username: 'fake-user', passwordEnv };
  const configFile = join(config, 'rm.json'), envFile = join(config, 'env');
  writeFileSync(configFile, JSON.stringify({ version: 1, rms: { alpha: server, beta: { ...server, passwordEnv: passwordEnv + '_BETA', url: 'https://beta.invalid/wsDataServer' }, production: { ...server, passwordEnv: passwordEnv + '_PROD', url: 'https://production.invalid/wsDataServer', prod: true } } }), { mode: 0o600 });
  writeFileSync(envFile, [passwordEnv, passwordEnv + '_BETA', passwordEnv + '_PROD'].map(name => `export ${name}='fake-rm-password'\n`).join(''), { mode: 0o600 });
  const initialConfig = readFileSync(configFile), initialEnv = readFileSync(envFile);
  let writes = 0, reads = 0, lists = 0, probes = 0, failAfterWrite = false, clockOffset = 0;
  let gate: { entered: Promise<void>; started(): void; promise: Promise<void>; release(): void } | undefined;
  const releases: Array<() => void> = [];
  const pause = () => {
    let started!: () => void, release!: () => void;
    gate = { entered: new Promise<void>(r => { started = r; }), started: () => started(), promise: new Promise<void>(r => { release = r; }), release: () => release() };
    releases.push(gate.release);
    return gate;
  };
  const stored = new Map<string, { sentenca: Sentenca; xml: string }>();
  const app = await startWebApp(root, { servers: { configFile: join(config, 'servers.json') }, rm: {
    servers: { directory: config, probe: async () => { probes++; return { ok: true, consultas: 0 }; } },
    sentences: { now: () => Date.now() + clockOffset, backupDirectory: join(home, 'backups'), client: (rm) => ({
      listar: async () => { lists++; return [...stored.entries()].filter(([k]) => k.startsWith(rm.url + '|')).map(([, { sentenca: s }]) => ({ codigo: s.codigo, coligada: s.coligada, aplicacao: s.aplicacao, titulo: s.titulo })); },
      ler: async (_col, _app, code) => { reads++; return stored.get(rm.url + '|' + code); },
      executar: async () => ({ colunas: [], linhas: [], tempoMs: 0 }),
      gravar: async (_col, _app, xml) => { writes++; if (gate) { const pending = gate; gate = undefined; pending.started(); await pending.promise; } const s = sentencasDoXml(xml)[0]!; stored.set(rm.url + '|' + s.codigo, { sentenca: s, xml }); if (failAfterWrite) throw new Error('fake-rm-password'); return `0;T;${s.codigo}`; },
    }) },
  } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => { releases.forEach(release => release()); await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await (process.env['FLUIGCTL_WEB_RM_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url); const b = browser;
  const fill = (id: string, value: string) => b.evaluate(`(()=>{const f=document.getElementById(${JSON.stringify(id)});f.value=${JSON.stringify(value)};f.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const select = async (name: string) => { await b.evaluate(`(()=>{const f=document.querySelector('#rmf-server');f.value=${JSON.stringify(name)};f.dispatchEvent(new Event('change'))})()`); };
  const open = async (code = '00.ONE') => {
    await b.waitFor(`document.querySelector('#rmf-locals [data-code="${code}"]') && !document.querySelector('#rmf-server').disabled`);
    await b.click(`#rmf-locals [data-code="${code}"]`);
    await b.waitFor('!document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
  };
  const prepare = async (code = '00.ONE') => { await open(code); await b.click('#rmf-prepare'); await b.waitFor('!document.querySelector("#rmf-execute").hidden && !document.querySelector("#rmf-execute").disabled'); };
  const verified = () => b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "verified" && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
  const changeProject = async (path: string) => { await b.click('#context-open'); await fill('context-folder', path); await b.confirmAction(() => b.click('#context-folder-submit')); await b.waitFor(`document.querySelector('#context-project').value === ${JSON.stringify(path)} && !document.querySelector('#context-project').disabled`); };
  const delayResponse = (suffix: string) => b.evaluate(`window.originalRmFetch=window.fetch;window.releaseRmResponse=null;window.rmHeldOnce=false;window.rmHeldDone=false;window.fetch=async(...args)=>{const response=await window.originalRmFetch(...args);if(String(args[0]).endsWith(${JSON.stringify(suffix)})&&!window.rmHeldOnce){window.rmHeldOnce=true;return{ok:response.ok,status:response.status,json:async()=>{const body=await response.json();await new Promise(resolve=>{window.releaseRmResponse=resolve;document.body.dataset.rmHeld='ready'});window.rmHeldDone=true;document.body.dataset.rmHeld='done';return body}}}return response}`);
  const releaseResponse = async () => { await b.evaluate('window.fetch=window.originalRmFetch;window.releaseRmResponse()'); await b.waitFor('window.rmHeldDone'); await b.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))', true); };
  await b.waitFor('!document.querySelector("#context-project").disabled'); await b.click('#rm-tab');
  await b.waitFor('!document.querySelector("#rmf-server").disabled && document.querySelector("#rmf-locals button")');
  assert.equal(await b.evaluate('document.querySelector("#rmf-server").value'), '', 'nenhum RM vem pré-selecionado');
  await select('alpha'); await b.waitFor('!document.querySelector("#rmf-server").disabled && document.querySelector("#rmf-server").value === "alpha"');

  await t.test('Fluig/RM server tabs use roving keys; connection testing requires a modal and clears its password', async () => {
    await b.click('#servers-tab'); await b.click('#servers-kind-rm');
    await b.waitFor('document.querySelector(\'#rms-list [data-server="alpha"]\') && !document.querySelector("#rms-refresh").disabled');
    await b.key('\uE011'); assert.equal(await b.evaluate('document.activeElement.id'), 'servers-kind-fluig');
    await b.key('\uE010'); assert.equal(await b.evaluate('document.activeElement.id'), 'servers-kind-rm');
    assert.equal(probes, 0); await b.click('#rms-list [data-server="alpha"]'); await fill('rms-password', 'temporary-fixture-password');
    await b.click('#rms-test'); await b.waitFor('document.querySelector("#confirmation-dialog").open');
    await b.key('\uE007'); await b.waitFor('!document.querySelector("#confirmation-dialog").open'); assert.equal(probes, 0);
    await b.confirmAction(() => b.click('#rms-test')); await b.waitFor('document.querySelector("#rms-status").dataset.tone === "success" && !document.querySelector("#rms-test").disabled');
    assert.equal(probes, 1); assert.equal(await b.evaluate('document.querySelector("#rms-password").value'), '');
    assert.equal(await b.evaluate('document.querySelector("#rms-draft").hidden'), true);
    await b.click('#rms-cancel'); assert.equal(await b.evaluate('document.querySelector("#confirmation-dialog").open'), false);
    await b.click('#rm-tab');
    assert.deepEqual(readFileSync(configFile), initialConfig); assert.deepEqual(readFileSync(envFile), initialEnv);
  });
  await t.test('switching RM invalidates the open confirmation instead of publishing to its old destination', async () => {
    assert.equal(lists + reads + writes, 0, 'opening the RM area is metadata-only');
    await prepare(); await b.click('#rmf-execute'); await b.waitFor('document.querySelector("#confirmation-dialog").open');
    await select('beta'); // Models an asynchronous selection change while the modal is open.
    await b.click('#confirmation-accept');
    await b.waitFor('!document.querySelector("#confirmation-dialog").open && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
    assert.equal(writes, 0, 'an invalidated modal must never publish to its old RM');
    assert.equal(await b.evaluate('document.querySelector("#rmf-plan").hidden && document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-diff").hidden'), true);
    await select('alpha');
  });
  await t.test('late catalog/read/prepare responses cannot resurrect an old RM or retarget a second request', async () => {
    for (const suffix of ['/list', '/read', '/prepare']) {
      if (suffix === '/prepare') await open();
      await delayResponse(suffix);
      await b.click(suffix === '/list' ? '#rmf-list' : suffix === '/read' ? '#rmf-locals [data-code="00.ONE"]' : '#rmf-prepare');
      await b.waitFor('typeof window.releaseRmResponse === "function"');
      await select('beta'); await releaseResponse();
      assert.equal(await b.evaluate('document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-plan").hidden && document.querySelector("#rmf-count").textContent === "0"'), true);
      assert.equal(writes, 0); await select('alpha');
    }
    await delayResponse('/local'); const before = reads;
    await b.click('#rmf-locals [data-code="00.ONE"]'); await b.waitFor('typeof window.releaseRmResponse === "function"');
    await select('beta'); await releaseResponse(); assert.equal(reads, before, 'late local response must not start a remote read in the new RM'); await select('alpha');
  });
  await t.test('late server metadata cannot silently restore a previous selection', async () => {
    await delayResponse('/api/rm/servers'); await b.click('#rm-tab'); await b.waitFor('typeof window.releaseRmResponse === "function"');
    await select('beta'); await releaseResponse();
    assert.equal(await b.evaluate('document.querySelector("#rmf-server").value'), 'beta'); await select('alpha');
  });
  await t.test('project changes clear source, catalog, diff and plans and do not revive delayed local listings', async () => {
    await prepare();
    await delayResponse('tree?path=sentencas'); await b.click('#rmf-local-refresh'); await b.waitFor('typeof window.releaseRmResponse === "function"');
    await changeProject(other);
    assert.equal(await b.evaluate('document.querySelector("#rmf-server").value'), '');
    await b.waitFor('document.querySelector(\'#rmf-locals [data-code="00.OTHER"]\')');
    await releaseResponse();
    assert.equal(await b.evaluate('document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-plan").hidden && !document.querySelector(\'#rmf-locals [data-code="00.ONE"]\')'), true);
    const before = reads; await open('00.OTHER');
    assert.equal(reads, before, 'opening locally without a selected RM must not query any RM');
    assert.equal(await b.evaluate('document.querySelector("#rmf-prepare").hidden'), true);
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-state").textContent'), /sem RM selecionado/);
    await changeProject(root); await select('alpha');
  });
  await t.test('creation: keyboard cancellation, expiration during modal and one confirmed synthetic write', async () => {
    await prepare('00.NEW'); await b.click('#rmf-execute'); await b.waitFor('document.querySelector("#confirmation-dialog").open');
    assert.equal(await b.evaluate('document.activeElement.id'), 'confirmation-cancel'); await b.key('\uE00C'); assert.equal(writes, 0);
    await b.click('#rmf-execute'); await b.waitFor('document.querySelector("#confirmation-dialog").open');
    await b.evaluate('window.rmClock=Date.now;Date.now=()=>window.rmClock()+360000'); await b.click('#confirmation-accept'); await b.evaluate('Date.now=window.rmClock');
    assert.equal(writes, 0); assert.equal(await b.evaluate('document.querySelector("#rmf-plan").hidden'), true);
    await prepare('00.NEW');
    const confirmation = await b.confirmAction(() => b.click('#rmf-execute')); assert.match(confirmation.message, /Criar[\s\S]*alpha/); assert.ok(confirmation.message.includes(root));
    await verified(); assert.equal(writes, 1);
    assert.equal(await b.evaluate('Boolean(sessionStorage.getItem("fluigctl-rm-operation"))'), false);
    for (const width of [320, 390, 1440]) {
      await b.viewport(width, 900); await b.screenshot('rm-created-' + width);
      assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, await b.evaluate('JSON.stringify([...document.querySelectorAll("body *")].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().right>innerWidth+1).slice(0,15).map(e=>({tag:e.tagName,id:e.id,class:e.className,right:e.getBoundingClientRect().right,width:e.clientWidth})))'));
    }
  });
  await t.test('update and a lost response body recover only the receipt, without automatic list/read or another write', async () => {
    await prepare(); await b.confirmAction(() => b.click('#rmf-execute')); await verified();
    writeFileSync(file, sql('00.ONE', 'SELECT 2 AS VALOR'));
    await prepare(); const before = [writes, reads, lists];
    await b.evaluate('window.beforeLostRmFetch=window.fetch;window.rmExecutePosts=0;window.rmStatusGets=0;window.fetch=async(...args)=>{const r=await window.beforeLostRmFetch(...args);if(String(args[0]).includes("/api/rm/sentences/status"))window.rmStatusGets++;if(args[0]==="/api/rm/sentences/execute"){window.rmExecutePosts++;return{ok:true,json:async()=>{throw new TypeError("fake body interrupted")}}}return r}');
    await b.confirmAction(() => b.click('#rmf-execute')); await verified();
    assert.deepEqual([writes, reads, lists], [before[0]! + 1, before[1]! + 2, before[2]!]);
    assert.equal(await b.evaluate('window.rmExecutePosts'), 1); assert.equal(await b.evaluate('window.rmStatusGets'), 1);
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-backup").textContent'), /backups/);
    await b.evaluate('window.fetch=window.beforeLostRmFetch');
  });
  await t.test('a file without campos lets the RM deduce them: no warning, equal to the RM, and the plan says so', async () => {
    const campos = join(root, 'sentencas/00.CAMPOS.sql');
    writeFileSync(campos, sql('00.CAMPOS'));
    await b.click('#rmf-local-refresh'); await prepare('00.CAMPOS'); await b.confirmAction(() => b.click('#rmf-execute')); await verified();
    writeFileSync(campos, sql('00.CAMPOS').replace(/^-- campo:.*\n/m, ''));
    await b.evaluate('[...document.querySelectorAll("button")].find((x) => /Voltar à lista/.test(x.textContent) && x.offsetParent).click()'); await b.click('#rmf-local-refresh'); await open('00.CAMPOS');
    assert.equal(await b.evaluate('document.querySelector("#rmf-note").hidden'), true);
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-state").textContent'), /Igual ao RM/);
    writeFileSync(campos, sql('00.CAMPOS', 'SELECT 2 AS VALOR').replace(/^-- campo:.*\n/m, ''));
    await b.evaluate('[...document.querySelectorAll("button")].find((x) => /Voltar à lista/.test(x.textContent) && x.offsetParent).click()'); await b.click('#rmf-local-refresh'); await open('00.CAMPOS');
    await b.click('#rmf-prepare'); await b.waitFor('!document.querySelector("#rmf-execute").hidden');
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-plan-text").textContent'), /o RM os deduz do SELECT/);
    await b.click('#rmf-plan-close'); await b.evaluate('[...document.querySelectorAll("button")].find((x) => /Voltar à lista/.test(x.textContent) && x.offsetParent).click()');
  });
  await t.test('a failed status lookup keeps the operation pending until explicit receipt recovery', async () => {
    writeFileSync(file, sql('00.ONE', 'SELECT 5 AS VALOR')); await prepare(); const before = [writes, reads, lists];
    await b.evaluate('window.statusFailureFetch=window.fetch;window.failNextRmStatus=true;window.fetch=async(...args)=>{if(String(args[0]).includes("/api/rm/sentences/status")&&window.failNextRmStatus){window.failNextRmStatus=false;throw new TypeError("fake status outage")}const r=await window.statusFailureFetch(...args);if(args[0]==="/api/rm/sentences/execute")return{ok:true,json:async()=>{throw new TypeError("fake interrupted body")}};return r}');
    await b.confirmAction(() => b.click('#rmf-execute')); await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "unknown" && !document.querySelector("#rmf-recover").disabled');
    assert.equal(await b.evaluate('document.querySelector("#context-open").disabled && Boolean(sessionStorage.getItem("fluigctl-rm-operation"))'), true);
    await b.click('#rmf-recover'); await verified(); assert.deepEqual([writes, reads, lists], [before[0]! + 1, before[1]! + 2, before[2]!]);
    await b.evaluate('window.fetch=window.statusFailureFetch');
  });
  await t.test('a dropped request with prepared status is not replayed or mistaken for a terminal failure', async () => {
    writeFileSync(file, sql('00.ONE', 'SELECT 6 AS VALOR')); await prepare(); const before = [writes, reads, lists];
    await b.evaluate('window.unsentRmFetch=window.fetch;window.fetch=(...args)=>args[0]==="/api/rm/sentences/execute"?Promise.reject(new TypeError("fake request never sent")):window.unsentRmFetch(...args)');
    await b.confirmAction(() => b.click('#rmf-execute')); await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "prepared" && !document.querySelector("#rmf-recover").disabled');
    assert.equal(await b.evaluate('document.querySelector("#context-open").disabled && Boolean(sessionStorage.getItem("fluigctl-rm-operation"))'), true);
    clockOffset = 300001; await b.click('#rmf-recover'); await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "failed" && !document.querySelector("#context-open").disabled');
    assert.equal(await b.evaluate('document.querySelector("#rmf-receipt-kind").textContent'), 'Não enviado');
    clockOffset = 0; await b.evaluate('window.fetch=window.unsentRmFetch'); assert.deepEqual([writes, reads, lists], before);
    assert.equal(await b.evaluate('Boolean(sessionStorage.getItem("fluigctl-rm-operation"))'), false);
  });
  await t.test('production is blocked before remote calls and offers terminal commands', async () => {
    await select('production'); await open(); const before = [writes, reads, lists]; await b.click('#rmf-prepare');
    await b.waitFor('!document.querySelector("#rmf-command").hidden'); assert.deepEqual([writes, reads, lists], before);
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-command").textContent'), /--dry-run/);
    assert.equal(await b.evaluate('document.querySelector("#rmf-execute").hidden'), true); await select('alpha');
  });
  await t.test('an executing receipt stays pending through a lost response and reload; status reads never dispatch again', async () => {
    writeFileSync(file, sql('00.ONE', 'SELECT 3 AS VALOR')); await prepare(); const before = [writes, reads, lists]; const pending = pause();
    await b.evaluate('window.pendingRmFetch=window.fetch;window.fetch=(...args)=>{const request=window.pendingRmFetch(...args);return args[0]==="/api/rm/sentences/execute"?new Promise((resolve,reject)=>{window.rejectRmExecute=reject;request.then(resolve,reject)}):request}');
    await b.confirmAction(() => b.click('#rmf-execute')); await pending.entered;
    await b.evaluate('window.rejectRmExecute(new TypeError("fake connection lost"))');
    await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "executing" && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
    assert.equal(await b.evaluate('document.querySelector("#context-project").disabled && document.querySelector("#rmf-server").disabled && document.querySelector("#rmf-execute").hidden'), true);
    await b.click('#rmf-recover'); await b.waitFor('!document.querySelector("#rmf-recover").disabled'); assert.equal(writes, before[0]! + 1);
    assert.equal(b.nativePrompts().length, 0, 'all RM confirmations so far must be application modals');
    await b.reload(); await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "executing"'); await b.click('#rm-tab');
    assert.equal(await b.evaluate('document.querySelector("#context-open").disabled'), true);
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /alpha.*alpha.invalid/);
    pending.release(); await b.click('#rmf-recover'); await verified();
    assert.deepEqual([writes, reads, lists], [before[0]! + 1, before[1]! + 2, before[2]!]);
    assert.equal(await b.evaluate('Boolean(sessionStorage.getItem("fluigctl-rm-operation"))'), false);
    await b.click('#rm-tab'); await b.waitFor('!document.querySelector("#rmf-server").disabled'); await select('alpha');
  });
  await t.test('uncertain writes remain blocked across project changes and reload, with original receipt target', async () => {
    writeFileSync(file, sql('00.ONE', 'SELECT 4 AS VALOR')); await prepare(); failAfterWrite = true;
    await b.confirmAction(() => b.click('#rmf-execute')); await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "uncertain" && !document.querySelector("#context-project").disabled');
    const before = [writes, reads, lists]; await changeProject(other); await select('beta'); await open('00.OTHER');
    assert.equal(await b.evaluate('document.querySelector("#rmf-prepare").disabled'), true);
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /alpha.*alpha.invalid/);
    await b.reload(); await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "uncertain"'); await b.click('#rm-tab');
    assert.equal(await b.evaluate('document.querySelector("#rmf-prepare").disabled'), true);
    assert.equal(writes, before[0]); assert.equal(lists, before[2]);
    assert.ok(!String(await b.evaluate('document.body.textContent')).includes('fake-rm-password'));
    assert.deepEqual(readFileSync(configFile), initialConfig); assert.deepEqual(readFileSync(envFile), initialEnv);
  });
});
