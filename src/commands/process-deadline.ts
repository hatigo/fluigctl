import { ErroFluigctl } from '../errors.js';
import { consulta, jsonDe, type ChamadaApi } from '../fluig/api-rest.js';

/**
 * Prazo em horário útil pelo calendário do servidor (expediente, almoço, feriados), o mesmo cálculo que o Fluig
 * faz para o prazo de uma tarefa. Rotas `process-management/api/v2/date-calculator/{end-date,start-date,duration}`.
 *
 * Armadilhas, todas medidas no homolog do Sebrae AM:
 * - a API conta em SEGUNDOS (`seconds`; mandar `duration` volta NullPointerException). Um número solto é recusado:
 *   a duração leva unidade (8h, 30m, 28800s), porque segundos lidos como minutos erram o prazo por 60×. O prazo de
 *   uma etapa (`process states`, `deadline` do REST v2) também é em segundos: 28800 = um dia útil de 8 h;
 * - um "Z" no fim da data é IGNORADO: 10:00Z vira 10:00 na hora do servidor. Um deslocamento numérico (+00:00, -04:00)
 *   é respeitado, então o Z é reescrito como +00:00 antes de enviar. Data sem fuso é a hora do servidor;
 * - o "+" do deslocamento tem de ir codificado na query, ou o servidor o lê como espaço.
 */

export type ModoDoPrazo = 'fim' | 'inicio' | 'duracao';

/** "8h", "1h30m", "90m", "28800s" → segundos. Número sem unidade é recusado. */
export function segundosDa(texto: string): number {
  const t = texto.trim().toLowerCase();
  if (/^\d+$/.test(t)) throw new ErroFluigctl(`--duration ${texto}: diga a unidade (${t}s, ${t}m ou ${t}h). A API do Fluig conta em segundos, e um número lido na unidade errada erra o prazo por 60×`, 2);
  const m = /^(?:(\d+)h)?(?:(\d+)m(?:in)?)?(?:(\d+)s)?$/.exec(t);
  if (!t || !m || (!m[1] && !m[2] && !m[3])) throw new ErroFluigctl(`--duration ${texto}: use horas, minutos e segundos de expediente, como 8h, 1h30m, 45m ou 28800s (não há "d": um dia útil depende do expediente)`, 2);
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** A data como o servidor entende: ISO; "agora" vira o instante atual com o fuso desta máquina; o Z vira +00:00. */
export function dataParaOServidor(texto: string, agora: Date = new Date()): string {
  const t = texto.trim();
  if (t === 'agora' || t === 'now') {
    const off = -agora.getTimezoneOffset(), sinal = off >= 0 ? '+' : '-', abs = Math.abs(off);
    const local = new Date(agora.getTime() + off * 60_000).toISOString().slice(0, 19);
    return `${local}${sinal}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  }
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(:\d{2}(?:\.\d{1,3})?)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(t);
  if (!m || Number.isNaN(Date.parse(m[1]!))) throw new ErroFluigctl(`data inválida: "${texto}". Use 2026-11-24, 2026-11-24T08:00, 2026-11-24T08:00:00-04:00 ou agora`, 2);
  const hora = m[2] ? `${m[2]}${m[3] ?? ':00'}` : '00:00:00';
  const fuso = !m[4] ? '' : /^z$/i.test(m[4]) ? '+00:00' : m[4].includes(':') ? m[4] : `${m[4].slice(0, 3)}:${m[4].slice(3)}`;
  return `${m[1]}T${hora}${fuso}`;
}

export interface PedidoDePrazo { de?: string | undefined; ate?: string | undefined; duracao?: string | undefined; local?: string | undefined; periodo?: string | undefined }

export interface ResultadoDoPrazo {
  modo: ModoDoPrazo;
  enviado: { startDate?: string; endDate?: string; seconds?: number; localId?: string; periodId?: string };
  /** Modo fim/inicio: a data calculada, como o servidor devolveu. */
  data?: string;
  /** Modo duracao: o que o servidor devolveu (totalInSeconds, totalInHours, totalInDays…). */
  duracao?: Record<string, number>;
}

export function modoDoPrazo(p: PedidoDePrazo): ModoDoPrazo {
  const tem = [p.de !== undefined, p.ate !== undefined, p.duracao !== undefined];
  if (tem.filter(Boolean).length !== 2) throw new ErroFluigctl('informe dois entre --from, --to e --duration: --from + --duration dá o fim, --to + --duration dá o início, --from + --to dá a duração em horário útil', 2);
  return !tem[1] ? 'fim' : !tem[0] ? 'inicio' : 'duracao';
}

export async function calcularPrazo(chamar: ChamadaApi, p: PedidoDePrazo, agora?: Date): Promise<ResultadoDoPrazo> {
  const modo = modoDoPrazo(p);
  if (p.local !== undefined && !/^\d+$/.test(p.local)) throw new ErroFluigctl('--local é o número do local (localId) do calendário', 2);
  const enviado: ResultadoDoPrazo['enviado'] = {
    ...(p.de !== undefined ? { startDate: dataParaOServidor(p.de, agora) } : {}),
    ...(p.ate !== undefined ? { endDate: dataParaOServidor(p.ate, agora) } : {}),
    ...(p.duracao !== undefined ? { seconds: segundosDa(p.duracao) } : {}),
    ...(p.local !== undefined ? { localId: p.local } : {}),
    ...(p.periodo !== undefined ? { periodId: p.periodo } : {}),
  };
  const rota = modo === 'fim' ? 'end-date' : modo === 'inicio' ? 'start-date' : 'duration';
  const r = jsonDe<Record<string, unknown>>(await chamar({ metodo: 'GET', caminho: `/process-management/api/v2/date-calculator/${rota}${consulta(enviado)}` }), 'calcular o prazo');
  if (modo === 'duracao') return { modo, enviado, duracao: Object.fromEntries(Object.entries(r).filter(([, v]) => typeof v === 'number')) as Record<string, number> };
  const data = typeof r === 'string' ? r : typeof r['date'] === 'string' ? r['date'] : undefined;
  if (!data) throw new ErroFluigctl(`o servidor não devolveu a data calculada: ${JSON.stringify(r).slice(0, 200)}`, 7);
  return { modo, enviado, data };
}
