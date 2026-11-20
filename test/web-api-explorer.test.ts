import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { RequisicaoMontada } from '../src/fluig/api-cliente.js';
import { startWebApp } from '../src/web/server.js';

const SENHA = 'senha-do-fluig-123';

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'web-apis-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(root, { recursive: true });
  const enviadas: Array<{ montada: RequisicaoMontada; senha: string; host: string }> = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } },
    apis: {
      executar: async (server, senha, montada) => {
        enviadas.push({ montada, senha, host: server.host });
        return { status: 200, statusTexto: 'OK', ms: 5, cabecalhos: { 'content-type': 'application/json' }, tipo: 'application/json', corpo: '{"ok":true}', bytes: 11, cortado: false, binario: false };
      },
    },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (caminho: string, corpo: unknown, extra: Record<string, string> = {}) => fetch(url.origin + caminho, { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  const get = (caminho: string) => fetch(url.origin + caminho, { headers });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const contexto = async () => ({ 'x-fluigctl-context': (await (await get('/api/context')).json()).revision as string });
  async function cadastrar(nome: string, prod = false) {
    const lista = await (await get('/api/servers')).json();
    const r = await post('/api/servers/save', { revision: lista.revision, mode: 'create', name: nome, host: `${nome}.exemplo`, port: 8080, ssl: false, username: 'u', password: SENHA, prod });
    assert.equal(r.status, 200, await r.clone().text());
    return (await (await get('/api/servers')).json()) as { revision: string };
  }
  return { post, get, contexto, cadastrar, enviadas, origin: url.origin, headers };
}

test('o mapa de APIs sai pela tela, e exige a sessão', async (t) => {
  const h = await fixture(t);
  const r = await (await h.get('/api/apis/catalogo')).json();
  assert.ok(r.entradas.some((e: { id: string }) => e.id === 'dataset-consultar'));
  assert.equal((await fetch(h.origin + '/api/apis/catalogo')).status, 401);
});

test('uma leitura sai com a sessão do servidor local, e a senha nunca volta para a tela', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml');
  const r = await h.post('/api/apis/chamar', { server: 'hml', revision: lista.revision, metodo: 'GET', caminho: '/process-management/api/v2/requests', query: [['processInstanceId', '14693']] }, await h.contexto());
  assert.equal(r.status, 200, await r.clone().text());
  const corpo = await r.json();
  assert.equal(corpo.blocked, false);
  assert.equal(corpo.resposta.status, 200);
  assert.equal(corpo.requisicao.efeito, 'leitura');
  assert.equal(corpo.requisicao.url, 'http://hml.exemplo:8080/process-management/api/v2/requests?processInstanceId=14693');
  assert.equal(h.enviadas.length, 1);
  assert.equal(h.enviadas[0]!.senha, SENHA);
  assert.ok(!JSON.stringify(corpo).includes(SENHA));
});

test('uma escrita fora de produção é livre: vai sem confirmação', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml');
  const ctx = await h.contexto();
  const chamada = { server: 'hml', revision: lista.revision, metodo: 'POST', caminho: '/process-management/api/v2/requests/9/move', corpo: '{"targetState":5}' };
  const com = await h.post('/api/apis/chamar', chamada, ctx);
  assert.equal(com.status, 200, await com.clone().text());
  assert.equal((await com.json()).requisicao.efeito, 'escrita');
  assert.equal(h.enviadas.length, 1);
});

test('em produção a tela não escreve: devolve o comando do terminal', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('prod', true);
  const ctx = await h.contexto();
  const r = await (await h.post('/api/apis/chamar', { server: 'prod', revision: lista.revision, metodo: 'DELETE', caminho: '/rota/qualquer' }, ctx)).json();
  assert.equal(r.blocked, true);
  assert.equal(r.command, "fluigctl api call DELETE '/rota/qualquer' --server prod");
  assert.equal(h.enviadas.length, 0);
  // Ler em produção é livre, e a consulta de dataset (POST) é leitura.
  const le = await (await h.post('/api/apis/chamar', { server: 'prod', revision: lista.revision, metodo: 'POST', caminho: '/api/public/ecm/dataset/datasets', corpo: '{"name":"colleague"}' }, ctx)).json();
  assert.equal(le.blocked, false);
  assert.equal(h.enviadas.length, 1);
});

test('recusa caminho fora da conexão, campo desconhecido e revisão velha', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml');
  const ctx = await h.contexto();
  const base = { server: 'hml', revision: lista.revision, metodo: 'GET' };
  assert.equal((await h.post('/api/apis/chamar', { ...base, caminho: 'http://outro.com/x' }, ctx)).status, 400);
  assert.equal((await h.post('/api/apis/chamar', { ...base, caminho: '/a/../b' }, ctx)).status, 400);
  assert.equal((await h.post('/api/apis/chamar', { ...base, caminho: '/x', cabecalhos: { Cookie: 'a=b' } }, ctx)).status, 400);
  assert.equal((await h.post('/api/apis/chamar', { ...base, caminho: '/x', url: 'http://outro.com' }, ctx)).status, 400);
  assert.equal((await h.post('/api/apis/chamar', { ...base, revision: 'velha', caminho: '/x' }, ctx)).status >= 400, true);
  assert.equal((await h.post('/api/apis/chamar', { ...base, caminho: '/x' }, { 'x-fluigctl-context': 'contexto-velho' })).status, 409, 'o contexto mudou');
  assert.equal(h.enviadas.length, 0);
  assert.equal((await fetch(h.origin + '/api/apis/chamar', { method: 'POST', headers: { ...h.headers, origin: 'http://outro', 'content-type': 'application/json', ...ctx }, body: '{}' })).status, 403);
});
