import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoUsages } from '../src/commands/usages.js';
import { ErroFluigctl } from '../src/errors.js';
import { categoriaDoArquivo, IndiceDoProjeto, usosEmArvore, type ArquivoLido } from '../src/usages/usos.js';

const arq = (caminho: string, texto: string): ArquivoLido => ({ caminho, texto });

test('categoriaDoArquivo: o papel de cada arquivo no projeto', () => {
  const c = categoriaDoArquivo;
  assert.deepEqual(
    ['datasets/x/dsA.js', 'forms/f/main.js', 'forms/f/events/validateForm.js', 'workflow/scripts/p.servicetask1.js', 'events/afterProcessCreate.js', 'mechanisms/MEC_X.js', 'workflow/diagrams/p.process', 'sentencas/00.00048.STG.sql', 'wcm/widget/w/a.js', 'templates_email/t.html', 'README.md'].map(c),
    ['dataset', 'formulário', 'evento de formulário', 'script de workflow', 'evento global', 'mecanismo', 'diagrama', 'sentença', 'widget', 'e-mail', 'outro'],
  );
});

test('no JS: getDataset("nome") é chamada, log e throw são mensagem, comentário é comentário, o resto é texto', () => {
  const indice = new IndiceDoProjeto([arq('workflow/scripts/p.servicetask1.js', [
    'function servicetask1() {',
    '    var a = DatasetFactory.getDataset("dsA", null, [], null);', // 2: chamada
    '    log.info("rodando dsA agora");', // 3: mensagem
    '    if (!a) throw "dsA sem retorno.";', // 4: mensagem
    '    var o = { nome: "dsA" };', // 5: texto
    '    var t = `usa ${1} dsA no template`;', // 6: texto
    '    /* bloco',
    '       que cita dsA aqui */', // 8: comentario
    '    // dsA tambem',  // 9: comentario
    '}',
  ].join('\n'))]);
  const r = indice.procurar('dsA');
  assert.deepEqual(r.usos.map((u) => [u.linha, u.tipo]), [[2, 'chamada'], [3, 'mensagem'], [4, 'mensagem'], [5, 'texto'], [6, 'texto'], [8, 'comentario'], [9, 'comentario']]);
  assert.equal(r.usos[0]!.trecho, 'var a = DatasetFactory.getDataset("dsA", null, [], null);');
  assert.deepEqual(r.definidoEm, []);
});

test('o nome é inteiro: dsA não acha dsAB nem dsA_2, e um código de sentença com ponto vale', () => {
  const indice = new IndiceDoProjeto([arq('datasets/d.js', 'var a = ["dsAB", "dsA_2", "xdsA", "dsA", "00.00048.STG", "00.00048.STG2", "100.00048.STG"];')]);
  assert.equal(indice.procurar('dsA').usos.length, 1);
  assert.equal(indice.procurar('00.00048.STG').usos.length, 1, 'não acha 00.00048.STG2 nem 100.00048.STG');
});

test('definição: o arquivo com o nome do dataset, e a sentença pelo cabeçalho codigo; quem define não conta como uso', () => {
  const indice = new IndiceDoProjeto([
    arq('datasets/reembolso/dsA.js', 'log.error("### dsA - erro: " + e); // dsA'),
    arq('datasets/dsB.js', 'DatasetFactory.getDataset("dsA", null, [], null);'),
    arq('sentencas/consulta.sql', '-- codigo: 00.00048.STG\n-- titulo: Naturezas\nSELECT 1'),
    arq('datasets/dsC.js', 'var SENTENCA = "00.00048.STG";'),
  ]);
  const a = indice.procurar('dsA');
  assert.deepEqual(a.definidoEm, ['datasets/reembolso/dsA.js']);
  assert.deepEqual(a.usos.map((u) => u.arquivo), ['datasets/dsB.js']);
  const s = indice.procurar('00.00048.STG');
  assert.deepEqual(s.definidoEm, ['sentencas/consulta.sql']);
  assert.deepEqual(s.usos.map((u) => u.arquivo), ['datasets/dsC.js']);
});

test('fora do JS é busca de texto por linha: HTML, diagrama e e-mail; JS que não parseia também', () => {
  const indice = new IndiceDoProjeto([
    arq('forms/f/f.html', '<input data-zoom=\'{"datasetId":"dsA"}\'>\n<p>nada</p>'),
    arq('workflow/diagrams/p.process', '<x>\n  <a name="Tarefa" mechanism="MEC_STG_X"/>\n</x>'),
    arq('datasets/quebrado.js', 'function ( { dsA'),
  ]);
  assert.deepEqual(indice.procurar('dsA').usos.map((u) => [u.arquivo, u.linha, u.tipo]), [['datasets/quebrado.js', 1, 'texto'], ['forms/f/f.html', 1, 'texto']]);
  assert.deepEqual(indice.procurar('MEC_STG_X').usos.map((u) => [u.arquivo, u.linha]), [['workflow/diagrams/p.process', 2]]);
});

test('for each (extensão do Rhino) não impede de ler o arquivo', () => {
  const indice = new IndiceDoProjeto([arq('datasets/d.js', 'function f(cs) {\n  for each (c in cs) { x(); }\n  DatasetFactory.getDataset("dsA", null, [], null);\n}')]);
  assert.deepEqual(indice.procurar('dsA').usos.map((u) => u.tipo), ['chamada']);
});

test('getDataset com o nome em variável não dá para saber qual é: vira aviso com a linha', () => {
  const indice = new IndiceDoProjeto([arq('forms/f/consultas.js', 'var n = "dsA";\nDatasetFactory.getDataset(n, null, [], null);\nDatasetFactory.getDataset("dsB", null, [], null);\nDatasetFactory.getDataset(prefixo + "X", null, [], null);\nDatasetFactory.getDataset();')]);
  assert.deepEqual(indice.dinamicas(), [{ arquivo: 'forms/f/consultas.js', linha: 2 }, { arquivo: 'forms/f/consultas.js', linha: 4 }], 'variável e concatenação; texto literal e chamada sem argumento não contam');
  assert.equal(indice.procurar('dsA').usos.length, 1, 'o texto "dsA" da variável aparece como texto');
});

test('linha longa: o trecho é cortado em torno do nome', () => {
  const longa = `${'a'.repeat(200)} getDataset("dsA") ${'b'.repeat(200)}`;
  const t = new IndiceDoProjeto([arq('datasets/d.js', `var x = "${longa}";`)]).procurar('dsA').usos[0]!.trecho;
  assert.ok(t.length <= 145 && t.includes('dsA') && t.startsWith('…'));
});

test('em árvore: quem usa os datasets que usam o nome; ciclo e caminho repetido expandem uma vez; log e comentário não expandem', () => {
  const indice = new IndiceDoProjeto([
    arq('datasets/dsA.js', 'var S = "00.1.STG";'),
    arq('datasets/dsB.js', 'var S = "00.1.STG"; DatasetFactory.getDataset("dsA", null, [], null);'), // usa a sentença e dsA
    arq('datasets/dsC.js', 'DatasetFactory.getDataset("dsB", null, [], null); DatasetFactory.getDataset("dsA", null, [], null);'),
    arq('datasets/dsD.js', '// usa dsB\nlog.info("dsB");\nDatasetFactory.getDataset("dsC", null, [], null);'),
    arq('forms/f/main.js', 'DatasetFactory.getDataset("dsD", null, [], null);'),
    arq('workflow/scripts/p.servicetask1.js', 'DatasetFactory.getDataset("dsC", null, [], null);'),
  ]);
  const direto = usosEmArvore(indice, '00.1.STG', 1);
  assert.deepEqual(direto.usos.map((u) => u.arquivo), ['datasets/dsA.js', 'datasets/dsB.js']);
  assert.deepEqual(direto.indiretos, []);
  // Cada dataset é expandido uma vez, aninhado pelo primeiro caminho (análise de impacto: o conjunto afetado, sem repetir).
  const fundo = usosEmArvore(indice, '00.1.STG', 5);
  assert.deepEqual(fundo.indiretos.map((n) => n.nome), ['dsA']);
  const dsA = fundo.indiretos[0]!;
  assert.deepEqual(dsA.usos.map((u) => u.arquivo), ['datasets/dsB.js', 'datasets/dsC.js']);
  assert.deepEqual(dsA.indiretos.map((n) => n.nome), ['dsB'], 'dsC também chama dsA, mas entra uma vez só, por dsB');
  const dsB = dsA.indiretos[0]!;
  assert.deepEqual(dsB.indiretos.map((n) => n.nome), ['dsC']);
  const dsC = dsB.indiretos[0]!;
  assert.deepEqual(dsC.usos.map((u) => u.arquivo), ['datasets/dsD.js', 'workflow/scripts/p.servicetask1.js']);
  assert.deepEqual(dsC.indiretos.map((n) => n.nome), ['dsD']);
  assert.deepEqual(dsC.indiretos[0]!.usos.map((u) => u.arquivo), ['forms/f/main.js']);
  assert.deepEqual(usosEmArvore(indice, '00.1.STG', 3).indiretos[0]!.indiretos[0]!.indiretos, [], 'a profundidade limita');
  assert.equal(usosEmArvore(indice, 'dsB', 2).indiretos.length, 1, 'dsB: só dsC o chama como código; dsD só cita em comentário e log');
});

test('comando usages: lê a pasta, ignora o que é gerado, binário e oculto, e mostra o resumo por tipo', () => {
  const pasta = mkdtempSync(join(tmpdir(), 'usages-cli-'));
  const log = console.log, err = console.error;
  const saidas: string[] = [];
  const rodar = (...args: string[]): string => { saidas.length = 0; console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); }; console.error = () => {}; try { comandoUsages(args); } finally { console.log = log; console.error = err; } return saidas.join('\n'); };
  try {
    for (const d of ['datasets', 'workflow/scripts', 'workflow/.resources', 'node_modules/x', '.worktrees/y/datasets', 'forms/f']) mkdirSync(join(pasta, d), { recursive: true });
    writeFileSync(join(pasta, 'datasets', 'dsA.js'), 'log.error("### dsA - erro");\n');
    writeFileSync(join(pasta, 'workflow/scripts', 'p.servicetask1.js'), 'var a = DatasetFactory.getDataset("dsA", null, [], null);\n// dsA\nlog.info("dsA");\n');
    writeFileSync(join(pasta, 'workflow/.resources', 'p.ecm30.xml'), 'getDataset(&quot;dsA&quot;');
    writeFileSync(join(pasta, 'node_modules/x', 'i.js'), 'getDataset("dsA")');
    writeFileSync(join(pasta, '.worktrees/y/datasets', 'copia.js'), 'getDataset("dsA")');
    writeFileSync(join(pasta, 'forms/f', 'bin.js'), Buffer.concat([Buffer.from('getDataset("dsA")'), Buffer.from([0, 1, 2])]));
    const texto = rodar('dsA', pasta);
    assert.match(texto, /^dsA {2}\(definido em datasets\/dsA\.js\)\n {2}1 chamada, 1 mensagens de log ou erro, 1 comentários em 1 arquivo\(s\)\n {2}script de workflow\n/);
    assert.equal((texto.match(/workflow\/scripts\/p\.servicetask1\.js:\d/g) ?? []).length, 3, 'só o script de workflow aparece');
    assert.doesNotMatch(texto, /ecm30|node_modules|worktrees|bin\.js/);
    const soCodigo = rodar('dsA', pasta, '--so-codigo');
    assert.match(soCodigo, /\n {2}1 chamada em 1 arquivo\(s\)\n/);
    assert.doesNotMatch(soCodigo, /comentario|mensagem/);
    const json = JSON.parse(rodar('dsA', pasta, '--json')) as { nome: string; usos: unknown[]; arquivosLidos: number; chamadasDinamicas: unknown[] };
    assert.equal(json.nome, 'dsA');
    assert.equal(json.usos.length, 3);
    assert.equal(json.arquivosLidos, 2);
    assert.match(rodar('naoExiste', pasta), /nenhum uso de "naoExiste" em 2 arquivo\(s\)/);
    writeFileSync(join(pasta, 'datasets', 'dsD.js'), 'DatasetFactory.getDataset(nome, null, [], null);');
    assert.match(rodar('dsA', pasta), /aviso: 1 chamada\(s\) de getDataset com o nome em variável.*datasets\/dsD\.js:1/);
    for (const [args, padrao, codigo] of [[[], /uso: fluigctl usages/, 2], [['a b'], /sem espaços/, 2], [['dsA', join(pasta, 'nao-existe')], /não encontrei a pasta/, 3]] as const) {
      assert.throws(() => rodar(...args), (e) => e instanceof ErroFluigctl && e.codigo === codigo && padrao.test(e.message));
    }
  } finally {
    console.log = log; console.error = err;
    rmSync(pasta, { recursive: true, force: true });
  }
});
