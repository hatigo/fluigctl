import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

import { SKILLS } from '../src/commands/skill.js';

/** As skills moram em `skills/` na raiz do pacote; o teste roda de `dist/test`. */
const RAIZ = resolve(dirname(new URL(import.meta.url).pathname), '..', '..');
const SKILLS_DIR = join(RAIZ, 'skills');

function arquivosMd(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? arquivosMd(p) : n.endsWith('.md') ? [p] : []; });
}

test('cada skill do pacote tem pasta, SKILL.md com nome e descrição, e a lista SKILLS é a das pastas', () => {
  const pastas = readdirSync(SKILLS_DIR).filter((n) => statSync(join(SKILLS_DIR, n)).isDirectory()).sort();
  assert.deepEqual([...SKILLS].sort(), pastas, 'toda pasta em skills/ está em SKILLS, e vice-versa');
  for (const nome of SKILLS) {
    const texto = readFileSync(join(SKILLS_DIR, nome, 'SKILL.md'), 'utf8');
    const cabecalho = /^---\n([\s\S]*?)\n---\n/.exec(texto)?.[1] ?? '';
    assert.match(cabecalho, new RegExp(`^name: ${nome}$`, 'm'), `${nome}: o name do cabeçalho é o da pasta`);
    const descricao = /^description: (.+)$/m.exec(cabecalho)?.[1] ?? '';
    assert.ok(descricao.length > 80 && descricao.length <= 1500, `${nome}: descrição com tamanho útil (${descricao.length})`);
  }
});

test('o núcleo de cada skill é curto; o que é longo mora em references/', () => {
  for (const nome of SKILLS) {
    const linhas = readFileSync(join(SKILLS_DIR, nome, 'SKILL.md'), 'utf8').split('\n').length;
    assert.ok(linhas <= 260, `${nome}/SKILL.md tem ${linhas} linhas: passou de 260, mova o detalhe para references/ (cada sessão do agente paga o núcleo inteiro)`);
  }
});

test('todo link relativo nos .md das skills aponta para um arquivo que existe', () => {
  let conferidos = 0;
  for (const arquivo of arquivosMd(SKILLS_DIR)) {
    const texto = readFileSync(arquivo, 'utf8').replace(/```[\s\S]*?```/g, '');
    for (const [, alvo] of texto.matchAll(/\]\((?!https?:|#|mailto:)([^)\s#]+)(?:#[^)]*)?\)/g)) {
      conferidos++;
      assert.ok(existsSync(resolve(dirname(arquivo), alvo!)), `${arquivo.replace(RAIZ + '/', '')}: o link "${alvo}" não existe`);
    }
  }
  assert.ok(conferidos >= 10, `esperava conferir os links do índice das referências (conferi ${conferidos})`);
});

test('a skill de suporte cobre os comandos de suporte e a regra de que escrever é do humano', () => {
  const suporte = readFileSync(join(SKILLS_DIR, 'fluig-support', 'SKILL.md'), 'utf8');
  for (const comando of ['request stuck', 'request health', 'request find', 'request diagnose', 'request show', 'logs summary', 'request move', 'request cancel', '--rat', 'fluigctl activity']) assert.ok(suporte.includes(comando), `a skill de suporte menciona "${comando}"`);
  assert.match(suporte, /never in production/i);
  // As duas skills ensinam o caminho de propor em produção e que a pessoa decide só no diálogo do fluig_approve.
  for (const nome of ['fluig-support', 'fluig-deploy']) {
    const texto = readFileSync(join(SKILLS_DIR, nome, 'SKILL.md'), 'utf8');
    assert.match(texto, /fluigctl propose/, `${nome} ensina a propor`);
    assert.match(texto, /fluig_approve/, `${nome} ensina a levar a proposta ao diálogo`);
    assert.doesNotMatch(texto, /aprovacao: todas|fluigctl policy|approve it in `fluigctl ui`|under \*\*Pendentes\*\*/, `${nome} não ensina outro caminho de aprovação`);
  }
  for (const nome of ['fluig-support', 'fluig-deploy']) assert.match(readFileSync(join(SKILLS_DIR, nome, 'SKILL.md'), 'utf8'), /fluigctl context --json/, `${nome} começa pelo contexto`);
  for (const nome of ['fluig-support', 'fluig-deploy']) assert.match(readFileSync(join(SKILLS_DIR, nome, 'SKILL.md'), 'utf8'), /fluigctl ask/, `${nome} ensina a perguntar`);
  for (const nome of ['fluig-support', 'fluig-deploy']) assert.match(readFileSync(join(SKILLS_DIR, nome, 'SKILL.md'), 'utf8'), /fluigctl inbox/, `${nome} ensina a ler as mensagens da pessoa`);
});
