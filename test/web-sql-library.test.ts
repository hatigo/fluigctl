import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ErroConsultaFluig, type OpcoesConsultaFluig } from '../src/fluig/consulta-sql.js';
import { caminhoDaConsulta, lerConsulta, serializarConsulta } from '../src/web/sql-library.js';
import { startWebApp } from '../src/web/server.js';

type Consulta = (o: OpcoesConsultaFluig) => Promise<never>;

async function fixture(t: test.TestContext, query?: Consulta) {
  const home = mkdtempSync(join(tmpdir(), 'web-sql-lib-')), root = join(home, 'project'), config = join(home, 'config'), historico = join(home, 'historico');
  mkdirSync(root, { recursive: true });
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } },
    sqlHistory: { directory: historico },
    fluigSql: { query: query ?? (async () => ({ colunas: ['A'], linhas: [{ A: '1' }, { A: '2' }], total: 2, truncado: false, tempoMs: 7 }) as never), install: async () => ({ acao: 'create', jaIgual: false }) },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (caminho: string, corpo: unknown, extra: Record<string, string> = {}, cab: Record<string, string> = { origin: url.origin }) => fetch(url.origin + caminho, { method: 'POST', headers: { ...headers, ...cab, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  const get = (caminho: string) => fetch(url.origin + caminho, { headers });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const contexto = async () => ({ 'x-fluigctl-context': (await (await get('/api/context')).json()).revision as string });
  async function cadastrar(nome: string, prod = false) {
    const lista = await (await get('/api/servers')).json();
    const r = await post('/api/servers/save', { revision: lista.revision, mode: 'create', name: nome, host: `${nome}.exemplo`, port: 8080, ssl: false, username: 'u', password: 'senha-fake', prod });
    assert.equal(r.status, 200, await r.clone().text());
    return (await (await get('/api/servers')).json()) as { revision: string };
  }
  return { post, get, root, historico, contexto, cadastrar, origin: url.origin };
}

test('nomes e arquivo: o caminho é consultas/[pasta/]nome.sql, o cabeçalho de base vai e volta, e nome ruim é recusado', () => {
  assert.equal(caminhoDaConsulta('Processos ativos', undefined), 'consultas/Processos ativos.sql');
  assert.equal(caminhoDaConsulta('Naturezas', 'Reembolso'), 'consultas/Reembolso/Naturezas.sql');
  assert.equal(caminhoDaConsulta('çã é', ''), 'consultas/çã é.sql');
  for (const ruim of ['', '.oculto', ' espaço', 'espaço ', 'ponto.', 'a/b', 'a\\b', '../x', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a|b', 'a\u0000b', 'a\nb', 'x'.repeat(81)]) {
    assert.throws(() => caminhoDaConsulta(ruim, undefined), /Nome inválido/, JSON.stringify(ruim));
  }
  assert.throws(() => caminhoDaConsulta('ok', 'a/b'), /Pasta inválida/);
  assert.throws(() => caminhoDaConsulta('ok', '..'), /Pasta inválida/);
  const arquivo = serializarConsulta('fluig', 'SELECT 1\r\nFROM T   \n\n');
  assert.equal(arquivo, '-- base: fluig\n\nSELECT 1\nFROM T\n');
  assert.deepEqual(lerConsulta(arquivo), { base: 'fluig', sql: 'SELECT 1\nFROM T' });
  assert.deepEqual(lerConsulta('SELECT 2\n'), { base: null, sql: 'SELECT 2' }, 'um .sql à mão, sem cabeçalho, também abre');
  assert.deepEqual(lerConsulta('-- base: rm\r\n\r\nSELECT 3'), { base: 'rm', sql: 'SELECT 3' });
  assert.deepEqual(lerConsulta('-- base: oracle\nSELECT 4'), { base: null, sql: '-- base: oracle\nSELECT 4' }, 'base que não existe não é cabeçalho');
});

test('histórico: grava o que o servidor executou, do mais novo ao mais antigo, com a falha e sem o que não executou', async (t) => {
  let modo: 'ok' | 'falha' | 'instalar' = 'ok';
  const h = await fixture(t, async (o) => {
    if (modo === 'instalar') throw new ErroConsultaFluig('o dataset dsFluigctlSql não está instalado em x', 3);
    if (modo === 'falha') throw new ErroConsultaFluig('Invalid object name X', 7);
    return { colunas: ['A'], linhas: [{ A: o.sql }], total: 1, truncado: false, tempoMs: 5 } as never;
  });
  const lista = await h.cadastrar('hml'), ctx = await h.contexto();
  const roda = (sql: string) => h.post('/api/fluig/sql/run', { server: 'hml', revision: lista.revision, sql }, ctx);
  assert.deepEqual((await (await h.post('/api/sql/history', {}, ctx)).json()).entries, []);
  assert.equal((await roda('SELECT 1 AS A')).status, 200);
  modo = 'falha';
  assert.notEqual((await roda('SELECT * FROM X')).status, 200);
  modo = 'instalar';
  assert.equal((await (await roda('SELECT 3')).json()).needsInstall, true);
  modo = 'ok';
  assert.equal((await roda('SELECT 4 AS A')).status, 200);
  const { entries } = await (await h.post('/api/sql/history', {}, ctx)).json() as { entries: Array<Record<string, unknown>> };
  assert.deepEqual(entries.map((e) => [e['sql'], e['ok'], e['rows'], e['base'], e['server']]), [['SELECT 4 AS A', true, 1, 'fluig', 'hml'], ['SELECT * FROM X', false, undefined, 'fluig', 'hml'], ['SELECT 1 AS A', true, 1, 'fluig', 'hml']], 'o que pediu instalação não entra');
  assert.match(String(entries[1]!['message']), /\S/);
  assert.ok(entries.every((e) => typeof e['at'] === 'string' && !JSON.stringify(e).includes('senha-fake')));
  // privado: pasta 700, arquivo 600, fora do projeto
  assert.equal(statSync(h.historico).mode & 0o777, 0o700);
  assert.equal(statSync(join(h.historico, 'history.jsonl')).mode & 0o777, 0o600);
  assert.ok(!existsSync(join(h.root, 'sql-history')));
  // limpar
  assert.deepEqual((await (await h.post('/api/sql/history/clear', {}, ctx)).json()).entries, []);
  assert.deepEqual((await (await h.post('/api/sql/history', {}, ctx)).json()).entries, []);
});

test('histórico: a consulta em produção (só leitura) entra como as outras; SQL gigante é guardado cortado e marcado', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('producao', true);
  const l2 = await h.cadastrar('hml'), ctx = await h.contexto();
  const r = await (await h.post('/api/fluig/sql/run', { server: 'producao', revision: l2.revision, sql: 'SELECT 1' }, ctx)).json();
  assert.equal(r.blocked, false);
  assert.equal((await (await h.post('/api/sql/history', {}, ctx)).json()).entries.length, 1, 'rodou em produção: entra no histórico');
  const grande = `SELECT '${'x'.repeat(30_000)}'`;
  assert.equal((await h.post('/api/fluig/sql/run', { server: 'hml', revision: l2.revision, sql: grande }, ctx)).status, 200);
  const e = (await (await h.post('/api/sql/history', {}, ctx)).json()).entries[0];
  assert.equal(e.sql.length, 20_000);
  assert.equal(e.truncated, true);
});

test('consultas salvas: criar, listar, abrir, salvar por cima com a revisão, e recusar nome repetido e revisão velha', async (t) => {
  const h = await fixture(t), ctx = await h.contexto();
  assert.deepEqual(await (await h.post('/api/sql/saved/list', {}, ctx)).json(), { items: [], truncated: false }, 'sem a pasta consultas/ ainda');
  const a = await h.post('/api/sql/saved/save', { name: 'Processos ativos', base: 'fluig', sql: 'SELECT COUNT(*) FROM PROCES_WORKFLOW\r\n' }, ctx);
  assert.equal(a.status, 200, await a.clone().text());
  const criada = await a.json();
  assert.equal(criada.created, true);
  assert.equal(criada.path, 'consultas/Processos ativos.sql');
  assert.equal(readFileSync(join(h.root, 'consultas', 'Processos ativos.sql'), 'utf8'), '-- base: fluig\n\nSELECT COUNT(*) FROM PROCES_WORKFLOW\n');
  assert.equal((await h.post('/api/sql/saved/save', { name: 'Naturezas', folder: 'Reembolso', base: 'rm', sql: 'SELECT 1' }, ctx)).status, 200);
  const lista = await (await h.post('/api/sql/saved/list', {}, ctx)).json();
  assert.deepEqual(lista.items, [{ path: 'consultas/Processos ativos.sql', name: 'Processos ativos', folder: '' }, { path: 'consultas/Reembolso/Naturezas.sql', name: 'Naturezas', folder: 'Reembolso' }]);
  const aberta = await (await h.post('/api/sql/saved/read', { path: 'consultas/Processos ativos.sql' }, ctx)).json();
  assert.deepEqual({ base: aberta.base, sql: aberta.sql, path: aberta.path }, { base: 'fluig', sql: 'SELECT COUNT(*) FROM PROCES_WORKFLOW', path: 'consultas/Processos ativos.sql' }, 'o cabeçalho não vai para o editor');
  // nome repetido: recusa e não toca no arquivo
  const repetida = await h.post('/api/sql/saved/save', { name: 'Processos ativos', base: 'fluig', sql: 'SELECT 999' }, ctx);
  assert.equal(repetida.status, 409);
  assert.match((await repetida.json()).error, /Já existe uma consulta com esse nome/);
  assert.match(readFileSync(join(h.root, 'consultas', 'Processos ativos.sql'), 'utf8'), /COUNT\(\*\)/);
  // salvar por cima com a revisão que abriu
  const por = await h.post('/api/sql/saved/save', { path: aberta.path, revision: aberta.revision, base: 'fluig', sql: 'SELECT COUNT(*) AS TOTAL FROM PROCES_WORKFLOW' }, ctx);
  assert.equal(por.status, 200, await por.clone().text());
  assert.equal((await por.json()).created, false);
  // a revisão velha não vale mais
  const velha = await h.post('/api/sql/saved/save', { path: aberta.path, revision: aberta.revision, base: 'fluig', sql: 'SELECT 0' }, ctx);
  assert.equal(velha.status, 409);
  assert.match(readFileSync(join(h.root, 'consultas', 'Processos ativos.sql'), 'utf8'), /AS TOTAL/);
});

test('consultas salvas: nome e pasta ruins, campo extra, SQL vazio ou grande, caminho de fora e base errada são recusados sem gravar nada', async (t) => {
  const h = await fixture(t), ctx = await h.contexto();
  const salva = (corpo: unknown) => h.post('/api/sql/saved/save', corpo, ctx);
  for (const [corpo, status] of [
    [{ name: '../fora', base: 'rm', sql: 'SELECT 1' }, 422], [{ name: 'a/b', base: 'rm', sql: 'SELECT 1' }, 422], [{ name: '.x', base: 'rm', sql: 'SELECT 1' }, 422], [{ name: 'ok', folder: 'a/b', base: 'rm', sql: 'SELECT 1' }, 422],
    [{ name: 'ok', folder: '..', base: 'rm', sql: 'SELECT 1' }, 422], [{ name: 'ok', base: 'oracle', sql: 'SELECT 1' }, 400], [{ name: 'ok', base: 'rm', sql: '   ' }, 400], [{ name: 'ok', base: 'rm', sql: 'x'.repeat(100_001) }, 400],
    [{ name: 'ok', base: 'rm', sql: 'SELECT 1', extra: 1 }, 400], [{ name: 7, base: 'rm', sql: 'SELECT 1' }, 422], [{ path: 'datasets/dsX.js', revision: 'a'.repeat(64), base: 'rm', sql: 'SELECT 1' }, 400],
    [{ path: '../x.sql', revision: 'a'.repeat(64), base: 'rm', sql: 'SELECT 1' }, 400], [{ path: 'consultas/x.sql', base: 'rm', sql: 'SELECT 1' }, 400],
  ] as const) {
    const r = await salva(corpo);
    assert.equal(r.status, status, `${JSON.stringify(corpo).slice(0, 80)} → ${r.status} ${await r.text()}`);
  }
  assert.equal(existsSync(join(h.root, 'consultas')), false, 'nada foi criado');
  for (const caminho of ['datasets/dsX.js', '/etc/passwd', 'consultas/a/b/c.sql', 'consultas/x.js', 7]) {
    assert.equal((await h.post('/api/sql/saved/read', { path: caminho }, ctx)).status, 422, String(caminho));
  }
  assert.equal((await h.post('/api/sql/saved/read', { path: 'consultas/../x.sql' }, ctx)).status, 403, 'o ".." passa no formato e é barrado pela trava do projeto');
  assert.equal((await h.post('/api/sql/saved/read', { path: 'consultas/nao-existe.sql' }, ctx)).status >= 400, true);
});

test('consultas salvas: a pasta consultas/ como link simbólico não leva a gravação para fora do projeto', async (t) => {
  const h = await fixture(t), ctx = await h.contexto();
  const fora = mkdtempSync(join(tmpdir(), 'web-sql-fora-'));
  t.after(() => rmSync(fora, { recursive: true, force: true }));
  symlinkSync(fora, join(h.root, 'consultas'));
  const r = await h.post('/api/sql/saved/save', { name: 'x', base: 'rm', sql: 'SELECT 1' }, ctx);
  assert.ok(r.status >= 400, `status ${r.status}`);
  assert.equal(existsSync(join(fora, 'x.sql')), false);
  assert.deepEqual(readdirOrEmpty(fora), []);
});
const readdirOrEmpty = (p: string): string[] => { try { return readdirSync(p); } catch { return []; } };

test('as rotas exigem a sessão e a origem desta página', async (t) => {
  const h = await fixture(t), ctx = await h.contexto();
  for (const rota of ['/api/sql/history', '/api/sql/history/clear', '/api/sql/saved/list', '/api/sql/saved/read', '/api/sql/saved/save']) {
    const semOrigem = await h.post(rota, {}, ctx, {});
    assert.equal(semOrigem.status, 403, `${rota} sem origem`);
    const outraOrigem = await h.post(rota, {}, ctx, { origin: 'http://evil.example' });
    assert.equal(outraOrigem.status, 403, `${rota} com outra origem`);
    const semSessao = await fetch(h.origin + rota, { method: 'POST', headers: { origin: h.origin, 'content-type': 'application/json', ...ctx }, body: '{}' });
    assert.equal(semSessao.status, 401, `${rota} sem sessão`);
  }
});
