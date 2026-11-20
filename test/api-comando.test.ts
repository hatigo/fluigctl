import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

/** O comando de verdade, como processo, contra um Fluig de mentira. */
async function ambiente(t: test.TestContext) {
  const recebidas: string[] = [];
  const http = createServer((req, res) => {
    if (req.url === '/portal/api/servlet/login.do') { res.writeHead(200, { 'set-cookie': 'JSESSIONID=abc; Path=/' }); res.end('ok'); return; }
    recebidas.push(`${req.method} ${req.url}`);
    res.writeHead(req.url?.startsWith('/erro') ? 500 : 200, { 'content-type': 'application/json' });
    res.end('{"content":"OK","valor":[1,2]}');
  });
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
  const home = mkdtempSync(join(tmpdir(), 'api-cmd-'));
  const config = join(home, 'config', 'fluigctl'); mkdirSync(config, { recursive: true });
  const porta = (http.address() as AddressInfo).port;
  const servidor = (prod: boolean) => ({ host: '127.0.0.1', port: porta, ssl: false, username: 'u', passwordEnv: 'FLUIG_TESTE_SENHA', companyId: 1, ...(prod ? { prod: true } : {}) });
  writeFileSync(join(config, 'servers.json'), JSON.stringify({ servers: { hml: servidor(false), prod: servidor(true) } }));
  t.after(() => new Promise<void>((ok) => { rmSync(home, { recursive: true, force: true }); http.closeAllConnections(); http.close(() => ok()); }));
  const rodar = (args: string[], ator: 'agente' | 'humano' = 'humano') => new Promise<{ status: number | null; out: string; err: string }>((resolve) => {
    // O processo precisa rodar fora do laço de eventos que atende o Fluig de mentira.
    import('node:child_process').then(({ spawn }) => {
      const p = spawn(process.execPath, [join(process.cwd(), 'dist/src/cli.js'), ...args], { env: { ...process.env, XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state'), FLUIG_TESTE_SENHA: 'segredo', FLUIGCTL_ATOR: ator }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = '';
      p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
      p.on('close', (status) => resolve({ status, out, err }));
    });
  });
  return { rodar, recebidas };
}

test('api list e show: o mapa, sem rede', async (t) => {
  const a = await ambiente(t);
  const l = await a.rodar(['api', 'list', '--grupo', 'dataset']);
  assert.equal(l.status, 0, l.err);
  assert.match(l.out, /dataset-consultar\s+POST\s+lê\s+\/api\/public\/ecm\/dataset\/datasets/);
  assert.ok(!/solicitacao-abrir/.test(l.out));
  const s = await a.rodar(['api', 'show', 'solicitacao-abrir', '--json']);
  assert.equal(JSON.parse(s.out).efeito, 'escrita');
  assert.equal((await a.rodar(['api', 'show', 'nao-existe'])).status, 2);
  assert.equal(a.recebidas.length, 0);
});

test('api call lê com a sessão da conexão e imprime a resposta formatada', async (t) => {
  const a = await ambiente(t);
  const r = await a.rodar(['api', 'call', 'GET', '/process-management/api/v2/requests', '--query', 'processInstanceId=1', '--server', 'hml']);
  assert.equal(r.status, 0, r.err);
  assert.match(r.err, /HTTP 200 OK · \d+ ms/);
  assert.deepEqual(JSON.parse(r.out), { content: 'OK', valor: [1, 2] });
  assert.deepEqual(a.recebidas, ['GET /process-management/api/v2/requests?processInstanceId=1']);
  const j = JSON.parse((await a.rodar(['api', 'call', 'sessao-ping', '--server', 'hml', '--json'])).out);
  assert.equal(j.status, 200);
  assert.ok(!JSON.stringify(j).includes('JSESSIONID'));
});

test('HTTP de erro sai com código 7; --dry-run não envia; parâmetro faltando é recusado', async (t) => {
  const a = await ambiente(t);
  assert.equal((await a.rodar(['api', 'call', 'GET', '/erro', '--server', 'hml'])).status, 7);
  a.recebidas.length = 0;
  const d = await a.rodar(['api', 'call', 'solicitacao-abrir', '--param', 'processId=compras', '--server', 'hml', '--body', '{"x":1}', '--dry-run']);
  assert.equal(d.status, 0, d.err);
  assert.match(d.out, /POST http:\/\/127\.0\.0\.1:\d+\/process-management\/api\/v2\/processes\/compras\/start\nESCREVE/);
  assert.ok(!d.out.includes('JSESSIONID') && !d.out.includes('segredo'));
  assert.equal(a.recebidas.length, 0);
  const f = await a.rodar(['api', 'call', 'solicitacao-abrir', '--server', 'hml', '--dry-run']);
  assert.equal(f.status, 2);
  assert.match(f.err, /falta o parâmetro \{processId\}/);
});

test('um agente não escreve em produção por api call, mas lê; a escrita em hml segue a política', async (t) => {
  const a = await ambiente(t);
  const w = await a.rodar(['api', 'call', 'POST', '/rota', '--server', 'prod', '--body', '{}'], 'agente');
  assert.equal(w.status, 5);
  assert.match(w.err, /é da pessoa/);
  assert.ok(!/fluigctl propose/.test(w.err), 'o api call não tem proposta');
  assert.equal(a.recebidas.length, 0);
  const dry = await a.rodar(['api', 'call', 'POST', '/rota', '--server', 'prod', '--body', '{}', '--dry-run'], 'agente');
  assert.equal(dry.status, 0, 'simular é permitido');
  const l = await a.rodar(['api', 'call', 'GET', '/x', '--server', 'prod'], 'agente');
  assert.equal(l.status, 0, l.err);
});

test('em produção, um humano sem terminal não escreve (a senha é digitada)', async (t) => {
  const a = await ambiente(t);
  const w = await a.rodar(['api', 'call', 'POST', '/rota', '--server', 'prod', '--body', '{}'], 'humano');
  assert.equal(w.status, 5, w.err);
  assert.equal(a.recebidas.length, 0);
});

test('o install dos datasets do fluigctl passa pelo portão do agente em produção; outra escrita, não', async (t) => {
  const a = await ambiente(t);
  // O Fluig de mentira não fala SOAP, então o install falha adiante; o que importa é que o portão (código 5, "é da pessoa") não o barrou.
  for (const c of [['sql', 'install'], ['logs', 'install']]) {
    const r = await a.rodar([...c, '--server', 'prod'], 'agente');
    assert.notEqual(r.status, 5, `${c.join(' ')}: ${r.err}`);
    assert.doesNotMatch(r.err, /é da pessoa/);
  }
  const barrada = await a.rodar(['group', 'add', 'g1', '--server', 'prod'], 'agente');
  assert.equal(barrada.status, 5, barrada.err);
  assert.match(barrada.err, /é da pessoa/);
});
