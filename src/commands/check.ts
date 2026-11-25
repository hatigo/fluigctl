import { parseArgs } from 'node:util';

import { ErroFluigctl } from '../errors.js';
import type { Achado } from '../lint/lint.js';
import { changedArtifacts, comandoSugerido, raizDoRepositorio, type Artefato } from './changed.js';
import { lintarPasta } from './lint.js';

export const USO_CHECK = `  fluigctl check [caminho...] [--changed [--since <ref>]] [--all] [--strict] [--server <nome>] [--json]
      conferência unificada antes de propor ou publicar: lista os artefatos alterados no git e roda o lint
      (ES5, eventos, formulário, campos cruzados e estrutura/padrão de diagramas). Sem caminhos e sem --all,
      confere só o que mudou no git (quando dentro de um repositório). Sai com 1 se achar erro (aviso só com --strict)`;

export type ArtefatoChecado = Artefato & { comando: string };

export interface ResultadoCheck {
  ok: boolean;
  escopo: 'changed' | 'all' | 'caminhos';
  conferidos: number;
  erros: number;
  avisos: number;
  porRegra: Record<string, number>;
  artefatos: ArtefatoChecado[];
  achados: Achado[];
}

export function checarProjeto(opcoes: {
  base: string;
  alvos?: string[];
  changed?: boolean;
  all?: boolean;
  since?: string;
  server?: string;
  strict?: boolean;
}): ResultadoCheck {
  const alvos = opcoes.alvos ?? [];
  let temGit = false;
  let raiz = opcoes.base;
  try {
    raiz = raizDoRepositorio(opcoes.base);
    temGit = true;
  } catch { /* fora de um repositório git */ }

  const modoChanged = opcoes.changed === true || (!opcoes.all && alvos.length === 0 && temGit);
  if (opcoes.changed && !temGit) throw new ErroFluigctl('não encontrei um repositório git nesta pasta para usar --changed', 3);

  const { conferidos, achados } = lintarPasta({
    base: opcoes.base,
    alvos,
    changed: modoChanged,
    ...(opcoes.since === undefined ? {} : { since: opcoes.since }),
  });

  const artefatos: ArtefatoChecado[] = modoChanged
    ? changedArtifacts(raiz, opcoes.since).artefatos.map((a) => ({
      ...a,
      comando: comandoSugerido(a, opcoes.server ?? '<servidor>'),
    }))
    : [];

  const erros = achados.filter((a) => a.severidade === 'erro').length;
  const avisos = achados.length - erros;
  const porRegra: Record<string, number> = {};
  for (const a of achados) porRegra[a.regra] = (porRegra[a.regra] ?? 0) + 1;
  const ok = erros === 0 && (!opcoes.strict || avisos === 0);

  return {
    ok,
    escopo: modoChanged ? 'changed' : alvos.length > 0 ? 'caminhos' : 'all',
    conferidos,
    erros,
    avisos,
    porRegra,
    artefatos,
    achados,
  };
}

function alvoDoArtefato(a: Artefato): string {
  if (a.tipo === 'dataset' || a.tipo === 'diagram' || a.tipo === 'gerado' || a.tipo === 'event' || a.tipo === 'mechanism' || a.tipo === 'nao-suportado') return a.arquivo;
  if (a.tipo === 'process') return a.processId;
  return a.pasta;
}

export function comandoCheck(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      changed: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      since: { type: 'string' },
      strict: { type: 'boolean', default: false },
      server: { type: 'string', short: 's' },
      json: { type: 'boolean', default: false },
    },
  });

  if (values.changed && values.all) throw new ErroFluigctl('use --changed ou --all, não os dois', 2);
  if (values.since !== undefined && (values.all || positionals.length > 0)) {
    throw new ErroFluigctl('--since vale só com --changed (ou sem caminhos)', 2);
  }
  if (values.changed && positionals.length > 0) {
    throw new ErroFluigctl('use --changed ou caminhos, não os dois', 2);
  }

  const r = checarProjeto({
    base: process.cwd(),
    alvos: positionals,
    changed: values.changed,
    all: values.all,
    strict: values.strict,
    ...(values.since === undefined ? {} : { since: values.since }),
    ...(values.server === undefined ? {} : { server: values.server }),
  });

  if (values.json) {
    console.log(JSON.stringify(r, null, 2));
  } else {
    if (r.artefatos.length > 0) {
      console.log(`Artefatos alterados (${r.artefatos.length}):`);
      for (const a of r.artefatos) {
        console.log(`  [${a.tipo}] ${alvoDoArtefato(a)}`);
        console.log(`    ${a.comando}`);
      }
    }
    for (const a of r.achados) {
      console.log(`${a.arquivo}:${a.linha}:${a.coluna}  ${a.severidade}  ${a.regra}  ${a.mensagem}`);
    }
    const resumoRegras = Object.entries(r.porRegra)
      .sort((x, y) => y[1] - x[1])
      .map(([regra, n]) => `${regra} ${n}`)
      .join(', ');
    console.error(
      `check (${r.escopo}): ${r.conferidos} arquivo(s) conferido(s): ${r.erros} erro(s), ${r.avisos} aviso(s)` +
        (resumoRegras ? ` — ${resumoRegras}` : ''),
    );
  }

  if (!r.ok) process.exitCode = 1;
}
