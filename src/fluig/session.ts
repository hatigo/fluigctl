import { ErroFluigctl } from '../errors.js';

export interface UsuarioFluig {
  companyId: number;
  userCode: string;
}

/**
 * Autentica no portal e devolve a string de Cookie da sessão.
 *
 * O Fluig responde 200 com a tela de login quando a credencial está errada,
 * então a ausência de Set-Cookie é o único sinal confiável de falha.
 */
export async function login(
  baseUrl: string,
  username: string,
  password: string,
  signal?: AbortSignal,
): Promise<string> {
  const corpo = new URLSearchParams({
    j_username: username,
    j_password: password,
  });

  const resposta = await fetch(`${baseUrl}/portal/api/servlet/login.do`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: corpo.toString(),
    ...(signal ? { signal } : {}),
    redirect: 'manual',
  });

  const cookies = resposta.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]?.trim())
    .filter((c): c is string => Boolean(c));

  if (cookies.length === 0) {
    throw new ErroFluigctl(
      `o servidor não abriu sessão para "${username}" — credenciais recusadas ` +
        `(HTTP ${resposta.status}, nenhum Set-Cookie na resposta)`,
      4,
    );
  }

  return cookies.join('; ');
}

/**
 * Revalida a sessão.
 *
 * O endpoint responde 200 mesmo sem sessão válida, devolvendo a tela de login,
 * então a checagem é do corpo e nunca do status. O formato do corpo varia: o
 * Fluig 1.8 do EXEMPLO devolve `{"response":"pong"}`, e há servidores que
 * devolvem só o texto `pong`. Os dois valem.
 */
export async function ping(baseUrl: string, cookie: string, signal?: AbortSignal): Promise<boolean> {
  const resposta = await fetch(`${baseUrl}/portal/p/api/servlet/ping`, {
    method: 'POST',
    headers: { cookie },
    ...(signal ? { signal } : {}),
    redirect: 'manual',
  });

  const corpo = (await resposta.text()).trim();
  if (corpo === 'pong') return true;

  try {
    return (JSON.parse(corpo) as { response?: string }).response === 'pong';
  } catch {
    return false;
  }
}

export async function findUserByLogin(
  baseUrl: string,
  cookie: string,
  login: string,
  signal?: AbortSignal,
): Promise<UsuarioFluig> {
  const url =
    `${baseUrl}/portal/api/rest/wcmservice/rest/user/findUserByLogin` +
    `?login=${encodeURIComponent(login)}`;

  const resposta = await fetch(url, { headers: { cookie }, redirect: 'manual', ...(signal ? { signal } : {}) });
  const texto = await resposta.text();

  let conteudo: { content?: { tenantId?: number | null; userCode?: string | null } | null };
  try {
    conteudo = JSON.parse(texto) as typeof conteudo;
  } catch {
    throw new Error(
      `resposta inesperada ao consultar o usuário "${login}" ` +
        `(HTTP ${resposta.status}): não é JSON`,
    );
  }

  const content = conteudo.content;
  // Login que não existe volta 200 com o objeto inteiro em null (`userCode: null`), não sem o objeto: aceitar isso fazia o `task ls --user`
  // mandar `assignee` vazio, que o /v2/tasks lê como "de todo mundo".
  if (!content || content.tenantId === undefined || content.tenantId === null || typeof content.userCode !== 'string' || content.userCode === '') {
    throw new ErroFluigctl(
      `o servidor não reconheceu o usuário "${login}" — ` +
        `confira o login cadastrado para este servidor`,
      4,
    );
  }

  return { companyId: content.tenantId, userCode: content.userCode };
}
