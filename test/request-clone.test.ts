import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { Server } from '../src/config.js';
import { ErroFluigctl } from '../src/errors.js';
import type { Restricao } from '../src/fluig/dataset-rest.js';
import { abrirSolicitacao, moverSolicitacao, portaReal, resolverResponsavel, type PortaSolicitacao } from '../src/commands/request.js';
import { camposDaCopia, camposPerdidos, clonarSolicitacao, comandoClone, descreverPlano, planejarClone } from '../src/commands/request-clone.js';
import { comandoAnexos, portaAnexosReal, registrarObservacao, type Anexo, type PortaAnexos } from '../src/commands/request-anexos.js';
import { fakeFluig } from './helpers/fake-fluig.js';

/**
 * Clone, destino e responsável no start/move, anexos e observações. A solicitação 50 imita a 37320 do homolog do Sebrae AM:
 * passou por 22 (com uma pessoa), caiu duas vezes no tratamento 116 (pool do grupo UCOF, assumido) e está lá.
 */

const SERVIDOR: Server = { host: 'fluig.exemplo', port: 8080, ssl: false, username: 'admin', companyId: 1, userCode: 'admin', passwordEnv: 'X' };

const mov = (seq: number, estado: number, ativo: boolean) => ({ 'processHistoryPK.movementSequence': seq, stateSequence: estado, active: ativo, threadSequence: 0, movementHour: '10:00:00' });
const tarefa = (seq: number, quem: string, status: number) => ({ 'processTaskPK.movementSequence': seq, 'processTaskPK.colleagueId': quem, status, taskObservation: '' });

const ESTADOS = [
  { 'processStatePK.sequence': 4, stateName: 'Início', initialState: true, engineAllocationId: '', engineAllocationConfiguration: null },
  { 'processStatePK.sequence': 22, stateName: 'UCOF - Análise', initialState: false, engineAllocationId: 'pool_resp_ucof', engineAllocationConfiguration: null },
  { 'processStatePK.sequence': 23, stateName: 'Cadastro PJ', initialState: false, engineAllocationId: 'Pool Papel', engineAllocationConfiguration: '<AssignmentController><Role>ucofCadastro</Role></AssignmentController>' },
  { 'processStatePK.sequence': 116, stateName: 'Erro - Movimento de Venda', initialState: false, engineAllocationId: 'Pool Grupo', engineAllocationConfiguration: '<AssignmentController><Group>UCOF</Group></AssignmentController>' },
];

const CAMPOS = {
  documentid: '119081', version: '3000', cardid: '118989', companyid: '1', tableid: 'principal', processo: '50', anonymization_date: '',
  documentid___1: '119081', masterid___1: '41', tableid___1: 'dadosrateio', txt_valorUtil___1: '1.000,00', txt_valorUtil___2: '20,00',
  txt_nomeCliente: 'cliente teste', tpSol: 'emissaoNF',
};

interface Estado {
  status: number;
  historico: Record<string, unknown>[];
  tarefas: Record<string, unknown>[];
  versaoAtiva: number;
  chamadas: string[];
  recusa?: string;
}

const inicial = (): Estado => ({
  status: 0,
  historico: [mov(1, 4, false), mov(3, 22, false), mov(6, 116, false), mov(8, 116, true)],
  tarefas: [tarefa(1, 'admin', 2), tarefa(3, '00000568', 2), tarefa(6, 'admin', 2), tarefa(6, 'Pool:Group:UCOF', 3), tarefa(8, 'admin', 0), tarefa(8, 'Pool:Group:UCOF', 3)],
  versaoAtiva: 9,
  chamadas: [],
});

function falso(e: Estado): PortaSolicitacao {
  const valor = (rs: Restricao[], campo: string) => rs.find((r) => r.campo === campo)?.inicial;
  const recusar = (contexto: string) => {
    if (e.recusa) throw new ErroFluigctl(`o servidor recusou ${contexto}: ${e.recusa} (HTTP 500)`, 7);
  };
  return {
    async dataset(nome, rs) {
      if (nome === 'workflowProcess') return valor(rs, 'workflowProcessPK.processInstanceId') === '50' ? [{ processId: 'ucof', version: 9, status: e.status }] : [];
      if (nome === 'processHistory') return e.historico;
      if (nome === 'processTask') return e.tarefas;
      if (nome === 'processState') {
        const seq = valor(rs, 'processStatePK.sequence');
        return ESTADOS.filter((s) => seq === undefined || String(s['processStatePK.sequence']) === seq);
      }
      if (nome === 'processDefinitionVersion') return valor(rs, 'processDefinitionVersionPK.processId') === 'ucof' ? [{ 'processDefinitionVersionPK.version': e.versaoAtiva }] : [];
      if (nome === 'colleague') {
        const ana = { 'colleaguePK.colleagueId': '0042', login: 'ana.souza' };
        return valor(rs, 'colleaguePK.colleagueId') === '0042' || valor(rs, 'login') === 'ana.souza' ? [ana] : [];
      }
      throw new Error(nome);
    },
    async iniciar(processId, corpo) {
      recusar(`abrir a solicitação de ${processId}`);
      e.chamadas.push(`iniciar ${processId} ${JSON.stringify(corpo)}`);
      return { processInstanceId: 51 };
    },
    async iniciarSemEnviar(processId, estado, campos, comentario) {
      e.chamadas.push(`iniciarSemEnviar ${processId} ${estado} ${JSON.stringify(campos)} ${comentario}`);
      return { processInstanceId: 52 };
    },
    async mover(id, corpo) {
      recusar(`movimentar a solicitação ${id}`);
      e.chamadas.push(`mover ${id} ${JSON.stringify(corpo)}`);
    },
    async assumir(id, thread) {
      e.chamadas.push(`assumir ${id} ${thread}`);
    },
    async cancelar(id) {
      e.chamadas.push(`cancelar ${id}`);
    },
    async dispararJob(corpo) {
      e.chamadas.push(`fireJob ${JSON.stringify(corpo)}`);
    },
    async campos() {
      return { ...CAMPOS };
    },
  };
}

async function falha(p: Promise<unknown>): Promise<ErroFluigctl> {
  try {
    await p;
  } catch (e) {
    return e as ErroFluigctl;
  }
  throw new Error('deveria ter falhado');
}

const opcoes = (e: Estado) => ({ server: SERVIDOR, senha: 's', prompt: async () => '', porta: falso(e), nome: 'hml' });

test('camposDaCopia: tira os de sistema (também nas linhas pai-filho), mantém as linhas e aplica as trocas', () => {
  const c = camposDaCopia(CAMPOS, { tpSol: 'outro' });
  assert.deepEqual(Object.keys(c.campos).sort(), ['tpSol', 'txt_nomeCliente', 'txt_valorUtil___1', 'txt_valorUtil___2']);
  assert.equal(c.campos['tpSol'], 'outro');
  assert.equal(c.linhasFilho, 2);
  assert.deepEqual(c.descartados, ['anonymization_date', 'cardid', 'companyid', 'documentid', 'documentid___1', 'masterid___1', 'processo', 'tableid', 'tableid___1', 'version']);
});

test('camposPerdidos: o que foi preenchido e o servidor não gravou igual', () => {
  assert.deepEqual(camposPerdidos({ a: '1', b: '2', c: '', d: '4' }, { a: '1', b: 'x', c: '' }), ['b', 'd']);
});

test('clone: sem --to vai para a etapa atual; sem --assignee, para o pool que a original teve ali', async () => {
  const e = inicial();
  const plano = await planejarClone(opcoes(e), 50, {});
  assert.deepEqual([plano.estado, plano.nomeEstado, plano.responsavel, plano.origemResponsavel], [116, 'Erro - Movimento de Venda', 'Pool:Group:UCOF', 'historico']);
  assert.equal((await clonarSolicitacao(opcoes(e), plano, true)).id, undefined);
  assert.deepEqual(e.chamadas, [], 'dry-run não escreve');
  assert.equal((await clonarSolicitacao(opcoes(e), plano, false)).id, 51);
  const corpo = JSON.parse(String(e.chamadas[0]).replace(/^iniciar ucof /, '')) as Record<string, unknown>;
  assert.deepEqual(corpo, {
    formFields: { txt_valorUtil___1: '1.000,00', txt_valorUtil___2: '20,00', txt_nomeCliente: 'cliente teste', tpSol: 'emissaoNF' },
    targetState: 116,
    targetAssignee: 'Pool:Group:UCOF',
    comment: 'cópia da solicitação 50 (fluigctl request clone)',
  });
});

test('clone: --to usa quem passou pela etapa; --assignee troca o login pelo código; --field troca um valor', async () => {
  const e = inicial();
  const p22 = await planejarClone(opcoes(e), 50, { estado: 22 });
  assert.deepEqual([p22.responsavel, p22.origemResponsavel], ['00000568', 'historico']);
  const pAna = await planejarClone(opcoes(e), 50, { estado: 22, responsavel: 'ana.souza', trocas: { tpSol: 'x' } });
  assert.deepEqual([pAna.responsavel, pAna.origemResponsavel, pAna.campos['tpSol']], ['0042', 'assignee', 'x']);
  const p23 = await planejarClone(opcoes(e), 50, { estado: 23 });
  assert.deepEqual([p23.responsavel, p23.origemResponsavel], [undefined, 'mecanismo'], 'sem histórico na etapa, o mecanismo escolhe');
  assert.match(descreverPlano(p23), /responsável: quem o mecanismo da etapa escolher/);
  assert.doesNotMatch(descreverPlano(p23), /aviso/);
  e.versaoAtiva = 10;
  assert.match(descreverPlano(await planejarClone(opcoes(e), 50, { estado: 22 })), /a original é da v9 e a cópia abre na v10/);
});

test('clone: sem etapa clara (fechada ou paralela) pede --to', async () => {
  await assert.rejects(planejarClone(opcoes({ ...inicial(), status: 2, historico: [mov(9, 9, false)] }), 50, {}), (e) => e instanceof ErroFluigctl && e.codigo === 6 && /finalizada.*--to/.test(e.message));
  const paralelo: Estado = { ...inicial(), historico: [mov(8, 116, true), mov(9, 22, true)], tarefas: [tarefa(8, 'admin', 0), tarefa(9, 'ana', 0)] };
  await assert.rejects(planejarClone(opcoes(paralelo), 50, {}), /2 etapas ao mesmo tempo \(116, 22\).*--to/);
  await assert.rejects(planejarClone(opcoes(inicial()), 99, {}), /não existe/);
});

test('start: --to e --assignee vão no corpo; --no-send abre pelo SOAP na atividade inicial e não combina com destino', async () => {
  const e = inicial();
  await abrirSolicitacao(opcoes(e), 'ucof', { a: '1' }, 'c', false, { estado: 22, responsavel: 'Pool:Group:UCOF' });
  assert.equal(e.chamadas[0], `iniciar ucof ${JSON.stringify({ formFields: { a: '1' }, targetState: 22, targetAssignee: 'Pool:Group:UCOF', comment: 'c' })}`);
  assert.equal((await abrirSolicitacao(opcoes(e), 'ucof', { a: '1' }, undefined, false, { semEnviar: true })).id, 52);
  assert.equal(e.chamadas[1], 'iniciarSemEnviar ucof 4 {"a":"1"} ');
  await assert.rejects(abrirSolicitacao(opcoes(e), 'ucof', {}, undefined, true, { semEnviar: true, estado: 22 }), (x) => x instanceof ErroFluigctl && x.codigo === 2);
});

test('move: --assignee vira targetAssignee', async () => {
  const e = inicial();
  await moverSolicitacao(opcoes(e), 50, 22, {}, undefined, false, undefined, '0042');
  assert.deepEqual(e.chamadas, [`mover 50 ${JSON.stringify({ movementSequence: 8, targetState: 22, targetAssignee: '0042', formFields: {} })}`]);
});

test('--assignee: pool no formato certo, login trocado pelo código, e quem não existe é recusado', async () => {
  const o = opcoes(inicial());
  assert.equal(await resolverResponsavel(o, 'Pool:Role:ucofCadastro'), 'Pool:Role:ucofCadastro');
  assert.equal(await resolverResponsavel(o, '0042'), '0042');
  assert.equal(await resolverResponsavel(o, 'ana.souza'), '0042');
  await assert.rejects(resolverResponsavel(o, 'Pool:UCOF'), (x) => x instanceof ErroFluigctl && x.codigo === 2);
  await assert.rejects(resolverResponsavel(o, 'fulano'), (x) => x instanceof ErroFluigctl && x.codigo === 6 && /fulano/.test(x.message));
});

test('"Usuário destino não foi informado!" sai com o mecanismo da etapa e o que conferir', async () => {
  const e = { ...inicial(), recusa: 'Usuário destino não foi informado!' };
  const erro = await falha(abrirSolicitacao(opcoes(e), 'ucof', {}, undefined, false, { estado: 22 }));
  assert.equal(erro.codigo, 7);
  assert.match(erro.message, /^o servidor recusou abrir a solicitação de ucof: Usuário destino não foi informado! \(HTTP 500\)\n/);
  assert.match(erro.message, /etapa 22 "UCOF - Análise" usa o mecanismo "pool_resp_ucof" \(customizado\), que devolveu uma lista vazia ou um destino que não existe em hml/);
  assert.match(erro.message, /fluigctl pull mechanism pool_resp_ucof --server hml/);
  assert.match(erro.message, /fluigctl compare --from <produção> --to hml --only mecanismos/);
  assert.match(erro.message, /passe --assignee/);

  const papel = { ...inicial(), recusa: 'Papel selecionado não encontrado' };
  const m = await falha(moverSolicitacao(opcoes(papel), 50, 23, {}, undefined, false));
  assert.match(m.message, /usa o mecanismo "Pool Papel" com o papel "ucofCadastro".*--assignee Pool:Role:ucofCadastro/s);

  const grupo = await falha(abrirSolicitacao(opcoes(papel), 'ucof', {}, undefined, false, { estado: 116 }));
  assert.match(grupo.message, /grupo "UCOF".*fluigctl group show UCOF --server hml.*--assignee Pool:Group:UCOF/s);

  const semEtapa = await falha(abrirSolicitacao(opcoes(papel), 'ucof', {}, undefined, false));
  assert.match(semEtapa.message, /Diga a etapa com --to/);

  const outra = { ...inicial(), recusa: 'Preencha: Cliente' };
  const sem = await falha(abrirSolicitacao(opcoes(outra), 'ucof', {}, undefined, false, { estado: 22 }));
  assert.equal(sem.message, 'o servidor recusou abrir a solicitação de ucof: Preencha: Cliente (HTTP 500)', 'outros erros passam como vieram');
});

/** Config de um servidor "hml" numa pasta descartável, para chamar os comandos como a linha de comando chama. */
async function comConfig(corpo: (saidas: string[], casa: string) => Promise<void>): Promise<void> {
  const casa = mkdtempSync(join(tmpdir(), 'clone-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['FL_PW'] };
  const log = console.log;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { ...SERVIDOR, passwordEnv: 'FL_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa;
    process.env['FL_PW'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    await corpo(saidas, casa);
  } finally {
    console.log = log;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['FL_PW', antes.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
}

test('comando clone: dry-run em texto e em JSON, e o uso errado', async () => {
  await comConfig(async (saidas) => {
    const e = inicial();
    await comandoClone(['50', '--server', 'hml', '--to', '22', '--assignee', 'Pool:Group:UCOF', '--dry-run'], { porta: falso(e) });
    const texto = saidas.join('\n');
    assert.match(texto, /cópia da solicitação 50 \(ucof v9\)\n {2}etapa: {7}22 "UCOF - Análise"\n {2}responsável: Pool:Group:UCOF\n {2}formulário: {2}4 campo\(s\), 2 linha\(s\) pai-filho/);
    assert.match(texto, /\[dry-run\] nada foi enviado/);
    saidas.length = 0;
    await comandoClone(['50', '--server', 'hml', '--dry-run', '--json'], { porta: falso(e) });
    const json = JSON.parse(saidas.join('\n')) as { estado: number; simulacao: boolean; responsavel: string };
    assert.deepEqual([json.estado, json.simulacao, json.responsavel], [116, true, 'Pool:Group:UCOF']);
    assert.deepEqual(e.chamadas, []);
    await assert.rejects(comandoClone(['--server', 'hml'], { porta: falso(e) }), /uso:/);
    await assert.rejects(comandoClone(['50', '--server', 'hml', '--to', 'x'], { porta: falso(e) }), /--to "x"/);
  });
});

const ANEXOS: Anexo[] = [
  { sequencia: 2, descricao: 'nota.pdf', documentId: 900, versao: 1000, formulario: false, quem: 'ana.souza', quando: '2026-11-19T15:00:00', movimento: 3 },
  { sequencia: 1, descricao: '19 Novembro, 2026', documentId: 119081, versao: 3000, formulario: true, quem: 'adm.fluig', quando: '2026-11-19T14:52:52', movimento: 1 },
];

function anexosFalsos(chamadas: string[]): PortaAnexos {
  return {
    async anexos() { return ANEXOS.map((a) => ({ ...a })); },
    async baixar(id, seq) { chamadas.push(`baixar ${id} ${seq}`); return Buffer.from('%PDF-1.4'); },
    // O histories não traz a etapa: o comando a completa pelo movimento.
    async observacoes() { return [{ quando: '2026-11-19T15:01:00', quem: 'ana.souza', estado: 0, nomeEstado: '', movimento: 8, texto: 'conferido<br>no RM' }]; },
    async observar(id, thread, texto) { chamadas.push(`observar ${id} ${thread} ${texto}`); },
  };
}

test('comando attachments: lista com o formulário marcado, baixa sem sobrescrever e recusa o formulário', async () => {
  await comConfig(async (saidas, casa) => {
    const chamadas: string[] = [];
    const porta = anexosFalsos(chamadas);
    await comandoAnexos('attachments', ['50', '--server', 'hml'], { porta });
    assert.match(saidas[0]!, /^ {2}1 {2}\(formulário\) {2}adm\.fluig.*\n {2}2 {2}nota\.pdf {2}ana\.souza/);
    const out = join(casa, 'nota.pdf');
    saidas.length = 0;
    await comandoAnexos('attachments', ['50', '--server', 'hml', '--download', '2', '--out', out], { porta });
    assert.equal(readFileSync(out, 'utf8'), '%PDF-1.4');
    assert.match(saidas[0]!, /anexo 2 \(nota\.pdf\) gravado em .*: 8 bytes/);
    await assert.rejects(comandoAnexos('attachments', ['50', '--server', 'hml', '--download', '2', '--out', out], { porta }), /já existe/);
    await assert.rejects(comandoAnexos('attachments', ['50', '--server', 'hml', '--download', '1', '--out', join(casa, 'f')], { porta }), (x) => x instanceof ErroFluigctl && x.codigo === 6 && /registro do formulário/.test(x.message));
    await assert.rejects(comandoAnexos('attachments', ['50', '--server', 'hml', '--download', '7', '--out', join(casa, 'g')], { porta }), /não tem o anexo 7; os que tem: 2, 1/);
    await assert.rejects(comandoAnexos('attachments', ['50', '--server', 'hml', '--download', '2'], { porta }), /vão juntos/);
    await assert.rejects(comandoAnexos('attachments', ['50', '--server', 'hml', '--comment', 'x'], { porta }), /não aceita --comment/);
    assert.deepEqual(chamadas, ['baixar 50 2']);
    assert.ok(!existsSync(join(casa, 'f')));
  });
});

test('observe e observations: a observação vai para a thread da tarefa aberta; dry-run não escreve; o texto sai sem HTML', async () => {
  await comConfig(async (saidas) => {
    const chamadas: string[] = [];
    const e = inicial();
    e.historico = [mov(1, 4, false), { ...mov(8, 116, true), threadSequence: 2 }];
    const deps = { porta: anexosFalsos(chamadas), solicitacao: falso(e), prompt: async () => '' };
    await comandoAnexos('observe', ['50', '--server', 'hml', '--comment', 'laudo', '--dry-run'], deps);
    assert.match(saidas[0]!, /\[dry-run\] registraria a observação na tarefa 116 "Erro - Movimento de Venda" da solicitação 50/);
    assert.deepEqual(chamadas, []);
    await comandoAnexos('observe', ['50', '--server', 'hml', '--comment', 'laudo'], deps);
    assert.deepEqual(chamadas, ['observar 50 2 laudo']);
    await assert.rejects(comandoAnexos('observe', ['50', '--server', 'hml'], deps), /pede --comment/);
    saidas.length = 0;
    await comandoAnexos('observations', ['50', '--server', 'hml'], deps);
    assert.equal(saidas[0], '2026-11-19T15:01:00  116 Erro - Movimento de Venda  ana.souza\n    conferido no RM');
  });
  const e = { ...inicial(), status: 1 };
  await assert.rejects(registrarObservacao(opcoes(e), anexosFalsos([]), 50, 'x', false), /não está aberta \(cancelada\)/);
});

const WSDL = readFileSync(new URL('./fixtures/wsdl/ECMWorkflowEngineService.wsdl', import.meta.url), 'utf8');
const soap = (op: string, corpo: string) =>
  `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><ns1:${op}Response xmlns:ns1="http://ws.workflow.ecm.technology.totvs.com/">${corpo}</ns1:${op}Response></soap:Body></soap:Envelope>`;

test('rotas reais: anexos pela rota singular, observações paginadas pelo histories, observação e --no-send pelo SOAP', async () => {
  let comentarioOk = true;
  let startErro = false;
  const fluig = await fakeFluig({
    '/portal/api/servlet/login.do': { headers: { 'set-cookie': 'JSESSIONID=abc; Path=/' } },
    '/process-management/api/v2/requests/50/attachments': {
      body: JSON.stringify({ items: [{ attachmentSequence: 2, documentDescription: 'nota.pdf', documentId: 900, documentVersion: 1000, mainForm: false, user: { code: '0042', login: 'ana.souza' }, date: 'd', movementSequence: 3 }] }),
    },
    '/process-management/api/v2/requests/50/attachments/2/download': { headers: { 'content-type': 'application/octet-stream' }, body: 'binario' },
    '/process-management/api/v2/requests/50/attachments/3/download': {
      status: 400,
      body: JSON.stringify({ code: 'BPMUserWithoutPermissionToDownloadAttachmentException', message: 'Você não possui permissão para fazer o download do documento!' }),
    },
    '/process-management/api/v2/requests/50/histories': (req) => ({
      body: JSON.stringify(
        req.url.includes('page=1')
          ? { items: [{ type: 'OBSERVATION', date: '2026-11-19T15:02', user: { code: 'ana.souza' }, state: { sequence: 116, stateName: 'Erro' }, movementSequence: 8, observationDescription: 'b' }], hasNext: true }
          : { items: [{ type: 'OBSERVATION', date: '2026-11-19T15:01', user: { code: 'adm.fluig' }, state: { sequence: 116, stateName: 'Erro' }, movementSequence: 8, observationDescription: 'a' }], hasNext: false },
      ),
    }),
    '/webdesk/ECMWorkflowEngineService': (req) => {
      if (req.method === 'GET') return { headers: { 'content-type': 'text/xml' }, body: WSDL };
      if (req.body.includes('setTasksComments')) return { headers: { 'content-type': 'text/xml' }, body: soap('setTasksComments', `<result>${comentarioOk ? 'OK' : 'Tarefa não encontrada'}</result>`) };
      const linhas = startErro ? '<item><item>ERROR</item><item>Usuário destino não foi informado!</item></item>' : '<item><item>WDNrDocto</item><item>9</item></item><item><item>iProcess</item><item>77</item></item>';
      return { headers: { 'content-type': 'text/xml' }, body: soap('startProcess', `<result>${linhas}</result>`) };
    },
  });
  try {
    const url = new URL(fluig.url);
    const server: Server = { ...SERVIDOR, host: url.hostname, port: Number(url.port) };
    const p = portaAnexosReal(server, 's');
    assert.deepEqual((await p.anexos(50)).map((a) => [a.sequencia, a.descricao, a.quem, a.formulario]), [[2, 'nota.pdf', 'ana.souza', false]]);
    assert.equal((await p.baixar(50, 2)).toString(), 'binario');
    assert.ok(!fluig.requests.some((r) => r.url.includes('/attachments/download')), 'nunca a rota plural');
    await assert.rejects(p.baixar(50, 3), /Você não possui permissão para fazer o download do documento! \(HTTP 400\)/);
    assert.deepEqual((await p.observacoes(50)).map((o) => o.texto), ['a', 'b'], 'as duas páginas, da mais antiga para a mais recente');
    assert.ok(fluig.requests.some((r) => r.url.includes('types=observation')));

    await p.observar(50, 2, 'laudo do agente');
    const corpo = fluig.requests.find((r) => r.body.includes('setTasksComments'))!.body;
    assert.match(corpo, /<threadSequence>2<\/threadSequence>/);
    assert.match(corpo, /<comments>laudo do agente<\/comments>/);
    comentarioOk = false;
    await assert.rejects(p.observar(50, 2, 'x'), /não registrou a observação na solicitação 50: Tarefa não encontrada/);

    const r = portaReal(server, 's');
    assert.deepEqual(await r.iniciarSemEnviar('ucof', 4, { a: '1' }, ''), { processInstanceId: 77 });
    const start = fluig.requests.find((x) => x.body.includes('startProcess'))!.body;
    assert.match(start, /<completeTask>false<\/completeTask>/);
    assert.match(start, /<choosedState>4<\/choosedState>/);
    assert.match(start, /<item>a<\/item>\s*<item>1<\/item>/);
    startErro = true;
    await assert.rejects(r.iniciarSemEnviar('ucof', 4, {}, ''), /recusou abrir a solicitação de ucof: Usuário destino não foi informado!/);
  } finally {
    await fluig.close();
  }
});
