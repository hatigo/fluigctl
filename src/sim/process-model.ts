import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { lerDiagrama, type Diagrama, type ObjetoBpmn } from '../push/diagram/modelo.js';
import { gerarSvg } from '../push/diagram/svg.js';
import { filhos, lerXml, type No } from '../push/diagram/xml.js';

export type SimStateKind =
  | 'start'
  | 'human'
  | 'service'
  | 'script'
  | 'gateway'
  | 'timer'
  | 'conditional'
  | 'signal'
  | 'link'
  | 'error'
  | 'subprocess'
  | 'end';

export interface SimAssignment {
  mechanism: string;
  kind: 'none' | 'user' | 'group' | 'pool-group' | 'role' | 'pool-role' | 'form-field' | 'executor' | 'custom';
  groupId?: string;
  roleId?: string;
  colleagueId?: string;
  formField?: string;
  idNode?: string;
  returns?: '0' | '1' | '2';
}

export interface SimGatewayRule {
  field: string;
  operator: number;
  value: string;
  valueType: number; // 0 = literal, 1 = campo do formulário
}

export interface SimGatewayCondition {
  order: number;
  targetId: string;
  targetSequence: number;
  conditionType: 0 | 1; // 0 = expressão JS, 1 = regras automáticas
  expression: string;
  rules: SimGatewayRule[];
}

export interface SimFlow {
  id: string;
  name: string;
  sourceId: string;
  targetId: string;
  sourceSequence: number;
  targetSequence: number;
  defaultLink: boolean;
}

export interface SimState {
  id: string;
  sequence: number;
  name: string;
  bpmnType: string;
  kind: SimStateKind;
  lane: string;
  instructions: string;
  executionType: number;
  scriptFileName: string;
  attachedErrorEventIds: string[];
  parentTaskId?: string;
  linkId?: string;
  signalId?: string;
  joint: boolean;
  agreementPercentage: number;
  assignment: SimAssignment;
  conditions: SimGatewayCondition[];
  outgoing: SimFlow[];
  incoming: SimFlow[];
}

export interface SimProcessModel {
  key: string;
  filePath: string;
  processId: string;
  name: string;
  version: number;
  cardIndex: string;
  states: SimState[];
  bySequence: Map<number, SimState>;
  byId: Map<string, SimState>;
  flows: SimFlow[];
  startState?: SimState;
  svg: string;
}

const sufixo = (id: string | undefined): number => Number(/(\d+)$/.exec(id ?? '')?.[1] ?? 0);

function classificarEstado(o: ObjetoBpmn): SimStateKind | undefined {
  const t = o.attrs['type'] ?? '';
  if (o.tipo === 'BpmnStartEvent') return 'start';
  if (o.tipo === 'BpmnEndEvent') return 'end';
  if (o.tipo === 'BpmnGateway') return 'gateway';
  if (o.tipo === 'BpmnSubProcess') return 'subprocess';
  if (o.tipo === 'BpmnTask') {
    if (t === '82') return 'service';
    if (t === '87') return 'script';
    return 'human';
  }
  if (o.tipo === 'BpmnIntermediateEvent' || o.tipo === 'BpmnBoundaryEvent') {
    if (t === '43') return 'error';
    if (t === '32') return 'timer';
    if (t === '35') return 'conditional';
    if (t === '36' || t === '42') return 'link';
    return 'signal';
  }
  return undefined;
}

function textoFilho(no: No | undefined, nome: string): string | undefined {
  return no?.filhos.find((f) => f.nome === nome)?.texto;
}

function parseBlob(blob: string | undefined): No | undefined {
  if (!blob || !blob.trim()) return undefined;
  try {
    return lerXml(blob).filhos[0];
  } catch {
    return undefined;
  }
}

function extrairAtribuicao(o: ObjetoBpmn): SimAssignment {
  const mechanism = (o.attrs['managerMechanism'] ?? '').trim();
  const blob = o.attrs['managerAssignmentControllerString'];
  if (!mechanism && !blob) return { mechanism: '', kind: 'none' };
  const raiz = parseBlob(blob);
  const classe = (raiz?.nome ?? '').replace(/^.*\./, '');
  const groupId = textoFilho(raiz, 'groupId');
  const roleId = textoFilho(raiz, 'roleId');
  const colleagueId = textoFilho(raiz, 'colleagueId');
  const formField = textoFilho(raiz, 'formField');
  const idNode = textoFilho(raiz, 'idNode');
  const returns = textoFilho(raiz, 'returns');

  switch (classe) {
    case 'AssignmentControllerPoolGroup':
      return { mechanism: mechanism || 'Pool Grupo', kind: 'pool-group', ...(groupId ? { groupId } : {}) };
    case 'AssignmentControllerGroup':
      return { mechanism: mechanism || 'Grupo', kind: 'group', ...(groupId ? { groupId } : {}) };
    case 'AssignmentControllerPoolRole':
      return { mechanism: mechanism || 'Pool Papel', kind: 'pool-role', ...(roleId ? { roleId } : {}) };
    case 'AssignmentControllerRole':
      return { mechanism: mechanism || 'Papel', kind: 'role', ...(roleId ? { roleId } : {}) };
    case 'AssignmentControllerColleague':
      return { mechanism: mechanism || 'Usuário', kind: 'user', ...(colleagueId ? { colleagueId } : {}) };
    case 'AssignmentControllerFormField':
      return { mechanism: mechanism || 'Campo Formulário', kind: 'form-field', ...(formField ? { formField } : {}) };
    case 'AssignmentControllerExecutorMechanism':
      return {
        mechanism: mechanism || 'Executor Atividade',
        kind: 'executor',
        ...(idNode ? { idNode } : {}),
        returns: returns === '0' || returns === '2' ? returns : '1',
      };
    case 'AssignmentControllerCustom':
      return { mechanism: mechanism || textoFilho(raiz, 'mechanismName') || '', kind: 'custom' };
    default: {
      if (mechanism && !['Pool Grupo', 'Grupo', 'Pool Papel', 'Papel', 'Usuário', 'Campo Formulário', 'Executor Atividade', 'Associado'].includes(mechanism)) {
        return { mechanism, kind: 'custom' };
      }
      return { mechanism, kind: 'none' };
    }
  }
}

function extrairCondicoes(o: ObjetoBpmn): SimGatewayCondition[] {
  const blob = (o.attrs['condition'] ?? '').trim();
  if (!blob || /^<list\s*\/>$/.test(blob)) return [];
  const lista = parseBlob(blob);
  if (!lista || lista.nome !== 'list') return [];
  const out: SimGatewayCondition[] = [];
  for (const c of lista.filhos) {
    if (!c.nome.endsWith('ConditionImpl')) continue;
    const order = Number(textoFilho(c, 'order') ?? out.length + 1);
    const targetId = (textoFilho(c, 'targetTask') ?? '').trim();
    const tipo = Number(textoFilho(c, 'conditionType') ?? '1') === 0 ? 0 : 1;
    const expression = (textoFilho(c, 'expression') ?? '').trim();
    const rulesNode = filhos(c, 'rules')[0];
    const rules: SimGatewayRule[] = [];
    if (rulesNode) {
      for (const r of rulesNode.filhos) {
        const field = (textoFilho(r, 'field') ?? '').trim();
        const value = textoFilho(r, 'value') ?? '';
        const operator = Number(textoFilho(r, 'operator') ?? '1');
        const valueType = Number(textoFilho(r, 'valueType') ?? '0');
        if (field) rules.push({ field, operator, value, valueType });
      }
    }
    if (targetId) {
      out.push({
        order,
        targetId,
        targetSequence: sufixo(targetId),
        conditionType: tipo,
        expression,
        rules,
      });
    }
  }
  return out.sort((a, b) => a.order - b.order);
}

/** Encontra o nome da raia (`BpmnSwimLane`) onde o centro do estado está localizado. */
function resolverRaia(id: string, diagrama: Diagrama): string {
  const caixa = diagrama.caixas.get(id);
  if (!caixa) return '';
  const cx = caixa.absX + caixa.largura / 2;
  const cy = caixa.absY + caixa.altura / 2;
  for (const o of diagrama.objetos) {
    if (o.tipo !== 'BpmnSwimLane') continue;
    const laneId = o.attrs['id'];
    if (!laneId) continue;
    const lc = diagrama.caixas.get(laneId);
    if (!lc) continue;
    if (cx >= lc.absX && cx <= lc.absX + lc.largura && cy >= lc.absY && cy <= lc.absY + lc.altura) {
      return o.attrs['name'] ?? laneId;
    }
  }
  return '';
}

/** Carrega e interpreta um arquivo `.process` em um modelo executável + SVG. */
export function carregarModeloProcesso(filePath: string): SimProcessModel {
  const texto = readFileSync(filePath, 'latin1');
  const diagrama = lerDiagrama(texto);
  const key = basename(filePath, '.process');
  const proc = diagrama.objetos.find((o) => o.tipo === 'BpmnProcess');
  const processId = proc?.attrs['id'] || key;
  const name = proc?.attrs['name'] || processId;
  const version = Number(proc?.attrs['version'] || '1');
  const cardIndex = (proc?.attrs['cardIndex'] ?? '').trim();

  const states: SimState[] = [];
  const byId = new Map<string, SimState>();
  const bySequence = new Map<number, SimState>();

  for (const o of diagrama.objetos) {
    const kind = classificarEstado(o);
    if (!kind) continue;
    const id = o.attrs['id'] ?? '';
    if (!id) continue;
    const sequence = sufixo(id);
    const attached = (o.attrs['attachedEvents'] ?? '')
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parentTaskId = (o.attrs['parentTask'] ?? '').trim() || undefined;
    const linkId = (o.attrs['linkId'] ?? '').trim() || undefined;
    const signalId = (o.attrs['signalId'] ?? '').trim() || undefined;
    const st: SimState = {
      id,
      sequence,
      name: o.attrs['name'] || id,
      bpmnType: o.attrs['type'] ?? '',
      kind,
      lane: resolverRaia(id, diagrama),
      instructions: o.attrs['instrucoes'] ?? '',
      executionType: Number(o.attrs['executionType'] ?? '0'),
      scriptFileName: o.attrs['scriptFileName'] ?? '',
      attachedErrorEventIds: attached,
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(linkId ? { linkId } : {}),
      ...(signalId ? { signalId } : {}),
      joint: o.attrs['atividadeConjunta'] === 'true',
      agreementPercentage: Number(o.attrs['consenso'] ?? '0'),
      assignment: extrairAtribuicao(o),
      conditions: kind === 'gateway' ? extrairCondicoes(o) : [],
      outgoing: [],
      incoming: [],
    };
    states.push(st);
    byId.set(id, st);
    bySequence.set(sequence, st);
  }

  // Também garante vínculo parentTask -> attachedErrorEventIds nos dois sentidos
  for (const st of states) {
    if (st.kind === 'error' && st.parentTaskId) {
      const parent = byId.get(st.parentTaskId);
      if (parent && !parent.attachedErrorEventIds.includes(st.id)) {
        parent.attachedErrorEventIds.push(st.id);
      }
    }
  }

  const flows: SimFlow[] = [];
  for (const o of diagrama.objetos) {
    if (o.tipo !== 'SequenceFlow') continue;
    const sourceId = o.attrs['sourceRef'] ?? '';
    const targetId = o.attrs['targetRef'] ?? '';
    const src = byId.get(sourceId);
    const tgt = byId.get(targetId);
    if (!src || !tgt) continue;
    const flow: SimFlow = {
      id: o.attrs['id'] ?? `${sourceId}->${targetId}`,
      name: o.attrs['name'] ?? '',
      sourceId,
      targetId,
      sourceSequence: src.sequence,
      targetSequence: tgt.sequence,
      defaultLink: o.attrs['defaultLink'] === 'true',
    };
    flows.push(flow);
    src.outgoing.push(flow);
    tgt.incoming.push(flow);
  }

  // Liga eventos Link (envio type=36 -> recebimento type=42 com mesmo linkId)
  for (const st of states) {
    if (st.kind === 'link' && st.bpmnType === '36' && st.linkId) {
      const alvo = states.find((x) => x.kind === 'link' && x.bpmnType === '42' && x.linkId === st.linkId);
      if (alvo) {
        const flow: SimFlow = {
          id: `link_${st.id}_${alvo.id}`,
          name: st.name,
          sourceId: st.id,
          targetId: alvo.id,
          sourceSequence: st.sequence,
          targetSequence: alvo.sequence,
          defaultLink: true,
        };
        flows.push(flow);
        st.outgoing.push(flow);
        alvo.incoming.push(flow);
      }
    }
  }

  const startState = states.find((s) => s.kind === 'start');
  const svg = gerarSvg(diagrama);

  return {
    key,
    filePath,
    processId,
    name,
    version,
    cardIndex,
    states,
    bySequence,
    byId,
    flows,
    ...(startState ? { startState } : {}),
    svg,
  };
}

/** Avalia uma regra automática de gateway (`ConditionProcessAutomaticRules`) contra `cardData`. */
export function avaliarRegraGateway(
  regra: SimGatewayRule,
  cardData: Record<string, string>,
): { ok: boolean; detalhe: string } {
  const atual = String(cardData[regra.field] ?? '');
  const esperado = regra.valueType === 1 ? String(cardData[regra.value] ?? '') : regra.value;
  const numAtual = Number(atual.replace(',', '.'));
  const numEsperado = Number(esperado.replace(',', '.'));
  const numerico = atual.trim() !== '' && esperado.trim() !== '' && !Number.isNaN(numAtual) && !Number.isNaN(numEsperado);

  let ok = false;
  let simbolo = '==';
  switch (regra.operator) {
    case 1: // Igual
      simbolo = '==';
      ok = atual === esperado;
      break;
    case 2: // Diferente
      simbolo = '!=';
      ok = atual !== esperado;
      break;
    case 3: // Maior que
      simbolo = '>';
      ok = numerico ? numAtual > numEsperado : atual > esperado;
      break;
    case 4: // Menor que
      simbolo = '<';
      ok = numerico ? numAtual < numEsperado : atual < esperado;
      break;
    case 5: // Maior ou igual
      simbolo = '>=';
      ok = numerico ? numAtual >= numEsperado : atual >= esperado;
      break;
    case 6: // Menor ou igual
      simbolo = '<=';
      ok = numerico ? numAtual <= numEsperado : atual <= esperado;
      break;
    case 7: // Contém
      simbolo = 'contém';
      ok = atual.toLowerCase().includes(esperado.toLowerCase());
      break;
    case 8: // Não contém
      simbolo = 'não contém';
      ok = !atual.toLowerCase().includes(esperado.toLowerCase());
      break;
    case 9: // Começa com / like
      simbolo = 'começa com';
      ok = atual.toLowerCase().startsWith(esperado.toLowerCase());
      break;
    default:
      simbolo = '==';
      ok = atual === esperado;
      break;
  }
  return {
    ok,
    detalhe: `${regra.field} ("${atual}") ${simbolo} "${esperado}" → ${ok ? 'VERDADEIRO' : 'FALSO'}`,
  };
}

/** Extrai mapa `tablename -> [campos]` a partir do HTML principal de um formulário. */
export function extrairTabelasPaiFilhoDoHtml(html: string): Map<string, string[]> {
  const mapa = new Map<string, string[]>();
  const tabelaRe = /<table\b[^>]*\btablename\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/table>/gi;
  let m: RegExpExecArray | null;
  while ((m = tabelaRe.exec(html)) !== null) {
    const tablename = m[1]!;
    const corpo = m[2] ?? '';
    const campos = new Set<string>();
    const nameRe = /\bname\s*=\s*["']([^"']+)["']/gi;
    let n: RegExpExecArray | null;
    while ((n = nameRe.exec(corpo)) !== null) {
      const base = n[1]!.replace(/___\d+$/, '');
      if (base) campos.add(base);
    }
    mapa.set(tablename, [...campos]);
  }
  return mapa;
}

export interface SimFormInfo {
  name: string;
  folder: string; // relativo ao projeto, ex: forms/formReembolso
  htmlPath: string; // relativo ao projeto
  events: string[]; // ['displayFields', 'validateForm', ...]
  datasetName: string; // ds<name>
}

/** Descobre todos os formulários em `forms/<pasta>/` do projeto. */
export function descobrirFormularios(projectRoot: string): SimFormInfo[] {
  const dir = join(projectRoot, 'forms');
  if (!existsSync(dir)) return [];
  const out: SimFormInfo[] = [];
  let entradas;
  try { entradas = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  for (const e of entradas) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const pastaAbs = join(dir, e.name);
    let arquivos: string[];
    try { arquivos = readdirSync(pastaAbs); } catch { continue; }
    const htmls = arquivos.filter((f) => /\.html?$/i.test(f));
    if (htmls.length === 0) continue;
    const limpo = e.name.replace(/^\d+\s*-\s*/, '');
    const preferido = htmls.find((h) => h.replace(/\.html?$/i, '') === limpo || h.replace(/\.html?$/i, '') === e.name) ?? htmls[0]!;
    const eventsDir = join(pastaAbs, 'events');
    const events: string[] = [];
    if (existsSync(eventsDir)) {
      try {
        for (const ev of readdirSync(eventsDir)) {
          if (ev.endsWith('.js')) events.push(basename(ev, '.js'));
        }
      } catch { /* ignora */ }
    }
    out.push({
      name: limpo,
      folder: `forms/${e.name}`,
      htmlPath: `forms/${e.name}/${preferido}`,
      events: events.sort(),
      datasetName: limpo.startsWith('ds') ? limpo : `ds${limpo}`,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}
