import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { lerDiario } from '../src/diario.js';
import { criarPergunta, lerPergunta, limparEsperaPergunta, registrarEsperaPergunta } from '../src/perguntas.js';
import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'web-perg-')), root = join(home, 'project'), config = join(home, 'config');
  const estadoAntes = process.env['XDG_STATE_HOME'];
  process.env['XDG_STATE_HOME'] = join(home, 'estado');
  mkdirSync(root, { recursive: true });
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } }, sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (rota: string, corpo: unknown, extra: Record<string, string> = { origin: url.origin }, cab: Record<string, string> = headers) => fetch(url.origin + `/api/perguntas/${rota}`, { method: 'POST', headers: { ...cab, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  t.after(async () => { await app.close(); if (estadoAntes === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = estadoAntes; rmSync(home, { recursive: true, force: true }); });
  const perguntar = (extra = {}) => criarPergunta({ ator: 'agente', projeto: root, texto: 'É do hml ou da produção?', opcoes: ['hml', 'produção'], servidor: 'hml', ...extra });
  return { post, perguntar };
}

test('perguntas na tela: listar, responder com uma opção ou texto, dispensar, e nada se decide duas vezes', async (t) => {
  const h = await fixture(t);
  const a = h.perguntar(), b = h.perguntar({ texto: 'Pode mexer no formulário?' }), c = h.perguntar({ texto: 'Uma terceira' });
  registrarEsperaPergunta(a.id);
  const ls = await (await h.post('listar', {})).json();
  assert.deepEqual(ls.perguntas.map((x: { id: string }) => x.id).sort(), [a.id, b.id, c.id].sort());
  assert.equal(ls.perguntas.find((x: { id: string }) => x.id === a.id).agenteEsperando, true);
  assert.equal(ls.perguntas.find((x: { id: string }) => x.id === b.id).agenteEsperando, false);
  limparEsperaPergunta(a.id);
  const r = await (await h.post('responder', { id: a.id, resposta: 'hml' })).json();
  assert.deepEqual([r.pergunta.estado, r.pergunta.resposta], ['respondida', 'hml']);
  assert.equal(lerPergunta(a.id)!.estado, 'respondida');
  const d = await (await h.post('dispensar', { id: b.id })).json();
  assert.deepEqual([d.pergunta.estado, d.pergunta.resposta], ['dispensada', undefined]);
  for (const rota of ['responder', 'dispensar']) {
    const de_novo = await h.post(rota, { id: a.id, resposta: 'x' });
    assert.equal(de_novo.status, rota === 'responder' ? 409 : 400, `${rota} com campo a mais ou já decidida`);
  }
  assert.equal((await h.post('responder', { id: b.id, resposta: 'x' })).status, 409, 'dispensada não se responde');
  const diario = lerDiario({ limite: 1000 }).entradas.filter((e) => e.ator === 'tela' && e.comando.startsWith('Pergunta ·'));
  assert.deepEqual(diario.map((e) => [e.comando, e.args]), [['Pergunta · responder', a.id], ['Pergunta · dispensar', b.id]]);
  assert.equal(lerPergunta(c.id)!.estado, 'pendente');
  assert.equal((await h.post('limpar', { extra: 1 })).status, 400);
  assert.deepEqual(await (await h.post('limpar', {})).json(), { removidas: 2 });
  assert.deepEqual((await (await h.post('listar', {})).json()).perguntas.map((x: { id: string }) => x.id), [c.id], 'limpar tira só as decididas');
});

test('perguntas na tela: as rotas exigem sessão e origem, e recusam campo fora do contrato e resposta ruim', async (t) => {
  const h = await fixture(t);
  const p = h.perguntar();
  for (const rota of ['listar', 'limpar', 'responder', 'dispensar']) {
    assert.equal((await h.post(rota, {}, { origin: 'http://evil.example' })).status, 403, `${rota} com outra origem`);
    assert.equal((await h.post(rota, {}, undefined, {})).status, 401, `${rota} sem sessão`);
  }
  for (const ruim of [{ id: p.id }, { id: p.id, resposta: '' }, { id: p.id, resposta: '   ' }, { id: p.id, resposta: 'x'.repeat(501) }, { id: p.id, resposta: 5 }, { id: p.id, resposta: 'x', extra: 1 }, { id: 'zz', resposta: 'x' }, { id: '../../x', resposta: 'x' }]) {
    assert.equal((await h.post('responder', ruim)).status, 400, JSON.stringify(ruim).slice(0, 50));
  }
  assert.equal((await h.post('responder', { id: 'ffffffff', resposta: 'x' })).status, 404);
  assert.equal((await h.post('listar', { extra: 1 })).status, 400);
  assert.equal(lerPergunta(p.id)!.estado, 'pendente', 'nada foi decidido pelas recusas');
});
