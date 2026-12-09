import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { ProjectError } from './project.js';

export const ASSETS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/rm.js': ['rm.js', 'text/javascript; charset=utf-8'],
  '/import.js': ['import.js', 'text/javascript; charset=utf-8'],
  '/workbench.js': ['workbench.js', 'text/javascript; charset=utf-8'],
  '/operations.js': ['operations.js', 'text/javascript; charset=utf-8'],
  '/folders.js': ['folders.js', 'text/javascript; charset=utf-8'],
  '/source.js': ['source.js', 'text/javascript; charset=utf-8'],
  '/artifacts.js': ['artifacts.js', 'text/javascript; charset=utf-8'],
  '/diff.js': ['../diff.js', 'text/javascript; charset=utf-8'],
  '/sql.js': ['sql.js', 'text/javascript; charset=utf-8'],
  '/diag.js': ['diag.js', 'text/javascript; charset=utf-8'],
  '/atividade.js': ['atividade.js', 'text/javascript; charset=utf-8'],
  '/alteracoes.js': ['alteracoes.js', 'text/javascript; charset=utf-8'],
  '/processos.js': ['processos.js', 'text/javascript; charset=utf-8'],
  '/pendentes.js': ['pendentes.js', 'text/javascript; charset=utf-8'],
  '/apis.js': ['apis.js', 'text/javascript; charset=utf-8'],
  '/para-agente.js': ['para-agente.js', 'text/javascript; charset=utf-8'],
  '/sim.js': ['sim.js', 'text/javascript; charset=utf-8'],
  '/sql-complete.js': ['../sql-complete.js', 'text/javascript; charset=utf-8'],
  '/tabela.js': ['../../rm/tabela.js', 'text/javascript; charset=utf-8'],
  '/xlsx.js': ['../../rm/xlsx.js', 'text/javascript; charset=utf-8'],
} as const;

export function authenticated(req: IncomingMessage, token: string): boolean {
  const value = Buffer.from(req.headers.authorization ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return value.length === expected.length && timingSafeEqual(value, expected);
}

export function reply(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export function queryPath(url: URL): string {
  if ([...url.searchParams.keys()].some((key) => key !== 'path') || url.searchParams.getAll('path').length > 1) {
    throw new ProjectError(400, 'Parâmetros inválidos.');
  }
  return url.searchParams.get('path') ?? '';
}

export function querySingleParam(url: URL, name: string): string {
  if ([...url.searchParams.keys()].some((key) => key !== name) || url.searchParams.getAll(name).length !== 1) {
    throw new ProjectError(400, 'Parâmetros inválidos.');
  }
  return url.searchParams.get(name)!;
}

/** Confere sessão Bearer, origem exata da página e ausência de query string nas rotas POST JSON. */
export function requirePost(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  token: string,
  origin: string,
): boolean {
  if (!authenticated(req, token)) { reply(res, 401, { error: 'Sessão inválida.' }); return false; }
  if (req.headers.origin !== origin) { reply(res, 403, { error: 'A operação exige a origem desta página.' }); return false; }
  if (url.search) throw new ProjectError(400, 'Parâmetros inválidos.');
  return true;
}

export async function jsonBody(req: IncomingMessage, maxBytes = 16 * 1024): Promise<unknown> {
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) throw new ProjectError(415, 'Use application/json.');
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (error?: Error) => {
      clearTimeout(timer);
      req.removeListener('data', data);
      req.removeListener('end', end);
      req.removeListener('error', broken);
      req.removeListener('aborted', broken);
      if (error) { req.resume(); reject(error); }
    };
    const broken = () => finish(new ProjectError(400, 'Corpo interrompido.'));
    const data = (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) finish(new ProjectError(413, `Corpo acima de ${Math.floor(maxBytes / 1024)} KiB.`));
      else chunks.push(chunk);
    };
    const end = () => {
      finish();
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new ProjectError(400, 'JSON inválido.')); }
    };
    const timer = setTimeout(() => finish(new ProjectError(408, 'Tempo esgotado ao receber o corpo.')), 5000);
    req.on('data', data).once('end', end).once('error', broken).once('aborted', broken);
  });
}
