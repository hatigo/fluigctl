import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { concluirTarefa, listarTarefas, marcarLida } from '../src/tarefas.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('Mensagem para o agente no navegador: pedir revisão de um arquivo, nota solta, ver se o agente leu e respondeu, cancelar', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'agente-ui-')), root = join(home, 'project');
  mkdirSync(join(root, 'datasets'), { recursive: true });
  writeFileSync(join(root, 'datasets', 'dsA.js'), 'function createDataset() { try { return 1; } catch (e) { return 2; } }\n');
  const app = await startWebApp(root, {
    servers: { configFile: join(home, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
  });
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const texto = (sel: string) => b.evaluate<string>(`document.querySelector(${JSON.stringify(sel)}).textContent`);
  const cardDe = (id: string) => `#pend-tarefas .pend-card[data-id="${id}"]`;

  await b.waitFor('document.querySelector("#files button")');
  assert.equal(await b.evaluate('document.getElementById("pedir-revisao").hidden'), true, 'sem arquivo aberto não há o que revisar');
  await b.evaluate('[...document.querySelectorAll("#files button")].find(x=>x.textContent.includes("datasets")).click()');
  await b.waitFor('document.querySelector(\'[data-file="datasets/dsA.js"]\')');
  await b.click('[data-file="datasets/dsA.js"]');
  await b.waitFor('!document.getElementById("pedir-revisao").hidden');

  // Pedir revisão: a caixa abre com o contexto, exige texto e envia.
  await b.click('#pedir-revisao');
  await b.waitFor('document.getElementById("agente-dialog").open');
  assert.equal(await texto('#agente-titulo'), 'Pedir revisão ao agente');
  assert.equal(await texto('#agente-contexto'), 'Contexto: datasets/dsA.js');
  assert.equal(await b.evaluate('document.getElementById("agente-anexo-linha").hidden'), true, 'um arquivo não leva anexo');
  await b.click('#agente-enviar');
  await b.waitFor('/Escreva a mensagem/.test(document.getElementById("agente-status").textContent)');
  assert.equal(listarTarefas().length, 0, 'sem texto nada é criado');
  await b.fill('agente-texto', 'Confira se segue o padrão da equipe');
  await b.click('#agente-enviar');
  await b.waitFor('!document.getElementById("agente-dialog").open');
  const [revisao] = listarTarefas();
  assert.deepEqual([revisao!.tipo, revisao!.texto, revisao!.contexto.arquivo, revisao!.estado], ['revisar', 'Confira se segue o padrão da equipe', 'datasets/dsA.js', 'nova']);

  // Cancelar a caixa não cria nada.
  await b.click('#pendentes-tab');
  await b.click('#pend-nova-mensagem');
  await b.waitFor('document.getElementById("agente-dialog").open');
  assert.equal(await texto('#agente-titulo'), 'Mensagem para o agente');
  assert.equal(await texto('#agente-contexto'), 'Sem contexto: uma nota solta.');
  await b.fill('agente-texto', 'isto vai ser cancelado');
  await b.click('#agente-cancelar');
  await b.waitFor('!document.getElementById("agente-dialog").open');
  assert.equal(listarTarefas().length, 1);

  // A mensagem aparece em Pendentes, e a pessoa acompanha se o agente leu e o que respondeu.
  await b.waitFor(`!!document.querySelector(${JSON.stringify(cardDe(revisao!.id))})`);
  assert.equal(await b.evaluate('document.getElementById("pend-tarefas-titulo").hidden'), false);
  assert.match(await texto(cardDe(revisao!.id)), /Confira se segue o padrão da equipe/);
  assert.equal(await texto(`${cardDe(revisao!.id)} .badge`), 'O agente ainda não leu');
  marcarLida(revisao!.id);
  await b.waitFor(`document.querySelector(${JSON.stringify(cardDe(revisao!.id) + ' .badge')})?.textContent === "O agente leu"`);
  assert.equal(await b.evaluate(`!!document.querySelector(${JSON.stringify(cardDe(revisao!.id) + ' button')})`), false, 'lida não se cancela');
  concluirTarefa(revisao!.id, 'Segue o padrão; só o catch devolve 2 em vez de uma linha STATUS=ERROR');
  await b.waitFor(`document.querySelector(${JSON.stringify(cardDe(revisao!.id))})?.dataset.estado === "concluida"`);
  assert.match(await texto(cardDe(revisao!.id)), /Resposta do agente: Segue o padrão; só o catch devolve 2/);

  // Uma nota enviada pelo botão de Pendentes e cancelada antes de o agente ler.
  await b.click('#pend-nova-mensagem');
  await b.waitFor('document.getElementById("agente-dialog").open');
  await b.fill('agente-texto', 'Olhe o log do hml quando puder');
  await b.click('#agente-enviar');
  await b.waitFor(`document.querySelectorAll("#pend-tarefas .pend-card").length === 2`);
  const nota = listarTarefas().find((x) => x.tipo === 'nota')!;
  assert.equal(await b.evaluate(`[...document.querySelectorAll(${JSON.stringify(cardDe(nota.id) + ' button')})].map(x=>x.textContent).join('|')`), 'Copiar para o agente|Cancelar', 'enquanto ele não leu: dá para levar o texto até ele ou cancelar');
  await b.evaluate(`[...document.querySelectorAll(${JSON.stringify(cardDe(nota.id) + ' button')})].find(x=>x.textContent==='Cancelar').click()`);
  await b.waitFor(`document.querySelector(${JSON.stringify(cardDe(nota.id))})?.dataset.estado === "cancelada"`);
  assert.equal(listarTarefas().find((x) => x.id === nota.id)!.estado, 'cancelada');
  assert.equal(await b.evaluate('document.getElementById("pend-novas").textContent'), '', 'mensagens para o agente não contam como pendência sua');
});
