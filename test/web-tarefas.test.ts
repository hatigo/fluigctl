import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { lerDiario } from '../src/diario.js';
import { concluirTarefa, lerTarefa, marcarLida } from '../src/tarefas.js';
import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'web-tar-')), root = join(home, 'project'), config = join(home, 'config');
  const estadoAntes = process.env['XDG_STATE_HOME'];
  process.env['XDG_STATE_HOME'] = join(home, 'estado');
  mkdirSync(root, { recursive: true });
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } }, sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const contexto = async () => ({ 'x-fluigctl-context': (await (await fetch(url.origin + '/api/context', { headers })).json()).revision as string });
  const post = async (rota: string, corpo: unknown, extra?: Record<string, string>, cab: Record<string, string> = headers) => fetch(url.origin + `/api/tarefas/${rota}`, { method: 'POST', headers: { ...cab, 'content-type': 'application/json', ...(extra ?? { origin: url.origin, ...(await contexto()) }) }, body: JSON.stringify(corpo) });
  t.after(async () => { await app.close(); if (estadoAntes === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = estadoAntes; rmSync(home, { recursive: true, force: true }); });
  return { post, root, origin: url.origin };
}

test('mensagens para o agente na tela: criar com o contexto, o agente lê e conclui, e cancelar só antes de ler', async (t) => {
  const h = await fixture(t);
  const r = await (await h.post('criar', { tipo: 'investigar', texto: 'Veja por que o RM recusou', servidor: 'cetenco-hml', solicitacao: 14693, anexo: { rotulo: 'Diagnóstico da solicitação 14693', texto: 'RESUMO aberta...\nlinha 2' } })).json();
  assert.deepEqual([r.tarefa.estado, r.tarefa.tipo, r.tarefa.contexto.servidor, r.tarefa.contexto.solicitacao, r.tarefa.contexto.projeto], ['nova', 'investigar', 'cetenco-hml', 14693, h.root]);
  assert.equal(r.tarefa.anexo.texto, 'RESUMO aberta...\nlinha 2');
  const nota = await (await h.post('criar', { tipo: 'nota', texto: 'Só uma nota' })).json();
  assert.deepEqual([nota.tarefa.contexto.solicitacao, nota.tarefa.anexo], [undefined, undefined]);
  const ls = await (await h.post('listar', {}, { origin: h.origin })).json();
  assert.deepEqual(ls.tarefas.map((x: { id: string }) => x.id).sort(), [r.tarefa.id, nota.tarefa.id].sort());
  // Cancelar uma que ninguém leu; uma lida não se cancela.
  const cancelada = await (await h.post('cancelar', { id: nota.tarefa.id }, { origin: h.origin })).json();
  assert.equal(cancelada.tarefa.estado, 'cancelada');
  assert.equal((await h.post('cancelar', { id: nota.tarefa.id }, { origin: h.origin })).status, 409, 'já cancelada');
  marcarLida(r.tarefa.id);
  const lida = await h.post('cancelar', { id: r.tarefa.id }, { origin: h.origin });
  assert.equal(lida.status, 409);
  assert.match((await lida.json()).error, /O agente já leu essa mensagem/);
  concluirTarefa(r.tarefa.id, 'A causa é o item sem tarefa');
  assert.equal(lerTarefa(r.tarefa.id)!.estado, 'concluida');
  const diario = lerDiario({ limite: 1000 }).entradas.filter((e) => e.ator === 'tela' && e.comando.startsWith('Mensagem para o agente'));
  assert.deepEqual(diario.map((e) => e.comando), ['Mensagem para o agente · enviar', 'Mensagem para o agente · enviar', 'Mensagem para o agente · cancelar']);
});

test('mensagens para o agente na tela: as rotas exigem sessão e origem, e recusam campo fora do contrato', async (t) => {
  const h = await fixture(t);
  for (const rota of ['listar', 'criar', 'cancelar']) {
    assert.equal((await h.post(rota, {}, { origin: 'http://evil.example' })).status, 403, `${rota} com outra origem`);
    assert.equal((await h.post(rota, {}, { origin: h.origin }, {})).status, 401, `${rota} sem sessão`);
  }
  const ruins: unknown[] = [{ tipo: 'investigar' }, { tipo: 'banana', texto: 'x' }, { tipo: 'nota', texto: '   ' }, { tipo: 'nota', texto: 'x'.repeat(1001) }, { tipo: 'nota', texto: 'x', extra: 1 },
    { tipo: 'nota', texto: 'x', solicitacao: 0 }, { tipo: 'nota', texto: 'x', solicitacao: '5' }, { tipo: 'nota', texto: 'x', servidor: 'y'.repeat(101) }, { tipo: 'nota', texto: 'x', arquivo: 'z'.repeat(501) },
    { tipo: 'nota', texto: 'x', anexo: { rotulo: 'a', texto: 'x'.repeat(4001) } }, { tipo: 'nota', texto: 'x', anexo: { rotulo: 'a', texto: 'b', extra: 1 } }, { tipo: 'nota', texto: 'x', anexo: 'texto' }];
  for (const ruim of ruins) assert.equal((await h.post('criar', ruim)).status, 400, JSON.stringify(ruim).slice(0, 60));
  assert.equal((await h.post('cancelar', { id: 'zz' }, { origin: h.origin })).status, 400);
  assert.equal((await h.post('cancelar', { id: 'ffffffff' }, { origin: h.origin })).status, 404);
  assert.equal((await h.post('listar', { extra: 1 }, { origin: h.origin })).status, 400);
});
