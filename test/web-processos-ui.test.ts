import assert from 'node:assert/strict';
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
