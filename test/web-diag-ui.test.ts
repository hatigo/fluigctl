import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ErroLogFluig } from '../src/fluig/logs.js';
import type { Lido } from '../src/fluig/leitura.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('Diagnóstico no navegador: conferir código, onde é usado, comparar servidores e log', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'diag-ui-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(join(root, 'datasets'), { recursive: true }); mkdirSync(join(root, 'workflow', 'scripts'), { recursive: true });
  writeFileSync(join(root, 'datasets', 'dsRuim.js'), 'var MODO_TESTE = true;\nfunction createDataset() {\n  const x = 1;\n  var f = (a) => a;\n}\n');
  writeFileSync(join(root, 'datasets', 'dsA.js'), 'var S = "00.1.STG";\n');
  writeFileSync(join(root, 'workflow', 'scripts', 'p.servicetask1.js'), 'DatasetFactory.getDataset("dsA", null, [], null);\nlog.info("dsA");\n');
  let instalado = true;
  const lidos: string[] = [];
  const posicoes: Array<number | undefined> = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } },
    sqlHistory: { directory: join(home, 'hist') },
    diagnostico: {
      ler: async (server): Promise<Lido> => { lidos.push(server.host); return server.host === 'hml.exemplo'
        ? { datasets: new Map([['dsA', { codigo: 'a();\nb();\nc();' }], ['dsSoHml', { codigo: 'x();' }]]), eventos: new Map(), mecanismos: new Map() }
        : { datasets: new Map([['dsA', { codigo: 'a();\nB();\nc();' }], ['dsSoOutro', { codigo: 'y();' }]]), eventos: new Map(), mecanismos: new Map() }; },
      logs: async (o) => {
        if (!instalado) throw new ErroLogFluig('o dataset dsFluigctlLog não está instalado em x', 3);
        posicoes.push(o.parametros.aPartirDe);
        const pos = o.parametros.aPartirDe;
        return pos === undefined ? { entradas: ['2026-11-11 10:00:00,000 ERROR [a] (t) primeira'], posicao: 10, tamanho: 10, rotacionado: false, pulado: 0, arquivo: 'C:\\fluig\\server.log' }
          : pos === 10 ? { entradas: ['2026-11-11 10:00:05,000 WARN  [b] (t) segunda'], posicao: 20, tamanho: 20, rotacionado: false, pulado: 0, arquivo: 'C:\\fluig\\server.log' }
          : { entradas: [], posicao: pos, tamanho: pos, rotacionado: false, pulado: 0, arquivo: 'C:\\fluig\\server.log' };
      },
    },
  });
  {
    const u = new URL(app.url), h = { authorization: `Bearer ${u.hash.slice(1)}` };
    for (const [name, prod] of [['hml', false], ['outro', false], ['producao', true]] as const) {
      const lista = await (await fetch(u.origin + '/api/servers', { headers: h })).json();
      const r = await fetch(u.origin + '/api/servers/save', { method: 'POST', headers: { ...h, origin: u.origin, 'content-type': 'application/json' }, body: JSON.stringify({ revision: lista.revision, mode: 'create', name, host: `${name}.exemplo`, port: 8080, ssl: false, username: 'u', password: 'fake', prod }) });
      assert.equal(r.status, 200, await r.text());
    }
  }
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const texto = (sel: string) => b.evaluate<string>(`document.querySelector(${JSON.stringify(sel)}).textContent`);
  const escolhe = (id: string, valor: string) => b.evaluate(`(()=>{const s=document.getElementById(${JSON.stringify(id)});s.value=${JSON.stringify(valor)};s.dispatchEvent(new Event("change"))})()`);
  await b.waitFor('!document.querySelector("#context-project").disabled');
  await b.click('#diag-tab');
  await b.waitFor('!document.querySelector("#diag-panel").hidden');

  await t.test('conferir código: mostra os achados com a linha, filtra por erro e aviso e lista as regras', async () => {
    await b.waitFor('document.querySelectorAll("#diag-lint-regras li").length > 5');
    await b.click('#diag-lint-run');
    await b.waitFor('!document.querySelector("#diag-lint-summary").hidden');
    assert.match(await texto('#diag-lint-summary'), /3 arquivo\(s\) conferido\(s\): 2 erro\(s\), 1 aviso\(s\)/);
    const itens = JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-lint-list .diag-item")].map(li=>[li.querySelector(".diag-sev").textContent,li.querySelector(".diag-where").textContent]))')) as string[][];
    assert.deepEqual(itens, [['erro', 'datasets/dsRuim.js:1:5  interruptor-de-teste'], ['aviso', 'datasets/dsRuim.js:3:3  convencao-const'], ['erro', 'datasets/dsRuim.js:4:11  es5-sintaxe']]);
    await b.click('#diag-lint-avisos');
    assert.equal(await b.evaluate('document.querySelectorAll("#diag-lint-list .diag-item").length'), 2, 'sem os avisos');
    await b.click('#diag-lint-erros');
    assert.equal(await texto('#diag-lint-list li'), 'Nenhum achado com esses filtros.');
    await b.click('#diag-lint-erros'); await b.click('#diag-lint-avisos');
  });

  await t.test('onde é usado: o nome, a árvore indireta e o aviso das chamadas que não dá para resolver', async () => {
    await b.click('#diag-kind-usos');
    await b.waitFor('!document.querySelector("#diag-usos").hidden');
    await b.evaluate('(()=>{const n=document.getElementById("diag-usos-nome");n.value="00.1.STG";document.getElementById("diag-usos-indireto").checked=true})()');
    await b.click('#diag-usos-run');
    await b.waitFor('document.querySelectorAll("#diag-usos-result .diag-node").length >= 2');
    const grupos = JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-usos-result .diag-group")].map(e=>e.textContent))')) as string[];
    assert.deepEqual(grupos, ['00.1.STG', 'dsA  (definido em datasets/dsA.js)']);
    assert.match(await texto('#diag-usos-result'), /chamadaworkflow\/scripts\/p\.servicetask1\.js:1/);
    await b.click('#diag-usos-codigo');
    await b.click('#diag-usos-run');
    await b.waitFor('!/mensagem/.test(document.getElementById("diag-usos-result").textContent)');
    assert.doesNotMatch(await texto('#diag-usos-result'), /mensagem/);
  });

  await t.test('comparar: dois servidores, produção desabilitada, agrupa e mostra a diferença', async () => {
    await b.click('#diag-kind-comparar');
    await b.waitFor('document.querySelectorAll("#diag-cmp-from option").length === 4');
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-cmp-from option")].map(o=>[o.textContent,o.disabled]))')), [['Escolha o servidor…', false], ['hml', false], ['outro', false], ['producao (produção: pelo terminal)', true]]);
    assert.equal(await b.evaluate('document.getElementById("diag-cmp-run").disabled'), true);
    await escolhe('diag-cmp-from', 'hml'); await escolhe('diag-cmp-to', 'hml');
    assert.equal(await b.evaluate('document.getElementById("diag-cmp-run").disabled'), true, 'o mesmo servidor nos dois lados');
    await escolhe('diag-cmp-to', 'outro');
    await b.click('#diag-cmp-run');
    await b.waitFor('/datasets:/.test(document.getElementById("diag-cmp-result").textContent)');
    assert.match(await texto('#diag-cmp-result'), /datasets: 0 iguais · 1 diferente · 1 só na origem · 1 só no destino/);
    assert.deepEqual(lidos.sort(), ['hml.exemplo', 'outro.exemplo']);
    await b.click('#diag-cmp-result .diag-cmp-row button');
    await b.waitFor('!document.getElementById("diag-cmp-diff").hidden');
    const linhas = JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-cmp-diff div")].map(e=>e.textContent))')) as string[];
    assert.deepEqual(linhas.slice(1), [' a();', '-b();', '+B();', ' c();']);
    assert.equal(await b.evaluate('document.querySelectorAll("#diag-cmp-diff .mais").length + document.querySelectorAll("#diag-cmp-diff .menos").length'), 2);
  });

  await t.test('log: lê, acompanha só o que veio depois, avisa quando o dataset falta e não instala', async () => {
    await b.click('#diag-kind-log');
    await b.waitFor('document.querySelectorAll("#diag-log-server option").length === 4');
    await escolhe('diag-log-server', 'hml');
    await b.click('#diag-log-run');
    await b.waitFor('/primeira/.test(document.getElementById("diag-log-out").textContent)');
    assert.match(await texto('#diag-status'), /1 entrada\(s\) de C:\\fluig\\server\.log/);
    await b.click('#diag-log-follow');
    assert.equal(await b.evaluate('document.getElementById("diag-log-follow").getAttribute("aria-pressed")'), 'true');
    await b.waitFor('/segunda/.test(document.getElementById("diag-log-out").textContent)');
    assert.equal(await texto('#diag-log-out'), '2026-11-11 10:00:00,000 ERROR [a] (t) primeira\n2026-11-11 10:00:05,000 WARN  [b] (t) segunda');
    assert.ok(posicoes.includes(10), 'a segunda leitura pediu só o que veio depois da posição 10');
    await b.click('#diag-log-follow');
    assert.equal(await b.evaluate('document.getElementById("diag-log-follow").getAttribute("aria-pressed")'), 'false');
    instalado = false;
    await b.click('#diag-log-run');
    await b.waitFor('!document.getElementById("diag-log-note").hidden');
    assert.match(await texto('#diag-log-note'), /a tela não instala: rode no terminal fluigctl logs install --server hml/);
  });

  await t.test('layout: sem rolagem horizontal da página em 320, 390, 768, 1440 e 2560, com resultado de cada ferramenta', async () => {
    const estouros = 'JSON.stringify([...document.querySelectorAll("body *")].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().right>innerWidth+1&&!e.closest(".diag-diff,.diag-log,pre")).slice(0,10).map(e=>({tag:e.tagName,id:e.id,class:e.className,right:Math.round(e.getBoundingClientRect().right)})))';
    for (const kind of ['lint', 'usos', 'comparar', 'log']) {
      await b.click(`#diag-kind-${kind}`);
      for (const [w, h] of [[320, 700], [390, 844], [768, 1024], [1440, 1000], [2560, 1300]] as const) {
        await b.viewport(w, h);
        assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `${kind} ${w}px: a página rolou na horizontal; fora da tela: ${await b.evaluate<string>(estouros)}`);
        assert.equal(await b.evaluate<string>(estouros), '[]', `${kind} ${w}px: elementos cortados`);
      }
    }
    await b.viewport(1440, 1000);
  });
});
