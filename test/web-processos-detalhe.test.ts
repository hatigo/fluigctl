import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startWebApp } from '../src/web/server.js';

const diagrama = (id: string, cardIndex: string) => `<bpmn2:definitions>\n  <bpmn2:BpmnProcess id="${id}" name="Processo ${id}" cardIndex="${cardIndex}"/>\n</bpmn2:definitions>\n`;
const escrever = (root: string, caminho: string, texto: string) => { mkdirSync(join(root, caminho, '..'), { recursive: true }); writeFileSync(join(root, caminho), texto); };

interface Proc { chave: string; formulario: { situacao: string; nome?: string; pasta?: string; aviso?: string }; arquivos: Array<{ path: string; tipo: string; estado?: string }>; usados: Array<{ tipo: string; nome: string; path: string; usos: number; estado?: string }>; mudados: number; itens: { proprios: string[]; usados: string[] } }

async function montar(t: test.TestContext, montar: (root: string) => void, formularios?: Array<{ documentId: number; documentDescription: string }>) {
  const home = mkdtempSync(join(tmpdir(), 'web-proc2-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(root, { recursive: true });
  montar(root);
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } }, sqlHistory: { directory: join(home, 'hist') },
    processos: { formularios: async () => { if (!formularios) throw new Error('rede'); return formularios; } },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const contexto = async () => ({ 'x-fluigctl-context': (await (await fetch(url.origin + '/api/context', { headers })).json()).revision as string });
  const post = async (caminho: string, corpo: unknown) => fetch(url.origin + caminho, { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json', ...(await contexto()) }, body: JSON.stringify(corpo) });
  const servidor = async () => {
    const lista = await (await fetch(url.origin + '/api/servers', { headers })).json();
    await fetch(url.origin + '/api/servers/save', { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json' }, body: JSON.stringify({ revision: lista.revision, mode: 'create', name: 'hml', host: 'hml.exemplo', port: 8080, ssl: false, username: 'u', password: 'x', prod: false }) });
    return (await (await fetch(url.origin + '/api/servers', { headers })).json()).revision as string;
  };
  const listar = async (corpo: object = {}) => { const r = await post('/api/processos/listar', corpo); assert.equal(r.status, 200, await r.clone().text()); return r.json() as Promise<{ processos: Proc[]; git: boolean; formulariosNaoLidos?: string }>; };
  return { root, post, listar, servidor };
}

test('abas por processo: o formulário vem do que o diagrama aponta - o nome vale direto, o número precisa da conexão', async (t) => {
  const h = await montar(t, (root) => {
    escrever(root, 'workflow/diagrams/porNome.process', diagrama('porNome', 'formA'));
    escrever(root, 'workflow/diagrams/porNumero.process', diagrama('porNumero', '16'));
    escrever(root, 'workflow/diagrams/semForm.process', diagrama('semForm', ''));
    escrever(root, 'workflow/diagrams/perdido.process', diagrama('perdido', '99'));
    escrever(root, 'forms/formA/formA.html', '<html></html>');
    escrever(root, 'forms/formA/events/validateForm.js', 'function validateForm(){}');
    escrever(root, 'forms/formB/formB.html', '<html></html>');
  }, [{ documentId: 16, documentDescription: 'formB' }]);
  const sem = await h.listar();
  const por = (r: { processos: Proc[] }) => Object.fromEntries(r.processos.map((p) => [p.chave, p]));
  assert.deepEqual([por(sem)['porNome']!.formulario.situacao, por(sem)['porNome']!.formulario.pasta], ['local', 'forms/formA']);
  assert.deepEqual(por(sem)['porNome']!.arquivos.filter((a) => a.tipo === 'formulario').map((a) => a.path), ['forms/formA/events/validateForm.js', 'forms/formA/formA.html']);
  assert.equal(por(sem)['porNumero']!.formulario.situacao, 'sem-conexao');
  assert.match(por(sem)['porNumero']!.formulario.aviso!, /nº 16.*conexão/);
  assert.equal(por(sem)['semForm']!.formulario.situacao, 'nenhum');

  const revision = await h.servidor();
  const com = await h.listar({ server: 'hml', revision });
  assert.deepEqual([por(com)['porNumero']!.formulario.situacao, por(com)['porNumero']!.formulario.nome, por(com)['porNumero']!.formulario.pasta], ['servidor', 'formB', 'forms/formB']);
  assert.deepEqual(por(com)['porNumero']!.itens.proprios, ['diagram:workflow/diagrams/porNumero.process', 'form:forms/formB']);
  assert.equal(por(com)['perdido']!.formulario.situacao, 'nao-achado');
  assert.match(por(com)['perdido']!.formulario.aviso!, /não tem um formulário nº 99/);
});

test('abas por processo: se a conexão falha ao listar formulários, o resto continua e a tela é avisada', async (t) => {
  const h = await montar(t, (root) => escrever(root, 'workflow/diagrams/x.process', diagrama('x', '5')));
  const revision = await h.servidor();
  const r = await h.listar({ server: 'hml', revision });
  assert.equal(r.processos[0]!.formulario.situacao, 'sem-conexao');
  assert.match(r.formulariosNaoLidos!, /Não foi possível ler os formulários/);
  assert.equal((await h.post('/api/processos/listar', { server: 'hml', revision, extra: 1 })).status, 400);
});

test('abas por processo: datasets e mecanismos que o código do processo e do formulário chamam, sem contar log nem comentário', async (t) => {
  const h = await montar(t, (root) => {
    escrever(root, 'workflow/diagrams/p.process', diagrama('p', 'formP'));
    escrever(root, 'workflow/scripts/p.servicetask1.js', 'var d = DatasetFactory.getDataset("dsUsado", null, null, null);\nlog.info("dsSoNoLog");\n// dsSoComentario\n');
    escrever(root, 'forms/formP/formP.html', '<script>consulta("dsDoForm");</script>');
    escrever(root, 'forms/formP/consultas.js', 'var m = "MEC_USADO";');
    escrever(root, 'datasets/sub/dsUsado.js', 'x');
    escrever(root, 'datasets/dsDoForm.js', 'x');
    escrever(root, 'datasets/dsSoNoLog.js', 'x');
    escrever(root, 'datasets/dsSoComentario.js', 'x');
    escrever(root, 'datasets/dsNaoUsado.js', 'x');
    escrever(root, 'mechanisms/MEC_USADO.js', 'x');
  });
  const p = (await h.listar()).processos[0]!;
  assert.deepEqual(p.usados.map((u) => [u.tipo, u.nome, u.path]), [
    ['dataset', 'dsDoForm', 'datasets/dsDoForm.js'],
    ['dataset', 'dsUsado', 'datasets/sub/dsUsado.js'],
    ['mecanismo', 'MEC_USADO', 'mechanisms/MEC_USADO.js'],
  ]);
  assert.deepEqual(p.itens.usados, ['dataset:datasets/dsDoForm.js', 'dataset:datasets/sub/dsUsado.js', 'mechanism:mechanisms/MEC_USADO.js']);
});

test('abas por processo: o estado de cada arquivo no git e a contagem da aba; sem git, sem estado', async (t) => {
  const h = await montar(t, (root) => {
    escrever(root, 'workflow/diagrams/p.process', diagrama('p', ''));
    escrever(root, 'workflow/scripts/p.servicetask1.js', 'v1');
    escrever(root, 'workflow/scripts/p.servicetask2.js', 'v1');
    const git = (...a: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
    git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'base');
    writeFileSync(join(root, 'workflow/scripts/p.servicetask1.js'), 'v2');
    escrever(root, 'workflow/scripts/p.servicetask3.js', 'novo');
  });
  const r = await h.listar();
  assert.equal(r.git, true);
  const p = r.processos[0]!;
  assert.deepEqual(p.arquivos.map((a) => [a.path.replace(/^.*\//, ''), a.estado ?? null]), [['p.process', null], ['p.servicetask1.js', 'M'], ['p.servicetask2.js', null], ['p.servicetask3.js', '?']]);
  assert.equal(p.mudados, 2);

  const sem = await montar(t, (root) => escrever(root, 'workflow/diagrams/p.process', diagrama('p', '')));
  const rs = await sem.listar();
  assert.equal(rs.git, false);
  assert.equal(rs.processos[0]!.mudados, 0);
});

test('abas por processo: conferir confere só os arquivos de código daquele processo', async (t) => {
  const h = await montar(t, (root) => {
    escrever(root, 'workflow/diagrams/a.process', diagrama('a', ''));
    escrever(root, 'workflow/scripts/a.servicetask1.js', 'var ok = 1;\n');
    escrever(root, 'workflow/diagrams/b.process', diagrama('b', ''));
    escrever(root, 'workflow/scripts/b.servicetask1.js', 'const x = () => 1;\n');
  });
  const a = await (await h.post('/api/processos/conferir', { chave: 'a' })).json();
  const b = await (await h.post('/api/processos/conferir', { chave: 'b' })).json();
  assert.equal(a.conferidos, 1);
  assert.equal(b.conferidos, 1);
  assert.ok(a.erros + a.avisos < b.erros + b.avisos, 'o ES6 de b é achado; o código de a, não');
  assert.ok(b.achados.every((x: { arquivo: string }) => x.arquivo.includes('b.servicetask1')), 'só o arquivo daquele processo');
  assert.equal((await h.post('/api/processos/conferir', { chave: 'nao-existe' })).status, 404);
  assert.equal((await h.post('/api/processos/conferir', {})).status, 400);
});

test('abas por processo: conferir inclui os arquivos do formulário quando o cardIndex é numérico e há conexão', async (t) => {
  const h = await montar(t, (root) => {
    escrever(root, 'workflow/diagrams/p.process', diagrama('p', '16'));
    escrever(root, 'workflow/scripts/p.servicetask1.js', 'var ok = 1;\n');
    escrever(root, 'forms/formB/formB.html', '<html><body><input name="x" disabled></body></html>');
  }, [{ documentId: 16, documentDescription: 'formB' }]);
  const semConexao = await (await h.post('/api/processos/conferir', { chave: 'p' })).json();
  assert.equal(semConexao.conferidos, 1, 'sem conexão confere só o script');
  assert.equal(semConexao.erros, 0);

  const revision = await h.servidor();
  const comConexao = await (await h.post('/api/processos/conferir', { chave: 'p', server: 'hml', revision })).json();
  assert.equal(comConexao.conferidos, 2, 'com conexão inclui o formulário resolvido pelo servidor');
  assert.equal(comConexao.erros, 1);
  assert.ok(comConexao.achados.some((a: { regra: string; arquivo: string }) => a.regra === 'campo-desabilitado' && a.arquivo.includes('formB.html')));
});
