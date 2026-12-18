import { resolve } from 'node:path';

import { raizDoRepositorio } from '../commands/changed.js';
import { descreverPlano, digitalDaCopia, executarCopia, planejarCopia, type OpcoesDe } from '../commands/form-records-copy.js';
import { adicionarMembro, criarGrupo } from '../commands/group.js';
import { criarJob, excluirJob } from '../commands/job.js';
import { liberarVersao } from '../commands/process-versions.js';
import { registrar as registrarNoDiario, type Ator } from '../diario.js';
import { ErroFluigctl } from '../errors.js';
import { JOB_SINCRONIZACAO_DE_DATASET } from '../fluig/dataset-admin-rest.js';
import type { PromptSenha } from '../guard.js';
import { decidirProposta, digitalDoItem, lerProposta, validarItensDeMove, type ItemDeMove, type PedidoDeCopiaDeRegistros, type PedidoDeGrupo, type PedidoDeJob, type PedidoDeMoveEmLote, type PedidoDePublicacao, type PedidoDeSolicitacao, type PedidoDeVersao, type Proposta } from '../propostas.js';
import { ProjectError, type openProject } from '../web/project.js';
import type { serverSettings } from '../web/servers.js';
import { executarMoveEmLote, simularMoveEmLote } from './mover-em-lote.js';

/**
 * O que a pessoa decide sobre uma proposta, no diálogo do `fluig_approve`: recusar ou executar (simulando antes). É o único
 * caminho que decide uma proposta. Executar usa os mesmos caminhos de Publicar mudanças, das ações do suporte, de grupos e de versões
 * (impressão digital dos arquivos, revisão do cadastro, histórico, diário); o que vale é o que está guardado na proposta. O clique em
 * aprovar no diálogo é a confirmação humana: em produção, a senha que vai ao porteiro e ao servidor é a do cadastro.
 */
type Projeto = ReturnType<typeof openProject>;
interface Executor {
  executar(project: Projeto, body: unknown, opcoes?: { permitirCommitados?: boolean }): Promise<{ simulado: boolean; producao: boolean; resultados: Array<{ id: string; rotulo: string; estado: string; resumo: string }> }>;
}
interface Acoes { acao(body: unknown): Promise<Record<string, unknown>> }
export interface DecisoesDeps {
  criarGrupo?: typeof criarGrupo;
  adicionarMembro?: typeof adicionarMembro;
  liberarVersao?: typeof liberarVersao;
  criarJob?: typeof criarJob;
  excluirJob?: typeof excluirJob;
  /** Quem decide no diário: a pessoa, no diálogo do cliente MCP. */
  ator?: Ator;
  /** Para testes: como falar com o servidor de destino de uma cópia de registros. */
  opcoesDeRegistros?: OpcoesDe;
}

const MAX_MOTIVO = 300;

export function decisoesDeProposta(settings: ReturnType<typeof serverSettings>, mudancas: Executor, acoes: Acoes, deps: DecisoesDeps = {}) {
  let ocupada = false;
  const pendente = (id: string): Proposta => {
    const p = lerProposta(id);
    if (!p) throw new ErroFluigctl(`não achei a proposta ${id}`, 3);
    if (p.estado !== 'pendente') throw new ErroFluigctl(`a proposta ${id} já foi decidida (${p.estado})`, 6);
    return p;
  };
  /** Simular é o `job add|delete --dry-run`: lê o dataset e o agendador, e os avisos (job duplicado, sincronização desligada) vão para o cartão. */
  const executarJob = async (o: Parameters<typeof criarJob>[0], p: Proposta, pedido: PedidoDeJob, simular: boolean, producao: boolean): Promise<Record<string, unknown>> => {
    if (pedido.acao === 'criar') {
      const res = await (deps.criarJob ?? criarJob)(o, { datasetId: pedido.datasetId, cron: pedido.cron, descricao: pedido.descricao }, simular);
      const duplicado = res.existentes.length > 0;
      const avisos = res.avisos.length ? ` Avisos: ${res.avisos.join(' | ')}` : '';
      const resumo = simular
        ? `${duplicado ? 'ATENÇÃO, JÁ EXISTE job de sincronização deste dataset: aprovar cria outro. ' : ''}Criaria em ${p.servidor} o job de sincronização (tipo ${JOB_SINCRONIZACAO_DE_DATASET}) de ${pedido.datasetId} com "${pedido.cron}"${pedido.descricao ? `, descrição "${pedido.descricao}"` : ''}.${avisos}`
        : `Job "${res.job!.jobId}" criado em ${p.servidor}, próxima execução ${res.job!.nextExecution ?? '-'} (conferido no agendador).${avisos}`;
      return { simulado: simular, producao, acao: 'criar-job', datasetId: pedido.datasetId, cron: pedido.cron, duplicado, avisos: res.avisos, ...(res.job ? { job: res.job } : {}), resumo };
    }
    const res = await (deps.excluirJob ?? excluirJob)(o, { jobId: pedido.jobId, datasetId: pedido.datasetId }, simular);
    const resumo = simular
      ? `Apagaria o job "${res.job.jobId}" (${res.job.jobType ?? `tipo ${res.job.jobTypeInt}`}${res.job.nextExecution ? `, próxima execução ${res.job.nextExecution}` : ''}) de ${p.servidor}.`
      : `Job "${res.job.jobId}" apagado de ${p.servidor}.${res.aindaListado ? ' Aviso: o agendador ainda lista o job (a lista já foi vista atrasada depois de apagar); confira com fluigctl job ls em instantes.' : ''}`;
    return { simulado: simular, producao, acao: 'apagar-job', job: res.job, aindaListado: res.aindaListado, resumo };
  };
  const diario = (p: Proposta, acao: string, estado: 'ok' | 'erro', mensagem: string): void => registrarNoDiario({ ator: deps.ator ?? 'humano', comando: `Proposta · ${acao}`, efeito: 'leitura', simulacao: false, servidor: p.servidor, projeto: p.projeto, args: p.id, estado, mensagem });

  return {
    recusar(id: string, motivo?: string): Proposta {
      const p = pendente(id);
      const texto = motivo?.trim() ? motivo.trim().slice(0, MAX_MOTIVO) : 'Recusada pela pessoa.';
      const nova = decidirProposta(p.id, 'recusada', texto);
      diario(p, 'recusar', 'ok', `${p.titulo}: ${texto}`);
      return nova;
    },

    /**
     * Simula (não escreve) ou executa a proposta, no projeto em que foi proposta e só se os arquivos continuam como estavam quando foi
     * proposta. Executar fecha a proposta como executada ou falhou.
     */
    async executar(project: Projeto, id: string, simular: boolean): Promise<Record<string, unknown> & { proposta: Proposta }> {
      const p = pendente(id);
      if (ocupada) throw new ErroFluigctl('há uma proposta sendo executada; aguarde', 6);
      ocupada = true;
      try {
        const revision = settings.list().revision;
        const acesso = settings.access(p.servidor, revision);
        // O porteiro de produção dos executores confere a senha recebida com a do cadastro: aqui ela é a própria do cadastro.
        const base = { server: p.servidor, revision, simular, ...(!simular && acesso.server.prod ? { senha: acesso.password } : {}) };
        let r: Record<string, unknown>;
        let falhou: string | undefined;
        if (p.tipo === 'publicar') {
          const pedido = p.pedido as PedidoDePublicacao;
          if (resolve(p.projeto) !== resolve(project.root)) throw new ErroFluigctl(`essa proposta é do projeto ${p.projeto}`, 6);
          const raiz = raizDoRepositorio(project.root);
          for (const item of pedido.itens) {
            const atual = digitalDoItem(raiz, project.root, item);
            if (atual === 'ausente' || p.digitais[item] === 'ausente' || atual !== p.digitais[item]) throw new ErroFluigctl(`${item.replace(/^[a-z]+:/, '')} mudou depois que o agente propôs. Peça uma nova proposta para aprovar o que está agora.`, 6);
          }
          const res = await mudancas.executar(project, { ...base, itens: pedido.itens, ...(pedido.desde ? { desde: pedido.desde } : {}), ...(pedido.opcoes && Object.keys(pedido.opcoes).length ? { opcoes: pedido.opcoes } : {}) }, { permitirCommitados: true });
          // Formulário novo sem --create: a tela escolheria a pasta; numa proposta, o caminho é propor de novo com as flags de criação.
          for (const x of res.resultados) if (x.estado === 'pasta') x.resumo = 'Formulário novo (não existe neste servidor): proponha de novo com --create [--parent-id <pasta>] [--dataset-name ds] (no fluig_propose: criar, pastaPai, nomeDataset).';
          r = res as unknown as Record<string, unknown>;
          const ruins = res.resultados.filter((x) => x.estado === 'erro' || x.estado === 'pasta');
          falhou = ruins.length ? ruins.map((x) => `${x.rotulo}: ${x.resumo}`).join(' | ') : undefined;
          if (!simular && !falhou) r = { ...r, resumo: res.resultados.map((x) => `${x.rotulo}: ${x.resumo}`).join(' | ') };
        } else if (p.tipo === 'solicitacao') {
          const pedido = p.pedido as PedidoDeSolicitacao;
          r = await acoes.acao({ ...base, numero: pedido.numero, acao: pedido.acao, ...(pedido.para === undefined ? {} : { para: pedido.para }), ...(pedido.de === undefined ? {} : { de: pedido.de }), ...(pedido.comentario ? { comentario: pedido.comentario } : {}), ...(pedido.gestor ? { gestor: true } : {}) });
          const c = r['conferencia'] as { texto?: string } | undefined;
          if (!simular) r = { ...r, resumo: `${pedido.acao === 'mover' ? 'Movida' : pedido.acao === 'disparar' ? 'Job redisparado' : 'Cancelada'}${c?.texto ? `. ${c.texto}` : ''}` };
        } else if (p.tipo === 'solicitacoes') {
          const pedido = p.pedido as PedidoDeMoveEmLote;
          const itens = validarItensDeMove(pedido.itens);
          const mover = (item: ItemDeMove, sim: boolean) => acoes.acao({
            server: p.servidor, revision, simular: sim, ...(!sim && acesso.server.prod ? { senha: acesso.password } : {}),
            numero: item.numero, acao: 'mover', para: item.para, de: item.de, ...(pedido.comentario ? { comentario: pedido.comentario } : {}),
          });
          const producao = !!acesso.server.prod;
          if (simular) {
            r = { simulado: true, producao, acao: 'mover-lote', ...(await simularMoveEmLote(itens, mover)) };
          } else {
            const res = await executarMoveEmLote(itens, mover);
            r = { simulado: false, producao, acao: 'mover-lote', ...res };
            // Lote parcial fecha como "falhou" com a lista: não se aprova de novo às cegas, propõe-se só o que faltou.
            if (res.movidas < itens.length) falhou = res.resumo;
          }
        } else {
          const prompt: PromptSenha = async () => acesso.password;
          const o = { server: acesso.server, senha: acesso.password, prompt };
          try {
            if (p.tipo === 'registros') {
              const pedido = p.pedido as PedidoDeCopiaDeRegistros;
              // O instantâneo guardado é o que se escreve: se o arquivo da proposta foi mexido, a digital não bate e nada vai.
              if (!Array.isArray(pedido.registros) || digitalDaCopia(pedido.registros) !== p.digitais['registros']) {
                throw new ErroFluigctl('os registros guardados na proposta não batem com a impressão digital de quando foi proposta. Peça uma nova proposta.', 6);
              }
              const oDestino = deps.opcoesDeRegistros ? deps.opcoesDeRegistros(acesso.server, acesso.password) : o;
              const plano = await planejarCopia({ ...oDestino, prompt }, pedido.formDestino, pedido.registros, pedido.chave);
              const de = `${pedido.origem} (formulário ${pedido.formOrigem}, lido em ${pedido.lidoEm})`;
              if (simular) {
                r = { simulado: true, producao: !!acesso.server.prod, acao: 'copiar-registros', criar: plano.criar.length, pular: plano.pular, resumo: plano.criar.length ? descreverPlano(plano, p.servidor, de) : `Nada a criar: os ${plano.pular.length} registro(s) já existem no destino (${pedido.chave}).\n${descreverPlano(plano, p.servidor, de)}` };
              } else {
                const res = await executarCopia({ ...oDestino, prompt }, plano);
                const contagens = res.criados.map((c) => `${c.cardId}${Object.keys(c.linhas).length ? ` (${Object.entries(c.linhas).map(([t, n]) => `${t}: ${n}`).join(', ')})` : ''}`);
                r = {
                  simulado: false, producao: !!acesso.server.prod, acao: 'copiar-registros', criados: res.criados, pular: res.pular,
                  resumo: `${res.criados.length} registro(s) criado(s) no formulário ${pedido.formDestino}, conferidos relendo cada um no fim (linhas por registro): ${contagens.join(', ') || 'nenhum'}${res.pular.length ? `; ${res.pular.length} pulado(s) (${pedido.chave} já existia)` : ''}.`,
                };
              }
            } else if (p.tipo === 'grupo') {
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
            } else if (p.tipo === 'job') {
              r = await executarJob(o, p, p.pedido as PedidoDeJob, simular, !!acesso.server.prod);
            } else {
              const pedido = p.pedido as PedidoDeVersao;
              const res = await (deps.liberarVersao ?? liberarVersao)(o, pedido.processId, simular);
              const resumo = simular ? `A versão ${res.versao} de ${pedido.processId} seria liberada em ${p.servidor}.` : `Versão ${res.versao} de ${pedido.processId} liberada${res.mensagem ? ` · ${res.mensagem.slice(0, 160)}` : ''}.`;
              r = { simulado: simular, producao: !!acesso.server.prod, acao: 'liberar-versao', processId: pedido.processId, versao: res.versao, resumo };
            }
            acesso.validate();
          } catch (erro) {
            if (erro instanceof ProjectError) throw erro;
            if (erro instanceof ErroFluigctl && [2, 3, 5, 6].includes(erro.codigo)) throw erro;
            throw new ProjectError(502, erro instanceof ErroFluigctl ? erro.message : 'Não foi possível concluir a operação no servidor.');
          }
        }
        if (simular) return { ...r, proposta: p };
        const resultado = falhou ?? String(r['resumo'] ?? 'Executada.');
        const nova = decidirProposta(p.id, falhou ? 'falhou' : 'executada', resultado);
        diario(p, 'aprovar', falhou ? 'erro' : 'ok', `${p.titulo}: ${resultado}`);
        return { ...r, proposta: nova };
      } catch (erro) {
        // Recusas antes de escrever (conferências) deixam a proposta pendente; falha do servidor numa execução real pode ter escrito:
        // a proposta fecha como falhou, para não ser aprovada de novo às cegas.
        if (erro instanceof ProjectError && erro.status >= 500 && !simular) {
          try { decidirProposta(p.id, 'falhou', `${erro.message} Confira o servidor antes de propor de novo.`); } catch { /* já decidida */ }
        }
        throw erro;
      } finally { ocupada = false; }
    },
  };
}
