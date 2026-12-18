import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoProposals } from '../src/commands/propose.js';
import { agenteEsperando, arquivarDecididas, criarProposta, decidirProposta, digitalDoItem, ESPERA_VALE_MS, lerProposta, limparEspera, listarPropostas, pastaDasPropostas, registrarEspera, vincularTarefaDoAjuste } from '../src/propostas.js';
import { criarTarefa, lerTarefa } from '../src/tarefas.js';

function estadoNovo(t: test.TestContext): string {
  const antes = process.env['XDG_STATE_HOME'];
  const dir = mkdtempSync(join(tmpdir(), 'propostas-'));
  process.env['XDG_STATE_HOME'] = dir;
  t.after(() => { if (antes === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = antes; rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
const dados = (extra = {}) => ({ ator: 'agente' as const, projeto: '/p', servidor: 'hml', tipo: 'publicar' as const, titulo: 'Publicar dataset x em hml', pedido: { itens: ['dataset:datasets/x.js'] }, digitais: { 'dataset:datasets/x.js': 'abc' }, ...extra });

test('propostas: criar, listar (pendentes primeiro), decidir uma vez só, permissões e dados ruins ignorados', (t) => {
  estadoNovo(t);
  assert.deepEqual(listarPropostas(), []);
  const a = criarProposta(dados({ titulo: 'a' })); const b = criarProposta(dados({ titulo: 'b' })); const c = criarProposta(dados({ titulo: 'c' }));
  assert.match(a.id, /^[a-f0-9]{8}$/);
  assert.equal(a.estado, 'pendente');
  assert.equal(statSync(join(pastaDasPropostas(), `${a.id}.json`)).mode & 0o777, 0o600);
  assert.equal(statSync(pastaDasPropostas()).mode & 0o777, 0o700);
  const nova = decidirProposta(b.id, 'executada', 'feito\ncom duas linhas');
  assert.deepEqual([nova.estado, nova.resultado], ['executada', 'feito com duas linhas']);
  assert.ok(nova.decididaEm);
  assert.throws(() => decidirProposta(b.id, 'recusada', 'x'), /já foi decidida \(executada\)/);
  assert.throws(() => decidirProposta('00000000', 'recusada', 'x'), /não achei a proposta/);
  const ordem = listarPropostas();
  assert.deepEqual(ordem.map((p) => p.estado), ['pendente', 'pendente', 'executada'], 'as pendentes vêm antes das decididas');
  assert.equal(ordem.filter((p) => p.estado === 'pendente').length, 2);
  assert.equal(lerProposta('../../etc/passwd'), undefined, 'id fora do formato não vira caminho');
  assert.equal(lerProposta('zzzzzzzz'), undefined);
  writeFileSync(join(pastaDasPropostas(), 'deadbeef.json'), '{"id":"deadbeef"}');
  writeFileSync(join(pastaDasPropostas(), 'cafe0000.json'), 'não é json');
  assert.equal(listarPropostas().length, 3, 'arquivo inválido é ignorado');
  void c;
});

function projetoGit(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'prop-proj-')), proj = join(home, 'proj'), cfg = join(home, 'cfg'), estado = join(home, 'estado');
  mkdirSync(join(proj, 'datasets'), { recursive: true }); mkdirSync(join(proj, 'workflow', 'scripts'), { recursive: true }); mkdirSync(join(cfg, 'fluigctl'), { recursive: true });
  writeFileSync(join(cfg, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { host: 'hml.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'X_SEM_USO_NOS_TESTES' }, producao: { host: 'prod.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'X_SEM_USO_NOS_TESTES', prod: true } } }), { mode: 0o600 });
  chmodSync(join(cfg, 'fluigctl', 'servers.json'), 0o600);
  const git = (...a: string[]) => execFileSync('git', ['-C', proj, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'base');
  writeFileSync(join(proj, 'datasets', 'dsA.js'), 'function createDataset() {}\n');
  writeFileSync(join(proj, 'workflow', 'scripts', 'p.servicetask1.js'), 'function servicetask1() {}\n');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const rodar = (args: string[], ambiente: Record<string, string> = {}) => spawnSync(process.execPath, [new URL('../../bin/fluigctl.js', import.meta.url).pathname, ...args], { cwd: proj, env: { ...process.env, XDG_STATE_HOME: estado, XDG_CONFIG_HOME: cfg, ...ambiente }, input: '', encoding: 'utf8' });
  const lerPropostasDoDisco = () => { const r = rodar(['proposals', '--todas', '--json']); return JSON.parse(r.stdout) as Array<Record<string, unknown>>; };
  return { proj, rodar, lerPropostasDoDisco, estado, cfg };
}

test('digital: muda quando o arquivo muda, e some junto com ele', (t) => {
  const { proj } = projetoGit(t);
  const antes = digitalDoItem(proj, proj, 'dataset:datasets/dsA.js');
  assert.match(antes, /^[a-f0-9]{64}$/);
  assert.equal(digitalDoItem(proj, proj, 'dataset:datasets/dsA.js'), antes, 'estável');
  writeFileSync(join(proj, 'datasets', 'dsA.js'), 'function createDataset() { return 1; }\n');
  assert.notEqual(digitalDoItem(proj, proj, 'dataset:datasets/dsA.js'), antes);
  assert.equal(digitalDoItem(proj, proj, 'dataset:datasets/naoExiste.js'), 'ausente');
  assert.match(digitalDoItem(proj, proj, 'process:p'), /^[a-f0-9]{64}$/, 'os scripts do processo contam');
  assert.equal(digitalDoItem(proj, proj, 'process:outro'), 'ausente');

  // Diagrama inclui os scripts do mesmo prefixo na impressão digital; processo renomeado resolve o prefixo pelo .process.
  mkdirSync(join(proj, 'workflow', 'diagrams'), { recursive: true });
  writeFileSync(join(proj, 'workflow', 'diagrams', 'ArquivoAntigo.process'), '<bpmn2:BpmnProcess id="proc_renomeado" name="Renomeado"/>\n');
  writeFileSync(join(proj, 'workflow', 'scripts', 'ArquivoAntigo.servicetask1.js'), 'function servicetask1() { return 1; }\n');
  const digDiag = digitalDoItem(proj, proj, 'diagram:workflow/diagrams/ArquivoAntigo.process');
  const digProc = digitalDoItem(proj, proj, 'process:proc_renomeado');
  assert.match(digDiag, /^[a-f0-9]{64}$/);
  assert.match(digProc, /^[a-f0-9]{64}$/, 'processo renomeado encontra os scripts pelo nome do .process');
  writeFileSync(join(proj, 'workflow', 'scripts', 'ArquivoAntigo.servicetask1.js'), 'function servicetask1() { return 2; }\n');
  assert.notEqual(digitalDoItem(proj, proj, 'diagram:workflow/diagrams/ArquivoAntigo.process'), digDiag, 'alterar o script invalida a digital do diagrama');
  assert.notEqual(digitalDoItem(proj, proj, 'process:proc_renomeado'), digProc, 'alterar o script invalida a digital do processo renomeado');
});

test('fluigctl propose: o que muda no git vira proposta, o resto é recusado, e nada vai ao servidor', (t) => {
  const { rodar, lerPropostasDoDisco, proj } = projetoGit(t);
  const ok = rodar(['propose', 'push', 'dataset', 'datasets/dsA.js', '--server', 'hml']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Proposta [a-f0-9]{8} · pendente · Publicar dataset datasets\/dsA\.js em hml/);
  assert.match(ok.stdout, /Nada foi enviado ao servidor\./);
  const [p] = lerPropostasDoDisco();
  assert.deepEqual([p!['tipo'], p!['servidor'], p!['ator'], p!['estado']], ['publicar', 'hml', 'agente', 'pendente']);
  assert.deepEqual((p!['pedido'] as { itens: string[] }).itens, ['dataset:datasets/dsA.js']);
  assert.match(Object.values(p!['digitais'] as Record<string, string>)[0]!, /^[a-f0-9]{64}$/);
  assert.equal(p!['projeto'], proj);
  const processo = rodar(['propose', 'push', 'process', 'p', '--server', 'hml', '--json']);
  assert.equal(processo.status, 0, processo.stderr);
  assert.deepEqual((JSON.parse(processo.stdout) as { pedido: { itens: string[] } }).pedido.itens, ['process:p']);
  const fora = rodar(['propose', 'push', 'dataset', 'datasets/naoMudou.js', '--server', 'hml']);
  assert.equal(fora.status, 6);
  assert.match(fora.stderr, /não está entre as mudanças do git/);
  assert.equal(rodar(['propose', 'push', 'dataset', 'datasets/dsA.js', '--server', 'nao-cadastrado']).status !== 0, true, 'servidor desconhecido');
  assert.equal(rodar(['propose', 'push', 'banana', 'x', '--server', 'hml']).status, 2);
  assert.equal(rodar(['propose', 'push', 'dataset', '--server', 'hml']).status, 2, 'sem alvo');
});

test('fluigctl propose request: mover e cancelar com as mesmas regras da tela', (t) => {
  const { rodar, lerPropostasDoDisco } = projetoGit(t);
  const mover = rodar(['propose', 'request', 'move', '77', '--to', '7', '--from', '8', '--comment', 'refaturar', '--server', 'hml', '--json']);
  assert.equal(mover.status, 0, mover.stderr);
  assert.deepEqual((JSON.parse(mover.stdout) as { pedido: unknown }).pedido, { acao: 'mover', numero: 77, para: 7, de: 8, comentario: 'refaturar' });
  const gestor = rodar(['propose', 'request', 'move', '77', '--to', '7', '--as-manager', '--server', 'hml', '--json']);
  assert.equal(gestor.status, 0, gestor.stderr);
  const pg = JSON.parse(gestor.stdout) as { pedido: unknown; titulo: string };
  assert.deepEqual([pg.pedido, pg.titulo], [{ acao: 'mover', numero: 77, para: 7, gestor: true }, 'Mover como gestor a solicitação 77 para a etapa 7 em hml']);
  assert.equal(rodar(['propose', 'request', 'cancel', '77', '--comment', 'x', '--as-manager', '--server', 'hml']).status, 2, '--as-manager é só para mover');
  const job = rodar(['propose', 'request', 'fire-job', '77', '--from', '349', '--server', 'hml', '--json']);
  assert.equal(job.status, 0, job.stderr);
  const pj = JSON.parse(job.stdout) as { pedido: unknown; titulo: string };
  assert.deepEqual([pj.pedido, pj.titulo], [{ acao: 'disparar', numero: 77, de: 349 }, 'Redisparar o job da service task 349 da solicitação 77 em hml']);
  assert.equal(rodar(['propose', 'request', 'fire-job', '77', '--to', '3', '--server', 'hml']).status, 2, 'fire-job não leva --to');
  const cancelar = rodar(['propose', 'request', 'cancel', '77', '--comment', 'duplicada', '--server', 'hml', '--json']);
  assert.deepEqual((JSON.parse(cancelar.stdout) as { pedido: unknown }).pedido, { acao: 'cancelar', numero: 77, comentario: 'duplicada' });
  assert.equal(rodar(['propose', 'request', 'cancel', '77', '--server', 'hml']).status, 2, 'cancelar exige o motivo');
  assert.equal(rodar(['propose', 'request', 'move', '77', '--server', 'hml']).status, 2, 'mover exige o destino');
  for (const ruim of ['0', 'x', '1.5']) assert.equal(rodar(['propose', 'request', 'move', ruim, '--to', '7', '--server', 'hml']).status, 2, ruim);
  assert.notEqual(rodar(['propose', 'request', 'move', '-3', '--to', '7', '--server', 'hml']).status, 0, 'número negativo'); // vira opção desconhecida
  assert.equal(lerPropostasDoDisco().length, 4);
});

test('fluigctl propose request move-batch: vários itens numa proposta, etapas e processos diferentes por item', (t) => {
  const { rodar, lerPropostasDoDisco } = projetoGit(t);
  const lote = rodar(['propose', 'request', 'move-batch', '101:78:48,102:78:48', 'pagamento-cartao/201:348:347', '202:25->32', '301', '--from', '192', '--to', '140', '--comment', 'volta para a service task', '--motivo', 'erros no pool', '--server', 'producao', '--json']);
  assert.equal(lote.status, 0, lote.stderr);
  const p = JSON.parse(lote.stdout) as { id: string; tipo: string; pedido: unknown; titulo: string; motivo: string };
  assert.equal(p.tipo, 'solicitacoes');
  assert.deepEqual(p.pedido, { acao: 'mover', comentario: 'volta para a service task', itens: [
    { numero: 101, de: 78, para: 48 }, { numero: 102, de: 78, para: 48 }, { numero: 201, de: 348, para: 347, processo: 'pagamento-cartao' },
    { numero: 202, de: 25, para: 32 }, { numero: 301, de: 192, para: 140 },
  ] });
  assert.equal(p.titulo, 'Mover 5 solicitação(ões) em producao: 101 (78->48), 102 (78->48), 201 (348->347), 202 (25->32), 301 (192->140)');
  assert.match(rodar(['proposals', 'show', p.id]).stdout, /como: mover 5 solicitação\(ões\), uma por vez, cada uma só se ainda estiver na etapa de origem; tarefa de pool é assumida antes; uma falha não para as outras; comentário "volta para a service task"/);
  const mesmo = rodar(['propose', 'request', 'move-batch', '1,2,3', '--process', 'cadastro-fornecedor', '--from', '78', '--to', '48', '--server', 'producao', '--json']);
  const pm = JSON.parse(mesmo.stdout) as { pedido: { itens: unknown[] }; titulo: string };
  assert.deepEqual(pm.pedido.itens, [1, 2, 3].map((numero) => ({ numero, de: 78, para: 48, processo: 'cadastro-fornecedor' })));
  assert.match(pm.titulo, /^Mover 3 solicitação\(ões\) de cadastro-fornecedor em producao/);
  for (const [args, porque] of [
    [['101', '--server', 'producao'], 'número sem etapas e sem --from/--to'],
    [['101:78', '--server', 'producao'], 'sem destino'],
    [['101:78:48', '101:78:48', '--server', 'producao'], 'número repetido'],
    [['101:0:48', '--server', 'producao'], 'etapa zero'],
    [['abc', '--server', 'producao'], 'item ilegível'],
    [['101:78:48'], 'sem --server'],
    [['--server', 'producao'], 'sem itens'],
    [['101:78:48', '--process', 'a b', '--server', 'producao'], 'processo inválido'],
    [[Array.from({ length: 201 }, (_, i) => `${i + 1}:1:2`).join(','), '--server', 'producao'], 'mais de 200'],
  ] as const) assert.equal(rodar(['propose', 'request', 'move-batch', ...args]).status, 2, porque);
  assert.equal(lerPropostasDoDisco().length, 2);
  const barrado = rodar(['request', 'move', '5', '--to', '7', '--from', '8', '--server', 'producao']);
  assert.equal(barrado.status, 5);
  assert.match(barrado.stderr, /Proponha com: fluigctl propose request move 5 --to 7 --from 8 --server producao/);
  assert.match(barrado.stderr, /Várias solicitações para mover: UMA proposta \(um cartão só\) com fluigctl propose request move-batch <número>:<de>:<para> \.\.\. --server producao \(no MCP, fluig_propose acao=request_move_batch/);
  assert.doesNotMatch(rodar(['request', 'cancel', '5', '--comment', 'x', '--server', 'producao']).stderr, /move-batch/, 'só o move aponta o lote');
});

test('fluigctl propose job: add (sincronização de dataset) e delete guardam o pedido; job add/delete em produção apontam a proposta', (t) => {
  const { rodar, lerPropostasDoDisco } = projetoGit(t);
  const add = rodar(['propose', 'job', 'add', '--dataset', 'dsTransfereTarefasParadas', '--cron', '0 0/10 * * * ? *', '--description', 'tarefas', '--server', 'producao', '--motivo', 'agendar', '--json']);
  assert.equal(add.status, 0, add.stderr);
  const pa = JSON.parse(add.stdout) as { tipo: string; pedido: unknown; titulo: string; motivo: string };
  assert.deepEqual([pa.tipo, pa.pedido, pa.titulo, pa.motivo], ['job', { acao: 'criar', datasetId: 'dsTransfereTarefasParadas', cron: '0 0/10 * * * ? *', descricao: 'tarefas' }, 'Agendar a sincronização do dataset dsTransfereTarefasParadas (0 0/10 * * * ? *) em producao', 'agendar']);
  const show = rodar(['proposals', 'show', (pa as unknown as { id: string }).id]);
  assert.match(show.stdout, /como: agendar a sincronização \(jobType 23\) de dsTransfereTarefasParadas com o cron "0 0\/10 \* \* \* \? \*", descrição "tarefas"/);
  const porId = rodar(['propose', 'job', 'delete', 'dsX 123', '--server', 'producao', '--json']);
  assert.equal(porId.status, 0, porId.stderr);
  assert.deepEqual((JSON.parse(porId.stdout) as { pedido: unknown }).pedido, { acao: 'apagar', jobId: 'dsX 123' });
  const porDataset = rodar(['propose', 'job', 'delete', '--dataset', 'dsX', '--server', 'producao', '--json']);
  assert.deepEqual((JSON.parse(porDataset.stdout) as { pedido: unknown; titulo: string }).titulo, 'Apagar o job de sincronização do dataset dsX em producao');
  for (const [args, porque] of [
    [['propose', 'job', 'add', '--dataset', 'dsX', '--server', 'producao'], 'sem --cron'],
    [['propose', 'job', 'add', '--dataset', 'dsX', '--cron', '0 0 2 * *', '--server', 'producao'], 'cron com 5 campos'],
    [['propose', 'job', 'add', '--dataset', 'dsX', '--cron', '0 0 2 * * 1', '--server', 'producao'], 'cron sem ?'],
    [['propose', 'job', 'add', '--dataset', 'ds X', '--cron', '0 0 2 * * ?', '--server', 'producao'], 'dataset com espaço'],
    [['propose', 'job', 'delete', 'id', '--dataset', 'dsX', '--server', 'producao'], 'id e --dataset'],
    [['propose', 'job', 'delete', '--server', 'producao'], 'nem id nem --dataset'],
    [['propose', 'job', 'run', '--dataset', 'dsX', '--server', 'producao'], 'run não tem proposta'],
  ] as const) assert.equal(rodar([...args]).status, 2, porque);
  assert.equal(lerPropostasDoDisco().length, 3);

  const barrado = rodar(['job', 'add', '--dataset', 'dsTransfereTarefasParadas', '--cron', '0 0/10 * * * ? *', '--description', 'tarefas', '--server', 'producao']);
  assert.equal(barrado.status, 5);
  assert.match(barrado.stderr, /um agente não a executa, propõe\. Proponha com: fluigctl propose job add --dataset dsTransfereTarefasParadas --cron '0 0\/10 \* \* \* \? \*' --description tarefas --server producao /);
  assert.doesNotMatch(barrado.stderr, /não tem proposta/);
  const apagar = rodar(['job', 'delete', 'dsX 123', '--server', 'producao']);
  assert.equal(apagar.status, 5);
  assert.match(apagar.stderr, /Proponha com: fluigctl propose job delete 'dsX 123' --server producao /);
  assert.match(rodar(['job', 'run', '--dataset', 'dsX', '--server', 'producao']).stderr, /não tem proposta no fluigctl propose/, 'job run segue sem proposta');
});

test('regra fixa: o agente propõe em produção e escreve normalmente nos outros; humano, simulação e leitura seguem livres', (t) => {
  const { rodar, lerPropostasDoDisco, estado } = projetoGit(t);
  // Em produção um agente é barrado (código 5) e orientado a propor e levar a proposta ao diálogo do fluig_approve.
  const barrado = rodar(['push', 'dataset', 'datasets/dsA.js', '--server', 'producao']);
  assert.equal(barrado.status, 5);
  assert.match(barrado.stderr, /em produção é da pessoa: um agente não a executa, propõe/);
  assert.match(barrado.stderr, /fluigctl propose push dataset datasets\/dsA\.js --server producao/, 'diz o comando exato');
  assert.match(barrado.stderr, /fluig_approve/, 'diz como a pessoa decide');
  assert.doesNotMatch(barrado.stderr, /fluigctl ui|Pendentes|senha digitada/, 'não há outro caminho de aprovação');
  const json = rodar(['push', 'dataset', 'datasets/dsA.js', '--server', 'producao', '--json']);
  assert.equal(json.status, 5);
  const erro = JSON.parse(json.stderr) as { codigo: number; proposta: string; producao: boolean };
  assert.deepEqual([erro.codigo, erro.proposta, erro.producao], [5, 'fluigctl propose push dataset datasets/dsA.js --server producao', true]);
  assert.equal(rodar(['request', 'move', '5', '--to', '7', '--server', 'producao']).status, 5);
  const gestor = rodar(['request', 'move', '5', '--to', '7', '--as-manager', '--server', 'producao']);
  assert.equal(gestor.status, 5);
  assert.match(gestor.stderr, /fluigctl propose request move 5 --to 7 --as-manager --server producao/, 'o --as-manager vai para a proposta');
  const job = rodar(['request', 'fire-job', '5', '--from', '349', '--server', 'producao']);
  assert.equal(job.status, 5);
  assert.match(job.stderr, /fluigctl propose request fire-job 5 --from 349 --server producao/);
  // Em hml ele escreve como sempre (aqui o push falha por não haver senha cadastrada, não pela regra).
  const hml = rodar(['push', 'dataset', 'datasets/dsA.js', '--server', 'hml']);
  assert.doesNotMatch(hml.stderr, /é da pessoa/);
  assert.notEqual(hml.status, 5);
  // Simulação e leitura em produção não são barradas.
  assert.doesNotMatch(rodar(['push', 'dataset', 'datasets/dsA.js', '--server', 'producao', '--dry-run']).stderr, /é da pessoa/);
  assert.doesNotMatch(rodar(['request', 'diagnose', '5', '--server', 'producao']).stderr, /é da pessoa/);
  // Propor em produção sempre passa, fica pendente e aponta para o fluig_approve.
  const proposta = rodar(['propose', 'push', 'dataset', 'datasets/dsA.js', '--server', 'producao']);
  assert.equal(proposta.status, 0, proposta.stderr);
  assert.match(proposta.stdout, /fluig_approve/);
  assert.doesNotMatch(proposta.stdout, /fluigctl ui|Pendentes|senha digitada/);
  assert.equal(lerPropostasDoDisco().length, 1);
  // Quem se declara humano segue as regras de sempre (aqui, o portão de produção sem terminal).
  assert.doesNotMatch(rodar(['push', 'dataset', 'datasets/dsA.js', '--server', 'producao'], { FLUIGCTL_ATOR: 'humano' }).stderr, /é da pessoa: um agente/);
  // Não há mais política configurável.
  assert.equal(rodar(['policy']).status, 2, 'fluigctl policy não existe');
  // As recusas ficam no diário, visíveis na aba Atividade.
  const linhas = readFileSync(join(estado, 'fluigctl', 'atividade', 'diario.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { comando: string; codigo?: number; mensagem?: string; servidor?: string });
  const recusas = linhas.filter((l) => l.codigo === 5 && /exige aprovação da pessoa/.test(l.mensagem ?? ''));
  assert.deepEqual(recusas.map((l) => [l.comando, l.servidor, l.mensagem]), [['push dataset', 'producao', 'exige aprovação da pessoa (produção)'], ['push dataset', 'producao', 'exige aprovação da pessoa (produção)'], ['request move', 'producao', 'exige aprovação da pessoa (produção)'], ['request move', 'producao', 'exige aprovação da pessoa (produção)'], ['request fire-job', 'producao', 'exige aprovação da pessoa (produção)']]);
});

test('policy.json antigo é ignorado: "nenhuma" não libera produção, "todas" não barra hml, e arquivo estragado não quebra nada', (t) => {
  const { rodar, cfg } = projetoGit(t);
  const politica = join(cfg, 'fluigctl', 'policy.json');
  writeFileSync(politica, JSON.stringify({ aprovacao: 'nenhuma' }));
  const prod = rodar(['push', 'dataset', 'datasets/dsA.js', '--server', 'producao']);
  assert.equal(prod.status, 5, 'com "nenhuma" o agente continua barrado em produção');
  assert.match(prod.stderr, /fluigctl propose push dataset datasets\/dsA\.js --server producao/);
  writeFileSync(politica, JSON.stringify({ aprovacao: 'todas' }));
  const hml = rodar(['push', 'dataset', 'datasets/dsA.js', '--server', 'hml']);
  assert.notEqual(hml.status, 5, 'com "todas" o agente continua escrevendo em hml');
  assert.doesNotMatch(hml.stderr, /é da pessoa/);
  writeFileSync(politica, '{ isto não é json');
  assert.equal(rodar(['push', 'dataset', 'datasets/dsA.js', '--server', 'producao']).status, 5);
  assert.doesNotMatch(rodar(['push', 'dataset', 'datasets/dsA.js', '--server', 'hml']).stderr, /é da pessoa/);
  const contexto = JSON.parse(rodar(['context', '--json']).stdout) as Record<string, unknown>;
  assert.equal(contexto['politica'], undefined, 'o contexto não fala de política');
  assert.equal(readFileSync(politica, 'utf8'), '{ isto não é json', 'o arquivo não é lido nem reescrito');
});

test('pedido de ajuste: a proposta fecha com o comentário da pessoa, o agente o lê no wait (código 1) e propõe de novo', (t) => {
  const { rodar, estado } = projetoGit(t);
  const antes = process.env['XDG_STATE_HOME']; process.env['XDG_STATE_HOME'] = estado;
  t.after(() => { if (antes === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = antes; });
  const p = criarProposta(dados());
  const nova = decidirProposta(p.id, 'ajuste', 'Use --keep-version e não publique o formulário junto');
  assert.deepEqual([nova.estado, nova.resultado], ['ajuste', 'Use --keep-version e não publique o formulário junto']);
  assert.throws(() => decidirProposta(p.id, 'executada', 'x'), /já foi decidida \(ajuste\)/, 'ajuste é uma decisão');
  const espera = rodar(['proposals', 'wait', p.id]);
  assert.equal(espera.status, 1, 'quem não foi executada sai com 1');
  assert.match(espera.stdout, /ajuste.*ajuste pedido: Use --keep-version e não publique o formulário junto/s);
  const json = JSON.parse(rodar(['proposals', 'show', p.id, '--json']).stdout) as { estado: string; resultado: string };
  assert.deepEqual([json.estado, json.resultado], ['ajuste', 'Use --keep-version e não publique o formulário junto']);
});

test('proposals: lista, mostra, espera a decisão e sai com o código certo', async (t) => {
  const { rodar, estado } = projetoGit(t);
  const antes = process.env['XDG_STATE_HOME']; process.env['XDG_STATE_HOME'] = estado;
  t.after(() => { if (antes === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = antes; });
  assert.equal(rodar(['proposals']).stdout.trim(), 'Nenhuma proposta.');
  const p = criarProposta(dados());
  const outra = criarProposta(dados({ titulo: 'outra' }));
  assert.match(rodar(['proposals', 'show', p.id]).stdout, new RegExp(`Proposta ${p.id} · pendente`));
  assert.equal(rodar(['proposals', 'show', 'ffffffff']).status, 3);
  // wait: pendente até o limite dá 6; decidida como executada dá 0; recusada dá 1.
  assert.equal(rodar(['proposals', 'wait', p.id, '--timeout', '1']).status, 6);
  decidirProposta(p.id, 'executada', 'dataset dsA: atualizado');
  const feita = rodar(['proposals', 'wait', p.id]);
  assert.equal(feita.status, 0);
  assert.match(feita.stdout, /executada.*resultado: dataset dsA: atualizado/s);
  decidirProposta(outra.id, 'recusada', 'não é isso');
  const recusada = rodar(['proposals', 'wait', outra.id]);
  assert.equal(recusada.status, 1);
  assert.match(recusada.stdout, /motivo: não é isso/);
  // Espera de verdade: a decisão chega enquanto o comando aguarda (função de espera trocada para não demorar).
  const terceira = criarProposta(dados({ titulo: 'terceira' }));
  let voltas = 0;
  const logs: string[] = []; const original = console.log; console.log = (...a: unknown[]) => { logs.push(a.join(' ')); };
  try { await comandoProposals(['wait', terceira.id], { esperar: async () => { if (++voltas === 2) decidirProposta(terceira.id, 'executada', 'ok'); } }); } finally { console.log = original; process.exitCode = 0; }
  assert.equal(voltas, 2);
  assert.match(logs.join('\n'), /executada/);
  for (const ruim of [['wait'], ['show'], ['wait', terceira.id, '--timeout', '0'], ['banana']]) await assert.rejects(comandoProposals(ruim), /uso|--timeout/, ruim.join(' '));
});

test('espera do agente: o wait avisa que está vivo enquanto espera, o sinal envelhece e some, e arquivar tira só as decididas', async (t) => {
  estadoNovo(t);
  const p = criarProposta(dados());
  assert.equal(agenteEsperando(p.id), false, 'ninguém esperando');
  registrarEspera(p.id);
  assert.equal(agenteEsperando(p.id), true);
  assert.equal(agenteEsperando(p.id, Date.now() + ESPERA_VALE_MS + 1000), false, 'um sinal velho não conta');
  limparEspera(p.id);
  assert.equal(agenteEsperando(p.id), false);
  assert.equal(agenteEsperando('../x'), false, 'id fora do formato não vira caminho');

  // Dentro do wait o sinal existe; ao terminar (decidida) ele é removido.
  let visto = false;
  const original = console.log; console.log = () => {};
  try { await comandoProposals(['wait', p.id], { esperar: async () => { visto = agenteEsperando(p.id); decidirProposta(p.id, 'executada', 'ok'); } }); } finally { console.log = original; process.exitCode = 0; }
  assert.equal(visto, true, 'enquanto espera, avisa');
  assert.equal(agenteEsperando(p.id), false, 'ao terminar, o sinal some');

  const pendente = criarProposta(dados({ titulo: 'pendente' })); const recusada = criarProposta(dados({ titulo: 'recusada' }));
  decidirProposta(recusada.id, 'recusada', 'não');
  assert.equal(arquivarDecididas(), 2, 'a executada e a recusada saem');
  assert.deepEqual(listarPropostas().map((x) => x.id), [pendente.id], 'a pendente fica');
});

test('pedido de ajuste: ler a proposta (show ou wait) marca a mensagem da caixa de entrada como lida, e só ela', async (t) => {
  estadoNovo(t);
  const p = criarProposta(dados());
  const t1 = criarTarefa({ tipo: 'nota', texto: `Ajuste pedido na proposta ${p.id}: faça x`, contexto: { projeto: '/p' } });
  const outra = criarTarefa({ tipo: 'nota', texto: 'outra mensagem', contexto: { projeto: '/p' } });
  vincularTarefaDoAjuste(p.id, t1.id);
  decidirProposta(p.id, 'ajuste', 'faça x');
  assert.equal(lerProposta(p.id)!.tarefaDoAjuste, t1.id, 'o vínculo sobrevive à decisão');
  const original = console.log; const saida: string[] = []; console.log = (m: string) => { saida.push(String(m)); };
  try { await comandoProposals(['show', p.id]); } finally { console.log = original; }
  assert.match(saida.join('\n'), /próximo passo: .*proponha de novo/s, 'o agente lê o que fazer em seguida');
  assert.equal(lerTarefa(t1.id)!.estado, 'lida');
  assert.equal(lerTarefa(outra.id)!.estado, 'nova', 'outras mensagens não são tocadas');
});

test('propose de subpasta normaliza projeto para a raiz do repo e aceita --since; gate não sugere propose inválido e barra pull widget --instalar-helper e sql run --rm', (t) => {
  const { proj, rodar, estado } = projetoGit(t);
  const cfg = join(proj, '..', 'cfg');
  writeFileSync(join(cfg, 'fluigctl', 'rm.json'), JSON.stringify({ version: 1, rms: { 'rm-prod': { url: 'http://rm.invalid:8051/wsDataServer', username: 'u', passwordEnv: 'X_RM_SEM_USO', prod: true } } }), { mode: 0o600 });

  // Rodar propose dentro de datasets/ ainda grava projeto = raiz do repositório.
  const sub = spawnSync(process.execPath, [new URL('../../bin/fluigctl.js', import.meta.url).pathname, 'propose', 'push', 'dataset', 'dsA.js', '--server', 'hml', '--since', 'HEAD', '--json'], { cwd: join(proj, 'datasets'), env: { ...process.env, XDG_STATE_HOME: estado, XDG_CONFIG_HOME: cfg }, input: '', encoding: 'utf8' });
  assert.equal(sub.status, 0, sub.stderr);
  assert.equal((JSON.parse(sub.stdout) as { projeto: string }).projeto, proj);

  // As flags de criação e versão do push direto vão junto para a proposta (o --no-lint não).
  const form = rodar(['push', 'form', 'forms/f', '--server', 'producao', '--keep-version', '--no-lint']);
  assert.equal(form.status, 5);
  assert.match(form.stderr, /fluigctl propose push form forms\/f --server producao --keep-version /);
  assert.doesNotMatch(form.stderr, /--no-lint/);
  const novoForm = rodar(['push', 'form', 'forms/f', '--server', 'producao', '--create', '--parent-id', '1297906', '--dataset-name=dsF']);
  assert.equal(novoForm.status, 5);
  assert.match(novoForm.stderr, /fluigctl propose push form forms\/f --server producao --create --parent-id 1297906 --dataset-name=dsF /);
  const novoDs = rodar(['push', 'dataset', 'datasets/dsA.js', '--server', 'producao', '--create', '--description', 'Meu dataset']);
  assert.equal(novoDs.status, 5);
  assert.match(novoDs.stderr, /fluigctl propose push dataset datasets\/dsA\.js --server producao --create --description 'Meu dataset' /);

  // group add, group add-member e process release agora sugerem fluigctl propose.
  for (const [cmd, esperado] of [
    [['group', 'add', 'suporte', '--server', 'producao'], /fluigctl propose group add suporte --server producao/],
    [['group', 'add-member', 'suporte', 'joao', '--server', 'producao'], /fluigctl propose group add-member suporte joao --server producao/],
    [['process', 'release', 'p', '--server', 'producao'], /fluigctl propose process release p --server producao/],
  ] as const) {
    const r = rodar([...cmd]);
    assert.equal(r.status, 5, cmd.join(' '));
    assert.match(r.stderr, esperado, cmd.join(' '));
  }

  // Comandos/flags sem suporte no propose não sugerem `fluigctl propose ...` quebrado.
  for (const cmd of [
    ['push', 'form', 'forms/f', '--server', 'producao', '--principal', 'f.html'],
    ['push', 'dataset', 'datasets/dsA.js', '--server', 'producao', '--name', 'x'],
    ['pull', 'widget', 'wdgX', '--server', 'producao', '--instalar-helper'],
    ['sql', 'run', '--rm', 'rm-prod', '--query', 'SELECT 1'],
  ]) {
    const r = rodar(cmd);
    assert.equal(r.status, 5, cmd.join(' '));
    assert.match(r.stderr, /não tem proposta no fluigctl propose/, cmd.join(' '));
  }
});

test('propose v2: --motivo, proposta composta multi-tipo, arquivo já commitado (--commitado), group e process release', (t) => {
  const { proj, rodar } = projetoGit(t);
  mkdirSync(join(proj, 'forms', 'f1'), { recursive: true });
  writeFileSync(join(proj, 'forms', 'f1', 'f1.html'), '<html></html>\n');

  // Proposta composta (sem <tipo> explícito) + --motivo.
  const composta = rodar(['propose', 'push', 'datasets/dsA.js', 'forms/f1', '--server', 'hml', '--motivo', 'Entrega da feature X', '--json']);
  assert.equal(composta.status, 0, composta.stderr);
  const pComp = JSON.parse(composta.stdout) as { motivo?: string; pedido: { itens: string[] } };
  assert.equal(pComp.motivo, 'Entrega da feature X');
  assert.deepEqual(pComp.pedido.itens, ['dataset:datasets/dsA.js', 'form:forms/f1']);

  // Commit dos arquivos: sem --commitado falha com dica; com --commitado propõe.
  execFileSync('git', ['-C', proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A'], { stdio: 'pipe' });
  execFileSync('git', ['-C', proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'entrega'], { stdio: 'pipe' });
  const semFlag = rodar(['propose', 'push', 'dataset', 'datasets/dsA.js', '--server', 'hml']);
  assert.equal(semFlag.status, 6);
  assert.match(semFlag.stderr, /--commitado/);
  const comFlag = rodar(['propose', 'push', 'dataset', 'datasets/dsA.js', '--server', 'hml', '--commitado', '--json']);
  assert.equal(comFlag.status, 0, comFlag.stderr);
  assert.deepEqual((JSON.parse(comFlag.stdout) as { pedido: { itens: string[] } }).pedido.itens, ['dataset:datasets/dsA.js']);

  // group add / add-member / process release.
  const grp = rodar(['propose', 'group', 'add', 'suporte_proc', '--description', 'Suporte', '--server', 'producao', '--motivo', 'Grupo da tarefa de erro', '--json']);
  assert.equal(grp.status, 0, grp.stderr);
  assert.deepEqual(JSON.parse(grp.stdout).pedido, { acao: 'criar', grupo: 'suporte_proc', descricao: 'Suporte' });
  assert.equal(JSON.parse(grp.stdout).motivo, 'Grupo da tarefa de erro');

  const mem = rodar(['propose', 'group', 'add-member', 'suporte_proc', 'ana.silva', '--server', 'producao', '--json']);
  assert.equal(mem.status, 0, mem.stderr);
  assert.deepEqual(JSON.parse(mem.stdout).pedido, { acao: 'adicionar-membro', grupo: 'suporte_proc', login: 'ana.silva' });

  const rel = rodar(['propose', 'process', 'release', 'contratacao', '--server', 'producao', '--json']);
  assert.equal(rel.status, 0, rel.stderr);
  assert.deepEqual(JSON.parse(rel.stdout).pedido, { acao: 'liberar', processId: 'contratacao' });
});
