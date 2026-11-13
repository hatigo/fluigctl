import { serverUrl, type Server } from '../config.js';
import { pushDataset } from '../commands/push-dataset.js';
import { caminhoDoDataset, consultarSqlFluig, DATASET_SQL, DESCRICAO_DATASET_SQL, ErroConsultaFluig, versaoDoScript, type OpcoesConsultaFluig, type ResultadoConsultaFluig } from '../fluig/consulta-sql.js';
import { datasetClient } from '../fluig/dataset-service.js';
import { ErroFluigctl } from '../errors.js';
import { ProjectError } from './project.js';
import type { serverSettings } from './servers.js';

export interface FluigSqlOptions {
  /** Backend-only seams for tests; the browser never supplies them. */
  query?: (options: OpcoesConsultaFluig) => Promise<ResultadoConsultaFluig>;
  install?: (server: Server, password: string) => Promise<{ acao: 'create' | 'update'; jaIgual: boolean }>;
  timeoutMs?: number;
}
/** Linhas da execução que vão para a tela e para o CSV/JSON; o dataset recebe este valor + 1 para saber se houve corte. */
export const FLUIG_RUN_LIMIT = 5000;

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
function shape(body: unknown, required: string[]): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  const keys = Object.keys(body);
  if (required.some((k) => !keys.includes(k)) || keys.some((k) => !required.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
}

const instalarPorPadrao: NonNullable<FluigSqlOptions['install']> = async (server, password) => {
  const existentes = await (await datasetClient(serverUrl(server), server.companyId, server.username, password)).listCustom();
  const r = await pushDataset({ server, senha: password, arquivo: caminhoDoDataset(), create: !existentes.includes(DATASET_SQL), description: DESCRICAO_DATASET_SQL, prompt: async () => { throw new Error('sem terminal'); } });
  return { acao: r.acao, jaIgual: !!r.jaIgual };
};

/**
 * SQL no banco do Fluig pela tela: executa pelo dataset `dsFluigctlSql` (que a tela instala, com confirmação,
 * quando falta). Ler em produção é livre (só SELECT, validado no servidor); instalar o dataset em produção é escrita: só pelo terminal, que pede a senha digitada.
 */
export function fluigSql(settings: ReturnType<typeof serverSettings>, options: FluigSqlOptions = {}) {
  const query = options.query ?? consultarSqlFluig, install = options.install ?? instalarPorPadrao;
  const closing = new AbortController();
  let busy = false;
  async function guarded<T>(work: () => Promise<T>): Promise<T> {
    if (closing.signal.aborted) return fail(503, 'A sessão está encerrando.');
    if (busy) return fail(409, 'Há uma consulta ou instalação no Fluig em andamento. Aguarde.');
    busy = true;
    try {
      return await Promise.race([work(), new Promise<never>((_resolve, reject) => { const t = setTimeout(() => reject(new ProjectError(504, 'O Fluig não respondeu a tempo.')), options.timeoutMs ?? 120_000); closing.signal.addEventListener('abort', () => { clearTimeout(t); reject(new ProjectError(503, 'A sessão está encerrando.')); }, { once: true }); })]);
    } finally { busy = false; }
  }
  const blocked = (name: string, action: 'run' | 'install') => ({
    blocked: true as const,
    message: `Servidor de produção: ${action === 'run' ? 'execute a consulta' : 'instale o dataset'} pelo terminal, que pede a senha. A tela não faz isso neste destino.`,
    command: `fluigctl sql ${action} --server ${name}`,
  });
  // O Fluig recusa de forma segura: o texto do erro do banco ou do dataset é o que a pessoa precisa ver, cortado.
  const falha = (error: unknown): never => {
    if (error instanceof ProjectError) throw error;
    if (error instanceof ErroConsultaFluig && error.codigo === 7) return fail(422, error.message);
    if (error instanceof ErroFluigctl && error.codigo === 2) return fail(400, error.message);
    const codigo = (error as { codigo?: number }).codigo;
    return fail(502, codigo === 4 ? 'O Fluig recusou a autenticação.' : 'Não foi possível concluir a comunicação com o Fluig. Confira a URL, a rede, as credenciais e o acesso aos datasets.');
  };

  return {
    run(body: unknown) {
      const b = shape(body, ['server', 'revision', 'sql']);
      const sql = typeof b.sql === 'string' && b.sql.length <= 100_000 ? b.sql : fail(400, 'Campos inválidos.');
      return guarded(async () => {
        const access = settings.access(b.server, b.revision);
        const name = String(b.server);
        try {
          const r = await query({ server: access.server, nome: name, senha: access.password, sql, limite: FLUIG_RUN_LIMIT });
          access.validate();
          return { blocked: false as const, needsInstall: false as const, columns: r.colunas, rows: r.linhas, total: r.linhas.length, truncated: r.truncado, executionTime: Math.round(r.tempoMs), server: { name, url: serverUrl(access.server) } };
        } catch (error) {
          // Faltando ou desatualizado é um estado esperado, não uma falha: a tela oferece instalar.
          if (error instanceof ErroConsultaFluig && error.codigo === 3) return { blocked: false as const, needsInstall: true as const, message: error.message };
          return falha(error);
        }
      });
    },
    install(body: unknown) {
      const b = shape(body, ['server', 'revision']);
      return guarded(async () => {
        const access = settings.access(b.server, b.revision);
        const name = String(b.server);
        if (access.server.prod) return blocked(name, 'install');
        try {
          const r = await install(access.server, access.password);
          access.validate();
          return { blocked: false as const, installed: true as const, action: r.acao, alreadyCurrent: r.jaIgual, version: versaoDoScript(), dataset: DATASET_SQL };
        } catch (error) { return falha(error); }
      });
    },
    close: () => closing.abort(),
  };
}
