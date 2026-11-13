import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { tabelaDaBusca, tabelaDaFila } from '../src/commands/request-planilha.js';
import { ErroFluigctl } from '../src/errors.js';
import { comandoFind, filtrarPorCampos, formatarBusca, lerCampoDeBusca, lerFiltros, lerMomento, montarBusca, restricoesDaBusca } from '../src/commands/request-find.js';

const AGORA = new Date(2026, 10, 11, 12, 0, 0).getTime();
const D = 86_400_000;
const linha = (id: number, processId: string, status: number, quem: string, abertaHa: number, fimHa?: number) => ({
  'workflowProcessPK.processInstanceId': id, processId, version: 3, status, requesterId: quem, startDateProcess: AGORA - abertaHa, endDateProcess: fimHa === undefined ? null : AGORA - fimHa,
});

test('lerMomento: prazo contado para trás, data AAAA-MM-DD, e o resto recusado', () => {
  assert.equal(lerMomento('7d', AGORA, '--desde'), AGORA - 7 * D);
  assert.equal(lerMomento('2026-11-01', AGORA, '--desde'), new Date(2026, 10, 1).getTime());
  for (const ruim of ['ontem', '2026-13-45x', '7', '']) assert.throws(() => lerMomento(ruim, AGORA, '--desde'), (e) => e instanceof ErroFluigctl && e.codigo === 2 && /--desde é um prazo/.test(e.message), ruim);
});

test('restrições: só o que vai ao servidor (situação, processo, solicitante, versão); o período não', () => {
  const f = lerFiltros({ status: 'aberta', process: 'p', solicitante: 'ana', versao: '4', desde: '7d' }, AGORA);
  assert.deepEqual(restricoesDaBusca(f).map((r) => [r.campo, r.inicial]), [['status', '0'], ['processId', 'p'], ['requesterId', 'ana'], ['version', '4']]);
  assert.deepEqual(restricoesDaBusca(lerFiltros({}, AGORA)), [], 'sem filtro, sem restrição');
  for (const [v, p] of [[{ status: 'x' }, /--status é/], [{ versao: '0' }, /--versao é/], [{ desde: '2026-11-10', ate: '2026-11-01' }, /--desde é depois de --ate/]] as const) assert.throws(() => lerFiltros(v, AGORA), p);
});

test('busca: o período filtra depois de ler, ordena da mais nova e corta no limite', () => {
  const linhas = [linha(1, 'p', 2, 'ana', 30 * D, 29 * D), linha(2, 'p', 0, 'bia', 5 * D), linha(3, 'q', 1, 'ana', 2 * D, D), linha(4, 'p', 0, 'ana', 3 * D)];
  const todas = montarBusca(linhas, 10);
  assert.deepEqual(todas.achadas.map((a) => a.id), [3, 4, 2, 1]);
  assert.deepEqual(todas.achadas.map((a) => a.situacao), ['cancelada', 'aberta', 'aberta', 'finalizada']);
  assert.equal(todas.achadas[0]!.fimMs, AGORA - D);
  assert.equal(todas.achadas[1]!.fimMs, undefined, 'sem fim, não inventa');
  const periodo = montarBusca(linhas, 10, { desdeMs: AGORA - 4 * D });
  assert.deepEqual(periodo.achadas.map((a) => a.id), [3, 4]);
  const cortado = montarBusca(linhas, 2);
  assert.deepEqual([cortado.achadas.length, cortado.total], [2, 4]);
});

test('--campo: nome=valor é igual, nome~texto é contém, e a entrada ruim é recusada', () => {
  assert.deepEqual(lerCampoDeBusca('idmov=17910'), { nome: 'idmov', valor: '17910', contem: false });
  assert.deepEqual(lerCampoDeBusca('  obra~Torre = A '), { nome: 'obra', valor: 'Torre = A', contem: true });
  assert.deepEqual(lerCampoDeBusca('a=b=c'), { nome: 'a', valor: 'b=c', contem: false }, 'só o primeiro operador separa');
  for (const ruim of ['', 'semoperador', '=x', 'a=', 'a= ', '1a=x', 'a b=x', `a=${'x'.repeat(201)}`]) assert.throws(() => lerCampoDeBusca(ruim), (e) => e instanceof ErroFluigctl && e.codigo === 2, ruim);
  assert.deepEqual(lerFiltros({ process: 'p', campo: ['a=1', 'b~2'] }, AGORA).campos, [{ nome: 'a', valor: '1', contem: false }, { nome: 'b', valor: '2', contem: true }]);
  assert.throws(() => lerFiltros({ campo: ['a=1'] }, AGORA), /exige --process/);
  assert.throws(() => lerFiltros({ process: 'p', campo: ['a=1', 'a=2', 'a=3', 'a=4', 'a=5', 'a=6'] }, AGORA), /até 5/);
  assert.equal(lerFiltros({ process: 'p' }, AGORA).campos, undefined);
});

function formularioFalso(linhasDoForm: Array<Record<string, unknown>>, colunas = ['documentid', 'idmov', 'obra']) {
  const consultas: Array<{ nome: string; restricoes: unknown }> = [];
  return {
    consultas,
    io: {
      formularios: async () => [{ documentId: 7, datasetName: 'dsForm' }],
      consultar: async (c: { nome: string; restricoes?: Array<{ campo: string; inicial: string }> | undefined }) => {
        consultas.push({ nome: c.nome, restricoes: c.restricoes });
        // O servidor simulado ignora o filtro de uma coluna que não existe, como o Fluig faz: devolve tudo.
        const validas = (c.restricoes ?? []).filter((r) => colunas.includes(r.campo));
        const linhas = linhasDoForm.filter((l) => validas.every((r) => (r.inicial.startsWith('%') ? String(l[r.campo]).toLowerCase().includes(r.inicial.slice(1, -1).toLowerCase()) : String(l[r.campo]) === r.inicial)));
        return { colunas, linhas };
      },
    },
  };
}
const sol = (id: number, card: number, form = 7) => ({ ...linha(id, 'p', 0, 'ana', D), cardDocumentId: card, cardIndexDocumentId: form });

test('filtrarPorCampos: cruza o cartão da solicitação com o dataset do formulário (igual e contém) e confere cada linha devolvida', async () => {
  const f = formularioFalso([{ documentid: 100, idmov: '17910', obra: 'Torre A' }, { documentid: 101, idmov: '17911', obra: 'Torre B' }, { documentid: 102, idmov: '17910', obra: 'Casa' }]);
  const todas = [sol(1, 100), sol(2, 101), sol(3, 102), sol(4, 999)];
  const igual = await filtrarPorCampos(todas, [{ nome: 'idmov', valor: '17910', contem: false }], f.io);
  assert.deepEqual(igual.map((l) => l['workflowProcessPK.processInstanceId']), [1, 3]);
  const dois = await filtrarPorCampos(todas, [{ nome: 'idmov', valor: '17910', contem: false }, { nome: 'obra', valor: 'torre', contem: true }], f.io);
  assert.deepEqual(dois.map((l) => l['workflowProcessPK.processInstanceId']), [1]);
  assert.deepEqual(await filtrarPorCampos(todas, [{ nome: 'idmov', valor: '000', contem: false }], f.io), []);
  assert.deepEqual((f.consultas[0]!.restricoes as Array<{ campo: string; inicial: string }>)[0], { campo: 'documentid', inicial: '100', final: '100', tipo: 1 }, 'a sonda pede um cartão só');
});

test('filtrarPorCampos: campo que não é coluna do formulário é recusado com a lista de campos, em vez de devolver tudo', async () => {
  const f = formularioFalso([{ documentid: 100, idmov: '1', obra: 'x' }], ['metadata#id', 'documentid', 'idmov', 'obra']);
  await assert.rejects(filtrarPorCampos([sol(1, 100)], [{ nome: 'naoExiste', valor: '1', contem: false }], f.io), (e) => e instanceof ErroFluigctl && e.codigo === 2 && /não tem o campo "naoExiste"\. Campos: documentid, idmov, obra/.test(e.message));
  assert.equal(f.consultas.length, 1, 'só a sonda; a busca não rodou');
});

test('filtrarPorCampos: sem solicitação não consulta; formulário sem dataset ou dataset inexistente é erro claro', async () => {
  const f = formularioFalso([]);
  assert.deepEqual(await filtrarPorCampos([], [{ nome: 'a', valor: '1', contem: false }], f.io), []);
  assert.equal(f.consultas.length, 0);
  await assert.rejects(filtrarPorCampos([sol(1, 100, 55)], [{ nome: 'a', valor: '1', contem: false }], f.io), /não achei o dataset do formulário 55/);
  await assert.rejects(filtrarPorCampos([sol(1, 100)], [{ nome: 'a', valor: '1', contem: false }], { formularios: async () => [{ documentId: 7, datasetName: 'dsForm' }], consultar: async () => undefined }), /não existe ou não devolveu/);
});

test('formatar: cabeçalho com o corte, uma linha por solicitação e a dica do diagnose; vazio é dito', () => {
  const b = montarBusca([linha(7, 'p', 0, 'ana', 2 * D), linha(8, 'p', 2, 'bia', 9 * D, 8 * D)], 1);
  const texto = formatarBusca(b, AGORA, 'hml');
  assert.match(texto, /^2 solicitação\(ões\) encontrada\(s\), mostrando as 1 mais novas\n\n\s+7  p v3  aberta\s+ana\s+.*aberta há 2 d 0 h/);
  assert.match(texto, /fluigctl request diagnose <número> --server hml$/);
  assert.equal(formatarBusca({ achadas: [], total: 0 }, AGORA, 'hml'), 'Nenhuma solicitação encontrada.');
  assert.ok(!formatarBusca(montarBusca([linha(9, 'p\u001b[31m', 0, 'x\u001b[0m', D)], 5), AGORA, 'hml').includes('\u001b'), 'sem caractere de controle vindo do servidor');
});

test('comando: texto, --json, filtros indo ao servidor e as recusas', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'find-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['FL_PW'] };
  const log = console.log;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { host: 'x.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'FL_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['FL_PW'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    const pedidos: unknown[] = [];
    const deps = { linhas: async (_s: unknown, _p: string, f: unknown) => { pedidos.push(f); return [linha(1, 'p', 0, 'ana', D), linha(2, 'p', 0, 'bia', 20 * D)]; }, agora: () => AGORA };
    await comandoFind(['--server', 'hml', '--process', 'p', '--status', 'aberta', '--desde', '10d'], deps);
    assert.deepEqual((pedidos[0] as { situacao: string; processId: string }).processId, 'p');
    assert.match(saidas.join('\n'), /^1 solicitação\(ões\) encontrada\(s\)\n\n\s+1  p v3  aberta\s+ana/);
    saidas.length = 0;
    await comandoFind(['--server', 'hml', '--json', '--limite', '1'], deps);
    const json = JSON.parse(saidas.join('\n')) as { servidor: string; total: number; achadas: Array<{ id: number }> };
    assert.deepEqual([json.servidor, json.total, json.achadas.map((a) => a.id)], ['hml', 2, [1]]);
    for (const [args, padrao] of [[[], /uso: fluigctl request find/], [['--server', 'hml', 'extra'], /uso:/], [['--server', 'hml', '--limite', '0'], /--limite vai de 1 a 5000/], [['--server', 'hml', '--status', 'x'], /--status é/]] as const) {
      await assert.rejects(comandoFind([...args], deps), padrao);
    }
  } finally {
    console.log = log;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['FL_PW', antes.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
});

test('planilha: as colunas e as células da fila e da busca, com a causa do erro e a data sem fuso', () => {
  const fila = tabelaDaFila([{ id: 5, processId: 'p', versao: 3, versaoEmUso: 4, desatualizada: true, marcas: ['FALHOU', 'SEM-DONO'], idadeMs: 5.55 * 3_600_000, estados: ['Tratar erro'], responsaveis: ['Pool:Group:suporte'], tentativaDaFalha: 2, causa: 'IDMOV não existe' }, { id: 6, processId: 'p', versao: 4, desatualizada: false, marcas: ['PARADA'], idadeMs: 3_600_000, estados: [], responsaveis: [] }]);
  assert.deepEqual(fila.colunas.slice(0, 3), ['Solicitação', 'Processo', 'Versão']);
  assert.deepEqual(fila.linhas[0], { 'Solicitação': 5, 'Processo': 'p', 'Versão': 3, 'Versão em uso': 4, 'Marcas': 'FALHOU, SEM-DONO', 'Parada há (h)': 5.6, 'Atividade': 'Tratar erro', 'Responsáveis': 'Pool:Group:suporte', 'Tentativa': 2, 'Causa do erro': 'IDMOV não existe' });
  assert.deepEqual([fila.linhas[1]!['Versão em uso'], fila.linhas[1]!['Tentativa'], fila.linhas[1]!['Causa do erro']], ['', '', ''], 'o que não existe vira célula vazia');
  const busca = tabelaDaBusca(montarBusca([linha(1, 'p', 2, 'ana', 2 * D, D), linha(2, 'p', 0, 'bia', D)], 10).achadas);
  assert.deepEqual(busca.linhas.map((l) => [l['Solicitação'], l['Situação'], l['Aberta em'], l['Terminou em']]), [[2, 'aberta', '2026-11-10 12:00', ''], [1, 'finalizada', '2026-11-09 12:00', '2026-11-10 12:00']]);
});

test('comando: --xlsx grava a planilha, recusa junto com --json e não imprime a tabela', async () => {
  const casa = mkdtempSync(join(tmpdir(), 'find-x-'));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], pw: process.env['FL_PW'] };
  const log = console.log, err = console.error;
  const saidas: string[] = [];
  try {
    mkdirSync(join(casa, 'fluigctl'), { recursive: true });
    writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: { hml: { host: 'x.invalid', port: 8080, ssl: false, username: 'u', companyId: 1, userCode: 'u', passwordEnv: 'FL_PW' } } }));
    process.env['XDG_CONFIG_HOME'] = casa; process.env['FL_PW'] = 'x';
    console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
    console.error = () => undefined;
    const deps = { linhas: async () => [linha(1, 'p', 0, 'ana', D)], agora: () => AGORA };
    const arquivo = join(casa, 'achadas.xlsx');
    await comandoFind(['--server', 'hml', '--xlsx', arquivo], deps);
    assert.deepEqual(saidas, [], 'nada na tela');
    const bytes = readFileSync(arquivo);
    assert.deepEqual([...bytes.subarray(0, 4)], [80, 75, 3, 4], 'é um zip');
    assert.ok(bytes.includes(Buffer.from('ana')), 'a planilha tem o solicitante');
    await assert.rejects(comandoFind(['--server', 'hml', '--json', '--xlsx', join(casa, 'b.xlsx')], deps), /use só um entre --json e --xlsx/);
    assert.equal(existsSync(join(casa, 'b.xlsx')), false);
  } finally {
    console.log = log; console.error = err;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['FL_PW', antes.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  }
});
