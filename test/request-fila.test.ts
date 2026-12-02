import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoFila, formatarFila, montarFila, paraMs, type DadosDaFila } from '../src/commands/request-fila.js';
import { ErroFluigctl } from '../src/errors.js';

const AGORA = Date.UTC(2026, 10, 11, 12, 0, 0);
const MIN = 60_000, H = 3_600_000, D = 86_400_000;
const aberta = (id: number, processId: string, version: number, status = 0) => ({ 'workflowProcessPK.processInstanceId': id, processId, version, status });
const mov = (id: number, seq: number, estado: number, atrasoMs: number) => ({ 'processHistoryPK.processInstanceId': id, 'processHistoryPK.movementSequence': seq, stateSequence: estado, movementDatetime: AGORA - atrasoMs });
const tarefa = (id: number, seq: number, quem: string, atrasoMs: number) => ({ 'processTaskPK.processInstanceId': id, 'processTaskPK.movementSequence': seq, 'processTaskPK.colleagueId': quem, startDate: AGORA - atrasoMs });
const falha = (id: number, seq: number, tentativa: number) => ({ 'processTaskPK.processInstanceId': id, 'processTaskPK.movementSequence': seq, taskObservation: `Atividade de serviço executada com falha: Tentativa: ${tentativa} - Erro x` });

function dados(parcial: Partial<DadosDaFila> = {}): DadosDaFila & { consultasDeNome: string[]; consultasDeVersao: string[] } {
  const consultasDeNome: string[] = [], consultasDeVersao: string[] = [];
  return {
    abertas: [], movimentosAtivos: [], tarefasAbertas: [], falhas: [],
    nomesDeEstado: async (p, v) => { consultasDeNome.push(`${p}:${v}`); return new Map([[10, 'Envia e-mail'], [11, 'Tratar erro'], [12, 'Aprovar']]); },
    versaoEmUso: async (p) => { consultasDeVersao.push(p); return p === 'p' ? 9 : undefined; },
    ...parcial, consultasDeNome, consultasDeVersao,
  };
}
const OPC = { paradaHumanaMs: 3 * D };

test('fila: o nome das etapas é uma consulta por processo e versão, quatro por vez, e o resultado é o mesmo', async () => {
  const abertas = Array.from({ length: 10 }, (_, i) => aberta(i + 1, `proc${i}`, 1));
  let emVoo = 0, pico = 0;
  const d = dados({
    abertas,
    movimentosAtivos: abertas.map((a, i) => mov(i + 1, 1, 12, 5 * D + i)),
    tarefasAbertas: abertas.map((a, i) => tarefa(i + 1, 1, 'Pool:Group:suporte', 5 * D + i)),
    nomesDeEstado: async () => { emVoo++; pico = Math.max(pico, emVoo); await new Promise((r) => setTimeout(r, 5)); emVoo--; return new Map([[12, 'Aprovar']]); },
  });
  const f = await montarFila(d, AGORA, { ...OPC, todas: true, nomesAte: 100 });
  assert.equal(f.itens.length, 10);
  assert.ok(f.itens.every((i) => i.estados.join() === 'Aprovar'), 'todos têm o nome da etapa');
  assert.ok(pico > 1 && pico <= 4, `consultas ao mesmo tempo: ${pico} (esperado de 2 a 4)`);
  // Dois itens do mesmo processo e versão pedem o nome uma vez só.
  const d2 = dados({ abertas: [aberta(1, 'p', 9), aberta(2, 'p', 9)], movimentosAtivos: [mov(1, 1, 12, 5 * D), mov(2, 1, 12, 6 * D)], tarefasAbertas: [tarefa(1, 1, 'ana', 5 * D), tarefa(2, 1, 'ana', 6 * D)] });
  await montarFila(d2, AGORA, { ...OPC, todas: true, nomesAte: 100 });
  assert.deepEqual(d2.consultasDeNome, ['p:9']);
});

test('paraMs: m, h, d; o resto é recusado', () => {
  assert.deepEqual(['30m', '12h', '3d'].map(paraMs), [30 * MIN, 12 * H, 3 * D]);
  for (const ruim of ['3', 'd', '0d', '3 d', '3s', '-1d', '']) assert.throws(() => paraMs(ruim), (e) => e instanceof ErroFluigctl && e.codigo === 2, ruim);
});

test('fila: PARADA (service task há mais de 10 min), SEM-DONO e COM-PESSOA depois do limite, e quem está dentro do prazo fica de fora', async () => {
  const d = dados({
    abertas: [aberta(1, 'p', 9), aberta(2, 'p', 9), aberta(3, 'p', 9), aberta(4, 'p', 9), aberta(5, 'p', 9), aberta(6, 'p', 9), aberta(99, 'p', 9, 1)],
    movimentosAtivos: [mov(1, 4, 10, 30 * MIN), mov(2, 4, 10, 2 * MIN), mov(3, 4, 12, 5 * D), mov(4, 4, 12, 4 * D), mov(5, 4, 12, D), mov(6, 4, 12, 2 * D), mov(99, 4, 12, 9 * D)],
    tarefasAbertas: [tarefa(1, 4, 'System:Auto', 30 * MIN), tarefa(2, 4, 'System:Auto', 2 * MIN), tarefa(3, 4, 'Pool:Group:suporte', 5 * D), tarefa(4, 4, 'ana', 4 * D), tarefa(5, 4, 'Pool:Group:suporte', D), tarefa(6, 4, 'bia', 2 * D), tarefa(99, 4, 'x', 9 * D)],
  });
  const f = await montarFila(d, AGORA, OPC);
  assert.equal(f.abertas, 6, 'a de status 1 (cancelada) não conta');
  assert.deepEqual(f.itens.map((i) => [i.id, i.marcas]), [[3, ['SEM-DONO']], [4, ['COM-PESSOA']], [1, ['PARADA']]], 'da mais antiga para a mais nova; 2, 5 e 6 estão dentro do prazo');
  assert.deepEqual(f.porMarca, { PARADA: 1, FALHOU: 0, 'SEM-DONO': 1, 'COM-PESSOA': 1 });
  assert.deepEqual(f.itens.map((i) => i.estados), [['Aprovar'], ['Aprovar'], ['Envia e-mail']]);
  assert.deepEqual(f.itens[0]!.responsaveis, ['Pool:Group:suporte']);
  const todas = await montarFila(d, AGORA, { ...OPC, todas: true });
  assert.deepEqual(todas.itens.map((i) => i.id), [3, 4, 6, 5, 1, 2], '--todas inclui as sem problema, na mesma ordem por idade');
  const curto = await montarFila(d, AGORA, { paradaHumanaMs: 12 * H });
  assert.deepEqual(curto.itens.map((i) => i.id), [3, 4, 6, 5, 1]);
});

test('fila: FALHOU é a solicitação que já está na tarefa de tratamento depois de uma falha de service task, com a tentativa', async () => {
  const d = dados({
    abertas: [aberta(1, 'p', 9), aberta(2, 'p', 9), aberta(3, 'p', 9)],
    movimentosAtivos: [mov(1, 5, 11, 2 * H), mov(2, 3, 10, 5 * MIN), mov(3, 5, 11, H)],
    tarefasAbertas: [tarefa(1, 5, 'Pool:Group:suporte', 2 * H), tarefa(2, 3, 'System:Auto', 5 * MIN), tarefa(3, 5, 'Pool:Group:suporte', H)],
    // 1: falhou no movimento 4 e está no 5 (tratamento). 2: falhou no movimento 3, que ainda é o ativo (retentando): não é FALHOU. 3: sem falha.
    falhas: [falha(1, 4, 3), falha(1, 2, 1), falha(2, 3, 1)],
  });
  const f = await montarFila(d, AGORA, OPC);
  assert.deepEqual(f.itens.map((i) => [i.id, i.marcas, i.tentativaDaFalha]), [[1, ['FALHOU'], 3]]);
  assert.equal(f.porMarca.FALHOU, 1);
});

test('fila: versão anterior conta no resumo e marca o item; processo filtrado; nomes só dos itens que aparecem', async () => {
  const d = dados({
    abertas: [aberta(1, 'p', 7), aberta(2, 'p', 9), aberta(3, 'q', 1), aberta(4, 'p', 8), aberta(5, 'p', 8)],
    movimentosAtivos: [mov(1, 1, 12, 9 * D), mov(2, 1, 12, 8 * D), mov(3, 1, 12, 7 * D), mov(4, 1, 12, 6 * D), mov(5, 1, 12, 5 * D)],
    tarefasAbertas: [tarefa(1, 1, 'ana', 9 * D), tarefa(2, 1, 'ana', 8 * D), tarefa(3, 1, 'ana', 7 * D), tarefa(4, 1, 'ana', 6 * D), tarefa(5, 1, 'ana', 5 * D)],
  });
  const f = await montarFila(d, AGORA, { ...OPC, nomesAte: 2 });
  assert.equal(f.desatualizadas, 3, 'p v7, p v8 e p v8 (a em uso é a v9); q não tem versão em uso conhecida');
  assert.deepEqual(f.itens.map((i) => [i.id, i.desatualizada, i.versaoEmUso]), [[1, true, 9], [2, false, 9], [3, false, undefined], [4, true, 9], [5, true, 9]]);
  assert.deepEqual(f.itens.map((i) => i.estados.length), [1, 1, 0, 0, 0], 'só os 2 primeiros ganharam o nome do estado');
  assert.deepEqual([...d.consultasDeNome].sort(), ['p:7', 'p:9']);
  assert.deepEqual([...d.consultasDeVersao].sort(), ['p', 'q'], 'uma consulta de versão por processo, não por solicitação');
  const so = await montarFila(d, AGORA, { ...OPC, processId: 'q' });
  assert.deepEqual(so.itens.map((i) => i.id), [3]);
  assert.equal(so.abertas, 1);
});

test('fila: dado incompleto não derruba (movimento sem tarefa, nome do estado que não vem, linha de outra solicitação)', async () => {
  const d = dados({
    abertas: [aberta(1, 'p', 9)], movimentosAtivos: [mov(1, 1, 77, H), mov(555, 1, 10, H)], tarefasAbertas: [tarefa(555, 1, 'ana', 9 * D)],
    nomesDeEstado: async () => { throw new Error('processState fora do ar'); },
  });
  const f = await montarFila(d, AGORA, { ...OPC, todas: true });
  assert.deepEqual(f.itens.map((i) => [i.id, i.marcas, i.estados, i.responsaveis]), [[1, [], ['estado 77'], []]]);
});

test('formatarFila: o resumo, uma linha por solicitação com a tentativa, o corte por --limite e o caminho para o diagnóstico', async () => {
  const d = dados({
    abertas: [aberta(1, 'p', 7), aberta(2, 'p', 9), aberta(3, 'p', 9)],
    movimentosAtivos: [mov(1, 5, 11, 2 * H), mov(2, 1, 12, 5 * D), mov(3, 1, 12, 4 * D)],
    tarefasAbertas: [tarefa(1, 5, 'Pool:Group:suporte', 5 * D), tarefa(2, 1, 'ana', 5 * D), tarefa(3, 1, 'bia', 4 * D)],
    falhas: [falha(1, 4, 2)],
  });
  const texto = formatarFila(await montarFila(d, AGORA, OPC), { limite: 2, todas: false, servidor: 'hml' });
  assert.match(texto, /^3 solicitação\(ões\) aberta\(s\): 1 FALHOU · 1 SEM-DONO · 2 COM-PESSOA · 1 em versão anterior\n\n/);
  assert.match(texto, /\n +1 {2}p v7\* +5 d 0 h {2}FALHOU,SEM-DONO +Tratar erro {2}\(Pool:Group:suporte\) {2}falhou na tentativa 2\n/);
  assert.match(texto, /\n {2}\.\.\. mais 1 \(use --limite 3\)\n/);
  assert.match(texto, /\* = versão anterior à que roda\. Para entender uma: fluigctl request diagnose <número> --server hml$/);
  assert.equal(formatarFila(await montarFila(dados(), AGORA, OPC), { limite: 5, todas: false, servidor: 'hml' }), '0 solicitação(ões) aberta(s): nenhuma com problema\nNada na fila do suporte.');
});

test('comando: texto, --json, --process, --parada-ha e as recusas', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'fila-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['FL_PW'] };
  const log = console.log;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { host: 'x.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'FL_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['FL_PW'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    const pedidos: Array<string | undefined> = [];
    const d = dados({ abertas: [aberta(1, 'p', 9)], movimentosAtivos: [mov(1, 1, 12, 5 * D)], tarefasAbertas: [tarefa(1, 1, 'ana', 5 * D)] });
    const deps = { dados: async (_s: unknown, _p: string, processo?: string) => { pedidos.push(processo); return d; }, agora: () => AGORA };
    await comandoFila(['--server', 'hml', '--process', 'p'], deps);
    assert.deepEqual(pedidos, ['p']);
    assert.match(saidas.join('\n'), /^1 solicitação\(ões\) aberta\(s\): 1 COM-PESSOA/);
    saidas.length = 0;
    await comandoFila(['--server', 'hml', '--json'], deps);
    const json = JSON.parse(saidas.join('\n')) as { servidor: string; itens: Array<{ id: number }> };
    assert.deepEqual([json.servidor, json.itens.map((i) => i.id)], ['hml', [1]]);
    saidas.length = 0;
    await comandoFila(['--server', 'hml', '--parada-ha', '30d'], deps);
    assert.match(saidas.join('\n'), /nenhuma com problema\nNada na fila do suporte\./);
    for (const [args, padrao] of [[[], /uso: fluigctl request stuck/], [['--server', 'hml', 'extra'], /uso:/], [['--server', 'hml', '--limite', '0'], /--limite vai de 1 a 5000/], [['--server', 'hml', '--limite', 'x'], /--limite/], [['--server', 'hml', '--parada-ha', '3'], /--parada-ha/]] as const) {
      await assert.rejects(comandoFila([...args], deps), padrao);
    }
  } finally {
    console.log = log;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['FL_PW', antes.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
});

test('fila: --atividade fica só com as abertas paradas naquele estado e o resumo conta quantas estão lá', async () => {
  const d = dados({
    abertas: [aberta(1, 'p', 9), aberta(2, 'p', 9), aberta(3, 'p', 9), aberta(4, 'p', 9)],
    // 4 está em dois ramos paralelos: um na 12 e outro na 10.
    movimentosAtivos: [mov(1, 4, 12, 5 * D), mov(2, 4, 12, 1 * H), mov(3, 4, 10, 30 * MIN), mov(4, 4, 12, 4 * D), mov(4, 5, 10, 30 * MIN)],
    tarefasAbertas: [tarefa(1, 4, 'Pool:Group:suporte', 5 * D), tarefa(2, 4, 'ana', H), tarefa(3, 4, 'System:Auto', 30 * MIN), tarefa(4, 4, 'bia', 4 * D), tarefa(4, 5, 'System:Auto', 30 * MIN)],
  });
  const f = await montarFila(d, AGORA, { ...OPC, processId: 'p', atividade: 12 });
  assert.equal(f.abertas, 3, '1, 2 e 4 estão na 12; a 3 não');
  assert.equal(f.atividade, 12);
  assert.deepEqual(f.itens.map((i) => [i.id, i.marcas, i.estados]), [[1, ['SEM-DONO'], ['Aprovar']], [4, ['COM-PESSOA'], ['Aprovar']]], 'o ramo da 4 na service task (10) não entra');
  assert.deepEqual(f.porMarca, { PARADA: 0, FALHOU: 0, 'SEM-DONO': 1, 'COM-PESSOA': 1 });
  const todas = await montarFila(d, AGORA, { ...OPC, processId: 'p', atividade: 12, todas: true });
  assert.deepEqual(todas.itens.map((i) => i.id).sort(), [1, 2, 4]);
  assert.match(formatarFila(todas, { limite: 30, todas: true, servidor: 'hml' }), /^3 solicitação\(ões\) aberta\(s\) na atividade 12: 1 SEM-DONO · 1 COM-PESSOA/);
});

test('comando: --atividade vai ao carregador, exige --process e é um número', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'fila-a-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['FL_PW'] };
  const log = console.log;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { host: 'x.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'FL_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['FL_PW'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    const pedidos: Array<[string | undefined, number | undefined]> = [];
    const d = dados({ abertas: [aberta(1, 'p', 9), aberta(2, 'p', 9)], movimentosAtivos: [mov(1, 1, 12, 5 * D), mov(2, 1, 10, 5 * D)], tarefasAbertas: [tarefa(1, 1, 'ana', 5 * D), tarefa(2, 1, 'System:Auto', 5 * D)] });
    const deps = { dados: async (_s: unknown, _p: string, processo?: string, atividade?: number) => { pedidos.push([processo, atividade]); return d; }, agora: () => AGORA };
    await comandoFila(['--server', 'hml', '--process', 'p', '--atividade', '12', '--json'], deps);
    assert.deepEqual(pedidos, [['p', 12]]);
    const json = JSON.parse(saidas.join('\n')) as { abertas: number; atividade: number; itens: Array<{ id: number }> };
    assert.deepEqual([json.abertas, json.atividade, json.itens.map((i) => i.id)], [1, 12, [1]]);
    for (const [args, padrao] of [[['--server', 'hml', '--atividade', '12'], /--atividade exige --process/], [['--server', 'hml', '--process', 'p', '--atividade', 'Aprovar'], /--atividade é o número/], [['--server', 'hml', '--process', 'p', '--atividade', '0'], /--atividade é o número/]] as const) {
      await assert.rejects(comandoFila([...args], deps), padrao);
    }
  } finally {
    console.log = log;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['FL_PW', antes.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
});

test('comando: --xlsx grava todas as linhas da fila (sem o corte do limite) e não se mistura com --json', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'fila-x-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['FL_PW'] };
  const log = console.log, err = console.error;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { host: 'x.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'FL_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['FL_PW'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    console.error = () => undefined;
    const d = dados({ abertas: [aberta(1, 'p', 9), aberta(2, 'p', 9)], movimentosAtivos: [mov(1, 1, 12, 5 * D), mov(2, 1, 12, 6 * D)], tarefasAbertas: [tarefa(1, 1, 'ana', 5 * D), tarefa(2, 1, 'bia', 6 * D)] });
    const deps = { dados: async () => d, agora: () => AGORA };
    const arquivo = join(casa, 'fila.xlsx');
    await comandoFila(['--server', 'hml', '--limite', '1', '--xlsx', arquivo], deps);
    assert.deepEqual(saidas, []);
    const bytes = readFileSync(arquivo);
    assert.deepEqual([...bytes.subarray(0, 4)], [80, 75, 3, 4]);
    assert.ok(bytes.includes(Buffer.from('ana')) && bytes.includes(Buffer.from('bia')), 'as duas linhas, apesar do --limite 1');
    await assert.rejects(comandoFila(['--server', 'hml', '--json', '--xlsx', join(casa, 'b.xlsx')], deps), /use só um entre --json e --xlsx/);
  } finally {
    console.log = log; console.error = err;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['FL_PW', antes.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
});

test('causaDaFalha: tira a moldura do Fluig (HTML, "Erro java.lang.Exception:" e "- Tempo de Execução"), e o mesmo erro com outro tempo é a mesma causa', async () => {
  const { causaDaFalha, chaveDaCausa } = await import('../src/commands/request-fila.js');
  const a = causaDaFalha('Atividade de serviço executada com falha: Tentativa: 2 - Erro java.lang.Exception: documentid nao informado. - Tempo de Execução 406 ms');
  const b = causaDaFalha('Atividade de serviço executada com falha: Tentativa: 1 - Erro java.lang.Exception: documentid nao informado. - Tempo de Execução 594 ms');
  assert.equal(a, 'documentid nao informado.');
  assert.equal(chaveDaCausa(a), chaveDaCausa(b));
  const html = causaDaFalha("Atividade de serviço executada com falha: Tentativa: 1 - Erro java.lang.Exception: <ul style='list-style-type: disc' class='alert'><li>Mensagem de retorno do RM: não foi possível concluir</li></ul> - Tempo de Execução 900 ms");
  assert.equal(html, 'Mensagem de retorno do RM: não foi possível concluir');
});
