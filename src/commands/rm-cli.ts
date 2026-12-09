import { emitirJson, saidaJson } from '../saida-json.js';
import { parseArgs } from 'node:util';

import { envFilePath } from '../config.js';
import { gravarNoEnv } from '../env-file.js';
import { ErroFluigctl } from '../errors.js';
import { promptPassword } from '../prompt.js';
import {
  addRm,
  listRms,
  loadRmConfig,
  removeRm,
  resolveRm,
  resolveRmPassword,
  saveRmConfig,
  setProdRm,
  type ServidorRm,
} from '../rm/config.js';
import { criarClienteRm, type ClienteRm } from '../rm/dataserver.js';
import { validarCodigo, validarPrefixo } from '../rm/sentenca.js';
import { paraCsv, paraJson, paraTexto } from '../rm/tabela.js';
import { USO_RM_DATASERVER, comandoRmDataserver } from './rm-dataserver.js';
import { executarSentenca, formatarListaSentencas, pullSentenca, pushSentencas } from './sentence.js';
import { gravarXlsx } from './sql.js';

export const USO_RM = `  fluigctl rm ls [--json]
  fluigctl rm add <nome> --url <wsDataServer> --user U [--password-env VAR] [--prod]
      cadastra um RM (a URL é a do wsDataServer, sem /MEX e sem ?wsdl). A senha não vai neste comando
  fluigctl rm password <nome>
      pede a senha do RM no terminal (sem eco) e a guarda no arquivo de senhas do fluigctl
  fluigctl rm test <nome> [--json]
      lê o catálogo de consultas do RM; só leitura
  fluigctl rm set-prod <nome> [--off]
  fluigctl rm rm <nome>
${USO_RM_DATASERVER}

  fluigctl sentence ls --rm <nome> [--prefix P] [--application A] [--coligada N] [--json]
  fluigctl sentence pull <codigo> --rm <nome> [--dir <pasta>] [--coligada N] [--application A] [--overwrite] [--stdout]
  fluigctl sentence run <codigo> --rm <nome> [--coligada N] [--application A] [--param NOME=VALOR]... [--limit N] [--json|--csv [--sep ;]|--xlsx arquivo.xlsx]
      executa a sentença que já está no RM e mostra as linhas. Só lê; recusa o que não for uma única consulta
  fluigctl push sentence <arquivo.sql|pasta> --rm <nome> [--create] [--dry-run]
      sobe consultas SQL (sentenças) para o RM pelo GlbConsSqlData. Cada arquivo tem um cabeçalho
      "-- codigo: / titulo: / coligada: / aplicacao: / param: NOME System.Tipo / campo: NOME System.Tipo"
      e, abaixo, o SQL`;

function clienteDe(nome: string | undefined, uso: string): { rm: ServidorRm; senha: string; cliente: ClienteRm } {
  if (!nome) throw new ErroFluigctl(uso, 2);
  const rm = resolveRm(loadRmConfig(), nome);
  const senha = resolveRmPassword(rm);
  return { rm, senha, cliente: criarClienteRm(rm, senha) };
}

export async function comandoRm(argv: string[]): Promise<void> {
  const sub = argv[0];
  const resto = argv.slice(1);

  if (sub === 'dataserver') return comandoRmDataserver(resto);

  if (sub === 'ls') {
    if (resto.length > 0) throw new ErroFluigctl('uso: fluigctl rm ls [--json]', 2);
    if (saidaJson()) {
      const config = loadRmConfig();
      emitirJson(Object.keys(config.rms).sort().map((nome) => { const r = config.rms[nome]!; return { nome, url: r.url, usuario: r.username, producao: !!r.prod }; }));
      return;
    }
    console.log(listRms(loadRmConfig()));
    return;
  }

  if (sub === 'add') {
    const { values, positionals } = parseArgs({
      args: resto,
      allowPositionals: true,
      options: {
        url: { type: 'string' },
        user: { type: 'string' },
        'password-env': { type: 'string' },
        prod: { type: 'boolean', default: false },
      },
    });
    const nome = positionals[0];
    if (!nome || !values.url || !values.user) {
      throw new ErroFluigctl('uso: fluigctl rm add <nome> --url <wsDataServer> --user U [--password-env VAR] [--prod]', 2);
    }
    const config = addRm(loadRmConfig(), nome, {
      url: values.url,
      username: values.user,
      ...(values['password-env'] === undefined ? {} : { passwordEnv: values['password-env'] }),
      ...(values.prod ? { prod: true } : {}),
    });
    saveRmConfig(config);
    const rm = config.rms[nome]!;
    console.log(`${nome} cadastrado: ${rm.url} · usuário ${rm.username} · senha em ${rm.passwordEnv}${rm.prod ? ' · PRODUÇÃO' : ''}`);
    console.log(`Defina a senha com: fluigctl rm password ${nome}`);
    return;
  }

  if (sub === 'password') {
    const nome = resto[0];
    if (!nome) throw new ErroFluigctl('uso: fluigctl rm password <nome>', 2);
    const rm = resolveRm(loadRmConfig(), nome);
    let senha: string;
    try {
      senha = await promptPassword(`Senha do RM ${nome} (${rm.username}): `);
    } catch (erro) {
      throw new ErroFluigctl(`não consegui ler a senha no terminal: ${(erro as Error).message}`, 4);
    }
    if (!senha) throw new ErroFluigctl('senha vazia; nada foi gravado', 4);
    const resultado = gravarNoEnv(envFilePath(), rm.passwordEnv, senha);
    console.log(`senha ${resultado === 'nova' ? 'gravada' : resultado === 'atualizada' ? 'atualizada' : 'já estava igual'} em ${envFilePath()} (${rm.passwordEnv})`);
    return;
  }

  if (sub === 'test') {
    const { rm, cliente } = clienteDe(resto[0], 'uso: fluigctl rm test <nome>');
    const linhas = await cliente.listar({ coligada: 0, aplicacao: 'T', prefixo: '00.' });
    if (saidaJson()) { emitirJson({ rm: resto[0], url: rm.url, login: true, consultas: linhas.length, filtro: { prefixo: '00.', coligada: 0, aplicacao: 'T' } }); return; }
    console.log(`${resto[0]}: ${rm.url}`);
    console.log(`  login e leitura ok · ${linhas.length} consulta(s) 00.* na coligada 0, aplicação T`);
    return;
  }

  if (sub === 'set-prod') {
    const { values, positionals } = parseArgs({ args: resto, allowPositionals: true, options: { off: { type: 'boolean', default: false } } });
    const nome = positionals[0];
    if (!nome) throw new ErroFluigctl('uso: fluigctl rm set-prod <nome> [--off]', 2);
    saveRmConfig(setProdRm(loadRmConfig(), nome, !values.off));
    console.log(values.off ? `${nome} deixou de ser produção.` : `${nome} marcado como produção — push passa a exigir a senha no terminal.`);
    return;
  }

  if (sub === 'rm') {
    const nome = resto[0];
    if (!nome) throw new ErroFluigctl('uso: fluigctl rm rm <nome>', 2);
    saveRmConfig(removeRm(loadRmConfig(), nome));
    console.log(`${nome} removido. A senha continua no arquivo de senhas, se estava lá.`);
    return;
  }

  throw new ErroFluigctl(`subcomando desconhecido: rm ${sub ?? ''}\n\n${USO_RM}`, 2);
}

export async function comandoSentence(argv: string[]): Promise<void> {
  const sub = argv[0];
  const resto = argv.slice(1);

  if (sub === 'ls') {
    const { values } = parseArgs({
      args: resto,
      allowPositionals: false,
      options: {
        rm: { type: 'string' },
        prefix: { type: 'string' },
        application: { type: 'string' },
        coligada: { type: 'string' },
      },
    });
    const { cliente } = clienteDe(values.rm, 'uso: fluigctl sentence ls --rm <nome> [--prefix P] [--application A] [--coligada N]');
    const linhas = await cliente.listar({
      ...(values.prefix === undefined ? {} : { prefixo: validarPrefixo(values.prefix) }),
      ...(values.application === undefined ? {} : { aplicacao: values.application }),
      ...(values.coligada === undefined ? {} : { coligada: Number(values.coligada) }),
    });
    if (saidaJson()) { emitirJson([...linhas].sort((a, b) => a.codigo.localeCompare(b.codigo) || a.coligada - b.coligada)); return; }
    console.log(formatarListaSentencas(linhas));
    return;
  }

  if (sub === 'pull') {
    const { values, positionals } = parseArgs({
      args: resto,
      allowPositionals: true,
      options: {
        rm: { type: 'string' },
        dir: { type: 'string' },
        coligada: { type: 'string' },
        application: { type: 'string' },
        overwrite: { type: 'boolean', default: false },
        stdout: { type: 'boolean', default: false },
      },
    });
    const codigo = positionals[0];
    const { cliente } = clienteDe(values.rm, 'uso: fluigctl sentence pull <codigo> --rm <nome> [--dir <pasta>] [--coligada N] [--application A] [--overwrite] [--stdout]');
    if (!codigo) throw new ErroFluigctl('informe o código da sentença', 2);
    const r = await pullSentenca({
      cliente,
      codigo: validarCodigo(codigo),
      coligada: values.coligada === undefined ? 0 : Number(values.coligada),
      aplicacao: values.application ?? 'T',
      pasta: values.dir ?? 'sentencas',
      overwrite: values.overwrite,
      stdout: values.stdout,
    });
    if (values.stdout) process.stdout.write(r.conteudo);
    else console.log(`${codigo} gravado em ${r.arquivo}`);
    return;
  }

  if (sub === 'run') {
    const uso = 'uso: fluigctl sentence run <codigo> --rm <nome> [--coligada N] [--application A] [--param NOME=VALOR]... [--limit N] [--json|--csv [--sep ;]|--xlsx arquivo.xlsx]';
    const { values, positionals } = parseArgs({
      args: resto,
      allowPositionals: true,
      options: {
        rm: { type: 'string' },
        coligada: { type: 'string' },
        application: { type: 'string' },
        param: { type: 'string', multiple: true },
        limit: { type: 'string' },
        json: { type: 'boolean', default: false },
        csv: { type: 'boolean', default: false }, xlsx: { type: 'string' },
        sep: { type: 'string' },
      },
    });
    const codigo = positionals[0];
    const { rm, senha, cliente } = clienteDe(values.rm, uso);
    if (!codigo) throw new ErroFluigctl('informe o código da sentença', 2);
    if ([values.json, values.csv, values.xlsx !== undefined].filter(Boolean).length > 1) throw new ErroFluigctl('use só um entre --json, --csv e --xlsx', 2);
    if (values.sep !== undefined && (!values.csv || values.sep.length !== 1)) throw new ErroFluigctl('--sep vale só com --csv e é um caractere', 2);
    const limite = values.limit === undefined ? undefined : Number(values.limit);
    if (limite !== undefined && (!Number.isInteger(limite) || limite < 1)) throw new ErroFluigctl('--limit precisa ser um inteiro positivo', 2);
    const parametros = (values.param ?? []).map((p) => {
      const i = p.indexOf('=');
      if (i < 1) throw new ErroFluigctl(`--param precisa ser NOME=VALOR: "${p}"`, 2);
      return { nome: p.slice(0, i), valor: p.slice(i + 1) };
    });
    const r = await executarSentenca({
      rm,
      senha,
      cliente,
      codigo: validarCodigo(codigo),
      coligada: values.coligada === undefined ? 0 : Number(values.coligada),
      aplicacao: values.application ?? 'T',
      parametros,
      prompt: promptPassword,
    });
    const colunas = r.colunas.length ? r.colunas : r.sentenca.campos.map((c) => c.nome);
    const tabela = { colunas, linhas: limite === undefined ? r.linhas : r.linhas.slice(0, limite) };
    if (values.xlsx !== undefined) gravarXlsx(values.xlsx, tabela);
    else process.stdout.write(values.json ? paraJson(tabela) : values.csv ? paraCsv(tabela, values.sep === undefined ? {} : { separador: values.sep }) : paraTexto(tabela));
    // O resumo vai para o erro padrão: a saída fica limpa para redirecionar (`> resultado.csv`).
    console.error(`${r.linhas.length} linha(s)${tabela.linhas.length < r.linhas.length ? `, mostrando ${tabela.linhas.length}` : ''} em ${Math.round(r.tempoMs)} ms · ${rm.url}`);
    return;
  }

  throw new ErroFluigctl(`subcomando desconhecido: sentence ${sub ?? ''}\n\n${USO_RM}`, 2);
}

export async function pushSentenceCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      rm: { type: 'string' },
      create: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const uso = 'uso: fluigctl push sentence <arquivo.sql|pasta> --rm <nome> [--create] [--dry-run]';
  const caminho = positionals[0];
  if (!caminho) throw new ErroFluigctl(uso, 2);
  const { rm, senha, cliente } = clienteDe(values.rm, uso);

  const resultados = await pushSentencas({
    rm,
    senha,
    cliente,
    caminho,
    create: values.create,
    dryRun: values['dry-run'],
    prompt: promptPassword,
  });

  for (const r of resultados) {
    const verbo = r.acao === 'create' ? 'seria criada' : r.acao === 'update' ? `seria atualizada (${(r.diferencas ?? []).join(', ')})` : 'já está igual no RM';
    if (values['dry-run']) {
      console.log(`[dry-run] ${r.codigo}: ${verbo}`);
    } else if (r.acao === 'igual') {
      console.log(`${r.codigo}: já está igual no RM; nada enviado.`);
    } else {
      console.log(`${r.codigo}: ${r.acao === 'create' ? 'criada' : 'atualizada'} no RM e conferida.`);
      if (r.backup) console.log(`  cópia da versão anterior: ${r.backup}`);
    }
  }
  if (values['dry-run']) console.log(`Nada foi enviado a ${rm.url}.`);
}
