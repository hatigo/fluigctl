import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { comandoLint } from '../src/commands/lint.js';
import { camposDoHtml, camposUsadosNoScript, conferirProcesso, pastaDoFormulario, type Leitor } from '../src/lint/campos.js';
import { conferirCamposNoDisco, processosDoProjeto } from '../src/lint/campos-disco.js';

const meta = (nome: string): Buffer => readFileSync(new URL(`./fixtures/studio/${nome}`, import.meta.url));
const REEMBOLSO = meta('formReembolso.metadata'); // documentId 676 e 902
const APROVACAO = meta('formAprovacaoMovimento.metadata'); // documentId 7 (homologação) e 6 (produção)

/** Um projeto em memória: caminho (com /) → texto ou bytes. */
function projeto(arquivos: Record<string, string | Buffer>): Leitor {
  const nomes = Object.keys(arquivos);
  return {
    texto: (c) => { const v = arquivos[c]; return typeof v === 'string' ? v : v?.toString('utf8'); },
    bytes: (c) => { const v = arquivos[c]; return v === undefined ? undefined : Buffer.from(v); },
    listar: (p) => [...new Set(nomes.filter((n) => n.startsWith(`${p}/`)).map((n) => n.slice(p.length + 1).split('/')[0]!))],
  };
}
const processo = (cardIndex: string): string => `<bpmn2:BpmnProcess id="p" name="p" cardIndex="${cardIndex}"/>`;
const html = (campos: string[]): string => `<form name="form">${campos.map((c) => `<input type="text" name="${c}">`).join('')}</form>`;

test('camposDoHtml: o name de input, select e textarea; o ___N de linha de tabela sai; comentário, botão e id não contam', () => {
  const h = '﻿<form><input name="a"><select name="b___3"></select><textarea name=" c "></textarea><button name="botao"></button><div id="so-id" name="div"></div>'
    + '<!-- <input name="comentado"> --><table><tr><td><input name="tabela___1"></td></tr></table><input type="radio" name="r"><input type="radio" name="r"></form>';
  assert.deepEqual([...camposDoHtml(h)].sort(), ['a', 'b', 'c', 'r', 'tabela']);
  assert.deepEqual([...camposDoHtml('')], []);
});

test('camposUsadosNoScript: getCardValue e setCardValue com texto literal, com ou sem hAPI, com a linha e a coluna', () => {
  const t = 'function s(a, m) {\n  var x = hAPI.getCardValue("campoA");\n  setCardValue("campoB", 1);\n  hAPI.getCardValue("WKNumProces");\n  hAPI.getCardValue("linha___7");\n  hAPI.setCardValue(nome, 1);\n  hAPI.getCardValue("a" + "b");\n  other.getCardValue("campoC");\n  hAPI.getCardValue("");\n  for each (c in cs) { hAPI.getCardValue("campoD"); }\n}\n';
  assert.deepEqual(camposUsadosNoScript(t), [
    { nome: 'campoA', linha: 2, coluna: 29 }, { nome: 'campoB', linha: 3, coluna: 16 }, { nome: 'linha', linha: 5, coluna: 21 }, { nome: 'campoC', linha: 8, coluna: 22 }, { nome: 'campoD', linha: 10, coluna: 42 },
  ]);
  assert.deepEqual(camposUsadosNoScript('isto não é javascript {{'), [], 'script que não parseia: nada a dizer aqui (o lint já acusa a sintaxe)');
});

test('pastaDoFormulario: o documentId de qualquer exportação do .metadata, o nome da pasta, e nunca um palpite', () => {
  const l = projeto({ 'forms/formReembolso/.metadata': REEMBOLSO, 'forms/formAprovacaoMovimento/.metadata': APROVACAO, 'forms/formSolo/a.html': html(['x']), 'forms/copia/.metadata': REEMBOLSO });
  assert.equal(pastaDoFormulario(l, 'forms', '6'), 'formAprovacaoMovimento', 'o id de produção (a segunda exportação) também liga');
  assert.equal(pastaDoFormulario(l, 'forms', '7'), 'formAprovacaoMovimento');
  assert.equal(pastaDoFormulario(l, 'forms', '902'), undefined, 'duas pastas com o mesmo documentId: ambíguo, não se escolhe');
  assert.equal(pastaDoFormulario(l, 'forms', '12345'), undefined, 'nenhuma pasta tem esse id');
  assert.equal(pastaDoFormulario(l, 'forms', 'formSolo'), 'formSolo', 'cardIndex por nome');
  assert.equal(pastaDoFormulario(l, 'forms', 'naoExiste'), undefined);
});

test('conferirProcesso: avisa o campo que o formulário não tem, a diferença só de caixa, e o campo só em comentário', () => {
  const l = projeto({
    'workflow/diagrams/aprov.process': processo('6'),
    'workflow/scripts/aprov.servicetask1.js': 'function servicetask1() {\n  hAPI.getCardValue("valorTotal");\n  hAPI.getCardValue("valortotal");\n  hAPI.setCardValue("campoFantasma", "x");\n  hAPI.getCardValue("soNoComentario");\n  hAPI.getCardValue("WKUser");\n}',
    'workflow/scripts/outro.servicetask1.js': 'hAPI.getCardValue("naoEDesteProcesso");',
    'forms/formAprovacaoMovimento/.metadata': APROVACAO,
    'forms/formAprovacaoMovimento/f.html': `${html(['valorTotal', 'linha___1'])}<!-- <input name="soNoComentario"> -->`,
    'forms/formAprovacaoMovimento/events/validateForm.js': 'x',
  });
  const r = conferirProcesso(l, 'workflow/diagrams/aprov.process');
  assert.equal(r.pastaDoForm, 'formAprovacaoMovimento');
  assert.deepEqual(r.scripts, ['workflow/scripts/aprov.servicetask1.js'], 'só os scripts com o prefixo do .process');
  assert.deepEqual(r.achados.map((a) => [a.linha, a.regra, a.severidade]), [[3, 'campo-inexistente', 'aviso'], [4, 'campo-inexistente', 'aviso'], [5, 'campo-inexistente', 'aviso']]);
  assert.match(r.achados[0]!.mensagem, /"valortotal" não é campo do formulário formAprovacaoMovimento; só difere na caixa de "valorTotal"/);
  assert.match(r.achados[1]!.mensagem, /"campoFantasma" não é campo do formulário .*getCardValue devolve vazio e setCardValue grava num campo que ninguém lê/);
  assert.ok(r.achados.every((a) => a.processo === 'workflow/diagrams/aprov.process' && a.arquivo === 'workflow/scripts/aprov.servicetask1.js'));
});

test('conferirProcesso: sem ligação certa não se confere nada (formulário sem .metadata, id desconhecido, formulário sem campo, sem script)', () => {
  const scripts = { 'workflow/scripts/p.servicetask1.js': 'hAPI.getCardValue("x");' };
  const nada = (arquivos: Record<string, string | Buffer>) => conferirProcesso(projeto(arquivos), 'workflow/diagrams/p.process').achados;
  assert.deepEqual(nada({ 'workflow/diagrams/p.process': processo('999'), ...scripts, 'forms/formAprovacaoMovimento/.metadata': APROVACAO, 'forms/formAprovacaoMovimento/f.html': html(['y']) }), []);
  assert.deepEqual(nada({ 'workflow/diagrams/p.process': processo('6'), ...scripts, 'forms/f/f.html': html(['y']) }), [], 'sem .metadata, o id não liga a nenhuma pasta');
  assert.deepEqual(nada({ 'workflow/diagrams/p.process': processo('6'), ...scripts, 'forms/formAprovacaoMovimento/.metadata': APROVACAO }), [], 'pasta sem HTML: nada a concluir');
  assert.deepEqual(nada({ 'workflow/diagrams/p.process': '<bpmn2:BpmnProcess id="p"/>', ...scripts }), [], '.process sem cardIndex');
  assert.deepEqual(nada({ 'workflow/diagrams/p.process': processo('6'), 'forms/formAprovacaoMovimento/.metadata': APROVACAO, 'forms/formAprovacaoMovimento/f.html': html(['y']) }), [], 'processo sem scripts');
});

test('conferirProcesso: um projeto dentro de uma subpasta usa os forms e scripts dele', () => {
  const l = projeto({
    'cliente/workflow/diagrams/p.process': processo('formX'), 'cliente/workflow/scripts/p.servicetask1.js': 'hAPI.getCardValue("a"); hAPI.getCardValue("b");',
    'cliente/forms/formX/f.html': html(['a']), 'forms/formX/f.html': html(['a', 'b']),
  });
  assert.deepEqual(conferirProcesso(l, 'cliente/workflow/diagrams/p.process').achados.map((a) => a.mensagem.slice(0, 20)), ['"b" não é campo do f']);
});

test('no disco: só os processos que o escopo toca (o .process, um script ou um arquivo do formulário), com o caminho absoluto', () => {
  const raiz = mkdtempSync(join(tmpdir(), 'lintcampos-'));
  try {
    const escreve = (c: string, t: string | Buffer) => { mkdirSync(join(raiz, c, '..'), { recursive: true }); writeFileSync(join(raiz, c), t); };
    escreve('workflow/diagrams/aprov.process', processo('6')); escreve('workflow/scripts/aprov.servicetask1.js', 'hAPI.getCardValue("fantasma");');
    escreve('workflow/diagrams/outro.process', processo('7')); escreve('workflow/scripts/outro.servicetask1.js', 'hAPI.getCardValue("tambemFantasma");');
    escreve('forms/formAprovacaoMovimento/.metadata', APROVACAO); escreve('forms/formAprovacaoMovimento/f.html', html(['real']));
    escreve('.worktrees/x/workflow/diagrams/copia.process', processo('6'));
    assert.deepEqual(processosDoProjeto(raiz), ['workflow/diagrams/aprov.process', 'workflow/diagrams/outro.process'], 'pastas ocultas ficam de fora');
    const todos = conferirCamposNoDisco(raiz);
    assert.equal(todos.processos, 2);
    assert.deepEqual(todos.achados.map((a) => a.arquivo).sort(), [join(raiz, 'workflow/scripts/aprov.servicetask1.js'), join(raiz, 'workflow/scripts/outro.servicetask1.js')]);
    // os dois processos usam o mesmo formulário (6 e 7 são do mesmo .metadata): mexer no HTML põe os dois no escopo
    assert.equal(conferirCamposNoDisco(raiz, new Set([resolve(raiz, 'forms/formAprovacaoMovimento/f.html')])).achados.length, 2);
    assert.deepEqual(conferirCamposNoDisco(raiz, new Set([resolve(raiz, 'workflow/scripts/aprov.servicetask1.js')])).achados.map((a) => a.mensagem.slice(0, 12)), ['"fantasma" n']);
    assert.deepEqual(conferirCamposNoDisco(raiz, new Set([resolve(raiz, 'datasets/dsX.js')])).achados, []);
  } finally { rmSync(raiz, { recursive: true, force: true }); }
});

test('comando lint: o campo inexistente aparece como aviso, com a linha do script, e o --changed olha o processo do script alterado', () => {
  const raiz = mkdtempSync(join(tmpdir(), 'lintcampos2-'));
  const anterior = process.cwd(), log = console.log, err = console.error;
  const saidas: string[] = [];
  try {
    const escreve = (c: string, t: string | Buffer) => { mkdirSync(join(raiz, c, '..'), { recursive: true }); writeFileSync(join(raiz, c), t); };
    escreve('workflow/diagrams/aprov.process', processo('6')); escreve('workflow/scripts/aprov.servicetask1.js', 'function s() {\n  hAPI.getCardValue("fantasma");\n}');
    escreve('forms/formAprovacaoMovimento/.metadata', APROVACAO); escreve('forms/formAprovacaoMovimento/f.html', html(['real']));
    process.chdir(raiz);
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); }; console.error = () => {};
    process.exitCode = undefined;
    comandoLint(['workflow/scripts']);
    assert.ok(saidas.some((l) => /^workflow\/scripts\/aprov\.servicetask1\.js:2:21 {2}aviso {2}campo-inexistente {2}"fantasma" não é campo do formulário formAprovacaoMovimento/.test(l)), saidas.join('\n'));
    assert.equal(process.exitCode, undefined, 'é aviso: não faz o lint sair com 1');
    saidas.length = 0;
    comandoLint(['forms']);
    assert.ok(saidas.some((l) => /campo-inexistente/.test(l)), 'mexer no formulário põe o processo dele no escopo');
    saidas.length = 0;
    comandoLint(['--regras']);
    assert.ok(saidas.some((l) => l.startsWith('campo-inexistente')));
  } finally { process.chdir(anterior); console.log = log; console.error = err; process.exitCode = undefined; rmSync(raiz, { recursive: true, force: true }); }
});
