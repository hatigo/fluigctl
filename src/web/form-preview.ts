import { lstatSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { serverUrl } from '../config.js';
import { consultarDataset } from '../fluig/dataset-rest.js';
import { login } from '../fluig/session.js';
import { startPreviewCore, type PreviewCore, type PreviewOptions } from '../form/preview-core.js';
import { diretorioDoCache, lerManifesto, mensagemCacheAusente } from '../form/style-guide.js';
import { ProjectError, type openProject } from './project.js';
import type { serverSettings } from './servers.js';

export interface FormPreviewOptions {
  cacheDir?: string;
  start?: typeof startPreviewCore;
  /** Substitui a consulta real de datasets (testes). */
  dataset?: PreviewOptions['dataset'];
}
type Project = ReturnType<typeof openProject>;
type Selection = { server: string; revision: string } | null;

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };

/**
 * O mesmo preview do `fluigctl form open` (com Inspecionar e Editar
 * propriedades), aberto pela interface para um HTML de formulário do projeto.
 * Um preview por sessão: abrir outro fecha o anterior. Datasets consultam a
 * Conexão Fluig selecionada, somente leitura; sem conexão, o preview avisa.
 */
export function formPreviews(settings: ReturnType<typeof serverSettings>, options: FormPreviewOptions = {}) {
  const start = options.start ?? startPreviewCore;
  let current: { core: PreviewCore; path: string } | undefined;

  async function close(): Promise<void> {
    const previous = current;
    current = undefined;
    await previous?.core.close();
  }
  function file(project: Project, path: string): string {
    if (!/^forms\/[^/]+\/[^/]+\.html?$/i.test(path) || path.split('/').some((part) => part === '..' || part === '.')) return fail(400, 'Selecione o HTML de um formulário em forms/<nome>/.');
    let real: string;
    try { real = realpathSync(join(project.root, path)); } catch { return fail(404, 'O HTML do formulário não existe mais. Atualize a árvore.'); }
    const rel = relative(realpathSync(project.root), real);
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || !lstatSync(real).isFile()) return fail(403, 'O HTML do formulário está fora do projeto.');
    return real;
  }
  function datasets(selection: Selection): PreviewOptions['dataset'] {
    if (options.dataset) return options.dataset;
    if (!selection) return undefined;
    let session: Promise<{ url: string; cookie: string }> | undefined;
    return async (consulta) => {
      // A credencial fica no servidor da interface; o frame só recebe linhas.
      session ??= (async () => {
        const access = settings.access(selection.server, selection.revision);
        const url = serverUrl(access.server);
        return { url, cookie: await login(url, access.server.username, access.password) };
      })();
      const { url, cookie } = await session.catch((error: unknown) => { session = undefined; throw error; });
      const result = await consultarDataset(url, cookie, { nome: consulta.nome, campos: consulta.campos, restricoes: consulta.restricoes, ordem: consulta.ordem });
      return result ? { columns: result.colunas, values: result.linhas } : undefined;
    };
  }
  return {
    async open(project: Project, selection: Selection, body: unknown, embedder?: string) {
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || typeof (body as Record<string, unknown>)['path'] !== 'string') return fail(400, 'Campos de visualização inválidos.');
      const path = (body as { path: string }).path, html = file(project, path);
      const cacheDir = options.cacheDir ?? diretorioDoCache();
      if (lerManifesto(cacheDir) === undefined) return fail(409, mensagemCacheAusente(selection?.server));
      await close();
      const dataset = datasets(selection);
      const core = await start(html, { cacheDir, ...(dataset ? { dataset } : {}), ...(embedder ? { embedder } : {}) });
      current = { core, path };
      return { url: core.url, path, datasets: dataset !== undefined };
    },
    close,
  };
}
