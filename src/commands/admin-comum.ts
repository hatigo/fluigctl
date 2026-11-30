import { serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { portaAdmin, type GrupoAdmin, type Papel, type PortaAdmin, type UsuarioDetalhado } from '../fluig/admin-rest.js';
import type { PromptSenha } from '../guard.js';

/** O que `user`, `role`, `replacement` e o `group users` têm em comum: o servidor, a senha, o porteiro e a porta. */
export interface OpcoesAdmin {
  server: Server;
  senha: string;
  prompt: PromptSenha;
  /** Para testes. */
  porta?: PortaAdmin;
}

const portas = new WeakMap<OpcoesAdmin, PortaAdmin>();
/** Uma porta (uma sessão) por chamada de comando. */
export function porta(o: OpcoesAdmin): PortaAdmin {
  if (o.porta) return o.porta;
  let p = portas.get(o);
  if (!p) portas.set(o, (p = portaAdmin(o.server, o.senha)));
  return p;
}

/** Compara códigos sem diferenciar maiúsculas, como o Fluig faz ao procurar. */
export const mesmoCodigo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
export const contem = (lista: readonly string[], codigo: string): boolean => lista.some((c) => mesmoCodigo(c, codigo));

/** Até 5 códigos parecidos (mesmo prefixo antes de - ou _, ou um contém o outro), para quem errou ou procura o equivalente. */
export function parecidos(codigo: string, todos: readonly string[]): string[] {
  const c = codigo.toLowerCase();
  const prefixo = c.split(/[-_.]/)[0] ?? c;
  return todos
    .filter((t) => {
      const x = t.toLowerCase();
      return x !== c && (x.includes(c) || c.includes(x) || (prefixo.length >= 3 && x.startsWith(prefixo)));
    })
    .map((t) => ({ t, comum: [...t.toLowerCase()].findIndex((ch, i) => ch !== c[i]) }))
    .map(({ t, comum }) => ({ t, comum: comum === -1 ? t.length : comum }))
    .sort((a, b) => b.comum - a.comum || a.t.localeCompare(b.t))
    .slice(0, 5)
    .map(({ t }) => t);
}

export async function exigirUsuario(o: OpcoesAdmin, login: string): Promise<UsuarioDetalhado> {
  const u = await porta(o).usuario(login);
  if (!u) throw new ErroFluigctl(`o usuário "${login}" não existe em ${serverUrl(o.server)} (procure com: fluigctl user ls --search <nome> --server <nome>)`, 6);
  return u;
}

export async function exigirPapel(o: OpcoesAdmin, codigo: string): Promise<Papel> {
  const p = await porta(o).papel(codigo);
  if (p) return p;
  const perto = parecidos(codigo, (await porta(o).papeis()).map((x) => x.code));
  throw new ErroFluigctl(`o papel "${codigo}" não existe em ${serverUrl(o.server)}${perto.length ? `; parecidos: ${perto.join(', ')}` : ''}`, 6);
}

export async function exigirGrupoAdmin(o: OpcoesAdmin, codigo: string): Promise<GrupoAdmin> {
  const g = await porta(o).grupo(codigo);
  if (!g) throw new ErroFluigctl(`o grupo "${codigo}" não existe em ${serverUrl(o.server)}`, 6);
  return g;
}

/** Linha de um usuário nas listas de texto. */
export const linhaDeUsuario = (u: { login: string; code: string; fullName: string; state: string }): string =>
  `${u.login}  ${u.fullName}${u.code && u.code !== u.login ? `  (código ${u.code})` : ''}${u.state && u.state !== 'ACTIVE' ? `  [${u.state === 'BLOCKED' ? 'desativado' : u.state}]` : ''}`;
