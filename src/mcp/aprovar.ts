import { ErroFluigctl } from '../errors.js';
import { lerProposta, type Proposta } from '../propostas.js';
import { acoesDeSolicitacao, type AcoesOptions } from '../web/acoes-solicitacao.js';
import { mudancasDoProjeto, type MudancasOptions } from '../web/mudancas.js';
import { operationHistory, type OperationHistoryOptions } from '../web/operation-history.js';
import { openProject } from '../web/project.js';
import { propostasDaTela, type PropostasDeps } from '../web/propostas.js';
import { serverSettings, type ServerOptions } from '../web/servers.js';

/**
 * Aprovar uma proposta sem sair do cliente MCP: o servidor simula, mostra o resultado num diálogo de elicitation (o Claude Code abre o
 * formulário para a pessoa, o agente não vê nem responde) e só executa se a pessoa escolher aprovar. A execução é a mesma da tela
 * (`propostasDaTela`): impressão digital dos arquivos, revisão do cadastro, histórico e diário. O clique no diálogo é a confirmação
 * humana que em produção a tela pede com a senha digitada; a senha que vai ao servidor é a do cadastro (variável, arquivo ou Keychain).
 */
export interface Elicitacao { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }
export type Elicitar = (params: { message: string; requestedSchema: Record<string, unknown> }) => Promise<Elicitacao>;

export interface AprovacaoDeps {
  servers?: ServerOptions;
  history?: OperationHistoryOptions;
  mudancas?: MudancasOptions;
  acoes?: AcoesOptions;
  propostas?: PropostasDeps;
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
  const propostas = propostasDaTela(
    { executar: (project, body, opcoes) => mudancas.executar(project, body, opcoes) },
    { acao: (body) => acoes.acao(body) },
    settings,
    { ator: 'humano', ...deps.propostas },
  );

  return async function aprovar(id: string, elicitar: Elicitar) {
    const p = lerProposta(id);
    if (!p) throw new ErroFluigctl(`não achei a proposta ${id}`, 3);
    if (p.estado !== 'pendente') throw new ErroFluigctl(`a proposta ${id} já foi decidida (${p.estado})`, 6);
    const project = openProject(p.projeto);
    const revision = settings.list().revision;
    const corpo = { id: p.id, server: p.servidor, revision };

    const producao = !!settings.destination(p.servidor, revision).server.prod;
    const sim = await propostas.executar(project, { ...corpo, simular: true }) as Record<string, unknown>;
    const resposta = await elicitar({ message: mensagem(p, producao, resumoDaSimulacao(sim)), requestedSchema: ESQUEMA });

    if (resposta.action === 'decline') {
      return { decisao: 'recusada', ...propostas.recusar({ id: p.id, motivo: 'Recusada pela pessoa no diálogo do cliente.' }) };
    }
    if (resposta.action !== 'accept') {
      return { decisao: 'nenhuma', proposta: lerProposta(p.id), instrucao: 'A pessoa fechou o diálogo sem decidir. A proposta continua pendente; não chame fluig_approve de novo sem ela pedir.' };
    }
    const decisao = resposta.content?.['decisao'];
    const comentario = typeof resposta.content?.['comentario'] === 'string' ? resposta.content['comentario'].trim() : '';

    if (decisao === 'recusar') {
      return { decisao: 'recusada', ...propostas.recusar({ id: p.id, ...(comentario ? { motivo: comentario } : {}) }) };
    }
    if (decisao === 'ajustar') {
      if (!comentario) throw new ErroFluigctl('pedir ajuste precisa de um comentário dizendo o que mudar; a proposta continua pendente', 2);
      return { decisao: 'ajuste', ...propostas.ajustar({ id: p.id, comentario }), instrucao: 'A pessoa pediu ajuste: leia o comentário em proposta.resultado, ajuste e proponha de novo.' };
    }
    if (decisao !== 'aprovar') throw new ErroFluigctl('decisão inválida no diálogo; a proposta continua pendente', 2);

    const senha = producao ? settings.access(p.servidor, revision).password : undefined;
    const feito = await propostas.executar(project, { ...corpo, simular: false, ...(senha ? { senha } : {}) });
    return { decisao: 'aprovada', ...feito };
  };
}
