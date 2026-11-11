import { serverUrl, type Server } from '../config.js';
import { eventosDoProcesso } from '../push/process-events.js';
import { datasetClient, loadDataset } from './dataset-service.js';
import { globalEventClient } from './global-event-service.js';
import { mechanismClient } from './mechanism-service.js';
import { login } from './session.js';
import { workflowEngineClient } from './workflow-service.js';

/**
 * Lê do servidor Fluig, só lendo, os artefatos de código: datasets custom, eventos globais, mecanismos de
 * atribuição e os scripts de cada processo. Quem usa (`compare`, `pull all`) decide o que fazer com o que veio.
 */
export const TIPOS = ['datasets', 'eventos', 'mecanismos', 'processos'] as const;
export type Tipo = (typeof TIPOS)[number];

export interface DatasetLido { codigo: string | undefined; descricao?: string }
export interface MecanismoLido { codigo: string; nome: string; descricao: string }
export interface EventoDeProcesso { eventId: string; codigo: string }
export interface Lido {
  datasets?: Map<string, DatasetLido>;
  eventos?: Map<string, string>;
  mecanismos?: Map<string, MecanismoLido>;
  /** `undefined` no valor: o processo existe, mas não deu para ler (ou, em `soListar`, não foi lido). */
  processos?: Map<string, EventoDeProcesso[] | undefined>;
}

export interface OpcoesDeLeitura {
  /** Só os nomes de datasets e de processos, sem ler o código (o que custa tempo). Eventos e mecanismos vêm junto da lista. */
  soListar?: boolean;
}

async function emLotes<T>(itens: readonly T[], simultaneos: number, trabalho: (item: T) => Promise<void>): Promise<void> {
  let proximo = 0;
  await Promise.all(Array.from({ length: Math.min(simultaneos, itens.length) }, async () => {
    while (proximo < itens.length) await trabalho(itens[proximo++]!);
  }));
}

export async function lerArtefatos(server: Server, senha: string, tipos: readonly Tipo[], progresso: (mensagem: string) => void, opcoes: OpcoesDeLeitura = {}): Promise<Lido> {
  const url = serverUrl(server);
  const saida: Lido = {};
  let falhas = 0;
  /** O item vira "ilegível" no resultado, e o motivo das primeiras falhas vai para o erro padrão. */
  const falha = (o: string, erro: unknown): void => {
    if (++falhas <= 5) progresso(`${url}: não consegui ler ${o}: ${erro instanceof Error ? erro.message : String(erro)}`);
  };
  if (tipos.includes('datasets')) {
    const nomes = await (await datasetClient(url, server.companyId, server.username, senha)).listCustom();
    const lado = new Map<string, DatasetLido>();
    if (opcoes.soListar) for (const nome of nomes) lado.set(nome, { codigo: undefined });
    else {
      const cookie = await login(url, server.username, senha);
      let feitos = 0;
      // Quatro por vez: o servidor atende poucas requisições ao mesmo tempo.
      await emLotes(nomes, 4, async (nome) => {
        try {
          const d = await loadDataset(url, cookie, nome);
          lado.set(nome, { codigo: d.impl, ...(d.description === undefined ? {} : { descricao: d.description }) });
        } catch (erro) { lado.set(nome, { codigo: undefined }); falha(`dataset ${nome}`, erro); }
        if (++feitos % 25 === 0) progresso(`${url}: ${feitos}/${nomes.length} datasets`);
      });
    }
    saida.datasets = lado;
  }
  if (tipos.includes('eventos')) {
    saida.eventos = new Map((await (await globalEventClient(url, server.companyId, server.username, senha)).listar()).map((e) => [e.eventId, e.codigo]));
  }
  if (tipos.includes('mecanismos')) {
    saida.mecanismos = new Map((await (await mechanismClient(url, server.companyId, server.username, senha)).listar()).map((m) => [m.mecanismoId, { codigo: m.codigo, nome: m.nome, descricao: m.descricao }]));
  }
  if (tipos.includes('processos')) {
    const motor = await workflowEngineClient(url, server.companyId, server.username, senha, server.userCode);
    const ids = await motor.listProcessIds();
    const lado = new Map<string, EventoDeProcesso[] | undefined>();
    if (opcoes.soListar) for (const id of ids) lado.set(id, undefined);
    else {
      let feitos = 0;
      // Um por vez: duas exportações ao mesmo tempo falham ou se misturam (medido no homolog da Cetenco: 10 de 16 processos
      // ilegíveis e um diferente do próprio servidor, contra 16 de 16 estáveis em fila).
      await emLotes(ids, 1, async (id) => {
        try { lado.set(id, eventosDoProcesso((await motor.exportProcess(id)).toString('latin1'))); } catch (erro) { lado.set(id, undefined); falha(`processo ${id}`, erro); }
        if (++feitos % 10 === 0) progresso(`${url}: ${feitos}/${ids.length} processos`);
      });
    }
    saida.processos = lado;
  }
  return saida;
}
