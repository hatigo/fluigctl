/**
 * Resultado tabular (colunas e linhas) e seus formatos de saída. Módulo puro, sem
 * imports de Node: roda no terminal (`sentence run`) e no navegador (tela do `ui`), então
 * texto, CSV e JSON saem iguais nos dois.
 */
export interface Tabela {
  colunas: string[];
  linhas: Array<Record<string, unknown>>;
}

/** O texto de uma célula: vazio para nulo, JSON para objeto, o próprio texto ou número nos demais. */
export function celula(valor: unknown): string {
  if (valor === null || valor === undefined) return '';
  if (typeof valor === 'string') return valor;
  if (typeof valor === 'object') return JSON.stringify(valor);
  return String(valor);
}

export interface OpcoesCsv {
  /** Padrão `,`. O Excel em português do Brasil espera `;`. */
  separador?: string;
  /** Marca de UTF-8 no começo, para o Excel não estragar os acentos. */
  bom?: boolean;
  /**
   * Padrão ligado. Texto que começa com `=`, `+`, `-`, `@`, tab ou retorno vira fórmula ao abrir no
   * Excel ou no LibreOffice (injeção de fórmula: um valor do banco pode ser `=HYPERLINK(...)`). Esses
   * textos ganham um `'` na frente; números e nulos não mudam.
   */
  protegerFormulas?: boolean;
}

export function paraCsv(tabela: Tabela, opcoes: OpcoesCsv = {}): string {
  const separador = opcoes.separador ?? ',';
  const proteger = opcoes.protegerFormulas ?? true;
  const campo = (valor: unknown): string => {
    let texto = celula(valor);
    if (proteger && typeof valor === 'string' && /^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`;
    return /["\r\n]/.test(texto) || texto.includes(separador) ? `"${texto.replace(/"/g, '""')}"` : texto;
  };
  const linhas = [
    tabela.colunas.map(campo).join(separador),
    ...tabela.linhas.map((linha) => tabela.colunas.map((coluna) => campo(linha[coluna])).join(separador)),
  ];
  return `${opcoes.bom ? '﻿' : ''}${linhas.join('\r\n')}\r\n`;
}

/** Lista de objetos com todas as colunas em cada um (nulo onde faltou), na ordem das colunas. */
export function paraJson(tabela: Tabela): string {
  const objetos = tabela.linhas.map((linha) => Object.fromEntries(tabela.colunas.map((coluna) => [coluna, linha[coluna] ?? null])));
  return `${JSON.stringify(objetos, null, 2)}\n`;
}

/** Colunas alinhadas para o terminal; texto longo é cortado com reticências e quebras viram espaço. */
export function paraTexto(tabela: Tabela, larguraMaxima = 48): string {
  if (tabela.colunas.length === 0) return '(sem colunas)\n';
  const corta = (texto: string): string => {
    const uma = texto.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');
    return uma.length > larguraMaxima ? `${uma.slice(0, larguraMaxima - 1)}…` : uma;
  };
  const nomes = tabela.colunas.map((coluna) => corta(coluna));
  const celulas = tabela.linhas.map((linha) => tabela.colunas.map((coluna) => corta(celula(linha[coluna]))));
  const larguras = nomes.map((nome, i) => Math.max(nome.length, ...celulas.map((linha) => linha[i]!.length)));
  const monta = (partes: string[]): string => partes.map((parte, i) => parte.padEnd(larguras[i]!)).join('  ').trimEnd();
  return `${[monta(nomes), monta(larguras.map((n) => '-'.repeat(n))), ...celulas.map(monta)].join('\n')}\n`;
}
