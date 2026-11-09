import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EdicaoInvalida } from '../diagram/edit.js';
import { servirDiagrama, type ServidorVisualizador } from '../diagram/viewer.js';
import { renderProjectDiagram } from './diagram.js';
import { PROJECT_LIMITS, ProjectError, type openProject } from './project.js';

type Project = ReturnType<typeof openProject>;

/** One live editor per web session, serial lifecycle and scoped close capabilities. */
export function diagramSessions(project: Project, parentOrigin: () => string, stateDirectory?: string) {
  let current: { id: string; viewer: ServidorVisualizador; revoke(): void } | undefined;
  let registry: string | undefined;
  let disposed = false;
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = tail.then(operation);
    tail = next.catch(() => undefined);
    return next;
  };
  const closeCurrent = async () => {
    const old = current;
    current = undefined;
    if (old) { old.revoke(); await old.viewer.fechar(); }
  };
  return {
    open(path: string) {
      return serial(async () => {
        if (disposed) throw new ProjectError(409, 'A sessão foi encerrada.');
        const target = project.diagramTarget(path);
        renderProjectDiagram(project.diagramFile(path));
        await closeCurrent();
        registry ??= mkdtempSync(join(tmpdir(), 'fluigctl-web-diagram-'));
        let revoked = false;
        const viewer = await servirDiagrama({
          arquivo: target.file,
          registroDir: registry,
          ...(stateDirectory === undefined ? {} : { undoDir: join(stateDirectory, 'edicoes') }),
          web: {
            origemPai: parentOrigin(), raizProjeto: target.root, limiteBytes: PROJECT_LIMITS.diagramBytes,
            validarAcesso(caminhos) {
              if (disposed || revoked) throw new EdicaoInvalida('a sessão do diagrama foi revogada');
              try { target.validate(caminhos); }
              catch { throw new EdicaoInvalida('acesso ao diagrama ou scripts bloqueado: reabra a raiz do projeto'); }
            },
          },
        });
        if (disposed) {
          revoked = true;
          await viewer.fechar();
          throw new ProjectError(409, 'A sessão foi encerrada.');
        }
        current = { id: randomBytes(16).toString('hex'), viewer, revoke: () => { revoked = true; } };
        return { session: current.id, url: viewer.url };
      });
    },
    close(session: string) {
      return serial(async () => {
        // A late response/close from file A must not close a newer editor B.
        if (current?.id === session) await closeCurrent();
      });
    },
    dispose() {
      disposed = true;
      return serial(async () => {
        try { await closeCurrent(); }
        finally { if (registry) rmSync(registry, { recursive: true, force: true }); }
      });
    },
  };
}
