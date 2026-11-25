import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ErroConsultaFluig, versaoDoScript, type OpcoesConsultaFluig } from '../src/fluig/consulta-sql.js';
import { ErroFluigctl } from '../src/errors.js';
import { startWebApp } from '../src/web/server.js';

const SENHA = 'senha-do-fluig-123';

async function fixture(t: test.TestContext, seams: { query?: (o: OpcoesConsultaFluig) => Promise<never>; install?: () => Promise<{ acao: 'create' | 'update'; jaIgual: boolean }> } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'web-fluig-sql-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(root, { recursive: true });
  const chamadas: unknown[] = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } },
    fluigSql: {
      query: seams.query ?? (async (o) => { chamadas.push({ sql: o.sql, limite: o.limite, nome: o.nome }); return { colunas: ['A'], linhas: [{ A: '1' }, { A: '2' }], total: 2, truncado: false, tempoMs: 7 } as never; }),
      install: seams.install ?? (async () => { chamadas.push('install'); return { acao: 'create', jaIgual: false }; }),
    },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (caminho: string, corpo: unknown, extra: Record<string, string> = {}) => fetch(url.origin + caminho, { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  const get = (caminho: string) => fetch(url.origin + caminho, { headers });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const contexto = async () => ({ 'x-fluigctl-context': (await (await get('/api/context')).json()).revision as string });
  async function cadastrar(nome: string, prod = false) {
    const lista = await (await get('/api/servers')).json();
    const r = await post('/api/servers/save', { revision: lista.revision, mode: 'create', name: nome, host: 'fluig.exemplo', port: 8080, ssl: false, username: 'u', password: SENHA, prod });
    assert.equal(r.status, 200, await r.clone().text());
    return (await (await get('/api/servers')).json()) as { revision: string };
  }
  return { post, get, origin: url.origin, contexto, cadastrar, chamadas };
}

test('SQL no Fluig pela web: executa, devolve linhas e nunca a senha', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml');
  const ctx = await h.contexto();
  const r = await h.post('/api/fluig/sql/run', { server: 'hml', revision: lista.revision, sql: 'SELECT 1 AS A' }, ctx);
  assert.equal(r.status, 200, await r.clone().text());
  const corpo = await r.json();
  assert.deepEqual({ ...corpo, executionTime: undefined }, { blocked: false, needsInstall: false, columns: ['A'], rows: [{ A: '1' }, { A: '2' }], total: 2, truncated: false, executionTime: undefined, server: { name: 'hml', url: 'http://fluig.exemplo:8080' } });
  assert.deepEqual(h.chamadas, [{ sql: 'SELECT 1 AS A', limite: 5000, nome: 'hml' }]);
  assert.ok(!JSON.stringify(corpo).includes(SENHA));
});

test('SQL no Fluig pela web: dataset faltando é um estado (não erro) e a instalação é uma ação própria', async (t) => {
  const h = await fixture(t, { query: async () => { throw new ErroConsultaFluig('o dataset dsFluigctlSql não está instalado em x. Instale com: fluigctl sql install --server hml', 3); } });
  const lista = await h.cadastrar('hml');
  const ctx = await h.contexto();
  const r = await (await h.post('/api/fluig/sql/run', { server: 'hml', revision: lista.revision, sql: 'SELECT 1' }, ctx)).json();
  assert.equal(r.needsInstall, true);
  assert.match(r.message, /não está instalado/);
  const i = await (await h.post('/api/fluig/sql/install', { server: 'hml', revision: lista.revision }, ctx)).json();
  assert.deepEqual({ installed: i.installed, action: i.action, dataset: i.dataset, version: i.version }, { installed: true, action: 'create', dataset: 'dsFluigctlSql', version: versaoDoScript() });
  assert.deepEqual(h.chamadas, ['install']);
});

test('SQL no Fluig pela web: em produção ler e instalar o dataset (do próprio fluigctl) são livres', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('prod1', true);
  const ctx = await h.contexto();
  const run = await (await h.post('/api/fluig/sql/run', { server: 'prod1', revision: lista.revision, sql: 'SELECT 1' }, ctx)).json();
  assert.equal(run.blocked, false);
  assert.equal(run.total, 2);
  assert.deepEqual(h.chamadas, [{ sql: 'SELECT 1', limite: 5000, nome: 'prod1' }]);
  h.chamadas.length = 0;
  const inst = await (await h.post('/api/fluig/sql/install', { server: 'prod1', revision: lista.revision }, ctx)).json();
  assert.equal(inst.installed, true);
  assert.equal(inst.dataset, 'dsFluigctlSql');
  assert.deepEqual(h.chamadas, ['install']);
});

test('SQL no Fluig pela web: erro do banco aparece como veio (422), SQL inválido é 400, falha de rede é 502 sem detalhes, corpo e sessão são exigidos', async (t) => {
  let proximo: () => Promise<never> = async () => { throw new ErroConsultaFluig('o Fluig recusou a consulta: Invalid object name T', 7); };
  const h = await fixture(t, { query: () => proximo() });
  const lista = await h.cadastrar('hml');
  const ctx = await h.contexto();
  const corpo = (extra: Record<string, unknown> = {}) => ({ server: 'hml', revision: lista.revision, sql: 'SELECT * FROM T', ...extra });
  const banco = await h.post('/api/fluig/sql/run', corpo(), ctx);
  assert.equal(banco.status, 422);
  assert.match((await banco.json()).error, /Invalid object name T/);
  proximo = async () => { throw new ErroFluigctl('x: o SQL usa INTO; só consulta', 2); };
  assert.equal((await h.post('/api/fluig/sql/run', corpo(), ctx)).status, 400);
  proximo = async () => { throw new Error(`connect ECONNREFUSED http://fluig.exemplo senha=${SENHA}`); };
  const rede = await h.post('/api/fluig/sql/run', corpo(), ctx);
  assert.equal(rede.status, 502);
  assert.ok(!JSON.stringify(await rede.json()).includes(SENHA));
  assert.equal((await h.post('/api/fluig/sql/run', corpo({ extra: 1 }), ctx)).status, 400);
  assert.equal((await h.post('/api/fluig/sql/run', corpo({ sql: 'x'.repeat(100_001) }), ctx)).status, 400);
  assert.equal((await fetch(h.origin + '/api/fluig/sql/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
});
