import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sentencasDoXml, type Sentenca } from '../src/rm/sentenca.js';
import { ErroConsultaFluig } from '../src/fluig/consulta-sql.js';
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
  const fluigChamadas: string[] = [];
  let instalado = false;
  const app = await startWebApp(root, {
    servers: { configFile: join(home, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    fluigSql: {
      query: async (o) => {
        fluigChamadas.push(`query ${o.sql}`);
        if (!instalado) throw new ErroConsultaFluig('o dataset dsFluigctlSql não está instalado em x', 3);
        return { colunas: ['COD', 'NOME'], linhas: [{ COD: '1', NOME: 'a' }], total: 1, truncado: false, tempoMs: 3 } as never;
      },
      install: async () => { fluigChamadas.push('install'); instalado = true; return { acao: 'create', jaIgual: false }; },
    },
    rm: {
    servers: { directory: cfg, probe: async () => ({ ok: true, consultas: 0 }) },
    sentences: { backupDirectory: join(home, 'backups'), client: () => ({
      listar: async () => [], ler: async (_c, _a, codigo) => stored.get(codigo),
      gravar: async (_c, _a, xml) => { const s = sentencasDoXml(xml)[0]!; gravacoes.push(s.sql.trim()); stored.set(s.codigo, { sentenca: s, xml }); return `0;T;${s.codigo}`; },
      executar: async (_c, _a, codigo) => ({ colunas: ['N', 'TEXTO'], linhas: [{ N: 1, TEXTO: [...stored.values()].find((x) => x.sentenca.codigo === codigo)!.sentenca.sql.trim() }, { N: 2, TEXTO: '=cmd' }], tempoMs: 4 }),
    }) },
  } });
  {
    const u = new URL(app.url), h = { authorization: `Bearer ${u.hash.slice(1)}` };
    for (const [name, prod] of [['hml', false], ['producao-fluig', true]] as const) {
      const lista = await (await fetch(u.origin + '/api/servers', { headers: h })).json();
      const r = await fetch(u.origin + '/api/servers/save', { method: 'POST', headers: { ...h, origin: u.origin, 'content-type': 'application/json' }, body: JSON.stringify({ revision: lista.revision, mode: 'create', name, host: `${name}.invalid`, port: 8080, ssl: false, username: 'u', password: 'fake', prod }) });
      assert.equal(r.status, 200, await r.text());
    }
  }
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
    await b.click('#sql-xlsx');
    assert.equal(await b.evaluate<string>('window.__baixados[2].arrayBuffer().then(a=>[...new Uint8Array(a).slice(0,4)].join(","))', true), '80,75,3,4', 'o arquivo é um zip (PK)');
    assert.equal(await b.evaluate<string>('window.__baixados[2].type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.match(await b.evaluate<string>('window.__baixados[2].text()', true), /<t xml:space="preserve">select 1 as n<\/t>/);
    assert.match(await b.evaluate<string>('window.__nomes[2]'), /^consulta-\d{8}-\d{6}\.xlsx$/);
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

  await t.test('Fluig: dataset faltando pede confirmação, instala e executa; cancelar não publica nada; produção só pelo terminal', async () => {
    await b.evaluate('(()=>{const s=document.getElementById("sql-engine");s.value="fluig";s.dispatchEvent(new Event("change"))})()');
    await b.waitFor('[...document.querySelector("#sql-server").options].some(o=>o.value==="hml")');
    assert.equal(await b.evaluate('document.getElementById("sql-run").disabled'), true, 'sem servidor escolhido');
    await b.evaluate('(()=>{const s=document.getElementById("sql-server");s.value="hml";s.dispatchEvent(new Event("change"))})()');
    await b.waitFor('!document.getElementById("sql-run").disabled');
    assert.match(await b.evaluate<string>('document.getElementById("sql-note").textContent'), /não tem chave nem restrição de usuário/);
    await digitar('select COD, NOME from DEF_PROCES|');
    // Cancelar: o diálogo aparece com o aviso e nada é instalado.
    await b.click('#sql-run');
    await b.waitFor('document.querySelector("#confirmation-dialog")?.open');
    assert.match(await b.evaluate<string>('document.querySelector("#confirmation-dialog").textContent'), /NÃO tem chave nem restrição de usuário/);
    await b.click('#confirmation-cancel');
    await b.waitFor('/cancelada/.test(document.getElementById("sql-status").textContent)');
    assert.deepEqual(fluigChamadas, ['query select COD, NOME from DEF_PROCES']);
    // Confirmar: instala e executa de novo.
    await b.click('#sql-run');
    await b.waitFor('document.querySelector("#confirmation-dialog")?.open');
    await b.click('#confirmation-accept');
    await b.waitFor('!document.querySelector("#sql-result").hidden');
    assert.deepEqual(fluigChamadas, ['query select COD, NOME from DEF_PROCES', 'query select COD, NOME from DEF_PROCES', 'install', 'query select COD, NOME from DEF_PROCES']);
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#sql-table tbody tr")].map(r=>[...r.children].map(c=>c.textContent).join("|")))')), ['1|a']);
    assert.match(await b.evaluate<string>('document.getElementById("sql-status").textContent'), /dsFluigctlSql/);
    // Produção: botão desligado e o comando do terminal na nota.
    await b.evaluate('(()=>{const s=document.getElementById("sql-server");s.value="producao-fluig";s.dispatchEvent(new Event("change"))})()');
    assert.equal(await b.evaluate('document.getElementById("sql-run").disabled'), true);
    assert.match(await b.evaluate<string>('document.getElementById("sql-note").textContent'), /fluigctl sql run --server producao-fluig/);
    await b.evaluate('(()=>{const s=document.getElementById("sql-engine");s.value="rm";s.dispatchEvent(new Event("change"))})()');
  });

  await t.test('layout: sem rolagem horizontal da página em 320, 390, 768, 1440 e 2560, com resultado largo e lista de sugestões abertas', async () => {
    await b.evaluate('(()=>{const s=document.getElementById("sql-engine");s.value="rm";s.dispatchEvent(new Event("change"))})()');
    await b.waitFor('[...document.querySelector("#sql-server").options].some(o=>o.value==="alpha")');
    await b.evaluate('(()=>{const s=document.getElementById("sql-server");s.value="alpha";s.dispatchEvent(new Event("change"))})()');
    await b.waitFor('!document.getElementById("sql-run").disabled');
    await digitar(`select ${'x'.repeat(400)}|`);
    await b.click('#sql-run');
    await b.waitFor('!document.querySelector("#sql-result").hidden && document.querySelectorAll("#sql-table tbody tr").length === 2');
    await digitar('select * from FLA|');
    await b.waitFor('document.querySelectorAll("#sql-suggest li").length > 0');
    const estouros = 'JSON.stringify([...document.querySelectorAll("body *")].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().right>innerWidth+1&&!e.closest(".rmf-run-table")).slice(0,10).map(e=>({tag:e.tagName,id:e.id,class:e.className,right:Math.round(e.getBoundingClientRect().right)})))';
    for (const [largura, altura] of [[320, 700], [390, 844], [768, 1024], [1440, 1000], [2560, 1300]] as const) {
      await b.viewport(largura, altura);
      assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `${largura}px: a página rolou na horizontal; fora da tela: ${await b.evaluate<string>(estouros)}`);
      assert.equal(await b.evaluate<string>(estouros), '[]', `${largura}px: elementos cortados pela borda da tela`);
      assert.equal(await b.evaluate('(()=>{const r=document.getElementById("sql-editor").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.width>=200})()'), true, `${largura}px: o editor ficou fora da tela ou estreito demais`);
      assert.equal(await b.evaluate('(()=>{const r=document.getElementById("sql-run").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.width>0})()'), true, `${largura}px: o botão Executar ficou fora da tela: ${await b.evaluate<string>('JSON.stringify(document.getElementById("sql-run").getBoundingClientRect())')} innerWidth ${await b.evaluate<string>('innerWidth')}`);
      assert.equal(await b.evaluate('(()=>{const r=document.getElementById("sql-suggest").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})()'), true, `${largura}px: a lista de sugestões ficou fora da tela`);
    }
    await b.viewport(1440, 1000);
  });

  await t.test('não sugere dentro de texto entre aspas', async () => {
    await digitar("select * from FLAN where x = 'FLA|");
    await b.evaluate('new Promise(r=>setTimeout(r,200))', true);
    assert.deepEqual(await sugestoes(), []);
  });
});
