import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { lerDiario } from '../src/diario.js';
import { registrarEspera, criarProposta, decidirProposta, digitalDoItem, lerProposta } from '../src/propostas.js';
import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'web-prop-')), root = join(home, 'project'), config = join(home, 'config');
  const estadoAntes = process.env['XDG_STATE_HOME'];
  process.env['XDG_STATE_HOME'] = join(home, 'estado');
  const escreve = (c: string, texto: string) => { mkdirSync(dirname(join(root, c)), { recursive: true }); writeFileSync(join(root, c), texto); };
  mkdirSync(root, { recursive: true });
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base']);
  escreve('datasets/dsA.js', 'function createDataset() {}\n');
  const chamadas: string[] = [];
  const dataset = async (o: { dryRun?: boolean }) => { chamadas.push(`dataset ${o.dryRun ? 'dry' : 'real'}`); return { nome: 'dsA', acao: 'update', bytes: 30, jaIgual: false, conferido: !o.dryRun }; };
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } }, sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
    mudancas: { push: { dataset: dataset as never } },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (caminho: string, corpo: unknown, extra: Record<string, string> = {}) => fetch(url.origin + caminho, { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  const get = (caminho: string) => fetch(url.origin + caminho, { headers });
  t.after(async () => { await app.close(); if (estadoAntes === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = estadoAntes; rmSync(home, { recursive: true, force: true }); });
  async function cadastrar(nome: string, prod = false) {
    const lista = await (await get('/api/servers')).json();
    const r = await post('/api/servers/save', { revision: lista.revision, mode: 'create', name: nome, host: `${nome}.exemplo`, port: 8080, ssl: false, username: 'u', password: 'senha-do-ambiente', prod });
    assert.equal(r.status, 200, await r.clone().text());
    return (await (await get('/api/servers')).json()) as { revision: string };
  }
  const contexto = async () => ({ 'x-fluigctl-context': (await (await get('/api/context')).json()).revision as string });
  const proporDataset = (servidor = 'hml') => criarProposta({ ator: 'agente', projeto: root, servidor, tipo: 'publicar', titulo: `Publicar dataset datasets/dsA.js em ${servidor}`, pedido: { itens: ['dataset:datasets/dsA.js'] }, digitais: { 'dataset:datasets/dsA.js': digitalDoItem(root, root, 'dataset:datasets/dsA.js') } });
  return { post, get, origin: url.origin, headers, cadastrar, contexto, chamadas, root, escreve, proporDataset };
}

test('propostas na tela: só acompanhar; a tela não aprova, não recusa, não pede ajuste e não executa', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const p = h.proporDataset('producao');
  const ls = await (await h.post('/api/propostas/listar', {}, ctx)).json();
  assert.deepEqual(ls.propostas.map((x: { id: string }) => x.id), [p.id]);
  const corpo = { id: p.id, server: 'producao', revision: lista.revision };
  for (const [rota, b] of [['executar', { ...corpo, simular: true }], ['executar', { ...corpo, simular: false, senha: 'senha-do-ambiente' }], ['recusar', { id: p.id }], ['ajustar', { id: p.id, comentario: 'x' }]] as const) {
    const r = await h.post(`/api/propostas/${rota}`, b, ctx);
    assert.ok([404, 405].includes(r.status), `${rota} não existe mais (${r.status})`);
  }
  assert.ok([404, 405].includes((await h.get('/api/politica')).status), 'não há política para ler');
  assert.ok([404, 405].includes((await h.post('/api/politica', { aprovacao: 'nenhuma' })).status), 'nem para gravar');
  assert.deepEqual(h.chamadas, [], 'nada foi simulado nem enviado');
  assert.equal(lerProposta(p.id)!.estado, 'pendente');
  assert.ok(!lerDiario({ limite: 1000 }).entradas.some((e) => e.ator === 'tela' && e.comando.startsWith('Proposta')), 'a tela não decide nada');
});

test('propostas na tela: arquivo que mudou depois da proposta aparece como desatualizado', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('hml'); const ctx = await h.contexto();
  const p = h.proporDataset();
  const antes = (await (await h.post('/api/propostas/listar', {}, ctx)).json()).propostas.find((x: { id: string }) => x.id === p.id);
  assert.equal(antes.desatualizada, false, 'arquivo igual ao proposto');
  h.escreve('datasets/dsA.js', 'function createDataset() { return "mudou depois"; }\n');
  const depois = (await (await h.post('/api/propostas/listar', {}, ctx)).json()).propostas.find((x: { id: string }) => x.id === p.id);
  assert.equal(depois.desatualizada, true, 'a lista avisa');
  const ausente = criarProposta({ ator: 'agente', projeto: h.root, servidor: 'hml', tipo: 'publicar', titulo: 'ausente', pedido: { itens: ['dataset:datasets/naoExiste.js'] }, digitais: { 'dataset:datasets/naoExiste.js': 'ausente' } });
  const listaAusente = (await (await h.post('/api/propostas/listar', {}, ctx)).json()).propostas.find((x: { id: string }) => x.id === ausente.id);
  assert.equal(listaAusente.desatualizada, true, 'digital ausente é sempre desatualizada');
});

test('propostas na tela: as rotas exigem sessão e origem, e recusam campo fora do contrato', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('hml');
  const p = h.proporDataset();
  for (const rota of ['listar', 'revisao', 'limpar']) {
    assert.equal((await h.post(`/api/propostas/${rota}`, {}, { origin: 'http://evil.example' })).status, 403, `${rota} com outra origem`);
  }
  assert.equal((await h.post('/api/propostas/listar', { extra: 1 })).status, 400);
  assert.equal(lerProposta(p.id)!.estado, 'pendente');
});

test('propostas na tela: a lista diz se o agente está esperando a decisão, e limpar tira só as decididas', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('hml');
  const a = h.proporDataset(), b = h.proporDataset();
  const lista = async () => (await (await h.post('/api/propostas/listar', {}, await h.contexto())).json()).propostas as Array<{ id: string; estado: string; agenteEsperando?: boolean }>;
  assert.equal((await lista()).find((x) => x.id === a.id)!.agenteEsperando, false);
  registrarEspera(a.id);
  const vista = await lista();
  assert.equal(vista.find((x) => x.id === a.id)!.agenteEsperando, true);
  assert.equal(vista.find((x) => x.id === b.id)!.agenteEsperando, false, 'só a que alguém espera');
  decidirProposta(b.id, 'recusada', 'não');
  assert.equal(((await lista()).find((x) => x.id === b.id) as { agenteEsperando?: boolean }).agenteEsperando, undefined, 'decidida não tem espera');
  assert.equal((await h.post('/api/propostas/limpar', { x: 1 })).status, 400);
  assert.deepEqual(await (await h.post('/api/propostas/limpar', {})).json(), { removidas: 1 });
  assert.deepEqual((await lista()).map((x) => x.id), [a.id], 'a pendente continua');
});

test('propostas na tela: revisão (lint + diff) e SSE (/api/events)', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('prod', true); const ctx = await h.contexto();
  h.escreve('datasets/dsA.js', 'const fn = () => 1;\n');
  const p = h.proporDataset('prod');

  // Revisão traz lint e diff do arquivo proposto.
  const rev = await (await h.post('/api/propostas/revisao', { id: p.id }, ctx)).json();
  assert.deepEqual(rev.arquivos, ['datasets/dsA.js']);
  assert.ok(rev.lint.erros >= 1, 'ES6 arrow detectado no lint da revisão');
  assert.match(rev.diff, /datasets\/dsA\.js/);
  assert.deepEqual(h.chamadas, [], 'revisar não simula nem envia');

  // SSE (/api/events): exige auth, envia comentário inicial e notifica mudanças.
  assert.equal((await fetch(h.origin + '/api/events')).status, 401);
  const ctrl = new AbortController();
  const sseRes = await fetch(h.origin + '/api/events', { headers: h.headers, signal: ctrl.signal });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = sseRes.body!.getReader(), dec = new TextDecoder();
  const primeiro = dec.decode((await reader.read()).value);
  assert.match(primeiro, /: conectado/);
  await h.post('/api/propostas/limpar', {});
  const evento = dec.decode((await reader.read()).value);
  assert.match(evento, /event: estado/);
  ctrl.abort();
});
