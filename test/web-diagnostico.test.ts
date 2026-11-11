import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ErroLogFluig, type ParametrosDeLog, type ResultadoLog } from '../src/fluig/logs.js';
import type { Lido } from '../src/fluig/leitura.js';
import { startWebApp } from '../src/web/server.js';

const SENHA = 'senha-diag-123';

async function fixture(t: test.TestContext, seams: { ler?: (host: string) => Lido; logs?: (p: ParametrosDeLog, host: string) => Promise<ResultadoLog> } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'web-diag-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(root, { recursive: true });
  const lidos: string[] = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } },
    sqlHistory: { directory: join(home, 'hist') },
    diagnostico: {
      ler: async (server) => { lidos.push(server.host); return (seams.ler ?? (() => ({})))(server.host); },
      logs: async (o) => (seams.logs ?? (async () => ({ entradas: [], posicao: 0, tamanho: 0, rotacionado: false, pulado: 0, arquivo: 'server.log' })))(o.parametros, o.server.host),
    },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (caminho: string, corpo: unknown, extra: Record<string, string> = {}, cab: Record<string, string> = { origin: url.origin }) => fetch(url.origin + caminho, { method: 'POST', headers: { ...headers, ...cab, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  const get = (caminho: string) => fetch(url.origin + caminho, { headers });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const contexto = async () => ({ 'x-fluigctl-context': (await (await get('/api/context')).json()).revision as string });
  async function cadastrar(nome: string, prod = false) {
    const lista = await (await get('/api/servers')).json();
    const r = await post('/api/servers/save', { revision: lista.revision, mode: 'create', name: nome, host: `${nome}.exemplo`, port: 8080, ssl: false, username: 'u', password: SENHA, prod });
    assert.equal(r.status, 200, await r.clone().text());
    return (await (await get('/api/servers')).json()) as { revision: string };
  }
  const escreve = (c: string, texto: string) => { mkdirSync(join(root, c, '..'), { recursive: true }); writeFileSync(join(root, c), texto); };
  return { post, get, root, contexto, cadastrar, escreve, lidos, origin: url.origin };
}

test('lint: confere o projeto aberto, com a linha de cada achado; --alterados pede git e olha só o que mudou', async (t) => {
  const h = await fixture(t), ctx = await h.contexto();
  h.escreve('datasets/dsRuim.js', 'var MODO_TESTE = true;\nfunction createDataset() {\n  var f = (a) => a;\n}\n');
  h.escreve('datasets/dsOk.js', 'function createDataset() { try { return 1; } catch (e) { return 2; } }\n');
  const r = await (await h.post('/api/diag/lint', { escopo: 'todos' }, ctx)).json();
  assert.equal(r.conferidos, 2);
  assert.deepEqual(r.achados.map((a: { arquivo: string; linha: number; regra: string; severidade: string }) => [a.arquivo, a.linha, a.regra, a.severidade]), [['datasets/dsRuim.js', 1, 'interruptor-de-teste', 'erro'], ['datasets/dsRuim.js', 3, 'es5-sintaxe', 'erro']]);
  assert.deepEqual([r.erros, r.avisos, r.truncado], [2, 0, false]);
  const semGit = await h.post('/api/diag/lint', { escopo: 'alterados' }, ctx);
  assert.equal(semGit.status, 409);
  assert.match((await semGit.json()).error, /git/);
  execFileSync('git', ['init', '-q'], { cwd: h.root });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.'], { cwd: h.root });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'base'], { cwd: h.root });
  h.escreve('datasets/dsNovo.js', 'let ok = 1;\n');
  const alterados = await (await h.post('/api/diag/lint', { escopo: 'alterados' }, ctx)).json();
  assert.equal(alterados.conferidos, 1, 'só o arquivo novo; o erro de dsRuim já estava no commit');
  assert.deepEqual(alterados.achados, []);
  for (const ruim of [{ escopo: 'tudo' }, {}, { escopo: 'todos', extra: 1 }]) assert.equal((await h.post('/api/diag/lint', ruim, ctx)).status, 400, JSON.stringify(ruim));
});

test('usos: onde o nome é usado, em árvore, e as chamadas que não dá para resolver', async (t) => {
  const h = await fixture(t), ctx = await h.contexto();
  h.escreve('datasets/dsA.js', 'var S = "00.1.STG";\n');
  h.escreve('datasets/dsB.js', 'DatasetFactory.getDataset("dsA", null, [], null);\nDatasetFactory.getDataset(variavel, null, [], null);\n');
  h.escreve('workflow/scripts/p.servicetask1.js', 'DatasetFactory.getDataset("dsB", null, [], null);\nlog.info("dsB");\n');
  const direto = await (await h.post('/api/diag/usos', { nome: 'dsA' }, ctx)).json();
  assert.deepEqual(direto.arvore.usos.map((u: { arquivo: string; tipo: string }) => [u.arquivo, u.tipo]), [['datasets/dsB.js', 'chamada']]);
  assert.deepEqual(direto.arvore.indiretos, []);
  assert.equal(direto.totalDinamicas, 1);
  const fundo = await (await h.post('/api/diag/usos', { nome: '00.1.STG', indireto: true }, ctx)).json();
  assert.deepEqual(fundo.arvore.indiretos.map((n: { nome: string }) => n.nome), ['dsA']);
  assert.deepEqual(fundo.arvore.indiretos[0].indiretos[0].usos.map((u: { arquivo: string; tipo: string }) => [u.arquivo, u.tipo]), [['workflow/scripts/p.servicetask1.js', 'chamada'], ['workflow/scripts/p.servicetask1.js', 'mensagem']]);
  for (const ruim of [{ nome: 'com espaco' }, { nome: '' }, {}, { nome: 'x', extra: 1 }]) assert.equal((await h.post('/api/diag/usos', ruim, ctx)).status, 400, JSON.stringify(ruim));
});

test('comparar: lê os dois servidores, agrupa, mostra a diferença sob demanda, bloqueia produção e nunca devolve a senha', async (t) => {
  const h = await fixture(t, {
    ler: (host) => (host === 'hml.exemplo'
      ? { datasets: new Map([['dsA', { codigo: 'a();\nb();\nc();' }], ['dsSoHml', { codigo: 'x();' }], ['dsIgual', { codigo: 'i();' }]]), eventos: new Map(), mecanismos: new Map() }
      : { datasets: new Map([['dsA', { codigo: 'a();\nB();\nc();' }], ['dsIgual', { codigo: 'i();' }], ['dsSoOutro', { codigo: 'y();' }]]), eventos: new Map(), mecanismos: new Map() }),
  });
  await h.cadastrar('hml'); await h.cadastrar('outro'); const lista = await h.cadastrar('producao', true);
  const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/comparar', { from: 'hml', to: 'outro', revision: lista.revision }, ctx)).json();
  assert.equal(r.blocked, false);
  assert.deepEqual(r.grupos.datasets, { iguais: ['dsIgual'], diferentes: ['dsA'], soDescricao: [], soNaOrigem: ['dsSoHml'], soNoDestino: ['dsSoOutro'], ilegiveis: [] });
  assert.deepEqual(h.lidos.sort(), ['hml.exemplo', 'outro.exemplo']);
  assert.ok(!JSON.stringify(r).includes(SENHA));
  const d = await (await h.post('/api/diag/diferenca', { id: r.id, tipo: 'datasets', nome: 'dsA' }, ctx)).json();
  assert.deepEqual(d.trechos[0].map((l: { marca: string; texto: string }) => `${l.marca}${l.texto}`), [' a();', '-b();', '+B();', ' c();']);
  assert.equal(d.igual, false);
  assert.equal((await h.post('/api/diag/diferenca', { id: r.id, tipo: 'datasets', nome: 'dsSoHml' }, ctx)).status, 404);
  assert.equal((await h.post('/api/diag/diferenca', { id: 'outro-id', tipo: 'datasets', nome: 'dsA' }, ctx)).status, 409);
  const prod = await (await h.post('/api/diag/comparar', { from: 'hml', to: 'producao', revision: lista.revision }, ctx)).json();
  assert.equal(prod.blocked, true);
  assert.match(prod.message, /Servidor de produção.*fluigctl compare --from hml --to producao/);
  assert.deepEqual(h.lidos.length, 2, 'produção não foi lida');
  for (const ruim of [{ from: 'hml', to: 'hml', revision: lista.revision }, { from: 'hml', to: 'outro', revision: lista.revision, tipos: ['forms'] }, { from: 'hml', revision: lista.revision }, { from: 'hml', to: 'outro', revision: lista.revision, extra: 1 }]) assert.equal((await h.post('/api/diag/comparar', ruim, ctx)).status, 400, JSON.stringify(ruim));
});

test('log: devolve as entradas e a posição; sem o dataset auxiliar devolve o comando; produção é bloqueada; filtros são validados', async (t) => {
  let modo: 'ok' | 'ausente' | 'falha' = 'ok';
  const pedidos: ParametrosDeLog[] = [];
  const h = await fixture(t, { logs: async (p) => {
    pedidos.push(p);
    if (modo === 'ausente') throw new ErroLogFluig('o dataset dsFluigctlLog não está instalado em x. Instale com: fluigctl logs install --server hml', 3);
    if (modo === 'falha') throw new ErroLogFluig('o Fluig recusou a leitura do log: Nao achei o server.log', 7);
    return { entradas: ['2026-11-11 10:00:00,000 ERROR [a] (t) boom\n\tat x'], posicao: 42, tamanho: 100, rotacionado: false, pulado: 0, arquivo: 'C:\\fluig\\server.log' };
  } });
  const lista = await h.cadastrar('hml'); await h.cadastrar('producao', true); const l2 = await (await h.get('/api/servers')).json(); const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/log', { server: 'hml', revision: l2.revision, linhas: 50, grep: 'boom', nivel: 'error', desdeMin: 10, aPartirDe: 7 }, ctx)).json();
  assert.deepEqual(pedidos[0], { linhas: 50, grep: 'boom', nivel: 'error', desdeMin: 10, aPartirDe: 7 });
  assert.deepEqual({ naoInstalado: r.naoInstalado, posicao: r.posicao, entradas: r.entradas.length, arquivo: r.arquivo }, { naoInstalado: false, posicao: 42, entradas: 1, arquivo: 'C:\\fluig\\server.log' });
  assert.ok(!JSON.stringify(r).includes(SENHA));
  modo = 'ausente';
  const ausente = await (await h.post('/api/diag/log', { server: 'hml', revision: l2.revision }, ctx)).json();
  assert.deepEqual({ naoInstalado: ausente.naoInstalado, command: ausente.command }, { naoInstalado: true, command: 'fluigctl logs install --server hml' });
  modo = 'falha';
  const falha = await h.post('/api/diag/log', { server: 'hml', revision: l2.revision }, ctx);
  assert.equal(falha.status, 422);
  assert.match((await falha.json()).error, /recusou a leitura do log/);
  const prod = await (await h.post('/api/diag/log', { server: 'producao', revision: l2.revision }, ctx)).json();
  assert.equal(prod.blocked, true);
  assert.equal(pedidos.length, 3, 'produção não foi lida');
  for (const ruim of [{ server: 'hml', revision: l2.revision, nivel: 'BANANA' }, { server: 'hml', revision: l2.revision, extra: 1 }]) assert.equal((await h.post('/api/diag/log', ruim, ctx)).status, 400, JSON.stringify(ruim));
  void lista;
});

test('as rotas exigem a sessão e a origem desta página', async (t) => {
  const h = await fixture(t), ctx = await h.contexto();
  for (const rota of ['/api/diag/regras', '/api/diag/lint', '/api/diag/usos', '/api/diag/comparar', '/api/diag/diferenca', '/api/diag/log']) {
    assert.equal((await h.post(rota, {}, ctx, {})).status, 403, `${rota} sem origem`);
    assert.equal((await h.post(rota, {}, ctx, { origin: 'http://evil.example' })).status, 403, `${rota} com outra origem`);
    assert.equal((await fetch(h.origin + rota, { method: 'POST', headers: { origin: h.origin, 'content-type': 'application/json', ...ctx }, body: '{}' })).status, 401, `${rota} sem sessão`);
  }
  const regras = await (await h.post('/api/diag/regras', {}, ctx)).json();
  assert.ok(regras.regras.some((r: { id: string }) => r.id === 'campo-inexistente'));
});
