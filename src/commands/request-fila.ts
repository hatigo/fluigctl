import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { consultarDataset, type Restricao } from '../fluig/dataset-rest.js';
import { login } from '../fluig/session.js';
import { semControle } from '../saida-segura.js';
import { gravarXlsx } from './sql.js';
import { tabelaDaFila } from './request-planilha.js';
import { carregarTodasAsVersoes, versoesDoProcesso } from './process-versions.js';
import { duracao, limparMensagem } from './request-diagnose.js';
import { arquivoDePrazos, lerArquivoDePrazos, PRAZOS_PADRAO, prazosDe, type Prazos } from './prazos.js';

export const USO_FILA = `  fluigctl request stuck --server <nome> [--process <id> [--atividade <n>]] [--parada-ha 3d] [--todas] [--limite 30] [--json | --xlsx arquivo.xlsx]
      a fila do suporte: as solicitações abertas com problema, da mais antiga para a mais nova, em poucas consultas em lote.
      Problema é: service task esperando o job há mais de 10 min (PARADA), falha de service task com a solicitação já na tarefa de
      tratamento (FALHOU), tarefa de pool que ninguém assumiu há mais que --parada-ha (SEM-DONO), ou tarefa com uma pessoa há mais que
      isso (COM-PESSOA). --todas lista todas as abertas. Cada linha leva o número para o request diagnose. --xlsx grava TODAS as linhas
      da fila numa planilha (sem o corte do --limite), com a causa do erro. --atividade (exige --process) fica só com as abertas
      paradas naquela atividade (o número do estado no diagrama) e o resumo conta quantas estão lá; com --todas lista todas elas. Só lê`;

export interface DadosDaFila {
  abertas: Array<Record<string, unknown>>;
  movimentosAtivos: Array<Record<string, unknown>>;
  tarefasAbertas: Array<Record<string, unknown>>;
  falhas: Array<Record<string, unknown>>;
  nomesDeEstado(processId: string, versao: number): Promise<Map<number, string>>;
  versaoEmUso(processId: string): Promise<number | undefined>;
}

export type Marca = 'PARADA' | 'FALHOU' | 'SEM-DONO' | 'COM-PESSOA';
export interface ItemDaFila {
  id: number; processId: string; versao: number; versaoEmUso?: number; desatualizada: boolean;
  marcas: Marca[]; idadeMs: number; estados: string[]; responsaveis: string[]; tentativaDaFalha?: number;
  /** O erro da última falha da service task, sem a moldura do Fluig (só nas marcadas FALHOU), e a mesma coisa sem números, para agrupar. */
  causa?: string; causaChave?: string;
}
export interface Fila { abertas: number; itens: ItemDaFila[]; porMarca: Record<Marca, number>; desatualizadas: number; atividade?: number }

const num = (v: unknown): number => Number(v);
const MARCAS: Marca[] = ['PARADA', 'FALHOU', 'SEM-DONO', 'COM-PESSOA'];
const TENTATIVA = /Tentativa:\s*(\d+)/;

/** `30m`, `12h`, `3d` em milissegundos. */
/** O erro dentro de "Atividade de serviço executada com falha: Tentativa: N - Erro …". */
export function causaDaFalha(observacao: string): string {
  // Sem a moldura do Fluig: o HTML do formatMessage, o "Erro java.lang.Exception:" e o "- Tempo de Execução ..." do fim.
  const texto = limparMensagem(observacao.replace(/^\s*Atividade de serviço executada com falha:?\s*/i, '').replace(/^Tentativa:\s*\d+\s*-?\s*/i, '')).replace(/^Erro\s*:\s*/i, '');
  return texto.length > 200 ? `${texto.slice(0, 200)}…` : texto;
}
/** Números, datas e ids trocados por # para que "falha na solicitação 12" e "…13" sejam a mesma causa. */
export const chaveDaCausa = (causa: string): string => causa.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').slice(0, 120);

export function paraMs(texto: string): number {
  const m = /^(\d+)([mhd])$/.exec(texto.trim());
  if (!m || Number(m[1]) < 1) throw new ErroFluigctl('--parada-ha é um número com a unidade m, h ou d (exemplos: 30m, 12h, 3d)', 2);
  return Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 'm' | 'h' | 'd'];
}

/** `nomesAte`: quantos itens (os primeiros, já ordenados) ganham o nome do estado; é uma consulta por processo e versão, então só se paga pelo que vai ser mostrado. */
export async function montarFila(dados: DadosDaFila, agora: number, opc: { paradaHumanaMs?: number; prazos?: (processId: string) => Prazos; todas?: boolean; processId?: string; atividade?: number; nomesAte?: number }): Promise<Fila> {
  const abertas = new Map<number, { processId: string; versao: number }>();
  for (const l of dados.abertas) {
    const id = num(l['workflowProcessPK.processInstanceId']);
    if (String(l['status']) !== '0' || !Number.isFinite(id) || (opc.processId && l['processId'] !== opc.processId)) continue;
    abertas.set(id, { processId: String(l['processId']), versao: num(l['version']) });
  }
  const movAtivos = new Map<number, Array<{ seq: number; estado: number; quando: number }>>();
  for (const l of dados.movimentosAtivos) {
    const id = num(l['processHistoryPK.processInstanceId']);
    if (!abertas.has(id) || (opc.atividade !== undefined && num(l['stateSequence']) !== opc.atividade)) continue;
    movAtivos.set(id, [...(movAtivos.get(id) ?? []), { seq: num(l['processHistoryPK.movementSequence']), estado: num(l['stateSequence']), quando: num(l['movementDatetime']) }]);
  }
  // Com --atividade, só contam as abertas que têm um movimento ativo nela (uma solicitação com ramos paralelos pode estar em mais de uma).
  if (opc.atividade !== undefined) for (const id of [...abertas.keys()]) if (!movAtivos.has(id)) abertas.delete(id);
  const tarefas = new Map<string, Array<{ quem: string; desde: number }>>();
  for (const l of dados.tarefasAbertas) {
    const id = num(l['processTaskPK.processInstanceId']);
    if (!abertas.has(id)) continue;
    const chave = `${id}:${num(l['processTaskPK.movementSequence'])}`;
    tarefas.set(chave, [...(tarefas.get(chave) ?? []), { quem: String(l['processTaskPK.colleagueId'] ?? ''), desde: num(l['startDate']) || num(l['assignDate']) || NaN }]);
  }
  const falhas = new Map<number, Array<{ seq: number; tentativa?: number; texto: string }>>();
  for (const l of dados.falhas) {
    const id = num(l['processTaskPK.processInstanceId']);
    if (!abertas.has(id)) continue;
    const t = TENTATIVA.exec(String(l['taskObservation'] ?? ''));
    falhas.set(id, [...(falhas.get(id) ?? []), { seq: num(l['processTaskPK.movementSequence']), texto: String(l['taskObservation'] ?? ''), ...(t ? { tentativa: Number(t[1]) } : {}) }]);
  }

  const emUso = new Map<string, number | undefined>();
  for (const p of new Set([...abertas.values()].map((a) => a.processId))) emUso.set(p, await dados.versaoEmUso(p));
  const nomes = new Map<string, Map<number, string>>();
  const nomeDe = async (processId: string, versao: number, estado: number): Promise<string> => {
    const chave = `${processId}:${versao}`;
    if (!nomes.has(chave)) nomes.set(chave, await dados.nomesDeEstado(processId, versao).catch(() => new Map<number, string>()));
    return nomes.get(chave)!.get(estado) ?? `estado ${estado}`;
  };

  const itens: ItemDaFila[] = [];
  const estadosNum = new Map<number, number[]>();
  const porMarca: Record<Marca, number> = { PARADA: 0, FALHOU: 0, 'SEM-DONO': 0, 'COM-PESSOA': 0 };
  let desatualizadas = 0;
  for (const [id, a] of [...abertas].sort((x, y) => x[0] - y[0])) {
    const movs = movAtivos.get(id) ?? [];
    const prazo = opc.prazos?.(a.processId) ?? PRAZOS_PADRAO;
    const humanaMs = opc.paradaHumanaMs ?? prazo.humanaMs;
    const marcas = new Set<Marca>();
    let desdeMin = Infinity;
    const responsaveis: string[] = [];
    const ultimaFalha = [...(falhas.get(id) ?? [])].sort((x, y) => y.seq - x.seq)[0];
    let falhouAqui = false;
    for (const m of movs) {
      const abertasDoMov = tarefas.get(`${id}:${m.seq}`) ?? [];
      const desdeMov = Math.min(...abertasDoMov.map((t) => t.desde).filter(Number.isFinite), m.quando || Infinity);
      if (Number.isFinite(desdeMov)) desdeMin = Math.min(desdeMin, desdeMov);
      const idade = Number.isFinite(desdeMov) ? agora - desdeMov : 0;
      for (const t of abertasDoMov) {
        responsaveis.push(t.quem);
        if (t.quem === 'System:Auto') { if (idade > prazo.automaticaMs) marcas.add('PARADA'); }
        else if (t.quem.startsWith('Pool:')) { if (idade > humanaMs) marcas.add('SEM-DONO'); }
        else if (idade > humanaMs) marcas.add('COM-PESSOA');
      }
      if (ultimaFalha && m.seq > ultimaFalha.seq && abertasDoMov.some((t) => t.quem !== 'System:Auto')) falhouAqui = true;
    }
    if (falhouAqui) marcas.add('FALHOU');
    const versaoEmUso = emUso.get(a.processId);
    const desatualizada = versaoEmUso !== undefined && a.versao < versaoEmUso;
    if (desatualizada) desatualizadas++;
    for (const m of marcas) porMarca[m]++;
    if (!marcas.size && !opc.todas) continue;
    estadosNum.set(id, movs.map((m) => m.estado));
    itens.push({ id, processId: a.processId, versao: a.versao, ...(versaoEmUso === undefined ? {} : { versaoEmUso }), desatualizada, marcas: MARCAS.filter((m) => marcas.has(m)), idadeMs: Number.isFinite(desdeMin) ? agora - desdeMin : 0, estados: [], responsaveis: [...new Set(responsaveis)], ...(ultimaFalha?.tentativa !== undefined && falhouAqui ? { tentativaDaFalha: ultimaFalha.tentativa } : {}), ...(ultimaFalha && falhouAqui && causaDaFalha(ultimaFalha.texto) ? { causa: causaDaFalha(ultimaFalha.texto), causaChave: chaveDaCausa(causaDaFalha(ultimaFalha.texto)) } : {}) });
  }
  itens.sort((x, y) => y.idadeMs - x.idadeMs || x.id - y.id);
  const mostrados = itens.slice(0, opc.nomesAte ?? itens.length);
  // Uma consulta por processo e versão (não por item), no máximo 4 ao mesmo tempo.
  const pares = [...new Set(mostrados.map((i) => `${i.processId}:${i.versao}`))];
  let proximo = 0;
  await Promise.all(Array.from({ length: Math.min(4, pares.length) }, async () => {
    while (proximo < pares.length) {
      const par = pares[proximo++]!, corte = par.lastIndexOf(':');
      if (!nomes.has(par)) nomes.set(par, await dados.nomesDeEstado(par.slice(0, corte), Number(par.slice(corte + 1))).catch(() => new Map<number, string>()));
    }
  }));
  for (const i of mostrados) i.estados = await Promise.all((estadosNum.get(i.id) ?? []).map((e) => nomeDe(i.processId, i.versao, e)));
  return { abertas: abertas.size, itens, porMarca, desatualizadas, ...(opc.atividade === undefined ? {} : { atividade: opc.atividade }) };
}

const igual = (campo: string, valor: string): Restricao => ({ campo, inicial: valor, final: valor, tipo: 1 });

/** Lê do servidor, em quatro consultas em lote (não uma por solicitação), o que a fila precisa. */
export async function carregarDados(server: Server, senha: string, processId?: string, atividade?: number): Promise<DadosDaFila> {
  const url = serverUrl(server);
  const cookie = await login(url, server.username, senha);
  let versoes: Record<string, unknown>[] | undefined;
  const consulta = async (nome: string, restricoes: Restricao[], campos?: string[]): Promise<Array<Record<string, unknown>>> =>
    (await consultarDataset(url, cookie, { nome, restricoes, ...(campos ? { campos } : {}) }))?.linhas ?? [];
  // As quatro leituras não dependem uma da outra: juntas levam o tempo da mais lenta, não a soma.
  const [abertas, movimentosAtivos, tarefasAbertas, falhas] = await Promise.all([
    consulta('workflowProcess', [igual('status', '0'), ...(processId ? [igual('processId', processId)] : [])]),
    // Com --atividade, o servidor devolve só os movimentos ativos naquele estado, em vez dos de todas as abertas do servidor.
    consulta('processHistory', [igual('active', 'true'), ...(atividade === undefined ? [] : [igual('stateSequence', String(atividade))])]),
    consulta('processTask', [igual('status', '0')]),
    consulta('processTask', [{ campo: 'taskObservation', inicial: 'Atividade de serviço executada com falha%', final: 'Atividade de serviço executada com falha%', tipo: 1, like: true }]),
  ]);
  return {
    abertas, movimentosAtivos, tarefasAbertas, falhas,
    nomesDeEstado: async (p, v) => new Map((await consulta('processState', [igual('processStatePK.processId', p), igual('processStatePK.version', String(v))])).map((e) => [num(e['processStatePK.sequence']), String(e['stateName'] ?? '')])),
    // Todas as versões de uma vez: por processo seria um login e uma consulta cada (uns 3 s), e a fila toca vários processos.
    versaoEmUso: async (p) => { try { return (await versoesDoProcesso({ server, senha, prompt: async () => '', linhas: (versoes ??= await carregarTodasAsVersoes(server, senha)) }, p)).find((v) => v.emUso)?.versao; } catch { return undefined; } },
  };
}

export function formatarFila(f: Fila, opc: { limite: number; todas: boolean; servidor: string }): string {
  const l: string[] = [];
  const resumo = MARCAS.filter((m) => f.porMarca[m]).map((m) => `${f.porMarca[m]} ${m}`);
  l.push(`${f.abertas} solicitação(ões) aberta(s)${f.atividade === undefined ? '' : ` na atividade ${f.atividade}`}: ${resumo.length ? resumo.join(' · ') : 'nenhuma com problema'}${f.desatualizadas ? ` · ${f.desatualizadas} em versão anterior` : ''}`);
  if (f.itens.length === 0) { l.push(opc.todas ? '(nenhuma aberta)' : 'Nada na fila do suporte.'); return l.join('\n'); }
  l.push('');
  for (const i of f.itens.slice(0, opc.limite)) {
    const marcas = i.marcas.length ? i.marcas.join(',') : '-';
    l.push(`  ${String(i.id).padStart(5)}  ${semControle(i.processId)} v${i.versao}${i.desatualizada ? '*' : ''}  ${duracao(i.idadeMs).padStart(8)}  ${marcas.padEnd(16)}  ${semControle(i.estados.join(' + ') || '?')}  (${semControle(i.responsaveis.join(', ') || 'sem tarefa aberta')})${i.tentativaDaFalha ? `  falhou na tentativa ${i.tentativaDaFalha}` : ''}`);
  }
  if (f.itens.length > opc.limite) l.push(`  ... mais ${f.itens.length - opc.limite} (use --limite ${f.itens.length})`);
  l.push('', `* = versão anterior à que roda. Para entender uma: fluigctl request diagnose <número> --server ${opc.servidor}`);
  return l.join('\n');
}

export async function comandoFila(argv: string[], deps: { dados?: (server: Server, senha: string, processId?: string, atividade?: number) => Promise<DadosDaFila>; agora?: () => number; prazos?: string } = {}): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { server: { type: 'string', short: 's' }, process: { type: 'string' }, atividade: { type: 'string' }, 'parada-ha': { type: 'string' }, todas: { type: 'boolean', default: false }, limite: { type: 'string' }, json: { type: 'boolean', default: false }, xlsx: { type: 'string' } } });
  if (!values.server || positionals.length > 0) throw new ErroFluigctl(`uso: fluigctl request stuck --server <nome> [--process <id> [--atividade <n>]] [--parada-ha 3d] [--todas] [--limite 30] [--json | --xlsx arquivo.xlsx]\n\n${USO_FILA}`, 2);
  if (values.json && values.xlsx !== undefined) throw new ErroFluigctl('use só um entre --json e --xlsx', 2);
  const limite = values.limite === undefined ? 30 : Number(values.limite);
  if (!Number.isInteger(limite) || limite < 1 || limite > 5000) throw new ErroFluigctl('--limite vai de 1 a 5000', 2);
  const paradaHumanaMs = values['parada-ha'] === undefined ? undefined : paraMs(values['parada-ha']);
  const atividade = values.atividade === undefined ? undefined : Number(values.atividade);
  if (atividade !== undefined && (!/^\d+$/.test(values.atividade!.trim()) || atividade < 1)) throw new ErroFluigctl('--atividade é o número do estado no diagrama (veja fluigctl process states)', 2);
  if (atividade !== undefined && !values.process) throw new ErroFluigctl('--atividade exige --process: o número do estado é de cada processo', 2);
  const arquivoPrazos = lerArquivoDePrazos(deps.prazos ?? arquivoDePrazos());
  const server = resolveServer(loadConfig(), values.server);
  const dados = await (deps.dados ?? carregarDados)(server, resolvePassword(server), values.process, atividade);
  const fila = await montarFila(dados, (deps.agora ?? Date.now)(), { ...(paradaHumanaMs === undefined ? {} : { paradaHumanaMs }), prazos: (p: string) => prazosDe(arquivoPrazos, values.server!, p), todas: values.todas, ...(values.json || values.xlsx !== undefined ? {} : { nomesAte: limite }), ...(values.process ? { processId: values.process } : {}), ...(atividade === undefined ? {} : { atividade }) });
  if (values.json) { console.log(JSON.stringify({ servidor: values.server, ...fila }, null, 2)); return; }
  if (values.xlsx !== undefined) { gravarXlsx(values.xlsx, tabelaDaFila(fila.itens)); return; }
  console.log(formatarFila(fila, { limite, todas: values.todas, servidor: values.server }));
}
