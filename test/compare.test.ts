import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { comandoCompare, type Leitor, type Lados } from '../src/commands/compare.js';
import { codigoDoProcesso, compararLados, trechosDeDiferenca, type Lado } from '../src/compare/compare.js';
import { ErroFluigctl } from '../src/errors.js';
import { lineDiff } from '../src/web/diff.js';

const lado = (o: Record<string, string | undefined | { codigo: string; descricao: string }>): Lado =>
  new Map(Object.entries(o).map(([k, v]) => [k, typeof v === 'object' ? v : { codigo: v }]));

test('compararLados: iguais, diferentes, só descrição, só na origem, só no destino e ilegíveis, em ordem', () => {
  const r = compararLados(
    lado({ b: 'x', a: 'um', c: 'tres', d: { codigo: 'k', descricao: 'velha' }, soOrigem2: 'z', soOrigem1: 'z', lido: 'x', naoLido: undefined }),
    lado({ b: 'x', a: 'dois', c: 'tres', d: { codigo: 'k', descricao: 'nova' }, soDestino: 'z', lido: undefined, naoLido: 'x' }),
  );
  assert.deepEqual(r, { iguais: ['b', 'c'], diferentes: ['a'], soDescricao: ['d'], soNaOrigem: ['soOrigem1', 'soOrigem2'], soNoDestino: ['soDestino'], ilegiveis: ['lido', 'naoLido'] });
});

test('compararLados: fim de linha, espaço no fim e o latin1 do Studio não contam como diferença', () => {
  const r = compararLados(lado({ a: 'x\r\ny  \n', b: 'a — b', c: 'z' }), lado({ a: 'x\ny', b: 'a ? b', c: 'z ' }));
  assert.deepEqual(r.iguais, ['a', 'b', 'c']);
  assert.deepEqual(compararLados(lado({ a: 'x\ny' }), lado({ a: 'x\n y' })).diferentes, ['a'], 'espaço no começo da linha conta');
});

test('codigoDoProcesso: os scripts em ordem de evento, com um cabeçalho por evento', () => {
  assert.equal(codigoDoProcesso([{ eventId: 'beforeTaskSave', codigo: 'b();\n' }, { eventId: 'afterProcessCreate', codigo: 'a();' }]), '// ==== evento afterProcessCreate\na();\n\n// ==== evento beforeTaskSave\nb();\n');
  assert.equal(codigoDoProcesso([]), '');
});

test('trechosDeDiferenca: três linhas de contexto, regiões separadas, e nada quando é igual', () => {
  const velho = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'].join('\n'), novo = velho.replace('\n2\n', '\ndois\n').replace('\n11\n', '\nonze\n');
  const trechos = trechosDeDiferenca(lineDiff(velho, novo).rows);
  assert.equal(trechos.length, 2);
  assert.deepEqual(trechos[0]!.map((l) => `${l.marca}${l.texto}`), [' 1', '-2', '+dois', ' 3', ' 4', ' 5']);
  assert.deepEqual(trechos[1]!.map((l) => `${l.marca}${l.texto}`), [' 8', ' 9', ' 10', '-11', '+onze', ' 12']);
  assert.deepEqual(trechosDeDiferenca(lineDiff(velho, velho).rows), []);
});

test('comando compare: tabela, --json, --show e as recusas', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'compare-cli-'));
  const anterior = { xdg: process.env['XDG_CONFIG_HOME'], a: process.env['CMP_A'], b: process.env['CMP_B'] };
  const log = console.log, err = console.error;
  const saidas: string[] = [];
  const rodar = async (args: string[], leitor: Leitor): Promise<string> => {
    saidas.length = 0;
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    console.error = () => {};
    try { await comandoCompare(args, leitor); } finally { console.log = log; console.error = err; }
    return saidas.join('\n');
  };
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    const srv = (host: string, env: string, prod = false) => ({ host, port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: env, ...(prod ? { prod: true } : {}) });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: srv('hml.invalid', 'CMP_A'), prod: srv('prod.invalid', 'CMP_B', true) } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['CMP_A'] = 'fake'; process.env['CMP_B'] = 'fake';
    const pedidos: string[] = [];
    const leitorFalso: Leitor = async (server, _s, tipos) => {
      pedidos.push(`${server.host}:${tipos.join('+')}`);
      const hml = server.host === 'hml.invalid';
      const l: Lados = {};
      if (tipos.includes('datasets')) l.datasets = lado(hml ? { dsA: 'a\nb\nc', dsB: 'x', dsSoHml: 'y', dsIlegivel: undefined } : { dsA: 'a\nB\nc', dsB: 'x', dsSoProd: 'z', dsIlegivel: 'k' });
      if (tipos.includes('eventos')) l.eventos = lado(hml ? { afterProcessCreate: 'f();' } : { afterProcessCreate: 'f();' });
      if (tipos.includes('mecanismos')) l.mecanismos = lado(hml ? { dsA: 'm();' } : { dsA: 'm2();' });
      return l;
    };

    const texto = await rodar(['--from', 'hml', '--to', 'prod'], leitorFalso);
    assert.deepEqual(pedidos, ['hml.invalid:datasets+eventos+mecanismos', 'prod.invalid:datasets+eventos+mecanismos'], 'o padrão são datasets, eventos e mecanismos');
    assert.match(texto, /^origem hml \(http:\/\/hml\.invalid:8080\) → destino prod \(http:\/\/prod\.invalid:8080\)\n/);
    assert.match(texto, /\ndatasets +1 iguais · 1 diferente · 1 só na origem · 1 só no destino · 1 ilegível\n/);
    assert.match(texto, /\n {2}diferente +dsA\n {2}só na origem +dsSoHml\n {2}só no destino +dsSoProd\n {2}ilegível +dsIlegivel\n/);
    assert.match(texto, /\neventos +1 iguais\n/);
    assert.match(texto, /\nmecanismos +0 iguais · 1 diferente\n {2}diferente +dsA$/);

    const json = JSON.parse(await rodar(['--from', 'hml', '--to', 'prod', '--only', 'datasets', '--json'], leitorFalso)) as Record<string, unknown>;
    assert.deepEqual(Object.keys(json), ['origem', 'destino', 'datasets']);
    assert.deepEqual((json['datasets'] as { diferentes: string[] }).diferentes, ['dsA']);

    pedidos.length = 0;
    await rodar(['--from', 'hml', '--to', 'prod', '--only', 'processos'], async (_s, _p, tipos) => { pedidos.push(tipos.join('+')); return { processos: lado({}) }; });
    assert.deepEqual(pedidos, ['processos', 'processos']);

    const diff = await rodar(['--from', 'hml', '--to', 'prod', '--show', 'datasets:dsA'], leitorFalso);
    assert.equal(diff, '--- hml datasets:dsA\n+++ prod datasets:dsA\n a\n-b\n+B\n c');
    await assert.rejects(rodar(['--from', 'hml', '--to', 'prod', '--show', 'dsA'], leitorFalso), /existe em mais de um tipo \(datasets, mecanismos\): use tipo:nome/);
    await assert.rejects(rodar(['--from', 'hml', '--to', 'prod', '--show', 'dsSoHml'], leitorFalso), /existe só em hml/);
    await assert.rejects(rodar(['--from', 'hml', '--to', 'prod', '--show', 'dsIlegivel'], leitorFalso), /não pôde ser lido/);
    await assert.rejects(rodar(['--from', 'hml', '--to', 'prod', '--show', 'naoHa'], leitorFalso), (e) => e instanceof ErroFluigctl && e.codigo === 6);

    for (const [args, padrao] of [[['--to', 'prod'], /informe --from/], [['--from', 'hml', '--to', 'hml'], /o mesmo servidor/], [['--from', 'hml', '--to', 'prod', '--only', 'forms'], /tipo desconhecido em --only: "forms"/], [['--from', 'hml', '--to', 'nao-cadastrado'], /não está cadastrado/]] as const) {
      await assert.rejects(rodar([...args], leitorFalso), padrao);
    }
    await assert.rejects(rodar(['--from', 'hml', '--to', 'prod'], async (server) => { if (server.host === 'prod.invalid') throw new Error('fetch failed', { cause: new Error('connect ECONNREFUSED') }); return {}; }),
      (e) => e instanceof ErroFluigctl && e.codigo === 7 && /não consegui ler o servidor de destino http:\/\/prod\.invalid:8080: fetch failed \(connect ECONNREFUSED\)/.test(e.message));
  } finally {
    for (const [k, v] of [['XDG_CONFIG_HOME', anterior.xdg], ['CMP_A', anterior.a], ['CMP_B', anterior.b]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    console.log = log; console.error = err;
    rmSync(casa, { recursive: true, force: true });
  }
});
