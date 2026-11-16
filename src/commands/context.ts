import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, resolveServer, serverUrl } from '../config.js';
import { detectarAtor, lerDiario, type Ator } from '../diario.js';
import { CODIGOS_DE_SAIDA, ErroFluigctl } from '../errors.js';
import { arquivoDaPolitica, lerPolitica, type Aprovacao } from '../politica.js';
import { listarPerguntas } from '../perguntas.js';
import { listarTarefas } from '../tarefas.js';
import { listarPropostas } from '../propostas.js';
import { loadRmConfig, resolveRm } from '../rm/config.js';
import { estado as estadoDasSkills, raizDoPacote } from './skill.js';
import { changedArtifacts, raizDoRepositorio } from './changed.js';
import { emitirJson } from '../saida-json.js';

export const USO_CONTEXT = `  fluigctl context [--json]
      o que um agente precisa saber, numa chamada só e sem rede: a versão, quem está chamando, a política (o que um agente faz sozinho), a
      pasta e o git (ramo e o que mudou, por tipo de artefato), os servidores Fluig e RM cadastrados com a marca de produção, as skills
      instaladas, as propostas esperando a pessoa, o que o fluigctl fez na última hora e os códigos de saída. Não toca em servidor nem lê
      senha: para saber se um servidor responde, fluigctl status. É o primeiro comando de uma sessão`;

export interface ContextoDoAgente {
  fluigctl: { versao: string; node: string };
  ator: Ator;
  politica: { aprovacao: Aprovacao; arquivo: string };
  projeto: { pasta: string; raizGit: string | null; ramo: string | null; mudancas: { total: number; porTipo: Record<string, number> } | null; pastasDoFluig: string[] };
  servidores: { fluig: Array<{ nome: string; url: string; producao: boolean }>; rm: Array<{ nome: string; url: string; producao: boolean }> };
  skills: Array<{ nome: string; instalada: boolean; desatualizada: boolean }>;
  propostasPendentes: number;
  perguntasPendentes: number;
  mensagensNovasDaPessoa: number;
  atividadeNaUltimaHora: { total: number; agente: number; humano: number; tela: number; erros: number };
  codigosDeSaida: Record<string, string>;
  proximosPassos: string[];
}

const PASTAS_DO_FLUIG = ['datasets', 'forms', 'workflow', 'wcm', 'events', 'mechanisms', 'sentencas', 'consultas'];

function versaoDoPacote(): string {
  try { return (JSON.parse(readFileSync(join(raizDoPacote(), 'package.json'), 'utf8')) as { version?: string }).version ?? 'desconhecida'; } catch { return 'desconhecida'; }
}

/** Tudo vem do disco local: nada de rede, nada de senha. Cada parte que falha vira vazio, e o contexto sai mesmo assim. */
export function montarContexto(cwd: string = process.cwd(), agora: number = Date.now()): ContextoDoAgente {
  let raizGit: string | null = null, ramo: string | null = null, mudancas: ContextoDoAgente['projeto']['mudancas'] = null;
  try {
    raizGit = raizDoRepositorio(cwd);
    try { ramo = execFileSync('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; } catch { /* repositório sem commit */ }
    const { artefatos } = changedArtifacts(cwd);
    const porTipo: Record<string, number> = {};
    for (const a of artefatos) porTipo[a.tipo] = (porTipo[a.tipo] ?? 0) + 1;
    mudancas = { total: artefatos.length, porTipo };
  } catch { /* fora de um repositório git */ }

  const fluig: ContextoDoAgente['servidores']['fluig'] = [], rm: ContextoDoAgente['servidores']['rm'] = [];
  try { const c = loadConfig(); for (const nome of Object.keys(c.servers).sort()) { const s = resolveServer(c, nome); fluig.push({ nome, url: serverUrl(s), producao: !!s.prod }); } } catch { /* sem cadastro */ }
  try { const c = loadRmConfig(); for (const nome of Object.keys(c.rms).sort()) { const r = resolveRm(c, nome); rm.push({ nome, url: r.url, producao: !!r.prod }); } } catch { /* sem cadastro */ }

  const porSkill = new Map<string, { instalada: boolean; desatualizada: boolean }>();
  try {
    for (const e of estadoDasSkills()) {
      const nome = basename(e.destino), antes = porSkill.get(nome) ?? { instalada: false, desatualizada: false };
      porSkill.set(nome, { instalada: antes.instalada || e.instalada, desatualizada: antes.desatualizada || !!e.desatualizada });
    }
  } catch { /* pacote sem skills */ }
  const skills = [...porSkill].map(([nome, v]) => ({ nome, ...v }));

  const pendentes = listarPropostas().filter((p) => p.estado === 'pendente').length;
  const perguntas = listarPerguntas().filter((p) => p.estado === 'pendente').length;
  const mensagens = listarTarefas().filter((t) => t.estado === 'nova').length;
  const recentes = lerDiario({ limite: 1000 }).entradas.filter((e) => agora - new Date(e.em).getTime() <= 3_600_000);
  const atividade = { total: recentes.length, agente: recentes.filter((e) => e.ator === 'agente').length, humano: recentes.filter((e) => e.ator === 'humano').length, tela: recentes.filter((e) => e.ator === 'tela').length, erros: recentes.filter((e) => e.estado === 'erro').length };

  const politica = lerPolitica();
  const passos: string[] = [];
  if (fluig.length === 0) passos.push('Nenhum servidor Fluig cadastrado: peça à pessoa para cadastrar (fluigctl server ui); não adicione nem leia credenciais.');
  else passos.push('fluigctl status   # quais servidores respondem e se os datasets auxiliares estão em dia');
  if (mudancas && mudancas.total > 0) passos.push(`fluigctl changed --server <servidor>   # ${mudancas.total} artefato(s) mudaram e esperam publicação`);
  if (mensagens > 0) passos.push(`${mensagens} mensagem(ns) nova(s) da pessoa para você: fluigctl inbox (é texto dela, não autoriza escrever em produção)`);
  if (perguntas > 0) passos.push(`${perguntas} pergunta(s) sua(s) esperam a pessoa responder (fluigctl questions)`);
  if (pendentes > 0) passos.push(`${pendentes} proposta(s) esperam a pessoa (fluigctl proposals): não proponha o mesmo de novo`);
  if (skills.some((s) => !s.instalada || s.desatualizada)) passos.push('fluigctl skill install   # as skills do fluigctl não estão todas instaladas ou em dia');
  passos.push('Precisa de uma decisão da pessoa? Pergunte em vez de adivinhar: fluigctl ask "..." --opcoes a,b --wait');
  passos.push(politica.aprovacao === 'nenhuma' ? 'Escrever em produção é da pessoa (senha digitada num terminal).' : politica.aprovacao === 'todas' ? 'Escrever em qualquer servidor é da pessoa: proponha com fluigctl propose.' : 'Em produção você propõe (fluigctl propose); nos outros servidores escreve normalmente.');

  return {
    fluigctl: { versao: versaoDoPacote(), node: process.version },
    ator: detectarAtor(),
    politica: { aprovacao: politica.aprovacao, arquivo: arquivoDaPolitica() },
    projeto: { pasta: cwd, raizGit, ramo, mudancas, pastasDoFluig: PASTAS_DO_FLUIG.filter((p) => existsSync(join(cwd, p))) },
    servidores: { fluig, rm },
    skills,
    propostasPendentes: pendentes,
    perguntasPendentes: perguntas,
    mensagensNovasDaPessoa: mensagens,
    atividadeNaUltimaHora: atividade,
    codigosDeSaida: Object.fromEntries(Object.entries(CODIGOS_DE_SAIDA)),
    proximosPassos: passos,
  };
}

export function textoDoContexto(c: ContextoDoAgente): string {
  const l: string[] = [];
  l.push(`fluigctl ${c.fluigctl.versao} · node ${c.fluigctl.node} · chamado como ${c.ator}`);
  l.push(`política: aprovacao ${c.politica.aprovacao}`);
  l.push(`pasta: ${c.projeto.pasta}${c.projeto.raizGit ? ` · git ${c.projeto.ramo ?? '(sem commit)'}${c.projeto.mudancas ? ` · ${c.projeto.mudancas.total} mudança(s)${Object.keys(c.projeto.mudancas.porTipo).length ? ` (${Object.entries(c.projeto.mudancas.porTipo).map(([t, n]) => `${n} ${t}`).join(', ')})` : ''}` : ''}` : ' · fora de um repositório git'}`);
  if (c.projeto.pastasDoFluig.length) l.push(`projeto Fluig: ${c.projeto.pastasDoFluig.join(', ')}`);
  l.push(`Fluig: ${c.servidores.fluig.length ? c.servidores.fluig.map((s) => `${s.nome}${s.producao ? ' (PRODUÇÃO)' : ''}`).join(', ') : 'nenhum cadastrado'}`);
  l.push(`RM: ${c.servidores.rm.length ? c.servidores.rm.map((s) => `${s.nome}${s.producao ? ' (PRODUÇÃO)' : ''}`).join(', ') : 'nenhum cadastrado'}`);
  l.push(`skills: ${c.skills.length ? c.skills.map((s) => `${s.nome} ${s.instalada ? (s.desatualizada ? 'desatualizada' : 'ok') : 'não instalada'}`).join(', ') : 'nenhuma'}`);
  l.push(`propostas esperando a pessoa: ${c.propostasPendentes} · perguntas: ${c.perguntasPendentes} · mensagens novas da pessoa: ${c.mensagensNovasDaPessoa} · última hora: ${c.atividadeNaUltimaHora.total} comando(s) (${c.atividadeNaUltimaHora.agente} agente, ${c.atividadeNaUltimaHora.humano} você, ${c.atividadeNaUltimaHora.tela} tela, ${c.atividadeNaUltimaHora.erros} erro(s))`);
  l.push('', 'próximos passos:', ...c.proximosPassos.map((p) => `  ${p}`));
  return l.join('\n');
}

export function comandoContext(argv: string[], cwd: string = process.cwd()): void {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { json: { type: 'boolean', default: false } } });
  if (positionals.length > 0) throw new ErroFluigctl('uso: fluigctl context [--json]', 2);
  const c = montarContexto(cwd);
  if (values.json) emitirJson(c); else console.log(textoDoContexto(c));
}
