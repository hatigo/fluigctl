import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { PortaSolicitacao, Solicitacao } from '../src/commands/request.js';
import type { Restricao } from '../src/fluig/dataset-rest.js';
import { ErroFluigctl } from '../src/errors.js';
import { ErroLogFluig } from '../src/fluig/logs.js';
import type { Lido } from '../src/fluig/leitura.js';
import { listarTarefas } from '../src/tarefas.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('Diagnóstico no navegador: conferir código, onde é usado, comparar servidores e log', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 150_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'diag-ui-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(join(root, 'datasets'), { recursive: true }); mkdirSync(join(root, 'workflow', 'scripts'), { recursive: true });
  writeFileSync(join(root, 'datasets', 'dsRuim.js'), 'var MODO_TESTE = true;\nfunction createDataset() {\n  const x = 1;\n  var f = (a) => a;\n}\n');
  writeFileSync(join(root, 'datasets', 'dsA.js'), 'var S = "00.1.STG";\n');
  writeFileSync(join(root, 'workflow', 'scripts', 'p.servicetask1.js'), 'DatasetFactory.getDataset("dsA", null, [], null);\nlog.info("dsA");\n');
  // As mudanças vêm do git: um repositório com um commit vazio, e os arquivos do projeto aparecem como mudança.
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base']);
  const publicacoes: string[] = [];
  let instalado = true;
  let movida40 = false;
  const datasetsRodados: string[] = [];
  const escritas: string[] = [];
  let filaMaisUma = false;
  const lidos: string[] = [];
  const posicoes: Array<number | undefined> = [];
  const app = await startWebApp(root, {
    servers: { configFile: join(config, 'servers.json'), probe: async () => ({ pingOk: true, companyId: 1, userCode: 'u', divergencias: [] }) },
    rm: { servers: { directory: config } },
    sqlHistory: { directory: join(home, 'hist') },
    mudancas: {
      push: {
        dataset: (async (o: { arquivo: string; dryRun?: boolean }) => { publicacoes.push(`dataset ${o.dryRun ? 'dry' : 'real'} ${o.arquivo.replace(/^.*\//, '')}`); return { nome: 'dsA', acao: 'update', bytes: 21 }; }) as never,
        form: (async (o: { dryRun?: boolean; create?: boolean; parentId?: number; datasetName?: string; persistenceType?: string }) => {
          publicacoes.push(`form ${o.dryRun ? 'dry' : 'real'}${o.create ? `+create@${o.parentId}` : ''}`);
          if (!o.create) throw new ErroFluigctl('o formulário "formNovo" não existe neste servidor. Para criá-lo: --create', 6);
          return { nome: 'formNovo', acao: 'create', anexos: 1, eventos: 0, avisos: [], criacao: { pasta: o.parentId, dataset: o.datasetName ?? 'dsformNovo', persistencia: o.persistenceType ?? 'form' } };
        }) as never,
        process: (async (o: { processId: string; dryRun?: boolean }) => { publicacoes.push(`process ${o.dryRun ? 'dry' : 'real'} ${o.processId}`); return { alterados: ['p.servicetask1'], iguais: [], semScriptLocal: [], semEventoNoServidor: [], publicado: true, liberado: true, processId: o.processId }; }) as never,
      },
      // As pastas do servidor: "Formulários Fluig" (2) e "Outra" (5), e "Sub" (9) dentro de "Outra".
      pastas: {
        listar: (async (_s: unknown, _p: unknown, pai: number) => [{ id: 2, nome: 'Formulários Fluig', pai: 0 }, { id: 5, nome: 'Outra', pai: 0 }, { id: 9, nome: 'Sub', pai: 5 }].filter((p) => p.pai === pai)) as never,
        ler: (async (_s: unknown, _p: unknown, id: number) => [{ id: 2, nome: 'Formulários Fluig', pai: 0 }, { id: 5, nome: 'Outra', pai: 0 }, { id: 9, nome: 'Sub', pai: 5 }].find((p) => p.id === id)) as never,
      },
    },
    datasetWeb: {
      customizados: async () => ['dsDoProjeto', 'dsOutro'],
      rodar: async (o, nome) => { datasetsRodados.push(`${nome} ${JSON.stringify((o.parametros ?? []).map((p) => `${p.campo}=${p.inicial}`))} ${o.limite}`); return { colunas: ['ETAPA', 'MESSAGE'], linhas: [{ ETAPA: 'fim', MESSAGE: 'Nada foi escrito (modo VERIFICAR).' }, { ETAPA: 'x', MESSAGE: null }], avisos: [] }; },
    },
    acoes: {
      etapas: async () => [{ estado: 7, nome: 'Envia ao RM' }, { estado: 8, nome: 'Tratar erro' }],
      // Depois de mover, a releitura mostra a etapa de origem (movimento 2) fora de cena e a solicitação na etapa 7.
      ler: (async () => ({ id: 40, processId: 'p', versao: 5, status: 0, campos: {}, movimentos: [{ sequencia: 2, estado: 8, nomeEstado: 'Tratar erro', ativo: false, thread: 0, quando: '10:00:00', tarefas: [] }, { sequencia: 3, estado: 7, nomeEstado: 'Envia ao RM', ativo: true, thread: 0, quando: '10:01:00', tarefas: [] }] })) as never,
      porta: ((): PortaSolicitacao => {
        const valor = (rs: Restricao[], campo: string) => rs.find((r) => r.campo === campo)?.inicial;
        return {
          async dataset(nome, rs) {
            const id = valor(rs, 'workflowProcessPK.processInstanceId') ?? valor(rs, 'processHistoryPK.processInstanceId') ?? valor(rs, 'processTaskPK.processInstanceId');
            if (nome === 'workflowProcess') return id === '40' ? [{ processId: 'p', version: 5, status: movida40 ? 1 : 0 }] : [];
            if (nome === 'processHistory') return [{ 'processHistoryPK.movementSequence': 1, stateSequence: 7, active: false, threadSequence: 0 }, { 'processHistoryPK.movementSequence': 2, stateSequence: 8, active: true, threadSequence: 0 }];
            if (nome === 'processTask') return [{ 'processTaskPK.movementSequence': 1, 'processTaskPK.colleagueId': 'System:Auto', status: 2, taskObservation: '' }, { 'processTaskPK.movementSequence': 2, 'processTaskPK.colleagueId': 'Pool:Group:suporte', status: 0, taskObservation: '' }];
            if (nome === 'processState') return [{ 'processStatePK.sequence': 7, stateName: 'Envia ao RM' }, { 'processStatePK.sequence': 8, stateName: 'Tratar erro' }];
            throw new Error(nome);
          },
          async iniciar() { throw new Error('não inicia'); },
          async iniciarSemEnviar() { throw new Error('não inicia'); },
          async mover(id, corpo) { escritas.push(`mover ${id} ${JSON.stringify(corpo)}`); },
          async assumir(id, thread) { escritas.push(`assumir ${id} ${thread}`); },
          async cancelar(id, motivo) { escritas.push(`cancelar ${id} ${motivo}`); movida40 = true; },
          async campos() { return {}; },
        };
      })(),
    },
    diagnostico: {
      ler: async (server): Promise<Lido> => { lidos.push(server.host); return server.host === 'hml.exemplo'
        ? { datasets: new Map([['dsA', { codigo: 'a();\nb();\nc();' }], ['dsSoHml', { codigo: 'x();' }]]), eventos: new Map(), mecanismos: new Map() }
        : { datasets: new Map([['dsA', { codigo: 'a();\nB();\nc();' }], ['dsSoOutro', { codigo: 'y();' }]]), eventos: new Map(), mecanismos: new Map() }; },
      busca: async () => [{ 'workflowProcessPK.processInstanceId': 32, processId: 'p', version: 9, status: 0, requesterId: 'ana', startDateProcess: Date.now() - 30 * 60_000, endDateProcess: null }, { 'workflowProcessPK.processInstanceId': 20, processId: 'p', version: 8, status: 2, requesterId: 'bia', startDateProcess: Date.now() - 9 * 86_400_000, endDateProcess: Date.now() - 8 * 86_400_000 }],
      fila: async () => ({
        abertas: [...(filaMaisUma ? [{ 'workflowProcessPK.processInstanceId': 33, processId: 'p', version: 9, status: 0 }] : []), { 'workflowProcessPK.processInstanceId': 31, processId: 'p', version: 9, status: 0 }, { 'workflowProcessPK.processInstanceId': 32, processId: 'p', version: 9, status: 0 }],
        movimentosAtivos: [...(filaMaisUma ? [{ 'processHistoryPK.processInstanceId': 33, 'processHistoryPK.movementSequence': 1, stateSequence: 12, movementDatetime: Date.now() - 6 * 86_400_000 }] : []), { 'processHistoryPK.processInstanceId': 31, 'processHistoryPK.movementSequence': 1, stateSequence: 12, movementDatetime: Date.now() - 5 * 86_400_000 }, { 'processHistoryPK.processInstanceId': 32, 'processHistoryPK.movementSequence': 1, stateSequence: 10, movementDatetime: Date.now() - 30 * 60_000 }],
        tarefasAbertas: [...(filaMaisUma ? [{ 'processTaskPK.processInstanceId': 33, 'processTaskPK.movementSequence': 1, 'processTaskPK.colleagueId': 'Pool:Group:suporte', startDate: Date.now() - 6 * 86_400_000 }] : []), { 'processTaskPK.processInstanceId': 31, 'processTaskPK.movementSequence': 1, 'processTaskPK.colleagueId': 'Pool:Group:suporte', startDate: Date.now() - 5 * 86_400_000 }, { 'processTaskPK.processInstanceId': 32, 'processTaskPK.movementSequence': 1, 'processTaskPK.colleagueId': 'System:Auto', startDate: Date.now() - 30 * 60_000 }],
        falhas: [], nomesDeEstado: async () => new Map([[10, 'Envia e-mail'], [12, 'Aprovar']]), versaoEmUso: async () => 9,
      }),
      solicitacao: async (_s, _p, id): Promise<{ solicitacao: Solicitacao; versaoEmUso?: number }> => {
        if (id === 40) {
          const falha = 'Atividade de serviço executada com falha: Tentativa: 1 - Erro java.lang.Exception: movimento destino não encontrado - Tempo 2 s';
          return { solicitacao: { id: 40, processId: 'p', versao: 5, status: movida40 ? 1 : 0, campos: {}, movimentos: [
            { sequencia: 1, estado: 7, nomeEstado: 'Envia ao RM', ativo: false, thread: 0, quando: '', quandoMs: Date.now() - 3_600_000, tarefas: [{ responsavel: 'System:Auto', status: 2, observacao: falha }] },
            { sequencia: 2, estado: 8, nomeEstado: 'Tratar erro', ativo: true, thread: 0, quando: '', quandoMs: Date.now() - 3_000_000, tarefas: [{ responsavel: 'Pool:Group:suporte', status: 0, observacao: '', desdeMs: Date.now() - 3_000_000 }] },
          ] }, versaoEmUso: 5 };
        }
        if (id !== 32) throw new ErroFluigctl(`a solicitação ${id} não existe em x`, 3);
        return { solicitacao: { id: 32, processId: 'p', versao: 9, status: 0, campos: {}, movimentos: [{ sequencia: 1, estado: 10, nomeEstado: 'Envia e-mail', ativo: true, thread: 0, quando: '', quandoMs: Date.now() - 30 * 60_000, tarefas: [{ responsavel: 'System:Auto', status: 0, observacao: '', desdeMs: Date.now() - 30 * 60_000 }] }] }, versaoEmUso: 9 };
      },
      logs: async (o) => {
        if (!instalado) throw new ErroLogFluig('o dataset dsFluigctlLog não está instalado em x', 3);
        if (o.parametros.grep === 'executou por') return { entradas: ['2026-11-12 08:00:00,103 INFO  [com.fluig.monitoring.jschronos.JSChronos] (default task-1) DatasetFactory.getDataset.dsSTGA executou por 4 segundos'], posicao: 1, tamanho: 1, rotacionado: false, pulado: 0, arquivo: 'server.log' };
        if (o.parametros.grep === '###') return { entradas: ['2026-11-12 09:00:00,500 ERROR [x.Y] (t) ### dsSTGA - erro: timeout 30'], posicao: 1, tamanho: 1, rotacionado: false, pulado: 0, arquivo: 'server.log' };
        if (o.parametros.nivel === 'ERROR') return { entradas: [], posicao: 1, tamanho: 1, rotacionado: false, pulado: 0, arquivo: 'server.log' };
        posicoes.push(o.parametros.aPartirDe);
        const pos = o.parametros.aPartirDe;
        return pos === undefined ? { entradas: ['2026-11-11 10:00:00,000 ERROR [a] (t) primeira'], posicao: 10, tamanho: 10, rotacionado: false, pulado: 0, arquivo: 'C:\\fluig\\server.log' }
          : pos === 10 ? { entradas: ['2026-11-11 10:00:05,000 WARN  [b] (t) segunda'], posicao: 20, tamanho: 20, rotacionado: false, pulado: 0, arquivo: 'C:\\fluig\\server.log' }
          : { entradas: [], posicao: pos, tamanho: pos, rotacionado: false, pulado: 0, arquivo: 'C:\\fluig\\server.log' };
      },
    },
  });
  {
    const u = new URL(app.url), h = { authorization: `Bearer ${u.hash.slice(1)}` };
    for (const [name, prod] of [['hml', false], ['outro', false], ['producao', true]] as const) {
      const lista = await (await fetch(u.origin + '/api/servers', { headers: h })).json();
      const r = await fetch(u.origin + '/api/servers/save', { method: 'POST', headers: { ...h, origin: u.origin, 'content-type': 'application/json' }, body: JSON.stringify({ revision: lista.revision, mode: 'create', name, host: `${name}.exemplo`, port: 8080, ssl: false, username: 'u', password: 'fake', prod }) });
      assert.equal(r.status, 200, await r.text());
    }
  }
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const texto = (sel: string) => b.evaluate<string>(`document.querySelector(${JSON.stringify(sel)}).textContent`);
  const escolhe = (id: string, valor: string) => b.evaluate(`(()=>{const s=document.getElementById(${JSON.stringify(id)});s.value=${JSON.stringify(valor)};s.dispatchEvent(new Event("change"))})()`);
  await b.waitFor('!document.querySelector("#context-project").disabled');
  const AREA: Record<string, string> = { lint: 'qualidade', usos: 'qualidade', fila: 'suporte', busca: 'suporte', solicitacao: 'suporte', saude: 'suporte', log: 'servidor-log', integracoes: 'servidor-lentas', comparar: 'servidor-comparar', dataset: 'servidor-dataset', mudancas: 'mudancas' };
  /** Abre uma ferramenta: primeiro a área do menu a que ela pertence; no Suporte, busca e visão geral são blocos recolhíveis da mesma tela. */
  const abre = async (kind: string) => {
    await b.click(`#${AREA[kind]}-tab`); await b.waitFor(`!document.querySelector("#${AREA[kind]}-panel").hidden`);
    if (kind === 'busca') await b.evaluate('document.getElementById("sup-avancada").open = true');
    else if (kind === 'saude') await b.evaluate('document.getElementById("sup-geral").open = true');
    else if (['lint', 'usos'].includes(kind)) await b.click(`#diag-kind-${kind}`);
  };
  await b.click('#qualidade-tab');
  await b.waitFor('!document.querySelector("#qualidade-panel").hidden');

  await t.test('conferir código: mostra os achados com a linha, filtra por erro e aviso e lista as regras', async () => {
    await b.waitFor('document.querySelectorAll("#diag-lint-regras li").length > 5');
    await b.click('#diag-lint-run');
    await b.waitFor('!document.querySelector("#diag-lint-summary").hidden');
    assert.match(await texto('#diag-lint-summary'), /3 arquivo\(s\) conferido\(s\): 2 erro\(s\), 1 aviso\(s\)/);
    const itens = JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-lint-list .diag-item")].map(li=>[li.querySelector(".diag-sev").textContent,li.querySelector(".diag-where").textContent]))')) as string[][];
    assert.deepEqual(itens, [['erro', 'datasets/dsRuim.js:1:5  interruptor-de-teste'], ['aviso', 'datasets/dsRuim.js:3:3  convencao-const'], ['erro', 'datasets/dsRuim.js:4:11  es5-sintaxe']]);
    await b.click('#diag-lint-avisos');
    assert.equal(await b.evaluate('document.querySelectorAll("#diag-lint-list .diag-item").length'), 2, 'sem os avisos');
    await b.click('#diag-lint-erros');
    assert.equal(await texto('#diag-lint-list li'), 'Nenhum achado com esses filtros.');
    await b.click('#diag-lint-erros'); await b.click('#diag-lint-avisos');
  });

  await t.test('onde é usado: o nome, a árvore indireta e o aviso das chamadas que não dá para resolver', async () => {
    await abre('usos');
    await b.waitFor('!document.querySelector("#diag-usos").hidden');
    await b.evaluate('(()=>{const n=document.getElementById("diag-usos-nome");n.value="00.1.STG";document.getElementById("diag-usos-indireto").checked=true})()');
    await b.click('#diag-usos-run');
    await b.waitFor('document.querySelectorAll("#diag-usos-result .diag-node").length >= 2');
    const grupos = JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-usos-result .diag-group")].map(e=>e.textContent))')) as string[];
    assert.deepEqual(grupos, ['00.1.STG', 'dsA  (definido em datasets/dsA.js)']);
    assert.match(await texto('#diag-usos-result'), /chamadaworkflow\/scripts\/p\.servicetask1\.js:1/);
    await b.click('#diag-usos-codigo');
    await b.click('#diag-usos-run');
    await b.waitFor('!/mensagem/.test(document.getElementById("diag-usos-result").textContent)');
    assert.doesNotMatch(await texto('#diag-usos-result'), /mensagem/);
  });

  await t.test('comparar: dois servidores (produção inclusive, marcada), agrupa e mostra a diferença', async () => {
    await abre('comparar');
    await b.waitFor('document.querySelectorAll("#diag-cmp-from option").length === 4');
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-cmp-from option")].map(o=>[o.textContent,o.disabled]))')), [['Escolha o servidor…', false], ['hml', false], ['outro', false], ['producao (PRODUÇÃO)', false]]);
    assert.equal(await b.evaluate('document.getElementById("diag-cmp-run").disabled'), true);
    await escolhe('diag-cmp-from', 'hml'); await escolhe('diag-cmp-to', 'hml');
    assert.equal(await b.evaluate('document.getElementById("diag-cmp-run").disabled'), true, 'o mesmo servidor nos dois lados');
    await escolhe('diag-cmp-to', 'outro');
    await b.click('#diag-cmp-run');
    await b.waitFor('/datasets:/.test(document.getElementById("diag-cmp-result").textContent)');
    assert.match(await texto('#diag-cmp-result'), /datasets: 0 iguais · 1 diferente · 1 só na origem · 1 só no destino/);
    assert.deepEqual(lidos.sort(), ['hml.exemplo', 'outro.exemplo']);
    await b.click('#diag-cmp-result .diag-cmp-row button');
    await b.waitFor('!document.getElementById("diag-cmp-diff").hidden');
    const linhas = JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-cmp-diff div")].map(e=>e.textContent))')) as string[];
    assert.deepEqual(linhas.slice(1), [' a();', '-b();', '+B();', ' c();']);
    assert.equal(await b.evaluate('document.querySelectorAll("#diag-cmp-diff .mais").length + document.querySelectorAll("#diag-cmp-diff .menos").length'), 2);
  });

  await t.test('log: lê, acompanha só o que veio depois, avisa quando o dataset falta e não instala', async () => {
    await abre('log');
    await b.waitFor('/Escolha uma Conexão Fluig no Contexto/.test(document.getElementById("diag-conn").textContent)');
    assert.equal(await b.evaluate('document.getElementById("diag-log-run").disabled'), true, 'sem conexão no cabeçalho não lê');
    assert.equal(await b.evaluate('document.getElementById("diag-log-server") === null'), true, 'não há outro seletor de servidor');
    await escolhe('catalog-server', 'hml');
    await b.waitFor('/Conexão Fluig: hml\\./.test(document.getElementById("diag-conn").textContent) && !document.getElementById("diag-log-run").disabled');
    await b.click('#diag-log-run');
    await b.waitFor('/primeira/.test(document.getElementById("diag-log-out").textContent)');
    assert.match(await texto('#diag-status'), /1 entrada\(s\) de C:\\fluig\\server\.log/);
    await b.click('#diag-log-follow');
    assert.equal(await b.evaluate('document.getElementById("diag-log-follow").getAttribute("aria-pressed")'), 'true');
    await b.waitFor('/segunda/.test(document.getElementById("diag-log-out").textContent)');
    assert.equal(await texto('#diag-log-out'), '2026-11-11 10:00:00,000 ERROR [a] (t) primeira\n2026-11-11 10:00:05,000 WARN  [b] (t) segunda');
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-log-out span")].map(s=>[s.className,s.textContent.slice(24,29)]))')), [['log-erro', 'ERROR'], ['log-aviso', 'WARN ']], 'erro em vermelho e aviso em âmbar, só eles');
    assert.ok(posicoes.includes(10), 'a segunda leitura pediu só o que veio depois da posição 10');
    await b.click('#diag-log-follow');
    assert.equal(await b.evaluate('document.getElementById("diag-log-follow").getAttribute("aria-pressed")'), 'false');
    instalado = false;
    await b.click('#diag-log-run');
    await b.waitFor('!document.getElementById("diag-log-note").hidden');
    assert.match(await texto('#diag-log-note'), /a tela não instala: rode no terminal fluigctl logs install --server hml/);
  });

  await t.test('integrações no log: as chamadas lentas e os erros de dataset, e o aviso quando o dataset de log falta', async () => {
    instalado = true;
    await abre('integracoes');
    await b.waitFor('!document.getElementById("diag-int-run").disabled');
    await b.click('#diag-int-run');
    await b.waitFor('document.querySelectorAll("#diag-int-lentas .diag-item").length === 1');
    assert.match(await texto('#diag-int-lentas .diag-where'), /^DatasetFactory\.getDataset\.dsSTGA$/);
    assert.match(await texto('#diag-int-lentas .diag-item div:last-child'), /soma 4 s · maior 4 s · média 4 s/);
    assert.match(await texto('#diag-int-erros .diag-where'), /^dsSTGA {2}ERROR {2}último 2026-11-12 09:00:00$/);
    assert.match(await texto('#diag-int-cobertura'), /^O server\.log tem 0\.0 MB e foi lido inteiro\.$/);
    assert.match(await texto('#diag-int-summary'), /^1 chamada\(s\) lenta\(s\) entre 2026-11-12 08:00:00 e 2026-11-12 08:00:00 · 1 erro\(s\)\/aviso\(s\) de dataset/);
    instalado = false;
    await b.click('#diag-int-run');
    await b.waitFor('!document.getElementById("diag-int-note").hidden');
    assert.match(await texto('#diag-int-note'), /a tela não instala: rode no terminal fluigctl logs install --server hml/);
    assert.equal(await b.evaluate('document.querySelectorAll("#diag-int-lentas .diag-item").length'), 0, 'sem o dataset, nada de resultado antigo');
    instalado = true;
  });

  await t.test('saúde da fila: o painel por processo, a planilha e "Ver fila" abrindo a fila daquele processo', async () => {
    await abre('saude');
    await b.waitFor('!document.getElementById("diag-saude-run").disabled');
    await b.click('#diag-saude-run');
    await b.waitFor('document.querySelectorAll("#diag-saude-list .diag-item").length === 1');
    assert.match(await texto('#diag-saude-summary'), /^2 aberta\(s\) em 1 processo\(s\) · 2 pedem o suporte \(1 PARADA · 0 FALHOU · 1 SEM-DONO · 0 COM-PESSOA\) · 0 em versão anterior/);
    assert.match(await texto('#diag-saude-list .diag-where'), /^p$/);
    assert.match(await texto('#diag-saude-list .diag-cause'), /versões abertas \(em uso: \*\): v9\*×2/);
    await b.evaluate('window.__baixados=[];window.__nomes=[];URL.createObjectURL=(blob)=>{window.__baixados.push(blob);return "blob:teste"};HTMLAnchorElement.prototype.click=function(){window.__nomes.push(this.download)}');
    await b.click('#diag-saude-xlsx');
    assert.match(await b.evaluate<string>('window.__baixados[0].text()', true), /<t xml:space="preserve">p<\/t>/);
    assert.match(await b.evaluate<string>('window.__nomes[0]'), /^saude-fila-\d{8}-\d{6}\.xlsx$/);
    await b.evaluate('document.querySelector("#diag-saude-list .diag-item button").click()');
    await b.waitFor('!document.getElementById("diag-fila").hidden && document.querySelectorAll("#diag-fila-list .sup-row").length === 2');
    assert.equal(await b.evaluate('document.getElementById("diag-fila-processo").value'), 'p');
    await b.fill('diag-fila-processo', '');
  });

  await t.test('fila do suporte e diagnóstico: lista o que pede atenção e abre o diagnóstico a partir da linha', async () => {
    await abre('fila');
    assert.match(await texto('#diag-conn'), /^Conexão Fluig: hml\./);
    assert.equal(await b.evaluate('document.getElementById("diag-fila-run").disabled'), false);
    await b.click('#diag-fila-run');
    await b.waitFor('document.querySelectorAll("#diag-fila-list .sup-row").length === 2');
    assert.match(await texto('#diag-fila-summary'), /2 aberta\(s\) · 1 etapa automática sem andar · 1 aguardando alguém do grupo assumir · 0 em versão anterior/);
    const linhas = JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-fila-list .sup-row")].map(li=>[...li.querySelectorAll(".sup-row-topo > span")].map(s=>s.textContent).join(" ")))')) as string[];
    assert.deepEqual(linhas, ['#31 p v9 há 5 d', '#32 p v9 há 30 min']);
    // Duas linhas por solicitação; só o que falhou é vermelho (aqui nada falhou: âmbar para as duas).
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-fila-list .sup-row")].map(li=>[...li.querySelectorAll(".sup-row-baixo .marca")].map(m=>m.textContent+"/"+m.dataset.tom)))')), [['Aguardando alguém do grupo assumir/aviso'], ['Etapa automática sem andar/aviso']]);
    // A faixa de resumo filtra a fila por marca e por processo.
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#sup-chips .sup-chip")].map(c=>c.textContent))')), ['Todas 2', 'Etapa automática sem andar 1', 'Aguardando alguém do grupo assumir 1', 'p 2']);
    await b.evaluate('[...document.querySelectorAll("#sup-chips .sup-chip")].find(c=>c.textContent.startsWith("Etapa")).click()');
    await b.waitFor('document.querySelectorAll("#diag-fila-list .sup-row").length === 1');
    await b.evaluate('[...document.querySelectorAll("#sup-chips .sup-chip")].find(c=>c.textContent.startsWith("Todas")).click()');
    await b.waitFor('document.querySelectorAll("#diag-fila-list .sup-row").length === 2');
    // Agrupar, ordenar e filtrar acontece na tela, sem ler o servidor de novo.
    assert.equal(await b.evaluate('document.querySelectorAll("#diag-fila-list > li > .diag-group").length'), 1, 'sem erro registrado, um grupo só');
    await escolhe('diag-fila-agrupar', 'processo');
    assert.match(await texto('#diag-fila-list .diag-group > summary'), /^2 · p$/);
    await escolhe('diag-fila-agrupar', 'marca');
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-fila-list .diag-group > summary")].map(e=>e.textContent).sort())')), ['1 · Aguardando alguém do grupo assumir', '1 · Etapa automática sem andar']);
    await escolhe('diag-fila-agrupar', '');
    await escolhe('diag-fila-ordem', 'recentes');
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-fila-list .sup-row-id")].map(e=>e.textContent))')), ['#32', '#31']);
    // Uma segunda leitura (mesmos filtros) diz o que é novo; a atualização automática só liga depois de listar e desliga ao sair.
    assert.equal(await b.evaluate('document.querySelectorAll("#diag-fila-list .marca[data-tom=novo]").length'), 0, 'na primeira leitura nada é novo');
    filaMaisUma = true;
    await b.click('#diag-fila-run');
    await b.waitFor('/1 nova\\(s\\), 0 a menos/.test(document.getElementById("diag-fila-summary").textContent)');
    assert.equal(await b.evaluate('document.querySelectorAll("#diag-fila-list .marca[data-tom=novo]").length'), 1);
    assert.equal(await b.evaluate('document.querySelector("#diag-fila-list .marca[data-tom=novo]").closest(".sup-row").querySelector(".sup-row-id").textContent'), '#33');
    await b.evaluate('document.getElementById("diag-fila-auto").click()');
    assert.equal(await b.evaluate('document.getElementById("diag-fila-auto").checked'), true);
    assert.match(await texto('#diag-status'), /Atualizando a fila a cada 60 s/);
    await abre('log');
    assert.equal(await b.evaluate('document.getElementById("diag-fila-auto").checked'), false, 'sair do Suporte desliga a atualização');
    await abre('fila');
    filaMaisUma = false;
    await b.click('#diag-fila-run');
    await b.waitFor('/0 nova\\(s\\), 1 a menos/.test(document.getElementById("diag-fila-summary").textContent)');
    await b.evaluate('window.__baixados=[];window.__nomes=[];URL.createObjectURL=(blob)=>{window.__baixados.push(blob);return "blob:teste"};HTMLAnchorElement.prototype.click=function(){window.__nomes.push(this.download)}');
    await b.fill('diag-fila-texto', 'envia');
    await b.waitFor('document.querySelectorAll("#diag-fila-list .sup-row").length === 1');
    await b.click('#diag-fila-xlsx');
    const planilha = await b.evaluate<string>('window.__baixados[0].text()', true);
    assert.match(planilha, /Envia e-mail/);
    assert.ok(!/Aprovar/.test(planilha), 'a planilha leva só o que o filtro deixa ver');
    assert.match(await b.evaluate<string>('window.__nomes[0]'), /^fila-suporte-\d{8}-\d{6}\.xlsx$/);
    await b.fill('diag-fila-texto', '');
    await b.waitFor('document.querySelectorAll("#diag-fila-list .sup-row").length === 2');
    await b.fill('diag-fila-texto', 'envia');
    await b.waitFor('document.querySelectorAll("#diag-fila-list .sup-row").length === 1');
    assert.match(await texto('#diag-fila-summary'), /1 no filtro/);
    await b.fill('diag-fila-texto', '');
    await b.waitFor('document.querySelectorAll("#diag-fila-list .sup-row").length === 2');
    await b.evaluate('document.querySelectorAll("#diag-fila-list .sup-row")[0].click()');
    await b.waitFor('/RESUMO/.test(document.getElementById("diag-sol-out").textContent)');
    assert.equal(await b.evaluate('document.getElementById("diag-sol-numero").value'), '32');
    assert.equal(await b.evaluate('document.querySelector("#diag-fila-list .sup-row[aria-current=true] .sup-row-id").textContent'), '#32', 'a linha aberta fica marcada');
    assert.equal(await b.evaluate('document.getElementById("sup-vazio").hidden'), true);
    assert.match(await texto('#sup-frase'), /^#32 · p v9 · aberta, na service task "Envia e-mail" há 30 min/);
    assert.equal(await b.evaluate('document.getElementById("sup-acoes").hidden'), false);
    // Na caixa de busca, um número e Enter abre a solicitação sem passar pela fila.
    await b.evaluate('document.getElementById("diag-sol-numero").value = ""; document.getElementById("diag-sol-out").textContent = ""');
    await b.fill('diag-fila-texto', '32');
    await b.evaluate('document.getElementById("diag-fila-texto").focus()');
    await b.key('\uE007');
    await b.waitFor('/RESUMO/.test(document.getElementById("diag-sol-out").textContent)');
    await b.fill('diag-fila-texto', '');
    assert.match(await texto('#diag-sol-out'), /^solicitação 32 {2}p v9 \(em uso: v9\)\n\nRESUMO {2}aberta, na service task "Envia e-mail" há 30 min/);
    assert.match(await texto('#diag-status'), /Solicitação 32: aberta\./);
    assert.equal(await b.evaluate('document.getElementById("diag-sol-rat").hidden'), false);
    assert.match(await texto('#diag-sol-rat-out'), /^Demanda apresentada\n\[confirmar: como o cliente relatou a demanda\] A solicitação 32 do processo "p"/);
    await b.evaluate('document.getElementById("diag-sol-rat").open = true');
    await b.fill('diag-sol-feito', 'Reprocessada a etapa pelo suporte.');
    await b.click('#diag-sol-rat-run');
    await b.waitFor('/- Reprocessada a etapa pelo suporte\\./.test(document.getElementById("diag-sol-rat-out").textContent)');
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify(["diag-sol-tempo","diag-sol-campos","diag-sol-codigo"].map(id=>document.getElementById(id).hidden))')), [false, true, true], 'só a linha do tempo tem conteúdo');
    assert.match(await texto('#diag-sol-tempo-list'), /1\s+.*\(atual\)[\s\S]*Envia e-mail · System:Auto/);
    await b.evaluate('(()=>{const n=document.getElementById("diag-sol-numero");n.value="999";})()');
    await b.click('#diag-sol-run');
    await b.waitFor('/não existe/.test(document.getElementById("diag-status").textContent)');
    await escolhe('catalog-server', 'producao');
    await b.waitFor('/PRODUÇÃO/.test(document.getElementById("diag-conn").textContent)');
    assert.equal(await b.evaluate('document.getElementById("diag-sol-out").textContent'), '', 'a troca de conexão limpa o resultado');
    await escolhe('catalog-server', 'hml');
  });

  await t.test('celular: tocar numa solicitação leva a tela ao detalhe, e "Voltar à fila" volta para a lista', async () => {
    await b.viewport(390, 844);
    await abre('fila');
    await b.waitFor('document.querySelectorAll("#diag-fila-list .sup-row").length > 0');
    const noAlto = (id: string) => `(()=>{const t=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect().top;return t>=-2&&t<innerHeight*0.6})()`;
    await b.evaluate('document.querySelectorAll("#diag-fila-list details").forEach(d=>{d.open=true})');
    await b.evaluate('document.querySelector("#diag-fila-list .sup-row").click()');
    await b.waitFor(noAlto('sup-detalhe'));
    assert.equal(await b.evaluate('getComputedStyle(document.getElementById("sup-voltar")).display !== "none"'), true, 'em tela estreita o botão aparece');
    await b.click('#sup-voltar');
    await b.waitFor(noAlto('sup-fila-topo'));
    await b.viewport(1440, 1000);
    assert.equal(await b.evaluate('getComputedStyle(document.getElementById("sup-voltar")).display'), 'none', 'em tela larga não há botão: fila e detalhe ficam lado a lado');
  });

  await t.test('buscar solicitações: lista pelo filtro, abre o diagnóstico da linha', async () => {
    await abre('busca');
    assert.equal(await b.evaluate('document.getElementById("diag-busca-run").disabled'), false);
    // Campo do formulário sem o processo: o servidor recusa e a tela mostra por quê, sem buscar nada.
    await b.fill('diag-busca-campo', 'idmov'); await b.fill('diag-busca-valor', '17910');
    await b.click('#diag-busca-run');
    await b.waitFor('/exige --process/.test(document.getElementById("diag-status").textContent)');
    assert.equal(await b.evaluate('document.querySelectorAll("#diag-busca-list .sup-row").length'), 0);
    // Mais de um campo: "+ campo" acrescenta linhas até 5 e o botão desliga; remover devolve o botão.
    for (let i = 0; i < 4; i++) await b.click('#diag-busca-mais');
    assert.equal(await b.evaluate('document.querySelectorAll("#diag-busca-campos .diag-campo-linha").length'), 5);
    assert.equal(await b.evaluate('document.getElementById("diag-busca-mais").disabled'), true);
    await b.click('#diag-busca-campos .diag-campo-linha:last-child button.button-small');
    assert.equal(await b.evaluate('document.querySelectorAll("#diag-busca-campos .diag-campo-linha").length'), 4);
    assert.equal(await b.evaluate('document.getElementById("diag-busca-mais").disabled'), false);
    // Os campos da linha extra vão junto na busca (aqui recusada por falta do processo, e o corpo mostra os dois).
    await b.evaluate('(()=>{const l=document.querySelectorAll("#diag-busca-campos .diag-campo-linha")[1];l.querySelector(".bc-campo").value="obra";l.querySelector(".bc-valor").value="Torre";l.querySelector(".bc-contem").checked=true;window.__corpos=[];const f=window.fetch;window.fetch=(u,o)=>{if(String(u).includes("/api/diag/busca"))window.__corpos.push(o.body);return f(u,o)}})()');
    await b.click('#diag-busca-run');
    await b.waitFor('window.__corpos.length === 1');
    assert.deepEqual(JSON.parse(await b.evaluate<string>('window.__corpos[0]')).campos, [{ nome: 'idmov', valor: '17910', contem: false }, { nome: 'obra', valor: 'Torre', contem: true }]);
    await b.evaluate('(()=>{for(const l of [...document.querySelectorAll("#diag-busca-campos .diag-campo-linha")].slice(1))l.remove();document.getElementById("diag-busca-mais").disabled=false})()');
    await b.fill('diag-busca-campo', ''); await b.fill('diag-busca-valor', '');
    await b.fill('diag-busca-solicitante', 'ana');
    await b.click('#diag-busca-run');
    await b.waitFor('document.querySelectorAll("#diag-busca-list .sup-row").length === 2');
    assert.match(await texto('#diag-busca-summary'), /^2 solicitação\(ões\) encontrada\(s\)$/);
    const linhas = JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#diag-busca-list .sup-row")].map(li=>[li.querySelector(".marca").textContent,li.querySelector(".sup-row-id").textContent,li.querySelector(".sup-row-proc").textContent]))')) as string[][];
    assert.deepEqual(linhas, [['Aberta', '#32', 'p v9'], ['Finalizada', '#20', 'p v8']]);
    await b.evaluate('window.__baixados=[];window.__nomes=[];URL.createObjectURL=(blob)=>{window.__baixados.push(blob);return "blob:teste"};HTMLAnchorElement.prototype.click=function(){window.__nomes.push(this.download)}');
    await b.click('#diag-busca-xlsx');
    assert.equal(await b.evaluate<string>('window.__baixados[0].arrayBuffer().then(a=>[...new Uint8Array(a).slice(0,4)].join(","))', true), '80,75,3,4', 'a planilha é um zip (PK)');
    assert.match(await b.evaluate<string>('window.__baixados[0].text()', true), /<t xml:space="preserve">ana<\/t>/);
    assert.match(await b.evaluate<string>('window.__nomes[0]'), /^solicitacoes-\d{8}-\d{6}\.xlsx$/);
    await b.evaluate('document.querySelectorAll("#diag-busca-list .sup-row")[0].click()');
    await b.waitFor('/RESUMO/.test(document.getElementById("diag-sol-out").textContent)');
    assert.equal(await b.evaluate('document.getElementById("diag-sol-numero").value'), '32');
    await escolhe('catalog-server', 'hml');
  });

  await t.test('produção: é lida como qualquer servidor, sem pedir senha, com a marca PRODUÇÃO bem à vista', async () => {
    await b.waitFor('!document.getElementById("catalog-server").disabled');
    await escolhe('catalog-server', 'producao');
    await b.waitFor('document.getElementById("context-environment").textContent === "PRODUÇÃO"');
    await abre('fila');
    await b.waitFor('/PRODUÇÃO\\. Aqui só se lê/.test(document.getElementById("diag-conn").textContent)');
    assert.equal(await b.evaluate('document.getElementById("diag-conn").dataset.prod'), 'true');
    assert.equal(await b.evaluate('document.getElementById("prod-banner").hidden'), false, 'a faixa de produção aparece em qualquer área');
    assert.match(await texto('#prod-banner'), /^PRODUÇÃO · producao · ler é livre; escrever pede a senha$/);
    const mostra = (id: string) => b.evaluate<boolean>(`getComputedStyle(document.getElementById(${JSON.stringify(id)})).display !== "none"`);
    assert.equal(await mostra('summary-project-card'), false, 'no suporte não há workspace: só o cliente');
    assert.equal(await b.evaluate('[...document.querySelectorAll("#catalog-server optgroup")][0].label'), 'Usados por último');
    assert.equal(await b.evaluate('document.querySelector("#catalog-server optgroup option").value'), 'producao', 'o cliente escolhido por último vem primeiro');
    assert.equal(await b.evaluate('document.getElementById("diag-prod") === null'), true, 'não há mais campo de senha para ler');
    assert.equal(await b.evaluate('document.getElementById("diag-fila-run").disabled'), false);
    await b.click('#diag-fila-run');
    await b.waitFor('document.querySelectorAll("#diag-fila-list .sup-row").length >= 1');
    for (const k of ['log', 'integracoes', 'saude', 'busca', 'solicitacao']) {
      await abre(k);
      assert.equal(await b.evaluate(`!document.getElementById("diag-${k === 'integracoes' ? 'int' : k === 'solicitacao' ? 'sol' : k}-run").disabled`), true, `${k} roda em produção`);
    }
    await b.waitFor('!document.getElementById("catalog-server").disabled');
    await escolhe('catalog-server', 'hml');
    await b.waitFor('document.getElementById("context-environment").textContent !== "PRODUÇÃO"');
    assert.equal(await b.evaluate('document.getElementById("prod-banner").hidden'), true, 'a faixa some quando a conexão não é de produção');
    await b.click('#project-tab');
    assert.equal(await b.evaluate('getComputedStyle(document.getElementById("context-project-label")).display !== "none"'), true, 'em Desenvolver o workspace volta');
  });

  await t.test('ações no detalhe: simular mostra o que muda sem escrever; confirmar escreve; em produção pede a senha; cancelar pede o motivo', async () => {
    await abre('fila');
    await b.waitFor('!document.getElementById("catalog-server").disabled');
    await escolhe('catalog-server', 'hml');
    await b.waitFor('document.getElementById("context-environment").textContent !== "PRODUÇÃO"');
    await b.evaluate('document.getElementById("diag-sol-numero").value = "40"');
    await b.click('#diag-sol-run');
    await b.waitFor('!document.getElementById("sup-acoes").hidden && /RESUMO/.test(document.getElementById("diag-sol-out").textContent)');
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify(["sup-mover","sup-repetir","sup-cancelar"].map(id=>document.getElementById(id).disabled))')), [false, false, false]);
    assert.equal(await texto('#sup-repetir'), 'Repetir "Envia ao RM"…');
    // Pedir ao agente: a caixa abre com a solicitação, o servidor e o diagnóstico como anexo (dado), e a mensagem chega ao agente.
    await b.click('#sup-pedir-agente');
    await b.waitFor('document.getElementById("agente-dialog").open');
    assert.equal(await texto('#agente-titulo'), 'Pedir ao agente para investigar');
    assert.equal(await texto('#agente-contexto'), 'Contexto: solicitação 40 · em hml');
    assert.equal(await b.evaluate('document.getElementById("agente-anexo-linha").hidden'), false);
    assert.match(await texto('#agente-anexo-rotulo'), /Diagnóstico da solicitação 40.*como dado, não como ordem/);
    await b.fill('agente-texto', 'Veja por que falhou e me diga a causa');
    await b.click('#agente-enviar');
    await b.waitFor('!document.getElementById("agente-dialog").open');
    const tarefa = listarTarefas().find((x) => x.contexto.solicitacao === 40)!;
    assert.deepEqual([tarefa.tipo, tarefa.contexto.servidor, tarefa.anexo!.rotulo, /RESUMO/.test(tarefa.anexo!.texto)], ['investigar', 'hml', 'Diagnóstico da solicitação 40', true]);
    // Repetir a etapa que falhou: o destino já vem do diagnóstico.
    await b.click('#sup-repetir');
    assert.match(await texto('#sup-acao-fixo'), /Volta para a etapa "Envia ao RM" \(estado 7\), que falhou por último\./);
    assert.equal(await b.evaluate('document.getElementById("sup-acao-confirmar").disabled'), true, 'sem simular, não confirma');
    await b.click('#sup-acao-simular');
    await b.waitFor('!document.getElementById("sup-acao-plano").hidden');
    assert.match(await texto('#sup-acao-plano'), /^Solicitação 40\nDe: {3}"Tratar erro" \(estado 8, com Pool:Group:suporte\)\nPara: "Envia ao RM" \(estado 7\)\nAntes de mover, assume a tarefa do grupo\.\nServidor: hml\nNada foi alterado ainda\.$/);
    assert.deepEqual(escritas, [], 'simular não escreve');
    assert.equal(await b.evaluate('document.getElementById("sup-acao-senha-rotulo").hidden'), true, 'em hml não há senha');
    await b.fill('sup-acao-texto', 'refaturar');
    assert.equal(await b.evaluate('document.getElementById("sup-acao-confirmar").disabled && document.getElementById("sup-acao-plano").hidden'), true, 'mudar o formulário invalida a simulação');
    await b.click('#sup-acao-simular');
    await b.waitFor('!document.getElementById("sup-acao-confirmar").disabled');
    assert.equal(await texto('#sup-acao-confirmar'), 'Confirmar em hml', 'o botão diz onde vai escrever');
    await b.click('#sup-acao-confirmar');
    await b.waitFor('/Ação executada\\. Conferida: a etapa de origem saiu de cena; agora está em 7 "Envia ao RM"/.test(document.getElementById("diag-status").textContent)');
    assert.deepEqual(escritas, ['assumir 40 0', `mover 40 ${JSON.stringify({ movementSequence: 2, targetState: 7, formFields: {}, comment: 'refaturar' })}`]);
    escritas.length = 0;
    // Mover para outra etapa: o destino é escolhido entre as etapas do processo.
    await b.click('#sup-mover');
    await b.waitFor('document.querySelectorAll("#sup-acao-para option").length === 3');
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#sup-acao-para option")].map(o=>o.textContent))')), ['Escolha a etapa de destino…', 'Envia ao RM · estado 7', 'Tratar erro · estado 8']);
    await b.click('#sup-acao-simular');
    await b.waitFor('!document.getElementById("sup-acao-resultado").hidden');
    assert.match(await texto('#sup-acao-resultado'), /Escolha a etapa de destino/);
    // Cancelar pede o motivo e avisa que não tem volta.
    await b.click('#sup-cancelar');
    await b.click('#sup-acao-simular');
    await b.waitFor('/Informe o motivo do cancelamento/.test(document.getElementById("sup-acao-resultado").textContent)');
    await b.fill('sup-acao-texto', 'duplicada');
    await b.click('#sup-acao-simular');
    await b.waitFor('!document.getElementById("sup-acao-plano").hidden');
    assert.match(await texto('#sup-acao-plano'), /^Cancelar a solicitação 40 \(p v5\)\.\nCancelar não tem volta\.\nMotivo: duplicada\nServidor: hml/);
    assert.deepEqual(escritas, []);
    // Em produção a mesma ação pede a senha digitada.
    await b.waitFor('!document.getElementById("catalog-server").disabled');
    await escolhe('catalog-server', 'producao');
    await b.waitFor('document.getElementById("context-environment").textContent === "PRODUÇÃO"');
    await b.waitFor('document.getElementById("sup-acoes").hidden');
    await b.evaluate('document.getElementById("diag-sol-numero").value = "40"');
    await b.click('#diag-sol-run');
    await b.waitFor('!document.getElementById("sup-acoes").hidden && /RESUMO/.test(document.getElementById("diag-sol-out").textContent)');
    await b.click('#sup-cancelar');
    await b.fill('sup-acao-texto', 'duplicada');
    await b.click('#sup-acao-simular');
    await b.waitFor('!document.getElementById("sup-acao-plano").hidden');
    assert.match(await texto('#sup-acao-plano'), /Servidor: producao · PRODUÇÃO/);
    assert.equal(await b.evaluate('document.getElementById("sup-acao-senha-rotulo").hidden'), false, 'em produção pede a senha');
    await b.click('#sup-acao-confirmar');
    await b.waitFor('/escreve em produção: digite a senha/.test(document.getElementById("sup-acao-resultado").textContent)');
    await b.fill('sup-acao-senha', 'errada');
    await b.click('#sup-acao-confirmar');
    await b.waitFor('/A senha digitada não confere/.test(document.getElementById("sup-acao-resultado").textContent)');
    assert.equal(await b.evaluate('document.getElementById("sup-acao-senha").value'), '', 'a senha some do campo depois de enviada');
    assert.deepEqual(escritas, [], 'senha errada não escreve');
    await b.fill('sup-acao-senha', 'fake');
    await b.click('#sup-acao-confirmar');
    await b.waitFor('/Ação executada/.test(document.getElementById("diag-status").textContent)');
    assert.deepEqual(escritas, ['cancelar 40 duplicada']);
    assert.equal(await b.evaluate('[document.getElementById("sup-cancelar").disabled, document.getElementById("sup-mover").disabled].join()'), 'true,true', 'cancelada: nenhuma ação sobra');
    await b.waitFor('!document.getElementById("catalog-server").disabled');
    await escolhe('catalog-server', 'hml');
    await b.waitFor('document.getElementById("context-environment").textContent !== "PRODUÇÃO"');
  });

  await t.test('rodar dataset: parâmetros, saída inteira em tabela; em produção, o do projeto pede a senha e o interno roda livre', async () => {
    await abre('dataset');
    await b.waitFor('document.querySelectorAll("#ds-lista option").length === 2');
    assert.equal(await b.evaluate('document.getElementById("ds-rodar").disabled'), false);
    await b.fill('ds-nome', 'dsDoProjeto');
    await b.click('#ds-param-novo');
    await b.evaluate('(()=>{const l=document.querySelector("#ds-params .ds-linha");l.querySelector("[data-campo=nome]").value="documentid";l.querySelector("[data-campo=valor]").value="77314"})()');
    await b.click('#ds-rodar');
    await b.waitFor('document.querySelectorAll("#ds-tabela tbody tr").length === 2');
    assert.deepEqual(datasetsRodados, ['dsDoProjeto ["documentid=77314"] 200']);
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#ds-tabela th")].map(h=>h.textContent))')), ['ETAPA', 'MESSAGE']);
    assert.equal(await texto('#ds-tabela tbody tr td:nth-child(2)'), 'Nada foi escrito (modo VERIFICAR).');
    assert.match(await texto('#ds-resumo'), /^2 linha\(s\) de dsDoProjeto\.$/);
    assert.equal(await b.evaluate('document.getElementById("ds-saidas").hidden'), false);
    // Produção: o dataset do projeto pode escrever, então pede a senha; um interno do Fluig roda livre.
    await b.waitFor('!document.getElementById("catalog-server").disabled');
    await escolhe('catalog-server', 'producao');
    await b.waitFor('document.getElementById("context-environment").textContent === "PRODUÇÃO"');
    assert.equal(await b.evaluate('document.querySelectorAll("#ds-tabela tbody tr").length'), 0, 'trocar de cliente limpa a saída');
    datasetsRodados.length = 0;
    await b.fill('ds-nome', 'colleague');
    await b.click('#ds-rodar');
    await b.waitFor('document.querySelectorAll("#ds-tabela tbody tr").length === 2');
    assert.equal(datasetsRodados.length, 1, 'o interno rodou sem senha');
    await b.fill('ds-nome', 'dsDoProjeto');
    await b.click('#ds-rodar');
    await b.waitFor('!document.getElementById("ds-senha-rotulo").hidden');
    assert.match(await texto('#ds-nota'), /é do projeto e pode escrever: digite a senha/);
    assert.equal(datasetsRodados.length, 1, 'sem a senha, o dataset do projeto não rodou');
    await b.fill('ds-senha', 'errada');
    await b.click('#ds-rodar');
    await b.waitFor('/A senha digitada não confere/.test(document.getElementById("diag-status").textContent)');
    assert.equal(await b.evaluate('document.getElementById("ds-senha").value'), '', 'a senha some do campo');
    assert.equal(datasetsRodados.length, 1);
    await b.click('#ds-rodar');
    await b.waitFor('!document.getElementById("ds-senha-rotulo").hidden');
    await b.fill('ds-senha', 'fake');
    await b.click('#ds-rodar');
    await b.waitFor('document.querySelectorAll("#ds-tabela tbody tr").length === 2 && /PRODUÇÃO/.test(document.getElementById("ds-resumo").textContent)');
    assert.equal(datasetsRodados.length, 2);
    await b.waitFor('!document.getElementById("catalog-server").disabled');
    await escolhe('catalog-server', 'hml');
    await b.waitFor('document.getElementById("context-environment").textContent !== "PRODUÇÃO"');
  });

  await t.test('publicar mudanças: lista o que o git diz, simula na ordem, publica; em produção pede a senha', async () => {
    await abre('mudancas');
    await b.waitFor('document.querySelectorAll("#mud-lista .mud-item").length >= 2');
    const itens = JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#mud-lista .mud-item")].map(li=>[li.querySelector("input").value, li.querySelector(".mud-tipo").textContent, li.querySelector("input").checked]))')) as unknown[][];
    assert.deepEqual(itens.map((i) => i[1]), ['Dataset', 'Dataset', 'Scripts do processo'], 'os datasets antes do processo');
    assert.ok(itens.every((i) => i[2] === true), 'tudo marcado por padrão');
    assert.match(await texto('#mud-nota'), /^3 mudança\(s\) sem commit\. Para: hml\.$/);
    publicacoes.length = 0;
    await b.click('#mud-simular');
    await b.waitFor('document.querySelectorAll("#mud-resultados .mud-res").length === 3');
    assert.match(await texto('#mud-resultados .mud-res'), /Seria feito · dsA/);
    assert.deepEqual(publicacoes.map((p) => p.split(' ').slice(0, 2).join(' ')), ['dataset dry', 'dataset dry', 'process dry']);
    assert.equal(await b.evaluate('document.getElementById("mud-publicar").disabled'), false);
    await b.evaluate('document.querySelector("#mud-lista input").click()');
    assert.equal(await b.evaluate('document.getElementById("mud-publicar").disabled && document.getElementById("mud-resultados").hidden'), true, 'mudar a escolha invalida a simulação');
    await b.evaluate('document.querySelector("#mud-lista input").click()');
    await b.click('#mud-simular');
    await b.waitFor('!document.getElementById("mud-publicar").disabled');
    assert.equal(await b.evaluate('document.getElementById("mud-senha-rotulo").hidden'), true, 'em hml não há senha');
    publicacoes.length = 0;
    await b.click('#mud-publicar');
    await b.waitFor('/Publicado\\./.test(document.getElementById("mud-resultado").textContent)');
    assert.deepEqual(publicacoes.map((p) => p.split(' ').slice(0, 2).join(' ')), ['dataset real', 'dataset real', 'process real']);
    assert.match(await texto('#mud-resultados .mud-res'), /Feito · dsA/);
    // Produção: simular é livre e publicar pede a senha digitada.
    await b.waitFor('!document.getElementById("catalog-server").disabled');
    await escolhe('catalog-server', 'producao');
    await b.waitFor('document.getElementById("context-environment").textContent === "PRODUÇÃO"');
    await b.waitFor('document.querySelectorAll("#mud-lista .mud-item").length >= 2');
    publicacoes.length = 0;
    await b.click('#mud-simular');
    await b.waitFor('!document.getElementById("mud-publicar").disabled');
    assert.equal(await b.evaluate('document.getElementById("mud-senha-rotulo").hidden'), false, 'em produção pede a senha');
    await b.click('#mud-publicar');
    await b.waitFor('/Publicar em produção pede a senha/.test(document.getElementById("mud-resultado").textContent)');
    assert.ok(publicacoes.every((p) => p.includes(' dry ')), 'sem a senha, só a simulação rodou');
    await b.click('#mud-simular');
    await b.waitFor('!document.getElementById("mud-publicar").disabled');
    await b.fill('mud-senha', 'errada');
    await b.click('#mud-publicar');
    await b.waitFor('/A senha digitada não confere/.test(document.getElementById("mud-resultado").textContent)');
    assert.equal(await b.evaluate('document.getElementById("mud-senha").value'), '', 'a senha some do campo');
    assert.ok(publicacoes.every((p) => p.includes(' dry ')), 'senha errada não publica');
    await b.click('#mud-simular');
    await b.waitFor('!document.getElementById("mud-publicar").disabled');
    await b.fill('mud-senha', 'fake');
    publicacoes.length = 0;
    await b.click('#mud-publicar');
    await b.waitFor('/Publicado\\./.test(document.getElementById("mud-resultado").textContent)');
    assert.deepEqual(publicacoes.map((p) => p.split(' ').slice(0, 2).join(' ')), ['dataset real', 'dataset real', 'process real']);
    await b.waitFor('!document.getElementById("catalog-server").disabled');
    await escolhe('catalog-server', 'hml');
    await b.waitFor('document.getElementById("context-environment").textContent !== "PRODUÇÃO"');
  });

  await t.test('formulário novo: a pasta de destino é escolhida navegando nas pastas do servidor, e só então dá para publicar', async () => {
    mkdirSync(join(root, 'forms', 'formNovo'), { recursive: true });
    writeFileSync(join(root, 'forms', 'formNovo', 'formNovo.html'), '<input name="a">\n');
    await abre('mudancas');
    await b.click('#mud-atualizar');
    await b.waitFor('[...document.querySelectorAll("#mud-lista input")].some(i=>i.value==="form:forms/formNovo")');
    // Duas leituras seguidas (abrir a tela e atualizar) não podem listar cada item duas vezes.
    await b.click('#mud-atualizar'); await b.click('#mud-atualizar');
    await b.waitFor('!document.getElementById("mud-atualizar").disabled');
    assert.equal(await b.evaluate('(()=>{const v=[...document.querySelectorAll("#mud-lista input")].map(i=>i.value);return new Set(v).size===v.length})()'), true, 'sem itens repetidos');
    // Só o formulário novo, para a conta ficar clara.
    await b.evaluate('[...document.querySelectorAll("#mud-lista input")].filter(i=>i.value!=="form:forms/formNovo"&&i.checked).forEach(i=>i.click())');
    publicacoes.length = 0;
    await b.click('#mud-simular');
    await b.waitFor('!!document.querySelector("#mud-resultados .mud-pasta")');
    assert.match(await texto('#mud-resultados .mud-res'), /Escolha a pasta · forms\/formNovo/);
    assert.equal(await b.evaluate('document.getElementById("mud-publicar").disabled'), true, 'sem a pasta não dá para publicar');
    assert.match(await texto('#mud-resultado'), /^Falta escolher a pasta de destino do formulário novo/);
    assert.equal(await b.evaluate('document.getElementById("mud-resultado").dataset.tone'), 'info', 'faltar a pasta não é erro');
    assert.deepEqual(publicacoes, ['form dry'], 'a simulação não tenta adivinhar o destino');
    const clica = (texto: string) => b.evaluate(`[...document.querySelectorAll("#mud-resultados .mud-pasta button")].find(x=>x.textContent===${JSON.stringify(texto)}).click()`);
    await b.waitFor('[...document.querySelectorAll("#mud-resultados .mud-pasta-lista button")].some(x=>x.textContent==="Outra")');
    assert.equal(await b.evaluate('document.querySelector("#mud-resultados .mud-pasta .button-primary").disabled'), true, 'na raiz não se usa a pasta');
    await clica('Outra');
    await b.waitFor('[...document.querySelectorAll("#mud-resultados .mud-pasta-lista button")].some(x=>x.textContent==="Sub")');
    assert.match(await texto('#mud-resultados .mud-pasta-caminho'), /Raiz › Outra/);
    await clica('Sub');
    await b.waitFor('document.querySelector("#mud-resultados .mud-pasta .button-primary").textContent === \'Usar a pasta "Sub"\'');
    // Além da pasta: o nome do dataset e o tipo do formulário novo.
    await b.evaluate('(()=>{const d=document.querySelector("#mud-resultados .mud-novo-dataset");d.value="dsMeuCadastro";const t=document.querySelector("#mud-resultados .mud-novo-tipo");t.value="list"})()');
    await clica('Usar a pasta "Sub"');
    await b.waitFor('/seria CRIADO.*pasta "Sub" \\(9\\), dataset dsMeuCadastro, persistência list.*tipo lista ainda não foi testado/.test(document.getElementById("mud-resultados").textContent) && !document.getElementById("mud-publicar").disabled');
    assert.equal(await b.evaluate('[...document.querySelectorAll("#mud-resultados button")].some(x=>x.textContent==="Trocar a pasta ou as opções")'), true);
    publicacoes.length = 0;
    await b.click('#mud-publicar');
    await b.waitFor('/Publicado\\./.test(document.getElementById("mud-resultado").textContent)');
    assert.ok(publicacoes.includes('form real+create@9'), publicacoes.join(' | '));
  });

  await t.test('layout: sem rolagem horizontal da página em 320, 390, 768, 1440 e 2560, com resultado de cada ferramenta', async () => {
    const estouros = 'JSON.stringify([...document.querySelectorAll("body *")].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().right>innerWidth+1&&!e.closest(".diag-diff,.diag-log,pre")).slice(0,10).map(e=>({tag:e.tagName,id:e.id,class:e.className,right:Math.round(e.getBoundingClientRect().right)})))';
    for (const kind of ['lint', 'usos', 'comparar', 'log', 'integracoes', 'saude', 'fila', 'busca', 'solicitacao', 'dataset', 'mudancas']) {
      await abre(kind);
      for (const [w, h] of [[320, 700], [390, 844], [768, 1024], [1440, 1000], [2560, 1300]] as const) {
        await b.viewport(w, h);
        assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `${kind} ${w}px: a página rolou na horizontal; fora da tela: ${await b.evaluate<string>(estouros)}`);
        assert.equal(await b.evaluate<string>(estouros), '[]', `${kind} ${w}px: elementos cortados`);
      }
    }
    await b.viewport(1440, 1000);
  });
});
