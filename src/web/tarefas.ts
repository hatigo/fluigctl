import { registrar as registrarNoDiario } from '../diario.js';
import { agenteEsperandoInbox, cancelarTarefa, criarTarefa, lerTarefa, listarTarefas, MAX_ANEXO, MAX_TEXTO, type Tarefa, type TipoDeTarefa } from '../tarefas.js';
import { ProjectError, type openProject } from './project.js';

/**
 * As mensagens da pessoa para o agente, na tela: "Pedir ao agente" numa solicitação, "Pedir revisão" num arquivo e "Nova mensagem" na aba
 * Pendentes. A mensagem é texto: não executa nada e não autoriza escrever em produção. O que a pessoa junta (o diagnóstico, por exemplo) vai
 * como anexo, que o agente lê como dado.
 */
type Projeto = ReturnType<typeof openProject>;
const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const so = (body: unknown, permitidas: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  if (Object.keys(body).some((k) => !permitidas.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
};
const ID = /^[a-f0-9]{8}$/;
const TIPOS = ['investigar', 'revisar', 'nota'];

export function tarefasDaTela() {
  const diario = (t: Tarefa, acao: string): void => registrarNoDiario({ ator: 'tela', comando: `Mensagem para o agente · ${acao}`, efeito: 'leitura', simulacao: false, ...(t.contexto.servidor ? { servidor: t.contexto.servidor } : {}), projeto: t.contexto.projeto, args: t.id, estado: 'ok', mensagem: `${t.tipo}: ${t.texto.slice(0, 100)}` });
  return {
    listar(body: unknown) { so(body, []); return { tarefas: listarTarefas(), agenteEsperando: agenteEsperandoInbox() }; },

    criar(project: Projeto, body: unknown) {
      const b = so(body, ['tipo', 'texto', 'servidor', 'solicitacao', 'arquivo', 'anexo']);
      if (typeof b['tipo'] !== 'string' || !TIPOS.includes(b['tipo'])) return fail(400, 'Tipo inválido.');
      if (typeof b['texto'] !== 'string' || !b['texto'].trim() || b['texto'].length > MAX_TEXTO) return fail(400, `A mensagem tem de 1 a ${MAX_TEXTO} caracteres.`);
      if (b['servidor'] !== undefined && (typeof b['servidor'] !== 'string' || b['servidor'].length > 100)) return fail(400, 'Servidor inválido.');
      if (b['arquivo'] !== undefined && (typeof b['arquivo'] !== 'string' || b['arquivo'].length > 500)) return fail(400, 'Arquivo inválido.');
      if (b['solicitacao'] !== undefined && (typeof b['solicitacao'] !== 'number' || !Number.isInteger(b['solicitacao']) || b['solicitacao'] < 1 || b['solicitacao'] > 2_147_483_647)) return fail(400, 'Solicitação inválida.');
      let anexo: { rotulo: string; texto: string } | undefined;
      if (b['anexo'] !== undefined) {
        const a = so(b['anexo'], ['rotulo', 'texto']);
        if (typeof a['rotulo'] !== 'string' || typeof a['texto'] !== 'string' || a['rotulo'].length > 80 || a['texto'].length > MAX_ANEXO) return fail(400, `O anexo tem até ${MAX_ANEXO} caracteres.`);
        anexo = { rotulo: a['rotulo'], texto: a['texto'] };
      }
      const t = criarTarefa({
        tipo: b['tipo'] as TipoDeTarefa, texto: b['texto'],
        contexto: { projeto: project.root, ...(typeof b['servidor'] === 'string' && b['servidor'] ? { servidor: b['servidor'] } : {}), ...(typeof b['solicitacao'] === 'number' ? { solicitacao: b['solicitacao'] } : {}), ...(typeof b['arquivo'] === 'string' && b['arquivo'] ? { arquivo: b['arquivo'] } : {}) },
        ...(anexo ? { anexo } : {}),
      });
      diario(t, 'enviar');
      return { tarefa: t };
    },

    cancelar(body: unknown) {
      const b = so(body, ['id']);
      if (typeof b['id'] !== 'string' || !ID.test(b['id'])) return fail(400, 'Mensagem inválida.');
      const atual = lerTarefa(b['id']);
      if (!atual) return fail(404, 'Essa mensagem não existe mais.');
      if (atual.estado !== 'nova') return fail(409, atual.estado === 'cancelada' ? 'Essa mensagem já foi cancelada.' : 'O agente já leu essa mensagem: ela não pode mais ser cancelada.');
      const t = cancelarTarefa(atual.id);
      diario(t, 'cancelar');
      return { tarefa: t };
    },
  };
}
