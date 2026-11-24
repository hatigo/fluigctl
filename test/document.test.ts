import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fakeFluig, type Requisicao, type RotaResposta } from './helpers/fake-fluig.js';
import {
  apagarDocumento,
  baixarDocumento,
  caminhoDoDocumento,
  criarPastaNoGed,
  enviarDocumento,
  listarDocumentos,
  moverDocumento,
  nomeSeguro,
  procurarDocumentos,
  verDocumento,
  type OpcoesDocumento,
} from '../src/commands/document.js';
import type { Server } from '../src/config.js';
import { efeitoDoComando } from '../src/diario.js';
import { ErroFluigctl } from '../src/errors.js';
import { nomeDoContentDisposition, ordemValida } from '../src/fluig/document-service.js';

/**
 * O GED contra um Fluig de mentira que se comporta como o medido no homolog: a listagem devolve a grade antiga (`invdata`)
 * com `totalpages`/`totalrecords` errados e responde 500 sem `order`; o `/stream` diz `image/png` para qualquer arquivo; o
 * breadcrumb de id inexistente é 500 com texto puro.
 */

const WSDL_DOC = readFileSync(new URL('./fixtures/wsdl/ECMDocumentService.wsdl', import.meta.url), 'utf8');
const CM = '/content-management/api/v2';

interface No { descricao: string; tipo: string; pai: number; arquivo?: string; conteudo?: string }

const comCodigo = (codigo: number) => (e: unknown) => e instanceof ErroFluigctl && e.codigo === codigo;

/** Um GED em memória; as rotas leem e escrevem nele. `ignorar` faz o servidor aceitar as escritas sem fazer nada. */
async function gedDeMentira(inicial: Record<number, No>, opcoes: { ignorar?: boolean; falharEnvio?: boolean } = {}) {
  const ged = new Map<number, No>(Object.entries(inicial).map(([k, v]) => [Number(k), { ...v }]));
  let proximo = 900;
  const json = (corpo: unknown, status = 200): RotaResposta => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) });
  const filhos = (pai: number) => [...ged].filter(([, n]) => n.pai === pai).sort((a, b) => a[1].descricao.localeCompare(b[1].descricao));
  const caminho = (id: number): Array<{ id: number; description: string }> => {
    const passos: Array<{ id: number; description: string }> = [];
    for (let atual: number | undefined = id; atual !== undefined && atual !== 0; atual = ged.get(atual)?.pai) passos.unshift({ id: atual, description: ged.get(atual)!.descricao });
    return [{ id: 0, description: 'Raiz' }, ...passos];
  };

  const rotas: Record<string, RotaResposta | ((req: Requisicao) => RotaResposta)> = {
    '/portal/api/servlet/login.do': { headers: { 'set-cookie': 'JSESSIONID=sessao; Path=/' }, body: '' },
    [`${CM}/documents/maxUploadSize`]: json({ maxUploadSize: 1000 }),
    '/webdesk/ECMDocumentService': (req) => {
      if (req.method === 'GET') return { headers: { 'content-type': 'text/xml' }, body: WSDL_DOC };
      const id = Number(/<item>(\d+)<\/item>/.exec(req.body)?.[1]);
      const destino = Number(/<destFolderId>(\d+)<\/destFolderId>/.exec(req.body)?.[1]);
      if (!opcoes.ignorar) ged.get(id)!.pai = destino;
      return { headers: { 'content-type': 'text/xml' }, body: `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><ns1:moveDocumentResponse xmlns:ns1="http://ws.dm.ecm.technology.totvs.com/"><result>ok</result></ns1:moveDocumentResponse></soap:Body></soap:Envelope>` };
    },
    '/api/public/ecm/dataset/datasets': (req) => {
      const pedido = JSON.parse(req.body) as { constraints: Array<{ _field: string; _initialValue: string }> };
      const padrao = pedido.constraints.find((c) => c._field === 'documentDescription')!._initialValue.replace(/%/g, '').toLowerCase();
      const values = [...ged].filter(([, n]) => n.descricao.toLowerCase().includes(padrao)).map(([id, n]) => ({ 'documentPK.documentId': id, documentDescription: n.descricao, documentType: n.tipo, parentDocumentId: n.pai, phisicalFile: n.arquivo ?? '' }));
      return json({ content: { columns: ['documentPK.documentId', 'documentDescription', 'documentType', 'parentDocumentId', 'phisicalFile'], values } });
    },
  };

  const rotasDoId = (id: number) => {
    rotas[`${CM}/documents/${id}`] = (req) => {
      const n = ged.get(id);
      if (!n) return json({ code: 'DocumentNotFoundException', message: '' }, 404);
      if (req.method === 'DELETE') { if (!opcoes.ignorar) ged.delete(id); return { status: 204 }; }
      return json({ companyId: 1, id, version: 1000, type: n.tipo === '1' ? 'Folder' : 'FileDocument', description: n.descricao, parentId: n.pai });
    };
    rotas[`/api/public/ecm/document/activedocument/${id}`] = () => {
      const n = ged.get(id);
      if (!n) return json({ content: 'ERROR', message: { message: 'Ops, algo deu errado!', errorCode: 'EJBException' } }, 500);
      return json({ content: { id, version: 1000, type: n.tipo, description: n.descricao, parentId: n.pai, phisicalFile: n.arquivo ?? '', publisherName: 'Fulano', phisicalFileSize: n.conteudo ? n.conteudo.length / 1048576 : 0, lastModifiedDate: '2026-11-20', fileURL: 'https://x/volume/stream/token' }, message: null });
    };
    rotas[`${CM}/folders/0/${id}`] = () => (ged.has(id) ? json(caminho(id)) : { status: 500, headers: { 'content-type': 'text/plain' }, body: '{Documento inexistente ou permissão insuficiente.}' });
    rotas[`${CM}/folders/${id}/documents`] = (req) => listar(id, req);
    rotas[`${CM}/documents/${id}/stream`] = () => {
      const n = ged.get(id);
      if (!n?.conteudo) return json({ code: 'NoSuchFileException', message: '' }, 500);
      // O nome em UTF-8 cru no cabeçalho, como alguns servidores mandam: o fetch lê latin1.
      const nome = Buffer.from(n.arquivo ?? n.descricao, 'utf8').toString('latin1');
      return { headers: { 'content-type': 'image/png', 'content-disposition': `attachment; filename="${nome}"` }, body: n.conteudo };
    };
    rotas[`${CM}/documents/${id}/description`] = (req) => {
      if (!opcoes.ignorar) ged.get(id)!.descricao = (JSON.parse(req.body) as { alias: string }).alias;
      return json({ content: 'OK' });
    };
    rotas[`${CM}/folders/${id}`] = (req) => {
      const novo = proximo++;
      if (!opcoes.ignorar) { ged.set(novo, { descricao: (JSON.parse(req.body) as { alias: string }).alias, tipo: '1', pai: id }); rotasDoId(novo); }
      return json({ documentId: novo, documentDescription: 'x' });
    };
  };
  const listar = (pasta: number, req: Requisicao): RotaResposta => {
    const q = new URL(req.url, 'http://x').searchParams;
    if (!q.get('order')) return json({ code: 'IndexOutOfBoundsException', message: '' }, 500);
    const pagina = Number(q.get('page') ?? 1), tamanho = Number(q.get('pageSize') ?? 10);
    const todos = filhos(pasta);
    if (q.get('order')!.startsWith('-')) todos.reverse();
    const invdata = todos.slice((pagina - 1) * tamanho, pagina * tamanho).map(([id, n]) => ({ documentId: id, documentDescription: n.descricao, documentType: n.tipo, version: 1000, parentDocumentId: n.pai, physicalFileName: n.arquivo ?? '', size: 0.01, lastModifiedDate: 1_700_000_000_000 }));
    // Os totais mentem como no servidor real: não dá para paginar por eles.
    return json({ totalpages: pagina, totalrecords: String(pagina * 3), currpage: pagina, invdata });
  };
  rotas[`${CM}/folders/0/documents`] = (req) => listar(0, req);
  // Os ids que existem, os que as escritas vão criar e um que não existe.
  for (const id of [...ged.keys(), ...Array.from({ length: 20 }, (_, i) => 900 + i), 777]) rotasDoId(id);
  const rotaDeEnvio = (nome: string, pasta: number) => {
    rotas[`${CM}/documents/upload/${encodeURIComponent(nome)}/${pasta}/publish`] = (req) => {
      if (opcoes.falharEnvio) return json({ code: 'UploadException', message: 'sem espaço no volume' }, 500);
      const novo = proximo++;
      const conteudo = /\r\n\r\n([\s\S]*?)\r\n--/.exec(req.body)?.[1] ?? '';
      if (!opcoes.ignorar) ged.set(novo, { descricao: nome, tipo: '2', pai: pasta, arquivo: nome, conteudo });
      return json({ documentId: novo, documentDescription: nome });
    };
  };

  const fluig = await fakeFluig(rotas);
  return { ged, fluig, rotaDeEnvio };
}

const ARVORE: Record<number, No> = {
  10: { descricao: 'Contratos', tipo: '1', pai: 0 },
  20: { descricao: '2026', tipo: '1', pai: 10 },
  30: { descricao: 'Vazia', tipo: '1', pai: 0 },
  101: { descricao: 'Contrato Locação', tipo: '2', pai: 20, arquivo: 'contrato locação.pdf', conteudo: '%PDF-1.4 de mentira' },
  102: { descricao: 'Aditivo Locação', tipo: '2', pai: 20, arquivo: 'aditivo.pdf', conteudo: '%PDF aditivo' },
  103: { descricao: 'Locação anexada', tipo: '7', pai: -1, arquivo: 'anexo.pdf', conteudo: 'x' },
  104: { descricao: 'Formulário de locação', tipo: '4', pai: 10 },
};

function opcoes(url: string, prod = false, prompt = async () => 'segredo'): OpcoesDocumento {
  const u = new URL(url);
  const server: Server = { host: u.hostname, port: Number(u.port), ssl: false, username: 'admin', companyId: 1, userCode: 'admin', passwordEnv: 'X', ...(prod ? { prod: true } : {}) };
  return { server, senha: 'segredo', prompt };
}

const escritas = (reqs: Requisicao[]) => reqs.filter((r) => r.method !== 'GET' && !r.url.startsWith('/portal/') && !r.url.startsWith('/api/public/ecm/dataset'));

test('ordem: obrigatória no servidor, então sempre vai uma; campo desconhecido é recusado antes de sair (o servidor daria 500)', () => {
  assert.equal(ordemValida(undefined), 'documentDescription');
  assert.equal(ordemValida('-data'), '-lastModifiedDate');
  assert.equal(ordemValida('size'), 'size');
  assert.throws(() => ordemValida('bogus'), comCodigo(2));
});

test('ls: pagina até a página curta (os totais do servidor mentem) e manda sempre o order', async () => {
  const muitos: Record<number, No> = { ...ARVORE };
  for (let i = 0; i < 150; i++) muitos[2000 + i] = { descricao: `doc ${String(i).padStart(3, '0')}`, tipo: '2', pai: 30 };
  const { fluig } = await gedDeMentira(muitos);
  try {
    const r = await listarDocumentos(opcoes(fluig.url), 30);
    assert.equal(r.itens.length, 150);
    assert.equal(r.caminho, '/Vazia');
    const pedidos = fluig.requests.filter((q) => q.url.startsWith(`${CM}/folders/30/documents`));
    assert.equal(pedidos.length, 2);
    assert.ok(pedidos.every((q) => /[?&]order=documentDescription/.test(q.url)));

    const raiz = await listarDocumentos(opcoes(fluig.url), 0, 'nome');
    assert.deepEqual(raiz.itens.map((i) => i.id), [10, 30]);
    assert.equal(raiz.caminho, '/');
  } finally {
    await fluig.close();
  }
});

test('ls: pasta que não existe é "não encontrado" (a listagem viria vazia), e documento não é pasta', async () => {
  const { fluig } = await gedDeMentira(ARVORE);
  try {
    await assert.rejects(listarDocumentos(opcoes(fluig.url), 777), comCodigo(3));
    await assert.rejects(listarDocumentos(opcoes(fluig.url), 101), /é documento, não pasta/);
    await assert.rejects(listarDocumentos(opcoes(fluig.url), 10, 'bogus'), comCodigo(2));
  } finally {
    await fluig.close();
  }
});

test('show e path: a pasta onde o item está e o caminho desde a raiz', async () => {
  const { fluig } = await gedDeMentira(ARVORE);
  try {
    const r = await verDocumento(opcoes(fluig.url), 101);
    assert.equal(r.item.tipo, '2');
    assert.equal(r.item.pastaPai, 20);
    assert.equal(r.item.arquivo, 'contrato locação.pdf');
    assert.deepEqual(r.caminho.map((p) => p.id), [0, 10, 20, 101]);
    assert.deepEqual((await caminhoDoDocumento(opcoes(fluig.url), 20)).map((p) => p.descricao), ['Raiz', 'Contratos', '2026']);
    await assert.rejects(caminhoDoDocumento(opcoes(fluig.url), 777), comCodigo(3));
    await assert.rejects(verDocumento(opcoes(fluig.url), 777), comCodigo(3));
  } finally {
    await fluig.close();
  }
});

test('find: uma consulta ao dataset document com LIKE e sqlLimit, sem anexos de solicitação, e um caminho por pasta', async () => {
  const { fluig } = await gedDeMentira(ARVORE);
  try {
    const achados = await procurarDocumentos(opcoes(fluig.url), 'locação', 20);
    const pedido = JSON.parse(fluig.requests.find((q) => q.url === '/api/public/ecm/dataset/datasets')!.body) as { name: string; constraints: Array<{ _field: string; _initialValue: string; _type: number; _likeSearch: boolean }> };
    assert.equal(pedido.name, 'document');
    const por = (campo: string) => pedido.constraints.find((c) => c._field === campo)!;
    assert.deepEqual([por('documentDescription')._initialValue, por('documentDescription')._likeSearch], ['%locação%', true]);
    assert.equal(por('sqlLimit')._initialValue, '20');
    assert.deepEqual([por('documentType')._initialValue, por('documentType')._type], ['7', 3]);
    // O fake não filtra pelo tipo; o que importa é o pedido. As duas da pasta 20 custam um breadcrumb só.
    assert.equal(achados.find((a) => a.id === 101)!.pasta, '/Contratos/2026');
    assert.equal(achados.find((a) => a.id === 103)!.pasta, '(anexo de processo, fora das pastas)');
    assert.equal(fluig.requests.filter((q) => q.url === `${CM}/folders/0/20`).length, 1);

    await procurarDocumentos(opcoes(fluig.url), 'x', 5, true);
    const comAnexos = JSON.parse(fluig.requests.filter((q) => q.url === '/api/public/ecm/dataset/datasets').at(-1)!.body) as { constraints: Array<{ _field: string }> };
    assert.ok(!comAnexos.constraints.some((c) => c._field === 'documentType'));
  } finally {
    await fluig.close();
  }
});

test('Content-Disposition: aspas, RFC 5987 e UTF-8 lido como latin1', () => {
  assert.equal(nomeDoContentDisposition('attachment; filename="Solicitação.rptdesign"'), 'Solicitação.rptdesign');
  assert.equal(nomeDoContentDisposition(`attachment; filename="${Buffer.from('Solicitação.rptdesign', 'utf8').toString('latin1')}"`), 'Solicitação.rptdesign');
  assert.equal(nomeDoContentDisposition("attachment; filename=x.bin; filename*=UTF-8''relat%C3%B3rio%20final.pdf"), 'relatório final.pdf');
  assert.equal(nomeDoContentDisposition('inline'), undefined);
  assert.equal(nomeSeguro('../../etc/passwd', 1), 'passwd');
  assert.equal(nomeSeguro('a:b?.pdf', 1), 'a_b_.pdf');
  assert.equal(nomeSeguro('..', 7), 'documento-7');
});

test('download: o nome vem do Content-Disposition, não do Content-Type (que diz image/png), e não sobrescreve sem --force', async () => {
  const { fluig } = await gedDeMentira(ARVORE);
  const pasta = mkdtempSync(join(tmpdir(), 'fluigctl-ged-'));
  try {
    const r = await baixarDocumento(opcoes(fluig.url), 101, pasta);
    assert.equal(r.arquivo, join(pasta, 'contrato locação.pdf'));
    assert.equal(readFileSync(r.arquivo, 'utf8'), '%PDF-1.4 de mentira');
    await assert.rejects(baixarDocumento(opcoes(fluig.url), 101, pasta), comCodigo(6));
    assert.equal((await baixarDocumento(opcoes(fluig.url), 101, pasta, true)).bytes, 19);

    const comOutroNome = await baixarDocumento(opcoes(fluig.url), 102, join(pasta, 'aditivo.png'));
    assert.match(comOutroNome.aviso ?? '', /chama o arquivo de "aditivo.pdf"/);
    writeFileSync(join(pasta, 'ocupado.pdf'), 'meu');
    const antes = fluig.requests.length;
    await assert.rejects(baixarDocumento(opcoes(fluig.url), 102, join(pasta, 'ocupado.pdf')), comCodigo(6));
    assert.ok(!fluig.requests.slice(antes).some((q) => q.url.endsWith('/stream')), 'recusa antes de baixar');
    assert.equal(readFileSync(join(pasta, 'ocupado.pdf'), 'utf8'), 'meu');

    await assert.rejects(baixarDocumento(opcoes(fluig.url), 10, pasta), /é pasta/);
    await assert.rejects(baixarDocumento(opcoes(fluig.url), 104, pasta), /não tem arquivo/);
  } finally {
    await fluig.close();
  }
});

test('upload: dry-run não envia; envia numa chamada, aplica a descrição e confere; repetido é recusado', async () => {
  const { fluig, ged, rotaDeEnvio } = await gedDeMentira(ARVORE);
  const pasta = mkdtempSync(join(tmpdir(), 'fluigctl-ged-'));
  const arquivo = join(pasta, 'termo.pdf');
  writeFileSync(arquivo, 'conteúdo do termo');
  rotaDeEnvio('termo.pdf', 20);
  try {
    const simulado = await enviarDocumento(opcoes(fluig.url), arquivo, 20, 'Termo assinado', true);
    assert.deepEqual(simulado, { descricao: 'Termo assinado', pasta: 20, bytes: Buffer.byteLength('conteúdo do termo'), enviado: false });
    assert.deepEqual(escritas(fluig.requests), []);

    const r = await enviarDocumento(opcoes(fluig.url), arquivo, 20, 'Termo assinado');
    assert.equal(r.enviado, true);
    assert.equal(ged.get(r.id!)!.descricao, 'Termo assinado');
    assert.equal(ged.get(r.id!)!.pai, 20);
    const envio = fluig.requests.find((q) => q.url.includes('/documents/upload/'))!;
    assert.equal(envio.method, 'POST');
    assert.match(String(envio.headers['content-type']), /multipart\/form-data/);
    assert.match(envio.body, /name="file"; filename="termo.pdf"/);
    assert.match(envio.body, /conteúdo do termo/);

    await assert.rejects(enviarDocumento(opcoes(fluig.url), arquivo, 20, 'Termo assinado'), /já existe "Termo assinado"/);
    await assert.rejects(enviarDocumento(opcoes(fluig.url), join(pasta, 'nao-existe.pdf'), 20), comCodigo(3));
    await assert.rejects(enviarDocumento(opcoes(fluig.url), arquivo, 101), comCodigo(6));
    writeFileSync(join(pasta, 'grande.bin'), Buffer.alloc(2000));
    await assert.rejects(enviarDocumento(opcoes(fluig.url), join(pasta, 'grande.bin'), 20), /aceita até 1000/);
  } finally {
    await fluig.close();
  }
});

test('upload: erro do servidor é código 7, e em produção sem a senha certa nada sai', async () => {
  const { fluig, rotaDeEnvio } = await gedDeMentira(ARVORE, { falharEnvio: true });
  const pasta = mkdtempSync(join(tmpdir(), 'fluigctl-ged-'));
  const arquivo = join(pasta, 'termo.pdf');
  writeFileSync(arquivo, 'x');
  rotaDeEnvio('termo.pdf', 20);
  try {
    await assert.rejects(enviarDocumento(opcoes(fluig.url), arquivo, 20), (e: unknown) => comCodigo(7)(e) && /sem espaço no volume/.test((e as Error).message));
    const antes = fluig.requests.length;
    await assert.rejects(enviarDocumento(opcoes(fluig.url, true, async () => 'errada'), arquivo, 20), comCodigo(5));
    assert.deepEqual(escritas(fluig.requests.slice(antes)), []);
  } finally {
    await fluig.close();
  }
});

test('mkdir: idempotente, dry-run não cria, e criar é conferido na listagem', async () => {
  const { fluig, ged } = await gedDeMentira(ARVORE);
  try {
    assert.deepEqual(await criarPastaNoGed(opcoes(fluig.url), '2026', 10), { id: 20, criada: false, jaExistia: true });
    assert.deepEqual(await criarPastaNoGed(opcoes(fluig.url), '2027', 10, true), { criada: false, jaExistia: false });
    assert.deepEqual(escritas(fluig.requests), []);
    const r = await criarPastaNoGed(opcoes(fluig.url), '2027', 10);
    assert.equal(r.criada, true);
    assert.deepEqual(ged.get(r.id!), { descricao: '2027', tipo: '1', pai: 10 });
    assert.deepEqual(JSON.parse(fluig.requests.find((q) => q.method === 'POST' && q.url === `${CM}/folders/10`)!.body), { alias: '2027' });
  } finally {
    await fluig.close();
  }
  const surdo = await gedDeMentira(ARVORE, { ignorar: true });
  try {
    await assert.rejects(criarPastaNoGed(opcoes(surdo.fluig.url), 'Nova', 10), comCodigo(7));
  } finally {
    await surdo.fluig.close();
  }
});

test('move: pelo SOAP moveDocument, conferido relendo a pasta; dentro de si mesma é recusado', async () => {
  const { fluig, ged } = await gedDeMentira(ARVORE);
  try {
    assert.equal((await moverDocumento(opcoes(fluig.url), 101, 20)).jaEstava, true);
    assert.equal((await moverDocumento(opcoes(fluig.url), 101, 30, true)).movido, false);
    assert.deepEqual(escritas(fluig.requests), []);
    const r = await moverDocumento(opcoes(fluig.url), 101, 30);
    assert.deepEqual([r.de, r.para, r.movido], [20, 30, true]);
    assert.equal(ged.get(101)!.pai, 30);
    const soap = fluig.requests.find((q) => q.method === 'POST' && q.url.startsWith('/webdesk/ECMDocumentService'))!.body;
    assert.match(soap, /<documentIds><item>101<\/item><\/documentIds>/);
    assert.match(soap, /<destFolderId>30<\/destFolderId>/);
    assert.match(soap, /<colleagueId>admin<\/colleagueId>/);
    await assert.rejects(moverDocumento(opcoes(fluig.url), 10, 20), /dentro dela mesma/);
    await assert.rejects(moverDocumento(opcoes(fluig.url), 102, 101), /não pasta/);
  } finally {
    await fluig.close();
  }
  const surdo = await gedDeMentira(ARVORE, { ignorar: true });
  try {
    await assert.rejects(moverDocumento(opcoes(surdo.fluig.url), 101, 30), (e: unknown) => comCodigo(7)(e) && /continua na pasta 20/.test((e as Error).message));
  } finally {
    await surdo.fluig.close();
  }
});

test('delete: pasta com conteúdo pede --force, formulário e anexo de solicitação não, e apagar é conferido', async () => {
  const { fluig, ged } = await gedDeMentira(ARVORE);
  try {
    await assert.rejects(apagarDocumento(opcoes(fluig.url), 20), /tem 2 item\(ns\)/);
    await assert.rejects(apagarDocumento(opcoes(fluig.url), 104, true), /é um formulário/);
    await assert.rejects(apagarDocumento(opcoes(fluig.url), 103, true), /anexo de uma solicitação/);
    await assert.rejects(apagarDocumento(opcoes(fluig.url), 0), comCodigo(2));
    assert.equal((await apagarDocumento(opcoes(fluig.url), 102, false, true)).apagado, false);
    assert.deepEqual(escritas(fluig.requests), []);
    assert.equal((await apagarDocumento(opcoes(fluig.url), 102)).apagado, true);
    assert.equal(ged.has(102), false);
    assert.equal((await apagarDocumento(opcoes(fluig.url), 20, true)).conteudo, 1);
    await assert.rejects(apagarDocumento(opcoes(fluig.url), 102), comCodigo(3));
  } finally {
    await fluig.close();
  }
  const surdo = await gedDeMentira(ARVORE, { ignorar: true });
  try {
    await assert.rejects(apagarDocumento(opcoes(surdo.fluig.url), 101), /continua na pasta 20/);
  } finally {
    await surdo.fluig.close();
  }
});

test('diário: as escritas do GED contam como escrita no servidor (o agente propõe em produção) e o download como arquivo', () => {
  for (const c of ['document upload', 'document mkdir', 'document move', 'document delete']) assert.equal(efeitoDoComando(c), 'servidor', c);
  assert.equal(efeitoDoComando('document download'), 'arquivos');
  for (const c of ['document ls', 'document show', 'document path', 'document find']) assert.equal(efeitoDoComando(c), 'leitura', c);
  assert.ok(existsSync(new URL('./fixtures/wsdl/ECMDocumentService.wsdl', import.meta.url)));
});
