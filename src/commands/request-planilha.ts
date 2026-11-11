import type { Tabela } from '../rm/tabela.js';
import type { Achada } from './request-find.js';
import type { ItemDaFila } from './request-fila.js';

const HORA = 3_600_000;
/** Data e hora local, sem fuso na célula: `2026-11-11 15:06`. */
const quando = (ms: number | undefined): string => {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms), z = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
};

export const COLUNAS_DA_FILA = ['Solicitação', 'Processo', 'Versão', 'Versão em uso', 'Marcas', 'Parada há (h)', 'Atividade', 'Responsáveis', 'Tentativa', 'Causa do erro'];
/** Uma linha por solicitação da fila, na ordem em que vieram. Texto de célula é o que o servidor devolveu, sem tratar. */
export function tabelaDaFila(itens: ItemDaFila[]): Tabela {
  return {
    colunas: COLUNAS_DA_FILA,
    linhas: itens.map((i) => ({
      'Solicitação': i.id, 'Processo': i.processId, 'Versão': i.versao, 'Versão em uso': i.versaoEmUso ?? '', 'Marcas': i.marcas.join(', '),
      'Parada há (h)': Math.round((i.idadeMs / HORA) * 10) / 10, 'Atividade': i.estados.join(', '), 'Responsáveis': i.responsaveis.join(', '),
      'Tentativa': i.tentativaDaFalha ?? '', 'Causa do erro': i.causa ?? '',
    })),
  };
}

export const COLUNAS_DA_BUSCA = ['Solicitação', 'Processo', 'Versão', 'Situação', 'Solicitante', 'Aberta em', 'Terminou em'];
export function tabelaDaBusca(achadas: Achada[]): Tabela {
  return {
    colunas: COLUNAS_DA_BUSCA,
    linhas: achadas.map((a) => ({ 'Solicitação': a.id, 'Processo': a.processId, 'Versão': a.versao, 'Situação': a.situacao, 'Solicitante': a.solicitante, 'Aberta em': quando(a.abertaEmMs), 'Terminou em': quando(a.fimMs) })),
  };
}
