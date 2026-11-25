import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { promptPassword } from '../prompt.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { changedArtifacts, comandoSugerido } from './changed.js';
import { formatarTabela, lerParametro, lerRestricao, rodarDataset } from './dataset-run.js';
import { adicionarMembro, criarGrupo, listarGrupos, verGrupo } from './group.js';
import { comandoDatasetNovo } from './novo.js';
import { comandoPrazos } from './prazos.js';
import { comandoAbertas } from './process-abertas.js';
import { liberarVersao, versoesDoProcesso } from './process-versions.js';
import { comandoDiagnose } from './request-diagnose.js';
import { comandoFila } from './request-fila.js';
import { comandoFind } from './request-find.js';
import { comandoSaude } from './request-saude.js';
import {
  abrirSolicitacao,
  aguardar,
  cancelarSolicitacao,
  formatarSolicitacao,
  lerCampo,
  lerSolicitacao,
  moverSolicitacao,
} from './request.js';
import { estado as estadoDaSkill, instalarSkill, origensDasSkills, removerSkill } from './skill.js';

export function comandoChanged(argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: {
      since: { type: 'string' },
      server: { type: 'string', short: 's' },
    },
  });

  const { raiz, artefatos } = changedArtifacts(process.cwd(), values.since);
  const origem = values.since ? `desde ${values.since}, mais o working tree` : 'no working tree';
  if (saidaJson()) {
    emitirJson({ raiz, desde: values.since ?? null, total: artefatos.length, artefatos: artefatos.map((a) => ({ ...a, comando: comandoSugerido(a, values.server ?? '<servidor>') })) });
    return;
  }
  if (artefatos.length === 0) {
    console.log(`nada a publicar ${origem} (${raiz}).`);
    return;
  }

  console.log(`${artefatos.length} artefato(s) alterado(s) ${origem} — rode na raiz ${raiz}:`);
  for (const a of artefatos) {
    console.log(`  ${comandoSugerido(a, values.server ?? '<servidor>')}`);
    if (a.tipo === 'form' && a.camposNovos.length > 0) {
      console.log(`      campos novos (exigem --new-version): ${a.camposNovos.join(', ')}`);
    }
    if (a.tipo === 'form' && a.htmlNovo) console.log('      formulário novo no git: confira se já existe no servidor');
    if (a.tipo === 'process') console.log(`      eventos alterados: ${a.eventos.join(', ')}`);
  }
  console.log('\nTire o --dry-run de cada um depois de conferir. Nada foi enviado.');
}

export function comandoSkill(argv: string[]): void {
  const sub = argv[0] ?? 'ls';
  const uso =
    'uso: fluigctl skill [ls]\n' +
    '     fluigctl skill install [--dir <pasta>] [--copy] [--force] [--dry-run]\n' +
    '     fluigctl skill uninstall [--dir <pasta>] [--dry-run]';

  if (sub === 'ls') {
    if (argv.length > 1) throw new ErroFluigctl('uso: fluigctl skill ls [--json]', 2);
    let origens: string[];
    try {
      origens = origensDasSkills();
    } catch (erro) {
      throw new ErroFluigctl((erro as Error).message, 3);
    }
    if (saidaJson()) {
      emitirJson({ skills: origens, instalacoes: estadoDaSkill(undefined, origens).map((e) => ({ destino: e.destino, pastaExiste: e.pastaExiste, instalada: e.instalada, ...(e.como === undefined ? {} : { como: e.como }), ...(e.nossa === undefined ? {} : { nossa: e.nossa }), desatualizada: !!e.desatualizada })) });
      return;
    }
    console.log('estas são as skills que vêm com o fluigctl:');
    for (const o of origens) console.log(`  ${o}`);
    console.log('');
    for (const e of estadoDaSkill(undefined, origens)) {
      const situacao = !e.instalada
        ? e.pastaExiste
          ? 'não instalada'
          : 'não instalada (a pasta de skills ainda não existe)'
        : e.nossa !== true
          ? 'ocupada por outra coisa, e o fluigctl não mexe nela'
          : `${e.como === 'link' ? 'instalada como link para o repositório' : 'instalada como cópia'}${e.desatualizada ? ', e desatualizada' : ''}`;
      console.log(`  ${e.destino}\n      ${situacao}`);
    }
    console.log('\n"fluigctl skill install" põe as skills onde os agentes procuram.');
    return;
  }

  if (sub !== 'install' && sub !== 'uninstall') throw new ErroFluigctl(uso, 2);

  const { values } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      dir: { type: 'string' },
      copy: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const comuns = {
    ...(values.dir === undefined ? {} : { dir: values.dir }),
    dryRun: values['dry-run'],
  };

  if (sub === 'install') {
    const r = instalarSkill({ ...comuns, copiar: values.copy, forcar: values.force });
    for (const f of r.feito) {
      console.log(`${f.acao === 'ja estava' ? 'já estava' : f.acao === 'atualizada' ? 'atualizada' : 'instalada'}: ${f.destino} (${f.como === 'link' ? 'link para o repositório' : 'cópia'})`);
    }
    for (const x of r.recusados) console.log(`recusado: ${x.destino} — ${x.motivo}`);
    if (values['dry-run']) console.log('[dry-run] Nada foi escrito.');
    else if (r.feito.length > 0) console.log('\nUm agente que leia esse diretório passa a ver as skills na próxima sessão.');
    if (r.recusados.length > 0) throw new ErroFluigctl('havia skill ocupada; nada dela foi tocado', 6);
    return;
  }

  const r = removerSkill(comuns);
  for (const d of r.removidos) console.log(`removida: ${d}`);
  for (const x of r.recusados) console.log(`recusado: ${x.destino} — ${x.motivo}`);
  if (r.removidos.length === 0 && r.recusados.length === 0) console.log('não havia skill do fluigctl instalada.');
  if (values['dry-run']) console.log('[dry-run] Nada foi removido.');
}

export async function comandoGroup(argv: string[]): Promise<void> {
  const sub = argv[0];
  const uso =
    'uso: fluigctl group ls --server <nome> [--json]\n' +
    '     fluigctl group show <grupo> --server <nome> [--json]\n' +
    '     fluigctl group add <grupo> --server <nome> [--description D] [--dry-run] [--json]\n' +
    '     fluigctl group add-member <grupo> <login> --server <nome> [--dry-run] [--json]';
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      description: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (!values.server || !sub) throw new ErroFluigctl(uso, 2);
  const servidor = resolveServer(loadConfig(), values.server);
  const o = { server: servidor, senha: resolvePassword(servidor), prompt: promptPassword };
  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const dry = values['dry-run'];

  if (sub === 'ls') {
    const grupos = await listarGrupos(o);
    if (saidaJson()) { emitirJson(grupos.sort((a, b) => a.groupId.localeCompare(b.groupId))); return; }
    if (grupos.length === 0) console.log(`nenhum grupo em ${alvo}`);
    for (const g of grupos.sort((a, b) => a.groupId.localeCompare(b.groupId))) console.log(`${g.groupId}${g.descricao && g.descricao !== g.groupId ? `  ${g.descricao}` : ''}`);
    return;
  }
  const grupo = positionals[0];
  if (!grupo) throw new ErroFluigctl(uso, 2);
  if (sub === 'show') {
    const r = await verGrupo(o, grupo);
    if (saidaJson()) { emitirJson({ grupo: r.grupo, membros: r.membros }); return; }
    console.log(`${r.grupo.groupId}  ${r.grupo.descricao}`);
    console.log(r.membros.length ? r.membros.map((m) => `  ${m}`).join('\n') : '  (sem membros)');
    return;
  }
  if (sub === 'add') {
    const r = await criarGrupo(o, grupo, values.description ?? grupo, dry);
    if (saidaJson()) { emitirJson({ ok: true, acao: 'add', grupo, servidor: values.server, dryRun: dry, ...r }); return; }
    if (r.jaExistia) console.log(`o grupo ${grupo} já existe em ${alvo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] o grupo ${grupo} seria criado em ${alvo}. Nada foi enviado.`);
    else console.log(`grupo ${grupo} criado em ${alvo} (conferido na lista do servidor)`);
    return;
  }
  if (sub === 'add-member') {
    const usuario = positionals[1];
    if (!usuario) throw new ErroFluigctl(uso, 2);
    const r = await adicionarMembro(o, grupo, usuario, dry);
    if (saidaJson()) { emitirJson({ ok: true, acao: 'add-member', grupo, usuario, servidor: values.server, dryRun: dry, ...r }); return; }
    if (r.jaEstava) console.log(`${usuario} (${r.colleagueId}) já está no grupo ${grupo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] ${usuario} (${r.colleagueId}) entraria no grupo ${grupo} em ${alvo}. Nada foi enviado.`);
    else console.log(`${usuario} (${r.colleagueId}) entrou no grupo ${grupo} (conferido no servidor)`);
    return;
  }
  throw new ErroFluigctl(uso, 2);
}

export async function comandoProcess(argv: string[]): Promise<void> {
  const sub = argv[0];
  if (sub === 'open-requests') return comandoAbertas(argv.slice(1));
  const uso =
    'uso: fluigctl process versions <processId> --server <nome> [--json]\n' +
    '     fluigctl process release <processId> --server <nome> [--dry-run] [--json]\n' +
    '     fluigctl process open-requests [<processId>] --server <nome> [--lista] [--json]';
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: { server: { type: 'string', short: 's' }, 'dry-run': { type: 'boolean', default: false } },
  });
  const processId = positionals[0];
  if (!values.server || !processId || (sub !== 'versions' && sub !== 'release')) throw new ErroFluigctl(uso, 2);
  const servidor = resolveServer(loadConfig(), values.server);
  const o = { server: servidor, senha: resolvePassword(servidor), prompt: promptPassword };
  if (sub === 'versions') {
    const versoes = await versoesDoProcesso(o, processId);
    if (versoes.length === 0) throw new ErroFluigctl(`o processo "${processId}" não existe em ${serverUrl(servidor)}`, 6);
    if (saidaJson()) { emitirJson(versoes); return; }
    for (const v of versoes) {
      const estado = v.emUso ? 'em uso (liberada)' : v.emEdicao ? 'em edição' : v.ativa ? 'liberada' : 'antiga';
      console.log(`v${v.versao}  ${estado}${v.bloqueada ? ', bloqueada' : ''}`);
    }
    return;
  }
  const r = await liberarVersao(o, processId, values['dry-run']);
  if (saidaJson()) { emitirJson({ ok: true, processId, servidor: values.server, dryRun: values['dry-run'], ...r }); return; }
  if (values['dry-run']) console.log(`[dry-run] a versão ${r.versao} de ${processId} seria liberada. Nada foi enviado.`);
  else console.log(`versão ${r.versao} de ${processId} liberada${r.mensagem ? ` — ${r.mensagem.slice(0, 200)}` : ''}`);
}

export async function comandoDataset(argv: string[]): Promise<void> {
  if (argv[0] === 'new') return comandoDatasetNovo(argv.slice(1));
  const uso =
    'uso: fluigctl dataset run <nome> --server <nome> [--where campo=valor]... [--param nome=valor]... [--fields a,b] [--order a,b] [--limit N] [--json | --full]\n     fluigctl dataset new <nome> [--folder <pasta>] [--required NOME]... [--constraint NOME]... [--column NOME]...';
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      where: { type: 'string', multiple: true },
      param: { type: 'string', multiple: true },
      fields: { type: 'string' },
      order: { type: 'string' },
      limit: { type: 'string' },
      json: { type: 'boolean', default: false },
      full: { type: 'boolean', default: false },
    },
  });
  const nome = positionals[0];
  if (argv[0] !== 'run' || !nome || positionals.length !== 1 || !values.server) throw new ErroFluigctl(uso, 2);
  const lista = (v: string | undefined) => v?.split(',').map((x) => x.trim()).filter(Boolean);
  let limite: number | undefined;
  if (values.limit !== undefined) {
    limite = Number(values.limit);
    if (!Number.isInteger(limite) || limite < 1) throw new ErroFluigctl(`--limit "${values.limit}": use um inteiro positivo`, 2);
  }
  const servidor = resolveServer(loadConfig(), values.server);
  const r = await rodarDataset(
    {
      server: servidor,
      senha: resolvePassword(servidor),
      campos: lista(values.fields),
      restricoes: (values.where ?? []).map(lerRestricao),
      parametros: (values.param ?? []).map(lerParametro),
      ordem: lista(values.order),
      limite,
    },
    nome,
  );
  if (values.json) {
    console.log(JSON.stringify(r.linhas, null, 2));
    return;
  }
  console.log(formatarTabela(r, values.full ? Infinity : undefined));
  console.log(`\n${r.linhas.length} linha(s)`);
  for (const aviso of r.avisos) console.log(`aviso: ${aviso}`);
}

export async function comandoRequest(argv: string[]): Promise<void> {
  const sub = argv[0];
  if (sub === 'diagnose') return comandoDiagnose(argv.slice(1));
  if (sub === 'stuck') return comandoFila(argv.slice(1));
  if (sub === 'find') return comandoFind(argv.slice(1));
  if (sub === 'prazos') return comandoPrazos(argv.slice(1));
  if (sub === 'health') return comandoSaude(argv.slice(1));
  const uso =
    'uso: fluigctl request start <processId> --server <nome> [--field campo=valor]... [--comment C] [--wait] [--dry-run] [--json]\n' +
    '     fluigctl request show <número> --server <nome> [--form] [--wait] [--json]\n' +
    '     fluigctl request move <número> --to <estado> --server <nome> [--field campo=valor]... [--comment C] [--from <estado>] [--wait] [--dry-run] [--json]\n' +
    '     fluigctl request cancel <número> --server <nome> --comment <motivo> [--dry-run] [--json]\n' +
    '     fluigctl request diagnose <número> --server <nome> [--log] [--json]\n' +
    '     fluigctl request stuck --server <nome> [--process <id>] [--parada-ha 3d] [--todas] [--limite 30] [--json]';
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      field: { type: 'string', multiple: true },
      comment: { type: 'string' },
      to: { type: 'string' },
      from: { type: 'string' },
      form: { type: 'boolean', default: false },
      wait: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const alvo = positionals[0];
  if (!values.server || !alvo || positionals.length !== 1 || !['start', 'show', 'move', 'cancel'].includes(sub ?? '')) throw new ErroFluigctl(uso, 2);
  const inteiro = (v: string | undefined, nome: string) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new ErroFluigctl(`${nome} "${v ?? ''}": use um número inteiro positivo`, 2);
    return n;
  };
  const servidor = resolveServer(loadConfig(), values.server);
  const o = { server: servidor, senha: resolvePassword(servidor), prompt: promptPassword };
  const campos = Object.fromEntries((values.field ?? []).map(lerCampo));
  const dry = values['dry-run'];
  const mostrar = async (id: number) => {
    const s = values.wait ? await aguardar(o, id) : await lerSolicitacao(o, id);
    console.log(values.json ? JSON.stringify(s, null, 2) : formatarSolicitacao(s, values.form));
  };

  if (sub === 'show') return mostrar(inteiro(alvo, 'número'));
  if (sub === 'start') {
    const r = await abrirSolicitacao(o, alvo, campos, values.comment, dry);
    if (values.json) {
      if (dry) { emitirJson({ ok: true, acao: 'start', processId: alvo, servidor: values.server, dryRun: true, campos: Object.keys(campos).length }); return; }
      const s = values.wait ? await aguardar(o, r.id!) : await lerSolicitacao(o, r.id!);
      emitirJson({ ok: true, acao: 'start', servidor: values.server, id: r.id, solicitacao: s });
      return;
    }
    if (dry) {
      console.log(`[dry-run] abriria uma solicitação de ${alvo} em ${values.server} com ${Object.keys(campos).length} campo(s). Nada foi enviado.`);
      return;
    }
    console.log(`solicitação ${r.id} aberta\n`);
    return mostrar(r.id!);
  }
  if (sub === 'cancel') {
    if (!values.comment) throw new ErroFluigctl(`request cancel pede --comment com o motivo, que fica no histórico\n${uso}`, 2);
    const id = inteiro(alvo, 'número');
    const s = await cancelarSolicitacao(o, id, values.comment, dry);
    if (values.json) {
      emitirJson({ ok: true, acao: 'cancel', id, servidor: values.server, dryRun: dry, processId: s.processId, versao: s.versao });
      return;
    }
    console.log(dry ? `[dry-run] a solicitação ${id} (${s.processId} v${s.versao}) seria cancelada. Nada foi enviado.` : `solicitação ${id} cancelada (conferido no servidor)`);
    return;
  }
  if (!values.to) throw new ErroFluigctl(uso, 2);
  const id = inteiro(alvo, 'número');
  const para = inteiro(values.to, '--to');
  const r = await moverSolicitacao(o, id, para, campos, values.comment, dry, values.from === undefined ? undefined : inteiro(values.from, '--from'));
  if (values.json) {
    if (dry) { emitirJson({ ok: true, acao: 'move', id, de: r.de, para, assumida: r.assumida, servidor: values.server, dryRun: true }); return; }
    const s = values.wait ? await aguardar(o, id) : await lerSolicitacao(o, id);
    emitirJson({ ok: true, acao: 'move', id, de: r.de, para, assumida: r.assumida, servidor: values.server, solicitacao: s });
    return;
  }
  const de = `${r.de.estado} "${r.de.nomeEstado}"`;
  if (dry) {
    console.log(`[dry-run] a solicitação ${id} iria de ${de} para ${values.to}${r.assumida ? ', assumindo a tarefa do pool antes' : ''}. Nada foi enviado.`);
    return;
  }
  console.log(`solicitação ${id} movimentada de ${de} para ${values.to}${r.assumida ? ' (tarefa do pool assumida antes)' : ''}\n`);
  return mostrar(id);
}
