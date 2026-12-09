import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import {
  SimDatasetStore,
  USUARIOS_PADRAO,
  type LocalDatasetInfo,
  type RemoteDatasetBackend,
  type SimDatasetExecution,
  type SimUser,
} from './datasets.js';
import {
  avaliarRegraGateway,
  carregarModeloProcesso,
  descobrirFormularios,
  extrairTabelasPaiFilhoDoHtml,
  type SimFlow,
  type SimFormInfo,
  type SimProcessModel,
  type SimState,
} from './process-model.js';
import {
  avaliarExpressaoSandbox,
  criarObjetoForm,
  criarObjetoHapi,
  executarFuncaoSandbox,
  JavaArrayList,
  type EfeitosDisplayFields,
  type SimAttachment,
  type SimDatasetConstraint,
  type SimEmailEntry,
  type SimLogEntry,
} from './rhino-shims.js';

export interface SimHistoryEntry {
  seq: number;
  em: string;
  tipo: 'start' | 'move' | 'gateway' | 'service-ok' | 'service-error' | 'timer' | 'jump' | 'comment' | 'assume' | 'cancel' | 'finish' | 'mechanism' | 'script-error';
  deEstado?: number;
  deNome?: string;
  paraEstado?: number;
  paraNome?: string;
  usuario: string;
  detalhe: string;
  responsavel?: string[];
}

export interface SimRequest {
  id: number;
  processKey: string;
  processId: string;
  processName: string;
  formFolder?: string;
  formHtmlPath?: string;
  formName?: string;
  cardDocumentId: number;
  status: 'open' | 'completed' | 'cancelled' | 'error';
  requester: string;
  createdAt: string;
  updatedAt: string;
  currentState: number;
  currentStateId: string;
  currentStateName: string;
  currentStateKind: string;
  waitingTrigger: boolean;
  /** Quando uma tarefa humana ou gateway sem condições exige escolha de destino. */
  pendingChoices: Array<{ sequence: number; id: string; name: string; flowName: string }>;
  assignees: string[];
  assumedBy?: string | undefined;
  visitedStates: number[];
  errorStates: number[];
  cardData: Record<string, string>;
  attachments: SimAttachment[];
  history: SimHistoryEntry[];
  logs: SimLogEntry[];
  emails: SimEmailEntry[];
}

export interface SimProjectSummary {
  projectRoot: string;
  processes: Array<{
    key: string;
    processId: string;
    name: string;
    filePath: string;
    cardIndex: string;
    resolvedForm?: string;
    stateCount: number;
    scripts: string[];
  }>;
  forms: SimFormInfo[];
  datasets: LocalDatasetInfo[];
  mechanisms: string[];
  emailTemplates: string[];
  users: SimUser[];
}

export interface SimMoveResult {
  ok: boolean;
  request: SimRequest;
  validationError?: string;
  error?: string;
  needsChoice?: boolean;
  choices?: Array<{ sequence: number; id: string; name: string; flowName: string }>;
}

const MAX_AUTO_HOPS = 30;

export class FluigSimulator {
  readonly projectRoot: string;
  readonly datasets: SimDatasetStore;
  readonly #requests = new Map<number, SimRequest>();
  readonly #globalVars = new Map<string, unknown>();
  readonly #users: SimUser[];
  readonly #sessionLogs: SimLogEntry[] = [];
  readonly #sessionEmails: SimEmailEntry[] = [];
  #nextRequestId = 1;
  #nextDocId = 1001;
  #nextEmailId = 1;
  #serverUrl = 'http://127.0.0.1';

  constructor(opcoes: {
    projectRoot: string;
    remoteBackend?: RemoteDatasetBackend;
    useRemote?: boolean;
    serverUrl?: string;
    users?: SimUser[];
  }) {
    this.projectRoot = opcoes.projectRoot;
    this.#users = opcoes.users ? opcoes.users.map((u) => ({ ...u, groups: [...u.groups], roles: [...u.roles] })) : USUARIOS_PADRAO.map((u) => ({ ...u, groups: [...u.groups], roles: [...u.roles] }));
    if (opcoes.serverUrl) this.#serverUrl = opcoes.serverUrl;

    this.datasets = new SimDatasetStore({
      projectRoot: this.projectRoot,
      globalVars: this.#globalVars,
      onLog: (entry) => this.#pushSessionLog(entry),
      onEmail: (email) => this.#pushEmail(email),
      renderEmailTemplate: (tid, params) => this.renderEmailTemplate(tid, params),
      ...(opcoes.remoteBackend ? { remoteBackend: opcoes.remoteBackend } : {}),
      ...(opcoes.useRemote !== undefined ? { useRemote: opcoes.useRemote } : {}),
      serverUrl: this.#serverUrl,
      internal: {
        getUsers: () => this.#users,
        getWorkflowProcesses: () => this.#buildWorkflowProcessRows(),
        getProcessTasks: () => this.#buildProcessTaskRows(),
        getFormCards: (datasetName) => this.#buildFormCardsForDataset(datasetName),
      },
    });
  }

  setServerUrl(url: string): void {
    this.#serverUrl = url;
    this.datasets.setServerUrl(url);
  }

  getUsers(): SimUser[] {
    return this.#users.map((u) => ({ ...u, groups: [...u.groups], roles: [...u.roles] }));
  }

  addUser(user: Partial<SimUser> & { login: string }): SimUser {
    const login = user.login.trim();
    if (!login) throw new Error('Login do usuário não pode ser vazio.');
    const existing = this.#users.find((u) => u.login === login || u.colleagueId === login);
    const novo: SimUser = {
      colleagueId: user.colleagueId?.trim() || login,
      login,
      name: user.name?.trim() || login,
      mail: user.mail?.trim() || `${login}@local.sim`,
      groups: Array.isArray(user.groups) ? user.groups.map((g) => String(g).trim()).filter(Boolean) : [],
      roles: Array.isArray(user.roles) ? user.roles.map((r) => String(r).trim()).filter(Boolean) : [],
      active: user.active !== false,
    };
    if (existing) {
      Object.assign(existing, novo);
      return existing;
    }
    this.#users.push(novo);
    return novo;
  }

  getSessionLogs(): SimLogEntry[] {
    return [...this.#sessionLogs];
  }

  getSessionEmails(): SimEmailEntry[] {
    return [...this.#sessionEmails];
  }

  clearSessionLogs(): void {
    this.#sessionLogs.length = 0;
  }

  #pushSessionLog(entry: SimLogEntry, req?: SimRequest): void {
    this.#sessionLogs.push(entry);
    if (this.#sessionLogs.length > 500) this.#sessionLogs.splice(0, this.#sessionLogs.length - 500);
    if (req) {
      req.logs.push(entry);
      if (req.logs.length > 500) req.logs.splice(0, req.logs.length - 500);
    }
  }

  #pushEmail(email: Omit<SimEmailEntry, 'id' | 'em'>, req?: SimRequest): SimEmailEntry {
    const entry: SimEmailEntry = {
      ...email,
      id: `mail-${this.#nextEmailId++}`,
      em: new Date().toISOString(),
    };
    this.#sessionEmails.push(entry);
    if (req) req.emails.push(entry);
    return entry;
  }

  /** Renderiza um template em `templates_email/<templateId>.html`, substituindo `${VAR!''}` e `${VAR}`. */
  renderEmailTemplate(templateId: string, params: Record<string, string>): string {
    const dir = join(this.projectRoot, 'templates_email');
    const candidatos = [
      join(dir, `${templateId}.html`),
      join(dir, `${templateId}.ftl`),
      join(dir, templateId),
    ];
    for (const c of candidatos) {
      if (existsSync(c)) {
        try {
          const tpl = readFileSync(c, 'utf8');
          return tpl.replace(/\$\{\s*([A-Za-z0-9_.-]+)(?:!['"]([^'"]*)['"])?\s*\}/g, (_m, k: string, def?: string) => {
            if (k in params) return params[k]!;
            return def ?? '';
          });
        } catch { /* fallback abaixo */ }
      }
    }
    return params['CONTENT'] ?? params['content'] ?? `<pre>${JSON.stringify(params, null, 2)}</pre>`;
  }

  /** Descobre todos os artefatos simuláveis no projeto local (sempre fresco do disco). */
  resumoDoProjeto(): SimProjectSummary {
    const forms = descobrirFormularios(this.projectRoot);
    const processes: SimProjectSummary['processes'] = [];
    const diagDir = join(this.projectRoot, 'workflow', 'diagrams');
    const scriptsDir = join(this.projectRoot, 'workflow', 'scripts');
    const allScripts = existsSync(scriptsDir)
      ? readdirSync(scriptsDir).filter((f) => f.endsWith('.js')).sort()
      : [];

    if (existsSync(diagDir)) {
      for (const f of readdirSync(diagDir).filter((x) => x.endsWith('.process')).sort()) {
        const full = join(diagDir, f);
        try {
          const m = carregarModeloProcesso(full);
          const resolved = this.resolverFormularioDoProcesso(m, forms);
          const prefixo = `${m.key}.`;
          const scripts = allScripts
            .filter((s) => s.startsWith(prefixo))
            .map((s) => s.slice(prefixo.length, -3));
          processes.push({
            key: m.key,
            processId: m.processId,
            name: m.name,
            filePath: `workflow/diagrams/${f}`,
            cardIndex: m.cardIndex,
            ...(resolved ? { resolvedForm: resolved.folder } : {}),
            stateCount: m.states.length,
            scripts,
          });
        } catch {
          // Ignora .process inválido na listagem geral
        }
      }
    }

    const mechDir = join(this.projectRoot, 'mechanisms');
    const mechanisms = existsSync(mechDir)
      ? readdirSync(mechDir).filter((f) => f.endsWith('.js')).map((f) => basename(f, '.js')).sort()
      : [];

    const tplDir = join(this.projectRoot, 'templates_email');
    const emailTemplates = existsSync(tplDir)
      ? readdirSync(tplDir).filter((f) => /\.(html?|ftl)$/i.test(f)).map((f) => f.replace(/\.(html?|ftl)$/i, '')).sort()
      : [];

    return {
      projectRoot: this.projectRoot,
      processes,
      forms,
      datasets: this.datasets.listLocalDatasets(),
      mechanisms,
      emailTemplates,
      users: this.getUsers(),
    };
  }

  /** Carrega o modelo BPMN de um processo pelo nome do arquivo (`key`) ou `processId`. */
  carregarProcesso(processKeyOrId: string): SimProcessModel {
    const diagDir = join(this.projectRoot, 'workflow', 'diagrams');
    if (!existsSync(diagDir)) throw new Error('Pasta workflow/diagrams não encontrada neste projeto.');
    const direto = join(diagDir, `${processKeyOrId}.process`);
    if (existsSync(direto)) return carregarModeloProcesso(direto);
    for (const f of readdirSync(diagDir).filter((x) => x.endsWith('.process')).sort()) {
      const m = carregarModeloProcesso(join(diagDir, f));
      if (m.processId === processKeyOrId || m.key === processKeyOrId) return m;
    }
    throw new Error(`Processo "${processKeyOrId}" não encontrado em workflow/diagrams/.`);
  }

  /** Tenta resolver a pasta de formulário local vinculada ao `.process`. */
  resolverFormularioDoProcesso(modelo: SimProcessModel, forms?: SimFormInfo[]): SimFormInfo | undefined {
    const lista = forms ?? descobrirFormularios(this.projectRoot);
    if (lista.length === 0) return undefined;
    const ci = modelo.cardIndex.trim();
    if (ci && ci !== '0') {
      // 1. Nome exato da pasta ou do formulário
      const exato = lista.find((f) => f.name === ci || basename(f.folder) === ci || f.folder === ci);
      if (exato) return exato;
      // 2. Pasta com prefixo numérico `NNN - formX`
      if (/^\d+$/.test(ci)) {
        const porNumero = lista.find((f) => basename(f.folder).startsWith(`${ci} -`) || basename(f.folder).startsWith(`${ci}-`));
        if (porNumero) return porNumero;
      }
    }
    // 3. Heurística pelo nome do processo: primeiro correspondência exata (ex: "reembolso" -> "formReembolso"), depois substring
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const alvo = norm(modelo.key);
    const alvoId = norm(modelo.processId);
    const exata = lista.find((f) => {
      const fn = norm(f.name).replace(/^form/, '');
      return fn && (fn === alvo || fn === alvoId);
    });
    if (exata) return exata;
    const parcial = lista.find((f) => {
      const fn = norm(f.name).replace(/^form/, '');
      return fn && (alvo.includes(fn) || fn.includes(alvo));
    });
    if (parcial) return parcial;
    // 4. Se o projeto só tem 1 formulário, usa-o como conveniência
    if (lista.length === 1) return lista[0];
    return undefined;
  }

  #resolverFormularioExplicito(formRef?: string): SimFormInfo | undefined {
    if (!formRef) return undefined;
    const lista = descobrirFormularios(this.projectRoot);
    return lista.find(
      (f) => f.folder === formRef || f.htmlPath === formRef || f.name === formRef || basename(f.folder) === formRef,
    );
  }

  #tabelasDoFormulario(formHtmlPath?: string): Map<string, string[]> {
    if (!formHtmlPath) return new Map();
    const abs = join(this.projectRoot, formHtmlPath);
    if (!existsSync(abs)) return new Map();
    try {
      return extrairTabelasPaiFilhoDoHtml(readFileSync(abs, 'utf8'));
    } catch {
      return new Map();
    }
  }

  #lerScriptProcesso(modelo: SimProcessModel, eventId: string): { codigo: string; arquivo: string } | undefined {
    const scriptsDir = join(this.projectRoot, 'workflow', 'scripts');
    const candidatos = [
      `${modelo.key}.${eventId}.js`,
      `${modelo.processId}.${eventId}.js`,
    ];
    for (const nome of candidatos) {
      const full = join(scriptsDir, nome);
      if (existsSync(full)) {
        return { codigo: readFileSync(full, 'utf8'), arquivo: `workflow/scripts/${nome}` };
      }
    }
    return undefined;
  }

  #lerEventoFormulario(formFolder: string | undefined, eventId: string): { codigo: string; arquivo: string } | undefined {
    if (!formFolder) return undefined;
    const rel = `${formFolder}/events/${eventId}.js`;
    const full = join(this.projectRoot, rel);
    if (!existsSync(full)) return undefined;
    // No Fluig todos os arquivos de events/ compartilham o mesmo escopo: helpers e constantes
    // (ex.: activities.js com `var inicio = 0`) ficam visíveis ao evento. Carregamos os auxiliares antes.
    const eventosPadrao = new Set(['displayFields', 'enableFields', 'validateForm', 'inputFields', 'setEnable']);
    const dirEventos = join(this.projectRoot, formFolder, 'events');
    const auxiliares = readdirSync(dirEventos)
      .filter((f) => f.endsWith('.js') && !eventosPadrao.has(f.slice(0, -3)))
      .sort()
      .map((f) => readFileSync(join(dirEventos, f), 'utf8'));
    return { codigo: [...auxiliares, readFileSync(full, 'utf8')].join('\n;\n'), arquivo: rel };
  }

  #wkBase(req: SimRequest, user: string, extra: Record<string, string | number | boolean | undefined> = {}) {
    return {
      WKCompany: 1,
      WKNumProces: req.id,
      WKCardId: req.cardDocumentId,
      WKFormId: req.cardDocumentId,
      WKNumState: req.currentState,
      WKCurrentState: req.currentState,
      WKDef: req.processId,
      WKVersDef: 1,
      WKUser: user,
      WKCompletTask: true,
      WKUserComment: '',
      WKMode: req.status === 'open' ? (req.visitedStates.length <= 1 ? 'ADD' : 'MOD') : 'VIEW',
      ...extra,
    };
  }

  #hapiPara(req: SimRequest, tabelas: Map<string, string[]>) {
    return criarObjetoHapi({
      cardData: req.cardData,
      tabelas,
      processInstanceId: req.id,
      currentState: req.currentState,
      attachments: req.attachments,
      onComment: (user, _pid, _thread, text) => {
        req.history.push({
          seq: req.history.length + 1,
          em: new Date().toISOString(),
          tipo: 'comment',
          paraEstado: req.currentState,
          paraNome: req.currentStateName,
          usuario: user,
          detalhe: text,
        });
      },
      onLog: (nivel, mensagem) => {
        this.#pushSessionLog({ em: new Date().toISOString(), nivel, origem: `hAPI:#${req.id}`, mensagem }, req);
      },
    });
  }

  #sandboxPara(
    req: SimRequest,
    origem: string,
    user: string,
    tabelas: Map<string, string[]>,
    wkExtra: Record<string, string | number | boolean | undefined> = {},
    extras?: Record<string, unknown>,
  ) {
    const wkValues = this.#wkBase(req, user, wkExtra);
    return {
      origem,
      wkValues,
      getDatasetSync: (
        nome: string,
        fields: string[] | null,
        constraints: SimDatasetConstraint[] | null,
        sortFields: string[] | null,
      ) => {
        const res = this.datasets.executarSync(nome, fields, constraints, sortFields, wkValues);
        return { columns: res.columns, values: res.values };
      },
      globalVarsMap: this.#globalVars,
      onLog: (entry: SimLogEntry) => this.#pushSessionLog(entry, req),
      onEmail: (email: Omit<SimEmailEntry, 'id' | 'em'>) => { this.#pushEmail(email, req); },
      renderEmailTemplate: (tid: string, params: Record<string, string>) => this.renderEmailTemplate(tid, params),
      serverUrl: this.#serverUrl,
      hAPI: this.#hapiPara(req, tabelas),
      ...(extras ? { extras } : {}),
    };
  }

  listRequests(): SimRequest[] {
    return [...this.#requests.values()].sort((a, b) => b.id - a.id);
  }

  getRequest(id: number): SimRequest | undefined {
    return this.#requests.get(id);
  }

  resetAll(): void {
    this.#requests.clear();
    this.#globalVars.clear();
    this.#sessionLogs.length = 0;
    this.#sessionEmails.length = 0;
    this.#nextRequestId = 1;
    this.#nextDocId = 1001;
    this.#nextEmailId = 1;
  }

  /** Inicia uma nova solicitação simulada (para um processo `.process` ou formulário avulso). */
  startRequest(opcoes: {
    processKey?: string;
    formFolder?: string;
    user?: string;
    initialFields?: Record<string, string>;
  }): SimRequest {
    const user = opcoes.user?.trim() || this.#users[0]?.login || 'solicitante';
    let modelo: SimProcessModel | undefined;
    if (opcoes.processKey) {
      modelo = this.carregarProcesso(opcoes.processKey);
    }

    const formInfo = opcoes.formFolder
      ? this.#resolverFormularioExplicito(opcoes.formFolder)
      : modelo
        ? this.resolverFormularioDoProcesso(modelo)
        : undefined;

    if (!modelo && !formInfo) {
      throw new Error('Informe um processo (.process) ou um formulário (forms/<nome>) para iniciar a simulação.');
    }

    const startState = modelo?.startState ?? modelo?.states[0];
    const id = this.#nextRequestId++;
    const cardDocumentId = this.#nextDocId++;
    const now = new Date().toISOString();
    const currentState = startState?.sequence ?? 0;

    const req: SimRequest = {
      id,
      processKey: modelo?.key ?? '__form__',
      processId: modelo?.processId ?? formInfo?.name ?? 'formulario',
      processName: modelo?.name ?? formInfo?.name ?? 'Formulário avulso',
      ...(formInfo ? { formFolder: formInfo.folder, formHtmlPath: formInfo.htmlPath, formName: formInfo.name } : {}),
      cardDocumentId,
      status: 'open',
      requester: user,
      createdAt: now,
      updatedAt: now,
      currentState,
      currentStateId: startState?.id ?? 'start0',
      currentStateName: startState?.name ?? 'Início',
      currentStateKind: startState?.kind ?? 'start',
      waitingTrigger: false,
      pendingChoices: this.#opcoesDeSaida(modelo, startState),
      assignees: [user],
      assumedBy: user,
      visitedStates: [currentState],
      errorStates: [],
      cardData: { ...(opcoes.initialFields ?? {}) },
      attachments: [],
      history: [{
        seq: 1,
        em: now,
        tipo: 'start',
        paraEstado: currentState,
        paraNome: startState?.name ?? 'Início',
        usuario: user,
        detalhe: modelo
          ? `Solicitação #${id} criada no processo "${modelo.name}" (atividade ${currentState} — ${startState?.name ?? 'Início'})`
          : `Sessão #${id} aberta para o formulário avulso "${formInfo?.name}"`,
        responsavel: [user],
      }],
      logs: [],
      emails: [],
    };

    this.#requests.set(id, req);
    return req;
  }

  /** Troca o formulário vinculado a uma solicitação (útil quando cardIndex é numérico sem conexão). */
  setRequestForm(requestId: number, formFolder: string): SimRequest {
    const req = this.#exigirRequest(requestId);
    const formInfo = this.#resolverFormularioExplicito(formFolder);
    if (!formInfo) throw new Error(`Formulário "${formFolder}" não encontrado em forms/.`);
    req.formFolder = formInfo.folder;
    req.formHtmlPath = formInfo.htmlPath;
    req.formName = formInfo.name;
    req.updatedAt = new Date().toISOString();
    return req;
  }

  /** Executa `displayFields.js` e `enableFields.js` para a solicitação e retorna os efeitos a aplicar no iframe. */
  renderFormEvents(
    requestId: number,
    opcoes: { user?: string; mode?: 'ADD' | 'MOD' | 'VIEW' } = {},
  ): { efeitos: EfeitosDisplayFields; erros: string[]; logs: SimLogEntry[] } {
    const req = this.#exigirRequest(requestId);
    const user = opcoes.user || req.assumedBy || req.requester;
    const mode: 'ADD' | 'MOD' | 'VIEW' =
      opcoes.mode ?? (req.status !== 'open' ? 'VIEW' : req.currentStateKind === 'start' ? 'ADD' : 'MOD');
    const tabelas = this.#tabelasDoFormulario(req.formHtmlPath);
    const { form, customHTML, resultado } = criarObjetoForm({
      cardData: req.cardData,
      mode,
      documentId: req.cardDocumentId,
      tabelas,
    });
    const erros: string[] = [];
    const logsLocais: SimLogEntry[] = [];

    const rodarEvento = (nome: 'displayFields' | 'enableFields', args: unknown[]) => {
      const ev = this.#lerEventoFormulario(req.formFolder, nome);
      if (!ev) return;
      try {
        const base = this.#sandboxPara(req, ev.arquivo, user, tabelas, { WKMode: mode });
        const origLog = base.onLog;
        base.onLog = (entry) => {
          logsLocais.push(entry);
          origLog(entry);
        };
        executarFuncaoSandbox(ev.codigo, nome, args, base);
      } catch (erro) {
        const msg = erro instanceof Error ? erro.message : String(erro);
        erros.push(`${nome}: ${msg}`);
        const entry: SimLogEntry = { em: new Date().toISOString(), nivel: 'error', origem: ev.arquivo, mensagem: msg };
        logsLocais.push(entry);
        this.#pushSessionLog(entry, req);
      }
    };

    rodarEvento('displayFields', [form, customHTML]);
    rodarEvento('enableFields', [form]);

    const efeitos = resultado();
    // displayFields pode inicializar campos (ex: idfluig, matriculaSolicitante)
    req.cardData = { ...efeitos.cardData };
    return { efeitos, erros, logs: logsLocais };
  }

  /** Atualiza campos do card diretamente (rascunho ou edição pelo inspetor de dados). */
  setCardFields(requestId: number, fields: Record<string, string>, removeKeys: string[] = []): SimRequest {
    const req = this.#exigirRequest(requestId);
    for (const k of removeKeys) delete req.cardData[k];
    for (const [k, v] of Object.entries(fields)) {
      req.cardData[k] = v === undefined || v === null ? '' : String(v);
    }
    req.updatedAt = new Date().toISOString();
    return req;
  }

  /** Valida o formulário (`events/validateForm.js`) sem movimentar a solicitação. */
  validateForm(
    requestId: number,
    fields: Record<string, string>,
    opcoes: { user?: string; nextState?: number } = {},
  ): { ok: true } | { ok: false; message: string } {
    const req = this.#exigirRequest(requestId);
    const ev = this.#lerEventoFormulario(req.formFolder, 'validateForm');
    if (!ev) return { ok: true };
    const user = opcoes.user || req.assumedBy || req.requester;
    const tabelas = this.#tabelasDoFormulario(req.formHtmlPath);
    const merged = { ...req.cardData, ...fields };
    const { form } = criarObjetoForm({
      cardData: merged,
      mode: req.currentStateKind === 'start' ? 'ADD' : 'MOD',
      documentId: req.cardDocumentId,
      tabelas,
    });
    try {
      executarFuncaoSandbox(
        ev.codigo,
        'validateForm',
        [form],
        this.#sandboxPara(req, ev.arquivo, user, tabelas, {
          ...(opcoes.nextState !== undefined ? { WKNextState: opcoes.nextState } : {}),
        }),
      );
      return { ok: true };
    } catch (erro) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      this.#pushSessionLog({ em: new Date().toISOString(), nivel: 'warn', origem: ev.arquivo, mensagem: `validateForm recusou: ${msg}` }, req);
      return { ok: false, message: msg };
    }
  }

  /**
   * Movimenta a solicitação a partir do estado atual:
   * valida o formulário → executa `beforeTaskSave` / `afterProcessCreate` →
   * resolve gateways e tarefas de serviço (com rollback e desvio para tarefa de erro) →
   * executa `beforeStateEntry` e mecanismos de atribuição até estacionar em tarefa humana,
   * temporizador ou fim.
   */
  moveRequest(
    requestId: number,
    opcoes: {
      fields?: Record<string, string>;
      replaceTableFields?: boolean;
      targetSequence?: number;
      user?: string;
      comment?: string;
      skipValidate?: boolean;
    } = {},
  ): SimMoveResult {
    const req = this.#exigirRequest(requestId);
    if (req.status !== 'open') {
      return { ok: false, request: req, error: `A solicitação #${req.id} já está ${req.status}.` };
    }
    const user = opcoes.user?.trim() || req.assumedBy || req.requester;
    const incomingFields = opcoes.fields ?? {};

    // Se estamos num formulário avulso (sem .process), só roda validateForm e salva os dados.
    if (req.processKey === '__form__') {
      if (!opcoes.skipValidate) {
        const v = this.validateForm(req.id, incomingFields, { user });
        if (!v.ok) return { ok: false, request: req, validationError: v.message };
      }
      this.#aplicarCamposSubmetidos(req, incomingFields, opcoes.replaceTableFields);
      req.updatedAt = new Date().toISOString();
      req.history.push({
        seq: req.history.length + 1,
        em: req.updatedAt,
        tipo: 'move',
        deEstado: req.currentState,
        paraEstado: req.currentState,
        usuario: user,
        detalhe: opcoes.comment || 'Formulário validado e salvo localmente (sem processo vinculado).',
      });
      return { ok: true, request: req };
    }

    const modelo = this.carregarProcesso(req.processKey);
    const estadoAtual = modelo.bySequence.get(req.currentState);
    if (!estadoAtual) {
      return { ok: false, request: req, error: `Atividade atual ${req.currentState} não existe no diagrama ${modelo.key}.` };
    }

    // Descobre o próximo passo saindo do estado atual
    let proximoEstado: SimState | undefined;
    if (estadoAtual.kind === 'gateway') {
      // Gateway estacionado esperando escolha manual
      const escolha = opcoes.targetSequence !== undefined
        ? estadoAtual.outgoing.find((f) => f.targetSequence === opcoes.targetSequence)
        : undefined;
      if (!escolha) {
        const choices = this.#opcoesDeSaida(modelo, estadoAtual);
        return { ok: false, request: req, needsChoice: true, choices, error: 'Escolha o caminho de saída do gateway.' };
      }
      proximoEstado = modelo.byId.get(escolha.targetId);
    } else {
      const saidas = estadoAtual.outgoing;
      if (saidas.length === 0) {
        return { ok: false, request: req, error: `A atividade "${estadoAtual.name}" (${estadoAtual.sequence}) não tem fluxo de saída no diagrama.` };
      }
      if (opcoes.targetSequence !== undefined) {
        const fluxo = saidas.find((f) => f.targetSequence === opcoes.targetSequence);
        if (!fluxo) {
          return { ok: false, request: req, error: `Não há fluxo de "${estadoAtual.name}" (${estadoAtual.sequence}) para a atividade ${opcoes.targetSequence}.` };
        }
        proximoEstado = modelo.byId.get(fluxo.targetId);
      } else if (saidas.length === 1) {
        proximoEstado = modelo.byId.get(saidas[0]!.targetId);
      } else {
        const padrao = saidas.find((f) => f.defaultLink);
        if (padrao) {
          proximoEstado = modelo.byId.get(padrao.targetId);
        } else {
          const choices = this.#opcoesDeSaida(modelo, estadoAtual);
          req.pendingChoices = choices;
          return { ok: false, request: req, needsChoice: true, choices, error: `A atividade "${estadoAtual.name}" possui ${saidas.length} saídas; escolha o destino.` };
        }
      }
    }

    if (!proximoEstado) {
      return { ok: false, request: req, error: 'Destino do fluxo não encontrado no diagrama.' };
    }

    // 1. Validação do formulário (`validateForm.js`)
    if (!opcoes.skipValidate) {
      const v = this.validateForm(req.id, incomingFields, { user, nextState: proximoEstado.sequence });
      if (!v.ok) {
        return { ok: false, request: req, validationError: v.message };
      }
    }

    // 2. Persiste os campos submetidos
    const snapshotAntes = { ...req.cardData };
    this.#aplicarCamposSubmetidos(req, incomingFields, opcoes.replaceTableFields);
    const tabelas = this.#tabelasDoFormulario(req.formHtmlPath);

    // 3. Eventos de saída: `afterProcessCreate` (no início) e `beforeTaskSave`
    const eraInicio = estadoAtual.kind === 'start';
    if (eraInicio) {
      this.#executarEventoProcesso(modelo, req, 'afterProcessCreate', [req.id], user, tabelas, {
        WKNextState: proximoEstado.sequence,
        WKUserComment: opcoes.comment ?? '',
      });
    }

    const userList = new JavaArrayList<string>([user]);
    const erroBeforeSave = this.#executarEventoProcesso(
      modelo,
      req,
      'beforeTaskSave',
      [user, proximoEstado.sequence, userList],
      user,
      tabelas,
      { WKNextState: proximoEstado.sequence, WKUserComment: opcoes.comment ?? '' },
      true, // throw em beforeTaskSave pode bloquear a movimentação (como no Fluig)
    );
    if (erroBeforeSave) {
      req.cardData = snapshotAntes;
      return { ok: false, request: req, validationError: erroBeforeSave };
    }

    req.history.push({
      seq: req.history.length + 1,
      em: new Date().toISOString(),
      tipo: 'move',
      deEstado: estadoAtual.sequence,
      deNome: estadoAtual.name,
      paraEstado: proximoEstado.sequence,
      paraNome: proximoEstado.name,
      usuario: user,
      detalhe: opcoes.comment?.trim()
        ? `Movimentada de "${estadoAtual.name}" (${estadoAtual.sequence}) → "${proximoEstado.name}" (${proximoEstado.sequence}): ${opcoes.comment.trim()}`
        : `Movimentada de "${estadoAtual.name}" (${estadoAtual.sequence}) → "${proximoEstado.name}" (${proximoEstado.sequence})`,
    });

    this.#executarEventoProcesso(
      modelo,
      req,
      'afterTaskSave',
      [user, proximoEstado.sequence, userList],
      user,
      tabelas,
      { WKNextState: proximoEstado.sequence },
    );

    // 4. Avança automaticamente por gateways, service tasks, scripts e links
    return this.#avancarAteParada(modelo, req, proximoEstado, user, tabelas);
  }

  /** Dispara um evento intermediário (temporizador, condicional ou sinal) onde a solicitação está pausada. */
  triggerEvent(requestId: number, opcoes: { user?: string; targetSequence?: number } = {}): SimMoveResult {
    const req = this.#exigirRequest(requestId);
    if (req.status !== 'open') return { ok: false, request: req, error: `Solicitação #${req.id} não está aberta.` };
    const modelo = this.carregarProcesso(req.processKey);
    const atual = modelo.bySequence.get(req.currentState);
    if (!atual) return { ok: false, request: req, error: 'Estado atual não encontrado.' };
    if (!['timer', 'conditional', 'signal'].includes(atual.kind)) {
      return { ok: false, request: req, error: `A atividade atual "${atual.name}" não é um evento intermediário.` };
    }
    const fluxo = opcoes.targetSequence !== undefined
      ? atual.outgoing.find((f) => f.targetSequence === opcoes.targetSequence)
      : atual.outgoing[0];
    const proximo = fluxo ? modelo.byId.get(fluxo.targetId) : undefined;
    if (!proximo) return { ok: false, request: req, error: `Evento "${atual.name}" não tem fluxo de saída.` };

    const user = opcoes.user || req.assumedBy || req.requester;
    req.waitingTrigger = false;
    req.history.push({
      seq: req.history.length + 1,
      em: new Date().toISOString(),
      tipo: 'timer',
      deEstado: atual.sequence,
      deNome: atual.name,
      paraEstado: proximo.sequence,
      paraNome: proximo.name,
      usuario: user,
      detalhe: `Evento "${atual.name}" (${atual.kind}) disparado manualmente → "${proximo.name}" (${proximo.sequence})`,
    });
    const tabelas = this.#tabelasDoFormulario(req.formHtmlPath);
    return this.#avancarAteParada(modelo, req, proximo, user, tabelas);
  }

  /** Pula diretamente para qualquer atividade do diagrama (recurso de desenvolvimento rápido). */
  jumpToState(
    requestId: number,
    targetSequence: number,
    opcoes: { user?: string; fields?: Record<string, string>; runBeforeStateEntry?: boolean } = {},
  ): SimRequest {
    const req = this.#exigirRequest(requestId);
    const modelo = this.carregarProcesso(req.processKey);
    const alvo = modelo.bySequence.get(targetSequence);
    if (!alvo) throw new Error(`Atividade ${targetSequence} não encontrada no processo ${modelo.key}.`);
    const user = opcoes.user || req.assumedBy || req.requester;
    if (opcoes.fields) {
      for (const [k, v] of Object.entries(opcoes.fields)) req.cardData[k] = String(v);
    }
    const deEstado = req.currentState;
    const deNome = req.currentStateName;
    const tabelas = this.#tabelasDoFormulario(req.formHtmlPath);

    if (opcoes.runBeforeStateEntry !== false) {
      this.#executarEventoProcesso(modelo, req, 'beforeStateEntry', [alvo.sequence], user, tabelas, {
        WKNumState: deEstado,
        WKNextState: alvo.sequence,
      });
    }

    req.status = alvo.kind === 'end' ? (alvo.bpmnType === '63' ? 'error' : 'completed') : 'open';
    req.currentState = alvo.sequence;
    req.currentStateId = alvo.id;
    req.currentStateName = alvo.name;
    req.currentStateKind = alvo.kind;
    req.waitingTrigger = ['timer', 'conditional', 'signal'].includes(alvo.kind);
    req.pendingChoices = this.#opcoesDeSaida(modelo, alvo);
    if (!req.visitedStates.includes(alvo.sequence)) req.visitedStates.push(alvo.sequence);
    req.assignees = this.#resolverAtribuicao(modelo, req, alvo, user, tabelas);
    req.assumedBy = req.assignees.length === 1 && !req.assignees[0]!.startsWith('Pool:') ? req.assignees[0] : undefined;
    req.updatedAt = new Date().toISOString();
    req.history.push({
      seq: req.history.length + 1,
      em: req.updatedAt,
      tipo: 'jump',
      deEstado,
      deNome,
      paraEstado: alvo.sequence,
      paraNome: alvo.name,
      usuario: user,
      detalhe: `Pulo direto de desenvolvimento: "${deNome}" (${deEstado}) → "${alvo.name}" (${alvo.sequence})`,
      responsavel: req.assignees,
    });
    return req;
  }

  assumeTask(requestId: number, user: string): SimRequest {
    const req = this.#exigirRequest(requestId);
    req.assumedBy = user;
    req.updatedAt = new Date().toISOString();
    req.history.push({
      seq: req.history.length + 1,
      em: req.updatedAt,
      tipo: 'assume',
      paraEstado: req.currentState,
      paraNome: req.currentStateName,
      usuario: user,
      detalhe: `Tarefa "${req.currentStateName}" (${req.currentState}) assumida por ${user}`,
    });
    return req;
  }

  cancelRequest(requestId: number, user: string, comment = 'Cancelada no simulador'): SimRequest {
    const req = this.#exigirRequest(requestId);
    if (req.processKey !== '__form__') {
      try {
        const modelo = this.carregarProcesso(req.processKey);
        const tabelas = this.#tabelasDoFormulario(req.formHtmlPath);
        this.#executarEventoProcesso(modelo, req, 'beforeCancelProcess', [user, req.id], user, tabelas);
        this.#executarEventoProcesso(modelo, req, 'afterCancelProcess', [user, req.id], user, tabelas);
      } catch { /* processo pode ter sido removido */ }
    }
    req.status = 'cancelled';
    req.waitingTrigger = false;
    req.pendingChoices = [];
    req.updatedAt = new Date().toISOString();
    req.history.push({
      seq: req.history.length + 1,
      em: req.updatedAt,
      tipo: 'cancel',
      deEstado: req.currentState,
      deNome: req.currentStateName,
      usuario: user,
      detalhe: comment,
    });
    return req;
  }

  addAttachment(requestId: number, info: { fileName: string; description?: string; size?: number; user?: string }): SimAttachment {
    const req = this.#exigirRequest(requestId);
    const att: SimAttachment = {
      documentId: this.#nextDocId++,
      description: info.description?.trim() || info.fileName,
      fileName: info.fileName,
      size: info.size ?? 0,
      uploadedBy: info.user || req.assumedBy || req.requester,
      uploadedAt: new Date().toISOString(),
    };
    req.attachments.push(att);
    req.updatedAt = att.uploadedAt;
    return att;
  }

  removeAttachment(requestId: number, documentId: number): boolean {
    const req = this.#exigirRequest(requestId);
    const idx = req.attachments.findIndex((a) => a.documentId === documentId);
    if (idx === -1) return false;
    req.attachments.splice(idx, 1);
    req.updatedAt = new Date().toISOString();
    return true;
  }

  /** Executa um dataset diretamente pelo painel do simulador ou CLI. */
  async runDataset(
    nome: string,
    opcoes: {
      fields?: string[];
      constraints?: SimDatasetConstraint[];
      sortFields?: string[];
      user?: string;
    } = {},
  ): Promise<SimDatasetExecution> {
    return this.datasets.executarAsync(
      nome,
      opcoes.fields ?? null,
      opcoes.constraints ?? null,
      opcoes.sortFields ?? null,
      { WKUser: opcoes.user ?? 'admin', WKCompany: 1 },
    );
  }

  // ---------------------------------------------------------------------------
  // Internals do motor de workflow

  #exigirRequest(id: number): SimRequest {
    const req = this.#requests.get(id);
    if (!req) throw new Error(`Solicitação simulada #${id} não encontrada.`);
    return req;
  }

  #aplicarCamposSubmetidos(req: SimRequest, incoming: Record<string, string>, replaceTableFields?: boolean): void {
    if (replaceTableFields) {
      // Remove linhas pai-filho antigas que foram removidas no DOM antes de aplicar as atuais
      for (const k of Object.keys(req.cardData)) {
        if (/___\d+$/.test(k) && !(k in incoming)) delete req.cardData[k];
      }
    }
    for (const [k, v] of Object.entries(incoming)) {
      req.cardData[k] = v === undefined || v === null ? '' : String(v);
    }
  }

  #opcoesDeSaida(modelo: SimProcessModel | undefined, estado: SimState | undefined) {
    if (!modelo || !estado) return [];
    return estado.outgoing.map((f) => {
      const tgt = modelo.byId.get(f.targetId);
      return {
        sequence: f.targetSequence,
        id: f.targetId,
        name: tgt?.name ?? f.targetId,
        flowName: f.name,
      };
    });
  }

  #avancarAteParada(
    modelo: SimProcessModel,
    req: SimRequest,
    estadoInicial: SimState,
    user: string,
    tabelas: Map<string, string[]>,
  ): SimMoveResult {
    let atual: SimState = estadoInicial;
    let hops = 0;

    while (hops < MAX_AUTO_HOPS) {
      hops++;
      if (!req.visitedStates.includes(atual.sequence)) req.visitedStates.push(atual.sequence);

      // 1. Link intermediário: atravessa direto
      if (atual.kind === 'link') {
        const prox = atual.outgoing[0] ? modelo.byId.get(atual.outgoing[0].targetId) : undefined;
        if (!prox) break;
        atual = prox;
        continue;
      }

      // 2. Gateway
      if (atual.kind === 'gateway') {
        const escolha = this.#avaliarGateway(modelo, req, atual, user, tabelas);
        if (!escolha) {
          // Estaciona no gateway para escolha manual se não há condição configurada ou nenhuma bateu
          req.currentState = atual.sequence;
          req.currentStateId = atual.id;
          req.currentStateName = atual.name;
          req.currentStateKind = atual.kind;
          req.waitingTrigger = false;
          req.pendingChoices = this.#opcoesDeSaida(modelo, atual);
          req.updatedAt = new Date().toISOString();
          return {
            ok: false,
            request: req,
            needsChoice: true,
            choices: req.pendingChoices,
            error: `Nenhuma condição do gateway "${atual.name}" (${atual.sequence}) correspondeu aos dados atuais do card. Escolha o destino ou ajuste os campos.`,
          };
        }
        req.history.push({
          seq: req.history.length + 1,
          em: new Date().toISOString(),
          tipo: 'gateway',
          deEstado: atual.sequence,
          deNome: atual.name,
          paraEstado: escolha.target.sequence,
          paraNome: escolha.target.name,
          usuario: 'sistema',
          detalhe: `Gateway "${atual.name}" → "${escolha.target.name}" (${escolha.target.sequence}): ${escolha.motivo}`,
        });
        atual = escolha.target;
        continue;
      }

      // 3. Service Task (`82`) ou Script Task (`87`)
      if (atual.kind === 'service' || atual.kind === 'script') {
        req.currentState = atual.sequence;
        req.currentStateId = atual.id;
        req.currentStateName = atual.name;
        req.currentStateKind = atual.kind;

        const snapshot = { ...req.cardData };
        const resultado = this.#executarServiceTask(modelo, req, atual, user, tabelas);

        if (resultado.ok) {
          req.history.push({
            seq: req.history.length + 1,
            em: new Date().toISOString(),
            tipo: 'service-ok',
            deEstado: atual.sequence,
            deNome: atual.name,
            usuario: 'sistema',
            detalhe: resultado.detalhe,
          });
          const proxFluxo = atual.outgoing[0];
          const prox = proxFluxo ? modelo.byId.get(proxFluxo.targetId) : undefined;
          if (!prox) {
            req.updatedAt = new Date().toISOString();
            return { ok: true, request: req };
          }
          atual = prox;
          continue;
        }

        // Service task falhou: faz rollback do card (como no Fluig real!)
        req.cardData = snapshot;
        if (!req.errorStates.includes(atual.sequence)) req.errorStates.push(atual.sequence);
        req.history.push({
          seq: req.history.length + 1,
          em: new Date().toISOString(),
          tipo: 'service-error',
          deEstado: atual.sequence,
          deNome: atual.name,
          usuario: 'sistema',
          detalhe: `Erro em "${atual.name}" (${atual.id}): ${resultado.erro}`,
        });

        // Verifica se há evento intermediário de erro anexado (`type="43"`) levando à tarefa de tratamento
        const tarefaErro = this.#encontrarTarefaDeErro(modelo, atual);
        if (tarefaErro) {
          req.history.push({
            seq: req.history.length + 1,
            em: new Date().toISOString(),
            tipo: 'move',
            deEstado: atual.sequence,
            deNome: atual.name,
            paraEstado: tarefaErro.sequence,
            paraNome: tarefaErro.name,
            usuario: 'sistema',
            detalhe: `Desvio automático pelo evento de erro → "${tarefaErro.name}" (${tarefaErro.sequence})`,
          });
          atual = tarefaErro;
          continue;
        }

        req.updatedAt = new Date().toISOString();
        return { ok: false, request: req, error: `Falha na service task "${atual.name}" (${atual.id}): ${resultado.erro}` };
      }

      // 4. Evento intermediário de espera (Temporizador / Condicional / Sinal)
      if (atual.kind === 'timer' || atual.kind === 'conditional' || atual.kind === 'signal') {
        req.currentState = atual.sequence;
        req.currentStateId = atual.id;
        req.currentStateName = atual.name;
        req.currentStateKind = atual.kind;
        req.waitingTrigger = true;
        req.pendingChoices = this.#opcoesDeSaida(modelo, atual);
        req.assignees = ['sistema'];
        req.assumedBy = undefined;
        req.updatedAt = new Date().toISOString();
        req.history.push({
          seq: req.history.length + 1,
          em: req.updatedAt,
          tipo: 'timer',
          paraEstado: atual.sequence,
          paraNome: atual.name,
          usuario: 'sistema',
          detalhe: `Aguardando evento "${atual.name}" (${atual.kind}). Use "Disparar evento" para continuar.`,
        });
        return { ok: true, request: req };
      }

      // 5. Evento final (Fim)
      if (atual.kind === 'end') {
        this.#executarEventoProcesso(modelo, req, 'beforeStateEntry', [atual.sequence], user, tabelas, {
          WKNumState: req.currentState,
          WKNextState: atual.sequence,
        });
        req.currentState = atual.sequence;
        req.currentStateId = atual.id;
        req.currentStateName = atual.name;
        req.currentStateKind = atual.kind;
        req.waitingTrigger = false;
        req.pendingChoices = [];
        req.assignees = [];
        req.assumedBy = undefined;
        req.status = atual.bpmnType === '63' ? 'error' : 'completed';
        req.updatedAt = new Date().toISOString();
        this.#executarEventoProcesso(modelo, req, 'afterProcessFinish', [req.id], user, tabelas);
        req.history.push({
          seq: req.history.length + 1,
          em: req.updatedAt,
          tipo: 'finish',
          paraEstado: atual.sequence,
          paraNome: atual.name,
          usuario: user,
          detalhe: atual.bpmnType === '63'
            ? `Solicitação #${req.id} encerrada com erro em "${atual.name}" (${atual.sequence})`
            : `Solicitação #${req.id} finalizada em "${atual.name}" (${atual.sequence})`,
        });
        return { ok: true, request: req };
      }

      // 6. Tarefa Humana (`80`/`81`) ou Subprocesso (estaciona aqui!)
      const estadoAnterior = req.currentState;
      this.#executarEventoProcesso(modelo, req, 'beforeStateEntry', [atual.sequence], user, tabelas, {
        WKNumState: estadoAnterior,
        WKNextState: atual.sequence,
      });

      req.currentState = atual.sequence;
      req.currentStateId = atual.id;
      req.currentStateName = atual.name;
      req.currentStateKind = atual.kind;
      req.waitingTrigger = false;
      req.pendingChoices = this.#opcoesDeSaida(modelo, atual);
      req.assignees = this.#resolverAtribuicao(modelo, req, atual, user, tabelas);
      req.assumedBy = req.assignees.length === 1 && !req.assignees[0]!.startsWith('Pool:') ? req.assignees[0] : undefined;
      req.updatedAt = new Date().toISOString();
      this.#executarEventoProcesso(modelo, req, 'afterStateEntry', [atual.sequence], user, tabelas, {
        WKNumState: atual.sequence,
      });
      return { ok: true, request: req };
    }

    req.updatedAt = new Date().toISOString();
    return {
      ok: false,
      request: req,
      error: `Limite de ${MAX_AUTO_HOPS} passos automáticos consecutivos atingido (possível loop infinito no diagrama).`,
    };
  }

  #avaliarGateway(
    modelo: SimProcessModel,
    req: SimRequest,
    gw: SimState,
    user: string,
    tabelas: Map<string, string[]>,
  ): { target: SimState; motivo: string } | undefined {
    // Gateway paralelo/join ou com apenas 1 saída: segue direto
    if (gw.outgoing.length === 1) {
      const target = modelo.byId.get(gw.outgoing[0]!.targetId);
      if (target) return { target, motivo: 'saída única' };
    }

    for (const cond of gw.conditions) {
      const target = modelo.byId.get(cond.targetId);
      if (!target) continue;

      if (cond.conditionType === 1) {
        if (cond.rules.length === 0) continue;
        const avaliacoes = cond.rules.map((r) => avaliarRegraGateway(r, req.cardData));
        const todasOk = avaliacoes.every((a) => a.ok);
        this.#pushSessionLog(
          {
            em: new Date().toISOString(),
            nivel: 'info',
            origem: `gateway:${gw.id}`,
            mensagem: `ordem ${cond.order} → ${target.name} (${target.sequence}): ${avaliacoes.map((a) => a.detalhe).join(' E ')}`,
          },
          req,
        );
        if (todasOk) {
          return { target, motivo: avaliacoes.map((a) => a.detalhe).join(' E ') };
        }
      } else if (cond.expression) {
        try {
          const ok = avaliarExpressaoSandbox(
            cond.expression,
            this.#sandboxPara(req, `gateway:${gw.id}#${cond.order}`, user, tabelas),
          );
          this.#pushSessionLog(
            {
              em: new Date().toISOString(),
              nivel: 'info',
              origem: `gateway:${gw.id}`,
              mensagem: `expressão "${cond.expression}" → ${ok ? 'VERDADEIRO' : 'FALSO'} (${target.name})`,
            },
            req,
          );
          if (ok) return { target, motivo: `expressão: ${cond.expression}` };
        } catch (erro) {
          const msg = erro instanceof Error ? erro.message : String(erro);
          this.#pushSessionLog({ em: new Date().toISOString(), nivel: 'error', origem: `gateway:${gw.id}`, mensagem: `erro na expressão "${cond.expression}": ${msg}` }, req);
        }
      }
    }

    // Fallback: fluxo marcado como defaultLink
    const def: SimFlow | undefined = gw.outgoing.find((f) => f.defaultLink);
    if (def) {
      const target = modelo.byId.get(def.targetId);
      if (target) return { target, motivo: 'fluxo padrão (defaultLink)' };
    }
    return undefined;
  }

  #executarServiceTask(
    modelo: SimProcessModel,
    req: SimRequest,
    task: SimState,
    user: string,
    tabelas: Map<string, string[]>,
  ): { ok: true; detalhe: string } | { ok: false; erro: string } {
    const scriptName = task.scriptFileName
      ? task.scriptFileName.replace(/\.js$/i, '').replace(new RegExp(`^${modelo.key}\\.`), '').replace(new RegExp(`^${modelo.processId}\\.`), '')
      : task.id;
    const script = this.#lerScriptProcesso(modelo, scriptName) ?? this.#lerScriptProcesso(modelo, task.id);
    if (!script) {
      this.#pushSessionLog(
        {
          em: new Date().toISOString(),
          nivel: 'warn',
          origem: `service:${task.id}`,
          mensagem: `Nenhum script encontrado em workflow/scripts/${modelo.key}.${task.id}.js — tarefa avançada sem efeito.`,
        },
        req,
      );
      return { ok: true, detalhe: `Tarefa "${task.name}" (${task.id}) sem script local — avançada automaticamente.` };
    }

    try {
      const { encontrada } = executarFuncaoSandbox(
        script.codigo,
        task.id,
        [1, ''],
        this.#sandboxPara(req, script.arquivo, user, tabelas),
      );
      if (!encontrada && scriptName !== task.id) {
        executarFuncaoSandbox(
          script.codigo,
          scriptName,
          [1, ''],
          this.#sandboxPara(req, script.arquivo, user, tabelas),
        );
      }
      return { ok: true, detalhe: `Script ${script.arquivo} executado com sucesso.` };
    } catch (erro) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      this.#pushSessionLog({ em: new Date().toISOString(), nivel: 'error', origem: script.arquivo, mensagem: msg }, req);
      return { ok: false, erro: msg };
    }
  }

  #encontrarTarefaDeErro(modelo: SimProcessModel, task: SimState): SimState | undefined {
    for (const errId of task.attachedErrorEventIds) {
      const errEvent = modelo.byId.get(errId);
      const fluxo = errEvent?.outgoing[0];
      if (fluxo) {
        const destino = modelo.byId.get(fluxo.targetId);
        if (destino) return destino;
      }
    }
    return undefined;
  }

  #executarEventoProcesso(
    modelo: SimProcessModel,
    req: SimRequest,
    eventId: string,
    args: unknown[],
    user: string,
    tabelas: Map<string, string[]>,
    wkExtra: Record<string, string | number | boolean | undefined> = {},
    retornarErro = false,
  ): string | undefined {
    const script = this.#lerScriptProcesso(modelo, eventId);
    if (!script) return undefined;
    try {
      executarFuncaoSandbox(script.codigo, eventId, args, this.#sandboxPara(req, script.arquivo, user, tabelas, wkExtra));
      return undefined;
    } catch (erro) {
      const msg = erro instanceof Error ? erro.message : String(erro);
      this.#pushSessionLog({ em: new Date().toISOString(), nivel: 'error', origem: script.arquivo, mensagem: msg }, req);
      req.history.push({
        seq: req.history.length + 1,
        em: new Date().toISOString(),
        tipo: 'script-error',
        paraEstado: req.currentState,
        paraNome: req.currentStateName,
        usuario: user,
        detalhe: `Erro em ${eventId}: ${msg}`,
      });
      return retornarErro ? msg : undefined;
    }
  }

  #resolverAtribuicao(
    modelo: SimProcessModel,
    req: SimRequest,
    estado: SimState,
    user: string,
    tabelas: Map<string, string[]>,
  ): string[] {
    const a = estado.assignment;
    switch (a.kind) {
      case 'user':
        return a.colleagueId ? [a.colleagueId] : [user];
      case 'pool-group':
        return a.groupId ? [`Pool:Group:${a.groupId}`] : [user];
      case 'group': {
        if (!a.groupId) return [user];
        const membros = this.#users.filter((u) => u.active && u.groups.includes(a.groupId!)).map((u) => u.colleagueId);
        return membros.length > 0 ? membros : [`Pool:Group:${a.groupId}`];
      }
      case 'pool-role':
        return a.roleId ? [`Pool:Role:${a.roleId}`] : [user];
      case 'role': {
        if (!a.roleId) return [user];
        const membros = this.#users.filter((u) => u.active && u.roles.includes(a.roleId!)).map((u) => u.colleagueId);
        return membros.length > 0 ? membros : [`Pool:Role:${a.roleId}`];
      }
      case 'form-field': {
        const val = a.formField ? String(req.cardData[a.formField] ?? '').trim() : '';
        return val ? val.split(/[;,]+/).map((s) => s.trim()).filter(Boolean) : [user];
      }
      case 'executor': {
        const alvoSeq = a.idNode ? modelo.byId.get(a.idNode)?.sequence : undefined;
        const executores = req.history
          .filter((h) => h.tipo === 'move' && (alvoSeq === undefined || h.deEstado === alvoSeq))
          .map((h) => h.usuario)
          .filter((u) => u && u !== 'sistema');
        if (executores.length === 0) return [req.requester];
        if (a.returns === '0') return [executores[0]!];
        if (a.returns === '2') return [...new Set(executores)];
        return [executores[executores.length - 1]!];
      }
      case 'custom': {
        const mechPath = join(this.projectRoot, 'mechanisms', `${a.mechanism}.js`);
        if (!existsSync(mechPath)) {
          this.#pushSessionLog(
            { em: new Date().toISOString(), nivel: 'warn', origem: `mechanism:${a.mechanism}`, mensagem: `Arquivo mechanisms/${a.mechanism}.js não encontrado; atribuindo ao usuário atual (${user}).` },
            req,
          );
          return [user];
        }
        try {
          const codigo = readFileSync(mechPath, 'utf8');
          const { retorno } = executarFuncaoSandbox(
            codigo,
            'resolve',
            [req.id, user],
            this.#sandboxPara(req, `mechanisms/${a.mechanism}.js`, user, tabelas),
          );
          const lista: string[] = [];
          if (retorno instanceof JavaArrayList) {
            for (const x of retorno.toArray()) if (x != null && String(x).trim()) lista.push(String(x).trim());
          } else if (Array.isArray(retorno)) {
            for (const x of retorno) if (x != null && String(x).trim()) lista.push(String(x).trim());
          }
          if (lista.length > 0) {
            req.history.push({
              seq: req.history.length + 1,
              em: new Date().toISOString(),
              tipo: 'mechanism',
              paraEstado: estado.sequence,
              paraNome: estado.name,
              usuario: 'sistema',
              detalhe: `Mecanismo ${a.mechanism} resolveu: ${lista.join(', ')}`,
              responsavel: lista,
            });
            return lista;
          }
          return [user];
        } catch (erro) {
          const msg = erro instanceof Error ? erro.message : String(erro);
          this.#pushSessionLog({ em: new Date().toISOString(), nivel: 'error', origem: `mechanisms/${a.mechanism}.js`, mensagem: msg }, req);
          return [user];
        }
      }
      default:
        return [user];
    }
  }

  #buildWorkflowProcessRows(): Record<string, unknown>[] {
    return [...this.#requests.values()].map((r) => ({
      'workflowProcessPK.companyId': 1,
      'workflowProcessPK.processInstanceId': r.id,
      processId: r.processId,
      cardDocumentId: r.cardDocumentId,
      requesterId: r.requester,
      status: r.status === 'open' ? 0 : r.status === 'cancelled' ? 1 : 2,
      active: r.status === 'open',
    }));
  }

  #buildProcessTaskRows(): Record<string, unknown>[] {
    const rows: Record<string, unknown>[] = [];
    for (const r of this.#requests.values()) {
      for (const h of r.history) {
        if (h.paraEstado === undefined) continue;
        rows.push({
          'processTaskPK.companyId': 1,
          'processTaskPK.processInstanceId': r.id,
          'processTaskPK.movementSequence': h.seq,
          choosedSequence: h.paraEstado,
          choosedColleagueId: h.usuario,
          status: h.paraEstado === r.currentState && r.status === 'open' ? 0 : 2,
          active: h.paraEstado === r.currentState && r.status === 'open',
        });
      }
    }
    return rows;
  }

  #buildFormCardsForDataset(datasetName: string) {
    const forms = descobrirFormularios(this.projectRoot);
    const matching = forms.find(
      (f) => f.datasetName.toLowerCase() === datasetName.toLowerCase() || f.name.toLowerCase() === datasetName.toLowerCase(),
    );
    if (!matching) return undefined;
    const reqs = [...this.#requests.values()].filter((r) => r.formFolder === matching.folder);
    const tabelas = this.#tabelasDoFormulario(matching.htmlPath);
    return reqs.map((r) => ({
      documentId: r.cardDocumentId,
      version: 1000,
      cardData: r.cardData,
      tabelas,
    }));
  }
}
