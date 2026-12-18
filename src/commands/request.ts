import { serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { consultarDataset, type Restricao } from '../fluig/dataset-rest.js';
import { login } from '../fluig/session.js';
import { fluigSoapClient, invoke, itens } from '../fluig/soap.js';
import { confirmProduction, type PromptSenha } from '../guard.js';

/**
 * Solicitações sem a tela do Fluig: abrir, ver onde estão e movimentar. É o que
 * testa um processo depois do push — inclusive o caminho de erro das service
 * tasks, que só aparece quando o job do servidor roda o script.
 *
 * O que foi medido no localdev (contratação, v6):
 * - abrir e movimentar: REST v2 de process-management (`/processes/{id}/start`
 *   e `/requests/{id}/move`), com a sessão do usuário cadastrado;
 * - tarefa de pool (`Pool:Group:x`) não se movimenta antes de ser assumida: o
 *   move responde "Tarefa não encontrada". Assumir é o `takeProcessTask` do SOAP;
 * - a lista de tarefas do REST v2 rotula cada movimento com o estado seguinte.
 *   Por isso o histórico vem dos datasets `processHistory` (estado de cada
 *   movimento) e `processTask` (quem, status e a observação — onde o Fluig põe
 *   a mensagem de falha da service task);
 * - service task com execução posterior fica com `System:Auto` até o job rodar
 *   (uns 20 s no localdev).
 */

export interface Tarefa {
  responsavel: string;
  /** 0 aberta, 2 concluída, 3 transferida (assumida de um pool). */
  status: number;
  observacao: string;
  /** Quando a tarefa começou e quando terminou, em ms (o `startDate` e o `endDate` do `processTask`), se o servidor os devolveu. */
  desdeMs?: number;
  fimMs?: number;
}

export interface Movimento {
  sequencia: number;
  estado: number;
  nomeEstado: string;
  ativo: boolean;
  thread: number;
  quando: string;
  /** O `movementDatetime` em ms: o instante do movimento, com data (o `quando` só tem a hora). */
  quandoMs?: number;
  tarefas: Tarefa[];
}

export interface Solicitacao {
  id: number;
  processId: string;
  versao: number;
  /** 0 aberta, 1 cancelada, 2 finalizada. */
  status: number;
  movimentos: Movimento[];
  campos: Record<string, string>;
}

/** O que toca o servidor; os testes trocam por um falso. */
export interface PortaSolicitacao {
  dataset(nome: string, restricoes: Restricao[]): Promise<Record<string, unknown>[]>;
  iniciar(processId: string, corpo: Record<string, unknown>): Promise<{ processInstanceId: number }>;
  /** Cria a solicitação e a deixa na atividade inicial (o `startProcess` do SOAP com `completeTask=false`; o REST v2 sempre envia). */
  iniciarSemEnviar(processId: string, estadoInicial: number, campos: Record<string, string>, comentario: string): Promise<{ processInstanceId: number }>;
  mover(id: number, corpo: Record<string, unknown>): Promise<void>;
  assumir(id: number, thread: number): Promise<void>;
  cancelar(id: number, motivo: string): Promise<void>;
  /** Redispara o job de uma service task (`/ecm/api/rest/ecm/workflowView/fireJob`): o motor roda o script e reavalia o gateway de novo. */
  dispararJob(corpo: CorpoDoFireJob): Promise<void>;
  campos(id: number): Promise<Record<string, string>>;
}

export interface CorpoDoFireJob { processInstanceId: number; stateSequenceId: number; processId: string; processVersion: number; threadSequence: number; userId: string }

export interface OpcoesSolicitacao {
  server: Server;
  senha: string;
  prompt: PromptSenha;
  porta?: PortaSolicitacao;
  /** O nome cadastrado do servidor, para os comandos sugeridos nas mensagens. */
  nome?: string;
  /** Para testes: espera entre consultas do --wait. */
  intervaloMs?: number;
}

const igual = (campo: string, valor: string | number): Restricao => ({ campo, inicial: String(valor), final: String(valor), tipo: 1 });

/** Erro do REST v2: `{"code","message","detailedMessage"}`. */
export function erroDoRest(texto: string, status: number, contexto: string): ErroFluigctl {
  let m = texto.trim().slice(0, 300);
  try {
    const e = JSON.parse(texto) as { code?: string; message?: string; detailedMessage?: string };
    m = [e.message || e.code, e.detailedMessage].filter(Boolean).join(' — ') || m;
  } catch {
    // Corpo que não é JSON: a recusa do validateForm vem como texto entre chaves,
    // "{Erro ao salvar dados de formulário: \n\nPreencha: ...}".
    m = m.replace(/^\{([\s\S]*)\}$/, '$1');
  }
  // A recusa do validateForm vem em HTML (a lista que a tela mostra) e com quebras de linha.
  m = m.replace(/<[^>]+>/g, '').replace(/\s*\n\s*/g, ' ').trim();
  return new ErroFluigctl(`o servidor recusou ${contexto}: ${m} (HTTP ${status})`, 7);
}

export function portaReal(server: Server, senha: string): PortaSolicitacao {
  const url = serverUrl(server);
  let cookie: Promise<string> | undefined;
  const sessao = () => (cookie ??= login(url, server.username, senha));
  const postar = async (caminho: string, corpo: unknown, contexto: string) => {
    const r = await fetch(`${url}${caminho}`, {
      method: 'POST',
      headers: { cookie: await sessao(), accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(corpo),
    });
    const texto = await r.text();
    if (!r.ok) throw erroDoRest(texto, r.status, contexto);
    return JSON.parse(texto) as Record<string, unknown>;
  };
  return {
    async dataset(nome, restricoes) {
      const r = await consultarDataset(url, await sessao(), { nome, restricoes });
      if (!r) throw new ErroFluigctl(`o dataset interno "${nome}" não respondeu em ${url}`, 7);
      return r.linhas;
    },
    async iniciar(processId, corpo) {
      const r = await postar(`/process-management/api/v2/processes/${encodeURIComponent(processId)}/start`, corpo, `abrir a solicitação de ${processId}`);
      return { processInstanceId: Number(r['processInstanceId']) };
    },
    async iniciarSemEnviar(processId, estadoInicial, campos, comentario) {
      const cliente = await fluigSoapClient(url, 'ECMWorkflowEngineService');
      const r = await invoke<{ result?: { item?: unknown } }>(cliente, 'startProcess', {
        username: server.username,
        password: senha,
        companyId: server.companyId,
        processId,
        choosedState: estadoInicial,
        colleagueIds: { item: [] },
        comments: comentario,
        userId: server.userCode ?? server.username,
        completeTask: false,
        attachments: { item: [] },
        // String[][]: cada linha é um par [campo, valor].
        cardData: { item: Object.entries(campos).map(([k, v]) => ({ item: [k, v] })) },
        appointment: { item: [] },
        managerMode: false,
      });
      // A resposta também é String[][]: ["iProcess", "123"] quando abre, ["ERROR", "mensagem"] quando não.
      const pares = new Map(itens(r?.result as { item?: { item?: unknown } }).map((l) => {
        const [k, v] = itens(l as { item?: unknown }).map(String);
        return [k ?? '', v ?? ''] as const;
      }));
      if (pares.has('ERROR')) throw new ErroFluigctl(`o servidor recusou abrir a solicitação de ${processId}: ${pares.get('ERROR')}`, 7);
      return { processInstanceId: Number(pares.get('iProcess')) };
    },
    async mover(id, corpo) {
      await postar(`/process-management/api/v2/requests/${id}/move`, corpo, `movimentar a solicitação ${id}`);
    },
    async assumir(id, thread) {
      const cliente = await fluigSoapClient(url, 'ECMWorkflowEngineService');
      const r = await invoke<{ result?: string }>(cliente, 'takeProcessTask', {
        username: server.username,
        password: senha,
        companyId: server.companyId,
        userId: server.userCode ?? server.username,
        processInstanceId: id,
        threadSequence: thread,
      });
      if (r?.result !== 'OK') throw new ErroFluigctl(`o servidor não deixou assumir a tarefa da solicitação ${id}: ${String(r?.result ?? 'sem resposta')}`, 7);
    },
    async cancelar(id, motivo) {
      const cliente = await fluigSoapClient(url, 'ECMWorkflowEngineService');
      const r = await invoke<{ result?: string }>(cliente, 'cancelInstance', {
        username: server.username,
        password: senha,
        companyId: server.companyId,
        processInstanceId: id,
        userId: server.userCode ?? server.username,
        cancelText: motivo,
      });
      if (r?.result !== 'OK') throw new ErroFluigctl(`o servidor não cancelou a solicitação ${id}: ${String(r?.result ?? 'sem resposta')}`, 7);
    },
    async dispararJob(corpo) {
      const r = await fetch(`${url}/ecm/api/rest/ecm/workflowView/fireJob`, {
        method: 'POST',
        headers: { cookie: await sessao(), accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(corpo),
      });
      const texto = await r.text();
      const contexto = `redisparar o job da solicitação ${corpo.processInstanceId}`;
      if (!r.ok) throw erroDoRest(texto, r.status, contexto);
      // Como no dsMovimentarSolicitacoes: a recusa pode vir com HTTP 200 e {message|code|detailedMessage} no corpo.
      let json: unknown;
      try { json = texto.trim() ? JSON.parse(texto) : undefined; } catch { json = undefined; }
      if (json && typeof json === 'object' && ['message', 'code', 'detailedMessage'].some((k) => (json as Record<string, unknown>)[k] != null)) throw erroDoRest(texto, r.status, contexto);
    },
    async campos(id) {
      const r = await fetch(`${url}/process-management/api/v2/requests?processInstanceId=${id}&expand=formFields`, {
        headers: { cookie: await sessao(), accept: 'application/json' },
      });
      const texto = await r.text();
      if (!r.ok) throw erroDoRest(texto, r.status, `ler o formulário da solicitação ${id}`);
      const itens = (JSON.parse(texto) as { items?: { formFields?: { field: string; value: string }[] | null }[] }).items ?? [];
      return Object.fromEntries((itens[0]?.formFields ?? []).map((f) => [f.field, f.value ?? '']));
    },
  };
}

const porta = (o: OpcoesSolicitacao) => o.porta ?? portaReal(o.server, o.senha);

export async function lerSolicitacao(o: OpcoesSolicitacao, id: number): Promise<Solicitacao> {
  const p = porta(o);
  const [processo] = await p.dataset('workflowProcess', [igual('workflowProcessPK.processInstanceId', id)]);
  if (!processo) throw new ErroFluigctl(`a solicitação ${id} não existe em ${serverUrl(o.server)}`, 3);
  const processId = String(processo['processId']);
  const versao = Number(processo['version']);
  const [historico, tarefas, estados, campos] = await Promise.all([
    p.dataset('processHistory', [igual('processHistoryPK.processInstanceId', id)]),
    p.dataset('processTask', [igual('processTaskPK.processInstanceId', id)]),
    p.dataset('processState', [igual('processStatePK.processId', processId), igual('processStatePK.version', versao)]),
    p.campos(id),
  ]);
  const nomes = new Map(estados.map((e) => [Number(e['processStatePK.sequence']), String(e['stateName'] ?? '')]));
  const movimentos = historico
    .map((h): Movimento => {
      const sequencia = Number(h['processHistoryPK.movementSequence']);
      const estado = Number(h['stateSequence']);
      return {
        sequencia,
        estado,
        nomeEstado: nomes.get(estado) ?? '',
        ativo: h['active'] === true,
        thread: Number(h['threadSequence'] ?? 0),
        quando: String(h['movementHour'] ?? ''),
        ...(Number.isFinite(Number(h['movementDatetime'])) && Number(h['movementDatetime']) > 0 ? { quandoMs: Number(h['movementDatetime']) } : {}),
        tarefas: tarefas
          .filter((t) => Number(t['processTaskPK.movementSequence']) === sequencia)
          .map((t) => ({
            responsavel: String(t['processTaskPK.colleagueId'] ?? ''),
            status: Number(t['status']),
            observacao: String(t['taskObservation'] ?? ''),
            ...(Number(t['startDate']) > 0 ? { desdeMs: Number(t['startDate']) } : {}),
            ...(Number(t['endDate']) > 0 ? { fimMs: Number(t['endDate']) } : {}),
          })),
      };
    })
    .sort((a, b) => a.sequencia - b.sequencia);
  return { id, processId, versao, status: Number(processo['status']), movimentos, campos };
}

/** `campo=valor` da linha de comando. */
export function lerCampo(texto: string): [string, string] {
  const i = texto.indexOf('=');
  if (i <= 0) throw new ErroFluigctl(`--field "${texto}": use campo=valor`, 2);
  return [texto.slice(0, i).trim(), texto.slice(i + 1)];
}

/** A tarefa aberta de um movimento ativo — a que um move consome. */
function tarefaAberta(m: Movimento): Tarefa | undefined {
  return m.tarefas.find((t) => t.status === 0);
}

export const emServiceTask = (s: Solicitacao) =>
  s.status === 0 && s.movimentos.some((m) => m.ativo && tarefaAberta(m)?.responsavel === 'System:Auto');

/** Espera o job do servidor rodar as service tasks com execução posterior. */
export async function aguardar(o: OpcoesSolicitacao, id: number, limiteS = 180): Promise<Solicitacao> {
  const fim = Date.now() + limiteS * 1000;
  for (;;) {
    const s = await lerSolicitacao(o, id);
    if (!emServiceTask(s)) return s;
    if (Date.now() > fim) throw new ErroFluigctl(`a solicitação ${id} continua numa service task depois de ${limiteS} s: o job do servidor não rodou`, 7);
    await new Promise((r) => setTimeout(r, o.intervaloMs ?? 5000));
  }
}

/** Para onde a solicitação vai ao abrir: a etapa (`targetState`), o responsável (`targetAssignee`) ou ficar na atividade inicial. */
export interface Destino {
  estado?: number;
  responsavel?: string;
  semEnviar?: boolean;
}

export async function abrirSolicitacao(
  o: OpcoesSolicitacao,
  processId: string,
  campos: Record<string, string>,
  comentario: string | undefined,
  dryRun: boolean,
  destino: Destino = {},
): Promise<{ id?: number }> {
  if (destino.semEnviar && (destino.estado !== undefined || destino.responsavel !== undefined)) {
    throw new ErroFluigctl('--no-send deixa a solicitação na atividade inicial: não combina com --to nem com --assignee', 2);
  }
  if (dryRun) return {};
  await confirmProduction(o.server, o.senha, `abrir uma solicitação de ${processId}`, o.prompt);
  const p = porta(o);
  const r = destino.semEnviar
    ? await p.iniciarSemEnviar(processId, await estadoInicial(o, processId), campos, comentario ?? '')
    : await comDica(o, processId, undefined, destino.estado, () =>
        p.iniciar(processId, {
          formFields: campos,
          ...(destino.estado !== undefined ? { targetState: destino.estado } : {}),
          ...(destino.responsavel ? { targetAssignee: destino.responsavel } : {}),
          ...(comentario ? { comment: comentario } : {}),
        }),
      );
  if (!Number.isInteger(r.processInstanceId) || r.processInstanceId <= 0) {
    throw new ErroFluigctl(`o servidor não devolveu o número da solicitação de ${processId}`, 7);
  }
  return { id: r.processInstanceId };
}

export interface ResultadoMove {
  de: Movimento;
  processId: string;
  assumida: boolean;
  /** Saiu de uma service task (System:Auto) como gestor: o script dela não rodou. */
  pulouServiceTask?: boolean;
}

export async function moverSolicitacao(
  o: OpcoesSolicitacao,
  id: number,
  para: number,
  campos: Record<string, string>,
  comentario: string | undefined,
  dryRun: boolean,
  deEstado?: number,
  responsavelDestino?: string,
  gestor = false,
): Promise<ResultadoMove> {
  const s = await lerSolicitacao(o, id);
  if (s.status !== 0) throw new ErroFluigctl(`a solicitação ${id} não está aberta (${s.status === 1 ? 'cancelada' : 'finalizada'})`, 6);
  let ativos = s.movimentos.filter((m) => m.ativo && tarefaAberta(m));
  if (deEstado !== undefined) ativos = ativos.filter((m) => m.estado === deEstado);
  if (ativos.length === 0) {
    const onde = s.movimentos.filter((m) => m.ativo).map((m) => `${m.estado} "${m.nomeEstado}"`).join(', ') || 'sem etapa ativa';
    throw new ErroFluigctl(`a solicitação ${id} não tem tarefa aberta${deEstado !== undefined ? ` no estado ${deEstado}` : ''}: está em ${onde}`, 6);
  }
  if (ativos.length > 1) {
    throw new ErroFluigctl(
      `a solicitação ${id} tem ${ativos.length} tarefas abertas (${ativos.map((m) => `${m.estado} "${m.nomeEstado}"`).join(', ')}): diga qual com --from <estado>`,
      6,
    );
  }
  const de = ativos[0]!;
  const responsavel = tarefaAberta(de)!.responsavel;
  const automatica = responsavel === 'System:Auto';
  if (automatica && !gestor) {
    throw new ErroFluigctl(
      `a solicitação ${id} está na service task ${de.estado} "${de.nomeEstado}", que o job do servidor ainda vai rodar: use request show --wait.\n` +
        `Se o job travou, --as-manager move como gestor (o mesmo da tela Movimentação de solicitações); o script da service task não roda.`,
      6,
    );
  }
  const pool = responsavel.startsWith('Pool:');
  const pulou = automatica ? { pulouServiceTask: true } : {};
  if (dryRun) return { de, processId: s.processId, assumida: pool, ...pulou };
  await confirmProduction(o.server, o.senha, `movimentar a solicitação ${id} de ${de.estado} para ${para}${automatica ? ', como gestor, pulando a service task' : ''}`, o.prompt);
  const p = porta(o);
  if (pool) await p.assumir(id, de.thread);
  await comDica(o, s.processId, s.versao, para, () =>
    p.mover(id, {
      movementSequence: de.sequencia,
      targetState: para,
      ...(responsavelDestino ? { targetAssignee: responsavelDestino } : {}),
      formFields: campos,
      ...(comentario ? { comment: comentario } : {}),
      // Como o dsMovimentarSolicitacoes: a v2 só tira a tarefa de System:Auto em modo gestor, dizendo quem a tem hoje.
      ...(gestor ? { asManager: true, ...(automatica ? { assignee: 'System:Auto' } : {}) } : {}),
    }),
  );
  return { de, processId: s.processId, assumida: pool, ...pulou };
}

/**
 * Redispara o job da service task em que a solicitação está (o `fireJob` do dsMovimentarSolicitacoes). Diferente do move como gestor,
 * o script da service task RODA de novo e o gateway é reavaliado: é o caminho quando a tarefa travou em System:Auto ou o gateway
 * exclusivo não resolveu as condições.
 */
export async function dispararJob(o: OpcoesSolicitacao, id: number, dryRun: boolean, deEstado?: number): Promise<{ de: Movimento }> {
  const s = await lerSolicitacao(o, id);
  if (s.status !== 0) throw new ErroFluigctl(`a solicitação ${id} não está aberta (${s.status === 1 ? 'cancelada' : 'finalizada'})`, 6);
  let automaticas = s.movimentos.filter((m) => m.ativo && tarefaAberta(m)?.responsavel === 'System:Auto');
  if (deEstado !== undefined) automaticas = automaticas.filter((m) => m.estado === deEstado);
  if (automaticas.length === 0) {
    const onde = s.movimentos.filter((m) => m.ativo).map((m) => `${m.estado} "${m.nomeEstado}"`).join(', ') || 'sem etapa ativa';
    throw new ErroFluigctl(`a solicitação ${id} não está numa service task (System:Auto)${deEstado !== undefined ? ` no estado ${deEstado}` : ''}: está em ${onde}. O fire-job só redispara o job de uma service task`, 6);
  }
  if (automaticas.length > 1) {
    throw new ErroFluigctl(`a solicitação ${id} está em ${automaticas.length} service tasks (${automaticas.map((m) => `${m.estado} "${m.nomeEstado}"`).join(', ')}): diga qual com --from <estado>`, 6);
  }
  const de = automaticas[0]!;
  if (dryRun) return { de };
  await confirmProduction(o.server, o.senha, `redisparar o job da service task ${de.estado} da solicitação ${id}`, o.prompt);
  await porta(o).dispararJob({ processInstanceId: id, stateSequenceId: de.estado, processId: s.processId, processVersion: s.versao, threadSequence: de.thread, userId: o.server.userCode ?? o.server.username });
  return { de };
}

export async function cancelarSolicitacao(o: OpcoesSolicitacao, id: number, motivo: string, dryRun: boolean): Promise<Solicitacao> {
  const s = await lerSolicitacao(o, id);
  if (s.status !== 0) throw new ErroFluigctl(`a solicitação ${id} não está aberta (${s.status === 1 ? 'já cancelada' : 'finalizada'})`, 6);
  if (dryRun) return s;
  await confirmProduction(o.server, o.senha, `cancelar a solicitação ${id} de ${s.processId}`, o.prompt);
  await porta(o).cancelar(id, motivo);
  const depois = await lerSolicitacao(o, id);
  if (depois.status !== 1) throw new ErroFluigctl(`o servidor respondeu OK, mas a solicitação ${id} não aparece cancelada`, 7);
  return depois;
}

/** A versão do processo que abre solicitações novas (a liberada). */
export async function versaoAtiva(o: OpcoesSolicitacao, processId: string): Promise<number> {
  const [v] = await porta(o).dataset('processDefinitionVersion', [igual('processDefinitionVersionPK.processId', processId), igual('active', 'true')]);
  if (!v) throw new ErroFluigctl(`o processo "${processId}" não existe em ${serverUrl(o.server)} ou não tem versão liberada`, 3);
  return Number(v['processDefinitionVersionPK.version']);
}

async function estadosDoProcesso(o: OpcoesSolicitacao, processId: string, versao: number, estado?: number): Promise<Record<string, unknown>[]> {
  const rs = [igual('processStatePK.processId', processId), igual('processStatePK.version', versao)];
  return porta(o).dataset('processState', estado === undefined ? rs : [...rs, igual('processStatePK.sequence', estado)]);
}

async function estadoInicial(o: OpcoesSolicitacao, processId: string): Promise<number> {
  const estados = await estadosDoProcesso(o, processId, await versaoAtiva(o, processId));
  const inicio = estados.find((e) => e['initialState'] === true || e['initialState'] === 'true');
  if (!inicio) throw new ErroFluigctl(`o processo "${processId}" não tem atividade inicial na versão liberada`, 7);
  return Number(inicio['processStatePK.sequence']);
}

/**
 * O `--assignee` como o Fluig quer no `targetAssignee`: o código do usuário (a matrícula) ou o pool. Quem digita costuma saber o login,
 * que no Sebrae é outro valor (o código pode ser um UUID), então o login é trocado pelo código.
 */
export async function resolverResponsavel(o: OpcoesSolicitacao, valor: string): Promise<string> {
  if (valor.startsWith('Pool:')) {
    if (!/^Pool:(Group|Role):\S+$/.test(valor)) throw new ErroFluigctl(`--assignee "${valor}": um pool é Pool:Group:<grupo> ou Pool:Role:<papel>`, 2);
    return valor;
  }
  const p = porta(o);
  const [porCodigo] = await p.dataset('colleague', [igual('colleaguePK.colleagueId', valor)]);
  if (porCodigo) return valor;
  const [porLogin] = await p.dataset('colleague', [igual('login', valor)]);
  if (porLogin) return String(porLogin['colleaguePK.colleagueId']);
  throw new ErroFluigctl(`--assignee "${valor}": não há usuário com esse login ou código em ${serverUrl(o.server)}`, 6);
}

/**
 * "Usuário destino não foi informado!" e "Papel selecionado não encontrado" quase nunca são erro de quem chama: a etapa de destino
 * escolhe o responsável por um mecanismo de atribuição, e o mecanismo devolveu uma lista vazia ou um pool que não existe no servidor
 * (o caso que motivou isto: um mecanismo customizado com código diferente no homolog, e o papel dele só existia em produção).
 */
const SEM_RESPONSAVEL = /Usuário destino não foi informado|Papel selecionado não encontrado/i;

async function comDica<T>(o: OpcoesSolicitacao, processId: string, versao: number | undefined, estado: number | undefined, fazer: () => Promise<T>): Promise<T> {
  try {
    return await fazer();
  } catch (e) {
    if (!(e instanceof ErroFluigctl) || !SEM_RESPONSAVEL.test(e.message)) throw e;
    // A dica é ajuda: se ler a definição falhar, o erro original sai sozinho.
    const dica = await explicarDestino(o, processId, versao, estado).catch(() => undefined);
    throw dica ? new ErroFluigctl(`${e.message}\n${dica}`, e.codigo) : e;
  }
}

const tag = (xml: string, nome: string) => new RegExp(`<${nome}>([^<]*)</${nome}>`).exec(xml)?.[1];

/** Lê na definição da etapa qual mecanismo escolhe o responsável e diz o que conferir e qual --assignee passar. */
export async function explicarDestino(o: OpcoesSolicitacao, processId: string, versao: number | undefined, estado: number | undefined): Promise<string> {
  const servidor = o.nome ?? '<servidor>';
  const passe = (exemplo: string) => `Para seguir assim mesmo, passe --assignee com quem o mecanismo devolveria (${exemplo}).`;
  if (estado === undefined) {
    return 'dica: a etapa seguinte escolhe o responsável por um mecanismo de atribuição, e ele não devolveu ninguém válido. ' +
      'Diga a etapa com --to <estado> para ver qual mecanismo é, ou ' + passe('login, código, Pool:Group:<grupo> ou Pool:Role:<papel>');
  }
  const [e] = await estadosDoProcesso(o, processId, versao ?? (await versaoAtiva(o, processId)), estado);
  if (!e) return `dica: a etapa ${estado} não existe em ${processId}${versao ? ` v${versao}` : ''}; confira o número com request show.`;
  const nome = `${estado} "${String(e['stateName'] ?? '')}"`;
  const mecanismo = String(e['engineAllocationId'] ?? '').trim();
  const config = String(e['engineAllocationConfiguration'] ?? '').trim();
  if (!mecanismo) return `dica: a etapa ${nome} não tem mecanismo de atribuição, então o responsável tem de vir na chamada. ${passe('ex.: --assignee Pool:Group:<grupo>')}`;
  const grupo = tag(config, 'Group'), papel = tag(config, 'Role'), usuario = tag(config, 'User'), campo = tag(config, 'FormField'), base = tag(config, 'BaseActivity');
  const usa = `dica: a etapa ${nome} usa o mecanismo "${mecanismo}"`;
  if (!config) {
    // Mecanismo customizado: a definição guarda só o id; o que ele devolve está no código, que pode ser outro neste servidor.
    return `${usa} (customizado), que devolveu uma lista vazia ou um destino que não existe em ${servidor}. ` +
      `Confira o código com fluigctl pull mechanism ${mecanismo} --server ${servidor} e compare com o de produção ` +
      `(fluigctl compare --from <produção> --to ${servidor} --only mecanismos --show mecanismos:${mecanismo}). ${passe('ex.: --assignee Pool:Group:<grupo>')}`;
  }
  if (grupo) return `${usa} com o grupo "${grupo}": confira se o grupo existe e tem gente em ${servidor} (fluigctl group show ${grupo} --server ${servidor}). ${passe(`--assignee Pool:Group:${grupo}`)}`;
  if (papel) return `${usa} com o papel "${papel}": confira se o papel existe em ${servidor} (em produção ele pode existir e aqui não). ${passe(`--assignee Pool:Role:${papel}`)}`;
  if (usuario) return `${usa} com o usuário "${usuario}": confira se ele existe e está ativo em ${servidor}. ${passe('--assignee <login ou código>')}`;
  if (campo) return `${usa}, que lê o campo "${campo}" do formulário: ele estava vazio ou com um código que não existe em ${servidor}. Preencha com --field ${campo}=<código> ou ${passe('--assignee <login ou código>').toLowerCase()}`;
  if (base) return `${usa}, que repete quem executou a atividade ${base}: essa atividade ainda não teve executor nesta solicitação. ${passe('--assignee <login ou código>')}`;
  return `${usa} (${config.slice(0, 200)}), que não devolveu ninguém válido em ${servidor}. ${passe('--assignee <login, código ou Pool:...>')}`;
}

const STATUS_TAREFA: Record<number, string> = { 0: 'aberta', 2: 'concluída', 3: 'assumida' };
const STATUS_SOLICITACAO: Record<number, string> = { 0: 'aberta', 1: 'cancelada', 2: 'finalizada' };

/** O histórico para o terminal, com a mensagem inteira das service tasks que falharam. */
export function formatarSolicitacao(s: Solicitacao, comCampos = false): string {
  const linhas = [`solicitação ${s.id}  ${s.processId} v${s.versao}  ${STATUS_SOLICITACAO[s.status] ?? `status ${s.status}`}`];
  let dia = '';
  for (const m of s.movimentos) {
    // O servidor dá só a hora no `quando`; a data vem do `quandoMs`, e uma linha avisa quando o dia muda (o histórico atravessa a noite).
    if (m.quandoMs !== undefined) {
      const d = new Date(m.quandoMs), z = (n: number): string => String(n).padStart(2, '0'), texto = `${z(d.getDate())}/${z(d.getMonth() + 1)}/${d.getFullYear()}`;
      if (texto !== dia) { linhas.push(`  ── ${texto}`); dia = texto; }
    }
    const marca = m.ativo && tarefaAberta(m) ? '▶' : ' ';
    linhas.push(`${marca} ${String(m.sequencia).padStart(3)}  ${m.quando}  ${String(m.estado).padStart(3)} ${m.nomeEstado}`);
    for (const t of m.tarefas) {
      linhas.push(`         ${t.responsavel} (${STATUS_TAREFA[t.status] ?? `status ${t.status}`})${t.observacao ? `: ${t.observacao.replace(/\s+/g, ' ')}` : ''}`);
    }
  }
  if (comCampos) {
    const preenchidos = Object.entries(s.campos).filter(([, v]) => v !== '');
    linhas.push('', preenchidos.length ? 'formulário:' : 'formulário: (vazio)');
    for (const [k, v] of preenchidos.sort(([a], [b]) => a.localeCompare(b))) linhas.push(`  ${k} = ${v}`);
  }
  return linhas.join('\n');
}
