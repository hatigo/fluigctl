import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { promptPassword } from '../prompt.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { comandoPullAll } from './pull-all.js';
import {
  listarWidgets,
  pullDataset,
  pullDiagram,
  pullEvent,
  pullForm,
  pullMechanism,
  pullProcess,
  pullWidget,
  type ResultadoPull,
} from './pull.js';

const TIPOS_PULL = ['process', 'dataset', 'form', 'diagram', 'widget', 'event', 'mechanism'] as const;
type TipoPull = (typeof TIPOS_PULL)[number];
const ehTipoPull = (t: string | undefined): t is TipoPull =>
  t !== undefined && (TIPOS_PULL as readonly string[]).includes(t);

export async function comandoPull(argv: string[]): Promise<void> {
  if (argv[0] === 'all') return comandoPullAll(argv.slice(1));
  const tipo = argv[0];
  const uso =
    'uso: fluigctl pull process <processId> --server <nome> [--workflow <pasta>] [--dry-run] [--overwrite] [--json]\n' +
    '     fluigctl pull dataset <nome> --server <nome> [--dry-run] [--overwrite] [--json]\n' +
    '     fluigctl pull form <pasta/> --server <nome> [--document-id N] [--dry-run] [--overwrite] [--json]\n' +
    '     fluigctl pull diagram <processId> --server <nome> [--workflow <pasta>] [--name <nome>] [--dry-run] [--overwrite] [--json]\n' +
    '     fluigctl pull widget [<code>] --server <nome> [--dry-run] [--overwrite] [--instalar-helper] [--json]\n' +
    '     fluigctl pull event [<eventId>] --server <nome> [--dry-run] [--overwrite] [--json]\n' +
    '     fluigctl pull mechanism [<id>] --server <nome> [--dry-run] [--overwrite] [--json]\n' +
    '     fluigctl pull all --server <nome> --into <pasta> [--only datasets,eventos,mecanismos,processos] [--dry-run] [--allow-git]';
  if (!ehTipoPull(tipo)) throw new ErroFluigctl(uso, 2);

  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      workflow: { type: 'string', default: 'workflow' },
      'dry-run': { type: 'boolean', default: false },
      overwrite: { type: 'boolean', default: false },
      'document-id': { type: 'string' },
      name: { type: 'string' },
      'instalar-helper': { type: 'boolean', default: false },
    },
  });
  const nome = positionals[0];
  if (!values.server || (!nome && !['widget', 'event', 'mechanism'].includes(tipo))) throw new ErroFluigctl(uso, 2);

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);
  const comum = { server: servidor, senha, dryRun: values['dry-run'], sobrescrever: values.overwrite };

  const plural: Record<TipoPull, string> = {
    process: 'processos',
    dataset: 'datasets',
    form: 'formulários',
    diagram: 'diagramas',
    widget: 'widgets',
    event: 'eventos globais',
    mechanism: 'mecanismos de atribuição',
  };

  if (tipo === 'widget' && !nome) {
    const widgets = await listarWidgets({ server: servidor, senha });
    if (saidaJson()) { emitirJson({ servidor: values.server, url: serverUrl(servidor), widgets }); return; }
    console.log(`${plural[tipo]} de ${values.server} (${serverUrl(servidor)})`);
    for (const w of widgets) console.log(`  ${w.code.padEnd(32)} ${w.title}${w.description ? ` — ${w.description}` : ''}`);
    return;
  }

  let r: ResultadoPull;
  const detalhesTexto: string[] = [];
  if (tipo === 'widget') {
    const w = await pullWidget({
      ...comum,
      nome: nome!,
      instalarHelper: values['instalar-helper'],
      prompt: promptPassword,
    });
    detalhesTexto.push(`  code ${w.code}`);
    if (w.helperInstalado) detalhesTexto.push('  a widget auxiliar do Fluiggers foi publicada neste servidor agora');
    for (const aviso of w.avisos) detalhesTexto.push(`  aviso: ${aviso}`);
    if (w.ignorados.length) detalhesTexto.push(`  no .war, sem lugar na pasta (ficam de fora)  ${w.ignorados.join(', ')}`);
    if (w.soLocais.length) detalhesTexto.push(`  só no local         ${w.soLocais.join(', ')} (ficam como estão)`);
    r = w;
  } else if (tipo === 'process') {
    r = await pullProcess({ ...comum, processId: nome!, pastaWorkflow: values.workflow });
    if (r.novos.length + r.iguais.length + r.diferentes.length === 0) {
      if (saidaJson()) { emitirJson({ ok: true, tipo, servidor: values.server, url: serverUrl(servidor), dryRun: values['dry-run'], ...r }); return; }
      console.log(`${nome} de ${values.server} (${serverUrl(servidor)})`);
      console.log('  o processo publicado não tem scripts.');
      return;
    }
  } else if (tipo === 'event') {
    const e = await pullEvent({ ...comum, raiz: '.', ...(nome === undefined ? {} : { eventId: nome }) });
    detalhesTexto.push(`  evento(s)  ${e.eventos.map((x) => x.eventId).join(', ')}`);
    r = e;
  } else if (tipo === 'mechanism') {
    const m = await pullMechanism({ ...comum, raiz: '.', ...(nome === undefined ? {} : { mecanismoId: nome }) });
    detalhesTexto.push(`  mecanismo(s)  ${m.mecanismos.map((x) => x.mecanismoId).join(', ')}`);
    r = m;
  } else if (tipo === 'diagram') {
    r = await pullDiagram({
      ...comum, processId: nome!, pastaWorkflow: values.workflow,
      ...(values.name ? { nomeDoArquivo: values.name } : {}),
    });
  } else if (tipo === 'form') {
    const documentId = values['document-id'] === undefined ? undefined : Number(values['document-id']);
    if (documentId !== undefined && !(Number.isInteger(documentId) && documentId > 0)) {
      throw new ErroFluigctl(`--document-id precisa ser um número: ${values['document-id']}`, 2);
    }
    const f = await pullForm({ ...comum, pasta: nome!, ...(documentId === undefined ? {} : { documentId }) });
    detalhesTexto.push(`  documentId ${f.documentId}, versão ${f.versao}`);
    for (const aviso of f.avisos) detalhesTexto.push(`  aviso: ${aviso}`);
    if (f.soLocais.length) detalhesTexto.push(`  só no local         ${f.soLocais.join(', ')} (ficam como estão)`);
    r = f;
  } else {
    r = await pullDataset({ ...comum, nome: nome! });
  }

  if (saidaJson()) {
    emitirJson({ ok: true, tipo, servidor: values.server, url: serverUrl(servidor), dryRun: values['dry-run'], ...r });
    return;
  }

  console.log(`${nome ?? plural[tipo]} de ${values.server} (${serverUrl(servidor)})`);
  for (const linha of detalhesTexto) console.log(linha);
  const lista = (arquivos: string[]) => (arquivos.length ? arquivos.join(', ') : '-');
  console.log(`  novos                ${lista(r.novos)}`);
  console.log(`  iguais               ${lista(r.iguais)}`);
  console.log(`  diferentes           ${lista(r.diferentes)}`);
  if (values['dry-run']) {
    console.log(
      r.diferentes.length && !values.overwrite
        ? '[dry-run] Nada foi gravado. Os diferentes só são trocados com --overwrite.'
        : '[dry-run] Nada foi gravado.',
    );
    return;
  }
  console.log(r.gravados.length ? `Gravados: ${r.gravados.join(', ')}` : 'Nada a gravar: o repositório já tem o que está no servidor.');
}
