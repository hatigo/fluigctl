import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoAbertas, inventarioDeAbertas, type FontesAbertas } from '../src/commands/process-abertas.js';
import { ErroFluigctl } from '../src/errors.js';

const linha = (processId: string, version: number, n: number, extra: Record<string, unknown> = {}) => ({ processId, version, 'workflowProcessPK.processInstanceId': n, status: 0, endDateProcess: '', ...extra });
const fontes = (linhas: Array<Record<string, unknown>>, emUso: Record<string, number | undefined>): FontesAbertas & { pedidos: Array<string | undefined> } => {
  const pedidos: Array<string | undefined> = [];
  return { pedidos, abertas: async (id) => { pedidos.push(id); return linhas; }, versaoEmUso: async (id) => emUso[id] };
};

test('inventário: conta as abertas por versão, marca a que roda e as anteriores, e ordena da mais nova para a mais antiga', async () => {
  const f = fontes([linha('p', 3, 10), linha('p', 1, 11), linha('p', 1, 5), linha('p', 2, 12), linha('p', 3, 13), linha('q', 7, 20)], { p: 3, q: 7 });
  const r = await inventarioDeAbertas(f);
  assert.deepEqual(r.map((p) => [p.processId, p.total, p.versaoEmUso, p.desatualizadas]), [['p', 5, 3, 3], ['q', 1, 7, 0]]);
  assert.deepEqual(r[0]!.versoes.map((v) => [v.versao, v.abertas, v.emUso, v.desatualizada]), [[3, 2, true, false], [2, 1, false, true], [1, 2, false, true]]);
  assert.deepEqual(r[0]!.versoes[2]!.solicitacoes, [5, 11], 'os números, em ordem');
});

test('inventário: só conta a aberta de verdade; versão em uso desconhecida não marca ninguém como anterior; um processo pedido filtra', async () => {
  const f = fontes([linha('p', 2, 1), linha('p', 2, 2, { status: 1, endDateProcess: '1780000000000' }), linha('p', 2, 3, { status: 0, endDateProcess: '1780000000001' }), linha('p', 2, 4, { status: '0' }), linha('outro', 1, 9), { processId: 'p', version: 'x', 'workflowProcessPK.processInstanceId': 8, status: 0 }], { p: undefined });
  const r = await inventarioDeAbertas(f, 'p');
  assert.deepEqual(f.pedidos, ['p']);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0]!.versoes.map((v) => [v.versao, v.abertas, v.desatualizada, v.emUso]), [[2, 2, false, false]], 'status 1, com data de fim, outro processo e versão inválida ficam fora');
  assert.equal(r[0]!.versaoEmUso, undefined);
  assert.equal(r[0]!.desatualizadas, 0);
});

test('comando: texto com o caminho para converter, --lista, --json e recusa de uso', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'abertas-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['AB_PW'] };
  const log = console.log;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { host: 'x.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'AB_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['AB_PW'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    const f = fontes([linha('p', 2, 7), linha('p', 1, 3), linha('p', 1, 4)], { p: 2 });
    await comandoAbertas(['--server', 'hml', '--lista'], () => f);
    const texto = saidas.join('\n');
    assert.match(texto, /^p {2}3 aberta\(s\) · versão em uso: v2 · 2 em versão anterior\n {2}v2 +1 aberta\(s\) {2}\(em uso\)\n {8}7\n {2}v1 +2 aberta\(s\) {2}\(versão anterior: candidata a converter\)\n {8}3, 4\n/);
    assert.match(texto, /2 solicitação\(ões\) aberta\(s\) em versão anterior\. Para ver o plano de conversão: fluigctl process convert-requests <processId> --from <versão> --to <versão em uso> --server hml/);
    saidas.length = 0;
    await comandoAbertas(['--server', 'hml', '--json'], () => f);
    assert.equal((JSON.parse(saidas.join('\n')) as { processos: Array<{ total: number }> }).processos[0]!.total, 3);
    saidas.length = 0;
    await comandoAbertas(['q', '--server', 'hml'], () => fontes([], {}));
    assert.match(saidas.join('\n'), /^nenhuma solicitação aberta de q em http:\/\/x\.invalid:8080$/);
    await assert.rejects(comandoAbertas([], () => f), (e) => e instanceof ErroFluigctl && e.codigo === 2);
    await assert.rejects(comandoAbertas(['a', 'b', '--server', 'hml'], () => f), (e) => e instanceof ErroFluigctl && e.codigo === 2);
  } finally {
    console.log = log;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['AB_PW', antes.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
});
