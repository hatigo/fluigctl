import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { ErroFluigctl } from '../errors.js';
import { classeDoArquivo, lintarArquivo, REGRAS, type Achado } from '../lint/lint.js';
import { conferirCamposNoDisco } from '../lint/campos-disco.js';
import { arquivosAlterados, raizDoRepositorio } from './changed.js';

export const USO_LINT = `  fluigctl lint [caminho...] [--changed [--since <ref>]] [--strict] [--json] [--regras]
      confere o código do projeto contra as regras da skill fluig-patterns, sem servidor: ES5 (Rhino) nos
      scripts do servidor, campo disabled/setEnabled(false), interruptor de teste ligado, throw que escapa de
      evento, service task vazia, senha no código e, nos diagramas (.process), o que o "diagram check" acha.
      Sem caminho, confere a pasta atual. --changed só o que o git alterou. Sai com 1 se achar erro
      (aviso só com --strict); --regras lista as regras`;

/** Pastas ocultas (`.git`, `.worktrees`, `.atlas`, `workflow/.resources`) ficam de fora: são cópias e arquivos gerados. */
const IGNORADAS = new Set(['node_modules', 'dist']);

function arquivosDe(alvo: string): string[] {
  const info = statSync(alvo);
  if (info.isFile()) return [alvo];
  const saida: string[] = [];
  for (const entrada of readdirSync(alvo, { withFileTypes: true })) {
    if (IGNORADAS.has(entrada.name) || entrada.name.startsWith('.')) continue;
    const caminho = join(alvo, entrada.name);
    if (entrada.isDirectory()) saida.push(...arquivosDe(caminho));
    else if (/\.(js|html?|process)$/i.test(entrada.name)) saida.push(caminho);
  }
  return saida;
}

/** Os caminhos são lidos contra a raiz do git (ou a pasta atual), para que `datasets/`, `forms/` e `workflow/scripts/` apareçam. */
function raizDoProjeto(): string {
  try { return raizDoRepositorio(process.cwd()); } catch { return process.cwd(); }
}

export function comandoLint(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { changed: { type: 'boolean', default: false }, since: { type: 'string' }, strict: { type: 'boolean', default: false }, json: { type: 'boolean', default: false }, regras: { type: 'boolean', default: false } },
  });
  if (values.regras) {
    for (const r of REGRAS) console.log(`${r.id.padEnd(22)} ${r.severidade.padEnd(5)}  ${r.aplica.padEnd(32)}  ${r.descricao}`);
    return;
  }
  if (values.since !== undefined && !values.changed) throw new ErroFluigctl('--since vale só com --changed', 2);
  if (values.changed && positionals.length > 0) throw new ErroFluigctl('use --changed ou caminhos, não os dois', 2);
  const raiz = raizDoProjeto();
  let arquivos: string[];
  if (values.changed) {
    arquivos = arquivosAlterados(raiz, values.since).map((a) => join(raiz, a)).filter((a) => existsSync(a));
  } else {
    arquivos = [];
    for (const alvo of positionals.length ? positionals : ['.']) {
      const caminho = resolve(alvo);
      if (!existsSync(caminho)) throw new ErroFluigctl(`não encontrei ${alvo}`, 3);
      arquivos.push(...arquivosDe(caminho));
    }
  }
  const achados: Achado[] = [];
  let conferidos = 0;
  for (const arquivo of new Set(arquivos)) {
    const doProjeto = relative(raiz, arquivo).split(sep).join('/');
    if (doProjeto.startsWith('..') || !classeDoArquivo(doProjeto)) continue;
    conferidos++;
    for (const a of lintarArquivo(doProjeto, readFileSync(arquivo, 'utf8'))) achados.push({ ...a, arquivo: relative(process.cwd(), arquivo).split(sep).join('/') });
  }
  // O que cruza arquivos: o campo que um script usa contra o formulário do processo. Só os processos que o escopo toca.
  const escopo = new Set([...arquivos].map((a) => resolve(a)));
  for (const a of conferirCamposNoDisco(raiz, escopo).achados) achados.push({ arquivo: relative(process.cwd(), a.arquivo).split(sep).join('/'), linha: a.linha, coluna: a.coluna, regra: a.regra, severidade: a.severidade, mensagem: a.mensagem });
  achados.sort((a, b) => a.arquivo.localeCompare(b.arquivo) || a.linha - b.linha || a.coluna - b.coluna);
  const erros = achados.filter((a) => a.severidade === 'erro').length;
  const avisos = achados.length - erros;
  if (values.json) console.log(JSON.stringify({ conferidos, erros, avisos, achados }, null, 2));
  else {
    for (const a of achados) console.log(`${a.arquivo}:${a.linha}:${a.coluna}  ${a.severidade}  ${a.regra}  ${a.mensagem}`);
    const porRegra = new Map<string, number>();
    for (const a of achados) porRegra.set(a.regra, (porRegra.get(a.regra) ?? 0) + 1);
    console.error(`${conferidos} arquivo(s) conferido(s): ${erros} erro(s), ${avisos} aviso(s)${porRegra.size ? ` — ${[...porRegra].sort((x, y) => y[1] - x[1]).map(([r, n]) => `${r} ${n}`).join(', ')}` : ''}`);
  }
  if (erros > 0 || (values.strict && avisos > 0)) process.exitCode = 1;
}
