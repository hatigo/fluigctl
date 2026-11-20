import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('APIs do Fluig no navegador: escolher um endpoint, enviar, escrever fora de produção sem confirmar e produção só pelo terminal', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'apis-ui-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(root, { recursive: true });
  const enviadas: string[] = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } }, sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
    apis: {
      executar: async (server, _senha, m) => {
        enviadas.push(`${server.host} ${m.metodo} ${m.alvo}${m.corpo ? ` ${m.corpo.replace(/\s+/g, '')}` : ''}`);
        return { status: 200, statusTexto: 'OK', ms: 12, cabecalhos: { 'content-type': 'application/json', 'x-teste': '1' }, tipo: 'application/json', corpo: '{"content":{"columns":["a"],"values":[{"a":1}]}}', bytes: 47, cortado: false, binario: false };
      },
    },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  for (const [nome, prod] of [['hml', false], ['producao', true]] as const) {
    const lista = await (await fetch(url.origin + '/api/servers', { headers })).json();
    const r = await fetch(url.origin + '/api/servers/save', { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json' }, body: JSON.stringify({ revision: lista.revision, mode: 'create', name: nome, host: `${nome}.exemplo`, port: 8080, ssl: false, username: 'u', password: 'senha', prod }) });
    assert.equal(r.status, 200, await r.text());
  }
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const texto = (sel: string) => b.evaluate<string>(`document.querySelector(${JSON.stringify(sel)}).textContent`);
  const escolhe = async (nome: string) => { await b.evaluate(`(()=>{const s=document.getElementById("catalog-server");s.value=${JSON.stringify(nome)};s.dispatchEvent(new Event("change",{bubbles:true}))})()`); await b.waitFor(`document.getElementById("catalog-server").value === ${JSON.stringify(nome)} && !document.getElementById("catalog-server").disabled`); };
  const entrada = (id: string) => `#apis-mapa .apis-item[data-id="${id}"]`;

  await b.waitFor('!document.querySelector("#catalog-server").disabled');
  await b.click('#apis-tab');
  await b.waitFor(`!!document.querySelector(${JSON.stringify(entrada('dataset-consultar'))})`);
  // Sem conexão escolhida, nada é enviado.
  assert.equal(await b.evaluate('document.getElementById("apis-enviar").disabled'), true);
  assert.match(await texto('#apis-servidor'), /Escolha uma Conexão Fluig/);
  await escolhe('hml');
  await b.waitFor('!document.getElementById("apis-enviar").disabled');
  assert.match(await texto('#apis-servidor'), /^hml · http:\/\/hml\.exemplo:8080$/);

  // O filtro encontra por nome, caminho ou grupo.
  await b.fill('apis-filtro', 'wsdl');
  assert.equal(await b.evaluate('document.querySelectorAll("#apis-mapa .apis-item").length'), 7);
  await b.fill('apis-filtro', 'zzz-nada');
  assert.equal(await b.evaluate('document.getElementById("apis-vazio").hidden'), false);
  await b.fill('apis-filtro', '');

  // Uma consulta de dataset: POST que lê, com o corpo de exemplo.
  await b.click(entrada('dataset-consultar'));
  assert.equal(await b.evaluate('document.getElementById("apis-metodo").value'), 'POST');
  assert.equal(await b.evaluate('document.getElementById("apis-caminho").value'), '/api/public/ecm/dataset/datasets');
  assert.equal(await texto('#apis-efeito'), 'Só lê');
  assert.equal(await b.evaluate('document.getElementById("apis-aba-corpo").hidden'), false, 'abre na aba que tem o que preencher');
  assert.match(await b.evaluate<string>('document.getElementById("apis-corpo").value'), /"name": "colleague"/);
  await b.click('#apis-enviar');
  await b.waitFor('!document.getElementById("apis-resposta").hidden && document.getElementById("apis-status").dataset.tone === "success"');
  assert.match(await texto('#apis-status'), /^HTTP 200 OK · 12 ms$/);
  assert.match(await texto('#apis-resposta-corpo'), /"columns": \[\s+"a"\s+\]/, 'JSON formatado');
  assert.equal(enviadas.length, 1);
  assert.match(enviadas[0]!, /^hml\.exemplo POST \/api\/public\/ecm\/dataset\/datasets \{"name":"colleague"/);
  await b.click('#apis-abas button[data-aba="cabecalhos"]');
  assert.match(await texto('#apis-resposta-corpo'), /x-teste/);
  await b.click('#apis-abas button[data-aba="requisicao"]');
  assert.match(await texto('#apis-resposta-corpo'), /\(a sessão da conexão, que esta tela não vê\)/);
  assert.doesNotMatch(await texto('#apis-resposta-corpo'), /senha/);
  // O histórico guarda a chamada, sem corpo.
  assert.match(await texto('#apis-historico'), /\/api\/public\/ecm\/dataset\/datasets/);
  assert.equal(await b.evaluate<boolean>('!localStorage.getItem("fluigctl.apis.historico").includes("colleague")'), true);

  // Uma escrita: o parâmetro do caminho precisa ser preenchido e, fora de produção, envia sem confirmar.
  await b.click(entrada('solicitacao-movimentar'));
  assert.equal(await texto('#apis-efeito'), 'Escreve no servidor');
  await b.click('#apis-enviar');
  await b.waitFor('document.getElementById("apis-status").dataset.tone === "error"');
  assert.match(await texto('#apis-status'), /Preencha \{processInstanceId\} no caminho/);
  assert.equal(enviadas.length, 1);
  await b.fill('apis-caminho', '/process-management/api/v2/requests/14693/move');
  await b.click('#apis-enviar');
  await b.waitFor('document.getElementById("apis-status").dataset.tone === "success"');
  assert.equal(enviadas.length, 2);
  assert.match(enviadas[1]!, /^hml\.exemplo POST \/process-management\/api\/v2\/requests\/14693\/move \{/);

  // Em produção a escrita é do terminal: a tela mostra o comando e não envia.
  await escolhe('producao');
  await b.waitFor('/produção/.test(document.getElementById("apis-efeito").textContent)');
  assert.match(await texto('#apis-efeito'), /Escreve · produção: só pelo terminal/);
  await b.click('#apis-enviar');
  await b.waitFor('/Servidor de produção/.test(document.getElementById("apis-status").textContent)');
  assert.match(await texto('#apis-resposta-corpo'), /fluigctl api call POST '\/process-management\/api\/v2\/requests\/14693\/move' --server producao --body-file corpo\.txt/);
  assert.equal(enviadas.length, 2);
  // Ler em produção segue livre.
  await b.click(entrada('sessao-usuario-por-login'));
  await b.click('#apis-enviar');
  await b.waitFor('document.getElementById("apis-status").dataset.tone === "success"');
  assert.equal(enviadas.length, 3);
  assert.match(enviadas[2]!, /^producao\.exemplo GET \/portal\/api\/rest\/wcmservice\/rest\/user\/findUserByLogin\?login=admin$/);
  // Copiar o comando equivalente.
  await b.screenshot('apis-do-fluig');
  await b.viewport(420, 900);
  assert.equal(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), true, 'sem rolagem horizontal no celular');
  await b.screenshot('apis-do-fluig-celular');
});
