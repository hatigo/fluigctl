import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { criarProposta, decidirProposta, digitalDoItem, lerProposta, vincularTarefaDoAjuste } from '../src/propostas.js';
import { criarTarefa, marcarLida } from '../src/tarefas.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('Pendentes no navegador: as propostas só se acompanham; a decisão é no diálogo do fluig_approve', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'pend-ui-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(join(root, 'datasets'), { recursive: true });
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base']);
  writeFileSync(join(root, 'datasets', 'dsA.js'), 'function createDataset() {}\n');
  const chamadas: string[] = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } }, sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
    mudancas: { push: { dataset: (async (o: { dryRun?: boolean }) => { chamadas.push(`dataset ${o.dryRun ? 'dry' : 'real'}`); return { nome: 'dsA', acao: 'update', bytes: 30, jaIgual: false, conferido: !o.dryRun }; }) as never } },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  for (const [nome, prod] of [['hml', false], ['producao', true]] as const) {
    const lista = await (await fetch(url.origin + '/api/servers', { headers })).json();
    const r = await fetch(url.origin + '/api/servers/save', { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json' }, body: JSON.stringify({ revision: lista.revision, mode: 'create', name: nome, host: `${nome}.exemplo`, port: 8080, ssl: false, username: 'u', password: 'senha-do-ambiente', prod }) });
    assert.equal(r.status, 200, await r.text());
  }
  const propor = (servidor: string, titulo: string) => criarProposta({ ator: 'agente', projeto: root, servidor, tipo: 'publicar', titulo, pedido: { itens: ['dataset:datasets/dsA.js'] }, digitais: { 'dataset:datasets/dsA.js': digitalDoItem(root, root, 'dataset:datasets/dsA.js') } });
  const prod = propor('producao', 'Publicar dataset dsA em produção'), hml = propor('hml', 'Publicar dataset dsA em hml');

  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const texto = (sel: string) => b.evaluate<string>(`document.querySelector(${JSON.stringify(sel)}).textContent`);
  const card = (id: string) => `#pend-lista .pend-card[data-id="${id}"]`;

  await b.waitFor('!document.querySelector("#catalog-server").disabled');
  // Com a aba fechada, o menu já avisa que há propostas esperando.
  await b.waitFor('document.getElementById("pend-novas").textContent === "2 aguardando você"');
  await b.click('#pendentes-tab');
  await b.waitFor(`!!document.querySelector(${JSON.stringify(card(prod.id))})`);
  assert.match(await texto('#pend-resumo'), /^2 aguardando você · 0 decidida\(s\)$/);
  assert.equal(await b.evaluate('!!document.getElementById("pend-politica")'), false, 'não há política para escolher');
  // Produção: a marca aparece, e o cartão só diz onde se decide.
  assert.equal(await b.evaluate(`[...document.querySelectorAll(${JSON.stringify(card(prod.id) + ' .badge')})].some(x=>x.textContent==="PRODUÇÃO")`), true);
  for (const p of [prod, hml]) {
    assert.match(await texto(`${card(p.id)} .pend-onde-decide`), new RegExp(`fluig_approve com o id ${p.id}`));
    assert.equal(await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(p.id) + ' button, ' + card(p.id) + ' input')}).length`), 0, 'nem botão de aprovar, recusar ou ajustar, nem campo de senha');
  }
  assert.deepEqual(chamadas, [], 'a tela não simula nem envia');

  // A decisão no diálogo aparece aqui: executada, recusada ou ajuste (com a entrega do pedido ao agente).
  decidirProposta(prod.id, 'executada', 'dsA: atualizado · 30 bytes');
  await b.waitFor(`document.querySelector(${JSON.stringify(card(prod.id))})?.dataset.estado === "executada"`);
  assert.match(await texto(card(prod.id)), /Resultado: dsA: atualizado · 30 bytes/);
  assert.equal(await b.evaluate('document.getElementById("pend-novas").textContent'), '1 aguardando você');
  decidirProposta(hml.id, 'ajuste', 'Use --keep-version e não inclua o formulário');
  const tarefa = criarTarefa({ tipo: 'nota', texto: `Ajuste pedido na proposta ${hml.id}: Use --keep-version`, contexto: { projeto: root, servidor: 'hml' } });
  vincularTarefaDoAjuste(hml.id, tarefa.id);
  await b.waitFor(`/Ainda não chegou ao agente/.test(document.querySelector(${JSON.stringify(card(hml.id))})?.textContent ?? '')`);
  assert.match(await texto(card(hml.id)), /Ajuste pedido: Use --keep-version e não inclua o formulário/);
  assert.equal(await texto(`${card(hml.id)} .pend-botoes button`), 'Copiar para o agente', 'enquanto ele não leu, a pessoa pode levar o texto até ele');
  marcarLida(lerProposta(hml.id)!.tarefaDoAjuste!);
  await b.waitFor(`/O agente recebeu e está ajustando/.test(document.querySelector(${JSON.stringify(card(hml.id))}).textContent)`);
  assert.equal(await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(hml.id) + ' .pend-botoes button')}).length`), 0);
  assert.equal(await b.evaluate('document.getElementById("pend-novas").textContent'), '');

  // Título curto e itens recolhidos: um pedido com vários arquivos não vira um parágrafo.
  const varios = criarProposta({ ator: 'agente', projeto: root, servidor: 'hml', tipo: 'publicar', titulo: 'Publicar dataset datasets/dsA.js, datasets/dsB.js, forms/formX/ em hml', pedido: { itens: ['dataset:datasets/dsA.js', 'dataset:datasets/dsB.js', 'form:forms/formX/'] }, digitais: {} });
  await b.waitFor(`!!document.querySelector(${JSON.stringify(card(varios.id))})`);
  assert.equal(await texto(`${card(varios.id)} .pend-titulo`), 'Publicar 3 itens (2 dataset, 1 formulário)');
  assert.match(await texto(`${card(varios.id)} .pend-itens summary`), /Ver os 3 itens/);
  assert.equal(await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(varios.id) + ' .pend-itens li')}).length`), 3);
  assert.equal(await b.evaluate(`[...document.querySelectorAll("#pend-lista .pend-grupo")].map(x=>x.textContent).join("|")`), 'Aguardando você|Já decididas');
  await b.screenshot('pendentes-cartoes');
});
