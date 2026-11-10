import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ErroFluigctl } from '../src/errors.js';
import type { ClienteRm } from '../src/rm/dataserver.js';
import { sentencasDoXml, type Sentenca } from '../src/rm/sentenca.js';
import { startWebApp } from '../src/web/server.js';

const SENHA = 'senha-secreta-do-rm-123';
const ARQUIVO = (sql = 'SELECT CODCCUSTO FROM MPRJ (NOLOCK) WHERE CODCOLIGADA = :PAR_CODCOLIGADA') =>
  `-- codigo: 00.00064.STG\n-- titulo: Minutas - centro de custo do projeto\n-- param: PAR_CODCOLIGADA System.Int16\n-- campo: CODCCUSTO System.String\n\n${sql}\n`;

function fakeRm(opcoes: { deduzCampos?: boolean } = {}) {
  const guardadas = new Map<string, { sentenca: Sentenca; xml: string }>();
  const chamadas: string[] = [];
  const execucoes: Array<{ coligada: number; aplicacao: string; codigo: string; parametros: Array<{ nome: string; valor: string }> }> = [];
  let resultadoExecucao: { colunas: string[]; linhas: Array<Record<string, unknown>>; tempoMs: number } = { colunas: ['VALOR'], linhas: [{ VALOR: 1 }, { VALOR: 2 }], tempoMs: 12 };
  let falhaExecucao: Error | undefined;
  const cliente: ClienteRm = {
    async listar(filtro) {
      chamadas.push('listar');
      return [...guardadas.values()]
        .filter(({ sentenca: s }) => filtro.prefixo === undefined || s.codigo.startsWith(filtro.prefixo))
        .map(({ sentenca: s }) => ({ coligada: s.coligada, aplicacao: s.aplicacao, codigo: s.codigo, titulo: s.titulo }));
    },
    async ler(coligada, aplicacao, codigo) {
      chamadas.push('ler');
      return guardadas.get(`${coligada};${aplicacao};${codigo}`);
    },
    async executar(coligada, aplicacao, codigo, parametros) {
      chamadas.push('executar');
      execucoes.push({ coligada, aplicacao, codigo, parametros });
      if (falhaExecucao) throw falhaExecucao;
      return resultadoExecucao;
    },
    async gravar(coligada, aplicacao, xml) {
      chamadas.push('gravar');
      const s = sentencasDoXml(xml)[0]!;
      // Como o RM real: sem lista de campos no XML, deduz do SELECT, na criação e no update (medido no rm-cetenco-hml).
      if (opcoes.deduzCampos && !xml.includes('GConsSqlCampos')) s.campos = [{ nome: 'CODCCUSTO', tipo: 'System.String' }];
      guardadas.set(`${coligada};${aplicacao};${s.codigo}`, { sentenca: s, xml });
      return `${coligada};${aplicacao};${s.codigo}`;
    },
  };
  return {
    guardadas, chamadas, cliente, execucoes,
    resultado: (valor: typeof resultadoExecucao) => { resultadoExecucao = valor; },
    falha: (erro: Error | undefined) => { falhaExecucao = erro; },
  };
}

async function fixture(t: test.TestContext, opcoes: { probe?: () => Promise<{ ok: boolean; consultas: number }>; now?: () => number; timeoutMs?: number; deduzCampos?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'web-rm-'));
  const root = join(home, 'project');
  mkdirSync(join(root, 'sentencas'), { recursive: true });
  const config = join(home, 'config');
  const rm = fakeRm({ ...(opcoes.deduzCampos ? { deduzCampos: true } : {}) });
  const sondagens: string[] = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json') },
    rm: {
      servers: { directory: config, probe: async (r, senha) => { sondagens.push(`${r.url}|${senha}`); return (opcoes.probe ?? (async () => ({ ok: true, consultas: 7 })))(); } },
      sentences: { client: () => rm.cliente, backupDirectory: join(home, 'backups'), ...(opcoes.now ? { now: opcoes.now } : {}), ...(opcoes.timeoutMs ? { timeoutMs: opcoes.timeoutMs } : {}) },
    },
  });
  const url = new URL(app.url);
  const headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (caminho: string, corpo: unknown, extra: Record<string, string> = {}) =>
    fetch(url.origin + caminho, { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  const get = (caminho: string) => fetch(url.origin + caminho, { headers });
  const contexto = async () => ({ 'x-fluigctl-context': (await (await get('/api/context')).json()).revision as string });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  return { app, root, home, config, origin: url.origin, headers, post, get, contexto, rm, sondagens };
}

type H = Awaited<ReturnType<typeof fixture>>;

async function cadastrar(h: H, extra: Record<string, unknown> = {}) {
  const lista = await (await h.get('/api/rm/servers')).json();
  const r = await h.post('/api/rm/servers/save', { revision: lista.revision, mode: 'create', name: 'cetenco-hml', url: 'http://rm.exemplo:8051/wsDataServer', username: 'integracao', password: SENHA, ...extra });
  assert.equal(r.status, 200, await r.clone().text());
  return (await (await h.get('/api/rm/servers')).json()) as { revision: string; servers: Array<Record<string, unknown>> };
}

test('as rotas do RM exigem a sessão e a origem da página', async (t) => {
  const h = await fixture(t);
  assert.equal((await fetch(h.origin + '/api/rm/servers')).status, 401);
  assert.equal((await fetch(h.origin + '/api/rm/servers/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  const semOrigem = await fetch(h.origin + '/api/rm/servers/test', { method: 'POST', headers: { ...h.headers, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(semOrigem.status, 403);
  assert.equal((await h.post('/api/rm/nao-existe', {})).status, 404);
});

test('cadastrar um RM valida o acesso, grava rm.json sem senha e a senha só no arquivo env com permissão 600', async (t) => {
  const h = await fixture(t);
  const vazia = await (await h.get('/api/rm/servers')).json();
  assert.deepEqual(vazia.servers, []);

  const lista = await cadastrar(h);
  assert.deepEqual(lista.servers, [{ name: 'cetenco-hml', url: 'http://rm.exemplo:8051/wsDataServer', username: 'integracao', passwordEnv: 'RM_CETENCO_HML_PASSWORD', prod: false }]);
  assert.deepEqual(h.sondagens, [`http://rm.exemplo:8051/wsDataServer|${SENHA}`]);

  const rmJson = readFileSync(join(h.config, 'rm.json'), 'utf8');
  assert.doesNotMatch(rmJson, new RegExp(SENHA));
  const env = join(h.config, 'env');
  assert.match(readFileSync(env, 'utf8'), /export RM_CETENCO_HML_PASSWORD='senha-secreta-do-rm-123'/);
  assert.equal(statSync(env).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(lista).includes(SENHA));
  assert.deepEqual(readdirSync(h.config).filter((n) => n.startsWith('.web-servers')), []);
});

test('testar não grava nada, e a resposta não traz a senha', async (t) => {
  const h = await fixture(t);
  const lista = await (await h.get('/api/rm/servers')).json();
  const r = await h.post('/api/rm/servers/test', { revision: lista.revision, mode: 'create', name: 'novo', url: 'http://rm.exemplo/wsDataServer', username: 'u', password: SENHA });
  assert.equal(r.status, 200);
  const corpo = await r.json();
  assert.deepEqual(corpo, { ok: true, saved: false, consultas: 7, prod: false });
  assert.ok(!existsSync(join(h.config, 'rm.json')));
  assert.ok(!existsSync(join(h.config, 'env')));
});

test('URL com usuário, ?wsdl, /MEX ou protocolo estranho é recusada antes de qualquer acesso', async (t) => {
  const h = await fixture(t);
  const lista = await (await h.get('/api/rm/servers')).json();
  for (const url of ['http://u:s@rm.exemplo/wsDataServer', 'http://rm.exemplo/wsDataServer?wsdl', 'http://rm.exemplo/wsDataServer/MEX', 'ftp://rm.exemplo/x', 'rm.exemplo']) {
    const r = await h.post('/api/rm/servers/test', { revision: lista.revision, mode: 'create', name: 'x', url, username: 'u', password: SENHA });
    assert.equal(r.status, 400, url);
  }
  assert.deepEqual(h.sondagens, []);
});

test('revisão antiga, nome repetido e campos desconhecidos são recusados', async (t) => {
  const h = await fixture(t);
  const antes = await (await h.get('/api/rm/servers')).json();
  await cadastrar(h);
  const velha = await h.post('/api/rm/servers/save', { revision: antes.revision, mode: 'create', name: 'outro', url: 'http://rm.exemplo/wsDataServer', username: 'u', password: SENHA });
  assert.equal(velha.status, 409);
  const atual = await (await h.get('/api/rm/servers')).json();
  const repetido = await h.post('/api/rm/servers/save', { revision: atual.revision, mode: 'create', name: 'cetenco-hml', url: 'http://rm.exemplo/wsDataServer', username: 'u', password: SENHA });
  assert.equal(repetido.status, 409);
  const extra = await h.post('/api/rm/servers/save', { revision: atual.revision, mode: 'create', name: 'x', url: 'http://rm.exemplo/wsDataServer', username: 'u', password: SENHA, dataServer: 'Outro' });
  assert.equal(extra.status, 400);
});

test('falha do RM ao validar não grava nada e não vaza detalhes', async (t) => {
  const h = await fixture(t, { probe: async () => { throw new Error(`HTTP 500 com ${SENHA}`); } });
  const lista = await (await h.get('/api/rm/servers')).json();
  const r = await h.post('/api/rm/servers/save', { revision: lista.revision, mode: 'create', name: 'x', url: 'http://rm.exemplo/wsDataServer', username: 'u', password: SENHA });
  assert.equal(r.status, 502);
  assert.ok(!(await r.text()).includes(SENHA));
  assert.ok(!existsSync(join(h.config, 'rm.json')));
});

test('RM de produção não perde a marca pela web', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h, { prod: true });
  assert.equal(lista.servers[0]!.prod, true);
  const r = await h.post('/api/rm/servers/save', { revision: lista.revision, mode: 'edit', name: 'cetenco-hml', url: 'http://rm.exemplo:8051/wsDataServer', username: 'integracao', prod: false });
  assert.equal(r.status, 403);
});

test('consultas: lista, abre a remota com a local e diz se são iguais', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  writeFileSync(join(h.root, 'sentencas', '00.00064.STG.sql'), ARQUIVO());
  const ctx = await h.contexto();

  assert.deepEqual((await (await h.post('/api/rm/sentences/list', { server: 'cetenco-hml', revision: lista.revision }, ctx)).json()).rows, []);
  const aberta = await h.post('/api/rm/sentences/read', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG', coligada: 0, aplicacao: 'T' }, ctx);
  assert.equal(aberta.status, 404);

  const prep = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  assert.equal(prep.action, 'create');
  assert.deepEqual(prep.remote, null);
  const exec = await (await h.post('/api/rm/sentences/execute', { operation: prep.operation }, ctx)).json();
  assert.equal(exec.state, 'verified', JSON.stringify(exec));

  const rows = (await (await h.post('/api/rm/sentences/list', { server: 'cetenco-hml', revision: lista.revision, prefix: '00.0006' }, ctx)).json()).rows;
  assert.deepEqual(rows, [{ coligada: 0, aplicacao: 'T', codigo: '00.00064.STG', titulo: 'Minutas - centro de custo do projeto' }]);
  const lida = await (await h.post('/api/rm/sentences/read', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG', coligada: 0, aplicacao: 'T' }, ctx)).json();
  assert.equal(lida.equal, true);
  assert.deepEqual(lida.differences, []);
  assert.match(lida.remote, /^-- codigo: 00\.00064\.STG\n/);
  assert.equal(lida.prod, false);
});

test('atualizar: prepara com a diferença, guarda cópia privada, grava e confere', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  const arquivo = join(h.root, 'sentencas', '00.00064.STG.sql');
  writeFileSync(arquivo, ARQUIVO());
  const ctx = await h.contexto();
  const um = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  await h.post('/api/rm/sentences/execute', { operation: um.operation }, ctx);

  writeFileSync(arquivo, ARQUIVO('SELECT CODCCUSTO, NOME FROM MPRJ (NOLOCK) WHERE CODCOLIGADA = :PAR_CODCOLIGADA'));
  const dois = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  assert.equal(dois.action, 'update');
  assert.deepEqual(dois.differences, ['SQL']);
  const exec = await (await h.post('/api/rm/sentences/execute', { operation: dois.operation }, ctx)).json();
  assert.equal(exec.state, 'verified');
  assert.ok(exec.backup);
  assert.equal(statSync(exec.backup).mode & 0o777, 0o600);
  assert.match(readFileSync(exec.backup, 'utf8'), /FROM MPRJ/);
  const status = await (await h.get(`/api/rm/sentences/status?operation=${dois.operation}`)).json();
  assert.equal(status.state, 'verified');
});

test('igual ao RM: nada a enviar e nenhuma gravação', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  writeFileSync(join(h.root, 'sentencas', '00.00064.STG.sql'), ARQUIVO());
  const ctx = await h.contexto();
  const um = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  await h.post('/api/rm/sentences/execute', { operation: um.operation }, ctx);
  const gravacoes = h.rm.chamadas.filter((c) => c === 'gravar').length;
  const dois = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  assert.equal(dois.action, 'igual');
  assert.equal(dois.equal, true);
  assert.equal(h.rm.chamadas.filter((c) => c === 'gravar').length, gravacoes);
});

test('executar exige a preparação: sem ela, com outro id ou repetida, nada é enviado', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  writeFileSync(join(h.root, 'sentencas', '00.00064.STG.sql'), ARQUIVO());
  const ctx = await h.contexto();
  assert.equal((await h.post('/api/rm/sentences/execute', { operation: 'a'.repeat(32) }, ctx)).status, 409);
  const prep = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  assert.equal((await h.post('/api/rm/sentences/execute', { operation: 'b'.repeat(32) }, ctx)).status, 409);
  assert.equal((await h.post('/api/rm/sentences/execute', { operation: prep.operation }, ctx)).status, 200);
  assert.equal((await h.post('/api/rm/sentences/execute', { operation: prep.operation }, ctx)).status, 409);
  assert.equal(h.rm.chamadas.filter((c) => c === 'gravar').length, 1);
});

test('arquivo local alterado depois da preparação impede o envio', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  const arquivo = join(h.root, 'sentencas', '00.00064.STG.sql');
  writeFileSync(arquivo, ARQUIVO());
  const ctx = await h.contexto();
  const prep = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  writeFileSync(arquivo, ARQUIVO('SELECT 1'));
  const exec = await (await h.post('/api/rm/sentences/execute', { operation: prep.operation }, ctx)).json();
  assert.equal(exec.state, 'failed');
  assert.match(exec.message, /Nenhum envio/);
  assert.equal(h.rm.chamadas.filter((c) => c === 'gravar').length, 0);
});

test('consulta do RM alterada por outra pessoa depois da preparação impede o envio', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  const arquivo = join(h.root, 'sentencas', '00.00064.STG.sql');
  writeFileSync(arquivo, ARQUIVO());
  const ctx = await h.contexto();
  const um = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  await h.post('/api/rm/sentences/execute', { operation: um.operation }, ctx);

  writeFileSync(arquivo, ARQUIVO('SELECT CODCCUSTO, NOME FROM MPRJ (NOLOCK) WHERE CODCOLIGADA = :PAR_CODCOLIGADA'));
  const dois = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  const chave = '0;T;00.00064.STG';
  const atual = h.rm.guardadas.get(chave)!;
  h.rm.guardadas.set(chave, { sentenca: { ...atual.sentenca, titulo: 'mexeram' }, xml: atual.xml.replace('Minutas - centro', 'mexeram - centro') });
  const exec = await (await h.post('/api/rm/sentences/execute', { operation: dois.operation }, ctx)).json();
  assert.equal(exec.state, 'failed');
  assert.match(exec.message, /remota mudou/);
});

test('produção: a web não publica e entrega o comando do terminal', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h, { prod: true });
  writeFileSync(join(h.root, 'sentencas', '00.00064.STG.sql'), ARQUIVO());
  const ctx = await h.contexto();
  const prep = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  assert.equal(prep.blocked, true);
  assert.match(prep.command, /fluigctl push sentence 'sentencas\/00\.00064\.STG\.sql' --rm 'cetenco-hml'/);
  assert.equal(h.rm.chamadas.length, 0);
  assert.equal((await h.post('/api/rm/sentences/execute', { operation: 'c'.repeat(32) }, ctx)).status, 409);
});

test('arquivo local inválido é explicado e nada é enviado; código inseguro é recusado', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  writeFileSync(join(h.root, 'sentencas', '00.00064.STG.sql'), '-- codigo: 00.00064.STG\n-- titulo: t\n\nDELETE FROM MCNT');
  const ctx = await h.contexto();
  const r = await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx);
  assert.equal(r.status, 422);
  assert.match((await r.json()).error, /deve começar com SELECT/);
  for (const codigo of ['../x', "a'b", 'x'.repeat(40), '']) {
    assert.equal((await h.post('/api/rm/sentences/local', { codigo }, ctx)).status, 400, codigo);
  }
  assert.equal(h.rm.chamadas.length, 0);
});

test('nenhuma resposta do RM expõe a senha', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  writeFileSync(join(h.root, 'sentencas', '00.00064.STG.sql'), ARQUIVO());
  const ctx = await h.contexto();
  const corpos: string[] = [];
  const registrar = async (r: Response) => { corpos.push(await r.text()); return r; };
  await registrar(await h.get('/api/rm/servers'));
  await registrar(await h.get('/api/context'));
  await registrar(await h.post('/api/rm/sentences/list', { server: 'cetenco-hml', revision: lista.revision }, ctx));
  const prep = await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx);
  const json = JSON.parse(await registrar(prep).then(() => corpos.at(-1)!));
  await registrar(await h.post('/api/rm/sentences/execute', { operation: json.operation }, ctx));
  assert.ok(corpos.every((c) => !c.includes(SENHA)));
});

test('a tela do RM é servida e todos os elementos que ela usa existem no HTML', async (t) => {
  const h = await fixture(t);
  const rm = await fetch(h.origin + '/rm.js');
  assert.equal(rm.status, 200);
  assert.ok(rm.headers.get('content-type')?.startsWith('text/javascript'));
  const codigo = await rm.text();
  const html = await (await fetch(h.origin + '/')).text();
  const usados = new Set([...codigo.matchAll(/\$\('([a-z0-9-]+)'\)/g)].map((m) => m[1]!));
  const ausentes = [...usados].filter((id) => !html.includes(`id="${id}"`));
  assert.deepEqual(ausentes, []);
  for (const kind of ['fluig', 'rm']) {
    assert.ok(html.includes(`id="servers-kind-${kind}"`) && html.includes(`id="servers-${kind}-section"`), kind);
  }
  assert.ok(!codigo.includes('innerHTML'));
  const app = await (await fetch(h.origin + '/app.js')).text();
  assert.ok(app.includes('rm\\/sentences'));
  assert.ok(!app.includes(new URL(h.app.url).hash.slice(1)));
});

test('nome com maiúsculas é recusado com a explicação do que usar', async (t) => {
  const h = await fixture(t);
  const lista = await (await h.get('/api/rm/servers')).json();
  const r = await h.post('/api/rm/servers/test', { revision: lista.revision, mode: 'create', name: 'RM-cetenco-hml', url: 'http://rm.exemplo/wsDataServer', username: 'u', password: SENHA });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /Nome inválido: use só minúsculas, números e hífen/);
  const semUsuario = await h.post('/api/rm/servers/test', { revision: lista.revision, mode: 'create', name: 'ok', url: 'http://rm.exemplo/wsDataServer', username: '', password: SENHA });
  assert.match((await semUsuario.json()).error, /Informe o usuário/);
  const semSenha = await h.post('/api/rm/servers/test', { revision: lista.revision, mode: 'create', name: 'ok', url: 'http://rm.exemplo/wsDataServer', username: 'u' });
  assert.match((await semSenha.json()).error, /Senha indisponível/);
  assert.deepEqual(h.sondagens, []);
});

test('alterar a revisão do contexto revoga o plano RM, mesmo mantendo a mesma pasta', async (t) => {
  const h = await fixture(t), lista = await cadastrar(h);
  writeFileSync(join(h.root, 'sentencas/00.00064.STG.sql'), ARQUIVO());
  const prep = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, await h.contexto())).json();
  const previous = await (await h.get('/api/context')).json();
  const next = await (await h.post('/api/context', { revision: previous.revision, kind: 'server', value: null, serversRevision: previous.serversRevision })).json();
  const response = await h.post('/api/rm/sentences/execute', { operation: prep.operation }, { 'x-fluigctl-context': next.revision });
  assert.equal(response.status, 409); assert.ok(!h.rm.chamadas.includes('gravar'));
});

test('status preparado/expirado só lê memória e nunca envia ou consulta novamente o RM', async (t) => {
  let now = 1000;
  const h = await fixture(t, { now: () => now }), lista = await cadastrar(h);
  writeFileSync(join(h.root, 'sentencas/00.00064.STG.sql'), ARQUIVO());
  const ctx = await h.contexto();
  const prep = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  const calls = [...h.rm.chamadas];
  assert.equal((await (await h.get('/api/rm/sentences/status?operation=' + prep.operation)).json()).state, 'prepared');
  now += 300001;
  assert.equal((await (await h.get('/api/rm/sentences/status?operation=' + prep.operation)).json()).state, 'failed');
  assert.equal((await h.post('/api/rm/sentences/execute', { operation: prep.operation }, ctx)).status, 409);
  assert.deepEqual(h.rm.chamadas, calls);
});

test('envio em andamento tem recibo executing; descarte não cancela o envio e contexto não pode mudar', async (t) => {
  const h = await fixture(t), lista = await cadastrar(h);
  writeFileSync(join(h.root, 'sentencas/00.00064.STG.sql'), ARQUIVO());
  const ctx = await h.contexto(), original = h.rm.cliente.gravar;
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(r => { release = r; }), entered = new Promise<void>(r => { started = r; });
  t.after(() => release());
  h.rm.cliente.gravar = async (...args) => { started(); await gate; return original(...args); };
  const prep = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  const pending = h.post('/api/rm/sentences/execute', { operation: prep.operation }, ctx);
  await entered;
  assert.equal((await (await h.get('/api/rm/sentences/status?operation=' + prep.operation)).json()).state, 'executing');
  await h.post('/api/rm/sentences/discard', { operation: prep.operation });
  const metadata = await (await h.get('/api/context')).json();
  assert.equal((await h.post('/api/context', { revision: metadata.revision, kind: 'project', value: h.root })).status, 409);
  assert.equal((await h.post('/api/rm/sentences/execute', { operation: prep.operation }, ctx)).status, 409);
  release(); assert.equal((await (await pending).json()).state, 'verified');
  const calls = [...h.rm.chamadas];
  assert.equal((await (await h.get('/api/rm/sentences/status?operation=' + prep.operation)).json()).state, 'verified');
  assert.deepEqual(h.rm.chamadas, calls); assert.equal(calls.filter(c => c === 'gravar').length, 1);
});

test('timeout após despacho é incerto e bloqueia novos envios, inclusive após mudar o projeto', async (t) => {
  const h = await fixture(t, { timeoutMs: 30 }), lista = await cadastrar(h);
  writeFileSync(join(h.root, 'sentencas/00.00064.STG.sql'), ARQUIVO());
  let release!: () => void;
  const original = h.rm.cliente.gravar, gate = new Promise<void>(r => { release = r; });
  h.rm.cliente.gravar = async (...args) => { await gate; return original(...args); };
  t.after(() => release());
  const prep = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, await h.contexto())).json();
  const result = await (await h.post('/api/rm/sentences/execute', { operation: prep.operation }, await h.contexto())).json();
  assert.equal(result.state, 'uncertain'); release();
  const metadata = await (await h.get('/api/context')).json();
  assert.equal((await h.post('/api/context', { revision: metadata.revision, kind: 'project', value: h.root })).status, 200);
  assert.equal((await h.post('/api/rm/sentences/execute', { operation: 'a'.repeat(32) }, await h.contexto())).status, 503);
  const calls = [...h.rm.chamadas];
  assert.equal((await (await h.get('/api/rm/sentences/status?operation=' + prep.operation)).json()).state, 'uncertain');
  assert.deepEqual(h.rm.chamadas, calls);
});

test('falhas SOAP com código conhecido também são sanitizadas antes da resposta HTTP', async (t) => {
  const h = await fixture(t), lista = await cadastrar(h);
  h.rm.cliente.listar = async () => { throw new ErroFluigctl('faultstring: ' + SENHA + ' Cookie=fixture', 7); };
  const response = await h.post('/api/rm/sentences/list', { server: 'cetenco-hml', revision: lista.revision }, await h.contexto());
  assert.equal(response.status, 502);
  const body = await response.text(); assert.ok(!body.includes(SENHA)); assert.ok(!body.includes('Cookie=fixture'));
});

test('sem campos no arquivo os campos seguem o SELECT: criar e atualizar conferem, e a leitura dá igual', async (t) => {
  const h = await fixture(t, { deduzCampos: true });
  const lista = await cadastrar(h);
  writeFileSync(join(h.root, 'sentencas', '00.00064.STG.sql'), ARQUIVO().replace(/^-- campo:.*\n/gm, ''));
  const ctx = await h.contexto();
  const prep = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  const exec = await (await h.post('/api/rm/sentences/execute', { operation: prep.operation }, ctx)).json();
  assert.equal(exec.state, 'verified', JSON.stringify(exec));
  const lida = await (await h.post('/api/rm/sentences/read', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG', coligada: 0, aplicacao: 'T' }, ctx)).json();
  assert.deepEqual(lida.differences, [], 'campos deduzidos pelo RM não são diferença');
  writeFileSync(join(h.root, 'sentencas', '00.00064.STG.sql'), ARQUIVO('SELECT CODCCUSTO FROM MPRJ (NOLOCK) WHERE CODCOLIGADA = :PAR_CODCOLIGADA AND 1 = 1').replace(/^-- campo:.*\n/gm, ''));
  const upd = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  assert.equal(upd.action, 'update');
  const exec2 = await (await h.post('/api/rm/sentences/execute', { operation: upd.operation }, ctx)).json();
  assert.equal(exec2.state, 'verified', JSON.stringify(exec2));
  assert.equal(h.rm.guardadas.get('0;T;00.00064.STG')!.sentenca.campos.length, 1, 'o update não apagou os campos: o RM deduziu de novo');
});

async function publicada(h: H, lista: { revision: string }, ctx: Record<string, string>) {
  writeFileSync(join(h.root, 'sentencas', '00.00064.STG.sql'), ARQUIVO());
  const prep = await (await h.post('/api/rm/sentences/prepare', { server: 'cetenco-hml', revision: lista.revision, codigo: '00.00064.STG' }, ctx)).json();
  assert.equal((await (await h.post('/api/rm/sentences/execute', { operation: prep.operation }, ctx)).json()).state, 'verified');
}
const corpoRun = (revision: string, extra: Record<string, unknown> = {}) => ({ server: 'cetenco-hml', revision, codigo: '00.00064.STG', coligada: 0, aplicacao: 'T', ...extra });

test('executar: devolve colunas e linhas, entrega os parâmetros ao RM e trunca o que passa do limite da tela', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  const ctx = await h.contexto();
  await publicada(h, lista, ctx);
  const r = await h.post('/api/rm/sentences/run', corpoRun(lista.revision, { params: [{ nome: 'par_codcoligada', valor: '1' }] }), ctx);
  assert.equal(r.status, 200);
  const corpo = await r.json();
  assert.equal(typeof corpo.executionTime, 'number');
  delete corpo.executionTime;
  assert.deepEqual(corpo, { blocked: false, server: corpo.server, codigo: '00.00064.STG', coligada: 0, aplicacao: 'T', columns: ['VALOR'], rows: [{ VALOR: 1 }, { VALOR: 2 }], total: 2, truncated: false });
  assert.deepEqual(h.rm.execucoes, [{ coligada: 0, aplicacao: 'T', codigo: '00.00064.STG', parametros: [{ nome: 'PAR_CODCOLIGADA', valor: '1' }] }]);

  h.rm.resultado({ colunas: ['N'], linhas: Array.from({ length: 5001 }, (_, i) => ({ N: i })), tempoMs: 1 });
  const grande = await (await h.post('/api/rm/sentences/run', corpoRun(lista.revision, { params: [{ nome: 'PAR_CODCOLIGADA', valor: '1' }] }), ctx)).json();
  assert.equal(grande.rows.length, 5000);
  assert.equal(grande.total, 5001);
  assert.equal(grande.truncated, true);
  assert.ok(!JSON.stringify(grande).includes(SENHA));
});

test('executar: sentença inexistente é 404; parâmetro faltando ou desconhecido é 400 e nada é executado; erro do RM aparece como veio', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  const ctx = await h.contexto();
  assert.equal((await h.post('/api/rm/sentences/run', corpoRun(lista.revision), ctx)).status, 404);
  await publicada(h, lista, ctx);
  const falta = await h.post('/api/rm/sentences/run', corpoRun(lista.revision), ctx);
  assert.equal(falta.status, 400);
  assert.match((await falta.json()).error, /faltam parâmetros/);
  const desconhecido = await h.post('/api/rm/sentences/run', corpoRun(lista.revision, { params: [{ nome: 'OUTRO', valor: '1' }] }), ctx);
  assert.equal(desconhecido.status, 400);
  assert.equal(h.rm.execucoes.length, 0);

  const { ErroExecucaoRm } = await import('../src/rm/dataserver.js');
  h.rm.falha(new ErroExecucaoRm('o RM recusou a execução de 00.00064.STG: coluna inválida', 7));
  const recusada = await h.post('/api/rm/sentences/run', corpoRun(lista.revision, { params: [{ nome: 'PAR_CODCOLIGADA', valor: '1' }] }), ctx);
  assert.equal(recusada.status, 422);
  assert.match((await recusada.json()).error, /coluna inválida/);
});

test('executar: corpo inválido é 400 e a sessão e a origem são exigidas', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  const ctx = await h.contexto();
  assert.equal((await h.post('/api/rm/sentences/run', corpoRun(lista.revision, { codigo: '../x' }), ctx)).status, 400);
  assert.equal((await h.post('/api/rm/sentences/run', corpoRun(lista.revision, { params: 'x' }), ctx)).status, 400);
  assert.equal((await h.post('/api/rm/sentences/run', corpoRun(lista.revision, { params: [{ nome: 'A' }] }), ctx)).status, 400);
  assert.equal((await h.post('/api/rm/sentences/run', { ...corpoRun(lista.revision), extra: 1 }, ctx)).status, 400);
  assert.equal((await fetch(h.origin + '/api/rm/sentences/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal(h.rm.execucoes.length, 0);
});

test('executar em produção: a tela não executa e entrega o comando do terminal com os parâmetros entre aspas', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h, { prod: true });
  const ctx = await h.contexto();
  const r = await (await h.post('/api/rm/sentences/run', corpoRun(lista.revision, { params: [{ nome: 'PAR_A', valor: "O'Brien" }] }), ctx)).json();
  assert.equal(r.blocked, true);
  assert.match(r.command, /^fluigctl sentence run '00\.00064\.STG' --rm 'cetenco-hml' --coligada 0 --application 'T' --param /);
  assert.ok(r.command.includes(`'PAR_A=O'\\''Brien'`), r.command);
  assert.equal(h.rm.chamadas.length, 0);
});

test('SQL livre pela web: grava a sentença de trabalho, executa e devolve as linhas; produção, escrita e parâmetro são recusados', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h);
  const ctx = await h.contexto();
  const corpo = (sql: string, extra: Record<string, unknown> = {}) => ({ server: 'cetenco-hml', revision: lista.revision, sql, ...extra });
  const r = await h.post('/api/rm/sql/run', corpo('SELECT 1 AS VALOR'), ctx);
  assert.equal(r.status, 200, await r.clone().text());
  const ok = await r.json();
  assert.equal(ok.blocked, false);
  assert.match(ok.workSentence, /^ZZ\.FLCTL\.[0-9A-F]{6}$/);
  assert.deepEqual(ok.columns, ['VALOR']);
  assert.equal(ok.total, 2);
  assert.deepEqual(h.rm.chamadas.filter((c) => c !== 'ler'), ['gravar', 'executar']);
  assert.equal([...h.rm.guardadas.values()][0]!.sentenca.sql, 'SELECT 1 AS VALOR');

  const escrita = await h.post('/api/rm/sql/run', corpo('SELECT * INTO NOVA FROM FLAN'), ctx);
  assert.equal(escrita.status, 400);
  assert.match((await escrita.json()).error, /INTO/);
  assert.equal((await h.post('/api/rm/sql/run', corpo('SELECT * FROM T WHERE A = :X'), ctx)).status, 400);
  assert.equal((await h.post('/api/rm/sql/run', corpo('SELECT 1', { extra: 1 }), ctx)).status, 400);
  assert.equal((await h.post('/api/rm/sql/run', corpo('x'.repeat(100_001)), ctx)).status, 400, 'SQL grande demais');
  const gravacoes = h.rm.chamadas.filter((c) => c === 'gravar').length;
  assert.equal(gravacoes, 1, 'os pedidos recusados não gravaram nada');
  assert.ok(!JSON.stringify(ok).includes(SENHA));
});

test('SQL livre pela web em RM de produção: bloqueado, sem tocar no RM', async (t) => {
  const h = await fixture(t);
  const lista = await cadastrar(h, { prod: true });
  const ctx = await h.contexto();
  const r = await (await h.post('/api/rm/sql/run', { server: 'cetenco-hml', revision: lista.revision, sql: 'SELECT 1' }, ctx)).json();
  assert.equal(r.blocked, true);
  assert.match(r.message, /não roda aqui/);
  assert.equal(h.rm.chamadas.length, 0);
});
