import { serverUrl } from '../config.js';
import { consultarDataset } from '../fluig/dataset-rest.js';
import { login } from '../fluig/session.js';
import { diretorioDoCache, lerManifesto } from '../form/style-guide.js';
import { FluigSimulator } from '../sim/engine.js';
import { startSimFrameHost, type SimFrameHost } from '../sim/frame-host.js';
import type { RemoteDatasetBackend } from '../sim/datasets.js';
import type { SimDatasetConstraint } from '../sim/rhino-shims.js';
import { ProjectError } from './project.js';
import type { serverSettings } from './servers.js';

export interface SimuladorWebOptions {
  cacheDir?: string;
  remoteBackend?: RemoteDatasetBackend;
  embedderOrigin?: () => string;
}

const obj = (body: unknown): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ProjectError(400, 'Corpo JSON inválido.');
  }
  return body as Record<string, unknown>;
};

const num = (v: unknown, campo: string): number => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) throw new ProjectError(400, `Campo "${campo}" deve ser numérico.`);
  return n;
};

const strMap = (v: unknown): Record<string, string> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    out[k] = val === undefined || val === null ? '' : String(val);
  }
  return out;
};

/**
 * Controlador de sessão do Simulador Fluig para o `fluigctl ui` e para o
 * servidor standalone `fluigctl sim`. Mantém um motor (`FluigSimulator`) e um
 * host de iframe (`SimFrameHost`) por raiz de projeto ativa.
 */
export function simuladorWeb(
  settings?: ReturnType<typeof serverSettings>,
  options: SimuladorWebOptions = {},
) {
  let activeRoot = '';
  let sim: FluigSimulator | undefined;
  let host: SimFrameHost | undefined;
  let frameRev = 1;
  let remoteAlias: string | null = null;

  async function ensure(projectRoot: string): Promise<{ sim: FluigSimulator; host: SimFrameHost }> {
    if (sim && host && activeRoot === projectRoot) return { sim, host };
    await close();
    activeRoot = projectRoot;
    remoteAlias = null;
    sim = new FluigSimulator({
      projectRoot,
      ...(options.remoteBackend ? { remoteBackend: options.remoteBackend, useRemote: true } : {}),
    });
    const embedder = options.embedderOrigin?.();
    host = await startSimFrameHost(sim, {
      ...(options.cacheDir ? { cacheDir: options.cacheDir } : {}),
      ...(embedder ? { embedderOrigin: embedder } : {}),
    });
    sim.setServerUrl(host.origin);
    return { sim, host };
  }

  async function close(): Promise<void> {
    const h = host;
    host = undefined;
    sim = undefined;
    activeRoot = '';
    remoteAlias = null;
    if (h) await h.close();
  }

  function processDetails(s: FluigSimulator, processKey: string) {
    if (!processKey || processKey === '__form__') return null;
    try {
      const m = s.carregarProcesso(processKey);
      return {
        key: m.key,
        processId: m.processId,
        name: m.name,
        cardIndex: m.cardIndex,
        svg: m.svg,
        states: m.states.map((st) => ({
          id: st.id,
          sequence: st.sequence,
          name: st.name,
          kind: st.kind,
          bpmnType: st.bpmnType,
          lane: st.lane,
          assignment: st.assignment,
          conditions: st.conditions,
          outgoing: st.outgoing,
        })),
      };
    } catch {
      return null;
    }
  }

  function styleGuideInfo() {
    const dir = options.cacheDir ?? diretorioDoCache();
    const manifesto = lerManifesto(dir);
    return {
      cached: manifesto !== undefined,
      origem: manifesto?.origem ?? null,
      cacheDir: dir,
    };
  }

  function remoteBackendFor(serverName: string, revision: string): RemoteDatasetBackend {
    if (!settings) throw new ProjectError(400, 'Cadastro de servidores indisponível nesta sessão.');
    let session: Promise<{ url: string; cookie: string }> | undefined;
    return async (consulta) => {
      session ??= (async () => {
        const access = settings.access(serverName, revision);
        const url = serverUrl(access.server);
        return { url, cookie: await login(url, access.server.username, access.password) };
      })();
      const { url, cookie } = await session.catch((err: unknown) => {
        session = undefined;
        throw err;
      });
      const r = await consultarDataset(url, cookie, {
        nome: consulta.nome,
        campos: consulta.campos,
        restricoes: consulta.restricoes,
        ordem: consulta.ordem,
      });
      return r ? { columns: r.colunas, values: r.linhas } : undefined;
    };
  }

  return {
    close,

    async state(projectRoot: string) {
      const { sim: s } = await ensure(projectRoot);
      return {
        project: s.resumoDoProjeto(),
        requests: s.listRequests(),
        mocks: s.datasets.listMocks(),
        logs: s.getSessionLogs(),
        emails: s.getSessionEmails(),
        styleGuide: styleGuideInfo(),
        remote: {
          enabled: s.datasets.useRemote,
          available: s.datasets.hasRemoteBackend,
          server: remoteAlias,
        },
      };
    },

    async processInfo(projectRoot: string, body: unknown) {
      const b = obj(body);
      const key = typeof b['processKey'] === 'string' ? b['processKey'] : '';
      if (!key) throw new ProjectError(400, 'Informe processKey.');
      const { sim: s } = await ensure(projectRoot);
      const info = processDetails(s, key);
      if (!info) throw new ProjectError(404, `Processo "${key}" não encontrado.`);
      return info;
    },

    async startRequest(projectRoot: string, body: unknown) {
      const b = obj(body);
      const { sim: s, host: h } = await ensure(projectRoot);
      try {
        const req = s.startRequest({
          ...(typeof b['processKey'] === 'string' && b['processKey'] ? { processKey: b['processKey'] } : {}),
          ...(typeof b['formFolder'] === 'string' && b['formFolder'] ? { formFolder: b['formFolder'] } : {}),
          ...(typeof b['user'] === 'string' && b['user'] ? { user: b['user'] } : {}),
          ...(b['initialFields'] ? { initialFields: strMap(b['initialFields']) } : {}),
        });
        return {
          request: req,
          frameUrl: h.frameUrl(req.id, { user: req.requester, rev: ++frameRev }),
          process: processDetails(s, req.processKey),
        };
      } catch (err) {
        throw new ProjectError(400, err instanceof Error ? err.message : String(err));
      }
    },

    async getRequest(projectRoot: string, body: unknown) {
      const b = obj(body);
      const id = num(b['id'], 'id');
      const { sim: s, host: h } = await ensure(projectRoot);
      const req = s.getRequest(id);
      if (!req) throw new ProjectError(404, `Solicitação #${id} não encontrada.`);
      const user = typeof b['user'] === 'string' && b['user'] ? b['user'] : undefined;
      const modeRaw = b['mode'];
      const mode = modeRaw === 'ADD' || modeRaw === 'MOD' || modeRaw === 'VIEW' ? modeRaw : undefined;
      return {
        request: req,
        frameUrl: h.frameUrl(req.id, { ...(user ? { user } : {}), ...(mode ? { mode } : {}), rev: ++frameRev }),
        process: processDetails(s, req.processKey),
      };
    },

    async setForm(projectRoot: string, body: unknown) {
      const b = obj(body);
      const id = num(b['id'], 'id');
      const formFolder = typeof b['formFolder'] === 'string' ? b['formFolder'] : '';
      const { sim: s, host: h } = await ensure(projectRoot);
      try {
        const req = s.setRequestForm(id, formFolder);
        return { request: req, frameUrl: h.frameUrl(req.id, { rev: ++frameRev }) };
      } catch (err) {
        throw new ProjectError(400, err instanceof Error ? err.message : String(err));
      }
    },

    async moveRequest(projectRoot: string, body: unknown) {
      const b = obj(body);
      const id = num(b['id'], 'id');
      const { sim: s, host: h } = await ensure(projectRoot);
      try {
        const result = s.moveRequest(id, {
          ...(b['fields'] ? { fields: strMap(b['fields']) } : {}),
          ...(typeof b['replaceTableFields'] === 'boolean' ? { replaceTableFields: b['replaceTableFields'] } : {}),
          ...(b['targetSequence'] !== undefined && b['targetSequence'] !== null && b['targetSequence'] !== ''
            ? { targetSequence: num(b['targetSequence'], 'targetSequence') }
            : {}),
          ...(typeof b['user'] === 'string' && b['user'] ? { user: b['user'] } : {}),
          ...(typeof b['comment'] === 'string' ? { comment: b['comment'] } : {}),
          ...(typeof b['skipValidate'] === 'boolean' ? { skipValidate: b['skipValidate'] } : {}),
        });
        const nextUser = result.request.assumedBy || (typeof b['user'] === 'string' ? b['user'] : undefined);
        return {
          ...result,
          frameUrl: h.frameUrl(result.request.id, { ...(nextUser ? { user: nextUser } : {}), rev: ++frameRev }),
          process: processDetails(s, result.request.processKey),
          emails: s.getSessionEmails(),
          logs: s.getSessionLogs(),
        };
      } catch (err) {
        throw new ProjectError(400, err instanceof Error ? err.message : String(err));
      }
    },

    async triggerEvent(projectRoot: string, body: unknown) {
      const b = obj(body);
      const id = num(b['id'], 'id');
      const { sim: s, host: h } = await ensure(projectRoot);
      try {
        const result = s.triggerEvent(id, {
          ...(typeof b['user'] === 'string' && b['user'] ? { user: b['user'] } : {}),
          ...(b['targetSequence'] !== undefined ? { targetSequence: num(b['targetSequence'], 'targetSequence') } : {}),
        });
        return {
          ...result,
          frameUrl: h.frameUrl(result.request.id, { rev: ++frameRev }),
          process: processDetails(s, result.request.processKey),
          emails: s.getSessionEmails(),
          logs: s.getSessionLogs(),
        };
      } catch (err) {
        throw new ProjectError(400, err instanceof Error ? err.message : String(err));
      }
    },

    async jumpToState(projectRoot: string, body: unknown) {
      const b = obj(body);
      const id = num(b['id'], 'id');
      const targetSequence = num(b['targetSequence'], 'targetSequence');
      const { sim: s, host: h } = await ensure(projectRoot);
      try {
        const req = s.jumpToState(id, targetSequence, {
          ...(typeof b['user'] === 'string' && b['user'] ? { user: b['user'] } : {}),
          ...(b['fields'] ? { fields: strMap(b['fields']) } : {}),
          ...(typeof b['runBeforeStateEntry'] === 'boolean' ? { runBeforeStateEntry: b['runBeforeStateEntry'] } : {}),
        });
        return {
          request: req,
          frameUrl: h.frameUrl(req.id, { ...(req.assumedBy ? { user: req.assumedBy } : {}), rev: ++frameRev }),
          process: processDetails(s, req.processKey),
        };
      } catch (err) {
        throw new ProjectError(400, err instanceof Error ? err.message : String(err));
      }
    },

    async assumeTask(projectRoot: string, body: unknown) {
      const b = obj(body);
      const id = num(b['id'], 'id');
      const user = typeof b['user'] === 'string' && b['user'].trim() ? b['user'].trim() : '';
      if (!user) throw new ProjectError(400, 'Informe o usuário para assumir a tarefa.');
      const { sim: s, host: h } = await ensure(projectRoot);
      const req = s.assumeTask(id, user);
      return { request: req, frameUrl: h.frameUrl(req.id, { user, rev: ++frameRev }) };
    },

    async cancelRequest(projectRoot: string, body: unknown) {
      const b = obj(body);
      const id = num(b['id'], 'id');
      const user = typeof b['user'] === 'string' && b['user'].trim() ? b['user'].trim() : 'admin';
      const comment = typeof b['comment'] === 'string' ? b['comment'] : undefined;
      const { sim: s, host: h } = await ensure(projectRoot);
      const req = s.cancelRequest(id, user, comment);
      return { request: req, frameUrl: h.frameUrl(req.id, { mode: 'VIEW', rev: ++frameRev }) };
    },

    async setFields(projectRoot: string, body: unknown) {
      const b = obj(body);
      const id = num(b['id'], 'id');
      const fields = strMap(b['fields']);
      const removeKeys = Array.isArray(b['removeKeys']) ? (b['removeKeys'] as unknown[]).map(String) : [];
      const { sim: s, host: h } = await ensure(projectRoot);
      const req = s.setCardFields(id, fields, removeKeys);
      const user = typeof b['user'] === 'string' && b['user'] ? b['user'] : undefined;
      return { request: req, frameUrl: h.frameUrl(req.id, { ...(user ? { user } : {}), rev: ++frameRev }) };
    },

    async addAttachment(projectRoot: string, body: unknown) {
      const b = obj(body);
      const id = num(b['id'], 'id');
      const fileName = typeof b['fileName'] === 'string' && b['fileName'].trim() ? b['fileName'].trim() : '';
      if (!fileName) throw new ProjectError(400, 'Informe o nome do arquivo.');
      const { sim: s } = await ensure(projectRoot);
      const attachment = s.addAttachment(id, {
        fileName,
        ...(typeof b['description'] === 'string' ? { description: b['description'] } : {}),
        ...(typeof b['size'] === 'number' ? { size: b['size'] } : {}),
        ...(typeof b['user'] === 'string' ? { user: b['user'] } : {}),
      });
      return { attachment, request: s.getRequest(id) };
    },

    async removeAttachment(projectRoot: string, body: unknown) {
      const b = obj(body);
      const id = num(b['id'], 'id');
      const documentId = num(b['documentId'], 'documentId');
      const { sim: s } = await ensure(projectRoot);
      const removed = s.removeAttachment(id, documentId);
      return { removed, request: s.getRequest(id) };
    },

    async runDataset(projectRoot: string, body: unknown) {
      const b = obj(body);
      const nome = typeof b['nome'] === 'string' ? b['nome'].trim() : '';
      if (!nome) throw new ProjectError(400, 'Informe o nome do dataset.');
      const { sim: s } = await ensure(projectRoot);
      const fields = Array.isArray(b['fields']) ? (b['fields'] as unknown[]).map(String) : undefined;
      const constraints = Array.isArray(b['constraints']) ? (b['constraints'] as SimDatasetConstraint[]) : undefined;
      const sortFields = Array.isArray(b['sortFields']) ? (b['sortFields'] as unknown[]).map(String) : undefined;
      const user = typeof b['user'] === 'string' ? b['user'] : undefined;
      return s.runDataset(nome, {
        ...(fields ? { fields } : {}),
        ...(constraints ? { constraints } : {}),
        ...(sortFields ? { sortFields } : {}),
        ...(user ? { user } : {}),
      });
    },

    async setMock(projectRoot: string, body: unknown) {
      const b = obj(body);
      const nome = typeof b['nome'] === 'string' ? b['nome'].trim() : '';
      if (!nome) throw new ProjectError(400, 'Informe o nome do dataset para o mock.');
      const { sim: s } = await ensure(projectRoot);
      try {
        const result = s.datasets.setMock(nome, b['data'], b['saveToProject'] === true);
        return { ok: true, nome, result, mocks: s.datasets.listMocks() };
      } catch (err) {
        throw new ProjectError(400, err instanceof Error ? err.message : String(err));
      }
    },

    async removeMock(projectRoot: string, body: unknown) {
      const b = obj(body);
      const nome = typeof b['nome'] === 'string' ? b['nome'].trim() : '';
      const { sim: s } = await ensure(projectRoot);
      const removed = s.datasets.removeMock(nome);
      return { removed, mocks: s.datasets.listMocks() };
    },

    async addUser(projectRoot: string, body: unknown) {
      const b = obj(body);
      const loginName = typeof b['login'] === 'string' ? b['login'].trim() : '';
      if (!loginName) throw new ProjectError(400, 'Informe o login do usuário.');
      const { sim: s } = await ensure(projectRoot);
      const user = s.addUser({
        login: loginName,
        ...(typeof b['name'] === 'string' ? { name: b['name'] } : {}),
        ...(typeof b['mail'] === 'string' ? { mail: b['mail'] } : {}),
        ...(Array.isArray(b['groups']) ? { groups: (b['groups'] as unknown[]).map(String) } : {}),
        ...(Array.isArray(b['roles']) ? { roles: (b['roles'] as unknown[]).map(String) } : {}),
      });
      return { user, users: s.getUsers() };
    },

    async setRemote(projectRoot: string, body: unknown) {
      const b = obj(body);
      const enabled = b['enabled'] === true;
      const { sim: s } = await ensure(projectRoot);
      if (!enabled) {
        s.datasets.setUseRemote(false);
        return { enabled: false, available: s.datasets.hasRemoteBackend, server: remoteAlias };
      }
      if (typeof b['server'] === 'string' && b['server'] && typeof b['revision'] === 'string') {
        s.datasets.setRemoteBackend(remoteBackendFor(b['server'], b['revision']), true);
        remoteAlias = b['server'];
      } else if (s.datasets.hasRemoteBackend) {
        s.datasets.setUseRemote(true);
      } else {
        throw new ProjectError(400, 'Selecione uma Conexão Fluig no Contexto para habilitar fallback remoto de datasets.');
      }
      return { enabled: s.datasets.useRemote, available: s.datasets.hasRemoteBackend, server: remoteAlias };
    },

    async reset(projectRoot: string) {
      const { sim: s } = await ensure(projectRoot);
      s.resetAll();
      return this.state(projectRoot);
    },
  };
}
