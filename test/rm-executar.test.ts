import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import test from 'node:test';

import { casarParametros, executarSentenca } from '../src/commands/sentence.js';
import { ErroFluigctl } from '../src/errors.js';
import type { ServidorRm } from '../src/rm/config.js';
import { criarClienteRm, ErroExecucaoRm, urlDeExecucao, validarParametrosExecucao, type ClienteRm } from '../src/rm/dataserver.js';
import { lerArquivoSentenca, validarSomenteConsulta } from '../src/rm/sentenca.js';

const SENHA = 'segredo-que-nao-pode-vazar';
const USUARIO = 'integracao.teste';

const sentenca = (sql = "SELECT 1 AS V WHERE 1 = :PAR_A AND 'a' = :PAR_B") =>
  lerArquivoSentenca(`-- codigo: X.1\n-- titulo: t\n-- param: PAR_A System.Int32\n-- param: PAR_B System.String\n\n${sql}`);

test('a URL de execução tira o /wsDataServer, mantém o prefixo e codifica código, aplicação e parâmetros', () => {
  const url = urlDeExecucao('http://rm:8051/wsDataServer', 0, 'T', '00.ABC', [{ nome: 'PAR_A', valor: '1' }, { nome: 'PAR_B', valor: 'x=y z' }]);
  assert.equal(url.origin + url.pathname, 'http://rm:8051/api/framework/v1/consultaSQLServer/RealizaConsulta/00.ABC/0/T');
  assert.equal(url.searchParams.get('parameters'), 'PAR_A=1;PAR_B=x=y z');
  assert.equal(urlDeExecucao('https://h/rm/wsDataServer/', 2, 'S', 'A', []).href, 'https://h/rm/api/framework/v1/consultaSQLServer/RealizaConsulta/A/2/S');
});

test('parâmetros que quebrariam o formato nativo NOME=VALOR;NOME=VALOR são recusados', () => {
  const recusa = (parametros: Array<{ nome: string; valor: string }>, texto: RegExp) =>
    assert.throws(() => validarParametrosExecucao(parametros), (e) => e instanceof ErroFluigctl && e.codigo === 2 && texto.test(e.message));
  recusa([{ nome: 'A', valor: 'x;y' }], /ponto e vírgula/);
  recusa([{ nome: 'A', valor: 'x\ny' }], /quebra de linha/);
  recusa([{ nome: 'A=B', valor: '1' }], /nome de parâmetro inválido/);
  recusa([{ nome: '1A', valor: '1' }], /nome de parâmetro inválido/);
  recusa([{ nome: 'A', valor: '1' }, { nome: 'a', valor: '2' }], /mais de uma vez/);
  recusa(Array.from({ length: 201 }, (_, i) => ({ nome: `P${i}`, valor: '1' })), /no máximo 200/);
  validarParametrosExecucao([{ nome: 'PAR_OK', valor: "O'Brien = 'x' & <y>" }]);
});

test('casarParametros: nome sem diferenciar maiúsculas, na ordem declarada, e erros que dizem o que fazer', () => {
  const s = sentenca();
  assert.deepEqual(casarParametros(s, [{ nome: 'par_b', valor: 'a' }, { nome: 'PAR_A', valor: '1' }]), [{ nome: 'PAR_A', valor: '1' }, { nome: 'PAR_B', valor: 'a' }]);
  assert.throws(() => casarParametros(s, [{ nome: 'PAR_A', valor: '1' }]), /faltam parâmetros da sentença X\.1: PAR_B\. Informe com --param NOME=VALOR/);
  assert.throws(() => casarParametros(s, [{ nome: 'PAR_X', valor: '1' }, { nome: 'PAR_A', valor: '1' }]), /o parâmetro PAR_X não existe na sentença X\.1 \(PAR_A, PAR_B\)/);
  assert.throws(() => casarParametros(s, [{ nome: 'PAR_A', valor: '1' }, { nome: 'par_a', valor: '2' }]), /mais de uma vez/);
  assert.deepEqual(casarParametros(lerArquivoSentenca('-- codigo: X.2\n-- titulo: t\n\nSELECT 1'), []), []);
  assert.throws(() => casarParametros(lerArquivoSentenca('-- codigo: X.2\n-- titulo: t\n\nSELECT 1'), [{ nome: 'A', valor: '1' }]), /a sentença não declara parâmetros/);
});

test('só consulta: SELECT e WITH passam; escrita, vários comandos e vazio não, mas texto entre aspas não conta', () => {
  validarSomenteConsulta('X', 'SELECT 1');
  validarSomenteConsulta('X', "SELECT 'into' AS a, 'for update' AS b, 'xlock' AS c FROM T -- into x");
  validarSomenteConsulta('X', "WITH a AS (SELECT 1 AS v) SELECT v FROM a WHERE 'delete' = 'x' -- update");
  const escritas = [
    'SELECT * INTO NOVA FROM FLAN', 'select a\ninto #tmp from t', 'WITH c AS (SELECT 1 AS v) SELECT v INTO X FROM c',
    'SELECT * FROM T FOR UPDATE', 'SELECT * FROM T WITH (UPDLOCK)', 'SELECT * FROM T WITH (XLOCK, HOLDLOCK)',
    'SELECT NEXT VALUE FOR SEQ1', 'SELECT 1 WAITFOR DELAY 0', 'SELECT * FROM OPENROWSET(\'x\',\'y\',\'z\')',
    "SELECT * FROM OPENQUERY(SRV, 'select 1')", 'SELECT * FROM OPENDATASOURCE(\'a\',\'b\').c.d.e', 'SELECT 1 /* x */ DBCC CHECKDB',
    'EXECUTE sp_x', 'WITH c AS (SELECT 1 AS v) DELETE FROM T',
  ];
  for (const sql of ['DELETE FROM T', 'SELECT 1; DROP TABLE T', 'EXEC sp_x', '', 'UPDATE T SET A = 1', ...escritas]) {
    assert.throws(() => validarSomenteConsulta('X', sql), (e) => e instanceof ErroFluigctl && e.codigo === 2, sql);
  }
});

test('só consulta: comentário e texto não se escondem um no outro, e o que o banco leria de outro jeito é recusado', () => {
  const recusados = [
    "SELECT '--' AS A; DROP TABLE FLAN", "SELECT '/*' AS A; DELETE FROM T; SELECT '*/'", "SELECT '--' AS A\nINTO NOVA FROM T",
    "SELECT [a'b] FROM T WHERE X = 1; DROP TABLE T -- '", "SELECT \"a'b\" FROM T; DELETE FROM T -- '", 'SELECT `a\'b` FROM T; DELETE FROM T -- \'',
    "SELECT 'a\\' AS A; DROP TABLE T; SELECT '", // MySQL: a barra escapa a aspa
    "SELECT 'sem fim", 'SELECT [sem fim', 'SELECT 1 /* sem fim', "SELECT 1 /* /* so um nivel */ ; DROP TABLE T",
  ];
  for (const sql of recusados) assert.throws(() => validarSomenteConsulta('X', sql), (e) => e instanceof ErroFluigctl && e.codigo === 2, sql);
  const aceitos = [
    "SELECT 'a''b' AS X FROM T", "SELECT [into], [for update] FROM T", 'SELECT "from" FROM T', 'SELECT 1 /* a /* b */ c */ AS N',
    "SELECT 1 -- ; drop table t\n", "SELECT '--' AS A, '/*' AS B FROM T", "SELECT 'é;ã' AS A WHERE 1 = 1",
  ];
  for (const sql of aceitos) validarSomenteConsulta('X', sql);
});

// ---- cliente REST, contra um servidor HTTP de verdade ------------------------------------------

interface Fake { url: string; pedidos: Array<{ metodo: string; caminho: string; parametros: string | null; autorizacao: string | undefined }>; fechar(): Promise<void>; resposta: { status?: number; corpo?: string; tipo?: string } }

async function subirFake(): Promise<Fake> {
  const pedidos: Fake['pedidos'] = [];
  const resposta: Fake['resposta'] = {};
  const servidor: HttpServer = createServer((req: IncomingMessage, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    pedidos.push({ metodo: req.method ?? '', caminho: url.pathname, parametros: url.searchParams.get('parameters'), autorizacao: req.headers.authorization });
    if (req.headers.authorization !== `Basic ${Buffer.from(`${USUARIO}:${SENHA}`).toString('base64')}`) { res.writeHead(401).end('nao'); return; }
    res.writeHead(resposta.status ?? 200, { 'Content-Type': resposta.tipo ?? 'application/json' }).end(resposta.corpo ?? '[]');
  });
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  const porta = (servidor.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${porta}/wsDataServer`, pedidos, resposta, fechar: () => new Promise((ok) => servidor.close(() => ok())) };
}
const rmDe = (url: string, extra: Partial<ServidorRm> = {}): ServidorRm => ({ url, username: USUARIO, passwordEnv: 'X', ...extra });

test('executar chama o REST com Basic, GET e os parâmetros, e junta as colunas na ordem em que aparecem', async () => {
  const fake = await subirFake();
  try {
    fake.resposta.corpo = JSON.stringify([{ A: 1, B: 'x' }, { A: 2, C: null }]);
    const r = await criarClienteRm(rmDe(fake.url), SENHA).executar(0, 'T', '00.ABC', [{ nome: 'PAR_A', valor: 'x=y' }]);
    assert.deepEqual(r.colunas, ['A', 'B', 'C']);
    assert.equal(r.linhas.length, 2);
    assert.ok(r.tempoMs >= 0);
    assert.deepEqual(fake.pedidos, [{ metodo: 'GET', caminho: '/api/framework/v1/consultaSQLServer/RealizaConsulta/00.ABC/0/T', parametros: 'PAR_A=x=y', autorizacao: `Basic ${Buffer.from(`${USUARIO}:${SENHA}`).toString('base64')}` }]);

    fake.resposta.corpo = JSON.stringify({ items: [{ V: 1 }], hasNext: false });
    assert.deepEqual((await criarClienteRm(rmDe(fake.url), SENHA).executar(0, 'T', 'X', [])).colunas, ['V']);
    fake.resposta.corpo = '[]';
    assert.deepEqual((await criarClienteRm(rmDe(fake.url), SENHA).executar(0, 'T', 'X', [])).linhas, []);
    fake.resposta.status = 204; fake.resposta.corpo = '';
    assert.deepEqual((await criarClienteRm(rmDe(fake.url), SENHA).executar(0, 'T', 'X', [])).colunas, []);
  } finally { await fake.fechar(); }
});

test('executar: credencial recusada vira erro 4 sem a senha; erro do RM mostra a mensagem dele; o que não é JSON aponta a API REST', async () => {
  const fake = await subirFake();
  try {
    await assert.rejects(criarClienteRm(rmDe(fake.url), 'outra').executar(0, 'T', 'X', []), (e) => {
      assert.ok(e instanceof ErroFluigctl && e.codigo === 4 && !e.message.includes('outra') && !(e instanceof ErroExecucaoRm));
      return true;
    });
    fake.resposta.status = 400; fake.resposta.corpo = JSON.stringify({ message: 'Falta o parâmetro', detail: 'PAR_A', detailedMessage: 'x'.repeat(500) });
    await assert.rejects(criarClienteRm(rmDe(fake.url), SENHA).executar(0, 'T', 'X', []), (e) => {
      assert.ok(e instanceof ErroExecucaoRm && e.codigo === 7);
      assert.match(e.message, /o RM recusou a execução de X: Falta o parâmetro — PAR_A — x+/);
      assert.ok(e.message.length < 400, 'a mensagem do RM é cortada');
      return true;
    });
    fake.resposta.status = 200; fake.resposta.corpo = '<html>login</html>'; fake.resposta.tipo = 'text/html';
    await assert.rejects(criarClienteRm(rmDe(fake.url), SENHA).executar(0, 'T', 'X', []), /não devolveu JSON.*\/api\/framework\/v1/);
    fake.resposta.corpo = JSON.stringify([1, 2]); fake.resposta.tipo = 'application/json';
    await assert.rejects(criarClienteRm(rmDe(fake.url), SENHA).executar(0, 'T', 'X', []), /não é uma lista de registros/);
    fake.resposta.corpo = JSON.stringify({ message: 'nada' });
    await assert.rejects(criarClienteRm(rmDe(fake.url), SENHA).executar(0, 'T', 'X', []), /não é uma lista de registros/);
  } finally { await fake.fechar(); }
});

test('executar valida a chave e a URL antes de falar com o RM, e RM fora do ar vira mensagem sobre URL e VPN', async () => {
  const cliente = criarClienteRm(rmDe('http://127.0.0.1:1/wsDataServer'), SENHA);
  await assert.rejects(cliente.executar(0, 'T', 'código inválido', []), /código inválido/);
  await assert.rejects(cliente.executar(40000, 'T', 'X', []), /coligada inválida/);
  await assert.rejects(cliente.executar(0, 'TT', 'X', []), /aplicação inválida/);
  const grandes = Array.from({ length: 10 }, (_, i) => ({ nome: `P${i}`, valor: 'x'.repeat(9000) }));
  await assert.rejects(cliente.executar(0, 'T', 'X', grandes), /tamanho que a URL/);
  await assert.rejects(cliente.executar(0, 'T', 'X', []), (e) => {
    assert.ok(e instanceof ErroFluigctl && e.codigo === 7 && /URL, a VPN/.test(e.message) && !e.message.includes(SENHA));
    return true;
  });
});

// ---- regra de negócio, com um cliente em memória -----------------------------------------------

function clienteEmMemoria(lida: ReturnType<typeof sentenca> | undefined) {
  const chamadas: unknown[] = [];
  const cliente = {
    async ler() { return lida ? { sentenca: lida, xml: '<x/>' } : undefined; },
    async executar(coligada: number, aplicacao: string, codigo: string, parametros: unknown) { chamadas.push({ coligada, aplicacao, codigo, parametros }); return { colunas: ['V'], linhas: [{ V: 1 }], tempoMs: 3 }; },
  } as unknown as ClienteRm;
  return { cliente, chamadas };
}
const semPrompt = async (): Promise<string> => { throw new Error('sem terminal'); };
const dados = [{ nome: 'PAR_A', valor: '1' }, { nome: 'PAR_B', valor: 'a' }];

test('executarSentenca: sentença que não existe é erro 6; a que não é só consulta é recusada sem executar', async () => {
  const rm = rmDe('http://x/wsDataServer');
  const nada = clienteEmMemoria(undefined);
  await assert.rejects(executarSentenca({ rm, senha: SENHA, cliente: nada.cliente, codigo: 'X.1', coligada: 0, aplicacao: 'T', parametros: [], prompt: semPrompt }), (e) => e instanceof ErroFluigctl && e.codigo === 6);
  // Sentença gravada por outra pessoa no RM, com um comando de escrita: não passa pelo validador do arquivo, mas passa por este.
  const perigosa = clienteEmMemoria({ ...sentenca(), sql: 'DELETE FROM FLAN' });
  await assert.rejects(executarSentenca({ rm, senha: SENHA, cliente: perigosa.cliente, codigo: 'X.1', coligada: 0, aplicacao: 'T', parametros: dados, prompt: semPrompt }), /deve começar com SELECT/);
  assert.deepEqual(perigosa.chamadas, []);
});

test('executarSentenca: confere os parâmetros antes de executar e entrega na ordem declarada', async () => {
  const rm = rmDe('http://x/wsDataServer');
  const { cliente, chamadas } = clienteEmMemoria(sentenca());
  await assert.rejects(executarSentenca({ rm, senha: SENHA, cliente, codigo: 'X.1', coligada: 0, aplicacao: 'T', parametros: [], prompt: semPrompt }), /faltam parâmetros/);
  assert.deepEqual(chamadas, []);
  const r = await executarSentenca({ rm, senha: SENHA, cliente, codigo: 'X.1', coligada: 3, aplicacao: 'S', parametros: [dados[1]!, dados[0]!], prompt: semPrompt });
  assert.deepEqual(chamadas, [{ coligada: 3, aplicacao: 'S', codigo: 'X.1', parametros: dados }]);
  assert.deepEqual(r.linhas, [{ V: 1 }]);
  assert.equal(r.sentenca.codigo, 'X.1');
});

test('executarSentenca em produção: sem terminal ou com senha errada não executa; com a senha certa executa', async () => {
  const rm = rmDe('http://x/wsDataServer', { prod: true, passwordEnv: 'VAR_RM' });
  const { cliente, chamadas } = clienteEmMemoria(sentenca());
  const base = { rm, senha: SENHA, cliente, codigo: 'X.1', coligada: 0, aplicacao: 'T', parametros: dados };
  await assert.rejects(executarSentenca({ ...base, prompt: semPrompt }), (e) => e instanceof ErroFluigctl && e.codigo === 5);
  await assert.rejects(executarSentenca({ ...base, prompt: async () => 'errada' }), (e) => e instanceof ErroFluigctl && e.codigo === 5);
  assert.deepEqual(chamadas, []);
  const mensagens: string[] = [];
  await executarSentenca({ ...base, prompt: async (m) => { mensagens.push(m); return SENHA; } });
  assert.equal(chamadas.length, 1);
  assert.match(mensagens[0]!, /PRODUÇÃO — sentence run X\.1/);
});
