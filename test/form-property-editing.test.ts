import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyPropertyChanges, catalogFormProperties, mappableStartOffsets, markRenderedCopy, parseChanges, SafeFormEditor,
  type FormCatalog, type FormElement, type PropertyChange,
} from '../src/form/property-editing.js';

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
function fixture(html: string): string { const d = mkdtempSync(join(tmpdir(), 'form-edit-')); const f = join(d, 'form.html'); writeFileSync(f, html); return f; }
function element(c: FormCatalog, pred: (e: FormElement) => boolean): FormElement { const e = c.elements.find(pred); assert.ok(e, 'elemento esperado no catálogo'); return e; }
function prop(e: FormElement, name: string) { const p = e.properties.find((x) => x.name === name); assert.ok(p, `propriedade ${name}`); return p; }
function catalogOf(html: string): FormCatalog { return catalogFormProperties(fixture(html)); }
function change(html: string, pick: (e: FormElement) => boolean, property: PropertyChange['property'], value: PropertyChange['value']): string {
  return applyPropertyChanges(html, [{ identity: element(catalogOf(html), pick).identity, property, value }]);
}

const DOC = `<!DOCTYPE html>
<html><head><script src="main.js"></script><script>function f(){}</script></head>
<body>
<!-- preserve -->
<form name="f">
<div class="row"><div class="col-md-6"><label for="nome">
  Nome
</label><input name="nome" id="nome" placeholder='antigo' class="form-control"></div></div>
<select name="tipo" required><option value="">Selecione</option><option value="a">Alfa</option></select>
<select name="dyn" data-dataset="ds_x"></select>
<table tablename="itens"><tr><td><input name="item___1"></td></tr></table>
<div onclick="x()"><input name="dentro"></div>
<input type=text name=semaspas>
</form>
</body></html>
`;

test('arquivo com <script> continua editável por elemento; bloqueios ficam por elemento', () => {
  const c = catalogOf(DOC);
  assert.equal(prop(element(c, (e) => e.name === 'nome'), 'placeholder').editable, true);
  assert.equal(prop(element(c, (e) => e.tag === 'label'), 'label').value, 'Nome');
  assert.equal(element(c, (e) => e.name === 'dyn').properties.find((p) => p.name === 'options')?.reason, 'dynamic-select');
  assert.equal(element(c, (e) => e.name === 'item___1').readOnly, 'generated-row');
  assert.equal(element(c, (e) => e.name === 'dentro').readOnly, 'script-related');
  assert.deepEqual(prop(element(c, (e) => e.name === 'tipo'), 'options').value, [{ label: 'Selecione', value: '' }, { label: 'Alfa', value: 'a' }]);
  assert.equal(prop(element(c, (e) => e.name === 'tipo'), 'required').value, true);
});

test('cada propriedade vira patch mínimo e o resto da fonte fica byte a byte', () => {
  const label = change(DOC, (e) => e.tag === 'label', 'label', 'Nome & <sobrenome>');
  assert.equal(label, DOC.replace('\n  Nome\n', '\n  Nome &amp; &lt;sobrenome&gt;\n'));
  assert.equal(change(DOC, (e) => e.name === 'nome', 'placeholder', 'diga "oi"'), DOC.replace(`placeholder='antigo'`, 'placeholder="diga &quot;oi&quot;"'));
  assert.equal(change(DOC, (e) => e.name === 'semaspas', 'placeholder', 'x'), DOC.replace('name=semaspas>', 'name=semaspas placeholder="x">'));
  assert.equal(change(DOC, (e) => e.name === 'nome', 'required', true), DOC.replace('class="form-control">', 'class="form-control" required>'));
  assert.equal(change(DOC, (e) => e.name === 'tipo', 'required', false), DOC.replace('name="tipo" required>', 'name="tipo">'));
  assert.equal(change(DOC, (e) => e.classes.includes('col-md-6'), 'width', 'col-md-4'), DOC.replace('class="col-md-6"', 'class="col-md-4"'));
  assert.equal(change(DOC, (e) => e.classes.includes('col-md-6'), 'hidden', true), DOC.replace('class="col-md-6">', 'class="col-md-6" hidden>'));
  assert.equal(change(DOC, (e) => e.name === 'tipo', 'options', [{ label: 'Escolha', value: '' }, { label: 'Beta', value: 'b' }]),
    DOC.replace('<option value="">Selecione</option><option value="a">Alfa</option>', '<option value="">Escolha</option><option value="b">Beta</option>'));
  assert.equal(change(DOC, (e) => e.name === 'tipo', 'required', true), DOC, 'sem mudança real não há patch');
});

test('duas inserções no mesmo elemento convivem; repetição e sobreposição são recusadas', () => {
  const c = catalogOf(DOC); const nome = element(c, (e) => e.name === 'semaspas');
  const out = applyPropertyChanges(DOC, [{ identity: nome.identity, property: 'placeholder', value: 'p' }, { identity: nome.identity, property: 'required', value: true }]);
  assert.match(out, /name=semaspas (?:placeholder="p" required|required placeholder="p")>/);
  assert.throws(() => applyPropertyChanges(DOC, [{ identity: nome.identity, property: 'required', value: true }, { identity: nome.identity, property: 'required', value: true }]), /repetida/);
});

test('recusa somente leitura, quantidade diferente de opções e rótulo vazio', () => {
  const c = catalogOf(DOC);
  assert.throws(() => applyPropertyChanges(DOC, [{ identity: element(c, (e) => e.name === 'dentro').identity, property: 'placeholder', value: 'x' }]), /somente leitura: script-related/);
  assert.throws(() => applyPropertyChanges(DOC, [{ identity: element(c, (e) => e.name === 'tipo').identity, property: 'options', value: [{ label: 'a', value: 'a' }] }]), /mesma quantidade/);
  assert.throws(() => applyPropertyChanges(DOC, [{ identity: element(c, (e) => e.tag === 'label').identity, property: 'label', value: '  ' }]), /vazio/);
  assert.throws(() => applyPropertyChanges(DOC, [{ identity: '0000000000000000:1', property: 'label', value: 'x' }]), /revisão atual/);
});

test('HTML reparado pelo parser ou com atributo duplicado fica somente leitura', () => {
  const c = catalogOf('<div><input name="a" name="b"><label>Sem fim</div><select name="s"><option>um<option>dois</select>');
  assert.equal(element(c, (e) => e.name === 'a').readOnly, 'ambiguous-source');
  assert.equal(element(c, (e) => e.tag === 'label').readOnly, 'ambiguous-source');
  assert.equal(prop(element(c, (e) => e.name === 's'), 'options').editable, false);
});

test('evento no <body> conta como ancestral com script (documento inteiro, não fragmento)', () => {
  const c = catalogOf('<html><body onload="init()"><input name="x"></body></html>');
  assert.equal(element(c, (e) => e.name === 'x').readOnly, 'script-related');
});

test('BOM e CRLF são preservados', () => {
  const html = '﻿<div>\r\n<input name="a" placeholder="x">\r\n</div>\r\n';
  assert.equal(change(html, (e) => e.name === 'a', 'placeholder', 'y'), html.replace('"x"', '"y"'));
  const offsets = mappableStartOffsets(html);
  assert.ok(offsets.every((o) => html[o.start] === '<' && html[o.insertAt] === '>'));
});

test('fonte que não é UTF-8 é recusada', () => {
  const d = mkdtempSync(join(tmpdir(), 'form-edit-')); const f = join(d, 'form.html');
  writeFileSync(f, Buffer.from('<label>Descri\xe7\xe3o</label>', 'latin1'));
  assert.throws(() => catalogFormProperties(f), /UTF-8/);
});

test('parseChanges exige formato exato por propriedade', () => {
  const id = 'a'.repeat(16) + ':10';
  assert.deepEqual(parseChanges([{ identity: id, property: 'required', value: true }]), [{ identity: id, property: 'required', value: true }]);
  for (const bad of [
    [], [{ identity: id, property: 'required', value: 'true' }], [{ identity: id, property: 'width', value: 'col-md-13' }],
    [{ identity: id, property: 'id', value: 'x' }], [{ identity: id, property: 'label', value: 'x', extra: 1 }],
    [{ identity: id, property: 'options', value: [{ label: 'a' }] }], [{ identity: 'x', property: 'label', value: 'x' }],
    [{ identity: id, property: 'label', value: 'x'.repeat(513) }],
  ]) assert.throws(() => parseChanges(bad), Error, JSON.stringify(bad));
});

test('editor grava, desfaz e refaz conferindo revisão; não deixa temporários', () => {
  const f = fixture(DOC); const e = new SafeFormEditor(f);
  const c = e.catalog(); const nome = element(c, (x) => x.name === 'nome');
  const r1 = e.apply(c.revision, [{ identity: nome.identity, property: 'placeholder', value: 'novo' }]);
  assert.match(readFileSync(f, 'utf8'), /placeholder="novo"/); assert.equal(r1.canUndo, true); assert.equal(r1.revision, sha(readFileSync(f, 'utf8')));
  assert.throws(() => e.apply(c.revision, [{ identity: nome.identity, property: 'placeholder', value: 'x' }]), /mudou/);
  const r2 = e.undo(r1.revision); assert.equal(readFileSync(f, 'utf8'), DOC); assert.equal(r2.canRedo, true);
  const r3 = e.redo(r2.revision); assert.match(readFileSync(f, 'utf8'), /placeholder="novo"/); assert.equal(r3.canRedo, false);
  assert.throws(() => e.redo(r3.revision), /não há edição/);
  assert.equal(e.undo(r3.revision).canUndo, false, 'recusa anterior não consumiu histórico');
  assert.deepEqual(readdirSync(join(f, '..')), ['form.html']);
});

test('mudança externa invalida o histórico e recusa undo com revisão velha', () => {
  const f = fixture(DOC); const e = new SafeFormEditor(f);
  const c = e.catalog(); const nome = element(c, (x) => x.name === 'nome');
  const r1 = e.apply(c.revision, [{ identity: nome.identity, property: 'placeholder', value: 'novo' }]);
  writeFileSync(f, readFileSync(f, 'utf8') + '<!-- externo -->');
  assert.throws(() => e.undo(r1.revision), /mudou/);
  const atual = e.catalog();
  assert.notEqual(atual.revision, r1.revision, 'catálogo relido após mudança externa');
  assert.throws(() => e.undo(atual.revision), /não há edição/);
});

test('atributo sem aspas terminado em barra não perde a barra ao ganhar atributo novo', () => {
  const html = '<input name=a/><input name="b"/>';
  assert.equal(change(html, (e) => e.name === 'a/', 'required', true), '<input name=a/ required><input name="b"/>');
  assert.equal(change(html, (e) => e.name === 'b', 'required', true), '<input name=a/><input name="b" required/>');
  assert.equal(change('<input name="c" />', (e) => e.name === 'c', 'placeholder', 'p'), '<input name="c" placeholder="p" />', 'mantém o espaço antes de />');
});

test('a cópia marcada para o frame aponta cada elemento para a própria tag na fonte', () => {
  const marked = markRenderedCopy(DOC);
  const refs = [...marked.matchAll(/data-fluigctl-src="(\d+)"/g)].map((m) => Number(m[1]));
  assert.ok(refs.length > 5);
  for (const r of refs) assert.match(DOC.slice(r), /^<(input|textarea|select|label|section|table|div)[\s/>]/);
  assert.equal(marked.replace(/ data-fluigctl-src="\d+"/g, ''), DOC);
  const c = catalogOf(DOC);
  assert.ok(c.elements.every((e) => refs.includes(e.range.start) || e.readOnly), 'todo elemento editável do catálogo tem marca');
});
