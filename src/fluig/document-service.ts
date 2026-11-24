import { ErroFluigctl } from '../errors.js';
import { fluigSoapClient, invoke } from './soap.js';

/**
 * Versão ativa de um documento (REST `activedocument`). O SOAP do formulário
 * exige a versão para devolver um anexo e recusa qualquer outra, e nenhuma
 * operação dele a informa. Começa em 1000 e o `--new-version` soma 1000.
 */
export async function versaoAtiva(baseUrl: string, cookie: string, documentId: number): Promise<number> {
  const resposta = await fetch(`${baseUrl}/api/public/ecm/document/activedocument/${documentId}`, {
    headers: { cookie },
    redirect: 'manual',
  });
  const texto = await resposta.text();
  let versao: unknown;
  try {
    versao = (JSON.parse(texto) as { content?: { version?: unknown } }).content?.version;
  } catch {
    versao = undefined;
  }
  if (typeof versao !== 'number' || !Number.isInteger(versao)) {
    throw new ErroFluigctl(
      `o servidor não informou a versão do documento ${documentId} (HTTP ${resposta.status})`,
      7,
    );
  }
  return versao;
}

/*
 * GED (pastas e documentos). Quase tudo pelo REST `content-management/api/v2`, que a tela de documentos usa; mover é só SOAP
 * (ECMDocumentService.moveDocument): o PATCH de propriedades do REST recusa `parentId`.
 */

const CM = '/content-management/api/v2';

/** Pasta raiz do GED na listagem e no breadcrumb. A `1` do Swagger lista vazio; as pastas de topo têm `parentId` 0. */
export const RAIZ = 0;

/** O `documentType` do Fluig (Guia de Propriedades dos Objetos). */
const TIPOS: Record<string, string> = {
  '0': 'raiz',
  '1': 'pasta',
  '2': 'documento',
  '3': 'documento externo',
  '4': 'formulário',
  '5': 'registro de formulário',
  '7': 'anexo de processo',
  '8': 'artigo',
  '9': 'aplicativo',
  '10': 'relatório',
};
export const nomeDoTipo = (codigo: string): string => TIPOS[codigo] ?? `tipo ${codigo}`;
export const ehPasta = (codigo: string): boolean => codigo === '0' || codigo === '1';

export interface ItemGed {
  id: number;
  descricao: string;
  /** O `documentType` como o Fluig devolve ("1" pasta, "2" documento…). */
  tipo: string;
  versao: number;
  pastaPai: number;
  /** Nome do arquivo físico, quando há. */
  arquivo?: string;
  publicador?: string;
  /** Em MB, como o Fluig informa. */
  tamanhoMB?: number;
  modificadoEm?: string;
}

/**
 * Ordens que a listagem aceita (o `-` na frente inverte). O `order` é obrigatório: sem ele, ou com um campo que o servidor
 * não conhece, a rota responde 500 (IndexOutOfBoundsException), e não 400 — por isso a validação é daqui.
 */
export const ORDENS = ['documentDescription', 'lastModifiedDate', 'documentId', 'priority', 'size', 'favorite'] as const;
const APELIDOS: Record<string, string> = { nome: 'documentDescription', data: 'lastModifiedDate', id: 'documentId', tamanho: 'size' };

export function ordemValida(pedida: string | undefined): string {
  const bruta = (pedida ?? 'documentDescription').trim();
  const inverte = bruta.startsWith('-');
  const campo = APELIDOS[inverte ? bruta.slice(1) : bruta] ?? (inverte ? bruta.slice(1) : bruta);
  if (!(ORDENS as readonly string[]).includes(campo)) {
    throw new ErroFluigctl(`ordem inválida: "${pedida}". Use ${ORDENS.join(', ')} (ou nome, data, id, tamanho), com - na frente para inverter`, 2);
  }
  return `${inverte ? '-' : ''}${campo}`;
}

async function lerJson(resposta: Response, contexto: string): Promise<unknown> {
  const texto = await resposta.text();
  try {
    return JSON.parse(texto) as unknown;
  } catch {
    throw new ErroFluigctl(`o servidor não devolveu JSON para ${contexto} (HTTP ${resposta.status}): ${texto.trim().slice(0, 200)}`, 7);
  }
}

/** A mensagem de erro das rotas do content-management: `{code, message}` em JSON, ou um texto entre chaves. */
function motivo(texto: string): string {
  try {
    const j = JSON.parse(texto) as { code?: unknown; message?: unknown; detailedMessage?: unknown };
    const partes = [j.message, j.detailedMessage].filter((v): v is string => typeof v === 'string' && v !== '');
    if (partes.length) return partes.join(' — ');
    if (typeof j.code === 'string') return j.code;
  } catch { /* texto puro */ }
  return texto.trim().replace(/^\{|\}$/g, '').slice(0, 300) || 'resposta vazia';
}

async function exigir2xx(resposta: Response, contexto: string): Promise<string> {
  const texto = await resposta.text();
  if (resposta.status < 200 || resposta.status >= 300) throw new ErroFluigctl(`o servidor recusou ${contexto}: ${motivo(texto)} (HTTP ${resposta.status})`, 7);
  return texto;
}

interface LinhaDaGrade {
  documentId?: unknown;
  documentDescription?: unknown;
  documentType?: unknown;
  version?: unknown;
  parentDocumentId?: unknown;
  physicalFileName?: unknown;
  publisherName?: unknown;
  size?: unknown;
  lastModifiedDate?: unknown;
}

function daGrade(d: LinhaDaGrade): ItemGed {
  const item: ItemGed = {
    id: Number(d.documentId),
    descricao: String(d.documentDescription ?? ''),
    tipo: String(d.documentType ?? ''),
    versao: Number(d.version ?? 0),
    pastaPai: Number(d.parentDocumentId ?? 0),
  };
  if (typeof d.physicalFileName === 'string' && d.physicalFileName) item.arquivo = d.physicalFileName;
  if (typeof d.publisherName === 'string' && d.publisherName) item.publicador = d.publisherName;
  if (typeof d.size === 'number') item.tamanhoMB = d.size;
  if (typeof d.lastModifiedDate === 'number') item.modificadoEm = new Date(d.lastModifiedDate).toISOString();
  return item;
}

const POR_PAGINA = 100;
const MAX_PAGINAS = 200;

/**
 * O conteúdo de uma pasta, todas as páginas. A rota devolve a grade antiga: a lista vem em `invdata`, e `totalpages` e
 * `totalrecords` não servem para paginar (medido: pasta com 6 itens em páginas de 2 diz `totalpages` 2 na primeira e
 * `totalrecords` 3, 6, 9…). A última página é a que vem com menos que o pedido.
 */
export async function listarPasta(baseUrl: string, cookie: string, pastaId: number, ordem: string): Promise<ItemGed[]> {
  const itens: ItemGed[] = [];
  for (let pagina = 1; pagina <= MAX_PAGINAS; pagina++) {
    const url = `${baseUrl}${CM}/folders/${pastaId}/documents?order=${encodeURIComponent(ordem)}&pageSize=${POR_PAGINA}&page=${pagina}`;
    const resposta = await fetch(url, { headers: { cookie, accept: 'application/json' }, redirect: 'manual' });
    if (resposta.status !== 200) {
      const texto = await resposta.text();
      throw new ErroFluigctl(`o servidor recusou listar a pasta ${pastaId}: ${motivo(texto)} (HTTP ${resposta.status})`, 7);
    }
    const grade = (await lerJson(resposta, `a pasta ${pastaId}`)) as { invdata?: unknown };
    const linhas = Array.isArray(grade.invdata) ? (grade.invdata as LinhaDaGrade[]) : [];
    itens.push(...linhas.map(daGrade));
    if (linhas.length < POR_PAGINA) return itens;
  }
  throw new ErroFluigctl(`a pasta ${pastaId} passou de ${MAX_PAGINAS * POR_PAGINA} itens; parei de paginar`, 7);
}

/**
 * Um documento ou pasta. A existência sai do v2 (404 claro); os detalhes, do `activedocument`, que para id inexistente
 * responde 500 genérico ("Ops, algo deu errado"), e por isso não serve para dizer "não existe".
 */
export async function lerItem(baseUrl: string, cookie: string, id: number): Promise<ItemGed> {
  const basico = await fetch(`${baseUrl}${CM}/documents/${id}`, { headers: { cookie, accept: 'application/json' }, redirect: 'manual' });
  if (basico.status === 404) {
    await basico.text();
    throw new ErroFluigctl(`o documento ${id} não existe em ${baseUrl} (ou o usuário não pode vê-lo)`, 3);
  }
  if (basico.status !== 200) throw new ErroFluigctl(`o servidor recusou ler o documento ${id}: ${motivo(await basico.text())} (HTTP ${basico.status})`, 7);
  const b = (await lerJson(basico, `o documento ${id}`)) as { id?: unknown; description?: unknown; type?: unknown; version?: unknown; parentId?: unknown };
  const item: ItemGed = {
    id: Number(b.id ?? id),
    descricao: String(b.description ?? ''),
    tipo: b.type === 'Folder' ? '1' : '',
    versao: Number(b.version ?? 0),
    pastaPai: Number(b.parentId ?? 0),
  };

  const ativo = await fetch(`${baseUrl}/api/public/ecm/document/activedocument/${id}`, { headers: { cookie }, redirect: 'manual' });
  const texto = await ativo.text();
  let c: Record<string, unknown> | undefined;
  try { c = (JSON.parse(texto) as { content?: unknown }).content as Record<string, unknown>; } catch { c = undefined; }
  if (ativo.status === 200 && c && typeof c === 'object') {
    if (c['type'] !== undefined) item.tipo = String(c['type']);
    if (typeof c['phisicalFile'] === 'string' && c['phisicalFile']) item.arquivo = c['phisicalFile'];
    if (typeof c['publisherName'] === 'string' && c['publisherName']) item.publicador = c['publisherName'];
    if (typeof c['phisicalFileSize'] === 'number') item.tamanhoMB = c['phisicalFileSize'];
    if (typeof c['lastModifiedDate'] === 'string') item.modificadoEm = c['lastModifiedDate'];
  }
  if (item.tipo === '') item.tipo = '2';
  return item;
}

export interface PassoDoCaminho { id: number; descricao: string }

/** O breadcrumb da raiz até o item (inclusive). O servidor responde 500 com texto puro quando o id não existe. */
export async function caminhoDoItem(baseUrl: string, cookie: string, id: number): Promise<PassoDoCaminho[]> {
  const resposta = await fetch(`${baseUrl}${CM}/folders/${RAIZ}/${id}`, { headers: { cookie, accept: 'application/json' }, redirect: 'manual' });
  const texto = await resposta.text();
  if (resposta.status !== 200) {
    if (/inexistente|permiss/i.test(texto)) throw new ErroFluigctl(`o documento ${id} não existe em ${baseUrl} (ou o usuário não pode vê-lo)`, 3);
    throw new ErroFluigctl(`o servidor recusou o caminho do documento ${id}: ${motivo(texto)} (HTTP ${resposta.status})`, 7);
  }
  let lista: unknown;
  try { lista = JSON.parse(texto); } catch { lista = undefined; }
  if (!Array.isArray(lista)) throw new ErroFluigctl(`o servidor não devolveu o caminho do documento ${id}`, 7);
  return (lista as Array<{ id?: unknown; description?: unknown }>).map((p) => ({ id: Number(p.id), descricao: String(p.description ?? '') }));
}

/**
 * O nome do arquivo no `Content-Disposition`. O `Content-Type` do `/stream` não serve: a implementação reusa o helper das
 * miniaturas e responde `image/png` até para um .rptdesign (medido). O fetch lê o cabeçalho como latin1; se o servidor
 * mandou UTF-8, o nome chega embaralhado ("SolicitaÃ§Ã£o") e é refeito aqui.
 */
export function nomeDoContentDisposition(cabecalho: string | null): string | undefined {
  if (!cabecalho) return undefined;
  const estendido = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(cabecalho);
  if (estendido?.[1]) {
    try { return decodeURIComponent(estendido[1].trim().replace(/^"|"$/g, '')); } catch { /* cai no simples */ }
  }
  const simples = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(cabecalho);
  let nome = simples?.[1] !== undefined ? simples[1].replace(/\\(.)/g, '$1') : simples?.[2]?.trim();
  if (!nome) return undefined;
  if (/[Â-ô][\u0080-¿]/.test(nome)) {
    const refeito = Buffer.from(nome, 'latin1').toString('utf8');
    if (!refeito.includes('�')) nome = refeito;
  }
  return nome;
}

export interface Conteudo { bytes: Buffer; nome: string | undefined }

export async function baixarConteudo(baseUrl: string, cookie: string, id: number): Promise<Conteudo> {
  const resposta = await fetch(`${baseUrl}${CM}/documents/${id}/stream`, { headers: { cookie }, redirect: 'manual' });
  const bytes = Buffer.from(await resposta.arrayBuffer());
  if (resposta.status !== 200) {
    const m = motivo(bytes.toString('utf8', 0, 4096));
    if (/NoSuchFile/i.test(m)) throw new ErroFluigctl(`o documento ${id} não tem arquivo para baixar (é pasta, artigo ou o arquivo sumiu do volume)`, 7);
    throw new ErroFluigctl(`o servidor recusou baixar o documento ${id}: ${m} (HTTP ${resposta.status})`, 7);
  }
  // Uma página de login no lugar do arquivo seria gravada como se fosse ele.
  if (/text\/html/i.test(resposta.headers.get('content-type') ?? '') && /j_username|login\.do/i.test(bytes.toString('utf8', 0, 65536))) {
    throw new ErroFluigctl(`o servidor devolveu a página de login em vez do documento ${id}; nada foi gravado`, 4);
  }
  return { bytes, nome: nomeDoContentDisposition(resposta.headers.get('content-disposition')) };
}

/** O id que veio numa resposta de criação (o DTO às vezes vem dentro de `content`). */
function idDaResposta(texto: string): number | undefined {
  try {
    const j = JSON.parse(texto) as { documentId?: unknown; id?: unknown; content?: { documentId?: unknown; id?: unknown } };
    const dto = j.content && typeof j.content === 'object' ? j.content : j;
    const id = Number(dto.documentId ?? dto.id);
    return Number.isInteger(id) && id > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

export async function tamanhoMaximoDeEnvio(baseUrl: string, cookie: string): Promise<number | undefined> {
  try {
    const r = await fetch(`${baseUrl}${CM}/documents/maxUploadSize`, { headers: { cookie, accept: 'application/json' }, redirect: 'manual' });
    const n = Number(((await r.json()) as { maxUploadSize?: unknown }).maxUploadSize);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sobe e publica numa chamada só. A rota de duas etapas (upload e depois publish) renomeia o arquivo para `[epoch]nome` e o
 * publish descarta campos em silêncio; esta publica com as propriedades padrão (a descrição é o nome do arquivo).
 */
export async function enviarArquivo(baseUrl: string, cookie: string, pastaId: number, nome: string, bytes: Buffer): Promise<number | undefined> {
  const corpo = new FormData();
  corpo.append('file', new Blob([new Uint8Array(bytes)]), nome);
  const resposta = await fetch(`${baseUrl}${CM}/documents/upload/${encodeURIComponent(nome)}/${pastaId}/publish`, {
    method: 'POST', headers: { cookie, accept: 'application/json' }, body: corpo, redirect: 'manual',
  });
  return idDaResposta(await exigir2xx(resposta, `publicar "${nome}" na pasta ${pastaId}`));
}

export async function mudarDescricao(baseUrl: string, cookie: string, id: number, descricao: string): Promise<void> {
  const resposta = await fetch(`${baseUrl}${CM}/documents/${id}/description`, {
    method: 'PATCH', headers: { cookie, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ alias: descricao }), redirect: 'manual',
  });
  await exigir2xx(resposta, `mudar a descrição do documento ${id}`);
}

export async function criarPasta(baseUrl: string, cookie: string, paiId: number, nome: string): Promise<number | undefined> {
  const resposta = await fetch(`${baseUrl}${CM}/folders/${paiId}`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ alias: nome }), redirect: 'manual',
  });
  return idDaResposta(await exigir2xx(resposta, `criar a pasta "${nome}" em ${paiId}`));
}

/** Manda para a lixeira (204 sem corpo é o normal). */
export async function apagarItem(baseUrl: string, cookie: string, id: number): Promise<void> {
  const resposta = await fetch(`${baseUrl}${CM}/documents/${id}`, { method: 'DELETE', headers: { cookie, accept: 'application/json' }, redirect: 'manual' });
  await exigir2xx(resposta, `apagar o documento ${id}`);
}

/** Mover só existe no SOAP. A resposta é um texto livre; quem chama confere relendo o `parentId`. */
export async function moverItem(baseUrl: string, companyId: number, username: string, password: string, colleagueId: string, id: number, destino: number): Promise<string> {
  const cliente = await fluigSoapClient(baseUrl, 'ECMDocumentService');
  const r = await invoke<{ result?: unknown }>(cliente, 'moveDocument', {
    username, password, companyId, documentIds: { item: [id] }, colleagueId, destFolderId: destino,
  });
  return typeof r?.result === 'string' ? r.result : '';
}
