import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { descreverComando, detectarAtor, efeitoDoComando, lerDiario, pastaDoDiario, registrar, type EntradaDoDiario } from '../src/diario.js';

const base = (extra: Partial<EntradaDoDiario> = {}): Omit<EntradaDoDiario, 'em'> => ({ ator: 'agente', comando: 'server ls', efeito: 'leitura', simulacao: false, projeto: '/p', args: '', estado: 'ok', ...extra });

/** Cada teste usa o próprio XDG_STATE_HOME: o diário nunca cai no do usuário. */
function estadoNovo(t: test.TestContext): string {
  const antes = process.env['XDG_STATE_HOME'];
  const dir = mkdtempSync(join(tmpdir(), 'diario-'));
  process.env['XDG_STATE_HOME'] = dir;
  t.after(() => { if (antes === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = antes; rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

test('ator: FLUIGCTL_ATOR manda, agentes e CI se anunciam e sem terminal é agente', () => {
  assert.equal(detectarAtor({}, true), 'humano');
  assert.equal(detectarAtor({}, false), 'agente');
  for (const v of ['CLAUDECODE', 'CURSOR_AGENT', 'CODEX_CI', 'GEMINI_CLI', 'ANTIGRAVITY_AGENT', 'OPENCODE', 'CI']) {
    assert.equal(detectarAtor({ [v]: '1' }, true), 'agente', v);
  }
  assert.equal(detectarAtor({ CI: 'false', CURSOR_AGENT: '0' }, true), 'humano', '0 e false não contam como agente');
  assert.equal(detectarAtor({ FLUIGCTL_ATOR: 'humano', CLAUDECODE: '1' }, false), 'humano', 'o valor forçado vence');
  assert.equal(detectarAtor({ FLUIGCTL_ATOR: 'agente' }, true), 'agente');
  assert.equal(detectarAtor({ FLUIGCTL_ATOR: 'qualquer' }, true), 'humano', 'valor desconhecido é ignorado');
});

test('efeito: escrever no servidor, no projeto, na configuração, abrir sessão e o resto é leitura', () => {
  for (const c of ['push dataset', 'push form', 'process release', 'request move', 'request cancel', 'request start', 'logs install', 'sql install', 'group add-member', 'group remove-member', 'group delete', 'user create', 'user deactivate', 'user add-role', 'role create', 'role delete', 'role add-user', 'replacement set', 'replacement remove', 'rm dataserver save']) assert.equal(efeitoDoComando(c), 'servidor', c);
  for (const c of ['server add', 'server rm', 'rm password', 'skill install', 'request prazos set']) assert.equal(efeitoDoComando(c), 'config', c);
  for (const c of ['pull dataset', 'pull all', 'dataset new', 'form new', 'diagram add', 'diagram undo', 'sentence pull', 'form bootstrap']) assert.equal(efeitoDoComando(c), 'arquivos', c);
  for (const c of ['ui', 'diagram open', 'form close', 'server ui']) assert.equal(efeitoDoComando(c), 'sessao', c);
  for (const c of ['request diagnose', 'request stuck', 'request find', 'logs summary', 'sql run', 'lint', 'status', 'server ls', 'db fluig table', 'dataset run', 'diagram check', 'request prazos list', 'promote', 'form check', 'user show', 'user groups', 'role show', 'role users', 'group users', 'replacement ls', 'replacement show']) assert.equal(efeitoDoComando(c), 'leitura', c);
  assert.equal(descreverComando(['user', 'create', 'ana', '--email', 'ana@x.com', '--first-name', 'Ana', '--server', 'hml']).args, 'ana --email=… --first-name=… --server=hml', 'dados pessoais não vão para o diário');
});

test('descrever: as palavras do comando, operandos curtos, o servidor e a simulação', () => {
  assert.deepEqual(descreverComando(['push', 'dataset', 'datasets/dsA.js', '--server', 'cetenco-hml', '--dry-run']), { comando: 'push dataset', efeito: 'servidor', simulacao: true, servidor: 'cetenco-hml', args: 'datasets/dsA.js --server=cetenco-hml --dry-run' });
  const d = descreverComando(['request', 'move', '14693', '--server=cetenco-prod', '--to', '143']);
  assert.deepEqual([d.comando, d.servidor, d.args, d.simulacao], ['request move', 'cetenco-prod', '14693 --server=cetenco-prod --to=143', false]);
  assert.equal(descreverComando(['compare', '--from', 'a', '--to', 'b']).servidor, 'a→b');
  assert.deepEqual(
    descreverComando(['rm', 'dataserver', 'save', 'FopFuncData', '--rm', 'cetenco-hml', '--xml', 'reg.xml', '--context', 'CODCOLIGADA=1;CODSISTEMA=P']),
    { comando: 'rm dataserver save', efeito: 'servidor', simulacao: false, servidor: 'cetenco-hml', args: 'FopFuncData --rm=cetenco-hml --xml=reg.xml --context=…' },
  );
  assert.equal(descreverComando(['rm', 'dataserver', 'read', 'FopFuncData', '--rm', 'x', '--filter', "CHAPA='1'"]).args, 'FopFuncData --rm=x --filter=…');
  assert.equal(descreverComando(['rm', 'test', 'cetenco-hml']).comando, 'rm test');
  assert.equal(descreverComando(['db', 'fluig', 'table', 'PROCES_WORKFLOW']).comando, 'db fluig table');
  assert.equal(descreverComando(['lint']).comando, 'lint');
  assert.equal(descreverComando(['pull', 'widget', 'wdgA', '--server', 'hml', '--instalar-helper']).efeito, 'servidor');
  assert.equal(descreverComando(['pull', 'widget', 'wdgA', '--server', 'hml']).efeito, 'arquivos');
  assert.equal(descreverComando(['sql', 'run', '--rm', 'rm-hml', '--query', 'SELECT 1']).efeito, 'servidor');
  assert.equal(descreverComando(['sql', 'run', '--server', 'hml', '--query', 'SELECT 1']).efeito, 'leitura');
});

test('descrever: texto livre e segredos nunca vão para o diário', () => {
  const d = descreverComando(['sql', 'run', '--server', 'x', '--query', "SELECT * FROM T WHERE senha='segredo123'", '--limit', '5']);
  assert.equal(d.args, '--server=x --query=… --limit=5');
  assert.ok(!JSON.stringify(d).includes('segredo123'));
  assert.equal(descreverComando(['request', 'start', 'p', '--campo', 'cpf=12345678900', '--campo=nome=Fulano']).args, 'p --campo=… --campo=…');
  assert.equal(descreverComando(['request', 'cancel', '5', '--comentario', 'motivo com dados pessoais']).args, '5 --comentario=…');
  assert.equal(descreverComando(['server', 'add', 'x', '--password', 'abc']).args, 'x --password=…');
  assert.equal(descreverComando(['push', 'dataset', 'texto com espaço']).args, '…', 'operando com espaço é texto livre');
  assert.ok(descreverComando(['lint', 'a'.repeat(500)]).args.length <= 300);
  assert.match(descreverComando(['x', '--server=' + 'a'.repeat(300)]).args, /…/);
});

test('registrar e ler: ordem, permissões 0600/0700, linhas ruins ignoradas e nada além do que foi pedido', (t) => {
  estadoNovo(t);
  assert.deepEqual(lerDiario().entradas, [], 'sem arquivo, sem entradas');
  registrar(base({ comando: 'a' })); registrar(base({ comando: 'b', estado: 'erro', codigo: 3, mensagem: 'falhou\nem duas linhas' }));
  const arquivo = join(pastaDoDiario(), 'diario.jsonl');
  assert.equal(statSync(arquivo).mode & 0o777, 0o600);
  assert.equal(statSync(pastaDoDiario()).mode & 0o777, 0o700);
  appendFileSync(arquivo, 'isto não é json\n{"x":1}\n');
  const r = lerDiario();
  assert.deepEqual(r.entradas.map((e) => e.comando), ['a', 'b']);
  assert.equal(r.entradas[1]!.mensagem, 'falhou\nem duas linhas');
  assert.equal(readFileSync(arquivo, 'utf8').split('\n').filter((l) => l.startsWith('{"ator"')).length, 2, 'mesmo com quebra de linha na mensagem, uma entrada é uma linha do arquivo');
  assert.match(r.entradas[0]!.em, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(lerDiario({ limite: 1 }).entradas.map((e) => e.comando), ['b'], 'o limite pega as mais novas');
});

test('leitura por posição: só o que veio depois, linha incompleta espera, e outra geração recomeça', (t) => {
  estadoNovo(t);
  registrar(base({ comando: 'um' }));
  const a = lerDiario();
  assert.deepEqual([a.entradas.length, a.reiniciado], [1, false]);
  registrar(base({ comando: 'dois' })); registrar(base({ comando: 'tres' }));
  const b = lerDiario({ desde: a.posicao, geracao: a.geracao });
  assert.deepEqual(b.entradas.map((e) => e.comando), ['dois', 'tres']);
  assert.equal(b.reiniciado, false);
  assert.deepEqual(lerDiario({ desde: b.posicao, geracao: b.geracao }).entradas, [], 'nada novo');
  // Uma escrita pela metade não é lida até terminar.
  const arquivo = join(pastaDoDiario(), 'diario.jsonl');
  appendFileSync(arquivo, '{"em":"2026-01-01T00:00:00.000Z","ator":"humano","comando":"meio","efeito":"leitura","simulacao":false,"projeto":"/p","args":"","estado":"ok"');
  const parcial = lerDiario({ desde: b.posicao, geracao: b.geracao });
  assert.deepEqual([parcial.entradas.length, parcial.posicao], [0, b.posicao], 'a posição não avança sobre linha incompleta');
  appendFileSync(arquivo, '}\n');
  assert.deepEqual(lerDiario({ desde: b.posicao, geracao: b.geracao }).entradas.map((e) => e.comando), ['meio']);
  // Geração diferente (o arquivo foi enxugado) ou posição maior que o arquivo: recomeça e avisa.
  const outra = lerDiario({ desde: 5, geracao: 'outra' });
  assert.equal(outra.reiniciado, true);
  assert.ok(outra.entradas.length >= 3);
  assert.equal(lerDiario({ desde: 10_000_000, geracao: a.geracao }).reiniciado, true);
});

test('o arquivo é enxugado ao passar do limite e a pessoa que lia por posição recomeça', (t) => {
  estadoNovo(t);
  registrar(base({ comando: 'primeiro' }));
  const antes = lerDiario();
  const grande = 'x'.repeat(280);
  for (let i = 0; i < 3600; i++) registrar(base({ comando: `c${i}`, args: grande }));
  const arquivo = join(pastaDoDiario(), 'diario.jsonl');
  assert.ok(statSync(arquivo).size < 1_000_000 + 1000, 'não passa muito do limite');
  const linhas = readFileSync(arquivo, 'utf8').split('\n').filter(Boolean);
  assert.ok(linhas.length <= 3600 && linhas.length >= 1);
  assert.ok(!linhas.some((l) => l.includes('"primeiro"')), 'o mais antigo saiu');
  const depois = lerDiario({ desde: antes.posicao, geracao: antes.geracao });
  assert.equal(depois.reiniciado, true, 'o arquivo trocado faz a tela recomeçar');
  assert.ok(depois.entradas.at(-1)!.comando.startsWith('c'));
});

test('linha grande é encurtada, e falha ao gravar nunca estoura', (t) => {
  const dir = estadoNovo(t);
  registrar(base({ comando: 'longo', args: 'a'.repeat(5000), mensagem: 'm'.repeat(5000), projeto: 'p'.repeat(5000) }));
  const [e] = lerDiario().entradas;
  assert.ok(e && JSON.stringify(e).length < 3600);
  // Um arquivo no lugar da pasta: gravar falha em silêncio.
  rmSync(join(dir, 'fluigctl'), { recursive: true, force: true });
  writeFileSync(join(dir, 'fluigctl'), 'arquivo, não pasta');
  assert.doesNotThrow(() => registrar(base()));
  assert.deepEqual(lerDiario().entradas, []);
});

/** O comando de verdade, como um agente o roda: sem terminal na entrada. */
function rodar(args: string[], estado: string, ambiente: Record<string, string> = {}) {
  return spawnSync(process.execPath, [new URL('../../bin/fluigctl.js', import.meta.url).pathname, ...args], { env: { ...process.env, XDG_STATE_HOME: estado, XDG_CONFIG_HOME: join(estado, 'cfg'), ...ambiente }, input: '', encoding: 'utf8' });
}

test('o comando de verdade deixa uma linha por execução, com o erro e o código, e sem a consulta SQL', (t) => {
  const estado = mkdtempSync(join(tmpdir(), 'diario-cli-'));
  t.after(() => rmSync(estado, { recursive: true, force: true }));
  assert.equal(rodar(['server', 'ls'], estado).status, 0);
  const erro = rodar(['comando-que-nao-existe'], estado);
  assert.equal(erro.status, 2);
  rodar(['sql', 'run', '--server', 'nao-cadastrado', '--query', "SELECT 'segredo-no-sql'"], estado);
  rodar(['--help'], estado);
  const texto = readFileSync(join(estado, 'fluigctl', 'atividade', 'diario.jsonl'), 'utf8');
  const linhas = texto.split('\n').filter(Boolean).map((l) => JSON.parse(l) as EntradaDoDiario);
  assert.deepEqual(linhas.map((l) => l.comando), ['server ls', 'comando-que-nao-existe', 'sql run'], 'a ajuda não é registrada');
  assert.deepEqual([linhas[0]!.ator, linhas[0]!.estado, linhas[0]!.codigo], ['agente', 'ok', 0]);
  assert.deepEqual([linhas[1]!.estado, linhas[1]!.codigo], ['erro', 2]);
  assert.match(linhas[1]!.mensagem!, /comando desconhecido/);
  assert.equal(linhas[2]!.args, '--server=nao-cadastrado --query=…');
  assert.ok(!texto.includes('segredo-no-sql'));
  assert.ok(existsSync(join(estado, 'fluigctl', 'atividade')));
  rodar(['server', 'ls'], estado, { FLUIGCTL_ATOR: 'humano' });
  const ultima = JSON.parse(readFileSync(join(estado, 'fluigctl', 'atividade', 'diario.jsonl'), 'utf8').trim().split('\n').at(-1)!) as EntradaDoDiario;
  assert.equal(ultima.ator, 'humano', 'FLUIGCTL_ATOR=humano vale mesmo sem terminal');
});

function capturar(trabalho: () => void): string {
  const original = console.log; const saida: string[] = [];
  console.log = (...a: unknown[]) => { saida.push(a.join(' ')); };
  try { trabalho(); } finally { console.log = original; }
  return saida.join('\n');
}

test('activity: do mais novo ao mais antigo, filtra por quem, escritas e erros, e recusa o que não entende', async () => {
  const { comandoActivity } = await import('../src/commands/activity.js');
  const e = (extra: Partial<EntradaDoDiario>): EntradaDoDiario => ({ em: '2026-11-13T12:00:00.000Z', ator: 'agente', comando: 'x', efeito: 'leitura', simulacao: false, projeto: '/p', args: '', estado: 'ok', ...extra });
  const ler = () => ({ entradas: [
    e({ comando: 'a' }), e({ ator: 'humano', comando: 'b', efeito: 'servidor', servidor: 'hml' }), e({ comando: 'c', efeito: 'servidor', simulacao: true }),
    e({ comando: 'd', efeito: 'servidor', estado: 'erro', codigo: 6, mensagem: 'falhou\nna segunda linha', servidor: 'prod (produção)' }),
  ], posicao: 0, geracao: 'g', reiniciado: false });
  const comandos = (saida: string) => saida.split('\n').filter((l) => /^\d/.test(l)).map((l) => l.replace(/^.*?\s{2}(agente|humano|tela)\s+/, '').split(' ')[0]);
  assert.deepEqual(comandos(capturar(() => comandoActivity([], { ler }))), ['d', 'c', 'b', 'a']);
  assert.deepEqual(comandos(capturar(() => comandoActivity(['--ator', 'humano'], { ler }))), ['b']);
  assert.deepEqual(comandos(capturar(() => comandoActivity(['--escritas'], { ler }))), ['d', 'b'], 'a simulação não é escrita');
  assert.deepEqual(comandos(capturar(() => comandoActivity(['--erros'], { ler }))), ['d']);
  assert.deepEqual(comandos(capturar(() => comandoActivity(['--limite', '2'], { ler }))), ['d', 'c']);
  const comErro = capturar(() => comandoActivity(['--erros'], { ler }));
  assert.match(comErro, /ERRO 6\]\n {6}falhou\?na segunda linha$/, 'a mensagem vem na linha de baixo, sem caractere de controle');
  assert.deepEqual((JSON.parse(capturar(() => comandoActivity(['--json', '--ator', 'agente'], { ler }))) as EntradaDoDiario[]).map((x) => x.comando), ['d', 'c', 'a']);
  assert.match(capturar(() => comandoActivity(['--ator', 'tela'], { ler })), /^Nada no diário com esses filtros\.$/);
  for (const ruim of [['--ator', 'robo'], ['--limite', '0'], ['--limite', 'x'], ['--limite', '1001'], ['solto']]) assert.throws(() => comandoActivity(ruim, { ler }), (erro) => erro instanceof Error && /uso|--ator|--limite/.test(erro.message), ruim.join(' '));
});
