import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import type { DadosDoUsuario, FiltroUsuarios, GrupoAdmin, Papel, Usuario, UsuarioDetalhado } from '../fluig/admin-rest.js';
import { confirmProduction } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { semControle } from '../saida-segura.js';
import { contem, exigirGrupoAdmin, exigirPapel, exigirUsuario, linhaDeUsuario, porta, type OpcoesAdmin } from './admin-comum.js';

/**
 * Usuários sem o painel de administração (a API Admin do Fluig). Cada escrita
 * passa pelo porteiro de produção, tem `--dry-run` e é conferida relendo o
 * usuário: só vale o que o servidor mostra depois.
 */

export const USO_USER = `  fluigctl user ls --server <nome> [--search <prefixo do nome>] [--role <papel>] [--inactive] [--limit N] [--json]
  fluigctl user show <login> --server <nome> [--json]
  fluigctl user groups <login> --server <nome> [--json]
  fluigctl user roles <login> --server <nome> [--json]
  fluigctl user create <login> --server <nome> --email E --first-name N --last-name S [--code C] [--full-name F] [--dry-run]
  fluigctl user update <login> --server <nome> [--email E] [--first-name N] [--last-name S] [--full-name F] [--set-password] [--dry-run]
  fluigctl user activate|deactivate <login> --server <nome> [--dry-run]
  fluigctl user add-group|remove-group <login> <grupo> --server <nome> [--dry-run]
  fluigctl user add-role|remove-role <login> <papel> --server <nome> [--dry-run]
      usuários sem o painel do Fluig (o usuário cadastrado precisa ser administrador). A senha de usuário novo
      (create, e update --set-password) vem só de FLUIGCTL_NEW_USER_PASSWORD, nunca de argumento. --search casa o
      começo do nome, não o login. Não há exclusão de usuário no Fluig: deactivate bloqueia`;

export const VARIAVEL_SENHA_NOVA = 'FLUIGCTL_NEW_USER_PASSWORD';
const LOGIN = /^[\w.@-]{1,100}$/;

export async function listarUsuarios(o: OpcoesAdmin, filtro: FiltroUsuarios): Promise<Usuario[]> {
  return porta(o).usuarios(filtro);
}

export async function verUsuario(o: OpcoesAdmin, login: string): Promise<UsuarioDetalhado> {
  return exigirUsuario(o, login);
}

export async function gruposDoUsuario(o: OpcoesAdmin, login: string): Promise<GrupoAdmin[]> {
  const u = await exigirUsuario(o, login);
  return porta(o).gruposDoUsuario(u.login);
}

export async function papeisDoUsuario(o: OpcoesAdmin, login: string): Promise<Papel[]> {
  const u = await exigirUsuario(o, login);
  return porta(o).papeisDoUsuario(u.login);
}

export interface NovoUsuarioCli {
  login: string;
  code?: string;
  email: string;
  firstName: string;
  lastName: string;
  fullName?: string;
}

export async function criarUsuario(o: OpcoesAdmin, d: NovoUsuarioCli, senhaNova: string | undefined, dryRun = false): Promise<{ criado: boolean; jaExistia: boolean; code: string }> {
  if (!LOGIN.test(d.login)) throw new ErroFluigctl(`login inválido: "${d.login}" (letras, números, _ . @ -)`, 2);
  if (!/^[^\s@]+@[^\s@]+$/.test(d.email)) throw new ErroFluigctl(`e-mail inválido: "${d.email}"`, 2);
  if (!d.firstName.trim() || !d.lastName.trim()) throw new ErroFluigctl('--first-name e --last-name são obrigatórios', 2);
  const code = d.code ?? d.login;
  const p = porta(o);
  if (await p.usuario(d.login)) return { criado: false, jaExistia: true, code };
  if (dryRun) return { criado: false, jaExistia: false, code };
  if (!senhaNova) throw new ErroFluigctl(`a senha do usuário novo vem de ${VARIAVEL_SENHA_NOVA} (nunca de argumento); defina a variável e rode de novo`, 2);
  await confirmProduction(o.server, o.senha, `criar o usuário ${d.login}`, o.prompt);
  await p.criarUsuario({ login: d.login, code, email: d.email, firstName: d.firstName, lastName: d.lastName, fullName: d.fullName ?? `${d.firstName} ${d.lastName}`, password: senhaNova });
  if (!(await p.usuario(d.login))) throw new ErroFluigctl(`o servidor aceitou, mas o usuário "${d.login}" não aparece em ${serverUrl(o.server)}`, 7);
  return { criado: true, jaExistia: false, code };
}

export type Mudancas = Partial<Pick<DadosDoUsuario, 'email' | 'firstName' | 'lastName' | 'fullName'>>;

export async function alterarUsuario(o: OpcoesAdmin, login: string, mudancas: Mudancas, senhaNova: string | undefined, dryRun = false): Promise<{ campos: string[]; alterado: boolean }> {
  const u = await exigirUsuario(o, login);
  const novo: DadosDoUsuario = { email: u.email, firstName: u.firstName, lastName: u.lastName, fullName: u.fullName, ...mudancas };
  const campos: string[] = (['email', 'firstName', 'lastName', 'fullName'] as const).filter((c) => novo[c] !== u[c]);
  if (senhaNova !== undefined) campos.push('password');
  if (campos.length === 0 || dryRun) return { campos, alterado: false };
  await confirmProduction(o.server, o.senha, `alterar o usuário ${u.login} (${campos.join(', ')})`, o.prompt);
  // O PUT recebe o usuário inteiro: os campos não informados vão com o valor de agora, e a senha só quando pedida.
  await porta(o).alterarUsuario(u.login, senhaNova === undefined ? novo : { ...novo, password: senhaNova });
  const depois = await exigirUsuario(o, u.login);
  const errados = (['email', 'firstName', 'lastName', 'fullName'] as const).filter((c) => depois[c] !== novo[c]);
  if (errados.length) throw new ErroFluigctl(`o servidor aceitou, mas ${errados.join(', ')} de "${u.login}" não mudou`, 7);
  return { campos, alterado: true };
}

export async function mudarEstado(o: OpcoesAdmin, login: string, ativar: boolean, dryRun = false): Promise<{ login: string; mudou: boolean; jaEstava: boolean }> {
  const u = await exigirUsuario(o, login);
  const alvo = ativar ? 'ACTIVE' : 'BLOCKED';
  if (u.state === alvo) return { login: u.login, mudou: false, jaEstava: true };
  // Desativar o usuário que o fluigctl usa trancaria o próprio fluigctl (e quem mais entra com ele) fora do servidor.
  if (!ativar && u.login.toLowerCase() === o.server.username.toLowerCase()) {
    throw new ErroFluigctl(`"${u.login}" é o usuário cadastrado para este servidor; desativá-lo tranca o fluigctl fora. Faça pela tela do Fluig, com outro administrador`, 2);
  }
  if (dryRun) return { login: u.login, mudou: false, jaEstava: false };
  await confirmProduction(o.server, o.senha, `${ativar ? 'ativar' : 'desativar'} o usuário ${u.login}`, o.prompt);
  await porta(o).mudarEstado(u.login, ativar ? 'activate' : 'deactivate');
  const depois = await exigirUsuario(o, u.login);
  if (depois.state !== alvo) throw new ErroFluigctl(`o servidor aceitou, mas "${u.login}" continua ${depois.state}`, 7);
  return { login: u.login, mudou: true, jaEstava: false };
}

export interface ResultadoVinculo {
  login: string;
  codigo: string;
  mudou: boolean;
  /** Já estava como pedido: nada foi feito. */
  nadaAFazer: boolean;
}

/** Põe ou tira o usuário de um grupo (o mesmo vínculo do `group add-member`, pela API Admin). */
export async function vinculoDeGrupo(o: OpcoesAdmin, login: string, grupo: string, por: boolean, dryRun = false): Promise<ResultadoVinculo> {
  const u = await exigirUsuario(o, login);
  // A API aceita vincular a um grupo que não existe sem reclamar; por isso a conferência antes.
  const g = await exigirGrupoAdmin(o, grupo);
  if (contem(u.groups, g.code) === por) return { login: u.login, codigo: g.code, mudou: false, nadaAFazer: true };
  if (dryRun) return { login: u.login, codigo: g.code, mudou: false, nadaAFazer: false };
  await confirmProduction(o.server, o.senha, `${por ? 'pôr' : 'tirar'} ${u.login} ${por ? 'no' : 'do'} grupo ${g.code}`, o.prompt);
  if (por) await porta(o).vincularGrupo(u.login, g.code);
  else await porta(o).desvincularGrupo(u.login, g.code);
  if (contem((await exigirUsuario(o, u.login)).groups, g.code) !== por) {
    throw new ErroFluigctl(`o servidor aceitou, mas ${u.login} ${por ? 'não aparece' : 'continua'} no grupo "${g.code}"`, 7);
  }
  return { login: u.login, codigo: g.code, mudou: true, nadaAFazer: false };
}

/** Dá ou tira um papel (o mesmo vínculo do `role add-user`/`remove-user`). */
export async function vinculoDePapel(o: OpcoesAdmin, login: string, papel: string, dar: boolean, dryRun = false): Promise<ResultadoVinculo> {
  const u = await exigirUsuario(o, login);
  const p = await exigirPapel(o, papel);
  if (contem(u.roles, p.code) === dar) return { login: u.login, codigo: p.code, mudou: false, nadaAFazer: true };
  if (dryRun) return { login: u.login, codigo: p.code, mudou: false, nadaAFazer: false };
  await confirmProduction(o.server, o.senha, `${dar ? 'dar' : 'tirar'} o papel ${p.code} ${dar ? 'a' : 'de'} ${u.login}`, o.prompt);
  if (dar) await porta(o).vincularPapel(u.login, p.code);
  else await porta(o).desvincularPapel(u.login, p.code);
  if (contem((await exigirUsuario(o, u.login)).roles, p.code) !== dar) {
    throw new ErroFluigctl(`o servidor aceitou, mas ${u.login} ${dar ? 'não tem' : 'continua com'} o papel "${p.code}"`, 7);
  }
  return { login: u.login, codigo: p.code, mudou: true, nadaAFazer: false };
}

/** A mensagem de um vínculo, igual para `user add-role` e `role add-user`. */
export function mensagemDeVinculo(r: ResultadoVinculo, tipo: 'grupo' | 'papel', por: boolean, dryRun: boolean, alvo: string): string {
  const oque = tipo === 'grupo' ? `no grupo ${r.codigo}` : `o papel ${r.codigo}`;
  if (r.nadaAFazer) return tipo === 'grupo'
    ? `${r.login} ${por ? 'já está' : 'não está'} no grupo ${r.codigo}; nada foi feito`
    : `${r.login} ${por ? 'já tem' : 'não tem'} o papel ${r.codigo}; nada foi feito`;
  if (dryRun) return tipo === 'grupo'
    ? `[dry-run] ${r.login} ${por ? 'entraria' : 'sairia'} ${por ? oque : `do grupo ${r.codigo}`} em ${alvo}. Nada foi enviado.`
    : `[dry-run] ${r.login} ${por ? 'ganharia' : 'perderia'} ${oque} em ${alvo}. Nada foi enviado.`;
  return tipo === 'grupo'
    ? `${r.login} ${por ? 'entrou no' : 'saiu do'} grupo ${r.codigo} (conferido no servidor)`
    : `${r.login} ${por ? 'ganhou' : 'perdeu'} ${oque} (conferido no servidor)`;
}

export async function comandoUser(argv: string[]): Promise<void> {
  const sub = argv[0];
  const uso = `uso:\n${USO_USER}`;
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      search: { type: 'string' },
      role: { type: 'string' },
      inactive: { type: 'boolean', default: false },
      limit: { type: 'string' },
      email: { type: 'string' },
      'first-name': { type: 'string' },
      'last-name': { type: 'string' },
      'full-name': { type: 'string' },
      code: { type: 'string' },
      'set-password': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (!values.server || !sub) throw new ErroFluigctl(uso, 2);
  const servidor = resolveServer(loadConfig(), values.server);
  const o: OpcoesAdmin = { server: servidor, senha: resolvePassword(servidor), prompt: promptPassword };
  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const dry = values['dry-run'];
  const s = (t: string) => semControle(t);

  if (sub === 'ls') {
    const limite = values.limit === undefined ? 0 : Number(values.limit);
    if (!Number.isInteger(limite) || limite < 0) throw new ErroFluigctl('--limit é um número inteiro (0 = todos)', 2);
    const lista = await listarUsuarios(o, { ...(values.search ? { busca: values.search } : {}), ...(values.role ? { papel: values.role } : {}), inativos: values.inactive, limite });
    if (saidaJson()) { emitirJson(lista); return; }
    if (lista.length === 0) console.log(`nenhum usuário em ${alvo} com esses filtros`);
    for (const u of lista) console.log(s(linhaDeUsuario(u)));
    return;
  }

  const login = positionals[0];
  if (!login) throw new ErroFluigctl(uso, 2);

  if (sub === 'show') {
    const u = await verUsuario(o, login);
    if (saidaJson()) { emitirJson(u); return; }
    console.log(s(linhaDeUsuario(u)));
    console.log(s(`  e-mail: ${u.email}`));
    console.log(s(`  papéis: ${u.roles.join(', ') || '(nenhum)'}`));
    console.log(s(`  grupos: ${u.groups.join(', ') || '(nenhum)'}`));
    return;
  }
  if (sub === 'groups') {
    const grupos = await gruposDoUsuario(o, login);
    if (saidaJson()) { emitirJson(grupos); return; }
    if (grupos.length === 0) console.log(`${login} não está em nenhum grupo`);
    for (const g of grupos) console.log(s(`${g.code}  ${g.description}${g.type && g.type !== 'user' ? `  [${g.type}]` : ''}`));
    return;
  }
  if (sub === 'roles') {
    const papeis = await papeisDoUsuario(o, login);
    if (saidaJson()) { emitirJson(papeis); return; }
    if (papeis.length === 0) console.log(`${login} não tem papel`);
    for (const p of papeis) console.log(s(`${p.code}${p.description && p.description !== p.code ? `  ${p.description}` : ''}`));
    return;
  }
  if (sub === 'create') {
    if (!values.email || !values['first-name'] || !values['last-name']) throw new ErroFluigctl(`user create pede --email, --first-name e --last-name\n${uso}`, 2);
    const r = await criarUsuario(o, {
      login, email: values.email, firstName: values['first-name'], lastName: values['last-name'],
      ...(values.code ? { code: values.code } : {}), ...(values['full-name'] ? { fullName: values['full-name'] } : {}),
    }, process.env[VARIAVEL_SENHA_NOVA] || undefined, dry);
    if (r.jaExistia) console.log(`o usuário ${login} já existe em ${alvo}; nada foi feito (para mudar os dados: fluigctl user update)`);
    else if (dry) console.log(`[dry-run] o usuário ${login} (código ${r.code}) seria criado em ${alvo}${process.env[VARIAVEL_SENHA_NOVA] ? '' : `; falta definir ${VARIAVEL_SENHA_NOVA}`}. Nada foi enviado.`);
    else console.log(`usuário ${login} (código ${r.code}) criado em ${alvo} (conferido no servidor)`);
    return;
  }
  if (sub === 'update') {
    const mudancas: Mudancas = {
      ...(values.email !== undefined ? { email: values.email } : {}),
      ...(values['first-name'] !== undefined ? { firstName: values['first-name'] } : {}),
      ...(values['last-name'] !== undefined ? { lastName: values['last-name'] } : {}),
      ...(values['full-name'] !== undefined ? { fullName: values['full-name'] } : {}),
    };
    let senhaNova: string | undefined;
    if (values['set-password']) {
      senhaNova = process.env[VARIAVEL_SENHA_NOVA] || undefined;
      if (!senhaNova && !dry) throw new ErroFluigctl(`--set-password lê a senha nova de ${VARIAVEL_SENHA_NOVA} (nunca de argumento); defina a variável e rode de novo`, 2);
      senhaNova ??= '';
    }
    if (Object.keys(mudancas).length === 0 && senhaNova === undefined) throw new ErroFluigctl(`nada a mudar: passe --email, --first-name, --last-name, --full-name ou --set-password\n${uso}`, 2);
    const r = await alterarUsuario(o, login, mudancas, senhaNova, dry);
    if (r.campos.length === 0) console.log(`${login} já está assim em ${alvo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] mudaria ${r.campos.join(', ')} de ${login} em ${alvo}. Nada foi enviado.`);
    else console.log(`${login}: ${r.campos.join(', ')} alterado(s) em ${alvo} (conferido no servidor${r.campos.includes('password') ? '; a senha não dá para reler' : ''})`);
    return;
  }
  if (sub === 'activate' || sub === 'deactivate') {
    const ativar = sub === 'activate';
    const r = await mudarEstado(o, login, ativar, dry);
    if (r.jaEstava) console.log(`${r.login} já está ${ativar ? 'ativo' : 'desativado'} em ${alvo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] ${r.login} seria ${ativar ? 'ativado' : 'desativado'} em ${alvo}. Nada foi enviado.`);
    else console.log(`${r.login} ${ativar ? 'ativado' : 'desativado'} em ${alvo} (conferido no servidor)`);
    return;
  }
  if (sub === 'add-group' || sub === 'remove-group' || sub === 'add-role' || sub === 'remove-role') {
    const codigo = positionals[1];
    if (!codigo) throw new ErroFluigctl(uso, 2);
    const por = sub.startsWith('add-');
    const tipo = sub.endsWith('group') ? 'grupo' : 'papel';
    const r = tipo === 'grupo' ? await vinculoDeGrupo(o, login, codigo, por, dry) : await vinculoDePapel(o, login, codigo, por, dry);
    console.log(mensagemDeVinculo(r, tipo, por, dry, alvo));
    return;
  }
  throw new ErroFluigctl(uso, 2);
}
