import { execFileSync } from 'node:child_process';
import { relative, resolve } from 'node:path';

import { lintarPasta } from '../commands/lint.js';
import { serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { cardIndexClient } from '../fluig/cardindex-service.js';
import { IndiceDoProjeto } from '../usages/usos.js';
import { ProjectError, type openProject } from './project.js';
import type { serverSettings } from './servers.js';

type Projeto = ReturnType<typeof openProject>;
export type EstadoNoGit = 'M' | 'A' | 'D' | '?';
export interface ArquivoDoProcesso { path: string; nome: string; tipo: 'diagrama' | 'formulario' | 'script'; estado?: EstadoNoGit }
export interface UsoDoProcesso { tipo: 'dataset' | 'mecanismo'; nome: string; path: string; usos: number; estado?: EstadoNoGit }
/** De onde veio o formulário do processo: `local` (o diagrama traz o nome), `servidor` (o número foi traduzido pela conexão), ou por que não deu. */
export type SituacaoDoFormulario = 'nenhum' | 'local' | 'servidor' | 'sem-conexao' | 'nao-achado';
export interface FormularioDoProcesso { cardIndex: string; situacao: SituacaoDoFormulario; nome?: string; pasta?: string; aviso?: string }
export interface ProcessoDaTela {
  chave: string; id: string; nome: string; temDiagrama: boolean;
  formulario: FormularioDoProcesso;
  arquivos: ArquivoDoProcesso[];
  usados: UsoDoProcesso[];
  /** Quantos arquivos do processo (e do formulário) mudaram no git. */
  mudados: number;
  /** O que a tela de Publicar mudanças filtra: o que é do processo (já marcado) e o que ele só usa (visível, desmarcado). */
  itens: { proprios: string[]; usados: string[] };
}
export interface ProcessosDaTela { processos: ProcessoDaTela[]; truncado: boolean; git: boolean }

const entidades = (texto: string): string =>
  texto.replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Id, nome e formulário do processo, lidos da linha BpmnProcess do `.process` (sem interpretar o resto do XML). */
function identificar(projeto: Projeto, caminho: string): { id: string; nome: string; cardIndex: string } | undefined {
  try {
    const arquivo = projeto.diagramFile(caminho);
    if (arquivo.kind !== 'text') return undefined;
    const tag = /<bpmn2:BpmnProcess\b[^>]*>/.exec(arquivo.content)?.[0];
    if (!tag) return undefined;
    const attr = (n: string) => new RegExp(`\\s${n}="([^"]*)"`).exec(tag)?.[1];
    return { id: entidades(attr('id') ?? ''), nome: entidades(attr('name') ?? ''), cardIndex: entidades(attr('cardIndex') ?? '').trim() };
  } catch { return undefined; }
}

const listar = (projeto: Projeto, pasta: string) => {
  try { return projeto.tree(pasta); } catch { return { entries: [], truncated: false }; }
};
const LIMITE_ARQUIVOS = 300;
/** Os arquivos de uma pasta e das subpastas (até 3 níveis), sem seguir nada fora do que a árvore do projeto já mostra. */
function arquivosEm(projeto: Projeto, pasta: string, nivel = 0, saida: string[] = []): string[] {
  for (const e of listar(projeto, pasta).entries) {
    if (saida.length >= LIMITE_ARQUIVOS) break;
    if (e.kind === 'file') saida.push(e.path);
    else if (nivel < 3) arquivosEm(projeto, e.path, nivel + 1, saida);
  }
  return saida;
}
const existePasta = (projeto: Projeto, pasta: string): boolean => { try { projeto.tree(pasta); return true; } catch { return false; } };

/** O estado de cada arquivo no git, relativo à raiz do projeto. Sem git (ou fora de um repositório), vazio: a tela só não mostra o estado. */
function estadosNoGit(raiz: string): { estados: Map<string, EstadoNoGit>; git: boolean } {
  try {
    const topo = execFileSync('git', ['-C', raiz, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
    const saida = execFileSync('git', ['-C', raiz, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
    const partes = saida.split('\0');
    const estados = new Map<string, EstadoNoGit>();
    for (let i = 0; i < partes.length; i++) {
      const p = partes[i]!;
      if (p.length < 4) continue;
      const xy = p.slice(0, 2), caminho = p.slice(3);
      if (/[RC]/.test(xy)) i++; // renomeado ou copiado: o próximo registro é o caminho de origem
      const rel = relative(resolve(raiz), resolve(topo, caminho)).split(/[\\/]/).join('/');
      if (rel.startsWith('..')) continue;
      estados.set(rel, xy === '??' ? '?' : xy.includes('D') ? 'D' : xy.includes('A') ? 'A' : 'M');
    }
    return { estados, git: true };
  } catch { return { estados: new Map(), git: false }; }
}

const TEXTO = /\.(js|html?|json|xml|ftl)$/i;
const MAX_TEXTO = 512 * 1024;
const lerTexto = (projeto: Projeto, caminho: string): string | undefined => {
  if (!TEXTO.test(caminho)) return undefined;
  try { const f = projeto.file(caminho); return f.kind === 'text' && f.size <= MAX_TEXTO ? f.content : undefined; } catch { return undefined; }
};

/**
 * Os arquivos de cada processo, só para a tela agrupar o que já existe no disco: o diagrama `workflow/diagrams/<nome>.process`, os scripts
 * `workflow/scripts/<nome>.<evento>.js` (o prefixo é o nome do arquivo do diagrama, como o Studio e o push usam) e o formulário que o
 * diagrama aponta (`cardIndex`: um nome vale direto; um número é o do servidor e precisa da lista de formulários da conexão). Também
 * mostra os datasets e mecanismos que o código do processo e do formulário chamam e o estado de cada arquivo no git. Nada é movido nem
 * escrito. Scripts sem diagrama viram um processo à parte, para não sumirem.
 */
export function processosDoProjeto(projeto: Projeto, nomesDosFormularios?: ReadonlyMap<number, string>): ProcessosDaTela {
  const diagramas = listar(projeto, 'workflow/diagrams'), scripts = listar(projeto, 'workflow/scripts');
  const { estados, git } = estadosNoGit(projeto.root);
  const porChave = new Map<string, ProcessoDaTela>();
  for (const e of diagramas.entries) {
    if (e.kind !== 'file' || !e.name.endsWith('.process')) continue;
    const chave = e.name.slice(0, -'.process'.length), info = identificar(projeto, e.path);
    porChave.set(chave, { chave, id: info?.id || chave, nome: info?.nome || '', temDiagrama: true, formulario: { cardIndex: info?.cardIndex ?? '', situacao: 'nenhum' }, arquivos: [{ path: e.path, nome: e.name, tipo: 'diagrama' }], usados: [], mudados: 0, itens: { proprios: [], usados: [] } });
  }
  const chaves = [...porChave.keys()].sort((a, b) => b.length - a.length);
  for (const e of scripts.entries) {
    if (e.kind !== 'file' || !e.name.endsWith('.js')) continue;
    // O prefixo mais longo vence: "a.b" e "a" podem coexistir.
    const dono = chaves.find((c) => e.name.startsWith(`${c}.`)) ?? e.name.slice(0, -'.js'.length).replace(/\.[^.]*$/, '');
    if (!dono) continue;
    let processo = porChave.get(dono);
    if (!processo) { processo = { chave: dono, id: dono, nome: '', temDiagrama: false, formulario: { cardIndex: '', situacao: 'nenhum' }, arquivos: [], usados: [], mudados: 0, itens: { proprios: [], usados: [] } }; porChave.set(dono, processo); }
    processo.arquivos.push({ path: e.path, nome: e.name.slice(dono.length + 1, -'.js'.length), tipo: 'script' });
  }

  // Candidatos a "usado por": os datasets (pelo nome do arquivo) e os mecanismos do projeto.
  const candidatos = new Map<string, { tipo: 'dataset' | 'mecanismo'; path: string }>();
  for (const path of arquivosEm(projeto, 'datasets')) if (/\.js$/i.test(path)) candidatos.set(path.replace(/^.*\//, '').replace(/\.js$/i, ''), { tipo: 'dataset', path });
  for (const path of arquivosEm(projeto, 'mechanisms')) if (/\.js$/i.test(path)) { const n = path.replace(/^.*\//, '').replace(/\.js$/i, ''); if (!candidatos.has(n)) candidatos.set(n, { tipo: 'mecanismo', path }); }

  for (const p of porChave.values()) {
    // O formulário: o que o diagrama aponta.
    const ci = p.formulario.cardIndex;
    if (ci && ci !== '0') {
      const numerico = /^\d+$/.test(ci);
      const nome = numerico ? nomesDosFormularios?.get(Number(ci)) : ci;
      if (numerico && !nomesDosFormularios) p.formulario = { cardIndex: ci, situacao: 'sem-conexao', aviso: `O diagrama aponta o formulário nº ${ci} do servidor: escolha uma conexão no Contexto para achar a pasta dele.` };
      else if (!nome) p.formulario = { cardIndex: ci, situacao: 'nao-achado', aviso: `O servidor não tem um formulário nº ${ci}.` };
      else {
        const pasta = `forms/${nome}`;
        if (/[\\]|\.\./.test(nome) || !existePasta(projeto, pasta)) p.formulario = { cardIndex: ci, situacao: 'nao-achado', nome, aviso: `O formulário "${nome}" não tem pasta em forms/ neste projeto.` };
        else {
          p.formulario = { cardIndex: ci, situacao: numerico ? 'servidor' : 'local', nome, pasta };
          for (const path of arquivosEm(projeto, pasta)) p.arquivos.push({ path, nome: path.slice(pasta.length + 1), tipo: 'formulario' });
        }
      }
    }
    const ordem = { diagrama: 0, formulario: 1, script: 2 };
    p.arquivos.sort((a, b) => (a.tipo === b.tipo ? a.nome.localeCompare(b.nome, 'pt-BR') : ordem[a.tipo] - ordem[b.tipo]));
    for (const a of p.arquivos) { const s = estados.get(a.path); if (s) { a.estado = s; p.mudados++; } }

    // Datasets e mecanismos que o código do processo e do formulário chamam (nome entre aspas ou em chamada; log e comentário não contam).
    const lidos = p.arquivos.filter((a) => a.tipo !== 'diagrama').flatMap((a) => { const t = lerTexto(projeto, a.path); return t === undefined ? [] : [{ caminho: a.path, texto: t }]; });
    if (lidos.length) {
      const indice = new IndiceDoProjeto(lidos);
      for (const [nome, c] of [...candidatos].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'))) {
        if (!lidos.some((l) => l.texto.includes(nome))) continue;
        const usos = indice.procurar(nome).usos.filter((u) => u.tipo === 'chamada' || u.tipo === 'texto').length;
        if (usos > 0) { const s = estados.get(c.path); p.usados.push({ tipo: c.tipo, nome, path: c.path, usos, ...(s ? { estado: s } : {}) }); }
      }
    }
    // O que a tela de Publicar mudanças filtra. Scripts entram pelo id do processo; o que o processo só usa fica visível, mas desmarcado.
    if (p.temDiagrama) p.itens.proprios.push(`diagram:${p.arquivos.find((a) => a.tipo === 'diagrama')!.path}`);
    if (p.arquivos.some((a) => a.tipo === 'script')) p.itens.proprios.push(`process:${p.id}`);
    if (p.formulario.pasta) p.itens.proprios.push(`form:${p.formulario.pasta}`);
    for (const u of p.usados) p.itens.usados.push(`${u.tipo === 'dataset' ? 'dataset' : 'mechanism'}:${u.path}`);
  }
  const processos = [...porChave.values()].sort((a, b) => a.chave.localeCompare(b.chave, 'pt-BR'));
  return { processos, truncado: diagramas.truncated || scripts.truncated, git };
}

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const so = (body: unknown, permitidas: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  if (Object.keys(body).some((k) => !permitidas.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
};

export interface ProcessosWebOptions {
  /** Só para testes: a lista de formulários do servidor (número -> nome). */
  formularios?: (servidor: Parameters<typeof serverUrl>[0], senha: string) => Promise<Array<{ documentId: number; documentDescription: string }>>;
}

/** As abas por processo na tela. Ler é livre em qualquer servidor: a lista de formulários da conexão só é lida, e só quando o diagrama aponta um número. */
export function processosDaTela(settings: ReturnType<typeof serverSettings>, options: ProcessosWebOptions = {}) {
  const lerFormularios = options.formularios ?? (async (server, senha) => (await cardIndexClient(serverUrl(server), server.companyId, server.username, senha, server.userCode)).listForms());
  return {
    /** Sem conexão: tudo o que é local. Com conexão, os formulários que o diagrama aponta por número também são achados. */
    async listar(project: Projeto, body: unknown): Promise<ProcessosDaTela & { formulariosNaoLidos?: string }> {
      const b = so(body, ['server', 'revision']);
      if (b['server'] === undefined) return processosDoProjeto(project);
      const acesso = settings.access(b['server'], b['revision']);
      let nomes: Map<number, string> | undefined, erro: string | undefined;
      try {
        nomes = new Map((await lerFormularios(acesso.server, acesso.password)).map((f) => [f.documentId, f.documentDescription]));
        acesso.validate();
      } catch (e) {
        if (e instanceof ProjectError) throw e;
        erro = 'Não foi possível ler os formulários do servidor; o que o diagrama aponta por número fica sem pasta.';
      }
      return { ...processosDoProjeto(project, nomes), ...(erro ? { formulariosNaoLidos: erro } : {}) };
    },

    /** A conferência de código só dos arquivos de um processo (diagrama não entra: não é código). */
    async conferir(project: Projeto, body: unknown) {
      const b = so(body, ['chave', 'server', 'revision']);
      if (typeof b['chave'] !== 'string' || !b['chave'] || b['chave'].length > 200) return fail(400, 'Processo inválido.');
      let lista = processosDoProjeto(project);
      let p = lista.processos.find((x) => x.chave === b['chave']);
      if (!p) return fail(404, 'Esse processo não existe mais. Atualize a lista.');
      // Quando o diagrama aponta o formulário por número e há conexão, resolve a pasta para incluir o HTML e os JS/events dele no lint.
      if (b['server'] !== undefined && p.formulario.situacao === 'sem-conexao') {
        const acesso = settings.access(b['server'], b['revision']);
        try {
          const nomes = new Map((await lerFormularios(acesso.server, acesso.password)).map((f) => [f.documentId, f.documentDescription]));
          acesso.validate();
          lista = processosDoProjeto(project, nomes);
          p = lista.processos.find((x) => x.chave === b['chave']) ?? p;
        } catch (e) {
          if (e instanceof ProjectError) throw e;
          // Se a leitura da lista de formulários falhar, confere pelo menos os scripts locais.
        }
      }
      const alvos = p.arquivos.filter((a) => a.tipo !== 'diagrama' && /\.(js|html?)$/i.test(a.path)).map((a) => a.path);
      if (!alvos.length) return { conferidos: 0, erros: 0, avisos: 0, achados: [], truncado: false };
      try {
        const r = lintarPasta({ base: project.root, alvos });
        const erros = r.achados.filter((a) => a.severidade === 'erro').length;
        return { conferidos: r.conferidos, erros, avisos: r.achados.length - erros, achados: r.achados.slice(0, 200), truncado: r.achados.length > 200 };
      } catch (e) { return fail(e instanceof ErroFluigctl ? 409 : 500, e instanceof ErroFluigctl ? e.message : 'Não foi possível conferir.'); }
    },
  };
}
