import type { ItemDeMove } from '../propostas.js';
import type { Conferencia } from '../web/acoes-solicitacao.js';
import { ProjectError } from '../web/project.js';

/**
 * Mover várias solicitações numa proposta só. Cada item é o move comum das ações do suporte (`acoes.acao`): assume a tarefa do pool,
 * passa pelo porteiro de produção, grava o histórico e relê a solicitação para conferir. Um item que não bate (saiu da etapa de origem,
 * fechou, é de outro processo) ou que falha não para os outros: a simulação e o resultado dizem item por item o que aconteceu.
 */
export type MoverItem = (item: ItemDeMove, simular: boolean) => Promise<Record<string, unknown>>;

interface EtapaAtual { estado: number; nome: string; responsavel: string }
export interface SimulacaoDoItem extends ItemDeMove { processoAtual?: string; atual?: EtapaAtual; avisos: string[]; problema?: string }
export interface ResultadoDoItem extends ItemDeMove { estado: 'movida' | 'incerta' | 'nao-movida'; texto: string }

const primeiraLinha = (erro: unknown): string => (erro instanceof Error ? erro.message : String(erro)).split('\n')[0]!.trim();
const rotulo = (i: ItemDeMove, processo?: string): string => `${i.numero}${processo ? ` ${processo}` : ''}`;
const outroProcesso = (i: ItemDeMove, processoAtual: unknown): string | undefined =>
  i.processo !== undefined && processoAtual !== i.processo ? `é de ${typeof processoAtual === 'string' ? processoAtual : 'outro processo'}, não de ${i.processo}` : undefined;

export async function simularMoveEmLote(itens: ItemDeMove[], mover: MoverItem): Promise<{ itens: SimulacaoDoItem[]; prontas: number; resumo: string }> {
  const r: SimulacaoDoItem[] = [];
  for (const item of itens) {
    try {
      const s = await mover(item, true);
      const atual = s['de'] as EtapaAtual;
      const processoAtual = typeof s['processId'] === 'string' ? s['processId'] : undefined;
      const avisos: string[] = [];
      if (atual.responsavel && !atual.responsavel.startsWith('Pool:')) avisos.push(`a tarefa está com ${atual.responsavel}, não num pool: mover tira a tarefa dessa pessoa`);
      const problema = outroProcesso(item, processoAtual);
      r.push({ ...item, ...(processoAtual ? { processoAtual } : {}), atual, avisos, ...(problema ? { problema } : {}) });
    } catch (erro) {
      r.push({ ...item, avisos: [], problema: primeiraLinha(erro) });
    }
  }
  const prontas = r.filter((x) => !x.problema).length;
  const comAviso = r.filter((x) => !x.problema && x.avisos.length).length;
  const linhas = r.map((x) => x.problema
    ? `- ${rotulo(x, x.processo)}: NÃO MOVE (esperada na ${x.de}, iria para a ${x.para}): ${x.problema}`
    : `- ${rotulo(x, x.processoAtual)}: ${x.atual!.estado}${x.atual!.nome ? ` "${x.atual!.nome}"` : ''} -> ${x.para}${x.atual!.responsavel ? `, hoje com ${x.atual!.responsavel}` : ''}${x.avisos.map((a) => `. AVISO: ${a}`).join('')}`);
  const cabeca = `${r.length} solicitação(ões): ${prontas} pronta(s) para mover${comAviso ? ` (${comAviso} com aviso)` : ''}${prontas < r.length ? `, ${r.length - prontas} não vai(ão) mover e fica(m) como está(ão)` : ''}. Uma por vez; uma falha não para as outras.`;
  return { itens: r, prontas, resumo: [cabeca, ...linhas].join('\n') };
}

export async function executarMoveEmLote(itens: ItemDeMove[], mover: MoverItem): Promise<{ itens: ResultadoDoItem[]; movidas: number; resumo: string }> {
  const r: ResultadoDoItem[] = [];
  for (const item of itens) {
    try {
      // Relê antes de escrever: a que saiu da etapa de origem ou fechou desde a simulação não é enviada, e o move não sabe o processo
      // esperado (número digitado errado).
      let simulada: Record<string, unknown>;
      try { simulada = await mover(item, true); } catch (erro) { r.push({ ...item, estado: 'nao-movida', texto: `${primeiraLinha(erro)}; não foi movida` }); continue; }
      const problema = outroProcesso(item, simulada['processId']);
      if (problema) { r.push({ ...item, estado: 'nao-movida', texto: `${problema}; não foi movida` }); continue; }
      const c = (await mover(item, false))['conferencia'] as Conferencia | undefined;
      r.push({ ...item, estado: c?.estado === 'conferida' ? 'movida' : 'incerta', texto: c?.texto ?? 'O Fluig aceitou o pedido, sem conferência.' });
    } catch (erro) {
      // 5xx: a ação pode ter chegado ao Fluig. 4xx: recusada antes de enviar (fora da etapa, fechada, service task).
      const incerta = erro instanceof ProjectError && erro.status >= 500;
      r.push({ ...item, estado: incerta ? 'incerta' : 'nao-movida', texto: primeiraLinha(erro) });
    }
  }
  const movidas = r.filter((x) => x.estado === 'movida').length;
  const incertas = r.filter((x) => x.estado === 'incerta').length;
  const ordem = { 'nao-movida': 0, incerta: 1, movida: 2 } as const;
  const linhas = [...r].sort((a, b) => ordem[a.estado] - ordem[b.estado]).map((x) =>
    `- ${x.numero} (${x.de} -> ${x.para}): ${x.estado === 'movida' ? 'movida' : x.estado === 'incerta' ? 'INCERTA, confira' : 'NÃO movida'}. ${x.texto}`);
  const cabeca = `${movidas} de ${r.length} movida(s) e conferida(s)${incertas ? `, ${incertas} incerta(s) (confira antes de repetir)` : ''}${r.length - movidas - incertas ? `, ${r.length - movidas - incertas} não movida(s)` : ''}.`;
  return { itens: r, movidas, resumo: [cabeca, ...linhas].join('\n') };
}
