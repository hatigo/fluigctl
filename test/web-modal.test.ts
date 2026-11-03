import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { braveBrowser } from './helpers/web-brave-browser.js';

test('Brave: app publication modal, keyboard cancellation and one confirmed synthetic update', { skip: process.env['FLUIGCTL_WEB_COMPARE_BRAVE'] !== '1', timeout: 60_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-modal-')), root = join(home, 'project'), configFile = join(home, 'config/servers.json');
  mkdirSync(join(root, 'datasets'), { recursive: true }); mkdirSync(join(home, 'config'));
  writeFileSync(join(root, 'datasets/dsOne.js'), 'local fixture\n');
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { fixture: { host: 'example.invalid', port: 443, ssl: true, username: 'fake-login', companyId: 1, userCode: 'fake', passwordEnv } } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), `export ${passwordEnv}='fake-password'\n`, { mode: 0o600 });
  let source = 'remote fixture\n', writes = 0;
  const app = await startWebApp(root, { servers: { configFile }, exports: { backupDirectory: join(home, 'backups'), datasets: {
    list: async () => ['dsOne'], load: async () => ({ tipo: 'CUSTOM', impl: source, description: '<img src=x onerror=evil>' }),
    connect: async () => ({ update: async (_id, _description, code) => { writes++; source = code; } }),
  } } });
  let browser: Awaited<ReturnType<typeof braveBrowser>> | undefined;
  t.after(async () => { await browser?.close(); await app.close(); rmSync(home, { recursive: true, force: true }); });
  browser = await braveBrowser(t, home, app.url); const b = browser;
  await b.waitFor('document.querySelector("#files button")');
  await b.evaluate('[...document.querySelectorAll("#files button")].find(b=>b.textContent.includes("datasets")).click()');
  await b.waitFor('document.querySelector(\'[data-file="datasets/dsOne.js"]\')');
  await b.click('[data-file="datasets/dsOne.js"]'); await b.waitFor('!document.querySelector("#export-dataset").hidden && !document.querySelector("#reload-file").disabled');
  await b.evaluate('(()=>{const f=document.querySelector("#catalog-server");f.value="fixture";f.dispatchEvent(new Event("change"))})()');
  await b.waitFor('!document.querySelector("#catalog-server").disabled');
  await b.click('#export-dataset'); await b.waitFor('!document.querySelector("#export-prepare").disabled');
  await b.click('#export-prepare'); await b.waitFor('!document.querySelector("#export-execute").disabled');
  for (const width of [320, 390, 1440]) {
    await b.viewport(width, 900);
    await b.click('#export-execute'); await b.waitFor('document.querySelector("#confirmation-dialog").open');
    assert.equal(await b.evaluate('document.activeElement.id'), 'confirmation-cancel');
    assert.equal(await b.evaluate('document.querySelector("#confirmation-dialog").matches(":modal") && document.documentElement.scrollWidth <= innerWidth'), true);
    await b.key('\uE007'); await b.waitFor('!document.querySelector("#confirmation-dialog").open');
    assert.equal(writes, 0); assert.equal(await b.evaluate('document.activeElement.id'), 'export-execute');
  }
  await b.click('#export-execute'); await b.waitFor('document.querySelector("#confirmation-dialog").open');
  await b.key('\uE00C'); await b.waitFor('!document.querySelector("#confirmation-dialog").open'); assert.equal(writes, 0);
  const modal = await b.confirmAction(() => b.click('#export-execute'));
  assert.match(modal.message, /fake-login/); assert.ok(modal.message.includes(root));
  await b.waitFor('document.querySelector("#export-status").dataset.tone === "success"');
  assert.equal(writes, 1); assert.equal(source, 'local fixture\n');
  assert.deepEqual(b.nativePrompts(), []);
  assert.equal(await b.evaluate('Boolean(document.querySelector("#export-description img, #confirmation-dialog img"))'), false);
});
