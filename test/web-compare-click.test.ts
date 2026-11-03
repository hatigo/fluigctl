import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

test('one native pointer click starts comparison after selecting a server, including re-comparison from a scrolled diff', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 90000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'compare-click-')), root = join(home, 'project'), configFile = join(home, 'config/servers.json');
  mkdirSync(join(root, 'datasets'), { recursive: true }); mkdirSync(join(home, 'config'));
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  const server = { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic-user', companyId: 1, userCode: 'fixture', passwordEnv };
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { first: server, second: server } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), `export ${passwordEnv}='synthetic-password'\n`, { mode: 0o600 });
  const code = Array.from({ length: 500 }, (_, i) => `line${i}\n`).join('');
  writeFileSync(join(root, 'datasets/dsClick.js'), code);
  let lists = 0, loads = 0;
  const app = await startWebApp(root, { servers: { configFile }, catalog: { datasets: {
    list: async () => { lists++; return ['dsClick']; },
    load: async () => { loads++; return { tipo: 'CUSTOM', impl: code.replace('line250', 'changed250') }; },
  } } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => { await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await (process.env['FLUIGCTL_WEB_COMPARE_BRAVE'] === '1' ? braveBrowser : webBrowser)(t, home, app.url);
  const b = browser;
  await b.waitFor('document.querySelector("#files button")');
  await b.evaluate('[...document.querySelectorAll("#files button")].find(button=>button.textContent.includes("datasets")).click()');
  await b.waitFor(`document.querySelector('[data-file="datasets/dsClick.js"]')`);
  await b.click('[data-file="datasets/dsClick.js"]');
  await b.waitFor('!document.querySelector("#compare-dataset").hidden');
  await b.click('#compare-dataset');
  await b.waitFor('document.querySelector("#catalog-server option[value=first]") && !document.querySelector("#catalog-server").disabled');
  for (const width of [1440, 320]) {
    await b.viewport(width, 1000);
    await b.evaluate('document.querySelector("#catalog-server").focus()');
    await b.key('\uE015'); // ArrowDown: native select, no synthetic change dispatch.
    // Selection now has a backend acknowledgement. Test the first enabled click,
    // not a click on the intentionally disabled control during context loading.
    await b.waitFor('!document.querySelector("#catalog-query").disabled && document.querySelector("#catalog-source").getAttribute("aria-busy") === "false"');
    const before = { lists, loads };
    await b.click('#catalog-query');
    assert.equal(await b.evaluate('document.querySelector("#confirmation-dialog").open'), false);
    await b.waitFor('!document.querySelector("#code-diff").hidden && !document.querySelector("#catalog-query").disabled');
    assert.deepEqual([lists, loads], [before.lists + 1, before.loads + 1]);
    await b.click('#diff-change');
    await b.click('#catalog-query');
    await b.waitFor('!document.querySelector("#code-diff").hidden && !document.querySelector("#catalog-query").disabled');
    assert.deepEqual([lists, loads], [before.lists + 2, before.loads + 2]);
  }
});
