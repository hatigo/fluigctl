import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { semControle } from '../saida-segura.js';
import { arquivoDePrazos, lerArquivoDePrazos, prazosDe } from './prazos.js';
import { duracao } from './request-diagnose.js';
import { carregarDados, montarFila, paraMs, type DadosDaFila, type ItemDaFila, type Marca } from './request-fila.js';
import { tabelaDaSaude } from './request-planilha.js';
import { gravarXlsx } from './sql.js';

export const USO_SAUDE = `  fluigctl request health --server <nome> [--parada-ha 3d] [--json | --xlsx arquivo.xlsx]
      o painel de saúde: por processo, quantas solicitações estão abertas, quantas pedem o suporte (e por qual marca), a mais antiga
      parada, e o passivo de versão (quantas abertas estão em versão anterior à que roda, e em quais versões). Termina com os totais.
      Usa os prazos de request prazos. Mostra o retrato de agora: o Fluig não guarda o histórico da fila, então não há tendência. Só lê`;

export interface SaudeDoProcesso {
  processId: string; abertas: number; problemas: number; porMarca: Record<Marca, number>;
  /** A solicitação com problema mais antiga, em ms (0 se não há). */
  maisAntigaMs: number;
  versaoEmUso?: number; desatualizadas: number;
  /** Abertas por versão do processo, da mais nova para a mais antiga. */
  versoes: Array<{ versao: number; abertas: number }>;
}
export interface Saude { abertas: number; problemas: number; desatualizadas: number; porMarca: Record<Marca, number>; processos: SaudeDoProcesso[] }

const zero = (): Record<Marca, number> => ({ PARADA: 0, FALHOU: 0, 'SEM-DONO': 0, 'COM-PESSOA': 0 });

/** Agrega os itens da fila (montada com `todas`) por processo. Os processos com mais problemas vêm primeiro. */
export function montarSaude(itens: ItemDaFila[]): Saude {
  const por = new Map<string, SaudeDoProcesso>();
  const total: Saude = { abertas: 0, problemas: 0, desatualizadas: 0, porMarca: zero(), processos: [] };
  for (const i of itens) {
    let p = por.get(i.processId);
    if (!p) { p = { processId: i.processId, abertas: 0, problemas: 0, porMarca: zero(), maisAntigaMs: 0, desatualizadas: 0, versoes: [], ...(i.versaoEmUso === undefined ? {} : { versaoEmUso: i.versaoEmUso }) }; por.set(i.processId, p); }
    p.abertas++; total.abertas++;
    if (i.desatualizada) { p.desatualizadas++; total.desatualizadas++; }
    const v = p.versoes.find((x) => x.versao === i.versao);
    if (v) v.abertas++; else p.versoes.push({ versao: i.versao, abertas: 1 });
    if (i.marcas.length) {
      p.problemas++; total.problemas++;
      p.maisAntigaMs = Math.max(p.maisAntigaMs, i.idadeMs);
      for (const m of i.marcas) { p.porMarca[m]++; total.porMarca[m]++; }
    }
  }
  for (const p of por.values()) p.versoes.sort((a, b) => b.versao - a.versao);
  total.processos = [...por.values()].sort((a, b) => b.problemas - a.problemas || b.desatualizadas - a.desatualizadas || b.abertas - a.abertas || a.processId.localeCompare(b.processId));
  return total;
}

/** Lê e monta: a fila com todas as abertas (sem os nomes dos estados, que o painel não usa) agregada por processo. */
export async function carregarSaude(dados: DadosDaFila, agora: number, opc: { servidor: string; paradaHumanaMs?: number; arquivoDePrazos?: string }): Promise<Saude> {
  const prazos = lerArquivoDePrazos(opc.arquivoDePrazos ?? arquivoDePrazos());
  const fila = await montarFila(dados, agora, { ...(opc.paradaHumanaMs === undefined ? {} : { paradaHumanaMs: opc.paradaHumanaMs }), prazos: (p: string) => prazosDe(prazos, opc.servidor, p), todas: true, nomesAte: 0 });
  return montarSaude(fila.itens);
}

export function formatarSaude(s: Saude, servidor: string): string {
  const marcas = (['PARADA', 'FALHOU', 'SEM-DONO', 'COM-PESSOA'] as const).filter((m) => s.porMarca[m]).map((m) => `${s.porMarca[m]} ${m}`);
  const l = [`${s.abertas} aberta(s) em ${s.processos.length} processo(s): ${s.problemas} pedem o suporte${marcas.length ? ` (${marcas.join(' · ')})` : ''} · ${s.desatualizadas} em versão anterior`, ''];
  if (!s.processos.length) return `${l[0]}\nNenhuma solicitação aberta.`;
  const larg = Math.max(8, ...s.processos.map((p) => p.processId.length));
  l.push(`  ${'PROCESSO'.padEnd(larg)}  ${'ABERTAS'.padStart(7)}  ${'SUPORTE'.padStart(7)}  ${'MAIS ANTIGA'.padStart(11)}  ${'ANTIGAS'.padStart(7)}  VERSÕES ABERTAS (em uso: *)`);
  for (const p of s.processos) {
    const lista = p.versoes.map((v) => `v${v.versao}${v.versao === p.versaoEmUso ? '*' : ''}×${v.abertas}`);
    const versoes = lista.length > 8 ? `${lista.slice(0, 8).join(' ')} … +${lista.length - 8} (use --json)` : lista.join(' ');
    l.push(`  ${semControle(p.processId).padEnd(larg)}  ${String(p.abertas).padStart(7)}  ${String(p.problemas).padStart(7)}  ${(p.maisAntigaMs ? duracao(p.maisAntigaMs) : '-').padStart(11)}  ${String(p.desatualizadas).padStart(7)}  ${versoes}`);
  }
  l.push('', `Para a lista: fluigctl request stuck --server ${servidor} --process <processo>`);
  return l.join('\n');
}

export async function comandoSaude(argv: string[], deps: { dados?: (server: Server, senha: string) => Promise<DadosDaFila>; agora?: () => number; prazos?: string } = {}): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { server: { type: 'string', short: 's' }, 'parada-ha': { type: 'string' }, json: { type: 'boolean', default: false }, xlsx: { type: 'string' } } });
  if (!values.server || positionals.length > 0) throw new ErroFluigctl(`uso: fluigctl request health --server <nome> [--parada-ha 3d] [--json | --xlsx arquivo.xlsx]\n\n${USO_SAUDE}`, 2);
  if (values.json && values.xlsx !== undefined) throw new ErroFluigctl('use só um entre --json e --xlsx', 2);
  const paradaHumanaMs = values['parada-ha'] === undefined ? undefined : paraMs(values['parada-ha']);
  const server = resolveServer(loadConfig(), values.server);
  const dados = await (deps.dados ?? ((s, p) => carregarDados(s, p)))(server, resolvePassword(server));
  const saude = await carregarSaude(dados, (deps.agora ?? Date.now)(), { servidor: values.server, ...(paradaHumanaMs === undefined ? {} : { paradaHumanaMs }), ...(deps.prazos ? { arquivoDePrazos: deps.prazos } : {}) });
  if (values.json) { console.log(JSON.stringify({ servidor: values.server, ...saude }, null, 2)); return; }
  if (values.xlsx !== undefined) { gravarXlsx(values.xlsx, tabelaDaSaude(saude.processos)); return; }
  console.log(formatarSaude(saude, values.server));
}
