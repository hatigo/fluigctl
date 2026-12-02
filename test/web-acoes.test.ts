import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { PortaSolicitacao, Solicitacao } from '../src/commands/request.js';
import type { Restricao } from '../src/fluig/dataset-rest.js';
import { lerDiario } from '../src/diario.js';
import { startWebApp } from '../src/web/server.js';

const SENHA = 'senha-do-ambiente';
const mov = (seq: number, estado: number, ativo: boolean) => ({ 'processHistoryPK.movementSequence': seq, stateSequence: estado, active: ativo, threadSequence: 0, movementHour: '10:00:00' });
const tarefa = (seq: number, quem: string, status: number) => ({ 'processTaskPK.movementSequence': seq, 'processTaskPK.colleagueId': quem, status, taskObservation: '' });

/** Uma solicitação 77 de `p` v5, parada na tarefa de tratamento (pool) depois da service task 7; uma 88 na service task, rodando. */
function porta(chamadas: string[], estado: { status: number }): PortaSolicitacao {
  const valor = (rs: Restricao[], campo: string) => rs.find((r) => r.campo === campo)?.inicial;
  return {
    async dataset(nome, rs) {
      const id = valor(rs, 'workflowProcessPK.processInstanceId') ?? valor(rs, 'processHistoryPK.processInstanceId') ?? valor(rs, 'processTaskPK.processInstanceId');
      if (nome === 'workflowProcess') return id === '77' || id === '88' ? [{ processId: 'p', version: 5, status: estado.status }] : [];
      if (nome === 'processHistory') return id === '88' ? [mov(1, 7, true)] : [mov(1, 7, false), mov(2, 8, true)];
      if (nome === 'processTask') return id === '88' ? [tarefa(1, 'System:Auto', 0)] : [tarefa(1, 'System:Auto', 2), tarefa(2, 'Pool:Group:suporte', 0)];
      if (nome === 'processState') return [{ 'processStatePK.sequence': 7, stateName: 'Envia ao RM' }, { 'processStatePK.sequence': 8, stateName: 'Tratar erro' }];
      throw new Error(nome);
    },
    async iniciar() { throw new Error('não deveria iniciar'); },
    async iniciarSemEnviar() { throw new Error('não deveria iniciar'); },
    async mover(id, corpo) { chamadas.push(`mover ${id} ${JSON.stringify(corpo)}`); },
    async assumir(id, thread) { chamadas.push(`assumir ${id} ${thread}`); },
    async cancelar(id, motivo) { chamadas.push(`cancelar ${id} ${motivo}`); estado.status = 1; },
    async dispararJob(corpo) { chamadas.push(`fireJob ${JSON.stringify(corpo)}`); },
    async campos() { return {}; },
  };
}

/** O que a releitura depois de mover devolve: a origem (movimento 2) saiu de cena e a solicitação está na etapa 7; ou ainda aberta; ou a leitura falha. */
type Releitura = 'conferida' | 'ainda-aberta' | 'falha';
const depoisDeMover = (como: Releitura): Solicitacao => ({
  id: 77, processId: 'p', versao: 5, status: 0, campos: {},
  movimentos: como === 'ainda-aberta'
    ? [{ sequencia: 2, estado: 8, nomeEstado: 'Tratar erro', ativo: true, thread: 0, quando: '10:00:00', tarefas: [{ responsavel: 'Pool:Group:suporte', status: 0, observacao: '' }] }]
    : [{ sequencia: 2, estado: 8, nomeEstado: 'Tratar erro', ativo: false, thread: 0, quando: '10:00:00', tarefas: [{ responsavel: 'Pool:Group:suporte', status: 2, observacao: '' }] }, { sequencia: 3, estado: 7, nomeEstado: 'Envia ao RM', ativo: true, thread: 0, quando: '10:01:00', tarefas: [{ responsavel: 'System:Auto', status: 0, observacao: '' }] }],
});

async function fixture(t: test.TestContext, agora: () => number = Date.now) {
  const home = mkdtempSync(join(tmpdir(), 'web-acoes-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(root, { recursive: true });
  const chamadas: string[] = [];
  const estado = { status: 0 };
  const releitura = { como: 'conferida' as Releitura };
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } },
    sqlHistory: { directory: join(home, 'hist') },
    history: { directory: join(home, 'operations') },
    acoes: { porta: porta(chamadas, estado), agora, ler: async () => { if (releitura.como === 'falha') throw new Error('sem rede'); return depoisDeMover(releitura.como); }, etapas: async (_s, _p, processo, versao) => (processo === 'p' && versao === 5 ? [{ estado: 7, nome: 'Envia ao RM' }, { estado: 8, nome: 'Tratar erro' }] : []) },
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
  const historico = async () => ((await (await get('/api/operations/history')).json()).entries as Array<Record<string, string>>).map((e) => ({ domain: e.domain, action: e.action, state: e.state, id: e.id, target: e.target, message: e.message }));
  return { releitura, historico, post, cadastrar, contexto, chamadas, estado };
}

test('etapas: as etapas da versão do processo, validadas, e só leitura', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/etapas', { server: 'hml', revision: lista.revision, processo: 'p', versao: 5 }, ctx)).json();
  assert.deepEqual(r.etapas, [{ estado: 7, nome: 'Envia ao RM' }, { estado: 8, nome: 'Tratar erro' }]);
  for (const ruim of [{ processo: '../x', versao: 5 }, { processo: 'p', versao: 0 }, { processo: 'p' }, { processo: 'p', versao: 5, extra: 1 }]) assert.equal((await h.post('/api/diag/etapas', { server: 'hml', revision: lista.revision, ...ruim }, ctx)).status, 400, JSON.stringify(ruim));
  assert.deepEqual(h.chamadas, []);
});

test('mover: simular não escreve; executar em hml escreve (assumindo a tarefa do pool); a service task rodando é recusada', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const base = { server: 'hml', revision: lista.revision, numero: 77, acao: 'mover', para: 7, comentario: 'refaturar' };
  const sim = await (await h.post('/api/diag/acao', { ...base, simular: true }, ctx)).json();
  assert.deepEqual([sim.simulado, sim.executado, sim.producao, sim.de.estado, sim.de.nome, sim.de.responsavel, sim.assumida, sim.para], [true, false, false, 8, 'Tratar erro', 'Pool:Group:suporte', true, 7]);
  assert.deepEqual(h.chamadas, [], 'simular não escreve nada');
  const exec = await (await h.post('/api/diag/acao', { ...base, simular: false }, ctx)).json();
  assert.deepEqual([exec.executado, exec.simulado], [true, false]);
  assert.deepEqual(h.chamadas, ['assumir 77 0', `mover 77 ${JSON.stringify({ movementSequence: 2, targetState: 7, formFields: {}, comment: 'refaturar' })}`]);
  h.chamadas.length = 0;
  const rodando = await h.post('/api/diag/acao', { ...base, numero: 88, simular: false }, ctx);
  assert.equal(rodando.status, 409);
  assert.match((await rodando.json()).error, /service task 7 "Envia ao RM", que o job do servidor ainda vai rodar/);
  const comoGestor = await (await h.post('/api/diag/acao', { ...base, numero: 88, simular: true, gestor: true }, ctx)).json();
  assert.deepEqual([comoGestor.de.estado, comoGestor.de.responsavel, comoGestor.pulouServiceTask], [7, 'System:Auto', true]);
  assert.equal((await h.post('/api/diag/acao', { ...base, numero: 88, simular: true, gestor: 'sim' }, ctx)).status, 400);
  assert.equal((await h.post('/api/diag/acao', { ...base, acao: 'cancelar', simular: true, gestor: true }, ctx)).status, 400);
  // fire-job: só na service task; simular não escreve, executar manda o corpo do fireJob.
  const fj = { server: 'hml', revision: lista.revision, numero: 88, acao: 'disparar' };
  const simJob = await (await h.post('/api/diag/acao', { ...fj, simular: true }, ctx)).json();
  assert.deepEqual([simJob.acao, simJob.de.estado, simJob.de.nome], ['disparar', 7, 'Envia ao RM']);
  assert.deepEqual(h.chamadas, []);
  const execJob = await (await h.post('/api/diag/acao', { ...fj, simular: false }, ctx)).json();
  assert.equal(execJob.executado, true);
  assert.deepEqual(h.chamadas, [`fireJob ${JSON.stringify({ processInstanceId: 88, stateSequenceId: 7, processId: 'p', processVersion: 5, threadSequence: 0, userId: 'u' })}`]);
  h.chamadas.length = 0;
  const foraDeServiceTask = await h.post('/api/diag/acao', { ...fj, numero: 77, simular: true }, ctx);
  assert.equal(foraDeServiceTask.status, 409);
  assert.match((await foraDeServiceTask.json()).error, /não está numa service task/);
  const naoExiste = await h.post('/api/diag/acao', { ...base, numero: 5, simular: true }, ctx);
  assert.equal(naoExiste.status, 404);
  assert.deepEqual(h.chamadas, [], 'nada foi escrito nos casos recusados');
});

test('cancelar: pede o motivo, simula sem escrever e cancela conferindo no servidor', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  assert.equal((await h.post('/api/diag/acao', { server: 'hml', revision: lista.revision, numero: 77, acao: 'cancelar', simular: true }, ctx)).status, 400, 'sem motivo');
  const base = { server: 'hml', revision: lista.revision, numero: 77, acao: 'cancelar', comentario: 'duplicada' };
  const sim = await (await h.post('/api/diag/acao', { ...base, simular: true }, ctx)).json();
  assert.deepEqual([sim.simulado, sim.processId, sim.versao], [true, 'p', 5]);
  assert.deepEqual(h.chamadas, []);
  const exec = await (await h.post('/api/diag/acao', { ...base, simular: false }, ctx)).json();
  assert.equal(exec.executado, true);
  assert.deepEqual(h.chamadas, ['cancelar 77 duplicada']);
  const depois = await h.post('/api/diag/acao', { ...base, simular: true }, ctx);
  assert.equal(depois.status, 409, 'já cancelada');
});

test('produção: simular é livre; executar exige a senha digitada, que confere com a do ambiente; nunca devolve a senha', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const base = { server: 'producao', revision: lista.revision, numero: 77, acao: 'mover', para: 7 };
  const sim = await h.post('/api/diag/acao', { ...base, simular: true }, ctx);
  assert.equal(sim.status, 200);
  assert.equal((await sim.json()).producao, true);
  const semSenha = await h.post('/api/diag/acao', { ...base, simular: false }, ctx);
  assert.equal(semSenha.status, 400);
  assert.match((await semSenha.json()).error, /escreve em produção: digite a senha/);
  const errada = await h.post('/api/diag/acao', { ...base, simular: false, senha: 'errada' }, ctx);
  assert.equal(errada.status, 403);
  assert.ok(!JSON.stringify(await errada.json()).includes('errada'));
  assert.deepEqual(h.chamadas, [], 'senha errada não escreve');
  const certa = await h.post('/api/diag/acao', { ...base, simular: false, senha: SENHA }, ctx);
  assert.equal(certa.status, 200);
  assert.ok(!JSON.stringify(await certa.json()).includes(SENHA));
  assert.equal(h.chamadas.length, 2, 'assumiu e moveu');
});

test('produção: cinco senhas erradas travam por um minuto, mesmo com a certa', async (t) => {
  let agora = Date.UTC(2026, 10, 12, 12, 0, 0);
  const h = await fixture(t, () => agora);
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const exec = (senha: string) => h.post('/api/diag/acao', { server: 'producao', revision: lista.revision, numero: 77, acao: 'mover', para: 7, simular: false, senha }, ctx);
  for (let i = 0; i < 5; i++) assert.equal((await exec(`x${i}`)).status, 403);
  assert.equal((await exec(SENHA)).status, 429);
  agora += 60_001;
  assert.equal((await exec(SENHA)).status, 200);
});

test('validação e sessão: campos fora do contrato, ação inválida, simular obrigatório e rotas exigem a sessão e a origem', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const base = { server: 'hml', revision: lista.revision, numero: 77, acao: 'mover', para: 7, simular: true };
  for (const ruim of [{ acao: 'apagar' }, { simular: undefined }, { simular: 'sim' }, { numero: 0 }, { numero: '77' }, { para: undefined }, { comentario: 'x'.repeat(501) }, { senha: 7 }, { extra: 1 }]) assert.equal((await h.post('/api/diag/acao', { ...base, ...ruim }, ctx)).status, 400, JSON.stringify(ruim));
});

test('histórico: cada ação executada vira uma linha em Operações; simulação, senha errada e a recusa antes de enviar não escondem nada', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const base = { server: 'hml', revision: lista.revision, numero: 77, simular: false };
  await h.post('/api/diag/acao', { ...base, acao: 'mover', para: 7, comentario: 'refaturar', simular: true }, ctx);
  assert.deepEqual(await h.historico(), [], 'simular não deixa rastro');
  await h.post('/api/diag/acao', { ...base, acao: 'mover', para: 7, comentario: 'refaturar' }, ctx);
  await h.post('/api/diag/acao', { ...base, acao: 'mover', para: 8 }, ctx);
  await h.post('/api/diag/acao', { ...base, acao: 'cancelar', comentario: 'duplicada' }, ctx);
  await h.post('/api/diag/acao', { ...base, numero: 88, acao: 'mover', para: 7 }, ctx); // a solicitação já foi cancelada acima: recusada antes de enviar
  const [recusada, cancelar, repetir, mover] = await h.historico(); // a mais nova vem primeiro
  assert.deepEqual([mover!.action, mover!.state, mover!.id, mover!.target, mover!.domain], ['mover', 'verified', '77', 'hml', 'Suporte · solicitação']);
  assert.match(mover!.message!, /Movida: de 8 "Tratar erro" para 7\. Conferida: a etapa de origem saiu de cena; agora está em 7 "Envia ao RM"\. Motivo: refaturar/);
  assert.deepEqual([repetir!.action, repetir!.state], ['repetir', 'verified'], 'mover para a etapa em que já está é repetir');
  assert.deepEqual([cancelar!.action, cancelar!.state], ['cancelar', 'verified']);
  assert.match(cancelar!.message!, /conferida.*Motivo: duplicada/);
  assert.deepEqual([recusada!.state, recusada!.id], ['failed', '88']);
  assert.match(recusada!.message!, /^Não enviada: a solicitação 88 não está aberta/);
  // O mesmo resultado aparece no diário de execução, ao lado do que o terminal fez, como ação da tela.
  const noDiario = lerDiario({ limite: 1000 }).entradas.filter((e) => e.ator === 'tela' && e.comando.startsWith('Suporte · solicitação')).slice(-4);
  assert.deepEqual(noDiario.map((e) => [e.comando, e.efeito, e.servidor, e.estado, e.args]), [
    ['Suporte · solicitação · mover', 'servidor', 'hml', 'ok', '77'],
    ['Suporte · solicitação · repetir', 'servidor', 'hml', 'ok', '77'],
    ['Suporte · solicitação · cancelar', 'servidor', 'hml', 'ok', '77'],
    ['Suporte · solicitação · mover', 'servidor', 'hml', 'erro', '88'],
  ]);
});

test('histórico: em produção a senha errada não vira linha, e a certa registra o servidor como produção', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const corpo = { server: 'producao', revision: lista.revision, numero: 77, acao: 'mover', para: 7, simular: false };
  assert.equal((await h.post('/api/diag/acao', { ...corpo, senha: 'errada' }, ctx)).status, 403);
  assert.deepEqual(await h.historico(), []);
  assert.equal((await h.post('/api/diag/acao', { ...corpo, senha: 'senha-do-ambiente' }, ctx)).status, 200);
  const [linha] = await h.historico();
  assert.equal(linha!.target, 'producao (produção)');
  assert.ok(!JSON.stringify(linha).includes('senha-do-ambiente'));
});

test('mover relê a solicitação: conferida vira Conferido; origem ainda aberta é incerta; leitura que falha fica só aceita', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const base = { server: 'hml', revision: lista.revision, numero: 77, acao: 'mover', para: 7, simular: false };
  const feita = await (await h.post('/api/diag/acao', base, ctx)).json();
  assert.deepEqual([feita.conferencia.estado, feita.conferencia.onde], ['conferida', '7 "Envia ao RM"']);
  h.releitura.como = 'ainda-aberta';
  const aberta = await (await h.post('/api/diag/acao', base, ctx)).json();
  assert.equal(aberta.conferencia.estado, 'ainda-aberta');
  assert.match(aberta.conferencia.texto, /ainda aparece aberta/);
  h.releitura.como = 'falha';
  const falha = await (await h.post('/api/diag/acao', base, ctx)).json();
  assert.equal(falha.conferencia.estado, 'nao-lida');
  assert.deepEqual((await h.historico()).map((e) => e.state), ['accepted', 'uncertain', 'verified'], 'a mais nova primeiro: aceita, incerta, conferida');
  const sim = await (await h.post('/api/diag/acao', { ...base, simular: true }, ctx)).json();
  assert.equal(sim.conferencia, undefined, 'simular não relê nem confere');
});
