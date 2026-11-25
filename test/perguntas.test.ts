import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoAsk, comandoQuestions, esperarPergunta } from '../src/commands/ask.js';
import { agenteEsperandoPergunta, arquivarPerguntasDecididas, criarPergunta, ESPERA_PERGUNTA_VALE_MS, lerPergunta, limparEsperaPergunta, listarPerguntas, pastaDasPerguntas, registrarEsperaPergunta, responderPergunta } from '../src/perguntas.js';

function estadoNovo(t: test.TestContext): string {
  const antes = process.env['XDG_STATE_HOME'];
  const dir = mkdtempSync(join(tmpdir(), 'perguntas-'));
  process.env['XDG_STATE_HOME'] = dir;
  t.after(() => { if (antes === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = antes; rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
const nova = (extra: Record<string, unknown> = {}) => criarPergunta({ ator: 'agente', projeto: '/p', texto: 'A solicitação 14693 é do hml ou da produção?', opcoes: ['hml', 'produção'], ...extra } as never);

test('perguntas: criar, listar (pendentes primeiro), responder uma vez só, permissões e dados ruins', (t) => {
  estadoNovo(t);
  assert.deepEqual(listarPerguntas(), []);
  const a = nova(); const b = nova({ texto: 'outra', opcoes: [] });
  assert.match(a.id, /^[a-f0-9]{8}$/);
  assert.deepEqual([a.estado, a.opcoes, a.ator], ['pendente', ['hml', 'produção'], 'agente']);
  assert.equal(statSync(join(pastaDasPerguntas(), `${a.id}.json`)).mode & 0o777, 0o600);
  assert.equal(statSync(pastaDasPerguntas()).mode & 0o777, 0o700);
  const resp = responderPergunta(a.id, 'respondida', '  hml\ncom quebra ');
  assert.deepEqual([resp.estado, resp.resposta], ['respondida', 'hml com quebra']);
  assert.ok(resp.respondidaEm);
  assert.throws(() => responderPergunta(a.id, 'respondida', 'x'), /já foi respondida \(respondida\)/);
  assert.throws(() => responderPergunta('00000000', 'respondida', 'x'), /não achei a pergunta/);
  assert.throws(() => responderPergunta(b.id, 'respondida', '   '), /não pode ser vazia/);
  assert.equal(lerPergunta(b.id)!.estado, 'pendente', 'a resposta vazia não decide nada');
  const d = responderPergunta(b.id, 'dispensada', '');
  assert.deepEqual([d.estado, d.resposta], ['dispensada', undefined]);
  assert.deepEqual(listarPerguntas().map((p) => p.estado).sort(), ['dispensada', 'respondida']);
  const c = nova({ texto: 'fica pendente' });
  assert.equal(arquivarPerguntasDecididas(), 2, 'arquiva respondida e dispensada');
  assert.deepEqual(listarPerguntas().map((p) => p.id), [c.id], 'a pendente continua');
  assert.equal(lerPergunta('../../x'), undefined);
  for (const ruim of [{ texto: '' }, { texto: 'x'.repeat(501) }, { opcoes: ['a', 'a'] }, { opcoes: Array(7).fill(0).map((_, i) => `o${i}`) }, { opcoes: ['x'.repeat(81)] }]) assert.throws(() => nova(ruim), /pergunta tem de|opções/, JSON.stringify(ruim).slice(0, 40));
  void writeFileSync;
});

test('esperarPergunta: devolve quando a pessoa decide, mantém sinal de espera vivo e dá código 6 quando o tempo acaba', async (t) => {
  estadoNovo(t);
  const p = nova();
  assert.equal(agenteEsperandoPergunta(p.id), false);
  registrarEsperaPergunta(p.id);
  assert.equal(agenteEsperandoPergunta(p.id), true);
  assert.equal(agenteEsperandoPergunta(p.id, Date.now() + ESPERA_PERGUNTA_VALE_MS + 1000), false);
  limparEsperaPergunta(p.id);
  assert.equal(agenteEsperandoPergunta(p.id), false);

  let voltas = 0, vistoVivo = false;
  const r = await esperarPergunta(p.id, 60, async () => { vistoVivo = vistoVivo || agenteEsperandoPergunta(p.id); if (++voltas === 2) responderPergunta(p.id, 'respondida', 'hml'); });
  assert.deepEqual([voltas, r.estado, r.resposta, vistoVivo, agenteEsperandoPergunta(p.id)], [2, 'respondida', 'hml', true, false]);
  const q = nova();
  await assert.rejects(esperarPergunta(q.id, 1, async () => { await new Promise((r2) => setTimeout(r2, 1100)); }), (e: Error & { codigo?: number }) => e.codigo === 6 && /não respondeu/.test(e.message));
  await assert.rejects(esperarPergunta('ffffffff', 1), /não achei a pergunta/);
});

function capturar(trabalho: () => Promise<void> | void): Promise<string> {
  const original = console.log; const saida: string[] = [];
  console.log = (...a: unknown[]) => { saida.push(a.join(' ')); };
  return Promise.resolve().then(trabalho).finally(() => { console.log = original; }).then(() => saida.join('\n'));
}

test('fluigctl ask e questions: guardar, listar, mostrar, esperar a resposta e os códigos de saída', async (t) => {
  estadoNovo(t);
  const ok = await capturar(() => comandoAsk(['A solicitação 5 é do hml?', '--opcoes', 'sim, não', '--server', 'hml']));
  assert.match(ok, /Pergunta [a-f0-9]{8} · pendente · A solicitação 5 é do hml\?\n {2}opções: sim \| não/);
  assert.match(ok, /fluigctl questions wait/);
  const [p] = listarPerguntas();
  assert.deepEqual([p!.opcoes, p!.servidor], [['sim', 'não'], 'hml']);
  assert.match(await capturar(() => comandoQuestions([])), new RegExp(`Pergunta ${p!.id} · pendente`));
  assert.match(await capturar(() => comandoQuestions(['show', p!.id])), /opções: sim \| não/);
  assert.deepEqual(JSON.parse(await capturar(() => comandoQuestions(['--json']))).map((x: { id: string }) => x.id), [p!.id]);
  // --wait: a resposta chega enquanto espera; a saída é a resposta pura, e o código é 0.
  let voltas = 0;
  const resposta = await capturar(() => comandoAsk(['Qual versão?', '--wait'], '/p', { esperar: async () => { if (++voltas === 2) { const q = listarPerguntas().find((x) => x.texto === 'Qual versão?')!; responderPergunta(q.id, 'respondida', 'a 93'); } } }));
  assert.equal(resposta, 'a 93');
  assert.equal(process.exitCode ?? 0, 0);
  // Dispensada: o agente sabe, e o código é 1.
  const dispensada = await capturar(() => comandoAsk(['Pode mexer?', '--wait', '--json'], '/p', { esperar: async () => { const q = listarPerguntas().find((x) => x.texto === 'Pode mexer?')!; if (q.estado === 'pendente') responderPergunta(q.id, 'dispensada', ''); } }));
  assert.equal(JSON.parse(dispensada).estado, 'dispensada');
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
  for (const ruim of [[], ['a', 'b'], ['x', '--timeout', '0'], ['x', '--timeout', 'y']]) await assert.rejects(comandoAsk(ruim), /uso|--timeout/, ruim.join(' '));
  for (const ruim of [['wait'], ['show'], ['banana'], ['show', 'ffffffff']]) await assert.rejects(comandoQuestions(ruim), /uso|não achei/, ruim.join(' '));
});

test('o comando de verdade: ask --wait espera a resposta e sai com 0; sem resposta no tempo, sai com 6', async (t) => {
  const estado = estadoNovo(t);
  const bin = new URL('../../bin/fluigctl.js', import.meta.url).pathname;
  const env = { ...process.env, XDG_STATE_HOME: estado };
  // Sem resposta: 6 depois do tempo.
  const sem = spawnSync(process.execPath, [bin, 'ask', 'Alguém aí?', '--wait', '--timeout', '1'], { env, input: '', encoding: 'utf8' });
  assert.equal(sem.status, 6);
  assert.match(sem.stderr, /não respondeu/);
  // Com resposta: outro processo responde enquanto o primeiro espera.
  const filho = spawn(process.execPath, [bin, 'ask', 'Qual servidor?', '--opcoes', 'hml,producao', '--wait', '--timeout', '30'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let saida = ''; let err = '';
  filho.stdout.on('data', (d: Buffer) => { saida += d.toString(); }); filho.stderr.on('data', (d: Buffer) => { err += d.toString(); });
  const fim = new Promise<number | null>((resolve) => filho.on('exit', resolve));
  const inicio = Date.now();
  while (!/enviada/.test(err) && Date.now() - inicio < 10_000) await new Promise((r) => setTimeout(r, 100));
  const q = listarPerguntas().find((x) => x.texto === 'Qual servidor?');
  assert.ok(q, 'a pergunta chegou ao disco');
  responderPergunta(q!.id, 'respondida', 'hml');
  assert.equal(await fim, 0);
  assert.equal(saida.trim(), 'hml', 'a resposta pura no stdout');
});
