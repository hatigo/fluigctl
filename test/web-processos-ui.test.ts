import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('Arquivos por processo: abas no topo filtram o explorador, "Todos" volta às pastas e a escolha sobrevive à releitura', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'proc-ui-')), root = join(home, 'project');
  for (const dir of ['datasets', 'workflow/diagrams', 'workflow/scripts']) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'datasets', 'dsA.js'), 'function createDataset() { return 1; }\n');
  for (const id of ['alfa', 'beta']) writeFileSync(join(root, 'workflow/diagrams', `${id}.process`), `<bpmn2:BpmnProcess id="${id}" name="Processo ${id}" cardIndex="1"/>\n`);
  writeFileSync(join(root, 'workflow/scripts', 'alfa.servicetask3.js'), 'var alfa = "so do alfa";\n');
  writeFileSync(join(root, 'workflow/scripts', 'beta.servicetask9.js'), 'var beta = 1;\n');
  const app = await startWebApp(root, {
    servers: { configFile: join(home, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
  });
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });

  const arquivos = () => b.evaluate<string>('[...document.querySelectorAll("#proc-painel [data-file]")].map(x=>x.dataset.file).join(",")');
  await b.waitFor('document.querySelectorAll("#proc-tabs .proc-tab").length === 3');
  assert.equal(await b.evaluate<string>('[...document.querySelectorAll("#proc-tabs .proc-tab")].map(x=>x.textContent).join(",")'), 'Todos,alfa,beta');
  assert.ok(await b.evaluate('[...document.querySelectorAll("#files button")].some(x=>x.textContent.includes("datasets"))'), 'Todos é o explorador de pastas de sempre');

  await b.click('#proc-tabs [data-processo="alfa"]');
  await b.waitFor('document.querySelector(\'#proc-painel [data-file="workflow/scripts/alfa.servicetask3.js"]\')');
  assert.equal(await arquivos(), 'workflow/diagrams/alfa.process,workflow/scripts/alfa.servicetask3.js', 'só o que é do processo alfa');
  // O painel ocupa a área principal; o explorador de pastas fica escondido.
  assert.equal(await b.evaluate('getComputedStyle(document.getElementById("project-sidebar")).display'), 'none');
  assert.equal(await b.evaluate('document.getElementById("proc-painel").hidden'), false);
  assert.match(await b.evaluate<string>('document.querySelector("#proc-painel h2").textContent'), /^alfa$/);

  await b.click('#proc-painel [data-file="workflow/scripts/alfa.servicetask3.js"]');
  await b.waitFor('document.getElementById("content").textContent.includes("so do alfa")');
  assert.equal(await b.evaluate('document.querySelector(\'#proc-painel [data-file="workflow/scripts/alfa.servicetask3.js"]\').getAttribute("aria-current")'), 'true');

  // Trocar de aba não fecha o arquivo aberto; Atualizar mantém a aba escolhida.
  await b.click('#proc-tabs [data-processo="beta"]');
  await b.waitFor('document.querySelector(\'#proc-painel [data-file="workflow/scripts/beta.servicetask9.js"]\')');
  assert.ok((await b.evaluate<string>('document.getElementById("content").textContent')).includes('so do alfa'));
  await b.evaluate('document.getElementById("refresh").click()');
  await b.waitFor('document.querySelector(\'#proc-painel [data-file="workflow/scripts/beta.servicetask9.js"]\')');
  assert.equal(await arquivos(), 'workflow/diagrams/beta.process,workflow/scripts/beta.servicetask9.js');

  // O disco muda por fora: o script novo aparece na aba do processo sem trocar de aba.
  writeFileSync(join(root, 'workflow/scripts', 'beta.servicetask10.js'), 'var novo = 2;\n');
  await b.waitFor('document.querySelector(\'#proc-painel [data-file="workflow/scripts/beta.servicetask10.js"]\')');

  await b.click('#proc-tabs [data-processo=""]');
  await b.waitFor('[...document.querySelectorAll("#files button")].some(x=>x.textContent.includes("datasets"))');
  assert.equal(await b.evaluate('document.getElementById("proc-painel").hidden'), true, 'em Todos o painel some');
  assert.notEqual(await b.evaluate('getComputedStyle(document.getElementById("project-sidebar")).display'), 'none', 'e o explorador volta');
});

test('Arquivos por processo: formulário do diagrama, usados, estado no git, conferir e o salto para Publicar mudanças', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'proc-ui2-')), root = join(home, 'project');
  const w = (caminho: string, texto: string) => { mkdirSync(join(root, caminho, '..'), { recursive: true }); writeFileSync(join(root, caminho), texto); };
  w('workflow/diagrams/alfa.process', '<bpmn2:BpmnProcess id="alfa" name="Processo alfa" cardIndex="formAlfa"/>\n');
  w('workflow/scripts/alfa.servicetask3.js', 'var d = DatasetFactory.getDataset("dsUsado", null, null, null);\n');
  w('forms/formAlfa/formAlfa.html', '<html></html>');
  w('datasets/dsUsado.js', 'function createDataset() {}\n');
  const git = (...a: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  writeFileSync(join(root, 'workflow/scripts/alfa.servicetask3.js'), 'var d = DatasetFactory.getDataset("dsUsado", null, null, null);\nvar x = 1;\n');
  const app = await startWebApp(root, {
    servers: { configFile: join(home, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
  });
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });

  await b.waitFor('document.querySelectorAll("#proc-tabs .proc-tab").length === 2');
  assert.equal(await b.evaluate<string>('document.querySelector("#proc-tabs [data-processo=alfa] .proc-tab-mudados").textContent'), '1', 'a aba mostra quantos arquivos mudaram no git');
  await b.click('#proc-tabs [data-processo="alfa"]');
  await b.waitFor('document.querySelector(\'#proc-painel [data-file="forms/formAlfa/formAlfa.html"]\')');
  assert.equal(await b.evaluate<string>('[...document.querySelectorAll("#proc-painel .proc-cartao h3 > span:first-child")].map(x=>x.textContent).join("|")'), 'Diagrama|Formulário · formAlfa|Usa|Scripts do processo');
  assert.equal(await b.evaluate<string>('document.querySelector(\'#proc-painel [data-file="workflow/scripts/alfa.servicetask3.js"] .proc-estado\').textContent'), 'alterado');
  assert.match(await b.evaluate<string>('document.querySelector(\'#proc-painel [data-file="datasets/dsUsado.js"]\').textContent'), /dsUsado · dataset · 1×/);

  // Abrir um arquivo "usado" abre o dataset de verdade.
  await b.click('#proc-painel [data-file="datasets/dsUsado.js"]');
  await b.waitFor('document.getElementById("content").textContent.includes("createDataset")');

  // Conferir roda só nos arquivos do processo.
  await b.evaluate('[...document.querySelectorAll("#proc-painel button")].find(x=>x.textContent==="Conferir código").click()');
  await b.waitFor('/arquivo\\(s\\)/.test(document.querySelector("#proc-painel .proc-conferencia").textContent)');

  // Publicar mudanças abre a tela de publicação já filtrada pelo processo.
  await b.evaluate('[...document.querySelectorAll("#proc-painel button")].find(x=>x.textContent.startsWith("Publicar mudanças")).click()');
  await b.waitFor('!document.getElementById("mudancas-panel").hidden');
  assert.equal(await b.evaluate('document.getElementById("mud-filtro").hidden'), false);
  assert.match(await b.evaluate<string>('document.getElementById("mud-filtro-texto").textContent'), /Só o processo alfa/);
  await b.click('#mud-filtro-limpar');
  await b.waitFor('document.getElementById("mud-filtro").hidden');
});

test('Arquivos por processo: com uma conexão lenta, a barra e a árvore aparecem na hora e o formulário do servidor chega depois', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'proc-ui3-')), root = join(home, 'project'), config = join(home, 'config');
  const w = (caminho: string, texto: string) => { mkdirSync(join(root, caminho, '..'), { recursive: true }); writeFileSync(join(root, caminho), texto); };
  w('workflow/diagrams/alfa.process', '<bpmn2:BpmnProcess id="alfa" name="Processo alfa" cardIndex="16"/>\n');
  w('forms/formB/formB.html', '<html></html>');
  let liberar!: () => void;
  const demora = new Promise<void>((r) => { liberar = r; });
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } }, sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
    processos: { formularios: async () => { await demora; return [{ documentId: 16, documentDescription: 'formB' }]; } },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const lista = await (await fetch(url.origin + '/api/servers', { headers })).json();
  const salvo = await fetch(url.origin + '/api/servers/save', { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json' }, body: JSON.stringify({ revision: lista.revision, mode: 'create', name: 'hml', host: 'hml.exemplo', port: 8080, ssl: false, username: 'u', password: 'x', prod: false }) });
  assert.equal(salvo.status, 200);
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { liberar(); await app.close(); rmSync(home, { recursive: true, force: true }); });

  await b.waitFor('!document.querySelector("#catalog-server").disabled');
  await b.evaluate('(()=>{const s=document.getElementById("catalog-server");s.value="hml";s.dispatchEvent(new Event("change",{bubbles:true}))})()');
  await b.waitFor('document.getElementById("context-environment") && document.querySelectorAll("#proc-tabs .proc-tab").length === 2');
  // A conexão está escolhida e o servidor ainda não respondeu: a barra e a árvore já estão na tela.
  await b.waitFor('[...document.querySelectorAll("#files button")].some(x=>x.textContent.includes("workflow"))'); // a árvore não espera a rede: o servidor lento só é liberado depois
  await b.click('#proc-tabs [data-processo="alfa"]');
  await b.waitFor('document.querySelector(\'#proc-painel [data-file="workflow/diagrams/alfa.process"]\')');
  assert.match(await b.evaluate<string>('document.querySelector("#proc-painel").textContent'), /formulário nº 16/);
  liberar();
  await b.waitFor('document.querySelector(\'#proc-painel [data-file="forms/formB/formB.html"]\')');
  assert.match(await b.evaluate<string>('document.querySelector("#proc-painel").textContent'), /Formulário · formB/);
});
