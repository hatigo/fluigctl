import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sentencasDoXml, type Sentenca } from '../src/rm/sentenca.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

const sql = (code = '00.ONE') => `-- codigo: ${code}\n-- titulo: Fixture ${code}\n-- campo: VALOR System.Int32\n\nSELECT 1 AS VALOR\n`;

test('RM reload: a retained operation with an unavailable status stays reachable and recovers by explicit status only', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 120_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rm-reload-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(join(root, 'sentencas'), { recursive: true });
  mkdirSync(config);
  writeFileSync(join(root, 'sentencas/00.ONE.sql'), sql());
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  writeFileSync(join(config, 'rm.json'), JSON.stringify({
    version: 1,
    rms: { alpha: { url: 'https://alpha.invalid/wsDataServer', username: 'fake-user', passwordEnv } },
  }), { mode: 0o600 });
  writeFileSync(join(config, 'env'), `export ${passwordEnv}='fake-rm-password'\n`, { mode: 0o600 });

  let writes = 0, reads = 0, lists = 0;
  let gate: { entered: Promise<void>; started(): void; promise: Promise<void>; release(): void } | undefined;
  const pause = () => {
    let started!: () => void, release!: () => void;
    const waiting = {
      entered: new Promise<void>((resolve) => { started = resolve; }),
      promise: new Promise<void>((resolve) => { release = resolve; }),
      started: () => started(),
      release: () => release(),
    };
    gate = waiting;
    return waiting;
  };
  const stored = new Map<string, { sentenca: Sentenca; xml: string }>();
  const app = await startWebApp(root, { rm: {
    servers: { directory: config },
    sentences: { backupDirectory: join(home, 'backups'), client: (rm) => ({
      listar: async () => {
        lists++;
        return [...stored.entries()].filter(([key]) => key.startsWith(rm.url + '|')).map(([, { sentenca }]) => ({ codigo: sentenca.codigo, coligada: sentenca.coligada, aplicacao: sentenca.aplicacao, titulo: sentenca.titulo }));
      },
      ler: async (_col: number, _app: string, code: string) => {
        reads++;
        return stored.get(rm.url + '|' + code);
      },
      executar: async () => ({ colunas: [], linhas: [], tempoMs: 0 }),
      gravar: async (_col: number, _app: string, xml: string) => {
        writes++;
        if (gate) {
          const pending = gate;
          gate = undefined;
          pending.started();
          await pending.promise;
        }
        const sentenca = sentencasDoXml(xml)[0]!;
        stored.set(rm.url + '|' + sentenca.codigo, { sentenca, xml });
        return `0;T;${sentenca.codigo}`;
      },
    }) },
  } });

  // Transparent reverse proxy: only the first status request after the synthetic
  // reload is failed. The app keeps its real origin checks and routing.
  const target = new URL(app.url);
  let failStatusOnce = false, executePosts = 0, statusRequests = 0;
  const proxy = createServer((incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', target.origin);
    if (url.pathname === '/api/rm/sentences/status') {
      statusRequests++;
      if (failStatusOnce) {
        failStatusOnce = false;
        outgoing.writeHead(503, { 'content-type': 'application/json' });
        outgoing.end(JSON.stringify({ error: 'synthetic status outage' }));
        return;
      }
    }
    if (incoming.method === 'POST' && url.pathname === '/api/rm/sentences/execute') executePosts++;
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
    gate?.release();
    await browser?.close();
    await new Promise<void>((resolve) => { proxy.close(() => resolve()); proxy.closeAllConnections(); });
    await app.close();
    rmSync(home, { recursive: true, force: true });
  });
  browser = await (process.env['FLUIGCTL_WEB_RM_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, proxyUrl);
  const b = browser;

  const open = async (code = '00.ONE') => {
    await b.waitFor(`document.querySelector('#rmf-locals [data-code="${code}"]') && !document.querySelector('#rmf-server').disabled`);
    await b.click(`#rmf-locals [data-code="${code}"]`);
    await b.waitFor('!document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
  };
  const prepare = async () => {
    await open();
    await b.click('#rmf-prepare');
    await b.waitFor('!document.querySelector("#rmf-execute").hidden && !document.querySelector("#rmf-execute").disabled');
  };

  await b.waitFor('!document.querySelector("#context-project").disabled');
  await b.click('#rm-tab');
  await b.waitFor('!document.querySelector("#rmf-server").disabled && document.querySelector("#rmf-locals button")');
  assert.equal(await b.evaluate('document.querySelector("#rmf-server").value'), '', 'nenhum RM vem pré-selecionado');
  await b.evaluate(`(()=>{const field=document.querySelector('#rmf-server');field.value='alpha';field.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await b.waitFor('!document.querySelector("#rmf-server").disabled && document.querySelector("#rmf-server").value === "alpha"');
  await prepare();

  const pending = pause();
  await b.evaluate('window.reloadBaseFetch=window.fetch;window.fetch=(...args)=>{const request=window.reloadBaseFetch(...args);if(args[0]==="/api/rm/sentences/execute")return new Promise((resolve,reject)=>{window.rejectReloadExecute=reject;request.then(resolve,reject)});return request}');
  await b.confirmAction(() => b.click('#rmf-execute'));
  await pending.entered;
  await b.evaluate('window.rejectReloadExecute(new TypeError("synthetic interrupted execute body"))');
  await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "executing" && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
  const retained = JSON.parse(await b.evaluate<string>('sessionStorage.getItem("fluigctl-rm-operation")')) as { operation: string };
  assert.match(retained.operation, /^[a-f0-9]{32}$/);

  failStatusOnce = true;
  await b.reload();
  await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "unknown"');
  assert.equal(await b.evaluate('document.querySelector("#rm-receipt-open").hidden'), false, 'the retained operation must keep the receipt entry reachable');
  assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /Alvo indisponível/);
  assert.doesNotMatch(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /alpha\.invalid/, 'an unavailable receipt must not borrow the current RM as its destination');
  assert.equal(await b.evaluate('document.querySelector("#rmf-recover").hidden'), false);
  assert.equal(await b.evaluate('document.querySelector("#rmf-receipt-back").disabled'), true);
  assert.equal(await b.evaluate('JSON.parse(sessionStorage.getItem("fluigctl-rm-operation")).operation'), retained.operation);

  const beforeNavigation = { writes, reads, lists, executePosts, statusRequests };
  await b.click('#project-tab');
  await b.click('#servers-tab');
  await b.click('#operations-open');
  await b.waitFor('!document.querySelector("#operations-panel").hidden');
  await b.click('#rm-receipt-open');
  await b.waitFor('document.querySelector(".viewer[data-rmf-task=receipt]") && document.querySelector("#rmf-receipt").dataset.state === "unknown"');
  assert.equal(await b.evaluate('document.querySelector("#rm-receipt-open").hidden'), false);
  assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /Alvo indisponível/);
  assert.deepEqual({ writes, reads, lists, executePosts, statusRequests }, beforeNavigation, 'navigating and reopening must not POST, read the RM or query status');

  await b.click('#rmf-recover');
  await b.waitFor('document.querySelector("#rmf-receipt").dataset.state === "executing" && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
  assert.match(await b.evaluate<string>('document.querySelector("#rmf-receipt-target").textContent'), /alpha.*alpha\.invalid/);
  assert.equal(executePosts, beforeNavigation.executePosts, 'recovery must never resend execute');
  assert.deepEqual([writes, reads, lists], [beforeNavigation.writes, beforeNavigation.reads, beforeNavigation.lists]);
  assert.equal(statusRequests, beforeNavigation.statusRequests + 1);

  pending.release();
  for (let attempt = 0; attempt < 20; attempt++) {
    await b.click('#rmf-recover');
    await b.waitFor('(document.querySelector("#rmf-receipt").dataset.state === "executing" || document.querySelector("#rmf-receipt").dataset.state === "verified") && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
    if (await b.evaluate('document.querySelector("#rmf-receipt").dataset.state === "verified"')) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(await b.evaluate('document.querySelector("#rmf-receipt").dataset.state'), 'verified');
  assert.equal(await b.evaluate('sessionStorage.getItem("fluigctl-rm-operation") === null'), true);
  assert.equal(executePosts, beforeNavigation.executePosts);
});
