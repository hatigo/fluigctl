import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { adicionarJob, apagarJob, JOB_SINCRONIZACAO_DE_DATASET, jobDoDataset, listarDatasetsAdmin, lerDatasetAdmin, listarJobs, rodarJob, type Job, type Sessao } from '../fluig/dataset-admin-rest.js';
import { login } from '../fluig/session.js';
import { confirmProduction } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { semControle } from '../saida-segura.js';
import type { OpcoesAdmin } from './dataset-admin.js';

/**
 * O Agendador de Tarefas do painel: listar, disparar, criar e apagar jobs. O
 * caso de uso é a sincronização de dataset (jobType 23), e agendar um dataset
 * são DUAS coisas: "Sincronizar com o servidor" (serverOffline) ligado no
 * dataset e um job no Quartz. `job add` cria só o job e avisa se falta a outra.
 */

export const USO_JOB = `  fluigctl job ls --server <nome> [--dataset <id>] [--json]
      os jobs do Agendador de Tarefas: id, tipo, próxima e última execução. --dataset mostra só os de sincronização dele

  fluigctl job run <jobId> | --dataset <id> --server <nome> [--dry-run]
      dispara o job agora, sem esperar o cron. Com --dataset, o único job de sincronização dele

  fluigctl job reschedule-batch <arquivo.json> --server <nome> [--dry-run]
      troca jobs pelo ID exato com uma confirmação. Informe datasetId, jobId, hora e intervaloMin por item.

  fluigctl job reschedule [jobId] --dataset <id> --cron "<expressão Quartz>" --server <nome> [--description D] [--dry-run] [--json]
      cria e confere o novo agendamento antes de apagar o anterior. Se houver vários, informe o ID.

  fluigctl job add-batch <arquivo> --server <nome> [--dry-run]
      um horário diário e um dataset por linha (02:15 dsExemplo). Pula jobs existentes e confirma o lote uma vez.

  fluigctl job add --dataset <id> --cron "<expressão Quartz>" --server <nome> [--description D] [--dry-run]
      agenda a sincronização do dataset (jobType 23); a expressão tem 6 ou 7 campos, ex.: "0 00 02 1/1 * ? *" (02:00 todo dia).
      Sem "Sincronizar com o servidor" ligado no dataset o job é criado e não sincroniza nada: o comando avisa (veja dataset info)

  fluigctl job delete <jobId> | --dataset <id> --server <nome> [--dry-run]
      apaga o job. O tipo do job, que o servidor exige (sem ele, NullPointerException), vem da listagem

  Em produção, um agente não roda job add nem job delete: propõe com fluigctl propose job add|delete (mesmas flags, sem --dry-run)
  e a pessoa aprova no diálogo do fluig_approve`;

async function abrirSessao(o: OpcoesAdmin): Promise<Sessao> {
  const url = serverUrl(o.server);
  return { url, cookie: await login(url, o.server.username, o.senha) };
}

export async function listarJobsDoServidor(o: OpcoesAdmin, datasetId?: string): Promise<Job[]> {
  return listarJobs(await abrirSessao(o), datasetId);
}

/** O job pelo id exato ou, com `datasetId`, o único de sincronização do dataset. */
async function resolverJob(o: OpcoesAdmin, s: Sessao, jobId: string | undefined, datasetId: string | undefined): Promise<Job> {
  if (jobId !== undefined) {
    const todos = await listarJobs(s);
    const job = todos.find((j) => j.jobId === jobId);
    if (!job) {
      const parecidos = todos.filter((j) => j.jobId.toLowerCase().includes(jobId.toLowerCase().slice(0, 12))).map((j) => `"${j.jobId}"`).slice(0, 5);
      throw new ErroFluigctl(`o job "${jobId}" não existe em ${serverUrl(o.server)}` + (parecidos.length ? ` (parecidos: ${parecidos.join(', ')})` : '') + ' — veja fluigctl job ls', 3);
    }
    return job;
  }
  const jobs = await listarJobs(s, datasetId);
  if (jobs.length === 0) throw new ErroFluigctl(`o dataset "${datasetId}" não tem job no agendador de ${serverUrl(o.server)}`, 3);
  if (jobs.length > 1) throw new ErroFluigctl(`o dataset "${datasetId}" tem ${jobs.length} jobs; diga qual pelo id: ${jobs.map((j) => `"${j.jobId}"`).join(', ')}`, 6);
  return jobs[0]!;
}

export async function dispararJob(o: OpcoesAdmin, alvo: { jobId?: string | undefined; datasetId?: string | undefined }, dryRun = false): Promise<Job> {
  const s = await abrirSessao(o);
  const job = await resolverJob(o, s, alvo.jobId, alvo.datasetId);
  if (dryRun) return job;
  await confirmProduction(o.server, o.senha, `disparar o job ${job.jobId}`, o.prompt);
  await rodarJob(s, job);
  return job;
}

/** O Quartz aceita 6 campos (segundo minuto hora dia mês dia-da-semana) ou 7 (com o ano). */
export function conferirCron(cron: string): string {
  const campos = cron.trim().split(/\s+/);
  if (campos.length < 6 || campos.length > 7) {
    throw new ErroFluigctl(`--cron "${cron}": a expressão do Quartz tem 6 ou 7 campos (segundo minuto hora dia mês dia-da-semana [ano]), ex.: "0 00 02 1/1 * ? *"`, 2);
  }
  if (campos[3] !== '?' && campos[5] !== '?') {
    throw new ErroFluigctl(`--cron "${cron}": o Quartz exige "?" no dia do mês ou no dia da semana (4º ou 6º campo)`, 2);
  }
  return campos.join(' ');
}

export interface ResultadoJobAdd {
  /** O job criado (depois de enviar). */
  job?: Job;
  /** Os jobs de sincronização que o dataset já tinha antes: com algum, outro duplica a sincronização. */
  existentes: Job[];
  avisos: string[];
}

export async function criarJob(
  o: OpcoesAdmin,
  j: { datasetId: string; cron: string; descricao?: string | undefined },
  dryRun = false,
): Promise<ResultadoJobAdd> {
  const cron = conferirCron(j.cron);
  const s = await abrirSessao(o);
  const { dataset, parecidos } = await lerDatasetAdmin(s, j.datasetId);
  if (!dataset) {
    const outros = parecidos.filter((p) => p !== j.datasetId);
    throw new ErroFluigctl(`o dataset "${j.datasetId}" não existe em ${serverUrl(o.server)}` + (outros.length ? ` (parecidos: ${outros.join(', ')})` : ''), 3);
  }
  const antes = await listarJobs(s, j.datasetId);
  const avisos: string[] = [];
  if (dataset.serverOffline !== true) {
    avisos.push(`"${j.datasetId}" está com "Sincronizar com o servidor" (serverOffline) desligado: o job vai disparar e as linhas não ficam guardadas no servidor. Para sincronizar, ligue em /portal/p/1/datasetsync?datasetId=${j.datasetId}`);
  }
  if (antes.length) avisos.push(`"${j.datasetId}" já tem ${antes.length} job(s): ${antes.map((x) => `"${x.jobId}"`).join(', ')}; outro duplica a sincronização`);
  if (dryRun) return { existentes: antes, avisos };
  await confirmProduction(o.server, o.senha, `agendar a sincronização de ${j.datasetId} (${cron})`, o.prompt);
  await adicionarJob(s, { descricao: j.descricao || `Sincronização de ${j.datasetId}`, cron, datasetId: j.datasetId });
  const novo = (await listarJobs(s, j.datasetId)).find((x) => !antes.some((a) => a.jobId === x.jobId));
  if (!novo) throw new ErroFluigctl(`o servidor aceitou, mas nenhum job novo de "${j.datasetId}" apareceu no agendador`, 7);
  return { job: novo, existentes: antes, avisos };
}

// getJobs não devolve o cron antigo. Só retire o job depois de conferir o substituto.
export async function reagendarJob(
  o: OpcoesAdmin,
  j: { datasetId: string; cron: string; descricao?: string | undefined; jobId?: string | undefined },
  dryRun = false,
) {
  const cron = conferirCron(j.cron);
  const s = await abrirSessao(o);
  const { datasetId } = j;
  const { dataset } = await lerDatasetAdmin(s, datasetId);
  if (!dataset?.serverOffline) throw new ErroFluigctl(`Confira o dataset "${datasetId}" e ligue a sincronização com dataset sync-enable.`, 6);
  const antes = await listarJobs(s, datasetId);
  if (!j.jobId && antes.length > 1) throw new ErroFluigctl('Há vários jobs. Informe o ID exato depois de job reschedule.', 6);
  const atual = j.jobId ? antes.find(x => x.jobId === j.jobId) : antes[0];
  if (!atual) throw new ErroFluigctl(`Nenhum job correspondente em "${datasetId}". Confira com job ls.`, 3);
  const descricao = j.descricao || atual.description || `Sincronização de ${datasetId}`;
  const plano = { datasetId, cron, descricao, anterior: atual.jobId, dryRun };
  if (dryRun) return { ...plano, novo: null };
  await confirmProduction(o.server, o.senha, `substituir o job ${atual.jobId} por ${cron}`, o.prompt);
  const novo = await substituirJob(s, antes, atual, { datasetId, cron, descricao });
  return { ...plano, novo };
}

async function substituirJob(
  s: Sessao, antes: Job[], atual: Job,
  { datasetId, cron, descricao }: { datasetId: string; cron: string; descricao: string },
  troca?: Troca,
) {
  const conferir = `Confira com job ls --dataset "${datasetId}" antes de repetir.`;
  let depois: Job[];
  try {
    await adicionarJob(s, { datasetId, cron, descricao });
    depois = await listarJobs(s, datasetId);
  } catch (e) {
    throw new ErroFluigctl(`Não removi o job anterior. ${conferir} ${String(e)}`, 7);
  }
  const novos = depois.filter(x => !antes.some(a => a.jobId === x.jobId));
  const novo = novos[0];
  if (novos.length !== 1 || !novo?.nextExecution?.trim() || novo.nextExecution.trim() === '-' ||
      (troca && (!horarioCompativel(novo, troca) || depois.length !== 2)) ||
      novo.description !== descricao || !depois.some(x => x.jobId === atual.jobId)) {
    throw new ErroFluigctl(`Troca não confirmada. Não removi nenhum job. ${conferir}`, 7);
  }
  try {
    await apagarJob(s, atual);
    const fim = await listarJobs(s, datasetId);
    if ((troca && fim.length !== 1) || fim.some(x => x.jobId === atual.jobId) || !fim.some(x => x.jobId === novo.jobId)) {
      throw new Error('A lista final não confirmou a troca.');
    }
  } catch (e) {
    throw new ErroFluigctl(`Novo job "${novo.jobId}" criado. O anterior "${atual.jobId}" pode continuar ativo. ${conferir} ${String(e)}`, 7);
  }
  return novo;
}

interface Troca {
  datasetId: string;
  jobId: string;
  hora: string;
  intervaloMin: number;
}

function minutos(hora: string) {
  return Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3));
}

function horarioCompativel(j: Job, p: Troca) {
  const h = j.nextExecution?.trim().match(/(?:^|\s)([01]\d:[0-5]\d|2[0-3]:[0-5]\d)(?::00)?$/)?.[1];
  return !!h && minutos(h) % p.intervaloMin === minutos(p.hora);
}

function lerTrocas(texto: string) {
  let itens: unknown;
  try { itens = JSON.parse(texto); } catch { throw new ErroFluigctl('Arquivo de trocas com JSON inválido.', 2); }
  if (!Array.isArray(itens) || !itens.length) throw new ErroFluigctl('Informe uma lista de trocas.', 2);
  const ids = new Set<string>();
  return itens.map((p: Troca, n) => {
    if (!p || typeof p.datasetId !== 'string' || !/^[\w.-]+$/.test(p.datasetId) ||
        typeof p.jobId !== 'string' || !p.jobId.trim() || typeof p.hora !== 'string' ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(p.hora) || !Number.isInteger(p.intervaloMin) ||
        p.intervaloMin < 1 || minutos(p.hora) >= p.intervaloMin ||
        (60 % p.intervaloMin !== 0 && (p.intervaloMin % 60 !== 0 || 1440 % p.intervaloMin !== 0)) ||
        ids.has(p.datasetId)) throw new ErroFluigctl(`Troca inválida ou repetida na posição ${n + 1}.`, 2);
    ids.add(p.datasetId);
    const minuto = minutos(p.hora) % 60;
    const h = Math.floor(minutos(p.hora) / 60);
    const cron = p.intervaloMin < 60 ? `0 ${minuto}/${p.intervaloMin} * * * ?`
      : p.intervaloMin === 1440 ? `0 ${minuto} ${h} * * ?` : `0 ${minuto} ${h}/${p.intervaloMin / 60} * * ?`;
    return { ...p, cron };
  });
}

export async function reagendarLote(o: OpcoesAdmin, texto: string, dryRun: boolean) {
  const plano = lerTrocas(texto);
  const s = await abrirSessao(o);
  const jobs = await listarJobs(s);
  const ativos = new Set((await listarDatasetsAdmin(s)).filter(d => d.active && d.serverOffline).map(d => d.datasetId));
  const pendentes = plano.filter(p => {
    const candidatos = jobs.filter(j => jobDoDataset(j, p.datasetId));
    const atual = candidatos[0];
    if (!ativos.has(p.datasetId) || candidatos.length !== 1 || !atual) {
      throw new ErroFluigctl(`Confira a sincronização e o job único de ${p.datasetId}.`, 6);
    }
    if (atual.jobId === p.jobId) return true;
    if (horarioCompativel(atual, p)) return false;
    throw new ErroFluigctl(`Job de ${p.datasetId} mudou desde a montagem do lote.`, 6);
  });
  const resumo = pendentes.map(p => `${p.datasetId} → ${p.hora} ${p.intervaloMin === 1440 ? 'diariamente' : 'a cada ' + p.intervaloMin + ' min'}`).join('\n');
  const pulados = plano.length - pendentes.length;
  if (dryRun || !pendentes.length) return { resumo, pulados, trocados: 0 };
  await confirmProduction(o.server, o.senha, `substituir ${pendentes.length} agendamentos, excluindo os jobs anteriores\n${resumo}`, o.prompt);
  let trocados = 0;
  for (const p of pendentes) {
    const antes = await listarJobs(s, p.datasetId);
    const atual = antes[0];
    if (antes.length !== 1 || !atual || atual.jobId !== p.jobId) {
      throw new ErroFluigctl(`Job de ${p.datasetId} mudou durante o lote. Confira job ls.`, 6);
    }
    const descricao = atual.description || `Sincronização de ${p.datasetId}`;
    const novo = await substituirJob(s, antes, atual, { datasetId: p.datasetId, cron: p.cron, descricao }, p);
    trocados++;
    console.log(semControle(`${trocados}/${pendentes.length} ${p.datasetId} · próxima ${novo.nextExecution}`));
  }
  return { resumo, pulados, trocados };
}

export async function excluirJob(
  o: OpcoesAdmin,
  alvo: { jobId?: string | undefined; datasetId?: string | undefined },
  dryRun = false,
): Promise<{ job: Job; apagado: boolean; aindaListado: boolean }> {
  const s = await abrirSessao(o);
  const job = await resolverJob(o, s, alvo.jobId, alvo.datasetId);
  if (dryRun) return { job, apagado: false, aindaListado: true };
  await confirmProduction(o.server, o.senha, `apagar o job ${job.jobId}`, o.prompt);
  await apagarJob(s, job);
  // A grade do agendador já mostrou estado velho depois de apagar (fluig-mcp):
  // ainda listado vira aviso, não erro.
  const aindaListado = (await listarJobs(s)).some((x) => x.jobId === job.jobId);
  return { job, apagado: true, aindaListado };
}

function planoDiario(texto: string) {
  const ids = new Set<string>();
  const plano = [];
  for (const [n, linha] of texto.split(/\r?\n/).entries()) {
    if (!linha.trim()) continue;
    const m = /^([01]\d|2[0-3]):([0-5]\d)[ \t]+([\w.-]+)$/.exec(linha.trim());
    if (!m) throw new ErroFluigctl(`Linha ${n + 1} inválida. Use HH:mm datasetId.`, 2);
    const datasetId = m[3]!;
    if (ids.has(datasetId)) throw new ErroFluigctl(`Dataset repetido no lote: ${datasetId}`, 2);
    ids.add(datasetId);
    plano.push({ datasetId, hora: `${m[1]}:${m[2]}`, cron: `0 ${Number(m[2])} ${Number(m[1])} * * ?` });
  }
  if (!plano.length) throw new ErroFluigctl('O lote está vazio.', 2);
  return plano;
}

export async function criarJobsDiarios(o: OpcoesAdmin, texto: string, dryRun: boolean) {
  const plano = planoDiario(texto);
  const s = await abrirSessao(o);
  const jobs = await listarJobs(s);
  const pendentes = plano.filter(p => !jobs.some(j => jobDoDataset(j, p.datasetId)));
  const existentes = plano.length - pendentes.length;
  const resumo = pendentes.map(p => `${p.hora} ${p.datasetId}`).join('\n');
  if (!pendentes.length) return { existentes, criados: 0, resumo };
  const ativos = new Set((await listarDatasetsAdmin(s)).filter(d => d.active && d.serverOffline).map(d => d.datasetId));
  for (const p of pendentes) {
    if (!ativos.has(p.datasetId)) throw new ErroFluigctl(`Dataset ausente, inativo ou sem sincronização: ${p.datasetId}`, 6);
  }
  if (dryRun) return { existentes, criados: 0, resumo };
  await confirmProduction(o.server, o.senha, `criar até ${pendentes.length} jobs diários\n${resumo}`, o.prompt);
  let criados = 0;
  let pulados = 0;
  for (const { datasetId, hora, cron } of pendentes) {
    try {
      // Outra pessoa pode ter criado o job enquanto o lote aguardava confirmação.
      if ((await listarJobs(s, datasetId)).length) {
        pulados++;
        continue;
      }
      await adicionarJob(s, { datasetId, cron, descricao: `Sincronização de ${datasetId}` });
      const depois = await listarJobs(s, datasetId);
      const proxima = depois[0]?.nextExecution?.trim().match(/(?:^|\s)(\d{2}:\d{2})(?::\d{2})?$/)?.[1];
      if (depois.length !== 1 || proxima !== hora) throw new Error(`Próxima execução às ${hora} não confirmada.`);
      criados++;
      console.log(`Confirmado: ${hora} ${datasetId}`);
    } catch (erro) {
      throw new ErroFluigctl(`Lote interrompido em ${datasetId} após ${criados} confirmações. Confira job ls antes de repetir. ${semControle(String(erro))}`, 7);
    }
  }
  return { existentes: existentes + pulados, criados, resumo };
}

export async function comandoJob(argv: string[]): Promise<void> {
  const sub = argv[0];
  const uso = `uso:\n${USO_JOB}`;
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      dataset: { type: 'string' },
      cron: { type: 'string' },
      description: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (!values.server || !['ls', 'run', 'add', 'add-batch', 'reschedule-batch', 'reschedule', 'delete'].includes(sub ?? '')) throw new ErroFluigctl(uso, 2);
  const servidor = resolveServer(loadConfig(), values.server);
  const o: OpcoesAdmin = { server: servidor, senha: resolvePassword(servidor), prompt: promptPassword };
  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const dry = values['dry-run'];
  const t = (v: unknown) => semControle(String(v ?? ''));

  if (sub === 'add-batch' || sub === 'reschedule-batch') {
    if (positionals.length !== 1 || values.dataset !== undefined || values.cron !== undefined || values.description !== undefined) {
      throw new ErroFluigctl(uso, 2);
    }
    const texto = readFileSync(positionals[0]!, 'utf8');
    if (sub === 'reschedule-batch') {
      const r = await reagendarLote(o, texto, dry);
      if (dry) console.log(`[dry-run] Trocas pendentes em ${alvo}\n${r.resumo || 'Nenhuma'}`);
      console.log(`Trocados: ${r.trocados}. Preservados com outro ID e horário compatível: ${r.pulados}.`);
      return;
    }
    const lote = await criarJobsDiarios(o, texto, dry);
    if (dry) console.log(`[dry-run] Jobs diários pendentes em ${alvo}\n${lote.resumo || 'Nenhum'}`);
    console.log(`Criados: ${lote.criados}. Já existentes: ${lote.existentes}.`);
    return;
  }

  if (sub === 'ls') {
    if (positionals.length) throw new ErroFluigctl(uso, 2);
    const jobs = await listarJobsDoServidor(o, values.dataset);
    if (saidaJson()) return emitirJson(jobs);
    const linhas = jobs.map((j) => [t(j.jobId), `${t(j.jobType)} (${j.jobTypeInt})`, t(j.nextExecution ?? '-'), t(j.lastExecution ?? '-'), t(j.description)]);
    const cabeca = ['JOB', 'TIPO', 'PRÓXIMA', 'ÚLTIMA', 'DESCRIÇÃO'];
    const larguras = cabeca.map((c, i) => Math.max(c.length, ...linhas.map((l) => l[i]!.length)));
    const montar = (cs: string[]) => cs.map((c, i) => c.padEnd(larguras[i]!)).join('  ').trimEnd();
    console.log([montar(cabeca), montar(larguras.map((n) => '-'.repeat(n))), ...linhas.map(montar)].join('\n'));
    console.log(`\n${jobs.length} job(s)`);
    return;
  }

  if (sub === 'reschedule') {
    if (positionals.length > 1 || !values.dataset || !values.cron || positionals[0] === '') throw new ErroFluigctl(uso, 2);
    const r = await reagendarJob(o, { datasetId: values.dataset, cron: values.cron, descricao: values.description, jobId: positionals[0] }, dry);
    if (saidaJson()) return emitirJson(r);
    console.log(t(r.novo
      ? `Job "${r.anterior}" substituído por "${r.novo.jobId}" em ${alvo}. Próxima execução ${r.novo.nextExecution}.`
      : `[dry-run] Criaria "${r.descricao}" com "${r.cron}" em ${alvo} e apagaria "${r.anterior}" após conferir o novo job.`));
    return;
  }

  if (sub === 'add') {
    if (positionals.length || !values.dataset || !values.cron) throw new ErroFluigctl(`job add pede --dataset e --cron\n${uso}`, 2);
    const r = await criarJob(o, { datasetId: values.dataset, cron: values.cron, descricao: values.description }, dry);
    for (const a of r.avisos) console.error(`aviso: ${a}`);
    if (dry) console.log(`[dry-run] criaria em ${alvo} o job de sincronização (tipo ${JOB_SINCRONIZACAO_DE_DATASET}) de ${values.dataset} com "${conferirCron(values.cron)}". Nada foi enviado.`);
    else console.log(`job "${t(r.job!.jobId)}" criado em ${alvo} — próxima execução ${t(r.job!.nextExecution ?? '-')} (conferido no agendador).`);
    return;
  }

  // run e delete: o job pelo id (posicional) ou pelo dataset.
  const jobId = positionals[0];
  if (positionals.length > 1 || (jobId === undefined) === (values.dataset === undefined)) {
    throw new ErroFluigctl(`job ${sub} pede o id do job OU --dataset <id> (o id tem espaços: ponha entre aspas)\n${uso}`, 2);
  }
  const quem = { jobId, datasetId: values.dataset };

  if (sub === 'run') {
    const job = await dispararJob(o, quem, dry);
    if (dry) console.log(`[dry-run] dispararia o job "${t(job.jobId)}" (${t(job.jobType)}) em ${alvo}. Nada foi enviado.`);
    else console.log(`job "${t(job.jobId)}" disparado em ${alvo}. O efeito é assíncrono: confira com fluigctl job ls (última execução) ou dataset info.`);
    return;
  }

  const r = await excluirJob(o, quem, dry);
  if (dry) {
    console.log(`[dry-run] apagaria o job "${t(r.job.jobId)}" (${t(r.job.jobType)}) de ${alvo}. Nada foi enviado.`);
    return;
  }
  console.log(`job "${t(r.job.jobId)}" apagado de ${alvo}.`);
  if (r.aindaListado) console.error('aviso: o agendador ainda lista o job; a lista já foi vista atrasada depois de apagar. Confira de novo com fluigctl job ls em instantes');
}
