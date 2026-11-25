import type { IncomingMessage, ServerResponse } from 'node:http';

import { lerDiario, registrar as registrarNoDiario } from '../diario.js';
import { arquivoDaPolitica, gravarPolitica, lerPolitica, type Aprovacao } from '../politica.js';
import type { workspaceContext } from './context.js';
import type { eventosDaTela } from './events.js';
import { jsonBody, reply, requirePost } from './http.js';
import type { perguntasDaTela } from './perguntas.js';
import { ProjectError } from './project.js';
import type { propostasDaTela } from './propostas.js';
import type { tarefasDaTela } from './tarefas.js';

export interface CooperacaoDeps {
  root: string;
  token: string;
  origin: () => string;
  context: ReturnType<typeof workspaceContext>;
  perguntasWeb: ReturnType<typeof perguntasDaTela>;
  tarefasWeb: ReturnType<typeof tarefasDaTela>;
  propostasWeb: ReturnType<typeof propostasDaTela>;
  eventosWeb: ReturnType<typeof eventosDaTela>;
}

/** Rotas cooperativas da tela: propostas, perguntas, tarefas/inbox, política, diário de atividade e SSE. */
export async function rotasCooperacao(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: CooperacaoDeps,
): Promise<boolean> {
  const { root, token, context, perguntasWeb, tarefasWeb, propostasWeb, eventosWeb } = deps;
  const origin = deps.origin();

  if (req.method === 'POST' && url.pathname === '/api/atividade') {
    if (!requirePost(req, res, url, token, origin)) return true;
    const b = await jsonBody(req, 4 * 1024);
    const campos = b && typeof b === 'object' && !Array.isArray(b) ? b as Record<string, unknown> : undefined;
    if (!campos || Object.keys(campos).some((k) => !['desde', 'geracao', 'limite'].includes(k))) throw new ProjectError(400, 'Campos inválidos.');
    const inteiro = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? v : undefined);
    if ((campos['desde'] !== undefined && inteiro(campos['desde']) === undefined) || (campos['limite'] !== undefined && inteiro(campos['limite']) === undefined) || (campos['geracao'] !== undefined && (typeof campos['geracao'] !== 'string' || campos['geracao'].length > 40))) throw new ProjectError(400, 'Campos inválidos.');
    reply(res, 200, lerDiario({
      ...(campos['desde'] === undefined ? {} : { desde: inteiro(campos['desde'])! }),
      ...(typeof campos['geracao'] === 'string' ? { geracao: campos['geracao'] } : {}),
      ...(campos['limite'] === undefined ? {} : { limite: inteiro(campos['limite'])! }),
    }));
    return true;
  }

  if (req.method === 'POST' && url.pathname.startsWith('/api/tarefas/')) {
    if (!requirePost(req, res, url, token, origin)) return true;
    const corpo = () => jsonBody(req, 16 * 1024);
    if (url.pathname === '/api/tarefas/listar') { reply(res, 200, tarefasWeb.listar(await corpo())); return true; }
    if (url.pathname === '/api/tarefas/cancelar') {
      const r = tarefasWeb.cancelar(await corpo());
      eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade');
      reply(res, 200, r); return true;
    }
    if (url.pathname === '/api/tarefas/criar') {
      const r = await context.run(req.headers['x-fluigctl-context'], async ({ project }) => tarefasWeb.criar(project, await corpo()));
      eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade');
      reply(res, 200, r); return true;
    }
    return false;
  }

  if (req.method === 'POST' && url.pathname.startsWith('/api/perguntas/')) {
    if (!requirePost(req, res, url, token, origin)) return true;
    const corpo = () => jsonBody(req, 4 * 1024);
    if (url.pathname === '/api/perguntas/listar') { reply(res, 200, perguntasWeb.listar(await corpo())); return true; }
    if (url.pathname === '/api/perguntas/limpar') {
      const r = perguntasWeb.limpar(await corpo());
      eventosWeb.notificar('pendentes');
      reply(res, 200, r); return true;
    }
    if (url.pathname === '/api/perguntas/responder') {
      const r = perguntasWeb.responder(await corpo());
      eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade');
      reply(res, 200, r); return true;
    }
    if (url.pathname === '/api/perguntas/dispensar') {
      const r = perguntasWeb.dispensar(await corpo());
      eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade');
      reply(res, 200, r); return true;
    }
    return false;
  }

  if (req.method === 'POST' && url.pathname === '/api/politica') {
    if (!requirePost(req, res, url, token, origin)) return true;
    const b = await jsonBody(req, 1024);
    const campos = b && typeof b === 'object' && !Array.isArray(b) ? b as Record<string, unknown> : undefined;
    if (!campos || Object.keys(campos).some((k) => k !== 'aprovacao') || !['nenhuma', 'producao', 'todas'].includes(String(campos['aprovacao']))) {
      throw new ProjectError(400, 'Política inválida: use producao, todas ou nenhuma.');
    }
    const aprovacao = campos['aprovacao'] as Aprovacao;
    gravarPolitica({ aprovacao });
    registrarNoDiario({ ator: 'tela', comando: 'Política · alterar', efeito: 'config', simulacao: false, projeto: root, args: aprovacao, estado: 'ok' });
    eventosWeb.notificar('politica');
    eventosWeb.notificar('atividade');
    reply(res, 200, { aprovacao, arquivo: arquivoDaPolitica() });
    return true;
  }

  if (req.method === 'POST' && url.pathname.startsWith('/api/propostas/')) {
    if (!requirePost(req, res, url, token, origin)) return true;
    const contextHeader = req.headers['x-fluigctl-context'];
    const corpo = () => jsonBody(req, 16 * 1024);
    if (url.pathname === '/api/propostas/listar') { const b = await corpo(); reply(res, 200, await context.run(contextHeader, async ({ project }) => propostasWeb.listar(b, project))); return true; }
    if (url.pathname === '/api/propostas/revisao') { const b = await corpo(); reply(res, 200, await context.run(contextHeader, ({ project }) => propostasWeb.revisao(project, b))); return true; }
    if (url.pathname === '/api/propostas/limpar') { const r = propostasWeb.limpar(await corpo()); eventosWeb.notificar('pendentes'); reply(res, 200, r); return true; }
    if (url.pathname === '/api/propostas/recusar') { const r = propostasWeb.recusar(await corpo()); eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade'); reply(res, 200, r); return true; }
    if (url.pathname === '/api/propostas/ajustar') { const r = propostasWeb.ajustar(await corpo()); eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade'); reply(res, 200, r); return true; }
    if (url.pathname === '/api/propostas/executar') { const r = await context.run(contextHeader, async ({ project }) => propostasWeb.executar(project, await corpo())); eventosWeb.notificar('pendentes'); eventosWeb.notificar('atividade'); reply(res, 200, r); return true; }
    return false;
  }

  return false;
}

export function rotasCooperacaoGet(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  eventosWeb: ReturnType<typeof eventosDaTela>,
): boolean {
  if (url.pathname === '/api/politica') {
    if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
    const p = lerPolitica();
    reply(res, 200, { aprovacao: p.aprovacao, arquivo: arquivoDaPolitica() });
    return true;
  }
  if (url.pathname === '/api/events') {
    if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
    eventosWeb.conectar(req, res);
    return true;
  }
  return false;
}
