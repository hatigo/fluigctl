import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { propor } from '../src/commands/propose.js';
import { comandoCopiarRegistros, descreverPlano, digitalDaCopia, executarCopia, lerParaCopia, planejarCopia } from '../src/commands/form-records-copy.js';
import { atualizarRegistro, criarRegistro, juntarEntrada, verRegistro, type OpcoesRegistros } from '../src/commands/form-records.js';
import type { Server } from '../src/config.js';
import { descreverComando } from '../src/diario.js';
import { ErroFluigctl } from '../src/errors.js';
import { criarManipuladorMcp, type McpDeps } from '../src/mcp/server.js';
import { lerProposta } from '../src/propostas.js';
import { fluigEmMemoria, type FluigEmMemoria } from './helpers/registros-em-memoria.js';

/**
 * Linhas pai-filho na criação, a cópia de registros entre servidores e a proposta dela (instantâneo + digital, simulação e execução
 * no diálogo do fluig_approve), contra Fluigs de mentira na memória.
 */

const CAMPOS = ['codigo', 'nome', 'grupo', 'status', 'opcaoOrdem', 'opcaoCodigo', 'opcaoRotulo'];
const ORIGEM = 999503, DESTINO = 2217848;
const SRV: Server = { host: 'hml.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'FLUIG_COPIA_SENHA' };

const opcoes = (f: FluigEmMemoria, server: Partial<Server> = {}, prompt = async () => 'segredo'): OpcoesRegistros => ({ server: { ...SRV, ...server }, senha: 'segredo', prompt, porta: f.porta });

function semearOrigem(f: FluigEmMemoria): void {
  f.semear(ORIGEM, { codigo: '00001', nome: 'FRETE', grupo: 'LOGISTICA', status: 'S', anonymization_date: '' }, { opcoes: [{ opcaoOrdem: '1', opcaoCodigo: 'INCLUSO', opcaoRotulo: 'CIF' }, { opcaoOrdem: '2', opcaoCodigo: 'NAO_INCLUSO', opcaoRotulo: 'FOB' }] });
  f.semear(ORIGEM, { codigo: '00002', nome: 'REIDI', grupo: 'FISCAL', status: 'S' }, { opcoes: [{ opcaoOrdem: '1', opcaoCodigo: 'SIM', opcaoRotulo: 'Sim' }, { opcaoOrdem: '2', opcaoCodigo: 'NAO', opcaoRotulo: 'Não' }, { opcaoOrdem: '3', opcaoCodigo: 'NA', opcaoRotulo: 'Não se aplica' }] });
  f.semear(ORIGEM, { codigo: '00003', nome: 'MARCA', grupo: 'TECNICO', status: 'N' }, { opcoes: [{ opcaoOrdem: '1', opcaoCodigo: 'X', opcaoRotulo: 'x' }] });
}

test('create: as linhas pai-filho vão no POST com tableid___N e campo___N, e o registro só vale relido igual', async () => {
  const f = fluigEmMemoria(CAMPOS);
  const o = opcoes(f);
  const tabelas = [{ tableId: 'opcoes', linhas: [{ opcaoOrdem: '1', opcaoCodigo: 'A' }, { opcaoOrdem: '2', opcaoCodigo: 'B' }] }];
  const seco = await criarRegistro(o, DESTINO, { codigo: '9' }, true, tabelas);
  assert.deepEqual(seco.linhas, { opcoes: 2 });
  assert.deepEqual(f.escritas, [], 'dry-run não escreve');
  const r = await criarRegistro(o, DESTINO, { codigo: '9' }, false, tabelas);
  assert.deepEqual(f.escritas, ['POST 2217848'], 'um POST só, com as linhas no corpo');
  const lido = await verRegistro(o, DESTINO, r.cardId!);
  assert.deepEqual(lido.tabelas!.map((t) => [t.tableId, t.linhas.map((l) => [l.rowId, l.campos['opcaoCodigo']])]), [['opcoes', [[1, 'A'], [2, 'B']]]]);
  // Campo errado numa linha e ___N solto são recusados antes de escrever.
  await assert.rejects(criarRegistro(o, DESTINO, { codigo: '1' }, false, [{ tableId: 'opcoes', linhas: [{ opcaocodigo: 'x' }] }]), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 6 && /opcaocodigo \(seria opcaoCodigo\?\)/.test(e.message));
  await assert.rejects(criarRegistro(o, DESTINO, { 'opcaoCodigo___1': 'x' }, false), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 2 && /--fields-file como lista/.test(e.message));
  assert.equal(f.escritas.length, 1);
});

test('create: se o POST ignorar as linhas, elas vão num PUT e são conferidas', async () => {
  const f = fluigEmMemoria(CAMPOS, { postIgnoraLinhas: true });
  const o = opcoes(f);
  const r = await criarRegistro(o, DESTINO, { codigo: '9' }, false, [{ tableId: 'opcoes', linhas: [{ opcaoOrdem: '1' }, { opcaoOrdem: '2' }, { opcaoOrdem: '3' }] }]);
  assert.deepEqual(f.escritas, ['POST 2217848', `PUT 2217848/${r.cardId}`]);
  assert.equal((await verRegistro(o, DESTINO, r.cardId!)).tabelas![0]!.linhas.length, 3);
});

test('update: a tabela dada substitui as linhas dela; as outras voltam como estavam', async () => {
  const f = fluigEmMemoria([...CAMPOS, 'obs']);
  const o = { ...opcoes(f), pastaDeCopias: mkdtempSync(join(tmpdir(), 'copia-update-')) };
  const id = f.semear(DESTINO, { codigo: '1' }, { opcoes: [{ opcaoOrdem: '1' }, { opcaoOrdem: '2' }], notas: [{ obs: 'fica' }] });
  const r = await atualizarRegistro(o, DESTINO, id, {}, false, [{ tableId: 'opcoes', linhas: [{ opcaoOrdem: '9' }] }]);
  assert.deepEqual(r.tabelasTrocadas, [{ tableId: 'opcoes', antes: 2, depois: 1 }]);
  const depois = await verRegistro(o, DESTINO, id);
  assert.deepEqual(depois.tabelas!.map((t) => [t.tableId, t.linhas.map((l) => l.campos['opcaoOrdem'] ?? l.campos['obs'])]), [['notas', ['fica']], ['opcoes', ['9']]]);
  const igual = await atualizarRegistro(o, DESTINO, id, {}, false, [{ tableId: 'opcoes', linhas: [{ opcaoOrdem: '9' }] }]);
  assert.deepEqual(igual.tabelasTrocadas, [], 'linhas iguais não vão de novo');
  assert.equal(f.escritas.length, 1);
  rmSync(o.pastaDeCopias, { recursive: true, force: true });
});

test('--fields-file: lista é tabela, e a saída do show --json serve como entrada (sem campos de sistema)', () => {
  assert.deepEqual(juntarEntrada({ codigo: 1, opcoes: [{ opcaoOrdem: 1 }] }, [['nome', 'X']]), { campos: { codigo: '1', nome: 'X' }, tabelas: [{ tableId: 'opcoes', linhas: [{ opcaoOrdem: '1' }] }] });
  const doShow = { documentId: 1, cardId: 2, versao: 1000, ativo: true, campos: { codigo: '1', anonymization_date: '' }, tabelas: [{ tableId: 'opcoes', linhas: [{ rowId: 1, campos: { opcaoOrdem: '1', cardid: '9', tableid: 'opcoes', masterid: '6', 'metadata#id': 'x' } }] }] };
  assert.deepEqual(juntarEntrada(doShow, []), { campos: { codigo: '1' }, tabelas: [{ tableId: 'opcoes', linhas: [{ opcaoOrdem: '1' }] }] });
});

test('copy: lê a origem sem campos de sistema, confere o destino e o dry-run lista registros e linhas sem escrever', async (t) => {
  const origem = fluigEmMemoria(CAMPOS), destino = fluigEmMemoria(CAMPOS, { inicio: 9000 });
  semearOrigem(origem);
  const registros = await lerParaCopia(opcoes(origem), ORIGEM);
  assert.equal(registros.length, 3);
  assert.deepEqual(registros[0]!.campos, { codigo: '00001', nome: 'FRETE', grupo: 'LOGISTICA', status: 'S' }, 'sem companyid, anonymization_*');
  assert.deepEqual(registros[0]!.tabelas, [{ tableId: 'opcoes', linhas: [{ opcaoOrdem: '1', opcaoCodigo: 'INCLUSO', opcaoRotulo: 'CIF' }, { opcaoOrdem: '2', opcaoCodigo: 'NAO_INCLUSO', opcaoRotulo: 'FOB' }] }]);
  assert.equal((await lerParaCopia(opcoes(origem), ORIGEM, ['status=N'])).length, 1, '--where filtra na origem');

  // Pela linha de comando, com o cadastro de servidores de verdade (num XDG_CONFIG_HOME descartável).
  const cfg = mkdtempSync(join(tmpdir(), 'copia-cfg-'));
  mkdirSync(join(cfg, 'fluigctl'), { recursive: true });
  writeFileSync(join(cfg, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: SRV, prod: { ...SRV, host: 'prod.invalid', prod: true } } }), { mode: 0o600 });
  const antes = { cfg: process.env['XDG_CONFIG_HOME'], senha: process.env['FLUIG_COPIA_SENHA'] };
  process.env['XDG_CONFIG_HOME'] = cfg; process.env['FLUIG_COPIA_SENHA'] = 'segredo';
  t.after(() => { for (const [k, v] of [['XDG_CONFIG_HOME', antes.cfg], ['FLUIG_COPIA_SENHA', antes.senha]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } rmSync(cfg, { recursive: true, force: true }); });
  const saida: string[] = [];
  t.mock.method(console, 'log', (m: string) => { saida.push(m); });
  const porServidor = (s: Server) => (s.host === 'prod.invalid' ? destino : origem);
  await comandoCopiarRegistros(['--from', 'hml', '--from-form', String(ORIGEM), '--to', 'prod', '--to-form', String(DESTINO), '--key', 'codigo', '--dry-run'], (server, senha) => ({ server, senha, prompt: async () => assert.fail('dry-run não pergunta senha'), porta: porServidor(server).porta }));
  assert.match(saida[0]!, /^\[dry-run\] 3 registro\(s\) a criar no formulário 2217848 em prod, de hml \(formulário 999503\), com 6 linha\(s\) pai-filho:/);
  assert.match(saida[0]!, /card 5000 \(codigo=00001, nome=FRETE, grupo=LOGISTICA\) — opcoes: 2 linha\(s\)/);
  assert.match(saida[0]!, /codigo=00002.*opcoes: 3 linha\(s\)/);
  assert.match(saida[0]!, /Nada foi enviado\.$/);
  assert.deepEqual(destino.escritas, []);

  // Campo que o destino não tem: recusado antes de escrever.
  const outro = fluigEmMemoria(['codigo', 'nome']);
  await assert.rejects(planejarCopia(opcoes(outro), DESTINO, registros), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 6 && /não tem o\(s\) campo\(s\) grupo, opcaoCodigo, opcaoOrdem, opcaoRotulo, status/.test(e.message));
});

test('copy --key: o que já existe no destino é pulado e listado; repetir não duplica', async () => {
  const origem = fluigEmMemoria(CAMPOS), destino = fluigEmMemoria(CAMPOS, { inicio: 9000 });
  semearOrigem(origem);
  destino.semear(DESTINO, { codigo: '00002', nome: 'já estava' });
  const registros = await lerParaCopia(opcoes(origem), ORIGEM);
  const o = opcoes(destino);
  const plano = await planejarCopia(o, DESTINO, registros, 'codigo');
  assert.deepEqual(plano.criar.map((r) => r.campos['codigo']), ['00001', '00003']);
  assert.deepEqual(plano.pular, [{ origem: registros[1]!.origem, valor: '00002', cardId: 9000 }]);
  assert.match(descreverPlano(plano, 'prod'), /1 pulado\(s\): codigo já existe no destino:\n {2}codigo=00002 \(origem \d+, destino card 9000\)/);

  const r = await executarCopia(o, plano);
  assert.deepEqual(r.criados.map((c) => c.linhas), [{ opcoes: 2 }, { opcoes: 1 }]);
  assert.deepEqual(destino.escritas, ['POST 2217848', 'POST 2217848']);
  const criado = await verRegistro(o, DESTINO, r.criados[0]!.cardId);
  assert.equal(criado.campos['nome'], 'FRETE');
  assert.deepEqual(criado.tabelas![0]!.linhas.map((l) => l.campos['opcaoRotulo']), ['CIF', 'FOB']);

  const deNovo = await planejarCopia(o, DESTINO, registros, 'codigo');
  assert.deepEqual([deNovo.criar.length, deNovo.pular.length], [0, 3], 'tudo já existe');
  await executarCopia(o, deNovo);
  assert.equal(destino.escritas.length, 2, 'nada foi escrito de novo');

  await assert.rejects(planejarCopia(o, DESTINO, [...registros, { ...registros[0]!, origem: 1 }], 'codigo'), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 6 && /aparece em mais de um registro/.test(e.message));
  await assert.rejects(planejarCopia(o, DESTINO, registros, 'naoexiste'), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 6);
});

test('copy em produção: senha errada no porteiro não escreve nada', async () => {
  const origem = fluigEmMemoria(CAMPOS), destino = fluigEmMemoria(CAMPOS);
  semearOrigem(origem);
  const o = opcoes(destino, { prod: true }, async () => 'errada');
  const plano = await planejarCopia(o, DESTINO, await lerParaCopia(opcoes(origem), ORIGEM));
  await assert.rejects(executarCopia(o, plano), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 5);
  assert.deepEqual(destino.escritas, []);
});

// ── Proposta e aprovação ─────────────────────────────────────────────────────

function ambiente(t: test.TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'copia-prop-')));
  const proj = join(base, 'proj'), cfg = join(base, 'cfg');
  mkdirSync(proj, { recursive: true });
  mkdirSync(join(cfg, 'fluigctl'), { recursive: true });
  execFileSync('git', ['-C', proj, 'init', '-q', '-b', 'main']);
  writeFileSync(join(cfg, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: SRV, prod: { ...SRV, host: 'prod.invalid', prod: true } } }));
  chmodSync(join(cfg, 'fluigctl', 'servers.json'), 0o600);
  const antes = { cfg: process.env['XDG_CONFIG_HOME'], estado: process.env['XDG_STATE_HOME'], senha: process.env['FLUIG_COPIA_SENHA'] };
  process.env['XDG_CONFIG_HOME'] = cfg;
  process.env['XDG_STATE_HOME'] = join(base, 'estado');
  process.env['FLUIG_COPIA_SENHA'] = 'senha-do-cadastro';
  t.after(() => {
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.cfg], ['XDG_STATE_HOME', antes.estado], ['FLUIG_COPIA_SENHA', antes.senha]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(base, { recursive: true, force: true });
  });
  const origem = fluigEmMemoria(CAMPOS), destino = fluigEmMemoria(CAMPOS, { inicio: 9000 });
  semearOrigem(origem);
  const opcoesDe = (server: Server, senha: string): OpcoesRegistros => ({ server, senha, prompt: async () => assert.fail('o porteiro recebe a senha do cadastro'), porta: (server.host === 'prod.invalid' ? destino : origem).porta });
  const deps: McpDeps = { cwd: proj, propor: { opcoesDe }, aprovacao: { history: { directory: join(base, 'operations') }, propostas: { opcoesDeRegistros: opcoesDe } } };
  const pedidos: string[] = [];
  const cliente = (acao: 'accept' | 'decline' | 'cancel') => {
    const lidar = criarManipuladorMcp({ ...deps, pedirAoCliente: async (_m, params) => { pedidos.push((params as { message: string }).message); return { action: acao }; } });
    const pronto = lidar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: {} } } });
    return async (name: string, args: Record<string, unknown>) => {
      await pronto;
      const r = await lidar({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });
      const res = r?.result as { isError?: boolean; content: Array<{ text: string }> };
      return { isError: !!res.isError, dados: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
    };
  };
  return { proj, base, origem, destino, opcoesDe, deps, cliente, pedidos };
}

test('propose form records copy: o instantâneo da origem e a digital dele ficam na proposta, sem escrever', async (t) => {
  const h = ambiente(t);
  const p = await propor(['form', 'records', 'copy', '--from', 'hml', '--from-form', String(ORIGEM), '--to', 'prod', '--to-form', String(DESTINO), '--key', 'codigo', '--motivo', 'catálogo novo'], h.proj, { opcoesDe: h.opcoesDe });
  assert.equal(p.tipo, 'registros');
  assert.equal(p.servidor, 'prod');
  assert.equal(p.motivo, 'catálogo novo');
  const pedido = p.pedido as { registros: Array<{ campos: Record<string, string>; tabelas: unknown[] }>; chave: string; formDestino: number; origem: string };
  assert.deepEqual([pedido.registros.length, pedido.chave, pedido.formDestino, pedido.origem], [3, 'codigo', DESTINO, 'hml']);
  assert.equal(p.digitais['registros'], digitalDaCopia(pedido.registros as never));
  assert.match(p.titulo, /^Copiar 3 registro\(s\) do formulário 999503 \(hml\) para o formulário 2217848 em prod$/);
  assert.deepEqual(h.destino.escritas, [], 'propor não escreve');
  assert.deepEqual(h.origem.escritas, []);
  // --server vale como --to; os dois diferentes, não.
  await assert.rejects(propor(['form', 'records', 'copy', '--from', 'hml', '--from-form', '1', '--to', 'prod', '--server', 'hml', '--to-form', '2'], h.proj, { opcoesDe: h.opcoesDe }), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 2);
  await assert.rejects(propor(['form', 'records', 'copy', '--from', 'hml', '--from-form', String(ORIGEM), '--to', 'prod', '--to-form', String(DESTINO), '--where', 'codigo=nada'], h.proj, { opcoesDe: h.opcoesDe }), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 3);
});

test('fluig_propose + fluig_approve: simula (registros, linhas, pulados), cria ao aprovar e confere; mexer no instantâneo é recusado', async (t) => {
  const h = ambiente(t);
  h.destino.semear(DESTINO, { codigo: '00003', nome: 'MARCA' });
  const propoe = h.cliente('accept');
  const r = await propoe('fluig_propose', { acao: 'form_records_copy', servidor: 'prod', origem: 'hml', formOrigem: String(ORIGEM), formDestino: String(DESTINO), chave: 'codigo', motivo: 'catálogo' });
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  const id = (r.dados['proposta'] as { id: string }).id;
  // A origem muda depois de propor: o que vai é o instantâneo.
  h.origem.semear(ORIGEM, { codigo: '00099', nome: 'NOVO DEPOIS' });

  const aprovado = await h.cliente('accept')('fluig_approve', { id });
  assert.equal(aprovado.isError, false, JSON.stringify(aprovado.dados));
  assert.equal(aprovado.dados['decisao'], 'aprovada');
  const msg = h.pedidos.at(-1)!;
  assert.match(msg, /^\[PRODUÇÃO\] Copiar 3 registro\(s\)/);
  assert.match(msg, /^Como: copiar 3 registro\(s\) com 6 linha\(s\) pai-filho do formulário 999503 de hml/m);
  assert.match(msg, /2 registro\(s\) a criar no formulário 2217848 em prod/);
  assert.match(msg, /codigo=00001.*opcoes: 2 linha\(s\)/);
  assert.match(msg, /1 pulado\(s\): codigo já existe no destino:\n {2}codigo=00003/);
  assert.deepEqual(h.destino.escritas, ['POST 2217848', 'POST 2217848']);
  const proposta = lerProposta(id)!;
  assert.equal(proposta.estado, 'executada');
  assert.match(proposta.resultado!, /2 registro\(s\) criado\(s\) no formulário 2217848, conferidos relendo cada um no fim \(linhas por registro\): 9001 \(opcoes: 2\), 9002 \(opcoes: 3\); 1 pulado\(s\)/);
  const codigos = [...h.destino.forms.get(DESTINO)!.values()].map((c) => c.values['codigo']).sort();
  assert.deepEqual(codigos, ['00001', '00002', '00003'], 'sem o 00099, que não estava no instantâneo');

  // Uma proposta cujo arquivo foi mexido depois não abre diálogo nem escreve.
  const outra = await propoe('fluig_propose', { acao: 'form_records_copy', servidor: 'prod', origem: 'hml', formOrigem: ORIGEM, formDestino: DESTINO });
  const idOutra = (outra.dados['proposta'] as { id: string }).id;
  const arquivo = join(process.env['XDG_STATE_HOME']!, 'fluigctl', 'propostas', `${idOutra}.json`);
  const dados = JSON.parse(readFileSync(arquivo, 'utf8')) as { pedido: { registros: Array<{ campos: Record<string, string> }> } };
  dados.pedido.registros[0]!.campos['nome'] = 'ADULTERADO';
  writeFileSync(arquivo, JSON.stringify(dados), { mode: 0o600 });
  const antes = h.pedidos.length;
  const recusada = await h.cliente('accept')('fluig_approve', { id: idOutra });
  assert.equal(recusada.isError, true);
  assert.match(String(recusada.dados['erro']), /não batem com a impressão digital/);
  assert.equal(h.pedidos.length, antes, 'sem diálogo');
  assert.equal(lerProposta(idOutra)!.estado, 'pendente');
  assert.equal(h.destino.escritas.length, 2);
});

test('fluig_approve: Decline e Cancel de uma cópia não escrevem nada', async (t) => {
  const h = ambiente(t);
  const propoe = h.cliente('accept');
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) ids.push(((await propoe('fluig_propose', { acao: 'form_records_copy', servidor: 'prod', origem: 'hml', formOrigem: ORIGEM, formDestino: DESTINO, chave: 'codigo' })).dados['proposta'] as { id: string }).id);
  const recusa = await h.cliente('decline')('fluig_approve', { id: ids[0] });
  assert.equal(recusa.dados['decisao'], 'recusada');
  const fecha = await h.cliente('cancel')('fluig_approve', { id: ids[1] });
  assert.equal(fecha.dados['decisao'], 'nenhuma');
  assert.deepEqual([lerProposta(ids[0]!)!.estado, lerProposta(ids[1]!)!.estado], ['recusada', 'pendente']);
  assert.equal(h.pedidos.length, 2, 'as duas simularam e mostraram o diálogo');
  assert.deepEqual(h.destino.escritas, [], 'nada foi escrito');
});

test('porteiro: agente copiando direto para produção sai com 5 e o comando da proposta; create em produção aponta a cópia', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'copia-porteiro-'));
  const cfg = join(base, 'cfg');
  mkdirSync(join(cfg, 'fluigctl'), { recursive: true });
  writeFileSync(join(cfg, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: SRV, prod: { ...SRV, host: 'prod.invalid', prod: true } } }), { mode: 0o600 });
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const rodar = (args: string[]) => spawnSync(process.execPath, [new URL('../../bin/fluigctl.js', import.meta.url).pathname, ...args], { cwd: base, env: { ...process.env, XDG_STATE_HOME: join(base, 'estado'), XDG_CONFIG_HOME: cfg, FLUIGCTL_ATOR: 'agente' }, input: '', encoding: 'utf8' });
  const copia = rodar(['form', 'records', 'copy', '--from', 'hml', '--from-form', '999503', '--to', 'prod', '--to-form', '2217848', '--key', 'codigo', '--where', 'status=S']);
  assert.equal(copia.status, 5, copia.stderr);
  assert.match(copia.stderr, /fluigctl propose form records copy --from hml --from-form 999503 --to prod --to-form 2217848 --key codigo --where status=S/);
  assert.match(copia.stderr, /fluig_approve/);
  const json = rodar(['form', 'records', 'copy', '--from', 'hml', '--from-form', '999503', '--to', 'prod', '--to-form', '2217848', '--json']);
  assert.equal(json.status, 5);
  assert.equal((JSON.parse(json.stderr) as { proposta: string }).proposta, 'fluigctl propose form records copy --from hml --from-form 999503 --to prod --to-form 2217848 --json');
  const criar = rodar(['form', 'records', 'create', '2217848', '--server', 'prod', '--field', 'codigo=1']);
  assert.equal(criar.status, 5);
  assert.match(criar.stderr, /proponha a cópia: fluigctl propose form records copy --from <servidor de origem> --from-form <id\|nome> --to prod/);
  // Para homolog, o porteiro não barra (falha depois, por não haver servidor de verdade).
  assert.notEqual(rodar(['form', 'records', 'copy', '--from', 'prod', '--from-form', '1', '--to', 'hml', '--to-form', '2']).status, 5);
  // O diário registra a cópia como escrita no destino.
  const d = descreverComando(['form', 'records', 'copy', '--from', 'hml', '--from-form', '1', '--to', 'prod', '--to-form', '2']);
  assert.deepEqual([d.comando, d.efeito, d.servidor], ['form records copy', 'servidor', 'prod']);
});
