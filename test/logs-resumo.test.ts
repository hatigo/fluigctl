import assert from 'node:assert/strict';
import test from 'node:test';

import { comandoLogsResumo, formatarResumo, lerEResumir, resumirLog, segundosDe } from '../src/commands/logs-resumo.js';
import { ErroFluigctl } from '../src/errors.js';
import type { ParametrosDeLog, ResultadoLog } from '../src/fluig/logs.js';

const cronos = (hora: string, op: string, tempo: string): string => `2026-11-12 ${hora},103 INFO  [com.fluig.monitoring.jschronos.JSChronos] (default task-15) ${op} executou por ${tempo}`;
const erro = (hora: string, nivel: string, texto: string): string => `2026-11-12 ${hora},500 ${nivel.padEnd(5)} [br.com.x.Y] (default task-1) ${texto}`;

test('segundosDe: milissegundos, segundos, minutos e horas, no singular e no plural', () => {
  assert.deepEqual([['1', 'segundo'], ['2', 'segundos'], ['3', 'minutos'], ['1', 'hora'], ['500', 'milissegundos']].map(([n, u]) => segundosDe(n!, u!)), [1, 2, 180, 3600, 0.5]);
});

test('resumo: agrupa as chamadas lentas por operação (vezes, soma, maior, média), ordena pela soma e ignora o que não é do JSChronos', () => {
  const r = resumirLog([
    cronos('08:00:00', 'DatasetFactory.getDataset.dsSTGA', '2 segundos'), cronos('08:05:00', 'DatasetFactory.getDataset.dsSTGA', '1 segundo'),
    cronos('08:10:00', 'DatasetFactory.getDataset.dsSTGB', '5 segundos'), cronos('07:00:00', 'SolrIndexer.index', '1 segundo'),
    '2026-11-12 09:00:00,000 INFO  [outro.Logger] (t) DatasetFactory.getDataset.dsX executou por 9 segundos',
  ], []);
  assert.deepEqual(r.lentas.map((l) => [l.operacao, l.chamadas, l.totalSeg, l.maiorSeg, l.mediaSeg]), [['DatasetFactory.getDataset.dsSTGB', 1, 5, 5, 5], ['DatasetFactory.getDataset.dsSTGA', 2, 3, 2, 1.5], ['SolrIndexer.index', 1, 1, 1, 1]]);
  assert.deepEqual([r.entradasLentas, r.primeira, r.ultima], [5, '2026-11-12 07:00:00', '2026-11-12 08:10:00']);
  assert.equal(resumirLog([cronos('08:00:00', 'A.b', '1 segundo'), cronos('08:00:01', 'C.d', '1 segundo')], [], 1).lentas.length, 1, 'o --top corta');
});

test('resumo: erros e avisos que citam um dataset, agrupados pela mensagem sem números; o resto do log não entra', () => {
  const r = resumirLog([], [
    erro('09:00:00', 'ERROR', '### dsSTGMinutasRM - erro: timeout ao chamar o RM em 30 s'), erro('09:10:00', 'WARN', '### dsSTGMinutasRM - erro: timeout ao chamar o RM em 45 s\n\tat br.com.Stack.method(Stack.java:10)'),
    erro('09:20:00', 'ERROR', 'falha no dataset dsGetDadosColigada: sem conexão'),
    erro('09:30:00', 'ERROR', '12/10/2026 - SignerException -> dsMensagem: pasta não existe'),
    erro('09:40:00', 'INFO', '### dsSTGMinutasRM - erro: isto é INFO'), erro('09:50:00', 'ERROR', 'erro qualquer sem dataset'),
  ]);
  assert.deepEqual(r.erros.map((e) => [e.dataset, e.ocorrencias, e.nivel, e.ultimaVez]), [['dsSTGMinutasRM', 2, 'ERROR', '2026-11-12 09:10:00'], ['dsGetDadosColigada', 1, 'ERROR', '2026-11-12 09:20:00']]);
  assert.equal(r.entradasComErro, 3, 'dsMensagem de terceiros, INFO e erro sem dataset ficam de fora');
});

test('formatar: totais, a tabela das lentas, os erros e a dica; vazio é dito; sem caractere de controle', () => {
  const texto = formatarResumo(resumirLog([cronos('08:00:00', 'DatasetFactory.getDataset.dsSTGA', '2 segundos')], [erro('09:00:00', 'ERROR', '### dsSTGA - erro: x\u001b[31m')]), { servidor: 'hml' });
  assert.match(texto, /^1 chamada\(s\) lenta\(s\) registrada\(s\) entre 2026-11-12 08:00:00 e 2026-11-12 08:00:00; 1 erro\(s\)\/aviso\(s\) de dataset/);
  assert.match(texto, /DatasetFactory\.getDataset\.dsSTGA\s+1\s+2 s\s+2 s\s+2 s/);
  assert.match(texto, /1×  dsSTGA  ERROR  último 2026-11-12 09:00:00/);
  assert.ok(!texto.includes('\u001b'));
  const vazio = formatarResumo(resumirLog([], []), { servidor: 'hml' });
  assert.match(vazio, /Nenhuma chamada lenta no período lido\./);
  assert.match(vazio, /Nenhum erro ou aviso citando dataset no período lido\./);
});

test('leitura: três consultas ao log (lentas, ### em WARN, ERROR) com o período, e o comando recusa o inválido', async () => {
  const pedidos: ParametrosDeLog[] = [];
  const ler = async (p: ParametrosDeLog): Promise<ResultadoLog> => {
    pedidos.push(p);
    const entradas = p.grep === 'executou por' ? [cronos('08:00:00', 'A.b.c', '2 segundos')] : p.grep === '###' ? [erro('09:00:00', 'WARN', '### dsX - erro: y')] : [];
    return { entradas, posicao: 0, tamanho: 0, rotacionado: false, pulado: 0, arquivo: 'server.log' };
  };
  const r = await lerEResumir(ler, { desdeMin: 60 });
  assert.deepEqual(pedidos.map((p) => [p.grep ?? null, p.nivel ?? null, p.desdeMin, p.linhas]), [['executou por', null, 60, 5000], ['###', 'WARN', 60, 5000], [null, 'ERROR', 60, 5000]]);
  assert.deepEqual([r.lentas.length, r.erros.length], [1, 1]);
  const log = console.log; const saidas: string[] = [];
  try {
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    await comandoLogsResumo(['--server', 'hml', '--since', '2h', '--json'], { ler });
    assert.equal((JSON.parse(saidas.join('\n')) as { servidor: string }).servidor, 'hml');
    assert.equal(pedidos.at(-1)!.desdeMin, 120);
    for (const [args, padrao] of [[[], /uso: fluigctl logs summary/], [['--server', 'hml', 'x'], /uso:/], [['--server', 'hml', '--top', '0'], /--top vai de 1 a 200/], [['--server', 'hml', '--since', 'x'], /--since é um número/]] as const) {
      await assert.rejects(comandoLogsResumo([...args], { ler }), (e) => e instanceof ErroFluigctl && padrao.test(e.message), args.join(' '));
    }
  } finally { console.log = log; }
});

test('cobertura: diz se o server.log foi lido inteiro ou só os últimos 4 MB, e o texto repete o aviso', async () => {
  const lerCom = (tamanho: number) => async (p: ParametrosDeLog): Promise<ResultadoLog> => ({ entradas: p.grep === 'executou por' ? [cronos('08:00:00', 'A.b', '1 segundo')] : [], posicao: 0, tamanho, rotacionado: false, pulado: 0, arquivo: 'server.log' });
  const pequeno = await lerEResumir(lerCom(2 * 1048576), {});
  assert.deepEqual([pequeno.arquivoBytes, pequeno.completo], [2 * 1048576, true]);
  assert.match(formatarResumo(pequeno, { servidor: 'hml' }), /O server\.log tem 2\.0 MB e foi lido inteiro\./);
  const grande = await lerEResumir(lerCom(120 * 1048576), {});
  assert.equal(grande.completo, false);
  assert.match(formatarResumo(grande, { servidor: 'hml' }), /ATENÇÃO: o server\.log tem 120 MB e só os últimos 4 MB foram lidos/);
  assert.equal((await lerEResumir(lerCom(0), {})).arquivoBytes, undefined, 'sem tamanho, sem afirmação');
});
