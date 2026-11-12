import type { Diagnostico, PosicaoAtual } from './request-diagnose.js';
import { semControle } from '../saida-segura.js';

/**
 * A descrição do que foi feito, na estrutura do RAT da Strategi (Demanda apresentada, Atividades realizadas, Sistemas e módulos
 * envolvidos, Resultado do atendimento, Pendências e próximos passos), escrita para o cliente: sem nome de tabela, de campo, de log nem
 * de erro técnico. Sai só o que o diagnóstico sabe; o que ele não sabe (como o cliente relatou o pedido, o que foi executado e qual foi o
 * resultado) fica como `[confirmar: ...]`, nunca preenchido. O diagnóstico só lê, então o texto nunca afirma que algo foi corrigido:
 * o que a pessoa fez além da análise entra pelo `feito`, nas palavras dela.
 */
export interface OpcoesDoRat { feito?: string[]; logConsultado?: boolean }

const data = (ms: number): string => { const d = new Date(ms), z = (n: number): string => String(n).padStart(2, '0'); return `${z(d.getDate())}/${z(d.getMonth() + 1)}/${d.getFullYear()}`; };
const plural = (n: number, um: string, varios: string): string => `${n} ${n === 1 ? um : varios}`;

/** `3 dias`, `5 horas`, `40 minutos`: do jeito que se lê, não `3 d 5 h`. */
export function tempoPorExtenso(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 90) return plural(min, 'minuto', 'minutos');
  const h = Math.round(min / 60);
  if (h < 48) return plural(h, 'hora', 'horas');
  return plural(Math.floor(h / 24), 'dia', 'dias');
}

const entre = (t: string): string => `"${semControle(t)}"`;

function ondeEstava(p: PosicaoAtual, agora: number): string {
  const desde = p.desdeMs === undefined ? '' : `, havia ${tempoPorExtenso(agora - p.desdeMs)} (desde ${data(p.desdeMs)})`;
  if (p.tipo === 'automatica') return `na etapa automática ${entre(p.nomeEstado)}${desde}, aguardando a execução pelo sistema`;
  if (p.tipo === 'pool') return `na etapa ${entre(p.nomeEstado)}${desde}, na fila de um grupo, sem que ninguém tivesse assumido a tarefa`;
  if (p.tipo === 'pessoa') return `na etapa ${entre(p.nomeEstado)}${desde}, com ${semControle(p.responsavel)}`;
  return `na etapa ${entre(p.nomeEstado)}${desde}`;
}

export function redigirRat(d: Diagnostico, agora: number, opc: OpcoesDoRat = {}): string {
  const processo = `processo ${entre(d.processId)}`;
  const aberta = d.situacao === 'aberta';
  const atividades: string[] = [
    `Consultado o histórico completo da solicitação ${d.id} do ${processo}, com as etapas percorridas, os responsáveis e os horários.`,
  ];
  if (aberta && d.posicoes.length) atividades.push(`Identificado que a solicitação estava ${d.posicoes.map((p) => ondeEstava(p, agora)).join('; e ')}.`);
  if (d.situacao === 'cancelada') atividades.push(`Verificado que a solicitação foi cancelada${d.encerramento ? ` por ${semControle(d.encerramento.por)}${d.encerramento.motivo ? `, com o motivo "${semControle(d.encerramento.motivo)}"` : ''}` : ''}.`);
  if (d.situacao === 'finalizada') atividades.push('Verificado que a solicitação já estava finalizada.');
  if (d.falhas.length) {
    const etapas = [...new Set(d.falhas.map((f) => f.nomeEstado))];
    const ultima = Math.max(0, ...d.falhas.map((f) => f.tentativa ?? 0));
    atividades.push(`${d.falhas.length === 1 ? 'Analisada' : 'Analisadas'} ${plural(d.falhas.length, 'falha registrada', 'falhas registradas')} na execução automática da${etapas.length > 1 ? 's etapas' : ' etapa'} ${etapas.map(entre).join(', ')}${ultima ? `, com até ${plural(ultima, 'tentativa', 'tentativas')} de execução` : ''}.`);
  }
  for (const v of d.voltas) atividades.push(`Verificado que a solicitação passou ${v.vezes} vezes pela etapa ${entre(v.estado)}${d.falhas.some((f) => f.nomeEstado === v.estado) ? ', o que indica repetição de tentativas' : ''}.`);
  if (d.versaoEmUso !== undefined) atividades.push(d.versao < d.versaoEmUso
    ? `Conferida a versão do processo: a solicitação foi aberta na versão ${d.versao}, anterior à versão ${d.versaoEmUso}, que é a que está em uso hoje.`
    : `Conferida a versão do processo: a solicitação está na versão ${d.versao}, a que está em uso.`);
  if (opc.logConsultado) atividades.push('Consultado o registro de funcionamento do servidor no período da ocorrência.');
  for (const f of opc.feito ?? []) if (f.trim()) atividades.push(f.trim().replace(/^[-•]\s*/, ''));

  const sistemas = ['Fluig'];
  if (d.falhas.length) sistemas.push('Integrações/APIs');

  const feito = (opc.feito ?? []).some((f) => f.trim());
  const resultado = [];
  if (aberta && d.alertas.length) resultado.push(`Identificado o ponto em que a solicitação estava parada: ${d.posicoes.length ? d.posicoes.map((p) => ondeEstava(p, agora)).join('; e ') : 'etapa a confirmar'}.`);
  if (d.situacao === 'cancelada' || d.situacao === 'finalizada') resultado.push(`Confirmado que a solicitação está ${d.situacao}, sem o que destravar.`);
  resultado.push(feito ? '[confirmar: resultado para o cliente depois das ações acima]' : '[confirmar: ação executada e resultado para o cliente]');

  const pendencias: string[] = [];
  if (aberta && d.versaoEmUso !== undefined && d.versao < d.versaoEmUso) pendencias.push(`Avaliar a conversão da solicitação para a versão ${d.versaoEmUso} do processo, pela tela do Fluig, para que ela passe a valer as correções feitas depois.`);
  if (aberta) pendencias.push('[confirmar: validação pelo solicitante e acompanhamento da solicitação]');
  else if (!pendencias.length) pendencias.push('Sem pendências.');

  const l: string[] = [
    'Demanda apresentada',
    `[confirmar: como o cliente relatou a demanda] A solicitação ${d.id} do ${processo} ${aberta ? 'estava aberta e pedia análise' : `estava ${d.situacao}`}${aberta && d.posicoes[0]?.desdeMs !== undefined ? `, sem andamento desde ${data(d.posicoes[0].desdeMs)}` : ''}.`,
    '', 'Atividades realizadas', ...atividades.map((a) => `- ${a}`),
    '', 'Sistemas e módulos envolvidos', sistemas.join(', '),
    '', 'Resultado do atendimento', ...resultado,
    '', 'Pendências e próximos passos', ...pendencias.map((p) => (pendencias.length > 1 ? `- ${p}` : p)),
  ];
  return l.join('\n');
}
