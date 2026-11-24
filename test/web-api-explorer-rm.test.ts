import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { baseRest } from '../src/rm/api-cliente.js';
import { efeitoDaRequisicaoRm } from '../src/rm/api-catalogo.js';
import type { RequisicaoMontada } from '../src/fluig/api-cliente.js';
import { startWebApp } from '../src/web/server.js';

const SENHA = 'senha-do-rm-123';

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'web-apis-rm-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(root, { recursive: true });
  const enviadas: Array<{ montada: RequisicaoMontada; senha: string; url: string; usuario: string }> = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config, probe: async () => ({ ok: true, consultas: 0 }) } },
    apisRm: {
      executarRm: async (rm, senha, montada) => {
        enviadas.push({ montada, senha, url: rm.url, usuario: rm.username });
        return { status: 200, statusTexto: 'OK', ms: 5, cabecalhos: { 'content-type': 'application/json' }, tipo: 'application/json', corpo: '[{"A":1}]', bytes: 9, cortado: false, binario: false };
      },
    },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (caminho: string, corpo: unknown, extra: Record<string, string> = {}) => fetch(url.origin + caminho, { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  const get = (caminho: string) => fetch(url.origin + caminho, { headers });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const contexto = async () => ({ 'x-fluigctl-context': (await (await get('/api/context')).json()).revision as string });
  async function cadastrar(nome: string, prod = false) {
    const lista = await (await get('/api/rm/servers')).json();
    const r = await post('/api/rm/servers/save', { revision: lista.revision, mode: 'create', name: nome, url: `http://${nome}.exemplo:8051/wsDataServer`, username: 'integracao', password: SENHA, prod });
    assert.equal(r.status, 200, await r.clone().text());
    return (await (await get('/api/rm/servers')).json()) as { revision: string };
  }
  return { post, get, contexto, cadastrar, enviadas, origin: url.origin };
}

test('a base REST do RM é a do wsDataServer sem o /wsDataServer, e o prefixo de instalação fica', () => {
  assert.equal(baseRest({ url: 'http://rm.exemplo:8051/wsDataServer', username: 'u', passwordEnv: 'X' }), 'http://rm.exemplo:8051');
  assert.equal(baseRest({ url: 'https://rm.exemplo/corpore/wsDataServer/', username: 'u', passwordEnv: 'X' }), 'https://rm.exemplo/corpore');
});

test('o efeito das chamadas ao RM: a consulta lê, o DataServer escreve fora do GET, e o desconhecido vale pelo método', () => {
  assert.equal(efeitoDaRequisicaoRm('GET', '/api/framework/v1/consultaSQLServer/RealizaConsulta/COD/1/T'), 'leitura');
  assert.equal(efeitoDaRequisicaoRm('GET', '/rmsrestdataserver/rest/FinLanBO'), 'leitura');
  assert.equal(efeitoDaRequisicaoRm('POST', '/rmsrestdataserver/rest/FinLanBO'), 'escrita');
  assert.equal(efeitoDaRequisicaoRm('DELETE', '/rmsrestdataserver/rest/FinLanBO/1;2'), 'escrita');
  assert.equal(efeitoDaRequisicaoRm('POST', '/api/qualquer/coisa'), 'escrita');
  assert.equal(efeitoDaRequisicaoRm('GET', '/api/qualquer/coisa'), 'leitura');
});

test('o mapa do RM sai pela tela e exige a sessão', async (t) => {
  const h = await fixture(t);
  const r = await (await h.get('/api/rm/apis/catalogo')).json();
  assert.ok(r.entradas.some((e: { id: string }) => e.id === 'rm-consulta-executar'));
  assert.ok(!r.entradas.some((e: { id: string }) => e.id === 'dataset-consultar'), 'não mistura o mapa do Fluig');
  assert.equal((await fetch(h.origin + '/api/rm/apis/catalogo')).status, 401);
});

test('uma leitura sai para a API REST do RM com a credencial do servidor local, e a senha nunca volta', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('rm-hml');
  const r = await h.post('/api/rm/apis/chamar', { server: 'rm-hml', revision: lista.revision, metodo: 'GET', caminho: '/api/framework/v1/consultaSQLServer/RealizaConsulta/COD/1/T', query: [['parameters', 'CODCOLIGADA=1']] }, await h.contexto());
  assert.equal(r.status, 200, await r.clone().text());
  const corpo = await r.json();
  assert.equal(corpo.blocked, false);
  assert.equal(corpo.requisicao.efeito, 'leitura');
  assert.equal(corpo.requisicao.url, 'http://rm-hml.exemplo:8051/api/framework/v1/consultaSQLServer/RealizaConsulta/COD/1/T?parameters=CODCOLIGADA%3D1');
  assert.equal(h.enviadas.length, 1);
  assert.equal(h.enviadas[0]!.senha, SENHA);
  assert.ok(!JSON.stringify(corpo).includes(SENHA));
});

test('escrever fora de produção sai; em produção a tela não escreve e nada é enviado', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('rm-hml');
  const lista = await h.cadastrar('rm-producao', true);
  const escrita = { metodo: 'POST', caminho: '/rmsrestdataserver/rest/FinLanBO', corpo: '{"a":1}' };
  const livre = await (await h.post('/api/rm/apis/chamar', { server: 'rm-hml', revision: lista.revision, ...escrita }, await h.contexto())).json();
  assert.equal(livre.blocked, false);
  assert.equal(livre.requisicao.efeito, 'escrita');
  const antes = h.enviadas.length;
  const prod = await (await h.post('/api/rm/apis/chamar', { server: 'rm-producao', revision: lista.revision, ...escrita }, await h.contexto())).json();
  assert.equal(prod.blocked, true);
  assert.match(prod.message, /produção/);
  assert.match(prod.command, /^fluigctl api call POST '\/rmsrestdataserver\/rest\/FinLanBO' --rm rm-producao --body-file corpo\.txt$/);
  assert.equal(h.enviadas.length, antes, 'nada saiu para produção');
  // Ler em produção continua livre.
  const leitura = await (await h.post('/api/rm/apis/chamar', { server: 'rm-producao', revision: lista.revision, metodo: 'GET', caminho: '/rmsrestdataserver/rest/FinLanBO' }, await h.contexto())).json();
  assert.equal(leitura.blocked, false);
});

test('o caminho não sai da conexão RM', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('rm-hml');
  for (const caminho of ['//outro.exemplo/x', 'http://outro.exemplo/x', '/api/../x', 'api/sem-barra']) {
    const r = await h.post('/api/rm/apis/chamar', { server: 'rm-hml', revision: lista.revision, metodo: 'GET', caminho }, await h.contexto());
    assert.equal(r.status, 400, caminho);
  }
  assert.equal(h.enviadas.length, 0);
});
