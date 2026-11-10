import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('Consulta SQL no navegador: autocomplete de tabela, de coluna por alias, nos dois dicionários', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 120_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'sql-ui-')), root = join(home, 'project');
  mkdirSync(root, { recursive: true });
  const app = await startWebApp(root, { servers: { configFile: join(home, 'servers.json') }, rm: { servers: { directory: join(home, 'cfg') } } });
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });

  const digitar = (texto: string) => b.evaluate(`(()=>{const e=document.getElementById('sql-editor');e.focus();const c=${JSON.stringify(texto)}.indexOf('|');e.value=${JSON.stringify(texto)}.replace('|','');e.setSelectionRange(c,c);e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const sugestoes = async () => JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#sql-suggest li")].map(li=>li.querySelector("strong").textContent))')) as string[];
  const valor = () => b.evaluate<string>('document.getElementById("sql-editor").value');

  await b.waitFor('!document.querySelector("#context-project").disabled');
  await b.click('#sql-tab');
  await b.waitFor('!document.querySelector("#sql-panel").hidden');
  await b.waitFor('/carregado/.test(document.querySelector("#sql-status").textContent)');

  await t.test('RM: tabela depois de FROM, aceita com Enter', async () => {
    await digitar('select * from FLA|');
    await b.waitFor('document.querySelectorAll("#sql-suggest li").length > 0');
    assert.equal((await sugestoes())[0], 'FLAN');
    assert.equal(await b.evaluate('document.getElementById("sql-editor").getAttribute("aria-expanded")'), 'true');
    await b.key('');
    assert.equal(await valor(), 'select * from FLAN');
    assert.equal(await b.evaluate('document.getElementById("sql-suggest").hidden'), true);
  });

  await t.test('RM: coluna depois de alias. (as colunas chegam quando a tabela é citada)', async () => {
    await digitar('select a.IDLAN| from FLAN a');
    await b.waitFor('[...document.querySelectorAll("#sql-suggest li strong")].some(e=>e.textContent==="IDLAN")');
    await digitar('select a.CODCOL| from FLAN a');
    await b.waitFor('document.querySelectorAll("#sql-suggest li").length > 0');
    assert.ok((await sugestoes()).includes('CODCOLIGADA'));
    await b.key(''); // seta para baixo e para cima não quebram
    await b.key('');
    await b.key(''); // Escape
    assert.equal(await b.evaluate('document.getElementById("sql-suggest").hidden'), true);
  });

  await t.test('Fluig: troca de base carrega o dicionário do Fluig', async () => {
    await b.evaluate('(()=>{const s=document.getElementById("sql-engine");s.value="fluig";s.dispatchEvent(new Event("change"))})()');
    await b.waitFor('/333 tabelas/.test(document.querySelector("#sql-status").textContent)');
    await digitar('select * from PROCES_WORK|');
    await b.waitFor('document.querySelectorAll("#sql-suggest li").length > 0');
    assert.equal((await sugestoes())[0], 'PROCES_WORKFLOW');
    await digitar('select p.NUM_PRO| from PROCES_WORKFLOW p');
    await b.waitFor('[...document.querySelectorAll("#sql-suggest li strong")].some(e=>e.textContent==="NUM_PROCES")');
  });

  await t.test('não sugere dentro de texto entre aspas', async () => {
    await digitar("select * from FLAN where x = 'FLA|");
    await b.evaluate('new Promise(r=>setTimeout(r,200))', true);
    assert.deepEqual(await sugestoes(), []);
  });
});
