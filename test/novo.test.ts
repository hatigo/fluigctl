import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { comandoDatasetNovo, comandoMecanismoNovo, comandoScriptNovo, datasetNovo, mecanismoNovo, scriptNovo } from '../src/commands/novo.js';
import { ErroFluigctl } from '../src/errors.js';
import { lintarArquivo } from '../src/lint/lint.js';

const ascii = (codigo: string): void => assert.ok(!/[^\x00-\x7f]/.test(codigo), 'o código do servidor é ASCII');
const limpo = (caminho: string, codigo: string): void => { ascii(codigo); assert.deepEqual(lintarArquivo(caminho, codigo), [], `${caminho} devia passar no lint`); };

class ListaFalsa { itens: string[] = []; add(x: string) { this.itens.push(x); } size() { return this.itens.length; } }
const ambiente = (extra: Record<string, unknown> = {}) => {
  const logs: string[] = [];
  const contexto: Record<string, unknown> = {
    log: { info: (m: string) => logs.push(`info ${m}`), warn: (m: string) => logs.push(`warn ${m}`), error: (m: string) => logs.push(`error ${m}`) },
    java: { util: { ArrayList: ListaFalsa } },
    ...extra,
  };
  return { contexto, logs };
};
const rodar = (codigo: string, contexto: Record<string, unknown>): void => { runInNewContext(codigo, contexto); };

test('dataset novo: passa no lint, e o esqueleto funciona — constraint obrigatória faltando devolve vazio, falha vira linha de erro', () => {
  const codigo = datasetNovo({ nome: 'dsSTGReembolsoObterNaturezas', obrigatorias: ['PAR_CODCOLIGADA'], constraints: ['PAR_CODPRJ'], colunas: ['CODNATUREZA', 'DESCRICAO'] });
  limpo('datasets/dsSTGReembolsoObterNaturezas.js', codigo);
  assert.match(codigo, /^\/\*\n \* dsSTGReembolsoObterNaturezas:/);
  assert.match(codigo, /var USAR_STUB = false;/);
  const amb = ambiente({ DatasetBuilder: { newDataset: () => { const d = { colunas: [] as string[], linhas: [] as unknown[][], addColumn(c: string) { d.colunas.push(c); }, addRow(r: unknown[]) { d.linhas.push(r); } }; return d; } } });
  rodar(codigo, amb.contexto);
  type Retorno = { colunas: string[]; linhas: unknown[][] };
  // Os arrays nascem no contexto do vm: passa por JSON para comparar como valores.
  const cria = (constraints: unknown): Retorno => JSON.parse(JSON.stringify((amb.contexto['createDataset'] as (f: unknown, c: unknown, s: unknown) => Retorno)(null, constraints, null))) as Retorno;
  assert.deepEqual(cria([]), { colunas: ['CODNATUREZA', 'DESCRICAO'], linhas: [] }, 'sem a constraint obrigatória: vazio, não erro');
  assert.deepEqual(cria([{ fieldName: 'par_codcoligada', initialValue: '1' }]).colunas, ['CODNATUREZA', 'DESCRICAO']);
  assert.deepEqual(cria({ length: 1, get 0() { throw 'boom'; } }), { colunas: ['STATUS', 'MESSAGE'], linhas: [['ERROR', 'boom']] });
  assert.ok(amb.logs.some((l) => l.startsWith('error ### dsSTGReembolsoObterNaturezas - erro: boom')));
});

test('dataset novo: sem opções leva as colunas CODIGO e DESCRICAO e nenhuma constraint obrigatória', () => {
  const codigo = datasetNovo({ nome: 'dsX', obrigatorias: [], constraints: [], colunas: [] });
  limpo('datasets/dsX.js', codigo);
  assert.match(codigo, /Colunas: CODIGO, DESCRICAO\./);
  assert.match(codigo, /Constraints: \(nenhuma\)\./);
  assert.doesNotMatch(codigo, /devolve vazio, nao erro/);
});

const servicetask = (marcador = 'idmov') => scriptNovo({ prefixo: 'reembolso', evento: 'servicetask39', tipo: 'servicetask', dataset: 'dsSTGCriaMovimentoRM', marcador, atividades: [] });

test('service task nova: passa no lint e é idempotente — só grava o marcador depois do efeito, e lança a mensagem do dataset', () => {
  const codigo = servicetask();
  limpo('workflow/scripts/reembolso.servicetask39.js', codigo);
  const executar = (marcador: string, dataset: { rowsCount: number; valores: Record<string, string> } | null) => {
    const eventos: string[] = [];
    const amb = ambiente({
      getValue: (k: string) => ({ WKUser: 'u1', WKNumProces: '77', WKCardId: '5' })[k],
      hAPI: { getCardValue: (c: string) => (c === 'idmov' ? marcador : ''), setCardValue: (c: string, v: string) => eventos.push(`setCardValue ${c}=${v}`), setTaskComments: (_u: string, _p: string, _a: number, t: string) => eventos.push(`comentario ${t.replace(/<[^>]+>/g, '')}`) },
      DatasetFactory: { getDataset: (n: string) => { eventos.push(`dataset ${n}`); return dataset ? { rowsCount: dataset.rowsCount, getValue: (_i: number, c: string) => dataset.valores[c] } : null; }, createConstraint: (a: string, b: string) => `${a}=${b}`, },
      ConstraintType: { MUST: 'MUST' },
    });
    rodar(codigo, amb.contexto);
    let erro: unknown;
    try { (amb.contexto['servicetask39'] as (a: number, m: string) => void)(1, ''); } catch (e) { erro = e; }
    return { eventos, erro };
  };
  const jaFeito = executar('IDMOV 9', null);
  assert.deepEqual(jaFeito.eventos, ['comentario Ja feito (idmov IDMOV 9).'], 'com o marcador, não chama o dataset nem regrava');
  assert.equal(jaFeito.erro, undefined);
  const ok = executar('', { rowsCount: 1, valores: { status: 'success', IDMOV: '123' } });
  assert.deepEqual(ok.eventos, ['dataset dsSTGCriaMovimentoRM', 'setCardValue idmov=123', 'comentario Concluido (idmov 123).'], 'o marcador vem depois do dataset');
  const falhou = executar('', { rowsCount: 1, valores: { status: 'error', message: 'Coligada 9 nao existe no RM' } });
  assert.equal(falhou.erro, 'Coligada 9 nao existe no RM', 'a mensagem do dataset é o que o suporte lê');
  assert.ok(!falhou.eventos.some((e) => e.startsWith('setCardValue')), 'falha não grava o marcador');
  assert.equal(executar('', null).erro, 'dsSTGCriaMovimentoRM sem retorno.');
  assert.equal(executar('', { rowsCount: 0, valores: {} }).erro, 'dsSTGCriaMovimentoRM sem retorno.');
});

test('eventos novos: passam no lint e não bloqueiam o usuário mesmo quando hAPI falha', () => {
  for (const tipo of ['beforeStateEntry', 'beforeTaskSave', 'afterProcessCreate'] as const) {
    const sem = scriptNovo({ prefixo: 'p', evento: tipo, tipo, atividades: [] });
    const com = scriptNovo({ prefixo: 'p', evento: tipo, tipo, atividades: tipo === 'afterProcessCreate' ? [] : [{ nome: 'analise', id: 13 }] });
    for (const codigo of [sem, com]) limpo(`workflow/scripts/p.${tipo}.js`, codigo);
    assert.match(com, tipo === 'afterProcessCreate' ? /\(preencher\)/ : /var ATIV_ANALISE = 13;/);
  }
  const codigo = scriptNovo({ prefixo: 'p', evento: 'beforeStateEntry', tipo: 'beforeStateEntry', atividades: [{ nome: 'x', id: 4 }] }).replace('// (preencher)', 'throw "falha no meu codigo";');
  const amb = ambiente();
  rodar(codigo, amb.contexto);
  (amb.contexto['beforeStateEntry'] as (s: number) => void)(4);
  assert.deepEqual(amb.logs, ['error p.beforeStateEntry: falha no meu codigo']);
});

test('mecanismo novo: passa no lint; atribui ao campo ou ao grupo e cai na reserva quando ninguém é achado ou hAPI falha', () => {
  const executar = (codigo: string, campo: string | Error) => {
    const comentarios: string[] = [];
    const amb = ambiente({
      getValue: () => '1',
      hAPI: { getCardValue: () => { if (campo instanceof Error) throw campo; return campo; }, setTaskComments: (_u: string, _p: string, _a: number, t: string) => comentarios.push(t) },
    });
    rodar(codigo, amb.contexto);
    const lista = (amb.contexto['resolve'] as (p: string, c: string) => ListaFalsa)('proc', 'col');
    return { itens: lista.itens, comentarios, logs: amb.logs };
  };
  const porCampo = mecanismoNovo({ nome: 'MEC_STG_GESTOR', campo: 'matriculaGestor', reserva: 'integracao.fluig' });
  limpo('mechanisms/MEC_STG_GESTOR.js', porCampo);
  assert.deepEqual(executar(porCampo, ' 12345 ').itens, ['12345']);
  assert.deepEqual(executar(porCampo, '').itens, ['integracao.fluig'], 'campo vazio: reserva');
  const quebrado = executar(porCampo, new Error('hAPI caiu'));
  assert.deepEqual(quebrado.itens, ['integracao.fluig'], 'falha ao ler: reserva, sem lançar');
  assert.ok(quebrado.logs.some((l) => l.startsWith('warn [MEC_STG_GESTOR] nao li matriculaGestor')));
  assert.deepEqual(executar(porCampo, '77').comentarios, ['Atribuido a: 77']);
  const porGrupo = mecanismoNovo({ nome: 'MEC_STG_COMPRADORES', grupo: 'sc_compradores', reserva: 'integracao.fluig' });
  limpo('mechanisms/MEC_STG_COMPRADORES.js', porGrupo);
  assert.deepEqual(executar(porGrupo, '').itens, ['Pool:Group:sc_compradores']);
});

test('comandos: criam no lugar certo, usam o prefixo do .process, e recusam sobrescrever e entradas erradas', async () => {
  const pasta = mkdtempSync(join(tmpdir(), 'novo-cli-'));
  const anterior = process.cwd(), log = console.log;
  const saidas: string[] = [];
  console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
  const recusa = async (fn: () => unknown, padrao: RegExp): Promise<void> => {
    await assert.rejects(Promise.resolve().then(fn), (e) => e instanceof ErroFluigctl && e.codigo === 2 && padrao.test(e.message));
  };
  try {
    process.chdir(pasta);
    comandoDatasetNovo(['dsSTGAlgo', '--folder', 'reembolso', '--required', 'PAR_X', '--column', 'A']);
    assert.ok(existsSync('datasets/reembolso/dsSTGAlgo.js'));
    comandoDatasetNovo(['Algo']);
    assert.match(saidas.join('\n'), /aviso: o padrão da equipe começa o nome do dataset com ds/);
    await recusa(() => comandoDatasetNovo(['dsSTGAlgo', '--folder', 'reembolso']), /já existe; o fluigctl não sobrescreve/);
    assert.match(readFileSync('datasets/reembolso/dsSTGAlgo.js', 'utf8'), /^\/\*\n \* dsSTGAlgo:/, 'o arquivo existente não foi tocado');
    await recusa(() => comandoDatasetNovo(['ds-ruim']), /use letras, números e _/);
    await recusa(() => comandoDatasetNovo(['dsOk', '--column', '1A']), /--column "1A"/);
    await recusa(() => comandoDatasetNovo([]), /uso: fluigctl dataset new/);

    mkdirSync('workflow/diagrams', { recursive: true });
    writeFileSync('workflow/diagrams/AdiantamentoRessarcimento.process', '<bpmn2:BpmnProcess id="Ressarcimento_v2" name="x"/>');
    await comandoScriptNovo(['Ressarcimento_v2', '39', '--dataset', 'dsIntegra', '--marker', 'idmov']);
    assert.ok(existsSync('workflow/scripts/AdiantamentoRessarcimento.servicetask39.js'), 'o prefixo é o nome do .process, como o push process espera');
    await comandoScriptNovo(['outro_processo', 'beforeStateEntry', '--activity', 'A=1']);
    assert.ok(existsSync('workflow/scripts/outro_processo.beforeStateEntry.js'), 'sem diagrama, o prefixo é o id');
    await recusa(() => comandoScriptNovo(['outro_processo', 'servicetask5']), /precisa de --dataset .* e --marker/);
    await recusa(() => comandoScriptNovo(['outro_processo', 'afterProcessCreate', '--dataset', 'dsX']), /só da service task/);
    await recusa(() => comandoScriptNovo(['outro_processo', 'afterProcessCreate', '--activity', 'A=1']), /--activity vale só/);
    await recusa(() => comandoScriptNovo(['outro_processo', 'beforeStateEntry', '--activity', 'A']), /use NOME=id/);
    await recusa(() => comandoScriptNovo(['outro_processo', 'calculateAgreement']), /não é uma service task/);
    await recusa(() => comandoScriptNovo(['outro_processo', 'beforeStateEntry']), /já existe/);

    comandoMecanismoNovo(['MEC_STG_X', '--group', 'grupo_x', '--fallback', 'integracao.fluig']);
    assert.ok(existsSync('mechanisms/MEC_STG_X.js'));
    await recusa(() => comandoMecanismoNovo(['MEC_STG_Y']), /--field .* ou --group/);
    await recusa(() => comandoMecanismoNovo(['MEC_STG_Y', '--field', 'a', '--group', 'b']), /um dos dois/);
    await recusa(() => comandoMecanismoNovo(['MEC_STG_Y', '--group', 'a b']), /--group "a b"/);
    await recusa(() => comandoMecanismoNovo(['MEC_STG_Y', '--field', 'a', '--fallback', 'x"; y']), /--fallback/);
  } finally {
    process.chdir(anterior); console.log = log;
    rmSync(pasta, { recursive: true, force: true });
  }
});

test('segurança: nada escreve fora da pasta de destino, e o nome não vira código no arquivo gerado', async () => {
  const pasta = mkdtempSync(join(tmpdir(), 'novo-seg-'));
  const anterior = process.cwd(), log = console.log;
  console.log = () => {};
  const recusa = async (fn: () => unknown, padrao: RegExp): Promise<void> => { await assert.rejects(Promise.resolve().then(fn), (e) => e instanceof ErroFluigctl && e.codigo === 2 && padrao.test(e.message)); };
  try {
    process.chdir(pasta);
    // o id do processo (revisão independente: gravava em esc/x*/ e entrava na string do log)
    await recusa(() => comandoScriptNovo(['../../esc/x*/ evil(); /*', 'beforeStateEntry']), /usa letras, números/);
    await recusa(() => comandoScriptNovo(['a" + evil() + "', 'beforeStateEntry']), /usa letras, números/);
    await recusa(() => comandoScriptNovo(['..', 'beforeStateEntry']), /usa letras, números/);
    // --folder e --datasets
    await recusa(() => comandoDatasetNovo(['dsX', '--folder', '../fora']), /fora de datasets/);
    comandoDatasetNovo(['dsAbs', '--folder', '/tmp/absoluto']);
    assert.ok(existsSync('datasets/tmp/absoluto/dsAbs.js'), 'uma pasta com barra no começo é só uma subpasta: fica dentro de datasets');
    await recusa(() => comandoDatasetNovo(['dsX', '--folder', 'a/../../fora']), /fora de datasets/);
    assert.equal(existsSync('fora'), false);
    comandoDatasetNovo(['dsOk', '--folder', 'solicitação de compras/sub']);
    assert.ok(existsSync('datasets/solicitação de compras/sub/dsOk.js'), 'subpasta com acento e espaço continua valendo');
    // o nome do .process que vira prefixo
    mkdirSync('workflow/diagrams', { recursive: true });
    writeFileSync('workflow/diagrams/Aspas".process', '<bpmn2:BpmnProcess id="com_aspas" name="x"/>');
    await recusa(() => comandoScriptNovo(['com_aspas', 'beforeStateEntry']), /nome do \.process .* aspas/);
    assert.equal(existsSync('workflow/scripts'), false);
    // o mecanismo
    await recusa(() => comandoMecanismoNovo(['../MEC_X', '--group', 'g']), /use letras, números e _/);
  } finally {
    process.chdir(anterior); console.log = log;
    rmSync(pasta, { recursive: true, force: true });
  }
});
