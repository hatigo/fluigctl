import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'acorn';

import { startStandaloneSimulator } from '../src/sim/server.js';
import { startWebApp } from '../src/web/server.js';

function criarProjetoWebFixture(root: string) {
  mkdirSync(join(root, 'workflow/diagrams'), { recursive: true });
  mkdirSync(join(root, 'forms/formSim/events'), { recursive: true });
  mkdirSync(join(root, 'datasets'), { recursive: true });

  const processXml = `<?xml version="1.0" encoding="ASCII"?>
<xmi:XMI xmi:version="2.0" xmlns:xmi="http://www.omg.org/XMI" xmlns:bpmn2="http://www.omg.org/spec/BPMN/20100524/MODEL-XMI" xmlns:pi="http://eclipse.org/graphiti/mm/pictograms">
  <pi:Diagram diagramTypeId="BPMNdiagram" name="fluxoSim">
    <children><graphicsAlgorithm x="40" y="60" width="35" height="35"/><link businessObjects="startevent1"/></children>
    <children><graphicsAlgorithm x="160" y="40" width="106" height="76"/><link businessObjects="task2"/></children>
    <children><graphicsAlgorithm x="320" y="60" width="35" height="35"/><link businessObjects="endevent3"/></children>
  </pi:Diagram>
  <bpmn2:BpmnProcess id="fluxoSim" name="Fluxo Simulado" version="1" cardIndex="formSim"/>
  <bpmn2:BpmnStartEvent id="startevent1" name="In&#237;cio" outgoing="f1" type="10"/>
  <bpmn2:BpmnTask id="task2" name="Revisar" incoming="f1" outgoing="f2" type="80"/>
  <bpmn2:BpmnEndEvent id="endevent3" name="Fim" incoming="f2" type="60"/>
  <bpmn2:SequenceFlow id="f1" name="" sourceRef="startevent1" targetRef="task2"/>
  <bpmn2:SequenceFlow id="f2" name="" sourceRef="task2" targetRef="endevent3"/>
</xmi:XMI>`;
  writeFileSync(join(root, 'workflow/diagrams/fluxoSim.process'), processXml, 'latin1');

  writeFileSync(join(root, 'forms/formSim/formSim.html'), `<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="/style-guide/css/fluig-style-guide-flat.min.css">
  <script src="/portal/resources/js/jquery/jquery.js"></script>
  <script src="/style-guide/js/fluig-style-guide.min.js"></script>
</head>
<body>
  <div class="fluig-style-guide"><form name="form"><input type="text" name="titulo" id="titulo"></form></div>
</body>
</html>`);
  writeFileSync(join(root, 'forms/formSim/events/displayFields.js'), `function displayFields(form, customHTML) {
  customHTML.append("<script>window.__SIM_DISPLAY_OK = true;</script>");
}`);
  writeFileSync(join(root, 'datasets/dsSaudacao.js'), `function createDataset() {
  var ds = DatasetBuilder.newDataset();
  ds.addColumn("MSG");
  ds.addRow(["ola-local"]);
  return ds;
}`);
}

test('sim.js compila como ES module válido sem erro de sintaxe', () => {
  const codigo = readFileSync(join(process.cwd(), 'src/web/assets/sim.js'), 'utf8');
  assert.doesNotThrow(() => parse(codigo, { ecmaVersion: 'latest', sourceType: 'module' }));
});

test('API do Simulador funciona no fluigctl ui, no servidor standalone e serve Style Guide offline no iframe', async () => {
  const home = mkdtempSync(join(tmpdir(), 'fluigctl-sim-web-'));
  const root = join(home, 'projeto');
  const cacheVazio = join(home, 'cache-vazio');
  criarProjetoWebFixture(root);

  const web = await startWebApp(root, { sim: { cacheDir: cacheVazio } });
  const standalone = await startStandaloneSimulator(root, { cacheDir: cacheVazio });

  try {
    // 1. Testa integração no `fluigctl ui`
    const uiUrl = new URL(web.url);
    const uiToken = uiUrl.hash.slice(1);
    const uiPost = async (path: string, body: unknown = {}) => {
      const r = await fetch(`${uiUrl.origin}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${uiToken}`,
          origin: uiUrl.origin,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 200, `${path} -> HTTP ${r.status}`);
      return r.json() as Promise<Record<string, unknown>>;
    };

    const st = await uiPost('/api/sim/state');
    assert.equal((st['styleGuide'] as { cached: boolean }).cached, false);

    const started = await uiPost('/api/sim/request/start', { processKey: 'fluxoSim', user: 'solicitante' });
    const frameUrl = String(started['frameUrl']);
    assert.ok(frameUrl.startsWith('http://127.0.0.1:'));

    // Frame HTML carrega displayFields e funciona 100% offline com fallback CSS/jQuery/FLUIGC
    const frameRes = await fetch(frameUrl);
    assert.equal(frameRes.status, 200);
    const frameHtml = await frameRes.text();
    assert.ok(frameHtml.includes('window.__SIM_DISPLAY_OK = true'));
    assert.ok(frameHtml.includes('window.DatasetFactory'));

    const frameOrigin = new URL(frameUrl).origin;
    const cssRes = await fetch(`${frameOrigin}/style-guide/css/fluig-style-guide-flat.min.css`);
    assert.equal(cssRes.status, 200);
    assert.ok((await cssRes.text()).includes('.fluig-style-guide'));

    const jqRes = await fetch(`${frameOrigin}/portal/resources/js/jquery/jquery.js`);
    assert.equal(jqRes.status, 200);
    assert.ok((await jqRes.text()).includes('win.jQuery'));

    const fluigcRes = await fetch(`${frameOrigin}/style-guide/js/fluig-style-guide.min.js`);
    assert.equal(fluigcRes.status, 200);
    assert.ok((await fluigcRes.text()).includes('win.FLUIGC'));

    // Movimenta solicitação via API do `fluigctl ui`
    const moved = await uiPost('/api/sim/request/move', { id: 1, fields: { titulo: 'Teste visual' }, user: 'solicitante' });
    assert.equal(moved['ok'], true);
    assert.equal((moved['request'] as { currentState: number }).currentState, 2);

    // 2. Testa servidor standalone (`fluigctl sim`)
    const sHtml = await fetch(standalone.origin);
    assert.equal(sHtml.status, 200);
    assert.ok((await sHtml.text()).includes('fluigctl sim'));

    const sDs = await fetch(`${standalone.origin}/api/sim/dataset/run`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${standalone.token}`,
        origin: standalone.origin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ nome: 'dsSaudacao' }),
    });
    assert.equal(sDs.status, 200);
    const dsJson = (await sDs.json()) as { fonte: string; values: Array<{ MSG: string }> };
    assert.equal(dsJson.fonte, 'local-js');
    assert.equal(dsJson.values[0]!.MSG, 'ola-local');
  } finally {
    await web.close();
    await standalone.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('CLI fluigctl sim ls, dataset e run funcionam com --json', () => {
  const home = mkdtempSync(join(tmpdir(), 'fluigctl-sim-cli-'));
  const root = join(home, 'projeto');
  criarProjetoWebFixture(root);
  const bin = join(process.cwd(), 'bin/fluigctl.js');

  try {
    const lsOut = JSON.parse(execFileSync(process.execPath, [bin, 'sim', 'ls', root, '--json'], { encoding: 'utf8' })) as {
      processes: Array<{ key: string }>;
      datasets: Array<{ nome: string }>;
    };
    assert.equal(lsOut.processes[0]!.key, 'fluxoSim');
    assert.equal(lsOut.datasets[0]!.nome, 'dsSaudacao');

    const dsOut = JSON.parse(execFileSync(process.execPath, [bin, 'sim', 'dataset', 'dsSaudacao', '--dir', root, '--json'], { encoding: 'utf8' })) as {
      fonte: string;
      values: Array<{ MSG: string }>;
    };
    assert.equal(dsOut.fonte, 'local-js');
    assert.equal(dsOut.values[0]!.MSG, 'ola-local');

    const runOut = JSON.parse(execFileSync(process.execPath, [
      bin, 'sim', 'run', 'fluxoSim', '--dir', root, '--field', 'titulo=CLI', '--move', 'auto', '--move', 'auto', '--json',
    ], { encoding: 'utf8' })) as {
      ok: boolean;
      request: { status: string; currentState: number; cardData: Record<string, string> };
    };
    assert.equal(runOut.ok, true);
    assert.equal(runOut.request.status, 'completed');
    assert.equal(runOut.request.currentState, 3);
    assert.equal(runOut.request.cardData['titulo'], 'CLI');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
