import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import {
  configPath,
  envFilePath,
  loadConfig,
  resolvePassword,
  senhaDoComando,
  resolveServer,
  saveConfig,
  serverUrl,
} from '../config.js';
import { gravarNoEnv } from '../env-file.js';
import { ErroFluigctl } from '../errors.js';
import { findUserByLogin, login } from '../fluig/session.js';
import { avisoGit, garantirIgnorado } from '../gitignore.js';
import { importCandidates, scanServersJson } from '../import.js';
import { promptPassword } from '../prompt.js';
import { emitirJson, saidaJson } from '../saida-json.js';
import { machineIds, senhaNosArquivos } from '../vscode-credentials.js';
import { addServer, listServers, removeServer, setProd } from './server.js';
import { testServer } from './server-test.js';
import { serverUi } from './server-ui.js';

/** O que toca a rede e o terminal no `server add` e no `server password`; os testes trocam. */
export interface DepsDoServer {
  login?: typeof login;
  findUserByLogin?: typeof findUserByLogin;
  perguntarSenha?: (mensagem: string) => Promise<string>;
}

/**
 * A senha nova de um cadastro: de um arquivo (o `request_secret` com entrega em arquivo, num agente) ou digitada no terminal, sem eco.
 * Vai para o arquivo de senhas do fluigctl (0600), sem passar por Keychain nem por variável de ambiente.
 */
async function senhaNova(arquivo: string | undefined, rotulo: string, perguntar: (m: string) => Promise<string>): Promise<string> {
  let senha: string;
  if (arquivo !== undefined) {
    try { senha = readFileSync(arquivo, 'utf8').replace(/\r?\n$/, ''); }
    catch (e) { throw new ErroFluigctl(`não consegui ler o arquivo de senha ${arquivo}: ${(e as NodeJS.ErrnoException).code ?? 'erro'}`, 2); }
  } else {
    try { senha = await perguntar(`Senha de ${rotulo}: `); }
    catch { throw new ErroFluigctl(`falta a senha de ${rotulo}: rode num terminal (ela é pedida sem eco) ou passe --password-file <arquivo>`, 4); }
  }
  if (!senha) throw new ErroFluigctl(`a senha de ${rotulo} veio vazia; nada foi gravado`, 4);
  return senha;
}

export async function comandoServer(argv: string[], usoGeral: string, deps: DepsDoServer = {}): Promise<void> {
  const sub = argv[0];
  const resto = argv.slice(1);
  const entrar = deps.login ?? login;
  const acharUsuario = deps.findUserByLogin ?? findUserByLogin;
  const perguntar = deps.perguntarSenha ?? promptPassword;

  if (sub === 'ls') {
    // Uma opção que o ls não conhece (um --jsno de digitação) não pode passar em silêncio: quem lê a saída por programa receberia texto.
    if (resto.length > 0) throw new ErroFluigctl('uso: fluigctl server ls [--json]', 2);
    if (saidaJson()) {
      const config = loadConfig();
      emitirJson(Object.keys(config.servers).sort().map((nome) => { const s = resolveServer(config, nome); return { nome, url: serverUrl(s), host: s.host, port: s.port, ssl: s.ssl, usuario: s.username, companyId: s.companyId, userCode: s.userCode, producao: !!s.prod }; }));
      return;
    }
    console.log(listServers(loadConfig()));
    return;
  }

  if (sub === 'add') {
    const { values, positionals } = parseArgs({
      args: resto,
      allowPositionals: true,
      options: {
        host: { type: 'string' },
        port: { type: 'string' },
        ssl: { type: 'boolean', default: false },
        user: { type: 'string' },
        prod: { type: 'boolean', default: false },
        'password-cmd': { type: 'string' },
        'password-file': { type: 'string' },
      },
    });

    const nome = positionals[0];
    if (!nome || !values.host || !values.user) {
      throw new ErroFluigctl('uso: fluigctl server add <nome> --host H --user U [--ssl] [--port P] [--prod] [--password-file <arquivo> | --password-cmd "cmd"]', 2);
    }
    if (values['password-file'] !== undefined && values['password-cmd']) throw new ErroFluigctl('use só um entre --password-file e --password-cmd', 2);

    const porta = values.port ? Number(values.port) : values.ssl ? 443 : 80;
    if (!Number.isInteger(porta) || porta <= 0) {
      throw new ErroFluigctl(`porta inválida: ${values.port}`, 2);
    }

    const provisorio = addServer(loadConfig(), nome, {
      host: values.host,
      port: porta,
      ssl: values.ssl,
      username: values.user,
      companyId: 0,
      userCode: '',
      ...(values['password-cmd'] ? { passwordCmd: values['password-cmd'] } : {}),
      ...(values.prod ? { prod: true } : {}),
    });

    const servidor = provisorio.servers[nome]!;
    const url = serverUrl(servidor);
    const rotulo = `${servidor.username}@${servidor.host}`;
    // --password-file, ou a senha que já existe (variável, arquivo de senhas, comando, Fluiggers); sem nenhuma, pergunta no terminal.
    let senha: string;
    let guardar = false;
    if (values['password-file'] !== undefined) {
      senha = await senhaNova(values['password-file'], rotulo, perguntar);
      guardar = true;
    } else {
      try {
        senha = resolvePassword(servidor);
      } catch (e) {
        if (!(e instanceof ErroFluigctl && e.codigo === 4) || servidor.passwordCmd) throw e;
        senha = await senhaNova(undefined, rotulo, perguntar);
        guardar = true;
      }
    }

    const cookie = await entrar(url, servidor.username, senha);
    const usuario = await acharUsuario(url, cookie, servidor.username);

    servidor.companyId = usuario.companyId;
    servidor.userCode = usuario.userCode;

    // Só depois do login: senha errada não fica gravada.
    saveConfig(provisorio);
    if (guardar) gravarNoEnv(envFilePath(), servidor.passwordEnv, senha);
    console.log(
      `${nome} cadastrado: ${url} · companyId=${usuario.companyId} · ` +
        `userCode=${usuario.userCode} · senha em ${servidor.passwordCmd ? 'comando de senha' : guardar ? `${envFilePath()} (${servidor.passwordEnv})` : servidor.passwordEnv}` +
        (servidor.prod ? ' · PRODUÇÃO' : ''),
    );
    return;
  }

  if (sub === 'import') {
    const { values, positionals } = parseArgs({
      args: resto,
      allowPositionals: true,
      options: {
        write: { type: 'boolean', default: false },
        'with-passwords': { type: 'boolean', default: false },
      },
    });

    const dir = positionals[0];
    if (!dir) throw new ErroFluigctl('uso: fluigctl server import <dir> [--write] [--with-passwords]', 2);

    const arquivos = await scanServersJson(dir);
    const { candidatos, ignorados } = importCandidates(arquivos);

    if (candidatos.length === 0) {
      console.log(`nenhum servidor encontrado em ${dir}`);
      for (const i of ignorados) console.log(`  ignorado  ${i}`);
      return;
    }

    let config = loadConfig();
    const novos: string[] = [];
    const jaExistiam: string[] = [];

    for (const c of candidatos) {
      if (config.servers[c.nome]) {
        jaExistiam.push(c.nome);
        continue;
      }
      config = addServer(config, c.nome, c.servidor);
      novos.push(c.nome);
      console.log(
        `  ${values.write ? '+' : '·'} ${c.nome.padEnd(28)} ${serverUrl(c.servidor)}` +
          `  ${c.servidor.username}` +
          (c.servidor.prod ? '  PRODUÇÃO' : '') +
          (c.precisaIdentidade ? '  (sem companyId/userCode — rode server test)' : ''),
      );
    }

    for (const nome of jaExistiam) console.log(`  = ${nome} (já cadastrado, mantido)`);
    for (const i of ignorados) console.log(`  ignorado  ${i}`);

    const semMarca = candidatos.filter((c) => !c.servidor.prod).map((c) => c.nome);
    if (semMarca.length > 0) {
      console.log(
        `\nCONFIRA: estes NÃO foram marcados como produção, e portanto não terão\n` +
          `gate de senha. A marca vem do nome do servidor, que é um palpite.\n` +
          semMarca.map((n) => `  ${n}`).join('\n') +
          `\nCorrija o que estiver errado com: fluigctl server set-prod <nome>`,
      );
    }

    console.log('');
    for (const a of arquivos) {
      const aviso = avisoGit(a.path, garantirIgnorado(a.path, values.write));
      if (aviso) console.log(`  git  ${aviso}`);
    }

    if (values.write) {
      saveConfig(config);
      console.log(`\n${novos.length} servidor(es) gravados em ${configPath()}.`);
    } else {
      console.log(`\n${novos.length} servidor(es) a importar. Repita com --write para gravar.`);
    }

    if (!values['with-passwords']) {
      if (values.write && novos.length > 0) {
        console.log('Nenhuma senha foi importada. Defina as variáveis, ou repita com --with-passwords:');
        for (const nome of novos) console.log(`  export ${config.servers[nome]!.passwordEnv}='...'`);
      }
      return;
    }

    const ids = machineIds();
    const destino = envFilePath();
    const semSenha: string[] = [];
    console.log(`\nSenhas (${destino}, permissão 600):`);
    for (const c of candidatos) {
      const servidor = config.servers[c.nome];
      if (!servidor) continue;
      const achada = senhaNosArquivos(servidor, arquivos, ids);
      if (!achada) {
        semSenha.push(c.nome);
        continue;
      }
      const como = values.write ? gravarNoEnv(destino, servidor.passwordEnv, achada.senha) : 'a copiar';
      console.log(
        `  ${c.nome.padEnd(28)} ${servidor.passwordEnv}  ${como}` +
          (servidor.prod ? '  (produção: o push continua exigindo a senha digitada no terminal)' : ''),
      );
    }
    for (const nome of semSenha) {
      console.log(`  ${nome.padEnd(28)} sem senha que esta máquina decifre (cifrada noutra máquina?)`);
    }
    if (!values.write) console.log('Repita com --write para copiar.');
    return;
  }

  if (sub === 'rm') {
    const nome = resto[0];
    if (!nome) throw new ErroFluigctl('uso: fluigctl server rm <nome>', 2);
    saveConfig(removeServer(loadConfig(), nome));
    console.log(`${nome} removido de ${configPath()}`);
    return;
  }

  if (sub === 'password') {
    const { values, positionals } = parseArgs({ args: resto, allowPositionals: true, options: { 'password-file': { type: 'string' } } });
    const nome = positionals[0];
    if (!nome || positionals.length > 1) throw new ErroFluigctl('uso: fluigctl server password <nome> [--password-file <arquivo>]   (sem o arquivo, pergunta no terminal)', 2);
    const config = loadConfig();
    const servidor = config.servers[nome];
    if (!servidor) throw new ErroFluigctl(`o servidor "${nome}" não está cadastrado.`, 3);
    const senha = await senhaNova(values['password-file'], `${servidor.username}@${servidor.host}`, perguntar);
    // Prova antes de gravar, como o password-cmd: senha errada não substitui a que funciona.
    await entrar(serverUrl(servidor), servidor.username, senha);
    gravarNoEnv(envFilePath(), servidor.passwordEnv, senha);
    // O comando de senha vem antes do arquivo: se ficasse, a senha nova seria ignorada.
    const tinhaComando = !!servidor.passwordCmd;
    if (tinhaComando) { delete servidor.passwordCmd; saveConfig(config); }
    console.log(`${nome}: senha conferida com login em ${serverUrl(servidor)} e gravada em ${envFilePath()} (${servidor.passwordEnv})${tinhaComando ? '; o comando de senha foi removido' : ''}.`);
    if (process.env[servidor.passwordEnv]) console.error(`aviso: a variável ${servidor.passwordEnv} está definida nesta sessão e continua valendo antes do arquivo.`);
    return;
  }

  if (sub === 'password-cmd') {
    const { values, positionals } = parseArgs({
      args: resto,
      allowPositionals: true,
      options: { clear: { type: 'boolean', default: false } },
    });
    const [nome, cmd] = positionals;
    const uso = 'uso: fluigctl server password-cmd <nome> "comando que imprime a senha" | --clear';
    if (!nome || positionals.length > 2 || (values.clear ? cmd !== undefined : !cmd)) throw new ErroFluigctl(uso, 2);
    const config = loadConfig();
    const servidor = config.servers[nome];
    if (!servidor) throw new ErroFluigctl(`o servidor "${nome}" não está cadastrado.`, 3);
    if (values.clear) {
      delete servidor.passwordCmd;
      saveConfig(config);
      console.log(`${nome}: comando de senha removido; a senha volta a vir de ${servidor.passwordEnv} ou do arquivo de senhas.`);
      return;
    }
    // Prova antes de gravar: um comando que não imprime a senha só seria descoberto no próximo push.
    const novo = { ...servidor, passwordCmd: cmd! };
    await login(serverUrl(novo), novo.username, senhaDoComando(novo));
    servidor.passwordCmd = cmd!;
    saveConfig(config);
    console.log(`${nome}: comando de senha gravado e conferido com login em ${serverUrl(novo)}.`);
    return;
  }

  if (sub === 'set-prod') {
    const { values, positionals } = parseArgs({
      args: resto,
      allowPositionals: true,
      options: { off: { type: 'boolean', default: false } },
    });

    const nome = positionals[0];
    if (!nome) throw new ErroFluigctl('uso: fluigctl server set-prod <nome> [--off]', 2);

    saveConfig(setProd(loadConfig(), nome, !values.off));
    console.log(
      values.off
        ? `${nome} deixou de ser produção — push passa a rodar sem confirmação.`
        : `${nome} marcado como produção — push passa a exigir a senha no terminal.`,
    );
    return;
  }

  if (sub === 'ui') {
    const { values } = parseArgs({
      args: resto,
      allowPositionals: true,
      options: { dir: { type: 'string' } },
    });
    return serverUi(values.dir === undefined ? {} : { dir: values.dir });
  }

  if (sub === 'test') {
    const nome = resto[0];
    if (!nome) throw new ErroFluigctl('uso: fluigctl server test <nome>', 2);

    const servidor = resolveServer(loadConfig(), nome);
    const resultado = await testServer(servidor, resolvePassword(servidor));

    if (saidaJson()) {
      emitirJson({ servidor: nome, url: serverUrl(servidor), login: true, ping: resultado.pingOk, userCode: resultado.userCode, companyId: resultado.companyId, divergencias: resultado.divergencias });
      if (!resultado.pingOk) throw new ErroFluigctl('a sessão não validou no ping', 7);
      return;
    }
    console.log(`${nome}: ${serverUrl(servidor)}`);
    console.log(`  login    ok`);
    console.log(`  ping     ${resultado.pingOk ? 'ok' : 'FALHOU (sessão não validou)'}`);
    console.log(`  usuário  ${resultado.userCode} · companyId ${resultado.companyId}`);
    for (const d of resultado.divergencias) console.log(`  aviso    ${d}`);

    if (!resultado.pingOk) throw new ErroFluigctl('a sessão não validou no ping', 7);
    return;
  }

  throw new ErroFluigctl(`subcomando desconhecido: server ${sub ?? ''}\n\n${usoGeral}`, 2);
}
