import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

const FORM = '<html><head></head><body><form><label>Nome</label><input name="nome" placeholder="antigo"></form></body></html>\n';

test('Visualizar abre o preview do formulário dentro da interface, com Inspecionar, e fechar volta ao código', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 180_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-form-preview-ui-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'forms/formTeste'), { recursive: true });
  const file = join(root, 'forms/formTeste/formTeste.html');
  writeFileSync(file, FORM);
  const cacheDir = join(home, 'cache');
  mkdirSync(cacheDir);
  writeFileSync(join(cacheDir, 'manifesto.json'), JSON.stringify({ versao: 1, origem: 'http://x', criadoEm: new Date().toISOString(), arquivos: {}, fontes: {}, ignorados: [] }));
  const app = await startWebApp(root, { formPreview: { cacheDir } });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const b = await webBrowser(t, home, app.url);

  await b.waitFor('document.querySelector("#files button")');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("forms")).click()');
  await b.waitFor('[...document.querySelectorAll("#files button")].some((button) => button.textContent.includes("formTeste"))');
  await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.trim().endsWith("formTeste")).click()');
  await b.waitFor('document.querySelector(\'[data-file="forms/formTeste/formTeste.html"]\')');
  await b.click('[data-file="forms/formTeste/formTeste.html"]');
  await b.waitFor('!document.querySelector("#form-preview-open").hidden && !document.querySelector("#code").hidden');
  await b.click('#form-preview-open');
  await b.waitFor('!document.querySelector("#form-preview").hidden && /^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/control\\//.test(document.querySelector("#form-preview-frame").src)');
  assert.equal(await b.evaluate('document.querySelector("#code").hidden'), true);

  // O controle do preview carrega dentro do iframe e o frame do formulário não é bloqueado por frame-ancestors.
  const tree = async () => (await b.command<{ contexts: { children?: { context: string; url: string; children?: { context: string }[] }[] }[] }>('browsingContext.getTree', { root: b.context })).contexts[0]?.children?.find((c) => c.url.includes('/control/'));
  let control = await tree();
  for (let i = 0; i < 50 && !control?.children?.length; i++) { await new Promise((r) => setTimeout(r, 100)); control = await tree(); }
  assert.ok(control?.children?.length, 'frame do formulário presente dentro do controle');
  await b.waitFor('document.querySelector("#fluigctl-inspector-toggle")?.disabled === false', control!.context);
  await b.waitFor('document.querySelector(\'input[name="nome"]\')?.placeholder === "antigo"', control!.children![0]!.context);

  await b.click('#form-preview-close');
  await b.waitFor('document.querySelector("#form-preview").hidden && !document.querySelector("#code").hidden && document.querySelector("#form-preview-frame").getAttribute("src") === "about:blank"');
  assert.equal(readFileSync(file, 'utf8'), FORM, 'abrir e fechar não gravam a fonte');
});
