import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { checarProjeto, comandoCheck } from '../src/commands/check.js';

test('check: por padrão confere o que mudou no git, devolve artefatos e achados, e respeita --strict e --all', () => {
  const pasta = mkdtempSync(join(tmpdir(), 'check-cli-'));
  const anterior = process.cwd();
  const saidas: string[] = [], erros: string[] = [];
  const log = console.log, err = console.error;
  const rodar = (...args: string[]): number | undefined => {
    saidas.length = 0; erros.length = 0; process.exitCode = undefined;
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    console.error = (...p: unknown[]) => { erros.push(p.join(' ')); };
    try { comandoCheck(args); } finally { console.log = log; console.error = err; }
    const codigo = process.exitCode as number | undefined;
    process.exitCode = undefined;
    return codigo;
  };

  try {
    mkdirSync(join(pasta, 'datasets'), { recursive: true });
    writeFileSync(join(pasta, 'datasets', 'dsAntigo.js'), 'function createDataset() {\n  console.log("erro antigo");\n}\n');
    writeFileSync(join(pasta, 'datasets', 'dsLimpo.js'), 'function createDataset() { return null; }\n');
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: pasta, encoding: 'utf8' });
    git('init', '-q'); git('add', '.'); git('commit', '-q', '-m', 'base');

    process.chdir(pasta);
    // Nada alterado: ok mesmo com erro em arquivo antigo não tocado.
    assert.equal(rodar('--json'), undefined);
    const vazio = JSON.parse(saidas[0]!) as ReturnType<typeof checarProjeto>;
    assert.equal(vazio.ok, true);
    assert.equal(vazio.escopo, 'changed');
    assert.equal(vazio.conferidos, 0);
    assert.deepEqual(vazio.artefatos, []);

    // Altera dsLimpo com aviso (forEach): sem --strict passa, com --strict sai com 1.
    writeFileSync(join(pasta, 'datasets', 'dsLimpo.js'), 'function createDataset() { xs.forEach(function (x) {}); }\n');
    assert.equal(rodar('--json', '--server', 'hml'), undefined);
    const comAviso = JSON.parse(saidas[0]!) as ReturnType<typeof checarProjeto>;
    assert.equal(comAviso.ok, true);
    assert.equal(comAviso.avisos, 1);
    assert.equal(comAviso.artefatos.length, 1);
    assert.match(comAviso.artefatos[0]!.comando, /--server hml/);

    assert.equal(rodar('--strict', '--json'), 1);
    assert.equal((JSON.parse(saidas[0]!) as ReturnType<typeof checarProjeto>).ok, false);

    // --all pega o erro em dsAntigo.js.
    assert.equal(rodar('--all', '--json'), 1);
    const tudo = JSON.parse(saidas[0]!) as ReturnType<typeof checarProjeto>;
    assert.equal(tudo.escopo, 'all');
    assert.equal(tudo.erros, 1);
    assert.equal(tudo.porRegra['console-no-servidor'], 1);

    // Validação de flags conflitantes.
    assert.throws(() => rodar('--changed', '--all'), /não os dois/);
    assert.throws(() => rodar('--changed', 'datasets'), /não os dois/);
    assert.throws(() => rodar('--all', '--since', 'HEAD'), /--since vale só/);
  } finally {
    process.chdir(anterior);
    console.log = log; console.error = err;
    rmSync(pasta, { recursive: true, force: true });
  }
});
