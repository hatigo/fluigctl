import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startWebApp } from '../src/web/server.js';

const processo = (id: string, nome: string) => `<?xml version="1.0"?>\n<bpmn2:definitions>\n  <bpmn2:BpmnProcess id="${id}" name="${nome}" cardIndex="1"/>\n</bpmn2:definitions>\n`;

interface Lista { processos: Array<{ chave: string; id: string; nome: string; temDiagrama: boolean; arquivos: Array<{ path: string; nome: string; tipo: string }> }>; truncado: boolean }

async function consultar(t: test.TestContext, montar: (root: string) => void): Promise<Lista> {
  const home = mkdtempSync(join(tmpdir(), 'web-proc-')), root = join(home, 'project');
  mkdirSync(root, { recursive: true });
  montar(root);
  const app = await startWebApp(root, {
    servers: { configFile: join(home, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    sqlHistory: { directory: join(home, 'hist') }, history: { directory: join(home, 'operations') },
  });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const revisao = (await (await fetch(url.origin + '/api/context', { headers })).json()).revision as string;
  const resposta = await fetch(url.origin + '/api/processos', { headers: { ...headers, 'x-fluigctl-context': revisao } });
  assert.equal(resposta.status, 200);
  return resposta.json() as Promise<Lista>;
}

const escrever = (root: string, caminho: string, texto: string) => {
  mkdirSync(join(root, caminho, '..'), { recursive: true });
  writeFileSync(join(root, caminho), texto);
};

test('abas por processo: cada diagrama reúne os próprios scripts, com id e nome lidos do .process', async (t) => {
  const r = await consultar(t, (root) => {
    escrever(root, 'workflow/diagrams/contratacao.process', processo('contratacao', 'Contrata&#xe7;&#xe3;o &amp; Admiss&#xe3;o'));
    escrever(root, 'workflow/diagrams/reembolso.process', processo('reembolso', 'Reembolso'));
    escrever(root, 'workflow/scripts/contratacao.servicetask3.js', 'x');
    escrever(root, 'workflow/scripts/contratacao.beforeStateEntry.js', 'x');
    escrever(root, 'workflow/scripts/reembolso.servicetask39.js', 'x');
    escrever(root, 'datasets/dsA.js', 'fora de processo');
  });
  assert.deepEqual(r.processos.map((p) => p.chave), ['contratacao', 'reembolso']);
  const c = r.processos[0]!;
  assert.equal(c.nome, 'Contratação & Admissão');
  assert.equal(c.id, 'contratacao');
  assert.deepEqual(c.arquivos.map((a) => [a.tipo, a.path]), [
    ['diagrama', 'workflow/diagrams/contratacao.process'],
    ['script', 'workflow/scripts/contratacao.beforeStateEntry.js'],
    ['script', 'workflow/scripts/contratacao.servicetask3.js'],
  ]);
  assert.deepEqual(r.processos[1]!.arquivos.map((a) => a.nome), ['reembolso.process', 'servicetask39']);
  assert.ok(!JSON.stringify(r).includes('dsA'), 'o que não é de processo fica só no explorador de pastas');
});

test('abas por processo: o prefixo mais longo vence e scripts sem diagrama viram um processo à parte', async (t) => {
  const r = await consultar(t, (root) => {
    escrever(root, 'workflow/diagrams/a.process', processo('a', ''));
    escrever(root, 'workflow/diagrams/a.b.process', processo('a.b', ''));
    escrever(root, 'workflow/scripts/a.x.js', 'x');
    escrever(root, 'workflow/scripts/a.b.y.js', 'x');
    escrever(root, 'workflow/scripts/orfao.servicetask1.js', 'x');
  });
  const por = Object.fromEntries(r.processos.map((p) => [p.chave, p]));
  assert.deepEqual(por['a']!.arquivos.map((a) => a.nome), ['a.process', 'x']);
  assert.deepEqual(por['a.b']!.arquivos.map((a) => a.nome), ['a.b.process', 'y']);
  assert.equal(por['orfao']!.temDiagrama, false);
  assert.deepEqual(por['orfao']!.arquivos.map((a) => a.path), ['workflow/scripts/orfao.servicetask1.js']);
});

test('abas por processo: projeto sem workflow devolve lista vazia', async (t) => {
  const r = await consultar(t, (root) => escrever(root, 'datasets/dsA.js', 'x'));
  assert.deepEqual([r.processos, r.truncado], [[], false]);
});
