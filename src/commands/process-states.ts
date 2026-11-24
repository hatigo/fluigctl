import { serverUrl } from '../config.js';
import type { ChamadaApi } from '../fluig/api-rest.js';
import { etapasPelaApi, exigirVersao, mecanismosCustomizados, type EtapaApi } from '../fluig/process-api.js';
import { semControle } from '../saida-segura.js';
import type { Server } from '../config.js';

/**
 * A definição de uma versão do processo: cada etapa com a sequence, o nome, o tipo e QUEM a recebe (mecanismo de
 * atribuição e a configuração dele). A atribuição é o que costuma explicar uma tarefa que ninguém vê: numa
 * investigação real a etapa usava um mecanismo customizado que não devolvia ninguém, e foi isso que travou.
 */

export interface EtapaDefinida {
  sequencia: number;
  nome: string;
  tipo: string;
  bpmn: string;
  prazoSegundos: number;
  atribuicao?: {
    mecanismo: string;
    id: string;
    /** `undefined` quando não deu para ler a lista de mecanismos customizados. */
    customizado: boolean | undefined;
    configuracao: Record<string, string>;
  };
}

export interface DefinicaoDoProcesso { processId: string; versao: number; emUso: boolean; etapas: EtapaDefinida[] }

const TIPOS: Array<[RegExp, string]> = [
  [/^START_EVENT/, 'início'], [/^END_EVENT_CANCEL/, 'fim (cancelamento)'], [/^END_EVENT/, 'fim'],
  [/^TASK_SERVICE/, 'service task'], [/^TASK_SUBPROCESS|SUBPROCESS/, 'subprocesso'], [/^TASK/, 'tarefa'],
  [/^GATEWAY_PARALLEL/, 'gateway paralelo'], [/^GATEWAY/, 'gateway'],
  [/^INTERMEDIATE_EVENT_ERROR/, 'evento de erro'], [/^INTERMEDIATE_EVENT_TIMER/, 'temporizador'], [/^INTERMEDIATE_EVENT/, 'evento intermediário'],
];
const tipoLegivel = (bpmn: string): string => TIPOS.find(([r]) => r.test(bpmn))?.[1] ?? (bpmn.toLowerCase() || '?');

/** "8h", "4h30m", "0" (sem prazo). */
export function prazoLegivel(segundos: number): string {
  if (!segundos) return '';
  const h = Math.floor(segundos / 3600), m = Math.floor((segundos % 3600) / 60), s = segundos % 60;
  return [h ? `${h}h` : '', m ? `${m}min` : '', s ? `${s}s` : ''].join('');
}

function definir(e: EtapaApi, customizados: Set<string> | undefined): EtapaDefinida {
  return {
    sequencia: e.sequencia, nome: e.nome, tipo: tipoLegivel(e.bpmn), bpmn: e.bpmn, prazoSegundos: e.prazoSegundos,
    ...(e.atribuicao ? { atribuicao: { mecanismo: e.atribuicao.nome, id: e.atribuicao.id, customizado: customizados ? customizados.has(e.atribuicao.id) : undefined, configuracao: e.atribuicao.configuracao } } : {}),
  };
}

export async function definicaoDoProcesso(chamar: ChamadaApi, server: Server, processId: string, versao?: number): Promise<DefinicaoDoProcesso> {
  const { alvo, versoes } = await exigirVersao(chamar, processId, serverUrl(server), versao);
  // Sem versão pedida e nenhuma liberada: a mais nova (a que está em edição).
  const escolhida = alvo ?? versoes.at(-1)!;
  const [etapas, customizados] = await Promise.all([etapasPelaApi(chamar, processId, escolhida.versao), mecanismosCustomizados(chamar)]);
  return { processId, versao: escolhida.versao, emUso: escolhida.emUso, etapas: etapas.map((e) => definir(e, customizados)) };
}

export function imprimirDefinicao(d: DefinicaoDoProcesso, servidor = '<nome>'): void {
  console.log(`${semControle(d.processId)} v${d.versao}${d.emUso ? ' (em uso)' : ''} · ${d.etapas.length} etapa(s)`);
  const largura = Math.min(48, Math.max(4, ...d.etapas.map((e) => e.nome.length)));
  const custom = new Set<string>();
  for (const e of d.etapas) {
    const a = e.atribuicao;
    const config = a ? Object.entries(a.configuracao).map(([k, v]) => `${k}=${v}`).join(' ') : '';
    if (a?.customizado) custom.add(a.id);
    const quem = a ? `${a.mecanismo || a.id}${a.customizado ? ` [CUSTOMIZADO: ${a.id}]` : a.mecanismo && a.mecanismo !== a.id ? ` (${a.id})` : ''}${config ? ` ${config}` : ''}` : '';
    const prazo = prazoLegivel(e.prazoSegundos);
    console.log(`  ${String(e.sequencia).padStart(4)}  ${semControle(e.nome).slice(0, largura).padEnd(largura)}  ${e.tipo.padEnd(18)}  ${semControle(quem)}${prazo ? `  prazo ${prazo}` : ''}`);
  }
  if (custom.size) console.log(`\nMecanismo CUSTOMIZADO decide quem recebe a tarefa por código: se ele não devolve ninguém, a etapa trava. Baixe o código (para mechanisms/<id>.js) com:\n${[...custom].map((id) => `  fluigctl pull mechanism ${semControle(id)} --server ${servidor}`).join('\n')}`);
  if (d.etapas.some((e) => e.atribuicao) && d.etapas.every((e) => e.atribuicao?.customizado === undefined)) console.error('fluigctl: não consegui ler a lista de mecanismos customizados; a marca [CUSTOMIZADO] ficou de fora');
}
