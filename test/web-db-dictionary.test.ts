import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';

test('API do dicionário: exige a sessão, devolve Fluig e RM e recusa parâmetros estranhos, sem falar com servidor', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-db-')), root = join(home, 'project');
  mkdirSync(root, { recursive: true });
  const estado = process.env['XDG_STATE_HOME'];
  process.env['XDG_STATE_HOME'] = join(home, 'state');
  const app = await startWebApp(root, { servers: { configFile: join(home, 'servers.json') }, rm: { servers: { directory: join(home, 'cfg') } } });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); if (estado === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = estado; });
  const url = new URL(app.url);
  const headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const get = (caminho: string, comSessao = true) => fetch(url.origin + caminho, comSessao ? { headers } : {});

  for (const caminho of ['/api/db/fluig', '/api/db/rm/tables', '/api/db/rm/table?name=FLAN']) assert.equal((await get(caminho, false)).status, 401, caminho);

  const fluig = await (await get('/api/db/fluig')).json() as { tables: Array<{ n: string; c: Array<[string, string, string]>; pk: string[] }> };
  assert.equal(fluig.tables.length, 333);
  const proces = fluig.tables.find((t) => t.n === 'PROCES_WORKFLOW')!;
  assert.deepEqual(proces.pk, ['COD_EMPRESA', 'NUM_PROCES']);
  assert.ok(proces.c.some(([nome, tipo]) => nome === 'NUM_PROCES' && tipo === 'integer'));

  const rm = await (await get('/api/db/rm/tables')).json() as { tables: Array<{ nome: string; descricao: string }> };
  assert.ok(rm.tables.length > 8000);
  assert.deepEqual(rm.tables.find((t) => t.nome === 'FLAN'), { nome: 'FLAN', descricao: 'Lançamentos' });
  assert.ok(rm.tables.every((t, i) => i === 0 || rm.tables[i - 1]!.nome <= t.nome), 'ordenadas');

  const flan = await (await get('/api/db/rm/table?name=flan')).json() as { table: string; columns: string[][]; links: unknown[] };
  assert.equal(flan.table, 'FLAN');
  assert.ok(flan.columns.length > 10 && flan.columns.every((c) => c.length === 2));
  assert.ok(flan.links.length > 0);

  assert.equal((await get('/api/db/rm/table?name=NAO_EXISTE_XYZ')).status, 404);
  for (const ruim of ['/api/db/rm/table', '/api/db/rm/table?name=a%27b', '/api/db/rm/table?name=A&name=B', '/api/db/rm/table?x=1', '/api/db/fluig?x=1', '/api/db/rm/tables?x=1']) {
    assert.equal((await get(ruim)).status, 400, ruim);
  }
});
