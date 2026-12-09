import { spawn } from 'node:child_process';
import { platform } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { consultarDataset } from '../fluig/dataset-rest.js';
import { login } from '../fluig/session.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import type { RemoteDatasetBackend } from '../sim/datasets.js';
import { FluigSimulator } from '../sim/engine.js';
import type { SimDatasetConstraint } from '../sim/rhino-shims.js';
import { startStandaloneSimulator } from '../sim/server.js';

export const USO_SIM = `  fluigctl sim [pasta] [--no-open] [--port N] [--server <nome>] [--mock <arquivo.json>]...
      abre o simulador visual local do Fluig em 127.0.0.1 (sem precisar de fluig localdev):
      roda formulários com displayFields/enableFields/validateForm, movimenta processos
      (.process + gateways + service tasks + mecanismos + anexos), executa datasets locais
      e mocks, e captura e-mails do notifier. Ctrl+C encerra
  fluigctl sim ls [pasta] [--json]
      lista processos, formulários, datasets locais, mecanismos e templates de e-mail do projeto
  fluigctl sim dataset <nome> [--dir <pasta>] [--where campo=valor]... [--fields a,b]
                              [--order a,b] [--mock <arquivo.json>]... [--server <nome>] [--json]
      executa um dataset localmente no sandbox Rhino (ou mock/interno/fallback remoto)
  fluigctl sim run <processo> [--dir <pasta>] [--form <pasta>] [--user <login>]
                              [--field campo=valor]... [--move <seq|auto>]... [--skip-validate]
                              [--mock <arquivo.json>]... [--server <nome>] [--json]
      simula um processo ponta a ponta pelo terminal (start + validateForm + gateways + service tasks)`;

function abrirNavegador(url: string): void {
  const sys = platform();
  const cmd = sys === 'darwin' ? 'open' : sys === 'win32' ? 'cmd' : 'xdg-open';
  const args = sys === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.on('error', (err) => console.error(`aviso: não consegui abrir o navegador (${String(err)}). Abra: ${url}`));
  child.unref();
}

async function backendRemotoParaAlias(alias: string): Promise<RemoteDatasetBackend> {
  const servidor = resolveServer(loadConfig(), alias);
  const senha = resolvePassword(servidor);
  const url = serverUrl(servidor);
  const cookie = await login(url, servidor.username, senha);
  return async (consulta) => {
    const r = await consultarDataset(url, cookie, {
      nome: consulta.nome,
      campos: consulta.campos,
      restricoes: consulta.restricoes,
      ordem: consulta.ordem,
    });
    return r ? { columns: r.colunas, values: r.linhas } : undefined;
  };
}

function parseCampoValor(itens: readonly string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of itens) {
    const idx = item.indexOf('=');
    if (idx <= 0) throw new ErroFluigctl(`parâmetro "${item}" inválido: use campo=valor`, 2);
    out[item.slice(0, idx).trim()] = item.slice(idx + 1);
  }
  return out;
}

function parseWhere(itens: readonly string[] = []): SimDatasetConstraint[] {
  const out: SimDatasetConstraint[] = [];
  for (const item of itens) {
    const m = /^([^!=~]+)(!=|~|=)(.*)$/.exec(item);
    if (!m) throw new ErroFluigctl(`--where "${item}" inválido: use campo=valor, campo!=valor ou campo~valor`, 2);
    const fieldName = m[1]!.trim();
    const op = m[2]!;
    const val = m[3]!;
    const range = op === '=' ? /^(.*)\.\.(.*)$/.exec(val) : null;
    out.push({
      fieldName,
      initialValue: range ? range[1]! : val,
      finalValue: range ? range[2]! : val,
      constraintType: op === '!=' ? 3 : 1,
      likeSearch: op === '~',
    });
  }
  return out;
}

export async function comandoSim(argv: string[]): Promise<void> {
  const sub = argv[0];

  if (sub === '--help' || sub === '-h' || sub === 'help') {
    console.log(USO_SIM);
    return;
  }

  // 1. fluigctl sim ls [pasta] [--json]
  if (sub === 'ls') {
    const { positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: {} });
    if (positionals.length > 1) throw new ErroFluigctl('uso: fluigctl sim ls [pasta] [--json]', 2);
    const root = resolve(positionals[0] ?? process.cwd());
    const sim = new FluigSimulator({ projectRoot: root });
    const resumo = sim.resumoDoProjeto();
    if (saidaJson()) {
      emitirJson(resumo);
      return;
    }
    console.log(`Projeto: ${resumo.projectRoot}`);
    console.log(`\nProcessos (${resumo.processes.length}):`);
    for (const p of resumo.processes) {
      console.log(`  ${p.key} (${p.name || p.processId}) — ${p.stateCount} estado(s), ${p.scripts.length} script(s)${p.resolvedForm ? `, form: ${p.resolvedForm}` : ''}`);
    }
    console.log(`\nFormulários (${resumo.forms.length}):`);
    for (const f of resumo.forms) {
      console.log(`  ${f.folder} (${f.events.length ? f.events.join(', ') : 'sem eventos'})`);
    }
    console.log(`\nDatasets locais (${resumo.datasets.length}):`);
    for (const d of resumo.datasets) {
      console.log(`  ${d.nome} (${d.path})${d.hasMock ? ' [mock]' : ''}`);
    }
    if (resumo.mechanisms.length) console.log(`\nMecanismos (${resumo.mechanisms.length}): ${resumo.mechanisms.join(', ')}`);
    if (resumo.emailTemplates.length) console.log(`\nTemplates de e-mail (${resumo.emailTemplates.length}): ${resumo.emailTemplates.join(', ')}`);
    return;
  }

  // 2. fluigctl sim dataset <nome> ...
  if (sub === 'dataset') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        dir: { type: 'string', default: process.cwd() },
        where: { type: 'string', multiple: true },
        fields: { type: 'string' },
        order: { type: 'string' },
        mock: { type: 'string', multiple: true },
        server: { type: 'string' },
        user: { type: 'string', default: 'admin' },
      },
    });
    const nome = positionals[0];
    if (!nome || positionals.length !== 1) {
      throw new ErroFluigctl('uso: fluigctl sim dataset <nome> [--dir <pasta>] [--where campo=valor]... [--mock <arquivo.json>] [--json]', 2);
    }
    const remote = values.server ? await backendRemotoParaAlias(values.server) : undefined;
    const sim = new FluigSimulator({
      projectRoot: resolve(values.dir),
      ...(remote ? { remoteBackend: remote, useRemote: true } : {}),
    });
    for (const m of values.mock ?? []) sim.datasets.carregarArquivoMock(resolve(m));
    const res = await sim.runDataset(nome, {
      constraints: parseWhere(values.where),
      ...(values.fields ? { fields: values.fields.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
      ...(values.order ? { sortFields: values.order.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
      user: values.user,
    });
    if (saidaJson()) {
      emitirJson(res);
      if (res.erro) process.exitCode = 1;
      return;
    }
    console.log(`Dataset ${res.nome} (${res.fonte}, ${res.values.length} linha(s), ${res.ms} ms)`);
    if (res.erro) console.error(`erro: ${res.erro}`);
    if (res.values.length > 0) console.table(res.values);
    if (res.erro) process.exitCode = 1;
    return;
  }

  // 3. fluigctl sim run <processo> ...
  if (sub === 'run') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        dir: { type: 'string', default: process.cwd() },
        form: { type: 'string' },
        user: { type: 'string', default: 'solicitante' },
        field: { type: 'string', multiple: true },
        move: { type: 'string', multiple: true },
        'skip-validate': { type: 'boolean', default: false },
        mock: { type: 'string', multiple: true },
        server: { type: 'string' },
      },
    });
    const procKey = positionals[0];
    if (!procKey || positionals.length !== 1) {
      throw new ErroFluigctl('uso: fluigctl sim run <processo> [--form <pasta>] [--user <login>] [--field k=v]... [--move <seq|auto>]... [--json]', 2);
    }
    const remote = values.server ? await backendRemotoParaAlias(values.server) : undefined;
    const sim = new FluigSimulator({
      projectRoot: resolve(values.dir),
      ...(remote ? { remoteBackend: remote, useRemote: true } : {}),
    });
    for (const m of values.mock ?? []) sim.datasets.carregarArquivoMock(resolve(m));

    const initialFields = parseCampoValor(values.field);
    let req = sim.startRequest({
      processKey: procKey,
      ...(values.form ? { formFolder: values.form } : {}),
      user: values.user,
      initialFields,
    });
    const display = sim.renderFormEvents(req.id, { user: values.user, mode: 'ADD' });
    const moves = values.move?.length ? values.move : ['auto'];
    let lastMoveResult: ReturnType<FluigSimulator['moveRequest']> | undefined;

    for (const passo of moves) {
      const target = passo === 'auto' ? undefined : Number(passo);
      if (passo !== 'auto' && !Number.isFinite(target)) {
        throw new ErroFluigctl(`--move "${passo}" inválido: use "auto" ou o número da atividade`, 2);
      }
      lastMoveResult = sim.moveRequest(req.id, {
        ...(target !== undefined ? { targetSequence: target } : {}),
        user: req.assumedBy || values.user,
        skipValidate: values['skip-validate'],
      });
      req = lastMoveResult.request;
      if (!lastMoveResult.ok) break;
      if (req.status !== 'open') break;
    }

    const saida = {
      ok: lastMoveResult ? lastMoveResult.ok : true,
      ...(lastMoveResult?.validationError ? { validationError: lastMoveResult.validationError } : {}),
      ...(lastMoveResult?.error ? { error: lastMoveResult.error } : {}),
      displayErrors: display.erros,
      request: req,
      emails: sim.getSessionEmails(),
    };
    if (saidaJson()) {
      emitirJson(saida);
      if (!saida.ok) process.exitCode = 1;
      return;
    }
    console.log(`Solicitação #${req.id} (${req.processName}) — status: ${req.status}`);
    console.log(`Atividade atual: ${req.currentStateName} (${req.currentState}) · Responsável: ${req.assignees.join(', ') || '—'}`);
    if (saida.validationError) console.error(`Validação recusada: ${saida.validationError}`);
    if (saida.error) console.error(`Erro: ${saida.error}`);
    console.log('\nHistórico:');
    for (const h of req.history) console.log(`  [${h.tipo}] ${h.detalhe}`);
    if (sim.getSessionEmails().length) {
      console.log(`\nE-mails simulados (${sim.getSessionEmails().length}):`);
      for (const e of sim.getSessionEmails()) console.log(`  → ${e.destinatarios.join(', ')}: ${e.assunto} (${e.templateId})`);
    }
    if (!saida.ok) process.exitCode = 1;
    return;
  }

  // 4. Modo padrão: abre o servidor visual standalone (`fluigctl sim [pasta] ...`)
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'no-open': { type: 'boolean', default: false },
      port: { type: 'string' },
      server: { type: 'string' },
      mock: { type: 'string', multiple: true },
    },
  });
  if (positionals.length > 1) throw new ErroFluigctl(USO_SIM, 2);
  const root = resolve(positionals[0] ?? process.cwd());
  let port: number | undefined;
  if (values.port !== undefined) {
    port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ErroFluigctl(`--port "${values.port}" inválida`, 2);
  }
  const remoteBackend = values.server ? await backendRemotoParaAlias(values.server) : undefined;
  const mockFiles = (values.mock ?? []).map((f) => resolve(f));

  const app = await startStandaloneSimulator(root, {
    ...(port !== undefined ? { port } : {}),
    ...(remoteBackend ? { remoteBackend } : {}),
    ...(mockFiles.length ? { mockFiles } : {}),
  });

  console.log(`simulador local do Fluig aberto: ${app.url}`);
  console.log(`projeto: ${root}`);
  if (values.server) console.log(`fallback remoto de datasets: ${values.server} (somente leitura)`);
  console.log('Ctrl+C encerra o simulador.');
  if (!values['no-open']) abrirNavegador(app.url);

  await new Promise<void>((done) => {
    const encerrar = () => {
      void app.close().finally(() => done());
    };
    process.once('SIGINT', encerrar);
    process.once('SIGTERM', encerrar);
  });
}
