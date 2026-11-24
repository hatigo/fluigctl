import { ErroFluigctl } from '../errors.js';
import { consulta, jsonDe, linhasDoDataset, type ChamadaApi } from './api-rest.js';

/**
 * Leituras de definição de processo pelo REST v2 (`process-management/api/v2`) e pelos datasets internos, numa
 * sessão só. Servem ao `process states`, `withdraw`, `delete-version` e `convert-requests`.
 */

export interface VersaoApi {
  versao: number;
  ativa: boolean;
  emEdicao: boolean;
  bloqueada: boolean;
  /** A que novas solicitações usam: a maior ativa fora de edição. */
  emUso: boolean;
}

const v2 = (processId: string): string => `/process-management/api/v2/processes/${encodeURIComponent(processId)}`;

export async function versoesPelaApi(chamar: ChamadaApi, processId: string): Promise<VersaoApi[]> {
  const r = await chamar({ metodo: 'GET', caminho: `${v2(processId)}/process-versions${consulta({ page: 1, pageSize: 1000 })}` });
  // Processo que não existe: o v2 responde 404/500 com BPMProcessDefinitionNotFoundException. Vira lista vazia, e quem chama diz o que faltou.
  if (r.status === 404 || /ProcessDefinitionNotFound/i.test(r.texto)) return [];
  const itens = jsonDe<{ items?: Array<{ version?: unknown; active?: unknown; editing?: unknown; blocked?: unknown }> }>(r, `ler as versões de ${processId}`).items ?? [];
  const versoes = itens
    .map((i) => ({ versao: Number(i.version), ativa: i.active === true, emEdicao: i.editing === true, bloqueada: i.blocked === true, emUso: false }))
    .filter((v) => Number.isInteger(v.versao))
    .sort((a, b) => a.versao - b.versao);
  const emUso = [...versoes].reverse().find((v) => v.ativa && !v.emEdicao);
  if (emUso) emUso.emUso = true;
  return versoes;
}

/** As versões, recusando processo que não existe (6) e, se `versao` vier, versão que não existe (6). */
export async function exigirVersao(chamar: ChamadaApi, processId: string, onde: string, versao?: number): Promise<{ versoes: VersaoApi[]; alvo: VersaoApi | undefined }> {
  const versoes = await versoesPelaApi(chamar, processId);
  if (versoes.length === 0) throw new ErroFluigctl(`o processo "${processId}" não existe em ${onde}`, 6);
  if (versao === undefined) return { versoes, alvo: versoes.find((v) => v.emUso) };
  const alvo = versoes.find((v) => v.versao === versao);
  if (!alvo) throw new ErroFluigctl(`${processId} não tem a versão ${versao} em ${onde}; as versões são ${versoes.map((v) => v.versao).join(', ')}`, 6);
  return { versoes, alvo };
}

export interface EtapaApi {
  sequencia: number;
  nome: string;
  /** O `bpmnType` do Fluig (TASK_NORMAL, TASK_SERVICE, GATEWAY_EXCLUSIVE…). */
  bpmn: string;
  /** Prazo da etapa em SEGUNDOS de expediente (o swagger diz "in seconds"; 28800 = um dia útil de 8 h). */
  prazoSegundos: number;
  atribuicao?: { id: string; nome: string; configuracao: Record<string, string>; xml: string };
}

/** `<AssignmentController><Group>UCOF</Group></AssignmentController>` → `{Group: 'UCOF'}`. */
export function configuracaoDaAtribuicao(xml: string): Record<string, string> {
  const saida: Record<string, string> = {};
  for (const [, chave, valor] of xml.matchAll(/<(\w+)>([^<]*)<\/\1>/g)) if (chave !== 'AssignmentController') saida[chave!] = valor!.trim();
  return saida;
}

interface EstadoV2 {
  sequence?: unknown; stateName?: unknown; bpmnType?: unknown;
  configuration?: { deadline?: unknown; assignmentConfiguration?: { assignment?: { id?: unknown; name?: unknown }; configuration?: unknown } | null } | null;
}

/**
 * As etapas de uma versão, com a atribuição de cada uma.
 * ⚠️ Sem os `expand`, `configuration` vem vazia e a atribuição some: é preciso pedir os três níveis
 * (configuration, a assignmentConfiguration e o XML de configuração dela). Medido no homolog do Sebrae AM.
 * ⚠️ Sem `interactives`, vêm todas as etapas (inclusive service task e gateway); o fluig-mcp pedia só as interativas.
 */
export async function etapasPelaApi(chamar: ChamadaApi, processId: string, versao: number): Promise<EtapaApi[]> {
  const etapas: EtapaApi[] = [];
  for (let pagina = 1; pagina <= 20; pagina++) {
    const qs = consulta({ expand: ['configuration', 'configuration.assignmentConfiguration', 'configuration.assignmentConfiguration.configuration'], page: pagina, pageSize: 1000 });
    const r = jsonDe<{ items?: EstadoV2[]; hasNext?: unknown }>(await chamar({ metodo: 'GET', caminho: `${v2(processId)}/process-versions/${versao}/states${qs}` }), `ler as etapas de ${processId} v${versao}`);
    for (const e of r.items ?? []) {
      const a = e.configuration?.assignmentConfiguration;
      const id = typeof a?.assignment?.id === 'string' ? a.assignment.id : '';
      const xml = typeof a?.configuration === 'string' ? a.configuration : '';
      etapas.push({
        sequencia: Number(e.sequence), nome: String(e.stateName ?? ''), bpmn: String(e.bpmnType ?? ''),
        prazoSegundos: Number(e.configuration?.deadline ?? 0) || 0,
        ...(id ? { atribuicao: { id, nome: String(a?.assignment?.name ?? ''), configuracao: configuracaoDaAtribuicao(xml), xml } } : {}),
      });
    }
    if (r.hasNext !== true) break;
  }
  return etapas.sort((a, b) => a.sequencia - b.sequencia);
}

/** Os ids dos mecanismos de atribuição customizados (a mesma rota da tela do painel); `undefined` se não deu para ler. */
export async function mecanismosCustomizados(chamar: ChamadaApi): Promise<Set<string> | undefined> {
  try {
    const r = await chamar({ metodo: 'GET', caminho: '/ecm/api/rest/ecm/mechanism/getCustomAttributionMechanismList' });
    const lista = jsonDe<unknown>(r, 'listar os mecanismos customizados');
    const itens = Array.isArray(lista) ? lista : Array.isArray((lista as { content?: unknown }).content) ? (lista as { content: unknown[] }).content : [];
    return new Set(itens.map((m) => (m as { attributionMecanismPK?: { attributionMecanismId?: unknown } }).attributionMecanismPK?.attributionMecanismId).filter((id): id is string => typeof id === 'string'));
  } catch (erro) {
    if (erro instanceof ErroFluigctl && erro.codigo === 4) throw erro;
    return undefined;
  }
}

/** Os números das solicitações ABERTAS do processo numa versão (dataset `workflowProcess`, status 0 e sem data de fim). */
export async function abertasDaVersao(chamar: ChamadaApi, processId: string, versao: number): Promise<number[]> {
  const linhas = await linhasDoDataset(chamar, 'workflowProcess', [{ campo: 'processId', inicial: processId }, { campo: 'status', inicial: 0 }, { campo: 'version', inicial: versao }]);
  return linhas
    // O filtro do servidor é conferido aqui: uma linha de outra versão ou já finalizada não entra.
    .filter((l) => String(l['processId']) === processId && Number(l['version']) === versao && String(l['status']) === '0' && !l['endDateProcess'])
    .map((l) => Number(l['workflowProcessPK.processInstanceId']))
    .filter(Number.isInteger)
    .sort((a, b) => a - b);
}

/** A versão de cada solicitação (para conferir a conversão). */
export async function versaoDaSolicitacao(chamar: ChamadaApi, numero: number): Promise<number | undefined> {
  const [l] = await linhasDoDataset(chamar, 'workflowProcess', [{ campo: 'workflowProcessPK.processInstanceId', inicial: numero }]);
  return l ? Number(l['version']) : undefined;
}

/**
 * As etapas em que cada solicitação está agora (movimentos ativos do `processHistory`). Uma consulta só, por faixa de
 * números, filtrada aqui para os pedidos: uma solicitação com tarefas em paralelo tem mais de uma etapa ativa.
 */
export async function etapasAtivas(chamar: ChamadaApi, numeros: number[]): Promise<Map<number, number[]>> {
  const saida = new Map<number, number[]>(numeros.map((n) => [n, []]));
  if (numeros.length === 0) return saida;
  const linhas = await linhasDoDataset(chamar, 'processHistory', [
    { campo: 'processHistoryPK.processInstanceId', inicial: Math.min(...numeros), final: Math.max(...numeros) },
    { campo: 'active', inicial: 'true' },
  ]);
  for (const l of linhas) {
    const n = Number(l['processHistoryPK.processInstanceId']), estado = Number(l['stateSequence']);
    if (l['active'] !== true && l['active'] !== 'true') continue;
    const lista = saida.get(n);
    if (lista && Number.isInteger(estado) && !lista.includes(estado)) lista.push(estado);
  }
  return saida;
}
