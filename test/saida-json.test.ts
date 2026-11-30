import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { CODIGOS_DE_SAIDA } from '../src/errors.js';

const BIN = new URL('../../bin/fluigctl.js', import.meta.url).pathname;

function ambiente(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'saida-json-')), proj = join(home, 'proj'), cfg = join(home, 'cfg'), estado = join(home, 'estado');
  mkdirSync(join(proj, 'datasets'), { recursive: true }); mkdirSync(join(cfg, 'fluigctl'), { recursive: true });
  const servidor = { host: 'hml.invalid', port: 8080, ssl: false, username: 'usuario-x', companyId: 1, userCode: 'u', passwordEnv: 'X_SENHA_QUE_NAO_EXISTE' };
  writeFileSync(join(cfg, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: servidor, producao: { ...servidor, host: 'prod.invalid', prod: true } } }), { mode: 0o600 });
  chmodSync(join(cfg, 'fluigctl', 'servers.json'), 0o600);
  writeFileSync(join(cfg, 'fluigctl', 'rm.json'), JSON.stringify({ version: 1, rms: { rmhml: { url: 'https://rm.invalid/wsDataServer', username: 'u', passwordEnv: 'X_SENHA_QUE_NAO_EXISTE' }, rmprod: { url: 'https://rmp.invalid/wsDataServer', username: 'u', passwordEnv: 'X_SENHA_QUE_NAO_EXISTE', prod: true } } }), { mode: 0o600 });
  chmodSync(join(cfg, 'fluigctl', 'rm.json'), 0o600);
  const git = (...a: string[]) => execFileSync('git', ['-C', proj, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'base');
  writeFileSync(join(proj, 'datasets', 'dsA.js'), 'function createDataset() {}\n');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const rodar = (args: string[], cwd = proj, extra: Record<string, string> = {}) => spawnSync(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, XDG_CONFIG_HOME: cfg, XDG_STATE_HOME: estado, ...extra }, input: '', encoding: 'utf8' });
  return { rodar, proj };
}

/** Os comandos de leitura sem rede que um agente chama; cada um tem de devolver só JSON no stdout com --json. */
const OFFLINE: Array<[string[], (j: unknown) => void]> = [
  [['server', 'ls'], (j) => { const l = j as Array<{ nome: string; producao: boolean; url: string }>; assert.deepEqual(l.map((s) => [s.nome, s.producao]), [['hml', false], ['producao', true]]); assert.equal(l[0]!.url, 'http://hml.invalid:8080'); assert.ok(!JSON.stringify(l).includes('X_SENHA')); }],
  [['rm', 'ls'], (j) => assert.deepEqual((j as Array<{ nome: string; producao: boolean }>).map((r) => [r.nome, r.producao]), [['rmhml', false], ['rmprod', true]])],
  [['skill', 'ls'], (j) => { const o = j as { skills: string[]; instalacoes: unknown[] }; assert.ok(o.skills.length >= 3); assert.ok(Array.isArray(o.instalacoes)); }],
  [['skill'], (j) => assert.ok((j as { skills: string[] }).skills.length >= 3)],
  [['changed'], (j) => { const o = j as { total: number; artefatos: Array<{ tipo: string; comando: string }> }; assert.equal(o.total, 1); assert.equal(o.artefatos[0]!.tipo, 'dataset'); assert.match(o.artefatos[0]!.comando, /^fluigctl push dataset datasets\/dsA\.js --server <servidor> --dry-run$/); }],
  [['check'], (j) => { const o = j as { ok: boolean; escopo: string; conferidos: number; erros: number; artefatos: unknown[] }; assert.equal(o.ok, true); assert.equal(o.escopo, 'changed'); assert.equal(o.conferidos, 1); assert.equal(o.erros, 0); assert.equal(o.artefatos.length, 1); }],
  [['request', 'prazos', 'list'], (j) => assert.equal(typeof j, 'object')],
  [['db', 'fluig', 'domains'], (j) => assert.ok(j !== null)],
  [['activity'], (j) => assert.ok(Array.isArray(j))],
  [['proposals'], (j) => assert.ok(Array.isArray(j))],
  [['questions'], (j) => assert.ok(Array.isArray(j))],
  [['inbox'], (j) => assert.ok(Array.isArray(j))],
  [['context'], (j) => assert.equal((j as { fluigctl: { versao: string } }).fluigctl.versao.length > 0, true)],
];

test('--json: cada comando de leitura sem rede devolve só JSON no stdout, e o stderr fica para avisos', (t) => {
  const { rodar } = ambiente(t);
  for (const [args, confere] of OFFLINE) {
    const r = rodar([...args, '--json']);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    let json: unknown;
    assert.doesNotThrow(() => { json = JSON.parse(r.stdout); }, `${args.join(' ')}: o stdout não é JSON puro:\n${r.stdout.slice(0, 200)}`);
    confere(json);
  }
});

test('contrato: todo comando de leitura da ajuda aceita --json (ou está na lista de exceções, com o motivo)', (t) => {
  const { rodar } = ambiente(t);
  const ajuda = rodar(['help']).stdout;
  const blocos = ajuda.split(/\n(?=  fluigctl )/).map((b) => ({ cabeca: (b.split('\n')[0] ?? '').replace('  fluigctl ', ''), texto: b }));
  const LEITURA = ['changed', 'check', 'compare', 'context', 'db ', 'dataset run', 'diagram check', 'diagram show', 'group ls', 'group show', 'lint', 'logs --server', 'logs summary', 'process versions', 'process open-requests', 'promote', 'request attachments', 'request observations', 'request diagnose', 'request find', 'request health', 'request show', 'request stuck', 'request prazos', 'rm ls', 'rm test', 'sentence ls', 'sentence run', 'server ls', 'server test', 'skill', 'sql run', 'status', 'usages', 'activity', 'proposals', 'questions', 'inbox', 'group users', 'user ls', 'user show', 'user groups', 'user roles', 'role ls', 'role show', 'role users', 'replacement ls', 'replacement show', 'task ls', 'task summary', 'form fields', 'form records ls', 'form records show', 'dataset ls', 'dataset structure', 'dataset info', 'dataset history', 'dataset draft-check', 'job ls', 'process states', 'process error-log', 'process deadline', 'rm dataserver schema', 'rm dataserver read', 'diff'];
  const sem: string[] = [];
  const conferidos: string[] = [];
  for (const l of LEITURA) {
    const achados = blocos.filter((b) => b.cabeca.startsWith(l));
    assert.ok(achados.length > 0, `o comando de leitura "${l}" sumiu da ajuda: atualize a lista deste teste`);
    for (const b of achados) { conferidos.push(b.cabeca); if (!b.texto.split(/\n  fluigctl /)[0]!.includes('--json')) sem.push(b.cabeca); }
  }
  assert.deepEqual(sem, [], `comando(s) de leitura sem --json na ajuda: ${sem.join(' | ')}. Acrescente o --json (ou, se não faz sentido, justifique aqui)`);
  assert.ok(conferidos.length >= 30, `conferi só ${conferidos.length} blocos`);
});

test('--json num comando que o trata por conta própria continua funcionando e não é engolido pelo tratamento geral', (t) => {
  const { rodar, proj } = ambiente(t);
  const lint = rodar(['lint', '--json'], proj);
  assert.equal(lint.status, 0, lint.stderr);
  assert.ok('achados' in (JSON.parse(lint.stdout) as object));
  const uso = rodar(['server', 'ls', '--json', '--naoexiste']);
  assert.notEqual(uso.status, 0, 'opção desconhecida continua sendo recusada');
  for (const args of [['rm', 'ls', '--naoexiste'], ['skill', 'ls', '--naoexiste']]) assert.equal(rodar([...args, '--json']).status, 2, `${args.join(' ')}: opção desconhecida`);
});

test('erros com --json: o código de saída e a mensagem estruturada em JSON no stderr, nada de JSON quebrado no stdout', (t) => {
  const { rodar, proj } = ambiente(t);
  const naoExiste = rodar(['group', 'show', 'x', '--server', 'nao-cadastrado', '--json']);
  assert.equal(naoExiste.status, 3);
  assert.match(naoExiste.stderr, /nao-cadastrado/);
  assert.equal(naoExiste.stdout, '');
  const err3 = JSON.parse(naoExiste.stderr) as { ok: boolean; codigo: number; erro: string };
  assert.equal(err3.ok, false);
  assert.equal(err3.codigo, 3);
  assert.match(err3.erro, /nao-cadastrado/);

  const semSenha = rodar(['server', 'test', 'hml', '--json']);
  assert.equal(semSenha.status, 4, 'a senha não está definida: código 4');
  assert.equal(semSenha.stdout, '');
  assert.equal((JSON.parse(semSenha.stderr) as { codigo: number }).codigo, 4);

  const bloqueado = rodar(['push', 'dataset', 'datasets/dsA.js', '--server', 'producao', '--json'], proj, { FLUIGCTL_ATOR: 'agente' });
  assert.equal(bloqueado.status, 5);
  assert.equal(bloqueado.stdout, '');
  const err5 = JSON.parse(bloqueado.stderr) as { ok: boolean; codigo: number; producao: boolean; proposta: string };
  assert.equal(err5.ok, false);
  assert.equal(err5.codigo, 5);
  assert.equal(err5.producao, true);
  assert.match(err5.proposta, /^fluigctl propose push dataset datasets\/dsA\.js --server producao/);
});

test('contexto: sem rede nem senha, com o que um agente precisa saber de uma vez', (t) => {
  const { rodar, proj } = ambiente(t);
  const r = rodar(['context', '--json'], proj);
  assert.equal(r.status, 0, r.stderr);
  const c = JSON.parse(r.stdout) as { ator: string; projeto: { raizGit: string; ramo: string; mudancas: { total: number; porTipo: Record<string, number> }; pastasDoFluig: string[] }; servidores: { fluig: Array<{ nome: string; producao: boolean }>; rm: Array<{ nome: string; producao: boolean }> }; skills: Array<{ nome: string }>; propostasPendentes: number; atividadeNaUltimaHora: { total: number }; codigosDeSaida: Record<string, string>; proximosPassos: string[] };
  assert.equal(c.ator, 'agente', 'sem terminal');
  assert.equal((c as unknown as Record<string, unknown>)['politica'], undefined, 'a regra é fixa: não há política no contexto');
  assert.ok((c as unknown as { proximosPassos: string[] }).proximosPassos.some((p) => /fluig_approve/.test(p)), 'diz como a pessoa decide em produção');
  assert.deepEqual([c.projeto.ramo, c.projeto.mudancas.total, c.projeto.mudancas.porTipo, c.projeto.pastasDoFluig], ['main', 1, { dataset: 1 }, ['datasets']]);
  assert.deepEqual(c.servidores.fluig.map((s) => [s.nome, s.producao]), [['hml', false], ['producao', true]]);
  assert.deepEqual(c.servidores.rm.map((s) => [s.nome, s.producao]), [['rmhml', false], ['rmprod', true]]);
  assert.deepEqual(c.skills.map((s) => s.nome).sort(), ['fluig-deploy', 'fluig-patterns', 'fluig-support']);
  assert.equal(c.propostasPendentes, 0);
  assert.equal((c as unknown as { perguntasPendentes: number }).perguntasPendentes, 0);
  assert.equal((c as unknown as { mensagensNovasDaPessoa: number }).mensagensNovasDaPessoa, 0);
  assert.ok(c.proximosPassos.some((p) => /fluigctl ask/.test(p)), 'lembra o agente de perguntar em vez de adivinhar');
  assert.deepEqual(Object.keys(c.codigosDeSaida), Object.keys(CODIGOS_DE_SAIDA), 'os códigos de saída vêm da mesma tabela do código');
  assert.ok(c.proximosPassos.some((p) => /fluigctl status/.test(p)) && c.proximosPassos.some((p) => /1 artefato/.test(p)));
  assert.ok(!r.stdout.includes('X_SENHA_QUE_NAO_EXISTE') && !r.stdout.includes('usuario-x'), 'nem senha, nem nome de variável, nem usuário');
  // O próprio contexto não toca a rede: sai rápido mesmo com servidores que não existem.
  const texto = rodar(['context'], proj);
  assert.equal(texto.status, 0);
  assert.match(texto.stdout, /Fluig: hml, producao \(PRODUÇÃO\)/);
  assert.match(texto.stdout, /RM: rmhml, rmprod \(PRODUÇÃO\)/);
  assert.match(texto.stdout, /próximos passos:/);
  // Fora de um repositório git o contexto sai mesmo assim.
  const fora = JSON.parse(rodar(['context', '--json'], tmpdir()).stdout) as { projeto: { raizGit: string | null; mudancas: unknown } };
  assert.deepEqual([fora.projeto.raizGit, fora.projeto.mudancas], [null, null]);
});

test('a tabela de códigos de saída tem uma frase para cada código, e a skill de deploy lista os mesmos', async () => {
  for (const [codigo, frase] of Object.entries(CODIGOS_DE_SAIDA)) assert.ok(frase.length > 3, `código ${codigo} sem frase`);
  const { readFileSync } = await import('node:fs');
  const skill = readFileSync(new URL('../../skills/fluig-deploy/SKILL.md', import.meta.url), 'utf8');
  const secao = skill.slice(skill.indexOf('## Exit codes'), skill.indexOf('## Never'));
  for (const codigo of ['0', '2', '3', '4', '5', '6', '7']) assert.match(secao, new RegExp(`^\\| ${codigo} \\|`, 'm'), `a skill lista o código ${codigo}`);
});
