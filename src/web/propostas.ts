import { resolve } from 'node:path';

import { raizDoRepositorio } from '../commands/changed.js';
import { registrar as registrarNoDiario } from '../diario.js';
import { criarTarefa } from '../tarefas.js';
import { agenteEsperando, arquivarDecididas, decidirProposta, digitalDoItem, lerProposta, listarPropostas, vincularTarefaDoAjuste, type PedidoDePublicacao, type PedidoDeSolicitacao, type Proposta } from '../propostas.js';
import { ProjectError, type openProject } from './project.js';

/**
 * As propostas na tela (aba Pendentes): a pessoa vê o que o agente propôs, simula o que mudaria agora e aprova ou recusa. Aprovar executa
 * pelos mesmos caminhos de Publicar mudanças e das ações do suporte (simulação, senha digitada em produção, histórico, diário), nunca por
 * outro processo; o que vale é o que está guardado na proposta, não o que o navegador mandar.
 */
type Projeto = ReturnType<typeof openProject>;
interface Executor {
  executar(project: Projeto, body: unknown): Promise<{ simulado: boolean; producao: boolean; resultados: Array<{ id: string; rotulo: string; estado: string; resumo: string }> }>;
}
interface Acoes { acao(body: unknown): Promise<Record<string, unknown>> }

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const so = (body: unknown, permitidas: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  if (Object.keys(body).some((k) => !permitidas.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
};
const ID = /^[a-f0-9]{8}$/;

export function propostasDaTela(mudancas: Executor, acoes: Acoes) {
  let ocupada = false;
  const pendente = (id: unknown): Proposta => {
    if (typeof id !== 'string' || !ID.test(id)) return fail(400, 'Proposta inválida.');
    const p = lerProposta(id);
    if (!p) return fail(404, 'Essa proposta não existe mais.');
    if (p.estado !== 'pendente') return fail(409, `Essa proposta já foi decidida (${p.estado}).`);
    return p;
  };
  const diario = (p: Proposta, acao: string, estado: 'ok' | 'erro', mensagem: string): void => registrarNoDiario({ ator: 'tela', comando: `Proposta · ${acao}`, efeito: 'leitura', simulacao: false, servidor: p.servidor, projeto: p.projeto, args: p.id, estado, mensagem });

  return {
    /** Todas as propostas, as pendentes primeiro. Só lê. */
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
          const res = await mudancas.executar(project, { ...base, itens: pedido.itens, ...(pedido.desde ? { desde: pedido.desde } : {}) });
          r = res as unknown as Record<string, unknown>;
          const ruins = res.resultados.filter((x) => x.estado === 'erro' || x.estado === 'pasta');
          falhou = ruins.length ? ruins.map((x) => `${x.rotulo}: ${x.resumo}`).join(' | ') : undefined;
          if (!simular && !falhou) r = { ...r, resumo: res.resultados.map((x) => `${x.rotulo}: ${x.resumo}`).join(' | ') };
        } else {
          const pedido = p.pedido as PedidoDeSolicitacao;
          r = await acoes.acao({ ...base, numero: pedido.numero, acao: pedido.acao === 'mover' ? 'mover' : 'cancelar', ...(pedido.para === undefined ? {} : { para: pedido.para }), ...(pedido.de === undefined ? {} : { de: pedido.de }), ...(pedido.comentario ? { comentario: pedido.comentario } : {}) });
          const c = r['conferencia'] as { texto?: string } | undefined;
          if (!simular) r = { ...r, resumo: `${pedido.acao === 'mover' ? 'Movida' : 'Cancelada'}${c?.texto ? `. ${c.texto}` : ''}` };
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
