import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { acompanharLog, comandoLogs, minutosDe } from '../src/commands/logs.js';
import { ErroFluigctl } from '../src/errors.js';
import { abrirLeitorDeLog, ErroLogFluig, versaoDoScriptLog, type ParametrosDeLog, type ResultadoLog } from '../src/fluig/logs.js';

const servidor = { host: 'x.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'X' };
const resposta = (linhas: Array<Record<string, string>>, colunas = ['TIPO', 'POSICAO', 'TAMANHO', 'ROTACIONADO', 'PULADO', 'ARQUIVO', 'TEXTO']) => ({ colunas, linhas });
const meta = (posicao: number, extra: Record<string, string> = {}) => ({ TIPO: 'META', POSICAO: String(posicao), TAMANHO: '1000', ROTACIONADO: '0', PULADO: '0', ARQUIVO: 'C:\\fluig\\server.log', TEXTO: '', ...extra });
const log = (texto: string) => ({ TIPO: 'LOG', POSICAO: '', TAMANHO: '', ROTACIONADO: '', PULADO: '', ARQUIVO: '', TEXTO: texto });

test('minutosDe: s, m, h, d; segundo sobe para o minuto inteiro; o resto é recusado', () => {
  assert.deepEqual(['90s', '10m', '2h', '1d', '1s'].map(minutosDe), [2, 10, 120, 1440, 1]);
  for (const ruim of ['10', 'm', '0m', '-5m', '1.5h', '10min', '']) assert.throws(() => minutosDe(ruim), (e) => e instanceof ErroFluigctl && e.codigo === 2, ruim);
});

test('leitor: confere a versão uma vez, manda só os filtros pedidos e entende a resposta', async () => {
  const pedidos: Array<Array<[string, string]>> = [];
  const leitor = abrirLeitorDeLog({
    server: servidor, nome: 'hml', senha: 's',
    consultar: async (r) => {
      pedidos.push(r.map((x) => [x.campo, x.inicial]));
      return r[0]?.campo === 'OPERACAO' ? resposta([{ VERSAO: versaoDoScriptLog() }], ['VERSAO']) : resposta([meta(500, { ROTACIONADO: '1', PULADO: '12' }), log('a'), log('b\nc')]);
    },
  });
  const p: ParametrosDeLog = { linhas: 10, grep: 'erro', nivel: 'warn', desdeMin: 5, aPartirDe: 7 };
  const r = await leitor.ler(p);
  assert.deepEqual(r, { entradas: ['a', 'b\nc'], posicao: 500, tamanho: 1000, rotacionado: true, pulado: 12, arquivo: 'C:\\fluig\\server.log' });
  await leitor.ler({});
  assert.deepEqual(pedidos, [[['OPERACAO', 'VERSAO']], [['LINHAS', '10'], ['GREP', 'erro'], ['NIVEL', 'WARN'], ['DESDE_MIN', '5'], ['A_PARTIR_DE', '7']], []],
    'a versão é conferida uma vez; sem filtro, nenhuma restrição');
});

test('leitor: dataset ausente, desatualizado, erro do servidor, resposta sem posição e filtros inválidos', async () => {
  const com = (consultar: Parameters<typeof abrirLeitorDeLog>[0]['consultar']) => abrirLeitorDeLog({ server: servidor, nome: 'hml', senha: 's', ...(consultar ? { consultar } : {}) });
  await assert.rejects(com(async () => undefined).ler({}), (e) => e instanceof ErroLogFluig && e.codigo === 3 && /não está instalado.*fluigctl logs install --server hml/.test(e.message));
  await assert.rejects(com(async () => resposta([{ VERSAO: '0' }], ['VERSAO'])).ler({}), (e) => e instanceof ErroLogFluig && e.codigo === 3 && new RegExp(`versão 0; o fluigctl usa a ${versaoDoScriptLog()}`).test(e.message));
  const naVersao = (resto: () => unknown) => async (r: Array<{ campo: string }>) => (r[0]?.campo === 'OPERACAO' ? resposta([{ VERSAO: versaoDoScriptLog() }], ['VERSAO']) : (resto() as ReturnType<typeof resposta>));
  await assert.rejects(com(naVersao(() => resposta([{ STATUS: 'ERROR', MESSAGE: 'Nao achei o server.log' }], ['STATUS', 'MESSAGE']))).ler({}), (e) => e instanceof ErroLogFluig && e.codigo === 7 && /recusou a leitura do log: Nao achei/.test(e.message));
  await assert.rejects(com(naVersao(() => resposta([log('x')]))).ler({}), /sem a posição do arquivo/);
  for (const [p, motivo] of [[{ linhas: 0 }, /--lines/], [{ linhas: 5001 }, /--lines/], [{ nivel: 'BANANA' }, /--level/], [{ desdeMin: 0 }, /--since/], [{ grep: 'x'.repeat(201) }, /--grep/]] as const) {
    await assert.rejects(com(async () => resposta([meta(1)])).ler(p), (e) => e instanceof ErroFluigctl && e.codigo === 2 && motivo.test(e.message));
  }
});

test('acompanhar: a primeira leitura traz as últimas; depois só o que foi escrito, sem repetir filtros de tempo, e avisa de rotação e salto', async () => {
  const chamadas: ParametrosDeLog[] = [];
  const respostas: ResultadoLog[] = [
    { entradas: ['antiga'], posicao: 100, tamanho: 100, rotacionado: false, pulado: 0, arquivo: 'f' },
    { entradas: ['nova1'], posicao: 150, tamanho: 150, rotacionado: false, pulado: 0, arquivo: 'f' },
    { entradas: [], posicao: 150, tamanho: 150, rotacionado: false, pulado: 0, arquivo: 'f' },
    { entradas: ['depois da rotação'], posicao: 20, tamanho: 20, rotacionado: true, pulado: 0, arquivo: 'f' },
    { entradas: ['depois do salto'], posicao: 9000, tamanho: 9000, rotacionado: false, pulado: 4096, arquivo: 'f' },
  ];
  const parar = new AbortController();
  let indice = 0;
  const saidas: string[] = [], avisos: string[] = [];
  await acompanharLog(
    { ler: async (p) => { chamadas.push(p); return respostas[indice++]!; } },
    { grep: 'x', nivel: 'WARN', linhas: 3, desdeMin: 10 },
    { entradas: (l) => saidas.push(...l), aviso: (t) => avisos.push(t) },
    parar.signal,
    async () => { if (indice >= respostas.length) parar.abort(); },
  );
  assert.deepEqual(saidas, ['antiga', 'nova1', 'depois da rotação', 'depois do salto']);
  assert.deepEqual(chamadas[0], { grep: 'x', nivel: 'WARN', linhas: 3, desdeMin: 10 });
  assert.deepEqual(chamadas[1], { grep: 'x', nivel: 'WARN', linhas: 5000, aPartirDe: 100 }, 'sem desdeMin e com o teto de entradas');
  assert.deepEqual(chamadas.map((c) => c.aPartirDe), [undefined, 100, 150, 150, 20]);
  assert.match(avisos.join('|'), /server\.log foi trocado.*\|4096 bytes foram pulados/);
});

test('comando logs: imprime as entradas, --json uma por linha, e recusa o que falta ou está errado', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'logs-cli-'));
  const anterior = { xdg: process.env['XDG_CONFIG_HOME'], x: process.env['LOGS_PW'] };
  const escrever = process.stdout.write.bind(process.stdout), err = console.error;
  const saidas: string[] = [];
  const rodar = async (args: string[], leitor?: Parameters<typeof comandoLogs>[1]): Promise<string> => {
    saidas.length = 0;
    process.stdout.write = ((t: string) => { saidas.push(String(t)); return true; }) as typeof process.stdout.write;
    console.error = () => {};
    try { await comandoLogs(args, leitor); } finally { process.stdout.write = escrever; console.error = err; }
    return saidas.join('');
  };
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { ...servidor, passwordEnv: 'LOGS_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['LOGS_PW'] = 'fake';
    const pedidos: ParametrosDeLog[] = [];
    const leitor = { leitor: { ler: async (p: ParametrosDeLog): Promise<ResultadoLog> => { pedidos.push(p); return { entradas: ['2026-11-11 10:00:00,000 ERROR [a] (t) boom\n\tat x', 'segunda'], posicao: 1, tamanho: 1, rotacionado: false, pulado: 0, arquivo: 'f' }; } } };
    assert.equal(await rodar(['--server', 'hml', '--lines', '5', '--grep', 'boom', '--level', 'error', '--since', '2h'], leitor), '2026-11-11 10:00:00,000 ERROR [a] (t) boom\n\tat x\nsegunda\n');
    assert.deepEqual(pedidos[0], { linhas: 5, grep: 'boom', nivel: 'error', desdeMin: 120 });
    assert.deepEqual((await rodar(['--server', 'hml', '--json'], leitor)).trim().split('\n').map((l) => JSON.parse(l) as string), ['2026-11-11 10:00:00,000 ERROR [a] (t) boom\n\tat x', 'segunda']);
    await assert.rejects(rodar([], leitor), /informe --server/);
    await assert.rejects(rodar(['--server', 'nao-cadastrado'], leitor), /não está cadastrado/);
    await assert.rejects(rodar(['--server', 'hml', '--since', 'ontem'], leitor), /--since é um número/);
    const parar = new AbortController();
    parar.abort();
    assert.equal(await rodar(['--server', 'hml', '--follow'], { ...leitor, sinal: parar.signal, esperar: async () => {} }), '2026-11-11 10:00:00,000 ERROR [a] (t) boom\n\tat x\nsegunda\n', '--follow imprime a primeira leitura e para no sinal');
  } finally {
    for (const [k, v] of [['XDG_CONFIG_HOME', anterior.xdg], ['LOGS_PW', anterior.x]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    process.stdout.write = escrever; console.error = err;
    rmSync(casa, { recursive: true, force: true });
  }
});

test('comando logs: avisa, com a data da entrada mais antiga lida, quando o server.log é maior que os 4 MB que o dataset lê', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'logs-cli-'));
  const anterior = { xdg: process.env['XDG_CONFIG_HOME'], x: process.env['LOGS_PW'] };
  const escrever = process.stdout.write.bind(process.stdout), err = console.error;
  const erros: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { ...servidor, passwordEnv: 'LOGS_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['LOGS_PW'] = 'fake';
    process.stdout.write = (() => true) as typeof process.stdout.write;
    console.error = (...p: unknown[]) => { erros.push(p.join(' ')); };
    const com = (tamanho: number) => ({ leitor: { ler: async (): Promise<ResultadoLog> => ({ entradas: ['2026-11-12 09:22:42,485 INFO  [x] (t) a'], posicao: 1, tamanho, rotacionado: false, pulado: 0, arquivo: 'server.log' }) } });
    await comandoLogs(['--server', 'hml'], com(2 * 1048576));
    assert.ok(!erros.some((e) => /ATENÇÃO/.test(e)), 'arquivo pequeno: sem aviso');
    erros.length = 0;
    await comandoLogs(['--server', 'hml'], com(120 * 1048576));
    assert.match(erros.join('\n'), /ATENÇÃO: o server\.log tem 120 MB e só os últimos 4 MB foram lidos.*A entrada mais antiga lida é de 2026-11-12 09:22:42\./);
  } finally {
    process.stdout.write = escrever; console.error = err;
    for (const [k, v] of [['XDG_CONFIG_HOME', anterior.xdg], ['LOGS_PW', anterior.x]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
});
