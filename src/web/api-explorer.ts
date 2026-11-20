import { registrar as registrarNoDiario } from '../diario.js';
import { ErroFluigctl } from '../errors.js';
import { CATALOGO_DE_APIS } from '../fluig/api-catalogo.js';
import { executarRequisicao, montarRequisicao, type RequisicaoMontada, type RespostaApi } from '../fluig/api-cliente.js';
import { ProjectError } from './project.js';
import type { serverSettings } from './servers.js';

export interface ApiExplorerOptions {
  /** Costura só dos testes: o navegador nunca a informa. */
  executar?: typeof executarRequisicao;
  timeoutMs?: number;
}

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };

const CAMPOS = ['server', 'revision', 'metodo', 'caminho', 'query', 'cabecalhos', 'corpo'];

/** O comando equivalente no terminal, sem corpo (que a pessoa guarda num arquivo): o que a tela manda para o terminal em produção. */
export function comandoEquivalente(server: string, m: RequisicaoMontada): string {
  const aspas = (t: string): string => `'${t.replace(/'/g, `'\\''`)}'`;
  return `fluigctl api call ${m.metodo} ${aspas(m.alvo)} --server ${server}${m.corpo !== undefined ? ' --body-file corpo.txt' : ''}`;
}

/**
 * Aba "APIs": chamar à mão os endpoints do Fluig, como num cliente de requisições. A tela só escolhe a conexão cadastrada e o que enviar;
 * a sessão (e a senha) é do servidor local. Ler é livre, em produção também, e escrever fora de produção também. Em produção a tela
 * não escreve: o terminal pede a senha digitada.
 */
export function apiExplorer(settings: ReturnType<typeof serverSettings>, options: ApiExplorerOptions = {}) {
  const executar = options.executar ?? executarRequisicao;
  const closing = new AbortController();
  let busy = false;

  return {
    catalogo() {
      return { entradas: CATALOGO_DE_APIS };
    },
    async chamar(body: unknown): Promise<{ blocked: true; message: string; command: string } | { blocked: false; requisicao: { metodo: string; url: string; alvo: string; efeito: string; cabecalhos: Record<string, string> }; resposta: RespostaApi }> {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
      const b = body as Record<string, unknown>;
      if (Object.keys(b).some((k) => !CAMPOS.includes(k)) || typeof b['metodo'] !== 'string' || typeof b['caminho'] !== 'string' || b['metodo'].length > 10 || b['caminho'].length > 4000) return fail(400, 'Campos inválidos.');
      const query: Array<[string, string]> = [];
      if (b['query'] !== undefined) {
        if (!Array.isArray(b['query']) || b['query'].length > 100) return fail(400, 'Campos inválidos.');
        for (const p of b['query']) {
          if (!Array.isArray(p) || p.length !== 2 || typeof p[0] !== 'string' || typeof p[1] !== 'string' || p[0].length > 500 || p[1].length > 4000) return fail(400, 'Campos inválidos.');
          query.push([p[0], p[1]]);
        }
      }
      const cabecalhos: Record<string, string> = {};
      if (b['cabecalhos'] !== undefined) {
        const c = b['cabecalhos'];
        if (!c || typeof c !== 'object' || Array.isArray(c) || Object.keys(c).length > 50) return fail(400, 'Campos inválidos.');
        for (const [k, v] of Object.entries(c)) { if (typeof v !== 'string' || v.length > 4000) return fail(400, 'Campos inválidos.'); cabecalhos[k] = v; }
      }
      if (b['corpo'] !== undefined && (typeof b['corpo'] !== 'string' || b['corpo'].length > 1024 * 1024)) return fail(400, 'Campos inválidos.');
      if (closing.signal.aborted) return fail(503, 'A sessão está encerrando.');
      if (busy) return fail(409, 'Há uma chamada em andamento. Aguarde.');
      busy = true;
      const inicio = Date.now();
      const nome = String(b['server']);
      let montada: RequisicaoMontada | undefined;
      try {
        const access = settings.access(b['server'], b['revision']);
        try { montada = montarRequisicao(access.server, { metodo: b['metodo'], caminho: b['caminho'], query, cabecalhos, corpo: b['corpo'] as string | undefined }); }
        catch (erro) { return fail(400, erro instanceof ErroFluigctl ? erro.message : 'Requisição inválida.'); }
        if (montada.efeito === 'escrita' && access.server.prod) return { blocked: true, message: 'Servidor de produção: esta chamada escreve. Faça pelo terminal, que pede a senha digitada. A tela não escreve neste destino.', command: comandoEquivalente(nome, montada) };
        const resposta = await executar(access.server, access.password, montada, { tempoMs: options.timeoutMs ?? 60_000, sinal: closing.signal });
        access.validate();
        registrarNoDiario({ ator: 'tela', comando: `APIs · ${montada.metodo} ${montada.alvo.split('?')[0]}`, efeito: montada.efeito === 'escrita' ? 'servidor' : 'leitura', simulacao: false, servidor: nome, projeto: process.cwd(), args: `HTTP ${resposta.status}`, estado: resposta.status < 400 ? 'ok' : 'erro', ...(resposta.status < 400 ? {} : { codigo: resposta.status }), ms: Date.now() - inicio });
        return { blocked: false, requisicao: { metodo: montada.metodo, url: montada.url, alvo: montada.alvo, efeito: montada.efeito, cabecalhos: montada.cabecalhos }, resposta };
      } catch (erro) {
        if (erro instanceof ProjectError) throw erro;
        if (montada) registrarNoDiario({ ator: 'tela', comando: `APIs · ${montada.metodo} ${montada.alvo.split('?')[0]}`, efeito: montada.efeito === 'escrita' ? 'servidor' : 'leitura', simulacao: false, servidor: nome, projeto: process.cwd(), args: '', estado: 'erro', mensagem: erro instanceof Error ? erro.message : String(erro), ms: Date.now() - inicio });
        if (closing.signal.aborted) return fail(503, 'A sessão está encerrando.');
        if (erro instanceof ErroFluigctl && erro.codigo === 4) return fail(502, 'O Fluig recusou a autenticação.');
        if (erro instanceof ErroFluigctl) return fail(502, erro.message);
        return fail(502, 'Não foi possível concluir a chamada ao Fluig. Confira a URL, a rede e as credenciais.');
      } finally { busy = false; }
    },
    close() { closing.abort(); },
  };
}
