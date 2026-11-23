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

  const arquivos = () => b.evaluate<string>('[...document.querySelectorAll("#files [data-file]")].map(x=>x.dataset.file).join(",")');
  await b.waitFor('document.querySelectorAll("#proc-tabs .proc-tab").length === 3');
  assert.equal(await b.evaluate<string>('[...document.querySelectorAll("#proc-tabs .proc-tab")].map(x=>x.textContent).join(",")'), 'Todos,alfa,beta');
  assert.ok(await b.evaluate('[...document.querySelectorAll("#files button")].some(x=>x.textContent.includes("datasets"))'), 'Todos é o explorador de pastas de sempre');

  await b.click('#proc-tabs [data-processo="alfa"]');
  await b.waitFor('document.querySelector(\'#files [data-file="workflow/scripts/alfa.servicetask3.js"]\')');
  assert.equal(await arquivos(), 'workflow/diagrams/alfa.process,workflow/scripts/alfa.servicetask3.js', 'só o que é do processo alfa');

  await b.click('#files [data-file="workflow/scripts/alfa.servicetask3.js"]');
  await b.waitFor('document.getElementById("content").textContent.includes("so do alfa")');
  assert.equal(await b.evaluate('document.querySelector(\'#files [data-file="workflow/scripts/alfa.servicetask3.js"]\').getAttribute("aria-current")'), 'true');

  // Trocar de aba não fecha o arquivo aberto; Atualizar mantém a aba escolhida.
  await b.click('#proc-tabs [data-processo="beta"]');
  await b.waitFor('document.querySelector(\'#files [data-file="workflow/scripts/beta.servicetask9.js"]\')');
  assert.ok((await b.evaluate<string>('document.getElementById("content").textContent')).includes('so do alfa'));
  await b.click('#refresh');
  await b.waitFor('document.querySelector(\'#files [data-file="workflow/scripts/beta.servicetask9.js"]\')');
  assert.equal(await arquivos(), 'workflow/diagrams/beta.process,workflow/scripts/beta.servicetask9.js');

  // O disco muda por fora: o script novo aparece na aba do processo sem trocar de aba.
  writeFileSync(join(root, 'workflow/scripts', 'beta.servicetask10.js'), 'var novo = 2;\n');
  await b.waitFor('document.querySelector(\'#files [data-file="workflow/scripts/beta.servicetask10.js"]\')');

  await b.click('#proc-tabs [data-processo=""]');
  await b.waitFor('[...document.querySelectorAll("#files button")].some(x=>x.textContent.includes("datasets"))');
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
  await b.waitFor('document.querySelector(\'#files [data-file="forms/formAlfa/formAlfa.html"]\')');
  assert.equal(await b.evaluate<string>('[...document.querySelectorAll("#files .proc-grupo")].map(x=>x.textContent).join("|")'), 'Diagrama|Formulário · formAlfa|Scripts|Usados por este processo');
  assert.equal(await b.evaluate<string>('document.querySelector(\'#files [data-file="workflow/scripts/alfa.servicetask3.js"] .file-estado\').textContent'), 'alterado');
  assert.match(await b.evaluate<string>('document.querySelector(\'#files [data-file="datasets/dsUsado.js"]\').textContent'), /dsUsado · dataset · 1×/);

  // Abrir um arquivo "usado" abre o dataset de verdade.
  await b.click('#files [data-file="datasets/dsUsado.js"]');
  await b.waitFor('document.getElementById("content").textContent.includes("createDataset")');

  // Conferir roda só nos arquivos do processo.
  await b.evaluate('[...document.querySelectorAll("#files .proc-acoes button")].find(x=>x.textContent==="Conferir código").click()');
  await b.waitFor('/arquivo\\(s\\)/.test(document.querySelector("#files .proc-conferencia").textContent)');

  // Publicar mudanças abre a tela de publicação já filtrada pelo processo.
  await b.evaluate('[...document.querySelectorAll("#files .proc-acoes button")].find(x=>x.textContent.startsWith("Publicar mudanças")).click()');
  await b.waitFor('!document.getElementById("mudancas-panel").hidden');
  assert.equal(await b.evaluate('document.getElementById("mud-filtro").hidden'), false);
  assert.match(await b.evaluate<string>('document.getElementById("mud-filtro-texto").textContent'), /Só o processo alfa/);
  await b.click('#mud-filtro-limpar');
  await b.waitFor('document.getElementById("mud-filtro").hidden');
});
