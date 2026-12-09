import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { consultarDataset } from '../fluig/dataset-rest.js';
import {
  RAIZ,
  apagarItem,
  baixarConteudo,
  caminhoDoItem,
  criarPasta,
  ehPasta,
  enviarArquivo,
  lerItem,
  listarPasta,
  moverItem,
  mudarDescricao,
  nomeDoTipo,
  ordemValida,
  tamanhoMaximoDeEnvio,
  type ItemGed,
  type PassoDoCaminho,
} from '../fluig/document-service.js';
import { login } from '../fluig/session.js';
import { confirmProduction, type PromptSenha } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { semControle } from '../saida-segura.js';

export const USO_DOCUMENT = `  fluigctl document ls [<pastaId>] --server <nome> [--order campo] [--json]
  fluigctl document show <id> --server <nome> [--json]
  fluigctl document path <id> --server <nome> [--json]
  fluigctl document find <texto> --server <nome> [--limit N] [--attachments] [--json]
  fluigctl document download <id> --server <nome> [--out <arquivo-ou-pasta>] [--force]
  fluigctl document upload <arquivo> --folder <pastaId> --server <nome> [--description D] [--dry-run]
  fluigctl document mkdir <nome> --parent <pastaId> --server <nome> [--dry-run]
  fluigctl document move <id> --to <pastaId> --server <nome> [--dry-run]
  fluigctl document delete <id> --server <nome> [--force] [--dry-run]
      o GED sem a tela de documentos: listar uma pasta (sem id, a raiz; --order documentDescription, lastModifiedDate,
      documentId, size… ou nome, data, id, tamanho; --order=-data inverte), ver um item com a pasta onde ele está, o caminho desde a raiz, procurar pelo
      nome em todo o GED (% é curinga; anexos de solicitação só com --attachments), baixar (o nome do arquivo vem do Content-Disposition), publicar, criar pasta,
      mover e mandar para a lixeira. As escritas são conferidas relendo o servidor e passam pelo porteiro de produção`;

export interface OpcoesDocumento {
  server: Server;
  senha: string;
  prompt: PromptSenha;
}

/** Uma sessão por comando, aberta só quando precisa. */
function sessao(o: OpcoesDocumento): { url: string; cookie: () => Promise<string> } {
  const url = serverUrl(o.server);
  let cookie: Promise<string> | undefined;
  return { url, cookie: () => (cookie ??= login(url, o.server.username, o.senha)) };
}

async function exigirPasta(url: string, cookie: string, id: number): Promise<ItemGed | undefined> {
  if (id === RAIZ) return undefined;
  const item = await lerItem(url, cookie, id);
  if (!ehPasta(item.tipo)) throw new ErroFluigctl(`${id} ("${item.descricao}") é ${nomeDoTipo(item.tipo)}, não pasta`, 6);
  return item;
}

export const textoDoCaminho = (passos: readonly PassoDoCaminho[]): string =>
  '/' + passos.filter((p) => p.id !== RAIZ).map((p) => p.descricao).join('/');

export async function listarDocumentos(o: OpcoesDocumento, pastaId: number, ordem?: string): Promise<{ pasta: number; caminho: string; itens: ItemGed[] }> {
  const ordemFinal = ordemValida(ordem);
  const s = sessao(o);
  const cookie = await s.cookie();
  // Pasta que não existe lista vazio, e não erro: a existência é conferida antes.
  await exigirPasta(s.url, cookie, pastaId);
  const caminho = pastaId === RAIZ ? '/' : textoDoCaminho(await caminhoDoItem(s.url, cookie, pastaId));
  return { pasta: pastaId, caminho, itens: await listarPasta(s.url, cookie, pastaId, ordemFinal) };
}

export async function verDocumento(o: OpcoesDocumento, id: number): Promise<{ item: ItemGed; caminho: PassoDoCaminho[] }> {
  const s = sessao(o);
  const cookie = await s.cookie();
  const item = await lerItem(s.url, cookie, id);
  return { item, caminho: await caminhoDoItem(s.url, cookie, id) };
}

export async function caminhoDoDocumento(o: OpcoesDocumento, id: number): Promise<PassoDoCaminho[]> {
  const s = sessao(o);
  return caminhoDoItem(s.url, await s.cookie(), id);
}

export interface Achado {
  id: number;
  descricao: string;
  tipo: string;
  pastaPai: number;
  arquivo?: string;
  /** Caminho da pasta onde está; anexo de processo não fica em pasta. */
  pasta: string;
}

/**
 * Procura pelo nome em todo o GED pelo dataset interno `document` (uma consulta, com LIKE e `sqlLimit` no servidor), em vez
 * de descer a árvore pasta a pasta. Só a versão ativa e o que não está na lixeira.
 */
export async function procurarDocumentos(o: OpcoesDocumento, texto: string, limite = 50, anexos = false): Promise<Achado[]> {
  if (!texto.trim()) throw new ErroFluigctl('diga o que procurar: fluigctl document find <texto>', 2);
  const s = sessao(o);
  const cookie = await s.cookie();
  const padrao = texto.includes('%') ? texto : `%${texto}%`;
  const igual = (campo: string, valor: string) => ({ campo, inicial: valor, final: valor, tipo: 1 as const });
  const r = await consultarDataset(s.url, cookie, {
    nome: 'document',
    campos: ['documentPK.documentId', 'documentDescription', 'documentType', 'parentDocumentId', 'phisicalFile'],
    restricoes: [{ ...igual('documentDescription', padrao), like: true }, igual('activeVersion', 'true'), igual('deleted', 'false'),
      // Os anexos de solicitação (tipo 7) também são documentos, e numa base com processos tomam a busca toda.
      ...(anexos ? [] : [{ ...igual('documentType', '7'), tipo: 3 as const }]),
      igual('sqlLimit', String(limite))],
    ordem: ['documentDescription'],
  });
  if (!r) throw new ErroFluigctl('o servidor não devolveu o dataset interno "document"', 7);
  const vistos = new Set<number>();
  const achados: Achado[] = [];
  for (const l of r.linhas) {
    const id = Number(l['documentPK.documentId']);
    if (!Number.isInteger(id) || vistos.has(id)) continue;
    vistos.add(id);
    const a: Achado = { id, descricao: String(l['documentDescription'] ?? ''), tipo: String(l['documentType'] ?? ''), pastaPai: Number(l['parentDocumentId'] ?? 0), pasta: '' };
    if (typeof l['phisicalFile'] === 'string' && l['phisicalFile']) a.arquivo = l['phisicalFile'];
    achados.push(a);
  }
  // Um caminho por pasta, não por item: os achados costumam se repetir de pasta.
  const caminhos = new Map<number, string>([[RAIZ, '/']]);
  for (const a of achados) {
    if (a.pastaPai < 0) { a.pasta = '(anexo de processo, fora das pastas)'; continue; }
    if (!caminhos.has(a.pastaPai)) {
      try { caminhos.set(a.pastaPai, textoDoCaminho(await caminhoDoItem(s.url, cookie, a.pastaPai))); } catch { caminhos.set(a.pastaPai, `(pasta ${a.pastaPai})`); }
    }
    a.pasta = caminhos.get(a.pastaPai)!;
  }
  return achados;
}

/** O nome que o sistema de arquivos aceita: sem barra, sem caractere de controle e sem os proibidos no Windows. */
export function nomeSeguro(nome: string, id: number): string {
  const limpo = basename(nome.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').trim();
  return limpo === '' || limpo === '.' || limpo === '..' ? `documento-${id}` : limpo;
}

export interface Baixado { id: number; arquivo: string; bytes: number; nomeNoServidor?: string; aviso?: string }

export async function baixarDocumento(o: OpcoesDocumento, id: number, destino: string | undefined, forcar = false): Promise<Baixado> {
  const s = sessao(o);
  const cookie = await s.cookie();
  const item = await lerItem(s.url, cookie, id);
  if (ehPasta(item.tipo)) throw new ErroFluigctl(`${id} ("${item.descricao}") é pasta; liste com: fluigctl document ls ${id}`, 6);
  const alvo = destino ?? '.';
  const ehDiretorio = alvo.endsWith('/') || (existsSync(alvo) && statSync(alvo).isDirectory());
  if (ehDiretorio && !existsSync(alvo)) throw new ErroFluigctl(`a pasta ${alvo} não existe`, 3);
  if (!ehDiretorio && !existsSync(resolve(alvo, '..'))) throw new ErroFluigctl(`a pasta de ${resolve(alvo)} não existe`, 3);
  if (!ehDiretorio && existsSync(alvo) && !forcar) throw new ErroFluigctl(`${resolve(alvo)} já existe; repita com --force para sobrescrever`, 6);
  const conteudo = await baixarConteudo(s.url, cookie, id);
  // O nome vem do Content-Disposition (o Content-Type do /stream mente), depois do arquivo físico, depois da descrição.
  const doServidor = conteudo.nome ?? item.arquivo ?? item.descricao;
  const arquivo = resolve(ehDiretorio ? join(alvo, nomeSeguro(doServidor, id)) : alvo);
  if (existsSync(arquivo) && !forcar) throw new ErroFluigctl(`${arquivo} já existe; repita com --force para sobrescrever`, 6);
  writeFileSync(arquivo, conteudo.bytes, { flag: forcar ? 'w' : 'wx' });
  const r: Baixado = { id, arquivo, bytes: conteudo.bytes.length };
  if (conteudo.nome) r.nomeNoServidor = conteudo.nome;
  const extServidor = extname(doServidor).toLowerCase();
  if (!ehDiretorio && extServidor && extname(arquivo).toLowerCase() !== extServidor) {
    r.aviso = `o servidor chama o arquivo de "${doServidor}"; gravado como ${basename(arquivo)}`;
  }
  return r;
}

export interface Enviado { id?: number; descricao: string; pasta: number; bytes: number; enviado: boolean }

export async function enviarDocumento(o: OpcoesDocumento, caminhoLocal: string, pastaId: number, descricao?: string, dryRun = false): Promise<Enviado> {
  if (!existsSync(caminhoLocal) || !statSync(caminhoLocal).isFile()) throw new ErroFluigctl(`não encontrei o arquivo ${caminhoLocal}`, 3);
  const bytes = readFileSync(caminhoLocal);
  const nome = basename(caminhoLocal);
  const desc = descricao?.trim() || nome;
  const s = sessao(o);
  const cookie = await s.cookie();
  await exigirPasta(s.url, cookie, pastaId);
  const maximo = await tamanhoMaximoDeEnvio(s.url, cookie);
  if (maximo !== undefined && bytes.length > maximo) throw new ErroFluigctl(`${nome} tem ${bytes.length} bytes, e o servidor aceita até ${maximo}`, 6);
  // O Fluig aceitaria um segundo documento com o mesmo nome na pasta; quase sempre é engano (rodar duas vezes).
  const repetido = (await listarPasta(s.url, cookie, pastaId, 'documentDescription')).find((i) => i.descricao === desc);
  if (repetido) throw new ErroFluigctl(`já existe "${desc}" na pasta ${pastaId} (documento ${repetido.id}); nada foi enviado. Use outra --description, ou apague/mova o antigo`, 6);
  if (dryRun) return { descricao: desc, pasta: pastaId, bytes: bytes.length, enviado: false };

  await confirmProduction(o.server, o.senha, `publicar ${nome} na pasta ${pastaId} do GED`, o.prompt);
  let id = await enviarArquivo(s.url, cookie, pastaId, nome, bytes);
  id ??= (await listarPasta(s.url, cookie, pastaId, '-documentId')).find((i) => i.descricao === nome)?.id;
  if (id === undefined) throw new ErroFluigctl(`o servidor aceitou o envio de ${nome}, mas o documento não apareceu na pasta ${pastaId}`, 7);
  if (desc !== nome) await mudarDescricao(s.url, cookie, id, desc);
  const conferido = await lerItem(s.url, cookie, id);
  if (conferido.pastaPai !== pastaId) throw new ErroFluigctl(`o documento ${id} foi criado, mas está na pasta ${conferido.pastaPai}, não em ${pastaId}`, 7);
  if (conferido.descricao !== desc) throw new ErroFluigctl(`o documento ${id} foi publicado como "${conferido.descricao}"; a descrição "${desc}" não pegou`, 7);
  return { id, descricao: desc, pasta: pastaId, bytes: bytes.length, enviado: true };
}

export async function criarPastaNoGed(o: OpcoesDocumento, nome: string, paiId: number, dryRun = false): Promise<{ id?: number; criada: boolean; jaExistia: boolean }> {
  const limpo = nome.trim();
  if (!limpo) throw new ErroFluigctl('o nome da pasta está vazio', 2);
  const s = sessao(o);
  const cookie = await s.cookie();
  await exigirPasta(s.url, cookie, paiId);
  const existente = (await listarPasta(s.url, cookie, paiId, 'documentDescription')).find((i) => ehPasta(i.tipo) && i.descricao === limpo);
  if (existente) return { id: existente.id, criada: false, jaExistia: true };
  if (dryRun) return { criada: false, jaExistia: false };

  await confirmProduction(o.server, o.senha, `criar a pasta "${limpo}" em ${paiId} no GED`, o.prompt);
  const resposta = await criarPasta(s.url, cookie, paiId, limpo);
  const criada = (await listarPasta(s.url, cookie, paiId, 'documentDescription')).find((i) => ehPasta(i.tipo) && i.descricao === limpo);
  if (!criada) throw new ErroFluigctl(`o servidor aceitou criar "${limpo}"${resposta ? ` (id ${resposta})` : ''}, mas a pasta não apareceu em ${paiId}`, 7);
  return { id: criada.id, criada: true, jaExistia: false };
}

export async function moverDocumento(o: OpcoesDocumento, id: number, destino: number, dryRun = false): Promise<{ item: ItemGed; de: number; para: number; movido: boolean; jaEstava: boolean }> {
  const s = sessao(o);
  const cookie = await s.cookie();
  const item = await lerItem(s.url, cookie, id);
  await exigirPasta(s.url, cookie, destino);
  const base = { item, de: item.pastaPai, para: destino };
  if (item.pastaPai === destino) return { ...base, movido: false, jaEstava: true };
  if (ehPasta(item.tipo) && (destino === id || (destino !== RAIZ && (await caminhoDoItem(s.url, cookie, destino)).some((p) => p.id === id)))) {
    throw new ErroFluigctl(`a pasta ${id} não pode ir para dentro dela mesma (${destino})`, 6);
  }
  if (dryRun) return { ...base, movido: false, jaEstava: false };

  await confirmProduction(o.server, o.senha, `mover o documento ${id} para a pasta ${destino} no GED`, o.prompt);
  const resposta = await moverItem(s.url, o.server.companyId, o.server.username, o.senha, o.server.userCode, id, destino);
  const depois = await lerItem(s.url, cookie, id);
  if (depois.pastaPai !== destino) {
    throw new ErroFluigctl(`o servidor respondeu "${resposta.slice(0, 200)}", mas o documento ${id} continua na pasta ${depois.pastaPai}`, 7);
  }
  return { ...base, movido: true, jaEstava: false };
}

/** Formulário e anexo de processo não se apagam pelo GED: o primeiro leva junto os registros, o segundo some da solicitação. */
const NAO_APAGAR: Record<string, string> = {
  '4': 'é um formulário: apagar pelo GED leva junto todos os registros',
  '5': 'é um registro de formulário: apague pelo formulário',
  '7': 'é anexo de uma solicitação: sumiria do processo',
};

export async function apagarDocumento(o: OpcoesDocumento, id: number, forcar = false, dryRun = false): Promise<{ item: ItemGed; conteudo: number; apagado: boolean }> {
  if (id === RAIZ || id === 1) throw new ErroFluigctl('a raiz do GED não se apaga', 2);
  const s = sessao(o);
  const cookie = await s.cookie();
  const item = await lerItem(s.url, cookie, id);
  const recusa = NAO_APAGAR[item.tipo];
  if (recusa) throw new ErroFluigctl(`não apago ${id} ("${item.descricao}"): ${recusa}`, 6);
  const conteudo = ehPasta(item.tipo) ? (await listarPasta(s.url, cookie, id, 'documentId')).length : 0;
  if (conteudo > 0 && !forcar) {
    throw new ErroFluigctl(`a pasta ${id} ("${item.descricao}") tem ${conteudo} item(ns), que iriam juntos para a lixeira; confira com fluigctl document ls ${id} e repita com --force`, 6);
  }
  if (dryRun) return { item, conteudo, apagado: false };

  await confirmProduction(o.server, o.senha, `mandar para a lixeira o documento ${id} ("${item.descricao}") do GED`, o.prompt);
  await apagarItem(s.url, cookie, id);
  if ((await listarPasta(s.url, cookie, item.pastaPai, 'documentId')).some((i) => i.id === id)) {
    throw new ErroFluigctl(`o servidor aceitou apagar ${id}, mas ele continua na pasta ${item.pastaPai}`, 7);
  }
  return { item, conteudo, apagado: true };
}

const USO = `uso:\n${USO_DOCUMENT}`;

function id(texto: string | undefined, nome = 'id'): number {
  if (texto === undefined || !/^\d+$/.test(texto)) throw new ErroFluigctl(`${nome} inválido: "${texto ?? ''}" (um número)\n\n${USO}`, 2);
  return Number(texto);
}

const tamanho = (mb: number | undefined): string => (mb === undefined || mb <= 0 ? '' : mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(mb * 1024))} KB`);

function linhaDoItem(i: ItemGed): string {
  const nome = semControle(i.descricao) + (ehPasta(i.tipo) ? '/' : '');
  const data = i.modificadoEm ? i.modificadoEm.slice(0, 10) : '';
  return `${String(i.id).padStart(8)}  ${nomeDoTipo(i.tipo).padEnd(17)}  ${tamanho(i.tamanhoMB).padStart(9)}  ${data.padEnd(10)}  ${nome}`;
}

export async function comandoDocument(argv: string[], opcoesDe?: (server: Server) => OpcoesDocumento): Promise<void> {
  const sub = argv[0];
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      order: { type: 'string' },
      json: { type: 'boolean', default: false },
      out: { type: 'string', short: 'o' },
      force: { type: 'boolean', default: false },
      folder: { type: 'string' },
      description: { type: 'string' },
      parent: { type: 'string' },
      to: { type: 'string' },
      limit: { type: 'string' },
      attachments: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (!sub || !values.server) throw new ErroFluigctl(USO, 2);
  const servidor = resolveServer(loadConfig(), values.server);
  const o = opcoesDe?.(servidor) ?? { server: servidor, senha: resolvePassword(servidor), prompt: promptPassword };
  const json = values.json || saidaJson();
  const dry = values['dry-run'];
  const alvo = `${values.server} (${serverUrl(servidor)})`;

  if (sub === 'ls') {
    if (positionals.length > 1) throw new ErroFluigctl(USO, 2);
    const r = await listarDocumentos(o, positionals[0] === undefined ? RAIZ : id(positionals[0], 'pastaId'), values.order);
    if (json) { emitirJson({ ...r, itens: r.itens.map((i) => ({ ...i, tipoNome: nomeDoTipo(i.tipo) })) }); return; }
    console.log(`${semControle(r.caminho)} (pasta ${r.pasta}) em ${alvo}`);
    if (r.itens.length === 0) console.log('  (vazia)');
    for (const i of r.itens) console.log(linhaDoItem(i));
    return;
  }
  if (sub === 'show') {
    const r = await verDocumento(o, id(positionals[0]));
    if (json) { emitirJson({ ...r.item, tipoNome: nomeDoTipo(r.item.tipo), caminho: r.caminho }); return; }
    const pai = r.caminho.length >= 2 ? r.caminho[r.caminho.length - 2]! : { id: r.item.pastaPai, descricao: '' };
    console.log(`${r.item.id}  ${semControle(r.item.descricao)}`);
    console.log(`  tipo: ${nomeDoTipo(r.item.tipo)} · versão ${r.item.versao}`);
    console.log(`  pasta: ${semControle(pai.descricao || '(raiz)')} (${pai.id})`);
    console.log(`  caminho: ${semControle(textoDoCaminho(r.caminho))}`);
    if (r.item.arquivo) console.log(`  arquivo: ${semControle(r.item.arquivo)}${r.item.tamanhoMB === undefined ? '' : ` (${tamanho(r.item.tamanhoMB)})`}`);
    if (r.item.publicador) console.log(`  publicado por: ${semControle(r.item.publicador)}${r.item.modificadoEm ? ` · modificado em ${r.item.modificadoEm.slice(0, 10)}` : ''}`);
    return;
  }
  if (sub === 'path') {
    const passos = await caminhoDoDocumento(o, id(positionals[0]));
    if (json) { emitirJson(passos); return; }
    console.log(semControle(textoDoCaminho(passos)));
    for (const p of passos) console.log(`  ${String(p.id).padStart(8)}  ${semControle(p.descricao)}`);
    return;
  }
  if (sub === 'find') {
    const texto = positionals.join(' ');
    const limite = values.limit === undefined ? 50 : id(values.limit, '--limit');
    const achados = await procurarDocumentos(o, texto, limite, values.attachments);
    if (json) { emitirJson({ texto, itens: achados.map((a) => ({ ...a, tipoNome: nomeDoTipo(a.tipo) })) }); return; }
    if (achados.length === 0) { console.log(`nada com "${semControle(texto)}" no nome em ${alvo}`); return; }
    for (const a of achados) {
      const onde = a.pastaPai < 0 ? `${a.pasta} ` : `${a.pasta === '/' ? '' : a.pasta}/`;
      console.log(`${String(a.id).padStart(8)}  ${nomeDoTipo(a.tipo).padEnd(17)}  ${semControle(onde + a.descricao)}`);
    }
    if (achados.length >= limite) console.log(`(mostrando os primeiros ${limite}; use --limit para mais)`);
    return;
  }
  if (sub === 'download') {
    const r = await baixarDocumento(o, id(positionals[0]), values.out, values.force);
    if (json) { emitirJson(r); return; }
    console.log(`documento ${r.id} gravado em ${r.arquivo} (${r.bytes} bytes)`);
    if (r.aviso) console.error(`aviso: ${semControle(r.aviso)}`);
    return;
  }
  if (sub === 'upload') {
    const arquivo = positionals[0];
    if (!arquivo || positionals.length > 1) throw new ErroFluigctl(USO, 2);
    const r = await enviarDocumento(o, arquivo, id(values.folder, '--folder'), values.description, dry);
    if (json) { emitirJson({ ...r, dryRun: dry }); return; }
    if (dry) console.log(`[dry-run] ${basename(arquivo)} (${r.bytes} bytes) seria publicado como "${r.descricao}" na pasta ${r.pasta} de ${alvo}. Nada foi enviado.`);
    else console.log(`publicado: documento ${r.id} "${r.descricao}" na pasta ${r.pasta} (conferido no servidor)`);
    return;
  }
  if (sub === 'mkdir') {
    const nome = positionals.join(' ');
    if (!nome) throw new ErroFluigctl(USO, 2);
    const pai = id(values.parent, '--parent');
    const r = await criarPastaNoGed(o, nome, pai, dry);
    if (json) { emitirJson({ ...r, nome, pai, dryRun: dry }); return; }
    if (r.jaExistia) console.log(`a pasta "${nome}" já existe em ${pai} (id ${r.id}); nada foi feito`);
    else if (dry) console.log(`[dry-run] a pasta "${nome}" seria criada em ${pai} de ${alvo}. Nada foi enviado.`);
    else console.log(`pasta "${nome}" criada em ${pai}: id ${r.id} (conferido no servidor)`);
    return;
  }
  if (sub === 'move') {
    const r = await moverDocumento(o, id(positionals[0]), id(values.to, '--to'), dry);
    if (json) { emitirJson({ id: r.item.id, descricao: r.item.descricao, de: r.de, para: r.para, movido: r.movido, jaEstava: r.jaEstava, dryRun: dry }); return; }
    const quem = `${r.item.id} ("${semControle(r.item.descricao)}")`;
    if (r.jaEstava) console.log(`${quem} já está na pasta ${r.para}; nada foi feito`);
    else if (dry) console.log(`[dry-run] ${quem} iria da pasta ${r.de} para ${r.para} em ${alvo}. Nada foi enviado.`);
    else console.log(`${quem} movido da pasta ${r.de} para ${r.para} (conferido no servidor)`);
    return;
  }
  if (sub === 'delete') {
    const r = await apagarDocumento(o, id(positionals[0]), values.force, dry);
    if (json) { emitirJson({ id: r.item.id, descricao: r.item.descricao, tipo: r.item.tipo, pasta: r.item.pastaPai, conteudo: r.conteudo, apagado: r.apagado, dryRun: dry }); return; }
    const quem = `${r.item.id} ("${semControle(r.item.descricao)}", ${nomeDoTipo(r.item.tipo)}${r.conteudo ? ` com ${r.conteudo} item(ns)` : ''})`;
    if (dry) console.log(`[dry-run] ${quem} iria para a lixeira em ${alvo}. Nada foi enviado.`);
    else console.log(`${quem} foi para a lixeira (conferido: saiu da pasta ${r.item.pastaPai})`);
    return;
  }
  throw new ErroFluigctl(USO, 2);
}
