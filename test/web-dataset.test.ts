import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { OpcoesDatasetRun, ResultadoRun } from '../src/commands/dataset-run.js';
import { ErroFluigctl } from '../src/errors.js';
import { startWebApp } from '../src/web/server.js';

const SENHA = 'senha-do-ambiente';

async function fixture(t: test.TestContext, o: { agora?: () => number; customizados?: () => Promise<string[]>; rodar?: (o: OpcoesDatasetRun, nome: string) => Promise<ResultadoRun> } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'web-ds-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(root, { recursive: true });
  const rodados: Array<{ nome: string; o: OpcoesDatasetRun }> = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } },
    sqlHistory: { directory: join(home, 'hist') },
    datasetWeb: {
      ...(o.agora ? { agora: o.agora } : {}),
      customizados: o.customizados ?? (async () => ['dsDoProjeto', 'dsOutro']),
      rodar: o.rodar ?? (async (opcoes, nome) => { rodados.push({ nome, o: opcoes }); return { colunas: ['A', 'B'], linhas: [{ A: 1, B: null }, { A: 'x', B: { k: 2 } }], avisos: [] }; }),
    },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (caminho: string, corpo: unknown, extra: Record<string, string> = {}) => fetch(url.origin + caminho, { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  const get = (caminho: string) => fetch(url.origin + caminho, { headers });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  async function cadastrar(nome: string, prod = false) {
    const lista = await (await get('/api/servers')).json();
    const r = await post('/api/servers/save', { revision: lista.revision, mode: 'create', name: nome, host: `${nome}.exemplo`, port: 8080, ssl: false, username: 'u', password: SENHA, prod });
    assert.equal(r.status, 200, await r.clone().text());
    return (await (await get('/api/servers')).json()) as { revision: string };
  }
  const contexto = async () => ({ 'x-fluigctl-context': (await (await get('/api/context')).json()).revision as string });
  return { post, cadastrar, contexto, rodados };
}

test('lista: os datasets do projeto no servidor, em ordem', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  assert.deepEqual((await (await h.post('/api/diag/datasets', { server: 'hml', revision: lista.revision }, ctx)).json()).datasets, ['dsDoProjeto', 'dsOutro']);
});

test('rodar em hml: roda direto, manda parâmetros e filtros, devolve texto por célula e sem senha', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/dataset', { server: 'hml', revision: lista.revision, nome: 'dsDoProjeto', parametros: [{ nome: 'documentid', valor: '77314' }], filtros: [{ campo: 'STATUS', op: '=', valor: 'error' }, { campo: 'N', op: '~', valor: 'a%' }], campos: ['A'], limite: 50 }, ctx)).json();
  assert.deepEqual([r.nome, r.colunas, r.total, r.truncado, r.producao], ['dsDoProjeto', ['A', 'B'], 2, false, false]);
  assert.deepEqual(r.linhas, [['1', ''], ['x', '{"k":2}']]);
  const o = h.rodados[0]!.o;
  assert.deepEqual(o.parametros!.map((p) => [p.campo, p.inicial]), [['documentid', '77314']]);
  assert.deepEqual(o.restricoes!.map((p) => [p.campo, p.inicial, p.like ?? false, p.tipo]), [['STATUS', 'error', false, 1], ['N', 'a%', true, 1]]);
  assert.deepEqual([o.campos, o.limite], [['A'], 50]);
  assert.ok(!JSON.stringify(r).includes(SENHA));
});

test('rodar: células longas são cortadas, o limite e a entrada são validados', async (t) => {
  const h = await fixture(t, { rodar: async () => ({ colunas: ['X'], linhas: [{ X: 'y'.repeat(6000) }], avisos: ['aviso'] }) });
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const corpo = { server: 'hml', revision: lista.revision, nome: 'dsA' };
  const r = await (await h.post('/api/diag/dataset', corpo, ctx)).json();
  assert.match(r.linhas[0][0], /^y{5000}… \[cortado em 5000 caracteres\]$/);
  assert.deepEqual(r.avisos, ['aviso']);
  for (const ruim of [{ nome: 'ds A' }, { nome: '../x' }, { limite: 0 }, { limite: 2001 }, { parametros: [{ nome: 'a b', valor: '1' }] }, { parametros: [{ nome: 'a', valor: 'x'.repeat(501) }] }, { filtros: [{ campo: 'A', op: '>', valor: '1' }] }, { campos: 'A' }, { senha: 7 }, { extra: 1 }, { parametros: Array(31).fill({ nome: 'a', valor: '1' }) }]) {
    assert.equal((await h.post('/api/diag/dataset', { ...corpo, ...ruim }, ctx)).status, 400, JSON.stringify(ruim).slice(0, 80));
  }
});

test('erros do dataset: não existe é 404, script que falhou é 502 com a mensagem, e o resto não vaza detalhe', async (t) => {
  const h = await fixture(t, { rodar: async (_o, nome) => { if (nome === 'dsNao') throw new ErroFluigctl('o dataset "dsNao" não existe em http://x', 3); if (nome === 'dsFalha') throw new ErroFluigctl('o dataset "dsFalha" existe, mas não devolveu colunas', 7); throw new Error('segredo interno'); } });
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const roda = (nome: string) => h.post('/api/diag/dataset', { server: 'hml', revision: lista.revision, nome }, ctx);
  const nao = await roda('dsNao'); assert.equal(nao.status, 404);
  assert.equal((await roda('dsFalha')).status, 502);
  const outro = await roda('dsOutro2'); assert.equal(outro.status, 502);
  assert.ok(!(await outro.text()).includes('segredo interno'));
});

test('produção: dataset interno do Fluig roda livre; dataset do projeto pede a senha digitada, que confere com a do ambiente', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const roda = (nome: string, extra: object = {}) => h.post('/api/diag/dataset', { server: 'producao', revision: lista.revision, nome, ...extra }, ctx);
  const livre = await roda('colleague');
  assert.equal(livre.status, 200);
  const rl = await livre.json();
  assert.deepEqual([rl.producao, rl.doProjeto], [true, false]);
  const semSenha = await roda('dsDoProjeto');
  assert.equal(semSenha.status, 428);
  assert.match((await semSenha.json()).error, /é do projeto e pode escrever: digite a senha/);
  const errada = await roda('dsDoProjeto', { senha: 'errada' });
  assert.equal(errada.status, 403);
  assert.ok(!JSON.stringify(await errada.json()).includes('errada'));
  assert.equal(h.rodados.length, 1, 'só o interno rodou');
  const certa = await roda('dsDoProjeto', { senha: SENHA });
  assert.equal(certa.status, 200);
  const rc = await certa.json();
  assert.deepEqual([rc.doProjeto, JSON.stringify(rc).includes(SENHA)], [true, false]);
  assert.equal(h.rodados.length, 2);
});

test('produção: sem a lista de datasets do servidor, trata como do projeto (lado seguro); cinco erros travam por um minuto', async (t) => {
  let agora = Date.UTC(2026, 10, 12, 12, 0, 0);
  const h = await fixture(t, { agora: () => agora, customizados: async () => { throw new Error('rede'); } });
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const roda = (senha?: string) => h.post('/api/diag/dataset', { server: 'producao', revision: lista.revision, nome: 'colleague', ...(senha === undefined ? {} : { senha }) }, ctx);
  assert.equal((await roda()).status, 428, 'sem a lista, pede a senha');
  for (let i = 0; i < 5; i++) assert.equal((await roda(`x${i}`)).status, 403);
  assert.equal((await roda(SENHA)).status, 429, 'travado, mesmo com a certa');
  agora += 60_001;
  assert.equal((await roda(SENHA)).status, 200);
});
