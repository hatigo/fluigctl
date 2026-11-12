import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoSaude, formatarSaude, montarSaude } from '../src/commands/request-saude.js';
import { tabelaDaSaude } from '../src/commands/request-planilha.js';
import type { ItemDaFila } from '../src/commands/request-fila.js';
import { ErroFluigctl } from '../src/errors.js';

const D = 86_400_000;
const AGORA = Date.UTC(2026, 10, 11, 12, 0, 0);
const item = (id: number, processId: string, versao: number, marcas: ItemDaFila['marcas'], idadeMs: number, emUso?: number): ItemDaFila => ({ id, processId, versao, ...(emUso === undefined ? {} : { versaoEmUso: emUso }), desatualizada: emUso !== undefined && versao < emUso, marcas, idadeMs, estados: [], responsaveis: [] });

test('saúde: agrega por processo (abertas, problemas por marca, mais antiga, versões) e ordena pelo que mais pede o suporte', () => {
  const s = montarSaude([
    item(1, 'a', 3, ['FALHOU'], 5 * D, 4), item(2, 'a', 4, [], 0, 4), item(3, 'a', 3, ['PARADA', 'SEM-DONO'], 9 * D, 4),
    item(4, 'b', 1, [], 0, 1), item(5, 'c', 2, ['COM-PESSOA'], 4 * D, 2), item(6, 'c', 2, ['COM-PESSOA'], 3 * D, 2),
  ]);
  assert.deepEqual([s.abertas, s.problemas, s.desatualizadas, s.porMarca], [6, 4, 2, { PARADA: 1, FALHOU: 1, 'SEM-DONO': 1, 'COM-PESSOA': 2 }]);
  assert.deepEqual(s.processos.map((p) => [p.processId, p.abertas, p.problemas, p.desatualizadas]), [['a', 3, 2, 2], ['c', 2, 2, 0], ['b', 1, 0, 0]]);
  const a = s.processos[0]!;
  assert.deepEqual([a.maisAntigaMs, a.versaoEmUso, a.versoes, a.porMarca], [9 * D, 4, [{ versao: 4, abertas: 1 }, { versao: 3, abertas: 2 }], { PARADA: 1, FALHOU: 1, 'SEM-DONO': 1, 'COM-PESSOA': 0 }]);
  assert.deepEqual(montarSaude([]), { abertas: 0, problemas: 0, desatualizadas: 0, porMarca: { PARADA: 0, FALHOU: 0, 'SEM-DONO': 0, 'COM-PESSOA': 0 }, processos: [] });
});

test('formatar: totais, uma linha por processo com as versões (* a em uso, cortadas em 8), e a dica; vazio é dito', () => {
  const muitos = Array.from({ length: 10 }, (_, i) => item(100 + i, 'x', i + 1, [], 0, 10));
  const texto = formatarSaude(montarSaude([item(1, 'a', 3, ['FALHOU'], 5 * D, 4), item(2, 'a', 4, [], 0, 4), ...muitos]), 'hml');
  assert.match(texto, /^12 aberta\(s\) em 2 processo\(s\): 1 pedem o suporte \(1 FALHOU\) · 10 em versão anterior/);
  assert.match(texto, /\n {2}a {7}\s+2\s+1\s+5 d 0 h\s+1\s+v4\*×1 v3×1\n/);
  assert.match(texto, /v10\*×1 v9×1 v8×1 v7×1 v6×1 v5×1 v4×1 v3×1 … \+2 \(use --json\)/);
  assert.match(texto, /fluigctl request stuck --server hml --process <processo>$/);
  assert.match(formatarSaude(montarSaude([]), 'hml'), /\nNenhuma solicitação aberta\.$/);
  assert.ok(!formatarSaude(montarSaude([item(1, 'p\u001b[31m', 1, [], 0)]), 'hml').includes('\u001b'));
});

test('planilha: uma linha por processo com as colunas da saúde', () => {
  const t = tabelaDaSaude(montarSaude([item(1, 'a', 3, ['FALHOU'], 5 * D, 4)]).processos);
  assert.deepEqual(t.linhas[0], { 'Processo': 'a', 'Abertas': 1, 'Pedem o suporte': 1, 'PARADA': 0, 'FALHOU': 1, 'SEM-DONO': 0, 'COM-PESSOA': 0, 'Mais antiga (h)': 120, 'Versão em uso': 4, 'Em versão anterior': 1, 'Versões abertas': 'v3×1' });
});

test('comando: texto, --json, --xlsx, os prazos configurados e as recusas', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'saude-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['FL_PW'] };
  const log = console.log, err = console.error, saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { host: 'x.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'FL_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['FL_PW'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    console.error = () => undefined;
    const dados = async () => ({
      abertas: [{ 'workflowProcessPK.processInstanceId': 1, processId: 'p', version: 3, status: 0 }],
      movimentosAtivos: [{ 'processHistoryPK.processInstanceId': 1, 'processHistoryPK.movementSequence': 1, stateSequence: 12, movementDatetime: AGORA - 2 * D }],
      tarefasAbertas: [{ 'processTaskPK.processInstanceId': 1, 'processTaskPK.movementSequence': 1, 'processTaskPK.colleagueId': 'ana', startDate: AGORA - 2 * D }],
      falhas: [], nomesDeEstado: async () => new Map<number, string>(), versaoEmUso: async () => 4,
    });
    const prazos = join(casa, 'prazos.json');
    const deps = { dados, agora: () => AGORA, prazos };
    await comandoSaude(['--server', 'hml'], deps);
    assert.match(saidas.join('\n'), /^1 aberta\(s\) em 1 processo\(s\): 0 pedem o suporte/, 'dois dias, padrão de três');
    saidas.length = 0;
    writeFileSync(prazos, JSON.stringify({ version: 1, prazos: { p: { humana: '1d' } } }));
    await comandoSaude(['--server', 'hml', '--json'], deps);
    const json = JSON.parse(saidas.join('\n')) as { servidor: string; problemas: number; processos: Array<{ porMarca: { 'COM-PESSOA': number } }> };
    assert.deepEqual([json.servidor, json.problemas, json.processos[0]!.porMarca['COM-PESSOA']], ['hml', 1, 1], 'o prazo configurado do processo vale');
    saidas.length = 0;
    const arquivo = join(casa, 's.xlsx');
    await comandoSaude(['--server', 'hml', '--xlsx', arquivo], deps);
    assert.deepEqual([saidas.length, [...readFileSync(arquivo).subarray(0, 4)]], [0, [80, 75, 3, 4]]);
    for (const [args, padrao] of [[[], /uso: fluigctl request health/], [['--server', 'hml', 'x'], /uso:/], [['--server', 'hml', '--json', '--xlsx', join(casa, 'b.xlsx')], /use só um entre/], [['--server', 'hml', '--parada-ha', '3 dias'], /--parada-ha é um número/]] as const) {
      await assert.rejects(comandoSaude([...args], deps), (e) => e instanceof ErroFluigctl && padrao.test(e.message), args.join(' '));
    }
  } finally {
    console.log = log; console.error = err;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['FL_PW', antes.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
});
