import type { OperationHistoryEntry } from './operation-history.js';
import { cancelarSolicitacao, dispararJob, lerSolicitacao, moverSolicitacao, type OpcoesSolicitacao, type PortaSolicitacao, type ResultadoMove, type Solicitacao } from '../commands/request.js';
import type { Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { consultarDataset } from '../fluig/dataset-rest.js';
import { login } from '../fluig/session.js';
import { serverUrl } from '../config.js';
import { ProjectError } from './project.js';
import type { serverSettings } from './servers.js';

/**
 * As ações que escrevem numa solicitação, no detalhe do Suporte: mover para outra etapa e cancelar. Sempre em dois passos: `simular`
 * (não escreve nada: mostra o que seria feito) e depois a execução. Em produção a execução pede a senha digitada, que o porteiro
 * confere com a do ambiente (a digitada só autoriza; quem vai ao servidor é a do ambiente). Leitura nunca pede senha.
 */
export interface Etapa { estado: number; nome: string }

export interface AcoesOptions {
  /** Só para testes. */
  mover?: typeof moverSolicitacao;
  disparar?: typeof dispararJob;
  cancelar?: typeof cancelarSolicitacao;
  ler?: typeof lerSolicitacao;
  etapas?: (server: Server, senha: string, processId: string, versao: number) => Promise<Etapa[]>;
  porta?: PortaSolicitacao;
  agora?: () => number;
  /** Uma linha no histórico durável de operações (Operações → Carregar histórico local). */
  registrar?: (entrada: Partial<OperationHistoryEntry>) => void;
}

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const so = (body: unknown, permitidas: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  if (Object.keys(body).some((k) => !permitidas.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
};
const inteiro = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2_147_483_647 ? v : undefined);

/** Os estados de uma versão do processo, com o nome, para escolher o destino de um "mover". */
export async function listarEtapas(server: Server, senha: string, processId: string, versao: number): Promise<Etapa[]> {
  const url = serverUrl(server);
  const cookie = await login(url, server.username, senha);
  const igual = (campo: string, valor: string) => ({ campo, inicial: valor, final: valor, tipo: 1 as const });
  const linhas = (await consultarDataset(url, cookie, { nome: 'processState', restricoes: [igual('processStatePK.processId', processId), igual('processStatePK.version', String(versao))] }))?.linhas ?? [];
  return linhas.map((l) => ({ estado: Number(l['processStatePK.sequence']), nome: String(l['stateName'] ?? '') })).filter((e) => Number.isFinite(e.estado)).sort((a, b) => a.estado - b.estado);
}

const MAX_ERROS = 5, TRAVA_MS = 60_000;

export interface Conferencia { estado: 'conferida' | 'ainda-aberta' | 'nao-lida'; texto: string; onde: string }

/** Relê a solicitação depois de um "mover": conferida quando a tarefa de origem já não está aberta; diz onde ela está agora. */
export async function conferirMovimento(o: OpcoesSolicitacao, numero: number, sequenciaDeOrigem: number, ler: typeof lerSolicitacao): Promise<Conferencia> {
  let s: Solicitacao;
  try { s = await ler(o, numero); }
  catch { return { estado: 'nao-lida', onde: '', texto: 'O Fluig aceitou o pedido, mas não deu para reler a solicitação para conferir.' }; }
  const origem = s.movimentos.find((m) => m.sequencia === sequenciaDeOrigem);
  const aberta = !!origem && origem.ativo && origem.tarefas.some((t) => t.status === 0);
  const onde = s.status === 1 ? 'cancelada' : s.status === 2 ? 'finalizada' : s.movimentos.filter((m) => m.ativo).map((m) => `${m.estado} "${m.nomeEstado}"`).join(', ') || 'sem etapa ativa';
  return aberta
    ? { estado: 'ainda-aberta', onde, texto: 'O Fluig aceitou o pedido, mas a etapa de origem ainda aparece aberta: confira a solicitação antes de tentar de novo.' }
    : { estado: 'conferida', onde, texto: `Conferida: a etapa de origem saiu de cena; agora está em ${onde}.` };
}

export function acoesDeSolicitacao(settings: ReturnType<typeof serverSettings>, options: AcoesOptions = {}) {
  const agora = options.agora ?? Date.now;
  const erros = { n: 0, ate: 0 };
  let ocupada = false;

  return {
    /** As etapas da versão do processo de uma solicitação (para o destino de um "mover"). Só lê. */
    async etapas(body: unknown) {
      const b = so(body, ['server', 'revision', 'processo', 'versao']);
      const versao = inteiro(b['versao']);
      if (typeof b['processo'] !== 'string' || !/^[\w.-]{1,100}$/.test(b['processo']) || versao === undefined) return fail(400, 'Informe o processo e a versão.');
      const acesso = settings.access(b['server'], b['revision']);
      try {
        const etapas = await (options.etapas ?? listarEtapas)(acesso.server, acesso.password, b['processo'], versao);
        acesso.validate();
        return { etapas };
      } catch (erro) {
        if (erro instanceof ProjectError) throw erro;
        return fail(502, 'Não foi possível ler as etapas do processo no servidor.');
      }
    },

    /** Simula ou executa uma ação. A execução em produção exige `senha`; errar 5 vezes trava por 1 minuto. */
    async acao(body: unknown) {
      const b = so(body, ['server', 'revision', 'numero', 'acao', 'para', 'de', 'comentario', 'simular', 'senha', 'gestor']);
      const numero = inteiro(b['numero']);
      if (numero === undefined) return fail(400, 'Informe o número da solicitação.');
      if (b['acao'] !== 'mover' && b['acao'] !== 'cancelar' && b['acao'] !== 'disparar') return fail(400, 'Ação inválida.');
      if (typeof b['simular'] !== 'boolean') return fail(400, 'Diga se é só simulação.');
      const simular = b['simular'];
      const comentario = b['comentario'] === undefined ? undefined : typeof b['comentario'] === 'string' && b['comentario'].length <= 500 ? b['comentario'].trim() : fail(400, 'O comentário tem até 500 caracteres.');
      const para = b['para'] === undefined ? undefined : inteiro(b['para']);
      const de = b['de'] === undefined ? undefined : inteiro(b['de']);
      if (b['acao'] === 'mover' && para === undefined) return fail(400, 'Escolha a etapa de destino.');
      if (b['gestor'] !== undefined && (typeof b['gestor'] !== 'boolean' || b['acao'] !== 'mover')) return fail(400, 'Mover como gestor é verdadeiro ou falso, e só vale para mover.');
      const gestor = b['gestor'] === true;
      if (b['acao'] === 'cancelar' && !comentario) return fail(400, 'Informe o motivo do cancelamento: ele fica no histórico.');
      if (b['senha'] !== undefined && (typeof b['senha'] !== 'string' || b['senha'].length > 4096)) return fail(400, 'Senha inválida.');
      const senha = typeof b['senha'] === 'string' ? b['senha'] : '';

      const acesso = settings.access(b['server'], b['revision']);
      if (!simular && acesso.server.prod) {
        if (!senha) return fail(400, 'Esta ação escreve em produção: digite a senha para confirmar.');
        if (agora() < erros.ate) return fail(429, 'Muitas tentativas erradas. Aguarde um minuto.');
      }
      if (ocupada) return fail(409, 'Há uma ação em andamento. Aguarde.');
      ocupada = true;
      try {
        // A senha digitada só entra no porteiro de produção; quem vai ao servidor é a do ambiente.
        const o: OpcoesSolicitacao = { server: acesso.server, senha: acesso.password, prompt: async () => senha, ...(options.porta ? { porta: options.porta } : {}) };
        let resposta: Record<string, unknown>;
        if (b['acao'] === 'mover') {
          const r: ResultadoMove = await (options.mover ?? moverSolicitacao)(o, numero, para!, {}, comentario || undefined, simular, de, undefined, gestor);
          resposta = { acao: 'mover', ...(r.processId ? { processId: r.processId } : {}), de: { estado: r.de.estado, nome: r.de.nomeEstado, sequencia: r.de.sequencia, responsavel: r.de.tarefas.find((t) => t.status === 0)?.responsavel ?? '' }, para, assumida: r.assumida, ...(r.pulouServiceTask ? { pulouServiceTask: true } : {}) };
        } else if (b['acao'] === 'disparar') {
          const r = await (options.disparar ?? dispararJob)(o, numero, simular, de);
          resposta = { acao: 'disparar', de: { estado: r.de.estado, nome: r.de.nomeEstado, sequencia: r.de.sequencia, responsavel: 'System:Auto' } };
        } else {
          const s: Solicitacao = await (options.cancelar ?? cancelarSolicitacao)(o, numero, comentario!, simular);
          resposta = { acao: 'cancelar', processId: s.processId, versao: s.versao };
        }
        if (!simular) {
          erros.n = 0;
          const nomeDoServidor = String(b['server']), alvo = `${nomeDoServidor}${acesso.server.prod ? ' (produção)' : ''}`;
          const motivo = comentario ? ` Motivo: ${comentario}` : '';
          if (resposta['acao'] === 'cancelar') options.registrar?.({ domain: 'Suporte · solicitação', action: 'cancelar', state: 'verified', id: String(numero), target: alvo, message: `Cancelada e conferida (o Fluig mostra a solicitação cancelada).${motivo}` });
          else {
            const de = resposta['de'] as { estado: number; nome: string; sequencia: number };
            const repetiu = de.estado === para;
            // Reler depois de mover: a tarefa de origem tem de ter saído de cena. Se a leitura falhar, fica "aceito", sem afirmar o efeito.
            const conferencia = await conferirMovimento(o, numero, de.sequencia, options.ler ?? lerSolicitacao);
            resposta['conferencia'] = conferencia;
            const disparou = resposta['acao'] === 'disparar';
            const quem = disparou ? `Job redisparado na service task ${de.estado}${de.nome ? ` "${de.nome}"` : ''}.` : `${repetiu ? 'Etapa repetida' : 'Movida'}: de ${de.estado}${de.nome ? ` "${de.nome}"` : ''} para ${para}.`;
            const estadoDoHistorico = conferencia.estado === 'conferida' ? 'verified' : conferencia.estado === 'ainda-aberta' ? 'uncertain' : 'accepted';
            options.registrar?.({ domain: 'Suporte · solicitação', action: disparou ? 'fire-job' : repetiu ? 'repetir' : 'mover', state: estadoDoHistorico, id: String(numero), target: alvo, message: `${quem} ${conferencia.texto}${motivo}` });
          }
        }
        acesso.validate();
        return { simulado: simular, executado: !simular, numero, producao: !!acesso.server.prod, ...resposta };
      } catch (erro) {
        if (erro instanceof ProjectError) throw erro;
        // Só vira histórico o que passou do porteiro: senha errada (5) não é ação. Falha antes de enviar (2, 3, 6) = não enviado;
        // o resto (rede, resposta estranha) pode ter alterado a solicitação = incerto.
        if (!simular && !(erro instanceof ErroFluigctl && erro.codigo === 5)) {
          const antes = erro instanceof ErroFluigctl && [2, 3, 6].includes(erro.codigo);
          options.registrar?.({ domain: 'Suporte · solicitação', action: b['acao'] === 'cancelar' ? 'cancelar' : b['acao'] === 'disparar' ? 'fire-job' : 'mover', state: antes ? 'failed' : 'uncertain', id: String(numero), target: `${String(b['server'])}${acesso.server.prod ? ' (produção)' : ''}`, message: antes ? `Não enviada: ${(erro as ErroFluigctl).message}` : 'Falha ao falar com o Fluig: a solicitação pode ter sido alterada. Confira antes de tentar de novo.' });
        }
        if (erro instanceof ErroFluigctl) {
          if (erro.codigo === 5) {
            erros.n++;
            if (erros.n >= MAX_ERROS) { erros.n = 0; erros.ate = agora() + TRAVA_MS; }
            return fail(403, 'A senha digitada não confere. Nada foi alterado.');
          }
          if (erro.codigo === 6 || erro.codigo === 3 || erro.codigo === 2) return fail(erro.codigo === 6 ? 409 : erro.codigo === 3 ? 404 : 400, erro.message);
          if (erro.codigo === 7) return fail(502, erro.message);
        }
        return fail(502, 'Não foi possível concluir a ação no servidor. Confira a solicitação antes de tentar de novo: ela pode ter sido alterada.');
      } finally { ocupada = false; }
    },
  };
}
