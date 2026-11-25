import { registrar as registrarNoDiario } from '../diario.js';
import { agenteEsperandoPergunta, arquivarPerguntasDecididas, lerPergunta, listarPerguntas, MAX_TEXTO, responderPergunta, type Pergunta } from '../perguntas.js';
import { ProjectError } from './project.js';

/**
 * As perguntas dos agentes na tela (aba Pendentes): a pessoa clica numa opção ou escreve a resposta, ou dispensa a pergunta. A resposta
 * vai para quem perguntou (`fluigctl questions wait`) e fica no diário como ação da tela. Nunca autoriza escrever em produção.
 */
const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const so = (body: unknown, permitidas: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  if (Object.keys(body).some((k) => !permitidas.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
};
const ID = /^[a-f0-9]{8}$/;

export function perguntasDaTela() {
  const pendente = (id: unknown): Pergunta => {
    if (typeof id !== 'string' || !ID.test(id)) return fail(400, 'Pergunta inválida.');
    const p = lerPergunta(id);
    if (!p) return fail(404, 'Essa pergunta não existe mais.');
    if (p.estado !== 'pendente') return fail(409, `Essa pergunta já foi respondida (${p.estado}).`);
    return p;
  };
  const diario = (p: Pergunta, acao: string): void => registrarNoDiario({ ator: 'tela', comando: `Pergunta · ${acao}`, efeito: 'leitura', simulacao: false, ...(p.servidor ? { servidor: p.servidor } : {}), projeto: p.projeto, args: p.id, estado: 'ok', mensagem: p.texto.slice(0, 120) });
  return {
    listar(body: unknown) {
      so(body, []);
      return { perguntas: listarPerguntas().map((q) => (q.estado === 'pendente' ? { ...q, agenteEsperando: agenteEsperandoPergunta(q.id) } : q)) };
    },
    responder(body: unknown) {
      const b = so(body, ['id', 'resposta']);
      const p = pendente(b['id']);
      if (typeof b['resposta'] !== 'string' || !b['resposta'].trim() || b['resposta'].length > MAX_TEXTO) return fail(400, `A resposta tem de 1 a ${MAX_TEXTO} caracteres.`);
      const nova = responderPergunta(p.id, 'respondida', b['resposta']);
      diario(p, 'responder');
      return { pergunta: nova };
    },
    dispensar(body: unknown) {
      const b = so(body, ['id']);
      const p = pendente(b['id']);
      const nova = responderPergunta(p.id, 'dispensada', '');
      diario(p, 'dispensar');
      return { pergunta: nova };
    },
    /** Tira da lista as perguntas já respondidas ou dispensadas (ficam guardadas fora da tela). As pendentes não mexem. */
    limpar(body: unknown) {
      so(body, []);
      return { removidas: arquivarPerguntasDecididas() };
    },
  };
}
