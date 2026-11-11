import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoStatus, levantarStatus, type Sondas } from '../src/commands/status.js';
import { ErroFluigctl } from '../src/errors.js';

const srv = (host: string, env: string, prod = false) => ({ host, port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: env, ...(prod ? { prod: true } : {}) });
const rmSrv = (url: string, env: string, prod = false) => ({ url, username: 'u', passwordEnv: env, ...(prod ? { prod: true } : {}) });

async function ambiente(fn: (ctx: { chamadas: string[]; sondas: Sondas }) => Promise<void>) {
  const casa = mkdtempSync(join(tmpdir(), 'status-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], a: process.env['ST_A'], b: process.env['ST_B'], c: process.env['ST_C'], d: process.env['ST_D'] };
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: srv('hml.invalid', 'ST_A'), prod: srv('prod.invalid', 'ST_B', true), semsenha: srv('s.invalid', 'ST_SEM'), caido: srv('caido.invalid', 'ST_A') } }));
    writeFileSync(join(casa, 'fluigctl', 'rm.json'), JSON.stringify({ version: 1, rms: { 'rm-hml': rmSrv('http://rm.invalid:8051/wsDataServer', 'ST_C'), 'rm-prod': rmSrv('http://rmp.invalid:8051/wsDataServer', 'ST_D', true) } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['ST_A'] = 'x'; process.env['ST_B'] = 'x'; process.env['ST_C'] = 'x'; process.env['ST_D'] = 'x'; delete process.env['ST_SEM'];
    const chamadas: string[] = [];
    const sondas: Sondas = {
      async fluig(server, _s, opcoes) {
        chamadas.push(`fluig ${server.host} datasets=${opcoes.datasets}`);
        if (server.host === 'caido.invalid') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
        return { ok: true, divergencias: server.host === 'hml.invalid' ? ['companyId cadastrado é 1, mas o servidor diz 2'] : [], ...(opcoes.datasets ? { sql: { estado: 'atual' as const, instalada: '2', esperada: '2' }, log: { estado: 'ausente' as const, esperada: '1' } } : {}) };
      },
      async rm(rm) { chamadas.push(`rm ${rm.url}`); return { consultas: 75 }; },
    };
    await fn({ chamadas, sondas });
  } finally {
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['ST_A', antes.a], ['ST_B', antes.b], ['ST_C', antes.c], ['ST_D', antes.d]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
}

test('status: produção fica de fora por padrão; sem senha não tenta o servidor; falha vira mensagem, não exceção', async () => {
  await ambiente(async ({ chamadas, sondas }) => {
    const r = await levantarStatus({}, sondas);
    assert.deepEqual(r.fluig.map((e) => [e.nome, e.ok, e.senha, e.erro]), [['caido', false, true, 'não respondeu a tempo'], ['hml', true, true, undefined], ['semsenha', false, false, 'sem senha (ST_SEM)']]);
    assert.deepEqual(r.rm.map((e) => [e.nome, e.ok, e.consultas]), [['rm-hml', true, 75]]);
    assert.deepEqual(r.ignorados, ['prod', 'rm-prod']);
    assert.deepEqual([...chamadas].sort(), ['fluig caido.invalid datasets=true', 'fluig hml.invalid datasets=true', 'rm http://rm.invalid:8051/wsDataServer']);
    assert.ok(r.fluig.every((e) => !e.senha || typeof e.ms === 'number'));
    assert.equal(r.fluig[1]!.sql?.estado, 'atual');
    assert.deepEqual(r.fluig[1]!.divergencias, ['companyId cadastrado é 1, mas o servidor diz 2']);
  });
});

test('status: --producao inclui os de produção; --server nomeia o que entra, inclusive produção; nome desconhecido é recusado; --sem-datasets não olha os datasets', async () => {
  await ambiente(async ({ chamadas, sondas }) => {
    assert.deepEqual((await levantarStatus({ producao: true }, sondas)).fluig.map((e) => e.nome), ['caido', 'hml', 'prod', 'semsenha']);
    chamadas.length = 0;
    const so = await levantarStatus({ nomes: ['prod', 'rm-prod'], datasets: false }, sondas);
    assert.deepEqual(so.fluig.map((e) => [e.nome, e.prod]), [['prod', true]]);
    assert.deepEqual(so.rm.map((e) => [e.nome, e.prod]), [['rm-prod', true]]);
    assert.deepEqual([...chamadas].sort(), ['fluig prod.invalid datasets=false', 'rm http://rmp.invalid:8051/wsDataServer']);
    assert.equal(so.fluig[0]!.sql, undefined);
    await assert.rejects(levantarStatus({ nomes: ['nao-existe'] }, sondas), (e) => e instanceof ErroFluigctl && e.codigo === 3 && /não está cadastrado/.test(e.message));
  });
});

test('status: o texto mostra ok/FALHA, os datasets e a divergência; --json devolve a estrutura; --timeout é validado', async () => {
  await ambiente(async ({ sondas }) => {
    const log = console.log;
    const linhas: string[] = [];
    console.log = (...p: unknown[]) => { linhas.push(p.join(' ')); };
    try {
      await comandoStatus([], sondas);
      const texto = linhas.join('\n');
      assert.match(texto, /^Fluig\n/);
      assert.match(texto, /\n {2}hml +ok +\d+ ms {2}sql v2 \(atual\) · log não instalado · DIVERGE: companyId cadastrado é 1/);
      assert.match(texto, /\n {2}caido +FALHA +\d+ ms {2}não respondeu a tempo/);
      assert.match(texto, /\n {2}semsenha +FALHA +sem senha \(ST_SEM\)/);
      assert.match(texto, /\nRM\n {2}rm-hml +ok +\d+ ms {2}75 consulta\(s\) 00\.\* na coligada 0/);
      assert.match(texto, /de fora \(produção; use --server <nome> ou --producao\): prod, rm-prod/);
      linhas.length = 0;
      await comandoStatus(['--server', 'hml', '--json'], sondas);
      const json = JSON.parse(linhas.join('\n')) as { fluig: Array<{ nome: string }>; ignorados: string[] };
      assert.deepEqual(json.fluig.map((e) => e.nome), ['hml']);
      assert.ok(json.ignorados.includes('caido'));
      linhas.length = 0;
      await comandoStatus(['--server', 'hml'], sondas);
      assert.match(linhas.join('\n'), /não pedidos: caido, prod, semsenha, rm-hml, rm-prod/);
    } finally { console.log = log; }
    for (const ruim of ['0', '121', 'abc']) await assert.rejects(comandoStatus(['--timeout', ruim], sondas), /--timeout vai de 1 a 120/);
  });
});
