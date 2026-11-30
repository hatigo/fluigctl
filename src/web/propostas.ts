import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

import { raizDoRepositorio } from '../commands/changed.js';
import { lintarArquivo, type Achado } from '../lint/lint.js';
import { agenteEsperando, arquivarDecididas, digitalDoItem, lerProposta, listarPropostas, type PedidoDePublicacao } from '../propostas.js';
import { ProjectError, type openProject } from './project.js';

/**
 * As propostas na tela (aba Pendentes), só para acompanhar: a pessoa vê o que o agente propôs e revisa lint e diff. A tela não decide
 * nada: aprovar, recusar ou pedir ajuste é só no diálogo do cliente MCP (`fluig_approve`). Limpar tira da lista as já decididas.
 */
type Projeto = ReturnType<typeof openProject>;

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const so = (body: unknown, permitidas: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  if (Object.keys(body).some((k) => !permitidas.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
};
const ID = /^[a-f0-9]{8}$/;
const MAX_DIFF_BYTES = 24_000;

/** Os arquivos relativos à raiz do git que compõem um item de publicação, para lint e diff na revisão da proposta. */
function arquivosDoItem(raizGit: string, raizProjeto: string, id: string): string[] {
  const i = id.indexOf(':');
  const tipo = id.slice(0, i), alvo = id.slice(i + 1);
  const saida: string[] = [];
  const coletar = (caminho: string): void => {
    if (!existsSync(caminho)) return;
    if (statSync(caminho).isDirectory()) { for (const n of readdirSync(caminho).sort()) if (n !== 'node_modules' && n !== '.git' && !n.startsWith('.')) coletar(join(caminho, n)); }
    else saida.push(relative(raizGit, caminho).split('\\').join('/'));
  };
  const coletarScripts = (pasta: string, prefixo: string): void => {
    if (!existsSync(pasta)) return;
    for (const n of readdirSync(pasta).sort()) if (n.startsWith(`${prefixo}.`) && n.endsWith('.js')) saida.push(relative(raizGit, join(pasta, n)).split('\\').join('/'));
  };
  if (tipo === 'process') {
    const pastaDiag = join(raizProjeto, 'workflow', 'diagrams');
    let prefixo = alvo;
    if (existsSync(pastaDiag)) {
      const achados = readdirSync(pastaDiag).filter((n) => n.endsWith('.process') && /<bpmn2:BpmnProcess id="([^"]*)"/.exec(readFileSync(join(pastaDiag, n), 'latin1'))?.[1] === alvo);
      if (achados.length === 1) prefixo = basename(achados[0]!, '.process');
    }
    coletarScripts(join(raizProjeto, 'workflow', 'scripts'), prefixo);
  } else if (tipo === 'diagram') {
    const abs = join(raizGit, alvo);
    coletar(abs);
    if (existsSync(abs)) coletarScripts(join(dirname(dirname(abs)), 'scripts'), basename(abs).replace(/\.process$/i, ''));
  } else coletar(join(raizGit, alvo));
  return [...new Set(saida)].sort();
}

export function propostasDaTela() {
  return {
    /**
     * Todas as propostas, as pendentes primeiro. Só lê. Uma proposta de publicar do projeto aberto, ainda pendente, ganha `desatualizada`
     * quando algum arquivo mudou depois que foi proposta: aprovar no diálogo seria recusado, então a tela já avisa.
     */
    listar(body: unknown, project?: Projeto) {
      so(body, []);
      const propostas = listarPropostas().map((q) => {
        // O agente que espera a decisão avisa; a tela mostra se um pedido de ajuste chega na hora ou se é preciso levá-lo.
        const p = q.estado === 'pendente' ? { ...q, agenteEsperando: agenteEsperando(q.id) } : q;
        if (!project || p.estado !== 'pendente' || p.tipo !== 'publicar' || resolve(p.projeto) !== resolve(project.root)) return p;
        try {
          const raiz = raizDoRepositorio(project.root);
          return { ...p, desatualizada: (p.pedido as PedidoDePublicacao).itens.some((item) => { const d = digitalDoItem(raiz, project.root, item); return d === 'ausente' || p.digitais[item] === 'ausente' || d !== p.digitais[item]; }) };
        } catch { return p; }
      });
      return { propostas };
    },

    /** Revisão local de uma proposta de publicação: achados do lint e diff no git dos arquivos propostos. Só lê. */
    revisao(project: Projeto, body: unknown) {
      const b = so(body, ['id']);
      if (typeof b['id'] !== 'string' || !ID.test(b['id'])) return fail(400, 'Proposta inválida.');
      const p = lerProposta(b['id']);
      if (!p) return fail(404, 'Essa proposta não existe mais.');
      if (p.tipo !== 'publicar') return { arquivos: [], lint: { erros: 0, avisos: 0, achados: [], truncado: false }, diff: '', diffTruncado: false };
      if (resolve(p.projeto) !== resolve(project.root)) return fail(409, `Essa proposta é do projeto ${p.projeto}: abra esse workspace.`);
      const pedido = p.pedido as PedidoDePublicacao;
      const raiz = raizDoRepositorio(project.root);
      const arquivos = [...new Set(pedido.itens.flatMap((id) => arquivosDoItem(raiz, project.root, id)))].sort();
      const achados: Achado[] = [];
      for (const arq of arquivos) {
        try {
          const abs = join(raiz, arq);
          if (!existsSync(abs) || statSync(abs).size > 512 * 1024) continue;
          const texto = readFileSync(abs, 'utf8');
          for (const a of lintarArquivo(arq, texto)) achados.push(a);
        } catch { /* arquivo ilegível */ }
      }
      const erros = achados.filter((a) => a.severidade === 'erro').length;
      const ordenados = [...achados.filter((a) => a.severidade === 'erro'), ...achados.filter((a) => a.severidade !== 'erro')];
      let diff = '', diffTruncado = false;
      if (arquivos.length > 0) {
        try {
          const args = pedido.desde ? ['diff', '--no-color', `${pedido.desde}...HEAD`, '--', ...arquivos] : ['diff', '--no-color', 'HEAD', '--', ...arquivos];
          const bruto = execFileSync('git', ['-C', raiz, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, maxBuffer: 4 * 1024 * 1024 });
          // Arquivos novos não versionados não aparecem no `git diff HEAD`: lista o conteúdo resumido deles.
          const novos = execFileSync('git', ['-C', raiz, 'ls-files', '--others', '--exclude-standard', '--', ...arquivos], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).split('\n').map((l) => l.trim()).filter(Boolean);
          const partes = [bruto.trim()];
          for (const n of novos) {
            try {
              const conteudo = readFileSync(join(raiz, n), 'utf8').slice(0, 4000);
              partes.push(`--- /dev/null\n+++ b/${n} (arquivo novo)\n${conteudo.split('\n').map((l) => `+${l}`).join('\n')}`);
            } catch { /* ignora binário */ }
          }
          const junto = partes.filter(Boolean).join('\n\n');
          if (junto.length > MAX_DIFF_BYTES) { diff = junto.slice(0, MAX_DIFF_BYTES); diffTruncado = true; } else diff = junto;
        } catch { /* sem git ou sem commit anterior */ }
      }
      return { arquivos, lint: { erros, avisos: achados.length - erros, achados: ordenados.slice(0, 50), truncado: ordenados.length > 50 }, diff, diffTruncado };
    },

    /** Tira da lista as já decididas (ficam guardadas fora da tela). As pendentes não mexem. */
    limpar(body: unknown) {
      so(body, []);
      const n = arquivarDecididas();
      return { removidas: n };
    },
  };
}
