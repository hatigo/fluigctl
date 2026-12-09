import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, resolve } from 'node:path';

import type { RemoteDatasetBackend } from './datasets.js';
import { authenticated, jsonBody, reply, requirePost } from '../web/http.js';
import { ProjectError } from '../web/project.js';
import { simuladorWeb } from '../web/simulador.js';

export interface StandaloneSimOptions {
  port?: number;
  cacheDir?: string;
  remoteBackend?: RemoteDatasetBackend;
  mockFiles?: string[];
}

export interface StandaloneSimServer {
  url: string;
  origin: string;
  token: string;
  port: number;
  close(): Promise<void>;
}

function standaloneHtml(projectName: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>fluigctl sim — ${esc(projectName)}</title>
  <link rel="stylesheet" href="/app.css">
</head>
<body>
  <header class="app-header">
    <div class="brand"><strong>fluigctl sim</strong><span class="header-divider" aria-hidden="true"></span><span class="brand-context"><span class="header-workspace-label">PROJETO</span><span>${esc(projectName)}</span></span></div>
    <div class="header-actions"><span class="local-indicator"><span aria-hidden="true">●</span> Simulador local (offline)</span><button id="theme-toggle" class="header-button" type="button" aria-pressed="false">Tema escuro</button></div>
  </header>
  <main style="padding: 16px; max-width: 1600px; margin: 0 auto;">
    <div id="sim-root" class="sim-root"></div>
  </main>
  <script type="module" src="/sim-standalone.js"></script>
</body>
</html>`;
}

const STANDALONE_BOOT_JS = `import { initSimulador } from '/sim.js';
(() => {
  'use strict';
  let token = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  try {
    if (/^[a-f0-9]{64}$/.test(token)) sessionStorage.setItem('fluigctl-sim-session', token);
    else token = sessionStorage.getItem('fluigctl-sim-session') || '';
  } catch {}
  let theme = 'light';
  const toggle = document.getElementById('theme-toggle');
  toggle?.addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    toggle.setAttribute('aria-pressed', String(theme === 'dark'));
    toggle.textContent = theme === 'dark' ? 'Tema claro' : 'Tema escuro';
  });
  async function api(path, options = {}) {
    const res = await fetch(path, {
      ...options,
      headers: {
        authorization: 'Bearer ' + token,
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('Erro HTTP ' + res.status));
    return data;
  }
  const sim = initSimulador({ container: document.getElementById('sim-root'), api, getConnection: () => null });
  sim.show();
})();
`;

/**
 * Inicia o servidor HTTP standalone do simulador (`fluigctl sim`), reutilizando
 * o mesmo motor `simuladorWeb` e o mesmo frontend `sim.js` do `fluigctl ui`.
 */
export async function startStandaloneSimulator(
  projectRootInput: string,
  options: StandaloneSimOptions = {},
): Promise<StandaloneSimServer> {
  const projectRoot = resolve(projectRootInput);
  const projectName = basename(projectRoot) || projectRoot;
  const token = randomBytes(32).toString('hex');
  let origin = '';
  let localhostOrigin = '';

  const cssBody = readFileSync(new URL('../web/assets/app.css', import.meta.url));
  const simJsBody = readFileSync(new URL('../web/assets/sim.js', import.meta.url));
  const htmlBody = Buffer.from(standaloneHtml(projectName), 'utf8');
  const bootBody = Buffer.from(STANDALONE_BOOT_JS, 'utf8');

  const simArea = simuladorWeb(undefined, {
    ...(options.cacheDir ? { cacheDir: options.cacheDir } : {}),
    ...(options.remoteBackend ? { remoteBackend: options.remoteBackend } : {}),
    embedderOrigin: () => origin,
  });

  // Carrega mocks explicitamente passados por CLI (`--mock arquivo.json`)
  if (options.mockFiles?.length) {
    // Dispara inicialização e aplica mocks sobre a engine
    await simArea.state(projectRoot);
    for (const file of options.mockFiles) {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      for (const [nome, data] of Object.entries(parsed)) {
        await simArea.setMock(projectRoot, { nome, data, saveToProject: false });
      }
    }
  }

  const server = createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader(
      'content-security-policy',
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src blob: data:; frame-src http://127.0.0.1:* http://localhost:*; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    );
    try {
      const reqOrigin = req.headers.origin;
      const effectiveOrigin = reqOrigin === localhostOrigin ? localhostOrigin : origin;
      const url = new URL(req.url ?? '/', effectiveOrigin);
      if (req.method === 'GET') {
        if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(htmlBody); }
        if (url.pathname === '/app.css') { res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' }); return res.end(cssBody); }
        if (url.pathname === '/sim.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }); return res.end(simJsBody); }
        if (url.pathname === '/sim-standalone.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }); return res.end(bootBody); }
        return reply(res, 404, { error: 'Recurso não disponível.' });
      }

      if (req.method === 'POST' && url.pathname.startsWith('/api/sim/')) {
        if (!requirePost(req, res, url, token, effectiveOrigin)) return;
        const corpo = () => jsonBody(req, 512 * 1024);
        if (url.pathname === '/api/sim/state') { await corpo(); return reply(res, 200, await simArea.state(projectRoot)); }
        if (url.pathname === '/api/sim/process') return reply(res, 200, await simArea.processInfo(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/request/start') return reply(res, 200, await simArea.startRequest(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/request/get') return reply(res, 200, await simArea.getRequest(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/request/form') return reply(res, 200, await simArea.setForm(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/request/move') return reply(res, 200, await simArea.moveRequest(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/request/trigger') return reply(res, 200, await simArea.triggerEvent(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/request/jump') return reply(res, 200, await simArea.jumpToState(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/request/assume') return reply(res, 200, await simArea.assumeTask(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/request/cancel') return reply(res, 200, await simArea.cancelRequest(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/request/fields') return reply(res, 200, await simArea.setFields(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/request/attachment/add') return reply(res, 200, await simArea.addAttachment(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/request/attachment/remove') return reply(res, 200, await simArea.removeAttachment(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/dataset/run') return reply(res, 200, await simArea.runDataset(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/mock/set') return reply(res, 200, await simArea.setMock(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/mock/remove') return reply(res, 200, await simArea.removeMock(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/user/add') return reply(res, 200, await simArea.addUser(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/remote') return reply(res, 200, await simArea.setRemote(projectRoot, await corpo()));
        if (url.pathname === '/api/sim/reset') { await corpo(); return reply(res, 200, await simArea.reset(projectRoot)); }
        return reply(res, 404, { error: 'Recurso não disponível.' });
      }

      if (!authenticated(req, token)) return reply(res, 401, { error: 'Sessão inválida.' });
      return reply(res, 405, { error: 'Método não permitido.' });
    } catch (error) {
      if (error instanceof ProjectError) return reply(res, error.status, { error: error.message });
      return reply(res, 500, { error: error instanceof Error ? error.message : 'Erro interno no simulador.' });
    }
  });

  await new Promise<void>((ok, bad) => {
    server.once('error', bad);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.removeListener('error', bad);
      ok();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Não foi possível abrir o simulador local.');
  origin = `http://127.0.0.1:${addr.port}`;
  localhostOrigin = `http://localhost:${addr.port}`;

  let closing: Promise<void> | undefined;
  return {
    url: `${origin}/#${token}`,
    origin,
    token,
    port: addr.port,
    close() {
      closing ??= (async () => {
        await simArea.close();
        await new Promise<void>((ok, bad) => {
          server.close((e) => (e ? bad(e) : ok()));
          server.closeAllConnections();
        });
      })();
      return closing;
    },
  };
}
