import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startWebApp } from '../src/web/server.js';

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'web-alt-')), root = join(home, 'project');
  mkdirSync(join(root, 'datasets'), { recursive: true });
  writeFileSync(join(root, 'datasets', 'dsA.js'), 'a\n');
  writeFileSync(join(root, 'datasets', 'dsB.js'), 'b\n');
  const app = await startWebApp(root, {
    servers: { configFile: join(home, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const contexto = async () => ({ 'x-fluigctl-context': (await (await fetch(url.origin + '/api/context', { headers })).json()).revision as string });
  const consultar = async () => (await fetch(url.origin + '/api/alteracoes', { headers: { ...headers, ...(await contexto()) } })).json() as Promise<{ assinatura: string; desde: string; truncado: boolean; mudancas: Array<{ path: string; estado: string; sig: string }> }>;
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  return { root, consultar, url, headers };
}

test('alterações no disco: a base é a primeira consulta; depois vêm novo, alterado e removido, e a assinatura muda só quando algo muda', async (t) => {
  const h = await fixture(t);
  const base = await h.consultar();
  assert.deepEqual(base.mudancas, [], 'a primeira consulta fixa a base');
  assert.equal((await h.consultar()).assinatura, base.assinatura, 'sem mudança a assinatura é a mesma');

  writeFileSync(join(h.root, 'datasets', 'dsC.js'), 'novo\n');
  writeFileSync(join(h.root, 'datasets', 'dsA.js'), 'alterado, maior\n');
  unlinkSync(join(h.root, 'datasets', 'dsB.js'));
  const depois = await h.consultar();
  assert.deepEqual(depois.mudancas.map((m) => [m.path, m.estado]), [['datasets/dsA.js', 'alterado'], ['datasets/dsB.js', 'removido'], ['datasets/dsC.js', 'novo']]);
  assert.notEqual(depois.assinatura, base.assinatura);
  assert.equal(depois.desde, base.desde);

  // Mesma assinatura enquanto nada muda de novo; mudar só a data do arquivo também conta.
  assert.equal((await h.consultar()).assinatura, depois.assinatura);
  utimesSync(join(h.root, 'datasets', 'dsA.js'), new Date(), new Date(Date.now() + 60_000));
  const sig = (await h.consultar()).mudancas.find((m) => m.path === 'datasets/dsA.js')!.sig;
  assert.notEqual(sig, depois.mudancas.find((m) => m.path === 'datasets/dsA.js')!.sig);

});

test('alterações no disco: não segue links, não lista o que a árvore esconde e exige sessão e contexto', async (t) => {
  const h = await fixture(t);
  await h.consultar();
  mkdirSync(join(h.root, 'node_modules'), { recursive: true });
  mkdirSync(join(h.root, '.git'), { recursive: true });
  writeFileSync(join(h.root, 'node_modules', 'x.js'), 'x');
  writeFileSync(join(h.root, '.git', 'HEAD'), 'x');
  writeFileSync(join(h.root, 'servers.json'), '{}');
  writeFileSync(join(h.root, '.env'), 'x');
  symlinkSync('/etc/hostname', join(h.root, 'datasets', 'link.js'));
  assert.deepEqual((await h.consultar()).mudancas, []);
  assert.equal((await fetch(h.url.origin + '/api/alteracoes', { headers: { ...h.headers, 'x-fluigctl-context': 'a'.repeat(32) } })).status, 409, 'contexto que não é mais o ativo');
  assert.equal((await fetch(h.url.origin + '/api/alteracoes')).status, 401);
  assert.equal((await fetch(h.url.origin + '/api/alteracoes?x=1', { headers: h.headers })).status, 400);
});
