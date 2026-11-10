import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { resolveFormSource, type FormSource } from './preview-core.js';

/**
 * Edição segura de propriedades estáticas do HTML de um formulário.
 *
 * A fonte nunca é reserializada: cada mudança vira um patch mínimo por offset
 * (parse5 com localização de fonte). Depois de aplicar, o resultado é
 * reparseado e a árvore de elementos tem de bater exatamente com a esperada;
 * qualquer diferença recusa a gravação inteira.
 */

export type SafeProperty = 'label' | 'placeholder' | 'required' | 'options' | 'width' | 'hidden';
/** script-related: evento inline (on*) no elemento ou num ancestral. */
export type ReadOnlyReason = 'script-related' | 'dynamic-select' | 'generated-row' | 'ambiguous-source';
export interface OptionValue { label: string; value: string }
export type PropertyValue = string | boolean | OptionValue[];
export interface SourceRange { start: number; end: number }
export interface FormProperty { name: SafeProperty; value: PropertyValue; editable: boolean; reason?: ReadOnlyReason }
export interface FormElement { identity: string; tag: string; id?: string; name?: string; classes: string[]; range: SourceRange; properties: FormProperty[]; readOnly?: ReadOnlyReason }
export interface FormCatalog { revision: string; elements: FormElement[] }
export interface PropertyChange { identity: string; property: SafeProperty; value: PropertyValue }
export interface EditResult { revision: string; catalog: FormCatalog; canUndo: boolean; canRedo: boolean }

export class FormEditConflict extends Error {}

type Element = DefaultTreeAdapterTypes.Element;
type Node = DefaultTreeAdapterTypes.Node;
interface Patch { start: number; end: number; replacement: string }
/** Modelo comparável de um elemento: tag, atributos e texto (só quando o conteúdo é apenas texto). */
interface Shape { tag: string; attrs: Record<string, string>; text?: string }

export const SUPPORTED_TAGS: readonly string[] = ['input', 'textarea', 'select', 'label', 'section', 'table', 'div'];
const TEXT_TAGS = new Set(['label', 'section', 'table', 'div']);
const HIDDEN_TAGS = new Set(['div', 'section', 'table', 'input', 'textarea', 'select']);
const NO_FIELD_INPUTS = new Set(['hidden', 'button', 'submit', 'reset', 'image']);
const NO_PLACEHOLDER_INPUTS = new Set([...NO_FIELD_INPUTS, 'checkbox', 'radio', 'file', 'color', 'range']);
const WIDTH = /^col-(?:(?:xs|sm|md|lg|xl|xxl)-)?(?:[1-9]|1[0-2])$/;
const MAX_TEXT = 512;
const MAX_HISTORY = 20;
const IGNORED_PARSE_ERRORS = new Set(['missing-doctype']);

const hash = (s: string): string => createHash('sha256').update(s).digest('hex');
const escapeText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string): string => escapeText(s).replace(/"/g, '&quot;');
const attr = (el: Element, name: string): string | undefined => el.attrs.find((a) => a.name === name)?.value;
const hasAttr = (el: Element, name: string): boolean => el.attrs.some((a) => a.name === name);
const isElement = (n: Node): n is Element => 'tagName' in n && typeof n.tagName === 'string';
const childElements = (el: Element): Element[] => el.childNodes.filter(isElement);

/** Texto do elemento quando o conteúdo é só texto ('' se vazio); undefined se há outros nós. */
function textOnly(el: Element): string | undefined {
  if (el.childNodes.some((n) => n.nodeName !== '#text')) return undefined;
  return el.childNodes.map((n) => ('value' in n ? n.value : '')).join('');
}

function walk(root: Node, visit: (el: Element, ancestors: readonly Element[]) => void): void {
  const stack: Element[] = [];
  const go = (n: Node): void => {
    if (isElement(n)) { visit(n, stack); stack.push(n); n.childNodes.forEach(go); stack.pop(); return; }
    if ('childNodes' in n) n.childNodes.forEach(go);
  };
  go(root);
}

/** UTF-8 estrito: bytes em outra codificação seriam corrompidos ao regravar. */
function readSource(file: string): string {
  const bytes = readFileSync(file);
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new FormEditConflict('a fonte não é UTF-8 válido; edição recusada'); }
}

interface Parsed { root: DefaultTreeAdapterTypes.Document; errors: number[]; offset: number }
/** O BOM fica fora do parse; `offset` devolve as posições para o texto original. */
function parseSource(text: string): Parsed {
  const offset = text.startsWith('﻿') ? 1 : 0;
  const errors: number[] = [];
  const root = parse(offset ? text.slice(1) : text, {
    sourceCodeLocationInfo: true,
    onParseError: (e) => { if (!IGNORED_PARSE_ERRORS.has(e.code)) errors.push(e.startOffset + offset); },
  });
  return { root, errors, offset };
}

function startTag(el: Element, offset: number): SourceRange | undefined {
  const l = el.sourceCodeLocation?.startTag;
  return l ? { start: l.startOffset + offset, end: l.endOffset + offset } : undefined;
}
function endTag(el: Element, offset: number): SourceRange | undefined {
  const l = el.sourceCodeLocation?.endTag;
  return l ? { start: l.startOffset + offset, end: l.endOffset + offset } : undefined;
}
/**
 * Onde inserir um atributo novo: antes de `/>`, a não ser que o último
 * atributo seja sem aspas e termine nessa barra (`name=a/>`), quando a barra
 * pertence ao valor e a inserção vai antes de `>`.
 */
function insertionPoint(text: string, el: Element, offset: number): number {
  const s = startTag(el, offset)!;
  if (text.slice(s.end - 2, s.end) !== '/>') return s.end - 1;
  const swallowed = Object.values(el.sourceCodeLocation?.attrs ?? {}).some((a) => a.endOffset + offset === s.end - 1);
  return swallowed ? s.end - 1 : s.end - 2;
}
function attrRange(el: Element, name: string, offset: number): SourceRange | undefined {
  const l = el.sourceCodeLocation?.attrs?.[name];
  return l ? { start: l.startOffset + offset, end: l.endOffset + offset } : undefined;
}

/**
 * O elemento só é mapeável se a tag de abertura (e a de fechamento, quando
 * não é void) existe literalmente na fonte e nenhum erro de parse cai nela.
 * Tags implícitas, criadas ou reparadas pelo parser ficam de fora.
 */
function literallyMapped(text: string, el: Element, parsed: Parsed): boolean {
  const s = startTag(el, parsed.offset);
  if (!s || !new RegExp(`^<${el.tagName}[\\s/>]`, 'i').test(text.slice(s.start, s.start + el.tagName.length + 2))) return false;
  if (parsed.errors.some((e) => e >= s.start && e < s.end)) return false;
  if (el.tagName === 'input') return true;
  const e = endTag(el, parsed.offset);
  return !!e && text.slice(e.start, e.start + el.tagName.length + 2).toLowerCase() === `</${el.tagName}`;
}

function innerHasError(el: Element, parsed: Parsed): boolean {
  const s = startTag(el, parsed.offset); const e = endTag(el, parsed.offset);
  return !s || !e || parsed.errors.some((x) => x >= s.end && x < e.start);
}

function readOnlyReason(el: Element, ancestors: readonly Element[], mapped: boolean): ReadOnlyReason | undefined {
  const name = attr(el, 'name') ?? ''; const id = attr(el, 'id') ?? '';
  if (/___/.test(`${name} ${id}`)) return 'generated-row';
  if (!mapped) return 'ambiguous-source';
  if ([el, ...ancestors].some((x) => x.attrs.some((a) => a.name.startsWith('on')))) return 'script-related';
  return undefined;
}

function staticOptions(el: Element, text: string, parsed: Parsed): OptionValue[] | undefined {
  const options = childElements(el);
  if (!options.length || options.some((o) => o.tagName !== 'option' || !literallyMapped(text, o, parsed) || innerHasError(o, parsed))) return undefined;
  const values: OptionValue[] = [];
  for (const o of options) {
    const label = textOnly(o);
    if (label === undefined) return undefined;
    values.push({ label: label.trim(), value: attr(o, 'value') ?? label.trim() });
  }
  return values;
}

function inputType(el: Element): string { return el.tagName === 'input' ? (attr(el, 'type') ?? 'text').toLowerCase() : el.tagName; }

function property(name: SafeProperty, value: PropertyValue, reason: ReadOnlyReason | undefined): FormProperty {
  return { name, value, editable: reason === undefined, ...(reason ? { reason } : {}) };
}

function catalogFromText(text: string): FormCatalog {
  const revision = hash(text); const parsed = parseSource(text); const elements: FormElement[] = [];
  walk(parsed.root, (el, ancestors) => {
    if (!SUPPORTED_TAGS.includes(el.tagName)) return;
    const s = startTag(el, parsed.offset); if (!s) return;
    const type = inputType(el);
    if (el.tagName === 'input' && NO_FIELD_INPUTS.has(type)) return;
    const why = readOnlyReason(el, ancestors, literallyMapped(text, el, parsed));
    const classes = (attr(el, 'class') ?? '').split(/\s+/).filter(Boolean);
    const props: FormProperty[] = [];
    const label = TEXT_TAGS.has(el.tagName) ? textOnly(el) : undefined;
    if (label !== undefined && (el.tagName === 'label' || label.trim())) props.push(property('label', label.trim(), why ?? (innerHasError(el, parsed) ? 'ambiguous-source' : undefined)));
    if ((el.tagName === 'input' && !NO_PLACEHOLDER_INPUTS.has(type)) || el.tagName === 'textarea') props.push(property('placeholder', attr(el, 'placeholder') ?? '', why));
    if (['input', 'textarea', 'select'].includes(el.tagName)) props.push(property('required', hasAttr(el, 'required'), why));
    if (el.tagName === 'select') {
      const dynamic = hasAttr(el, 'data-dataset') || hasAttr(el, 'data-source') || hasAttr(el, 'data-zoom');
      const options = dynamic ? undefined : staticOptions(el, text, parsed);
      props.push(property('options', options ?? [], why ?? (options ? undefined : 'dynamic-select')));
    }
    const width = classes.filter((c) => WIDTH.test(c));
    if (width.length === 1) props.push(property('width', width[0]!, why));
    if (HIDDEN_TAGS.has(el.tagName)) props.push(property('hidden', hasAttr(el, 'hidden'), why));
    if (!props.length) return;
    const id = attr(el, 'id'); const name = attr(el, 'name'); const e = endTag(el, parsed.offset);
    elements.push({
      identity: `${revision.slice(0, 16)}:${s.start}`, tag: el.tagName, ...(id ? { id } : {}), ...(name ? { name } : {}), classes,
      range: { start: s.start, end: e?.end ?? s.end }, properties: props, ...(why ? { readOnly: why } : {}),
    });
  });
  return { revision, elements };
}

export function catalogFormProperties(source: FormSource | string): FormCatalog {
  const resolved = typeof source === 'string' ? resolveFormSource(source) : source;
  return catalogFromText(readSource(resolved.html));
}

/** Atributo que liga o nó renderizado no preview à tag de abertura na fonte. Só existe na cópia servida. */
export const SOURCE_MARKER = 'data-fluigctl-src';

/** Offsets (no texto original) das tags de abertura de elementos suportados, para marcar a cópia renderizada. */
export function mappableStartOffsets(text: string): { start: number; insertAt: number }[] {
  const parsed = parseSource(text); const out: { start: number; insertAt: number }[] = [];
  walk(parsed.root, (el) => {
    if (!SUPPORTED_TAGS.includes(el.tagName) || !literallyMapped(text, el, parsed)) return;
    out.push({ start: startTag(el, parsed.offset)!.start, insertAt: insertionPoint(text, el, parsed.offset) });
  });
  return out;
}

/** Cópia para o frame com o offset da fonte em cada elemento mapeável. A fonte em disco não muda. */
export function markRenderedCopy(text: string): string {
  let out = text;
  for (const m of mappableStartOffsets(text).sort((a, b) => b.insertAt - a.insertAt)) {
    out = `${out.slice(0, m.insertAt)} ${SOURCE_MARKER}="${m.start}"${out.slice(m.insertAt)}`;
  }
  return out;
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const k = Object.keys(value);
  return k.length === keys.length && keys.every((x) => k.includes(x));
}
const boundedText = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_TEXT;

/** Valida o formato de cada mudança vinda de fora (HTTP) antes de tocar a fonte. */
export function parseChanges(value: unknown): PropertyChange[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) throw new Error('mudanças inválidas');
  return value.map((c) => {
    if (!exactKeys(c, ['identity', 'property', 'value'])) throw new Error('mudança inválida');
    const { identity, property: p, value: v } = c;
    if (typeof identity !== 'string' || !/^[a-f0-9]{16}:\d{1,9}$/.test(identity)) throw new Error('identidade inválida');
    const ok = p === 'label' || p === 'placeholder' ? boundedText(v)
      : p === 'required' || p === 'hidden' ? typeof v === 'boolean'
      : p === 'width' ? typeof v === 'string' && WIDTH.test(v)
      : p === 'options' ? Array.isArray(v) && v.length <= 256 && v.every((o) => exactKeys(o, ['label', 'value']) && boundedText(o['label']) && boundedText(o['value']))
      : false;
    if (!ok) throw new Error(`valor inválido para ${String(p)}`);
    return { identity, property: p as SafeProperty, value: v as PropertyValue };
  });
}

function shapes(root: Node): { list: Shape[]; byStart: Map<number, number>; elements: Element[] } {
  const list: Shape[] = []; const elements: Element[] = []; const byStart = new Map<number, number>();
  walk(root, (el) => {
    const attrs: Record<string, string> = {};
    for (const a of el.attrs) attrs[a.name] = a.value;
    const text = textOnly(el);
    const at = el.sourceCodeLocation?.startTag?.startOffset;
    if (at !== undefined) byStart.set(at, list.length);
    list.push({ tag: el.tagName, attrs, ...(text === undefined ? {} : { text }) });
    elements.push(el);
  });
  return { list, byStart, elements };
}

function sameShapes(a: readonly Shape[], b: readonly Shape[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i]!;
    const ka = Object.keys(x.attrs).sort(); const kb = Object.keys(y.attrs).sort();
    return x.tag === y.tag && x.text === y.text && ka.length === kb.length && ka.every((k, j) => k === kb[j] && x.attrs[k] === y.attrs[k]);
  });
}

function insertAttr(text: string, el: Element, name: string, value: string, offset: number): Patch {
  const at = insertionPoint(text, el, offset);
  const attribute = value === '' ? name : `${name}="${escapeAttr(value)}"`;
  // Before an existing " />" the space already there separates; the new one goes after, keeping "a="1" b="2" />".
  return { start: at, end: at, replacement: text[at] === '/' && /\s/.test(text[at - 1] ?? '') ? `${attribute} ` : ` ${attribute}` };
}
function setAttr(text: string, el: Element, name: string, value: string, offset: number): Patch {
  const r = attrRange(el, name, offset);
  return r ? { ...r, replacement: `${name}="${escapeAttr(value)}"` } : insertAttr(text, el, name, value, offset);
}
function removeAttr(text: string, el: Element, name: string, offset: number): Patch {
  const r = attrRange(el, name, offset)!;
  return { start: /\s/.test(text[r.start - 1] ?? '') ? r.start - 1 : r.start, end: r.end, replacement: '' };
}
/** Mantém o espaço em branco original em volta do texto (o catálogo mostra o texto aparado). */
function rewrap(original: string, value: string): string {
  const [, before = '', , after = ''] = /^(\s*)([\s\S]*?)(\s*)$/.exec(original) ?? [];
  return value === '' ? value : `${before}${value}${after}`;
}
function replaceText(el: Element, value: string, offset: number): Patch {
  return { start: startTag(el, offset)!.end, end: endTag(el, offset)!.start, replacement: escapeText(value) };
}

/** Aplica as mudanças sobre `text` (já conferido contra a revisão) e devolve o novo conteúdo. */
export function applyPropertyChanges(text: string, changes: readonly PropertyChange[]): string {
  const catalog = catalogFromText(text); const parsed = parseSource(text);
  const original = shapes(parsed.root); const expected: Shape[] = original.list.map((s) => ({ ...s, attrs: { ...s.attrs } }));
  const patches: Patch[] = []; const seen = new Set<string>();
  const shapeOf = (el: Element): Shape => expected[original.byStart.get(startTag(el, 0)!.start)!]!;
  for (const c of changes) {
    const key = `${c.identity}|${c.property}`;
    if (seen.has(key)) throw new Error('mudança repetida para a mesma propriedade');
    seen.add(key);
    const item = catalog.elements.find((e) => e.identity === c.identity);
    if (!item) throw new FormEditConflict('elemento não pertence à revisão atual da fonte');
    const p = item.properties.find((x) => x.name === c.property);
    if (!p) throw new Error(`o elemento não tem a propriedade ${c.property}`);
    if (!p.editable) throw new Error(`propriedade somente leitura: ${p.reason ?? 'ambiguous-source'}`);
    const el = original.elements[original.byStart.get(item.range.start - parsed.offset)!]!;
    const shape = shapeOf(el);
    switch (c.property) {
      case 'label': {
        if (!(c.value as string).trim()) throw new Error('o rótulo não pode ficar vazio');
        const v = rewrap(textOnly(el)!, c.value as string); patches.push(replaceText(el, v, parsed.offset)); shape.text = v; break;
      }
      case 'placeholder': { const v = c.value as string; patches.push(setAttr(text, el, 'placeholder', v, parsed.offset)); shape.attrs['placeholder'] = v; break; }
      case 'required': case 'hidden': {
        const name = c.property; const on = c.value as boolean;
        if (on === hasAttr(el, name)) break;
        if (on) { patches.push(insertAttr(text, el, name, '', parsed.offset)); shape.attrs[name] = ''; }
        else { patches.push(removeAttr(text, el, name, parsed.offset)); delete shape.attrs[name]; }
        break;
      }
      case 'width': {
        const v = c.value as string; const current = attr(el, 'class')!; const parts = current.split(/(\s+)/);
        const next = parts.map((x) => (WIDTH.test(x) ? v : x)).join('');
        patches.push(setAttr(text, el, 'class', next, parsed.offset)); shape.attrs['class'] = next; break;
      }
      case 'options': {
        const v = c.value as OptionValue[]; const options = childElements(el);
        if (v.length !== options.length) throw new Error('as opções devem manter a mesma quantidade');
        options.forEach((o, i) => {
          const next = v[i]!; const os = shapeOf(o); const label = rewrap(textOnly(o)!, next.label);
          patches.push(replaceText(o, label, parsed.offset)); os.text = label;
          patches.push(setAttr(text, o, 'value', next.value, parsed.offset)); os.attrs['value'] = next.value;
        });
        break;
      }
    }
  }
  patches.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < patches.length; i++) {
    const prev = patches[i - 1]!; const cur = patches[i]!;
    if (cur.start < prev.end || (cur.start === prev.start && cur.end === prev.end && cur.end > cur.start)) throw new Error('mudanças sobrepostas');
  }
  let out = text;
  for (let i = patches.length - 1; i >= 0; i--) { const p = patches[i]!; out = out.slice(0, p.start) + p.replacement + out.slice(p.end); }
  if (!sameShapes(shapes(parseSource(out).root).list, expected)) throw new Error('a edição mudaria a estrutura do HTML além do pedido; recusada');
  return out;
}

/**
 * Editor com histórico em memória (no processo do preview). Cada operação
 * confere a revisão informada pelo cliente e a revisão do disco logo antes da
 * troca atômica; mudança externa invalida o histórico.
 */
export class SafeFormEditor {
  readonly source: FormSource;
  private cached: FormCatalog | undefined;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private lastWritten: string | undefined;

  constructor(input: string | FormSource) { this.source = typeof input === 'string' ? resolveFormSource(input) : input; }

  catalog(): FormCatalog {
    const text = readSource(this.source.html); const revision = hash(text);
    if (this.lastWritten !== undefined && revision !== this.lastWritten) { this.undoStack = []; this.redoStack = []; this.lastWritten = undefined; }
    if (this.cached?.revision !== revision) this.cached = catalogFromText(text);
    return this.cached;
  }

  apply(revision: string, changes: readonly PropertyChange[]): EditResult {
    const text = this.current(revision);
    const out = applyPropertyChanges(text, changes);
    this.write(out, revision);
    this.undoStack.push(text); if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    return this.result();
  }

  history(): { canUndo: boolean; canRedo: boolean } { this.catalog(); return { canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0 }; }

  undo(revision: string): EditResult { return this.step(revision, this.undoStack, this.redoStack, 'desfazer'); }
  redo(revision: string): EditResult { return this.step(revision, this.redoStack, this.undoStack, 'refazer'); }

  private step(revision: string, from: string[], to: string[], verb: string): EditResult {
    const text = this.current(revision);
    const target = from[from.length - 1];
    if (target === undefined) throw new Error(`não há edição para ${verb}`);
    this.write(target, revision);
    from.pop(); to.push(text);
    return this.result();
  }

  private current(revision: string): string {
    this.catalog();
    const text = readSource(this.source.html);
    if (hash(text) !== revision) throw new FormEditConflict('a fonte mudou desde a última leitura; recarregue o preview');
    return text;
  }

  private result(): EditResult {
    const catalog = this.catalog();
    return { revision: catalog.revision, catalog, canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0 };
  }

  /** Grava num temporário oculto ao lado (o push ignora arquivos com ponto) e troca por rename. */
  private write(content: string, expected: string): void {
    const file = this.source.html;
    let real: string;
    try { real = realpathSync(file); } catch { throw new FormEditConflict('a fonte não existe mais'); }
    const stat = lstatSync(file);
    const inside = dirname(file) === this.source.root || dirname(file).startsWith(`${this.source.root}/`);
    if (real !== file || !stat.isFile() || realpathSync(this.source.root) !== this.source.root || !inside) {
      throw new FormEditConflict('a fonte não é mais um arquivo regular dentro da pasta do formulário');
    }
    const temp = join(dirname(file), `.${basename(file)}.fluigctl-${randomUUID()}.tmp`);
    writeFileSync(temp, content, { encoding: 'utf8', mode: stat.mode & 0o777, flag: 'wx' });
    try {
      if (hash(readSource(file)) !== expected) throw new FormEditConflict('a fonte mudou durante a gravação; nada foi gravado');
      renameSync(temp, file);
    } catch (e) {
      try { unlinkSync(temp); } catch { /* já removido */ }
      throw e;
    }
    this.lastWritten = hash(content);
    this.cached = undefined;
  }
}
