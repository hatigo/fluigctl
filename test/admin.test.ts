import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { fakeFluig, type Requisicao, type RotaResposta } from './helpers/fake-fluig.js';
import { parecidos, type OpcoesAdmin } from '../src/commands/admin-comum.js';
import { usuariosDoGrupo } from '../src/commands/group.js';
import { definirSubstituicao, hoje, listarSubstituicoes, removerSubstituicao, verSubstituicoes } from '../src/commands/replacement.js';
import { alterarPapel, criarPapel, excluirPapel, listarPapeis, verPapel } from '../src/commands/role.js';
import { alterarUsuario, criarUsuario, gruposDoUsuario, mudarEstado, vinculoDeGrupo, vinculoDePapel } from '../src/commands/user.js';
import type { Server } from '../src/config.js';
import { ErroFluigctl } from '../src/errors.js';
import { portaAdmin, type GrupoAdmin, type Papel, type PortaAdmin, type Substituicao, type SubstituicaoSoap, type UsuarioDetalhado } from '../src/fluig/admin-rest.js';

/**
 * Usuários, papéis, grupos (pela API Admin) e substitutos. Toda escrita relê o
 * servidor, tem dry-run e passa pelo porteiro de produção.
 */

const SERVER: Server = { host: 'fluig.local', port: 8080, ssl: false, username: 'admin', companyId: 1, userCode: 'admin', passwordEnv: 'X' };
const PROD: Server = { ...SERVER, prod: true };
const json = (corpo: unknown, status = 200): RotaResposta => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) });
const NAO_EXISTE = json({ code: 'FDNEntityNotFoundException', message: '', detailedMessage: '', helpUrl: null, details: [] }, 404);
const LOGIN = { '/portal/api/servlet/login.do': { headers: { 'set-cookie': 'JSESSIONID=s; Path=/' }, body: '' } };
const WSDL_SUBST = readFileSync(new URL('./fixtures/wsdl/ECMColleagueReplacementService.wsdl', import.meta.url), 'utf8');
const env = (c: string) => `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${c}</soap:Body></soap:Envelope>`;
const NS = 'xmlns:ns1="http://ws.foundation.ecm.technology.totvs.com/"';

test('API Admin: 404 é "não existe", a lista segue as páginas, e o código vem do servidor', async () => {
  const fluig = await fakeFluig({
    ...LOGIN,
    '/admin/api/v1/roles/UCOF-CONTAS_RECEBER': NAO_EXISTE,
    '/admin/api/v1/roles/ADMIN': json({ id: 6, tenantId: 1, code: 'admin', description: 'admin', data: null }),
    '/admin/api/v1/roles': (req) => (req.url.includes('page=1')
      ? json({ items: [{ code: 'user', description: 'user' }], hasNext: true })
      : json({ items: [{ code: 'UCOF-DEVOLUCAO_RECEITA', description: 'UCOF - Devolução' }], hasNext: false })),
    '/admin/api/v1/users/joao.silva': json({ login: 'joao.silva', code: '00000398', email: 'j@x', firstName: 'João', lastName: 'Silva', fullName: 'João Silva', state: 'ACTIVE', roles: ['user'], groups: ['UCOF'] }),
    '/admin/api/v1/users/joao.silva/roles': json(null, 201),
    '/admin/api/v1/users/joao.silva/roles/user': { status: 204 },
    '/admin/api/v1/users/joao.silva/deactivate': json(null),
    '/admin/api/v1/users/sem.permissao': json({ code: 'Forbidden', message: 'Acesso negado' }, 403),
  });
  try {
    const p = portaAdmin({ ...SERVER, host: '127.0.0.1', port: Number(new URL(fluig.url).port) }, 'segredo');
    assert.equal(await p.papel('UCOF-CONTAS_RECEBER'), undefined);
    assert.deepEqual(await p.papel('ADMIN'), { code: 'admin', description: 'admin' });
    assert.deepEqual((await p.papeis()).map((x) => x.code), ['user', 'UCOF-DEVOLUCAO_RECEITA']);
    assert.ok(fluig.requests.filter((r) => r.url.startsWith('/admin/api/v1/roles?')).every((r) => r.url.includes('pageSize=100')));
    const u = await p.usuario('joao.silva');
    assert.deepEqual([u?.code, u?.roles, u?.groups], ['00000398', ['user'], ['UCOF']]);
    assert.match(fluig.requests.find((r) => r.url.startsWith('/admin/api/v1/users/joao.silva?'))!.url, /expand=roles&expand=groups/);
    await p.vincularPapel('joao.silva', 'UCOF-DEVOLUCAO_RECEITA');
    const post = fluig.requests.find((r) => r.method === 'POST' && r.url === '/admin/api/v1/users/joao.silva/roles')!;
    assert.deepEqual(JSON.parse(post.body), { code: 'UCOF-DEVOLUCAO_RECEITA' });
    assert.equal(post.headers.cookie, 'JSESSIONID=s');
    await p.desvincularPapel('joao.silva', 'user');
    assert.ok(fluig.requests.some((r) => r.method === 'DELETE' && r.url === '/admin/api/v1/users/joao.silva/roles/user'));
    await p.mudarEstado('joao.silva', 'deactivate');
    assert.ok(fluig.requests.some((r) => r.method === 'POST' && r.url === '/admin/api/v1/users/joao.silva/deactivate'));
    await assert.rejects(p.usuario('sem.permissao'), (e: unknown) => e instanceof ErroFluigctl && e.codigo === 7 && /Acesso negado.*HTTP 403.*administrador/.test(e.message));
  } finally {
    await fluig.close();
  }
});

test('substituições: a lista vem sem paginar (a paginação do Fluig perde itens) e a escrita é pelo SOAP', async () => {
  const fluig = await fakeFluig({
    ...LOGIN,
    '/process-management/api/v2/user-replacements': json({
      items: [{ startAt: '2024-05-21T00:00:00.000-0400', endAt: '2030-12-31T00:00:00.000-0400', processIdList: ['CadastroDIREX'], user: { code: '00000398', name: 'Maria', login: 'mariasa' }, replacedByUser: { code: '00000563', name: 'Marcela', login: 'marcela.moraes' } }],
      hasNext: false,
    }),
    '/webdesk/ECMColleagueReplacementService': (req: Requisicao) => {
      if (req.method === 'GET') return { headers: { 'content-type': 'text/xml' }, body: WSDL_SUBST };
      if (req.body.includes('getColleagueReplacement')) {
        return { headers: { 'content-type': 'text/xml' }, body: env(`<ns1:getColleagueReplacementResponse ${NS}><result><colleagueId>00000398</colleagueId><companyId>1</companyId><replacementId>00000563</replacementId><validationFinalDate>2030-12-31T00:00:00-04:00</validationFinalDate><validationStartDate>2024-05-21T00:00:00-04:00</validationStartDate><viewGEDTasks>false</viewGEDTasks><viewWorkflowTasks>true</viewWorkflowTasks></result></ns1:getColleagueReplacementResponse>`) };
      }
      return { headers: { 'content-type': 'text/xml' }, body: env(`<ns1:createColleagueReplacementResponse ${NS}><result>ok</result></ns1:createColleagueReplacementResponse>`) };
    },
  });
  try {
    const p = portaAdmin({ ...SERVER, host: '127.0.0.1', port: Number(new URL(fluig.url).port) }, 'segredo');
    const [s] = await p.substituicoes({ titular: '00000398' });
    assert.deepEqual(s, { titular: { login: 'mariasa', code: '00000398', nome: 'Maria' }, substituto: { login: 'marcela.moraes', code: '00000563', nome: 'Marcela' }, inicio: '2024-05-21', fim: '2030-12-31', processos: ['CadastroDIREX'] });
    const pedido = fluig.requests.find((r) => r.url.startsWith('/process-management/'))!.url;
    assert.doesNotMatch(pedido, /page/);
    assert.match(pedido, /expand=user&expand=replacedByUser&userCode=00000398/);
    assert.deepEqual(await p.detalheDaSubstituicao('00000398', '00000563'), { colleagueId: '00000398', replacementId: '00000563', inicio: '2024-05-21', fim: '2030-12-31', workflow: true, ged: false });
    await p.criarSubstituicao({ colleagueId: '00000398', replacementId: '00000571', inicio: '2026-12-01', fim: '2026-12-31', workflow: true, ged: true });
    const xml = fluig.requests.find((r) => r.body.includes('createColleagueReplacement'))!.body;
    assert.match(xml, /<colleagueId>00000398<\/colleagueId><companyId>1<\/companyId><replacementId>00000571<\/replacementId><validationFinalDate>2026-12-31T00:00:00<\/validationFinalDate><validationStartDate>2026-12-01T00:00:00<\/validationStartDate><viewGEDTasks>true<\/viewGEDTasks><viewWorkflowTasks>true<\/viewWorkflowTasks>/);
  } finally {
    await fluig.close();
  }
});

/** Um Fluig em memória, com o que se escreve aparecendo na releitura (ou não, com `ignorar`). */
function emMemoria(opcoes: { ignorar?: boolean } = {}): PortaAdmin & { chamadas: string[] } {
  const chamadas: string[] = [];
  const escreve = (f: () => void) => { if (!opcoes.ignorar) f(); };
  const usuarios = new Map<string, UsuarioDetalhado>([
    ['admin', { login: 'admin', code: 'admin', email: 'a@x', firstName: 'Ad', lastName: 'Min', fullName: 'Ad Min', state: 'ACTIVE', roles: ['admin'], groups: [] }],
    ['joao.silva', { login: 'joao.silva', code: '00000398', email: 'j@x', firstName: 'João', lastName: 'Silva', fullName: 'João Silva', state: 'ACTIVE', roles: ['user'], groups: ['UCOF'] }],
    ['maria', { login: 'maria', code: '00000563', email: 'm@x', firstName: 'Maria', lastName: 'S', fullName: 'Maria S', state: 'ACTIVE', roles: [], groups: [] }],
  ]);
  const papeis = new Map<string, Papel>([['user', { code: 'user', description: 'user' }], ['UCOF-DEVOLUCAO_RECEITA', { code: 'UCOF-DEVOLUCAO_RECEITA', description: 'Devolução' }]]);
  const grupos = new Map<string, GrupoAdmin>([['UCOF', { code: 'UCOF', description: 'Contabilidade', type: 'user' }], ['TI', { code: 'TI', description: 'TI', type: 'user' }]]);
  const subst: Array<SubstituicaoSoap & { processos: string[] }> = [{ colleagueId: '00000563', replacementId: '00000398', inicio: '2024-01-01', fim: '2030-12-31', workflow: true, ged: false, processos: ['DIREX'] }];
  const achar = (l: string) => [...usuarios.values()].find((u) => u.login.toLowerCase() === l.toLowerCase());
  const pessoa = (code: string) => { const u = [...usuarios.values()].find((x) => x.code === code)!; return { login: u.login, code, nome: u.fullName }; };
  const naLista = (s: (typeof subst)[number]): Substituicao => ({ titular: pessoa(s.colleagueId), substituto: pessoa(s.replacementId), inicio: s.inicio, fim: s.fim, processos: s.processos });
  return {
    chamadas,
    async usuarios(f) { return [...usuarios.values()].filter((u) => !f.papel || u.roles.includes(f.papel)); },
    async usuario(l) { const u = achar(l); return u ? { ...u, roles: [...u.roles], groups: [...u.groups] } : undefined; },
    async gruposDoUsuario(l) { return achar(l)!.groups.map((g) => grupos.get(g)!); },
    async papeisDoUsuario(l) { return achar(l)!.roles.map((p) => papeis.get(p)!); },
    async criarUsuario(d) { chamadas.push(`criarUsuario ${d.login} ${d.password}`); escreve(() => usuarios.set(d.login, { ...d, state: 'ACTIVE', roles: [], groups: [] })); },
    async alterarUsuario(l, d) { chamadas.push(`alterarUsuario ${l} ${JSON.stringify(d)}`); escreve(() => Object.assign(achar(l)!, { email: d.email, firstName: d.firstName, lastName: d.lastName, fullName: d.fullName })); },
    async mudarEstado(l, a) { chamadas.push(`${a} ${l}`); escreve(() => { achar(l)!.state = a === 'activate' ? 'ACTIVE' : 'BLOCKED'; }); },
    async vincularGrupo(l, g) { chamadas.push(`+grupo ${l} ${g}`); escreve(() => achar(l)!.groups.push(g)); },
    async desvincularGrupo(l, g) { chamadas.push(`-grupo ${l} ${g}`); escreve(() => { const u = achar(l)!; u.groups = u.groups.filter((x) => x !== g); }); },
    async vincularPapel(l, p) { chamadas.push(`+papel ${l} ${p}`); escreve(() => achar(l)!.roles.push(p)); },
    async desvincularPapel(l, p) { chamadas.push(`-papel ${l} ${p}`); escreve(() => { const u = achar(l)!; u.roles = u.roles.filter((x) => x !== p); }); },
    async papeis() { return [...papeis.values()]; },
    async papel(c) { return [...papeis.values()].find((p) => p.code.toLowerCase() === c.toLowerCase()); },
    async usuariosDoPapel(c) { return [...usuarios.values()].filter((u) => u.roles.includes(c)); },
    async criarPapel(c, d) { chamadas.push(`criarPapel ${c}`); escreve(() => papeis.set(c, { code: c, description: d })); },
    async alterarPapel(c, d) { chamadas.push(`alterarPapel ${c}`); escreve(() => { papeis.get(c)!.description = d; }); },
    async excluirPapel(c) { chamadas.push(`excluirPapel ${c}`); escreve(() => papeis.delete(c)); },
    async grupo(c) { return grupos.get(c); },
    async usuariosDoGrupo(c) { return [...usuarios.values()].filter((u) => u.groups.includes(c)); },
    async substituicoes(f) { return subst.filter((s) => (!f.titular || s.colleagueId === f.titular) && (!f.substituto || s.replacementId === f.substituto)).map(naLista); },
    async detalheDaSubstituicao(c, r) { const s = subst.find((x) => x.colleagueId === c && x.replacementId === r); if (!s) throw new ErroFluigctl('NOK Não foi encontrado o substituto', 7); return { ...s }; },
    async criarSubstituicao(s) { chamadas.push(`criarSubst ${s.colleagueId} ${s.replacementId}`); escreve(() => subst.push({ ...s, processos: [] })); return 'ok'; },
    async alterarSubstituicao(s) { chamadas.push(`alterarSubst ${s.colleagueId} ${s.replacementId}`); escreve(() => Object.assign(subst.find((x) => x.colleagueId === s.colleagueId && x.replacementId === s.replacementId)!, s)); return 'ok'; },
    async removerSubstituicao(c, r) { chamadas.push(`removerSubst ${c} ${r}`); escreve(() => subst.splice(subst.findIndex((x) => x.colleagueId === c && x.replacementId === r), 1)); return 'ok'; },
  };
}
const base = (porta: PortaAdmin, server = SERVER, prompt = async () => 's'): OpcoesAdmin => ({ server, senha: 's', prompt, porta });
const codigo = (n: number) => (e: unknown) => e instanceof ErroFluigctl && e.codigo === n;

test('papel que não existe: saída 6, com os parecidos (o homolog sem o papel que a produção usa)', async () => {
  const p = emMemoria();
  await assert.rejects(verPapel(base(p), 'UCOF-CONTAS_RECEBER'), (e: unknown) => codigo(6)(e) && /"UCOF-CONTAS_RECEBER" não existe.*parecidos: UCOF-DEVOLUCAO_RECEITA/.test((e as Error).message));
  assert.deepEqual((await verPapel(base(p), 'ucof-devolucao_receita')).papel.code, 'UCOF-DEVOLUCAO_RECEITA', 'o código casa sem maiúsculas e volta o do servidor');
  assert.deepEqual((await listarPapeis(base(p), 'devol')).map((x) => x.code), ['UCOF-DEVOLUCAO_RECEITA']);
  assert.deepEqual(parecidos('UCOF-CONTAS_RECEBER', ['UCOFContasPagar', 'UCOF-AJUSTE', 'user']), ['UCOF-AJUSTE', 'UCOFContasPagar']);
});

test('papel: criar, mudar a descrição e excluir, com dry-run que não escreve e releitura', async () => {
  const p = emMemoria();
  assert.deepEqual(await criarPapel(base(p), 'UCOF-CONTAS_RECEBER', 'Contas', true), { criado: false, jaExistia: false });
  assert.deepEqual(p.chamadas, []);
  assert.deepEqual(await criarPapel(base(p), 'UCOF-CONTAS_RECEBER', 'Contas'), { criado: true, jaExistia: false });
  assert.deepEqual(await criarPapel(base(p), 'UCOF-CONTAS_RECEBER', 'Contas'), { criado: false, jaExistia: true });
  await assert.rejects(criarPapel(base(p), 'com espaço', ''), codigo(2));
  assert.equal((await alterarPapel(base(p), 'UCOF-CONTAS_RECEBER', 'Contas')).igual, true);
  assert.equal((await alterarPapel(base(p), 'UCOF-CONTAS_RECEBER', 'Contas a receber')).alterado, true);
  assert.deepEqual(await excluirPapel(base(p), 'UCOF-DEVOLUCAO_RECEITA', true), { codigo: 'UCOF-DEVOLUCAO_RECEITA', excluido: false, naoExistia: false, usuarios: 0 });
  assert.equal((await excluirPapel(base(p), 'UCOF-DEVOLUCAO_RECEITA')).excluido, true);
  assert.equal((await excluirPapel(base(p), 'UCOF-DEVOLUCAO_RECEITA')).naoExistia, true);
  assert.deepEqual(p.chamadas, ['criarPapel UCOF-CONTAS_RECEBER', 'alterarPapel UCOF-CONTAS_RECEBER', 'excluirPapel UCOF-DEVOLUCAO_RECEITA']);
});

test('servidor que aceita e não faz é erro (7), e não sucesso', async () => {
  const p = emMemoria({ ignorar: true });
  await assert.rejects(criarPapel(base(p), 'NOVO', ''), codigo(7));
  await assert.rejects(vinculoDePapel(base(p), 'joao.silva', 'UCOF-DEVOLUCAO_RECEITA', true), codigo(7));
  await assert.rejects(mudarEstado(base(p), 'joao.silva', false), codigo(7));
  await assert.rejects(definirSubstituicao(base(p), 'joao.silva', 'maria', { fim: '2026-12-31' }), codigo(7));
});

test('em produção, toda escrita exige a senha digitada; sem ela nada é enviado', async () => {
  const p = emMemoria();
  const prod = base(p, PROD, async () => 'errada');
  await assert.rejects(criarPapel(prod, 'NOVO', ''), codigo(5));
  await assert.rejects(vinculoDeGrupo(prod, 'joao.silva', 'TI', true), codigo(5));
  await assert.rejects(alterarUsuario(prod, 'joao.silva', { email: 'novo@x' }, undefined), codigo(5));
  await assert.rejects(definirSubstituicao(prod, 'joao.silva', 'maria', { fim: '2026-12-31' }), codigo(5));
  assert.deepEqual(p.chamadas, []);
  assert.equal((await criarPapel(base(p, PROD, async () => 's'), 'NOVO', '')).criado, true, 'com a senha certa, passa');
});

test('vínculos: grupo e papel pelo login, idempotentes, e grupo/papel/usuário inexistente é saída 6', async () => {
  const p = emMemoria();
  assert.deepEqual(await vinculoDeGrupo(base(p), 'joao.silva', 'UCOF', true), { login: 'joao.silva', codigo: 'UCOF', mudou: false, nadaAFazer: true });
  assert.equal((await vinculoDeGrupo(base(p), 'joao.silva', 'TI', true, true)).mudou, false);
  assert.deepEqual(p.chamadas, []);
  assert.equal((await vinculoDeGrupo(base(p), 'JOAO.SILVA', 'TI', true)).mudou, true);
  assert.equal((await vinculoDeGrupo(base(p), 'joao.silva', 'UCOF', false)).mudou, true);
  assert.deepEqual((await gruposDoUsuario(base(p), 'joao.silva')).map((g) => g.code), ['TI']);
  assert.equal((await vinculoDePapel(base(p), 'joao.silva', 'ucof-devolucao_receita', true)).codigo, 'UCOF-DEVOLUCAO_RECEITA');
  assert.equal((await vinculoDePapel(base(p), 'joao.silva', 'user', false)).mudou, true);
  assert.equal((await vinculoDePapel(base(p), 'joao.silva', 'user', false)).nadaAFazer, true);
  await assert.rejects(vinculoDeGrupo(base(p), 'joao.silva', 'NAOEXISTE', true), codigo(6), 'a API vincularia a um grupo inexistente sem reclamar');
  await assert.rejects(vinculoDePapel(base(p), 'ninguem', 'user', true), codigo(6));
  assert.deepEqual((await usuariosDoGrupo(base(p), 'TI')).usuarios.map((u) => u.login), ['joao.silva']);
  await assert.rejects(usuariosDoGrupo(base(p), 'NAOEXISTE'), codigo(6));
});

test('usuário: criar com a senha só da variável, alterar mesclando, e desativar sem trancar o próprio fluigctl', async () => {
  const p = emMemoria();
  const novo = { login: 'ana', email: 'ana@x', firstName: 'Ana', lastName: 'Lima' };
  assert.deepEqual(await criarUsuario(base(p), novo, undefined, true), { criado: false, jaExistia: false, code: 'ana' });
  await assert.rejects(criarUsuario(base(p), novo, undefined), (e: unknown) => codigo(2)(e) && /FLUIGCTL_NEW_USER_PASSWORD/.test((e as Error).message));
  await assert.rejects(criarUsuario(base(p), { ...novo, email: 'sem-arroba' }, 'x'), codigo(2));
  assert.equal((await criarUsuario(base(p), novo, 'Senha#1')).criado, true);
  assert.equal((await criarUsuario(base(p), novo, 'Senha#1')).jaExistia, true);
  assert.deepEqual(await alterarUsuario(base(p), 'joao.silva', { email: 'j@x' }, undefined), { campos: [], alterado: false });
  assert.deepEqual(await alterarUsuario(base(p), 'joao.silva', { lastName: 'Souza' }, undefined), { campos: ['lastName'], alterado: true });
  const put = p.chamadas.find((c) => c.startsWith('alterarUsuario'))!;
  assert.match(put, /"email":"j@x","firstName":"João","lastName":"Souza","fullName":"João Silva"/, 'o PUT leva o usuário inteiro, sem senha');
  assert.doesNotMatch(put, /password/);
  assert.equal((await mudarEstado(base(p), 'joao.silva', true)).jaEstava, true);
  assert.equal((await mudarEstado(base(p), 'joao.silva', false)).mudou, true);
  await assert.rejects(mudarEstado(base(p), 'ADMIN', false), codigo(2), 'o usuário cadastrado para o servidor');
});

test('substituto: set cria ou altera só o pedido, recusa par por processo, e remove é idempotente', async () => {
  const p = emMemoria();
  const o = base(p);
  await assert.rejects(definirSubstituicao(o, 'joao.silva', 'maria', {}), (e: unknown) => codigo(2)(e) && /--end/.test((e as Error).message));
  await assert.rejects(definirSubstituicao(o, 'joao.silva', 'maria', { fim: '2026-02-30' }), codigo(2));
  await assert.rejects(definirSubstituicao(o, 'joao.silva', 'joao.silva', { fim: '2026-12-31' }), codigo(2));
  await assert.rejects(definirSubstituicao(o, 'joao.silva', 'ninguem', { fim: '2026-12-31' }), codigo(6));
  const simulado = await definirSubstituicao(o, 'joao.silva', 'maria', { fim: '2026-12-31' }, true, '2026-11-24');
  assert.deepEqual([simulado.acao, simulado.feito, simulado.depois.inicio, simulado.depois.workflow, simulado.depois.ged], ['criar', false, '2026-11-24', true, false]);
  assert.deepEqual(p.chamadas, []);
  assert.equal((await definirSubstituicao(o, 'joao.silva', 'maria', { inicio: '2026-12-01', fim: '2026-12-31' })).acao, 'criar');
  const alterada = await definirSubstituicao(o, 'joao.silva', 'maria', { ged: true });
  assert.deepEqual([alterada.acao, alterada.depois.inicio, alterada.depois.fim, alterada.depois.ged], ['alterar', '2026-12-01', '2026-12-31', true], 'o que não foi passado fica como estava');
  assert.equal((await definirSubstituicao(o, 'joao.silva', 'maria', { ged: true })).acao, 'nada');
  await assert.rejects(definirSubstituicao(o, 'maria', 'joao.silva', { fim: '2027-01-31' }), (e: unknown) => codigo(2)(e) && /DIREX/.test((e as Error).message), 'a de processo é pela tela');
  const vista = await verSubstituicoes(o, 'joao.silva', '2026-12-10');
  assert.deepEqual(vista.substitutos.map((s) => [s.substituto.login, s.vigente, s.workflow, s.ged]), [['maria', true, true, true]]);
  assert.deepEqual(vista.substituiQuem.map((s) => s.titular.login), ['maria']);
  assert.equal((await listarSubstituicoes(o, { substituto: 'maria' })).length, 1);
  await assert.rejects(listarSubstituicoes(o, { titular: 'ninguem' }), codigo(6), 'login errado não vira filtro vazio');
  assert.equal((await removerSubstituicao(o, 'joao.silva', 'maria', true)).removida, false);
  assert.equal((await removerSubstituicao(o, 'joao.silva', 'maria')).removida, true);
  assert.equal((await removerSubstituicao(o, 'joao.silva', 'maria')).naoHavia, true);
  assert.match(hoje(new Date(2026, 10, 24, 23, 30)), /^2026-11-24$/);
});

test('pela linha de comando: role show de papel que não existe sai com 6, e --json não suja o stdout', async (t) => {
  const fluig = await fakeFluig({
    ...LOGIN,
    '/admin/api/v1/roles/UCOF-CONTAS_RECEBER': NAO_EXISTE,
    '/admin/api/v1/roles': json({ items: [{ code: 'UCOF-DEVOLUCAO_RECEITA', description: 'x' }], hasNext: false }),
    '/admin/api/v1/roles/admin': json({ code: 'admin', description: 'Administrador' }),
    '/admin/api/v1/roles/admin/users': json({ items: [{ login: 'admin', code: 'admin', fullName: 'Ad Min', state: 'ACTIVE' }], hasNext: false }),
  });
  t.after(() => fluig.close());
  const home = mkdtempSync(join(tmpdir(), 'admin-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'cfg', 'fluigctl'), { recursive: true });
  const arquivo = join(home, 'cfg', 'fluigctl', 'servers.json');
  writeFileSync(arquivo, JSON.stringify({ version: 1, servers: { hml: { ...SERVER, host: '127.0.0.1', port: Number(new URL(fluig.url).port), passwordEnv: 'X_ADMIN_TESTE' } } }), { mode: 0o600 });
  chmodSync(arquivo, 0o600);
  const rodar = (args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((ok) => {
    const filho = spawn(process.execPath, [new URL('../../bin/fluigctl.js', import.meta.url).pathname, ...args], { cwd: home, env: { ...process.env, XDG_CONFIG_HOME: join(home, 'cfg'), XDG_STATE_HOME: join(home, 'estado'), X_ADMIN_TESTE: 'segredo' } });
    let stdout = '', stderr = '';
    filho.stdout.on('data', (d) => { stdout += String(d); });
    filho.stderr.on('data', (d) => { stderr += String(d); });
    filho.on('close', (status) => ok({ status, stdout, stderr }));
  });
  const falta = await rodar(['role', 'show', 'UCOF-CONTAS_RECEBER', '--server', 'hml', '--json']);
  assert.equal(falta.status, 6, falta.stderr);
  assert.equal(falta.stdout, '');
  // Com --json o erro também sai em JSON no stderr.
  const erro = JSON.parse(falta.stderr) as { ok: boolean; codigo: number; erro: string };
  assert.deepEqual([erro.ok, erro.codigo], [false, 6]);
  assert.match(erro.erro, /"UCOF-CONTAS_RECEBER" não existe.*parecidos: UCOF-DEVOLUCAO_RECEITA/);
  const existe = await rodar(['role', 'show', 'admin', '--server', 'hml', '--json']);
  assert.equal(existe.status, 0, existe.stderr);
  assert.deepEqual(JSON.parse(existe.stdout), { papel: { code: 'admin', description: 'Administrador' }, usuarios: [{ login: 'admin', code: 'admin', email: '', firstName: '', lastName: '', fullName: 'Ad Min', state: 'ACTIVE' }] });
});
