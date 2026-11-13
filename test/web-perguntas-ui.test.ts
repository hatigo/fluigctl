import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { criarPergunta, lerPergunta } from '../src/perguntas.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('Perguntas no navegador: o agente pergunta, a pessoa responde por opção ou texto, dispensa, e o que ela digita não é apagado', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'perg-ui-')), root = join(home, 'project');
  mkdirSync(root, { recursive: true });
  const app = await startWebApp(root, {
    servers: { configFile: join(home, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
  });
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const perguntar = (texto: string, opcoes: string[] = []) => criarPergunta({ ator: 'agente', projeto: root, texto, opcoes, servidor: 'hml' });
  const card = (id: string) => `#pend-lista .pend-card[data-id="${id}"]`;
  const texto = (sel: string) => b.evaluate<string>(`document.querySelector(${JSON.stringify(sel)}).textContent`);

  const a = perguntar('É do hml ou da produção?', ['hml', 'produção']);
  const aberta = perguntar('Qual versão do processo?');
  const dispensavel = perguntar('Posso mexer no formulário?');
  await b.waitFor('!document.querySelector("#context-project").disabled');
  await b.waitFor('document.getElementById("pend-novas").textContent === "3 aguardando você"');
  await b.click('#pendentes-tab');
  await b.waitFor(`document.querySelectorAll("#pend-lista .pend-card").length === 3`);
  assert.match(await texto('#pend-resumo'), /^3 aguardando você · 0 decidida\(s\)$/);
  assert.match(await texto('#pend-lista .pend-card'), /Posso mexer no formulário\?/, 'a mais nova primeiro');
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(card(a.id) + ' .badge')}).textContent`), 'Pergunta do agente');

  // Uma opção: um clique responde.
  assert.equal(await b.evaluate(`[...document.querySelectorAll(${JSON.stringify(card(a.id) + ' .pend-opcoes button')})].map(x=>x.textContent).join("|")`), 'hml|produção');
  await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(a.id) + ' .pend-opcoes button')})[1].click()`);
  await b.waitFor(`document.querySelector(${JSON.stringify(card(a.id))})?.dataset.estado === "respondida"`);
  assert.match(await texto(card(a.id)), /Sua resposta: produção/);
  assert.deepEqual([lerPergunta(a.id)!.estado, lerPergunta(a.id)!.resposta], ['respondida', 'produção']);
  assert.equal(await b.evaluate('document.getElementById("pend-novas").textContent'), '2 aguardando você');

  // Resposta vazia: avisa e não decide nada.
  await b.evaluate(`document.querySelector(${JSON.stringify(card(aberta.id) + ' .pend-botoes button')}).click()`);
  await b.waitFor(`/Escreva a resposta/.test(document.querySelector(${JSON.stringify(card(aberta.id) + ' .feedback')}).textContent)`);
  assert.equal(lerPergunta(aberta.id)!.estado, 'pendente');
  // O que a pessoa digita não some quando a lista se atualiza com uma pergunta nova.
  await b.fill(`pend-resposta-${aberta.id}`, 'a 93, mas conf');
  const nova = perguntar('Uma pergunta que chega com a tela aberta');
  await b.evaluate('new Promise((r) => setTimeout(r, 5500))');
  assert.equal(await b.evaluate(`document.getElementById(${JSON.stringify(`pend-resposta-${aberta.id}`)}).value`), 'a 93, mas conf', 'o texto digitado continua lá');
  // Termina de digitar e responde por texto (Enter).
  await b.fill(`pend-resposta-${aberta.id}`, 'a 93');
  await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(aberta.id) + ' .pend-botoes button')})[0].click()`);
  await b.waitFor(`document.querySelector(${JSON.stringify(card(aberta.id))})?.dataset.estado === "respondida"`);
  assert.equal(lerPergunta(aberta.id)!.resposta, 'a 93');
  // A pergunta que chegou ao vivo aparece, e dá para dispensar.
  await b.waitFor(`!!document.querySelector(${JSON.stringify(card(nova.id))})`);
  await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(dispensavel.id) + ' .pend-botoes button')})[1].click()`);
  await b.waitFor(`document.querySelector(${JSON.stringify(card(dispensavel.id))})?.dataset.estado === "dispensada"`);
  assert.match(await texto(card(dispensavel.id)), /Você dispensou esta pergunta/);
  assert.equal(lerPergunta(dispensavel.id)!.estado, 'dispensada');
  assert.equal(await b.evaluate('document.getElementById("pend-novas").textContent'), '1 aguardando você', 'só a que chegou ao vivo espera');
  // A pergunta decidida por outro lado (o agente cancelou, ou o clique foi duplo) mostra o erro em vez de quebrar.
  const duplicada = perguntar('Esta vai ser respondida por fora');
  await b.waitFor(`!!document.querySelector(${JSON.stringify(card(duplicada.id))})`);
  const { responderPergunta } = await import('../src/perguntas.js');
  responderPergunta(duplicada.id, 'respondida', 'por fora');
  await b.fill(`pend-resposta-${duplicada.id}`, 'tarde demais');
  await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(duplicada.id) + ' .pend-botoes button')})[0].click()`);
  await b.waitFor(`/já foi respondida/.test(document.querySelector(${JSON.stringify(card(duplicada.id) + ' .feedback')})?.textContent || "")`);
  assert.equal(lerPergunta(duplicada.id)!.resposta, 'por fora', 'a primeira resposta vale');
});
