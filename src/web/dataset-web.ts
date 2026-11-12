import { timingSafeEqual } from 'node:crypto';

import { rodarDataset, lerRestricao, lerParametro, type OpcoesDatasetRun, type ResultadoRun } from '../commands/dataset-run.js';
import { serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { datasetClient } from '../fluig/dataset-service.js';
import { ProjectError } from './project.js';
import type { serverSettings } from './servers.js';

/**
 * Rodar um dataset na tela. O fluigctl só consulta, mas o script do dataset roda: um dataset que escreve, escreve. Por isso, em produção,
 * um dataset **do projeto** (da lista de customizados do servidor) pede a senha digitada; os datasets internos do Fluig só leem e rodam
 * livres. Em servidor que não é de produção, roda direto.
 */
export interface DatasetWebOptions {
  /** Só para testes. */
  rodar?: (o: OpcoesDatasetRun, nome: string) => Promise<ResultadoRun>;
  customizados?: (server: Server, senha: string) => Promise<string[]>;
  agora?: () => number;
}

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const so = (body: unknown, permitidas: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  if (Object.keys(body).some((k) => !permitidas.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
};
const iguais = (a: string, b: string): boolean => { const x = Buffer.from(a, 'utf8'), y = Buffer.from(b, 'utf8'); return x.length === y.length && timingSafeEqual(x, y); };
const NOME = /^[\w.#$-]{1,120}$/;
const MAX_LINHAS = 2000, LINHAS_PADRAO = 200, MAX_CELULA = 5000, MAX_ITENS = 30;
const OPERADORES = new Set(['=', '!=', '~']);
const MAX_ERROS = 5, TRAVA_MS = 60_000;

const celula = (v: unknown): string => {
  const t = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return t.length > MAX_CELULA ? `${t.slice(0, MAX_CELULA)}… [cortado em ${MAX_CELULA} caracteres]` : t;
};

async function listarCustomizados(server: Server, senha: string): Promise<string[]> {
  return (await datasetClient(serverUrl(server), server.companyId, server.username, senha)).listCustom();
}

export function datasetsNaTela(settings: ReturnType<typeof serverSettings>, options: DatasetWebOptions = {}) {
  const agora = options.agora ?? Date.now;
  const erros = { n: 0, ate: 0 };
  let ocupado = false;
  const customizados = options.customizados ?? listarCustomizados;

  return {
    /** Os datasets do projeto no servidor, para completar o nome. Só lê. */
    async lista(body: unknown) {
      const b = so(body, ['server', 'revision']);
      const acesso = settings.access(b['server'], b['revision']);
      try {
        const nomes = await customizados(acesso.server, acesso.password);
        acesso.validate();
        return { datasets: [...nomes].sort((a, c) => a.localeCompare(c)).slice(0, 2000) };
      } catch (erro) {
        if (erro instanceof ProjectError) throw erro;
        return fail(502, 'Não foi possível listar os datasets do servidor.');
      }
    },

    async rodar(body: unknown) {
      const b = so(body, ['server', 'revision', 'nome', 'parametros', 'filtros', 'campos', 'ordem', 'limite', 'senha']);
      if (typeof b['nome'] !== 'string' || !NOME.test(b['nome'])) return fail(400, 'Informe o nome do dataset.');
      const nome = b['nome'];
      const itens = (v: unknown, rotulo: string): unknown[] => {
        if (v === undefined) return [];
        if (!Array.isArray(v) || v.length > MAX_ITENS) return fail(400, `${rotulo}: até ${MAX_ITENS} itens.`);
        return v;
      };
      const parametros = itens(b['parametros'], 'Parâmetros').map((p) => {
        const o = p as { nome?: unknown; valor?: unknown };
        if (typeof o?.nome !== 'string' || !NOME.test(o.nome) || typeof o.valor !== 'string' || o.valor.length > 500) return fail(400, 'Parâmetro inválido: nome sem espaços e valor de até 500 caracteres.');
        return lerParametro(`${o.nome}=${o.valor}`);
      });
      const filtros = itens(b['filtros'], 'Filtros').map((f) => {
        const o = f as { campo?: unknown; op?: unknown; valor?: unknown };
        if (typeof o?.campo !== 'string' || !NOME.test(o.campo) || typeof o.op !== 'string' || !OPERADORES.has(o.op) || typeof o.valor !== 'string' || o.valor.length > 500) return fail(400, 'Filtro inválido: coluna sem espaços, operador (=, != ou ~) e valor de até 500 caracteres.');
        return lerRestricao(`${o.campo}${o.op}${o.valor}`);
      });
      const lista = (v: unknown, rotulo: string): string[] | undefined => {
        if (v === undefined || v === '') return undefined;
        if (!Array.isArray(v) || v.length > MAX_ITENS || v.some((x) => typeof x !== 'string' || !/^[\w.#$;-]{1,120}$/.test(x))) return fail(400, `${rotulo} inválido.`);
        return v as string[];
      };
      const campos = lista(b['campos'], 'Campos'), ordem = lista(b['ordem'], 'Ordem');
      const limite = b['limite'] === undefined ? LINHAS_PADRAO : typeof b['limite'] === 'number' && Number.isInteger(b['limite']) && b['limite'] >= 1 && b['limite'] <= MAX_LINHAS ? b['limite'] : fail(400, `O limite vai de 1 a ${MAX_LINHAS}.`);
      if (b['senha'] !== undefined && (typeof b['senha'] !== 'string' || b['senha'].length > 4096)) return fail(400, 'Senha inválida.');
      const senha = typeof b['senha'] === 'string' ? b['senha'] : '';

      const acesso = settings.access(b['server'], b['revision']);
      if (ocupado) return fail(409, 'Há um dataset rodando. Aguarde.');
      ocupado = true;
      try {
        let doProjeto = false;
        if (acesso.server.prod) {
          // Em produção, o dataset do projeto pode escrever: pede a senha digitada. Os internos do Fluig só leem.
          try { doProjeto = (await customizados(acesso.server, acesso.password)).includes(nome); }
          catch { doProjeto = true; /* sem a lista, trata como do projeto: o lado seguro */ }
          if (doProjeto) {
            if (!senha) throw new ProjectError(428, 'Este dataset é do projeto e pode escrever: digite a senha para rodá-lo em produção.');
            if (agora() < erros.ate) return fail(429, 'Muitas tentativas erradas. Aguarde um minuto.');
            if (!iguais(senha, acesso.password)) {
              erros.n++;
              if (erros.n >= MAX_ERROS) { erros.n = 0; erros.ate = agora() + TRAVA_MS; }
              return fail(403, 'A senha digitada não confere. O dataset não rodou.');
            }
            erros.n = 0;
          }
        }
        const r = await (options.rodar ?? rodarDataset)({ server: acesso.server, senha: acesso.password, ...(campos ? { campos } : {}), restricoes: filtros, parametros, ...(ordem ? { ordem } : {}), limite }, nome);
        acesso.validate();
        const total = r.linhas.length;
        const linhas = r.linhas.slice(0, MAX_LINHAS).map((l) => r.colunas.map((c) => celula(l[c])));
        return { nome, colunas: r.colunas, linhas, total, truncado: total > linhas.length, avisos: r.avisos, producao: !!acesso.server.prod, doProjeto };
      } catch (erro) {
        if (erro instanceof ProjectError) throw erro;
        if (erro instanceof ErroFluigctl && [2, 3, 7].includes(erro.codigo)) return fail(erro.codigo === 3 ? 404 : erro.codigo === 2 ? 400 : 502, erro.message);
        return fail(502, 'Não foi possível rodar o dataset. Confira o nome, a rede e o acesso; o script do dataset pode ter falhado (veja o log do servidor).');
      } finally { ocupado = false; }
    },
  };
}
