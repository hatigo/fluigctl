import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server as HttpServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { arquivosDeSentenca, formatarListaSentencas, pullSentenca, pushSentencas } from '../src/commands/sentence.js';
import { addRm } from '../src/rm/config.js';
import { criarClienteRm, filtroSql } from '../src/rm/dataserver.js';
import { decodificarXml, linhasDaTabela } from '../src/rm/sentenca.js';

const SENHA = 'segredo-que-nao-pode-vazar';
const USUARIO = 'integracao.teste';

interface Fake {
  url: string;
  guardadas: Map<string, string>;
  chamadas: Array<{ operacao: string; contexto: string; dataServer: string }>;
  fechar(): Promise<void>;
  comportamento: { saveResposta?: string; alterarAoGravar?: (xml: string) => string; status?: number };
}

const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function subirFake(): Promise<Fake> {
  const guardadas = new Map<string, string>();
  const chamadas: Fake['chamadas'] = [];
  const comportamento: Fake['comportamento'] = {};

  const servidor: HttpServer = createServer((req, res) => {
    const pedacos: Buffer[] = [];
    req.on('data', (c: Buffer) => pedacos.push(c));
    req.on('end', () => {
      const corpo = Buffer.concat(pedacos).toString('utf8');
      const esperado = `Basic ${Buffer.from(`${USUARIO}:${SENHA}`).toString('base64')}`;
      if (req.headers.authorization !== esperado || comportamento.status === 401) {
        res.writeHead(401).end('nao autorizado');
        return;
      }
      if (req.url !== '/wsDataServer') {
        res.writeHead(404).end();
        return;
      }
      const operacao = /<tot:(ReadView|ReadRecord|SaveRecord)>/.exec(corpo)![1]!;
      const pega = (tag: string): string => decodificarXml(new RegExp(`<tot:${tag}>([\\s\\S]*?)</tot:${tag}>`).exec(corpo)?.[1] ?? '');
      chamadas.push({ operacao, contexto: pega('Contexto'), dataServer: pega('DataServerName') });

      const resposta = (conteudo: string): void => {
        res.writeHead(200, { 'Content-Type': 'text/xml' });
        res.end(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><${operacao}Response xmlns="http://www.totvs.com/"><${operacao}Result>${esc(conteudo)}</${operacao}Result></${operacao}Response></s:Body></s:Envelope>`);
      };

      if (operacao === 'ReadRecord') {
        resposta(guardadas.get(pega('PrimaryKey')) ?? '');
      } else if (operacao === 'ReadView') {
        const filtro = pega('Filtro');
        const codigo = /CODSENTENCA='([^']+)'/.exec(filtro)?.[1];
        const prefixo = /CODSENTENCA LIKE '([^%]+)%'/.exec(filtro)?.[1]?.replace(/\[_\]/g, '_');
        const linhas = [...guardadas.values()]
          .filter((xml) => {
            const c = /<CODSENTENCA>([^<]+)<\/CODSENTENCA>/.exec(xml)![1]!;
            return (codigo === undefined || c === codigo) && (prefixo === undefined || c.startsWith(prefixo));
          })
          .map((xml) => {
            const g = linhasDaTabela(xml, 'GConsSql')[0]!;
            return `<GConsSql><CODCOLIGADA>${g['CODCOLIGADA']}</CODCOLIGADA><APLICACAO>${g['APLICACAO']}</APLICACAO><CODSENTENCA>${g['CODSENTENCA']}</CODSENTENCA><TITULO>${esc(g['TITULO'] ?? '')}</TITULO></GConsSql>`;
          });
        resposta(`<GlbConsSql>${linhas.join('')}</GlbConsSql>`);
      } else {
        let xml = pega('XML');
        if (comportamento.saveResposta !== undefined) {
          resposta(comportamento.saveResposta);
          return;
        }
        if (comportamento.alterarAoGravar) xml = comportamento.alterarAoGravar(xml);
        const g = linhasDaTabela(xml, 'GConsSql')[0]!;
        guardadas.set(`${g['CODCOLIGADA']};${g['APLICACAO']};${g['CODSENTENCA']}`, xml);
        resposta(`${g['CODCOLIGADA']};${g['APLICACAO']};${g['CODSENTENCA']}`);
      }
    });
  });

  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  const porta = (servidor.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${porta}/wsDataServer`,
    guardadas,
    chamadas,
    comportamento,
    fechar: () => new Promise<void>((ok) => servidor.close(() => ok())),
  };
}

const ARQUIVO = (sql = 'SELECT CODCCUSTO FROM MPRJ (NOLOCK) WHERE CODCOLIGADA = :PAR_CODCOLIGADA') =>
  `-- codigo: 00.00064.STG\n-- titulo: Minutas - centro de custo do projeto\n-- param: PAR_CODCOLIGADA System.Int16\n-- campo: CODCCUSTO System.String\n\n${sql}\n`;

function preparar(arquivos: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'sentencas-'));
  for (const [nome, conteudo] of Object.entries(arquivos)) writeFileSync(join(dir, nome), conteudo);
  return dir;
}

async function comFake(fn: (f: Fake, rm: ReturnType<typeof montarRm>) => Promise<void>): Promise<void> {
  const fake = await subirFake();
  try {
    await fn(fake, montarRm(fake.url));
  } finally {
    await fake.fechar();
  }
}

function montarRm(url: string, prod = false) {
  return addRm({ version: 1, rms: {} }, 'teste', { url, username: USUARIO, ...(prod ? { prod: true } : {}) }).rms['teste']!;
}

const semPrompt = async (): Promise<string> => {
  throw new Error('sem terminal');
};

test('criar exige --create: sem ele, nada é enviado e a mensagem diz o que fazer', async () => {
  await comFake(async (fake, rm) => {
    const dir = preparar({ '00.00064.STG.sql': ARQUIVO() });
    await assert.rejects(
      pushSentencas({ rm, senha: SENHA, cliente: criarClienteRm(rm, SENHA), caminho: dir, prompt: semPrompt }),
      (e: Error & { codigo?: number }) => /00\.00064\.STG não existe.*--create.*Nada foi enviado/.test(e.message) && e.codigo === 6,
    );
    assert.equal(fake.guardadas.size, 0);
    assert.ok(!fake.chamadas.some((c) => c.operacao === 'SaveRecord'));
  });
});

test('dry-run mostra o que seria feito e não grava', async () => {
  await comFake(async (fake, rm) => {
    const dir = preparar({ 'a.sql': ARQUIVO() });
    const r = await pushSentencas({ rm, senha: SENHA, cliente: criarClienteRm(rm, SENHA), caminho: dir, create: true, dryRun: true, prompt: semPrompt });
    assert.deepEqual(r.map((x) => [x.codigo, x.acao]), [['00.00064.STG', 'create']]);
    assert.equal(fake.guardadas.size, 0);
    assert.ok(!fake.chamadas.some((c) => c.operacao === 'SaveRecord'));
  });
});

test('cria, confere no RM e, repetido, não envia de novo', async () => {
  await comFake(async (fake, rm) => {
    const dir = preparar({ '00.00064.STG.sql': ARQUIVO() });
    const cliente = criarClienteRm(rm, SENHA);

    const r1 = await pushSentencas({ rm, senha: SENHA, cliente, caminho: dir, create: true, prompt: semPrompt });
    assert.deepEqual(r1.map((x) => [x.acao, x.conferido]), [['create', true]]);
    assert.equal(fake.guardadas.size, 1);
    const gravou = fake.chamadas.find((c) => c.operacao === 'SaveRecord')!;
    assert.equal(gravou.dataServer, 'GlbConsSqlData');
    assert.equal(gravou.contexto, `CODCOLIGADA=0;CODSISTEMA=T;CODUSUARIO=${USUARIO}`);

    const gravacoes = fake.chamadas.filter((c) => c.operacao === 'SaveRecord').length;
    const r2 = await pushSentencas({ rm, senha: SENHA, cliente, caminho: dir, prompt: semPrompt });
    assert.deepEqual(r2.map((x) => x.acao), ['igual']);
    assert.equal(fake.chamadas.filter((c) => c.operacao === 'SaveRecord').length, gravacoes);
  });
});

test('atualiza guardando a versão anterior e preservando o que o fluigctl não edita', async () => {
  await comFake(async (fake, rm) => {
    const dir = preparar({ 'a.sql': ARQUIVO() });
    const cliente = criarClienteRm(rm, SENHA);
    await pushSentencas({ rm, senha: SENHA, cliente, caminho: dir, create: true, prompt: semPrompt });

    const chave = '0;T;00.00064.STG';
    fake.guardadas.set(chave, fake.guardadas.get(chave)!.replace('</SEMSEGESTENDIDA>', '</SEMSEGESTENDIDA>\n    <IDGRUPO>7</IDGRUPO>'));

    writeFileSync(join(dir, 'a.sql'), ARQUIVO('SELECT CODCCUSTO, NOME FROM MPRJ (NOLOCK) WHERE CODCOLIGADA = :PAR_CODCOLIGADA'));
    const guardados: string[] = [];
    const r = await pushSentencas({
      rm, senha: SENHA, cliente, caminho: dir, prompt: semPrompt,
      salvarBackup: (codigo, xml) => { guardados.push(xml); return `/backup/${codigo}.xml`; },
    });
    assert.deepEqual(r.map((x) => [x.acao, x.diferencas, x.backup, x.conferido]), [['update', ['SQL'], '/backup/00.00064.STG.xml', true]]);
    assert.match(guardados[0]!, /<SENTENCA>SELECT CODCCUSTO FROM MPRJ/);
    assert.match(fake.guardadas.get(chave)!, /<IDGRUPO>7<\/IDGRUPO>/);
    assert.match(fake.guardadas.get(chave)!, /<GConsSqlCampos>/);
  });
});

test('em RM de produção sem terminal nada é enviado', async () => {
  await comFake(async (fake) => {
    const rm = montarRm(fake.url, true);
    const dir = preparar({ 'a.sql': ARQUIVO() });
    await assert.rejects(
      pushSentencas({ rm, senha: SENHA, cliente: criarClienteRm(rm, SENHA), caminho: dir, create: true, prompt: semPrompt }),
      (e: Error & { codigo?: number }) => e.codigo === 5,
    );
    assert.equal(fake.guardadas.size, 0);
  });
});

test('arquivo inválido numa pasta impede qualquer envio, inclusive dos válidos', async () => {
  await comFake(async (fake, rm) => {
    const dir = preparar({ 'a.sql': ARQUIVO(), 'b.sql': '-- titulo: sem codigo\n\nSELECT 1' });
    await assert.rejects(pushSentencas({ rm, senha: SENHA, cliente: criarClienteRm(rm, SENHA), caminho: dir, create: true, prompt: semPrompt }), /b\.sql.*falta o cabeçalho "-- codigo:/);
    assert.equal(fake.chamadas.length, 0);
  });
});

test('o mesmo código em dois arquivos é recusado', async () => {
  await comFake(async (fake, rm) => {
    const dir = preparar({ 'a.sql': ARQUIVO(), 'b.sql': ARQUIVO() });
    await assert.rejects(pushSentencas({ rm, senha: SENHA, cliente: criarClienteRm(rm, SENHA), caminho: dir, create: true, prompt: semPrompt }), /aparece em mais de um arquivo/);
    assert.equal(fake.chamadas.length, 0);
  });
});

test('o RM que responde sem confirmar a chave vira erro, com a mensagem dele', async () => {
  await comFake(async (fake, rm) => {
    fake.comportamento.saveResposta = 'Erro: coluna inexistente';
    const dir = preparar({ 'a.sql': ARQUIVO() });
    await assert.rejects(
      pushSentencas({ rm, senha: SENHA, cliente: criarClienteRm(rm, SENHA), caminho: dir, create: true, prompt: semPrompt }),
      (e: Error & { codigo?: number }) => /não confirmou a gravação: Erro: coluna inexistente/.test(e.message) && e.codigo === 7,
    );
  });
});

test('o RM que grava diferente do arquivo é apontado, e as demais sentenças não seguem', async () => {
  await comFake(async (fake, rm) => {
    fake.comportamento.alterarAoGravar = (xml) => xml.replace('FROM MPRJ', 'FROM OUTRA');
    const dir = preparar({ 'a.sql': ARQUIVO(), 'b.sql': ARQUIVO().replace('00.00064', '00.00065') });
    const cliente = criarClienteRm(rm, SENHA);
    await assert.rejects(
      pushSentencas({ rm, senha: SENHA, cliente, caminho: dir, create: true, prompt: semPrompt }),
      (e: Error & { codigo?: number }) => /00\.00064\.STG.*difere do arquivo \(SQL\).*As demais sentenças não foram enviadas/.test(e.message) && e.codigo === 7,
    );
    assert.equal(fake.guardadas.size, 1);
  });
});

test('credencial recusada vira erro de credencial sem expor a senha', async () => {
  await comFake(async (_fake, rm) => {
    const cliente = criarClienteRm(rm, 'senha-errada-xyz');
    await assert.rejects(cliente.listar({ prefixo: '00.' }), (e: Error & { codigo?: number }) => {
      assert.equal(e.codigo, 4);
      assert.doesNotMatch(e.message, /senha-errada-xyz|segredo/);
      return /recusou a autenticação/.test(e.message);
    });
  });
});

test('RM fora do ar vira mensagem sobre URL e VPN, sem a senha', async () => {
  const rm = montarRm('http://127.0.0.1:1/wsDataServer');
  await assert.rejects(criarClienteRm(rm, SENHA).listar({}), (e: Error & { codigo?: number }) => {
    assert.match(e.message, /não foi possível falar com o wsDataServer.*VPN/);
    assert.doesNotMatch(e.message, new RegExp(SENHA));
    return e.codigo === 7;
  });
});

test('pull grava o arquivo no formato do push; sem --overwrite não sobrescreve', async () => {
  await comFake(async (_fake, rm) => {
    const dir = preparar({ 'a.sql': ARQUIVO() });
    const cliente = criarClienteRm(rm, SENHA);
    await pushSentencas({ rm, senha: SENHA, cliente, caminho: dir, create: true, prompt: semPrompt });

    const saida = mkdtempSync(join(tmpdir(), 'pull-'));
    const r = await pullSentenca({ cliente, codigo: '00.00064.STG', coligada: 0, aplicacao: 'T', pasta: saida });
    assert.equal(r.arquivo, join(saida, '00.00064.STG.sql'));
    const texto = readFileSync(r.arquivo!, 'utf8');
    assert.match(texto, /^-- codigo: 00\.00064\.STG\n-- titulo: Minutas - centro de custo do projeto\n/);
    assert.match(texto, /-- param: PAR_CODCOLIGADA System\.Int16/);

    const dry = await pushSentencas({ rm, senha: SENHA, cliente, caminho: r.arquivo!, dryRun: true, prompt: semPrompt });
    assert.deepEqual(dry.map((x) => x.acao), ['igual']);

    await assert.rejects(pullSentenca({ cliente, codigo: '00.00064.STG', coligada: 0, aplicacao: 'T', pasta: saida }), /já existe.*--overwrite/);
    await pullSentenca({ cliente, codigo: '00.00064.STG', coligada: 0, aplicacao: 'T', pasta: saida, overwrite: true });
    await assert.rejects(pullSentenca({ cliente, codigo: '00.99999.STG', coligada: 0, aplicacao: 'T', pasta: saida }), (e: Error & { codigo?: number }) => /não existe no RM/.test(e.message) && e.codigo === 6);
    assert.ok(!existsSync(join(saida, '00.99999.STG.sql')));
  });
});

test('a listagem aplica prefixo e mostra código, coligada, aplicação e título', async () => {
  await comFake(async (_fake, rm) => {
    const dir = preparar({ 'a.sql': ARQUIVO(), 'b.sql': ARQUIVO().replace('00.00064', '00.00065').replace('centro de custo do projeto', 'outro') });
    const cliente = criarClienteRm(rm, SENHA);
    await pushSentencas({ rm, senha: SENHA, cliente, caminho: dir, create: true, prompt: semPrompt });
    const todas = await cliente.listar({ prefixo: '00.0006' });
    assert.equal(todas.length, 2);
    assert.equal((await cliente.listar({ codigo: '00.00065.STG' })).length, 1);
    assert.match(formatarListaSentencas(todas), /00\.00064\.STG {2}col 0 {4}T {2}Minutas - centro de custo do projeto\n00\.00065\.STG/);
  });
});

test('o filtro do catálogo recusa valores que poderiam virar SQL', () => {
  assert.equal(filtroSql({ prefixo: '00.0006', aplicacao: 'T', coligada: 0 }), "1=1 AND APLICACAO='T' AND CODSENTENCA LIKE '00.0006%' AND GCONSSQL.CODCOLIGADA=0");
  assert.equal(filtroSql({ prefixo: 'A_B' }), "1=1 AND CODSENTENCA LIKE 'A[_]B%'");
  assert.throws(() => filtroSql({ prefixo: "x' OR 1=1 --" }), /prefixo inválido/);
  assert.throws(() => filtroSql({ codigo: "x'; DROP" }), /código inválido/);
  assert.throws(() => filtroSql({ aplicacao: "T' OR '1" }), /aplicação inválida/);
  assert.throws(() => filtroSql({ coligada: 1.5 }), /coligada inválida/);
});

test('arquivo único ou pasta; pasta sem .sql é erro', () => {
  const dir = preparar({ 'b.sql': ARQUIVO(), 'a.sql': ARQUIVO(), 'ignorar.txt': 'x' });
  assert.deepEqual(arquivosDeSentenca(dir).map((a) => a.split('/').pop()), ['a.sql', 'b.sql']);
  assert.deepEqual(arquivosDeSentenca(join(dir, 'b.sql')).map((a) => a.split('/').pop()), ['b.sql']);
  assert.throws(() => arquivosDeSentenca(preparar({ 'x.txt': '' })), /nenhum arquivo \.sql/);
  assert.throws(() => arquivosDeSentenca(join(dir, 'nao-existe')), /não encontrei/);
});
