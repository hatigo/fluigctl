import vm from 'node:vm';

/**
 * Runtime JavaScript isolado em `node:vm` com shims das APIs Rhino/Java e Fluig
 * usadas por eventos de formulário (`displayFields`, `enableFields`, `validateForm`),
 * scripts de processo (`afterProcessCreate`, `beforeTaskSave`, `beforeStateEntry`,
 * `servicetaskN`, etc.), datasets locais (`createDataset`) e mecanismos (`resolve`).
 */

export interface SimLogEntry {
  em: string;
  nivel: 'info' | 'warn' | 'error' | 'debug';
  origem: string;
  mensagem: string;
}

export interface SimEmailEntry {
  id: string;
  em: string;
  remetente: string;
  templateId: string;
  assunto: string;
  destinatarios: string[];
  parametros: Record<string, string>;
  corpoHtml: string;
  mimeType: string;
}

export interface SimDatasetConstraint {
  fieldName: string;
  initialValue: string;
  finalValue: string;
  constraintType: number;
  likeSearch: boolean;
  getFieldName?(): string;
  getInitialValue?(): string;
  getFinalValue?(): string;
  getType?(): number;
  isLikeSearch?(): boolean;
}

export interface SimDatasetResult {
  columns: string[];
  values: Record<string, unknown>[];
}

export interface FluigDatasetObject {
  columnsName: string[];
  values: unknown[][];
  readonly rowsCount: number;
  readonly columnsCount: number;
  addColumn(nome: string): void;
  addRow(linha: unknown[]): void;
  getColumnsName(): string[];
  getColumnName(indice: number): string | null;
  getColumnsCount(): number;
  getRowsCount(): number;
  getValue(linha: number, coluna: string | number): unknown;
  getValues(): unknown[][];
}

export const CONSTRAINT_TYPE = Object.freeze({ MUST: 1, SHOULD: 2, MUST_NOT: 3 });

/** Cria um objeto Dataset compatível com `DatasetBuilder.newDataset()` do Fluig Rhino. */
export function criarDatasetFluig(inicial?: SimDatasetResult): FluigDatasetObject {
  const columnsName: string[] = [];
  const rows: unknown[][] = [];

  const ds: FluigDatasetObject = {
    columnsName,
    values: rows,
    get rowsCount() {
      return rows.length;
    },
    get columnsCount() {
      return columnsName.length;
    },
    addColumn(nome: string) {
      const col = String(nome);
      if (!columnsName.includes(col)) columnsName.push(col);
    },
    addRow(linha: unknown[]) {
      const arr = Array.isArray(linha) ? [...linha] : [];
      rows.push(arr);
    },
    getColumnsName() {
      return [...columnsName];
    },
    getColumnName(indice: number) {
      return columnsName[indice] ?? null;
    },
    getColumnsCount() {
      return columnsName.length;
    },
    getRowsCount() {
      return rows.length;
    },
    getValue(linha: number, coluna: string | number) {
      const row = rows[linha];
      if (!row) return null;
      if (typeof coluna === 'number') return row[coluna] ?? null;
      const idx = columnsName.indexOf(String(coluna));
      if (idx !== -1) return row[idx] ?? null;
      const lower = String(coluna).toLowerCase();
      const idxCI = columnsName.findIndex((c) => c.toLowerCase() === lower);
      return idxCI !== -1 ? (row[idxCI] ?? null) : null;
    },
    getValues() {
      return rows;
    },
  };

  if (inicial) {
    for (const c of inicial.columns) ds.addColumn(c);
    for (const item of inicial.values) {
      if (columnsName.length === 0 && item && typeof item === 'object') {
        for (const k of Object.keys(item)) ds.addColumn(k);
      }
      ds.addRow(columnsName.map((c) => (item[c] === undefined ? '' : item[c])));
    }
  }

  return ds;
}

/** Converte um `FluigDatasetObject` (ou retorno de `createDataset`) em `{ columns, values }`. */
export function extrairResultadoDataset(ds: unknown): SimDatasetResult {
  if (!ds || typeof ds !== 'object') return { columns: [], values: [] };
  const obj = ds as Partial<FluigDatasetObject> & { columns?: string[]; values?: unknown[] };
  if (Array.isArray(obj.columns) && Array.isArray(obj.values)) {
    const first = obj.values[0];
    if (first === undefined || (typeof first === 'object' && !Array.isArray(first))) {
      return { columns: obj.columns.map(String), values: obj.values as Record<string, unknown>[] };
    }
  }
  const cols = Array.isArray(obj.columnsName)
    ? obj.columnsName.map(String)
    : typeof obj.getColumnsName === 'function'
      ? obj.getColumnsName().map(String)
      : [];
  const rawRows = Array.isArray(obj.values) ? (obj.values as unknown[][]) : [];
  const values: Record<string, unknown>[] = rawRows.map((row) => {
    const rec: Record<string, unknown> = {};
    for (let i = 0; i < cols.length; i++) {
      rec[cols[i]!] = Array.isArray(row) ? (row[i] ?? '') : '';
    }
    return rec;
  });
  return { columns: cols, values };
}

// ---------------------------------------------------------------------------
// Shims Java / org.json comuns em scripts Rhino do Fluig

class JavaArrayList<T = unknown> {
  #items: T[] = [];
  constructor(initial?: Iterable<T> | number) {
    if (initial && typeof initial !== 'number' && typeof (initial as Iterable<T>)[Symbol.iterator] === 'function') {
      this.#items = [...initial];
    }
  }
  add(item: T): boolean {
    this.#items.push(item);
    return true;
  }
  get(index: number): T | undefined {
    return this.#items[index];
  }
  set(index: number, item: T): T | undefined {
    const prev = this.#items[index];
    this.#items[index] = item;
    return prev;
  }
  size(): number {
    return this.#items.length;
  }
  get length(): number {
    return this.#items.length;
  }
  isEmpty(): boolean {
    return this.#items.length === 0;
  }
  contains(item: T): boolean {
    return this.#items.includes(item);
  }
  remove(indexOrItem: number | T): boolean | T | undefined {
    if (typeof indexOrItem === 'number') {
      return this.#items.splice(indexOrItem, 1)[0];
    }
    const idx = this.#items.indexOf(indexOrItem);
    if (idx === -1) return false;
    this.#items.splice(idx, 1);
    return true;
  }
  clear(): void {
    this.#items.length = 0;
  }
  toArray(): T[] {
    return [...this.#items];
  }
  iterator() {
    let i = 0;
    const arr = this.#items;
    return {
      hasNext: () => i < arr.length,
      next: () => arr[i++],
    };
  }
  [Symbol.iterator]() {
    return this.#items[Symbol.iterator]();
  }
  toString(): string {
    return `[${this.#items.join(', ')}]`;
  }
}

class JavaHashMap<K = string, V = unknown> {
  #map = new Map<string, V>();
  constructor(initial?: Record<string, V> | Map<string, V>) {
    if (initial instanceof Map) {
      for (const [k, v] of initial) this.#map.set(String(k), v);
    } else if (initial && typeof initial === 'object') {
      for (const [k, v] of Object.entries(initial)) this.#map.set(k, v);
    }
  }
  put(key: K, value: V): V | null {
    const k = String(key);
    const prev = this.#map.has(k) ? this.#map.get(k)! : null;
    this.#map.set(k, value);
    return prev;
  }
  get(key: K): V | null {
    const k = String(key);
    return this.#map.has(k) ? this.#map.get(k)! : null;
  }
  containsKey(key: K): boolean {
    return this.#map.has(String(key));
  }
  remove(key: K): V | null {
    const k = String(key);
    const prev = this.#map.has(k) ? this.#map.get(k)! : null;
    this.#map.delete(k);
    return prev;
  }
  size(): number {
    return this.#map.size;
  }
  isEmpty(): boolean {
    return this.#map.size === 0;
  }
  clear(): void {
    this.#map.clear();
  }
  keySet() {
    const keys = [...this.#map.keys()];
    return {
      size: () => keys.length,
      toArray: () => [...keys],
      iterator: () => {
        let i = 0;
        return { hasNext: () => i < keys.length, next: () => keys[i++] };
      },
      [Symbol.iterator]: () => keys[Symbol.iterator](),
    };
  }
  entrySet() {
    const entries = [...this.#map.entries()].map(([k, v]) => ({ getKey: () => k, getValue: () => v }));
    return {
      size: () => entries.length,
      iterator: () => {
        let i = 0;
        return { hasNext: () => i < entries.length, next: () => entries[i++] };
      },
    };
  }
  toObject(): Record<string, V> {
    return Object.fromEntries(this.#map.entries());
  }
  toString(): string {
    return JSON.stringify(this.toObject());
  }
}

const JSON_NULL = Object.freeze({
  toString: () => 'null',
  equals: (other: unknown) => other === null || other === undefined || other === JSON_NULL,
});

class OrgJsonArray {
  #items: unknown[];
  constructor(source?: string | unknown[]) {
    if (typeof source === 'string') {
      const parsed = JSON.parse(source);
      this.#items = Array.isArray(parsed) ? parsed.map(wrapOrgJson) : [];
    } else if (Array.isArray(source)) {
      this.#items = source.map(wrapOrgJson);
    } else {
      this.#items = [];
    }
  }
  length(): number {
    return this.#items.length;
  }
  get(index: number): unknown {
    return this.#items[index];
  }
  opt(index: number): unknown {
    return this.#items[index] ?? null;
  }
  getJSONObject(index: number): OrgJsonObject {
    const v = this.#items[index];
    if (v instanceof OrgJsonObject) return v;
    throw new Error(`JSONArray[${index}] is not a JSONObject`);
  }
  optJSONObject(index: number): OrgJsonObject | null {
    const v = this.#items[index];
    return v instanceof OrgJsonObject ? v : null;
  }
  getString(index: number): string {
    return String(this.#items[index] ?? '');
  }
  isNull(index: number): boolean {
    const v = this.#items[index];
    return v === null || v === undefined || v === JSON_NULL;
  }
  put(value: unknown): this {
    this.#items.push(wrapOrgJson(value));
    return this;
  }
  toString(): string {
    return JSON.stringify(unwrapOrgJson(this));
  }
}

class OrgJsonObject {
  static readonly NULL = JSON_NULL;
  #data: Record<string, unknown>;
  constructor(source?: string | Record<string, unknown>) {
    if (typeof source === 'string') {
      const parsed = JSON.parse(source);
      this.#data = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, wrapOrgJson(v)]))
        : {};
    } else if (source && typeof source === 'object') {
      this.#data = Object.fromEntries(Object.entries(source).map(([k, v]) => [k, wrapOrgJson(v)]));
    } else {
      this.#data = {};
    }
  }
  has(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.#data, key);
  }
  isNull(key: string): boolean {
    const v = this.#data[key];
    return !this.has(key) || v === null || v === undefined || v === JSON_NULL;
  }
  get(key: string): unknown {
    if (!this.has(key)) throw new Error(`JSONObject["${key}"] not found.`);
    return this.#data[key];
  }
  opt(key: string): unknown {
    return this.has(key) ? this.#data[key] : null;
  }
  getString(key: string): string {
    return String(this.get(key));
  }
  optString(key: string, fallback = ''): string {
    return this.isNull(key) ? fallback : String(this.#data[key]);
  }
  getInt(key: string): number {
    return parseInt(String(this.get(key)), 10);
  }
  optInt(key: string, fallback = 0): number {
    const n = parseInt(String(this.#data[key]), 10);
    return Number.isNaN(n) ? fallback : n;
  }
  getDouble(key: string): number {
    return Number(this.get(key));
  }
  optDouble(key: string, fallback = 0): number {
    const n = Number(this.#data[key]);
    return Number.isNaN(n) ? fallback : n;
  }
  getBoolean(key: string): boolean {
    const v = this.get(key);
    return v === true || String(v).toLowerCase() === 'true';
  }
  optBoolean(key: string, fallback = false): boolean {
    if (this.isNull(key)) return fallback;
    const v = this.#data[key];
    return v === true || String(v).toLowerCase() === 'true';
  }
  getJSONObject(key: string): OrgJsonObject {
    const v = this.get(key);
    if (v instanceof OrgJsonObject) return v;
    throw new Error(`JSONObject["${key}"] is not a JSONObject.`);
  }
  optJSONObject(key: string): OrgJsonObject | null {
    const v = this.opt(key);
    return v instanceof OrgJsonObject ? v : null;
  }
  getJSONArray(key: string): OrgJsonArray {
    const v = this.get(key);
    if (v instanceof OrgJsonArray) return v;
    throw new Error(`JSONObject["${key}"] is not a JSONArray.`);
  }
  optJSONArray(key: string): OrgJsonArray | null {
    const v = this.opt(key);
    return v instanceof OrgJsonArray ? v : null;
  }
  put(key: string, value: unknown): this {
    this.#data[key] = wrapOrgJson(value);
    return this;
  }
  keys() {
    const ks = Object.keys(this.#data);
    let i = 0;
    return { hasNext: () => i < ks.length, next: () => ks[i++] };
  }
  toString(): string {
    return JSON.stringify(unwrapOrgJson(this));
  }
}

function wrapOrgJson(value: unknown): unknown {
  if (value === null || value === undefined) return JSON_NULL;
  if (value instanceof OrgJsonObject || value instanceof OrgJsonArray) return value;
  if (Array.isArray(value)) return new OrgJsonArray(value);
  if (typeof value === 'object') return new OrgJsonObject(value as Record<string, unknown>);
  return value;
}

function unwrapOrgJson(value: unknown): unknown {
  if (value === JSON_NULL || value === null || value === undefined) return null;
  if (value instanceof OrgJsonArray) {
    const out: unknown[] = [];
    for (let i = 0; i < value.length(); i++) out.push(unwrapOrgJson(value.get(i)));
    return out;
  }
  if (value instanceof OrgJsonObject) {
    const out: Record<string, unknown> = {};
    const it = value.keys();
    while (it.hasNext()) {
      const k = it.next()!;
      out[k] = unwrapOrgJson(value.opt(k));
    }
    return out;
  }
  return value;
}

/** Parser XML leve para `org.json.XML.toJSONObject(xml)` (usado por datasets RM). */
function xmlParaObjetoSimples(xml: string): Record<string, unknown> {
  const limpo = String(xml ?? '').replace(/<\?xml[\s\S]*?\?>/gi, '').replace(/<!--[\s\S]*?-->/g, '').trim();
  const stack: Array<{ tag: string; obj: Record<string, unknown>; text: string; hasChildren: boolean }> = [
    { tag: '#root', obj: {}, text: '', hasChildren: false },
  ];
  const token = /<!\[CDATA\[([\s\S]*?)\]\]>|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  const decode = (s: string) =>
    s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const pushValue = (parent: Record<string, unknown>, key: string, val: unknown) => {
    if (Object.prototype.hasOwnProperty.call(parent, key)) {
      const cur = parent[key];
      if (Array.isArray(cur)) cur.push(val);
      else parent[key] = [cur, val];
    } else {
      parent[key] = val;
    }
  };
  while ((m = token.exec(limpo)) !== null) {
    const top = stack[stack.length - 1]!;
    if (m[1] !== undefined) {
      top.text += m[1];
    } else if (m[2] !== undefined) {
      if (stack.length > 1) {
        const closed = stack.pop()!;
        const parent = stack[stack.length - 1]!;
        const val = closed.hasChildren ? closed.obj : closed.text.trim();
        pushValue(parent.obj, closed.tag, val);
      }
    } else if (m[3] !== undefined) {
      const tag = m[3];
      const selfClose = m[5] === '/';
      top.hasChildren = true;
      if (selfClose) {
        pushValue(top.obj, tag, '');
      } else {
        stack.push({ tag, obj: {}, text: '', hasChildren: false });
      }
    } else if (m[6] !== undefined) {
      top.text += decode(m[6]);
    }
  }
  return stack[0]!.obj;
}

function formatarDataJava(padrao: string, data: Date): string {
  const p = (n: number, len = 2) => String(n).padStart(len, '0');
  return padrao
    .replace(/yyyy/g, String(data.getFullYear()))
    .replace(/yy/g, String(data.getFullYear()).slice(-2))
    .replace(/MM/g, p(data.getMonth() + 1))
    .replace(/dd/g, p(data.getDate()))
    .replace(/HH/g, p(data.getHours()))
    .replace(/mm/g, p(data.getMinutes()))
    .replace(/ss/g, p(data.getSeconds()))
    .replace(/SSS/g, p(data.getMilliseconds(), 3));
}

function criarArvoreJava() {
  const java = {
    util: {
      ArrayList: JavaArrayList,
      HashMap: JavaHashMap,
      LinkedHashMap: JavaHashMap,
      HashSet: class JavaHashSet<T = unknown> extends JavaArrayList<T> {
        override add(item: T): boolean {
          if (this.contains(item)) return false;
          return super.add(item);
        }
      },
      Date,
      Locale: class JavaLocale {
        constructor(public language = 'pt', public country = 'BR') {}
      },
      Base64: {
        getEncoder: () => ({
          encodeToString: (bytes: Uint8Array | Buffer | string) =>
            Buffer.from(typeof bytes === 'string' ? bytes : bytes).toString('base64'),
          encode: (bytes: Uint8Array | Buffer | string) =>
            Buffer.from(Buffer.from(typeof bytes === 'string' ? bytes : bytes).toString('base64')),
        }),
        getDecoder: () => ({
          decode: (text: string) => Buffer.from(String(text), 'base64'),
        }),
      },
    },
    text: {
      SimpleDateFormat: class SimpleDateFormat {
        constructor(private readonly pattern: string) {}
        format(date: Date | number): string {
          return formatarDataJava(this.pattern, date instanceof Date ? date : new Date(date));
        }
        parse(text: string): Date {
          const br = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(String(text).trim());
          if (br) return new Date(Number(br[3]), Number(br[2]) - 1, Number(br[1]), Number(br[4] ?? 0), Number(br[5] ?? 0), Number(br[6] ?? 0));
          return new Date(text);
        }
      },
    },
    lang: {
      String: function JavaString(val: unknown, charset?: string) {
        if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
          return Buffer.from(val).toString(charset && /latin1|iso-8859-1/i.test(charset) ? 'latin1' : 'utf8');
        }
        return String(val ?? '');
      },
      Integer: {
        parseInt: (s: unknown) => parseInt(String(s), 10),
        valueOf: (s: unknown) => parseInt(String(s), 10),
      },
      Long: {
        parseLong: (s: unknown) => parseInt(String(s), 10),
        valueOf: (s: unknown) => parseInt(String(s), 10),
      },
      Double: {
        parseDouble: (s: unknown) => Number(s),
        valueOf: (s: unknown) => Number(s),
      },
      Boolean: {
        parseBoolean: (s: unknown) => String(s).toLowerCase() === 'true',
        valueOf: (s: unknown) => String(s).toLowerCase() === 'true',
      },
      Thread: {
        sleep: () => undefined,
      },
      reflect: {
        Array: {
          newInstance: (_cls: unknown, length: number) => new Array(Number(length) || 0),
        },
      },
    },
  };
  const org = {
    json: {
      JSONObject: OrgJsonObject,
      JSONArray: OrgJsonArray,
      XML: {
        toJSONObject: (xml: string) => new OrgJsonObject(xmlParaObjetoSimples(xml)),
      },
    },
  };
  return { java, org, Packages: { java, org } };
}

// ---------------------------------------------------------------------------
// APIs de Formulário (`form`, `customHTML`) e Workflow (`hAPI`)

export interface EfeitosDisplayFields {
  customHtml: string;
  hiddenFields: string[];
  shownFields: string[];
  hiddenIds: string[];
  shownIds: string[];
  disabledFields: string[];
  enabledFields: string[];
  showDisabledFields?: boolean;
  hidePrintLink?: boolean;
  hideDeleteButton?: boolean;
  cardData: Record<string, string>;
}

/** Índices `___N` presentes no mapa de campos do card para um conjunto de colunas ou tabela. */
export function indicesPaiFilhoNoCard(
  cardData: Record<string, string>,
  camposDaTabela?: readonly string[],
): number[] {
  const vistos = new Set<number>();
  const permitidos = camposDaTabela && camposDaTabela.length > 0 ? new Set(camposDaTabela) : undefined;
  for (const chave of Object.keys(cardData)) {
    const m = /^(.+)___(\d+)$/.exec(chave);
    if (!m) continue;
    if (permitidos && !permitidos.has(m[1]!)) continue;
    vistos.add(Number(m[2]));
  }
  return [...vistos].sort((a, b) => a - b);
}

export function criarObjetoForm(opcoes: {
  cardData: Record<string, string>;
  mode: 'ADD' | 'MOD' | 'VIEW';
  documentId: number;
  version?: number;
  cardIndex?: number;
  tabelas?: Map<string, string[]>;
}) {
  const card = { ...opcoes.cardData };
  const hiddenFields = new Set<string>();
  const shownFields = new Set<string>();
  const hiddenIds = new Set<string>();
  const shownIds = new Set<string>();
  const disabledFields = new Set<string>();
  const enabledFields = new Set<string>();
  let showDisabledFields: boolean | undefined;
  let hidePrintLink: boolean | undefined;
  let hideDeleteButton: boolean | undefined;

  const form = {
    getValue(campo: string): string {
      const v = card[String(campo)];
      return v === undefined || v === null ? '' : String(v);
    },
    setValue(campo: string, valor: unknown): void {
      card[String(campo)] = valor === undefined || valor === null ? '' : String(valor);
    },
    getFormMode(): string {
      return opcoes.mode;
    },
    getDocumentId(): number {
      return opcoes.documentId;
    },
    getVersion(): number {
      return opcoes.version ?? 1000;
    },
    getCardIndex(): number {
      return opcoes.cardIndex ?? 1;
    },
    getMobile(): boolean {
      return false;
    },
    setVisible(campo: string, visivel: boolean): void {
      const c = String(campo);
      if (visivel) {
        hiddenFields.delete(c);
        shownFields.add(c);
      } else {
        shownFields.delete(c);
        hiddenFields.add(c);
      }
    },
    setVisibleById(id: string, visivel: boolean): void {
      const c = String(id);
      if (visivel) {
        hiddenIds.delete(c);
        shownIds.add(c);
      } else {
        shownIds.delete(c);
        hiddenIds.add(c);
      }
    },
    setEnabled(campo: string, habilitado: boolean): void {
      const c = String(campo);
      if (habilitado) {
        disabledFields.delete(c);
        enabledFields.add(c);
      } else {
        enabledFields.delete(c);
        disabledFields.add(c);
      }
    },
    setShowDisabledFields(flag: boolean): void {
      showDisabledFields = Boolean(flag);
    },
    setHidePrintLink(flag: boolean): void {
      hidePrintLink = Boolean(flag);
    },
    setHideDeleteButton(flag: boolean): void {
      hideDeleteButton = Boolean(flag);
    },
    getChildrenIndexes(tablename: string): number[] {
      const campos = opcoes.tabelas?.get(String(tablename));
      return indicesPaiFilhoNoCard(card, campos);
    },
    getChildrenFromTable(tablename: string): JavaHashMap<string, string> {
      const campos = opcoes.tabelas?.get(String(tablename));
      const permitidos = campos && campos.length > 0 ? new Set(campos) : undefined;
      const out = new JavaHashMap<string, string>();
      for (const [k, v] of Object.entries(card)) {
        const m = /^(.+)___(\d+)$/.exec(k);
        if (!m) continue;
        if (permitidos && !permitidos.has(m[1]!)) continue;
        out.put(k, v);
      }
      return out;
    },
    getCardData(): JavaHashMap<string, string> {
      return new JavaHashMap<string, string>(card);
    },
  };

  const chunks: string[] = [];
  // Como o StringBuilder do Fluig, `append` retorna o próprio objeto (permite `.append(a).append(b)`).
  const customHTML = {
    append(html: unknown) {
      chunks.push(String(html ?? ''));
      return customHTML;
    },
  };

  return {
    form,
    customHTML,
    resultado(): EfeitosDisplayFields {
      return {
        customHtml: chunks.join('\n'),
        hiddenFields: [...hiddenFields],
        shownFields: [...shownFields],
        hiddenIds: [...hiddenIds],
        shownIds: [...shownIds],
        disabledFields: [...disabledFields],
        enabledFields: [...enabledFields],
        ...(showDisabledFields === undefined ? {} : { showDisabledFields }),
        ...(hidePrintLink === undefined ? {} : { hidePrintLink }),
        ...(hideDeleteButton === undefined ? {} : { hideDeleteButton }),
        cardData: card,
      };
    },
  };
}

export interface SimAttachment {
  documentId: number;
  description: string;
  fileName: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
}

export interface HapiContext {
  cardData: Record<string, string>;
  tabelas?: Map<string, string[]>;
  processInstanceId: number;
  currentState: number;
  attachments: SimAttachment[];
  onComment: (user: string, processId: number, thread: number, text: string) => void;
  onAttachDocument?: (docId: number) => void;
  onLog: (nivel: SimLogEntry['nivel'], msg: string) => void;
}

export function criarObjetoHapi(ctx: HapiContext) {
  return {
    getCardValue(campo: string): string {
      const v = ctx.cardData[String(campo)];
      return v === undefined || v === null ? '' : String(v);
    },
    setCardValue(campo: string, valor: unknown): void {
      ctx.cardData[String(campo)] = valor === undefined || valor === null ? '' : String(valor);
    },
    getCardData(_processId?: number): JavaHashMap<string, string> {
      return new JavaHashMap<string, string>(ctx.cardData);
    },
    getChildrenIndexes(tablename: string): number[] {
      const campos = ctx.tabelas?.get(String(tablename));
      return indicesPaiFilhoNoCard(ctx.cardData, campos);
    },
    getChildrenFromTable(tablename: string): JavaHashMap<string, string> {
      const campos = ctx.tabelas?.get(String(tablename));
      const permitidos = campos && campos.length > 0 ? new Set(campos) : undefined;
      const out = new JavaHashMap<string, string>();
      for (const [k, v] of Object.entries(ctx.cardData)) {
        const m = /^(.+)___(\d+)$/.exec(k);
        if (!m) continue;
        if (permitidos && !permitidos.has(m[1]!)) continue;
        out.put(k, v);
      }
      return out;
    },
    addCardChild(tablename: string, dados: unknown): number {
      const campos = ctx.tabelas?.get(String(tablename));
      const existentes = indicesPaiFilhoNoCard(ctx.cardData, campos);
      const proximo = (existentes.length ? existentes[existentes.length - 1]! : 0) + 1;
      const entries: Array<[string, unknown]> =
        dados instanceof JavaHashMap
          ? Object.entries(dados.toObject())
          : dados && typeof dados === 'object'
            ? Object.entries(dados as Record<string, unknown>)
            : [];
      for (const [k, v] of entries) {
        const base = k.replace(/___\d+$/, '');
        ctx.cardData[`${base}___${proximo}`] = v === undefined || v === null ? '' : String(v);
        if (ctx.tabelas) {
          const lista = ctx.tabelas.get(String(tablename)) ?? [];
          if (!lista.includes(base)) {
            lista.push(base);
            ctx.tabelas.set(String(tablename), lista);
          }
        }
      }
      return proximo;
    },
    setTaskComments(user: string, processId: number, threadSequence: number, text: string): void {
      ctx.onComment(String(user || 'sistema'), Number(processId || ctx.processInstanceId), Number(threadSequence || 0), String(text ?? ''));
    },
    listAttachments(): JavaArrayList<{
      getDocumentId(): number;
      getDocumentDescription(): string;
      getPhisicalFile(): string;
      getVersion(): number;
    }> {
      const lista = new JavaArrayList<{
        getDocumentId(): number;
        getDocumentDescription(): string;
        getPhisicalFile(): string;
        getVersion(): number;
      }>();
      for (const a of ctx.attachments) {
        lista.add({
          getDocumentId: () => a.documentId,
          getDocumentDescription: () => a.description,
          getPhisicalFile: () => a.fileName,
          getVersion: () => 1000,
        });
      }
      return lista;
    },
    attachDocument(docId: number): void {
      const id = Number(docId);
      if (!ctx.attachments.some((a) => a.documentId === id)) {
        ctx.attachments.push({
          documentId: id,
          description: `Documento GED #${id}`,
          fileName: `doc_${id}.pdf`,
          size: 0,
          uploadedBy: 'hAPI',
          uploadedAt: new Date().toISOString(),
        });
        ctx.onAttachDocument?.(id);
      }
    },
    getActualThread(_company?: number, _processId?: number, _state?: number): number {
      return 0;
    },
    getActiveStates(_processId?: number, _company?: number, _thread?: number): JavaArrayList<number> {
      return new JavaArrayList([ctx.currentState]);
    },
    calculateDeadLineHours(data: Date, segundos: number, _horas: number, _expediente: string): [Date, number] {
      const d = data instanceof Date ? new Date(data.getTime()) : new Date();
      return [d, Number(segundos) || 0];
    },
    setDueDate(_processId: number, _thread: number, _colleague: string, _date: Date, _seconds: number): void {
      ctx.onLog('info', 'hAPI.setDueDate simulado');
    },
  };
}

// ---------------------------------------------------------------------------
// Executor em sandbox `node:vm`

export interface SandboxOptions {
  origem: string;
  wkValues: Record<string, string | number | boolean | undefined>;
  getDatasetSync: (
    nome: string,
    fields: string[] | null,
    constraints: SimDatasetConstraint[] | null,
    sortFields: string[] | null,
  ) => SimDatasetResult;
  globalVarsMap: Map<string, unknown>;
  onLog: (entry: SimLogEntry) => void;
  onEmail?: (email: Omit<SimEmailEntry, 'id' | 'em'>) => void;
  renderEmailTemplate?: (templateId: string, params: Record<string, string>) => string;
  serverUrl?: string;
  hAPI?: ReturnType<typeof criarObjetoHapi>;
  extras?: Record<string, unknown>;
  timeoutMs?: number;
}

export function criarContextoSandbox(opcoes: SandboxOptions): vm.Context {
  const { java, org, Packages } = criarArvoreJava();
  const registrarLog = (nivel: SimLogEntry['nivel'], args: unknown[]) => {
    opcoes.onLog({
      em: new Date().toISOString(),
      nivel,
      origem: opcoes.origem,
      mensagem: args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '),
    });
  };

  const log = {
    info: (...args: unknown[]) => registrarLog('info', args),
    warn: (...args: unknown[]) => registrarLog('warn', args),
    error: (...args: unknown[]) => registrarLog('error', args),
    debug: (...args: unknown[]) => registrarLog('debug', args),
    // log.dir/trace/fatal existem no log do Fluig (log4j) e são usados nos projetos.
    dir: (...args: unknown[]) => registrarLog('debug', args),
    trace: (...args: unknown[]) => registrarLog('debug', args),
    fatal: (...args: unknown[]) => registrarLog('error', args),
  };

  const getValue = (chave: string): string => {
    const k = String(chave);
    const v = opcoes.wkValues[k];
    if (v === undefined || v === null) return '';
    return String(v);
  };

  const DatasetFactory = {
    createConstraint(
      fieldName: string,
      initialValue: unknown,
      finalValue: unknown,
      constraintType: number,
      likeSearch?: boolean,
    ): SimDatasetConstraint {
      return {
        fieldName: String(fieldName ?? ''),
        initialValue: initialValue === null || initialValue === undefined ? '' : String(initialValue),
        finalValue: finalValue === null || finalValue === undefined ? '' : String(finalValue),
        constraintType: Number(constraintType || 1),
        likeSearch: Boolean(likeSearch),
        getFieldName() { return this.fieldName; },
        getInitialValue() { return this.initialValue; },
        getFinalValue() { return this.finalValue; },
        getType() { return this.constraintType; },
        isLikeSearch() { return this.likeSearch; },
      };
    },
    getDataset(
      nome: string,
      fields?: string[] | null,
      constraints?: SimDatasetConstraint[] | null,
      sortFields?: string[] | null,
    ): FluigDatasetObject {
      const res = opcoes.getDatasetSync(
        String(nome),
        Array.isArray(fields) ? fields.map(String) : null,
        Array.isArray(constraints) ? constraints : null,
        Array.isArray(sortFields) ? sortFields.map(String) : null,
      );
      return criarDatasetFluig(res);
    },
  };

  const DatasetBuilder = {
    newDataset: () => criarDatasetFluig(),
  };

  const globalVars = {
    put(key: string, value: unknown) {
      opcoes.globalVarsMap.set(String(key), value);
    },
    get(key: string) {
      return opcoes.globalVarsMap.get(String(key)) ?? null;
    },
  };

  const notifier = {
    notify(
      remetente: string,
      templateId: string,
      parametros: unknown,
      destinatarios: unknown,
      mimeType?: string,
    ) {
      const paramsObj: Record<string, string> = {};
      if (parametros instanceof JavaHashMap) {
        for (const [k, v] of Object.entries(parametros.toObject())) {
          paramsObj[k] = v === undefined || v === null ? '' : String(v);
        }
      } else if (parametros && typeof parametros === 'object') {
        for (const [k, v] of Object.entries(parametros as Record<string, unknown>)) {
          paramsObj[k] = v === undefined || v === null ? '' : String(v);
        }
      }
      const destList: string[] = [];
      if (destinatarios instanceof JavaArrayList) {
        for (const d of destinatarios.toArray()) destList.push(String(d));
      } else if (Array.isArray(destinatarios)) {
        for (const d of destinatarios) destList.push(String(d));
      } else if (typeof destinatarios === 'string') {
        destList.push(destinatarios);
      }
      const tid = String(templateId ?? '');
      const corpoHtml = opcoes.renderEmailTemplate
        ? opcoes.renderEmailTemplate(tid, paramsObj)
        : paramsObj['CONTENT'] ?? paramsObj['content'] ?? JSON.stringify(paramsObj, null, 2);
      const assunto = paramsObj['subject'] ?? paramsObj['SUBJECT'] ?? `(sem assunto — ${tid})`;
      opcoes.onEmail?.({
        remetente: String(remetente ?? 'fluig-sim'),
        templateId: tid,
        assunto,
        destinatarios: destList,
        parametros: paramsObj,
        corpoHtml,
        mimeType: String(mimeType ?? 'text/html'),
      });
      registrarLog('info', [`notifier.notify → [${destList.join(', ')}] "${assunto}" (template ${tid})`]);
    },
  };

  const serverUrl = opcoes.serverUrl ?? 'http://127.0.0.1';
  const fluigAPI = {
    getPageService: () => ({
      getServerURL: () => serverUrl,
    }),
    getUserService: () => ({
      getCurrent: () => ({
        getCode: () => getValue('WKUser'),
        getLogin: () => getValue('WKUser'),
        getFullName: () => getValue('WKUser'),
        getEmail: () => `${getValue('WKUser')}@local.sim`,
      }),
    }),
    getSecurityService: () => ({
      getCurrentTenantId: () => Number(getValue('WKCompany') || 1),
    }),
    getAuthorizeClientService: () => ({
      invoke: (jsonData: string) => {
        registrarLog('warn', [`fluigAPI.getAuthorizeClientService().invoke chamado no simulador (sem chamada externa real): ${String(jsonData).slice(0, 200)}`]);
        return {
          getResult: () => JSON.stringify({ simulated: true, message: 'Configure um mock de dataset para simular integrações externas.' }),
          getHttpStatusResult: () => 200,
        };
      },
    }),
  };

  const ServiceManager = {
    getService: (code: string) => {
      registrarLog('warn', [`ServiceManager.getService("${code}"): serviços SOAP/Java externos não rodam offline — use um mock para este dataset.`]);
      throw new Error(`Serviço externo "${code}" não está disponível no simulador local. Crie um mock para este dataset na aba Datasets & Mocks.`);
    },
    getServiceInstance: (code: string) => {
      registrarLog('warn', [`ServiceManager.getServiceInstance("${code}"): serviço SOAP externo não disponível offline.`]);
      throw new Error(`Serviço externo "${code}" não está disponível no simulador local. Crie um mock para este dataset na aba Datasets & Mocks.`);
    },
  };

  const sandbox: Record<string, unknown> = {
    log,
    console: {
      log: (...a: unknown[]) => registrarLog('info', a),
      info: (...a: unknown[]) => registrarLog('info', a),
      warn: (...a: unknown[]) => registrarLog('warn', a),
      error: (...a: unknown[]) => registrarLog('error', a),
    },
    getValue,
    DatasetFactory,
    DatasetBuilder,
    ConstraintType: CONSTRAINT_TYPE,
    globalVars,
    notifier,
    fluigAPI,
    ServiceManager,
    java,
    org,
    Packages,
    ...(opcoes.hAPI ? { hAPI: opcoes.hAPI } : {}),
    ...(opcoes.extras ?? {}),
  };

  return vm.createContext(sandbox);
}

/** Executa código JS de servidor e invoca uma função nomeada (se existir) no contexto sandbox. */
export function executarFuncaoSandbox<T = unknown>(
  codigo: string,
  nomeFuncao: string,
  argumentos: unknown[],
  opcoes: SandboxOptions,
): { encontrada: boolean; retorno: T | undefined } {
  const timeout = opcoes.timeoutMs ?? 5_000;
  const ctx = criarContextoSandbox(opcoes);
  vm.runInContext(codigo, ctx, { filename: opcoes.origem, timeout });
  const fn = (ctx as Record<string, unknown>)[nomeFuncao];
  if (typeof fn !== 'function') return { encontrada: false, retorno: undefined };
  (ctx as Record<string, unknown>)['__fluigSimArgs'] = argumentos;
  const retorno = vm.runInContext(`${nomeFuncao}.apply(null, __fluigSimArgs)`, ctx, {
    filename: `${opcoes.origem}#${nomeFuncao}`,
    timeout,
  }) as T;
  return { encontrada: true, retorno };
}

/** Avalia uma expressão JS de gateway no contexto sandbox (com `hAPI`, `getValue`, `DatasetFactory`). */
export function avaliarExpressaoSandbox(expressao: string, opcoes: SandboxOptions): boolean {
  const timeout = opcoes.timeoutMs ?? 3_000;
  const ctx = criarContextoSandbox(opcoes);
  const valor = vm.runInContext(`Boolean(${expressao})`, ctx, { filename: opcoes.origem, timeout });
  return Boolean(valor);
}

export { JavaArrayList, JavaHashMap };
