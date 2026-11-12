import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import type { DadosDaFila } from '../src/commands/request-fila.js';
import type { FiltrosDaBusca } from '../src/commands/request-find.js';
import type { Solicitacao } from '../src/commands/request.js';
import { ErroFluigctl } from '../src/errors.js';
import { ErroLogFluig, type ParametrosDeLog, type ResultadoLog } from '../src/fluig/logs.js';
import type { Lido } from '../src/fluig/leitura.js';
import { startWebApp } from '../src/web/server.js';

const SENHA = 'senha-diag-123';

type Seams = { agora?: () => number; busca?: (host: string, filtros: FiltrosDaBusca) => Array<Record<string, unknown>>; ler?: (host: string) => Lido; logs?: (p: ParametrosDeLog, host: string) => Promise<ResultadoLog>; fila?: (host: string, processo?: string) => DadosDaFila; solicitacao?: (id: number) => Solicitacao | undefined };
async function fixture(t: test.TestContext, seams: Seams = {}) {
  const home = mkdtempSync(join(tmpdir(), 'web-diag-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(root, { recursive: true });
  const lidos: string[] = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } },
    sqlHistory: { directory: join(home, 'hist') },
    diagnostico: {
      ...(seams.agora ? { agora: seams.agora } : {}),
      ler: async (server) => { lidos.push(server.host); return (seams.ler ?? (() => ({})))(server.host); },
      fila: async (server, _s, processo) => (seams.fila ?? (() => ({ abertas: [], movimentosAtivos: [], tarefasAbertas: [], falhas: [], nomesDeEstado: async () => new Map(), versaoEmUso: async () => undefined })))(server.host, processo),
      solicitacao: async (_server, _s, id) => { const s = (seams.solicitacao ?? (() => undefined))(id); if (!s) throw new ErroFluigctl(`a solicitação ${id} não existe em http://x`, 3); return { solicitacao: s, versaoEmUso: 9 }; },
      busca: async (server, _s, filtros) => (seams.busca ?? (() => []))(server.host, filtros),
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
  for (const rota of ['/api/diag/regras', '/api/diag/lint', '/api/diag/usos', '/api/diag/comparar', '/api/diag/diferenca', '/api/diag/log', '/api/diag/fila', '/api/diag/liberar-producao', '/api/diag/revogar-producao', '/api/diag/saude', '/api/diag/resumo-log', '/api/diag/busca', '/api/diag/solicitacao']) {
    assert.equal((await h.post(rota, {}, ctx, {})).status, 403, `${rota} sem origem`);
    assert.equal((await h.post(rota, {}, ctx, { origin: 'http://evil.example' })).status, 403, `${rota} com outra origem`);
    assert.equal((await fetch(h.origin + rota, { method: 'POST', headers: { origin: h.origin, 'content-type': 'application/json', ...ctx }, body: '{}' })).status, 401, `${rota} sem sessão`);
  }
  const regras = await (await h.post('/api/diag/regras', {}, ctx)).json();
  assert.ok(regras.regras.some((r: { id: string }) => r.id === 'campo-inexistente'));
});

const AGORA = Date.now();
const MIN = 60_000, D = 86_400_000;
const aberta = (id: number, processId: string, version: number) => ({ 'workflowProcessPK.processInstanceId': id, processId, version, status: 0 });
const mov = (id: number, seq: number, estado: number, atraso: number) => ({ 'processHistoryPK.processInstanceId': id, 'processHistoryPK.movementSequence': seq, stateSequence: estado, movementDatetime: AGORA - atraso });
const tarefa = (id: number, seq: number, quem: string, atraso: number) => ({ 'processTaskPK.processInstanceId': id, 'processTaskPK.movementSequence': seq, 'processTaskPK.colleagueId': quem, startDate: AGORA - atraso });

test('fila: devolve as solicitações com problema, o resumo e o corte; filtra por processo e por prazo; bloqueia produção; valida', async (t) => {
  const pedidos: Array<string | undefined> = [];
  const h = await fixture(t, { fila: (_host, processo) => {
    pedidos.push(processo);
    return {
      abertas: [aberta(1, 'p', 9), aberta(2, 'p', 9), aberta(3, 'q', 1)],
      movimentosAtivos: [mov(1, 1, 12, 5 * D), mov(2, 1, 10, 30 * MIN), mov(3, 1, 12, D)],
      tarefasAbertas: [tarefa(1, 1, 'Pool:Group:suporte', 5 * D), tarefa(2, 1, 'System:Auto', 30 * MIN), tarefa(3, 1, 'ana', D)],
      falhas: [], nomesDeEstado: async () => new Map([[10, 'Envia e-mail'], [12, 'Aprovar']]), versaoEmUso: async (p) => (p === 'p' ? 9 : 5),
    };
  } });
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/fila', { server: 'hml', revision: lista.revision }, ctx)).json();
  assert.equal(r.blocked, false);
  assert.deepEqual(r.itens.map((i: { id: number; marcas: string[]; estados: string[] }) => [i.id, i.marcas, i.estados]), [[1, ['SEM-DONO'], ['Aprovar']], [2, ['PARADA'], ['Envia e-mail']]]);
  assert.deepEqual([r.abertas, r.porMarca, r.desatualizadas, r.truncado], [3, { PARADA: 1, FALHOU: 0, 'SEM-DONO': 1, 'COM-PESSOA': 0 }, 1, false]);
  assert.ok(!JSON.stringify(r).includes(SENHA));
  const todas = await (await h.post('/api/diag/fila', { server: 'hml', revision: lista.revision, todas: true, paradaHa: '12h', processo: 'p' }, ctx)).json();
  assert.deepEqual(pedidos.at(-1), 'p');
  assert.deepEqual(todas.itens.map((i: { id: number }) => i.id), [1, 2], 'o filtro de processo vale; q fica fora');
  const prod = await (await h.post('/api/diag/fila', { server: 'producao', revision: lista.revision }, ctx)).json();
  assert.deepEqual([prod.blocked, prod.command], [true, 'fluigctl request stuck --server producao']);
  assert.equal(pedidos.length, 2, 'produção não foi lida');
  for (const ruim of [{ server: 'hml', revision: lista.revision, paradaHa: '3 dias' }, { server: 'hml', revision: lista.revision, processo: '../x' }, { server: 'hml', revision: lista.revision, extra: 1 }]) assert.equal((await h.post('/api/diag/fila', ruim, ctx)).status, 400, JSON.stringify(ruim));
});

test('solicitação: o diagnóstico escrito como no terminal, com o log se pedido; solicitação inexistente é 404; produção é bloqueada; valida', async (t) => {
  const s: Solicitacao = { id: 77, processId: 'p', versao: 5, status: 0, campos: {}, movimentos: [{ sequencia: 2, estado: 7, nomeEstado: 'Envia e-mail', ativo: true, thread: 0, quando: '', quandoMs: AGORA - 25 * MIN, tarefas: [{ responsavel: 'System:Auto', status: 0, observacao: '', desdeMs: AGORA - 25 * MIN }] }] };
  const pedidos: ParametrosDeLog[] = [];
  let logInstalado = true;
  const h = await fixture(t, {
    solicitacao: (id) => (id === 77 ? s : undefined),
    logs: async (p) => { pedidos.push(p); if (!logInstalado) throw new ErroLogFluig('o dataset dsFluigctlLog não está instalado em x', 3); return { entradas: ['2026-11-11 11:40:00,000 ERROR [x] (t) 77 falhou'], posicao: 1, tamanho: 1, rotacionado: false, pulado: 0, arquivo: 'server.log' }; },
  });
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/solicitacao', { server: 'hml', revision: lista.revision, numero: 77 }, ctx)).json();
  assert.equal(r.diagnostico.situacao, 'aberta');
  assert.match(r.texto, /^solicitação 77 {2}p v5 \(em uso: v9\)\n\nRESUMO {2}aberta, na service task "Envia e-mail" há 25 min, esperando o job do servidor/);
  assert.match(r.texto, /ATENÇÃO\n(?:.*\n)* {2}parada na service task "Envia e-mail" há 25 min/);
  assert.match(r.texto, /O QUE VALE RODAR \(nada disto foi executado\)/);
  assert.ok(!r.texto.includes('LOG DO SERVIDOR'));
  assert.match(r.rat, /^Demanda apresentada\n\[confirmar: como o cliente relatou a demanda\] A solicitação 77 do processo "p" estava aberta/);
  assert.ok(!r.rat.includes('Consultado o registro de funcionamento'), 'sem --log, o log não entra no RAT');
  const comFeito = await (await h.post('/api/diag/solicitacao', { server: 'hml', revision: lista.revision, numero: 77, feito: ['Reprocessada a etapa.'] }, ctx)).json();
  assert.match(comFeito.rat, /- Reprocessada a etapa\.\n/);
  assert.equal((await h.post('/api/diag/solicitacao', { server: 'hml', revision: lista.revision, numero: 77, feito: 'x' }, ctx)).status, 400);
  assert.equal((await h.post('/api/diag/solicitacao', { server: 'hml', revision: lista.revision, numero: 77, feito: Array(21).fill('a') }, ctx)).status, 400);
  const comLog = await (await h.post('/api/diag/solicitacao', { server: 'hml', revision: lista.revision, numero: 77, log: true }, ctx)).json();
  assert.match(comLog.texto, /LOG DO SERVIDOR \(entradas que citam o número\)\n {2}2026-11-11 11:40:00,000 ERROR \[x\] \(t\) 77 falhou/);
  assert.deepEqual([pedidos[0]!.grep, pedidos[0]!.linhas], ['77', 15]);
  assert.ok(pedidos[0]!.desdeMin! >= 30 && pedidos[0]!.desdeMin! <= 32, 'a janela é a idade da parada mais uma margem');
  logInstalado = false;
  const semLog = await (await h.post('/api/diag/solicitacao', { server: 'hml', revision: lista.revision, numero: 77, log: true }, ctx)).json();
  assert.match(semLog.texto, /LOG DO SERVIDOR.*\n {2}o dataset de log não está instalado neste servidor: rode no terminal fluigctl logs install --server hml/);
  const naoExiste = await h.post('/api/diag/solicitacao', { server: 'hml', revision: lista.revision, numero: 5 }, ctx);
  assert.equal(naoExiste.status, 404);
  assert.match((await naoExiste.json()).error, /a solicitação 5 não existe/);
  const prod = await (await h.post('/api/diag/solicitacao', { server: 'producao', revision: lista.revision, numero: 77 }, ctx)).json();
  assert.deepEqual([prod.blocked, prod.command], [true, 'fluigctl request diagnose 77 --server producao']);
  for (const ruim of [{ numero: '77' }, { numero: 0 }, { numero: 1.5 }, { numero: 2 ** 31 }, {}, { numero: 77, extra: 1 }]) assert.equal((await h.post('/api/diag/solicitacao', { server: 'hml', revision: lista.revision, ...ruim }, ctx)).status, 400, JSON.stringify(ruim));
});

test('fila: a causa da falha vai junto, sem números, para a tela agrupar', async (t) => {
  const falha = (id: number, texto: string) => ({ 'processTaskPK.processInstanceId': id, 'processTaskPK.movementSequence': 1, taskObservation: texto });
  const h = await fixture(t, { fila: () => ({
    abertas: [aberta(1, 'p', 9), aberta(2, 'p', 9), aberta(3, 'p', 9)],
    movimentosAtivos: [mov(1, 2, 12, 5 * D), mov(2, 2, 12, 4 * D), mov(3, 2, 12, 3 * D)],
    tarefasAbertas: [tarefa(1, 2, 'Pool:Group:suporte', 5 * D), tarefa(2, 2, 'Pool:Group:suporte', 4 * D), tarefa(3, 2, 'Pool:Group:suporte', 3 * D)],
    falhas: [falha(1, 'Atividade de serviço executada com falha: Tentativa: 2 - Erro ao gravar no RM: IDMOV 4510 não existe'), falha(2, 'Atividade de serviço executada com falha: Tentativa: 1 - Erro ao gravar no RM: IDMOV 77 não existe')],
    nomesDeEstado: async () => new Map([[12, 'Tratar erro']]), versaoEmUso: async () => 9,
  }) });
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/fila', { server: 'hml', revision: lista.revision }, ctx)).json();
  const porId = (id: number) => r.itens.find((i: { id: number }) => i.id === id);
  assert.equal(porId(1).causa, 'Erro ao gravar no RM: IDMOV 4510 não existe');
  assert.equal(porId(1).causaChave, porId(2).causaChave, 'o mesmo erro com outro número é a mesma causa');
  assert.equal(porId(1).causaChave, 'erro ao gravar no rm: idmov # não existe');
  assert.equal(porId(3).causa, undefined, 'sem falha registrada, sem causa');
});

test('solicitação: traz os campos (credencial oculta), a linha do tempo e, da service task que falhou, o script, os datasets e a linha do erro', async (t) => {
  const s: Solicitacao = {
    id: 90, processId: 'p', versao: 5, status: 0, campos: { codColigada: '1', senhaRm: 'segredo-123', obs: 'x'.repeat(600) },
    movimentos: [
      { sequencia: 1, estado: 4, nomeEstado: 'Início', ativo: false, thread: 0, quando: '', quandoMs: AGORA - 3 * D, tarefas: [{ responsavel: 'ana', status: 2, observacao: '' }] },
      { sequencia: 2, estado: 7, nomeEstado: 'Envia ao RM', ativo: false, thread: 0, quando: '', quandoMs: AGORA - 2 * D, tarefas: [{ responsavel: 'System:Auto', status: 2, observacao: 'Atividade de serviço executada com falha: Tentativa: 1 - Erro java.lang.Exception: IDMOV não existe no RM - Tempo 2 s' }] },
      { sequencia: 3, estado: 8, nomeEstado: 'Tratar erro', ativo: true, thread: 0, quando: '', quandoMs: AGORA - 2 * D, tarefas: [{ responsavel: 'Pool:Group:suporte', status: 0, observacao: '' }] },
    ],
  };
  const h = await fixture(t, { solicitacao: (id) => (id === 90 ? s : undefined) });
  h.escreve('workflow/scripts/p.servicetask7.js', 'var d = DatasetFactory.getDataset("dsRm", null, [], null);\nvar o = DatasetFactory.getDataset("dsFora", null, [], null);\nif (!d) {\n  throw "IDMOV não existe no RM";\n}\n');
  h.escreve('datasets/dsRm.js', 'function createDataset() {}\n');
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/solicitacao', { server: 'hml', revision: lista.revision, numero: 90 }, ctx)).json();
  assert.ok(!JSON.stringify(r).includes('segredo-123'), 'o valor de um campo de senha não sai');
  assert.deepEqual(r.campos.map((c: { nome: string; valor: string }) => [c.nome, c.valor.length]), [['codColigada', 1], ['obs', 501], ['senhaRm', 8]]);
  assert.equal(r.linhaDoTempo[1].tarefas[0].observacao, 'Atividade de serviço executada com falha: Tentativa: 1 - Erro java.lang.Exception: IDMOV não existe no RM', 'a observação da tarefa vem limpa, para ler o que a etapa registrou');
  assert.equal(r.linhaDoTempo[0].tarefas[0].observacao, undefined, 'sem observação, sem o campo');
  assert.deepEqual(r.linhaDoTempo.map((m: { sequencia: number; estado: string; ativo: boolean }) => [m.sequencia, m.estado, m.ativo]), [[1, 'Início', false], [2, 'Envia ao RM', false], [3, 'Tratar erro', true]]);
  assert.deepEqual(r.codigo, [{ estado: 'Envia ao RM', arquivo: 'workflow/scripts/p.servicetask7.js', datasets: [{ nome: 'dsRm', arquivo: 'datasets/dsRm.js' }, { nome: 'dsFora' }], linha: 4, trecho: 'throw "IDMOV não existe no RM";' }]);
});

test('busca: os filtros chegam ao servidor, o período é aplicado na resposta, produção é bloqueada e a entrada é validada', async (t) => {
  const pedidos: FiltrosDaBusca[] = [];
  const linha = (id: number, status: number, abertaHa: number) => ({ 'workflowProcessPK.processInstanceId': id, processId: 'p', version: 3, status, requesterId: 'ana', startDateProcess: AGORA - abertaHa, endDateProcess: null });
  const h = await fixture(t, { busca: (_host, f) => { pedidos.push(f); return [linha(1, 0, D), linha(2, 0, 40 * D)]; } });
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/busca', { server: 'hml', revision: lista.revision, processo: 'p', status: 'aberta', solicitante: 'ana', versao: 3, desde: '30d' }, ctx)).json();
  assert.deepEqual([pedidos[0]!.processId, pedidos[0]!.situacao, pedidos[0]!.solicitante, pedidos[0]!.versao], ['p', 'aberta', 'ana', 3]);
  assert.deepEqual([r.blocked, r.total, r.truncado, r.achadas.map((a: { id: number }) => a.id)], [false, 1, false, [1]], 'a de 40 dias fica fora do período');
  assert.ok(!JSON.stringify(r).includes(SENHA));
  const vazio = await (await h.post('/api/diag/busca', { server: 'hml', revision: lista.revision }, ctx)).json();
  assert.equal(vazio.total, 2, 'sem filtro, tudo');
  const prod = await (await h.post('/api/diag/busca', { server: 'producao', revision: lista.revision, processo: 'p' }, ctx)).json();
  assert.deepEqual([prod.blocked, prod.command], [true, 'fluigctl request find --server producao --process p']);
  assert.equal(pedidos.length, 2, 'produção não foi lida');
  for (const ruim of [{ status: 'x' }, { processo: '../x' }, { solicitante: 'a b' }, { versao: 0 }, { desde: 'ontem' }, { desde: '2026-11-10', ate: '2026-11-01' }, { extra: 1 }]) assert.equal((await h.post('/api/diag/busca', { server: 'hml', revision: lista.revision, ...ruim }, ctx)).status, 400, JSON.stringify(ruim));
});

test('fila e diagnóstico: usam o prazos.json ao lado do servers.json; o prazo escolhido na tela vale para todos; arquivo estragado é 400', async (t) => {
  const falho = { abertas: [aberta(1, 'rapido', 9)], movimentosAtivos: [mov(1, 1, 12, 2 * D)], tarefasAbertas: [tarefa(1, 1, 'ana', 2 * D)], falhas: [], nomesDeEstado: async () => new Map<number, string>(), versaoEmUso: async () => 9 };
  const h = await fixture(t, { fila: () => falho });
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const arquivo = join(dirname(h.root), 'config', 'prazos.json');
  const fila = async (extra: object = {}) => (await h.post('/api/diag/fila', { server: 'hml', revision: lista.revision, ...extra }, ctx)).json();
  assert.deepEqual((await fila()).itens, [], 'sem arquivo: dois dias com padrão de três não é problema');
  writeFileSync(arquivo, JSON.stringify({ version: 1, prazos: { rapido: { humana: '1d' } } }));
  assert.deepEqual((await fila()).itens.map((i: { id: number; marcas: string[] }) => [i.id, i.marcas]), [[1, ['COM-PESSOA']]], 'o prazo do processo vale');
  assert.deepEqual((await fila({ paradaHa: '7d' })).itens, [], 'o prazo escolhido na tela vale para todos os processos');
  writeFileSync(arquivo, '{');
  const ruim = await h.post('/api/diag/fila', { server: 'hml', revision: lista.revision }, ctx);
  assert.equal(ruim.status, 400);
  assert.match((await ruim.json()).error, /não é um JSON válido/);
});

test('saúde: o painel por processo com as marcas e as versões, produção bloqueada, prazo validado, sem senha', async (t) => {
  const h = await fixture(t, { fila: () => ({
    abertas: [aberta(1, 'p', 8), aberta(2, 'p', 9), aberta(3, 'q', 1)],
    movimentosAtivos: [mov(1, 1, 12, 5 * D), mov(2, 1, 10, 30 * MIN), mov(3, 1, 12, D)],
    tarefasAbertas: [tarefa(1, 1, 'Pool:Group:suporte', 5 * D), tarefa(2, 1, 'System:Auto', 30 * MIN), tarefa(3, 1, 'ana', D)],
    falhas: [], nomesDeEstado: async () => new Map<number, string>(), versaoEmUso: async (p) => (p === 'p' ? 9 : 1),
  }) });
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/saude', { server: 'hml', revision: lista.revision }, ctx)).json();
  assert.equal(r.blocked, false);
  assert.deepEqual([r.abertas, r.problemas, r.desatualizadas], [3, 2, 1]);
  assert.deepEqual(r.processos.map((p: { processId: string; abertas: number; problemas: number; versoes: unknown }) => [p.processId, p.abertas, p.problemas, p.versoes]), [['p', 2, 2, [{ versao: 9, abertas: 1 }, { versao: 8, abertas: 1 }]], ['q', 1, 0, [{ versao: 1, abertas: 1 }]]]);
  assert.ok(!JSON.stringify(r).includes(SENHA));
  const prod = await (await h.post('/api/diag/saude', { server: 'producao', revision: lista.revision }, ctx)).json();
  assert.deepEqual([prod.blocked, prod.command], [true, 'fluigctl request health --server producao']);
  for (const ruim of [{ paradaHa: '3 dias' }, { extra: 1 }]) assert.equal((await h.post('/api/diag/saude', { server: 'hml', revision: lista.revision, ...ruim }, ctx)).status, 400, JSON.stringify(ruim));
});

test('resumo do log: as lentas e os erros de dataset; sem o dataset devolve o comando; produção bloqueada; período validado', async (t) => {
  let instalado = true;
  const h = await fixture(t, { logs: async (p) => {
    if (!instalado) throw new ErroLogFluig('o dataset dsFluigctlLog não está instalado em x', 3);
    const entradas = p.grep === 'executou por' ? ['2026-11-12 08:00:00,103 INFO  [com.fluig.monitoring.jschronos.JSChronos] (default task-1) DatasetFactory.getDataset.dsSTGA executou por 2 segundos'] : p.grep === '###' ? ['2026-11-12 09:00:00,500 ERROR [x.Y] (t) ### dsSTGA - erro: timeout 30'] : [];
    return { entradas, posicao: 1, tamanho: 1, rotacionado: false, pulado: 0, arquivo: 'server.log' };
  } });
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/resumo-log', { server: 'hml', revision: lista.revision, desdeMin: 60 }, ctx)).json();
  assert.deepEqual([r.blocked, r.naoInstalado, r.lentas.map((l: { operacao: string; maiorSeg: number }) => [l.operacao, l.maiorSeg]), r.erros.map((e: { dataset: string }) => e.dataset)], [false, false, [['DatasetFactory.getDataset.dsSTGA', 2]], ['dsSTGA']]);
  assert.ok(!JSON.stringify(r).includes(SENHA));
  instalado = false;
  const semLog = await (await h.post('/api/diag/resumo-log', { server: 'hml', revision: lista.revision }, ctx)).json();
  assert.deepEqual([semLog.naoInstalado, semLog.command], [true, 'fluigctl logs install --server hml']);
  const prod = await (await h.post('/api/diag/resumo-log', { server: 'producao', revision: lista.revision }, ctx)).json();
  assert.deepEqual([prod.blocked, prod.command], [true, 'fluigctl logs summary --server producao']);
  for (const ruim of [{ desdeMin: 0 }, { desdeMin: 99999 }, { desdeMin: '60' }, { extra: 1 }]) assert.equal((await h.post('/api/diag/resumo-log', { server: 'hml', revision: lista.revision, ...ruim }, ctx)).status, 400, JSON.stringify(ruim));
});

test('produção: a leitura de solicitações só abre com a senha digitada, por 15 minutos, e log, comparação e SQL continuam fechados', async (t) => {
  let agora = Date.UTC(2026, 10, 12, 12, 0, 0);
  const lidas: string[] = [];
  const h = await fixture(t, {
    agora: () => agora,
    fila: (host) => { lidas.push(host); return { abertas: [aberta(1, 'p', 9)], movimentosAtivos: [mov(1, 1, 12, 5 * D)], tarefasAbertas: [tarefa(1, 1, 'ana', 5 * D)], falhas: [], nomesDeEstado: async () => new Map<number, string>(), versaoEmUso: async () => 9 }; },
    solicitacao: (id) => (id === 77 ? { id: 77, processId: 'p', versao: 5, status: 0, campos: {}, movimentos: [] } : undefined),
  });
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const liberar = (senha: unknown, extra: object = {}) => h.post('/api/diag/liberar-producao', { server: 'producao', revision: lista.revision, senha, ...extra }, ctx);
  const fila = async () => (await h.post('/api/diag/fila', { server: 'producao', revision: lista.revision }, ctx)).json();

  // Fechada: pede a liberação (e diz o comando do terminal).
  const fechada = await fila();
  assert.deepEqual([fechada.blocked, fechada.precisaLiberar, fechada.command], [true, true, 'fluigctl request stuck --server producao']);
  assert.deepEqual(lidas, [], 'produção não foi lida');

  // Senha errada: 403, e a resposta não ecoa nada; vazia e não-texto: 400; servidor que não é de produção: 400.
  const errada = await liberar('errada');
  assert.equal(errada.status, 403);
  assert.ok(!JSON.stringify(await errada.json()).includes('errada'));
  for (const ruim of ['', 7, undefined]) assert.equal((await liberar(ruim)).status, 400, String(ruim));
  assert.equal((await h.post('/api/diag/liberar-producao', { server: 'hml', revision: lista.revision, senha: SENHA }, ctx)).status, 400);
  assert.equal((await fila()).blocked, true, 'errar não libera');

  // Certa: libera por 15 minutos, e a leitura usa a senha do ambiente (a digitada só autoriza).
  const certa = await liberar(SENHA);
  const r = await certa.json();
  assert.deepEqual([certa.status, r.liberado, r.ate], [200, true, agora + 15 * 60_000]);
  assert.ok(!JSON.stringify(r).includes(SENHA));
  const aberta1 = await fila();
  assert.deepEqual([aberta1.blocked, aberta1.itens.map((i: { id: number }) => i.id), lidas], [false, [1], ['producao.exemplo']]);
  assert.ok(!JSON.stringify(aberta1).includes(SENHA));
  const sol = await (await h.post('/api/diag/solicitacao', { server: 'producao', revision: lista.revision, numero: 77 }, ctx)).json();
  assert.equal(sol.blocked, false);
  for (const rota of ['/api/diag/resumo-log', '/api/diag/log']) {
    const fechadaDeNovo = await (await h.post(rota, { server: 'producao', revision: lista.revision }, ctx)).json();
    assert.equal(fechadaDeNovo.blocked, true, `${rota} continua só pelo terminal`);
  }
  assert.equal((await (await h.post('/api/diag/comparar', { from: 'hml', to: 'producao', revision: lista.revision }, ctx)).json()).blocked, true, 'comparar continua fechado');

  // Vence em 15 minutos e pode ser revogada.
  agora += 15 * 60_000 + 1;
  assert.equal((await fila()).blocked, true, 'expirou');
  await liberar(SENHA);
  assert.equal((await fila()).blocked, false);
  await h.post('/api/diag/revogar-producao', { server: 'producao', revision: lista.revision }, ctx);
  assert.equal((await fila()).blocked, true, 'revogada');
});

test('produção: cinco senhas erradas travam a liberação por um minuto, até a certa', async (t) => {
  let agora = Date.UTC(2026, 10, 12, 12, 0, 0);
  const h = await fixture(t, { agora: () => agora });
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const liberar = (senha: string) => h.post('/api/diag/liberar-producao', { server: 'producao', revision: lista.revision, senha }, ctx);
  for (let i = 0; i < 5; i++) assert.equal((await liberar(`x${i}`)).status, 403);
  assert.equal((await liberar(SENHA)).status, 429, 'travado, mesmo com a senha certa');
  agora += 60_001;
  assert.equal((await liberar(SENHA)).status, 200);
});
