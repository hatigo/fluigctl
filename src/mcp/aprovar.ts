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
 * elicitation (o cliente abre o cartão para a pessoa, o agente não vê nem responde) e só executa se a pessoa aprovar.
 * O diálogo é um cartão Aprovar/Recusar, sem campos: tudo o que a pessoa precisa está na mensagem. Formulário com campo obrigatório o
 * T3 Code recusa sozinho, sem mostrar nada (https://github.com/pingdotgg/t3code/issues/35996); o esquema vazio aparece nele e no
 * terminal do Claude Code. Accept = aprovar e executar; Decline = recusar; Cancel (Esc) = continua pendente. O conteúdo da resposta é
 * ignorado. A execução (`decisoesDeProposta`) confere a impressão digital dos arquivos, a revisão do cadastro, e grava histórico e
 * diário. O clique no diálogo é a confirmação humana; a senha que vai ao servidor é a do cadastro (variável, arquivo ou Keychain).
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

/** Sem campos e sem `required`: o cliente mostra só Aprovar/Recusar (Accept/Decline). */
export const ESQUEMA_DO_DIALOGO = { type: 'object', properties: {} } as const;

function resumoDaSimulacao(r: Record<string, unknown>): string {
  if (Array.isArray(r['resultados'])) {
    return (r['resultados'] as Array<{ rotulo: string; estado: string; resumo: string }>).map((x) => `${x.rotulo} (${x.estado}): ${x.resumo}`).join(' | ');
  }
  if (r['acao'] === 'mover') {
    const de = r['de'] as { estado: number; nome: string; sequencia: number; responsavel: string };
    return `está na ${de.estado}${de.nome ? ` "${de.nome}"` : ''}, iria para a ${String(r['para'])}${de.responsavel ? ` (hoje com ${de.responsavel})` : ''}` +
      (r['pulouServiceTask'] ? '. Move como gestor e pula a service task: o script dela não roda' : '');
  }
  if (r['acao'] === 'disparar') {
    const de = r['de'] as { estado: number; nome: string };
    return `está na service task ${de.estado}${de.nome ? ` "${de.nome}"` : ''} (System:Auto); o job seria redisparado e o script dela roda de novo`;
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
    '',
    `Aprovar = executar agora ${producao ? 'em PRODUÇÃO' : `em ${p.servidor}`}; Recusar = descartar a proposta. Para pedir ajuste, recuse e diga ao agente no chat. Fechar sem escolher deixa a proposta pendente.`,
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
    const resposta = await elicitar({ message: mensagem(p, producao, resumoDaSimulacao(sim)), requestedSchema: ESQUEMA_DO_DIALOGO });

    if (resposta.action === 'decline') {
      return {
        decisao: 'recusada',
        proposta: decisoes.recusar(p.id, 'Recusada pela pessoa no diálogo do cliente.'),
        instrucao: 'A pessoa recusou; pergunte no chat o que ajustar antes de propor de novo.',
      };
    }
    if (resposta.action !== 'accept') {
      return { decisao: 'nenhuma', proposta: lerProposta(p.id), instrucao: 'A pessoa fechou o diálogo sem decidir. A proposta continua pendente; não chame fluig_approve de novo sem ela pedir.' };
    }

    const feito = await decisoes.executar(project, p.id, false);
    return { decisao: 'aprovada', ...feito };
  };
}
