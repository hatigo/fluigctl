import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import type { Server } from '../src/config.js';
import { executarRequisicao, montarRequisicao } from '../src/fluig/api-cliente.js';

const servidor = (extra: Partial<Server> = {}): Server => ({ host: 'fluig.exemplo', port: 8080, ssl: false, username: 'u', passwordEnv: 'X', companyId: 1, ...extra } as Server);
const monta = (metodo: string, caminho: string, extra: Record<string, unknown> = {}) => montarRequisicao(servidor(), { metodo, caminho, ...extra });

test('monta a chamada só para o endereço da conexão', () => {
  const m = monta('get', '/process-management/api/v2/requests', { query: [['processInstanceId', '14693'], ['expand', 'formFields']] });
  assert.equal(m.url, 'http://fluig.exemplo:8080/process-management/api/v2/requests?processInstanceId=14693&expand=formFields');
  assert.equal(m.metodo, 'GET');
  assert.equal(m.efeito, 'leitura');
  assert.equal(m.corpo, undefined);
  assert.match(m.cabecalhos['Accept']!, /json/);
});

test('recusa caminho que sai da conexão ou engana o caminho', () => {
  for (const c of ['http://outro.com/x', '//outro.com/x', 'x', '/\\outro.com', '/a b', '/a/../b', '/a/%2e%2e/b', '/a/%2E/b', '/a%2f..%2fb/c', '/x#y', '/%', '/javascript:alert(1)', '/a\nb']) {
    assert.throws(() => monta('GET', c), /fluigctl|caminho|conexão|codificação/i, c);
  }
});

test('recusa método fora da lista, cabeçalho da sessão e quebra de linha', () => {
  assert.throws(() => monta('TRACE', '/x'), /não é aceito/);
  assert.throws(() => monta('GET', '/x', { cabecalhos: { Cookie: 'a=b' } }), /é do fluigctl/);
  assert.throws(() => monta('GET', '/x', { cabecalhos: { host: 'outro' } }), /é do fluigctl/);
  assert.throws(() => monta('GET', '/x', { cabecalhos: { 'X-A': 'a\r\nCookie: b' } }), /quebra de linha/);
  assert.throws(() => monta('GET', '/x', { cabecalhos: { 'X A': 'a' } }), /nome de cabeçalho inválido/);
  assert.throws(() => monta('GET', '/x', { corpo: '{}' }), /não leva corpo/);
  assert.throws(() => monta('POST', '/x', { corpo: 'x'.repeat(1024 * 1024 + 1) }), /1 MB/);
});

test('o Content-Type sai do corpo, e o efeito de POST fora do mapa é escrita', () => {
  assert.equal(monta('POST', '/x', { corpo: '{"a":1}' }).cabecalhos['Content-Type'], 'application/json');
  assert.match(monta('POST', '/x', { corpo: '<a/>' }).cabecalhos['Content-Type']!, /^text\/xml/);
  assert.equal(monta('POST', '/x', { corpo: '{}', cabecalhos: { 'content-type': 'application/x-foo' } }).cabecalhos['content-type'], 'application/x-foo');
  assert.equal(monta('POST', '/x', { corpo: '{}' }).efeito, 'escrita');
  assert.equal(monta('POST', '/api/public/ecm/dataset/datasets', { corpo: '{}' }).efeito, 'leitura');
});

test('?wsdl sai sem valor, e a query do caminho se junta à lista', () => {
  assert.equal(monta('GET', '/webdesk/ECMDatasetService', { query: [['wsdl', '']] }).alvo, '/webdesk/ECMDatasetService?wsdl');
  assert.equal(monta('GET', '/x?a=1', { query: [['b', 'c d']] }).alvo, '/x?a=1&b=c%20d');
});

async function fluigDeMentira(t: test.TestContext, resposta: (req: IncomingMessage, corpo: string) => { status?: number; tipo?: string; corpo: string | Buffer; extra?: Record<string, string | string[]> }) {
  const recebidas: Array<{ metodo: string | undefined; url: string | undefined; cookie: string | undefined; tipo: string | undefined; corpo: string }> = [];
  const http = createServer((req, res) => {
    const partes: Buffer[] = [];
    req.on('data', (p: Buffer) => partes.push(p));
    req.on('end', () => {
      const corpo = Buffer.concat(partes).toString();
      if (req.url === '/portal/api/servlet/login.do') { res.writeHead(200, { 'set-cookie': ['JSESSIONID=abc; Path=/; HttpOnly'] }); res.end('ok'); return; }
      recebidas.push({ metodo: req.method, url: req.url, cookie: req.headers.cookie, tipo: req.headers['content-type'], corpo });
      const r = resposta(req, corpo);
      res.writeHead(r.status ?? 200, { 'content-type': r.tipo ?? 'application/json', 'set-cookie': ['OUTRA=1; Path=/'], ...(r.extra ?? {}) });
      res.end(r.corpo);
    });
  });
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
  t.after(() => new Promise<void>((ok) => { http.closeAllConnections(); http.close(() => ok()); }));
  return { server: servidor({ host: '127.0.0.1', port: (http.address() as AddressInfo).port }), recebidas };
}

test('envia com a sessão da conexão e nunca devolve o cookie', async (t) => {
  const f = await fluigDeMentira(t, (_req, corpo) => ({ corpo: JSON.stringify({ eco: corpo }) }));
  const m = montarRequisicao(f.server, { metodo: 'POST', caminho: '/x/y', query: [['a', '1']], corpo: '{"k":"v"}' });
  const r = await executarRequisicao(f.server, 'senha', m);
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.corpo), { eco: '{"k":"v"}' });
  assert.deepEqual(f.recebidas.map((x) => [x.metodo, x.url, x.cookie, x.tipo]), [['POST', '/x/y?a=1', 'JSESSIONID=abc', 'application/json']]);
  assert.ok(!('set-cookie' in r.cabecalhos));
  assert.ok(!JSON.stringify(r).includes('JSESSIONID'));
});

test('devolve o erro HTTP como resposta (não como falha) e não segue redirecionamento', async (t) => {
  const f = await fluigDeMentira(t, (req) => (req.url === '/redir' ? { status: 302, corpo: '', extra: { location: 'http://outro.exemplo/' } } : { status: 500, corpo: '{"content":"ERROR","message":{"message":"quebrou"}}' }));
  const e = await executarRequisicao(f.server, 's', monta2(f.server, '/erro'));
  assert.equal(e.status, 500);
  assert.match(e.corpo, /quebrou/);
  const r = await executarRequisicao(f.server, 's', monta2(f.server, '/redir'));
  assert.equal(r.status, 302);
  assert.equal(r.cabecalhos['location'], 'http://outro.exemplo/');
  assert.equal(f.recebidas.length, 2, 'não foi atrás do redirecionamento');
});
const monta2 = (s: Server, caminho: string) => montarRequisicao(s, { metodo: 'GET', caminho });

test('corta a resposta em 2 MB e não mostra conteúdo binário', async (t) => {
  const f = await fluigDeMentira(t, (req) => (req.url === '/bin' ? { tipo: 'application/octet-stream', corpo: Buffer.from([0, 1, 2, 3]) } : { tipo: 'text/plain', corpo: 'a'.repeat(3 * 1024 * 1024) }));
  const grande = await executarRequisicao(f.server, 's', monta2(f.server, '/grande'));
  assert.equal(grande.cortado, true);
  assert.equal(grande.corpo.length, 2 * 1024 * 1024);
  const bin = await executarRequisicao(f.server, 's', monta2(f.server, '/bin'));
  assert.deepEqual([bin.binario, bin.corpo, bin.bytes], [true, '', 4]);
});

test('estoura o tempo com mensagem clara', async (t) => {
  const f = await fluigDeMentira(t, () => ({ corpo: '' }));
  const http = createServer(() => { /* nunca responde */ });
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
  t.after(() => new Promise<void>((ok) => { http.closeAllConnections(); http.close(() => ok()); }));
  void f;
  await assert.rejects(executarRequisicao(servidor({ host: '127.0.0.1', port: (http.address() as AddressInfo).port }), 's', monta2(servidor(), '/x'), { tempoMs: 150 }), /não respondeu em 0 s|não respondeu/i);
});
