import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fakeFluig, type Requisicao, type RotaResposta } from './helpers/fake-fluig.js';
import {
  apagarDataset,
  sincronizarDataset,
  conferirRascunho,
  estruturaDoDataset,
  historicoDoDataset,
  infoDoDataset,
  listarDatasets,
  mudarEstadoDoDataset,
  restaurarDataset,
  type OpcoesAdmin,
} from '../src/commands/dataset-admin.js';
import { conferirCron, criarJobsDiarios, reagendarLote, reagendarJob, criarJob, dispararJob, excluirJob, listarJobsDoServidor } from '../src/commands/job.js';
import { pushDataset } from '../src/commands/push-dataset.js';
import { efeitoDoComando } from '../src/diario.js';
import type { Server } from '../src/config.js';
import { ErroFluigctl } from '../src/errors.js';

/**
 * Administração de datasets e o agendador contra um Fluig de mentira que guarda
 * estado: as escritas mudam o que as leituras seguintes devolvem, e é assim que
 * cada escrita é conferida.
 */

// As cópias de antes de restaurar e de apagar vão para cá, nunca para o ~/.local/state real.
process.env['XDG_STATE_HOME'] = mkdtempSync(join(tmpdir(), 'fluigctl-estado-'));

const WSDL = readFileSync(new URL('./fixtures/wsdl/ECMDatasetService.wsdl', import.meta.url), 'utf8');
const soap = (corpo: string) => `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${corpo}</soap:Body></soap:Envelope>`;
const NS = 'xmlns:ns="http://ws.dataservice.ecm.technology.totvs.com/"';

interface DsFalso { type: string; active: boolean; serverOffline: boolean; draft: boolean; impl: string; descricao?: string }
interface JobFalso { jobId: string; description: string; jobType: string; jobTypeInt: number; nextExecution: string; lastExecution: string }

const COM_ESTRUTURA = 'function defineStructure() { addColumn("A"); }\nfunction createDataset() { return null; }\n';
const codigoDaVersao = (n: number) => `// v${n}\n${COM_ESTRUTURA}`;

function estadoInicial() {
  return {
    datasets: new Map<string, DsFalso>([
      ['ds_tpSol', { type: 'CUSTOM', active: true, serverOffline: false, draft: false, impl: codigoDaVersao(3) }],
      ['ds_sync', { type: 'CUSTOM', active: true, serverOffline: true, draft: false, impl: COM_ESTRUTURA }],
      ['ds_semEstrutura', { type: 'CUSTOM', active: true, serverOffline: false, draft: false, impl: 'function createDataset() { /* escreve */ }' }],
      ['colleague', { type: 'BUILTIN', active: true, serverOffline: false, draft: false, impl: 'com.x.Colleague' }],
      ['dsFormulario', { type: 'GENERATED', active: true, serverOffline: false, draft: false, impl: '' }],
    ]),
    historico: new Map<string, { version: number; impl: string }[]>([
      ['ds_tpSol', [3, 2, 1].map((v) => ({ version: v, impl: codigoDaVersao(v) }))],
    ]),
    jobs: [
      { jobId: 'CleanAllNotifications_1', description: 'Limpeza', jobType: 'Limpeza de notificações', jobTypeInt: 20, nextExecution: '25/11/2026 10:00', lastExecution: '24/11/2026 10:00' },
      { jobId: 'datasetId:ds_syncThu Oct 29 15:58:15 BOT 2026', description: 'Sync', jobType: 'Sincronização de Dataset', jobTypeInt: 23, nextExecution: '25/11/2026 00:00', lastExecution: '24/11/2026 00:00' },
    ] as JobFalso[],
    /** Respostas forçadas por rota, para simular o servidor recusando. */
    falhas: new Map<string, RotaResposta>(),
  };
}

const json = (corpo: unknown, status = 200): RotaResposta => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) });

async function ambiente(t: test.TestContext, extra: Partial<Server> = {}) {
  const e = estadoInicial();
  const comFalha = (caminho: string, rota: (req: Requisicao) => RotaResposta) => (req: Requisicao) => e.falhas.get(caminho) ?? rota(req);
  const q = (req: Requisicao) => new URL(req.url, 'http://x').searchParams;
  const rotas: Record<string, RotaResposta | ((req: Requisicao) => RotaResposta)> = {
    '/portal/api/servlet/login.do': { headers: { 'set-cookie': 'JSESSIONID=abc; Path=/' } },
    '/api/public/ecm/dataset/editable': comFalha('editable', req => {
      const datasetId = q(req).get('datasetIds')!;
      return json({ content: [{ datasetId, serverOffline: e.datasets.get(datasetId)?.serverOffline, datasetImpl: 'script' }] });
    }),
    '/ecm/api/rest/ecm/dataset/updateServerSync': comFalha('updateServerSync', req => {
      const d = JSON.parse(req.body);
      e.datasets.get(d.datasetId)!.serverOffline = d.serverOffline;
      return json({ content: true });
    }),
    '/ecm/api/rest/ecm/dataset/datasetSync': comFalha('datasetSync', () => json({ content: true })),
    '/ecm/api/rest/ecm/dataset/resetCache': json({ content: true }),
    '/dataset/api/v1/datasets': (req) => {
      const p = q(req);
      const tipos = p.getAll('type');
      const busca = (p.get('search') ?? '').toLowerCase();
      const todos = [...e.datasets].filter(([id, d]) => tipos.includes(d.type) && id.toLowerCase().includes(busca)).sort(([a], [b]) => a.localeCompare(b));
      // Páginas de 2 para exercitar a paginação, ignorando o pageSize pedido.
      const pagina = Number(p.get('page'));
      const fatia = todos.slice((pagina - 1) * 2, pagina * 2);
      return json({
        items: fatia.map(([id, d]) => ({ datasetId: id, datasetDescription: d.descricao ?? id, datasetImpl: null, type: d.type, active: d.active, draft: d.draft, serverOffline: d.serverOffline, updateInterval: 0, lastRemoteSync: 0, jobLastExecution: '-', jobNextExecution: '-', syncStatusSuccess: true })),
        hasNext: pagina * 2 < todos.length,
      });
    },
    '/api/public/ecm/dataset/datasetStructure/ds_tpSol': json({ content: { datasetId: 'ds_tpSol', fields: [{ fieldName: 'ID', dataType: 'NUMBER' }, { fieldName: 'categoria', dataType: 'STRING' }], datasetType: 'CUSTOM' }, message: null }),
    '/api/public/ecm/dataset/datasetStructure/ds_semEstrutura': json({ content: { datasetId: 'ds_semEstrutura', fields: [{ fieldName: 'ID', dataType: 'NUMBER' }], datasetType: 'CUSTOM' }, message: null }),
    '/api/public/ecm/dataset/datasetStructure/naoExiste': json({ content: 'ERROR', message: { message: 'java.lang.NullPointerException', errorCode: 'ECMException' } }, 500),
    '/ecm/api/rest/ecm/dataset/loadDataset': (req) => {
      const d = e.datasets.get(q(req).get('datasetId') ?? '');
      return json({ content: d ? { datasetDescription: d.descricao ?? '', datasetImpl: d.impl, type: d.type } : null });
    },
    '/dataset/api/v2/dataset-history': (req) => {
      const p = q(req);
      const lista = e.historico.get(p.get('datasetId') ?? '') ?? [];
      const tamanho = Number(p.get('pageSize'));
      const pagina = Number(p.get('page'));
      const fatia = lista.slice((pagina - 1) * tamanho, pagina * tamanho);
      return json({ items: fatia.map((v) => ({ version: v.version, status: 'PUBLISHED', userName: 'MARIA   EDUARDA', updateTime: 1764353757516, datasetImpl: v.impl })), hasNext: pagina * tamanho < lista.length });
    },
    '/dataset/api/v2/dataset-history/restore/validation': (req) => {
      const id = q(req).get('datasetId') ?? '';
      const d = e.datasets.get(id);
      return d ? json({ datasetId: id, draft: d.draft }) : json({ code: 'EJBException', message: '' }, 500);
    },
    '/dataset/api/v2/dataset-history/restore': comFalha('restore', (req) => {
      const p = q(req);
      const id = p.get('datasetId')!;
      const v = e.historico.get(id)!.find((x) => x.version === Number(p.get('version')))!;
      e.datasets.get(id)!.impl = v.impl;
      return { status: 201 };
    }),
    '/ecm/api/rest/ecm/jobscheduler/getJobs': (req) => {
      const ds = q(req).get('datasetId');
      const lista = ds ? e.jobs.filter((j) => j.jobId.startsWith(`datasetId:${ds}`)) : e.jobs;
      return json({ totalpages: 1, totalrecords: String(lista.length), currpage: 1, invdata: lista });
    },
    '/ecm/api/rest/ecm/jobscheduler/addJob/': comFalha('addJob', (req) => {
      const b = JSON.parse(req.body) as { datasetId: string; description: string };
      e.jobs.push({ jobId: `datasetId:${b.datasetId}Tue Nov 24 10:00:00 BOT 2026`, description: b.description, jobType: 'Sincronização de Dataset', jobTypeInt: 23, nextExecution: '25/11/2026 02:00', lastExecution: '' });
      return json({ content: 'OK', message: null });
    }),
    '/ecm/api/rest/ecm/jobscheduler/runJob': comFalha('runJob', () => json({ content: 'OK', message: null })),
    '/ecm/api/rest/ecm/jobscheduler/deleteJob/': comFalha('deleteJob', (req) => {
      const b = JSON.parse(req.body) as { toDelete: { jobId: string; jobType?: number }[] };
      if (b.toDelete[0]!.jobType === undefined) return json({ content: 'ERROR', message: { message: 'java.lang.NullPointerException' } }, 500);
      e.jobs = e.jobs.filter((j) => j.jobId !== b.toDelete[0]!.jobId);
      return { status: 200 };
    }),
    '/webdesk/ECMDatasetService': (req) => {
      if (req.method === 'GET') return { headers: { 'content-type': 'text/xml' }, body: WSDL };
      if (req.body.includes('findAllFormulariesDatasets')) {
        const itens = [...e.datasets].map(([id, d]) => `<item><datasetId>${id}</datasetId><type>${d.type}</type></item>`).join('');
        return { headers: { 'content-type': 'text/xml' }, body: soap(`<ns:findAllFormulariesDatasetsResponse ${NS}><dataset>${itens}</dataset></ns:findAllFormulariesDatasetsResponse>`) };
      }
      const nome = /<name>([^<]*)<\/name>/.exec(req.body)?.[1] ?? '';
      if (req.body.includes('deleteDataset')) e.datasets.delete(nome);
      return { headers: { 'content-type': 'text/xml' }, body: soap(`<ns:deleteDatasetResponse ${NS}/>`) };
    },
  };
  for (const id of ['ds_tpSol', 'ds_sync']) {
    for (const acao of ['active', 'disable'] as const) {
      rotas[`/dataset/api/v1/datasets/${acao}/${id}`] = comFalha(acao, () => {
        e.datasets.get(id)!.active = acao === 'active';
        return { status: 204 };
      });
    }
  }
  const fluig = await fakeFluig(rotas);
  t.after(() => fluig.close());
  const u = new URL(fluig.url);
  const server: Server = { host: u.hostname, port: Number(u.port), ssl: false, username: 'admin', companyId: 1, userCode: 'admin', passwordEnv: 'X', ...extra };
  const o: OpcoesAdmin = { server, senha: 'senha', prompt: async () => 'senha' };
  const escritas = () => fluig.requests.filter((r) => ['POST', 'PUT', 'DELETE'].includes(r.method) && !r.url.startsWith('/portal/api/servlet/login.do') && !(r.url.startsWith('/webdesk/') && !r.body.includes('deleteDataset')));
  return { e, fluig, o, escritas };
}

const codigo = (n: number) => (e: unknown) => e instanceof ErroFluigctl && e.codigo === n;

test('dataset ls: os três tipos, a busca vai ao servidor e as páginas são todas lidas', async (t) => {
  const a = await ambiente(t);
  const todos = await listarDatasets(a.o);
  assert.deepEqual(todos.map((d) => d.id), ['colleague', 'ds_semEstrutura', 'ds_sync', 'ds_tpSol', 'dsFormulario'].sort((x, y) => x.localeCompare(y)));
  assert.deepEqual(todos.find((d) => d.id === 'ds_sync'), { id: 'ds_sync', tipo: 'CUSTOM', descricao: 'ds_sync', ativo: true, rascunho: false, sincronizaNoServidor: true });
  const pedido = new URL(a.fluig.requests.find((r) => r.url.startsWith('/dataset/api/v1/datasets'))!.url, 'http://x').searchParams;
  assert.deepEqual(pedido.getAll('type'), ['CUSTOM', 'GENERATED', 'BUILTIN']);
  assert.deepEqual((await listarDatasets(a.o, { search: 'DS_T' })).map((d) => d.id), ['ds_tpSol']);
  assert.deepEqual((await listarDatasets(a.o, { tipo: 'BUILTIN' })).map((d) => d.id), ['colleague']);
});

test('dataset structure: colunas e tipos; não existe vira código 3; customizado sem defineStructure só com --allow-run', async (t) => {
  const a = await ambiente(t);
  assert.deepEqual(await estruturaDoDataset(a.o, 'ds_tpSol'), { datasetId: 'ds_tpSol', tipo: 'CUSTOM', campos: [{ fieldName: 'ID', dataType: 'NUMBER' }, { fieldName: 'categoria', dataType: 'STRING' }] });
  await assert.rejects(estruturaDoDataset(a.o, 'naoExiste'), (e: Error) => codigo(3)(e) && /não existe/.test(e.message));
  await assert.rejects(estruturaDoDataset(a.o, 'ds_semEstrutura'), (e: Error) => codigo(6)(e) && /defineStructure.*--allow-run/.test(e.message));
  assert.equal(a.fluig.requests.filter((r) => r.url.endsWith('/datasetStructure/ds_semEstrutura')).length, 0, 'recusou antes de pedir a estrutura');
  assert.equal((await estruturaDoDataset(a.o, 'ds_semEstrutura', true)).campos.length, 1);
});

test('dataset info: estado e jobs; avisa job sem "Sincronizar com o servidor" e sincronização sem job', async (t) => {
  const a = await ambiente(t);
  const sync = await infoDoDataset(a.o, 'ds_sync');
  assert.equal(sync.agendado, true);
  assert.deepEqual(sync.jobs.map((j) => j.jobTypeInt), [23]);
  assert.deepEqual(sync.avisos, []);
  a.e.datasets.get('ds_sync')!.serverOffline = false;
  const semOffline = await infoDoDataset(a.o, 'ds_sync');
  assert.equal(semOffline.agendado, false);
  assert.match(semOffline.avisos.join('\n'), /serverOffline\) está desligado: o job dispara e as linhas não ficam/);
  a.e.datasets.get('ds_tpSol')!.serverOffline = true;
  assert.match((await infoDoDataset(a.o, 'ds_tpSol')).avisos.join('\n'), /não há job no agendador/);
  await assert.rejects(infoDoDataset(a.o, 'ds_tp'), (e: Error) => codigo(3)(e) && /parecidos: ds_tpSol/.test(e.message));
});

test('dataset history: a mais nova primeiro, sem o código a não ser com --source; --version procura nas páginas', async (t) => {
  const a = await ambiente(t);
  const duas = await historicoDoDataset(a.o, 'ds_tpSol', { limite: 2 });
  assert.deepEqual(duas.map((v) => v.versao), [3, 2]);
  assert.equal(duas[0]!.usuario, 'MARIA EDUARDA');
  assert.equal(duas[0]!.codigo, undefined);
  assert.ok(duas[0]!.bytes > 0);
  const v1 = await historicoDoDataset(a.o, 'ds_tpSol', { versao: 1, codigo: true });
  assert.equal(v1[0]!.codigo, codigoDaVersao(1));
  await assert.rejects(historicoDoDataset(a.o, 'ds_tpSol', { versao: 9 }), codigo(3));
  await assert.rejects(historicoDoDataset(a.o, 'naoExiste'), (e: Error) => codigo(3)(e) && /não existe/.test(e.message));
  await assert.rejects(historicoDoDataset(a.o, 'colleague'), (e: Error) => codigo(3)(e) && /BUILTIN.*não tem versões/.test(e.message));
});

test('dataset draft-check: diz se há rascunho; dataset que não existe é código 3', async (t) => {
  const a = await ambiente(t);
  assert.deepEqual(await conferirRascunho(a.o, 'ds_tpSol'), { id: 'ds_tpSol', rascunho: false });
  a.e.datasets.get('ds_tpSol')!.draft = true;
  assert.deepEqual(await conferirRascunho(a.o, 'ds_tpSol'), { id: 'ds_tpSol', rascunho: true });
  await assert.rejects(conferirRascunho(a.o, 'naoExiste'), codigo(3));
});

test('dataset restore: dry-run não envia; volta a versão, guarda cópia e confere pelo código', async (t) => {
  const a = await ambiente(t);
  assert.deepEqual(await restaurarDataset(a.o, 'ds_tpSol', 2, { dryRun: true }), { versao: 2, jaIgual: false, restaurado: false });
  assert.equal(a.escritas().length, 0);
  const r = await restaurarDataset(a.o, 'ds_tpSol', 2);
  assert.equal(r.restaurado, true);
  assert.equal(readFileSync(r.backup!, 'utf8'), codigoDaVersao(3), 'a cópia é o código de antes');
  assert.equal(a.e.datasets.get('ds_tpSol')!.impl, codigoDaVersao(2));
  assert.equal(a.escritas().length, 1);
  assert.deepEqual(await restaurarDataset(a.o, 'ds_tpSol', 2), { versao: 2, jaIgual: true, restaurado: false }, 'de novo: nada a fazer');
  assert.equal(a.escritas().length, 1);
});

test('dataset restore: rascunho recusa sem --discard-draft; versão que não existe é código 3; servidor recusando é código 7', async (t) => {
  const a = await ambiente(t);
  a.e.datasets.get('ds_tpSol')!.draft = true;
  await assert.rejects(restaurarDataset(a.o, 'ds_tpSol', 1), (e: Error) => codigo(6)(e) && /rascunho.*--discard-draft/.test(e.message));
  await assert.rejects(restaurarDataset(a.o, 'ds_tpSol', 7), codigo(3));
  assert.equal(a.escritas().length, 0);
  a.e.falhas.set('restore', json({ code: 'EJBException', message: 'versão bloqueada', detailedMessage: '' }, 500));
  await assert.rejects(restaurarDataset(a.o, 'ds_tpSol', 1, { descartarRascunho: true }), (e: Error) => codigo(7)(e) && /versão bloqueada.*HTTP 500/.test(e.message));
});

test('escritas em produção passam pelo porteiro: senha errada ou sem terminal não envia nada', async (t) => {
  const a = await ambiente(t, { prod: true });
  const errada: OpcoesAdmin = { ...a.o, prompt: async () => 'outra' };
  const semTty: OpcoesAdmin = { ...a.o, prompt: async () => { throw new Error('sem TTY'); } };
  await assert.rejects(restaurarDataset(errada, 'ds_tpSol', 1), codigo(5));
  await assert.rejects(mudarEstadoDoDataset(semTty, 'ds_tpSol', false), codigo(5));
  await assert.rejects(apagarDataset(errada, 'ds_tpSol'), codigo(5));
  await assert.rejects(criarJob(semTty, { datasetId: 'ds_tpSol', cron: '0 0 2 * * ?' }), codigo(5));
  await assert.rejects(dispararJob(errada, { datasetId: 'ds_sync' }), codigo(5));
  await assert.rejects(excluirJob(errada, { datasetId: 'ds_sync' }), codigo(5));
  assert.equal(a.escritas().length, 0);
  // A simulação em produção não pede senha.
  assert.equal((await mudarEstadoDoDataset(semTty, 'ds_tpSol', false, true)).mudou, false);
});

test('dataset enable/disable: idempotente, dry-run não envia, e confere relendo; servidor recusando é código 7', async (t) => {
  const a = await ambiente(t);
  assert.deepEqual(await mudarEstadoDoDataset(a.o, 'ds_tpSol', true), { jaEstava: true, mudou: false });
  assert.deepEqual(await mudarEstadoDoDataset(a.o, 'ds_tpSol', false, true), { jaEstava: false, mudou: false });
  assert.equal(a.escritas().length, 0);
  assert.deepEqual(await mudarEstadoDoDataset(a.o, 'ds_tpSol', false), { jaEstava: false, mudou: true });
  assert.equal(a.escritas()[0]!.method, 'PUT');
  assert.equal(a.escritas()[0]!.url, '/dataset/api/v1/datasets/disable/ds_tpSol');
  assert.equal(a.e.datasets.get('ds_tpSol')!.active, false);
  a.e.falhas.set('active', json({ code: 'Forbidden', message: 'sem permissão' }, 403));
  await assert.rejects(mudarEstadoDoDataset(a.o, 'ds_tpSol', true), (e: Error) => codigo(7)(e) && /sem permissão/.test(e.message));
  await assert.rejects(mudarEstadoDoDataset(a.o, 'naoExiste', true), codigo(3));
});

test('dataset delete: só CUSTOM; dry-run não envia; apaga com cópia, confere e lembra dos jobs que ficam', async (t) => {
  const a = await ambiente(t);
  await assert.rejects(apagarDataset(a.o, 'dsFormulario'), (e: Error) => codigo(2)(e) && /GENERATED/.test(e.message));
  await assert.rejects(apagarDataset(a.o, 'colleague'), codigo(2));
  assert.deepEqual(await apagarDataset(a.o, 'ds_sync', true), { apagado: false, jobsOrfaos: ['datasetId:ds_syncThu Oct 29 15:58:15 BOT 2026'] });
  assert.equal(a.escritas().length, 0);
  const r = await apagarDataset(a.o, 'ds_sync');
  assert.equal(r.apagado, true);
  assert.ok(existsSync(r.backup!));
  assert.equal(a.e.datasets.has('ds_sync'), false);
  assert.match(a.escritas()[0]!.body, /<name>ds_sync<\/name>/);
  await assert.rejects(apagarDataset(a.o, 'ds_sync'), codigo(3), 'apagar de novo: não existe');
});

test('job ls: todos, ou só os de um dataset', async (t) => {
  const a = await ambiente(t);
  assert.equal((await listarJobsDoServidor(a.o)).length, 2);
  assert.deepEqual((await listarJobsDoServidor(a.o, 'ds_sync')).map((j) => j.jobTypeInt), [23]);
  assert.deepEqual(await listarJobsDoServidor(a.o, 'ds_tpSol'), []);
  assert.deepEqual(await listarJobsDoServidor(a.o, 'ds_syn'), [], 'prefixo do id não é o mesmo dataset');
  // Job de sincronização cujo id é só o do dataset (visto no homolog do AM); o mesmo id em outro tipo de job não conta.
  a.e.jobs.push({ ...a.e.jobs[1]!, jobId: 'ds_tpSol' }, { ...a.e.jobs[0]!, jobId: 'ds_tpSol', jobTypeInt: 20 });
  assert.deepEqual((await listarJobsDoServidor(a.o, 'ds_tpSol')).map((j) => [j.jobId, j.jobTypeInt]), [['ds_tpSol', 23]]);
});

test('job run e delete: o jobType vem da listagem; pelo dataset só quando há um job; dry-run não envia', async (t) => {
  const a = await ambiente(t);
  await assert.rejects(dispararJob(a.o, { jobId: 'naoExiste' }), codigo(3));
  await assert.rejects(dispararJob(a.o, { datasetId: 'ds_tpSol' }), codigo(3));
  assert.equal((await dispararJob(a.o, { datasetId: 'ds_sync' }, true)).jobTypeInt, 23);
  assert.equal(a.escritas().length, 0);
  await dispararJob(a.o, { jobId: 'CleanAllNotifications_1' });
  assert.deepEqual(JSON.parse(a.escritas()[0]!.body), ['CleanAllNotifications_1']);
  a.e.jobs.push({ ...a.e.jobs[1]!, jobId: 'datasetId:ds_syncFri Oct 30 10:00:00 BOT 2026' });
  await assert.rejects(dispararJob(a.o, { datasetId: 'ds_sync' }), (e: Error) => codigo(6)(e) && /2 jobs/.test(e.message));
  a.e.jobs.pop();
  const r = await excluirJob(a.o, { datasetId: 'ds_sync' });
  assert.deepEqual([r.apagado, r.aindaListado], [true, false]);
  assert.deepEqual(JSON.parse(a.escritas()[1]!.body), { toDelete: [{ jobId: 'datasetId:ds_syncThu Oct 29 15:58:15 BOT 2026', jobType: 23 }] });
  a.e.falhas.set('runJob', json({ content: 'ERROR', message: { message: 'job inválido' } }));
  await assert.rejects(dispararJob(a.o, { jobId: 'CleanAllNotifications_1' }), (e: Error) => codigo(7)(e) && /job inválido/.test(e.message), '200 com o envelope de erro também é recusa');
});

test('job add: confere o cron, avisa sem serverOffline e com job repetido, e acha o job novo no agendador', async (t) => {
  const a = await ambiente(t);
  assert.equal(conferirCron(' 0 00 02 1/1 * ? * '), '0 00 02 1/1 * ? *');
  assert.throws(() => conferirCron('0 2 * * *'), codigo(2));
  assert.throws(() => conferirCron('0 0 2 * * *'), (e: Error) => codigo(2)(e) && /"\?"/.test(e.message));
  const simulado = await criarJob(a.o, { datasetId: 'ds_tpSol', cron: '0 00 02 1/1 * ? *' }, true);
  assert.match(simulado.avisos.join('\n'), /serverOffline\) desligado/);
  assert.equal(a.escritas().length, 0);
  const r = await criarJob(a.o, { datasetId: 'ds_sync', cron: '0 00 02 1/1 * ? *', descricao: 'Diário' });
  assert.match(r.avisos.join('\n'), /já tem 1 job/);
  assert.equal(r.job!.jobId, 'datasetId:ds_syncTue Nov 24 10:00:00 BOT 2026');
  assert.deepEqual(JSON.parse(a.escritas()[0]!.body), { description: 'Diário', expression: '0 00 02 1/1 * ? *', jobType: '23', datasetId: 'ds_sync' });
  await assert.rejects(criarJob(a.o, { datasetId: 'naoExiste', cron: '0 0 2 * * ?' }), codigo(3));
  a.e.falhas.set('addJob', json({ content: 'OK', message: null }));
  await assert.rejects(criarJob(a.o, { datasetId: 'ds_tpSol', cron: '0 0 2 * * ?' }), (e: Error) => codigo(7)(e) && /nenhum job novo/.test(e.message));
});

test('push dataset avisa quando há rascunho no servidor, e um Fluig sem a rota segue sem aviso', async (t) => {
  const a = await ambiente(t);
  const arquivo = join(mkdtempSync(join(tmpdir(), 'fluigctl-ds-')), 'ds_tpSol.js');
  writeFileSync(arquivo, 'function createDataset() {}\n');
  const push = () => pushDataset({ server: a.o.server, senha: 's', arquivo, dryRun: true, prompt: async () => '' });
  assert.equal((await push()).rascunho, undefined);
  a.e.datasets.get('ds_tpSol')!.draft = true;
  assert.equal((await push()).rascunho, true);
  assert.equal(a.escritas().length, 0);
});

test('diário: as escritas novas contam como escrita no servidor, as leituras não', () => {
  for (const c of ['dataset sync', 'dataset sync-enable', 'dataset sync-disable', 'dataset sync-reset', 'dataset restore', 'dataset enable', 'dataset disable', 'dataset delete', 'job run', 'job reschedule-batch', 'job add-batch', 'job reschedule', 'job add', 'job delete']) assert.equal(efeitoDoComando(c), 'servidor', c);
  for (const c of ['dataset ls', 'dataset structure', 'dataset info', 'dataset history', 'dataset draft-check', 'job ls']) assert.equal(efeitoDoComando(c), 'leitura', c);
});

test('sync usa o cadastro exato, preserva o script e exige confirmação para limpar', async t => {
  const a = await ambiente(t);
  const id = 'ds_sync';
  await sincronizarDataset(a.o, id, 'sync', true, false);
  await assert.rejects(sincronizarDataset(a.o, id, 'sync-reset', false, false), codigo(2));
  await assert.rejects(sincronizarDataset(a.o, id, 'sync-disable', false, false), codigo(2));
  await sincronizarDataset(a.o, id, 'sync-enable', false, false);
  assert.equal(a.escritas().length, 0);
  await sincronizarDataset(a.o, id, 'sync', false, false);
  await sincronizarDataset(a.o, id, 'sync-reset', false, true);
  await sincronizarDataset(a.o, id, 'sync-disable', false, true);
  await assert.rejects(sincronizarDataset(a.o, id, 'sync', false, false), codigo(6));
  await sincronizarDataset(a.o, id, 'sync-enable', false, false);
  const d = { datasetId: id, serverOffline: true, datasetImpl: 'script' };
  assert.deepEqual(a.escritas().map(r => JSON.parse(r.body)), [{ datasetId: id }, d, { ...d, serverOffline: false }, d]);
  a.e.falhas.set('datasetSync', json({ content: 'ERROR' }));
  await assert.rejects(sincronizarDataset(a.o, id, 'sync', false, false), codigo(7));
  a.e.falhas.set('editable', json({ content: [{ ...d, datasetId: 'outro' }] }));
  await assert.rejects(sincronizarDataset(a.o, id, 'sync', false, false), codigo(7));
});

test('sync em produção recusa senha incorreta antes de escrever', async t => {
  const a = await ambiente(t, { prod: true });
  await assert.rejects(sincronizarDataset({ ...a.o, prompt: async () => 'errada' }, 'ds_sync', 'sync', false, false), /senha/i);
  assert.equal(a.escritas().length, 0);
});

test('reschedule mantém o cache, troca só o job escolhido e preserva a descrição', async t => {
  const a = await ambiente(t);
  const j = { datasetId: 'ds_sync', cron: '0 0 2 * * ?' };
  const atual = a.e.jobs[1]!;
  await reagendarJob(a.o, j, true);
  await assert.rejects(reagendarJob(a.o, { ...j, cron: 'invalid' }), codigo(2));
  await assert.rejects(reagendarJob(a.o, { ...j, jobId: a.e.jobs[0]!.jobId }), codigo(3));
  a.e.jobs.push({ ...atual, jobId: 'ds_sync' });
  await assert.rejects(reagendarJob(a.o, j), codigo(6));
  assert.equal(a.escritas().length, 0);
  const r = await reagendarJob(a.o, { ...j, jobId: atual.jobId });
  assert.equal(r.novo?.description, atual.description);
  assert.deepEqual(a.escritas().map(x => x.method), ['POST', 'DELETE']);
  assert.equal(JSON.parse(a.escritas()[0]!.body).expression, j.cron);
  assert.deepEqual(a.e.jobs.slice(1).map(x => x.jobId), ['ds_sync', r.novo?.jobId]);
});

test('reschedule preserva o anterior se a criação falhar e avisa sobre duplicação se a exclusão falhar', async t => {
  const a = await ambiente(t);
  const j = { datasetId: 'ds_sync', cron: '0 0 2 * * ?' };
  a.e.falhas.set('addJob', json({ content: 'ERROR' }));
  await assert.rejects(reagendarJob(a.o, j), /Não removi/);
  a.e.falhas.set('addJob', json({ content: 'OK' }));
  await assert.rejects(reagendarJob(a.o, j), /Não removi/);
  assert.equal(a.escritas().length, 2);
  a.e.falhas.delete('addJob');
  a.e.falhas.set('deleteJob', json({ content: 'ERROR' }));
  await assert.rejects(reagendarJob(a.o, j), /pode continuar ativo/);
  assert.equal(a.e.jobs.length, 3);
});

test('job add-batch confirma apenas os pendentes uma vez e pode ser retomado', async t => {
  const a = await ambiente(t, { prod: true });
  for (const id of ['dsA', 'dsB']) a.e.datasets.set(id, { ...a.e.datasets.get('ds_sync')! });
  const plano = '02:00 dsA\n03:00 ds_sync\n02:00 dsB';
  const prompts: string[] = [];
  const o = { ...a.o, prompt: async (msg: string) => { prompts.push(msg); return 'senha'; } };
  await criarJobsDiarios(o, plano, true);
  assert.equal(prompts.length, 0);
  assert.equal(a.escritas().length, 0);
  const r = await criarJobsDiarios(o, plano, false);
  assert.equal(r.criados, 2);
  assert.equal(r.existentes, 1);
  assert.match(prompts[0]!, /02:00 dsA\n02:00 dsB/);
  assert.doesNotMatch(prompts[0]!, /ds_sync/);
  assert.equal((await criarJobsDiarios(o, plano, false)).existentes, 3);
  assert.equal(prompts.length, 1);
  assert.equal(a.escritas().length, 2);
});

test('job add-batch valida o lote inteiro e exige senha correta antes de escrever', async t => {
  const a = await ambiente(t, { prod: true });
  a.e.datasets.set('dsA', { ...a.e.datasets.get('ds_sync')! });
  for (const plano of ['', '24:00 dsA', '02:00 dsA\n03:00 dsA']) await assert.rejects(criarJobsDiarios(a.o, plano, false), codigo(2));
  await assert.rejects(criarJobsDiarios(a.o, '02:00 dsA\n03:00 ds_tpSol', false), codigo(6));
  await assert.rejects(criarJobsDiarios({ ...a.o, prompt: async () => 'errada' }, '02:00 dsA', false), codigo(5));
  assert.equal(a.escritas().length, 0);
});

test('reschedule-batch confirma uma vez, gera cron diário e recorrente e preserva os já trocados', async t => {
  const a = await ambiente(t, { prod: true });
  const itens = [{ datasetId: 'ds_sync', jobId: a.e.jobs[1]!.jobId, hora: '02:00', intervaloMin: 1440 }];
  for (const [id, intervaloMin] of [['dsA', 3], ['dsB', 360]] as const) {
    a.e.datasets.set(id, { ...a.e.datasets.get('ds_sync')! });
    a.e.jobs.push({ ...a.e.jobs[1]!, jobId: id });
    itens.push({ datasetId: id, jobId: id, hora: intervaloMin === 3 ? '00:00' : '02:00', intervaloMin });
  }
  const texto = JSON.stringify(itens);
  let prompts = 0;
  const o = { ...a.o, prompt: async () => { prompts++; return 'senha'; } };
  await reagendarLote(o, texto, true);
  assert.equal(prompts, 0);
  assert.equal(a.escritas().length, 0);
  assert.equal((await reagendarLote(o, texto, false)).trocados, 3);
  assert.equal((await reagendarLote(o, texto, false)).pulados, 3);
  assert.equal(prompts, 1);
  assert.deepEqual(a.escritas().filter(r => r.method === 'POST').map(r => JSON.parse(r.body).expression),
    ['0 0 2 * * ?', '0 0/3 * * * ?', '0 0 2/6 * * ?']);
});

test('reschedule-batch protege contra horário errado, ID ausente e senha inválida', async t => {
  const a = await ambiente(t, { prod: true });
  const p = { datasetId: 'ds_sync', jobId: a.e.jobs[1]!.jobId, hora: '00:01', intervaloMin: 3 };
  const texto = JSON.stringify([p]);
  await assert.rejects(reagendarLote(a.o, JSON.stringify([p, p]), false), codigo(2));
  await assert.rejects(reagendarLote(a.o, JSON.stringify([{ ...p, jobId: 'outro' }]), false), codigo(6));
  await assert.rejects(reagendarLote({ ...a.o, prompt: async () => 'errada' }, texto, false), codigo(5));
  assert.equal(a.escritas().length, 0);
  await assert.rejects(reagendarLote(a.o, texto, false), /Não removi/);
  assert.deepEqual(a.escritas().map(r => r.method), ['POST']);
  assert.equal(JSON.parse(a.escritas()[0]!.body).expression, '0 1/3 * * * ?');
  await assert.rejects(reagendarLote(a.o, texto, false), codigo(6));
});
