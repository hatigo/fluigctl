import assert from 'node:assert/strict';
import test from 'node:test';

import { acharEntrada, CATALOGO_DE_APIS, efeitoDaRequisicao, efeitoDosOperandos } from '../src/fluig/api-catalogo.js';
import { descreverComando } from '../src/diario.js';
import { preencherCaminho } from '../src/commands/api.js';

test('o mapa de APIs: ids únicos, caminho absoluto e fonte declarada', () => {
  const ids = CATALOGO_DE_APIS.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const e of CATALOGO_DE_APIS) {
    assert.ok(e.caminho.startsWith('/'), e.id);
    assert.ok(['fluigctl', 'documentacao'].includes(e.fonte), e.id);
    // As entradas oficiais trazem o resumo do Fluig, que pode ser curto ("Find roles"): o que importa é ter descrição.
    assert.ok(e.descricao.trim().length >= 5, e.id);
    // O que escreve avisa; o que só lê não traz aviso de produção.
    if (e.efeito === 'escrita') assert.ok(e.aviso || /Escreve/.test(e.descricao), e.id);
  }
});

test('o efeito vem do mapa e, fora dele, do método', () => {
  assert.equal(efeitoDaRequisicao('POST', '/api/public/ecm/dataset/datasets'), 'leitura', 'a consulta de dataset é POST e lê');
  assert.equal(efeitoDaRequisicao('post', '/portal/p/api/servlet/ping'), 'leitura');
  assert.equal(efeitoDaRequisicao('POST', '/process-management/api/v2/processes/solicitacao_compras/start'), 'escrita');
  assert.equal(efeitoDaRequisicao('POST', '/process-management/api/v2/requests/123/move?x=1'), 'escrita');
  assert.equal(efeitoDaRequisicao('GET', '/rota/que/o/mapa/nao/conhece'), 'leitura');
  assert.equal(efeitoDaRequisicao('DELETE', '/rota/que/o/mapa/nao/conhece'), 'escrita');
  assert.equal(efeitoDaRequisicao('PUT', '/api/public/ecm/dataset/datasets'), 'escrita', 'o PUT no mesmo caminho não é a consulta');
  assert.equal(efeitoDaRequisicao('POST', '/api/public/ecm/dataset/datasets/outro'), 'escrita', 'caminho que só começa igual não casa');
  assert.equal(acharEntrada('GET', '/webdesk/ECMDatasetService?wsdl')?.id, 'soap-dataset-wsdl');
});

test('o efeito pelos argumentos, para o diário e o portão do agente', () => {
  assert.equal(efeitoDosOperandos(['sessao-ping']), 'leitura');
  assert.equal(efeitoDosOperandos(['solicitacao-abrir']), 'servidor');
  assert.equal(efeitoDosOperandos(['id-que-nao-existe']), 'servidor');
  assert.equal(efeitoDosOperandos(['GET', '/x']), 'leitura');
  assert.equal(efeitoDosOperandos(['POST', '/x']), 'servidor');
  assert.equal(efeitoDosOperandos([]), 'servidor');
  const d = (...a: string[]) => descreverComando(['api', 'call', ...a]);
  assert.deepEqual([d('GET', '/x', '--server', 'hml').comando, d('GET', '/x', '--server', 'hml').efeito], ['api call', 'leitura']);
  assert.equal(d('POST', '/process-management/api/v2/requests/9/move', '--server', 'hml').efeito, 'servidor');
  assert.equal(d('--server', 'hml', 'POST', '/x').efeito, 'servidor');
  assert.equal(descreverComando(['api', 'list']).efeito, 'leitura');
});

test('o diário não guarda corpo, cabeçalho nem parâmetro', () => {
  const r = descreverComando(['api', 'call', 'POST', '/x', '--server', 'hml', '--body', '{"senha":"segredo"}', '--header', 'Authorization: Bearer abc', '--query', 'a=b']);
  assert.ok(!/segredo|Bearer|abc|a=b/.test(r.args), r.args);
});

test('preencherCaminho exige todos os parâmetros e recusa os que não existem', () => {
  assert.equal(preencherCaminho('/p/{id}/start', [['id', 'a b']]), '/p/a%20b/start');
  assert.throws(() => preencherCaminho('/p/{id}/start', []), /falta o parâmetro \{id\}/);
  assert.throws(() => preencherCaminho('/p', [['x', '1']]), /--param x não existe/);
  assert.equal(preencherCaminho('/p/{id}', [['id', '../x']]), '/p/..%2Fx', 'o valor não vira segmento de caminho');
});

test('o mapa inclui a documentação oficial do Fluig, sem repetir as entradas à mão', () => {
  const oficiais = CATALOGO_DE_APIS.filter((e) => e.id.includes('-') && e.fonte === 'documentacao' && /^\/[a-z-]+\/api\//.test(e.caminho));
  assert.ok(oficiais.length > 250, `só ${oficiais.length} oficiais`);
  for (const g of ['Process Management', 'Content Management', 'Administrator', 'Dataset', 'ECM Form Management', 'Social', 'Page Management']) assert.ok(CATALOGO_DE_APIS.some((e) => e.grupo === g), g);
  const chave = (e: { metodo: string; caminho: string }): string => `${e.metodo} ${e.caminho.replace(/\{[^}]+\}/g, '{}')}`;
  const vistos = CATALOGO_DE_APIS.map(chave);
  assert.equal(new Set(vistos).size, vistos.length, 'método e caminho repetidos no mapa');
  // Só GET lê, entre as oficiais; o resto escreve e avisa que produção é do terminal.
  for (const e of CATALOGO_DE_APIS.filter((x) => x.fonte === 'documentacao' && x.grupo !== 'Solicitações')) assert.equal(e.efeito, e.metodo === 'GET' ? 'leitura' : 'escrita', e.id);
});

test('PATCH e DELETE de uma rota oficial escrevem; uma chamada que casa com duas entradas vale a que escreve', () => {
  assert.equal(efeitoDaRequisicao('PATCH', '/admin/api/v1/users/maria'), 'escrita');
  assert.equal(efeitoDaRequisicao('DELETE', '/admin/api/v1/users/maria/groups/g1'), 'escrita');
  assert.equal(efeitoDaRequisicao('GET', '/admin/api/v1/users/maria'), 'leitura');
  const e = acharEntrada('POST', '/process-management/api/v2/processes/compras/start');
  assert.equal(e?.id, 'solicitacao-abrir', 'a entrada à mão (testada) vale sobre a oficial do mesmo método e caminho');
});

test('o mapa inclui a API pública antiga, sob /api/public, e a entrada à mão vale sobre ela', () => {
  const antigas = CATALOGO_DE_APIS.filter((e) => e.grupo.startsWith('API pública antiga'));
  assert.ok(antigas.length > 450, `só ${antigas.length} da API antiga`);
  for (const e of antigas) { assert.ok(e.caminho.startsWith('/api/public/'), e.id); assert.equal(e.efeito, e.metodo === 'GET' ? 'leitura' : 'escrita', e.id); }
  // A consulta de dataset está no mapa à mão (lê, testada): a oficial antiga do mesmo método e caminho não a substitui.
  assert.equal(acharEntrada('POST', '/api/public/ecm/dataset/datasets')?.id, 'dataset-consultar');
  assert.equal(efeitoDaRequisicao('POST', '/api/public/ecm/dataset/search'), 'escrita', 'POST fora do mapa à mão escreve, o lado seguro');
  assert.equal(efeitoDaRequisicao('GET', '/api/public/ecm/dataset/availableDatasets'), 'leitura');
});
