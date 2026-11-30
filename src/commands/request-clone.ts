import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import type { PromptSenha } from '../guard.js';
import { promptPassword } from '../prompt.js';
import {
  abrirSolicitacao,
  formatarSolicitacao,
  lerCampo,
  lerSolicitacao,
  resolverResponsavel,
  versaoAtiva,
  type OpcoesSolicitacao,
  type PortaSolicitacao,
  type Solicitacao,
} from './request.js';

export const USO_CLONE = `  fluigctl request clone <número> --server <nome> [--to <estado>] [--assignee X] [--field campo=valor]... [--comment C] [--dry-run]
      abre uma solicitação nova do mesmo processo com o formulário da original, inclusive as linhas pai-filho (campo___N), sem os
      campos de sistema (documentid, version, cardid, companyid, tableid, masterid, anonymization_*, processo). Sem --to, vai para a
      etapa em que a original está; sem --assignee, para o responsável que a original teve naquela etapa (o pool, se houve) e, sem
      histórico, deixa o mecanismo escolher. --field troca um valor. Anexos não são copiados. É o jeito de repetir um caso sem refazer
      o formulário na tela`;

/**
 * Campos que o Fluig preenche sozinho no registro do formulário (e as cópias deles em cada linha pai-filho, `campo___N`). Mandá-los na
 * solicitação nova faria o card novo apontar para o registro da original. `processo` não é do Fluig: é o campo em que os formulários do
 * Sebrae guardam o número da solicitação, e a cópia herdaria o número errado.
 */
const SISTEMA = /^(documentid|version|cardid|companyid|tableid|masterid|processo|anonymization_\w*?)(___\d+)?$/i;

export interface PlanoClone {
  original: number;
  processId: string;
  versaoOriginal: number;
  versaoNova?: number;
  estado: number;
  nomeEstado: string;
  responsavel?: string;
  /** De onde veio o responsável: a linha de comando, o histórico da original, ou nenhum (o mecanismo da etapa escolhe). */
  origemResponsavel: 'assignee' | 'historico' | 'mecanismo';
  campos: Record<string, string>;
  descartados: string[];
  /** Quantas linhas pai-filho vão junto (os `___N` distintos). */
  linhasFilho: number;
  comentario: string;
}

/** Quem a original teve na etapa: o pool, se a tarefa caiu num (é o que o mecanismo devolveu), senão a primeira pessoa. */
export function responsavelNoHistorico(s: Solicitacao, estado: number): string | undefined {
  for (const m of [...s.movimentos].reverse().filter((x) => x.estado === estado)) {
    const quem = m.tarefas.map((t) => t.responsavel).filter((r) => r && r !== 'System:Auto');
    const pool = quem.find((r) => r.startsWith('Pool:'));
    if (pool ?? quem[0]) return pool ?? quem[0];
  }
  return undefined;
}

export function camposDaCopia(campos: Record<string, string>, trocas: Record<string, string>): { campos: Record<string, string>; descartados: string[]; linhasFilho: number } {
  const copia: Record<string, string> = {};
  const descartados: string[] = [];
  for (const [k, v] of Object.entries(campos)) {
    if (SISTEMA.test(k)) descartados.push(k);
    else copia[k] = v;
  }
  Object.assign(copia, trocas);
  const linhas = new Set(Object.keys(copia).map((k) => /___(\d+)$/.exec(k)?.[1]).filter(Boolean));
  return { campos: copia, descartados: descartados.sort(), linhasFilho: linhas.size };
}

/** Os campos preenchidos que a cópia mandou e o servidor não gravou igual (o evento de início do processo pode limpar ou recalcular). */
export function camposPerdidos(enviados: Record<string, string>, gravados: Record<string, string>): string[] {
  return Object.entries(enviados).filter(([k, v]) => v !== '' && gravados[k] !== v).map(([k]) => k).sort();
}

export async function planejarClone(
  o: OpcoesSolicitacao,
  id: number,
  opc: { estado?: number; responsavel?: string; trocas?: Record<string, string>; comentario?: string },
): Promise<PlanoClone> {
  const s = await lerSolicitacao(o, id);
  let estado = opc.estado;
  if (estado === undefined) {
    const abertas = [...new Set(s.movimentos.filter((m) => m.ativo && m.tarefas.some((t) => t.status === 0)).map((m) => m.estado))];
    if (abertas.length !== 1) {
      throw new ErroFluigctl(
        abertas.length === 0
          ? `a solicitação ${id} não está parada em nenhuma etapa (${s.status === 0 ? 'sem tarefa aberta' : s.status === 1 ? 'cancelada' : 'finalizada'}): diga a etapa da cópia com --to <estado>`
          : `a solicitação ${id} está em ${abertas.length} etapas ao mesmo tempo (${abertas.join(', ')}): diga a etapa da cópia com --to <estado>`,
        6,
      );
    }
    estado = abertas[0]!;
  }
  const nomeEstado = s.movimentos.find((m) => m.estado === estado)?.nomeEstado ?? '';
  const doHistorico = opc.responsavel === undefined ? responsavelNoHistorico(s, estado) : undefined;
  const responsavel = opc.responsavel !== undefined ? await resolverResponsavel(o, opc.responsavel) : doHistorico;
  const { campos, descartados, linhasFilho } = camposDaCopia(s.campos, opc.trocas ?? {});
  // A cópia abre na versão liberada; se a original é de outra, os números das etapas podem não ser os mesmos.
  const versaoNova = await versaoAtiva(o, s.processId).catch(() => undefined);
  return {
    original: id,
    processId: s.processId,
    versaoOriginal: s.versao,
    ...(versaoNova === undefined ? {} : { versaoNova }),
    estado,
    nomeEstado,
    ...(responsavel ? { responsavel } : {}),
    origemResponsavel: opc.responsavel !== undefined ? 'assignee' : doHistorico ? 'historico' : 'mecanismo',
    campos,
    descartados,
    linhasFilho,
    comentario: opc.comentario ?? `cópia da solicitação ${id} (fluigctl request clone)`,
  };
}

export function descreverPlano(p: PlanoClone): string {
  const quem = p.responsavel
    ? `${p.responsavel}${p.origemResponsavel === 'historico' ? ' (quem a original teve nessa etapa)' : ''}`
    : 'quem o mecanismo da etapa escolher';
  const l = [
    `cópia da solicitação ${p.original} (${p.processId} v${p.versaoOriginal})`,
    `  etapa:       ${p.estado}${p.nomeEstado ? ` "${p.nomeEstado}"` : ''}`,
    `  responsável: ${quem}`,
    `  formulário:  ${Object.keys(p.campos).length} campo(s)${p.linhasFilho ? `, ${p.linhasFilho} linha(s) pai-filho` : ''}; fora os de sistema: ${p.descartados.join(', ') || '(nenhum)'}`,
  ];
  if (p.versaoNova !== undefined && p.versaoNova !== p.versaoOriginal) {
    l.push(`  aviso: a original é da v${p.versaoOriginal} e a cópia abre na v${p.versaoNova}; confira se a etapa ${p.estado} é a mesma nas duas`);
  }
  return l.join('\n');
}

export async function clonarSolicitacao(o: OpcoesSolicitacao, plano: PlanoClone, dryRun: boolean): Promise<{ id?: number }> {
  return abrirSolicitacao(o, plano.processId, plano.campos, plano.comentario, dryRun, {
    estado: plano.estado,
    ...(plano.responsavel ? { responsavel: plano.responsavel } : {}),
  });
}

export async function comandoClone(argv: string[], deps: { porta?: PortaSolicitacao; prompt?: PromptSenha } = {}): Promise<void> {
  const uso = `uso:\n${USO_CLONE}`;
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      to: { type: 'string' },
      assignee: { type: 'string' },
      field: { type: 'string', multiple: true },
      comment: { type: 'string' },
      json: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const numero = positionals[0];
  if (!values.server || !numero || positionals.length !== 1 || !/^\d+$/.test(numero)) throw new ErroFluigctl(uso, 2);
  if (values.to !== undefined && !/^\d+$/.test(values.to)) throw new ErroFluigctl(`--to "${values.to}": use o número da etapa`, 2);
  const server = resolveServer(loadConfig(), values.server);
  const o: OpcoesSolicitacao = { server, senha: resolvePassword(server), prompt: deps.prompt ?? promptPassword, nome: values.server, ...(deps.porta ? { porta: deps.porta } : {}) };
  const plano = await planejarClone(o, Number(numero), {
    ...(values.to === undefined ? {} : { estado: Number(values.to) }),
    ...(values.assignee === undefined ? {} : { responsavel: values.assignee }),
    trocas: Object.fromEntries((values.field ?? []).map(lerCampo)),
    ...(values.comment === undefined ? {} : { comentario: values.comment }),
  });
  const dry = values['dry-run'];
  const r = await clonarSolicitacao(o, plano, dry);
  if (values.json) {
    console.log(JSON.stringify({ ...plano, simulacao: dry, ...(r.id ? { id: r.id } : {}) }, null, 2));
    return;
  }
  console.log(descreverPlano(plano));
  console.log(dry ? '\n[dry-run] nada foi enviado.' : `\nsolicitação ${r.id} aberta como cópia da ${plano.original}`);
  if (!r.id) return;
  const nova = await lerSolicitacao(o, r.id);
  const perdidos = camposPerdidos(plano.campos, nova.campos);
  if (perdidos.length) {
    console.log(`\naviso: ${perdidos.length} campo(s) enviados não ficaram como na original (um evento do processo ou do formulário mexeu neles): ${perdidos.join(', ')}`);
  }
  console.log(`\n${formatarSolicitacao(nova)}`);
}
