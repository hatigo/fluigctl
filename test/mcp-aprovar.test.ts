import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { lerDiario } from '../src/diario.js';
import { ErroFluigctl } from '../src/errors.js';
import { criarManipuladorMcp, iniciarServidorMcp, type McpDeps } from '../src/mcp/server.js';
import { criarProposta, digitalDoItem, lerProposta } from '../src/propostas.js';

function ambiente(t: test.TestContext, opcoes: { falhaNoDataset?: boolean } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-aprovar-')));
  const proj = join(base, 'proj'), cfg = join(base, 'cfg');
  mkdirSync(proj, { recursive: true });
  mkdirSync(join(cfg, 'fluigctl'), { recursive: true });
  execFileSync('git', ['-C', proj, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base']);
  const escreve = (c: string, texto: string) => { mkdirSync(dirname(join(proj, c)), { recursive: true }); writeFileSync(join(proj, c), texto); };
  escreve('datasets/dsA.js', 'function createDataset() {}\n');
  const srv = { host: 'hml.invalid', port: 8080, ssl: false, username: 'usr', companyId: 1, userCode: 'u', passwordEnv: 'FLUIG_APROVAR_SENHA' };
  writeFileSync(join(cfg, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: srv, prod: { ...srv, host: 'prod.invalid', prod: true } } }));
  chmodSync(join(cfg, 'fluigctl', 'servers.json'), 0o600);
  const antes = { cfg: process.env['XDG_CONFIG_HOME'], estado: process.env['XDG_STATE_HOME'], senha: process.env['FLUIG_APROVAR_SENHA'] };
  process.env['XDG_CONFIG_HOME'] = cfg;
  process.env['XDG_STATE_HOME'] = join(base, 'estado');
  process.env['FLUIG_APROVAR_SENHA'] = 'senha-do-cadastro';
  t.after(() => {
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.cfg], ['XDG_STATE_HOME', antes.estado], ['FLUIG_APROVAR_SENHA', antes.senha]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(base, { recursive: true, force: true });
  });

  const chamadas: string[] = [];
  const senhasDoPorteiro: string[] = [];
  const deps: McpDeps = {
    cwd: proj,
    aprovacao: {
      history: { directory: join(base, 'operations') },
      mudancas: {
        push: {
          dataset: (async (o: { dryRun?: boolean; prompt: () => Promise<string>; server: { prod?: boolean } }) => {
            chamadas.push(`dataset ${o.dryRun ? 'dry' : 'real'}`);
            if (!o.dryRun && o.server.prod) senhasDoPorteiro.push(await o.prompt());
            if (opcoes.falhaNoDataset && !o.dryRun) throw new ErroFluigctl('dataset: o servidor recusou', 7);
            return { nome: 'dsA', acao: 'update', bytes: 30, jaIgual: false, conferido: !o.dryRun };
          }) as never,
        },
      },
      propostas: {
        criarGrupo: (async (o: { prompt: () => Promise<string> }, grupo: string, _d: string, dry: boolean) => { chamadas.push(`grupo ${grupo} ${dry ? 'dry' : 'real'}`); if (!dry) senhasDoPorteiro.push(await o.prompt()); return { criado: !dry, jaExistia: false }; }) as never,
        liberarVersao: (async (_o: unknown, processId: string, dry: boolean) => { chamadas.push(`liberar ${processId} ${dry ? 'dry' : 'real'}`); return { versao: 4, liberada: !dry, mensagem: 'OK' }; }) as never,
        criarJob: (async (o: { prompt: () => Promise<string> }, j: { datasetId: string; cron: string; descricao?: string }, dry: boolean) => {
          chamadas.push(`jobAdd ${j.datasetId} "${j.cron}" ${j.descricao ?? '-'} ${dry ? 'dry' : 'real'}`);
          if (!dry) senhasDoPorteiro.push(await o.prompt());
          const existentes = j.datasetId === 'dsDup' ? [{ jobId: 'dsDup_1', jobTypeInt: 23 }] : [];
          const avisos = existentes.length ? ['"dsDup" já tem 1 job(s): "dsDup_1"; outro duplica a sincronização'] : [];
          return { existentes, avisos, ...(dry ? {} : { job: { jobId: `${j.datasetId}_novo`, jobTypeInt: 23, nextExecution: '17/12/2026 10:10' } }) };
        }) as never,
        excluirJob: (async (o: { prompt: () => Promise<string> }, alvo: { jobId?: string; datasetId?: string }, dry: boolean) => {
          chamadas.push(`jobDelete ${alvo.jobId ?? `--dataset ${alvo.datasetId}`} ${dry ? 'dry' : 'real'}`);
          if (!dry) senhasDoPorteiro.push(await o.prompt());
          return { job: { jobId: alvo.jobId ?? `${alvo.datasetId}_1`, jobType: 'Sincronização de dataset', jobTypeInt: 23, nextExecution: '17/12/2026 10:10' }, apagado: !dry, aindaListado: false };
        }) as never,
      },
      acoes: {
        mover: (async (o: { prompt: () => Promise<string> }, numero: number, para: number, _c: unknown, _m: unknown, simular: boolean, _de: unknown, _r: unknown, gestor?: boolean) => {
          chamadas.push(`mover ${numero}→${para} ${simular ? 'dry' : 'real'}${gestor ? ' gestor' : ''}`);
          if (!simular) senhasDoPorteiro.push(await o.prompt());
          if (gestor) return { de: { sequencia: 2, estado: 349, nomeEstado: 'Consulta Certidões', ativo: true, thread: 0, quando: '', tarefas: [{ responsavel: 'System:Auto', status: 0, observacao: '' }] }, assumida: false, pulouServiceTask: true };
          return { de: { sequencia: 2, estado: 478, nomeEstado: 'Tratar erro', ativo: true, thread: 0, quando: '', tarefas: [{ responsavel: 'Pool:Group:suporte', status: 0, observacao: '' }] }, assumida: true };
        }) as never,
        disparar: (async (o: { prompt: () => Promise<string> }, numero: number, simular: boolean, de?: number) => {
          chamadas.push(`fireJob ${numero}@${String(de)} ${simular ? 'dry' : 'real'}`);
          if (!simular) senhasDoPorteiro.push(await o.prompt());
          return { de: { sequencia: 7, estado: 349, nomeEstado: 'Consulta Certidões', ativo: true, thread: 1, quando: '', tarefas: [{ responsavel: 'System:Auto', status: 0, observacao: '' }] } };
        }) as never,
        cancelar: (async (_o: unknown, numero: number, _motivo: string, simular: boolean) => { chamadas.push(`cancelar ${numero} ${simular ? 'dry' : 'real'}`); return { id: numero, processId: 'p', versao: 5, status: 1, movimentos: [], campos: {} }; }) as never,
        ler: (async () => ({ id: 744341, processId: 'p', versao: 5, status: 0, campos: {}, movimentos: [{ sequencia: 2, estado: 478, nomeEstado: 'Tratar erro', ativo: false, thread: 0, quando: '', tarefas: [] }, { sequencia: 3, estado: 481, nomeEstado: 'Gerar', ativo: true, thread: 0, quando: '', tarefas: [] }] })) as never,
      },
    },
  };
  const proporMover = (servidor = 'prod') => criarProposta({ ator: 'agente', projeto: proj, servidor, tipo: 'solicitacao', titulo: `Mover a solicitação 744341 para a etapa 481 em ${servidor}`, motivo: '481 falhou', pedido: { acao: 'mover', numero: 744341, para: 481, de: 478 }, digitais: {} });
  const proporDataset = (servidor = 'hml') => criarProposta({ ator: 'agente', projeto: proj, servidor, tipo: 'publicar', titulo: `Publicar dataset datasets/dsA.js em ${servidor}`, pedido: { itens: ['dataset:datasets/dsA.js'] }, digitais: { 'dataset:datasets/dsA.js': digitalDoItem(proj, proj, 'dataset:datasets/dsA.js') } });
  return { deps, chamadas, senhasDoPorteiro, proporMover, proporDataset, escreve, proj };
}

function cliente(deps: McpDeps, responder: (params: { message: string; requestedSchema: { properties: Record<string, unknown> } }) => unknown, capacidades: Record<string, unknown> = { elicitation: {} }) {
  const pedidos: Array<{ method: string; message: string; requestedSchema: Record<string, unknown> }> = [];
  const lidar = criarManipuladorMcp({
    ...deps,
    pedirAoCliente: async (method, params) => {
      const p = params as { message: string; requestedSchema: { properties: Record<string, unknown> } };
      pedidos.push({ method, message: p.message, requestedSchema: p.requestedSchema });
      return responder(p);
    },
  });
  const pronto = lidar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: capacidades } });
  const aprovar = async (id: string) => {
    await pronto;
    const r = await lidar({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fluig_approve', arguments: { id } } });
    const res = r?.result as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!res.isError, dados: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
  };
  return { aprovar, pedidos };
}

test('fluig_approve: em produção simula, mostra o diálogo e só executa quando a pessoa aprova', async (t) => {
  const h = ambiente(t);
  const p = h.proporMover();
  const c = cliente(h.deps, () => ({ action: 'accept', content: {} }));
  const r = await c.aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.equal(r.dados['decisao'], 'aprovada');
  assert.deepEqual(h.chamadas, ['mover 744341→481 dry', 'mover 744341→481 real']);
  assert.deepEqual(h.senhasDoPorteiro, ['senha-do-cadastro'], 'o porteiro de produção recebe a senha do cadastro');
  assert.equal(c.pedidos.length, 1);
  assert.equal(c.pedidos[0]!.method, 'elicitation/create');
  assert.match(c.pedidos[0]!.message, /^\[PRODUÇÃO\] Mover a solicitação 744341/);
  assert.match(c.pedidos[0]!.message, /Motivo: 481 falhou/);
  assert.match(c.pedidos[0]!.message, /^Simulação: está na 478 "Tratar erro", iria para a 481/m);
  assert.match(c.pedidos[0]!.message, /^Aprovar = executar agora em PRODUÇÃO; Recusar = descartar a proposta\. Para pedir ajuste, recuse e diga ao agente no chat\./m);
  assert.equal(lerProposta(p.id)!.estado, 'executada');
  assert.ok(lerDiario({ limite: 20 }).entradas.some((e) => e.comando === 'Proposta · aprovar' && e.ator === 'humano'));
});

test('fluig_approve: mover como gestor chega ao executor e o diálogo avisa que a service task não roda', async (t) => {
  const h = ambiente(t);
  const p = criarProposta({ ator: 'agente', projeto: h.proj, servidor: 'prod', tipo: 'solicitacao', titulo: 'Mover como gestor a solicitação 747668 para a etapa 341 em prod', pedido: { acao: 'mover', numero: 747668, para: 341, de: 349, gestor: true }, digitais: {} });
  const c = cliente(h.deps, () => ({ action: 'accept', content: {} }));
  const r = await c.aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.deepEqual(h.chamadas, ['mover 747668→341 dry gestor', 'mover 747668→341 real gestor']);
  assert.match(c.pedidos[0]!.message, /^Simulação: está na 349 "Consulta Certidões", iria para a 341 \(hoje com System:Auto\)\. Move como gestor e pula a service task: o script dela não roda/m);
});

test('fluig_approve: fire-job simula, avisa que o script roda de novo e redispara quando a pessoa aprova', async (t) => {
  const h = ambiente(t);
  const p = criarProposta({ ator: 'agente', projeto: h.proj, servidor: 'prod', tipo: 'solicitacao', titulo: 'Redisparar o job da service task 349 da solicitação 747668 em prod', pedido: { acao: 'disparar', numero: 747668, de: 349 }, digitais: {} });
  const c = cliente(h.deps, () => ({ action: 'accept', content: {} }));
  const r = await c.aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.deepEqual(h.chamadas, ['fireJob 747668@349 dry', 'fireJob 747668@349 real']);
  assert.deepEqual(h.senhasDoPorteiro, ['senha-do-cadastro']);
  assert.match(c.pedidos[0]!.message, /^Simulação: está na service task 349 "Consulta Certidões" \(System:Auto\); o job seria redisparado e o script dela roda de novo/m);
  assert.equal(lerProposta(p.id)!.estado, 'executada');
});

test('fluig_propose job_add + fluig_approve: a simulação é a do job add --dry-run e avisa quando o dataset já tem job', async (t) => {
  const h = ambiente(t);
  const c = cliente(h.deps, () => ({ action: 'accept', content: {} }));
  const lidar = criarManipuladorMcp(h.deps);
  await lidar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } });
  const propor = async (args: Record<string, unknown>) => {
    const r = await lidar({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'fluig_propose', arguments: args } });
    const res = r?.result as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!res.isError, dados: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
  };
  const criada = await propor({ acao: 'job_add', servidor: 'prod', dataset: 'dsDup', cron: '0 0/10  * * * ? *', descricao: 'tarefas', motivo: 'sincronizar' });
  assert.equal(criada.isError, false, JSON.stringify(criada.dados));
  const p = criada.dados['proposta'] as { id: string; tipo: string; pedido: unknown; titulo: string };
  assert.deepEqual([p.tipo, p.pedido, p.titulo], ['job', { acao: 'criar', datasetId: 'dsDup', cron: '0 0/10 * * * ? *', descricao: 'tarefas' }, 'Agendar a sincronização do dataset dsDup (0 0/10 * * * ? *) em prod']);

  const r = await c.aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.deepEqual(h.chamadas, ['jobAdd dsDup "0 0/10 * * * ? *" tarefas dry', 'jobAdd dsDup "0 0/10 * * * ? *" tarefas real']);
  assert.deepEqual(h.senhasDoPorteiro, ['senha-do-cadastro']);
  const msg = c.pedidos[0]!.message;
  assert.match(msg, /^\[PRODUÇÃO\] Agendar a sincronização do dataset dsDup/);
  assert.match(msg, /^Como: agendar a sincronização \(jobType 23\) de dsDup com o cron "0 0\/10 \* \* \* \? \*", descrição "tarefas"$/m);
  assert.match(msg, /^Simulação: ATENÇÃO, JÁ EXISTE job de sincronização deste dataset: aprovar cria outro\. Criaria em prod o job de sincronização \(tipo 23\) de dsDup/m);
  assert.match(msg, /outro duplica a sincronização/);
  assert.equal(lerProposta(p.id)!.estado, 'executada');
  assert.match(lerProposta(p.id)!.resultado!, /^Job "dsDup_novo" criado em prod, próxima execução 17\/12\/2026 10:10 \(conferido no agendador\)/);

  // Sem job antes, o cartão não fala em duplicar; cron inválido nem vira proposta.
  const limpo = (await propor({ acao: 'job_add', servidor: 'prod', dataset: 'dsNovo', cron: '0 0 2 * * ?' })).dados['proposta'] as { id: string };
  const c2 = cliente(h.deps, () => ({ action: 'decline' }));
  await c2.aprovar(limpo.id);
  assert.doesNotMatch(c2.pedidos[0]!.message, /JÁ EXISTE|duplica/);
  assert.match(c2.pedidos[0]!.message, /^Simulação: Criaria em prod o job de sincronização \(tipo 23\) de dsNovo com "0 0 2 \* \* \?"\.$/m);
  assert.equal(lerProposta(limpo.id)!.estado, 'recusada');
  const ruim = await propor({ acao: 'job_add', servidor: 'prod', dataset: 'dsNovo', cron: '0 0 2 * *' });
  assert.equal(ruim.isError, true);
  assert.match(JSON.stringify(ruim.dados), /6 ou 7 campos/);
});

test('fluig_propose job_delete + fluig_approve: mostra qual job sai e apaga ao aprovar', async (t) => {
  const h = ambiente(t);
  const lidar = criarManipuladorMcp(h.deps);
  await lidar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } });
  const propor = async (args: Record<string, unknown>) => {
    const r = await lidar({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'fluig_propose', arguments: args } });
    const res = r?.result as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!res.isError, dados: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
  };
  assert.equal((await propor({ acao: 'job_delete', servidor: 'prod' })).isError, true, 'exige jobId ou dataset');
  assert.equal((await propor({ acao: 'job_delete', servidor: 'prod', jobId: 'x', dataset: 'y' })).isError, true, 'não os dois');
  const p = (await propor({ acao: 'job_delete', servidor: 'prod', dataset: 'dsVelho' })).dados['proposta'] as { id: string; pedido: unknown };
  assert.deepEqual(p.pedido, { acao: 'apagar', datasetId: 'dsVelho' });
  const c = cliente(h.deps, () => ({ action: 'accept' }));
  const r = await c.aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.deepEqual(h.chamadas, ['jobDelete --dataset dsVelho dry', 'jobDelete --dataset dsVelho real']);
  assert.match(c.pedidos[0]!.message, /^Simulação: Apagaria o job "dsVelho_1" \(Sincronização de dataset, próxima execução 17\/12\/2026 10:10\) de prod\.$/m);
  assert.equal(lerProposta(p.id)!.resultado, 'Job "dsVelho_1" apagado de prod.');
});

test('fluig_approve: o diálogo é um cartão Aprovar/Recusar, sem campos (o T3 Code recusa sozinho formulário com campo obrigatório)', async (t) => {
  const h = ambiente(t);
  const c = cliente(h.deps, () => ({ action: 'cancel' }));
  await c.aprovar(h.proporMover('hml').id);
  const esquema = c.pedidos[0]!.requestedSchema;
  assert.deepEqual(esquema, { type: 'object', properties: {} });
  assert.equal('required' in esquema, false, 'nenhum campo obrigatório');
  assert.match(c.pedidos[0]!.message, /^Aprovar = executar agora em hml; Recusar = descartar a proposta\./m);
});

test('fluig_approve: Accept aprova e executa, ignorando o que vier em content', async (t) => {
  const h = ambiente(t);
  const p = h.proporMover();
  const r = await cliente(h.deps, () => ({ action: 'accept', content: { decisao: 'recusar', comentario: 'qualquer coisa', outro: 1 } })).aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.equal(r.dados['decisao'], 'aprovada');
  assert.equal(lerProposta(p.id)!.estado, 'executada');
  assert.deepEqual(h.chamadas, ['mover 744341→481 dry', 'mover 744341→481 real']);

  const semContent = h.proporMover();
  const r2 = await cliente(h.deps, () => ({ action: 'accept' })).aprovar(semContent.id);
  assert.equal(r2.dados['decisao'], 'aprovada');
  assert.equal(lerProposta(semContent.id)!.estado, 'executada');
});

test('fluig_approve: Decline recusa e Cancel deixa pendente, sem executar nada', async (t) => {
  const h = ambiente(t);

  const fechada = h.proporMover();
  const r1 = await cliente(h.deps, () => ({ action: 'cancel' })).aprovar(fechada.id);
  assert.equal(r1.dados['decisao'], 'nenhuma');
  assert.equal(lerProposta(fechada.id)!.estado, 'pendente');

  const declinada = h.proporMover();
  const r0 = await cliente(h.deps, () => ({ action: 'decline', content: { comentario: 'ignorado' } })).aprovar(declinada.id);
  assert.equal(r0.dados['decisao'], 'recusada');
  assert.match(String(r0.dados['instrucao']), /A pessoa recusou; pergunte no chat o que ajustar antes de propor de novo/);
  assert.equal(lerProposta(declinada.id)!.estado, 'recusada');
  assert.equal(lerProposta(declinada.id)!.resultado, 'Recusada pela pessoa no diálogo do cliente.');

  assert.deepEqual(h.chamadas, ['mover 744341→481 dry', 'mover 744341→481 dry'], 'só simulações');
  assert.ok(lerDiario({ limite: 20 }).entradas.some((e) => e.comando === 'Proposta · recusar' && e.args === declinada.id));
});

test('fluig_approve: cliente sem elicitation recebe erro e a proposta continua pendente', async (t) => {
  const h = ambiente(t);
  const p = h.proporMover();
  const c = cliente(h.deps, () => assert.fail('não deveria abrir diálogo'), {});
  const r = await c.aprovar(p.id);
  assert.equal(r.isError, true);
  assert.match(String(r.dados['erro']), /não mostra diálogos/);
  assert.deepEqual(h.chamadas, []);
  assert.equal(lerProposta(p.id)!.estado, 'pendente');
});

test('mcp stdio: a ferramenta espera a resposta do diálogo sem travar a leitura', async (t) => {
  const h = ambiente(t);
  const p = h.proporMover('hml');
  const entrada = new PassThrough(), saida = new PassThrough();
  const servidor = iniciarServidorMcp(entrada, saida, h.deps);
  const linhas: Array<Record<string, unknown>> = [];
  let buffer = '';
  const chegou = (filtro: (m: Record<string, unknown>) => boolean) => new Promise<Record<string, unknown>>((resolve) => {
    const olhar = () => { const m = linhas.find(filtro); if (m) { saida.off('data', aoChegar); resolve(m); } };
    const aoChegar = () => olhar();
    saida.on('data', aoChegar);
    olhar();
  });
  saida.on('data', (b: Buffer) => {
    buffer += b.toString();
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) { linhas.push(JSON.parse(buffer.slice(0, i)) as Record<string, unknown>); buffer = buffer.slice(i + 1); }
  });
  const enviar = (m: unknown) => entrada.write(JSON.stringify(m) + '\n');

  enviar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: {} } } });
  const init = await chegou((m) => m['id'] === 1);
  assert.equal((init['result'] as { protocolVersion: string }).protocolVersion, '2025-06-18');

  enviar({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fluig_approve', arguments: { id: p.id } } });
  const pedido = await chegou((m) => m['method'] === 'elicitation/create');
  enviar({ jsonrpc: '2.0', id: 3, method: 'ping' });
  await chegou((m) => m['id'] === 3);
  enviar({ jsonrpc: '2.0', id: pedido['id'], result: { action: 'accept', content: {} } });
  const resposta = await chegou((m) => m['id'] === 2);
  const dados = JSON.parse((resposta['result'] as { content: Array<{ text: string }> }).content[0]!.text) as { decisao: string };
  assert.equal(dados.decisao, 'aprovada');
  assert.deepEqual(h.chamadas, ['mover 744341→481 dry', 'mover 744341→481 real']);

  entrada.end();
  await servidor;
});

const aprovar = () => ({ action: 'accept', content: {} });

test('fluig_approve: publicar simula, executa pelo caminho de sempre, fecha a proposta e não executa de novo', async (t) => {
  const h = ambiente(t);
  const p = h.proporDataset();
  const c = cliente(h.deps, aprovar);
  const r = await c.aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.equal(r.dados['decisao'], 'aprovada');
  assert.match(c.pedidos[0]!.message, /^Simulação: dsA \(ok\)/m);
  assert.doesNotMatch(c.pedidos[0]!.message, /PRODUÇÃO/);
  assert.deepEqual(h.chamadas, ['dataset dry', 'dataset real']);
  assert.deepEqual(h.senhasDoPorteiro, [], 'fora de produção não há porteiro');
  assert.equal(lerProposta(p.id)!.estado, 'executada');
  assert.match(lerProposta(p.id)!.resultado!, /^dsA: atualizado · 30 bytes/);
  const deNovo = await cliente(h.deps, () => assert.fail('não deveria abrir diálogo')).aprovar(p.id);
  assert.equal(deNovo.isError, true);
  assert.match(String(deNovo.dados['erro']), /já foi decidida \(executada\)/);
  assert.deepEqual(h.chamadas, ['dataset dry', 'dataset real'], 'nada foi enviado de novo');
  assert.ok(lerDiario({ limite: 50 }).entradas.some((e) => e.comando === 'Proposta · aprovar' && e.ator === 'humano' && e.args === p.id && e.estado === 'ok'));
});

test('fluig_approve: em produção o porteiro recebe a senha do cadastro, também para grupo e versão', async (t) => {
  const h = ambiente(t);
  const p = h.proporDataset('prod');
  const r = await cliente(h.deps, aprovar).aprovar(p.id);
  assert.equal(r.dados['decisao'], 'aprovada', JSON.stringify(r.dados));
  const pg = criarProposta({ ator: 'agente', projeto: h.proj, servidor: 'prod', tipo: 'grupo', titulo: 'Criar grupo suporte', pedido: { acao: 'criar', grupo: 'suporte' }, digitais: {} });
  const c = cliente(h.deps, aprovar);
  const rg = await c.aprovar(pg.id);
  assert.equal(rg.dados['decisao'], 'aprovada', JSON.stringify(rg.dados));
  assert.match(c.pedidos[0]!.message, /^\[PRODUÇÃO\] Criar grupo suporte/);
  assert.match(c.pedidos[0]!.message, /seria criado/);
  const pv = criarProposta({ ator: 'agente', projeto: h.proj, servidor: 'prod', tipo: 'versao', titulo: 'Liberar processo p', pedido: { acao: 'liberar', processId: 'p' }, digitais: {} });
  assert.equal((await cliente(h.deps, aprovar).aprovar(pv.id)).dados['decisao'], 'aprovada');
  assert.deepEqual(h.chamadas, ['dataset dry', 'dataset real', 'grupo suporte dry', 'grupo suporte real', 'liberar p dry', 'liberar p real']);
  assert.deepEqual(h.senhasDoPorteiro, ['senha-do-cadastro', 'senha-do-cadastro']);
  for (const x of [p, pg, pv]) assert.equal(lerProposta(x.id)!.estado, 'executada');
  assert.ok(!JSON.stringify([lerProposta(p.id), lerProposta(pg.id)]).includes('senha-do-cadastro'), 'a senha não fica na proposta');
});

test('fluig_approve: arquivo que mudou depois da proposta e proposta de outro projeto não abrem diálogo nem escrevem', async (t) => {
  const h = ambiente(t);
  const p = h.proporDataset();
  h.escreve('datasets/dsA.js', 'function createDataset() { return "mudou depois"; }\n');
  const mudou = await cliente(h.deps, () => assert.fail('não deveria abrir diálogo')).aprovar(p.id);
  assert.equal(mudou.isError, true);
  assert.match(String(mudou.dados['erro']), /dsA\.js mudou depois que o agente propôs/);
  assert.equal(lerProposta(p.id)!.estado, 'pendente');
  const outroProjeto = join(h.proj, '..', 'outro');
  mkdirSync(outroProjeto, { recursive: true });
  const alheia = criarProposta({ ator: 'agente', projeto: outroProjeto, servidor: 'hml', tipo: 'publicar', titulo: 'x', pedido: { itens: ['dataset:datasets/dsA.js'] }, digitais: { 'dataset:datasets/dsA.js': 'ausente' } });
  const r = await cliente(h.deps, () => assert.fail('não deveria abrir diálogo')).aprovar(alheia.id);
  assert.equal(r.isError, true);
  assert.equal(lerProposta(alheia.id)!.estado, 'pendente');
  assert.deepEqual(h.chamadas, []);
});

test('fluig_approve: falha ao publicar fecha como "falhou" com o motivo; cancelar uma solicitação guarda o resultado', async (t) => {
  const h = ambiente(t, { falhaNoDataset: true });
  const p = h.proporDataset();
  const r = await cliente(h.deps, aprovar).aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.equal(lerProposta(p.id)!.estado, 'falhou');
  assert.match(lerProposta(p.id)!.resultado!, /dsA: dataset: o servidor recusou/);
  const c = criarProposta({ ator: 'agente', projeto: h.proj, servidor: 'hml', tipo: 'solicitacao', titulo: 'Cancelar a solicitação 77 em hml', pedido: { acao: 'cancelar', numero: 77, comentario: 'duplicada' }, digitais: {} });
  const rc = await cliente(h.deps, aprovar).aprovar(c.id);
  assert.equal(rc.dados['decisao'], 'aprovada', JSON.stringify(rc.dados));
  assert.equal(lerProposta(c.id)!.estado, 'executada');
  assert.match(lerProposta(c.id)!.resultado!, /^Cancelada/);
  assert.deepEqual(h.chamadas, ['dataset dry', 'dataset real', 'cancelar 77 dry', 'cancelar 77 real']);
});

/** Um Fluig de mentira para o lote: cada número numa situação do caso real (pool do suporte, outra etapa, fechada, com uma pessoa). */
function moverDoLote(h: ReturnType<typeof ambiente>, falhaNoEnvio: number[] = []) {
  const etapa = (estado: number, nome: string, responsavel: string) => ({ sequencia: 2, estado, nomeEstado: nome, ativo: true, thread: 0, quando: '', tarefas: [{ responsavel, status: 0, observacao: '' }] });
  const situacao: Record<number, { processId: string; de: ReturnType<typeof etapa> } | string> = {
    101: { processId: 'cadastro-fornecedor', de: etapa(78, 'Erro integração', 'Pool:Group:SUPORTE PROCESSOS') },
    102: { processId: 'pagamento-cartao', de: etapa(348, 'Erro RM', 'Pool:Group:SUPORTE PROCESSOS') },
    103: 'a solicitação 103 não tem tarefa aberta no estado 25: está em 32 "Integrar RM"',
    104: 'a solicitação 104 não está aberta (finalizada)',
    105: { processId: 'recebimento-nf', de: etapa(192, 'Erro NF', 'joao.silva') },
    106: { processId: 'edital-fiart', de: etapa(97, 'Erro', 'Pool:Group:SUPORTE PROCESSOS') },
  };
  h.deps.aprovacao!.acoes!.mover = (async (o: { prompt: () => Promise<string> }, numero: number, para: number, _c: unknown, _m: unknown, simular: boolean, de?: number) => {
    h.chamadas.push(`mover ${numero}:${String(de)}→${para} ${simular ? 'dry' : 'real'}`);
    const s = situacao[numero];
    if (typeof s === 'string' || s === undefined) throw new ErroFluigctl(s ?? 'não achei', 6);
    if (!simular) {
      h.senhasDoPorteiro.push(await o.prompt());
      if (falhaNoEnvio.includes(numero)) throw new Error('ECONNRESET');
    }
    return { de: s.de, processId: s.processId, assumida: s.de.tarefas[0]!.responsavel.startsWith('Pool:') };
  }) as never;
}

test('fluig_propose request_move_batch + fluig_approve: um cartão com a lista inteira, avisos por item e execução item por item', async (t) => {
  const h = ambiente(t);
  moverDoLote(h, [106]);
  const c = cliente(h.deps, () => ({ action: 'accept', content: {} }));
  const lidar = criarManipuladorMcp(h.deps);
  await lidar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } });
  const itens = [
    { numero: 101, de: 78, para: 48, processo: 'cadastro-fornecedor' },
    { numero: 102, de: 348, para: 347 },
    { numero: 103, de: 25, para: 32 },
    { numero: 104, de: 192, para: 140 },
    { numero: 105, de: 192, para: 140 },
    { numero: 106, de: 97, para: 95, processo: 'solicitar-viagem' },
  ];
  const resp = await lidar({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fluig_propose', arguments: { acao: 'request_move_batch', servidor: 'prod', itens, comentario: 'volta para a service task', motivo: 'erros no pool do suporte' } } });
  const res = resp?.result as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(!!res.isError, false, res.content[0]!.text);
  const p = (JSON.parse(res.content[0]!.text) as { proposta: { id: string; tipo: string; pedido: unknown; titulo: string } }).proposta;
  assert.equal(p.tipo, 'solicitacoes');
  assert.deepEqual(p.pedido, { acao: 'mover', itens, comentario: 'volta para a service task' });
  assert.match(p.titulo, /^Mover 6 solicitação\(ões\) em prod: 101 \(78->48\), 102 \(348->347\)/);

  const r = await c.aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.equal(c.pedidos.length, 1, 'uma aprovação para o lote inteiro');
  const msg = c.pedidos[0]!.message;
  assert.match(msg, /^\[PRODUÇÃO\] Mover 6 solicitação/);
  assert.match(msg, /^Simulação: 6 solicitação\(ões\): 3 pronta\(s\) para mover \(1 com aviso\), 3 não vai\(ão\) mover/m);
  assert.match(msg, /^- 101 cadastro-fornecedor: 78 "Erro integração" -> 48, hoje com Pool:Group:SUPORTE PROCESSOS$/m);
  assert.match(msg, /^- 102 pagamento-cartao: 348 "Erro RM" -> 347, hoje com Pool:Group:SUPORTE PROCESSOS$/m);
  assert.match(msg, /^- 103: NÃO MOVE \(esperada na 25, iria para a 32\): a solicitação 103 não tem tarefa aberta no estado 25: está em 32 "Integrar RM"$/m);
  assert.match(msg, /^- 104: NÃO MOVE .*não está aberta \(finalizada\)$/m);
  assert.match(msg, /^- 105 recebimento-nf: 192 "Erro NF" -> 140, hoje com joao\.silva\. AVISO: a tarefa está com joao\.silva, não num pool/m);
  assert.match(msg, /^- 106 solicitar-viagem: NÃO MOVE .*é de edital-fiart, não de solicitar-viagem$/m);
  assert.match(msg, /^Motivo: erros no pool do suporte$/m);

  // Execução: um erro não para os outros; quem não bate não é enviado; 106 é relida e pulada (processo errado).
  assert.deepEqual(h.chamadas.filter((x) => x.endsWith('real')), ['mover 101:78→48 real', 'mover 102:348→347 real', 'mover 105:192→140 real']);
  assert.equal(h.senhasDoPorteiro.length, 3);
  const porNumero = Object.fromEntries((r.dados['itens'] as Array<{ numero: number; estado: string; texto: string }>).map((x) => [x.numero, x]));
  assert.deepEqual(Object.fromEntries(Object.entries(porNumero).map(([k, v]) => [k, v.estado])), { 101: 'movida', 102: 'movida', 103: 'nao-movida', 104: 'nao-movida', 105: 'movida', 106: 'nao-movida' });
  assert.match(porNumero[101]!.texto, /^Conferida: a etapa de origem saiu de cena/);
  assert.match(porNumero[106]!.texto, /é de edital-fiart, não de solicitar-viagem; não foi movida/);
  const fechada = lerProposta(p.id)!;
  assert.equal(fechada.estado, 'falhou', 'lote parcial não fica como executada');
  assert.match(fechada.resultado!, /^3 de 6 movida\(s\) e conferida\(s\), 3 não movida\(s\)\. - 103 \(25 -> 32\): NÃO movida/);
});

test('fluig_approve request_move_batch: falha de rede num item vira incerta e não para os outros; tudo certo fecha como executada', async (t) => {
  const h = ambiente(t);
  moverDoLote(h, [101]);
  const p = criarProposta({ ator: 'agente', projeto: h.proj, servidor: 'prod', tipo: 'solicitacoes', titulo: 'Mover 3', pedido: { acao: 'mover', itens: [{ numero: 101, de: 78, para: 48 }, { numero: 102, de: 348, para: 347 }, { numero: 106, de: 97, para: 95 }] }, digitais: {} });
  const r = await cliente(h.deps, () => ({ action: 'accept', content: {} })).aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.deepEqual((r.dados['itens'] as Array<{ estado: string }>).map((x) => x.estado), ['incerta', 'movida', 'movida']);
  assert.match(lerProposta(p.id)!.resultado!, /^2 de 3 movida\(s\) e conferida\(s\), 1 incerta\(s\) \(confira antes de repetir\)\. - 101 \(78 -> 48\): INCERTA, confira/);

  const h2 = ambiente(t);
  moverDoLote(h2);
  const ok = criarProposta({ ator: 'agente', projeto: h2.proj, servidor: 'prod', tipo: 'solicitacoes', titulo: 'Mover 2', pedido: { acao: 'mover', itens: [{ numero: 101, de: 78, para: 48 }, { numero: 102, de: 348, para: 347 }] }, digitais: {} });
  const r2 = await cliente(h2.deps, () => ({ action: 'accept', content: {} })).aprovar(ok.id);
  assert.equal(r2.isError, false, JSON.stringify(r2.dados));
  assert.equal(lerProposta(ok.id)!.estado, 'executada');
  assert.match(lerProposta(ok.id)!.resultado!, /^2 de 2 movida\(s\) e conferida\(s\)\./);
});

test('fluig_approve request_move_batch: recusar não envia nada; proposta mexida no disco (item duplicado) é recusada antes do diálogo', async (t) => {
  const h = ambiente(t);
  moverDoLote(h);
  const p = criarProposta({ ator: 'agente', projeto: h.proj, servidor: 'prod', tipo: 'solicitacoes', titulo: 'Mover 2', pedido: { acao: 'mover', itens: [{ numero: 101, de: 78, para: 48 }, { numero: 102, de: 348, para: 347 }] }, digitais: {} });
  await cliente(h.deps, () => ({ action: 'decline' })).aprovar(p.id);
  assert.equal(h.chamadas.some((x) => x.endsWith('real')), false);
  assert.equal(lerProposta(p.id)!.estado, 'recusada');
  const ruim = criarProposta({ ator: 'agente', projeto: h.proj, servidor: 'prod', tipo: 'solicitacoes', titulo: 'x', pedido: { acao: 'mover', itens: [{ numero: 101, de: 78, para: 48 }, { numero: 101, de: 78, para: 48 }] }, digitais: {} });
  const c = cliente(h.deps, () => ({ action: 'accept', content: {} }));
  const r = await c.aprovar(ruim.id);
  assert.equal(r.isError, true);
  assert.equal(c.pedidos.length, 0);
  assert.equal(lerProposta(ruim.id)!.estado, 'pendente');
});
