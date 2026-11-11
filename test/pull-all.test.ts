import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { achadosDeCredencial, comandoPullAll, conferirPasta, planejarBackup, type LeitorDeBackup } from '../src/commands/pull-all.js';
import { ErroFluigctl } from '../src/errors.js';
import type { Lido } from '../src/fluig/leitura.js';

const sha = (t: string): string => createHash('sha256').update(t, 'utf8').digest('hex');
const lido: Lido = {
  datasets: new Map([['dsB', { codigo: 'var b;', descricao: 'Descricao B' }], ['dsA', { codigo: '', }], ['dsQuebrado', { codigo: undefined }]]),
  eventos: new Map([['afterProcessCreate', 'function afterProcessCreate(id) {}']]),
  mecanismos: new Map([['MEC_STG_X', { codigo: 'function resolve() {}', nome: 'Mecanismo X', descricao: 'Atribui' }]]),
  processos: new Map([['reembolso', [{ eventId: 'servicetask39', codigo: 's39' }, { eventId: 'beforeStateEntry', codigo: 'bse' }]], ['semScripts', []], ['quebrado', undefined]]),
};

test('planejarBackup: um arquivo por item no layout do projeto, em ordem, com o manifesto e o hash de cada um', () => {
  const { arquivos, manifesto } = planejarBackup(lido, ['datasets', 'eventos', 'mecanismos', 'processos'], 'http://srv:8021', '2026-11-11T00:00:00.000Z');
  assert.deepEqual(arquivos.map((a) => a.caminho), [
    'datasets/dsA.js', 'datasets/dsB.js', 'events/afterProcessCreate.js', 'mechanisms/MEC_STG_X.js',
    'workflow/scripts/reembolso.beforeStateEntry.js', 'workflow/scripts/reembolso.servicetask39.js', 'manifesto.json',
  ]);
  assert.equal(arquivos.find((a) => a.caminho === 'datasets/dsA.js')!.conteudo, '', 'um dataset de código vazio é gravado vazio, não pulado');
  assert.deepEqual(manifesto.datasets, [{ nome: 'dsA', arquivo: 'datasets/dsA.js', sha256: sha('') }, { nome: 'dsB', arquivo: 'datasets/dsB.js', sha256: sha('var b;'), descricao: 'Descricao B' }]);
  assert.deepEqual(manifesto.mecanismos, [{ id: 'MEC_STG_X', arquivo: 'mechanisms/MEC_STG_X.js', sha256: sha('function resolve() {}'), nome: 'Mecanismo X', descricao: 'Atribui' }]);
  assert.deepEqual(manifesto.processos.map((p) => [p.id, p.eventos.map((e) => e.evento)]), [['reembolso', ['beforeStateEntry', 'servicetask39']], ['semScripts', []]]);
  assert.deepEqual(manifesto.ilegiveis, [{ tipo: 'datasets', nome: 'dsQuebrado' }, { tipo: 'processos', nome: 'quebrado' }], 'o que não deu para ler fica dito, não some');
  assert.equal(manifesto.servidor, 'http://srv:8021');
  assert.equal(JSON.parse(arquivos.at(-1)!.conteudo).versao, 1);
  assert.ok(!JSON.stringify(manifesto).includes('password'), 'o manifesto não leva usuário nem senha');
});

test('planejarBackup: nome do servidor nunca vira caminho fora da pasta, e nomes que colidem ganham sufixo', () => {
  const { arquivos, manifesto } = planejarBackup({
    datasets: new Map([['../../etc/passwd', { codigo: '1' }], ['a/b', { codigo: '2' }], ['.oculto', { codigo: '3' }], ['dsA', { codigo: '4' }], ['DSA', { codigo: '5' }], ['', { codigo: '6' }]]),
  }, ['datasets'], 'x', 'x');
  const caminhos = arquivos.filter((a) => a.caminho !== 'manifesto.json').map((a) => a.caminho);
  for (const c of caminhos) assert.match(c, /^datasets\/[A-Za-z0-9_.~-]+\.js$/, c);
  assert.ok(!caminhos.some((c) => c.includes('..') && c.split('/').includes('..')));
  assert.equal(new Set(caminhos.map((c) => c.toLowerCase())).size, caminhos.length, 'nenhuma colisão, nem por maiúsculas');
  assert.ok(manifesto.datasets.some((d) => d.nome === '../../etc/passwd'), 'o nome original fica no manifesto');
  const colidem = manifesto.datasets.filter((d) => d.nome.toLowerCase() === 'dsa');
  assert.equal(colidem.length, 2);
  assert.equal(colidem.filter((d) => d.arquivo.includes('~')).length, 1, 'só o segundo ganha o sufixo, e os dois nomes originais ficam no manifesto');
});

test('achadosDeCredencial: o arquivo, a linha e o nome da variável, nunca o valor', () => {
  const segredo = 'S3gred0-Muito-Secreto';
  const achados = achadosDeCredencial([
    { caminho: 'datasets/dsA.js', conteudo: `var x = 1;\nvar senha = "${segredo}";\nvar user = "ok";` },
    { caminho: 'workflow/scripts/p.servicetask1.js', conteudo: `var o = { token: "${segredo}" };` },
    { caminho: 'datasets/dsB.js', conteudo: 'var senha = "";' },
  ]);
  assert.deepEqual(achados, [{ arquivo: 'datasets/dsA.js', linha: 2, mensagem: 'senha' }, { arquivo: 'workflow/scripts/p.servicetask1.js', linha: 1, mensagem: 'token' }]);
  assert.ok(!JSON.stringify(achados).includes(segredo));
});

test('conferirPasta: pasta nova ou vazia e fora do git; recusa não vazia, arquivo e repositório, e --allow-git libera', () => {
  const base = mkdtempSync(join(tmpdir(), 'pullall-'));
  try {
    assert.doesNotThrow(() => conferirPasta(join(base, 'nova', 'funda'), false));
    mkdirSync(join(base, 'vazia'));
    assert.doesNotThrow(() => conferirPasta(join(base, 'vazia'), false));
    mkdirSync(join(base, 'cheia')); writeFileSync(join(base, 'cheia', 'x'), '1');
    assert.throws(() => conferirPasta(join(base, 'cheia'), false), (e) => e instanceof ErroFluigctl && e.codigo === 2 && /não está vazia/.test(e.message));
    assert.throws(() => conferirPasta(join(base, 'cheia', 'x'), false), /não é uma pasta/);
    execFileSync('git', ['init', '-q', join(base, 'repo')]);
    assert.throws(() => conferirPasta(join(base, 'repo', 'backups', '2026'), false), (e) => e instanceof ErroFluigctl && e.codigo === 2 && /dentro do repositório git/.test(e.message), 'também quando a pasta ainda não existe');
    assert.doesNotThrow(() => conferirPasta(join(base, 'repo', 'backups', '2026'), true));
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('comando pull all: grava com permissão 600/700, --dry-run só lista, e recusa o que está errado', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'pullall-cli-'));
  const anterior = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['PA_PW'] };
  const log = console.log, err = console.error;
  const saidas: string[] = [];
  const rodar = async (args: string[], leitor: LeitorDeBackup): Promise<string> => {
    saidas.length = 0; console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); }; console.error = () => {};
    try { await comandoPullAll(args, leitor); } finally { console.log = log; console.error = err; }
    return saidas.join('\n');
  };
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { host: 'x.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'PA_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['PA_PW'] = 'fake';
    const pedidos: Array<{ tipos: string[]; soListar: boolean | undefined }> = [];
    const leitor: LeitorDeBackup = async (_s, _p, tipos, _pr, opcoes) => { pedidos.push({ tipos: [...tipos], soListar: opcoes?.soListar }); return { ...lido, datasets: new Map([...lido.datasets!, ['dsComSenha', { codigo: 'var senha = "SEGREDO123";' }]]) }; };
    const destino = join(casa, 'bk');

    const seco = await rodar(['--server', 'hml', '--into', destino, '--dry-run'], leitor);
    assert.match(seco, /^\[dry-run\] http:\/\/x\.invalid:8080 → .*: baixaria 4 dataset\(s\), 1 evento\(s\) global\(is\), 1 mecanismo\(s\) e os scripts de 3 processo\(s\)\. Nada foi gravado\.$/);
    assert.deepEqual(pedidos[0], { tipos: ['datasets', 'eventos', 'mecanismos', 'processos'], soListar: true });
    assert.equal(existsSync(destino), false, 'o dry-run não grava nada');

    const feito = await rodar(['--server', 'hml', '--into', destino], leitor);
    assert.equal(pedidos[1]!.soListar, false);
    assert.match(feito, /backup de http:\/\/x\.invalid:8080 em .*: 3 dataset\(s\), 1 evento\(s\) global\(is\), 1 mecanismo\(s\), 2 processo\(s\) com 2 script\(s\)/);
    assert.match(feito, /não deu para ler 2 item\(ns\).*datasets:dsQuebrado, processos:quebrado/);
    assert.match(feito, /aviso: 1 possível\(is\) credencial\(is\) escrita\(s\) no código.*datasets\/dsComSenha\.js:1 \(senha\)/);
    assert.ok(!feito.includes('SEGREDO123'), 'a saída nunca mostra o valor da senha');
    assert.equal(readFileSync(join(destino, 'datasets', 'dsB.js'), 'utf8'), 'var b;');
    assert.equal(statSync(destino).mode & 0o777, 0o700);
    assert.equal(statSync(join(destino, 'datasets')).mode & 0o777, 0o700);
    assert.equal(statSync(join(destino, 'datasets', 'dsComSenha.js')).mode & 0o777, 0o600);
    assert.equal(statSync(join(destino, 'manifesto.json')).mode & 0o777, 0o600);

    await assert.rejects(rodar(['--server', 'hml', '--into', destino], leitor), /não está vazia/);
    await assert.rejects(rodar(['--server', 'hml'], leitor), /uso: fluigctl pull all/);
    await assert.rejects(rodar(['--into', destino], leitor), /uso: fluigctl pull all/);
    await assert.rejects(rodar(['--server', 'hml', '--into', join(casa, 'o'), '--only', 'forms'], leitor), /tipo desconhecido em --only: "forms"/);
    await assert.rejects(rodar(['--server', 'nao-cadastrado', '--into', join(casa, 'o')], leitor), /não está cadastrado/);
    pedidos.length = 0;
    await rodar(['--server', 'hml', '--into', join(casa, 'so-ds'), '--only', 'datasets,eventos'], leitor);
    assert.deepEqual(pedidos[0]!.tipos, ['datasets', 'eventos']);
  } finally {
    for (const [k, v] of [['XDG_CONFIG_HOME', anterior.xdg], ['PA_PW', anterior.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    console.log = log; console.error = err;
    rmSync(casa, { recursive: true, force: true });
  }
});
