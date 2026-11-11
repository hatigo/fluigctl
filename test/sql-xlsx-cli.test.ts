import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ErroFluigctl } from '../src/errors.js';
import { comandoSql, gravarXlsx } from '../src/commands/sql.js';

test('--xlsx não combina com --json nem --csv, e a recusa vem antes de qualquer acesso ao servidor', async () => {
  for (const outro of ['--json', '--csv']) {
    await assert.rejects(
      comandoSql(['run', '--rm', 'x', '--query', 'select 1', outro, '--xlsx', 'a.xlsx']),
      (e) => e instanceof ErroFluigctl && e.codigo === 2 && /só um entre --json, --csv e --xlsx/.test(e.message),
    );
  }
});

test('gravarXlsx grava um zip no arquivo e avisa no erro padrão; caminho inválido dá erro de resolução', () => {
  const pasta = mkdtempSync(join(tmpdir(), 'fluigctl-xlsx-'));
  const avisos: string[] = [];
  const original = console.error;
  console.error = (...partes: unknown[]) => { avisos.push(partes.join(' ')); };
  try {
    const arquivo = join(pasta, 'saida.xlsx');
    gravarXlsx(arquivo, { colunas: ['N'], linhas: [{ N: 1 }] });
    assert.deepEqual([...readFileSync(arquivo).subarray(0, 4)], [80, 75, 3, 4]);
    assert.deepEqual(avisos, [`planilha gravada em ${arquivo}`]);
    assert.throws(() => gravarXlsx(join(pasta, 'nao-existe', 'saida.xlsx'), { colunas: ['N'], linhas: [] }), (e) => e instanceof ErroFluigctl && e.codigo === 6);
  } finally {
    console.error = original;
    rmSync(pasta, { recursive: true, force: true });
  }
});
