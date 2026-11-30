import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { comandoProposals, proporViaArgs } from '../src/commands/propose.js';
import { ErroFluigctl } from '../src/errors.js';
import { criarManipuladorMcp, type McpDeps } from '../src/mcp/server.js';
import { lerProposta, validarOpcoesDePublicacao, type PedidoDePublicacao, type Proposta } from '../src/propostas.js';

/**
 * Propostas que criam artefatos (form, dataset, mecanismo, diagrama) ou escolhem a versão de um formulário: as flags do push direto ficam
 * guardadas na proposta, aparecem para a pessoa e o fluig_approve executa exatamente isso (simulação com dryRun, depois o real).
 */
type Chamada = { tipo: string; dry: boolean; o: Record<string, unknown> };

function ambiente(t: test.TestContext, opcoes: { formSemTabela?: boolean; formExiste?: boolean } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'prop-criacao-')));
  const proj = join(base, 'proj'), cfg = join(base, 'cfg');
  mkdirSync(proj, { recursive: true });
  mkdirSync(join(cfg, 'fluigctl'), { recursive: true });
  execFileSync('git', ['-C', proj, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base']);
  const escreve = (c: string, texto: string) => { mkdirSync(dirname(join(proj, c)), { recursive: true }); writeFileSync(join(proj, c), texto); };
  escreve('datasets/dsNovo.js', 'function createDataset() {}\n');
  escreve('forms/formX/formX.html', '<form><input name="campo1"></form>\n');
  escreve('mechanisms/mecNovo.js', 'function resolve() {}\n');
  escreve('workflow/diagrams/ProcNovo.process', '<bpmn2:BpmnProcess id="ProcNovo" name="Proc"/>\n');
  const srv = { host: 'hml.invalid', port: 8080, ssl: false, username: 'usr', companyId: 1, userCode: 'u', passwordEnv: 'FLUIG_CRIACAO_SENHA' };
  writeFileSync(join(cfg, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: srv, prod: { ...srv, host: 'prod.invalid', prod: true } } }));
  chmodSync(join(cfg, 'fluigctl', 'servers.json'), 0o600);
  const antes = { cfg: process.env['XDG_CONFIG_HOME'], estado: process.env['XDG_STATE_HOME'], senha: process.env['FLUIG_CRIACAO_SENHA'] };
  process.env['XDG_CONFIG_HOME'] = cfg;
  process.env['XDG_STATE_HOME'] = join(base, 'estado');
  process.env['FLUIG_CRIACAO_SENHA'] = 'senha-do-cadastro';
  t.after(() => {
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.cfg], ['XDG_STATE_HOME', antes.estado], ['FLUIG_CRIACAO_SENHA', antes.senha]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(base, { recursive: true, force: true });
  });

  const chamadas: Chamada[] = [];
  const anota = (tipo: string, o: Record<string, unknown>) => {
    const { server: _s, senha: _p, prompt: _pr, dryRun, ...resto } = o;
    chamadas.push({ tipo, dry: dryRun === true, o: resto });
  };
  const deps: McpDeps = {
    cwd: proj,
    aprovacao: {
      history: { directory: join(base, 'operations') },
      mudancas: {
        pastas: { ler: (async (_s: unknown, _p: unknown, id: number) => (id === 404 ? undefined : { id, nome: 'Formulários RH', pai: 0 })) as never },
        push: {
          dataset: (async (o: Record<string, unknown>) => { anota('dataset', o); return { nome: 'dsNovo', acao: o['create'] ? 'create' : 'update', bytes: 30, ...(o['dryRun'] ? {} : { conferido: true }) }; }) as never,
          mechanism: (async (o: Record<string, unknown>) => { anota('mechanism', o); return { mecanismoId: 'mecNovo', acao: o['criar'] ? 'create' : 'update', nome: String(o['nome'] ?? 'mecNovo'), descricao: String(o['descricao'] ?? ''), bytes: 22 }; }) as never,
          diagram: (async (o: Record<string, unknown>) => { anota('diagram', o); return { avisos: [], criado: !o['dryRun'] && !!o['criar'], liberado: o['dryRun'] ? null : true, publicado: !o['dryRun'] }; }) as never,
          form: (async (o: Record<string, unknown>) => {
            anota('form', o);
            if (o['create']) {
              if (o['persistenceType'] === 'form' && !o['semTabela']) throw new ErroFluigctl('--persistence-type form recusado', 2);
              const criacao = { pasta: Number(o['parentId'] ?? 777), dataset: String(o['datasetName'] ?? 'dsformX'), persistencia: (o['persistenceType'] as string) ?? 'list' };
              if (o['dryRun']) return { nome: 'formX', acao: 'create', anexos: 1, eventos: 0, avisos: [], criacao };
              if (opcoes.formSemTabela) throw new ErroFluigctl('o formulário foi criado (documentId 555), mas SEM tabela no banco: o servidor devolveu metaListId 0', 7);
              return { nome: 'formX', acao: 'create', documentId: 555, anexos: 1, eventos: 0, avisos: [], criacao, tabela: { metaListId: 86, conferido: true } };
            }
            if (!opcoes.formExiste) throw new ErroFluigctl('o formulário "formX" não existe neste servidor', 6);
            return { nome: 'formX', acao: 'update', documentId: Number(o['documentId'] ?? 902), anexos: 1, eventos: 0, avisos: [], camposNovos: [] };
          }) as never,
        },
      },
    },
  };

  const pedidos: string[] = [];
  const lidar = criarManipuladorMcp({
    ...deps,
    pedirAoCliente: async (_method, params) => { pedidos.push((params as { message: string }).message); return { action: 'accept', content: { decisao: 'aprovar' } }; },
  });
  const pronto = lidar({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: {} } } });
  let n = 10;
  const ferramenta = async (name: string, args: Record<string, unknown>) => {
    await pronto;
    const r = await lidar({ jsonrpc: '2.0', id: n++, method: 'tools/call', params: { name, arguments: args } });
    const res = r?.result as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: !!res.isError, dados: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
  };
  const propor = async (args: Record<string, unknown>): Promise<Proposta> => {
    const r = await ferramenta('fluig_propose', { acao: 'push', servidor: 'prod', ...args });
    assert.equal(r.isError, false, JSON.stringify(r.dados));
    return r.dados['proposta'] as Proposta;
  };
  const aprovar = (id: string) => ferramenta('fluig_approve', { id });
  return { proj, escreve, chamadas, pedidos, propor, aprovar, ferramenta };
}

const opcoesDe = (p: Proposta) => (p.pedido as PedidoDePublicacao).opcoes;

test('propose push form --create: as flags vão para a proposta, aparecem no título e no show, e o approve publica com create/parentId/datasetName', async (t) => {
  const h = ambiente(t);
  const p = proporViaArgs(['push', 'form', 'forms/formX/', '--server', 'prod', '--create', '--parent-id', '1297906', '--dataset-name', 'dsformX', '--description', 'Formulário X'], h.proj);
  assert.deepEqual(opcoesDe(p), { 'form:forms/formX': { criar: true, pastaPai: 1297906, nomeDataset: 'dsformX', descricao: 'Formulário X' } });
  assert.match(p.titulo, /^CRIAR formulário formX na pasta 1297906, dataset dsformX, persistência list \(padrão\), com tabela, nome "Formulário X" em prod$/);
  assert.deepEqual(lerProposta(p.id)!.pedido, p.pedido, 'guardada no disco como foi proposta');
  const saida: string[] = [];
  t.mock.method(console, 'log', (m: string) => { saida.push(m); });
  await comandoProposals(['show', p.id]);
  t.mock.restoreAll();
  assert.match(saida.join('\n'), /^ {2}como: CRIAR formulário formX na pasta 1297906, dataset dsformX, persistência list \(padrão\), com tabela, nome "Formulário X"$/m);

  const r = await h.aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  assert.equal(r.dados['decisao'], 'aprovada');
  assert.match(h.pedidos[0]!, /^\[PRODUÇÃO\] CRIAR formulário formX/);
  assert.match(h.pedidos[0]!, /^Como: CRIAR formulário formX na pasta 1297906, dataset dsformX/m);
  assert.match(h.pedidos[0]!, /seria CRIADO .*pasta "Formulários RH" \(1297906\), dataset dsformX, persistência list/);
  const forms = h.chamadas.filter((c) => c.tipo === 'form');
  assert.deepEqual(forms.map((c) => c.dry), [true, true, false], 'simula no diálogo, simula de novo e publica');
  for (const c of forms) assert.deepEqual({ create: c.o['create'], parentId: c.o['parentId'], datasetName: c.o['datasetName'], description: c.o['description'], semTabela: c.o['semTabela'], persistenceType: c.o['persistenceType'] }, { create: true, parentId: 1297906, datasetName: 'dsformX', description: 'Formulário X', semTabela: undefined, persistenceType: undefined });
  const feita = lerProposta(p.id)!;
  assert.equal(feita.estado, 'executada');
  assert.match(feita.resultado!, /criado com documentId 555: pasta "Formulários RH" \(1297906\).*metaListId 86/);
});

test('propose form --create: criação sem tabela no servidor (metaListId 0) fecha a proposta como falhou', async (t) => {
  const h = ambiente(t, { formSemTabela: true });
  const p = await h.propor({ tipoArtefato: 'form', alvos: ['forms/formX'], criar: true, pastaPai: 1297906 });
  assert.deepEqual(opcoesDe(p), { 'form:forms/formX': { criar: true, pastaPai: 1297906 } });
  const r = await h.aprovar(p.id);
  assert.equal(r.isError, false, JSON.stringify(r.dados));
  const falhou = lerProposta(p.id)!;
  assert.equal(falhou.estado, 'falhou');
  assert.match(falhou.resultado!, /metaListId 0/);
});

test('propose form --create: arquivo mudado depois de propor é recusado antes de ir ao servidor', async (t) => {
  const h2 = ambiente(t);
  const p2 = await h2.propor({ tipoArtefato: 'form', alvos: ['forms/formX'], criar: true });
  h2.escreve('forms/formX/formX.html', '<form><input name="campo2"></form>\n');
  const r2 = await h2.aprovar(p2.id);
  assert.equal(r2.isError, true);
  assert.match(String(r2.dados['erro']), /mudou depois que o agente propôs/);
  assert.equal(h2.chamadas.length, 0, 'nada foi ao servidor, nem simulação');
  assert.equal(lerProposta(p2.id)!.estado, 'pendente');
});

test('propose form: persistência form exige --sem-tabela, e as regras de criação/versão do push direto valem', (t) => {
  const h = ambiente(t);
  const propor = (...flags: string[]) => () => proporViaArgs(['push', 'form', 'forms/formX', '--server', 'prod', ...flags], h.proj);
  assert.throws(propor('--create', '--persistence-type', 'form'), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 2 && /--sem-tabela/.test(e.message));
  assert.throws(propor('--create', '--persistence-type', 'tabela'), /aceita "form" ou "list"/);
  assert.throws(propor('--create', '--sem-tabela'), /--sem-tabela só confirma --persistence-type form/);
  assert.throws(propor('--create', '--keep-version'), /na criação de um formulário não se escolhe versão/);
  assert.throws(propor('--create', '--document-id', '902'), /não combina com --create/);
  assert.throws(propor('--parent-id', '5'), /--parent-id só vale na criação: junte --create/);
  assert.throws(propor('--keep-version', '--new-version'), /ao mesmo tempo/);
  assert.throws(propor('--create', '--parent-id', '0'), /número inteiro positivo/);
  assert.throws(propor('--create', '--dataset-name', 'ds com espaço'), /--dataset-name/);
  assert.throws(() => proporViaArgs(['push', 'dataset', 'datasets/dsNovo.js', '--server', 'prod', '--name', 'x'], h.proj), /--name não vale para dataset/);
  assert.throws(() => proporViaArgs(['push', 'datasets/dsNovo.js', 'forms/formX', '--name', 'x', '--server', 'prod'], h.proj), /forms\/formX: --name não vale para form/);

  const semTabela = proporViaArgs(['push', 'form', 'forms/formX', '--server', 'prod', '--create', '--persistence-type', 'form', '--sem-tabela'], h.proj);
  assert.deepEqual(opcoesDe(semTabela), { 'form:forms/formX': { criar: true, persistencia: 'form', semTabela: true } });
  assert.match(semTabela.titulo, /persistência form \(SEM tabela no banco, --sem-tabela\)/);

  // As mesmas regras na execução: opções adulteradas no arquivo da proposta não passam.
  assert.throws(() => validarOpcoesDePublicacao('form:forms/formX', { criar: true, persistencia: 'form' }), /--sem-tabela/);
  assert.throws(() => validarOpcoesDePublicacao('widget:wcm/widget/w', { criar: true }), /não aceita opções/);
});

test('fluig_propose: persistencia "form" sem semTabela é recusada pelo MCP também', async (t) => {
  const h = ambiente(t);
  const r = await h.ferramenta('fluig_propose', { acao: 'push', servidor: 'prod', tipoArtefato: 'form', alvos: ['forms/formX'], criar: true, persistencia: 'form' });
  assert.equal(r.isError, true);
  assert.match(String(r.dados['erro']), /--sem-tabela/);
});

test('propose form existente: --document-id com --keep-version/--new-version vai até o push; sem elas a simulação decide', async (t) => {
  const h = ambiente(t, { formExiste: true });
  const manter = proporViaArgs(['push', 'form', 'forms/formX', '--server', 'prod', '--document-id', '902', '--keep-version'], h.proj);
  assert.deepEqual(opcoesDe(manter), { 'form:forms/formX': { documentId: 902, versao: 'manter' } });
  assert.match(manter.titulo, /^atualizar formulário formX \(documentId 902\), mantendo a versão ativa \(--keep-version\) em prod$/);
  assert.equal((await h.aprovar(manter.id)).dados['decisao'], 'aprovada');
  assert.match(h.pedidos[0]!, /seria atualizado, mantendo a versão ativa \(pedido com --keep-version\) · documentId 902/);
  assert.deepEqual(h.chamadas.map((c) => [c.dry, c.o['documentId'], c.o['versionOption']]), [[true, 902, '0'], [true, 902, '0'], [false, 902, '0']]);

  h.chamadas.length = 0;
  const nova = await h.propor({ tipoArtefato: 'form', alvos: ['forms/formX'], versao: 'nova' });
  assert.deepEqual(opcoesDe(nova), { 'form:forms/formX': { versao: 'nova' } });
  await h.aprovar(nova.id);
  assert.deepEqual(h.chamadas.at(-1)!.o['versionOption'], '2');
  assert.equal(h.chamadas.at(-1)!.dry, false);

  h.chamadas.length = 0;
  const auto = proporViaArgs(['push', 'form', 'forms/formX', '--server', 'prod'], h.proj);
  assert.equal(opcoesDe(auto), undefined, 'sem flags a proposta fica como antes');
  await h.aprovar(auto.id);
  assert.deepEqual(h.chamadas.map((c) => [c.dry, c.o['versionOption']]), [[true, undefined], [true, undefined], [false, '0']], 'sem campo novo, mantém a versão');
});

test('propose form sem --create para formulário que não existe: a simulação diz como propor de novo', async (t) => {
  const h = ambiente(t);
  const p = proporViaArgs(['push', 'form', 'forms/formX', '--server', 'prod'], h.proj);
  await h.aprovar(p.id);
  assert.match(h.pedidos[0]!, /proponha de novo com --create/);
});

test('propose dataset --create --description, mechanism --create --name e diagram --create chegam ao push', async (t) => {
  const h = ambiente(t);
  const ds = proporViaArgs(['push', 'dataset', 'datasets/dsNovo.js', '--server', 'prod', '--create', '--description', 'Dataset novo'], h.proj);
  assert.deepEqual(opcoesDe(ds), { 'dataset:datasets/dsNovo.js': { criar: true, descricao: 'Dataset novo' } });
  assert.match(ds.titulo, /^CRIAR dataset dsNovo, descrição "Dataset novo" em prod$/);
  await h.aprovar(ds.id);
  assert.deepEqual(h.chamadas.map((c) => [c.tipo, c.dry, c.o['create'], c.o['description']]), [['dataset', true, true, 'Dataset novo'], ['dataset', false, true, 'Dataset novo']]);
  assert.equal(lerProposta(ds.id)!.estado, 'executada');

  h.chamadas.length = 0;
  const mec = await h.propor({ tipoArtefato: 'mechanism', alvos: ['mechanisms/mecNovo.js'], criar: true, nome: 'Mecanismo novo', descricao: 'Escolhe o gestor' });
  assert.deepEqual(opcoesDe(mec), { 'mechanism:mechanisms/mecNovo.js': { criar: true, nome: 'Mecanismo novo', descricao: 'Escolhe o gestor' } });
  await h.aprovar(mec.id);
  assert.deepEqual(h.chamadas.at(-1), { tipo: 'mechanism', dry: false, o: { arquivo: join(h.proj, 'mechanisms/mecNovo.js'), criar: true, nome: 'Mecanismo novo', descricao: 'Escolhe o gestor' } });

  h.chamadas.length = 0;
  const diag = proporViaArgs(['push', 'diagram', 'workflow/diagrams/ProcNovo.process', '--server', 'prod', '--create'], h.proj);
  assert.deepEqual(opcoesDe(diag), { 'diagram:workflow/diagrams/ProcNovo.process': { criar: true } });
  await h.aprovar(diag.id);
  assert.match(h.pedidos.at(-1)!, /Como: CRIAR processo novo a partir de ProcNovo\.process/);
  assert.match(h.pedidos.at(-1)!, /seria CRIADO como processo novo/);
  assert.deepEqual(h.chamadas.map((c) => [c.tipo, c.dry, c.o['criar']]), [['diagram', true, true], ['diagram', false, true]]);
  assert.match(lerProposta(diag.id)!.resultado!, /processo criado/);
});

test('proposta de vários artefatos: cada flag vale para o caminho antes dela, e o approve executa na ordem dataset, form, diagram', async (t) => {
  const h = ambiente(t);
  assert.throws(() => proporViaArgs(['push', '--create', 'datasets/dsNovo.js', 'forms/formX', '--server', 'prod'], h.proj), /antes de qualquer caminho/);
  const p = proporViaArgs(['push', 'workflow/diagrams/ProcNovo.process', '--create', 'forms/formX', '--create', '--parent-id', '1297906', 'datasets/dsNovo.js', '--create', '--description', 'D', '--server', 'prod'], h.proj);
  assert.deepEqual(opcoesDe(p), {
    'diagram:workflow/diagrams/ProcNovo.process': { criar: true },
    'form:forms/formX': { criar: true, pastaPai: 1297906 },
    'dataset:datasets/dsNovo.js': { criar: true, descricao: 'D' },
  });
  await h.aprovar(p.id);
  assert.equal(lerProposta(p.id)!.estado, 'executada', lerProposta(p.id)!.resultado);
  assert.deepEqual(h.chamadas.filter((c) => !c.dry).map((c) => c.tipo), ['dataset', 'form', 'diagram']);
  assert.equal(h.pedidos[0]!.split('\n').filter((l) => l.startsWith('Como: ')).length, 3);

  // Pelo MCP: opcoesPorAlvo, com a chave igual ao caminho em alvos.
  const mcp = await h.propor({ alvos: ['datasets/dsNovo.js', 'forms/formX'], opcoesPorAlvo: { 'forms/formX': { criar: true, nomeDataset: 'dsX' } } });
  assert.deepEqual(opcoesDe(mcp), { 'form:forms/formX': { criar: true, nomeDataset: 'dsX' } });
  const ruim = await h.ferramenta('fluig_propose', { acao: 'push', servidor: 'prod', alvos: ['datasets/dsNovo.js', 'forms/formX'], criar: true });
  assert.equal(ruim.isError, true);
  assert.match(String(ruim.dados['erro']), /opcoesPorAlvo/);
});
