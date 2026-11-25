import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { comandoLint } from '../src/commands/lint.js';
import { classeDoArquivo, lintarArquivo, REGRAS } from '../src/lint/lint.js';

const regras = (caminho: string, texto: string): string[] => lintarArquivo(caminho, texto).map((a) => a.regra);
const ds = 'datasets/dsFoo.js';

test('classeDoArquivo: o que roda no servidor, o que roda no navegador e o que fica de fora', () => {
  for (const c of ['datasets/dsA.js', 'datasets/solicitação de compras/dsA.js', 'forms/formA/events/displayFields.js', 'forms/001 - formB/events/validateForm.js', 'events/afterProcessCreate.js', 'mechanisms/MEC_STG_X.js', 'workflow/scripts/p.servicetask1.js']) assert.equal(classeDoArquivo(c), 'rhino', c);
  assert.equal(classeDoArquivo('forms/formA/main.js'), 'cliente');
  assert.equal(classeDoArquivo('forms/formA/formA.html'), 'html');
  for (const c of ['wcm/widget/w/src/main/webapp/resources/js/app.js', 'forms/formA/lib.min.js', 'node_modules/x/datasets/a.js', 'README.md', 'sentencas/a.sql', 'pagina.html']) assert.equal(classeDoArquivo(c), undefined, c);
  assert.equal(classeDoArquivo('workflow/diagrams/p.process'), 'diagrama');
  assert.equal(classeDoArquivo('node_modules/x/p.process'), undefined);
});

test('ES5: cada sintaxe posterior ao ES5 vira um erro com linha e coluna, e o código ES5 passa limpo', () => {
  const moderno: Array<[string, string]> = [
    ['var f = (a) => a;', 'função de seta'], ['var s = `a${1}`;', 'template string'],
    ['var {a} = o;', 'destructuring'], ['var [a] = o;', 'destructuring'], ['f(...xs);', 'spread/rest'], ['function f(a = 1) {}', 'valor padrão'],
    ['for (var x of xs) {}', 'for...of'], ['class A {}', 'class'], ['async function f() {}', 'async'], ['var o = a?.b;', 'encadeamento opcional'],
    ['var o = a ?? b;', 'coalescência nula'], ['var o = 2 ** 3;', 'operador **'], ['var o = {a};', 'propriedade abreviada'], ['var o = {[k]: 1};', 'propriedade abreviada'],
    ['var o = {m() {}};', 'propriedade abreviada'], ['function* g() {}', 'generator'],
  ];
  for (const [codigo, trecho] of moderno) {
    const achados = lintarArquivo(ds, `\n  ${codigo}\n`).filter((a) => a.regra === 'es5-sintaxe');
    assert.ok(achados.length >= 1, `${codigo} devia ser recusado`);
    assert.equal(achados[0]!.severidade, 'erro');
    assert.equal(achados[0]!.linha, 2, codigo);
    assert.ok(achados[0]!.mensagem.includes(trecho), `${codigo}: ${achados[0]!.mensagem}`);
  }
  const es5 = `function createDataset(fields, constraints) {\n  var ds = DatasetBuilder.newDataset();\n  for (var i = 0; i < 3; i++) { ds.addColumn("C" + i); }\n  var o = { a: 1, get b() { return 2; } };\n  try { return ds; } catch (e) { log.error(String(e)); return ds; }\n}\n`;
  assert.deepEqual(lintarArquivo(ds, es5), []);
});

test('let é permitido; const é só aviso de convenção; var passa limpo', () => {
  assert.deepEqual(regras(ds, 'let x = 1;\nfor (let i = 0; i < 3; i++) { let y = i; }\n'), []);
  const c = lintarArquivo(ds, '\n  const x = 1;\n');
  assert.deepEqual(c.map((a) => [a.regra, a.severidade, a.linha]), [['convencao-const', 'aviso', 2]]);
  assert.match(c[0]!.mensagem, /prefira let ou var.*laço/);
  assert.deepEqual(regras(ds, 'const a = 1; const b = 2;'), ['convencao-const', 'convencao-const']);
  assert.deepEqual(regras(ds, 'var x = 1;'), []);
  assert.deepEqual(regras('forms/formA/main.js', 'const x = 1;'), [], 'no navegador, const vale');
});

test('const dentro de laço é erro (o Rhino guarda o valor da primeira iteração); fora do laço e dentro de uma função do laço é só aviso', () => {
  const lacos = [
    'for (var i = 0; i < 3; i++) {\n  const x = i;\n}', 'for (var k in o) {\n  const x = k;\n}', 'while (a) {\n  const x = 1;\n}', 'do {\n  const x = 1;\n} while (a);',
    'for (var i = 0; i < 3; i++) {\n  if (a) {\n    const x = i;\n  }\n}', 'for (const i = 0; i < 3; i++) {}', 'for (var i = 0; i < 3; i++) switch (i) {\n  case 1:\n    const x = i;\n}',
  ];
  for (const codigo of lacos) {
    const achados = lintarArquivo(ds, codigo);
    assert.ok(achados.some((a) => a.regra === 'const-em-laco' && a.severidade === 'erro'), `devia ser const-em-laco: ${codigo}`);
    assert.ok(!achados.some((a) => a.regra === 'convencao-const'), codigo);
  }
  assert.match(lintarArquivo(ds, 'while (a) {\n  const x = 1;\n}')[0]!.mensagem, /const dentro de laço.*primeira iteração.*use let ou var/);
  // Uma função no meio dá escopo próprio a cada chamada: não é o caso do laço.
  assert.deepEqual(regras(ds, 'for (var i = 0; i < 3; i++) {\n  var f = function () {\n    const x = 1;\n  };\n}'), ['convencao-const']);
  assert.deepEqual(regras(ds, 'const a = 1;\nfunction f() {\n  const b = 2;\n}'), ['convencao-const', 'convencao-const']);
  assert.deepEqual(regras(ds, 'for (var i = 0; i < 3; i++) {\n  let y = i;\n}'), [], 'let em laço é o jeito certo');
  assert.deepEqual(regras('forms/formA/main.js', 'for (var i = 0; i < 3; i++) {\n  const x = i;\n}'), [], 'no navegador, const em laço vale');
});

test('um destructuring é um achado só, não um por propriedade nem por valor padrão', () => {
  assert.equal(lintarArquivo(ds, 'var {a, b = 2} = o;').filter((a) => a.regra === 'es5-sintaxe').length, 1);
});

test('for each é extensão do Rhino que o Fluig executa: não é erro, e as outras regras continuam valendo', () => {
  assert.deepEqual(regras(ds, 'function f(cs) {\n  for each (c in cs) { x(c); }\n}\n'), []);
  assert.deepEqual(regras(ds, 'for each(c in cs) { var f = (a) => a; }'), ['es5-sintaxe']);
});

test('JavaScript inválido é erro de sintaxe; let/const repetido é aviso próprio e diz que as outras regras não rodaram', () => {
  const a = lintarArquivo(ds, '<xml><a/></xml>');
  assert.deepEqual(a.map((x) => [x.regra, x.severidade, x.linha]), [['sintaxe', 'erro', 1]]);
  const b = lintarArquivo(ds, 'let a = 1;\nlet a = 2;\n');
  assert.deepEqual(b.map((x) => [x.regra, x.severidade, x.linha]), [['declaracao-repetida', 'aviso', 2]]);
  assert.match(b[0]!.mensagem, /duas vezes no mesmo escopo.*as outras regras não rodaram/);
});

test('JS de formulário no navegador pode ser moderno: o ES5 vale só no servidor', () => {
  assert.deepEqual(regras('forms/formA/main.js', 'const f = (a) => `${a}`;\nlet {x} = o;\n'), []);
  assert.deepEqual(regras('forms/formA/events/displayFields.js', 'var f = (a) => a;\n'), ['es5-sintaxe']);
});

test('forEach no servidor é aviso de convenção, não erro', () => {
  const a = lintarArquivo(ds, 'xs.forEach(function (x) { f(x); });');
  assert.deepEqual(a.map((x) => [x.regra, x.severidade]), [['convencao-forEach', 'aviso']]);
  assert.deepEqual(regras('forms/formA/main.js', 'xs.forEach(function (x) { f(x); });'), []);
});

test('campo desabilitado: setEnabled(false), prop/attr disabled no JS do formulário e <input disabled> no HTML', () => {
  assert.deepEqual(regras('forms/formA/events/enableFields.js', 'function enableFields(form) { form.setEnabled(false); form.setEnabled(true); }'), ['campo-desabilitado']);
  assert.deepEqual(regras('forms/formA/main.js', '$("#a").prop("disabled", true);\n$("#b").attr("disabled", "disabled");\n$("#c").prop("disabled", false);\n$("#d").prop("readonly", true);'), ['campo-desabilitado', 'campo-desabilitado']);
  const html = '<form name="form">\n  <input type="text" name="a" disabled>\n  <select name="b" disabled="disabled"></select>\n  <textarea disabled></textarea>\n  <input name="c" readonly>\n  <button disabled>Enviar</button>\n  <select name="d"><option disabled>-</option></select>\n</form>';
  const a = lintarArquivo('forms/formA/formA.html', html);
  assert.deepEqual(a.map((x) => [x.regra, x.severidade, x.linha]), [['campo-desabilitado', 'erro', 2], ['campo-desabilitado', 'erro', 3], ['campo-desabilitado', 'erro', 4]]);
  assert.match(a[0]!.mensagem, /<input disabled>/);
});

test('GED: docAPI.createDocument e docAPI.createFolder são erro no servidor; o SOAP e outros métodos do docAPI passam', () => {
  const codigo = 'function f() {\n  var d = docAPI.createDocument(dto, arquivos, null, null, null);\n  docAPI.createFolder(dto, null, null);\n}';
  const achados = lintarArquivo(ds, codigo);
  assert.deepEqual(achados.map((a) => [a.regra, a.severidade, a.linha]), [['ged-por-docapi', 'erro', 2], ['ged-por-docapi', 'erro', 3]]);
  assert.match(achados[0]!.mensagem, /ECMDocumentService/);
  assert.match(achados[1]!.mensagem, /ECMFolderService/);
  assert.deepEqual(regras(ds, 'var f = docAPI.copyDocumentToUploadArea(1, 1000);\nvar g = docAPI.newDocumentDto();\nws.createSimpleDocument(a);\nother.createDocument(b);'), []);
});

test('interruptor de teste ligado é erro; desligado não', () => {
  assert.deepEqual(regras(ds, 'var USAR_STUB = true;\nvar MODO_TESTE = false;\nMODO_DEBUG = true;\nvar OUTRA = true;'), ['interruptor-de-teste', 'interruptor-de-teste']);
  assert.equal(lintarArquivo('forms/formA/main.js', 'var MODO_TESTE = true;')[0]?.regra, 'interruptor-de-teste');
});

test('getConstraintValue com valor padrão literal é aviso; sem padrão ou com padrão vazio, não', () => {
  const a = lintarArquivo(ds, 'var a = getConstraintValue(c, "IDMOV", "459741");\nvar b = getConstraintValue(c, "IDMOV");\nvar d = getConstraintValue(c, "X", "");\nvar e = getConstraintValue(c, "Y", v);');
  assert.deepEqual(a.map((x) => [x.regra, x.severidade, x.linha]), [['default-fixo', 'aviso', 1]]);
});

test('service task vazia: aviso só quando não tem comando nem comentário', () => {
  const p = 'workflow/scripts/p.servicetask39.js';
  assert.deepEqual(regras(p, 'function servicetask39(attempt, message) {}'), ['service-task-vazia']);
  assert.deepEqual(regras(p, 'function servicetask39(attempt, message) {\n  // pendente: integrar com o RM (SC 1234)\n}'), []);
  assert.deepEqual(regras(p, 'function servicetask39(attempt, message) { log.info("x"); }'), []);
  assert.deepEqual(regras(p, 'function auxiliar() {}'), []);
});

test('evento que lança fora de try/catch: aviso; dentro do try, não; no catch, sim; função aninhada não conta', () => {
  const ev = 'events/afterProcessCreate.js';
  assert.deepEqual(regras(ev, 'function afterProcessCreate(id) {\n  throw "x";\n}'), ['evento-lanca']);
  assert.deepEqual(regras(ev, 'function afterProcessCreate(id) {\n  try { throw "x"; } catch (e) { log.error(String(e)); }\n}'), []);
  assert.deepEqual(regras(ev, 'function afterProcessCreate(id) {\n  try { f(); } catch (e) { throw e; }\n}'), ['evento-lanca']);
  assert.deepEqual(regras(ev, 'function afterProcessCreate(id) {\n  try { f(); } finally { throw "x"; }\n}'), ['evento-lanca']);
  assert.deepEqual(regras(ev, 'function afterProcessCreate(id) {\n  var g = function () { throw "x"; };\n}'), []);
  assert.deepEqual(regras('workflow/scripts/p.servicetask1.js', 'function servicetask1(a, m) {\n  throw "mensagem para o suporte";\n}'), [], 'a service task lança de propósito');
  const d = lintarArquivo(ds, 'function createDataset(f, c) {\n  throw "x";\n}');
  assert.match(d[0]!.mensagem, /STATUS=ERROR e MESSAGE/);
});

test('credencial no código é aviso, e a mensagem não repete o valor', () => {
  const segredo = 'S3gred0-Muito-Secreto';
  const a = lintarArquivo(ds, `var password = "${segredo}";\nvar o = { token: "${segredo}" };\nvar senha = "";\nvar token = obter();\nvar nome = "${segredo}";`);
  assert.deepEqual(a.map((x) => [x.regra, x.linha]), [['credencial-no-codigo', 1], ['credencial-no-codigo', 2]]);
  assert.ok(a.every((x) => !x.mensagem.includes(segredo)));
});

test('todas as regras que o lint emite estão listadas em REGRAS', () => {
  const ids = new Set(REGRAS.map((r) => r.id));
  assert.equal(ids.size, REGRAS.length);
  for (const id of ['sintaxe', 'es5-sintaxe', 'diagrama-estrutura', 'diagrama-padrao', 'const-em-laco', 'convencao-const', 'declaracao-repetida', 'convencao-forEach', 'campo-desabilitado', 'interruptor-de-teste', 'default-fixo', 'service-task-vazia', 'evento-lanca', 'credencial-no-codigo']) assert.ok(ids.has(id), id);
});

test('comando lint: confere a pasta, ignora pastas ocultas, sai com 1 com erro e aceita --changed no git', () => {
  const pasta = mkdtempSync(join(tmpdir(), 'lint-cli-'));
  const anterior = process.cwd();
  const saidas: string[] = [], erros: string[] = [];
  const log = console.log, err = console.error;
  const rodar = (...args: string[]): number | undefined => {
    saidas.length = 0; erros.length = 0; process.exitCode = undefined;
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    console.error = (...p: unknown[]) => { erros.push(p.join(' ')); };
    try { comandoLint(args); } finally { console.log = log; console.error = err; }
    const codigo = process.exitCode as number | undefined;
    process.exitCode = undefined;
    return codigo;
  };
  try {
    mkdirSync(join(pasta, 'datasets'), { recursive: true });
    mkdirSync(join(pasta, '.worktrees', 'x', 'datasets'), { recursive: true });
    mkdirSync(join(pasta, 'forms', 'formA'), { recursive: true });
    writeFileSync(join(pasta, 'datasets', 'dsA.js'), 'function createDataset() {\n  var x = (a) => a;\n}\n');
    writeFileSync(join(pasta, 'datasets', 'dsOk.js'), 'function createDataset() { try { return 1; } catch (e) { return 2; } }\n');
    writeFileSync(join(pasta, '.worktrees', 'x', 'datasets', 'dsCopia.js'), 'var y = (a) => a;\n');
    writeFileSync(join(pasta, 'forms', 'formA', 'main.js'), 'const f = () => 1;\n');
    process.chdir(pasta);
    assert.equal(rodar(), 1);
    assert.equal(saidas.length, 1);
    assert.match(saidas[0]!, /^datasets\/dsA\.js:2:11  erro  es5-sintaxe  função de seta /);
    assert.match(erros[0]!, /^3 arquivo\(s\) conferido\(s\): 1 erro\(s\), 0 aviso\(s\) — es5-sintaxe 1$/);
    assert.equal(rodar('datasets/dsOk.js'), undefined, 'arquivo limpo sai com 0');
    assert.equal(rodar('--json', 'datasets/dsOk.js'), undefined);
    assert.deepEqual(JSON.parse(saidas[0]!), { conferidos: 1, erros: 0, avisos: 0, achados: [] });
    writeFileSync(join(pasta, 'datasets', 'dsW.js'), 'xs.forEach(function (x) {});\n');
    assert.equal(rodar('datasets/dsW.js'), undefined, 'aviso sozinho sai com 0');
    assert.equal(rodar('--strict', 'datasets/dsW.js'), 1, 'e sai com 1 com --strict');
    assert.throws(() => rodar('nao-existe'), /não encontrei/);
    assert.throws(() => rodar('--since', 'HEAD'), /--since vale só com --changed/);
    assert.throws(() => rodar('--changed', 'datasets'), /não os dois/);
    rodar('--regras');
    assert.equal(saidas.length, REGRAS.length);
    // --changed: só o que o git alterou.
    const git = (...a: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: pasta, encoding: 'utf8' });
    git('init', '-q'); git('add', '.'); git('commit', '-q', '-m', 'base');
    assert.equal(rodar('--changed'), undefined, 'nada alterado: nada a conferir');
    assert.match(erros[0]!, /^0 arquivo\(s\) conferido\(s\)/);
    writeFileSync(join(pasta, 'datasets', 'dsOk.js'), 'var z = (a) => a;\n');
    assert.equal(rodar('--changed'), 1);
    assert.match(saidas[0]!, /^datasets\/dsOk\.js:1:9  erro  es5-sintaxe/);
    assert.equal(saidas.length, 1, 'dsA.js tem erro mas não mudou');
  } finally {
    process.chdir(anterior);
    console.log = log; console.error = err;
    rmSync(pasta, { recursive: true, force: true });
  }
});

const diagrama = (nome: string): string => readFileSync(fileURLToPath(new URL(`./fixtures/diagrams/${nome}`, import.meta.url)), 'latin1');

test('diagrama: o que passa no diagram check passa limpo no lint; estrutura quebrada é erro com a linha do elemento; padrão vira aviso', () => {
  const CONTRATACAO = diagrama('contratacao.process');
  const caminho = 'workflow/diagrams/contratacao.process';
  assert.deepEqual(lintarArquivo(caminho, CONTRATACAO), []);

  // estrutura: um fluxo do modelo sem desenho é erro (o Studio abre em branco ou quebra)
  const estrutura = lintarArquivo('workflow/diagrams/processoFase1.process', diagrama('processoFase1.process')).filter((a) => a.regra === 'diagrama-estrutura');
  const semDesenho = estrutura.filter((a) => /SequenceFlow sem desenho/.test(a.mensagem));
  assert.ok(semDesenho.length > 0 && semDesenho.every((a) => a.severidade === 'erro'));
  assert.ok(semDesenho.every((a) => a.linha > 1 && a.mensagem.startsWith('[')), 'a linha é a do elemento (id="...") e a mensagem diz qual');

  // padrão: a service task sem evento de erro é aviso, porque o lint não recebe o --except
  const semPai = CONTRATACAO.replace(/\s*parentTask="[^"]*"/, '').replace(/\s*sequenceAttached="[^"]*"/, '');
  const padrao = lintarArquivo(caminho, semPai).filter((a) => a.regra === 'diagrama-padrao');
  assert.ok(padrao.length > 0, 'achou o desvio de padrão');
  assert.ok(padrao.every((a) => a.severidade === 'aviso'), 'padrão é sempre aviso no lint');

  // não é um diagrama: não lança, vira erro
  const lixo = lintarArquivo(caminho, 'isto nao e um diagrama');
  assert.ok(lixo.length > 0 && lixo.every((a) => a.regra === 'diagrama-estrutura'));
});

test('retorno-ignorado: o resultado de dsSetCardValue descartado, direto ou por uma função do arquivo, vira aviso; lido, não', () => {
  const direto = 'function createDataset() {\n  DatasetFactory.getDataset("dsSetCardValue", null, [], null);\n}';
  const achados = lintarArquivo(ds, direto).filter((a) => a.regra === 'retorno-ignorado');
  assert.deepEqual(achados.map((a) => [a.linha, a.severidade]), [[2, 'aviso']]);
  assert.match(achados[0]!.mensagem, /o retorno de dsSetCardValue é descartado: esse dataset nunca lança erro/);
  const porFuncao = [
    'function setCardValue(documentId, fieldName, fieldValue) {',
    '  var c1 = DatasetFactory.createConstraint("documentid", documentId, documentId, ConstraintType.MUST);',
    '  var result = DatasetFactory.getDataset("dsSetCardValue", null, [c1], null);',
    '  return result;',
    '}',
    'function gravar(id) {',
    '  setCardValue(id, "idmovDestino", "1");',
    '  var r = setCardValue(id, "outro", "2");',
    '  if (r.getValue(0, "result") != "success") { return false; }',
    '}',
  ].join('\n');
  const ach2 = lintarArquivo(ds, porFuncao).filter((a) => a.regra === 'retorno-ignorado');
  assert.deepEqual(ach2.map((a) => a.linha), [7], 'só a chamada que descarta; a que guarda o retorno passa');
  assert.match(ach2[0]!.mensagem, /\(setCardValue devolve o resultado dele\)/);
  const retornoDireto = 'function setCardValue(d, f, v) {\n  return DatasetFactory.getDataset("dsSetCardValue", null, [], null);\n}\nfunction g() {\n  setCardValue(1, "a", "b");\n}';
  assert.deepEqual(lintarArquivo(ds, retornoDireto).filter((a) => a.regra === 'retorno-ignorado').map((a) => a.linha), [5], 'return direto também conta');
  for (const limpo of ['function f() {\n  var r = DatasetFactory.getDataset("dsSetCardValue", null, [], null);\n  return r.rowsCount;\n}', 'function f() {\n  DatasetFactory.getDataset("dsOutro", null, [], null);\n}', 'function setCardValue() { return 1; }\nfunction g() { setCardValue(); }']) {
    assert.deepEqual(lintarArquivo(ds, limpo).filter((a) => a.regra === 'retorno-ignorado'), [], limpo);
  }
  assert.deepEqual(lintarArquivo('forms/f/main.js', direto).filter((a) => a.regra === 'retorno-ignorado'), [], 'só vale no código do servidor');
  assert.ok(REGRAS.some((r) => r.id === 'retorno-ignorado'));
});

test('console-no-servidor: erro em Rhino, permitido no navegador ou quando console é declarado localmente', () => {
  const ach = lintarArquivo(ds, 'function createDataset() {\n  console.log("x");\n  console.error("y");\n}');
  assert.deepEqual(ach.map((a) => [a.regra, a.severidade, a.linha]), [['console-no-servidor', 'erro', 2], ['console-no-servidor', 'erro', 3]]);
  assert.match(ach[0]!.mensagem, /log\.info/);
  assert.deepEqual(lintarArquivo('forms/f/main.js', 'console.log("no navegador pode");'), []);
  assert.deepEqual(lintarArquivo(ds, 'var console = { log: function () {} };\nconsole.log("polyfill");'), []);
  assert.ok(REGRAS.some((r) => r.id === 'console-no-servidor'));
});

test('assinatura-evento: avisa parâmetros extras ou fora de ordem em eventos do Fluig; assinaturas válidas passam', () => {
  const extra = lintarArquivo('forms/f/events/validateForm.js', 'function validateForm(form, customHTML) {\n  return true;\n}');
  assert.deepEqual(extra.map((a) => [a.regra, a.severidade]), [['assinatura-evento', 'aviso']]);
  assert.match(extra[0]!.mensagem, /máximo 1 parâmetro/);

  const trocado1 = lintarArquivo('forms/f/events/displayFields.js', 'function displayFields(customHTML, form) {}');
  assert.deepEqual(trocado1.map((a) => a.regra), ['assinatura-evento']);
  assert.match(trocado1[0]!.mensagem, /displayFields\(form, customHTML\)/);

  const trocado2 = lintarArquivo('workflow/scripts/p.servicetask12.js', 'function servicetask12(message, attempt) { log.info(message); }');
  assert.deepEqual(trocado2.map((a) => a.regra), ['assinatura-evento']);

  assert.deepEqual(lintarArquivo('forms/f/events/displayFields.js', 'function displayFields(form, customHTML) {}'), []);
  assert.deepEqual(lintarArquivo('forms/f/events/validateForm.js', 'function validateForm(form) {}'), []);
  assert.deepEqual(lintarArquivo('workflow/scripts/p.beforeTaskSave.js', 'function beforeTaskSave(colleagueId, nextSequenceId, userList) {}'), []);
  assert.ok(REGRAS.some((r) => r.id === 'assinatura-evento'));
});

test('colleague-sem-filtro: getDataset de colleague/colleagueGroup sem constraints vira aviso; filtrado passa', () => {
  const codigo = [
    'function createDataset() {',
    '  var a = DatasetFactory.getDataset("colleague", null, null, null);',
    '  var b = DatasetFactory.getDataset("colleague", null, [], null);',
    '  var c = DatasetFactory.getDataset("colleagueGroup");',
    '  var d = DatasetFactory.getDataset("colleague", null, [c1], null);',
    '  var e = DatasetFactory.getDataset("colleague", null, filtros, null);',
    '  var f = DatasetFactory.getDataset("dsOutro", null, null, null);',
    '}',
  ].join('\n');
  const ach = lintarArquivo(ds, codigo).filter((a) => a.regra === 'colleague-sem-filtro');
  assert.deepEqual(ach.map((a) => [a.linha, a.severidade]), [[2, 'aviso'], [3, 'aviso'], [4, 'aviso']]);
  assert.deepEqual(lintarArquivo('forms/f/main.js', 'DatasetFactory.getDataset("colleague", null, null, null);'), []);
  assert.ok(REGRAS.some((r) => r.id === 'colleague-sem-filtro'));
});
