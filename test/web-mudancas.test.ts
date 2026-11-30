import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { ErroFluigctl } from '../src/errors.js';
import { startWebApp } from '../src/web/server.js';

const SENHA = 'senha-do-ambiente';
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { stdio: 'pipe' });

async function fixture(t: test.TestContext, falhaEm?: string, formulario: Partial<{ acao: string; camposNovos: string[] | undefined }> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'web-mud-')), root = join(home, 'project'), config = join(home, 'config');
  const escreve = (c: string, texto: string) => { mkdirSync(dirname(join(root, c)), { recursive: true }); writeFileSync(join(root, c), texto); };
  mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  escreve('datasets/dsA.js', 'function createDataset() {}\n'); escreve('forms/formX/formX.html', '<input name="a">\n'); escreve('workflow/scripts/p.servicetask1.js', 'function servicetask1() {}\n'); escreve('wcm/widget/meuWidget/src/main/resources/application.info', 'application.code=meuWidget\n'); escreve('wcm/layout/meuLayout/src/main/resources/application.info', 'application.code=meuLayout\n');
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'base');
  escreve('datasets/dsA.js', 'function createDataset() { return 1; }\n'); escreve('forms/formX/formX.html', '<input name="a"><input name="b">\n'); escreve('workflow/scripts/p.servicetask1.js', 'function servicetask1() { return 1; }\n'); escreve('wcm/widget/meuWidget/src/main/resources/application.info', 'application.code=meuWidget\napplication.title=novo\n'); escreve('wcm/layout/meuLayout/src/main/resources/application.info', 'application.code=meuLayout\napplication.title=novo\n');
  const chamadas: string[] = [];
  const registra = (tipo: string) => async (o: { dryRun?: boolean; senha?: string | undefined; arquivo?: string; processId?: string }) => {
    chamadas.push(`${tipo} ${o.dryRun ? 'dry' : 'real'} ${o.senha === SENHA ? 'senhaDoAmbiente' : o.senha ?? '-'}`);
    if (falhaEm === tipo && !o.dryRun) throw new ErroFluigctl(`${tipo}: o servidor recusou`, 7);
    return { nome: 'dsA', acao: 'update' as const, bytes: 30, jaIgual: false, alterados: ['p.servicetask1'], iguais: [], semScriptLocal: [], semEventoNoServidor: [], publicado: !o.dryRun, liberado: true, criado: false, conferido: tipo === 'dataset' && !o.dryRun };
  };
  // As pastas do servidor: raiz (0) com "Formulários Fluig" (2) e "Outra" (5); "Outra" tem "Sub" (9).
  const arvore = [{ id: 2, nome: 'Formulários Fluig', pai: 0 }, { id: 5, nome: 'Outra', pai: 0 }, { id: 9, nome: 'Sub', pai: 5 }];
  const pastas = { listar: async (_s: unknown, _p: unknown, pai: number) => arvore.filter((p) => p.pai === pai), ler: async (_s: unknown, _p: unknown, id: number) => arvore.find((p) => p.id === id) };
  const form = async (o: { dryRun?: boolean; versionOption?: string; create?: boolean; parentId?: number; datasetName?: string; persistenceType?: string; semTabela?: boolean }) => {
    chamadas.push(`form ${o.dryRun ? 'dry' : 'real'}${o.create ? `+create@${o.parentId}${o.datasetName ? `/${o.datasetName}` : ''}${o.persistenceType ? `/${o.persistenceType}` : ''}${o.semTabela ? '/sem-tabela' : ''}` : ''}${!o.dryRun && !o.create ? `:${o.versionOption}` : ''}`);
    // Formulário que não existe no servidor: sem --create o push recusa; com --create devolve onde seria criado.
    if (formulario.acao === 'create' && !o.create) throw new ErroFluigctl('o formulário "formX" não existe neste servidor. Para criá-lo: --create', 6);
    if (formulario.acao === 'create') return { nome: 'formX', acao: 'create', anexos: 1, eventos: 0, avisos: ['sem flag, vale: dataset dsformX'], criacao: { pasta: o.parentId, dataset: o.datasetName ?? 'dsformX', persistencia: o.persistenceType ?? 'list' } };
    return { nome: 'formX', acao: 'update', documentId: 7, anexos: 1, eventos: 0, avisos: [], camposNovos: ['b'], ...formulario };
  };
  const wcm = async (o: { dryRun?: boolean; tipo?: string; pasta?: string }) => { chamadas.push(`wcm ${o.tipo} ${o.dryRun ? 'dry' : 'real'}`); return { pasta: 'meuWidget', codigo: 'meuWidget', tipo: o.tipo, entradas: 3, bytes: 1234, url: 'x' }; };
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } },
    sqlHistory: { directory: join(home, 'hist') },
    history: { directory: join(home, 'operations') },
    mudancas: { push: { dataset: registra('dataset') as never, process: registra('process') as never, diagram: registra('diagram') as never, event: registra('event') as never, mechanism: registra('mechanism') as never, form: form as never, wcm: wcm as never }, pastas: pastas as never },
  });
  const url = new URL(app.url), headers = { authorization: `Bearer ${url.hash.slice(1)}` };
  const post = (caminho: string, corpo: unknown, extra: Record<string, string> = {}) => fetch(url.origin + caminho, { method: 'POST', headers: { ...headers, origin: url.origin, 'content-type': 'application/json', ...extra }, body: JSON.stringify(corpo) });
  const get = (caminho: string) => fetch(url.origin + caminho, { headers });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  async function cadastrar(nome: string, prod = false) {
    const lista = await (await get('/api/servers')).json();
    const r = await post('/api/servers/save', { revision: lista.revision, mode: 'create', name: nome, host: `${nome}.exemplo`, port: 8080, ssl: false, username: 'u', password: SENHA, prod });
    assert.equal(r.status, 200, await r.clone().text());
    return (await (await get('/api/servers')).json()) as { revision: string };
  }
  const contexto = async () => ({ 'x-fluigctl-context': (await (await get('/api/context')).json()).revision as string });
  const historico = async () => ((await (await get('/api/operations/history')).json()).entries as Array<Record<string, string>>).map((e) => ({ domain: e.domain, action: e.action, state: e.state, id: e.id, path: e.path, target: e.target, message: e.message }));
  return { historico, post, cadastrar, contexto, chamadas, root, escreve };
}

test('listar: um artefato por linha, na ordem de publicação, e o que só se publica pelo terminal fica marcado', async (t) => {
  const h = await fixture(t);
  const ctx = await h.contexto();
  const r = await (await h.post('/api/diag/mudancas', { server: 'hml' }, ctx)).json();
  const resumo = r.itens.map((i: { id: string; tipo: string; suportado: boolean }) => [i.id, i.tipo, i.suportado]);
  assert.deepEqual(resumo.map((x: unknown[]) => x[0]), ['dataset:datasets/dsA.js', 'form:forms/formX', 'process:p', 'widget:wcm/widget/meuWidget', 'layout:wcm/layout/meuLayout']);
  assert.deepEqual(resumo.map((x: unknown[]) => x[2]), [true, true, true, true, true], 'formulário, widget e layout também se publicam pela tela');
  assert.match(r.itens[1].comando, /^fluigctl push form forms\/formX\/ --server hml --new-version --dry-run$/);
  assert.match(r.itens[1].detalhe, /campos novos: b/);
  for (const ruim of ['--exec=x', 'a b', '$(x)', 'x'.repeat(101)]) assert.equal((await h.post('/api/diag/mudancas', { desde: ruim }, ctx)).status, 400, ruim);
  assert.equal((await h.post('/api/diag/mudancas', { extra: 1 }, ctx)).status, 400);
});

test('simular não publica: chama o push com dry-run, na ordem; publicar chama sem dry-run', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const corpo = { server: 'hml', revision: lista.revision, itens: ['process:p', 'dataset:datasets/dsA.js'] };
  const sim = await (await h.post('/api/diag/publicar', { ...corpo, simular: true }, ctx)).json();
  assert.deepEqual([sim.simulado, sim.producao, sim.resultados.map((x: { estado: string }) => x.estado)], [true, false, ['ok', 'ok']]);
  assert.deepEqual(h.chamadas, ['dataset dry senhaDoAmbiente', 'process dry senhaDoAmbiente'], 'o dataset vem antes do processo, mesmo escolhido depois');
  assert.match(sim.resultados[0].resumo, /^seria atualizado · 30 bytes/);
  h.chamadas.length = 0;
  const pub = await (await h.post('/api/diag/publicar', { ...corpo, simular: false }, ctx)).json();
  assert.equal(pub.simulado, false);
  assert.deepEqual(h.chamadas, ['dataset real senhaDoAmbiente', 'process real senhaDoAmbiente']);
  assert.match(pub.resultados[0].resumo, /^atualizado · 30 bytes/);
});

test('publicar para no primeiro erro e diz o que não foi executado; simular segue até o fim', async (t) => {
  const h = await fixture(t, 'dataset');
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const corpo = { server: 'hml', revision: lista.revision, itens: ['dataset:datasets/dsA.js', 'process:p'] };
  const pub = await (await h.post('/api/diag/publicar', { ...corpo, simular: false }, ctx)).json();
  assert.deepEqual(pub.resultados.map((x: { estado: string }) => x.estado), ['erro', 'nao-executado']);
  assert.match(pub.resultados[0].resumo, /dataset: o servidor recusou/);
  assert.deepEqual(h.chamadas, ['dataset real senhaDoAmbiente'], 'o processo não foi tocado');
});

test('itens inválidos: só pelo terminal, desatualizado, vazio e campos fora do contrato', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const base = { server: 'hml', revision: lista.revision, simular: true };
  const so = await h.post('/api/diag/publicar', { ...base, itens: ['nao:x'] }, ctx);
  assert.equal(so.status, 409);
  assert.equal((await h.post('/api/diag/publicar', { ...base, itens: ['dataset:datasets/naoMudou.js'] }, ctx)).status, 409);
  for (const ruim of [{ itens: [] }, { itens: 'x' }, { itens: [1] }, { simular: undefined, itens: ['process:p'] }, { itens: ['process:p'], extra: 1 }, { itens: ['process:p'], desde: '--x' }]) assert.equal((await h.post('/api/diag/publicar', { ...base, ...ruim }, ctx)).status, 400, JSON.stringify(ruim));
  assert.deepEqual(h.chamadas, []);
});

test('produção: simular é livre; publicar pede a senha digitada, que confere com a do ambiente (a do ambiente é a usada)', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const corpo = { server: 'producao', revision: lista.revision, itens: ['dataset:datasets/dsA.js'] };
  const sim = await h.post('/api/diag/publicar', { ...corpo, simular: true }, ctx);
  assert.equal(sim.status, 200);
  assert.equal((await sim.json()).producao, true);
  const semSenha = await h.post('/api/diag/publicar', { ...corpo, simular: false }, ctx);
  assert.equal(semSenha.status, 400);
  const errada = await h.post('/api/diag/publicar', { ...corpo, simular: false, senha: 'errada' }, ctx);
  assert.equal(errada.status, 403);
  assert.ok(!JSON.stringify(await errada.json()).includes('errada'));
  assert.deepEqual(h.chamadas, ['dataset dry senhaDoAmbiente'], 'só a simulação rodou');
  const certa = await h.post('/api/diag/publicar', { ...corpo, simular: false, senha: SENHA }, ctx);
  assert.equal(certa.status, 200);
  assert.ok(!JSON.stringify(await certa.json()).includes(SENHA));
  assert.deepEqual(h.chamadas, ['dataset dry senhaDoAmbiente', 'dataset real senhaDoAmbiente']);
});

test('formulário: a simulação diz a versão; com campo novo publica versão nova, sem campo novo mantém, e o que não dá para decidir fica pelo terminal', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const corpo = { server: 'hml', revision: lista.revision, itens: ['form:forms/formX'] };
  const sim = await (await h.post('/api/diag/publicar', { ...corpo, simular: true }, ctx)).json();
  assert.match(sim.resultados[0].resumo, /^seria atualizado, versão nova \(campo novo: b\)/);
  assert.deepEqual(h.chamadas, ['form dry']);
  h.chamadas.length = 0;
  const pub = await (await h.post('/api/diag/publicar', { ...corpo, simular: false }, ctx)).json();
  assert.equal(pub.resultados[0].estado, 'ok');
  assert.deepEqual(h.chamadas, ['form dry', 'form real:2']);
});

test('formulário sem campo novo mantém a versão; sem comparação não é publicado pela tela', async (t) => {
  for (const [formulario, esperado, versao] of [[{ camposNovos: [] }, /mantendo a versão ativa/, '0'], [{ camposNovos: undefined }, /escolha a versão com --keep-version ou --new-version/, '']] as const) {
    const h = await fixture(t, undefined, formulario as never);
    const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
    const corpo = { server: 'hml', revision: lista.revision, itens: ['form:forms/formX'] };
    const sim = await (await h.post('/api/diag/publicar', { ...corpo, simular: true }, ctx)).json();
    assert.match(sim.resultados[0].resumo, esperado);
    if (versao) {
      await h.post('/api/diag/publicar', { ...corpo, simular: false }, ctx);
      assert.ok(h.chamadas.includes(`form real:${versao}`));
    } else {
      assert.equal(sim.resultados[0].estado, 'erro');
      await h.post('/api/diag/publicar', { ...corpo, simular: false }, ctx);
      assert.ok(!h.chamadas.some((c) => c.startsWith('form real')), 'nada foi enviado');
    }
  }
});

test('formulário que não existe no servidor: a pasta de destino é sempre escolhida; a simulação mostra onde seria criado e publicar cria nela', async (t) => {
  const h = await fixture(t, undefined, { acao: 'create' });
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const corpo = { server: 'hml', revision: lista.revision, itens: ['form:forms/formX'] };
  const sem = await (await h.post('/api/diag/publicar', { ...corpo, simular: true }, ctx)).json();
  assert.deepEqual([sem.resultados[0].estado, sem.resultados[0].resumo], ['pasta', 'Formulário novo: escolha a pasta de destino no servidor.']);
  assert.deepEqual(h.chamadas, ['form dry'], 'sem pasta escolhida nem tenta resolver o destino');
  h.chamadas.length = 0;
  const com = await (await h.post('/api/diag/publicar', { ...corpo, simular: true, pastas: { 'form:forms/formX': 9 } }, ctx)).json();
  assert.equal(com.resultados[0].estado, 'ok');
  assert.match(com.resultados[0].resumo, /^seria CRIADO \(formulário novo; pasta, dataset e tipo não se corrigem depois por atualização\): pasta "Sub" \(9\), dataset dsformX, persistência list · 1 anexo\(s\), 0 evento\(s\) · sem flag, vale: dataset dsformX/);
  assert.deepEqual(h.chamadas, ['form dry', 'form dry+create@9']);
  h.chamadas.length = 0;
  const pub = await (await h.post('/api/diag/publicar', { ...corpo, simular: false, pastas: { 'form:forms/formX': 9 } }, ctx)).json();
  assert.match(pub.resultados[0].resumo, /^criado: pasta "Sub" \(9\), dataset dsformX, persistência list$/);
  assert.deepEqual(h.chamadas, ['form dry', 'form dry+create@9', 'form real+create@9']);
  h.chamadas.length = 0;
  // Pasta que não existe ou não é pasta: erro e nada é criado.
  const ruim = await (await h.post('/api/diag/publicar', { ...corpo, simular: false, pastas: { 'form:forms/formX': 999 } }, ctx)).json();
  assert.equal(ruim.resultados[0].estado, 'erro');
  assert.match(ruim.resultados[0].resumo, /a pasta 999 não existe neste servidor ou não é uma pasta/);
  // Publicar de verdade sem pasta: recusado, nada é criado.
  const semPasta = await (await h.post('/api/diag/publicar', { ...corpo, simular: false }, ctx)).json();
  assert.deepEqual([semPasta.resultados[0].estado, /sem pasta de destino/.test(semPasta.resultados[0].resumo)], ['erro', true]);
  assert.ok(!h.chamadas.some((c) => c.startsWith('form real+create')), 'nada foi criado');
  for (const ruimPastas of ['x', [1], { a: 'x' }, { a: 0 }, { a: 1.5 }, Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`i${i}`, 1]))]) assert.equal((await h.post('/api/diag/publicar', { ...corpo, simular: true, pastas: ruimPastas }, ctx)).status, 400, JSON.stringify(ruimPastas).slice(0, 40));
});

test('pastas do servidor: navega pela árvore com o caminho até a pasta, lê em produção sem senha e recusa o que não é pasta', async (t) => {
  const h = await fixture(t);
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const base = { server: 'producao', revision: lista.revision };
  const raiz = await (await h.post('/api/diag/pastas', base, ctx)).json();
  assert.deepEqual([raiz.atual, raiz.caminho, raiz.pastas.map((p: { id: number }) => p.id)], [null, [], [2, 5]]);
  const sub = await (await h.post('/api/diag/pastas', { ...base, pai: 9 }, ctx)).json();
  assert.deepEqual([sub.atual.nome, sub.caminho.map((p: { nome: string }) => p.nome), sub.pastas], ['Sub', ['Outra', 'Sub'], []]);
  assert.equal((await h.post('/api/diag/pastas', { ...base, pai: 999 }, ctx)).status, 404);
  for (const ruim of [{ pai: -1 }, { pai: 'x' }, { pai: 1.5 }, { extra: 1 }]) assert.equal((await h.post('/api/diag/pastas', { ...base, ...ruim }, ctx)).status, 400, JSON.stringify(ruim));
});

test('widget e layout: a simulação diz o pacote e publicar envia, avisando que a instalação é assíncrona', async (t) => {
  const h = await fixture(t);
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const corpo = { server: 'hml', revision: lista.revision, itens: ['layout:wcm/layout/meuLayout', 'widget:wcm/widget/meuWidget'] };
  const sim = await (await h.post('/api/diag/publicar', { ...corpo, simular: true }, ctx)).json();
  assert.deepEqual(sim.resultados.map((r: { estado: string }) => r.estado), ['ok', 'ok']);
  assert.match(sim.resultados[0].resumo, /^seria enviado como pacote \.war: meuWidget · 3 arquivo\(s\), 1234 bytes/);
  assert.deepEqual(h.chamadas, ['wcm widget dry', 'wcm layout dry'], 'o widget vem antes do layout');
  h.chamadas.length = 0;
  const pub = await (await h.post('/api/diag/publicar', { ...corpo, simular: false }, ctx)).json();
  assert.match(pub.resultados[0].resumo, /^enviado: meuWidget · 1234 bytes\. O Fluig aceitou o pacote; a instalação roda em segundo plano/);
  assert.deepEqual(h.chamadas, ['wcm widget real', 'wcm layout real']);
});

test('histórico: cada item publicado de verdade vira uma linha em Operações; simular, senha errada e o que não rodou não deixam rastro', async (t) => {
  const h = await fixture(t, 'diagram');
  await h.cadastrar('hml'); const lista = await h.cadastrar('producao', true); const ctx = await h.contexto();
  const corpo = { server: 'hml', revision: lista.revision, itens: ['dataset:datasets/dsA.js', 'process:p'] };
  await h.post('/api/diag/publicar', { ...corpo, simular: true }, ctx);
  assert.deepEqual(await h.historico(), [], 'simular não deixa rastro');
  await h.post('/api/diag/publicar', { ...corpo, simular: false }, ctx);
  const [processo, dataset] = await h.historico(); // a mais nova primeiro
  assert.deepEqual([dataset!.domain, dataset!.action, dataset!.state, dataset!.id, dataset!.path, dataset!.target], ['Publicação · mudanças', 'publicar', 'verified', 'dsA', 'datasets/dsA.js', 'hml'], 'o dataset foi relido pelo próprio push: conferido');
  assert.match(dataset!.message!, /^atualizado · 30 bytes/);
  assert.deepEqual([processo!.state, processo!.id], ['accepted', 'p'], 'o resto só foi aceito pelo servidor, sem releitura');
  // Produção: senha errada não vira linha; a certa registra o servidor como produção e a senha nunca aparece.
  const prod = { server: 'producao', revision: lista.revision, itens: ['dataset:datasets/dsA.js'], simular: false };
  assert.equal((await h.post('/api/diag/publicar', { ...prod, senha: 'errada' }, ctx)).status, 403);
  assert.equal((await h.historico()).length, 2);
  assert.equal((await h.post('/api/diag/publicar', { ...prod, senha: SENHA }, ctx)).status, 200);
  const [nova] = await h.historico();
  assert.equal(nova!.target, 'producao (produção)');
  assert.ok(!JSON.stringify(await h.historico()).includes(SENHA));
});

test('histórico: erro do servidor é incerto; recusa antes de enviar é "não enviado"; o que não rodou depois do erro não é registrado', async (t) => {
  const h = await fixture(t, 'dataset');
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  await h.post('/api/diag/publicar', { server: 'hml', revision: lista.revision, itens: ['dataset:datasets/dsA.js', 'process:p'], simular: false }, ctx);
  const entradas = await h.historico();
  assert.equal(entradas.length, 1, 'só o dataset que falhou; o processo não rodou');
  assert.equal(entradas[0]!.state, 'uncertain', 'o servidor respondeu com erro: o efeito pode ter ocorrido');
  assert.match(entradas[0]!.message!, /^Falha ao publicar: o efeito é incerto, confira o servidor antes de tentar de novo\. dataset: o servidor recusou/);
  // Formulário novo sem pasta, publicado de verdade: recusado antes de enviar.
  const h2 = await fixture(t, undefined, { acao: 'create' });
  const l2 = await h2.cadastrar('hml'); const c2 = await h2.contexto();
  await h2.post('/api/diag/publicar', { server: 'hml', revision: l2.revision, itens: ['form:forms/formX'], simular: false }, c2);
  const [recusa] = await h2.historico();
  assert.deepEqual([recusa!.state, recusa!.message], ['failed', 'Não enviado: formulário novo sem pasta de destino']);
});

test('formulário novo: nome do dataset e tipo escolhidos vão ao push; o padrão vale sem escolha; entrada ruim é recusada; o padrão é lista (com aviso), e form só vai com a confirmação de criar sem tabela', async (t) => {
  const h = await fixture(t, undefined, { acao: 'create' });
  const lista = await h.cadastrar('hml'); const ctx = await h.contexto();
  const base = { server: 'hml', revision: lista.revision, itens: ['form:forms/formX'], pastas: { 'form:forms/formX': 9 } };
  const padrao = await (await h.post('/api/diag/publicar', { ...base, simular: true }, ctx)).json();
  assert.match(padrao.resultados[0].resumo, /dataset dsformX, persistência list/);
  assert.match(padrao.resultados[0].resumo, /depois de criar, o fluigctl confere que o formulário ficou com tabela/);
  h.chamadas.length = 0;
  const escolhido = await (await h.post('/api/diag/publicar', { ...base, simular: true, novos: { 'form:forms/formX': { dataset: 'dsMeuCadastro', persistencia: 'list' } } }, ctx)).json();
  assert.match(escolhido.resultados[0].resumo, /dataset dsMeuCadastro, persistência list/);
  assert.match(escolhido.resultados[0].resumo, /atenção: o tipo lista ainda não foi testado num servidor real/);
  assert.deepEqual(h.chamadas, ['form dry', 'form dry+create@9/dsMeuCadastro/list']);
  h.chamadas.length = 0;
  // Escolher form na tela é a confirmação de criar sem tabela: vai com --sem-tabela e a simulação avisa em destaque.
  const semTabela = await (await h.post('/api/diag/publicar', { ...base, simular: true, novos: { 'form:forms/formX': { persistencia: 'form' } } }, ctx)).json();
  assert.match(semTabela.resultados[0].resumo, /atenção: formulário SEM tabela no banco/);
  assert.deepEqual(h.chamadas, ['form dry', 'form dry+create@9/form/sem-tabela']);
  h.chamadas.length = 0;
  await h.post('/api/diag/publicar', { ...base, simular: false, novos: { 'form:forms/formX': { dataset: 'dsMeuCadastro' } } }, ctx);
  assert.deepEqual(h.chamadas, ['form dry', 'form dry+create@9/dsMeuCadastro', 'form real+create@9/dsMeuCadastro']);
  for (const ruim of ['x', [1], { a: 'x' }, { a: { dataset: 'com espaço' } }, { a: { dataset: '1abc' } }, { a: { dataset: 'ds-x' } }, { a: { persistencia: 'tabela' } }, { a: { extra: 1 } }, Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`i${i}`, {}]))]) assert.equal((await h.post('/api/diag/publicar', { ...base, simular: true, novos: ruim }, ctx)).status, 400, JSON.stringify(ruim).slice(0, 50));
});
