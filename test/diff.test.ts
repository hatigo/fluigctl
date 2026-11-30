import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fakeFluig } from './helpers/fake-fluig.js';
import type { Server } from '../src/config.js';
import type { CardIndexClient, FormNoServidor } from '../src/fluig/cardindex-service.js';
import { compararComServidor, fontesDoServidor, patchDe, type FontesDoServidor, type ItemDiff } from '../src/commands/diff.js';

const SERVER: Server = { host: 'hml.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'X' };
const DS = 'function createDataset(fields, constraints, sorts) {\n  return null;\n}\n';

function projeto(t: test.TestContext): string {
  const raiz = realpathSync(mkdtempSync(join(tmpdir(), 'fluigctl-diff-')));
  const escrever = (rel: string, conteudo: string | Buffer) => { mkdirSync(join(raiz, rel, '..'), { recursive: true }); writeFileSync(join(raiz, rel), conteudo); };
  escrever('datasets/dsIgual.js', DS.replace(/\n/g, '\r\n'));
  escrever('datasets/sub/dsMudou.js', DS.replace('null', '[]'));
  escrever('datasets/dsNovo.js', DS);
  escrever('events/afterProcessCreate.js', 'function afterProcessCreate(n) {}\n');
  escrever('events/novoEvento.js', 'function x() {}\n');
  escrever('mechanisms/MEC.js', 'function resolve(process, colleague) { return null; }\n');
  escrever('workflow/diagrams/reembolso.process', '<bpmn2:BpmnProcess id="reembolso" name="r">');
  escrever('workflow/scripts/reembolso.beforeTaskSave.js', 'function beforeTaskSave(a, b, c) { log.info("novo"); }\n');
  escrever('workflow/scripts/reembolso.servicetask5.js', 'function servicetask5() {}\n');
  escrever('workflow/scripts/reembolso.afterTaskComplete.js', 'function afterTaskComplete() {}\n');
  escrever('forms/formA/formA.html', '<form name="form"><input name="a"></form>\r\n');
  escrever('forms/formA/script.js', 'var a = 2;\n');
  escrever('forms/formA/logo.png', Buffer.from([0x89, 0x50, 0x00, 0x01]));
  escrever('forms/formA/so-local.css', 'body {}\n');
  escrever('forms/formA/events/displayFields.js', 'function displayFields(form, customHTML) {}\n');
  escrever('forms/formA/events/validateForm.js', 'function validateForm(form) {}\n');
  escrever('forms/formA/.metadata', 'lixo do Studio');
  t.after(() => rmSync(raiz, { recursive: true, force: true }));
  return raiz;
}

function formularios(lidos: string[] = []): CardIndexClient {
  const catalogo: FormNoServidor[] = [
    { documentId: 10, documentDescription: 'formA', datasetName: 'dsformA', arquivoPrincipal: 'formA.html' },
    { documentId: 20, documentDescription: 'formSoNoServidor', datasetName: 'dsformSoNoServidor' },
  ];
  const anexos: Record<string, Buffer> = {
    'formA.html': Buffer.from('<form name="form"><input name="a"></form>\n'),
    'script.js': Buffer.from('var a = 1;\n'),
    'logo.png': Buffer.from([0x89, 0x50, 0x00, 0x02]),
    'manual.pdf': Buffer.from('%PDF'),
  };
  return {
    listForms: async () => catalogo,
    listAttachments: async (id: number) => { lidos.push(`anexos ${id}`); return Object.keys(anexos); },
    attachmentContent: async (_id: number, _v: number, nome: string) => anexos[nome]!,
    events: async () => [{ eventId: 'displayFields', eventDescription: 'function displayFields(form, customHTML) {}' }],
  } as unknown as CardIndexClient;
}

function fontes(extra: Partial<FontesDoServidor> = {}): FontesDoServidor {
  const datasets: Record<string, string> = { dsIgual: DS, dsMudou: DS, dsSoNoServidor: DS };
  const exportado = '<process><WorkflowProcessEvent><eventId>beforeTaskSave</eventId><eventDescription>function beforeTaskSave(a, b, c) { log.info("velho"); }</eventDescription></WorkflowProcessEvent>' +
    '<WorkflowProcessEvent><eventId>servicetask5</eventId><eventDescription>function servicetask5() {}</eventDescription></WorkflowProcessEvent>' +
    '<WorkflowProcessEvent><eventId>afterProcessFinish</eventId><eventDescription>function afterProcessFinish() {}</eventDescription></WorkflowProcessEvent></process>';
  return {
    datasets: async () => Object.keys(datasets),
    dataset: async (nome) => datasets[nome],
    eventos: async () => new Map([['afterProcessCreate', 'function afterProcessCreate(n) {}'], ['soNoServidor', 'function y() {}']]),
    mecanismos: async () => new Map([['MEC', 'function resolve(process, colleague) { return [];}']]),
    processos: async () => ['reembolso'],
    exportar: async () => exportado,
    formularios: async () => formularios(),
    versao: async () => 1000,
    ...extra,
  };
}

const porArquivo = (itens: ItemDiff[]) => Object.fromEntries(itens.map((i) => [i.arquivo, i.status]));

test('diff sem caminho: compara cada tipo com o servidor e lista o que só existe lá', async (t) => {
  const raiz = projeto(t);
  const { itens, conteudos } = await compararComServidor(raiz, [], fontes(), SERVER, 'senha');
  assert.deepEqual(porArquivo(itens), {
    // fim de linha não conta
    'datasets/dsIgual.js': 'igual',
    'datasets/sub/dsMudou.js': 'diferente',
    'datasets/dsNovo.js': 'so-local',
    'datasets/dsSoNoServidor.js': 'so-servidor',
    'events/afterProcessCreate.js': 'igual',
    'events/novoEvento.js': 'so-local',
    'events/soNoServidor.js': 'so-servidor',
    'mechanisms/MEC.js': 'diferente',
    'workflow/scripts/reembolso.afterTaskComplete.js': 'so-local',
    'workflow/scripts/reembolso.beforeTaskSave.js': 'diferente',
    'workflow/scripts/reembolso.servicetask5.js': 'igual',
    'workflow/scripts/reembolso.afterProcessFinish.js': 'so-servidor',
    'forms/formA/formA.html': 'igual',
    'forms/formA/script.js': 'diferente',
    'forms/formA/logo.png': 'diferente',
    'forms/formA/manual.pdf': 'so-servidor',
    'forms/formA/so-local.css': 'so-local',
    'forms/formA/events/displayFields.js': 'igual',
    'forms/formA/events/validateForm.js': 'so-local',
    'forms/formSoNoServidor/': 'so-servidor',
  });
  assert.match(itens.find((i) => i.arquivo === 'workflow/scripts/reembolso.afterTaskComplete.js')!.motivo!, /push diagram/);
  assert.equal(conteudos.size, 5, 'o conteúdo dos dois lados de cada diferente, para o --patch');
});

test('diff de um arquivo só: não lista o que só existe no servidor e só lê o que precisa', async (t) => {
  const raiz = projeto(t);
  const chamadas: string[] = [];
  const f = fontes({ datasets: async () => { chamadas.push('lista'); return []; }, dataset: async (n) => { chamadas.push(n); return DS; } });
  const { itens } = await compararComServidor(raiz, [join(raiz, 'datasets/sub/dsMudou.js')], f, SERVER, 'senha');
  assert.deepEqual(porArquivo(itens), { 'datasets/sub/dsMudou.js': 'diferente' });
  assert.deepEqual(chamadas, ['dsMudou']);

  // A pasta do formulário: o formulário inteiro, sem os formulários que só existem no servidor.
  const form = await compararComServidor(raiz, [join(raiz, 'forms/formA')], fontes(), SERVER, 'senha');
  assert.ok(form.itens.every((i) => i.nome === 'formA'));

  // Um script só: os outros eventos do processo que têm arquivo no disco não viram "só no servidor".
  const script = await compararComServidor(raiz, [join(raiz, 'workflow/scripts/reembolso.beforeTaskSave.js')], fontes(), SERVER, 'senha');
  assert.deepEqual(porArquivo(script.itens), { 'workflow/scripts/reembolso.beforeTaskSave.js': 'diferente', 'workflow/scripts/reembolso.afterProcessFinish.js': 'so-servidor' });
});

test('diff: o dataset cujo nome só difere na capitalização é o mesmo no servidor, com o aviso de que o push recusa', async (t) => {
  const raiz = projeto(t);
  writeFileSync(join(raiz, 'datasets', 'dsCaixa.js'), DS);
  const f = fontes({ datasets: async () => ['DSCAIXA'], dataset: async (n) => (n === 'DSCAIXA' ? DS : undefined) });
  const { itens } = await compararComServidor(raiz, [join(raiz, 'datasets')], f, SERVER, 'senha');
  const caixa = itens.find((i) => i.nome === 'dsCaixa')!;
  assert.equal(caixa.status, 'igual');
  assert.match(caixa.motivo!, /no servidor é "DSCAIXA": só a capitalização difere/);
  assert.equal(itens.some((i) => i.nome === 'DSCAIXA'), false, 'não aparece de novo como só no servidor');
});

test('diff: o que não dá para ler vira "erro" com o motivo, e o resto é comparado', async (t) => {
  const raiz = projeto(t);
  const f = fontes({
    dataset: async (n) => { if (n === 'dsMudou') throw new Error('HTTP 500\nstack'); return DS; },
    exportar: async () => { throw new Error('export falhou'); },
    formularios: async () => ({ ...formularios(), listForms: async () => [] }) as unknown as CardIndexClient,
  });
  const { itens } = await compararComServidor(raiz, [], f, SERVER, 'senha');
  const erro = itens.find((i) => i.arquivo === 'datasets/sub/dsMudou.js')!;
  assert.deepEqual([erro.status, erro.motivo], ['erro', 'HTTP 500 stack']);
  assert.equal(itens.filter((i) => i.tipo === 'process').every((i) => i.status === 'erro'), true);
  assert.equal(porArquivo(itens)['datasets/dsIgual.js'], 'igual');
  // O formulário que o servidor não tem é "só local", não erro.
  assert.deepEqual(itens.filter((i) => i.tipo === 'form').map((i) => [i.arquivo, i.status]), [['forms/formA/', 'so-local']]);
});

test('patch: - no servidor, + no local; binário não vira texto', () => {
  const p = patchDe('a\nb\nc\n', Buffer.from('a\nB\nc\n'));
  assert.ok('linhas' in p);
  assert.deepEqual(p.linhas[0]!.map((l) => `${l.marca}${l.texto}`), [' a', '-b', '+B', ' c']);
  assert.deepEqual(patchDe(Buffer.from([0, 1]), Buffer.from([0, 2])), { motivo: 'binário: os bytes diferem' });
});

// --- Contra o Fluig de mentira -----------------------------------------------------------------

const WSDL = readFileSync(new URL('./fixtures/wsdl/ECMDatasetService.wsdl', import.meta.url), 'utf8');
const envelope = (corpo: string) => `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${corpo}</soap:Body></soap:Envelope>`;

test('diff contra o Fluig de mentira: lê datasets pelo REST, a lista pelo SOAP, e não escreve nada', async (t) => {
  const raiz = projeto(t);
  const fluig = await fakeFluig({
    '/portal/api/servlet/login.do': { headers: { 'set-cookie': 'JSESSIONID=abc; Path=/' } },
    '/ecm/api/rest/ecm/dataset/loadDataset': (req) => {
      const nome = new URL(req.url, 'http://x').searchParams.get('datasetId');
      return { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: nome === 'dsIgual' || nome === 'dsMudou' ? { datasetImpl: DS, datasetDescription: 'd' } : null }) };
    },
    '/webdesk/ECMDatasetService': (req) => req.method === 'GET'
      ? { headers: { 'content-type': 'text/xml' }, body: WSDL }
      : { headers: { 'content-type': 'text/xml' }, body: envelope(`<ns:findAllFormulariesDatasetsResponse xmlns:ns="http://ws.dataservice.ecm.technology.totvs.com/"><dataset><item><datasetId>dsIgual</datasetId><type>CUSTOM</type></item><item><datasetId>dsMudou</datasetId><type>CUSTOM</type></item><item><datasetId>dsDeLa</datasetId><type>CUSTOM</type></item></dataset></ns:findAllFormulariesDatasetsResponse>`) },
  });
  t.after(() => fluig.close());
  const u = new URL(fluig.url);
  const server: Server = { ...SERVER, host: u.hostname, port: Number(u.port) };
  const { itens } = await compararComServidor(raiz, [join(raiz, 'datasets')], fontesDoServidor(server, 'senha'), server, 'senha');
  assert.deepEqual(porArquivo(itens), { 'datasets/dsIgual.js': 'igual', 'datasets/sub/dsMudou.js': 'diferente', 'datasets/dsNovo.js': 'so-local', 'datasets/dsDeLa.js': 'so-servidor' });
  assert.equal(fluig.requests.filter((r) => /updateDataset|addDataset/.test(r.body)).length, 0);
});
