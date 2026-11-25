import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { lerDiario } from '../src/diario.js';
import { ErroFluigctl } from '../src/errors.js';
import { registrarEspera, criarProposta, digitalDoItem, lerProposta } from '../src/propostas.js';
import { listarTarefas } from '../src/tarefas.js';
import { startWebApp } from '../src/web/server.js';

const SENHA = 'senha-do-ambiente';

async function fixture(t: test.TestContext, falhaNoDataset = false) {
  const home = mkdtempSync(join(tmpdir(), 'web-prop-')), root = join(home, 'project'), config = join(home, 'config');
  const estadoAntes = process.env['XDG_STATE_HOME'];
  process.env['XDG_STATE_HOME'] = join(home, 'estado');
  const escreve = (c: string, texto: string) => { mkdirSync(dirname(join(root, c)), { recursive: true }); writeFileSync(join(root, c), texto); };
  mkdirSync(root, { recursive: true });
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base']);
  escreve('datasets/dsA.js', 'function createDataset() {}\n');
  const chamadas: string[] = [];
  const dataset = async (o: { dryRun?: boolean; senha?: string }) => {
    chamadas.push(`dataset ${o.dryRun ? 'dry' : 'real'}`);
    if (falhaNoDataset && !o.dryRun) throw new ErroFluigctl('dataset: o servidor recusou', 7);
    return { nome: 'dsA', acao: 'update', bytes: 30, jaIgual: false, conferido: !o.dryRun };
  };
  const mover = async (_o: unknown, numero: number, para: number, _c: unknown, _m: unknown, simular: boolean) => {
    chamadas.push(`mover ${numero}→${para} ${simular ? 'dry' : 'real'}`);
    return { de: { sequencia: 2, estado: 8, nomeEstado: 'Tratar erro', ativo: true, thread: 0, quando: '', tarefas: [{ responsavel: 'Pool:Group:suporte', status: 0, observacao: '' }] }, assumida: true };
  };
  const cancelar = async (_o: unknown, numero: number, _motivo: string, simular: boolean) => { chamadas.push(`cancelar ${numero} ${simular ? 'dry' : 'real'}`); return { id: numero, processId: 'p', versao: 5, status: 1, movimentos: [], campos: {} }; };
  const ler = async () => ({ id: 77, processId: 'p', versao: 5, status: 0, campos: {}, movimentos: [{ sequencia: 2, estado: 8, nomeEstado: 'Tratar erro', ativo: false, thread: 0, quando: '', tarefas: [] }, { sequencia: 3, estado: 7, nomeEstado: 'Envia ao RM', ativo: true, thread: 0, quando: '', tarefas: [] }] });
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } }, sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
    mudancas: { push: { dataset: dataset as never } },
    acoes: { mover: mover as never, cancelar: cancelar as never, ler: ler as never },
    propostas: {
      criarGrupo: (async (_o: unknown, grupo: string, _d: string, dry: boolean) => { chamadas.push(`grupo ${grupo} ${dry ? 'dry' : 'real'}`); return { criado: !dry, jaExistia: false }; }) as never,
      adicionarMembro: (async (_o: unknown, grupo: string, login: string, dry: boolean) => { chamadas.push(`membro ${grupo}:${login} ${dry ? 'dry' : 'real'}`); return { colleagueId: 'u1', adicionado: !dry, jaEstava: false }; }) as never,
      liberarVersao: (async (_o: unknown, processId: string, dry: boolean) => { chamadas.push(`liberar ${processId} ${dry ? 'dry' : 'real'}`); return { versao: 4, liberada: !dry, mensagem: 'OK' }; }) as never,
    },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (caminho: string, corpo: unknown, extra: Record<string, string> = {}) => fetch(url.origin + caminho, { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  const get = (caminho: string) => fetch(url.origin + caminho, { headers });
  t.after(async () => { await app.close(); if (estadoAntes === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = estadoAntes; rmSync(home, { recursive: true, force: true }); });
  async function cadastrar(nome: string, prod = false) {
    const lista = await (await get('/api/servers')).json();
    const r = await post('/api/servers/save', { revision: lista.revision, mode: 'create', name: nome, host: `${nome}.exemplo`, port: 8080, ssl: false, username: 'u', password: SENHA, prod });
    assert.equal(r.status, 200, await r.clone().text());
    return (await (await get('/api/servers')).json()) as { revision: string };
  }
  const contexto = async () => ({ 'x-fluigctl-context': (await (await get('/api/context')).json()).revision as string });
  const proporDataset = (servidor = 'hml') => criarProposta({ ator: 'agente', projeto: root, servidor, tipo: 'publicar', titulo: `Publicar dataset datasets/dsA.js em ${servidor}`, pedido: { itens: ['dataset:datasets/dsA.js'] }, digitais: { 'dataset:datasets/dsA.js': digitalDoItem(root, root, 'dataset:datasets/dsA.js') } });
  const proporMover = (servidor = 'hml') => criarProposta({ ator: 'agente', projeto: root, servidor, tipo: 'solicitacao', titulo: `Mover a solicitação 77 em ${servidor}`, pedido: { acao: 'mover', numero: 77, para: 7, de: 8, comentario: 'refaturar' }, digitais: {} });
  return { post, get, origin: url.origin, headers, cadastrar, contexto, chamadas, root, escreve, proporDataset, proporMover };
}

test('propostas na tela: listar, simular não escreve, aprovar executa pelo caminho de sempre e fecha a proposta', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const p = h.proporDataset();
  const ls = await (await h.post('/api/propostas/listar', {})).json();
  assert.deepEqual(ls.propostas.map((x: { id: string }) => x.id), [p.id]);
  const corpo = { id: p.id, server: 'hml', revision: lista.revision };
  const sim = await (await h.post('/api/propostas/executar', { ...corpo, simular: true }, ctx)).json();
  assert.deepEqual([sim.simulado, sim.resultados.map((r: { estado: string }) => r.estado), sim.proposta.estado], [true, ['ok'], 'pendente']);
  assert.deepEqual(h.chamadas, ['dataset dry'], 'simular não escreve');
  assert.equal(lerProposta(p.id)!.estado, 'pendente');
  h.chamadas.length = 0;
  const feita = await (await h.post('/api/propostas/executar', { ...corpo, simular: false }, ctx)).json();
  assert.equal(feita.proposta.estado, 'executada');
  assert.match(feita.proposta.resultado, /^dsA: atualizado · 30 bytes/);
  assert.deepEqual(h.chamadas, ['dataset real']);
  assert.equal(lerProposta(p.id)!.estado, 'executada');
  // Decidida, não se executa de novo.
  const outra = await h.post('/api/propostas/executar', { ...corpo, simular: false }, ctx);
  assert.equal(outra.status, 409);
  assert.match((await outra.json()).error, /já foi decidida \(executada\)/);
  assert.deepEqual(h.chamadas, ['dataset real'], 'nada foi enviado de novo');
  // O diário mostra a decisão da pessoa ao lado do que o agente propôs.
  const diario = lerDiario({ limite: 1000 }).entradas.filter((e) => e.ator === 'tela');
  assert.ok(diario.some((e) => e.comando === 'Proposta · aprovar' && e.estado === 'ok' && e.args === p.id));
});

test('propostas na tela: conexão errada, outro projeto e arquivo que mudou depois da proposta são recusados sem escrever', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('hml'); const lista = await h.cadastrar('outra'); const ctx = await h.contexto();
  const p = h.proporDataset();
  const errada = await h.post('/api/propostas/executar', { id: p.id, server: 'outra', revision: lista.revision, simular: true }, ctx);
  assert.equal(errada.status, 409);
  assert.match((await errada.json()).error, /para hml: escolha essa conexão/);
  const alheia = criarProposta({ ator: 'agente', projeto: '/outro/projeto', servidor: 'hml', tipo: 'publicar', titulo: 'x', pedido: { itens: ['dataset:datasets/dsA.js'] }, digitais: {} });
  const outroProjeto = await h.post('/api/propostas/executar', { id: alheia.id, server: 'hml', revision: lista.revision, simular: true }, ctx);
  assert.equal(outroProjeto.status, 409);
  assert.match((await outroProjeto.json()).error, /é do projeto \/outro\/projeto/);
  const antes = (await (await h.post('/api/propostas/listar', {}, ctx)).json()).propostas.find((x: { id: string }) => x.id === p.id);
  assert.equal(antes.desatualizada, false, 'arquivo igual ao proposto');
  // O agente mexe no arquivo depois de propor: a pessoa não aprova o que não viu.
  h.escreve('datasets/dsA.js', 'function createDataset() { return "mudou depois"; }\n');
  for (const simular of [true, false]) {
    const mudou = await h.post('/api/propostas/executar', { id: p.id, server: 'hml', revision: lista.revision, simular }, ctx);
    assert.equal(mudou.status, 409, `simular=${simular}`);
    assert.match((await mudou.json()).error, /dsA\.js mudou depois que o agente propôs/);
  }
  const depois = (await (await h.post('/api/propostas/listar', {}, ctx)).json()).propostas.find((x: { id: string }) => x.id === p.id);
  assert.equal(depois.desatualizada, true, 'a lista avisa antes do clique');
  // Proposta com digital ausente nunca passa na conferência.
  const ausente = criarProposta({ ator: 'agente', projeto: h.root, servidor: 'hml', tipo: 'publicar', titulo: 'ausente', pedido: { itens: ['dataset:datasets/naoExiste.js'] }, digitais: { 'dataset:datasets/naoExiste.js': 'ausente' } });
  const listaAusente = (await (await h.post('/api/propostas/listar', {}, ctx)).json()).propostas.find((x: { id: string }) => x.id === ausente.id);
  assert.equal(listaAusente.desatualizada, true, 'digital ausente é sempre desatualizada');
  assert.equal((await h.post('/api/propostas/executar', { id: ausente.id, server: 'hml', revision: lista.revision, simular: true }, ctx)).status, 409);
  assert.deepEqual(h.chamadas, []);
  assert.equal(lerProposta(p.id)!.estado, 'pendente', 'continua pendente: dá para recusar');
});

test('propostas na tela: produção pede a senha digitada para aprovar, e a senha errada não decide nada', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const p = h.proporDataset('producao');
  const corpo = { id: p.id, server: 'producao', revision: lista.revision };
  assert.equal((await h.post('/api/propostas/executar', { ...corpo, simular: true }, ctx)).status, 200, 'simular é livre');
  assert.equal((await h.post('/api/propostas/executar', { ...corpo, simular: false }, ctx)).status, 400, 'sem senha');
  const errada = await h.post('/api/propostas/executar', { ...corpo, simular: false, senha: 'errada' }, ctx);
  assert.equal(errada.status, 403);
  assert.ok(!JSON.stringify(await errada.json()).includes('errada'));
  assert.equal(lerProposta(p.id)!.estado, 'pendente');
  assert.deepEqual(h.chamadas, ['dataset dry']);
  const certa = await (await h.post('/api/propostas/executar', { ...corpo, simular: false, senha: SENHA }, ctx)).json();
  assert.equal(certa.proposta.estado, 'executada');
  assert.ok(!JSON.stringify(lerProposta(p.id)).includes(SENHA));
});

test('propostas na tela: falha ao publicar fecha como "falhou" com o motivo; recusar guarda o motivo e não se decide de novo', async (t) => {
  const h = await fixture(t, true);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const p = h.proporDataset();
  const r = await (await h.post('/api/propostas/executar', { id: p.id, server: 'hml', revision: lista.revision, simular: false }, ctx)).json();
  assert.equal(r.proposta.estado, 'falhou');
  assert.match(r.proposta.resultado, /dsA: dataset: o servidor recusou/);
  const q = h.proporDataset();
  const rec = await (await h.post('/api/propostas/recusar', { id: q.id, motivo: 'não é para publicar agora' })).json();
  assert.deepEqual([rec.proposta.estado, rec.proposta.resultado], ['recusada', 'não é para publicar agora']);
  assert.equal((await h.post('/api/propostas/recusar', { id: q.id })).status, 409);
  assert.equal((await h.post('/api/propostas/executar', { id: q.id, server: 'hml', revision: lista.revision, simular: true }, ctx)).status, 409, 'recusada não se executa');
});

test('propostas na tela: mover e cancelar uma solicitação simulam, executam pelos caminhos da tela e guardam a conferência', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const m = h.proporMover();
  const sim = await (await h.post('/api/propostas/executar', { id: m.id, server: 'hml', revision: lista.revision, simular: true }, ctx)).json();
  assert.deepEqual([sim.simulado, sim.de.nome, sim.assumida, sim.para], [true, 'Tratar erro', true, 7]);
  assert.deepEqual(h.chamadas, ['mover 77→7 dry']);
  h.chamadas.length = 0;
  const feita = await (await h.post('/api/propostas/executar', { id: m.id, server: 'hml', revision: lista.revision, simular: false }, ctx)).json();
  assert.equal(feita.proposta.estado, 'executada');
  assert.match(feita.proposta.resultado, /^Movida\. Conferida: a etapa de origem saiu de cena; agora está em 7 "Envia ao RM"/);
  assert.deepEqual(h.chamadas, ['mover 77→7 real']);
  const c = criarProposta({ ator: 'agente', projeto: h.root, servidor: 'hml', tipo: 'solicitacao', titulo: 'Cancelar a solicitação 77 em hml', pedido: { acao: 'cancelar', numero: 77, comentario: 'duplicada' }, digitais: {} });
  const cancelada = await (await h.post('/api/propostas/executar', { id: c.id, server: 'hml', revision: lista.revision, simular: false }, ctx)).json();
  assert.equal(cancelada.proposta.estado, 'executada');
  assert.match(cancelada.proposta.resultado, /^Cancelada/);
});

test('propostas na tela: as rotas exigem sessão e origem, e recusam campo fora do contrato', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const p = h.proporDataset();
  for (const rota of ['listar', 'recusar', 'executar']) {
    assert.equal((await h.post(`/api/propostas/${rota}`, {}, { origin: 'http://evil.example' })).status, 403, `${rota} com outra origem`);
  }
  for (const ruim of [{ id: 'x' }, { id: '../../x' }, { id: p.id, extra: 1 }, { id: p.id, motivo: 'x'.repeat(301) }, { id: 'ffffffff' }]) {
    const r = await h.post('/api/propostas/recusar', ruim);
    assert.ok([400, 404].includes(r.status), JSON.stringify(ruim));
  }
  for (const ruim of [{ id: p.id, server: 'hml', revision: lista.revision }, { id: p.id, server: 'hml', revision: lista.revision, simular: 'sim' }, { id: p.id, server: 'hml', revision: lista.revision, simular: true, extra: 1 }]) assert.equal((await h.post('/api/propostas/executar', ruim, ctx)).status, 400, JSON.stringify(ruim));
  assert.equal((await h.post('/api/propostas/listar', { extra: 1 })).status, 400);
  assert.equal(lerProposta(p.id)!.estado, 'pendente');
});

test('propostas na tela: pedir ajuste fecha a proposta com o comentário, exige o comentário e não se decide de novo', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const p = h.proporDataset();
  assert.equal((await h.post('/api/propostas/ajustar', { id: p.id })).status, 400, 'sem comentário');
  assert.equal((await h.post('/api/propostas/ajustar', { id: p.id, comentario: '   ' })).status, 400);
  assert.equal((await h.post('/api/propostas/ajustar', { id: p.id, comentario: 'x'.repeat(501) })).status, 400);
  assert.equal((await h.post('/api/propostas/ajustar', { id: p.id, comentario: 'ok', extra: 1 })).status, 400);
  assert.equal(lerProposta(p.id)!.estado, 'pendente');
  const r = await (await h.post('/api/propostas/ajustar', { id: p.id, comentario: 'Use --keep-version' })).json();
  assert.deepEqual([r.proposta.estado, r.proposta.resultado], ['ajuste', 'Use --keep-version']);
  assert.equal((await h.post('/api/propostas/ajustar', { id: p.id, comentario: 'de novo' })).status, 409);
  // O agente que não está esperando a proposta também recebe o pedido, na caixa de entrada.
  const caixa = listarTarefas().filter((x) => x.estado === 'nova' && x.texto.includes(p.id));
  assert.equal(caixa.length, 1);
  assert.match(caixa[0]!.texto, /Use --keep-version/);
  assert.equal(lerProposta(p.id)!.tarefaDoAjuste, caixa[0]!.id, 'a proposta guarda qual mensagem levou o pedido (a tela mostra se o agente leu)');
  assert.equal((await h.post('/api/propostas/executar', { id: p.id, server: 'hml', revision: lista.revision, simular: false }, ctx)).status, 409, 'ajuste não se executa');
  assert.deepEqual(h.chamadas, [], 'nada foi enviado');
  const diario = lerDiario({ limite: 1000 }).entradas.filter((e) => e.ator === 'tela');
  assert.ok(diario.some((e) => e.comando === 'Proposta · pedir ajuste' && e.args === p.id));
  assert.equal((await h.post('/api/propostas/ajustar', { id: 'x', comentario: 'y' })).status, 400);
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
  await h.post('/api/propostas/recusar', { id: b.id });
  assert.equal(((await lista()).find((x) => x.id === b.id) as { agenteEsperando?: boolean }).agenteEsperando, undefined, 'decidida não tem espera');
  assert.equal((await h.post('/api/propostas/limpar', { x: 1 })).status, 400);
  assert.deepEqual(await (await h.post('/api/propostas/limpar', {})).json(), { removidas: 1 });
  assert.deepEqual((await lista()).map((x) => x.id), [a.id], 'a pendente continua');
});

test('propostas v2 na tela: revisão (lint + diff), arquivo commitado, grupo, versão, política na UI e SSE (/api/events)', async (t) => {
  const h = await fixture(t);
  const cfgAntes = process.env['XDG_CONFIG_HOME'];
  process.env['XDG_CONFIG_HOME'] = join(h.root, '..', 'cfg-pol');
  t.after(() => { if (cfgAntes === undefined) delete process.env['XDG_CONFIG_HOME']; else process.env['XDG_CONFIG_HOME'] = cfgAntes; });

  const lista = await h.cadastrar('prod', true); const ctx = await h.contexto();
  h.escreve('datasets/dsA.js', 'const fn = () => 1;\n');
  const p = h.proporDataset('prod');

  // Revisão traz lint e diff do arquivo proposto.
  const rev = await (await h.post('/api/propostas/revisao', { id: p.id }, ctx)).json();
  assert.deepEqual(rev.arquivos, ['datasets/dsA.js']);
  assert.ok(rev.lint.erros >= 1, 'ES6 arrow detectado no lint da revisão');
  assert.match(rev.diff, /datasets\/dsA\.js/);

  // Arquivo commitado também pode ser simulado e executado via proposta.
  execFileSync('git', ['-C', h.root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A'], { stdio: 'pipe' });
  execFileSync('git', ['-C', h.root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'commitado'], { stdio: 'pipe' });
  const simCommit = await (await h.post('/api/propostas/executar', { id: p.id, server: 'prod', revision: lista.revision, simular: true }, ctx)).json();
  assert.equal(simCommit.resultados[0].estado, 'ok');

  // Grupo e liberação de versão: simulam e executam (com senha em produção).
  const pg = criarProposta({ ator: 'agente', projeto: h.root, servidor: 'prod', tipo: 'grupo', titulo: 'Criar grupo suporte', pedido: { acao: 'criar', grupo: 'suporte' }, digitais: {} });
  const simG = await (await h.post('/api/propostas/executar', { id: pg.id, server: 'prod', revision: lista.revision, simular: true }, ctx)).json();
  assert.match(simG.resumo, /seria criado/);
  assert.equal((await h.post('/api/propostas/executar', { id: pg.id, server: 'prod', revision: lista.revision, simular: false }, ctx)).status, 400, 'prod exige senha');
  const okG = await (await h.post('/api/propostas/executar', { id: pg.id, server: 'prod', revision: lista.revision, simular: false, senha: SENHA }, ctx)).json();
  assert.equal(okG.proposta.estado, 'executada');

  const pv = criarProposta({ ator: 'agente', projeto: h.root, servidor: 'prod', tipo: 'versao', titulo: 'Liberar processo p', pedido: { acao: 'liberar', processId: 'p' }, digitais: {} });
  const okV = await (await h.post('/api/propostas/executar', { id: pv.id, server: 'prod', revision: lista.revision, simular: false, senha: SENHA }, ctx)).json();
  assert.equal(okV.proposta.estado, 'executada');
  assert.ok(h.chamadas.includes('grupo suporte dry') && h.chamadas.includes('grupo suporte real') && h.chamadas.includes('liberar p real'));

  // Política na UI: GET e POST com validação estrita.
  assert.equal((await (await h.get('/api/politica')).json()).aprovacao, 'producao');
  assert.equal((await h.post('/api/politica', { aprovacao: 'invalida' })).status, 400);
  assert.equal((await h.post('/api/politica', { aprovacao: 'todas' }, { origin: 'http://evil.example' })).status, 403);
  const pol = await (await h.post('/api/politica', { aprovacao: 'todas' })).json();
  assert.equal(pol.aprovacao, 'todas');
  assert.equal((await (await h.get('/api/politica')).json()).aprovacao, 'todas');

  // SSE (/api/events): exige auth, envia comentário inicial e notifica mudanças.
  assert.equal((await fetch(h.origin + '/api/events')).status, 401);
  const ctrl = new AbortController();
  const sseRes = await fetch(h.origin + '/api/events', { headers: h.headers, signal: ctrl.signal });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = sseRes.body!.getReader(), dec = new TextDecoder();
  const primeiro = dec.decode((await reader.read()).value);
  assert.match(primeiro, /: conectado/);
  await h.post('/api/politica', { aprovacao: 'producao' });
  const evento = dec.decode((await reader.read()).value);
  assert.match(evento, /event: estado/);
  ctrl.abort();
});
