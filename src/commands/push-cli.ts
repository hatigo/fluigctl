import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { promptPassword } from '../prompt.js';
import { decideVersionOption } from '../push/form-resolve.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { lintAntesDoPush } from './lint-antes-do-push.js';
import { pushDataset } from './push-dataset.js';
import { pushDiagram } from './push-diagram.js';
import { pushEvent } from './push-event.js';
import { pushForm } from './push-form.js';
import { pushMechanism } from './push-mechanism.js';
import { pushProcess } from './push-process.js';
import { pushWcm } from './push-wcm.js';
import { pushSentenceCli } from './rm-cli.js';

const TIPOS_PUSH = ['dataset', 'form', 'process', 'widget', 'layout', 'diagram', 'event', 'mechanism', 'sentence'] as const;
type TipoPush = (typeof TIPOS_PUSH)[number];
const ehTipoPush = (t: string | undefined): t is TipoPush =>
  t !== undefined && (TIPOS_PUSH as readonly string[]).includes(t);

type ValoresPush = {
  server?: string | undefined;
  create?: boolean | undefined;
  description?: string | undefined;
  'dry-run'?: boolean | undefined;
  'document-id'?: string | undefined;
  'parent-id'?: string | undefined;
  'dataset-name'?: string | undefined;
  'persistence-type'?: string | undefined;
  'sem-tabela'?: boolean | undefined;
  'description-field'?: string | undefined;
  principal?: string | undefined;
  'new-version'?: boolean | undefined;
  'keep-version'?: boolean | undefined;
};

function inteiro(valor: string | undefined, flag: string): number | undefined {
  if (valor === undefined) return undefined;
  const n = Number(valor);
  if (!Number.isInteger(n) || n <= 0) {
    throw new ErroFluigctl(`${flag} precisa de um número inteiro positivo — recebi "${valor}"`, 2);
  }
  return n;
}

export async function comandoPush(argv: string[]): Promise<void> {
  const tipo = argv[0];
  if (!ehTipoPush(tipo)) {
    throw new ErroFluigctl(
      `push aceita "dataset", "form", "process", "widget", "layout", "diagram", "event", "mechanism" ou "sentence" — recebi "${tipo ?? ''}"`,
      2,
    );
  }
  if (tipo === 'sentence') return pushSentenceCli(argv.slice(1));
  const semLint = argv.includes('--no-lint');
  if (semLint) argv = argv.filter((a) => a !== '--no-lint');
  if (!semLint) await lintAntesDoPush(tipo, argv.slice(1));
  if (tipo === 'process') return pushProcessCli(argv.slice(1));
  if (tipo === 'widget') return pushWcmCli(argv.slice(1), 'widget');
  if (tipo === 'layout') return pushWcmCli(argv.slice(1), 'layout');
  if (tipo === 'diagram') return pushDiagramCli(argv.slice(1));
  if (tipo === 'event') return pushEventCli(argv.slice(1));
  if (tipo === 'mechanism') return pushMechanismCli(argv.slice(1));

  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      create: { type: 'boolean', default: false },
      description: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'document-id': { type: 'string' },
      'parent-id': { type: 'string' },
      'dataset-name': { type: 'string' },
      'persistence-type': { type: 'string' },
      'sem-tabela': { type: 'boolean', default: false },
      'description-field': { type: 'string' },
      principal: { type: 'string' },
      'new-version': { type: 'boolean', default: false },
      'keep-version': { type: 'boolean', default: false },
    },
  });

  if (tipo === 'form') return pushFormCli(values, positionals);

  const arquivo = positionals[0];
  if (!arquivo || !values.server) {
    throw new ErroFluigctl(
      'uso: fluigctl push dataset <arquivo.js> --server <nome> [--create] [--description D] [--dry-run] [--json]',
      2,
    );
  }

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);

  const r = await pushDataset({
    server: servidor,
    senha,
    arquivo,
    create: values.create,
    ...(values.description === undefined ? {} : { description: values.description }),
    dryRun: values['dry-run'],
    prompt: promptPassword,
  });

  if (r.conferido === false) {
    throw new ErroFluigctl(
      `o servidor aceitou, mas o código que ele devolve NÃO é o local. ` +
        (r.backup ? `O anterior está em ${r.backup}.` : ''),
      7,
    );
  }
  if (saidaJson()) {
    emitirJson({ ok: true, tipo: 'dataset', servidor: values.server, url: serverUrl(servidor), dryRun: values['dry-run'], ...r });
    return;
  }

  const verbo = r.acao === 'create' ? 'criado' : 'atualizado';
  const alvo = `${values.server} (${serverUrl(servidor)})`;
  if (r.rascunho) console.error(`aviso: ${r.nome} tem rascunho não publicado no servidor (editor da tela Datasets): alguém está mexendo nele, e publicar o rascunho depois desfaz este push. Combine antes; veja com fluigctl dataset draft-check ${r.nome} --server ${values.server}`);
  if (values['dry-run']) {
    console.log(
      `[dry-run] ${r.nome} seria ${verbo} em ${alvo} — ${r.bytes} bytes` +
        (r.jaIgual ? ' (o servidor já tem este código)' : r.jaIgual === false ? ' (código diferente do servidor)' : '') +
        '. Nada foi enviado.',
    );
    return;
  }
  console.log(`${r.nome} ${verbo} em ${alvo} — ${r.bytes} bytes.`);
  if (r.backup) console.log(`  cópia do que estava no servidor: ${r.backup}`);
  if (r.conferido === true) console.log('  conferido: o servidor devolve o código local.');
}

async function pushFormCli(values: ValoresPush, positionals: string[]): Promise<void> {
  const pasta = positionals[0];
  if (!pasta || !values.server) {
    throw new ErroFluigctl(
      'uso: fluigctl push form <pasta/> --server <nome> [--document-id N] [--dry-run] [--json]',
      2,
    );
  }

  const tipoPersistencia = values['persistence-type'];
  if (tipoPersistencia !== undefined && tipoPersistencia !== 'form' && tipoPersistencia !== 'list') {
    throw new ErroFluigctl(
      `--persistence-type aceita "form" ou "list" — recebi "${tipoPersistencia}"`,
      2,
    );
  }

  const versionOption = decideVersionOption({
    create: values.create ?? false,
    keepVersion: values['keep-version'] ?? false,
    newVersion: values['new-version'] ?? false,
  });

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);
  const documentId = inteiro(values['document-id'], '--document-id');
  const parentId = inteiro(values['parent-id'], '--parent-id');

  const r = await pushForm({
    server: servidor,
    senha,
    pasta,
    ...(documentId === undefined ? {} : { documentId }),
    create: values.create ?? false,
    ...(parentId === undefined ? {} : { parentId }),
    ...(values['dataset-name'] === undefined ? {} : { datasetName: values['dataset-name'] }),
    ...(tipoPersistencia === undefined ? {} : { persistenceType: tipoPersistencia }),
    ...(values['sem-tabela'] ? { semTabela: true } : {}),
    ...(values['description-field'] === undefined ? {} : { descriptionField: values['description-field'] }),
    ...(values.description === undefined ? {} : { description: values.description }),
    ...(values.principal === undefined ? {} : { principal: values.principal }),
    ...(versionOption === undefined ? {} : { versionOption }),
    dryRun: values['dry-run'] ?? false,
    prompt: promptPassword,
  });

  if (saidaJson()) {
    emitirJson({ ok: true, tipo: 'form', servidor: values.server, url: serverUrl(servidor), dryRun: values['dry-run'] ?? false, ...r });
    return;
  }

  for (const aviso of r.avisos) console.log(`aviso: ${aviso}`);
  if (r.camposNovos?.length) console.log(`campo(s) novo(s): ${r.camposNovos.join(', ')} (colunas novas na tabela do formulário: por isso a versão nova)`);
  else if (r.camposNovos && values['new-version']) console.log('sem campo novo: --keep-version também serviria, sem criar versão');

  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const detalhe =
    `${r.anexos} anexo(s), ${r.eventos} evento(s)` +
    (r.nomeEnviado === undefined ? '' : `, nome "${r.nomeEnviado}", campo descritor "${r.descritorEnviado ?? ''}"`);

  if (values['dry-run']) {
    console.log(
      r.acao === 'update'
        ? `[dry-run] ${r.nome} seria atualizado em ${alvo}, documentId ${r.documentId} — ${detalhe}. Nada foi enviado.`
        : `[dry-run] ${r.nome} seria criado em ${alvo}, na pasta ${r.criacao!.pasta}, dataset ${r.criacao!.dataset}, persistência ${r.criacao!.persistencia} — ${detalhe}. Nada foi enviado.`,
    );
    return;
  }

  console.log(
    r.acao === 'update'
      ? `${r.nome} atualizado em ${alvo}, documentId ${r.documentId} — ${detalhe}.`
      : `${r.nome} criado em ${alvo} com documentId ${r.documentId}, na pasta ${r.criacao!.pasta}, dataset ${r.criacao!.dataset}, persistência ${r.criacao!.persistencia} — ${detalhe}.`,
  );
  if (r.acao === 'create' && r.tabela?.conferido) console.log(`conferido no servidor: o formulário ${r.documentId} tem tabela (metaListId ${r.tabela.metaListId}).`);
}

async function pushProcessCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      workflow: { type: 'string', default: 'workflow' },
      'dry-run': { type: 'boolean', default: false },
      'no-release': { type: 'boolean', default: false },
      'save-export': { type: 'string' },
      base: { type: 'string' },
    },
  });

  const processId = positionals[0];
  if (!processId || !values.server) {
    throw new ErroFluigctl(
      'uso: fluigctl push process <processId> --server <nome> [--workflow <pasta>] [--dry-run] [--no-release] [--json]',
      2,
    );
  }

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);

  const r = await pushProcess({
    server: servidor,
    senha,
    processId,
    pastaWorkflow: values.workflow,
    dryRun: values['dry-run'],
    liberar: !values['no-release'],
    ...(values['save-export'] === undefined ? {} : { salvarExport: values['save-export'] }),
    ...(values.base === undefined ? {} : { base: values.base }),
    prompt: promptPassword,
  });

  if (saidaJson()) {
    emitirJson({ ok: true, tipo: 'process', servidor: values.server, url: serverUrl(servidor), dryRun: values['dry-run'], ...r });
    return;
  }

  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const lista = (ids: string[]) => (ids.length ? ids.join(', ') : '-');
  console.log(`${processId} em ${alvo}`);
  if (r.prefixoDosScripts) console.log(`  scripts              workflow/scripts/${r.prefixoDosScripts}.*.js (nome do .process deste id)`);
  console.log(`  alterados            ${lista(r.alterados)}`);
  console.log(`  iguais               ${lista(r.iguais)}`);
  if (r.semScriptLocal.length) console.log(`  sem script local     ${lista(r.semScriptLocal)} (ficam como estão)`);
  if (r.semEventoNoServidor.length) {
    console.log(`  sem evento no servidor ${lista(r.semEventoNoServidor)} (evento novo: publique o diagrama com push diagram)`);
  }

  if (values['dry-run']) {
    console.log(r.alterados.length ? '[dry-run] Nada foi enviado.' : '[dry-run] Nada a publicar.');
    return;
  }
  if (!r.publicado) {
    console.log('Nada a publicar: os scripts do servidor já são os do repositório.');
    return;
  }
  console.log(
    r.liberado === null
      ? `Publicado; versão nova em edição (--no-release). Import: ${r.mensagemImport || '-'}`
      : `Publicado e liberado. Import: ${r.mensagemImport || '-'} · Liberação: ${r.mensagemLiberacao || '-'}`,
  );
}

async function pushEventCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  const arquivo = positionals[0];
  if (!arquivo || !values.server) {
    throw new ErroFluigctl('uso: fluigctl push event <events/<id>.js> --server <nome> [--dry-run] [--json]', 2);
  }

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);

  const r = await pushEvent({
    server: servidor,
    senha,
    arquivo,
    dryRun: values['dry-run'],
    prompt: promptPassword,
  });

  if (r.conferido === false) {
    throw new ErroFluigctl('o servidor aceitou, mas o código que ele devolve NÃO é o local.', 7);
  }
  if (saidaJson()) {
    emitirJson({ ok: true, tipo: 'event', servidor: values.server, url: serverUrl(servidor), dryRun: values['dry-run'], ...r });
    return;
  }

  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const acao = r.novo ? 'criado' : 'atualizado';
  if (values['dry-run']) {
    console.log(
      `[dry-run] evento global ${r.eventId} seria ${acao} em ${alvo} — ${r.bytes} bytes` +
        (r.novo ? '' : r.jaIgual ? ' (o servidor já tem este código)' : ' (código diferente do servidor)') +
        `. O servidor ficaria com ${r.eventos} evento(s). Nada foi enviado.`,
    );
    return;
  }
  console.log(`evento global ${r.eventId} ${acao} em ${alvo} — ${r.bytes} bytes; o servidor tem ${r.eventos}.`);
  if (r.conferido === true) console.log('  conferido: o servidor devolve o código local.');
}

async function pushMechanismCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      create: { type: 'boolean', default: false },
      name: { type: 'string' },
      description: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  const arquivo = positionals[0];
  if (!arquivo || !values.server) {
    throw new ErroFluigctl(
      'uso: fluigctl push mechanism <mechanisms/<id>.js> --server <nome> [--create] [--name N] [--description D] [--dry-run] [--json]',
      2,
    );
  }

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);

  const r = await pushMechanism({
    server: servidor,
    senha,
    arquivo,
    criar: values.create,
    ...(values.name === undefined ? {} : { nome: values.name }),
    ...(values.description === undefined ? {} : { descricao: values.description }),
    dryRun: values['dry-run'],
    prompt: promptPassword,
  });

  if (r.conferido === false) {
    throw new ErroFluigctl('o servidor aceitou, mas o código que ele devolve NÃO é o local.', 7);
  }
  if (saidaJson()) {
    emitirJson({ ok: true, tipo: 'mechanism', servidor: values.server, url: serverUrl(servidor), dryRun: values['dry-run'], ...r });
    return;
  }

  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const acao = r.acao === 'create' ? 'criado' : 'atualizado';
  if (values['dry-run']) {
    console.log(
      `[dry-run] mecanismo ${r.mecanismoId} seria ${acao} em ${alvo} — ${r.bytes} bytes` +
        (r.jaIgual === undefined ? '' : r.jaIgual ? ' (o servidor já tem este código)' : ' (código diferente do servidor)') +
        `. nome "${r.nome}", descrição "${r.descricao}". Nada foi enviado.`,
    );
    return;
  }
  console.log(`mecanismo ${r.mecanismoId} ${acao} em ${alvo} — ${r.bytes} bytes.`);
  if (r.conferido === true) console.log('  conferido: o servidor devolve o código local.');
}

async function pushWcmCli(argv: string[], tipo: 'widget' | 'layout'): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  const pasta = positionals[0];
  if (!pasta || !values.server) {
    throw new ErroFluigctl(
      `uso: fluigctl push ${tipo} <wcm/${tipo}/nome> --server <nome> [--dry-run] [--json]`,
      2,
    );
  }

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);

  const r = await pushWcm({
    server: servidor,
    senha,
    pasta,
    tipo,
    dryRun: values['dry-run'],
    prompt: promptPassword,
  });

  if (saidaJson()) {
    emitirJson({ ok: true, servidor: values.server, dryRun: values['dry-run'], ...r });
    return;
  }

  const detalhe = `${r.codigo}.war — ${r.entradas} arquivo(s), ${r.bytes} bytes`;
  console.log(
    values['dry-run']
      ? `[dry-run] ${detalhe} seria enviado para ${r.url}. Nada foi enviado.`
      : `${detalhe} enviado para ${values.server} (${serverUrl(servidor)}). ` +
          'A instalação acontece em segundo plano no servidor.',
  );
  if (r.aviso) console.log(`  aviso: ${r.aviso}`);
}

async function pushDiagramCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      'dry-run': { type: 'boolean', default: false },
      'save-xml': { type: 'string' },
      create: { type: 'boolean', default: false },
      'no-release': { type: 'boolean', default: false },
    },
  });

  const arquivo = positionals[0];
  if (!arquivo || !values.server) {
    throw new ErroFluigctl(
      'uso: fluigctl push diagram <arquivo.process> --server <nome> [--dry-run] [--save-xml <arquivo>] [--create] [--no-release] [--json]',
      2,
    );
  }

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = values['dry-run'] ? undefined : resolvePassword(servidor);

  const r = await pushDiagram({
    server: servidor,
    nomeServidor: values.server,
    arquivo,
    dryRun: values['dry-run'],
    ...(values['save-xml'] === undefined ? {} : { salvarXml: values['save-xml'] }),
    ...(senha === undefined ? {} : { senha, prompt: promptPassword }),
    criar: values.create,
    liberar: !values['no-release'],
  });

  if (saidaJson()) {
    emitirJson({ ok: true, tipo: 'diagram', servidor: values.server, url: serverUrl(servidor), dryRun: values['dry-run'], ...r });
    return;
  }

  const c = r.contagens;
  console.log(`${r.processId} versão ${r.versao} para ${values.server} (companyId ${servidor.companyId})`);
  console.log(`  formId               ${r.formId}`);
  console.log(`  estados              ${c.estados}`);
  console.log(`  links                ${c.links}`);
  console.log(`  raias                ${c.raias}`);
  console.log(`  bendpoints           ${c.dobras}`);
  console.log(`  condições            ${c.condicoes}`);
  console.log(`  anotações            ${c.anotacoes}`);
  console.log(`  scripts              ${c.eventos}`);
  console.log(`  imagem               ${r.imagem.nome} (${r.imagem.origem === 'studio' ? 'do Studio' : 'gerada'}, ${r.imagem.bytes} bytes)`);
  for (const aviso of r.avisos) console.log(`aviso: ${aviso}`);
  if (values['save-xml']) console.log(`XML gravado em ${values['save-xml']}.`);
  if (values['dry-run']) {
    console.log('[dry-run] Nada foi enviado.');
    return;
  }
  const alvo = `${values.server} (${serverUrl(servidor)})`;
  console.log(
    `${r.processId} ${r.criado ? 'criado' : 'publicado'} em ${alvo} com formId ${r.formId}. Import: ${r.mensagemImport || '-'}` +
      (r.liberado === null ? ' · versão em edição (--no-release)' : ` · Liberação: ${r.mensagemLiberacao || '-'}`),
  );
}
