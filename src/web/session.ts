import { spawn } from 'node:child_process';
import { platform } from 'node:os';
import { ErroFluigctl } from '../errors.js';
import { ProjectError } from './project.js';
import { startWebApp } from './server.js';

function openBrowser(url: string): void {
  const system = platform();
  const command = system === 'darwin' ? 'open' : system === 'win32' ? 'cmd' : 'xdg-open';
  const args = system === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => console.error('aviso: não consegui abrir o navegador. Use o endereço mostrado acima.'));
  child.unref();
}

/** Foreground only: no detached web server, registry, credential or server access. */
export async function runWebApp(root: string, options: { openBrowser: boolean }): Promise<void> {
  let app;
  try { app = await startWebApp(root); }
  catch (error) {
    if (error instanceof ProjectError) throw new ErroFluigctl(error.message, 3);
    throw error;
  }
  await new Promise<void>((resolve, reject) => {
    const stop = () => {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      void app.close().then(resolve, reject);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    // The capability URL is intentionally shown only to the local user here.
    console.log(`fluigctl — projeto local (código somente leitura; diagramas editáveis)\n${app.url}\nCtrl+C para encerrar. Não compartilhe este endereço.`);
    if (options.openBrowser) openBrowser(app.url);
  });
}
