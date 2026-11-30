import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import type { Papel, Usuario } from '../fluig/admin-rest.js';
import { confirmProduction } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { semControle } from '../saida-segura.js';
import { exigirPapel, linhaDeUsuario, porta, type OpcoesAdmin } from './admin-comum.js';
import { mensagemDeVinculo, vinculoDePapel } from './user.js';

/**
 * Papéis sem o painel de administração. O papel é o que um mecanismo de
 * atribuição ou um `Pool:Role:x` usa: quando falta num servidor (o homolog sem
 * o papel que a produção tem), a tarefa fica sem ninguém. `role show` diz se
 * existe, com código de saída 6 quando não.
 */

export const USO_ROLE = `  fluigctl role ls --server <nome> [--search <texto>] [--json]
  fluigctl role show <papel> --server <nome> [--json]
  fluigctl role users <papel> --server <nome> [--json]
  fluigctl role create <papel> --server <nome> [--description D] [--dry-run]
  fluigctl role update <papel> --server <nome> --description D [--dry-run]
  fluigctl role delete <papel> --server <nome> [--dry-run]
  fluigctl role add-user|remove-user <papel> <login> --server <nome> [--dry-run]
      papéis sem o painel do Fluig: listar, ver quem tem (papel que não existe: saída 6, com os parecidos), criar,
      mudar a descrição, excluir e dar ou tirar de alguém (o mesmo vínculo do user add-role/remove-role)`;

const CODIGO = /^[\w.-]{1,100}$/;

export async function listarPapeis(o: OpcoesAdmin, busca?: string): Promise<Papel[]> {
  const todos = await porta(o).papeis();
  if (!busca) return todos;
  // O servidor ignora o filtro de descrição; a busca é aqui, em código e descrição.
  const b = busca.toLowerCase();
  return todos.filter((p) => p.code.toLowerCase().includes(b) || p.description.toLowerCase().includes(b));
}

export async function verPapel(o: OpcoesAdmin, codigo: string): Promise<{ papel: Papel; usuarios: Usuario[] }> {
  const papel = await exigirPapel(o, codigo);
  // De papel que não existe a lista volta vazia e sem erro; por isso exigirPapel antes.
  return { papel, usuarios: await porta(o).usuariosDoPapel(papel.code) };
}

export async function criarPapel(o: OpcoesAdmin, codigo: string, descricao: string, dryRun = false): Promise<{ criado: boolean; jaExistia: boolean }> {
  if (!CODIGO.test(codigo)) throw new ErroFluigctl(`código de papel inválido: "${codigo}" (letras, números, _ . -)`, 2);
  const p = porta(o);
  if (await p.papel(codigo)) return { criado: false, jaExistia: true };
  if (dryRun) return { criado: false, jaExistia: false };
  await confirmProduction(o.server, o.senha, `criar o papel ${codigo}`, o.prompt);
  await p.criarPapel(codigo, descricao || codigo);
  if (!(await p.papel(codigo))) throw new ErroFluigctl(`o servidor aceitou, mas o papel "${codigo}" não aparece em ${serverUrl(o.server)}`, 7);
  return { criado: true, jaExistia: false };
}

export async function alterarPapel(o: OpcoesAdmin, codigo: string, descricao: string, dryRun = false): Promise<{ codigo: string; alterado: boolean; igual: boolean }> {
  const atual = await exigirPapel(o, codigo);
  if (atual.description === descricao) return { codigo: atual.code, alterado: false, igual: true };
  if (dryRun) return { codigo: atual.code, alterado: false, igual: false };
  await confirmProduction(o.server, o.senha, `mudar a descrição do papel ${atual.code}`, o.prompt);
  await porta(o).alterarPapel(atual.code, descricao);
  if ((await exigirPapel(o, atual.code)).description !== descricao) throw new ErroFluigctl(`o servidor aceitou, mas a descrição do papel "${atual.code}" não mudou`, 7);
  return { codigo: atual.code, alterado: true, igual: false };
}

export async function excluirPapel(o: OpcoesAdmin, codigo: string, dryRun = false): Promise<{ codigo: string; excluido: boolean; naoExistia: boolean; usuarios: number }> {
  const p = porta(o);
  const atual = await p.papel(codigo);
  if (!atual) return { codigo, excluido: false, naoExistia: true, usuarios: 0 };
  const usuarios = (await p.usuariosDoPapel(atual.code)).length;
  if (dryRun) return { codigo: atual.code, excluido: false, naoExistia: false, usuarios };
  await confirmProduction(o.server, o.senha, `EXCLUIR o papel ${atual.code} (${usuarios} usuário(s) o perdem)`, o.prompt);
  await p.excluirPapel(atual.code);
  if (await p.papel(atual.code)) throw new ErroFluigctl(`o servidor aceitou, mas o papel "${atual.code}" continua em ${serverUrl(o.server)}`, 7);
  return { codigo: atual.code, excluido: true, naoExistia: false, usuarios };
}

export async function comandoRole(argv: string[]): Promise<void> {
  const sub = argv[0];
  const uso = `uso:\n${USO_ROLE}`;
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      search: { type: 'string' },
      description: { type: 'string' },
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
    const papeis = (await listarPapeis(o, values.search)).sort((a, b) => a.code.localeCompare(b.code));
    if (saidaJson()) { emitirJson(papeis); return; }
    if (papeis.length === 0) console.log(`nenhum papel em ${alvo}${values.search ? ` com "${values.search}"` : ''}`);
    for (const p of papeis) console.log(s(`${p.code}${p.description && p.description !== p.code ? `  ${p.description}` : ''}`));
    return;
  }
  const codigo = positionals[0];
  if (!codigo) throw new ErroFluigctl(uso, 2);

  if (sub === 'show' || sub === 'users') {
    const r = await verPapel(o, codigo);
    if (saidaJson()) { emitirJson(sub === 'show' ? r : r.usuarios); return; }
    if (sub === 'show') console.log(s(`${r.papel.code}  ${r.papel.description}`));
    if (r.usuarios.length === 0) console.log('  (ninguém tem este papel)');
    for (const u of r.usuarios) console.log(s(`${sub === 'show' ? '  ' : ''}${linhaDeUsuario(u)}`));
    return;
  }
  if (sub === 'create') {
    const r = await criarPapel(o, codigo, values.description ?? codigo, dry);
    if (r.jaExistia) console.log(`o papel ${codigo} já existe em ${alvo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] o papel ${codigo} seria criado em ${alvo}. Nada foi enviado.`);
    else console.log(`papel ${codigo} criado em ${alvo} (conferido no servidor)`);
    return;
  }
  if (sub === 'update') {
    if (values.description === undefined) throw new ErroFluigctl(`role update pede --description\n${uso}`, 2);
    const r = await alterarPapel(o, codigo, values.description, dry);
    if (r.igual) console.log(`o papel ${r.codigo} já tem essa descrição; nada foi feito`);
    else if (dry) console.log(`[dry-run] a descrição do papel ${r.codigo} mudaria em ${alvo}. Nada foi enviado.`);
    else console.log(`descrição do papel ${r.codigo} alterada em ${alvo} (conferido no servidor)`);
    return;
  }
  if (sub === 'delete') {
    const r = await excluirPapel(o, codigo, dry);
    if (r.naoExistia) console.log(`o papel ${codigo} não existe em ${alvo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] o papel ${r.codigo} seria excluído em ${alvo}; ${r.usuarios} usuário(s) o perdem. Nada foi enviado.`);
    else console.log(`papel ${r.codigo} excluído em ${alvo} (conferido no servidor)`);
    return;
  }
  if (sub === 'add-user' || sub === 'remove-user') {
    const login = positionals[1];
    if (!login) throw new ErroFluigctl(uso, 2);
    const dar = sub === 'add-user';
    console.log(mensagemDeVinculo(await vinculoDePapel(o, login, codigo, dar, dry), 'papel', dar, dry, alvo));
    return;
  }
  throw new ErroFluigctl(uso, 2);
}
