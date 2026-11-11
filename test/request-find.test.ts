import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ErroFluigctl } from '../src/errors.js';
import { comandoFind, formatarBusca, lerFiltros, lerMomento, montarBusca, restricoesDaBusca } from '../src/commands/request-find.js';

const AGORA = new Date(2026, 10, 11, 12, 0, 0).getTime();
const D = 86_400_000;
const linha = (id: number, processId: string, status: number, quem: string, abertaHa: number, fimHa?: number) => ({
  'workflowProcessPK.processInstanceId': id, processId, version: 3, status, requesterId: quem, startDateProcess: AGORA - abertaHa, endDateProcess: fimHa === undefined ? null : AGORA - fimHa,
});

test('lerMomento: prazo contado para trás, data AAAA-MM-DD, e o resto recusado', () => {
  assert.equal(lerMomento('7d', AGORA, '--desde'), AGORA - 7 * D);
  assert.equal(lerMomento('2026-11-01', AGORA, '--desde'), new Date(2026, 10, 1).getTime());
  for (const ruim of ['ontem', '2026-13-45x', '7', '']) assert.throws(() => lerMomento(ruim, AGORA, '--desde'), (e) => e instanceof ErroFluigctl && e.codigo === 2 && /--desde é um prazo/.test(e.message), ruim);
});

test('restrições: só o que vai ao servidor (situação, processo, solicitante, versão); o período não', () => {
  const f = lerFiltros({ status: 'aberta', process: 'p', solicitante: 'ana', versao: '4', desde: '7d' }, AGORA);
  assert.deepEqual(restricoesDaBusca(f).map((r) => [r.campo, r.inicial]), [['status', '0'], ['processId', 'p'], ['requesterId', 'ana'], ['version', '4']]);
  assert.deepEqual(restricoesDaBusca(lerFiltros({}, AGORA)), [], 'sem filtro, sem restrição');
  for (const [v, p] of [[{ status: 'x' }, /--status é/], [{ versao: '0' }, /--versao é/], [{ desde: '2026-11-10', ate: '2026-11-01' }, /--desde é depois de --ate/]] as const) assert.throws(() => lerFiltros(v, AGORA), p);
});

test('busca: o período filtra depois de ler, ordena da mais nova e corta no limite', () => {
  const linhas = [linha(1, 'p', 2, 'ana', 30 * D, 29 * D), linha(2, 'p', 0, 'bia', 5 * D), linha(3, 'q', 1, 'ana', 2 * D, D), linha(4, 'p', 0, 'ana', 3 * D)];
  const todas = montarBusca(linhas, 10);
  assert.deepEqual(todas.achadas.map((a) => a.id), [3, 4, 2, 1]);
  assert.deepEqual(todas.achadas.map((a) => a.situacao), ['cancelada', 'aberta', 'aberta', 'finalizada']);
  assert.equal(todas.achadas[0]!.fimMs, AGORA - D);
  assert.equal(todas.achadas[1]!.fimMs, undefined, 'sem fim, não inventa');
  const periodo = montarBusca(linhas, 10, { desdeMs: AGORA - 4 * D });
  assert.deepEqual(periodo.achadas.map((a) => a.id), [3, 4]);
  const cortado = montarBusca(linhas, 2);
  assert.deepEqual([cortado.achadas.length, cortado.total], [2, 4]);
});

test('formatar: cabeçalho com o corte, uma linha por solicitação e a dica do diagnose; vazio é dito', () => {
  const b = montarBusca([linha(7, 'p', 0, 'ana', 2 * D), linha(8, 'p', 2, 'bia', 9 * D, 8 * D)], 1);
  const texto = formatarBusca(b, AGORA, 'hml');
  assert.match(texto, /^2 solicitação\(ões\) encontrada\(s\), mostrando as 1 mais novas\n\n\s+7  p v3  aberta\s+ana\s+.*aberta há 2 d 0 h/);
  assert.match(texto, /fluigctl request diagnose <número> --server hml$/);
  assert.equal(formatarBusca({ achadas: [], total: 0 }, AGORA, 'hml'), 'Nenhuma solicitação encontrada.');
  assert.ok(!formatarBusca(montarBusca([linha(9, 'p\u001b[31m', 0, 'x\u001b[0m', D)], 5), AGORA, 'hml').includes('\u001b'), 'sem caractere de controle vindo do servidor');
});

test('comando: texto, --json, filtros indo ao servidor e as recusas', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'find-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['FL_PW'] };
  const log = console.log;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { host: 'x.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'FL_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['FL_PW'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    const pedidos: unknown[] = [];
    const deps = { linhas: async (_s: unknown, _p: string, f: unknown) => { pedidos.push(f); return [linha(1, 'p', 0, 'ana', D), linha(2, 'p', 0, 'bia', 20 * D)]; }, agora: () => AGORA };
    await comandoFind(['--server', 'hml', '--process', 'p', '--status', 'aberta', '--desde', '10d'], deps);
    assert.deepEqual((pedidos[0] as { situacao: string; processId: string }).processId, 'p');
    assert.match(saidas.join('\n'), /^1 solicitação\(ões\) encontrada\(s\)\n\n\s+1  p v3  aberta\s+ana/);
    saidas.length = 0;
    await comandoFind(['--server', 'hml', '--json', '--limite', '1'], deps);
    const json = JSON.parse(saidas.join('\n')) as { servidor: string; total: number; achadas: Array<{ id: number }> };
    assert.deepEqual([json.servidor, json.total, json.achadas.map((a) => a.id)], ['hml', 2, [1]]);
    for (const [args, padrao] of [[[], /uso: fluigctl request find/], [['--server', 'hml', 'extra'], /uso:/], [['--server', 'hml', '--limite', '0'], /--limite vai de 1 a 5000/], [['--server', 'hml', '--status', 'x'], /--status é/]] as const) {
      await assert.rejects(comandoFind([...args], deps), padrao);
    }
  } finally {
    console.log = log;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['FL_PW', antes.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
});
