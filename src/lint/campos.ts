import { parse as parseJs, type Node } from 'acorn';
import { parse as parseHtml, type DefaultTreeAdapterTypes } from 'parse5';

import { lerMetadataStudio } from '../push/studio-metadata.js';
import type { Achado } from './lint.js';

/**
 * Campo de formulário que um script de workflow usa e o formulário do processo não tem. `hAPI.getCardValue("campo")` com o
 * nome errado devolve vazio e `setCardValue` grava num campo que ninguém lê, sem erro nenhum. A ligação processo → formulário
 * é o `cardIndex` do `.process` (o documentId do formulário no servidor) contra o `.metadata` que o Studio grava em cada
 * pasta de formulário; sem essa ligação certa, não se confere nada (um palpite aqui só geraria falso alarme).
 * Módulo sem acesso a disco: quem chama passa o `Leitor`.
 */
export interface Leitor {
  texto(caminho: string): string | undefined;
  bytes(caminho: string): Buffer | undefined;
  /** Nomes dentro de uma pasta (arquivos e subpastas), ou [] se ela não existe. */
  listar(pasta: string): string[];
}
export interface AchadoDeCampo extends Achado { processo: string }

type N = Node & { [chave: string]: unknown };
const filhos = (no: N): N[] => {
  const saida: N[] = [];
  for (const [chave, valor] of Object.entries(no)) {
    if (chave === 'loc' || chave === 'type') continue;
    for (const v of Array.isArray(valor) ? valor : [valor]) if (v && typeof v === 'object' && typeof (v as { type?: unknown }).type === 'string') saida.push(v as N);
  }
  return saida;
};

const semSufixo = (nome: string): string => nome.replace(/___\d+$/, '');

/** Os nomes dos campos de um HTML de formulário: o `name` de input, select e textarea (sem o `___N` das linhas de tabela). */
export function camposDoHtml(html: string): Set<string> {
  const nomes = new Set<string>();
  const raiz = parseHtml(html.replace(/^﻿/, ''));
  const ande = (n: DefaultTreeAdapterTypes.ParentNode): void => {
    for (const filho of n.childNodes) {
      if (!('tagName' in filho)) continue;
      const el = filho as DefaultTreeAdapterTypes.Element;
      if (el.tagName === 'input' || el.tagName === 'select' || el.tagName === 'textarea') {
        const nome = el.attrs.find((a) => a.name === 'name')?.value;
        if (nome) nomes.add(semSufixo(nome.trim()));
      }
      if (el.tagName === 'template') ande((el as unknown as { content: DefaultTreeAdapterTypes.DocumentFragment }).content);
      ande(el);
    }
  };
  ande(raiz);
  return nomes;
}

/** Os campos que o script lê ou grava pelo nome, com a linha: `getCardValue("x")` e `setCardValue("x", ...)`, com ou sem `hAPI.`. */
export function camposUsadosNoScript(texto: string): Array<{ nome: string; linha: number; coluna: number }> {
  let ast: N;
  try {
    const fonte = texto.replace(/\bfor\s+each\s*\(/g, (m) => m.replace('each', '    '));
    ast = parseJs(fonte, { ecmaVersion: 'latest', sourceType: 'script', locations: true, allowReturnOutsideFunction: true, allowHashBang: true }) as unknown as N;
  } catch { return []; }
  const usados: Array<{ nome: string; linha: number; coluna: number }> = [];
  const visita = (n: N): void => {
    if (n.type === 'CallExpression') {
      const callee = n['callee'] as N;
      const metodo = callee.type === 'Identifier' ? (callee['name'] as string) : callee.type === 'MemberExpression' && !callee['computed'] ? ((callee['property'] as N)['name'] as string | undefined) : undefined;
      const primeiro = (n['arguments'] as N[])[0];
      if ((metodo === 'getCardValue' || metodo === 'setCardValue') && primeiro && primeiro.type === 'Literal' && typeof primeiro['value'] === 'string') {
        const nome = semSufixo(primeiro['value'].trim());
        if (nome && !nome.startsWith('WK')) {
          const pos = (primeiro['loc'] as { start: { line: number; column: number } }).start;
          usados.push({ nome, linha: pos.line, coluna: pos.column + 1 });
        }
      }
    }
    for (const f of filhos(n)) visita(f);
  };
  visita(ast);
  return usados;
}

/**
 * Acha a pasta do formulário de um processo: o `cardIndex` numérico bate com o documentId de uma exportação do `.metadata` de
 * exatamente uma pasta; o `cardIndex` por nome bate com o nome da pasta. Sem certeza (nenhuma ou mais de uma), `undefined`.
 */
export function pastaDoFormulario(leitor: Leitor, baseForms: string, cardIndex: string): string | undefined {
  const pastas = leitor.listar(baseForms);
  if (!/^\d+$/.test(cardIndex)) return pastas.includes(cardIndex) ? cardIndex : undefined;
  const achadas = pastas.filter((p) => lerMetadataStudio(leitor.bytes(`${baseForms}/${p}/.metadata`))?.exportacoes.some((e) => String(e.documentId) === cardIndex));
  return achadas.length === 1 ? achadas[0] : undefined;
}

/** Todos os `.html` de uma pasta de formulário, de qualquer profundidade. */
function htmlsDe(leitor: Leitor, pasta: string): string[] {
  const saida: string[] = [];
  for (const nome of leitor.listar(pasta)) {
    const caminho = `${pasta}/${nome}`;
    if (/\.html?$/i.test(nome)) saida.push(caminho);
    else if (!nome.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(nome)) saida.push(...htmlsDe(leitor, caminho));
  }
  return saida;
}

/** Confere um processo (o caminho do `.process`, relativo à raiz). Devolve os achados nos scripts dele, e as pastas que usou. */
export function conferirProcesso(leitor: Leitor, processo: string): { achados: AchadoDeCampo[]; pastaDoForm?: string; scripts: string[] } {
  const m = /^(.*?)workflow\/diagrams\/([^/]+)\.process$/.exec(processo);
  const vazio = { achados: [], scripts: [] as string[] };
  if (!m) return vazio;
  const base = m[1]!, prefixo = m[2]!;
  const scripts = leitor.listar(`${base}workflow/scripts`).filter((n) => n.startsWith(`${prefixo}.`) && n.endsWith('.js')).sort().map((n) => `${base}workflow/scripts/${n}`);
  const xml = leitor.texto(processo);
  const cardIndex = xml ? /\bcardIndex="([^"]*)"/.exec(xml)?.[1] : undefined;
  if (!cardIndex || scripts.length === 0) return { ...vazio, scripts };
  const baseForms = `${base}forms`.replace(/^\/+/, '');
  const pasta = pastaDoFormulario(leitor, baseForms || 'forms', cardIndex);
  if (!pasta) return { ...vazio, scripts };
  const campos = new Set<string>();
  for (const html of htmlsDe(leitor, `${baseForms || 'forms'}/${pasta}`)) {
    const t = leitor.texto(html);
    if (t !== undefined) for (const c of camposDoHtml(t)) campos.add(c);
  }
  // Uma pasta de formulário sem nenhum campo (ou sem o HTML) não permite concluir nada.
  if (campos.size === 0) return { ...vazio, pastaDoForm: pasta, scripts };
  const minusculas = new Map([...campos].map((c) => [c.toLowerCase(), c]));
  const achados: AchadoDeCampo[] = [];
  for (const script of scripts) {
    const texto = leitor.texto(script);
    if (texto === undefined) continue;
    for (const u of camposUsadosNoScript(texto)) {
      if (campos.has(u.nome)) continue;
      const parecido = minusculas.get(u.nome.toLowerCase());
      achados.push({
        arquivo: script, linha: u.linha, coluna: u.coluna, regra: 'campo-inexistente', severidade: 'aviso', processo,
        mensagem: parecido
          ? `"${u.nome}" não é campo do formulário ${pasta}; só difere na caixa de "${parecido}" (o nome do campo diferencia maiúsculas e minúsculas)`
          : `"${u.nome}" não é campo do formulário ${pasta}: getCardValue devolve vazio e setCardValue grava num campo que ninguém lê. Confira o nome`,
      });
    }
  }
  return { achados, pastaDoForm: pasta, scripts };
}
