import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { lerDiario } from '../src/diario.js';
import { criarManipuladorMcp, iniciarServidorMcp, type McpDeps } from '../src/mcp/server.js';
import { criarProposta, lerProposta } from '../src/propostas.js';
import { listarTarefas } from '../src/tarefas.js';

function ambiente(t: test.TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-aprovar-')));
  const proj = join(base, 'proj'), cfg = join(base, 'cfg');
  mkdirSync(proj, { recursive: true });
  mkdirSync(join(cfg, 'fluigctl'), { recursive: true });
  execFileSync('git', ['-C', proj, 'init', '-q', '-b', 'main']);
  const srv = { host: 'hml.invalid', port: 8080, ssl: false, username: 'usr', companyId: 1, userCode: 'u', passwordEnv: 'FLUIG_APROVAR_SENHA' };
  writeFileSync(join(cfg, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: srv, prod: { ...srv, host: 'prod.invalid', prod: true } } }));
  chmodSync(join(cfg, 'fluigctl', 'servers.json'), 0o600);
  const antes = { cfg: process.env['XDG_CONFIG_HOME'], estado: process.env['XDG_STATE_HOME'], senha: process.env['FLUIG_APROVAR_SENHA'] };
  process.env['XDG_CONFIG_HOME'] = cfg;
  process.env['XDG_STATE_HOME'] = join(base, 'estado');
  process.env['FLUIG_APROVAR_SENHA'] = 'senha-do-cadastro';
  t.after(() => {
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.cfg], ['XDG_STATE_HOME', antes.estado], ['FLUIG_APROVAR_SENHA', antes.senha]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(base, { recursive: true, force: true });
  });

  const chamadas: string[] = [];
  const senhasDoPorteiro: string[] = [];
  const deps: McpDeps = {
    cwd: proj,
    aprovacao: {
      history: { directory: join(base, 'operations') },
      acoes: {
        mover: (async (o: { prompt: () => Promise<string> }, numero: number, para: number, _c: unknown, _m: unknown, simular: boolean) => {
          chamadas.push(`mover ${numero}→${para} ${simular ? 'dry' : 'real'}`);
          if (!simular) senhasDoPorteiro.push(await o.prompt());
          return { de: { sequencia: 2, estado: 478, nomeEstado: 'Tratar erro', ativo: true, thread: 0, quando: '', tarefas: [{ responsavel: 'Pool:Group:suporte', status: 0, observacao: '' }] }, assumida: true };
        }) as never,
        ler: (async () => ({ id: 744341, processId: 'p', versao: 5, status: 0, campos: {}, movimentos: [{ sequencia: 2, estado: 478, nomeEstado: 'Tratar erro', ativo: false, thread: 0, quando: '', tarefas: [] }, { sequencia: 3, estado: 481, nomeEstado: 'Gerar', ativo: true, thread: 0, quando: '', tarefas: [] }] })) as never,
      },
    },
  };
  const proporMover = (servidor = 'prod') => criarProposta({ ator: 'agente', projeto: proj, servidor, tipo: 'solicitacao', titulo: `Mover a solicitação 744341 para a etapa 481 em ${servidor}`, motivo: '481 falhou', pedido: { acao: 'mover', numero: 744341, para: 481, de: 478 }, digitais: {} });
  return { deps, chamadas, senhasDoPorteiro, proporMover };
}

function cliente(deps: McpDeps, responder: (params: { message: string; requestedSchema: { properties: Record<string, unknown> } }) => unknown, capacidades: Record<string, unknown> = { elicitation: {} }) {
  const pedidos: Array<{ method: string; message: string }> = [];
  const lidar = criarManipuladorMcp({
    ...deps,
    pedirAoCliente: async (method, params) => {
      const p = params as { message: string; requestedSchema: { properties: Record<string, unknown> } };
      pedidos.push({ method, message: p.message });
      return responder(p);
    },
  });
  const pronto = lidar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: capacidades } });
  const aprovar = async (id: string) => {
    await pronto;
    const r = await lidar({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fluig_approve', arguments: { id } } });
    const res = r?.result as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!res.isError, dados: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
  };
  return { aprovar, pedidos };
}

test('fluig_approve: em produção simula, mostra o diálogo e só executa quando a pessoa aprova', async (t) => {
  const h = ambiente(t);
  const p = h.proporMover();
  const c = cliente(h.deps, () => ({ action: 'accept', content: { decisao: 'aprovar' } }));
  const r = await c.aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.equal(r.dados['decisao'], 'aprovada');
  assert.deepEqual(h.chamadas, ['mover 744341→481 dry', 'mover 744341→481 real']);
  assert.deepEqual(h.senhasDoPorteiro, ['senha-do-cadastro'], 'o porteiro de produção recebe a senha do cadastro');
  assert.equal(c.pedidos.length, 1);
  assert.equal(c.pedidos[0]!.method, 'elicitation/create');
  assert.match(c.pedidos[0]!.message, /^\[PRODUÇÃO\] Mover a solicitação 744341/);
  assert.match(c.pedidos[0]!.message, /Motivo: 481 falhou/);
  assert.match(c.pedidos[0]!.message, /^Simulação: está na 478 "Tratar erro", iria para a 481/m);
  assert.equal(lerProposta(p.id)!.estado, 'executada');
  assert.ok(lerDiario({ limite: 20 }).entradas.some((e) => e.comando === 'Proposta · aprovar' && e.ator === 'humano'));
});

test('fluig_approve: fechar o diálogo, recusar e pedir ajuste não executam nada', async (t) => {
  const h = ambiente(t);

  const fechada = h.proporMover();
  const r1 = await cliente(h.deps, () => ({ action: 'cancel' })).aprovar(fechada.id);
  assert.equal(r1.dados['decisao'], 'nenhuma');
  assert.equal(lerProposta(fechada.id)!.estado, 'pendente');

  const declinada = h.proporMover();
  const r0 = await cliente(h.deps, () => ({ action: 'decline' })).aprovar(declinada.id);
  assert.equal(r0.dados['decisao'], 'recusada');
  assert.equal(lerProposta(declinada.id)!.estado, 'recusada');

  const recusada = h.proporMover();
  const r2 = await cliente(h.deps, () => ({ action: 'accept', content: { decisao: 'recusar', comentario: 'ainda não' } })).aprovar(recusada.id);
  assert.equal(r2.dados['decisao'], 'recusada');
  assert.equal(lerProposta(recusada.id)!.estado, 'recusada');
  assert.equal(lerProposta(recusada.id)!.resultado, 'ainda não');

  const semComentario = h.proporMover();
  const r3 = await cliente(h.deps, () => ({ action: 'accept', content: { decisao: 'ajustar' } })).aprovar(semComentario.id);
  assert.equal(r3.isError, true);
  assert.equal(lerProposta(semComentario.id)!.estado, 'pendente');

  const ajuste = h.proporMover();
  const r4 = await cliente(h.deps, () => ({ action: 'accept', content: { decisao: 'ajustar', comentario: 'mova para a 476' } })).aprovar(ajuste.id);
  assert.equal(r4.dados['decisao'], 'ajuste');
  assert.equal(lerProposta(ajuste.id)!.estado, 'ajuste');
  assert.ok(listarTarefas().some((x) => x.texto.includes('mova para a 476')));

  assert.ok(h.chamadas.every((c) => c.endsWith('dry')), `só simulações: ${h.chamadas.join(', ')}`);
});

test('fluig_approve: cliente sem elicitation recebe erro e a proposta continua pendente', async (t) => {
  const h = ambiente(t);
  const p = h.proporMover();
  const c = cliente(h.deps, () => assert.fail('não deveria abrir diálogo'), {});
  const r = await c.aprovar(p.id);
  assert.equal(r.isError, true);
  assert.match(String(r.dados['erro']), /não mostra diálogos/);
  assert.deepEqual(h.chamadas, []);
  assert.equal(lerProposta(p.id)!.estado, 'pendente');
});

test('mcp stdio: a ferramenta espera a resposta do diálogo sem travar a leitura', async (t) => {
  const h = ambiente(t);
  const p = h.proporMover('hml');
  const entrada = new PassThrough(), saida = new PassThrough();
  const servidor = iniciarServidorMcp(entrada, saida, h.deps);
  const linhas: Array<Record<string, unknown>> = [];
  let buffer = '';
  const chegou = (filtro: (m: Record<string, unknown>) => boolean) => new Promise<Record<string, unknown>>((resolve) => {
    const olhar = () => { const m = linhas.find(filtro); if (m) { saida.off('data', aoChegar); resolve(m); } };
    const aoChegar = () => olhar();
    saida.on('data', aoChegar);
    olhar();
  });
  saida.on('data', (b: Buffer) => {
    buffer += b.toString();
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) { linhas.push(JSON.parse(buffer.slice(0, i)) as Record<string, unknown>); buffer = buffer.slice(i + 1); }
  });
  const enviar = (m: unknown) => entrada.write(JSON.stringify(m) + '\n');

  enviar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: {} } } });
  const init = await chegou((m) => m['id'] === 1);
  assert.equal((init['result'] as { protocolVersion: string }).protocolVersion, '2025-06-18');

  enviar({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fluig_approve', arguments: { id: p.id } } });
  const pedido = await chegou((m) => m['method'] === 'elicitation/create');
  enviar({ jsonrpc: '2.0', id: 3, method: 'ping' });
  await chegou((m) => m['id'] === 3);
  enviar({ jsonrpc: '2.0', id: pedido['id'], result: { action: 'accept', content: { decisao: 'aprovar' } } });
  const resposta = await chegou((m) => m['id'] === 2);
  const dados = JSON.parse((resposta['result'] as { content: Array<{ text: string }> }).content[0]!.text) as { decisao: string };
  assert.equal(dados.decisao, 'aprovada');
  assert.deepEqual(h.chamadas, ['mover 744341→481 dry', 'mover 744341→481 real']);

  entrada.end();
  await servidor;
});
