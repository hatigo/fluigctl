import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoDb } from '../src/commands/db.js';
import { normalizar } from '../src/dicionario/dados.js';
import { buscarFluig, carregarFluig, dominiosFluig, tabelaFluig } from '../src/dicionario/fluig.js';
import { buscarRm, ligacoesRm, tabelaRm } from '../src/dicionario/rm.js';
import { ErroFluigctl } from '../src/errors.js';

async function saida(args: string[]): Promise<string> {
  const linhas: string[] = [];
  const original = console.log;
  console.log = (...partes: unknown[]) => { linhas.push(partes.join(' ')); };
  try { await comandoDb(args); } finally { console.log = original; }
  return linhas.join('\n');
}

test('normalizar tira acento e caixa', () => {
  assert.equal(normalizar('Lançamento DÉBITO'), 'lancamento debito');
});

test('o dicionário do Fluig traz as 333 tabelas, 2.809 colunas e 568 relações do pacote de origem', () => {
  const tabelas = carregarFluig();
  assert.equal(tabelas.length, 333);
  assert.equal(tabelas.reduce((n, t) => n + t.columns.length, 0), 2809);
  assert.equal(tabelas.reduce((n, t) => n + t.relationships.length, 0), 568);
  assert.equal(dominiosFluig().reduce((n, d) => n + d.tabelas, 0), 333);
});

test('Fluig: tabela por nome sem diferenciar caixa; busca põe o nome exato antes do que só contém', () => {
  assert.equal(tabelaFluig(' proces_workflow ')?.name, 'PROCES_WORKFLOW');
  assert.equal(tabelaFluig('NAO_EXISTE'), undefined);
  const r = buscarFluig('proces_workflow');
  assert.equal(r.tabelas[0]?.nome, 'PROCES_WORKFLOW');
  assert.ok(r.tabelas.length > 1, 'as que só contêm o nome vêm depois');
  assert.ok(buscarFluig('workflow', 2).tabelas.length <= 2);
  assert.deepEqual(buscarFluig('   '), { tabelas: [], colunas: [] });
  assert.ok(buscarFluig('workflow', 50, 'bpm-workflow').tabelas.every((t) => t.dominio === 'bpm-workflow'));
});

test('Fluig: a busca acha pela descrição, sem acento', () => {
  const r = buscarFluig('solicitacao');
  assert.ok(r.tabelas.some((t) => t.nome === 'PROCES_WORKFLOW'));
});

test('RM: tabela, descrição da tabela, colunas e ligações; o dicionário é descomprimido uma vez numa pasta de estado', async () => {
  const estado = mkdtempSync(join(tmpdir(), 'dic-'));
  const anterior = process.env['XDG_STATE_HOME'];
  process.env['XDG_STATE_HOME'] = estado;
  try {
    const flan = await tabelaRm('flan');
    assert.equal(flan?.tabela, 'FLAN');
    assert.equal(flan?.descricao, 'Lançamentos');
    assert.ok(flan!.colunas.length > 10 && flan!.colunas.every((c) => c.coluna !== '#'));
    assert.equal(await tabelaRm('NAO_EXISTE_XYZ'), undefined);
    const dir = join(estado, 'fluigctl', 'dicionario');
    assert.ok(existsSync(dir));
    assert.match(readdirSync(dir).join(), /^rm-[0-9a-f]{12}\.db$/, 'um arquivo final, sem sobra temporária');

    const ligacoes = await ligacoesRm('FLAN');
    assert.ok(ligacoes.length > 0);
    assert.ok(ligacoes.every((l) => l.mestre && l.filha && (l.mestre === 'FLAN' || l.filha === 'FLAN')));
    assert.ok(ligacoes.some((l) => l.camposMestre.length > 1), 'chave composta vira lista de campos');

    const r = await buscarRm('lancamento', 5);
    assert.ok(r.tabelas.length > 0 && r.tabelas.length <= 5);
    assert.equal((await buscarRm('FLAN', 3)).tabelas[0]?.nome, 'FLAN');
    assert.deepEqual(await buscarRm(''), { tabelas: [], colunas: [] });
  } finally {
    if (anterior === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = anterior;
    rmSync(estado, { recursive: true, force: true });
  }
});

test('comando db: busca, descrição, JSON e erros com o que fazer', async () => {
  assert.match(await saida(['fluig', 'search', 'proces_workflow', '--limit', '3']), /^Tabelas\nTABELA +DESCRIÇÃO\n-+ +-+\nPROCES_WORKFLOW /);
  assert.match(await saida(['fluig', 'table', 'PROCES_WORKFLOW']), /Chave primária: COD_EMPRESA, NUM_PROCES/);
  assert.equal((JSON.parse(await saida(['fluig', 'table', 'PROCES_WORKFLOW', '--json'])) as { name: string }).name, 'PROCES_WORKFLOW');
  assert.match(await saida(['fluig', 'search', 'zzzzqqqq']), /Nada encontrado/);
  assert.match(await saida(['fluig', 'domains']), /bpm-workflow +56/);
  assert.match(await saida(['rm', 'table', 'FLAN']), /^FLAN {2}Lançamentos\n\nCOLUNA/);
  const recusa = (args: string[], texto: RegExp, codigo: number) =>
    assert.rejects(comandoDb(args), (e) => e instanceof ErroFluigctl && e.codigo === codigo && texto.test(e.message), args.join(' '));
  await recusa([], /uso: fluigctl db/, 2);
  await recusa(['oracle', 'search', 'x'], /uso: fluigctl db/, 2);
  await recusa(['fluig', 'search'], /search <texto>/, 2);
  await recusa(['fluig', 'table', 'A', 'B'], /table <TABELA>/, 2);
  await recusa(['fluig', 'table', 'NAO_EXISTE'], /não está no dicionário do Fluig.*db fluig search/, 6);
  await recusa(['rm', 'search', 'x', '--limit', '0'], /--limit/, 2);
  await recusa(['rm', 'domains'], /só existe no dicionário do Fluig/, 2);
  await recusa(['rm', 'search', 'x', '--domain', 'd'], /--domain só existe/, 2);
});
