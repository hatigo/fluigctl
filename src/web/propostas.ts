import { execFileSync } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

import { raizDoRepositorio } from '../commands/changed.js';
import { adicionarMembro, criarGrupo } from '../commands/group.js';
import { liberarVersao } from '../commands/process-versions.js';
import { registrar as registrarNoDiario, type Ator } from '../diario.js';
import { ErroFluigctl } from '../errors.js';
import type { PromptSenha } from '../guard.js';
import { lintarArquivo, type Achado } from '../lint/lint.js';
import { criarTarefa } from '../tarefas.js';
import { agenteEsperando, arquivarDecididas, decidirProposta, digitalDoItem, lerProposta, listarPropostas, vincularTarefaDoAjuste, type PedidoDeGrupo, type PedidoDePublicacao, type PedidoDeSolicitacao, type PedidoDeVersao, type Proposta } from '../propostas.js';
import { ProjectError, type openProject } from './project.js';
import type { serverSettings } from './servers.js';

/**
 * As propostas na tela (aba Pendentes): a pessoa vê o que o agente propôs, revisa lint e diff, simula o que mudaria agora e aprova ou recusa.
 * Aprovar executa pelos mesmos caminhos de Publicar mudanças, das ações do suporte, de grupos e de versões (simulação, senha digitada em
 * produção, histórico, diário), nunca por outro processo; o que vale é o que está guardado na proposta, não o que o navegador mandar.
 */
type Projeto = ReturnType<typeof openProject>;
interface Executor {
  executar(project: Projeto, body: unknown, opcoes?: { permitirCommitados?: boolean }): Promise<{ simulado: boolean; producao: boolean; resultados: Array<{ id: string; rotulo: string; estado: string; resumo: string }> }>;
}
interface Acoes { acao(body: unknown): Promise<Record<string, unknown>> }
export interface PropostasDeps {
  criarGrupo?: typeof criarGrupo;
  adicionarMembro?: typeof adicionarMembro;
  liberarVersao?: typeof liberarVersao;
  agora?: () => number;
  /** Quem decide no diário: a tela, ou a pessoa num diálogo do cliente MCP. */
  ator?: Ator;
}

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const so = (body: unknown, permitidas: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  if (Object.keys(body).some((k) => !permitidas.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
};
const iguais = (a: string, b: string): boolean => { const x = Buffer.from(a, 'utf8'), y = Buffer.from(b, 'utf8'); return x.length === y.length && timingSafeEqual(x, y); };
const ID = /^[a-f0-9]{8}$/;
const MAX_ERROS = 5, TRAVA_MS = 60_000, MAX_DIFF_BYTES = 24_000;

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

export function propostasDaTela(mudancas: Executor, acoes: Acoes, settings?: ReturnType<typeof serverSettings>, deps: PropostasDeps = {}) {
  const agora = deps.agora ?? Date.now;
  const errosSenha = { n: 0, ate: 0 };
  let ocupada = false;
  const pendente = (id: unknown): Proposta => {
    if (typeof id !== 'string' || !ID.test(id)) return fail(400, 'Proposta inválida.');
    const p = lerProposta(id);
    if (!p) return fail(404, 'Essa proposta não existe mais.');
    if (p.estado !== 'pendente') return fail(409, `Essa proposta já foi decidida (${p.estado}).`);
    return p;
  };
  const diario = (p: Proposta, acao: string, estado: 'ok' | 'erro', mensagem: string): void => registrarNoDiario({ ator: deps.ator ?? 'tela', comando: `Proposta · ${acao}`, efeito: 'leitura', simulacao: false, servidor: p.servidor, projeto: p.projeto, args: p.id, estado, mensagem });

  return {
    /**
     * Todas as propostas, as pendentes primeiro. Só lê. Uma proposta de publicar do projeto aberto, ainda pendente, ganha `desatualizada`
     * quando algum arquivo mudou depois que foi proposta: aprovar seria recusado, então a tela avisa antes do clique.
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

    recusar(body: unknown) {
      const b = so(body, ['id', 'motivo']);
      const p = pendente(b['id']);
      if (b['motivo'] !== undefined && (typeof b['motivo'] !== 'string' || b['motivo'].length > 300)) return fail(400, 'O motivo tem até 300 caracteres.');
      const motivo = typeof b['motivo'] === 'string' && b['motivo'].trim() ? b['motivo'].trim() : 'Recusada pela pessoa.';
      const nova = decidirProposta(p.id, 'recusada', motivo);
      diario(p, 'recusar', 'ok', `${p.titulo}: ${motivo}`);
      return { proposta: nova };
    },

    /** A pessoa não recusa: pede uma mudança. O texto vai para quem propôs (`proposals wait`), que propõe de novo já ajustado. */
    ajustar(body: unknown) {
      const b = so(body, ['id', 'comentario']);
      const p = pendente(b['id']);
      if (typeof b['comentario'] !== 'string' || !b['comentario'].trim() || b['comentario'].length > 500) return fail(400, 'Diga o que ajustar (1 a 500 caracteres).');
      const comentario = b['comentario'].trim();
      const nova = decidirProposta(p.id, 'ajuste', comentario);
      diario(p, 'pedir ajuste', 'ok', `${p.titulo}: ${comentario}`);
      // Só mudar o estado da proposta não chega ao agente que não está em `proposals wait`: o pedido também vai para a caixa de entrada
      // (fluigctl inbox, o hook e o contexto), com o número da proposta, para ele propor de novo já ajustado.
      try {
        const t = criarTarefa({ tipo: 'nota', texto: `Ajuste pedido na proposta ${p.id} (${p.titulo.slice(0, 150)}): ${comentario} — leia fluigctl proposals show ${p.id}, ajuste e proponha de novo.`, contexto: { projeto: p.projeto, servidor: p.servidor } });
        vincularTarefaDoAjuste(p.id, t.id);
      } catch { /* a caixa de entrada é um reforço: o pedido já está na proposta */ }
      return { proposta: nova };
    },

    /**
     * Simula (não escreve) ou executa a proposta. Só vale na conexão e no projeto em que foi proposta, e só se os arquivos continuam como
     * estavam quando foi proposta. Executar em produção pede a senha digitada, como em qualquer outra escrita da tela.
     */
    async executar(project: Projeto, body: unknown) {
      const b = so(body, ['id', 'server', 'revision', 'simular', 'senha']);
      const p = pendente(b['id']);
      if (typeof b['simular'] !== 'boolean') return fail(400, 'Diga se é só simulação.');
      const simular = b['simular'];
      if (b['server'] !== p.servidor) return fail(409, `Essa proposta é para ${p.servidor}: escolha essa conexão no Contexto.`);
      if (ocupada) return fail(409, 'Há uma proposta sendo executada. Aguarde.');
      ocupada = true;
      try {
        const base = { server: p.servidor, revision: b['revision'], simular, ...(typeof b['senha'] === 'string' ? { senha: b['senha'] } : {}) };
        let r: Record<string, unknown>;
        let falhou: string | undefined;
        if (p.tipo === 'publicar') {
          const pedido = p.pedido as PedidoDePublicacao;
          if (resolve(p.projeto) !== resolve(project.root)) return fail(409, `Essa proposta é do projeto ${p.projeto}: abra esse workspace.`);
          const raiz = raizDoRepositorio(project.root);
          for (const item of pedido.itens) {
            const atual = digitalDoItem(raiz, project.root, item);
            if (atual === 'ausente' || p.digitais[item] === 'ausente' || atual !== p.digitais[item]) return fail(409, `${item.replace(/^[a-z]+:/, '')} mudou depois que o agente propôs. Peça uma nova proposta para aprovar o que está agora.`);
          }
          const res = await mudancas.executar(project, { ...base, itens: pedido.itens, ...(pedido.desde ? { desde: pedido.desde } : {}) }, { permitirCommitados: true });
          r = res as unknown as Record<string, unknown>;
          const ruins = res.resultados.filter((x) => x.estado === 'erro' || x.estado === 'pasta');
          falhou = ruins.length ? ruins.map((x) => `${x.rotulo}: ${x.resumo}`).join(' | ') : undefined;
          if (!simular && !falhou) r = { ...r, resumo: res.resultados.map((x) => `${x.rotulo}: ${x.resumo}`).join(' | ') };
        } else if (p.tipo === 'solicitacao') {
          const pedido = p.pedido as PedidoDeSolicitacao;
          r = await acoes.acao({ ...base, numero: pedido.numero, acao: pedido.acao === 'mover' ? 'mover' : 'cancelar', ...(pedido.para === undefined ? {} : { para: pedido.para }), ...(pedido.de === undefined ? {} : { de: pedido.de }), ...(pedido.comentario ? { comentario: pedido.comentario } : {}) });
          const c = r['conferencia'] as { texto?: string } | undefined;
          if (!simular) r = { ...r, resumo: `${pedido.acao === 'mover' ? 'Movida' : 'Cancelada'}${c?.texto ? `. ${c.texto}` : ''}` };
        } else {
          if (!settings) return fail(503, 'Cadastro de servidores indisponível.');
          if (b['senha'] !== undefined && (typeof b['senha'] !== 'string' || b['senha'].length > 4096)) return fail(400, 'Senha inválida.');
          const senha = typeof b['senha'] === 'string' ? b['senha'] : '';
          const acesso = settings.access(p.servidor, b['revision']);
          if (!simular && acesso.server.prod) {
            if (!senha) return fail(400, 'Esta ação escreve em produção: digite a senha para confirmar.');
            if (agora() < errosSenha.ate) return fail(429, 'Muitas tentativas erradas. Aguarde um minuto.');
            if (!iguais(senha, acesso.password)) {
              errosSenha.n++;
              if (errosSenha.n >= MAX_ERROS) { errosSenha.n = 0; errosSenha.ate = agora() + TRAVA_MS; }
              return fail(403, 'A senha digitada não confere. Nada foi alterado.');
            }
            errosSenha.n = 0;
          }
          const prompt: PromptSenha = async () => senha;
          const o = { server: acesso.server, senha: acesso.password, prompt };
          try {
            if (p.tipo === 'grupo') {
              const pedido = p.pedido as PedidoDeGrupo;
              if (pedido.acao === 'criar') {
                const res = await (deps.criarGrupo ?? criarGrupo)(o, pedido.grupo, pedido.descricao ?? pedido.grupo, simular);
                const resumo = res.jaExistia ? `O grupo ${pedido.grupo} já existe no servidor.` : simular ? `O grupo ${pedido.grupo} seria criado em ${p.servidor}.` : `Grupo ${pedido.grupo} criado e conferido no servidor.`;
                r = { simulado: simular, producao: !!acesso.server.prod, acao: 'criar-grupo', grupo: pedido.grupo, jaExistia: res.jaExistia, resumo };
              } else {
                const res = await (deps.adicionarMembro ?? adicionarMembro)(o, pedido.grupo, pedido.login!, simular);
                const resumo = res.jaEstava ? `${pedido.login} (${res.colleagueId}) já está no grupo ${pedido.grupo}.` : simular ? `${pedido.login} (${res.colleagueId}) entraria no grupo ${pedido.grupo} em ${p.servidor}.` : `${pedido.login} (${res.colleagueId}) entrou no grupo ${pedido.grupo} (conferido no servidor).`;
                r = { simulado: simular, producao: !!acesso.server.prod, acao: 'adicionar-membro', grupo: pedido.grupo, login: pedido.login, colleagueId: res.colleagueId, jaEstava: res.jaEstava, resumo };
              }
            } else {
              const pedido = p.pedido as PedidoDeVersao;
              const res = await (deps.liberarVersao ?? liberarVersao)(o, pedido.processId, simular);
              const resumo = simular ? `A versão ${res.versao} de ${pedido.processId} seria liberada em ${p.servidor}.` : `Versão ${res.versao} de ${pedido.processId} liberada${res.mensagem ? ` · ${res.mensagem.slice(0, 160)}` : ''}.`;
              r = { simulado: simular, producao: !!acesso.server.prod, acao: 'liberar-versao', processId: pedido.processId, versao: res.versao, resumo };
            }
            acesso.validate();
          } catch (erro) {
            if (erro instanceof ProjectError) throw erro;
            if (erro instanceof ErroFluigctl) {
              if (erro.codigo === 5) return fail(403, 'A senha digitada não confere. Nada foi alterado.');
              if (erro.codigo === 2 || erro.codigo === 3 || erro.codigo === 6) return fail(erro.codigo === 6 ? 409 : erro.codigo === 3 ? 404 : 400, erro.message);
              return fail(502, erro.message);
            }
            return fail(502, 'Não foi possível concluir a operação no servidor.');
          }
        }
        if (simular) return { ...r, proposta: p };
        const resultado = falhou ?? String(r['resumo'] ?? 'Executada.');
        const nova = decidirProposta(p.id, falhou ? 'falhou' : 'executada', resultado);
        diario(p, 'aprovar', falhou ? 'erro' : 'ok', `${p.titulo}: ${resultado}`);
        return { ...r, proposta: nova };
      } catch (erro) {
        // Recusas antes de escrever (senha, conferências) deixam a proposta pendente; falha do servidor numa execução real pode ter escrito:
        // a proposta fecha como falhou, para não ser aprovada de novo às cegas.
        if (erro instanceof ProjectError && erro.status >= 500 && b['simular'] === false) {
          try { decidirProposta(p.id, 'falhou', `${erro.message} Confira o servidor antes de propor de novo.`); } catch { /* já decidida */ }
        }
        throw erro;
      } finally { ocupada = false; }
    },
  };
}
