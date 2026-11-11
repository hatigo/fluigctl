import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { arquivosDoPush, lintAntesDoPush } from '../src/commands/lint-antes-do-push.js';
import { lintarArquivo } from '../src/lint/lint.js';

const RUIM = 'var MODO_TESTE = true;\nfunction createDataset() {\n    var ds = (a) => a;\n}\n';
const LIMPO = 'function createDataset() {\n    try { return 1; } catch (e) { return 2; }\n}\n';

test('lintarArquivo: a classe forçada vale mesmo quando o caminho não diz o que o arquivo é', () => {
  assert.deepEqual(lintarArquivo('/tmp/x/dsFoo.js', RUIM), [], 'sem datasets/ no caminho, nada a conferir');
  assert.deepEqual(lintarArquivo('/tmp/x/dsFoo.js', RUIM, 'rhino').map((a) => a.regra), ['interruptor-de-teste', 'es5-sintaxe']);
  assert.deepEqual(lintarArquivo('/tmp/x/main.js', 'const f = () => 1;', 'cliente'), [], 'no navegador, ES6 vale');
});

test('arquivosDoPush: o que cada push publica e como conferir, esteja o arquivo onde estiver', async () => {
  const pasta = mkdtempSync(join(tmpdir(), 'lintpush-'));
  const anterior = process.cwd();
  try {
    process.chdir(pasta);
    for (const d of ['solto', 'workflow/diagrams', 'workflow/scripts', 'forms/formA/events', 'forms/formA/css', 'outro/workflow/diagrams', 'outro/workflow/scripts']) mkdirSync(d, { recursive: true });
    writeFileSync('solto/dsFoo.js', RUIM); writeFileSync('solto/MEC_X.js', RUIM); writeFileSync('solto/evento.js', RUIM);
    writeFileSync('workflow/diagrams/AdiantamentoRessarcimento.process', '<bpmn2:BpmnProcess id="Ressarcimento_v2" name="x"/>');
    for (const n of ['AdiantamentoRessarcimento.servicetask1.js', 'AdiantamentoRessarcimento.beforeStateEntry.js', 'Ressarcimento_v2.servicetask9.js', 'outro.servicetask1.js']) writeFileSync(join('workflow/scripts', n), LIMPO);
    writeFileSync('outro/workflow/diagrams/p1.process', '<bpmn2:BpmnProcess id="p1" name="x"/>'); writeFileSync('outro/workflow/scripts/p1.servicetask1.js', LIMPO); writeFileSync('outro/workflow/scripts/p10.servicetask1.js', LIMPO);
    writeFileSync('forms/formA/formA.html', '<input disabled>'); writeFileSync('forms/formA/main.js', 'const a = () => 1;'); writeFileSync('forms/formA/events/validateForm.js', LIMPO); writeFileSync('forms/formA/css/a.min.js', 'x');
    const nomes = (l: Array<{ arquivo: string; classe: string }>): string[] => l.map((e) => `${e.arquivo.split('/').slice(-2).join('/')}:${e.classe}`);

    assert.deepEqual(nomes(await arquivosDoPush('dataset', ['solto/dsFoo.js', '--server', 'hml', '--create'])), ['solto/dsFoo.js:rhino'], 'flag antes e depois do arquivo');
    assert.deepEqual(nomes(await arquivosDoPush('dataset', ['--server', 'hml', '-s', 'x', 'solto/dsFoo.js'])), ['solto/dsFoo.js:rhino']);
    assert.deepEqual(nomes(await arquivosDoPush('event', ['solto/evento.js', '--server', 'hml'])), ['solto/evento.js:rhino']);
    assert.deepEqual(nomes(await arquivosDoPush('mechanism', ['solto/MEC_X.js', '--server', 'hml', '--name', 'N'])), ['solto/MEC_X.js:rhino']);
    assert.deepEqual(await arquivosDoPush('dataset', ['solto/nao-existe.js']), []);
    assert.deepEqual(await arquivosDoPush('dataset', []), []);
    // process: o prefixo é o nome do .process que tem o id, não o id
    assert.deepEqual(nomes(await arquivosDoPush('process', ['Ressarcimento_v2', '--server', 'hml'])), ['scripts/AdiantamentoRessarcimento.beforeStateEntry.js:rhino', 'scripts/AdiantamentoRessarcimento.servicetask1.js:rhino']);
    assert.deepEqual(nomes(await arquivosDoPush('process', ['semDiagrama', '--server', 'hml'])), [], 'sem diagrama o prefixo é o id, e não há scripts com ele');
    assert.deepEqual(nomes(await arquivosDoPush('process', ['p1', '--workflow', 'outro/workflow', '--server', 'hml'])), ['scripts/p1.servicetask1.js:rhino'], 'p1. não pega p10.');
    // diagram: o próprio diagrama e os scripts ao lado dele, com o nome do arquivo
    assert.deepEqual(nomes(await arquivosDoPush('diagram', ['outro/workflow/diagrams/p1.process', '--server', 'hml'])), ['diagrams/p1.process:diagrama', 'scripts/p1.servicetask1.js:rhino'], 'o diagrama também é conferido');
    // form: eventos no servidor, o resto no navegador, HTML à parte, .min.js fora
    assert.deepEqual(nomes(await arquivosDoPush('form', ['forms/formA', '--server', 'hml', '--keep-version'])).sort(), ['events/validateForm.js:rhino', 'formA/formA.html:html', 'formA/main.js:cliente']);
    for (const t of ['widget', 'layout', 'sentence']) assert.deepEqual(await arquivosDoPush(t, ['x', '--server', 'hml']), [], t);
  } finally { process.chdir(anterior); rmSync(pasta, { recursive: true, force: true }); }
});

test('lintAntesDoPush: mostra no máximo 10, conta o resto, fica quieto quando está limpo e nunca lança', async () => {
  const pasta = mkdtempSync(join(tmpdir(), 'lintpush2-'));
  const anterior = process.cwd();
  try {
    process.chdir(pasta);
    writeFileSync('muitos.js', Array.from({ length: 14 }, (_, i) => `var v${i} = (a) => ${i};`).join('\n'));
    writeFileSync('limpo.js', LIMPO);
    const linhas: string[] = [];
    const c = await lintAntesDoPush('dataset', ['muitos.js'], (l) => linhas.push(l));
    assert.equal(c.achados.length, 14);
    assert.match(linhas[0]!, /^lint: 14 erro\(s\) e 0 aviso\(s\) em 1 arquivo\(s\) que vão ser publicados\. Não bloqueia; confira \(--no-lint para não conferir\):$/);
    assert.equal(linhas.length, 1 + 10 + 1);
    assert.match(linhas[1]!, /^ {2}muitos\.js:1:10 {2}erro {2}es5-sintaxe {2}função de seta /);
    assert.equal(linhas.at(-1), '  ... mais 4: rode fluigctl lint <arquivo> para ver todos');
    linhas.length = 0;
    assert.deepEqual((await lintAntesDoPush('dataset', ['limpo.js'], (l) => linhas.push(l))).achados, []);
    assert.equal(linhas.length, 0);
    assert.deepEqual((await lintAntesDoPush('dataset', ['nao-existe.js'], (l) => linhas.push(l))).achados, []);
    assert.equal(linhas.length, 0);
  } finally { process.chdir(anterior); rmSync(pasta, { recursive: true, force: true }); }
});

test('lintAntesDoPush: os erros vêm antes dos avisos, mesmo que apareçam mais adiante no arquivo', async () => {
  const pasta = mkdtempSync(join(tmpdir(), 'lintpush4-'));
  const anterior = process.cwd();
  try {
    process.chdir(pasta);
    writeFileSync('misto.js', `${Array.from({ length: 12 }, (_, i) => `const c${i} = ${i};`).join('\n')}\nvar MODO_TESTE = true;\n`);
    const linhas: string[] = [];
    await lintAntesDoPush('dataset', ['misto.js'], (l) => linhas.push(l));
    assert.match(linhas[0]!, /^lint: 1 erro\(s\) e 12 aviso\(s\)/);
    assert.match(linhas[1]!, /misto\.js:13:5 {2}erro {2}interruptor-de-teste/, 'o erro da linha 13 aparece antes dos 12 avisos de const');
    assert.match(linhas[2]!, /aviso {2}convencao-const/);
    assert.equal(linhas.at(-1), '  ... mais 3: rode fluigctl lint <arquivo> para ver todos');
  } finally { process.chdir(anterior); rmSync(pasta, { recursive: true, force: true }); }
});

test('CLI de verdade: push avisa o lint no erro padrão antes de falar com o servidor, e --no-lint o desliga', () => {
  const pasta = mkdtempSync(join(tmpdir(), 'lintpush3-'));
  try {
    writeFileSync(join(pasta, 'dsRuim.js'), RUIM);
    const rodar = (...extra: string[]) => spawnSync(process.execPath, [join(process.cwd(), 'bin', 'fluigctl.js'), 'push', 'dataset', 'dsRuim.js', '--server', 'nao-cadastrado', '--dry-run', ...extra], { cwd: pasta, encoding: 'utf8', env: { ...process.env, XDG_CONFIG_HOME: join(pasta, 'cfg') } });
    const com = rodar();
    assert.equal(com.status, 3, 'o servidor não está cadastrado: a falha de sempre');
    assert.match(com.stderr, /lint: 2 erro\(s\) e 0 aviso\(s\) em 1 arquivo\(s\)/);
    assert.match(com.stderr, /dsRuim\.js:1:5 {2}erro {2}interruptor-de-teste/);
    assert.match(com.stderr, /não está cadastrado/);
    assert.equal(com.stdout, '', 'o aviso não suja a saída do push');
    const sem = rodar('--no-lint');
    assert.equal(sem.status, 3);
    assert.doesNotMatch(sem.stderr, /lint:/);
    assert.match(sem.stderr, /não está cadastrado/);
  } finally { rmSync(pasta, { recursive: true, force: true }); }
});

test('lintAntesDoPush: no push de um processo, o campo que o script usa e o formulário não tem também é avisado', async () => {
  const pasta = mkdtempSync(join(tmpdir(), 'lintpush5-'));
  const anterior = process.cwd();
  try {
    process.chdir(pasta);
    const meta = readFileSync(new URL('./fixtures/studio/formAprovacaoMovimento.metadata', import.meta.url));
    for (const d of ['workflow/diagrams', 'workflow/scripts', 'forms/formAprovacaoMovimento']) mkdirSync(d, { recursive: true });
    writeFileSync('workflow/diagrams/aprov.process', '<bpmn2:BpmnProcess id="aprov" name="x" cardIndex="6"/>');
    writeFileSync('workflow/scripts/aprov.servicetask1.js', 'function servicetask1() {\n  hAPI.getCardValue("campoFantasma");\n}\n');
    writeFileSync('forms/formAprovacaoMovimento/.metadata', meta);
    writeFileSync('forms/formAprovacaoMovimento/f.html', '<form><input name="real"></form>');
    const linhas: string[] = [];
    const c = await lintAntesDoPush('process', ['aprov', '--server', 'hml'], (l) => linhas.push(l));
    assert.deepEqual(c.achados.map((a) => [a.regra, a.severidade, a.arquivo, a.linha]), [['campo-inexistente', 'aviso', 'workflow/scripts/aprov.servicetask1.js', 2]]);
    assert.match(linhas[0]!, /^lint: 0 erro\(s\) e 1 aviso\(s\)/);
    assert.match(linhas[1]!, /aprov\.servicetask1\.js:2:21 {2}aviso {2}campo-inexistente {2}"campoFantasma" não é campo do formulário formAprovacaoMovimento/);
    // o push do formulário toca o mesmo processo
    linhas.length = 0;
    const f = await lintAntesDoPush('form', ['forms/formAprovacaoMovimento', '--server', 'hml', '--keep-version'], (l) => linhas.push(l));
    assert.equal(f.achados.filter((a) => a.regra === 'campo-inexistente').length, 1);
  } finally { process.chdir(anterior); rmSync(pasta, { recursive: true, force: true }); }
});
