import { cpSync, mkdirSync } from 'node:fs';

// Compiled location: dist/scripts. Both build and test use the same packaged assets.
const destination = new URL('../src/web/assets/', import.meta.url);
mkdirSync(destination, { recursive: true });
for (const file of ['index.html', 'app.js', 'app.css', 'rm.js', 'sql.js', 'diag.js', 'atividade.js', 'alteracoes.js', 'processos.js', 'pendentes.js', 'apis.js', 'para-agente.js', 'sim.js', 'import.js', 'workbench.js', 'operations.js', 'folders.js', 'source.js', 'artifacts.js']) {
  cpSync(new URL(`../../src/web/assets/${file}`, import.meta.url), new URL(file, destination));
}
