import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startPreviewCore } from '../src/form/preview-core.js';
import { webBrowser } from './helpers/web-browser.js';

const HTML = `<!DOCTYPE html>
<html><head><script>window.formScript = true;</script></head>
<body>
<form name="form">
<label for="nome">Nome</label>
<input name="nome" id="nome" placeholder="antigo">
<div onclick="void 0"><input name="travado" id="travado"></div>
</form>
</body></html>
`;

test('form preview edit in real Firefox: select, save, reload, undo; read-only stays read-only', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 120_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'form-edit-ui-'));
  const file = join(dir, `${dir.split('/').pop()}.html`);
  writeFileSync(file, HTML);
  const home = mkdtempSync(join(tmpdir(), 'form-edit-ui-browser-'));
  const core = await startPreviewCore(dir);
  t.after(async () => { await core.close(); rmSync(dir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  const b = await webBrowser(t, home, core.url);

  const frameContext = async (): Promise<string> => {
    const tree = await b.command<{ contexts: { children?: { context: string }[] }[] }>('browsingContext.getTree', { root: b.context });
    const child = tree.contexts[0]?.children?.[0]?.context;
    assert.ok(child, 'preview frame context');
    return child;
  };
  /** Clique nativo num elemento dentro do frame (coordenadas do topo = frame + elemento). */
  const clickInFrame = async (selector: string): Promise<void> => {
    const frame = await frameContext();
    await b.waitFor(`document.querySelector(${JSON.stringify(selector)})`, frame);
    const inner = JSON.parse(await b.evaluate<string>(`JSON.stringify((()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})())`, false, frame));
    const outer = JSON.parse(await b.evaluate<string>('JSON.stringify((()=>{const r=document.querySelector("#frame").getBoundingClientRect();return {x:r.left,y:r.top}})())'));
    const x = Math.round(outer.x + inner.x); const y = Math.round(outer.y + inner.y);
    await b.command('input.performActions', { context: b.context, actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x, y }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
  };
  const openEditorOn = async (selector: string): Promise<void> => {
    await b.waitFor('!document.querySelector("#fluigctl-inspector-toggle").disabled');
    await b.click('#fluigctl-inspector-toggle');
    await b.waitFor('document.querySelector("#fluigctl-inspector-toggle").textContent === "Fechar inspeção"');
    await clickInFrame(selector);
    await b.waitFor('document.querySelector("#fluigctl-editor") && !/Carregando/.test(document.querySelector("#fluigctl-editor").textContent)');
  };
  /** Espera atravessando o reload pós-gravação (o contexto antigo some no meio da avaliação). */
  const afterReload = async (expression: string, frame = false): Promise<void> => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      try { await b.waitFor(expression, frame ? await frameContext() : b.context); return; }
      catch (e) { if (Date.now() > deadline || !/no longer exist|Missing|not found|context/i.test(String(e))) throw e; }
    }
  };
  const button = (label: string) => `[...document.querySelectorAll("#fluigctl-editor button")].find((x)=>x.textContent===${JSON.stringify(label)})`;

  await openEditorOn('#nome');
  assert.match(await b.evaluate<string>('document.querySelector("#fluigctl-editor").textContent'), /name="nome"/);
  await b.evaluate('(()=>{const i=document.querySelector("#fluigctl-editor input");i.value="Informe o nome";})()');
  await b.evaluate(`${button('Salvar')}.click()`);
  await afterReload('!document.querySelector("#fluigctl-editor") && document.querySelector("#fluigctl-inspector-toggle")?.disabled === false');
  assert.equal(readFileSync(file, 'utf8'), HTML.replace('placeholder="antigo"', 'placeholder="Informe o nome"'));
  await afterReload(`document.querySelector("#nome")?.placeholder === "Informe o nome"`, true);

  await openEditorOn('#nome');
  await b.evaluate(`${button('Desfazer')}.click()`);
  await afterReload('!document.querySelector("#fluigctl-editor") && document.querySelector("#fluigctl-inspector-toggle")?.disabled === false');
  assert.equal(readFileSync(file, 'utf8'), HTML);

  await openEditorOn('#travado');
  const text = await b.evaluate<string>('document.querySelector("#fluigctl-editor").textContent');
  assert.match(text, /somente leitura: evento inline/);
  assert.equal(await b.evaluate<boolean>(`${button('Salvar')}.disabled`), true);
  assert.equal(readFileSync(file, 'utf8'), HTML);
});
