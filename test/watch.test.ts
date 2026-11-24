import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fakeFluig } from './helpers/fake-fluig.js';
import type { Server } from '../src/config.js';
import { alvoDoArquivo } from '../src/push/alvo-local.js';
import {
  lerDebounce,
  linhaDeTexto,
  observar,
  pastasParaObservar,
  publicadorDoServidor,
  type Publicacao,
  type Publicador,
} from '../src/commands/watch.js';

const BIN = new URL('../../bin/fluigctl.js', import.meta.url).pathname;
const IMPL = 'function createDataset(fields, constraints, sorts) { return null; }\n';

function projeto(t: test.TestContext): string {
  // realpath: no macOS o tmpdir é um link (/var → /private/var) e o fs.watch devolve o caminho real.
  const raiz = realpathSync(mkdtempSync(join(tmpdir(), 'fluigctl-watch-')));
  for (const p of ['datasets', 'events', 'mechanisms', 'forms/formA/events', 'workflow/scripts', 'workflow/diagrams']) mkdirSync(join(raiz, p), { recursive: true });
  writeFileSync(join(raiz, 'datasets', 'dsA.js'), IMPL);
  writeFileSync(join(raiz, 'datasets', 'dsB.js'), IMPL);
  writeFileSync(join(raiz, 'forms', 'formA', 'formA.html'), '<form name="form"><input name="a"></form>\n');
  t.after(() => rmSync(raiz, { recursive: true, force: true }));
  return raiz;
}

async function esperar(condicao: () => boolean, ms = 8000): Promise<void> {
  const fim = Date.now() + ms;
  while (!condicao()) {
    if (Date.now() > fim) throw new Error('tempo esgotado esperando a condição');
    await new Promise((r) => setTimeout(r, 20));
  }
}
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

function comecar(t: test.TestContext, raiz: string, publicar: Publicador, debounceMs = 80) {
  const linhas: Publicacao[] = [];
  const obs = observar({ raiz, pastas: [join(raiz, 'datasets'), join(raiz, 'forms'), join(raiz, 'workflow', 'scripts'), join(raiz, 'events')], debounceMs, publicar, emitir: (p) => linhas.push(p) });
  t.after(() => obs.parar());
  return { linhas, obs };
}

test('alvoDoArquivo: cada pasta de convenção vira o artefato que o push publica; o resto fica de fora', (t) => {
  const raiz = projeto(t);
  writeFileSync(join(raiz, 'workflow', 'diagrams', 'reembolso.process'), '<bpmn2:BpmnProcess id="reembolso_v2" name="x">');
  assert.deepEqual(alvoDoArquivo(raiz, 'datasets/sub/dsA.js'), { tipo: 'dataset', nome: 'dsA', arquivo: 'datasets/sub/dsA.js' });
  assert.deepEqual(alvoDoArquivo(raiz, 'events/afterProcessCreate.js'), { tipo: 'event', nome: 'afterProcessCreate', arquivo: 'events/afterProcessCreate.js' });
  assert.deepEqual(alvoDoArquivo(raiz, 'mechanisms/MEC.js'), { tipo: 'mechanism', nome: 'MEC', arquivo: 'mechanisms/MEC.js' });
  assert.deepEqual(alvoDoArquivo(raiz, 'forms/formA/events/displayFields.js'), { tipo: 'form', nome: 'formA', pasta: 'forms/formA' });
  // O id vem do .process (o processo foi renomeado); o prefixo dos scripts é o nome do arquivo, como no Studio.
  assert.deepEqual(alvoDoArquivo(raiz, 'workflow/scripts/reembolso.beforeTaskSave.js'), { tipo: 'process', nome: 'reembolso_v2', prefixo: 'reembolso' });
  for (const fora of ['forms/formA/.metadata', 'datasets/.dsA.js.swp', 'datasets/dsA.js~', 'workflow/diagrams/reembolso.process', 'README.md', 'datasets/notas.txt', 'wcm/widget/w/src/x.js']) {
    assert.equal(alvoDoArquivo(raiz, fora), undefined, fora);
  }
});

test('watch: uma rajada de salvamentos vira uma publicação; salvar de novo sem mudar nada não publica', async (t) => {
  const raiz = projeto(t);
  const publicados: string[] = [];
  const { linhas } = comecar(t, raiz, async (alvo) => { publicados.push(`${alvo.tipo}:${alvo.nome}`); return { status: 'publicado', mensagem: 'ok' }; });
  await pausa(150);

  for (let i = 0; i < 4; i++) { writeFileSync(join(raiz, 'datasets', 'dsA.js'), `${IMPL}// ${i}\n`); await pausa(10); }
  await esperar(() => linhas.length === 1);
  assert.deepEqual(publicados, ['dataset:dsA']);
  assert.deepEqual([linhas[0]!.status, linhas[0]!.arquivos], ['publicado', ['datasets/dsA.js']]);

  // O mesmo conteúdo outra vez (o editor salva sem mudança) e um dataset tocado sem mudar: nada.
  writeFileSync(join(raiz, 'datasets', 'dsA.js'), `${IMPL}// 3\n`);
  writeFileSync(join(raiz, 'datasets', 'dsB.js'), IMPL);
  writeFileSync(join(raiz, 'datasets', 'notas.txt'), 'não é código');
  await pausa(400);
  assert.equal(linhas.length, 1);
});

test('watch: publica um por vez, na ordem, e o formulário inteiro é uma unidade', async (t) => {
  const raiz = projeto(t);
  let simultaneas = 0, maximo = 0;
  const ordem: string[] = [];
  const { linhas } = comecar(t, raiz, async (alvo) => {
    simultaneas++; maximo = Math.max(maximo, simultaneas);
    await pausa(120);
    ordem.push(`${alvo.tipo}:${alvo.nome}`);
    simultaneas--;
    return { status: 'publicado', mensagem: 'ok' };
  });
  await pausa(150);
  writeFileSync(join(raiz, 'datasets', 'dsA.js'), `${IMPL}// a\n`);
  writeFileSync(join(raiz, 'forms', 'formA', 'formA.html'), '<form name="form"><input name="a"><input name="a2"></form>\n');
  writeFileSync(join(raiz, 'forms', 'formA', 'events', 'displayFields.js'), 'function displayFields(form, customHTML) {}\n');
  await esperar(() => linhas.length === 2);
  // Um salvamento durante a publicação entra na fila e sai depois, sem atropelar.
  writeFileSync(join(raiz, 'datasets', 'dsB.js'), `${IMPL}// b\n`);
  await esperar(() => linhas.length === 3);
  assert.equal(maximo, 1, 'nunca duas publicações ao mesmo tempo');
  assert.deepEqual(ordem.sort(), ['dataset:dsA', 'dataset:dsB', 'form:formA']);
  assert.deepEqual(linhas.find((l) => l.tipo === 'form')!.arquivos, ['forms/formA/events/displayFields.js', 'forms/formA/formA.html']);
});

test('watch: a falha de um arquivo vira a linha dele e o resto continua; o próximo salvamento tenta de novo', async (t) => {
  const raiz = projeto(t);
  let recusar = true;
  const { linhas } = comecar(t, raiz, async (alvo) => {
    if (alvo.nome === 'dsA' && recusar) throw Object.assign(new Error('o servidor recusou\ncom detalhe'), {});
    return { status: 'publicado', mensagem: 'ok' };
  });
  await pausa(150);
  writeFileSync(join(raiz, 'datasets', 'dsA.js'), `${IMPL}// quebrado\n`);
  writeFileSync(join(raiz, 'datasets', 'dsB.js'), `${IMPL}// b\n`);
  await esperar(() => linhas.length === 2);
  const falha = linhas.find((l) => l.nome === 'dsA')!;
  assert.deepEqual([falha.status, falha.codigo, falha.mensagem], ['falhou', 7, 'o servidor recusou com detalhe'], 'uma linha só, com o código 7 de erro do servidor');
  assert.equal(linhas.find((l) => l.nome === 'dsB')!.status, 'publicado');

  // Não repete sozinho...
  await pausa(300);
  assert.equal(linhas.length, 2);
  // ...mas salvar de novo, mesmo sem mudar o conteúdo, tenta outra vez.
  recusar = false;
  writeFileSync(join(raiz, 'datasets', 'dsA.js'), `${IMPL}// quebrado\n`);
  await esperar(() => linhas.length === 3);
  assert.equal(linhas[2]!.status, 'publicado');
});

test('watch: depois de parar não publica mais nada', async (t) => {
  const raiz = projeto(t);
  const { linhas, obs } = comecar(t, raiz, async () => ({ status: 'publicado', mensagem: 'ok' }));
  await pausa(150);
  await obs.parar();
  writeFileSync(join(raiz, 'datasets', 'dsA.js'), `${IMPL}// depois\n`);
  await pausa(300);
  assert.equal(linhas.length, 0);
});

test('linha de texto, --debounce e as pastas observadas', (t) => {
  const p: Publicacao = { quando: '2026-11-24T10:11:12.000Z', tipo: 'dataset', nome: 'dsA', arquivos: ['datasets/dsA.js'], status: 'publicado', mensagem: '120 bytes, conferido', lint: { erros: 1, avisos: 2 }, ms: 40 };
  assert.equal(linhaDeTexto(p), '10:11:12  publicado  dataset dsA — 120 bytes, conferido · lint: 1 erro(s), 2 aviso(s)');
  assert.equal(linhaDeTexto(p).includes('\n'), false);
  assert.deepEqual([lerDebounce(undefined), lerDebounce('250'), lerDebounce('250ms'), lerDebounce('2s')], [500, 250, 250, 2000]);
  assert.throws(() => lerDebounce('meio segundo'), (e: { codigo?: number }) => e.codigo === 2);

  const raiz = projeto(t);
  assert.deepEqual(pastasParaObservar(raiz, []).map((p) => p.slice(raiz.length + 1)), ['datasets', 'events', 'mechanisms', 'forms', 'workflow/scripts']);
  // Uma pasta dentro de outra já observada não é observada duas vezes.
  assert.deepEqual(pastasParaObservar(raiz, ['forms', 'forms/formA', 'datasets'], raiz).map((p) => p.slice(raiz.length + 1)), ['forms', 'datasets']);
  assert.throws(() => pastasParaObservar(raiz, ['naoexiste'], raiz), (e: { codigo?: number }) => e.codigo === 3);
  assert.throws(() => pastasParaObservar(raiz, ['datasets/dsA.js'], raiz), (e: { codigo?: number }) => e.codigo === 2);
  assert.throws(() => pastasParaObservar(raiz, [tmpdir()], raiz), (e: { codigo?: number }) => e.codigo === 2);
});

// --- Contra o Fluig de mentira -----------------------------------------------------------------

const WSDL = readFileSync(new URL('./fixtures/wsdl/ECMDatasetService.wsdl', import.meta.url), 'utf8');
const envelope = (corpo: string) => `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${corpo}</soap:Body></soap:Envelope>`;
const LISTA = envelope(`<ns:findAllFormulariesDatasetsResponse xmlns:ns="http://ws.dataservice.ecm.technology.totvs.com/"><dataset><item><datasetId>dsA</datasetId><type>CUSTOM</type></item></dataset></ns:findAllFormulariesDatasetsResponse>`);
const OK = envelope(`<ns:updateDatasetResponse xmlns:ns="http://ws.dataservice.ecm.technology.totvs.com/"><dataset>ok</dataset></ns:updateDatasetResponse>`);

/** Um Fluig com o dataset dsA, que guarda o que recebe e devolve no loadDataset (para o push conferir). */
async function fluigComDataset(recusar = false) {
  let impl = 'antigo';
  const fluig = await fakeFluig({
    '/portal/api/servlet/login.do': { headers: { 'set-cookie': 'JSESSIONID=abc; Path=/' } },
    '/ecm/api/rest/ecm/dataset/loadDataset': () => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: { datasetPK: { datasetId: 'dsA' }, datasetDescription: 'desc', datasetImpl: impl } }) }),
    '/webdesk/ECMDatasetService': (req) => {
      if (req.method === 'GET') return { headers: { 'content-type': 'text/xml' }, body: WSDL };
      if (req.body.includes('findAllFormulariesDatasets')) return { headers: { 'content-type': 'text/xml' }, body: LISTA };
      if (recusar) return { status: 500, headers: { 'content-type': 'text/xml' }, body: envelope('<soap:Fault><faultcode>soap:Server</faultcode><faultstring>erro de sintaxe no dataset</faultstring></soap:Fault>') };
      const enviado = /<impl>([\s\S]*?)<\/impl>/.exec(req.body)?.[1];
      if (enviado !== undefined) impl = enviado.replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      return { headers: { 'content-type': 'text/xml' }, body: OK };
    },
  });
  const u = new URL(fluig.url);
  const server: Server = { host: u.hostname, port: Number(u.port), ssl: false, username: 'integracao', companyId: 1, userCode: 'Integracao.Fluig', passwordEnv: 'FLUIG_TESTE_WATCH_PASSWORD' };
  const escritas = () => fluig.requests.filter((r) => /updateDataset|addDataset/.test(r.body));
  return { fluig, server, escritas };
}

test('publicador do servidor: atualiza o dataset que existe e confere; o que não existe falha com o comando de criação, sem escrever', async (t) => {
  const raiz = projeto(t);
  const f = await fluigComDataset();
  t.after(() => f.fluig.close());
  const publicar = publicadorDoServidor(f.server, 'senha', raiz, 'hml');

  const r = await publicar({ tipo: 'dataset', nome: 'dsA', arquivo: 'datasets/dsA.js' });
  assert.equal(r.status, 'publicado');
  assert.match(r.mensagem, /bytes, conferido/);
  assert.equal(f.escritas().length, 1);

  await assert.rejects(() => publicar({ tipo: 'dataset', nome: 'dsB', arquivo: 'datasets/dsB.js' }), (e: { codigo?: number; message: string }) => {
    assert.equal(e.codigo, 6);
    assert.match(e.message, /O watch só atualiza; para criar: fluigctl push dataset datasets\/dsB\.js --server hml --create/);
    return true;
  });
  assert.equal(f.escritas().length, 1, 'o dataset que não existe não foi criado');
});

test('publicador do servidor: servidor de produção nunca recebe escrita, mesmo se chegasse até ele', async (t) => {
  const raiz = projeto(t);
  const f = await fluigComDataset();
  t.after(() => f.fluig.close());
  await assert.rejects(() => publicadorDoServidor({ ...f.server, prod: true }, 'senha', raiz, 'prod')({ tipo: 'dataset', nome: 'dsA', arquivo: 'datasets/dsA.js' }), (e: { codigo?: number }) => e.codigo === 5);
  assert.equal(f.escritas().length, 0);
});

// --- O comando inteiro, como um processo -------------------------------------------------------

function ambienteCli(t: test.TestContext, server: Server, prod = false) {
  const home = mkdtempSync(join(tmpdir(), 'fluigctl-watch-cli-')), cfg = join(home, 'cfg'), estado = join(home, 'estado');
  mkdirSync(join(cfg, 'fluigctl'), { recursive: true });
  writeFileSync(join(cfg, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { ...server, ...(prod ? { prod: true } : {}) } } }), { mode: 0o600 });
  chmodSync(join(cfg, 'fluigctl', 'servers.json'), 0o600);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { ...process.env, XDG_CONFIG_HOME: cfg, XDG_STATE_HOME: estado, FLUIG_TESTE_WATCH_PASSWORD: 'senha' };
}

test('watch em servidor de produção: recusa logo de cara com código 5, mesmo para uma pessoa num terminal, sem tocar o servidor', async (t) => {
  const raiz = projeto(t);
  const f = await fluigComDataset();
  t.after(() => f.fluig.close());
  const env = ambienteCli(t, f.server, true);
  for (const ator of ['humano', 'agente']) {
    const r = spawnSync(process.execPath, [BIN, 'watch', '--server', 'hml'], { cwd: raiz, env: { ...env, FLUIGCTL_ATOR: ator }, input: '', encoding: 'utf8', timeout: 10000 });
    assert.equal(r.status, 5, `${ator}: ${r.stderr}`);
    assert.equal(r.stdout, '');
  }
  const humano = spawnSync(process.execPath, [BIN, 'watch', '--server', 'hml'], { cwd: raiz, env: { ...env, FLUIGCTL_ATOR: 'humano' }, input: '', encoding: 'utf8', timeout: 10000 });
  assert.match(humano.stderr, /marcado como produção: o watch não publica em produção, nem num terminal/);
  assert.equal(f.fluig.requests.length, 0, 'nenhuma requisição ao servidor');
});

test('watch --json: uma linha JSON por publicação, avisos no stderr, e Ctrl+C sai com 0', async (t) => {
  const raiz = projeto(t);
  const f = await fluigComDataset();
  t.after(() => f.fluig.close());
  const env = ambienteCli(t, f.server);
  const filho = spawn(process.execPath, [BIN, 'watch', '--server', 'hml', '--json', '--debounce', '100', 'datasets'], { cwd: raiz, env: { ...env, FLUIGCTL_ATOR: 'humano' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  filho.stdout.on('data', (c: Buffer) => { stdout += c.toString(); });
  filho.stderr.on('data', (c: Buffer) => { stderr += c.toString(); });
  const saida = new Promise<number | null>((ok) => filho.on('exit', (codigo) => ok(codigo)));
  t.after(() => { if (filho.exitCode === null) filho.kill('SIGKILL'); });

  await esperar(() => stderr.includes('observando datasets/'));
  await pausa(150);
  // Código fora do ES5: o lint conta, mas não bloqueia; com --json os achados não sujam o stdout.
  writeFileSync(join(raiz, 'datasets', 'dsA.js'), 'function createDataset() { const x = 1; return null; }\n');
  await esperar(() => stdout.split('\n').filter(Boolean).length >= 1);
  writeFileSync(join(raiz, 'datasets', 'dsB.js'), `${IMPL}// novo\n`);
  await esperar(() => stdout.split('\n').filter(Boolean).length >= 2);

  filho.kill('SIGINT');
  assert.equal(await saida, 0, stderr);
  const linhas = stdout.trim().split('\n').map((l) => JSON.parse(l) as Publicacao);
  assert.equal(linhas.length, 2);
  assert.deepEqual([linhas[0]!.nome, linhas[0]!.status], ['dsA', 'publicado']);
  assert.ok(linhas[0]!.lint && linhas[0]!.lint.erros + linhas[0]!.lint.avisos > 0, 'a contagem do lint vai na linha');
  assert.deepEqual([linhas[1]!.nome, linhas[1]!.status, linhas[1]!.codigo], ['dsB', 'falhou', 6]);
  assert.doesNotMatch(stderr, /lint:/, 'com --json os achados do lint não saem');
  assert.equal(f.escritas().length, 1);
});
