/**
 * Planilha Excel (.xlsx) a partir de um resultado tabular. Módulo puro, sem imports de Node: roda no
 * terminal (`--xlsx`) e no navegador (botão da tela do `ui`), então o arquivo sai igual nos dois e
 * não depende de biblioteca. O .xlsx é um zip de XML; aqui o zip guarda os arquivos sem compressão.
 *
 * Texto vai sempre como texto (`inlineStr`), nunca como fórmula: um valor do banco como `=HYPERLINK(...)`
 * aparece escrito na célula e não executa, sem precisar do `'` que o CSV põe na frente.
 */
import type { Tabela } from './tabela.js';
import { celula } from './tabela.js';

/** Limites do formato: linhas por planilha (com o cabeçalho), colunas e caracteres por célula. */
export const MAX_LINHAS_XLSX = 1_048_576;
export const MAX_COLUNAS_XLSX = 16_384;
export const MAX_TEXTO_CELULA_XLSX = 32_767;

export interface ResultadoXlsx {
  bytes: Uint8Array;
  /** Verdadeiro se faltou espaço (linhas, colunas ou texto de célula) e algo foi cortado. */
  cortado: boolean;
}

const TABELA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(dados: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of dados) c = TABELA_CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Nome de coluna do Excel para o índice base 0: 0 → A, 25 → Z, 26 → AA. */
export function letraDaColuna(indice: number): string {
  let n = indice + 1;
  let letras = '';
  while (n > 0) {
    const resto = (n - 1) % 26;
    letras = String.fromCharCode(65 + resto) + letras;
    n = Math.floor((n - 1) / 26);
  }
  return letras;
}

/** Sem caracteres que o XML 1.0 não admite (controles, U+FFFE/U+FFFF, substitutos soltos), já escapado. */
function textoXml(texto: string): string {
  return texto
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function celulaXml(ref: string, valor: unknown, estilo: string, aviso: { cortado: boolean }): string {
  if (valor === null || valor === undefined) return '';
  if (typeof valor === 'number' && Number.isFinite(valor)) return `<c r="${ref}"${estilo}><v>${valor}</v></c>`;
  if (typeof valor === 'boolean') return `<c r="${ref}"${estilo} t="b"><v>${valor ? 1 : 0}</v></c>`;
  let texto = celula(valor);
  if (texto.length > MAX_TEXTO_CELULA_XLSX) {
    texto = texto.slice(0, MAX_TEXTO_CELULA_XLSX);
    aviso.cortado = true;
  }
  // xml:space preserva espaços nas pontas e as quebras de linha dentro do texto.
  return `<c r="${ref}"${estilo} t="inlineStr"><is><t xml:space="preserve">${textoXml(texto)}</t></is></c>`;
}

function planilhaXml(tabela: Tabela, aviso: { cortado: boolean }): string {
  const colunas = tabela.colunas.slice(0, MAX_COLUNAS_XLSX);
  if (colunas.length < tabela.colunas.length) aviso.cortado = true;
  const linhas = tabela.linhas.slice(0, MAX_LINHAS_XLSX - 1);
  if (linhas.length < tabela.linhas.length) aviso.cortado = true;
  const cabecalho = colunas.map((nome, i) => celulaXml(`${letraDaColuna(i)}1`, nome, ' s="1"', aviso)).join('');
  const corpo = linhas
    .map((linha, i) => `<row r="${i + 2}">${colunas.map((nome, j) => celulaXml(`${letraDaColuna(j)}${i + 2}`, linha[nome], '', aviso)).join('')}</row>`)
    .join('');
  const ultima = `${letraDaColuna(Math.max(colunas.length, 1) - 1)}${linhas.length + 1}`;
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="A1:${ultima}"/>` +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    `<sheetData><row r="1">${cabecalho}</row>${corpo}</sheetData></worksheet>`
  );
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const ARQUIVOS_FIXOS: Array<[string, string]> = [
  ['[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
  ['_rels/.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
  ['xl/workbook.xml', `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Resultado" sheetId="1" r:id="rId1"/></sheets></workbook>`],
  ['xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
  // Estilo 0 é o padrão; o 1 é o cabeçalho em negrito.
  ['xl/styles.xml', `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`],
];

/** Zip sem compressão (método 0), data fixa para a saída ser a mesma a cada vez. */
function zip(arquivos: Array<[string, Uint8Array]>): Uint8Array {
  const locais: Uint8Array[] = [];
  const centrais: Uint8Array[] = [];
  const nomeBytes = new TextEncoder();
  let deslocamento = 0;
  for (const [nome, dados] of arquivos) {
    const n = nomeBytes.encode(nome);
    const crc = crc32(dados);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // nomes em UTF-8
    local.setUint16(8, 0, true);
    local.setUint16(10, 0, true);
    local.setUint16(12, 0x0021, true); // 1980-01-01
    local.setUint32(14, crc, true);
    local.setUint32(18, dados.length, true);
    local.setUint32(22, dados.length, true);
    local.setUint16(26, n.length, true);
    locais.push(new Uint8Array(local.buffer), n, dados);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0800, true);
    central.setUint16(14, 0x0021, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, dados.length, true);
    central.setUint32(24, dados.length, true);
    central.setUint16(28, n.length, true);
    central.setUint32(42, deslocamento, true);
    centrais.push(new Uint8Array(central.buffer), n);
    deslocamento += 30 + n.length + dados.length;
  }
  const tamanhoCentral = centrais.reduce((soma, parte) => soma + parte.length, 0);
  const fim = new DataView(new ArrayBuffer(22));
  fim.setUint32(0, 0x06054b50, true);
  fim.setUint16(8, arquivos.length, true);
  fim.setUint16(10, arquivos.length, true);
  fim.setUint32(12, tamanhoCentral, true);
  fim.setUint32(16, deslocamento, true);
  const partes = [...locais, ...centrais, new Uint8Array(fim.buffer)];
  const saida = new Uint8Array(partes.reduce((soma, parte) => soma + parte.length, 0));
  let posicao = 0;
  for (const parte of partes) {
    saida.set(parte, posicao);
    posicao += parte.length;
  }
  return saida;
}

export function paraXlsx(tabela: Tabela): ResultadoXlsx {
  const aviso = { cortado: false };
  const texto = new TextEncoder();
  const arquivos: Array<[string, Uint8Array]> = ARQUIVOS_FIXOS.map(([nome, conteudo]) => [nome, texto.encode(conteudo)]);
  arquivos.push(['xl/worksheets/sheet1.xml', texto.encode(planilhaXml(tabela, aviso))]);
  return { bytes: zip(arquivos), cortado: aviso.cortado };
}
