import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  arquivarArquivos,
  garantirPastaSegura,
  gravarJsonAtomico,
  limparPresenca,
  presencaAtiva,
  registrarPresenca,
} from '../src/estado-local.js';

test('estado-local: gravação atômica 0600, validação de pasta segura, presença e arquivamento', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'estado-local-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const pasta = join(base, 'segura');
  const arquivo = join(pasta, 'item.json');
  gravarJsonAtomico(arquivo, { a: 1 }, { fsync: true, pastaSegura: 'de teste' });
  assert.deepEqual(JSON.parse(readFileSync(arquivo, 'utf8')), { a: 1 });
  assert.equal(statSync(arquivo).mode & 0o077, 0);
  assert.equal(statSync(pasta).mode & 0o077, 0);

  // Presença ativa e limpeza.
  const espera = join(pasta, 'x.espera');
  assert.equal(presencaAtiva(espera, 8000), false);
  registrarPresenca(espera, 'de teste');
  assert.equal(presencaAtiva(espera, 8000), true);
  assert.equal(presencaAtiva(espera, 8000, Date.now() + 9000), false);
  limparPresenca(espera);
  assert.equal(presencaAtiva(espera, 8000), false);

  // Arquivamento.
  assert.equal(arquivarArquivos([arquivo]), 1);
  assert.equal(existsSync(arquivo), false);
  assert.equal(existsSync(`${arquivo}.removida`), true);

  // Rejeita symlink e permissão aberta.
  const link = join(base, 'link');
  symlinkSync(pasta, link);
  assert.throws(() => garantirPastaSegura(link, 'de teste'), /não é segura/);
  const aberta = join(base, 'aberta');
  garantirPastaSegura(aberta, 'de teste');
  chmodSync(aberta, 0o755);
  assert.throws(() => garantirPastaSegura(aberta, 'de teste'), /não é segura/);
});
