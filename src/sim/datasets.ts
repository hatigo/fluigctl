import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';

import {
  executarFuncaoSandbox,
  extrairResultadoDataset,
  type SimDatasetConstraint,
  type SimDatasetResult,
  type SimEmailEntry,
  type SimLogEntry,
} from './rhino-shims.js';

export interface SimUser {
  colleagueId: string;
  login: string;
  name: string;
  mail: string;
  groups: string[];
  roles: string[];
  active: boolean;
}

export const USUARIOS_PADRAO: SimUser[] = [
  { colleagueId: 'solicitante', login: 'solicitante', name: 'Solicitante Teste', mail: 'solicitante@local.sim', groups: ['solicitantes'], roles: [], active: true },
  { colleagueId: 'gestor', login: 'gestor', name: 'Gestor Teste', mail: 'gestor@local.sim', groups: ['gestores'], roles: ['gestor'], active: true },
  { colleagueId: 'aprovador1', login: 'aprovador1', name: 'Aprovador Nível 1', mail: 'aprovador1@local.sim', groups: ['aprovadores'], roles: ['aprovador'], active: true },
  { colleagueId: 'aprovador2', login: 'aprovador2', name: 'Aprovador Nível 2', mail: 'aprovador2@local.sim', groups: ['aprovadores'], roles: ['aprovador'], active: true },
  { colleagueId: 'suporte', login: 'suporte', name: 'Suporte Processos', mail: 'suporte@local.sim', groups: ['suporte_processos'], roles: ['suporte'], active: true },
  { colleagueId: 'admin', login: 'admin', name: 'Administrador', mail: 'admin@local.sim', groups: ['suporte_processos', 'administradores'], roles: ['admin'], active: true },
  { colleagueId: 'integracao.fluig', login: 'integracao.fluig', name: 'Integração Fluig', mail: 'integracao@local.sim', groups: ['suporte_processos'], roles: [], active: true },
];

export type DatasetSourceKind = 'mock' | 'fixture' | 'internal' | 'local-js' | 'remote' | 'missing';

export interface SimDatasetExecution {
  nome: string;
  fonte: DatasetSourceKind;
  arquivo?: string;
  columns: string[];
  values: Record<string, unknown>[];
  erro?: string;
  ms: number;
}

export interface LocalDatasetInfo {
  nome: string;
  path: string;
  hasMock: boolean;
  hasFixture: boolean;
}

export interface InternalDatasetProviders {
  getUsers: () => SimUser[];
  getWorkflowProcesses: () => Record<string, unknown>[];
  getProcessTasks: () => Record<string, unknown>[];
  getFormCards: (datasetName: string) => Array<{ documentId: number; version: number; cardData: Record<string, string>; tabelas?: Map<string, string[]> }> | undefined;
}

export type RemoteDatasetBackend = (consulta: {
  nome: string;
  campos?: string[];
  restricoes?: Array<{ campo: string; inicial: string; final: string; tipo: 1 | 2 | 3; like?: boolean }>;
  ordem?: string[];
}) => Promise<SimDatasetResult | undefined>;

/** Coleta todos os arquivos `datasets/**\/*.js` do projeto. */
export function descobrirDatasetsLocais(projectRoot: string): Map<string, string> {
  const dir = join(projectRoot, 'datasets');
  const encontrados = new Map<string, string>();
  if (!existsSync(dir)) return encontrados;
  const visitar = (atual: string, prof: number) => {
    if (prof > 6) return;
    let entradas;
    try { entradas = readdirSync(atual, { withFileTypes: true }); } catch { return; }
    for (const e of entradas) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = join(atual, e.name);
      if (e.isDirectory()) {
        visitar(full, prof + 1);
      } else if (e.isFile() && e.name.endsWith('.js')) {
        const nome = basename(e.name, '.js');
        const rel = relative(projectRoot, full).split(sep).join('/');
        if (!encontrados.has(nome)) encontrados.set(nome, rel);
      }
    }
  };
  visitar(dir, 0);
  return encontrados;
}

/** Aplica `constraints`, `fields` e `sortFields` no formato Fluig sobre uma lista de linhas. */
export function filtrarLinhasDataset(
  linhas: Record<string, unknown>[],
  colunasBase: string[],
  fields: string[] | null,
  constraints: SimDatasetConstraint[] | null,
  sortFields: string[] | null,
): SimDatasetResult {
  const cols = colunasBase.length > 0
    ? [...colunasBase]
    : linhas.length > 0
      ? [...new Set(linhas.flatMap((r) => Object.keys(r)))]
      : [];

  const lookupCol = (row: Record<string, unknown>, fieldName: string): unknown => {
    if (fieldName in row) return row[fieldName];
    const low = fieldName.toLowerCase();
    for (const k of Object.keys(row)) {
      if (k.toLowerCase() === low) return row[k];
    }
    return undefined;
  };

  const matchOne = (row: Record<string, unknown>, c: SimDatasetConstraint): boolean => {
    if (c.fieldName === 'sqlLimit') return true;
    const raw = lookupCol(row, c.fieldName);
    if (raw === undefined) {
      // Parâmetro de consulta (ex: PAR_CODCOLIGADA) não existe como coluna em fixture simples: não zera se não existir coluna.
      if (c.fieldName.toUpperCase().startsWith('PAR_')) return true;
      return false;
    }
    const val = raw === null ? '' : String(raw);
    const ini = c.initialValue ?? '';
    const fin = c.finalValue ?? ini;
    if (c.likeSearch) {
      const escaped = ini.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
      return new RegExp(`^${escaped}$`, 'i').test(val);
    }
    if (fin !== '' && fin !== ini) {
      const nVal = Number(val), nIni = Number(ini), nFin = Number(fin);
      if (!Number.isNaN(nVal) && !Number.isNaN(nIni) && !Number.isNaN(nFin)) {
        return nVal >= nIni && nVal <= nFin;
      }
      return val >= ini && val <= fin;
    }
    return val.toLowerCase() === ini.toLowerCase();
  };

  let filtradas = linhas;
  const active = (constraints ?? []).filter((c) => c && c.fieldName && c.fieldName !== 'sqlLimit');
  if (active.length > 0) {
    const musts = active.filter((c) => c.constraintType === 1);
    const shoulds = active.filter((c) => c.constraintType === 2);
    const mustNots = active.filter((c) => c.constraintType === 3);
    filtradas = linhas.filter((row) => {
      if (musts.length > 0 && !musts.every((c) => matchOne(row, c))) return false;
      if (shoulds.length > 0 && !shoulds.some((c) => matchOne(row, c))) return false;
      if (mustNots.length > 0 && mustNots.some((c) => matchOne(row, c))) return false;
      return true;
    });
  }

  const limitConstraint = (constraints ?? []).find((c) => c.fieldName === 'sqlLimit');
  if (limitConstraint) {
    const n = Number(limitConstraint.initialValue);
    if (Number.isFinite(n) && n > 0) filtradas = filtradas.slice(0, n);
  }

  if (sortFields && sortFields.length > 0) {
    filtradas = [...filtradas].sort((a, b) => {
      for (const sf of sortFields) {
        const desc = sf.startsWith('-');
        const col = desc ? sf.slice(1) : sf;
        const va = String(lookupCol(a, col) ?? '');
        const vb = String(lookupCol(b, col) ?? '');
        const cmp = va.localeCompare(vb, 'pt-BR', { numeric: true });
        if (cmp !== 0) return desc ? -cmp : cmp;
      }
      return 0;
    });
  }

  const outCols = fields && fields.length > 0 ? fields : cols;
  const outValues = fields && fields.length > 0
    ? filtradas.map((row) => {
      const rec: Record<string, unknown> = {};
      for (const f of fields) rec[f] = lookupCol(row, f) ?? '';
      return rec;
    })
    : filtradas.map((row) => ({ ...row }));

  return { columns: outCols, values: outValues };
}

/** Normaliza um mock JSON (`[{...}]` ou `{ columns, values }`) para `SimDatasetResult`. */
export function normalizarMockDataset(bruto: unknown): SimDatasetResult {
  if (Array.isArray(bruto)) {
    const rows = bruto.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x)));
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    return { columns: cols, values: rows };
  }
  if (bruto && typeof bruto === 'object') {
    const o = bruto as Record<string, unknown>;
    if (Array.isArray(o['values'])) {
      const rows = (o['values'] as unknown[]).filter(
        (x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x)),
      );
      const cols = Array.isArray(o['columns'])
        ? (o['columns'] as unknown[]).map(String)
        : [...new Set(rows.flatMap((r) => Object.keys(r)))];
      return { columns: cols, values: rows };
    }
  }
  throw new Error('Mock de dataset deve ser um array de objetos ou { columns, values }.');
}

export class SimDatasetStore {
  readonly #mocks = new Map<string, SimDatasetResult>();
  readonly #projectRoot: string;
  readonly #internal: InternalDatasetProviders;
  readonly #globalVars: Map<string, unknown>;
  readonly #onLog: (entry: SimLogEntry) => void;
  readonly #onEmail: ((email: Omit<SimEmailEntry, 'id' | 'em'>) => void) | undefined;
  readonly #renderEmailTemplate: ((templateId: string, params: Record<string, string>) => string) | undefined;
  #remoteBackend: RemoteDatasetBackend | undefined;
  #useRemote = false;
  #serverUrl: string;
  #recursionDepth = 0;

  constructor(opcoes: {
    projectRoot: string;
    internal: InternalDatasetProviders;
    globalVars: Map<string, unknown>;
    onLog: (entry: SimLogEntry) => void;
    onEmail?: (email: Omit<SimEmailEntry, 'id' | 'em'>) => void;
    renderEmailTemplate?: (templateId: string, params: Record<string, string>) => string;
    remoteBackend?: RemoteDatasetBackend;
    useRemote?: boolean;
    serverUrl?: string;
  }) {
    this.#projectRoot = opcoes.projectRoot;
    this.#internal = opcoes.internal;
    this.#globalVars = opcoes.globalVars;
    this.#onLog = opcoes.onLog;
    this.#onEmail = opcoes.onEmail;
    this.#renderEmailTemplate = opcoes.renderEmailTemplate;
    this.#remoteBackend = opcoes.remoteBackend;
    this.#useRemote = Boolean(opcoes.useRemote);
    this.#serverUrl = opcoes.serverUrl ?? 'http://127.0.0.1';
    this.carregarFixturesDoProjeto();
  }

  setRemoteBackend(backend: RemoteDatasetBackend | undefined, enabled?: boolean): void {
    this.#remoteBackend = backend;
    if (enabled !== undefined) this.#useRemote = enabled;
  }

  setUseRemote(enabled: boolean): void {
    this.#useRemote = enabled;
  }

  get useRemote(): boolean {
    return this.#useRemote && this.#remoteBackend !== undefined;
  }

  get hasRemoteBackend(): boolean {
    return this.#remoteBackend !== undefined;
  }

  setServerUrl(url: string): void {
    this.#serverUrl = url;
  }

  /** Carrega fixtures de `.fluigctl/sim/datasets/<nome>.json` e `.fluigctl/sim/fixtures.json`. */
  carregarFixturesDoProjeto(): void {
    const fixturesFile = join(this.#projectRoot, '.fluigctl', 'sim', 'fixtures.json');
    if (existsSync(fixturesFile)) {
      try {
        const parsed = JSON.parse(readFileSync(fixturesFile, 'utf8')) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [nome, val] of Object.entries(parsed)) {
            if (!this.#mocks.has(nome)) {
              try { this.#mocks.set(nome, normalizarMockDataset(val)); } catch { /* ignora entrada inválida */ }
            }
          }
        }
      } catch { /* ignora JSON malformado */ }
    }
    const dir = join(this.#projectRoot, '.fluigctl', 'sim', 'datasets');
    if (existsSync(dir)) {
      try {
        for (const nomeArq of readdirSync(dir)) {
          if (!nomeArq.endsWith('.json')) continue;
          const nome = basename(nomeArq, '.json');
          if (this.#mocks.has(nome)) continue;
          try {
            const val = JSON.parse(readFileSync(join(dir, nomeArq), 'utf8'));
            this.#mocks.set(nome, normalizarMockDataset(val));
          } catch { /* ignora */ }
        }
      } catch { /* ignora */ }
    }
  }

  /** Carrega um arquivo JSON de mocks (`{ dsNome: [...] }`) explicitamente (ex: `--mock`). */
  carregarArquivoMock(caminho: string): string[] {
    const parsed = JSON.parse(readFileSync(caminho, 'utf8')) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Arquivo de mock inválido (${caminho}): esperado objeto { "dsNome": [...] }.`);
    }
    const nomes: string[] = [];
    for (const [nome, val] of Object.entries(parsed)) {
      this.#mocks.set(nome, normalizarMockDataset(val));
      nomes.push(nome);
    }
    return nomes;
  }

  setMock(nome: string, dados: unknown, salvarNoProjeto = false): SimDatasetResult {
    const normalizado = normalizarMockDataset(dados);
    this.#mocks.set(nome, normalizado);
    if (salvarNoProjeto) {
      const dir = join(this.#projectRoot, '.fluigctl', 'sim', 'datasets');
      mkdirSync(dir, { recursive: true });
      const seguro = nome.replace(/[^A-Za-z0-9_.-]/g, '_');
      writeFileSync(join(dir, `${seguro}.json`), `${JSON.stringify(normalizado.values, null, 2)}\n`, 'utf8');
    }
    return normalizado;
  }

  removeMock(nome: string): boolean {
    return this.#mocks.delete(nome);
  }

  listMocks(): Array<{ nome: string; columns: string[]; rowCount: number; values: Record<string, unknown>[] }> {
    return [...this.#mocks.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'))
      .map(([nome, ds]) => ({ nome, columns: ds.columns, rowCount: ds.values.length, values: ds.values }));
  }

  listLocalDatasets(): LocalDatasetInfo[] {
    const locais = descobrirDatasetsLocais(this.#projectRoot);
    const fixtureDir = join(this.#projectRoot, '.fluigctl', 'sim', 'datasets');
    return [...locais.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'))
      .map(([nome, path]) => ({
        nome,
        path,
        hasMock: this.#mocks.has(nome),
        hasFixture: existsSync(join(fixtureDir, `${nome}.json`)),
      }));
  }

  #resolverInterno(
    nome: string,
    fields: string[] | null,
    constraints: SimDatasetConstraint[] | null,
    sortFields: string[] | null,
  ): SimDatasetResult | undefined {
    const users = this.#internal.getUsers();
    if (nome === 'colleague') {
      const rows = users.map((u) => ({
        'colleaguePK.companyId': 1,
        'colleaguePK.colleagueId': u.colleagueId,
        login: u.login,
        colleagueName: u.name,
        mail: u.mail,
        active: u.active,
        adminUser: u.roles.includes('admin'),
      }));
      return filtrarLinhasDataset(
        rows,
        ['colleaguePK.companyId', 'colleaguePK.colleagueId', 'login', 'colleagueName', 'mail', 'active', 'adminUser'],
        fields,
        constraints,
        sortFields,
      );
    }
    if (nome === 'colleagueGroup') {
      const rows: Record<string, unknown>[] = [];
      for (const u of users) {
        for (const g of u.groups) {
          rows.push({
            'colleagueGroupPK.companyId': 1,
            'colleagueGroupPK.colleagueId': u.colleagueId,
            'colleagueGroupPK.groupId': g,
          });
        }
      }
      return filtrarLinhasDataset(
        rows,
        ['colleagueGroupPK.companyId', 'colleagueGroupPK.colleagueId', 'colleagueGroupPK.groupId'],
        fields,
        constraints,
        sortFields,
      );
    }
    if (nome === 'group') {
      const grupos = [...new Set(users.flatMap((u) => u.groups))].sort();
      const rows = grupos.map((g) => ({
        'groupPK.companyId': 1,
        'groupPK.groupId': g,
        groupDescription: g,
      }));
      return filtrarLinhasDataset(rows, ['groupPK.companyId', 'groupPK.groupId', 'groupDescription'], fields, constraints, sortFields);
    }
    if (nome === 'workflowProcess') {
      const rows = this.#internal.getWorkflowProcesses();
      return filtrarLinhasDataset(
        rows,
        ['workflowProcessPK.companyId', 'workflowProcessPK.processInstanceId', 'processId', 'cardDocumentId', 'requesterId', 'status', 'active'],
        fields,
        constraints,
        sortFields,
      );
    }
    if (nome === 'processTask') {
      const rows = this.#internal.getProcessTasks();
      return filtrarLinhasDataset(
        rows,
        ['processTaskPK.companyId', 'processTaskPK.processInstanceId', 'processTaskPK.movementSequence', 'choosedSequence', 'choosedColleagueId', 'status', 'active'],
        fields,
        constraints,
        sortFields,
      );
    }

    // Dataset de formulário (cards simulados no motor)
    const cards = this.#internal.getFormCards(nome);
    if (cards) {
      const tablenameConstraint = (constraints ?? []).find((c) => c.fieldName === 'tablename');
      const filtradasConstraints = (constraints ?? []).filter((c) => c.fieldName !== 'tablename' && c.fieldName !== 'metadata#active');
      const rows: Record<string, unknown>[] = [];
      if (tablenameConstraint && tablenameConstraint.initialValue) {
        const tabela = tablenameConstraint.initialValue;
        for (const card of cards) {
          const camposTab = card.tabelas?.get(tabela);
          const permitidos = camposTab && camposTab.length > 0 ? new Set(camposTab) : undefined;
          const porIdx = new Map<number, Record<string, unknown>>();
          for (const [k, v] of Object.entries(card.cardData)) {
            const m = /^(.+)___(\d+)$/.exec(k);
            if (!m) continue;
            if (permitidos && !permitidos.has(m[1]!)) continue;
            const idx = Number(m[2]);
            const linha = porIdx.get(idx) ?? {
              documentid: card.documentId,
              version: card.version,
              'metadata#id': card.documentId,
              'metadata#version': card.version,
              'metadata#active': true,
              tablename: tabela,
              id: idx,
            };
            linha[m[1]!] = v;
            porIdx.set(idx, linha);
          }
          for (const [, l] of [...porIdx.entries()].sort((a, b) => a[0] - b[0])) rows.push(l);
        }
      } else {
        for (const card of cards) {
          const linha: Record<string, unknown> = {
            documentid: card.documentId,
            version: card.version,
            'metadata#id': card.documentId,
            'metadata#version': card.version,
            'metadata#active': true,
          };
          for (const [k, v] of Object.entries(card.cardData)) {
            if (!/___\d+$/.test(k)) linha[k] = v;
          }
          rows.push(linha);
        }
      }
      return filtrarLinhasDataset(rows, [], fields, filtradasConstraints, sortFields);
    }

    return undefined;
  }

  /** Execução síncrona (para scripts Rhino: `displayFields`, `validateForm`, `servicetaskN`, `datasets/*.js`). */
  executarSync(
    nome: string,
    fields: string[] | null = null,
    constraints: SimDatasetConstraint[] | null = null,
    sortFields: string[] | null = null,
    wkValues: Record<string, string | number | boolean | undefined> = {},
  ): SimDatasetExecution {
    const inicio = Date.now();
    // 1. Mock em memória / fixture carregada
    const mock = this.#mocks.get(nome);
    if (mock) {
      const filtrado = filtrarLinhasDataset(mock.values, mock.columns, fields, constraints, sortFields);
      this.#onLog({
        em: new Date().toISOString(),
        nivel: 'info',
        origem: `dataset:${nome}`,
        mensagem: `respondido por mock local (${filtrado.values.length} linha(s))`,
      });
      return { nome, fonte: 'mock', columns: filtrado.columns, values: filtrado.values, ms: Date.now() - inicio };
    }

    // 2. Datasets internos do Fluig (colleague, colleagueGroup, group, workflowProcess, processTask, cards)
    const interno = this.#resolverInterno(nome, fields, constraints, sortFields);
    if (interno) {
      return { nome, fonte: 'internal', columns: interno.columns, values: interno.values, ms: Date.now() - inicio };
    }

    // 3. Dataset local em `datasets/**/<nome>.js`
    const locais = descobrirDatasetsLocais(this.#projectRoot);
    const relPath = locais.get(nome);
    if (relPath) {
      if (this.#recursionDepth >= 8) {
        return {
          nome,
          fonte: 'local-js',
          arquivo: relPath,
          columns: ['STATUS', 'MESSAGE'],
          values: [{ STATUS: 'ERROR', MESSAGE: `Recursão de dataset excedeu limite ao chamar ${nome}` }],
          erro: `Recursão de dataset excedeu limite ao chamar ${nome}`,
          ms: Date.now() - inicio,
        };
      }
      this.#recursionDepth++;
      try {
        const codigo = readFileSync(join(this.#projectRoot, relPath), 'utf8');
        const { encontrada, retorno } = executarFuncaoSandbox(
          codigo,
          'createDataset',
          [fields ?? [], constraints ?? [], sortFields ?? []],
          {
            origem: `dataset:${nome}`,
            wkValues: { WKCompany: 1, WKUser: 'admin', ...wkValues },
            getDatasetSync: (n, f, c, s) => {
              const r = this.executarSync(n, f, c, s, wkValues);
              return { columns: r.columns, values: r.values };
            },
            globalVarsMap: this.#globalVars,
            onLog: this.#onLog,
            ...(this.#onEmail ? { onEmail: this.#onEmail } : {}),
            ...(this.#renderEmailTemplate ? { renderEmailTemplate: this.#renderEmailTemplate } : {}),
            serverUrl: this.#serverUrl,
          },
        );
        if (!encontrada) {
          const msg = `Dataset local ${relPath} não define createDataset(fields, constraints, sortFields).`;
          return { nome, fonte: 'local-js', arquivo: relPath, columns: [], values: [], erro: msg, ms: Date.now() - inicio };
        }
        const extraido = extrairResultadoDataset(retorno);
        this.#onLog({
          em: new Date().toISOString(),
          nivel: 'info',
          origem: `dataset:${nome}`,
          mensagem: `executado localmente (${relPath}) → ${extraido.values.length} linha(s)`,
        });
        return {
          nome,
          fonte: 'local-js',
          arquivo: relPath,
          columns: extraido.columns,
          values: extraido.values,
          ms: Date.now() - inicio,
        };
      } catch (erro) {
        const msg = erro instanceof Error ? erro.message : String(erro);
        this.#onLog({ em: new Date().toISOString(), nivel: 'error', origem: `dataset:${nome}`, mensagem: msg });
        return {
          nome,
          fonte: 'local-js',
          arquivo: relPath,
          columns: ['STATUS', 'MESSAGE'],
          values: [{ STATUS: 'ERROR', MESSAGE: msg }],
          erro: msg,
          ms: Date.now() - inicio,
        };
      } finally {
        this.#recursionDepth--;
      }
    }

    // 4. Não encontrado localmente
    const msg = `Dataset "${nome}" não encontrado localmente. Crie um mock na aba Datasets & Mocks ou em .fluigctl/sim/datasets/${nome}.json.`;
    this.#onLog({ em: new Date().toISOString(), nivel: 'warn', origem: `dataset:${nome}`, mensagem: msg });
    return { nome, fonte: 'missing', columns: [], values: [], erro: msg, ms: Date.now() - inicio };
  }

  /** Execução assíncrona (para o formulário no navegador / painel de testes: suporta fallback remoto opcional). */
  async executarAsync(
    nome: string,
    fields: string[] | null = null,
    constraints: SimDatasetConstraint[] | null = null,
    sortFields: string[] | null = null,
    wkValues: Record<string, string | number | boolean | undefined> = {},
  ): Promise<SimDatasetExecution> {
    const local = this.executarSync(nome, fields, constraints, sortFields, wkValues);
    if (local.fonte !== 'missing' && !local.erro) return local;

    // Se falhou porque depende de serviço externo (ServiceManager) ou está ausente e o fallback remoto está ligado:
    if (this.useRemote && this.#remoteBackend) {
      const inicio = Date.now();
      try {
        const remoto = await this.#remoteBackend({
          nome,
          ...(fields ? { campos: fields } : {}),
          ...(constraints
            ? {
              restricoes: constraints.map((c) => ({
                campo: c.fieldName,
                inicial: c.initialValue,
                final: c.finalValue,
                tipo: (c.constraintType === 2 ? 2 : c.constraintType === 3 ? 3 : 1) as 1 | 2 | 3,
                ...(c.likeSearch ? { like: true } : {}),
              })),
            }
            : {}),
          ...(sortFields ? { ordem: sortFields } : {}),
        });
        if (remoto) {
          this.#onLog({
            em: new Date().toISOString(),
            nivel: 'info',
            origem: `dataset:${nome}`,
            mensagem: `respondido pelo servidor remoto (fallback somente leitura) → ${remoto.values.length} linha(s)`,
          });
          return { nome, fonte: 'remote', columns: remoto.columns, values: remoto.values, ms: Date.now() - inicio };
        }
      } catch (erro) {
        const msg = erro instanceof Error ? erro.message : String(erro);
        this.#onLog({ em: new Date().toISOString(), nivel: 'error', origem: `dataset:${nome}`, mensagem: `fallback remoto falhou: ${msg}` });
        return { ...local, erro: `${local.erro ?? 'Erro local'} | Fallback remoto: ${msg}` };
      }
    }

    return local;
  }
}
