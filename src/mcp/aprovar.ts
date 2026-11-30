import { ErroFluigctl } from '../errors.js';
import { comoPublicar, lerProposta, type Proposta } from '../propostas.js';
import { acoesDeSolicitacao, type AcoesOptions } from '../web/acoes-solicitacao.js';
import { mudancasDoProjeto, type MudancasOptions } from '../web/mudancas.js';
import { operationHistory, type OperationHistoryOptions } from '../web/operation-history.js';
import { openProject } from '../web/project.js';
import { serverSettings, type ServerOptions } from '../web/servers.js';
import { decisoesDeProposta, type DecisoesDeps } from './decisoes.js';

/**
 * Aprovar uma proposta sem sair do cliente MCP, e o único jeito de decidir uma: o servidor simula, mostra o resultado num diálogo de
 * elicitation (o Claude Code abre o formulário para a pessoa, o agente não vê nem responde) e só executa se a pessoa escolher aprovar.
 * A execução (`decisoesDeProposta`) confere a impressão digital dos arquivos, a revisão do cadastro, e grava histórico e diário. O clique
 * no diálogo é a confirmação humana; a senha que vai ao servidor é a do cadastro (variável, arquivo ou Keychain).
 */
export interface Elicitacao { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }
export type Elicitar = (params: { message: string; requestedSchema: Record<string, unknown> }) => Promise<Elicitacao>;

export interface AprovacaoDeps {
  servers?: ServerOptions;
  history?: OperationHistoryOptions;
  mudancas?: MudancasOptions;
  acoes?: AcoesOptions;
  propostas?: DecisoesDeps;
}

const ESQUEMA = {
  type: 'object',
  properties: {
    decisao: {
      type: 'string',
      title: 'Decisão',
      enum: ['aprovar', 'recusar', 'ajustar'],
      enumNames: ['Aprovar e executar agora', 'Recusar', 'Pedir ajuste ao agente'],
    },
    comentario: {
      type: 'string',
      title: 'Comentário',
      description: 'Motivo da recusa ou o que ajustar. Opcional ao aprovar.',
      maxLength: 300,
    },
  },
  required: ['decisao'],
};

function resumoDaSimulacao(r: Record<string, unknown>): string {
  if (Array.isArray(r['resultados'])) {
    return (r['resultados'] as Array<{ rotulo: string; estado: string; resumo: string }>).map((x) => `${x.rotulo} (${x.estado}): ${x.resumo}`).join(' | ');
  }
  if (r['acao'] === 'mover') {
    const de = r['de'] as { estado: number; nome: string; sequencia: number; responsavel: string };
    return `está na ${de.estado}${de.nome ? ` "${de.nome}"` : ''}, iria para a ${String(r['para'])}${de.responsavel ? ` (hoje com ${de.responsavel})` : ''}`;
  }
  if (r['acao'] === 'cancelar') return `A solicitação ${String(r['numero'])} (processo ${String(r['processId'])}, versão ${String(r['versao'])}) seria cancelada.`;
  return typeof r['resumo'] === 'string' ? r['resumo'] : 'Simulação concluída sem detalhes.';
}

function mensagem(p: Proposta, producao: boolean, simulacao: string): string {
  return [
    `${producao ? '[PRODUÇÃO] ' : ''}${p.titulo}`,
    ...comoPublicar(p).map((c) => `Como: ${c}`),
    `Simulação: ${simulacao}`,
    ...(p.motivo ? [`Motivo: ${p.motivo}`] : []),
    `Servidor ${p.servidor} · proposta ${p.id} · por ${p.ator}`,
  ].join('\n');
}

export function criarAprovacao(deps: AprovacaoDeps = {}) {
  const settings = serverSettings(deps.servers);
  const history = operationHistory(deps.history);
  const registrar = (e: Parameters<typeof history.record>[0]): void => { try { history.record(e); } catch { /* histórico é melhor esforço */ } };
  const mudancas = mudancasDoProjeto(settings, { registrar, ...deps.mudancas });
  const acoes = acoesDeSolicitacao(settings, { registrar, ...deps.acoes });
  const decisoes = decisoesDeProposta(
    settings,
    { executar: (project, body, opcoes) => mudancas.executar(project, body, opcoes) },
    { acao: (body) => acoes.acao(body) },
    { ator: 'humano', ...deps.propostas },
  );

  return async function aprovar(id: string, elicitar: Elicitar) {
    const p = lerProposta(id);
    if (!p) throw new ErroFluigctl(`não achei a proposta ${id}`, 3);
    if (p.estado !== 'pendente') throw new ErroFluigctl(`a proposta ${id} já foi decidida (${p.estado})`, 6);
    const project = openProject(p.projeto);
    const producao = !!settings.destination(p.servidor, settings.list().revision).server.prod;
    const sim = await decisoes.executar(project, p.id, true);
    const resposta = await elicitar({ message: mensagem(p, producao, resumoDaSimulacao(sim)), requestedSchema: ESQUEMA });

    if (resposta.action === 'decline') {
      return { decisao: 'recusada', proposta: decisoes.recusar(p.id, 'Recusada pela pessoa no diálogo do cliente.') };
    }
    if (resposta.action !== 'accept') {
      return { decisao: 'nenhuma', proposta: lerProposta(p.id), instrucao: 'A pessoa fechou o diálogo sem decidir. A proposta continua pendente; não chame fluig_approve de novo sem ela pedir.' };
    }
    const decisao = resposta.content?.['decisao'];
    const comentario = typeof resposta.content?.['comentario'] === 'string' ? resposta.content['comentario'].trim() : '';

    if (decisao === 'recusar') {
      return { decisao: 'recusada', proposta: decisoes.recusar(p.id, comentario || undefined) };
    }
    if (decisao === 'ajustar') {
      if (!comentario) throw new ErroFluigctl('pedir ajuste precisa de um comentário dizendo o que mudar; a proposta continua pendente', 2);
      return { decisao: 'ajuste', proposta: decisoes.ajustar(p.id, comentario), instrucao: 'A pessoa pediu ajuste: leia o comentário em proposta.resultado, ajuste e proponha de novo.' };
    }
    if (decisao !== 'aprovar') throw new ErroFluigctl('decisão inválida no diálogo; a proposta continua pendente', 2);

    const feito = await decisoes.executar(project, p.id, false);
    return { decisao: 'aprovada', ...feito };
  };
}
