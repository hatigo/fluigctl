import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { registrar, type EntradaDoDiario } from '../src/diario.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

const entrada = (extra: Partial<EntradaDoDiario>): Omit<EntradaDoDiario, 'em'> => ({ ator: 'agente', comando: 'request diagnose', efeito: 'leitura', simulacao: false, projeto: '/p', args: '', estado: 'ok', ms: 120, ...extra });

test('Atividade no navegador: lista o diário, filtra, acompanha ao vivo, pausa e avisa no menu o que o agente fez', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 120_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'atv-ui-')), root = join(home, 'project');
  mkdirSync(root, { recursive: true });
  const app = await startWebApp(root, {
    servers: { configFile: join(home, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
  });
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const texto = (seletor: string) => b.evaluate<string>(`document.querySelector(${JSON.stringify(seletor)}).textContent`);
  const quantas = () => b.evaluate<number>('document.querySelectorAll("#atv-lista .atv-linha").length');

  registrar(entrada({ comando: 'request diagnose', args: '14693 --server=hml', servidor: 'hml' }));
  registrar(entrada({ comando: 'push dataset', args: 'datasets/dsA.js --server=prod1', efeito: 'servidor', servidor: 'prod1 (produção)', ms: 900 }));
  registrar(entrada({ comando: 'push dataset', args: 'datasets/dsB.js --server=hml --dry-run', efeito: 'servidor', simulacao: true, servidor: 'hml' }));
  registrar(entrada({ ator: 'humano', comando: 'lint', args: '--strict' }));
  registrar(entrada({ comando: 'request move', args: '5 --server=hml', efeito: 'servidor', servidor: 'hml', estado: 'erro', codigo: 6, mensagem: 'a solicitação 5 não está aberta (cancelada)' }));
  registrar(entrada({ ator: 'tela', comando: 'Suporte · solicitação · mover', efeito: 'servidor', servidor: 'hml', args: '77' }));

  await b.waitFor('!document.querySelector("#atividade-tab").disabled');
  await b.click('#atividade-tab');
  await b.waitFor('document.querySelectorAll("#atv-lista .atv-linha").length === 6');
  assert.match(await texto('#atv-lista .atv-linha'), /Suporte · solicitação · mover/, 'a mais nova vem primeiro');
  assert.match(await texto('#atv-resumo'), /^6 de 6 registro\(s\) · 3 escrita\(s\) · 1 erro\(s\)$/, 'a simulação não conta como escrita');
  assert.equal(await b.evaluate('document.querySelectorAll("#atv-lista .atv-erro").length'), 1, 'só o que falhou é vermelho');
  assert.match(await texto('#atv-lista .atv-erro'), /^Erro \(código 6\): a solicitação 5 não está aberta \(cancelada\)$/);
  const marcas = await b.evaluate<string>('document.getElementById("atv-lista").textContent');
  assert.match(marcas, /simulação: nada foi alterado/);
  assert.match(marcas, /PRODUÇÃO/);
  assert.equal(await b.evaluate('[...document.querySelectorAll("#atv-lista .badge")].filter(x=>x.textContent==="PRODUÇÃO").length'), 1);
  assert.match(marcas, /Você \(terminal\)/);

  // Filtros.
  const filtra = (id: string, valor: string | boolean) => b.evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});${typeof valor === 'boolean' ? `e.checked=${valor}` : `e.value=${JSON.stringify(valor)}`};e.dispatchEvent(new Event("change",{bubbles:true}))})()`);
  await filtra('atv-quem', 'agente');
  assert.equal(await quantas(), 4);
  await filtra('atv-escritas', true);
  assert.equal(await quantas(), 2, 'agente que escreve de verdade: o push em produção e o move que falhou');
  await filtra('atv-erros', true);
  assert.equal(await quantas(), 1);
  await filtra('atv-erros', false); await filtra('atv-escritas', false); await filtra('atv-quem', '');
  assert.equal(await quantas(), 6);

  // Ao vivo: uma entrada nova aparece sozinha.
  registrar(entrada({ comando: 'logs summary', args: '--server=hml' }));
  await b.waitFor('document.querySelectorAll("#atv-lista .atv-linha").length === 7');
  assert.match(await texto('#atv-lista .atv-linha'), /logs summary/);

  // Pausar: a entrada chega ao diário, mas a tela espera.
  await b.click('#atv-pausa');
  assert.match(await texto('#atv-resumo'), /atualização pausada/);
  registrar(entrada({ comando: 'request find' }));
  await b.evaluate('new Promise((r) => setTimeout(r, 4500))');
  assert.equal(await quantas(), 7, 'pausada, não acrescenta');
  await b.click('#atv-pausa');
  await b.waitFor('document.querySelectorAll("#atv-lista .atv-linha").length === 8');

  // Em outra aba do menu, o agente trabalha e o menu avisa; ao abrir a Atividade o aviso some.
  await b.click('#project-tab');
  await b.waitFor('document.querySelector("#atividade-panel").hidden');
  registrar(entrada({ comando: 'request stuck' })); registrar(entrada({ comando: 'request health' })); registrar(entrada({ ator: 'humano', comando: 'status' }));
  await b.waitFor('/^2 do agente desde a última vez$/.test(document.getElementById("atv-novas").textContent)');
  await b.click('#atividade-tab');
  await b.waitFor('document.getElementById("atv-novas").textContent === "" && document.querySelectorAll("#atv-lista .atv-linha").length === 11');
});
