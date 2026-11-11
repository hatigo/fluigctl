import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoPromote, type LeitorDePromocao } from '../src/commands/promote.js';
import { ErroFluigctl } from '../src/errors.js';
import type { Lido } from '../src/fluig/leitura.js';
import { indexarLocal } from '../src/promote/local.js';
import { aspas, planejar, type IndiceLocal } from '../src/promote/plano.js';

const indice = (p: Partial<{ [K in keyof IndiceLocal]: Array<[string, string[]]> | Array<[string, string]> }>): IndiceLocal => ({
  datasets: new Map((p.datasets ?? []) as Array<[string, string[]]>), eventos: new Map((p.eventos ?? []) as Array<[string, string[]]>), mecanismos: new Map((p.mecanismos ?? []) as Array<[string, string[]]>),
  scripts: new Map((p.scripts ?? []) as Array<[string, string]>), diagramas: new Map((p.diagramas ?? []) as Array<[string, string]>),
});
const lerDe = (arquivos: Record<string, string>) => (c: string): string | undefined => arquivos[c];
const PARA = { servidor: 'prod', producao: true };

test('aspas: o caminho entra no comando de shell mesmo com espaço e apóstrofo', () => {
  assert.equal(aspas('datasets/solicitação de compras/dsX.js'), "'datasets/solicitação de compras/dsX.js'");
  assert.equal(aspas("o'brien"), "'o'\\''brien'");
});

test('datasets: cria o que falta, atualiza o que difere, ignora o igual (fim de linha não conta), e o comando leva o arquivo local', () => {
  const origem: Lido = { datasets: new Map([['dsNovo', { codigo: 'novo();', descricao: 'Descrição do novo' }], ['dsMudou', { codigo: 'a();\nb();' }], ['dsIgual', { codigo: 'x();\n' }], ['dsSemDescricao', { codigo: 'y();' }]]) };
  const destino: Lido = { datasets: new Map([['dsMudou', { codigo: 'a();' }], ['dsIgual', { codigo: 'x();\r\n' }], ['dsSoProd', { codigo: 'p();' }]]) };
  const local = indice({ datasets: [['dsNovo', ["datasets/solicitação de compras/dsNovo.js"]], ['dsMudou', ['datasets/dsMudou.js']], ['dsSemDescricao', ["datasets/o'brien/dsSemDescricao.js"]]] });
  const p = planejar(origem, destino, ['datasets'], local, lerDe({ 'datasets/solicitação de compras/dsNovo.js': 'novo();', 'datasets/dsMudou.js': 'a();\r\nb();\r\n', "datasets/o'brien/dsSemDescricao.js": 'y();' }), PARA, 'hml');
  assert.deepEqual(p.itens.map((i) => [i.nome, i.acao]), [['dsMudou', 'atualizar'], ['dsNovo', 'criar'], ['dsSemDescricao', 'criar']]);
  assert.equal(p.itens[0]!.comando, "fluigctl push dataset 'datasets/dsMudou.js' --server prod --dry-run");
  assert.equal(p.itens[1]!.comando, "fluigctl push dataset 'datasets/solicitação de compras/dsNovo.js' --server prod --create --description 'Descrição do novo' --dry-run");
  assert.equal(p.itens[2]!.comando, "fluigctl push dataset 'datasets/o'\\''brien/dsSemDescricao.js' --server prod --create --description 'dsSemDescricao' --dry-run", 'sem descrição na origem, vale o nome');
  assert.ok(p.itens.every((i) => i.avisos.length === 0), 'o arquivo local é igual ao da origem (a menos de fim de linha)');
  assert.deepEqual(p.iguais, { datasets: 1 });
  assert.deepEqual(p.soNoDestino, [{ tipo: 'datasets', nome: 'dsSoProd' }]);
});

test('o aviso mais importante: o arquivo local difere do que está na origem, então promoveria outra coisa que não o testado', () => {
  const origem: Lido = { datasets: new Map([['dsX', { codigo: 'versao_testada();' }]]) };
  const destino: Lido = { datasets: new Map([['dsX', { codigo: 'versao_antiga();' }]]) };
  const p = planejar(origem, destino, ['datasets'], indice({ datasets: [['dsX', ['datasets/dsX.js']]] }), lerDe({ 'datasets/dsX.js': 'versao_do_repositorio();' }), PARA, 'cetenco-hml');
  assert.deepEqual(p.itens[0]!.avisos, ['o arquivo local difere do que está em cetenco-hml: você estaria promovendo outra coisa que não o que foi testado']);
});

test('sem arquivo local, ambíguo e ilegível ficam fora dos comandos, com a dica de como resolver', () => {
  const origem: Lido = { datasets: new Map([['dsSem', { codigo: 's();' }], ['dsDois', { codigo: 'd();' }], ['dsQuebrado', { codigo: undefined }], ['dsDestinoQuebrado', { codigo: 'q();' }]]), eventos: new Map([['afterProcessCreate', 'e();']]), mecanismos: new Map([['MEC_X', { codigo: 'm();', nome: 'Mec X', descricao: 'Atribui' }]]) };
  const destino: Lido = { datasets: new Map([['dsDestinoQuebrado', { codigo: undefined }]]), eventos: new Map(), mecanismos: new Map() };
  const p = planejar(origem, destino, ['datasets', 'eventos', 'mecanismos'], indice({ datasets: [['dsDois', ['datasets/a/dsDois.js', 'datasets/b/dsDois.js']]] }), lerDe({}), PARA, 'hml');
  assert.deepEqual(p.itens, []);
  assert.deepEqual(p.semArquivo.map((i) => [i.tipo, i.nome, i.dica]), [['datasets', 'dsSem', 'fluigctl pull dataset dsSem --server hml'], ['mecanismos', 'MEC_X', 'fluigctl pull mechanism MEC_X --server hml'], ['eventos', 'afterProcessCreate', 'fluigctl pull event afterProcessCreate --server hml']]);
  assert.deepEqual(p.ambiguos, [{ tipo: 'datasets', nome: 'dsDois', caminhos: ['datasets/a/dsDois.js', 'datasets/b/dsDois.js'] }]);
  assert.deepEqual(p.ilegiveis, [{ tipo: 'datasets', nome: 'dsDestinoQuebrado' }, { tipo: 'datasets', nome: 'dsQuebrado' }]);
});

test('eventos e mecanismos: o comando certo de cada um, com --create --name --description só para mecanismo novo', () => {
  const origem: Lido = { eventos: new Map([['afterProcessCreate', 'novo();']]), mecanismos: new Map([['MEC_NOVO', { codigo: 'n();', nome: "Mecanismo do João", descricao: 'Atribui' }], ['MEC_VELHO', { codigo: 'v2();', nome: 'V', descricao: 'd' }]]) };
  const destino: Lido = { eventos: new Map(), mecanismos: new Map([['MEC_VELHO', { codigo: 'v1();', nome: 'V', descricao: 'd' }]]) };
  const local = indice({ eventos: [['afterProcessCreate', ['events/afterProcessCreate.js']]], mecanismos: [['MEC_NOVO', ['mechanisms/MEC_NOVO.js']], ['MEC_VELHO', ['mechanisms/MEC_VELHO.js']]] });
  const p = planejar(origem, destino, ['datasets', 'eventos', 'mecanismos'], local, lerDe({ 'events/afterProcessCreate.js': 'novo();', 'mechanisms/MEC_NOVO.js': 'n();', 'mechanisms/MEC_VELHO.js': 'v2();' }), PARA, 'hml');
  assert.deepEqual(p.itens.map((i) => i.comando), [
    "fluigctl push mechanism 'mechanisms/MEC_NOVO.js' --server prod --create --name 'Mecanismo do João' --description 'Atribui' --dry-run",
    "fluigctl push mechanism 'mechanisms/MEC_VELHO.js' --server prod --dry-run",
    "fluigctl push event 'events/afterProcessCreate.js' --server prod --dry-run",
  ], 'datasets primeiro, depois mecanismos e eventos');
});

test('processos: novo precisa do diagrama; existente atualiza os scripts; o prefixo é o nome do .process; avisa script ausente ou diferente', () => {
  const ev = (...p: Array<[string, string]>) => p.map(([eventId, codigo]) => ({ eventId, codigo }));
  const origem: Lido = { processos: new Map([['novo', ev(['servicetask1', 'a();'])], ['semDiagrama', ev(['servicetask1', 'a();'])], ['mudou', ev(['servicetask1', 'novo();'], ['beforeStateEntry', 'b();'])], ['igual', ev(['servicetask1', 'i();'])], ['semScripts', ev(['servicetask1', 's();'])]]) };
  const destino: Lido = { processos: new Map([['mudou', ev(['servicetask1', 'velho();'], ['beforeStateEntry', 'b();'])], ['igual', ev(['servicetask1', 'i();'])], ['semScripts', ev(['servicetask1', 'x();'])], ['soProd', ev(['servicetask1', 'p();'])]]) };
  const local = indice({
    diagramas: [['novo', 'workflow/diagrams/Novo Processo.process'], ['mudou', 'workflow/diagrams/Renomeado.process']],
    scripts: [['Novo Processo.servicetask1', 'workflow/scripts/Novo Processo.servicetask1.js'], ['Renomeado.servicetask1', 'workflow/scripts/Renomeado.servicetask1.js']],
  });
  const p = planejar(origem, destino, ['processos'], local, lerDe({ 'workflow/scripts/Renomeado.servicetask1.js': 'outro();' }), PARA, 'hml');
  assert.deepEqual(p.itens.map((i) => [i.nome, i.acao, i.comando]), [
    ['mudou', 'atualizar', "fluigctl push process 'mudou' --server prod --dry-run"],
    ['novo', 'criar', "fluigctl push diagram 'workflow/diagrams/Novo Processo.process' --server prod --create --dry-run"],
  ]);
  const mudou = p.itens.find((i) => i.nome === 'mudou')!;
  assert.ok(mudou.avisos.some((a) => /^servicetask1: o arquivo local difere do que está em hml/.test(a)));
  assert.ok(mudou.avisos.some((a) => /o script beforeStateEntry não existe localmente \(workflow\/scripts\/Renomeado\.beforeStateEntry\.js\)/.test(a)), 'o prefixo vem do nome do .process, não do id');
  assert.ok(mudou.avisos.some((a) => /push diagram/.test(a)));
  assert.deepEqual(p.semArquivo.map((i) => [i.nome, i.acao, i.dica]), [['semDiagrama', 'criar', 'o diagrama do processo (workflow/diagrams/*.process com id semDiagrama); fluigctl pull diagram semDiagrama --server hml'], ['semScripts', 'atualizar', 'fluigctl pull process semScripts --server hml']]);
  assert.deepEqual(p.soNoDestino, [{ tipo: 'processos', nome: 'soProd' }]);
  assert.equal(p.iguais['processos'], 1);
});

test('indexarLocal: classifica pelo lugar, lê o id do .process e deixa de fora forms, wcm e pastas ocultas', () => {
  const raiz = mkdtempSync(join(tmpdir(), 'promote-local-'));
  try {
    const escreve = (c: string, t: string) => { mkdirSync(join(raiz, c, '..'), { recursive: true }); writeFileSync(join(raiz, c), t); };
    escreve('datasets/solicitação de compras/dsA.js', ''); escreve('datasets/dsA.js', ''); escreve('datasets/dsB.js', ''); escreve('events/afterProcessCreate.js', ''); escreve('mechanisms/MEC_X.js', '');
    escreve('workflow/scripts/p.servicetask1.js', ''); escreve('workflow/diagrams/Arquivo Qualquer.process', '<bpmn2:BpmnProcess id="meu_id" name="x"/>');
    escreve('forms/f/events/displayFields.js', ''); escreve('wcm/widget/w/events/x.js', ''); escreve('.worktrees/x/datasets/dsCopia.js', ''); escreve('node_modules/x/datasets/dsLib.js', ''); escreve('forms/f/datasets/dsEmForm.js', '');
    const i = indexarLocal(raiz);
    assert.deepEqual([...i.datasets].map(([n, c]) => [n, [...c].sort()]).sort(), [['dsA', ['datasets/dsA.js', 'datasets/solicitação de compras/dsA.js']], ['dsB', ['datasets/dsB.js']]]);
    assert.deepEqual([...i.eventos], [['afterProcessCreate', ['events/afterProcessCreate.js']]]);
    assert.deepEqual([...i.mecanismos], [['MEC_X', ['mechanisms/MEC_X.js']]]);
    assert.deepEqual([...i.scripts], [['p.servicetask1', 'workflow/scripts/p.servicetask1.js']]);
    assert.deepEqual([...i.diagramas], [['meu_id', 'workflow/diagrams/Arquivo Qualquer.process']]);
  } finally { rmSync(raiz, { recursive: true, force: true }); }
});

test('comando promote: imprime o plano e os comandos com --dry-run, avisa de produção, e recusa uso errado e leitura que falha', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'promote-cli-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], a: process.env['PR_A'], b: process.env['PR_B'] };
  const anterior = process.cwd(), log = console.log, err = console.error;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    const srv = (host: string, env: string, prod = false) => ({ host, port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: env, ...(prod ? { prod: true } : {}) });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: srv('hml.invalid', 'PR_A'), prod: srv('prod.invalid', 'PR_B', true) } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['PR_A'] = 'x'; process.env['PR_B'] = 'x';
    const projeto = join(casa, 'proj');
    mkdirSync(join(projeto, 'datasets'), { recursive: true });
    writeFileSync(join(projeto, 'datasets', 'dsNovo.js'), 'novo();');
    const leitor: LeitorDePromocao = async (server) => (server.host === 'hml.invalid' ? { datasets: new Map([['dsNovo', { codigo: 'novo();', descricao: 'D' }], ['dsIgual', { codigo: 'i();' }]]) } : { datasets: new Map([['dsIgual', { codigo: 'i();' }], ['dsSoProd', { codigo: 'p();' }]]) });
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); }; console.error = () => {};
    await comandoPromote(['--from', 'hml', '--to', 'prod', '--root', projeto], leitor);
    const texto = saidas.join('\n');
    assert.match(texto, /^promover hml → prod \(só leitura: nada é enviado\)/);
    assert.match(texto, /\ndatasets +0 a atualizar · 1 a criar · 0 sem arquivo local · 1 iguais\n {2}criar +dsNovo +datasets\/dsNovo\.js/);
    assert.match(texto, /\(produção pede a senha digitada\):\n {2}fluigctl push dataset 'datasets\/dsNovo\.js' --server prod --create --description 'D' --dry-run/);
    assert.match(texto, /só em prod \(não mexo\): dsSoProd/);
    assert.match(texto, /Não compara: formulários, diagramas/);
    saidas.length = 0;
    await comandoPromote(['--from', 'hml', '--to', 'prod', '--root', projeto, '--json'], leitor);
    const json = JSON.parse(saidas.join('\n')) as { itens: Array<{ comando: string }>; origem: string };
    assert.equal(json.origem, 'hml'); assert.equal(json.itens.length, 1);
    for (const [args, padrao] of [[['--to', 'prod'], /informe --from/], [['--from', 'hml', '--to', 'hml'], /o mesmo servidor/], [['--from', 'hml', '--to', 'prod', '--only', 'forms'], /tipo desconhecido/], [['--from', 'hml', '--to', 'nao-cadastrado'], /não está cadastrado/]] as const) {
      await assert.rejects(comandoPromote([...args], leitor), padrao);
    }
    await assert.rejects(comandoPromote(['--from', 'hml', '--to', 'prod', '--root', projeto], async (s) => { if (s.host === 'prod.invalid') throw new Error('fetch failed', { cause: new Error('connect ECONNREFUSED') }); return {}; }),
      (e) => e instanceof ErroFluigctl && e.codigo === 7 && /não consegui ler o servidor de destino http:\/\/prod\.invalid:8080: fetch failed \(connect ECONNREFUSED\)/.test(e.message));
  } finally {
    process.chdir(anterior); console.log = log; console.error = err;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['PR_A', antes.a], ['PR_B', antes.b]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
});
