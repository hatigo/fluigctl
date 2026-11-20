import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { fakeFluig } from './helpers/fake-fluig.js';
import { cardIndexClient } from '../src/fluig/cardindex-service.js';
import { formCheck, textoDoFormCheck } from '../src/commands/form-check.js';
import type { Server } from '../src/config.js';

const WSDL = readFileSync(new URL('./fixtures/wsdl/ECMCardIndexService.wsdl', import.meta.url), 'utf8');
const CAMINHO = '/webdesk/ECMCardIndexService';
const NS = 'http://ws.dm.ecm.technology.totvs.com/';
const env = (c: string) => `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${c}</soap:Body></soap:Envelope>`;

// Como o servidor da Cetenco depois do incidente: o 902 tem tabela (93), o 66157 não (0), o 66152 não informa.
const LISTA = env(
  `<ns:getCardIndexesWithoutApproverResponse xmlns:ns="${NS}"><result>
     <item><documentId>902</documentId><documentDescription>formReembolso</documentDescription><datasetName>dsformSolicitacaoReembolso</datasetName><metaListId>93</metaListId></item>
     <item><documentId>66157</documentId><documentDescription>formReembolso</documentDescription><datasetName>dsformSolicitacaoReembolso</datasetName><metaListId>0</metaListId></item>
     <item><documentId>66152</documentId><documentDescription>formAprovacao</documentDescription><datasetName>dsformAprovacao</datasetName></item>
   </result></ns:getCardIndexesWithoutApproverResponse>`,
);

async function ambiente() {
  const fluig = await fakeFluig({
    [CAMINHO]: (req) => ({ headers: { 'content-type': 'text/xml' }, body: req.method === 'GET' ? WSDL : LISTA }),
  });
  const u = new URL(fluig.url);
  const server: Server = { host: u.hostname, port: Number(u.port), ssl: false, username: 'integracao', companyId: 1, userCode: 'Integracao.Fluig', passwordEnv: 'FLUIG_T_PASSWORD' };
  return { fluig, server };
}

test('listForms devolve o metaListId quando o servidor informa, e nada quando não informa', async () => {
  const a = await ambiente();
  try {
    const c = await cardIndexClient(a.fluig.url, 1, 'u', 'p', 'colaborador');
    const forms = await c.listForms();
    assert.deepEqual(forms.map((f) => [f.documentId, f.metaListId]), [[902, 93], [66157, 0], [66152, undefined]]);
  } finally {
    await a.fluig.close();
  }
});

test('form check lista só os formulários com metaListId 0 e separa os que o servidor não informou, sem escrever nada', async () => {
  const a = await ambiente();
  try {
    const r = await formCheck(a.server, 's');
    assert.equal(r.total, 3);
    assert.deepEqual(r.semTabela.map((f) => f.documentId), [66157]);
    assert.deepEqual(r.semInformacao.map((f) => f.documentId), [66152]);
    assert.ok(a.fluig.requests.every((q) => !/SimpleCardIndex|create|update/i.test(q.body)), 'só leitura');
    const texto = textoDoFormCheck(r, 'cetenco-prod');
    assert.match(texto, /cetenco-prod: 1 de 3 formulário\(s\) SEM tabela no banco \(metaListId 0 \/ COD_LISTA 0\)/);
    assert.match(texto, /66157 {2}formReembolso/);
    assert.match(texto, /1 formulário\(s\) em que o servidor não informou o metaListId/);
  } finally {
    await a.fluig.close();
  }
});

test('form check sem formulário sem tabela diz que está tudo com tabela', () => {
  assert.match(textoDoFormCheck({ total: 4, semTabela: [], semInformacao: [] }, 'hml'), /^hml: nenhum dos 4 formulário\(s\) está sem tabela no banco\.$/);
});
