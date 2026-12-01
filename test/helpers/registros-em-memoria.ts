import type { CampoRest, CardRest, PortaRegistros } from '../../src/commands/form-records.js';

/**
 * Formulários de um Fluig de mentira, na memória, com o comportamento medido da REST v2 de registros: as linhas pai-filho
 * entram por `campo___N` com `tableid___N` (no POST, a não ser que `postIgnoraLinhas`, e no PUT, que troca todas as linhas pelas do
 * corpo), e o `/childrens` as devolve com `rowId`/`tableId` soltos e o controle trocado (cardid = formulário, documentid = card).
 */
interface Card { version: number; values: Record<string, string>; linhas: Array<{ values: CampoRest[] }> }

export interface FluigEmMemoria {
  porta: PortaRegistros;
  forms: Map<number, Map<number, Card>>;
  /** Escritas na ordem: "POST 2217848", "PUT 2217848/5001"... */
  escritas: string[];
  /** Põe um registro com linhas já gravado (para a origem). */
  semear(documentId: number, campos: Record<string, string>, tabelas?: Record<string, Array<Record<string, string>>>): number;
}

export function fluigEmMemoria(campos: string[], opc: { postIgnoraLinhas?: boolean; inicio?: number } = {}): FluigEmMemoria {
  const forms = new Map<number, Map<number, Card>>();
  const escritas: string[] = [];
  let proximo = opc.inicio ?? 5000;
  const form = (doc: number) => { let f = forms.get(doc); if (!f) { f = new Map(); forms.set(doc, f); } return f; };

  /** Os `___N` do corpo viram as linhas, como o `/childrens` as devolve. */
  const linhasDoCorpo = (doc: number, card: number, valores: CampoRest[]): Array<{ values: CampoRest[] }> => {
    const porN = new Map<number, CampoRest[]>();
    for (const v of valores) {
      const m = /___(\d+)$/.exec(v.fieldId);
      if (!m) continue;
      const n = Number(m[1]);
      porN.set(n, [...(porN.get(n) ?? []), v]);
    }
    return [...porN].map(([n, vs]) => {
      const tabela = vs.find((v) => v.fieldId === `tableid___${n}`)?.value ?? '';
      return { values: [{ fieldId: 'rowId', value: String(n) }, { fieldId: 'tableId', value: tabela }, { fieldId: `cardid___${n}`, value: String(doc) }, { fieldId: `documentid___${n}`, value: String(card) }, { fieldId: `companyid___${n}`, value: '1' }, ...vs] };
    });
  };
  const doPai = (valores: CampoRest[]) => Object.fromEntries(valores.filter((v) => !/___\d+$/.test(v.fieldId) && v.fieldId !== 'rowId' && v.fieldId !== 'tableId').map((v) => [v.fieldId, v.value ?? '']));
  const json = (doc: number, id: number, c: Card): CardRest => ({ cardId: id, version: c.version, parentDocumentId: doc, activeVersion: true, values: Object.entries({ companyid: '1', anonymization_date: '', ...c.values }).map(([fieldId, value]) => ({ fieldId, value })), children: [] });

  const porta: PortaRegistros = {
    async nomesDeCampo() { return campos; },
    async formularios() { return []; },
    async listar(doc, q) {
      const condicoes = [...(q.filtro ?? '').matchAll(/(\w+) eq '([^']*)'/g)].map((m) => [m[1]!, m[2]!] as const);
      const todos = [...form(doc)].filter(([, c]) => condicoes.every(([k, v]) => c.values[k] === v));
      return todos.slice((q.pagina - 1) * q.porPagina, q.pagina * q.porPagina).map(([id, c]) => json(doc, id, c));
    },
    async ler(doc, id) {
      const c = form(doc).get(id);
      return c ? { card: json(doc, id, c) } : { ausente: 'Documento não encontrado' };
    },
    async filhos(doc, id, pagina, porPagina) {
      return (form(doc).get(id)?.linhas ?? []).slice((pagina - 1) * porPagina, pagina * porPagina);
    },
    async criar(doc, valores) {
      escritas.push(`POST ${doc}`);
      const id = proximo++;
      const c: Card = { version: 1000, values: doPai(valores), linhas: opc.postIgnoraLinhas ? [] : linhasDoCorpo(doc, id, valores) };
      form(doc).set(id, c);
      return json(doc, id, c);
    },
    async atualizar(doc, id, valores) {
      escritas.push(`PUT ${doc}/${id}`);
      const c = form(doc).get(id)!;
      Object.assign(c.values, doPai(valores));
      c.linhas = linhasDoCorpo(doc, id, valores);
      c.version += 1000;
      return json(doc, id, c);
    },
    async apagar(doc, id) { escritas.push(`DELETE ${doc}/${id}`); form(doc).delete(id); },
    async daSolicitacao() { return undefined; },
  };

  const semear: FluigEmMemoria['semear'] = (doc, valores, tabelas = {}) => {
    const id = proximo++;
    const corpo: CampoRest[] = [];
    let n = 1;
    for (const [t, linhas] of Object.entries(tabelas)) for (const l of linhas) { corpo.push({ fieldId: `tableid___${n}`, value: t }, ...Object.entries(l).map(([k, v]) => ({ fieldId: `${k}___${n}`, value: v }))); n++; }
    form(doc).set(id, { version: 1000, values: { ...valores }, linhas: linhasDoCorpo(doc, id, corpo) });
    return id;
  };
  return { porta, forms, escritas, semear };
}
