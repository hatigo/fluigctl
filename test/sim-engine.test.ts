import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { FluigSimulator } from '../src/sim/engine.js';

/** Monta um projeto Fluig completo em pasta temporária (diagrama, formulário, eventos, scripts, mecanismo, dataset e template de e-mail). */
function criarProjetoSimFixture(base: string) {
  mkdirSync(join(base, 'workflow/diagrams'), { recursive: true });
  mkdirSync(join(base, 'workflow/scripts'), { recursive: true });
  mkdirSync(join(base, 'forms/formPedido/events'), { recursive: true });
  mkdirSync(join(base, 'datasets'), { recursive: true });
  mkdirSync(join(base, 'mechanisms'), { recursive: true });
  mkdirSync(join(base, 'templates_email'), { recursive: true });

  // Diagrama completo:
  // startevent4 -> task5 (Aprovar, MEC_APROVADORES) -> exclusivegateway6 (Aprovado?)
  //   - decisao == 'aprovado' -> servicetask7 (Integrar RM, com error8 -> task9 Tratar Erro [Pool Grupo: suporte_processos] -> servicetask7)
  //       -> intermediatetimer10 -> endevent11
  //   - decisao == 'reprovado' -> task12 (Ajustar, Executor Atividade startevent4) -> task5
  const condicoesXml = [
    '<list>',
    '  <org.eclipse.bpmn2.impl.ConditionImpl>',
    '    <order>1</order>',
    '    <expression></expression>',
    '    <targetTask>servicetask7</targetTask>',
    '    <conditionType>1</conditionType>',
    '    <rules>',
    '      <com.totvs.tds.ecm.workflow.model.ConditionProcessAutomaticRules>',
    '        <tenantId>0</tenantId><version>0</version><sequence>6</sequence><expressionOrder>1</expressionOrder><ruleOrder>1</ruleOrder>',
    '        <field>decisao</field><value>aprovado</value><operator>1</operator><valueType>0</valueType>',
    '      </com.totvs.tds.ecm.workflow.model.ConditionProcessAutomaticRules>',
    '    </rules>',
    '  </org.eclipse.bpmn2.impl.ConditionImpl>',
    '  <org.eclipse.bpmn2.impl.ConditionImpl>',
    '    <order>2</order>',
    '    <expression></expression>',
    '    <targetTask>task12</targetTask>',
    '    <conditionType>1</conditionType>',
    '    <rules>',
    '      <com.totvs.tds.ecm.workflow.model.ConditionProcessAutomaticRules>',
    '        <tenantId>0</tenantId><version>0</version><sequence>6</sequence><expressionOrder>2</expressionOrder><ruleOrder>1</ruleOrder>',
    '        <field>decisao</field><value>reprovado</value><operator>1</operator><valueType>0</valueType>',
    '      </com.totvs.tds.ecm.workflow.model.ConditionProcessAutomaticRules>',
    '    </rules>',
    '  </org.eclipse.bpmn2.impl.ConditionImpl>',
    '</list>',
  ].join('\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

  const poolSuporteXml = [
    '<org.eclipse.bpmn2.impl.AssignmentControllerPoolGroup>',
    '  <groupId>suporte_processos</groupId>',
    '  <mechanismName>Pool Grupo</mechanismName>',
    '</org.eclipse.bpmn2.impl.AssignmentControllerPoolGroup>',
  ].join('\n').replace(/</g, '&lt;');

  const executorInicioXml = [
    '<org.eclipse.bpmn2.impl.AssignmentControllerExecutorMechanism>',
    '  <idNode>startevent4</idNode>',
    '  <returns>1</returns>',
    '  <mechanismName>Executor Atividade</mechanismName>',
    '</org.eclipse.bpmn2.impl.AssignmentControllerExecutorMechanism>',
  ].join('\n').replace(/</g, '&lt;');

  const customMechXml = [
    '<org.eclipse.bpmn2.impl.AssignmentControllerCustom>',
    '  <mechanismName>MEC_APROVADORES</mechanismName>',
    '</org.eclipse.bpmn2.impl.AssignmentControllerCustom>',
  ].join('\n').replace(/</g, '&lt;');

  const processXml = `<?xml version="1.0" encoding="ASCII"?>
<xmi:XMI xmi:version="2.0" xmlns:xmi="http://www.omg.org/XMI" xmlns:bpmn2="http://www.omg.org/spec/BPMN/20100524/MODEL-XMI" xmlns:pi="http://eclipse.org/graphiti/mm/pictograms">
  <pi:Diagram diagramTypeId="BPMNdiagram" name="pedido">
    <children><graphicsAlgorithm x="40" y="60" width="35" height="35"/><link businessObjects="startevent4"/></children>
    <children><graphicsAlgorithm x="140" y="40" width="106" height="76"/><link businessObjects="task5"/></children>
    <children><graphicsAlgorithm x="300" y="48" width="60" height="60"/><link businessObjects="exclusivegateway6"/></children>
    <children><graphicsAlgorithm x="420" y="40" width="106" height="76"/><link businessObjects="servicetask7"/></children>
    <children><graphicsAlgorithm x="510" y="100" width="30" height="30"/><link businessObjects="error8"/></children>
    <children><graphicsAlgorithm x="420" y="160" width="106" height="76"/><link businessObjects="task9"/></children>
    <children><graphicsAlgorithm x="580" y="60" width="35" height="35"/><link businessObjects="intermediatetimer10"/></children>
    <children><graphicsAlgorithm x="680" y="60" width="35" height="35"/><link businessObjects="endevent11"/></children>
    <children><graphicsAlgorithm x="300" y="180" width="106" height="76"/><link businessObjects="task12"/></children>
  </pi:Diagram>
  <bpmn2:BpmnProcess id="pedido" name="Pedido de Compra" version="1" cardIndex="formPedido"/>
  <bpmn2:BpmnStartEvent id="startevent4" name="In&#237;cio" outgoing="flow1" type="10"/>
  <bpmn2:BpmnTask id="task5" name="Aprovar Pedido" incoming="flow1 flow8" outgoing="flow2" type="80" managerMechanism="MEC_APROVADORES" managerAssignmentControllerString="${customMechXml}"/>
  <bpmn2:BpmnGateway id="exclusivegateway6" name="Aprovado?" incoming="flow2" outgoing="flow3 flow7" type="120" condition="${condicoesXml}"/>
  <bpmn2:BpmnTask id="servicetask7" name="Integrar RM" incoming="flow3 flow6" outgoing="flow4" type="82" executionType="1" attachedEvents="error8"/>
  <bpmn2:BpmnIntermediateEvent id="error8" name="Erro Integrar" outgoing="flow5" type="43" parentTask="servicetask7"/>
  <bpmn2:BpmnTask id="task9" name="Tratar Erro RM" incoming="flow5" outgoing="flow6" type="80" managerMechanism="Pool Grupo" managerAssignmentControllerString="${poolSuporteXml}"/>
  <bpmn2:BpmnIntermediateEvent id="intermediatetimer10" name="Aguardar Confer&#234;ncia" incoming="flow4" outgoing="flow9" type="32"/>
  <bpmn2:BpmnEndEvent id="endevent11" name="Fim" incoming="flow9" type="60"/>
  <bpmn2:BpmnTask id="task12" name="Ajustar Pedido" incoming="flow7" outgoing="flow8" type="80" managerMechanism="Executor Atividade" managerAssignmentControllerString="${executorInicioXml}"/>
  <bpmn2:SequenceFlow id="flow1" name="" sourceRef="startevent4" targetRef="task5"/>
  <bpmn2:SequenceFlow id="flow2" name="" sourceRef="task5" targetRef="exclusivegateway6"/>
  <bpmn2:SequenceFlow id="flow3" name="Sim" sourceRef="exclusivegateway6" targetRef="servicetask7"/>
  <bpmn2:SequenceFlow id="flow4" name="" sourceRef="servicetask7" targetRef="intermediatetimer10"/>
  <bpmn2:SequenceFlow id="flow5" name="" sourceRef="error8" targetRef="task9"/>
  <bpmn2:SequenceFlow id="flow6" name="" sourceRef="task9" targetRef="servicetask7"/>
  <bpmn2:SequenceFlow id="flow7" name="N&#227;o" sourceRef="exclusivegateway6" targetRef="task12"/>
  <bpmn2:SequenceFlow id="flow8" name="" sourceRef="task12" targetRef="task5"/>
  <bpmn2:SequenceFlow id="flow9" name="" sourceRef="intermediatetimer10" targetRef="endevent11"/>
</xmi:XMI>`;
  writeFileSync(join(base, 'workflow/diagrams/pedido.process'), processXml, 'latin1');

  writeFileSync(join(base, 'forms/formPedido/formPedido.html'), `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="/style-guide/css/fluig-style-guide-flat.min.css">
  <script src="/portal/resources/js/jquery/jquery.js"></script>
  <script src="/style-guide/js/fluig-style-guide.min.js"></script>
  <script src="/webdesk/vcXMLRPC.js"></script>
</head>
<body>
<div class="fluig-style-guide">
  <form name="form" role="form">
    <div id="secaoAprovacao">
      <select name="decisao" id="decisao" class="form-control">
        <option value="">Selecione</option>
        <option value="aprovado">Aprovar</option>
        <option value="reprovado">Reprovar</option>
      </select>
    </div>
    <input type="text" name="descricao" id="descricao" class="form-control">
    <input type="hidden" name="idfluig">
    <input type="hidden" name="matriculaSolicitante">
    <input type="hidden" name="forcarErroRM">
    <input type="hidden" name="idmov">
    <table tablename="itens" class="table">
      <thead><tr><th>Produto</th></tr></thead>
      <tbody><tr><td><input type="text" name="itemProduto"></td></tr></tbody>
    </table>
  </form>
</div>
</body>
</html>`);

  writeFileSync(join(base, 'forms/formPedido/events/displayFields.js'), `function displayFields(form, customHTML) {
  var atividade = parseInt(getValue("WKNumState"), 10);
  var user = getValue("WKUser");
  if (atividade == 4) {
    form.setValue("idfluig", getValue("WKNumProces"));
    form.setValue("matriculaSolicitante", user);
    form.setVisibleById("secaoAprovacao", false);
  }
  customHTML.append("<script>window.__DISPLAY_RAN = true; window.__ATIV_DISPLAY = " + atividade + ";</script>");
}`);

  writeFileSync(join(base, 'forms/formPedido/events/enableFields.js'), `function enableFields(form) {
  var atividade = parseInt(getValue("WKNumState"), 10);
  if (atividade == 5) {
    form.setEnabled("descricao", false);
  }
}`);

  writeFileSync(join(base, 'forms/formPedido/events/validateForm.js'), `function validateForm(form) {
  var atividade = parseInt(getValue("WKNumState"), 10);
  var erros = [];
  if (atividade == 4) {
    if (!String(form.getValue("descricao") || "").trim()) erros.push("Descrição");
    var idx = form.getChildrenIndexes("itens");
    if (idx.length === 0) erros.push("Ao menos um item");
  }
  if (atividade == 5 && !String(form.getValue("decisao") || "").trim()) {
    erros.push("Decisão");
  }
  if (erros.length) {
    throw "Campos obrigatórios: " + erros.join(", ");
  }
}`);

  writeFileSync(join(base, 'mechanisms/MEC_APROVADORES.js'), `function resolve(process, colleague) {
  var lista = new java.util.ArrayList();
  lista.add("aprovador1");
  return lista;
}`);

  writeFileSync(join(base, 'workflow/scripts/pedido.beforeTaskSave.js'), `function beforeTaskSave(colleagueId, nextSequenceId, userList) {
  var d = hAPI.getCardValue("decisao");
  if (d) globalVars.put("ultimaDecisao", d);
}`);

  writeFileSync(join(base, 'workflow/scripts/pedido.beforeStateEntry.js'), `function beforeStateEntry(sequenceId) {
  if (sequenceId == 5) {
    // Ao retornar para aprovação, limpa a decisão anterior
    if (globalVars.get("ultimaDecisao") == "reprovado") {
      hAPI.setCardValue("decisao", "");
    }
  }
}`);

  writeFileSync(join(base, 'workflow/scripts/pedido.servicetask7.js'), `function servicetask7(attempt, message) {
  var user = getValue("WKUser");
  var num = getValue("WKNumProces");
  var forcarErro = String(hAPI.getCardValue("forcarErroRM") || "");
  hAPI.setCardValue("temporarioAntesErro", "nao-deve-persistir-se-falhar");
  if (forcarErro === "sim") {
    throw "Timeout simulado no RM";
  }
  var ds = DatasetFactory.getDataset("dsIntegraRM", null, [
    DatasetFactory.createConstraint("DESCRICAO", hAPI.getCardValue("descricao"), hAPI.getCardValue("descricao"), ConstraintType.MUST)
  ], null);
  if (!ds || ds.rowsCount === 0 || ds.getValue(0, "status") !== "success") {
    throw ds && ds.rowsCount > 0 ? ds.getValue(0, "message") : "dsIntegraRM sem retorno";
  }
  var idmov = String(ds.getValue(0, "IDMOV"));
  hAPI.setCardValue("idmov", idmov);
  hAPI.setTaskComments(user, num, 0, "Movimento criado no RM: " + idmov);
  var params = new java.util.HashMap();
  params.put("subject", "Pedido #" + num + " aprovado");
  params.put("CONTENT", "<p>Pedido integrado com IDMOV <b>" + idmov + "</b>.</p>");
  var dest = new java.util.ArrayList();
  dest.add("solicitante@local.sim");
  notifier.notify("integracao.fluig", "template_teste", params, dest, "text/html");
}`);

  writeFileSync(join(base, 'datasets/dsIntegraRM.js'), `function createDataset(fields, constraints, sortFields) {
  var xml = "<NewDataSet><Resultado><IDMOV>98765</IDMOV></Resultado></NewDataSet>";
  var parsed = org.json.XML.toJSONObject(xml);
  var idmov = parsed.getJSONObject("NewDataSet").getJSONObject("Resultado").getString("IDMOV");
  var ds = DatasetBuilder.newDataset();
  ds.addColumn("status");
  ds.addColumn("IDMOV");
  ds.addColumn("message");
  ds.addRow(["success", idmov, "OK"]);
  return ds;
}`);

  writeFileSync(join(base, 'templates_email/template_teste.html'), `<!doctype html><html><body><h1>Notificação Fluig</h1><div>\${CONTENT!''}</div></body></html>`);
}

test('Simulador executa processo ponta a ponta: displayFields, validateForm, mecanismo, gateway, rollback de service task com tarefa de erro, timer, datasets e e-mails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fluigctl-sim-'));
  try {
    criarProjetoSimFixture(dir);
    const sim = new FluigSimulator({ projectRoot: dir });

    // 1. Descoberta do projeto
    const resumo = sim.resumoDoProjeto();
    assert.equal(resumo.processes.length, 1);
    assert.equal(resumo.processes[0]!.resolvedForm, 'forms/formPedido');
    assert.equal(resumo.datasets.some((d) => d.nome === 'dsIntegraRM'), true);
    assert.equal(resumo.mechanisms.includes('MEC_APROVADORES'), true);
    assert.equal(resumo.emailTemplates.includes('template_teste'), true);

    // 2. Inicia solicitação e roda displayFields
    const req = sim.startRequest({ processKey: 'pedido', user: 'solicitante' });
    assert.equal(req.currentState, 4);
    const { efeitos, erros } = sim.renderFormEvents(req.id, { user: 'solicitante', mode: 'ADD' });
    assert.deepEqual(erros, []);
    assert.equal(efeitos.cardData['idfluig'], '1');
    assert.equal(efeitos.cardData['matriculaSolicitante'], 'solicitante');
    assert.ok(efeitos.hiddenIds.includes('secaoAprovacao'));
    assert.ok(efeitos.customHtml.includes('window.__DISPLAY_RAN = true'));

    // 3. validateForm bloqueia sem descrição nem item pai-filho
    const invalido = sim.moveRequest(req.id, { fields: { descricao: '' }, user: 'solicitante' });
    assert.equal(invalido.ok, false);
    assert.match(invalido.validationError ?? '', /Descrição.*Ao menos um item/);
    assert.equal(invalido.request.currentState, 4);

    // 4. Movimenta válido -> mecanismo MEC_APROVADORES atribui para aprovador1
    const paraAprov = sim.moveRequest(req.id, {
      fields: { descricao: 'Compra de notebook', itemProduto___1: 'Notebook Pro' },
      user: 'solicitante',
    });
    assert.equal(paraAprov.ok, true);
    assert.equal(paraAprov.request.currentState, 5);
    assert.deepEqual(paraAprov.request.assignees, ['aprovador1']);
    // enableFields em atividade 5 desabilita descricao
    const eff5 = sim.renderFormEvents(req.id, { user: 'aprovador1', mode: 'MOD' });
    assert.ok(eff5.efeitos.disabledFields.includes('descricao'));

    // 5. Reprovação -> gateway direciona para task12 (Ajustar Pedido) atribuída ao executor do início (solicitante)
    const reprov = sim.moveRequest(req.id, { fields: { decisao: 'reprovado' }, user: 'aprovador1' });
    assert.equal(reprov.ok, true);
    assert.equal(reprov.request.currentState, 12);
    assert.deepEqual(reprov.request.assignees, ['solicitante']);

    // 6. Solicitante reenvia -> beforeStateEntry lê globalVars e limpa `decisao`
    const reenv = sim.moveRequest(req.id, { fields: { descricao: 'Compra de notebook ajustada' }, user: 'solicitante' });
    assert.equal(reenv.ok, true);
    assert.equal(reenv.request.currentState, 5);
    assert.equal(reenv.request.cardData['decisao'], '');

    // 7. Aprovação com erro forçado na service task -> rollback + desvio automático para task9 (Pool:Group:suporte_processos)
    const comErro = sim.moveRequest(req.id, {
      fields: { decisao: 'aprovado', forcarErroRM: 'sim' },
      user: 'aprovador1',
    });
    assert.equal(comErro.ok, true);
    assert.equal(comErro.request.currentState, 9);
    assert.deepEqual(comErro.request.assignees, ['Pool:Group:suporte_processos']);
    assert.equal(comErro.request.cardData['temporarioAntesErro'], undefined, 'rollback deve desfazer escritas da service task que falhou');
    assert.ok(comErro.request.errorStates.includes(7));

    // 8. Suporte corrige flag e retenta -> servicetask7 executa dsIntegraRM, grava idmov, envia e-mail e pausa no timer 10
    sim.assumeTask(req.id, 'suporte');
    const retentativa = sim.moveRequest(req.id, { fields: { forcarErroRM: 'nao' }, user: 'suporte' });
    assert.equal(retentativa.ok, true);
    assert.equal(retentativa.request.currentState, 10);
    assert.equal(retentativa.request.waitingTrigger, true);
    assert.equal(retentativa.request.cardData['idmov'], '98765');
    assert.ok(retentativa.request.history.some((h) => h.tipo === 'comment' && h.detalhe.includes('98765')));
    const emails = sim.getSessionEmails();
    assert.equal(emails.length, 1);
    assert.equal(emails[0]!.assunto, 'Pedido #1 aprovado');
    assert.ok(emails[0]!.corpoHtml.includes('<h1>Notificação Fluig</h1>'));
    assert.ok(emails[0]!.corpoHtml.includes('98765'));

    // 9. Dispara temporizador -> chega no Fim (11)
    const fim = sim.triggerEvent(req.id, { user: 'suporte' });
    assert.equal(fim.ok, true);
    assert.equal(fim.request.currentState, 11);
    assert.equal(fim.request.status, 'completed');

    // 10. Datasets internos (colleague, workflowProcess, dsformPedido) + mock override
    const dsColleague = await sim.runDataset('colleague', {
      constraints: [{ fieldName: 'login', initialValue: 'aprovador1', finalValue: 'aprovador1', constraintType: 1, likeSearch: false }],
    });
    assert.equal(dsColleague.fonte, 'internal');
    assert.equal(dsColleague.values.length, 1);
    assert.equal(dsColleague.values[0]!['colleagueName'], 'Aprovador Nível 1');

    const dsCard = await sim.runDataset('dsformPedido');
    assert.equal(dsCard.fonte, 'internal');
    assert.equal(dsCard.values.length, 1);
    assert.equal(dsCard.values[0]!['idmov'], '98765');

    const dsItens = await sim.runDataset('dsformPedido', {
      constraints: [{ fieldName: 'tablename', initialValue: 'itens', finalValue: 'itens', constraintType: 1, likeSearch: false }],
    });
    assert.equal(dsItens.values.length, 1);
    assert.equal(dsItens.values[0]!['itemProduto'], 'Notebook Pro');

    sim.datasets.setMock('dsExternoRM', [{ CODIGO: '001', NOME: 'Fornecedor Alpha' }]);
    const dsMock = await sim.runDataset('dsExternoRM');
    assert.equal(dsMock.fonte, 'mock');
    assert.equal(dsMock.values[0]!['NOME'], 'Fornecedor Alpha');

    // 11. Pulo direto de desenvolvimento + anexos
    const jumped = sim.jumpToState(req.id, 5, { user: 'aprovador1' });
    assert.equal(jumped.currentState, 5);
    assert.equal(jumped.status, 'open');
    const att = sim.addAttachment(req.id, { fileName: 'nota.pdf', description: 'NF 123', user: 'solicitante' });
    assert.equal(sim.getRequest(req.id)!.attachments.length, 1);
    assert.equal(sim.removeAttachment(req.id, att.documentId), true);
    assert.equal(sim.getRequest(req.id)!.attachments.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Simulador usa fallback remoto somente quando habilitado e dataset não existe localmente', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fluigctl-sim-remote-'));
  try {
    let chamadasRemotas = 0;
    const sim = new FluigSimulator({
      projectRoot: dir,
      useRemote: false,
      remoteBackend: async (q) => {
        chamadasRemotas++;
        return { columns: ['CHAVE'], values: [{ CHAVE: `remoto:${q.nome}` }] };
      },
    });
    const semRemoto = await sim.runDataset('dsSoNoServidor');
    assert.equal(semRemoto.fonte, 'missing');
    assert.equal(chamadasRemotas, 0);

    sim.datasets.setUseRemote(true);
    const comRemoto = await sim.runDataset('dsSoNoServidor');
    assert.equal(comRemoto.fonte, 'remote');
    assert.equal(comRemoto.values[0]!['CHAVE'], 'remoto:dsSoNoServidor');
    assert.equal(chamadasRemotas, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Simulador compartilha helpers de events/, encadeia customHTML.append e expõe log.dir e a API de dataset/constraint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fluigctl-sim-'));
  try {
    criarProjetoSimFixture(dir);
    // activities.js é auxiliar: no Fluig todos os arquivos de events/ compartilham o mesmo escopo.
    writeFileSync(join(dir, 'forms/formPedido/events/activities.js'), 'var inicio = 4;');
    writeFileSync(join(dir, 'forms/formPedido/events/displayFields.js'), `function displayFields(form, customHTML) {
  log.dir({ a: 1 });
  var c = DatasetFactory.createConstraint("campo", "v", "v", ConstraintType.MUST);
  var ds = DatasetFactory.getDataset("dsIntegraRM", null, [c], null);
  customHTML.append("<script>window.__A = " + inicio + ";").append("window.__C = '" + c.getFieldName() + "';")
    .append("window.__COL = '" + ds.getColumnName(0) + "/" + ds.getColumnsCount() + "';</script>");
}`);
    const sim = new FluigSimulator({ projectRoot: dir });
    const req = sim.startRequest({ processKey: 'pedido', user: 'solicitante' });
    const { efeitos, erros } = sim.renderFormEvents(req.id, { user: 'solicitante', mode: 'ADD' });
    assert.deepEqual(erros, []);
    assert.ok(efeitos.customHtml.includes('window.__A = 4'));
    assert.ok(efeitos.customHtml.includes("window.__C = 'campo'"));
    assert.match(efeitos.customHtml, /window\.__COL = '[^']+\/\d+'/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
