import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoDiagnose, diagnosticar, duracao, formatarDiagnostico, limparMensagem } from '../src/commands/request-diagnose.js';
import type { Movimento, Solicitacao, Tarefa } from '../src/commands/request.js';
import { ErroFluigctl } from '../src/errors.js';

const AGORA = Date.UTC(2026, 10, 11, 12, 0, 0);
const MIN = 60_000, H = 3_600_000, D = 86_400_000;
const tarefa = (responsavel: string, status: number, observacao = '', desdeMs?: number): Tarefa => ({ responsavel, status, observacao, ...(desdeMs === undefined ? {} : { desdeMs }) });
const mov = (sequencia: number, estado: number, nomeEstado: string, ativo: boolean, atrasoMs: number, tarefas: Tarefa[]): Movimento => ({ sequencia, estado, nomeEstado, ativo, thread: 0, quando: '', quandoMs: AGORA - atrasoMs, tarefas });
const sol = (status: number, movimentos: Movimento[], versao = 5): Solicitacao => ({ id: 77, processId: 'proc', versao, status, movimentos, campos: {} });
const FALHA3 = "Atividade de serviço executada com falha: Tentativa: 3 - Erro java.lang.Exception: <ul style='list-style-type: disc; padding-left:90px' class='alert alert-danger'>Coligada &quot;9&quot; não existe no RM</ul> - Tempo de execução: 2 s";

test('limparMensagem tira o HTML, as entidades, o prefixo de exceção e o "- Tempo" do fim; duracao fala como gente', () => {
  assert.equal(limparMensagem(FALHA3.replace(/^.*?Tentativa: 3 - /, '')), 'Coligada "9" não existe no RM');
  assert.equal(limparMensagem('Erro com.x.MinhaException: algo   deu\n errado'), 'algo deu errado');
  assert.equal(limparMensagem('sem nada a limpar'), 'sem nada a limpar');
  assert.deepEqual([0, 20_000, 89_000, 5 * MIN, 89 * MIN, 3 * H + 5 * MIN, 47 * H, 2 * D + 4 * H].map(duracao), ['0 s', '20 s', '89 s', '5 min', '89 min', '3 h 5 min', '47 h 0 min', '2 d 4 h']);
});

test('cancelada e finalizada: dizem quem e por quê, há quanto tempo, e que não há o que destravar', () => {
  const c = diagnosticar(sol(1, [mov(1, 4, 'Início', false, 3 * D, [tarefa('ana', 2)]), mov(2, 9, 'Aprovação', false, 2 * D, [tarefa('bia', 4, 'Processo cancelado por: Gestor Fulano - pedido duplicado - sem prazo')])]), AGORA, { servidor: 'hml' });
  assert.equal(c.situacao, 'cancelada');
  assert.deepEqual(c.encerramento, { por: 'Gestor Fulano', motivo: 'pedido duplicado - sem prazo' });
  assert.equal(c.resumo, 'cancelada por Gestor Fulano: pedido duplicado - sem prazo, há 2 d 0 h. Não há o que destravar');
  assert.deepEqual([c.posicoes, c.sugestoes], [[], []]);
  assert.equal(diagnosticar(sol(1, [mov(1, 4, 'Início', false, D, [])]), AGORA, { servidor: 'hml' }).resumo, 'cancelada. Não há o que destravar');
  const f = diagnosticar(sol(2, [mov(1, 4, 'Início', false, D, []), mov(2, 12, 'Fim', false, 5 * H, [])]), AGORA, { servidor: 'hml' });
  assert.equal(f.resumo, 'finalizada em "Fim", há 5 h 0 min. Não há o que destravar');
  assert.equal(diagnosticar(sol(9, []), AGORA, { servidor: 'hml' }).situacao, 'desconhecida');
});

test('aberta: service task recente está na fila do job; passada de 10 min, é alerta, com o caminho do log', () => {
  const fresca = diagnosticar(sol(0, [mov(1, 4, 'Início', false, 2 * MIN, [tarefa('ana', 2)]), mov(2, 7, 'Envia e-mail', true, 40_000, [tarefa('System:Auto', 0, '', AGORA - 40_000)])]), AGORA, { servidor: 'hml' });
  assert.equal(fresca.posicoes[0]!.tipo, 'automatica');
  assert.match(fresca.posicoes[0]!.detalhe, /deve estar executando ou na fila do job/);
  assert.deepEqual(fresca.alertas, []);
  const parada = diagnosticar(sol(0, [mov(2, 7, 'Envia e-mail', true, 25 * MIN, [tarefa('System:Auto', 0, '', AGORA - 25 * MIN)])]), AGORA, { servidor: 'hml' });
  assert.match(parada.resumo, /^aberta, na service task "Envia e-mail" há 25 min, esperando o job do servidor$/);
  assert.match(parada.alertas[0]!, /parada na service task "Envia e-mail" há 25 min: o job do servidor a executa em segundos/);
  assert.ok(parada.sugestoes.includes('fluigctl logs --server hml --grep 77 --since 1h   # o que o servidor registrou sobre ela'));
});

test('aberta: pool que ninguém assumiu e pessoa com a tarefa; tempo longo vira aviso, tempo curto não', () => {
  const pool = diagnosticar(sol(0, [mov(3, 20, 'Conferir', true, 5 * D, [tarefa('Pool:Group:suporte', 0, '', AGORA - 5 * D)])]), AGORA, { servidor: 'hml' });
  assert.equal(pool.posicoes[0]!.detalhe, 'no pool do grupo "suporte": ninguém assumiu a tarefa');
  assert.match(pool.alertas[0]!, /espera alguém do pool "suporte" assumir há 5 d 0 h/);
  assert.ok(pool.sugestoes.some((x) => /alguém do pool precisa assumir/.test(x)));
  const role = diagnosticar(sol(0, [mov(3, 20, 'Conferir', true, H, [tarefa('Pool:Role:admin', 0)])]), AGORA, { servidor: 'hml' });
  assert.equal(role.posicoes[0]!.detalhe, 'no pool do papel "admin": ninguém assumiu a tarefa');
  assert.deepEqual(role.alertas, []);
  const pessoa = diagnosticar(sol(0, [mov(3, 20, 'Aprovar', true, 4 * D, [tarefa('karina', 0, '', AGORA - 4 * D)])]), AGORA, { servidor: 'hml' });
  assert.equal(pessoa.resumo, 'aberta, em "Aprovar" há 4 d 0 h, com karina');
  assert.match(pessoa.alertas[0]!, /está com karina há 4 d 0 h/);
  const sem = diagnosticar(sol(0, [mov(3, 20, 'Passagem', true, H, [tarefa('x', 2)])]), AGORA, { servidor: 'hml' });
  assert.equal(sem.posicoes[0]!.tipo, 'sem-tarefa');
  assert.match(diagnosticar(sol(0, [mov(1, 1, 'A', false, H, [])]), AGORA, { servidor: 'hml' }).resumo, /sem movimento ativo/);
});

test('o padrão de recuperação: a falha, a tarefa de tratamento e o comando para voltar à service task, só com --dry-run', () => {
  const s = sol(0, [
    mov(1, 4, 'Início', false, 5 * D, [tarefa('ana', 2)]),
    mov(2, 143, 'Anexar documentos no RM', false, 4 * D, [tarefa('System:Auto', 2, FALHA3)]),
    mov(3, 150, 'Erro ao anexar documentos', true, 4 * D, [tarefa('Pool:Group:suporte_processos', 0, '', AGORA - 4 * D)]),
  ], 5);
  const d = diagnosticar(s, AGORA, { servidor: 'exemplo-hml', versaoEmUso: 9 });
  assert.equal(d.resumo, 'aberta, na tarefa de tratamento "Erro ao anexar documentos" há 4 d 0 h, depois da falha da service task "Anexar documentos no RM" (tentativa 3): Coligada "9" não existe no RM');
  assert.deepEqual(d.falhas.map((f) => [f.nomeEstado, f.tentativa, f.mensagem]), [['Anexar documentos no RM', 3, 'Coligada "9" não existe no RM']]);
  assert.ok(d.sugestoes.includes('fluigctl request move 77 --to 143 --server exemplo-hml --dry-run   # volta à service task "Anexar documentos no RM" para retentar; só depois de corrigir a causa acima'));
  assert.ok(d.sugestoes.filter((x) => x.startsWith('fluigctl request move')).every((x) => /--dry-run/.test(x)), 'todo comando request move sugerido leva --dry-run');
  assert.ok(d.sugestoes.every((x) => !/--wait|request cancel/.test(x)), 'o diagnóstico nunca sugere cancelar nem esperar');
  assert.match(d.alertas[0]!, /versão v5 .* a que roda hoje é a v9/);
  const texto = formatarDiagnostico(d, AGORA);
  assert.match(texto, /^solicitação 77 {2}proc v5 \(em uso: v9\)\n\nRESUMO {2}aberta, na tarefa de tratamento/);
  assert.match(texto, /\nFALHAS DE SERVICE TASK \(1\)\n {2}Anexar documentos no RM \(movimento 2\), tentativa 3, há 4 d 0 h: Coligada "9" não existe no RM\n/);
  assert.match(texto, /\nO QUE VALE RODAR \(nada disto foi executado\)\n/);
});

test('laço de retentativa: contagem dos estados visitados três vezes ou mais, as 5 maiores', () => {
  const movs = [...Array(3)].flatMap((_, i) => [mov(i * 2 + 1, 10, 'Tenta', false, D, [tarefa('System:Auto', 2)]), mov(i * 2 + 2, 11, 'Trata', false, D, [tarefa('s', 2)])]);
  const d = diagnosticar(sol(0, [...movs, mov(7, 12, 'Fim?', true, H, [tarefa('x', 0)])]), AGORA, { servidor: 'hml' });
  assert.deepEqual(d.voltas, [{ estado: 'Tenta', vezes: 3 }, { estado: 'Trata', vezes: 3 }]);
  const muitos = Array.from({ length: 8 }, (_, e) => [...Array(3)].map((__, i) => mov(e * 10 + i, e, `E${e}`, false, D, [])) ).flat();
  assert.equal(diagnosticar(sol(0, muitos), AGORA, { servidor: 'hml' }).voltas.length, 5);
});

test('comando: texto, --json, --log e as recusas', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'diag-req-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], a: process.env['DG_A'], b: process.env['DG_B'] };
  const log = console.log;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    const srv = (host: string, env: string, prod = false) => ({ host, port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: env, ...(prod ? { prod: true } : {}) });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: srv('hml.invalid', 'DG_A'), prod: srv('prod.invalid', 'DG_B', true) } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['DG_A'] = 'x'; process.env['DG_B'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    const s = sol(0, [mov(2, 7, 'Envia e-mail', true, 25 * MIN, [tarefa('System:Auto', 0, '', AGORA - 25 * MIN)])]);
    const deps = { ler: async () => s, agora: () => AGORA, versaoEmUso: async () => 5 };
    await comandoDiagnose(['77', '--server', 'hml'], deps);
    assert.match(saidas.join('\n'), /^solicitação 77 {2}proc v5 \(em uso: v5\)\n\nRESUMO {2}aberta, na service task "Envia e-mail" há 25 min/);
    saidas.length = 0;
    await comandoDiagnose(['77', '--server', 'hml', '--json'], deps);
    assert.equal((JSON.parse(saidas.join('\n')) as { situacao: string }).situacao, 'aberta');
    saidas.length = 0;
    const pedidos: Array<{ desdeMin: number; grep: string }> = [];
    await comandoDiagnose(['77', '--server', 'hml', '--log'], { ...deps, logs: async (p) => { pedidos.push(p); return { entradas: ['2026-11-11 11:40:00,000 ERROR [x] (t) 77 falhou\n\tat y\n\tat z\n\tat w\u001b[2J'] }; } });
    assert.deepEqual(pedidos, [{ desdeMin: 30, grep: '77' }], 'o período cobre o movimento mais antigo mais 5 minutos');
    const texto = saidas.join('\n');
    assert.match(texto, /LOG DO SERVIDOR \(entradas que citam o número\)\n {2}2026-11-11 11:40:00,000 ERROR \[x\] \(t\) 77 falhou\n {6}\tat y\n {6}\tat z\n/);
    assert.ok(!texto.includes('\u001b'), 'sem caracteres de controle do log');
    saidas.length = 0;
    await comandoDiagnose(['77', '--server', 'hml', '--log'], { ...deps, logs: async () => ({ aviso: 'o dataset de log não está instalado em x' }) });
    assert.match(saidas.join('\n'), /LOG DO SERVIDOR.*\n {2}o dataset de log não está instalado/);
    for (const [args, padrao] of [[[], /uso: fluigctl request diagnose/], [['abc', '--server', 'hml'], /uso:/], [['77'], /uso:/], [['77', '88', '--server', 'hml'], /uso:/]] as const) {
      await assert.rejects(comandoDiagnose([...args], deps), padrao);
    }
    saidas.length = 0;
    await comandoDiagnose(['77', '--server', 'prod', '--log'], { ...deps, logs: async () => ({ entradas: ['2026-11-12 10:00:00,000 ERROR [x] (t) 77 falhou'] }) });
    assert.match(saidas.join('\n'), /LOG DO SERVIDOR[\s\S]*77 falhou/, 'o log de produção também é lido (só leitura, sem senha digitada)');
    saidas.length = 0;
    await comandoDiagnose(['77', '--server', 'prod'], deps);
    assert.match(saidas.join('\n'), /^solicitação 77/, 'ler a solicitação em produção é só leitura, como o request show');
  } finally {
    console.log = log;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['DG_A', antes.a], ['DG_B', antes.b]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
});
