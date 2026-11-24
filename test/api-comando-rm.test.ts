import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

/** `fluigctl api ... --rm`, como processo, contra um RM de mentira. */
async function ambiente(t: test.TestContext) {
  const recebidas: Array<{ chamada: string; autorizacao: string | undefined }> = [];
  const http = createServer((req, res) => {
    recebidas.push({ chamada: `${req.method} ${req.url}`, autorizacao: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('[{"CODCOLIGADA":1}]');
  });
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
  const home = mkdtempSync(join(tmpdir(), 'api-rm-cmd-'));
  const config = join(home, 'config', 'fluigctl'); mkdirSync(config, { recursive: true });
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/wsDataServer`;
  const rm = (prod: boolean) => ({ url, username: 'integracao', passwordEnv: 'RM_TESTE_SENHA', ...(prod ? { prod: true } : {}) });
  writeFileSync(join(config, 'rm.json'), JSON.stringify({ version: 1, rms: { 'rm-hml': rm(false), 'rm-prod': { ...rm(true), url: url.replace('127.0.0.1', 'localhost') } } }));
  t.after(() => new Promise<void>((ok) => { rmSync(home, { recursive: true, force: true }); http.closeAllConnections(); http.close(() => ok()); }));
  const rodar = (args: string[], ator: 'agente' | 'humano' = 'humano') => new Promise<{ status: number | null; out: string; err: string }>((resolve) => {
    import('node:child_process').then(({ spawn }) => {
      const p = spawn(process.execPath, [join(process.cwd(), 'dist/src/cli.js'), ...args], { env: { ...process.env, XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state'), RM_TESTE_SENHA: 'segredo', FLUIGCTL_ATOR: ator }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = '';
      p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
      p.on('close', (status) => resolve({ status, out, err }));
    });
  });
  return { rodar, recebidas };
}

test('api list --rm e show --rm: o mapa do RM, sem rede, separado do mapa do Fluig', async (t) => {
  const a = await ambiente(t);
  const l = await a.rodar(['api', 'list', '--rm']);
  assert.equal(l.status, 0, l.err);
  assert.match(l.out, /rm-consulta-executar\s+GET\s+lê\s+\/api\/framework\/v1\/consultaSQLServer\/RealizaConsulta/);
  assert.ok(!/dataset-consultar/.test(l.out));
  assert.equal(JSON.parse((await a.rodar(['api', 'show', 'rm-dataserver-criar', '--rm', '--json'])).out).efeito, 'escrita');
  assert.equal((await a.rodar(['api', 'show', 'dataset-consultar', '--rm'])).status, 2, 'um id do Fluig não existe no mapa do RM');
  assert.equal(a.recebidas.length, 0);
});

test('api call --rm lê com a credencial do RM em Basic, sem repeti-la na saída', async (t) => {
  const a = await ambiente(t);
  const r = await a.rodar(['api', 'call', 'rm-consulta-executar', '--rm', 'rm-hml', '--param', 'codigo=COD', '--param', 'coligada=1', '--param', 'aplicacao=T']);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), [{ CODCOLIGADA: 1 }]);
  assert.deepEqual(a.recebidas.map((x) => x.chamada), ['GET /api/framework/v1/consultaSQLServer/RealizaConsulta/COD/1/T']);
  assert.equal(a.recebidas[0]!.autorizacao, `Basic ${Buffer.from('integracao:segredo').toString('base64')}`);
  assert.ok(!r.out.includes('segredo') && !r.err.includes('segredo'));
  assert.equal((await a.rodar(['api', 'call', 'GET', '/x', '--rm', 'rm-hml', '--server', 'hml'])).status, 2, 'ou um ou outro');
});

test('api call --rm --dry-run não envia, e a escrita em produção do RM é da pessoa', async (t) => {
  const a = await ambiente(t);
  const dry = await a.rodar(['api', 'call', 'POST', '/rmsrestdataserver/rest/FinLanBO', '--rm', 'rm-prod', '--body', '{}', '--dry-run'], 'agente');
  assert.equal(dry.status, 0, dry.err);
  assert.match(dry.out, /ESCREVE no servidor · PRODUÇÃO/);
  assert.equal(a.recebidas.length, 0);
  const agente = await a.rodar(['api', 'call', 'POST', '/rmsrestdataserver/rest/FinLanBO', '--rm', 'rm-prod', '--body', '{}'], 'agente');
  assert.equal(agente.status, 5, 'o portão do agente reconhece o RM de produção');
  assert.match(agente.err, /é da pessoa/);
  const humanoSemTerminal = await a.rodar(['api', 'call', 'POST', '/rmsrestdataserver/rest/FinLanBO', '--rm', 'rm-prod', '--body', '{}'], 'humano');
  assert.equal(humanoSemTerminal.status, 5, humanoSemTerminal.err);
  assert.equal(a.recebidas.length, 0, 'nada saiu para o RM de produção');
  // Ler em produção é livre, e escrever fora de produção também.
  assert.equal((await a.rodar(['api', 'call', 'GET', '/rmsrestdataserver/rest/FinLanBO', '--rm', 'rm-prod'], 'agente')).status, 0);
  assert.equal((await a.rodar(['api', 'call', 'POST', '/rmsrestdataserver/rest/FinLanBO', '--rm', 'rm-hml', '--body', '{}'])).status, 0);
});
