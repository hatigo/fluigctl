import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { criarProposta, digitalDoItem, lerProposta } from '../src/propostas.js';
import { marcarLida } from '../src/tarefas.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

const SENHA = 'senha-do-ambiente';

test('Pendentes no navegador: simular, aprovar, recusar e produção pedindo a senha, pelo que o agente propôs', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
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
    const r = await fetch(url.origin + '/api/servers/save', { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json' }, body: JSON.stringify({ revision: lista.revision, mode: 'create', name: nome, host: `${nome}.exemplo`, port: 8080, ssl: false, username: 'u', password: SENHA, prod }) });
    assert.equal(r.status, 200, await r.text());
  }
  const propor = (servidor: string, titulo: string) => criarProposta({ ator: 'agente', projeto: root, servidor, tipo: 'publicar', titulo, pedido: { itens: ['dataset:datasets/dsA.js'] }, digitais: { 'dataset:datasets/dsA.js': digitalDoItem(root, root, 'dataset:datasets/dsA.js') } });
  const aprovada = propor('hml', 'Publicar dataset dsA em hml'), recusada = propor('hml', 'Publicar dataset dsA em hml (de novo)');

  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const texto = (sel: string) => b.evaluate<string>(`document.querySelector(${JSON.stringify(sel)}).textContent`);
  const escolhe = async (nome: string) => { await b.evaluate(`(()=>{const s=document.getElementById("catalog-server");s.value=${JSON.stringify(nome)};s.dispatchEvent(new Event("change",{bubbles:true}))})()`); await b.waitFor(`document.getElementById("catalog-server").value === ${JSON.stringify(nome)} && !document.getElementById("catalog-server").disabled`); };
  const card = (id: string) => `#pend-lista .pend-card[data-id="${id}"]`;

  await b.waitFor('!document.querySelector("#catalog-server").disabled');
  // Com a aba fechada, o menu já avisa que há propostas esperando.
  await b.waitFor('document.getElementById("pend-novas").textContent === "2 aguardando você"');
  await b.click('#pendentes-tab');
  await b.waitFor(`!!document.querySelector(${JSON.stringify(card(aprovada.id))})`);
  assert.match(await texto('#pend-resumo'), /^2 aguardando você · 0 decidida\(s\)$/);
  // Sem a conexão certa no Contexto, não dá para simular nem aprovar.
  assert.match(await texto(`${card(aprovada.id)} .pend-aviso`), /escolha a conexão hml/);
  assert.doesNotMatch(await texto(`${card(aprovada.id)} .pend-aviso`), /abra o projeto/); // projeto certo: só falta a conexão
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(card(aprovada.id) + ' .pend-botoes button')}).disabled`), true);
  await escolhe('hml');
  await b.waitFor(`!document.querySelector(${JSON.stringify(card(aprovada.id) + ' .pend-botoes button')}).disabled`);
  const botoes = (id: string) => b.evaluate<string>(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(card(id) + ' .pend-botoes button')})].map(x=>[x.textContent,x.disabled]))`);
  assert.deepEqual(JSON.parse(await botoes(aprovada.id)), [['Simular agora', false], ['Aprovar e executar', true], ['Pedir ajuste ao agente', false], ['Recusar', false]], 'só se aprova depois de simular');
  assert.equal(await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(aprovada.id) + ' .pend-botoes button')})[1].hidden`), true, 'Aprovar nem aparece antes da simulação');
  assert.match(await texto(`${card(aprovada.id)} .pend-presenca`), /^O agente não está esperando agora/);
  await b.click(`${card(aprovada.id)} .pend-botoes button`);
  await b.waitFor(`!document.querySelector(${JSON.stringify(card(aprovada.id) + ' .pend-saida')}).hidden`);
  assert.match(await texto(`${card(aprovada.id)} .pend-saida`), /^dsA: seria atualizado · 30 bytes/);
  assert.equal(await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(aprovada.id) + ' .pend-botoes button')})[1].hidden`), false, 'depois de simular, Aprovar aparece');
  assert.equal(await texto(`${card(aprovada.id)} .pend-botoes button`), 'Simular de novo');
  assert.deepEqual(chamadas, ['dataset dry'], 'simular não escreve');
  assert.deepEqual(JSON.parse(await botoes(aprovada.id)).map((x: [string, boolean]) => x[1]), [false, false, false, false]);
  // Aprovar executa e fecha a proposta; o menu passa a mostrar só a que sobrou.
  await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(aprovada.id) + ' .pend-botoes button')})[1].click()`);
  await b.waitFor(`document.querySelector(${JSON.stringify(card(aprovada.id))})?.dataset.estado === "executada"`);
  assert.deepEqual(chamadas, ['dataset dry', 'dataset real']);
  assert.match(await texto(card(aprovada.id)), /Resultado: dsA: atualizado · 30 bytes/);
  assert.equal(await b.evaluate('document.getElementById("pend-novas").textContent'), '1 aguardando você');
  // Recusar.
  await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(recusada.id) + ' .pend-botoes button')})[3].click()`);
  await b.waitFor(`document.querySelector(${JSON.stringify(card(recusada.id))})?.dataset.estado === "recusada"`);
  assert.equal(await b.evaluate('document.getElementById("pend-novas").textContent'), '');
  assert.deepEqual(chamadas, ['dataset dry', 'dataset real'], 'recusar não escreve');

  // Produção: a marca aparece, e aprovar pede a senha digitada.
  const prod = propor('producao', 'Publicar dataset dsA em produção');
  await b.waitFor(`!!document.querySelector(${JSON.stringify(card(prod.id))})`);
  assert.equal(await b.evaluate(`[...document.querySelectorAll(${JSON.stringify(card(prod.id) + ' .badge')})].some(x=>x.textContent==="PRODUÇÃO")`), true);
  await escolhe('producao');
  await b.waitFor(`!document.querySelector(${JSON.stringify(card(prod.id) + ' .pend-botoes button')}).disabled`);
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(card(prod.id) + ' .pend-senha')}).hidden`), true, 'a senha só aparece depois de simular');
  await b.click(`${card(prod.id)} .pend-botoes button`);
  await b.waitFor(`!document.querySelector(${JSON.stringify(card(prod.id) + ' .pend-senha')}).hidden`);
  const executar = `document.querySelectorAll(${JSON.stringify(card(prod.id) + ' .pend-botoes button')})[1].click()`;
  await b.evaluate(executar);
  await b.waitFor(`/senha/i.test(document.querySelector(${JSON.stringify(card(prod.id) + ' .feedback')}).textContent)`);
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(card(prod.id))}).dataset.estado`), 'pendente', 'sem senha nada é decidido');
  await b.fill(`pend-senha-${prod.id}`, 'errada');
  await b.evaluate(executar);
  await b.waitFor(`/não confere/.test(document.querySelector(${JSON.stringify(card(prod.id) + ' .feedback')}).textContent)`);
  assert.equal(await b.evaluate(`document.getElementById(${JSON.stringify(`pend-senha-${prod.id}`)}).value`), '', 'a senha some do campo');
  assert.deepEqual(chamadas, ['dataset dry', 'dataset real', 'dataset dry'], 'só a simulação rodou em produção');
  await b.fill(`pend-senha-${prod.id}`, SENHA);
  await b.evaluate(executar);
  await b.waitFor(`document.querySelector(${JSON.stringify(card(prod.id))})?.dataset.estado === "executada"`);
  assert.deepEqual(chamadas, ['dataset dry', 'dataset real', 'dataset dry', 'dataset real']);
  assert.ok(!(await b.evaluate<string>('document.body.innerText')).includes(SENHA));

  // Pedir ajuste: o comentário é obrigatório, vai para o agente e a proposta fecha sem enviar nada.
  await escolhe('hml');
  const ajustavel = propor('hml', 'Publicar dataset dsA em hml (ajustável)');
  await b.waitFor(`!!document.querySelector(${JSON.stringify(card(ajustavel.id))})`);
  const antes = chamadas.length;
  const pedir = `[...document.querySelectorAll(${JSON.stringify(card(ajustavel.id) + ' .pend-botoes button')})].find(x=>x.textContent==="Pedir ajuste ao agente").click()`;
  await b.evaluate(pedir);
  await b.waitFor(`/Diga o que ajustar/.test(document.querySelector(${JSON.stringify(card(ajustavel.id) + ' .feedback')}).textContent)`);
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(card(ajustavel.id))}).dataset.estado`), 'pendente', 'sem comentário nada é decidido');
  await b.fill(`pend-comentario-${ajustavel.id}`, 'Use --keep-version e não inclua o formulário');
  await b.evaluate(pedir);
  await b.waitFor(`document.querySelector(${JSON.stringify(card(ajustavel.id))})?.dataset.estado === "ajuste"`);
  assert.match(await texto(card(ajustavel.id)), /Ajuste pedido: Use --keep-version e não inclua o formulário/);
  assert.equal(chamadas.length, antes, 'pedir ajuste não envia nada');
  // O pedido chega também à caixa de entrada do agente, e a tela mostra se ele já leu.
  await b.waitFor(`/Ainda não chegou ao agente/.test(document.querySelector(${JSON.stringify(card(ajustavel.id))}).textContent)`);
  assert.equal(await texto(`${card(ajustavel.id)} .pend-botoes button`), 'Copiar para o agente', 'enquanto ele não leu, a pessoa pode levar o texto até ele');
  assert.ok(lerProposta(ajustavel.id)?.tarefaDoAjuste, 'a proposta guarda qual mensagem levou o pedido');
  // O agente lê (proposals show/wait marcam a mensagem como lida): a tela passa a dizer que ele recebeu e o botão some.
  marcarLida(lerProposta(ajustavel.id)!.tarefaDoAjuste!);
  await b.waitFor(`/O agente recebeu e está ajustando/.test(document.querySelector(${JSON.stringify(card(ajustavel.id))}).textContent)`);
  assert.equal(await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(ajustavel.id) + ' .pend-botoes button')}).length`), 0);
  // Recusar com o comentário: ele vira o motivo.
  const aRecusar = propor('hml', 'Publicar dataset dsA em hml (a recusar)');
  await b.waitFor(`!!document.querySelector(${JSON.stringify(card(aRecusar.id))})`);
  await b.fill(`pend-comentario-${aRecusar.id}`, 'Não é hora de publicar');
  await b.evaluate(`[...document.querySelectorAll(${JSON.stringify(card(aRecusar.id) + ' .pend-botoes button')})].find(x=>x.textContent==="Recusar").click()`);
  await b.waitFor(`document.querySelector(${JSON.stringify(card(aRecusar.id))})?.dataset.estado === "recusada"`);
  assert.match(await texto(card(aRecusar.id)), /Motivo: Não é hora de publicar/);
  // Título curto e itens recolhidos: um pedido com vários arquivos não vira um parágrafo.
  const varios = criarProposta({ ator: 'agente', projeto: root, servidor: 'hml', tipo: 'publicar', titulo: 'Publicar dataset datasets/dsA.js, datasets/dsB.js, forms/formX/ em hml', pedido: { itens: ['dataset:datasets/dsA.js', 'dataset:datasets/dsB.js', 'form:forms/formX/'] }, digitais: {} });
  await b.waitFor(`!!document.querySelector(${JSON.stringify(card(varios.id))})`);
  assert.equal(await texto(`${card(varios.id)} .pend-titulo`), 'Publicar 3 itens (2 dataset, 1 formulário)');
  assert.match(await texto(`${card(varios.id)} .pend-itens summary`), /Ver os 3 itens/);
  assert.equal(await b.evaluate(`document.querySelectorAll(${JSON.stringify(card(varios.id) + ' .pend-itens li')}).length`), 3);
  assert.equal(await b.evaluate(`[...document.querySelectorAll("#pend-lista .pend-grupo")].map(x=>x.textContent).join("|")`), 'Aguardando você|Já decididas');
  await b.screenshot('pendentes-cartoes');
});
