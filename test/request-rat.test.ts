import assert from 'node:assert/strict';
import test from 'node:test';

import { diagnosticar } from '../src/commands/request-diagnose.js';
import type { Solicitacao } from '../src/commands/request.js';
import { redigirRat, tempoPorExtenso } from '../src/commands/request-rat.js';

const MIN = 60_000, H = 3_600_000, D = 86_400_000;
const AGORA = new Date(2026, 10, 12, 12, 0, 0).getTime();
const falha = 'Atividade de serviço executada com falha: Tentativa: 2 - Erro java.lang.NullPointerException: IDMOV 4510 nao existe na tabela TMOV - Tempo 2 s';

function aberta(): Solicitacao {
  return { id: 382, processId: 'aprovacao_movimento', versao: 82, status: 0, campos: {}, movimentos: [
    { sequencia: 1, estado: 4, nomeEstado: 'Início', ativo: false, thread: 0, quando: '', quandoMs: AGORA - 90 * D, tarefas: [{ responsavel: 'ana', status: 2, observacao: '' }] },
    { sequencia: 2, estado: 7, nomeEstado: 'Anexar documentos no RM', ativo: false, thread: 0, quando: '', quandoMs: AGORA - 85 * D, tarefas: [{ responsavel: 'System:Auto', status: 2, observacao: falha }] },
    { sequencia: 3, estado: 8, nomeEstado: 'Erro ao anexar documentos no RM', ativo: true, thread: 0, quando: '', quandoMs: AGORA - 85 * D, tarefas: [{ responsavel: 'Pool:Group:suporte_processos', status: 0, observacao: '', desdeMs: AGORA - 85 * D }] },
  ] };
}

test('tempoPorExtenso: minutos, horas e dias, com o plural certo', () => {
  assert.deepEqual([MIN, 40 * MIN, 5 * H, 47 * H, 85 * D, 30_000].map(tempoPorExtenso), ['1 minuto', '40 minutos', '5 horas', '47 horas', '85 dias', '1 minuto']);
});

test('RAT: as cinco seções da descrição, na ordem, com o que o diagnóstico sabe e [confirmar] no que não sabe', () => {
  const d = diagnosticar(aberta(), AGORA, { servidor: 'hml', versaoEmUso: 94 });
  const t = redigirRat(d, AGORA);
  assert.deepEqual([...t.matchAll(/^(Demanda apresentada|Atividades realizadas|Sistemas e módulos envolvidos|Resultado do atendimento|Pendências e próximos passos)$/gm)].map((m) => m[1]), ['Demanda apresentada', 'Atividades realizadas', 'Sistemas e módulos envolvidos', 'Resultado do atendimento', 'Pendências e próximos passos']);
  assert.match(t, /\[confirmar: como o cliente relatou a demanda\] A solicitação 382 do processo "aprovacao_movimento" estava aberta e pedia análise, sem andamento desde 19\/08\/2026\./);
  assert.match(t, /- Identificado que a solicitação estava na etapa "Erro ao anexar documentos no RM", havia 85 dias \(desde 19\/08\/2026\), na fila de um grupo, sem que ninguém tivesse assumido a tarefa\./);
  assert.match(t, /- Analisada 1 falha registrada na execução automática da etapa "Anexar documentos no RM", com até 2 tentativas de execução\./);
  assert.match(t, /- Conferida a versão do processo: a solicitação foi aberta na versão 82, anterior à versão 94, que é a que está em uso hoje\./);
  assert.match(t, /\nFluig, Integrações\/APIs\n/);
  assert.match(t, /\[confirmar: ação executada e resultado para o cliente\]/);
  assert.match(t, /- Avaliar a conversão da solicitação para a versão 94 do processo, pela tela do Fluig/);
  assert.match(t, /- \[confirmar: validação pelo solicitante e acompanhamento da solicitação\]/);
});

test('RAT: linguagem do cliente (sem erro técnico, tabela, código ou emoji) e nunca diz que algo foi corrigido', () => {
  const t = redigirRat(diagnosticar(aberta(), AGORA, { servidor: 'hml', versaoEmUso: 94 }), AGORA, { feito: ['- Reprocessada a etapa pelo suporte.'] });
  for (const proibido of [/NullPointer/, /IDMOV/, /TMOV/, /Exception/, /service task/i, /pool/i, /\bSQL\b/, /System:Auto/, /Pool:Group/, /\p{Extended_Pictographic}/u]) assert.ok(!proibido.test(t), String(proibido));
  assert.ok(!/corrigid|resolvid|solucionad/i.test(t), 'o diagnóstico só lê: não afirma correção');
  assert.match(t, /- Reprocessada a etapa pelo suporte\.\n/, 'o que a pessoa fez entra nas palavras dela, sem o marcador');
  assert.match(t, /\[confirmar: resultado para o cliente depois das ações acima\]/);
  assert.ok(!t.includes('[confirmar: ação executada'), 'com --feito, a confirmação é do resultado');
});

test('RAT: cancelada e finalizada não têm o que destravar; versão atual não vira pendência; o log só entra se foi consultado', () => {
  const cancelada: Solicitacao = { ...aberta(), status: 1, movimentos: [{ sequencia: 1, estado: 4, nomeEstado: 'Início', ativo: false, thread: 0, quando: '', quandoMs: AGORA - 3 * D, tarefas: [{ responsavel: 'ana', status: 2, observacao: 'Processo cancelado por: Ana - pedido duplicado' }] }] };
  const t = redigirRat(diagnosticar(cancelada, AGORA, { servidor: 'hml', versaoEmUso: 82 }), AGORA, { logConsultado: true });
  assert.match(t, /Verificado que a solicitação foi cancelada por Ana, com o motivo "pedido duplicado"\./);
  assert.match(t, /Confirmado que a solicitação está cancelada, sem o que destravar\./);
  assert.match(t, /a solicitação está na versão 82, a que está em uso\./);
  assert.match(t, /Consultado o registro de funcionamento do servidor/);
  assert.match(t, /Pendências e próximos passos\nSem pendências\.$/);
  assert.ok(!/registro de funcionamento/.test(redigirRat(diagnosticar(cancelada, AGORA, { servidor: 'hml' }), AGORA)));
  assert.ok(!redigirRat(diagnosticar({ ...cancelada, status: 2, movimentos: [{ ...cancelada.movimentos[0]!, tarefas: [{ responsavel: 'ana', status: 2, observacao: '' }] }] }, AGORA, { servidor: 'hml' }), AGORA).includes('Integrações'), 'sem falha, sem integração');
});

test('RAT: caractere de controle vindo do servidor não passa', () => {
  const s = aberta(); s.processId = 'p\u001b[31mx';
  assert.ok(!redigirRat(diagnosticar(s, AGORA, { servidor: 'hml' }), AGORA).includes('\u001b'));
});

test('RAT: passar várias vezes por uma etapa só vira "repetição de tentativas" quando essa etapa falhou', () => {
  const laco: Solicitacao = { id: 9, processId: 'p', versao: 1, status: 0, campos: {}, movimentos: Array.from({ length: 4 }, (_, i) => ({ sequencia: i + 1, estado: 5, nomeEstado: 'Aprovar', ativo: i === 3, thread: 0, quando: '', quandoMs: AGORA - (4 - i) * H, tarefas: [{ responsavel: 'ana', status: i === 3 ? 0 : 2, observacao: '' }] })) };
  const t = redigirRat(diagnosticar(laco, AGORA, { servidor: 'hml' }), AGORA);
  assert.match(t, /passou 4 vezes pela etapa "Aprovar"\./);
  assert.ok(!/repetição de tentativas/.test(t), 'um laço de aprovação não é retentativa');
});
