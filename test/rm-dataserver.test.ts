import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoRmDataserver, salvarRegistro } from '../src/commands/rm-dataserver.js';
import { ErroFluigctl } from '../src/errors.js';
import { addRm, saveRmConfig } from '../src/rm/config.js';
import {
  chaveGravada,
  conferirContraSchema,
  criarClienteDataServer,
  montarContexto,
  registrosDoXml,
  tabelasDoSchema,
  validarFiltro,
} from '../src/rm/dataserver-generico.js';
import { decodificarXml } from '../src/rm/sentenca.js';

const SENHA = 'segredo-que-nao-pode-vazar';
const USUARIO = 'integracao.teste';

/** O XSD como o GetSchema de um DataSet do .NET o devolve (recortado do FopFuncData). */
const XSD = `<?xml version="1.0" encoding="utf-16"?>
<xs:schema id="FopFunc" xmlns="" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:msdata="urn:schemas-microsoft-com:xml-msdata">
  <xs:element name="FopFunc" msdata:IsDataSet="true" msdata:UseCurrentLocale="true">
    <xs:complexType>
      <xs:choice minOccurs="0" maxOccurs="unbounded">
        <xs:element name="PFunc">
          <xs:complexType>
            <xs:sequence>
              <xs:element name="CODCOLIGADA" msdata:Caption="Coligada" type="xs:short" />
              <xs:element name="CHAPA" msdata:Caption="Chapa">
                <xs:simpleType><xs:restriction base="xs:string"><xs:maxLength value="16" /></xs:restriction></xs:simpleType>
              </xs:element>
              <xs:element name="NOME" msdata:Caption="Nome &amp; apelido" minOccurs="0">
                <xs:simpleType><xs:restriction base="xs:string"><xs:maxLength value="120" /></xs:restriction></xs:simpleType>
              </xs:element>
              <xs:element name="SALARIO" msdata:Caption="Salário" type="xs:decimal" minOccurs="0" />
            </xs:sequence>
          </xs:complexType>
        </xs:element>
        <xs:element name="PFuncCompl">
          <xs:complexType>
            <xs:sequence>
              <xs:element name="CODCOLIGADA" type="xs:short" />
              <xs:element name="CHAPA" type="xs:string" />
              <xs:element name="OBS" type="xs:string" minOccurs="0" />
            </xs:sequence>
          </xs:complexType>
        </xs:element>
      </xs:choice>
    </xs:complexType>
  </xs:element>
</xs:schema>`;

const REGISTRO = `<FopFunc>
  <PFunc>
    <CODCOLIGADA>1</CODCOLIGADA>
    <CHAPA>00123</CHAPA>
    <NOME>Ana &amp; Bia</NOME>
    <SALARIO />
  </PFunc>
</FopFunc>`;

interface Chamada { operacao: string; dataServer: string; contexto: string; carga: string }
interface Fake {
  url: string;
  chamadas: Chamada[];
  /** O que o fake devolve por operação (o conteúdo do `<XResult>`), ou o status HTTP. */
  respostas: Partial<Record<string, string>>;
  status?: number;
  fechar(): Promise<void>;
}

const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function subirFake(): Promise<Fake> {
  const fake = { chamadas: [] as Chamada[], respostas: {} as Fake['respostas'] } as Fake;
  const servidor: HttpServer = createServer((req, res) => {
    const pedacos: Buffer[] = [];
    req.on('data', (c: Buffer) => pedacos.push(c));
    req.on('end', () => {
      const corpo = Buffer.concat(pedacos).toString('utf8');
      if (fake.status) { res.writeHead(fake.status).end(); return; }
      if (req.headers.authorization !== `Basic ${Buffer.from(`${USUARIO}:${SENHA}`).toString('base64')}`) { res.writeHead(401).end(); return; }
      const operacao = /<tot:(GetSchema|ReadView|ReadRecord|SaveRecord)>/.exec(corpo)![1]!;
      const pega = (tag: string): string => decodificarXml(new RegExp(`<tot:${tag}>([\\s\\S]*?)</tot:${tag}>`).exec(corpo)?.[1] ?? '');
      const carga = operacao === 'GetSchema' ? '' : pega(operacao === 'ReadView' ? 'Filtro' : operacao === 'ReadRecord' ? 'PrimaryKey' : 'XML');
      fake.chamadas.push({ operacao, dataServer: pega('DataServerName'), contexto: pega('Contexto'), carga });
      assert.equal(req.headers.soapaction, `"http://www.totvs.com/IwsDataServer/${operacao}"`);
      const padrao: Record<string, string> = { GetSchema: XSD, ReadRecord: carga === '1;00123' ? REGISTRO : '', ReadView: REGISTRO, SaveRecord: '1;00123' };
      const conteudo = fake.respostas[operacao] ?? padrao[operacao]!;
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><${operacao}Response xmlns="http://www.totvs.com/"><${operacao}Result>${esc(conteudo)}</${operacao}Result></${operacao}Response></s:Body></s:Envelope>`);
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  fake.url = `http://127.0.0.1:${(servidor.address() as { port: number }).port}/wsDataServer`;
  fake.fechar = () => new Promise<void>((ok) => servidor.close(() => ok()));
  return fake;
}

const montarRm = (url: string, prod = false) =>
  addRm({ version: 1, rms: {} }, 'teste', { url, username: USUARIO, ...(prod ? { prod: true } : {}) }).rms['teste']!;

async function comFake(fn: (f: Fake) => Promise<void>): Promise<void> {
  const fake = await subirFake();
  try { await fn(fake); } finally { await fake.fechar(); }
}

const semPrompt = async (): Promise<string> => { throw new Error('sem terminal'); };
const CONTEXTO = `CODCOLIGADA=1;CODSISTEMA=P;CODUSUARIO=${USUARIO}`;

// ---- partes puras -------------------------------------------------------------------------------

test('o schema vira tabelas e campos: tipo, tamanho, obrigatório e descrição; o DataSet raiz não é tabela', () => {
  const tabelas = tabelasDoSchema(XSD);
  assert.deepEqual(tabelas.map((t) => t.nome), ['PFunc', 'PFuncCompl']);
  assert.deepEqual(tabelas[0]!.campos, [
    { nome: 'CODCOLIGADA', tipo: 'short', obrigatorio: true, descricao: 'Coligada' },
    { nome: 'CHAPA', tipo: 'string', obrigatorio: true, tamanho: 16, descricao: 'Chapa' },
    { nome: 'NOME', tipo: 'string', obrigatorio: false, tamanho: 120, descricao: 'Nome & apelido' },
    { nome: 'SALARIO', tipo: 'decimal', obrigatorio: false, descricao: 'Salário' },
  ]);
  assert.deepEqual(tabelasDoSchema('<xs:schema />'), []);
});

test('o XML do DataSet vira registros por tabela, com campo vazio e entidades decodificadas', () => {
  assert.deepEqual(registrosDoXml(`<?xml version="1.0"?>${REGISTRO}`), [{ tabela: 'PFunc', campos: { CODCOLIGADA: '1', CHAPA: '00123', NOME: 'Ana & Bia', SALARIO: '' } }]);
  assert.deepEqual(registrosDoXml('<NewDataSet />'), []);
  assert.deepEqual(registrosDoXml('<NewDataSet></NewDataSet>'), []);
});

test('conferir contra o schema: tabela e campo desconhecidos são erro; obrigatório ausente é aviso', () => {
  const tabelas = tabelasDoSchema(XSD);
  assert.deepEqual(conferirContraSchema(registrosDoXml(REGISTRO), tabelas), { erros: [], avisos: [] });
  const c = conferirContraSchema(registrosDoXml('<FopFunc><PFunc><CODCOLIGADA>1</CODCOLIGADA><NOMEE>x</NOMEE></PFunc><PFuncX><A>1</A></PFuncX></FopFunc>'), tabelas);
  assert.deepEqual(c.erros, ['o campo PFunc.NOMEE não existe no DataServer; o RM o ignoraria sem avisar', 'a tabela PFuncX não existe no DataServer (tem: PFunc, PFuncCompl)']);
  assert.deepEqual(c.avisos, ['PFunc: obrigatório(s) ausente(s) no XML: CHAPA']);
});

test('o contexto tem padrão coligada 1, sistema G e o usuário do cadastro; --context substitui, no formato do RM', () => {
  assert.equal(montarContexto({ username: 'u' }, {}), 'CODCOLIGADA=1;CODSISTEMA=G;CODUSUARIO=u');
  assert.equal(montarContexto({ username: 'u' }, { coligada: 3, sistema: 'P' }), 'CODCOLIGADA=3;CODSISTEMA=P;CODUSUARIO=u');
  assert.equal(montarContexto({ username: 'u' }, { bruto: 'CODCOLIGADA=1;CODSISTEMA=F;CODUSUARIO=x;CODFILIAL=2;' }), 'CODCOLIGADA=1;CODSISTEMA=F;CODUSUARIO=x;CODFILIAL=2');
  for (const bruto of ['', 'CODCOLIGADA', 'A=1\nB=2', 'A=1=2']) assert.throws(() => montarContexto({ username: 'u' }, { bruto }), (e) => e instanceof ErroFluigctl && e.codigo === 2, bruto);
  assert.throws(() => montarContexto({ username: 'u' }, { bruto: 'A=1', coligada: 1 }), /--context sozinho/);
  assert.throws(() => montarContexto({ username: 'u' }, { sistema: 'GG' }), /sistema inválido/);
});

test('o filtro do ReadView é uma condição: ";" fora de texto e comando de escrita são recusados', () => {
  validarFiltro("PFUNC.CODCOLIGADA=1 AND PFUNC.NOME LIKE '%a;b%'");
  for (const f of ['', '  ', '1=1; DELETE FROM PFUNC', 'CHAPA IN (SELECT CHAPA INTO X FROM PFUNC)', "1=1 /* sem fim"]) {
    assert.throws(() => validarFiltro(f), (e) => e instanceof ErroFluigctl && e.codigo === 2, f);
  }
});

test('a resposta do SaveRecord: chave é sucesso; mensagem com a pilha do .NET é recusa; o resto pede conferência', () => {
  assert.equal(chaveGravada(' 1;00123 '), '1;00123');
  assert.equal(chaveGravada('22;62194'), '22;62194');
  assert.equal(chaveGravada('FERRO01'), 'FERRO01', 'erro dentro de uma palavra não é erro');
  assert.throws(() => chaveGravada('Campo obrigatório não informado: CHAPA\r\n=======================================\r\n   at RM.Fop.Func...'),
    (e) => e instanceof ErroFluigctl && e.codigo === 7 && e.message === 'o RM recusou a gravação: Campo obrigatório não informado: CHAPA');
  assert.throws(() => chaveGravada(''), /recusou a gravação: \(resposta vazia\)/);
  assert.throws(() => chaveGravada('Registro salvo com sucesso'), /não parece a chave gravada.*confira com "rm dataserver read"/);
});

// ---- cliente e comando, contra um wsDataServer de mentira --------------------------------------

test('schema, leitura por chave e por filtro mandam o DataServer, o contexto e a carga certos', async () => {
  await comFake(async (fake) => {
    const cliente = criarClienteDataServer(montarRm(fake.url), SENHA);
    assert.equal(await cliente.schema('FopFuncData', CONTEXTO), XSD);
    assert.equal(await cliente.lerRegistro('FopFuncData', '1;00123', CONTEXTO), REGISTRO);
    assert.equal(await cliente.lerRegistro('FopFuncData', '1;99999', CONTEXTO), undefined, 'chave que não existe: resultado vazio');
    fake.respostas['ReadRecord'] = '<NewDataSet />';
    assert.equal(await cliente.lerRegistro('FopFuncData', '1;99999', CONTEXTO), undefined, 'chave que não existe: DataSet sem linhas');
    assert.equal(await cliente.lerVisao('FopFuncData', "PFUNC.CHAPA='00123'", CONTEXTO), REGISTRO);
    assert.deepEqual(fake.chamadas.map((c) => [c.operacao, c.dataServer, c.contexto, c.carga]), [
      ['GetSchema', 'FopFuncData', CONTEXTO, ''],
      ['ReadRecord', 'FopFuncData', CONTEXTO, '1;00123'],
      ['ReadRecord', 'FopFuncData', CONTEXTO, '1;99999'],
      ['ReadRecord', 'FopFuncData', CONTEXTO, '1;99999'],
      ['ReadView', 'FopFuncData', CONTEXTO, "PFUNC.CHAPA='00123'"],
    ]);
  });
});

test('erros do RM: texto no lugar do XML, Fault, credencial e HTTP viram mensagem sem a senha', async () => {
  await comFake(async (fake) => {
    const rm = montarRm(fake.url);
    const cliente = criarClienteDataServer(rm, SENHA);
    const semSenha = (codigo: number, texto: RegExp) => (e: unknown) =>
      e instanceof ErroFluigctl && e.codigo === codigo && texto.test(e.message) && !e.message.includes(SENHA);
    fake.respostas['ReadView'] = 'Nome de coluna ambíguo: CHAPA\n   at ...';
    await assert.rejects(cliente.lerVisao('FopFuncData', 'CHAPA=1', CONTEXTO), semSenha(7, /respondeu ao ReadView: Nome de coluna ambíguo: CHAPA$/));
    fake.respostas['GetSchema'] = '';
    await assert.rejects(cliente.schema('NaoExisteData', CONTEXTO), semSenha(7, /não devolveu o schema de NaoExisteData/));
    await assert.rejects(criarClienteDataServer(rm, 'errada').schema('FopFuncData', CONTEXTO), semSenha(4, /recusou a autenticação/));
    fake.status = 500;
    await assert.rejects(cliente.schema('FopFuncData', CONTEXTO), semSenha(7, /HTTP 500/));
    await assert.rejects(cliente.schema('Fop Func', CONTEXTO), semSenha(2, /nome de DataServer inválido/));
  });
});

test('save --dry-run confere o XML contra o schema e não grava', async () => {
  await comFake(async (fake) => {
    const rm = montarRm(fake.url);
    const r = await salvarRegistro({ rm, senha: SENHA, cliente: criarClienteDataServer(rm, SENHA), dataServer: 'FopFuncData', xml: REGISTRO, contexto: CONTEXTO, dryRun: true, conferir: true, prompt: semPrompt });
    assert.deepEqual(r, { dataServer: 'FopFuncData', contexto: CONTEXTO, tabelas: [{ tabela: 'PFunc', registros: 1 }], avisos: [], conferido: true });
    assert.deepEqual(fake.chamadas.map((c) => c.operacao), ['GetSchema']);
  });
});

test('save grava e devolve a chave; campo que o schema não tem impede o envio', async () => {
  await comFake(async (fake) => {
    const rm = montarRm(fake.url);
    const opcoes = { rm, senha: SENHA, cliente: criarClienteDataServer(rm, SENHA), dataServer: 'FopFuncData', contexto: CONTEXTO, dryRun: false, conferir: true, prompt: semPrompt };
    const r = await salvarRegistro({ ...opcoes, xml: REGISTRO });
    assert.equal(r.chave, '1;00123');
    const gravado = fake.chamadas.find((c) => c.operacao === 'SaveRecord')!;
    assert.equal(gravado.carga, REGISTRO);
    assert.equal(gravado.contexto, CONTEXTO);

    fake.chamadas.length = 0;
    await assert.rejects(salvarRegistro({ ...opcoes, xml: REGISTRO.replace(/NOME>/g, 'NOMEE>') }), (e) => e instanceof ErroFluigctl && e.codigo === 2 && /PFunc\.NOMEE não existe.*/s.test(e.message) && /Nada foi enviado/.test(e.message));
    assert.deepEqual(fake.chamadas.map((c) => c.operacao), ['GetSchema']);

    fake.chamadas.length = 0;
    await salvarRegistro({ ...opcoes, xml: REGISTRO.replace(/NOME>/g, 'NOMEE>'), conferir: false });
    assert.deepEqual(fake.chamadas.map((c) => c.operacao), ['SaveRecord'], '--no-check não lê o schema');

    await assert.rejects(salvarRegistro({ ...opcoes, xml: 'não é xml' }), (e) => e instanceof ErroFluigctl && e.codigo === 2);
    await assert.rejects(salvarRegistro({ ...opcoes, xml: '<FopFunc></FopFunc>' }), /nenhum registro/);
  });
});

test('save: a recusa do RM vem com a mensagem dele, sem a pilha', async () => {
  await comFake(async (fake) => {
    const rm = montarRm(fake.url);
    fake.respostas['SaveRecord'] = 'Violação de chave primária\r\n=======================================\r\n   at RM.Lib.Data...';
    await assert.rejects(
      salvarRegistro({ rm, senha: SENHA, cliente: criarClienteDataServer(rm, SENHA), dataServer: 'FopFuncData', xml: REGISTRO, contexto: CONTEXTO, dryRun: false, conferir: true, prompt: semPrompt }),
      (e) => e instanceof ErroFluigctl && e.codigo === 7 && e.message === 'o RM recusou a gravação: Violação de chave primária',
    );
  });
});

test('save em RM de produção: sem terminal nada é gravado; com a senha certa, grava; o dry-run não pede senha', async () => {
  await comFake(async (fake) => {
    const rm = montarRm(fake.url, true);
    const opcoes = { rm, senha: SENHA, cliente: criarClienteDataServer(rm, SENHA), dataServer: 'FopFuncData', xml: REGISTRO, contexto: CONTEXTO, conferir: true };
    await assert.rejects(salvarRegistro({ ...opcoes, dryRun: false, prompt: semPrompt }), (e) => e instanceof ErroFluigctl && e.codigo === 5);
    await assert.rejects(salvarRegistro({ ...opcoes, dryRun: false, prompt: async () => 'outra' }), (e) => e instanceof ErroFluigctl && e.codigo === 5);
    assert.ok(!fake.chamadas.some((c) => c.operacao === 'SaveRecord'));
    await salvarRegistro({ ...opcoes, dryRun: true, prompt: semPrompt });
    const r = await salvarRegistro({ ...opcoes, dryRun: false, prompt: async () => SENHA });
    assert.equal(r.chave, '1;00123');
  });
});

test('linha de comando: read --key --json, schema e save --dry-run de um arquivo, com o RM do cadastro', async () => {
  await comFake(async (fake) => {
    const pasta = mkdtempSync(join(tmpdir(), 'fluigctl-rm-ds-'));
    const antes = { xdg: process.env['XDG_CONFIG_HOME'], senha: process.env['RM_TESTE_PASSWORD'] };
    const saida: string[] = [];
    const erros: string[] = [];
    const [log, err] = [console.log, console.error];
    console.log = (...p: unknown[]) => { saida.push(p.join(' ')); };
    console.error = (...p: unknown[]) => { erros.push(p.join(' ')); };
    try {
      process.env['XDG_CONFIG_HOME'] = pasta;
      process.env['RM_TESTE_PASSWORD'] = SENHA;
      saveRmConfig(addRm({ version: 1, rms: {} }, 'teste', { url: fake.url, username: USUARIO }));

      await comandoRmDataserver(['read', 'FopFuncData', '--rm', 'teste', '--key', '1;00123', '--sistema', 'P', '--json']);
      const lido = JSON.parse(saida.join('\n')) as { contexto: string; registros: unknown[] };
      assert.equal(lido.contexto, `CODCOLIGADA=1;CODSISTEMA=P;CODUSUARIO=${USUARIO}`);
      assert.deepEqual(lido.registros, registrosDoXml(REGISTRO));

      saida.length = 0;
      await comandoRmDataserver(['schema', 'FopFuncData', '--rm', 'teste']);
      assert.match(saida.join('\n'), /^PFunc \(4 campo\(s\)\)\n {2}CODCOLIGADA +short +obrigatório +Coligada/);

      await assert.rejects(comandoRmDataserver(['read', 'FopFuncData', '--rm', 'teste', '--key', '1;99999']), (e) => e instanceof ErroFluigctl && e.codigo === 6);
      await assert.rejects(comandoRmDataserver(['read', 'FopFuncData', '--rm', 'teste']), /--key .* ou --filter/);

      const arquivo = join(pasta, 'reg.xml');
      writeFileSync(arquivo, REGISTRO);
      saida.length = 0;
      fake.chamadas.length = 0;
      await comandoRmDataserver(['save', 'FopFuncData', '--rm', 'teste', '--xml', arquivo, '--dry-run']);
      assert.match(saida.join('\n'), /\[dry-run\] FopFuncData .*\n {2}contexto: CODCOLIGADA=1;CODSISTEMA=G;.*\n {2}registros: PFunc: 1\n.*conferido.*\nNada foi enviado/);
      assert.ok(!fake.chamadas.some((c) => c.operacao === 'SaveRecord'));
    } finally {
      console.log = log;
      console.error = err;
      if (antes.xdg === undefined) delete process.env['XDG_CONFIG_HOME']; else process.env['XDG_CONFIG_HOME'] = antes.xdg;
      if (antes.senha === undefined) delete process.env['RM_TESTE_PASSWORD']; else process.env['RM_TESTE_PASSWORD'] = antes.senha;
      rmSync(pasta, { recursive: true, force: true });
    }
  });
});
