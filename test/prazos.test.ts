import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoPrazos, definirPrazo, lerArquivoDePrazos, PRAZOS_PADRAO, prazosDe, removerPrazo } from '../src/commands/prazos.js';
import { diagnosticar } from '../src/commands/request-diagnose.js';
import { montarFila } from '../src/commands/request-fila.js';
import { ErroFluigctl } from '../src/errors.js';
import type { Solicitacao } from '../src/commands/request.js';

const MIN = 60_000, H = 3_600_000, D = 86_400_000;
const AGORA = Date.UTC(2026, 10, 11, 12, 0, 0);
const casa = () => { const d = mkdtempSync(join(tmpdir(), 'prazos-')); return { d, arquivo: join(d, 'prazos.json'), fim: () => rmSync(d, { recursive: true, force: true }) }; };

test('prazosDe: servidor:processo, processo, servidor:*, *, e o padrão, campo a campo', () => {
  const a = { version: 1 as const, prazos: { '*': { humana: '5d' }, cotacao: { humana: '1d', automatica: '2m' }, 'hml:cotacao': { humana: '12h' }, 'hml:*': { automatica: '30m' } } };
  assert.deepEqual(prazosDe(a, 'hml', 'cotacao'), { automaticaMs: 2 * MIN, humanaMs: 12 * H }, 'o do servidor ganha no campo que define; o outro vem do processo');
  assert.deepEqual(prazosDe(a, 'prod', 'cotacao'), { automaticaMs: 2 * MIN, humanaMs: D });
  assert.deepEqual(prazosDe(a, 'hml', 'outro'), { automaticaMs: 30 * MIN, humanaMs: 5 * D });
  assert.deepEqual(prazosDe(a, 'prod', 'outro'), { automaticaMs: PRAZOS_PADRAO.automaticaMs, humanaMs: 5 * D });
  assert.deepEqual(prazosDe({ version: 1, prazos: {} }, 'x', 'y'), PRAZOS_PADRAO);
});

test('arquivo: ausente é vazio; estragado ou com prazo inválido é recusado dizendo qual', () => {
  const c = casa();
  try {
    assert.deepEqual(lerArquivoDePrazos(c.arquivo), { version: 1, prazos: {} });
    for (const [conteudo, padrao] of [['{', /não é um JSON válido/], ['{}', /falta o objeto "prazos"/], ['{"prazos":{"a b":{}}}', /chave inválida "a b"/], ['{"prazos":{"p":{"humana":"3 dias"}}}', /--parada-ha é um número/], ['{"prazos":{"p":{"humana":3}}}', /deve ser um texto/], ['{"prazos":{"p":1}}', /deve ser um objeto/]] as const) {
      writeFileSync(c.arquivo, conteudo);
      assert.throws(() => lerArquivoDePrazos(c.arquivo), padrao, conteudo);
    }
  } finally { c.fim(); }
});

test('set e unset: gravam atomicamente com permissão 600, juntam campos e recusam o inválido sem gravar', () => {
  const c = casa();
  try {
    definirPrazo(c.arquivo, 'cotacao', { humana: '1d' });
    definirPrazo(c.arquivo, 'cotacao', { automatica: '5m' });
    assert.deepEqual(JSON.parse(readFileSync(c.arquivo, 'utf8')), { version: 1, prazos: { cotacao: { humana: '1d', automatica: '5m' } } });
    if (process.platform !== 'win32') assert.equal(statSync(c.arquivo).mode & 0o777, 0o600);
    assert.equal(existsSync(`${c.arquivo}.tmp`), false);
    for (const [chave, prazo, padrao] of [['a b', { humana: '1d' }, /o processo é um id/], ['p', {}, /informe --automatica/], ['p', { humana: 'x' }, /--parada-ha é um número/]] as const) assert.throws(() => definirPrazo(c.arquivo, chave, prazo), padrao);
    assert.deepEqual(Object.keys(lerArquivoDePrazos(c.arquivo).prazos), ['cotacao'], 'nada inválido foi gravado');
    assert.equal(removerPrazo(c.arquivo, 'cotacao'), true);
    assert.equal(removerPrazo(c.arquivo, 'cotacao'), false);
  } finally { c.fim(); }
});

test('comando: list, set com --server, unset e as recusas', async () => {
  const c = casa(), log = console.log, saidas: string[] = [];
  try {
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    await comandoPrazos([], { arquivo: c.arquivo });
    assert.match(saidas.join('\n'), /^padrão: service task 10m · tarefa humana 3d\nnenhum prazo configurado$/);
    saidas.length = 0;
    await comandoPrazos(['set', 'cotacao', '--humana', '1d', '--server', 'hml'], { arquivo: c.arquivo });
    assert.match(saidas.join('\n'), /hml:cotacao\s+service task \(padrão\) · humana 1d/);
    await comandoPrazos(['unset', 'cotacao', '--server', 'hml'], { arquivo: c.arquivo });
    for (const [args, padrao] of [[['unset', 'nada'], /não há prazo configurado para nada/], [['set'], /uso:/], [['set', 'p'], /informe --automatica/], [['apagar', 'p'], /uso:/], [['list', 'x', 'y'], /uso:/]] as const) {
      await assert.rejects(comandoPrazos([...args], { arquivo: c.arquivo }), (e) => e instanceof ErroFluigctl && padrao.test(e.message), args.join(' '));
    }
  } finally { console.log = log; c.fim(); }
});

test('fila: o prazo de cada processo manda; --parada-ha (paradaHumanaMs) vale para todos', async () => {
  const aberta = (id: number, processId: string) => ({ 'workflowProcessPK.processInstanceId': id, processId, version: 1, status: 0 });
  const mov = (id: number) => ({ 'processHistoryPK.processInstanceId': id, 'processHistoryPK.movementSequence': 1, stateSequence: 12, movementDatetime: AGORA - 2 * D });
  const tarefa = (id: number, quem: string, atraso: number) => ({ 'processTaskPK.processInstanceId': id, 'processTaskPK.movementSequence': 1, 'processTaskPK.colleagueId': quem, startDate: AGORA - atraso });
  const dados = () => ({ abertas: [aberta(1, 'rapido'), aberta(2, 'lento'), aberta(3, 'lento')], movimentosAtivos: [mov(1), mov(2), { ...mov(3), movementDatetime: AGORA - 4 * MIN }], tarefasAbertas: [tarefa(1, 'ana', 2 * D), tarefa(2, 'ana', 2 * D), tarefa(3, 'System:Auto', 4 * MIN)], falhas: [], nomesDeEstado: async () => new Map<number, string>(), versaoEmUso: async () => undefined });
  const prazos = (p: string) => (p === 'rapido' ? { automaticaMs: 10 * MIN, humanaMs: D } : { automaticaMs: 2 * MIN, humanaMs: 7 * D });
  const f = await montarFila(dados(), AGORA, { prazos });
  assert.deepEqual(f.itens.map((i) => [i.id, i.marcas]), [[1, ['COM-PESSOA']], [3, ['PARADA']]], '1 passou de 1d; 2 não passou de 7d; 3 passou de 2m');
  const uniforme = await montarFila(dados(), AGORA, { prazos, paradaHumanaMs: H });
  assert.deepEqual(uniforme.itens.map((i) => i.id).sort(), [1, 2, 3], '--parada-ha sobrepõe o prazo humano de todos');
  const padrao = await montarFila(dados(), AGORA, {});
  assert.deepEqual(padrao.itens.map((i) => i.id), [], 'sem configuração, os padrões de 10 min e 3 dias');
});

test('diagnóstico: os prazos configurados mudam o que vira alerta', () => {
  const s: Solicitacao = { id: 1, processId: 'p', versao: 1, status: 0, campos: {}, movimentos: [{ sequencia: 1, estado: 5, nomeEstado: 'Aprovar', ativo: true, thread: 0, quando: '', quandoMs: AGORA - 2 * D, tarefas: [{ responsavel: 'ana', status: 0, observacao: '', desdeMs: AGORA - 2 * D }] }] };
  assert.deepEqual(diagnosticar(s, AGORA, { servidor: 'hml' }).alertas, [], 'dois dias, padrão de três: sem alerta');
  assert.match(diagnosticar(s, AGORA, { servidor: 'hml', prazos: { automaticaMs: 10 * MIN, humanaMs: D } }).alertas.join('\n'), /a tarefa "Aprovar" está com ana há 2 d/);
});
