import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sentencasDoXml, type Sentenca } from '../src/rm/sentenca.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('Consulta SQL no navegador: autocomplete de tabela, de coluna por alias, nos dois dicionários', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 120_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'sql-ui-')), root = join(home, 'project');
  mkdirSync(root, { recursive: true });
  const cfg = join(home, 'cfg');
  mkdirSync(cfg);
  const server = { url: 'https://alpha.invalid/wsDataServer', username: 'fake-user', passwordEnv: 'SQL_UI_A' };
  writeFileSync(join(cfg, 'rm.json'), JSON.stringify({ version: 1, rms: { alpha: server, production: { ...server, passwordEnv: 'SQL_UI_P', url: 'https://production.invalid/wsDataServer', prod: true } } }), { mode: 0o600 });
  writeFileSync(join(cfg, 'env'), "export SQL_UI_A='fake'\nexport SQL_UI_P='fake'\n", { mode: 0o600 });
  const stored = new Map<string, { sentenca: Sentenca; xml: string }>(), gravacoes: string[] = [];
  const app = await startWebApp(root, { servers: { configFile: join(home, 'servers.json') }, rm: {
    servers: { directory: cfg, probe: async () => ({ ok: true, consultas: 0 }) },
    sentences: { backupDirectory: join(home, 'backups'), client: () => ({
      listar: async () => [], ler: async (_c, _a, codigo) => stored.get(codigo),
      gravar: async (_c, _a, xml) => { const s = sentencasDoXml(xml)[0]!; gravacoes.push(s.sql.trim()); stored.set(s.codigo, { sentenca: s, xml }); return `0;T;${s.codigo}`; },
      executar: async (_c, _a, codigo) => ({ colunas: ['N', 'TEXTO'], linhas: [{ N: 1, TEXTO: [...stored.values()].find((x) => x.sentenca.codigo === codigo)!.sentenca.sql.trim() }, { N: 2, TEXTO: '=cmd' }], tempoMs: 4 }),
    }) },
  } });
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

  await t.test('executa no RM: grava a sentença de trabalho, mostra a tabela e baixa CSV e JSON', async () => {
    await b.evaluate('(()=>{const s=document.getElementById("sql-engine");s.value="rm";s.dispatchEvent(new Event("change"))})()');
    await b.waitFor('document.querySelector("#sql-server").options.length > 1');
    assert.equal(await b.evaluate('document.getElementById("sql-run").disabled'), true, 'sem servidor escolhido');
    await b.evaluate('(()=>{const s=document.getElementById("sql-server");s.value="alpha";s.dispatchEvent(new Event("change"))})()');
    await b.waitFor('!document.getElementById("sql-run").disabled');
    await b.evaluate('window.__baixados=[];window.__nomes=[];URL.createObjectURL=(blob)=>{window.__baixados.push(blob);return "blob:teste"};HTMLAnchorElement.prototype.click=function(){window.__nomes.push(this.download)}');
    await digitar('select 1 as n|');
    await b.click('#sql-run');
    await b.waitFor('!document.querySelector("#sql-result").hidden');
    assert.deepEqual(gravacoes, ['select 1 as n']);
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#sql-table tbody tr")].map(r=>[...r.children].map(c=>c.textContent).join("|")))')), ['1|select 1 as n', '2|=cmd']);
    assert.match(await b.evaluate<string>('document.getElementById("sql-status").textContent'), /sentença de trabalho ZZ\.FLCTL\./);
    await b.click('#sql-csv');
    assert.equal(await b.evaluate<string>('window.__baixados[0].text()', true), 'N;TEXTO\r\n1;select 1 as n\r\n2;\'=cmd\r\n');
    await b.click('#sql-json');
    assert.equal((JSON.parse(await b.evaluate<string>('window.__baixados[1].text()', true)) as unknown[]).length, 2);
    assert.match(await b.evaluate<string>('window.__nomes[0]'), /^consulta-\d{8}-\d{6}\.csv$/);
    // Ctrl+Enter também executa; SQL que escreve é recusado com o motivo.
    await digitar('select * into x from y|');
    await b.click('#sql-run');
    await b.waitFor('document.getElementById("sql-status").dataset.tone === "error"');
    assert.match(await b.evaluate<string>('document.getElementById("sql-status").textContent'), /INTO/);
    assert.equal(gravacoes.length, 1);
  });

  await t.test('RM de produção: o botão fica desligado e a tela explica', async () => {
    await b.evaluate('(()=>{const s=document.getElementById("sql-server");s.value="production";s.dispatchEvent(new Event("change"))})()');
    assert.equal(await b.evaluate('document.getElementById("sql-run").disabled'), true);
    assert.match(await b.evaluate<string>('document.getElementById("sql-note").textContent'), /produção/);
  });

  await t.test('Fluig: sem execução por enquanto, com o aviso', async () => {
    await b.evaluate('(()=>{const s=document.getElementById("sql-engine");s.value="fluig";s.dispatchEvent(new Event("change"))})()');
    assert.equal(await b.evaluate('document.getElementById("sql-run").disabled'), true);
    assert.match(await b.evaluate<string>('document.getElementById("sql-note").textContent'), /Fluig ainda não/);
    await b.evaluate('(()=>{const s=document.getElementById("sql-engine");s.value="rm";s.dispatchEvent(new Event("change"))})()');
  });

  await t.test('não sugere dentro de texto entre aspas', async () => {
    await digitar("select * from FLAN where x = 'FLA|");
    await b.evaluate('new Promise(r=>setTimeout(r,200))', true);
    assert.deepEqual(await sugestoes(), []);
  });
});
