import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32 as crcDoNode } from 'node:zlib';
import { crc32, letraDaColuna, MAX_TEXTO_CELULA_XLSX, paraXlsx } from '../src/rm/xlsx.js';

/** Lê o zip pelo diretório central, como um leitor de verdade, e confere o CRC de cada arquivo. */
function lerZip(bytes: Uint8Array): Map<string, string> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fim = bytes.length - 22;
  assert.equal(v.getUint32(fim, true), 0x06054b50, 'fim do diretório central');
  const total = v.getUint16(fim + 10, true);
  let p = v.getUint32(fim + 16, true);
  const saida = new Map<string, string>();
  for (let i = 0; i < total; i++) {
    assert.equal(v.getUint32(p, true), 0x02014b50);
    const crc = v.getUint32(p + 16, true), tam = v.getUint32(p + 24, true), nomeLen = v.getUint16(p + 28, true), local = v.getUint32(p + 42, true);
    const nome = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nomeLen));
    assert.equal(v.getUint32(local, true), 0x04034b50);
    assert.equal(v.getUint16(local + 8, true), 0, 'sem compressão');
    const ini = local + 30 + v.getUint16(local + 26, true);
    const dados = bytes.subarray(ini, ini + tam);
    assert.equal(crcDoNode(dados), crc, `CRC de ${nome}`);
    saida.set(nome, new TextDecoder().decode(dados));
    p += 46 + nomeLen;
  }
  return saida;
}

test('crc32 bate com o do Node', () => {
  const dados = new TextEncoder().encode('fluigctl ç ã é');
  assert.equal(crc32(dados), crcDoNode(dados));
  assert.equal(crc32(new Uint8Array()), 0);
});

test('letraDaColuna: A, Z, AA, AZ, BA, XFD', () => {
  assert.deepEqual([0, 25, 26, 51, 52, 16383].map(letraDaColuna), ['A', 'Z', 'AA', 'AZ', 'BA', 'XFD']);
});

test('XLSX: zip válido com as partes do pacote e a planilha com cabeçalho, números, texto e nulos', () => {
  const { bytes, cortado } = paraXlsx({
    colunas: ['CODIGO', 'NOME', 'ATIVO'],
    linhas: [{ CODIGO: 1, NOME: 'Ana & <Bia> "x"', ATIVO: true }, { CODIGO: 2.5, NOME: null }, { CODIGO: '007', NOME: ' ç\nlinha ', ATIVO: false }],
  });
  assert.equal(cortado, false);
  const arquivos = lerZip(bytes);
  assert.deepEqual([...arquivos.keys()], ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']);
  const planilha = arquivos.get('xl/worksheets/sheet1.xml')!;
  assert.match(planilha, /<dimension ref="A1:C4"\/>/);
  assert.match(planilha, /<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">CODIGO<\/t><\/is><\/c>/);
  assert.match(planilha, /<c r="A2"><v>1<\/v><\/c>/);
  assert.match(planilha, /<c r="B2" t="inlineStr"><is><t xml:space="preserve">Ana &amp; &lt;Bia&gt; "x"<\/t><\/is><\/c>/);
  assert.match(planilha, /<c r="C2" t="b"><v>1<\/v><\/c>/);
  assert.match(planilha, /<row r="3"><c r="A3"><v>2.5<\/v><\/c><\/row>/, 'nulo não vira célula');
  assert.match(planilha, /<c r="A4" t="inlineStr"><is><t xml:space="preserve">007<\/t>/, 'texto numérico continua texto');
  assert.match(planilha, /<c r="B4" t="inlineStr"><is><t xml:space="preserve"> ç\nlinha <\/t>/);
  assert.match(planilha, /<c r="C4" t="b"><v>0<\/v><\/c>/);
});

test('XLSX: fórmula vira texto na célula, sem t="f" nem apóstrofo', () => {
  const planilha = lerZip(paraXlsx({ colunas: ['X'], linhas: [{ X: '=HYPERLINK("http://x","a")' }, { X: '@SUM(1)' }] }).bytes).get('xl/worksheets/sheet1.xml')!;
  assert.match(planilha, /<t xml:space="preserve">=HYPERLINK\("http:\/\/x","a"\)<\/t>/);
  assert.match(planilha, /<t xml:space="preserve">@SUM\(1\)<\/t>/);
  assert.doesNotMatch(planilha, /<f>|t="f"/);
});

test('XLSX: caracteres que o XML não admite são tirados; emoji e acento ficam', () => {
  const planilha = lerZip(paraXlsx({ colunas: ['X'], linhas: [{ X: 'a\u0000b\u0008c\u001fd￾e\uD800f😀ç' }] }).bytes).get('xl/worksheets/sheet1.xml')!;
  assert.match(planilha, /<t xml:space="preserve">abcdef😀ç<\/t>/);
});

test('XLSX: objeto vira JSON, infinito e NaN viram texto', () => {
  const planilha = lerZip(paraXlsx({ colunas: ['A', 'B', 'C'], linhas: [{ A: { k: 1 }, B: Infinity, C: Number.NaN }] }).bytes).get('xl/worksheets/sheet1.xml')!;
  assert.match(planilha, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">\{"k":1\}<\/t>/);
  assert.match(planilha, /<c r="B2" t="inlineStr"><is><t xml:space="preserve">Infinity<\/t>/);
  assert.match(planilha, /<c r="C2" t="inlineStr"><is><t xml:space="preserve">NaN<\/t>/);
});

test('XLSX: texto além do limite da célula é cortado e avisado', () => {
  const { bytes, cortado } = paraXlsx({ colunas: ['X'], linhas: [{ X: 'a'.repeat(MAX_TEXTO_CELULA_XLSX + 10) }] });
  assert.equal(cortado, true);
  const planilha = lerZip(bytes).get('xl/worksheets/sheet1.xml')!;
  assert.ok(planilha.includes(`>${'a'.repeat(MAX_TEXTO_CELULA_XLSX)}<`));
  assert.ok(!planilha.includes('a'.repeat(MAX_TEXTO_CELULA_XLSX + 1)));
});

test('XLSX: sem linhas e sem colunas ainda dá um arquivo válido', () => {
  assert.match(lerZip(paraXlsx({ colunas: ['A'], linhas: [] }).bytes).get('xl/worksheets/sheet1.xml')!, /<dimension ref="A1:A1"\/>/);
  assert.match(lerZip(paraXlsx({ colunas: [], linhas: [] }).bytes).get('xl/worksheets/sheet1.xml')!, /<dimension ref="A1:A1"\/>/);
});

test('XLSX: a saída é a mesma a cada vez', () => {
  const t = { colunas: ['A'], linhas: [{ A: 1 }] };
  assert.deepEqual(paraXlsx(t).bytes, paraXlsx(t).bytes);
});
