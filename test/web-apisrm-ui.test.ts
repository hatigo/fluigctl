import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('APIs do RM no navegador: escolher o endpoint, enviar com a conexão RM, escrever fora de produção e produção sem escrita pela tela', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'apisrm-ui-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(root, { recursive: true });
  const enviadas: string[] = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config, probe: async () => ({ ok: true, consultas: 0 }) } }, sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
    apisRm: {
      executarRm: async (rm, _senha, m) => {
        enviadas.push(`${new URL(rm.url).host} ${m.metodo} ${m.alvo}`);
        return { status: 200, statusTexto: 'OK', ms: 7, cabecalhos: { 'content-type': 'application/json' }, tipo: 'application/json', corpo: '[{"CODCOLIGADA":1}]', bytes: 19, cortado: false, binario: false };
      },
    },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  for (const [nome, prod] of [['rm-hml', false], ['rm-producao', true]] as const) {
    const lista = await (await fetch(url.origin + '/api/rm/servers', { headers })).json();
    const r = await fetch(url.origin + '/api/rm/servers/save', { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json' }, body: JSON.stringify({ revision: lista.revision, mode: 'create', name: nome, url: `http://${nome}.exemplo:8051/wsDataServer`, username: 'u', password: 'senha', prod }) });
    assert.equal(r.status, 200, await r.text());
  }
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const texto = (sel: string) => b.evaluate<string>(`document.querySelector(${JSON.stringify(sel)}).textContent`);
  const escolhe = async (nome: string) => { await b.evaluate(`(()=>{const s=document.getElementById("rmf-server");s.value=${JSON.stringify(nome)};s.dispatchEvent(new Event("change",{bubbles:true}))})()`); await b.waitFor(`document.getElementById("rmf-server").value === ${JSON.stringify(nome)}`); };
  const entrada = (id: string) => `#apisrm-mapa .apis-item[data-id="${id}"]`;

  await b.click('#apisrm-tab');
  await b.waitFor(`!!document.querySelector(${JSON.stringify(entrada('rm-consulta-executar'))})`);
  assert.equal(await b.evaluate('document.getElementById("apisrm-enviar").disabled'), true, 'sem conexão RM, nada é enviado');
  assert.match(await texto('#apisrm-servidor'), /Escolha uma Conexão RM/);
  assert.equal(await b.evaluate('document.getElementById("apisrm-copiar-comando").hidden'), false, 'o terminal tem o comando equivalente');
  assert.equal(await b.evaluate('document.querySelectorAll("#apisrm-mapa .apis-item").length > 0 && !document.querySelector("#apisrm-mapa [data-id=\\"dataset-consultar\\"]")'), true, 'só o mapa do RM');

  await b.waitFor('document.getElementById("rmf-server").options.length > 1');
  await escolhe('rm-hml');
  await b.waitFor('!document.getElementById("apisrm-enviar").disabled');
  assert.match(await texto('#apisrm-servidor'), /^rm-hml · http:\/\/rm-hml\.exemplo:8051\/wsDataServer$/);

  await b.click(entrada('rm-consulta-executar'));
  assert.equal(await texto('#apisrm-efeito'), 'Só lê');
  await b.fill('apisrm-caminho', '/api/framework/v1/consultaSQLServer/RealizaConsulta/COD/1/T');
  await b.click('#apisrm-enviar');
  await b.waitFor('document.getElementById("apisrm-status").dataset.tone === "success"');
  assert.match(await texto('#apisrm-status'), /^HTTP 200 OK · 7 ms$/);
  assert.deepEqual(enviadas, ['rm-hml.exemplo:8051 GET /api/framework/v1/consultaSQLServer/RealizaConsulta/COD/1/T?parameters=CODCOLIGADA%3D1']);
  assert.match(await texto('#apisrm-historico'), /RealizaConsulta/);
  assert.equal(await b.evaluate<boolean>('!!localStorage.getItem("fluigctl.apisrm.historico") && !localStorage.getItem("fluigctl.apis.historico")'), true, 'o histórico do RM é separado do do Fluig');

  // Em produção a escrita não sai pela tela; a leitura sim.
  await b.click(entrada('rm-dataserver-criar'));
  await b.fill('apisrm-caminho', '/rmsrestdataserver/rest/FinLanBO');
  await escolhe('rm-producao');
  await b.waitFor('/produção/.test(document.getElementById("apisrm-efeito").textContent)');
  await b.click('#apisrm-enviar');
  await b.waitFor('/RM de produção/.test(document.getElementById("apisrm-status").textContent)');
  assert.equal(enviadas.length, 1, 'nada saiu para produção');
  assert.match(await texto('#apisrm-resposta-corpo'), /fluigctl api call POST '\/rmsrestdataserver\/rest\/FinLanBO' --rm rm-producao/);
  await b.screenshot('apis-do-rm');
});
