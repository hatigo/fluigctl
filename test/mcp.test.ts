import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { lerDiario } from '../src/diario.js';
import { criarManipuladorMcp } from '../src/mcp/server.js';
import { criarTarefa } from '../src/tarefas.js';

const BIN = new URL('../../bin/fluigctl.js', import.meta.url).pathname;

function prepararAmbiente(t: test.TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'mcp-test-'));
  const proj = join(base, 'proj');
  const cfg = join(base, 'cfg');
  const estado = join(base, 'estado');
  mkdirSync(join(proj, 'datasets'), { recursive: true });
  mkdirSync(join(cfg, 'fluigctl'), { recursive: true });

  const srv = { host: 'hml.invalid', port: 8080, ssl: false, username: 'usr', companyId: 1, userCode: 'u', passwordEnv: 'FLUIG_MCP_SENHA_TESTE' };
  writeFileSync(join(cfg, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: srv, prod: { ...srv, host: 'prod.invalid', prod: true } } }), { mode: 0o600 });
  chmodSync(join(cfg, 'fluigctl', 'servers.json'), 0o600);

  const git = (...a: string[]) => execFileSync('git', ['-C', proj, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(proj, 'datasets', 'dsBase.js'), 'function createDataset() { return null; }\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  writeFileSync(join(proj, 'datasets', 'dsNovo.js'), 'function createDataset() {\n  var r = DatasetFactory.getDataset("dsBase", null, null, null);\n  console.log("debug");\n  return r;\n}\n');

  const prevCfg = process.env['XDG_CONFIG_HOME'];
  const prevState = process.env['XDG_STATE_HOME'];
  const prevSenha = process.env['FLUIG_MCP_SENHA_TESTE'];
  process.env['XDG_CONFIG_HOME'] = cfg;
  process.env['XDG_STATE_HOME'] = estado;
  process.env['FLUIG_MCP_SENHA_TESTE'] = 'segredo-teste';

  t.after(() => {
    if (prevCfg === undefined) delete process.env['XDG_CONFIG_HOME']; else process.env['XDG_CONFIG_HOME'] = prevCfg;
    if (prevState === undefined) delete process.env['XDG_STATE_HOME']; else process.env['XDG_STATE_HOME'] = prevState;
    if (prevSenha === undefined) delete process.env['FLUIG_MCP_SENHA_TESTE']; else process.env['FLUIG_MCP_SENHA_TESTE'] = prevSenha;
    rmSync(base, { recursive: true, force: true });
  });

  return { base, proj, cfg, estado };
}

test('mcp: handshake JSON-RPC, lista de tools com annotations, recursos e erros de protocolo', async (t) => {
  const { proj } = prepararAmbiente(t);
  const lidar = criarManipuladorMcp({ cwd: proj });

  const init = await lidar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(init?.id, 1);
  const initRes = init?.result as { protocolVersion: string; serverInfo: { name: string }; capabilities: { tools: unknown; resources: unknown } };
  assert.equal(initRes.protocolVersion, '2025-03-26');
  assert.equal(initRes.serverInfo.name, 'fluigctl');
  assert.ok(initRes.capabilities.tools && initRes.capabilities.resources);

  // Notificação sem id não gera resposta.
  assert.equal(await lidar({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual((await lidar({ jsonrpc: '2.0', id: 2, method: 'ping' }))?.result, {});

  const list = (await lidar({ jsonrpc: '2.0', id: 3, method: 'tools/list' }))?.result as { tools: Array<{ name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }> };
  assert.equal(list.tools.length, 11);
  assert.deepEqual(list.tools.filter((tool) => tool.annotations.destructiveHint).map((tool) => tool.name), ['fluig_approve'], 'só a aprovação da pessoa escreve');
  assert.ok(list.tools.find((tool) => tool.name === 'fluig_context')?.annotations.readOnlyHint === true);
  assert.ok(list.tools.find((tool) => tool.name === 'fluig_check')?.annotations.readOnlyHint === true);

  const resList = (await lidar({ jsonrpc: '2.0', id: 4, method: 'resources/list' }))?.result as { resources: Array<{ uri: string }> };
  assert.deepEqual(resList.resources.map((r) => r.uri), ['fluig://context', 'fluig://pendentes', 'fluig://inbox']);

  const metodoInvalido = await lidar({ jsonrpc: '2.0', id: 5, method: 'nao/existe' });
  assert.equal(metodoInvalido?.error?.code, -32601);

  const toolInvalida = await lidar({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'fluig_push_direto', arguments: {} } });
  assert.equal(toolInvalida?.error?.code, -32602);
});

test('mcp: executa context, check, usages, propose, proposals, ask, inbox, resources e grava no diário', async (t) => {
  const { proj } = prepararAmbiente(t);
  const lidar = criarManipuladorMcp({
    cwd: proj,
    sondasStatus: {
      async fluig() { return { ok: true, divergencias: [] }; },
      async rm() { return { consultas: 2 }; },
    },
    rodarDatasetFn: async () => ({ colunas: ['COL'], linhas: [{ COL: 'ok' }], avisos: [] }),
    lerSolicitacaoFn: async () => ({ id: 42, processId: 'proc_x', versao: 1, status: 0, movimentos: [], campos: {} }),
    versoesFn: async () => [{ versao: 1, ativa: true, emUso: true, emEdicao: false, bloqueada: false }],
  });

  const chamar = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await lidar({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name, arguments: args } });
    const res = r?.result as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!res.isError, dados: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
  };

  // fluig_context
  const ctx = await chamar('fluig_context');
  assert.equal(ctx.isError, false);
  assert.ok(!JSON.stringify(ctx.dados).includes('segredo-teste'));

  // fluig_check detecta console-no-servidor em dsNovo.js
  const chk = await chamar('fluig_check', { servidor: 'prod' });
  assert.equal(chk.isError, false);
  assert.equal(chk.dados['ok'], false);
  assert.equal(chk.dados['erros'], 1);
  assert.equal((chk.dados['artefatos'] as unknown[]).length, 1);

  // fluig_usages encontra dsBase em dsNovo.js
  const uso = await chamar('fluig_usages', { nome: 'dsBase' });
  assert.equal(uso.isError, false);
  assert.equal((uso.dados['usos'] as unknown[]).length, 1);

  // fluig_status / fluig_dataset_run / fluig_request_diagnose
  const st = await chamar('fluig_status');
  assert.equal(st.isError, false);
  assert.equal((st.dados['fluig'] as Array<{ nome: string }>)[0]?.nome, 'hml');

  const ds = await chamar('fluig_dataset_run', { nome: 'dsBase', servidor: 'hml', limit: 10 });
  assert.equal(ds.isError, false);
  assert.equal(ds.dados['total'], 1);

  const diag = await chamar('fluig_request_diagnose', { numero: 42, servidor: 'hml' });
  assert.equal(diag.isError, false);
  assert.equal(diag.dados['processId'], 'proc_x');

  // fluig_propose cria proposta em prod (sem escrever no servidor) e fluig_proposals lista
  const prop = await chamar('fluig_propose', { acao: 'push', servidor: 'prod', alvos: ['datasets/dsNovo.js'], motivo: 'Corrigir busca' });
  assert.equal(prop.isError, false);
  const propostaCriada = prop.dados['proposta'] as { id: string; motivo: string; servidor: string };
  assert.equal(propostaCriada.motivo, 'Corrigir busca');
  assert.equal(propostaCriada.servidor, 'prod');

  const propGrp = await chamar('fluig_propose', { acao: 'group_add', servidor: 'prod', grupo: 'suporte_proc', descricao: 'Suporte' });
  assert.equal(propGrp.isError, false);

  // request_move_batch: itens malformados são recusados antes de virar proposta
  for (const [itens, porque] of [
    [[], 'lista vazia'],
    [[{ numero: 1, para: 2 }], 'sem de'],
    [[{ numero: 1, de: 2, para: 3, extra: true }], 'campo desconhecido'],
    [[{ numero: 1, de: 2, para: 3, processo: 'a b' }], 'processo inválido'],
    [[{ numero: 1, de: 2, para: 3 }, { numero: 1, de: 2, para: 3 }], 'número repetido'],
  ] as const) assert.equal((await chamar('fluig_propose', { acao: 'request_move_batch', servidor: 'prod', itens })).isError, true, porque);
  const propLote = await chamar('fluig_propose', { acao: 'request_move_batch', servidor: 'prod', itens: [{ numero: 7, de: 78, para: 48, processo: 'cadastro-fornecedor' }, { numero: 8, de: 25, para: 32 }] });
  assert.equal(propLote.isError, false, JSON.stringify(propLote.dados));
  assert.deepEqual((propLote.dados['proposta'] as { pedido: unknown }).pedido, { acao: 'mover', itens: [{ numero: 7, de: 78, para: 48, processo: 'cadastro-fornecedor' }, { numero: 8, de: 25, para: 32 }] });

  const propGet = await chamar('fluig_proposals', { id: propostaCriada.id });
  assert.equal(propGet.isError, false);
  assert.equal(propGet.dados['id'], propostaCriada.id);

  // fluig_ask cria pergunta e consulta por id
  const ask = await chamar('fluig_ask', { texto: 'Qual ambiente?', opcoes: ['hml', 'prod'], servidor: 'prod' });
  assert.equal(ask.isError, false);
  const qId = String(ask.dados['id']);
  const askGet = await chamar('fluig_ask', { id: qId });
  assert.equal(askGet.dados['texto'], 'Qual ambiente?');

  // fluig_inbox lê, marca como lida e conclui tarefa da pessoa
  const tarefa = criarTarefa({ tipo: 'investigar', texto: 'Ver solicitação 42', contexto: { projeto: proj, servidor: 'hml', solicitacao: 42 } });
  const listInbox = await chamar('fluig_inbox', { acao: 'list' });
  assert.equal((listInbox.dados as unknown as Array<{ id: string }>).some((x) => x.id === tarefa.id), true);
  const readInbox = await chamar('fluig_inbox', { acao: 'read', id: tarefa.id });
  assert.equal(readInbox.dados['estado'], 'lida');
  const doneInbox = await chamar('fluig_inbox', { acao: 'done', id: tarefa.id, resultado: 'Diagnosticada' });
  assert.equal(doneInbox.dados['estado'], 'concluida');

  // resources/read devolve fluig://pendentes com as propostas e pergunta
  const pendRes = (await lidar({ jsonrpc: '2.0', id: 20, method: 'resources/read', params: { uri: 'fluig://pendentes' } }))?.result as { contents: Array<{ text: string }> };
  const pendJson = JSON.parse(pendRes.contents[0]!.text) as { propostas: unknown[]; perguntas: unknown[] };
  assert.equal(pendJson.propostas.length, 3);
  assert.equal(pendJson.perguntas.length, 1);

  // Erro de domínio vira isError: true estruturado
  const falha = await chamar('fluig_proposals', { id: 'ffffffff' });
  assert.equal(falha.isError, true);
  assert.equal(falha.dados['codigo'], 3);

  // Todas as chamadas ficaram registradas no diário como agente
  const diario = lerDiario({ limite: 50 }).entradas;
  assert.ok(diario.some((e) => e.comando === 'mcp fluig_check' && e.ator === 'agente' && e.estado === 'ok'));
  assert.ok(diario.some((e) => e.comando === 'mcp fluig_propose' && e.ator === 'agente' && e.servidor === 'prod'));
});

test('mcp CLI: stdio JSON-RPC real e "fluigctl mcp config"', (t) => {
  const { proj, cfg, estado } = prepararAmbiente(t);
  const env = { ...process.env, XDG_CONFIG_HOME: cfg, XDG_STATE_HOME: estado };

  const cfgOut = spawnSync(process.execPath, [BIN, 'mcp', 'config', proj], { cwd: proj, env, encoding: 'utf8' });
  assert.equal(cfgOut.status, 0, cfgOut.stderr);
  const cfgJson = JSON.parse(cfgOut.stdout) as { mcpServers: { fluigctl: { command: string; args: string[] } } };
  assert.equal(cfgJson.mcpServers.fluigctl.command, 'fluigctl');
  assert.deepEqual(cfgJson.mcpServers.fluigctl.args, ['mcp', proj]);

  const input = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fluig_context', arguments: {} } }),
    '{json quebrado',
  ].join('\n') + '\n';

  const run = spawnSync(process.execPath, [BIN, 'mcp', proj], { cwd: proj, env, input, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const linhas = run.stdout.trim().split('\n').map((l) => JSON.parse(l) as { id: number | null; result?: unknown; error?: { code: number } });
  assert.equal(linhas.length, 3);
  assert.ok(linhas.find((l) => l.id === 1)?.result);
  assert.ok(linhas.find((l) => l.id === 2)?.result);
  assert.equal(linhas.find((l) => l.id === null)?.error?.code, -32700);
});
