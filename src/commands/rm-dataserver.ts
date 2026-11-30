import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { ErroFluigctl } from '../errors.js';
import { confirmProduction, type PromptSenha } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { comoServidorParaPorteiro, loadRmConfig, resolveRm, resolveRmPassword, type ServidorRm } from '../rm/config.js';
import {
  conferirContraSchema,
  criarClienteDataServer,
  formatarSchema,
  montarContexto,
  raizDoXml,
  registrosDoXml,
  tabelasDoSchema,
  validarNomeDataServer,
  type ClienteDataServer,
} from '../rm/dataserver-generico.js';

export const USO_RM_DATASERVER = `  fluigctl rm dataserver schema <DataServer> --rm <nome> [--coligada N] [--sistema S | --context C] [--raw] [--json]
      o contrato do DataServer (GetSchema): tabelas, campos, tipo, tamanho e obrigatórios; --raw mostra o XSD. Só lê
  fluigctl rm dataserver read <DataServer> --rm <nome> (--key "1;00123" | --filter "condição") [--coligada N] [--sistema S | --context C] [--json]
      lê pelo wsDataServer: --key é a chave primária na ordem do DataServer (ReadRecord), --filter é o WHERE
      do ReadView. Sai o XML do registro, pronto para editar e gravar com save. Só lê
  fluigctl rm dataserver save <DataServer> --rm <nome> --xml <arquivo|-> [--coligada N] [--sistema S | --context C] [--dry-run] [--no-check]
      grava o XML pela camada de negócio do RM (SaveRecord). Antes confere o XML contra o schema (tabela ou
      campo desconhecido o RM ignora sem avisar); --no-check pula. Em RM de produção pede a senha digitada.
      Nos três, o contexto padrão é CODCOLIGADA=1;CODSISTEMA=G;CODUSUARIO=<usuário do cadastro>`;

const OPCOES_CONTEXTO = {
  rm: { type: 'string' },
  coligada: { type: 'string' },
  sistema: { type: 'string' },
  context: { type: 'string' },
} as const;

function contextoDe(rm: ServidorRm, values: { coligada?: string | undefined; sistema?: string | undefined; context?: string | undefined }): string {
  if (values.coligada !== undefined && !/^\d+$/.test(values.coligada)) throw new ErroFluigctl(`--coligada inválida: ${values.coligada}`, 2);
  return montarContexto(rm, {
    ...(values.coligada === undefined ? {} : { coligada: Number(values.coligada) }),
    ...(values.sistema === undefined ? {} : { sistema: values.sistema }),
    ...(values.context === undefined ? {} : { bruto: values.context }),
  });
}

function conectar(nome: string | undefined, uso: string): { rm: ServidorRm; senha: string; cliente: ClienteDataServer } {
  if (!nome) throw new ErroFluigctl(uso, 2);
  const rm = resolveRm(loadRmConfig(), nome);
  const senha = resolveRmPassword(rm);
  return { rm, senha, cliente: criarClienteDataServer(rm, senha) };
}

export interface OpcoesSalvarRegistro {
  rm: ServidorRm;
  senha: string;
  cliente: ClienteDataServer;
  dataServer: string;
  xml: string;
  contexto: string;
  dryRun: boolean;
  /** Confere o XML contra o GetSchema antes de gravar (padrão). */
  conferir: boolean;
  prompt: PromptSenha;
}

export interface ResultadoSalvarRegistro {
  dataServer: string;
  contexto: string;
  /** Registros por tabela, na ordem em que aparecem no XML. */
  tabelas: Array<{ tabela: string; registros: number }>;
  avisos: string[];
  conferido: boolean;
  /** A chave que o RM confirmou; ausente no dry-run. */
  chave?: string;
}

/**
 * Grava um registro pelo SaveRecord. Lê o XML, confere contra o schema (fora do dry-run também: o que
 * o RM ignoraria sem avisar não chega a ser enviado), passa pelo porteiro de produção e só então grava.
 */
export async function salvarRegistro(o: OpcoesSalvarRegistro): Promise<ResultadoSalvarRegistro> {
  const dataServer = validarNomeDataServer(o.dataServer);
  raizDoXml(o.xml);
  const registros = registrosDoXml(o.xml);
  if (registros.length === 0) throw new ErroFluigctl('o XML não tem nenhum registro (<Raiz><Tabela><CAMPO>valor</CAMPO></Tabela></Raiz>)', 2);
  const tabelas: ResultadoSalvarRegistro['tabelas'] = [];
  for (const r of registros) {
    const t = tabelas.find((x) => x.tabela === r.tabela);
    if (t) t.registros++;
    else tabelas.push({ tabela: r.tabela, registros: 1 });
  }

  let avisos: string[] = [];
  if (o.conferir) {
    const schema = tabelasDoSchema(await o.cliente.schema(dataServer, o.contexto));
    if (schema.length === 0) {
      throw new ErroFluigctl(`não consegui ler as tabelas do schema de ${dataServer} para conferir o XML. Veja com "rm dataserver schema ${dataServer} --raw"; para gravar sem conferir, --no-check. Nada foi enviado.`, 7);
    }
    const c = conferirContraSchema(registros, schema);
    if (c.erros.length) throw new ErroFluigctl(`o XML não bate com o schema de ${dataServer}. Nada foi enviado.\n  ${c.erros.join('\n  ')}`, 2);
    avisos = c.avisos;
  }

  const base: ResultadoSalvarRegistro = { dataServer, contexto: o.contexto, tabelas, avisos, conferido: o.conferir };
  if (o.dryRun) return base;

  await confirmProduction(comoServidorParaPorteiro(o.rm), o.senha, `rm dataserver save ${dataServer}`, o.prompt);
  const chave = await o.cliente.salvar(dataServer, o.xml, o.contexto);
  return { ...base, chave };
}

export async function comandoRmDataserver(argv: string[]): Promise<void> {
  const sub = argv[0];
  const resto = argv.slice(1);

  if (sub === 'schema') {
    const uso = 'uso: fluigctl rm dataserver schema <DataServer> --rm <nome> [--coligada N] [--sistema S | --context C] [--raw] [--json]';
    const { values, positionals } = parseArgs({
      args: resto, allowPositionals: true,
      options: { ...OPCOES_CONTEXTO, raw: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } },
    });
    if (positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    const dataServer = validarNomeDataServer(positionals[0]!);
    const { rm, cliente } = conectar(values.rm, uso);
    const contexto = contextoDe(rm, values);
    const xsd = await cliente.schema(dataServer, contexto);
    if (values.json) {
      console.log(JSON.stringify({ dataServer, contexto, tabelas: tabelasDoSchema(xsd), ...(values.raw ? { xsd } : {}) }, null, 2));
    } else if (values.raw) {
      process.stdout.write(xsd.endsWith('\n') ? xsd : `${xsd}\n`);
    } else {
      console.log(formatarSchema(dataServer, tabelasDoSchema(xsd)));
    }
    return;
  }

  if (sub === 'read') {
    const uso = 'uso: fluigctl rm dataserver read <DataServer> --rm <nome> (--key "1;00123" | --filter "condição") [--coligada N] [--sistema S | --context C] [--json]';
    const { values, positionals } = parseArgs({
      args: resto, allowPositionals: true,
      options: { ...OPCOES_CONTEXTO, key: { type: 'string' }, filter: { type: 'string' }, json: { type: 'boolean', default: false } },
    });
    if (positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    if ((values.key === undefined) === (values.filter === undefined)) throw new ErroFluigctl('informe --key (chave primária) ou --filter (condição), um dos dois', 2);
    const dataServer = validarNomeDataServer(positionals[0]!);
    const { rm, cliente } = conectar(values.rm, uso);
    const contexto = contextoDe(rm, values);
    let xml: string;
    if (values.key !== undefined) {
      const lido = await cliente.lerRegistro(dataServer, values.key, contexto);
      if (lido === undefined) throw new ErroFluigctl(`o registro ${values.key} não existe em ${dataServer} (contexto ${contexto}).`, 6);
      xml = lido;
    } else {
      xml = await cliente.lerVisao(dataServer, values.filter!, contexto);
    }
    const registros = xml === '' ? [] : registrosDoXml(xml);
    if (values.json) console.log(JSON.stringify({ dataServer, contexto, registros }, null, 2));
    else if (xml !== '') process.stdout.write(xml.endsWith('\n') ? xml : `${xml}\n`);
    // O resumo vai para o erro padrão: a saída fica limpa para redirecionar (`> registro.xml`).
    console.error(`${registros.length} linha(s) em ${dataServer} · ${rm.url}`);
    return;
  }

  if (sub === 'save') {
    const uso = 'uso: fluigctl rm dataserver save <DataServer> --rm <nome> --xml <arquivo|-> [--coligada N] [--sistema S | --context C] [--dry-run] [--no-check]';
    const { values, positionals } = parseArgs({
      args: resto, allowPositionals: true,
      options: { ...OPCOES_CONTEXTO, xml: { type: 'string' }, 'dry-run': { type: 'boolean', default: false }, 'no-check': { type: 'boolean', default: false } },
    });
    if (positionals.length !== 1 || values.xml === undefined) throw new ErroFluigctl(uso, 2);
    const dataServer = validarNomeDataServer(positionals[0]!);
    let xml: string;
    try { xml = readFileSync(values.xml === '-' ? 0 : values.xml, 'utf8'); } catch { throw new ErroFluigctl(`não consegui ler ${values.xml === '-' ? 'a entrada padrão' : values.xml}`, 3); }
    const { rm, senha, cliente } = conectar(values.rm, uso);
    const r = await salvarRegistro({
      rm, senha, cliente, dataServer, xml,
      contexto: contextoDe(rm, values),
      dryRun: values['dry-run'],
      conferir: !values['no-check'],
      prompt: promptPassword,
    });
    const resumo = r.tabelas.map((t) => `${t.tabela}: ${t.registros}`).join(', ');
    if (values['dry-run']) {
      console.log(`[dry-run] ${dataServer} em ${rm.url}${rm.prod ? ' (PRODUÇÃO)' : ''}`);
      console.log(`  contexto: ${r.contexto}`);
      console.log(`  registros: ${resumo}`);
      console.log(r.conferido ? '  XML conferido contra o schema: tabelas e campos existem' : '  XML não conferido contra o schema (--no-check)');
    } else {
      console.log(`${dataServer}: gravado no RM (${resumo}); chave ${r.chave}`);
    }
    for (const a of r.avisos) console.error(`  aviso: ${a}`);
    if (values['dry-run']) console.log(`Nada foi enviado a ${rm.url}.`);
    return;
  }

  throw new ErroFluigctl(`subcomando desconhecido: rm dataserver ${sub ?? ''}\n\n${USO_RM_DATASERVER}`, 2);
}
