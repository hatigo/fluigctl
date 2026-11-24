import { serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { login } from './session.js';
import { fluigSoapClient, invoke } from './soap.js';

/**
 * Usuários, papéis e substitutos: a API Admin do Fluig (`/admin/api/v1`, a
 * mesma da tela de administração e da fluigcli), a lista de substituições do
 * REST v2 de process-management e o SOAP `ECMColleagueReplacementService` para
 * escrever substituições (o REST v2 só lê).
 *
 * O que foi medido no homolog do Sebrae AM (Fluig 1.8):
 * - `GET /roles/{code}`, `/users/{login}` e `/groups/{code}` respondem 404
 *   `FDNEntityNotFoundException` (mensagem vazia) quando não existe; é esse o
 *   sinal de "não existe", e não um texto de erro;
 * - o código casa sem diferenciar maiúsculas: `/roles/ADMIN` devolve `admin`.
 *   Por isso quem consulta usa o `code` que voltou, e não o que pediu;
 * - `/roles/{code}/users` e `/groups/{code}/users` de código que não existe
 *   devolvem 200 e lista vazia: conferir a existência antes de listar;
 * - a paginação da API Admin (`page`, `pageSize`, `hasNext`) é confiável;
 * - a de `/user-replacements` NÃO é: com 42 substituições, `pageSize=10` volta
 *   0, `pageSize=100` volta 32 e as duas com `hasNext=false`. Sem `page` nem
 *   `pageSize` volta tudo, então a lista é pedida sem paginar.
 * - `getReplacementsOfUser` do SOAP, para quem não tem substituto, responde
 *   com falha ("RPC/Literal parts cannot be null") em vez de lista vazia; quem
 *   decide se há substituição é o REST, e o SOAP só é chamado quando há.
 */

export interface Usuario {
  login: string;
  code: string;
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  /** `ACTIVE` ou `BLOCKED` (desativado). */
  state: string;
}

export interface UsuarioDetalhado extends Usuario {
  roles: string[];
  groups: string[];
}

export interface Papel {
  code: string;
  description: string;
}

export interface GrupoAdmin {
  code: string;
  description: string;
  /** `user` (administrado), `community` (das comunidades) ou `cloud`. */
  type: string;
}

export interface NovoUsuario {
  login: string;
  code: string;
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  password: string;
}

export interface DadosDoUsuario {
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  password?: string;
}

export interface Pessoa {
  login: string;
  code: string;
  nome: string;
}

/** Uma substituição como o REST v2 lista: quem, por quem, de quando a quando. */
export interface Substituicao {
  titular: Pessoa;
  substituto: Pessoa;
  /** AAAA-MM-DD, no fuso do servidor. */
  inicio: string;
  fim: string;
  /** Processos a que a substituição se limita (vazio: todos). */
  processos: string[];
}

/** Uma substituição como o SOAP lê e escreve: pelos userCode, com o escopo. */
export interface SubstituicaoSoap {
  colleagueId: string;
  replacementId: string;
  inicio: string;
  fim: string;
  workflow: boolean;
  ged: boolean;
}

export interface FiltroUsuarios {
  busca?: string;
  papel?: string;
  inativos?: boolean;
  limite?: number;
}

/** O que toca o servidor; os testes trocam por um em memória. */
export interface PortaAdmin {
  usuarios(filtro: FiltroUsuarios): Promise<Usuario[]>;
  usuario(login: string): Promise<UsuarioDetalhado | undefined>;
  gruposDoUsuario(login: string): Promise<GrupoAdmin[]>;
  papeisDoUsuario(login: string): Promise<Papel[]>;
  criarUsuario(dados: NovoUsuario): Promise<void>;
  alterarUsuario(login: string, dados: DadosDoUsuario): Promise<void>;
  mudarEstado(login: string, acao: 'activate' | 'deactivate'): Promise<void>;
  vincularGrupo(login: string, grupo: string): Promise<void>;
  desvincularGrupo(login: string, grupo: string): Promise<void>;
  vincularPapel(login: string, papel: string): Promise<void>;
  desvincularPapel(login: string, papel: string): Promise<void>;

  papeis(): Promise<Papel[]>;
  papel(code: string): Promise<Papel | undefined>;
  usuariosDoPapel(code: string): Promise<Usuario[]>;
  criarPapel(code: string, descricao: string): Promise<void>;
  alterarPapel(code: string, descricao: string): Promise<void>;
  excluirPapel(code: string): Promise<void>;

  grupo(code: string): Promise<GrupoAdmin | undefined>;
  usuariosDoGrupo(code: string): Promise<Usuario[]>;

  substituicoes(filtro: { titular?: string; substituto?: string }): Promise<Substituicao[]>;
  detalheDaSubstituicao(colleagueId: string, replacementId: string): Promise<SubstituicaoSoap>;
  criarSubstituicao(s: SubstituicaoSoap): Promise<string>;
  alterarSubstituicao(s: SubstituicaoSoap): Promise<string>;
  removerSubstituicao(colleagueId: string, replacementId: string): Promise<string>;
}

interface UsuarioDto {
  login?: string;
  code?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  fullName?: string;
  state?: string;
  roles?: string[] | null;
  groups?: string[] | null;
}

interface PessoaDto {
  login?: string;
  code?: string;
  name?: string;
}

interface SubstituicaoDto {
  startAt?: string;
  endAt?: string;
  processIdList?: string[] | null;
  user?: PessoaDto;
  replacedByUser?: PessoaDto;
}

interface SubstituicaoSoapDto {
  colleagueId?: string;
  replacementId?: string;
  validationStartDate?: string;
  validationFinalDate?: string;
  viewWorkflowTasks?: string | boolean;
  viewGEDTasks?: string | boolean;
}

const texto = (v: unknown): string => (typeof v === 'string' ? v : '');
/** "2024-05-21T00:00:00.000-0400" → "2024-05-21": a data no fuso do servidor, sem converter. */
const data = (v: unknown): string => texto(v).slice(0, 10);
const verdade = (v: unknown): boolean => v === true || v === 'true';

function usuarioDe(u: UsuarioDto): Usuario {
  return {
    login: texto(u.login),
    code: texto(u.code),
    email: texto(u.email),
    firstName: texto(u.firstName),
    lastName: texto(u.lastName),
    fullName: texto(u.fullName),
    state: texto(u.state),
  };
}

const pessoaDe = (p: PessoaDto | undefined): Pessoa => ({ login: texto(p?.login), code: texto(p?.code), nome: texto(p?.name) });

export function substituicaoDe(s: SubstituicaoDto): Substituicao {
  return {
    titular: pessoaDe(s.user),
    substituto: pessoaDe(s.replacedByUser),
    inicio: data(s.startAt),
    fim: data(s.endAt),
    processos: (s.processIdList ?? []).filter((p): p is string => typeof p === 'string'),
  };
}

/** Erro da API Admin / REST v2: `{"code","message","detailedMessage"}`; a mensagem às vezes vem vazia. */
function erroDaApi(status: number, corpo: string, contexto: string): ErroFluigctl {
  let m = corpo.trim().slice(0, 300);
  try {
    const e = JSON.parse(corpo) as { code?: string; message?: string; detailedMessage?: string };
    m = [e.message, e.detailedMessage].filter((x) => typeof x === 'string' && x !== '').join(' — ') || e.code || m;
  } catch {
    m = m.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const dica = status === 401 || status === 403 ? ' — o usuário cadastrado para este servidor precisa ser administrador do Fluig' : '';
  return new ErroFluigctl(`o servidor recusou ${contexto}: ${m || 'sem mensagem'} (HTTP ${status})${dica}`, 7);
}

const seg = encodeURIComponent;

export function portaAdmin(server: Server, senha: string): PortaAdmin {
  const url = serverUrl(server);
  let cookie: Promise<string> | undefined;
  const sessao = () => (cookie ??= login(url, server.username, senha));
  let soap: ReturnType<typeof fluigSoapClient> | undefined;
  const cliente = () => (soap ??= fluigSoapClient(url, 'ECMColleagueReplacementService'));
  const credencial = { username: server.username, password: senha, companyId: server.companyId };

  /** Pede e devolve o JSON; `undefined` só quando `ausente` e o servidor responde 404. */
  async function pedir(metodo: string, caminho: string, contexto: string, corpo?: unknown, ausente = false): Promise<unknown> {
    const r = await fetch(`${url}${caminho}`, {
      method: metodo,
      headers: { cookie: await sessao(), accept: 'application/json', ...(corpo === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
      redirect: 'manual',
    });
    const t = await r.text();
    if (ausente && r.status === 404) return undefined;
    if (r.status < 200 || r.status >= 300) throw erroDaApi(r.status, t, contexto);
    if (t.trim() === '') return null;
    try {
      return JSON.parse(t) as unknown;
    } catch {
      throw new ErroFluigctl(`resposta inesperada ao ${contexto} (HTTP ${r.status}): não é JSON — a sessão pode ter caído`, 7);
    }
  }

  /** Todas as páginas de uma lista da API Admin, até `limite` itens (0 ou ausente: todos). */
  async function paginas<T>(caminho: string, contexto: string, limite = 0): Promise<T[]> {
    const out: T[] = [];
    const sep = caminho.includes('?') ? '&' : '?';
    for (let page = 1; page <= 1000; page++) {
      const j = (await pedir('GET', `${caminho}${sep}page=${page}&pageSize=100`, contexto)) as { items?: T[]; hasNext?: boolean } | null;
      out.push(...(j?.items ?? []));
      if (limite > 0 && out.length >= limite) return out.slice(0, limite);
      if (!j?.hasNext) break;
    }
    return out;
  }

  const admin = '/admin/api/v1';

  return {
    async usuarios(f) {
      const q = new URLSearchParams();
      if (f.busca) q.set('pattern', f.busca);
      if (f.papel) q.set('role', f.papel);
      if (f.inativos) q.set('showInactive', 'true');
      const qs = q.toString();
      return (await paginas<UsuarioDto>(`${admin}/users${qs ? `?${qs}` : ''}`, 'listar os usuários', f.limite)).map(usuarioDe);
    },
    async usuario(l) {
      const u = (await pedir('GET', `${admin}/users/${seg(l)}?expand=roles&expand=groups`, `ler o usuário "${l}"`, undefined, true)) as UsuarioDto | undefined;
      if (!u) return undefined;
      return { ...usuarioDe(u), roles: (u.roles ?? []).filter((r) => typeof r === 'string'), groups: (u.groups ?? []).filter((g) => typeof g === 'string') };
    },
    async gruposDoUsuario(l) {
      return (await paginas<GrupoAdmin>(`${admin}/users/${seg(l)}/groups`, `listar os grupos de "${l}"`)).map((g) => ({ code: texto(g.code), description: texto(g.description), type: texto(g.type) }));
    },
    async papeisDoUsuario(l) {
      return (await paginas<Papel>(`${admin}/users/${seg(l)}/roles`, `listar os papéis de "${l}"`)).map((p) => ({ code: texto(p.code), description: texto(p.description) }));
    },
    async criarUsuario(d) {
      await pedir('POST', `${admin}/users`, `criar o usuário "${d.login}"`, d);
    },
    async alterarUsuario(l, d) {
      await pedir('PUT', `${admin}/users/${seg(l)}`, `alterar o usuário "${l}"`, d);
    },
    async mudarEstado(l, acao) {
      await pedir('POST', `${admin}/users/${seg(l)}/${acao}`, `${acao === 'activate' ? 'ativar' : 'desativar'} o usuário "${l}"`);
    },
    async vincularGrupo(l, g) {
      await pedir('POST', `${admin}/users/${seg(l)}/groups`, `pôr "${l}" no grupo "${g}"`, { code: g });
    },
    async desvincularGrupo(l, g) {
      await pedir('DELETE', `${admin}/users/${seg(l)}/groups/${seg(g)}`, `tirar "${l}" do grupo "${g}"`);
    },
    async vincularPapel(l, p) {
      await pedir('POST', `${admin}/users/${seg(l)}/roles`, `dar o papel "${p}" a "${l}"`, { code: p });
    },
    async desvincularPapel(l, p) {
      await pedir('DELETE', `${admin}/users/${seg(l)}/roles/${seg(p)}`, `tirar o papel "${p}" de "${l}"`);
    },

    async papeis() {
      return (await paginas<Papel>(`${admin}/roles`, 'listar os papéis')).map((p) => ({ code: texto(p.code), description: texto(p.description) }));
    },
    async papel(c) {
      const p = (await pedir('GET', `${admin}/roles/${seg(c)}`, `ler o papel "${c}"`, undefined, true)) as Papel | undefined;
      return p ? { code: texto(p.code), description: texto(p.description) } : undefined;
    },
    async usuariosDoPapel(c) {
      return (await paginas<UsuarioDto>(`${admin}/roles/${seg(c)}/users`, `listar os usuários do papel "${c}"`)).map(usuarioDe);
    },
    async criarPapel(c, d) {
      await pedir('POST', `${admin}/roles`, `criar o papel "${c}"`, { code: c, description: d });
    },
    async alterarPapel(c, d) {
      await pedir('PUT', `${admin}/roles/${seg(c)}`, `alterar o papel "${c}"`, { description: d });
    },
    async excluirPapel(c) {
      await pedir('DELETE', `${admin}/roles/${seg(c)}`, `excluir o papel "${c}"`);
    },

    async grupo(c) {
      const g = (await pedir('GET', `${admin}/groups/${seg(c)}`, `ler o grupo "${c}"`, undefined, true)) as GrupoAdmin | undefined;
      return g ? { code: texto(g.code), description: texto(g.description), type: texto(g.type) } : undefined;
    },
    async usuariosDoGrupo(c) {
      return (await paginas<UsuarioDto>(`${admin}/groups/${seg(c)}/users`, `listar os membros do grupo "${c}"`)).map(usuarioDe);
    },

    async substituicoes(f) {
      // Sem page/pageSize de propósito: a paginação deste recurso perde itens (veja o topo do arquivo).
      const q = new URLSearchParams([['expand', 'user'], ['expand', 'replacedByUser']]);
      if (f.titular) q.set('userCode', f.titular);
      if (f.substituto) q.set('replacedByUserCode', f.substituto);
      const j = (await pedir('GET', `/process-management/api/v2/user-replacements?${q}`, 'listar as substituições')) as { items?: SubstituicaoDto[] } | null;
      return (j?.items ?? []).map(substituicaoDe);
    },
    async detalheDaSubstituicao(colleagueId, replacementId) {
      const r = await invoke<{ result?: SubstituicaoSoapDto }>(await cliente(), 'getColleagueReplacement', { ...credencial, colleagueId, replacementId });
      const s = r?.result ?? {};
      return {
        colleagueId: texto(s.colleagueId) || colleagueId,
        replacementId: texto(s.replacementId) || replacementId,
        inicio: data(s.validationStartDate),
        fim: data(s.validationFinalDate),
        workflow: verdade(s.viewWorkflowTasks),
        ged: verdade(s.viewGEDTasks),
      };
    },
    async criarSubstituicao(s) {
      const r = await invoke<{ result?: string }>(await cliente(), 'createColleagueReplacement', { ...credencial, colleagueReplacement: dtoSoap(s, server.companyId) });
      return texto(r?.result);
    },
    async alterarSubstituicao(s) {
      const r = await invoke<{ result?: string }>(await cliente(), 'updateColleagueReplacement', { ...credencial, colleagueReplacement: dtoSoap(s, server.companyId) });
      return texto(r?.result);
    },
    async removerSubstituicao(colleagueId, replacementId) {
      const r = await invoke<{ result?: string }>(await cliente(), 'deleteColleagueReplacement', { ...credencial, colleagueId, replacementId });
      return texto(r?.result);
    },
  };
}

/** Na ordem do WSDL (RPC/literal); a data vai sem fuso, e o servidor a lê no dele, como a tela faz. */
function dtoSoap(s: SubstituicaoSoap, companyId: number): Record<string, unknown> {
  return {
    colleagueId: s.colleagueId,
    companyId,
    replacementId: s.replacementId,
    validationFinalDate: `${s.fim}T00:00:00`,
    validationStartDate: `${s.inicio}T00:00:00`,
    viewGEDTasks: s.ged,
    viewWorkflowTasks: s.workflow,
  };
}
