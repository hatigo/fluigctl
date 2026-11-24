#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
} from './config.js';
import { addServer, listServers, removeServer, setProd } from './commands/server.js';
import { serverUi } from './commands/server-ui.js';
import { checarDiagrama } from './diagram/check.js';
import { adicionarMembro, alterarGrupo, criarGrupo, excluirGrupo, listarGrupos, removerMembro, usuariosDoGrupo, verGrupo } from './commands/group.js';
import { linhaDeUsuario } from './commands/admin-comum.js';
import { semControle } from './saida-segura.js';
import { USO_USER, comandoUser } from './commands/user.js';
import { USO_ROLE, comandoRole } from './commands/role.js';
import { USO_REPLACEMENT, comandoReplacement } from './commands/replacement.js';
import { liberarVersao, versoesDoProcesso } from './commands/process-versions.js';
import { formatarTabela, lerParametro, lerRestricao, rodarDataset } from './commands/dataset-run.js';
import { abrirSolicitacao, aguardar, cancelarSolicitacao, formatarSolicitacao, lerCampo, lerSolicitacao, moverSolicitacao, resolverResponsavel } from './commands/request.js';
import { USO_CLONE, comandoClone } from './commands/request-clone.js';
import { USO_ANEXOS, comandoAnexos } from './commands/request-anexos.js';
import { estado as estadoDaSkill, instalarSkill, origensDasSkills, removerSkill } from './commands/skill.js';
import { pushDataset } from './commands/push-dataset.js';
import { pushDiagram } from './commands/push-diagram.js';
import { eventIdDoArquivo, pushEvent } from './commands/push-event.js';
import { pushForm } from './commands/push-form.js';
import { mecanismoIdDoArquivo, pushMechanism } from './commands/push-mechanism.js';
import { pushProcess } from './commands/push-process.js';
import { pushWcm } from './commands/push-wcm.js';
import {
  pullDataset,
  pullDiagram,
  pullEvent,
  pullForm,
  pullMechanism,
  pullProcess,
  pullWidget,
  listarWidgets,
  type ResultadoPull,
} from './commands/pull.js';
import { importCandidates, scanServersJson } from './import.js';
import { gravarNoEnv } from './env-file.js';
import { avisoGit, garantirIgnorado } from './gitignore.js';
import { machineIds, senhaNosArquivos } from './vscode-credentials.js';
import { changedArtifacts, comandoSugerido } from './commands/changed.js';
import { decideVersionOption } from './push/form-resolve.js';
import { promptPassword } from './prompt.js';
import { testServer } from './commands/server-test.js';
import { findUserByLogin, login } from './fluig/session.js';
import { descreverComando, detectarAtor, registrar } from './diario.js';
import { ativarSaidaJson, COMANDOS_COM_JSON_GERAL, emitirJson, saidaJson } from './saida-json.js';
import { ErroFluigctl } from './errors.js';
import { abrirVisualizador, diretorioDeEstado, executarServidor, fecharVisualizador } from './diagram/viewer.js';
import { EdicaoInvalida, aplicarEdicao } from './diagram/edit.js';
import { garantirFontes, textosSemFonte } from './diagram/fonts.js';
import { garantirLosangos, poligonosSemPontos } from './diagram/gateways.js';
import { formasSemEstilo, garantirVisual } from './diagram/visual.js';
import { encaixarErros, errosForaDoCanto } from './diagram/erros.js';
import { novoProcesso } from './diagram/novo.js';
import { USO_EDICAO, comandoEdicaoDiagrama, ehComandoDeEdicao } from './commands/diagram-edit.js';
import { criarFormulario, lerCampo as lerCampoDeFormulario } from './commands/form-new.js';
import { abrirPreview, consultaDoServidor, fecharPreview, executarServidorPreview } from './form/preview-session.js';
import { baixarStyleGuide, diretorioDoCache } from './form/style-guide.js';
import type { ContextoPreview, ModoPreview } from './form/frame-api.js';
import { runWebApp } from './web/session.js';
import { USO_DB, comandoDb } from './commands/db.js';
import { USO_SQL, comandoSql } from './commands/sql.js';
import { USO_ACTIVITY, comandoActivity } from './commands/activity.js';
import { USO_ASK, comandoAsk, comandoQuestions } from './commands/ask.js';
import { USO_INBOX, comandoInbox } from './commands/inbox.js';
import { USO_CONTEXT, comandoContext } from './commands/context.js';
import { USO_PROPOSE, comandoPolicy, comandoPropose, comandoProposals } from './commands/propose.js';
import { lerPolitica, servidorEhProducao } from './politica.js';
import { USO_LINT, comandoLint } from './commands/lint.js';
import { USO_COMPARE, comandoCompare } from './commands/compare.js';
import { USO_LOGS, comandoLogs } from './commands/logs.js';
import { lintAntesDoPush } from './commands/lint-antes-do-push.js';
import { USO_PULL_ALL, comandoPullAll } from './commands/pull-all.js';
import { USO_WATCH, comandoWatch } from './commands/watch.js';
import { USO_DIFF, comandoDiff } from './commands/diff.js';
import { USO_FILA, comandoFila } from './commands/request-fila.js';
import { USO_FIND, comandoFind } from './commands/request-find.js';
import { USO_TASK, comandoTask } from './commands/task.js';
import { USO_PRAZOS, comandoPrazos } from './commands/prazos.js';
import { USO_SAUDE, comandoSaude } from './commands/request-saude.js';
import { USO_DIAGNOSE, comandoDiagnose } from './commands/request-diagnose.js';
import { USO_ABERTAS, comandoAbertas } from './commands/process-abertas.js';
import { USO_PROCESS_ADMIN, comandoProcessAdmin, ehProcessAdmin } from './commands/process-admin.js';
import { USO_API, comandoApi } from './commands/api.js';
import { USO_PROMOTE, comandoPromote } from './commands/promote.js';
import { USO_STATUS, comandoStatus } from './commands/status.js';
import { USO_USAGES, comandoUsages } from './commands/usages.js';
import { USO_NOVO, comandoDatasetNovo, comandoMecanismoNovo, comandoScriptNovo } from './commands/novo.js';
import { USO_RM, comandoRm, comandoSentence, pushSentenceCli } from './commands/rm-cli.js';
import { USO_DOCUMENT, comandoDocument } from './commands/document.js';
import { USO_FORM_RECORDS, comandoFormRecords, formatarTabelas, tabelasDaSolicitacao } from './commands/form-records.js';
import { SUBCOMANDOS_DATASET_ADMIN, USO_DATASET_ADMIN, comandoDatasetAdmin } from './commands/dataset-admin.js';
import { USO_JOB, comandoJob } from './commands/job.js';

const USO = `fluigctl — sobe datasets, formulários, widgets e processos para o TOTVS Fluig, e baixa esses artefatos

  fluigctl ui [pasta] [--no-open]
      abre um webapp local do workspace com cadastro/teste de servidores disponível,
      editor de diagramas e transferências controladas de datasets e sentenças RM.
      Edição local de código; produção fica no terminal. Ctrl+C encerra a sessão

  fluigctl server ls [--json]
  fluigctl server add <nome> --host H [--port P] [--ssl] --user U [--prod] [--password-cmd "cmd"]
  fluigctl server password-cmd <nome> "cmd" | --clear   (senha vinda de um cofre: Keychain, 1Password, pass)
  fluigctl server rm <nome>
  fluigctl server import <dir> [--write] [--with-passwords]
      traz os servidores dos .vscode/servers.json da extensão Fluiggers; com --with-passwords,
      copia as senhas (decifradas com a chave desta máquina) para o arquivo de senhas do fluigctl
  fluigctl server set-prod <nome> [--off]
  fluigctl server test <nome> [--json]
  fluigctl server ui [--dir <pasta>]      (para gente: precisa de um terminal de verdade)
      tela no terminal para cadastrar, rever, testar, marcar produção e remover servidores,
      e para importar os da extensão Fluiggers

  fluigctl skill [ls [--json] | install [--copy] [--force] | uninstall]
      põe (ou tira) as skills que ensinam um agente a publicar com o fluigctl
      (fluig-deploy) e a escrever no padrão dos projetos (fluig-patterns);
      sem argumento, diz onde elas estão e onde daria para instalar

  fluigctl diagram open <arquivo.process> [--no-open] [--foreground]
      abre no navegador um visualizador local que acompanha mudanças no arquivo
  fluigctl diagram close <arquivo.process>
      encerra o visualizador desse arquivo

  fluigctl group ls --server <nome> [--json]
  fluigctl group show <grupo> --server <nome> [--json]
  fluigctl group add <grupo> --server <nome> [--description D] [--dry-run]
  fluigctl group add-member <grupo> <login> --server <nome> [--dry-run]
  fluigctl group users <grupo> --server <nome> [--json]
  fluigctl group remove-member <grupo> <login> --server <nome> [--dry-run]
  fluigctl group update <grupo> --server <nome> --description D [--dry-run]
  fluigctl group delete <grupo> --server <nome> [--dry-run]
      grupos sem o painel do Fluig: listar, ver os membros (show: matrículas; users: login e nome), criar,
      pôr e tirar alguém, mudar a descrição e excluir

${USO_USER}

${USO_ROLE}

${USO_REPLACEMENT}

${USO_DOCUMENT}

  fluigctl process versions <processId> --server <nome> [--json]
  fluigctl process release <processId> --server <nome> [--dry-run]
      as versões do processo (qual roda, quais ficaram em edição) e liberar a em edição

  fluigctl form new <nome> --field <campo[!][:tipo[:Rótulo]]>... [--title T] [--forms <pasta>]
      cria forms/<nome>/<nome>.html como os formulários do Studio (style guide, form
      name="form"); tipos text, textarea, number, date, email, select e radio, com as
      opções no tipo: decisao!:radio(aprovado=Aprovar|reprovado=Reprovar):Decisão;
      o ! marca obrigatório e gera events/validateForm.js; publica-se com push form --create
  fluigctl form bootstrap --server <nome>
      baixa uma vez o Style Guide do servidor para o cache local (~/.local/state/fluigctl/form/styleguide);
      o form open lê tudo daí, sem depender do servidor aberto
  fluigctl form open <pasta-ou-html> [--no-open] [--foreground] [--server <nome>]
                      [--modo ADD|MOD|VIEW] [--atividade <n>] [--usuario <login>]
      abre no navegador um preview local do formulário em 127.0.0.1, isolado e somente leitura;
      renderiza offline a partir do cache do Style Guide e recarrega quando o arquivo muda;
      --modo/--atividade/--usuario simulam o contexto de execução (eventos de servidor não rodam);
      --server habilita consultas reais de dataset pelo frame (DatasetFactory); sem ele, a chamada
      devolve erro explícito, sem dado inventado
  fluigctl form close <pasta-ou-html>
      encerra o preview desse formulário
${USO_FORM_RECORDS}

  fluigctl diagram new <processId> --name <nome> [--lane <raia>]... [--form <id|nome>]
                      [--category <categoria>] [--server <nome>] [--workflow <pasta>]
      cria workflow/diagrams/<processId>.process como o Studio grava: a pool com
      as raias (padrão: Solicitante) e o início ligado ao fim; abre sem alteração
      no Studio e se edita pelo diagram open

  fluigctl diagram show|add|timer|link|condition|assign|rename|remove|organize|straighten|undo|redo <arquivo.process> ...
      edita o diagrama pelo terminal, com as operações e o desfazer do visualizador (show aceita --json)
      (os elementos por id ou nome exato; diagram show lista). Exemplos:
        diagram add p.process --type humana --name "Conferir" --after "Aprovar" --before "Aprovado?"
        diagram add p.process --type temporizador --minutes 30 --after "Conferir"
        diagram timer p.process intermediatetimer37 --minutes 30
        diagram assign p.process "Conferir" --mechanism "Executor Atividade" --field idNode="Preencher" --field returns=1
        diagram link p.process "Aprovado?" "Fim" --when decisao=aprovado

  fluigctl diagram check <arquivo.process> [--except <id>]... [--group <id>] [--json] [--fix]
      confere um .process editado fora do Studio: referências do Graphiti,
      fluxos x formas, textos sem fonte, losangos sem pontos, formas sem estilo,
      elementos sem saída ou sem entrada, e o padrão de recuperação das service
      tasks; --fix acrescenta fontes, pontos e o visual do Studio que faltam
      e devolve ao canto da tarefa o evento de erro que ficou para trás

  fluigctl dataset run <nome> --server <nome> [--where campo=valor]... [--param nome=valor]... [--fields a,b]
                              [--order a,b] [--limit N] [--json | --full]
      roda o dataset no servidor e mostra as linhas. O fluigctl só consulta, mas o script do dataset RODA: um dataset que escreve
      escreve. --where aceita
      campo=valor, campo!=valor, campo~valor (% é curinga) e campo=inicio..fim e filtra por COLUNA (avisa se a coluna não existe);
      --param nome=valor manda uma constraint que o dataset recebe como PARÂMETRO, sem conferir coluna (é o caso do documentid
      de um dataset que consulta um formulário). --full mostra as mensagens inteiras em vez de cortá-las em 60 caracteres

  fluigctl request start <processId> --server <nome> [--field campo=valor]... [--comment C]
                              [--to <estado>] [--assignee X | --no-send] [--wait] [--dry-run]
${USO_DATASET_ADMIN}

${USO_JOB}

  fluigctl request start <processId> --server <nome> [--field campo=valor]... [--comment C] [--wait] [--dry-run]
  fluigctl request show <número> --server <nome> [--form] [--wait] [--json]
  fluigctl request move <número> --to <estado> --server <nome> [--field campo=valor]... [--comment C]
                              [--assignee X] [--from <estado>] [--wait] [--dry-run]
  fluigctl request cancel <número> --server <nome> --comment <motivo> [--dry-run]
      abre, mostra, movimenta e cancela solicitações sem a tela do Fluig. O show traz o histórico
      com a mensagem de falha das service tasks; tarefa de pool é assumida antes do move;
      --wait espera o job do servidor rodar as service tasks com execução posterior.
      --to no start escolhe a etapa de destino; --assignee escolhe o responsável dela (login, código,
      Pool:Group:<grupo> ou Pool:Role:<papel>); --no-send cria e deixa na atividade inicial.
      "Usuário destino não foi informado!" e "Papel selecionado não encontrado" saem com o mecanismo
      da etapa e o que conferir

${USO_CLONE}

${USO_ANEXOS}

${USO_TASK}

${USO_RM}

${USO_DB}

${USO_SQL}

${USO_LINT}
${USO_CONTEXT}
${USO_ACTIVITY}
${USO_PROPOSE}
${USO_ASK}
${USO_INBOX}

${USO_COMPARE}

${USO_DIFF}

${USO_WATCH}

${USO_LOGS}

${USO_NOVO}

${USO_USAGES}

${USO_STATUS}

${USO_PROMOTE}

${USO_ABERTAS}

${USO_PROCESS_ADMIN}

${USO_API}

${USO_DIAGNOSE}

${USO_FILA}

${USO_FIND}

${USO_PRAZOS}

${USO_SAUDE}

${USO_PULL_ALL}

  fluigctl changed [--since <ref>] [--server <nome>] [--json]
      lista o que mudou no git como artefatos do Fluig e sugere o comando de cada um; não envia nada

  fluigctl push dataset <arquivo.js> --server <nome> [--create] [--description D] [--dry-run]
  fluigctl push form <pasta/> --server <nome> [--document-id N] [--principal A] [--description D]
                              (--keep-version | --new-version) [--dry-run]
                              [--create [--parent-id N] [--dataset-name D] [--persistence-type form|list]]
  fluigctl push process <processId> --server <nome> [--workflow <pasta>] [--dry-run]
                              [--no-release] [--save-export <arquivo.xml>] [--base <export.xml>]
      publica os scripts de workflow/scripts/ num processo que já existe — pelo nome do
      .process que tem este id, como o Studio, ou pelo próprio id; o diagrama vai pelo push diagram
  fluigctl push widget <wcm/widget/nome> --server <nome> [--dry-run]
      empacota a widget num .war e envia; o servidor instala ou atualiza em segundo plano
  fluigctl push layout <wcm/layout/nome> --server <nome> [--dry-run]
      o mesmo para um layout WCM; o application.type da pasta é conferido contra o comando
  fluigctl push diagram <arquivo.process> --server <nome> [--dry-run] [--save-xml <arquivo>]
                              [--create] [--no-release]
      converte o diagrama no XML que o servidor importa e publica: nova versão, import e liberação;
      --create cria o processo que não existe no destino. O --dry-run converte sem rede e sem senha
  fluigctl push event <events/<id>.js> --server <nome> [--dry-run]
      publica o evento global; o id sai do nome do arquivo
  fluigctl push mechanism <mechanisms/<id>.js> --server <nome> [--create] [--name N] [--description D] [--dry-run]
      publica o mecanismo de atribuição customizado; --create cria o que não existe no destino

  fluigctl pull process <processId> --server <nome> [--workflow <pasta>] [--dry-run] [--overwrite]
      baixa os scripts do processo publicado para workflow/scripts/ (mesmo prefixo do push process)
  fluigctl pull dataset <nome> --server <nome> [--dry-run] [--overwrite]
      baixa o código do dataset para o datasets/**/<nome>.js que já existe, ou datasets/<nome>.js
  fluigctl pull form <pasta/> --server <nome> [--document-id N] [--dry-run] [--overwrite]
      baixa anexos e eventos do formulário (alvo resolvido como no push form) para a pasta
  fluigctl pull diagram <processId> --server <nome> [--workflow <pasta>] [--name <nome>] [--dry-run] [--overwrite]
      converte a definição publicada em workflow/diagrams/<nome>.process
  fluigctl pull widget [<code>] --server <nome> [--dry-run] [--overwrite] [--instalar-helper]
      baixa a widget instalada para wcm/widget/<code>; sem o código, lista as instaladas
      a leitura passa pela widget auxiliar do Fluiggers — --instalar-helper a publica no servidor
  fluigctl pull event [<eventId>] --server <nome> [--dry-run] [--overwrite]
      baixa os eventos globais para events/<eventId>.js; sem o id, traz todos os do servidor
  fluigctl pull mechanism [<id>] --server <nome> [--dry-run] [--overwrite]
      baixa os mecanismos customizados para mechanisms/<id>.js; sem o id, traz todos
      Só lê do servidor. Arquivo local diferente do servidor só é trocado com --overwrite;
      sem ele, se algum diferir, nada é gravado

A senha de cada servidor vem, nesta ordem: da variável de ambiente (ex.: FLUIG_CETENCO_HML_PASSWORD),
do comando de senha do servidor (server password-cmd; ex.: security find-generic-password -s fluig -w),
do arquivo de senhas do fluigctl (~/.config/fluigctl/env, permissão 600) ou do .vscode/servers.json
da extensão, da pasta atual para cima. O .vscode/servers.json é mantido no .gitignore.
Nenhuma senha é impressa, nem gravada no cadastro de servidores.

Códigos de saída — nada é escrito quando o código é 2 a 6:
  0  feito
  2  uso errado (inclui push form sem dizer o que fazer com a versão)
  3  servidor ou arquivo não encontrado
  4  a senha não está em nenhuma das fontes; é pergunta para o humano
  5  precisa de gente no terminal: produção, e a tela de servidores
  6  ambíguo ou sem correspondência; a mensagem diz a flag que resolve
  7  o servidor Fluig recusou a operação

--dry-run existe em todo push e pull: mostra o alvo e o que mudaria, sem escrever.
O push confere o código com o lint antes de enviar e avisa no erro padrão, sem bloquear; --no-lint desliga.`;


async function comandoServer(argv: string[]): Promise<void> {
  const sub = argv[0];
  const resto = argv.slice(1);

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
      },
    });

    const nome = positionals[0];
    if (!nome || !values.host || !values.user) {
      throw new ErroFluigctl('uso: fluigctl server add <nome> --host H --user U [--ssl] [--port P] [--prod] [--password-cmd "cmd"]', 2);
    }

    const porta = values.port ? Number(values.port) : values.ssl ? 443 : 80;
    if (!Number.isInteger(porta) || porta <= 0) {
      throw new ErroFluigctl(`porta inválida: ${values.port}`, 2);
    }

    // Cadastra provisoriamente para derivar passwordEnv, consulta o servidor
    // para descobrir companyId e userCode, e só então grava.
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
    const senha = resolvePassword(servidor);
    const url = serverUrl(servidor);

    const cookie = await login(url, servidor.username, senha);
    const usuario = await findUserByLogin(url, cookie, servidor.username);

    servidor.companyId = usuario.companyId;
    servidor.userCode = usuario.userCode;

    saveConfig(provisorio);
    console.log(
      `${nome} cadastrado: ${url} · companyId=${usuario.companyId} · ` +
        `userCode=${usuario.userCode} · senha em ${servidor.passwordCmd ? 'comando de senha' : servidor.passwordEnv}` +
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

    // Os servers.json carregam senha cifrada com a chave desta máquina: fora do git, sempre.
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

    // Copia as senhas da extensão para o arquivo próprio. O valor nunca é impresso.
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

  throw new ErroFluigctl(`subcomando desconhecido: server ${sub ?? ''}\n\n${USO}`, 2);
}

async function comandoPush(argv: string[]): Promise<void> {
  const tipo = argv[0];
  if (!ehTipoPush(tipo)) {
    throw new ErroFluigctl(
      `push aceita "dataset", "form", "process", "widget", "layout", "diagram", "event", "mechanism" ou "sentence" — recebi "${tipo ?? ''}"`,
      2,
    );
  }
  if (tipo === 'sentence') return pushSentenceCli(argv.slice(1));
  // O lint avisa antes de publicar e nunca bloqueia; --no-lint pula. A flag sai daqui: cada push tem um parser estrito.
  const semLint = argv.includes('--no-lint');
  if (semLint) argv = argv.filter((a) => a !== '--no-lint');
  if (!semLint) await lintAntesDoPush(tipo, argv.slice(1));
  if (tipo === 'process') return pushProcessCli(argv.slice(1));
  if (tipo === 'widget') return pushWcmCli(argv.slice(1), 'widget');
  if (tipo === 'layout') return pushWcmCli(argv.slice(1), 'layout');
  if (tipo === 'diagram') return pushDiagramCli(argv.slice(1));
  if (tipo === 'event') return pushEventCli(argv.slice(1));
  if (tipo === 'mechanism') return pushMechanismCli(argv.slice(1));

  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      create: { type: 'boolean', default: false },
      description: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'document-id': { type: 'string' },
      'parent-id': { type: 'string' },
      'dataset-name': { type: 'string' },
      'persistence-type': { type: 'string' },
      'description-field': { type: 'string' },
      principal: { type: 'string' },
      'new-version': { type: 'boolean', default: false },
      'keep-version': { type: 'boolean', default: false },
    },
  });

  if (tipo === 'form') return pushFormCli(values, positionals);

  const arquivo = positionals[0];
  if (!arquivo || !values.server) {
    throw new ErroFluigctl(
      'uso: fluigctl push dataset <arquivo.js> --server <nome> [--create] [--description D] [--dry-run]',
      2,
    );
  }

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);

  const r = await pushDataset({
    server: servidor,
    senha,
    arquivo,
    create: values.create,
    ...(values.description === undefined ? {} : { description: values.description }),
    dryRun: values['dry-run'],
    prompt: promptPassword,
  });

  const verbo = r.acao === 'create' ? 'criado' : 'atualizado';
  const alvo = `${values.server} (${serverUrl(servidor)})`;
  if (r.rascunho) console.error(`aviso: ${r.nome} tem rascunho não publicado no servidor (editor da tela Datasets): alguém está mexendo nele, e publicar o rascunho depois desfaz este push. Combine antes; veja com fluigctl dataset draft-check ${r.nome} --server ${values.server}`);
  if (values['dry-run']) {
    console.log(
      `[dry-run] ${r.nome} seria ${verbo} em ${alvo} — ${r.bytes} bytes` +
        (r.jaIgual ? ' (o servidor já tem este código)' : r.jaIgual === false ? ' (código diferente do servidor)' : '') +
        '. Nada foi enviado.',
    );
    return;
  }
  console.log(`${r.nome} ${verbo} em ${alvo} — ${r.bytes} bytes.`);
  if (r.backup) console.log(`  cópia do que estava no servidor: ${r.backup}`);
  if (r.conferido === true) console.log('  conferido: o servidor devolve o código local.');
  if (r.conferido === false) {
    throw new ErroFluigctl(
      `o servidor aceitou, mas o código que ele devolve NÃO é o local. ` +
        (r.backup ? `O anterior está em ${r.backup}.` : ''),
      7,
    );
  }
}

type ValoresPush = {
  server?: string | undefined;
  create?: boolean | undefined;
  description?: string | undefined;
  'dry-run'?: boolean | undefined;
  'document-id'?: string | undefined;
  'parent-id'?: string | undefined;
  'dataset-name'?: string | undefined;
  'persistence-type'?: string | undefined;
  'description-field'?: string | undefined;
  principal?: string | undefined;
  'new-version'?: boolean | undefined;
  'keep-version'?: boolean | undefined;
};

function inteiro(valor: string | undefined, flag: string): number | undefined {
  if (valor === undefined) return undefined;
  const n = Number(valor);
  if (!Number.isInteger(n) || n <= 0) {
    throw new ErroFluigctl(`${flag} precisa de um número inteiro positivo — recebi "${valor}"`, 2);
  }
  return n;
}

async function pushFormCli(values: ValoresPush, positionals: string[]): Promise<void> {
  const pasta = positionals[0];
  if (!pasta || !values.server) {
    throw new ErroFluigctl(
      'uso: fluigctl push form <pasta/> --server <nome> [--document-id N] [--dry-run]',
      2,
    );
  }

  const tipoPersistencia = values['persistence-type'];
  if (tipoPersistencia !== undefined && tipoPersistencia !== 'form' && tipoPersistencia !== 'list') {
    throw new ErroFluigctl(
      `--persistence-type aceita "form" ou "list" — recebi "${tipoPersistencia}"`,
      2,
    );
  }

  // Decidido antes de qualquer chamada de rede: sobrescrever a versão ativa é
  // irreversível e não pode acontecer por omissão.
  const versionOption = decideVersionOption({
    create: values.create ?? false,
    keepVersion: values['keep-version'] ?? false,
    newVersion: values['new-version'] ?? false,
  });

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);
  const documentId = inteiro(values['document-id'], '--document-id');
  const parentId = inteiro(values['parent-id'], '--parent-id');

  const r = await pushForm({
    server: servidor,
    senha,
    pasta,
    ...(documentId === undefined ? {} : { documentId }),
    create: values.create ?? false,
    ...(parentId === undefined ? {} : { parentId }),
    ...(values['dataset-name'] === undefined ? {} : { datasetName: values['dataset-name'] }),
    ...(tipoPersistencia === undefined ? {} : { persistenceType: tipoPersistencia }),
    ...(values['description-field'] === undefined
      ? {}
      : { descriptionField: values['description-field'] }),
    ...(values.description === undefined ? {} : { description: values.description }),
    ...(values.principal === undefined ? {} : { principal: values.principal }),
    ...(versionOption === undefined ? {} : { versionOption }),
    dryRun: values['dry-run'] ?? false,
    prompt: promptPassword,
  });

  for (const aviso of r.avisos) console.log(`aviso: ${aviso}`);
  if (r.camposNovos?.length) console.log(`campo(s) novo(s): ${r.camposNovos.join(', ')} (colunas novas na tabela do formulário: por isso a versão nova)`);
  else if (r.camposNovos && values['new-version']) console.log('sem campo novo: --keep-version também serviria, sem criar versão');

  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const detalhe =
    `${r.anexos} anexo(s), ${r.eventos} evento(s)` +
    (r.nomeEnviado === undefined
      ? ''
      : `, nome "${r.nomeEnviado}", campo descritor "${r.descritorEnviado ?? ''}"`);

  if (values['dry-run']) {
    console.log(
      r.acao === 'update'
        ? `[dry-run] ${r.nome} seria atualizado em ${alvo}, documentId ${r.documentId} — ${detalhe}. Nada foi enviado.`
        : `[dry-run] ${r.nome} seria criado em ${alvo}, na pasta ${r.criacao!.pasta}, dataset ${r.criacao!.dataset}, persistência ${r.criacao!.persistencia} — ${detalhe}. Nada foi enviado.`,
    );
    return;
  }

  console.log(
    r.acao === 'update'
      ? `${r.nome} atualizado em ${alvo}, documentId ${r.documentId} — ${detalhe}.`
      : `${r.nome} criado em ${alvo} com documentId ${r.documentId}, na pasta ${r.criacao!.pasta}, dataset ${r.criacao!.dataset} — ${detalhe}.`,
  );
}

async function pushProcessCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      workflow: { type: 'string', default: 'workflow' },
      'dry-run': { type: 'boolean', default: false },
      'no-release': { type: 'boolean', default: false },
      'save-export': { type: 'string' },
      base: { type: 'string' },
    },
  });

  const processId = positionals[0];
  if (!processId || !values.server) {
    throw new ErroFluigctl(
      'uso: fluigctl push process <processId> --server <nome> [--workflow <pasta>] [--dry-run] [--no-release]',
      2,
    );
  }

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);

  const r = await pushProcess({
    server: servidor,
    senha,
    processId,
    pastaWorkflow: values.workflow,
    dryRun: values['dry-run'],
    liberar: !values['no-release'],
    ...(values['save-export'] === undefined ? {} : { salvarExport: values['save-export'] }),
    ...(values.base === undefined ? {} : { base: values.base }),
    prompt: promptPassword,
  });

  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const lista = (ids: string[]) => (ids.length ? ids.join(', ') : '-');
  console.log(`${processId} em ${alvo}`);
  if (r.prefixoDosScripts) console.log(`  scripts              workflow/scripts/${r.prefixoDosScripts}.*.js (nome do .process deste id)`);
  console.log(`  alterados            ${lista(r.alterados)}`);
  console.log(`  iguais               ${lista(r.iguais)}`);
  if (r.semScriptLocal.length) console.log(`  sem script local     ${lista(r.semScriptLocal)} (ficam como estão)`);
  if (r.semEventoNoServidor.length) {
    console.log(`  sem evento no servidor ${lista(r.semEventoNoServidor)} (evento novo: publique o diagrama com push diagram)`);
  }

  if (values['dry-run']) {
    console.log(r.alterados.length ? '[dry-run] Nada foi enviado.' : '[dry-run] Nada a publicar.');
    return;
  }
  if (!r.publicado) {
    console.log('Nada a publicar: os scripts do servidor já são os do repositório.');
    return;
  }
  console.log(
    r.liberado === null
      ? `Publicado; versão nova em edição (--no-release). Import: ${r.mensagemImport || '-'}`
      : `Publicado e liberado. Import: ${r.mensagemImport || '-'} · Liberação: ${r.mensagemLiberacao || '-'}`,
  );
}

const TIPOS_PUSH = ['dataset', 'form', 'process', 'widget', 'layout', 'diagram', 'event', 'mechanism', 'sentence'] as const;
type TipoPush = (typeof TIPOS_PUSH)[number];
const ehTipoPush = (t: string | undefined): t is TipoPush =>
  t !== undefined && (TIPOS_PUSH as readonly string[]).includes(t);

async function pushEventCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  const arquivo = positionals[0];
  if (!arquivo || !values.server) {
    throw new ErroFluigctl('uso: fluigctl push event <events/<id>.js> --server <nome> [--dry-run]', 2);
  }

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);

  const r = await pushEvent({
    server: servidor,
    senha,
    arquivo,
    dryRun: values['dry-run'],
    prompt: promptPassword,
  });

  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const acao = r.novo ? 'criado' : 'atualizado';
  if (values['dry-run']) {
    console.log(
      `[dry-run] evento global ${r.eventId} seria ${acao} em ${alvo} — ${r.bytes} bytes` +
        (r.novo ? '' : r.jaIgual ? ' (o servidor já tem este código)' : ' (código diferente do servidor)') +
        `. O servidor ficaria com ${r.eventos} evento(s). Nada foi enviado.`,
    );
    return;
  }
  console.log(`evento global ${r.eventId} ${acao} em ${alvo} — ${r.bytes} bytes; o servidor tem ${r.eventos}.`);
  if (r.conferido === true) console.log('  conferido: o servidor devolve o código local.');
  if (r.conferido === false) {
    throw new ErroFluigctl(`o servidor aceitou, mas o código que ele devolve NÃO é o local.`, 7);
  }
}

async function pushMechanismCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      create: { type: 'boolean', default: false },
      name: { type: 'string' },
      description: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  const arquivo = positionals[0];
  if (!arquivo || !values.server) {
    throw new ErroFluigctl(
      'uso: fluigctl push mechanism <mechanisms/<id>.js> --server <nome> [--create] [--name N] [--description D] [--dry-run]',
      2,
    );
  }

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);

  const r = await pushMechanism({
    server: servidor,
    senha,
    arquivo,
    criar: values.create,
    ...(values.name === undefined ? {} : { nome: values.name }),
    ...(values.description === undefined ? {} : { descricao: values.description }),
    dryRun: values['dry-run'],
    prompt: promptPassword,
  });

  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const acao = r.acao === 'create' ? 'criado' : 'atualizado';
  if (values['dry-run']) {
    console.log(
      `[dry-run] mecanismo ${r.mecanismoId} seria ${acao} em ${alvo} — ${r.bytes} bytes` +
        (r.jaIgual === undefined ? '' : r.jaIgual ? ' (o servidor já tem este código)' : ' (código diferente do servidor)') +
        `. nome "${r.nome}", descrição "${r.descricao}". Nada foi enviado.`,
    );
    return;
  }
  console.log(`mecanismo ${r.mecanismoId} ${acao} em ${alvo} — ${r.bytes} bytes.`);
  if (r.conferido === true) console.log('  conferido: o servidor devolve o código local.');
  if (r.conferido === false) {
    throw new ErroFluigctl(`o servidor aceitou, mas o código que ele devolve NÃO é o local.`, 7);
  }
}

async function pushWcmCli(argv: string[], tipo: 'widget' | 'layout'): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  const pasta = positionals[0];
  if (!pasta || !values.server) {
    throw new ErroFluigctl(
      `uso: fluigctl push ${tipo} <wcm/${tipo}/nome> --server <nome> [--dry-run]`,
      2,
    );
  }

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);

  const r = await pushWcm({
    server: servidor,
    senha,
    pasta,
    tipo,
    dryRun: values['dry-run'],
    prompt: promptPassword,
  });

  const detalhe = `${r.codigo}.war — ${r.entradas} arquivo(s), ${r.bytes} bytes`;
  console.log(
    values['dry-run']
      ? `[dry-run] ${detalhe} seria enviado para ${r.url}. Nada foi enviado.`
      : `${detalhe} enviado para ${values.server} (${serverUrl(servidor)}). ` +
          'A instalação acontece em segundo plano no servidor.',
  );
  if (r.aviso) console.log(`  aviso: ${r.aviso}`);
}

async function pushDiagramCli(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      'dry-run': { type: 'boolean', default: false },
      'save-xml': { type: 'string' },
      create: { type: 'boolean', default: false },
      'no-release': { type: 'boolean', default: false },
    },
  });

  const arquivo = positionals[0];
  if (!arquivo || !values.server) {
    throw new ErroFluigctl(
      'uso: fluigctl push diagram <arquivo.process> --server <nome> [--dry-run] [--save-xml <arquivo>] [--create] [--no-release]',
      2,
    );
  }

  // O dry-run não abre sessão: só usa o companyId do cadastro. Publicar precisa da senha.
  const servidor = resolveServer(loadConfig(), values.server);
  const senha = values['dry-run'] ? undefined : resolvePassword(servidor);

  const r = await pushDiagram({
    server: servidor,
    nomeServidor: values.server,
    arquivo,
    dryRun: values['dry-run'],
    ...(values['save-xml'] === undefined ? {} : { salvarXml: values['save-xml'] }),
    ...(senha === undefined ? {} : { senha, prompt: promptPassword }),
    criar: values.create,
    liberar: !values['no-release'],
  });

  const c = r.contagens;
  console.log(`${r.processId} versão ${r.versao} para ${values.server} (companyId ${servidor.companyId})`);
  console.log(`  formId               ${r.formId}`);
  console.log(`  estados              ${c.estados}`);
  console.log(`  links                ${c.links}`);
  console.log(`  raias                ${c.raias}`);
  console.log(`  bendpoints           ${c.dobras}`);
  console.log(`  condições            ${c.condicoes}`);
  console.log(`  anotações            ${c.anotacoes}`);
  console.log(`  scripts              ${c.eventos}`);
  console.log(`  imagem               ${r.imagem.nome} (${r.imagem.origem === 'studio' ? 'do Studio' : 'gerada'}, ${r.imagem.bytes} bytes)`);
  for (const aviso of r.avisos) console.log(`aviso: ${aviso}`);
  if (values['save-xml']) console.log(`XML gravado em ${values['save-xml']}.`);
  if (values['dry-run']) {
    console.log('[dry-run] Nada foi enviado.');
    return;
  }
  const alvo = `${values.server} (${serverUrl(servidor)})`;
  console.log(
    `${r.processId} ${r.criado ? 'criado' : 'publicado'} em ${alvo} com formId ${r.formId}. Import: ${r.mensagemImport || '-'}` +
      (r.liberado === null ? ' · versão em edição (--no-release)' : ` · Liberação: ${r.mensagemLiberacao || '-'}`),
  );
}

const TIPOS_PULL = ['process', 'dataset', 'form', 'diagram', 'widget', 'event', 'mechanism'] as const;
type TipoPull = (typeof TIPOS_PULL)[number];
const ehTipoPull = (t: string | undefined): t is TipoPull =>
  t !== undefined && (TIPOS_PULL as readonly string[]).includes(t);

async function comandoPull(argv: string[]): Promise<void> {
  if (argv[0] === 'all') return comandoPullAll(argv.slice(1));
  const tipo = argv[0];
  const uso =
    'uso: fluigctl pull process <processId> --server <nome> [--workflow <pasta>] [--dry-run] [--overwrite]\n' +
    '     fluigctl pull dataset <nome> --server <nome> [--dry-run] [--overwrite]\n' +
    '     fluigctl pull form <pasta/> --server <nome> [--document-id N] [--dry-run] [--overwrite]\n' +
    '     fluigctl pull diagram <processId> --server <nome> [--workflow <pasta>] [--name <nome>] [--dry-run] [--overwrite]\n' +
    '     fluigctl pull widget [<code>] --server <nome> [--dry-run] [--overwrite] [--instalar-helper]\n' +
    '     fluigctl pull event [<eventId>] --server <nome> [--dry-run] [--overwrite]\n' +
    '     fluigctl pull mechanism [<id>] --server <nome> [--dry-run] [--overwrite]\n' +
    '     fluigctl pull all --server <nome> --into <pasta> [--only datasets,eventos,mecanismos,processos] [--dry-run] [--allow-git]';
  if (!ehTipoPull(tipo)) throw new ErroFluigctl(uso, 2);

  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      workflow: { type: 'string', default: 'workflow' },
      'dry-run': { type: 'boolean', default: false },
      overwrite: { type: 'boolean', default: false },
      'document-id': { type: 'string' },
      name: { type: 'string' },
      'instalar-helper': { type: 'boolean', default: false },
    },
  });
  const nome = positionals[0];
  if (!values.server || (!nome && !['widget', 'event', 'mechanism'].includes(tipo))) throw new ErroFluigctl(uso, 2);

  const servidor = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(servidor);
  const comum = { server: servidor, senha, dryRun: values['dry-run'], sobrescrever: values.overwrite };

  let r: ResultadoPull;
  const plural: Record<TipoPull, string> = {
    process: 'processos',
    dataset: 'datasets',
    form: 'formulários',
    diagram: 'diagramas',
    widget: 'widgets',
    event: 'eventos globais',
    mechanism: 'mecanismos de atribuição',
  };
  console.log(`${nome ?? plural[tipo]} de ${values.server} (${serverUrl(servidor)})`);
  if (tipo === 'widget') {
    // Sem código é só listagem: o equivalente CLI do seletor da extensão.
    if (!nome) {
      for (const w of await listarWidgets({ server: servidor, senha })) {
        console.log(`  ${w.code.padEnd(32)} ${w.title}${w.description ? ` — ${w.description}` : ''}`);
      }
      return;
    }
    const w = await pullWidget({
      ...comum,
      nome,
      instalarHelper: values['instalar-helper'],
      prompt: promptPassword,
    });
    console.log(`  code ${w.code}`);
    if (w.helperInstalado) console.log('  a widget auxiliar do Fluiggers foi publicada neste servidor agora');
    for (const aviso of w.avisos) console.log(`  aviso: ${aviso}`);
    if (w.ignorados.length) {
      console.log(`  no .war, sem lugar na pasta (ficam de fora)  ${w.ignorados.join(', ')}`);
    }
    if (w.soLocais.length) console.log(`  só no local         ${w.soLocais.join(', ')} (ficam como estão)`);
    r = w;
  } else if (tipo === 'process') {
    r = await pullProcess({ ...comum, processId: nome!, pastaWorkflow: values.workflow });
    if (r.novos.length + r.iguais.length + r.diferentes.length === 0) {
      console.log('  o processo publicado não tem scripts.');
      return;
    }
  } else if (tipo === 'event') {
    const e = await pullEvent({
      ...comum,
      raiz: '.',
      ...(nome === undefined ? {} : { eventId: nome }),
    });
    console.log(`  evento(s)  ${e.eventos.map((x) => x.eventId).join(', ')}`);
    r = e;
  } else if (tipo === 'mechanism') {
    const m = await pullMechanism({
      ...comum,
      raiz: '.',
      ...(nome === undefined ? {} : { mecanismoId: nome }),
    });
    console.log(`  mecanismo(s)  ${m.mecanismos.map((x) => x.mecanismoId).join(', ')}`);
    r = m;
  } else if (tipo === 'diagram') {
    r = await pullDiagram({
      ...comum, processId: nome!, pastaWorkflow: values.workflow,
      ...(values.name ? { nomeDoArquivo: values.name } : {}),
    });
  } else if (tipo === 'form') {
    const documentId = values['document-id'] === undefined ? undefined : Number(values['document-id']);
    if (documentId !== undefined && !(Number.isInteger(documentId) && documentId > 0)) {
      throw new ErroFluigctl(`--document-id precisa ser um número: ${values['document-id']}`, 2);
    }
    const f = await pullForm({ ...comum, pasta: nome!, ...(documentId === undefined ? {} : { documentId }) });
    console.log(`  documentId ${f.documentId}, versão ${f.versao}`);
    for (const aviso of f.avisos) console.log(`  aviso: ${aviso}`);
    if (f.soLocais.length) console.log(`  só no local         ${f.soLocais.join(', ')} (ficam como estão)`);
    r = f;
  } else {
    r = await pullDataset({ ...comum, nome: nome! });
  }

  const lista = (arquivos: string[]) => (arquivos.length ? arquivos.join(', ') : '-');
  console.log(`  novos                ${lista(r.novos)}`);
  console.log(`  iguais               ${lista(r.iguais)}`);
  console.log(`  diferentes           ${lista(r.diferentes)}`);
  if (values['dry-run']) {
    console.log(
      r.diferentes.length && !values.overwrite
        ? '[dry-run] Nada foi gravado. Os diferentes só são trocados com --overwrite.'
        : '[dry-run] Nada foi gravado.',
    );
    return;
  }
  console.log(r.gravados.length ? `Gravados: ${r.gravados.join(', ')}` : 'Nada a gravar: o repositório já tem o que está no servidor.');
}

function comandoChanged(argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: {
      since: { type: 'string' },
      server: { type: 'string', short: 's' },
    },
  });

  const { raiz, artefatos } = changedArtifacts(process.cwd(), values.since);
  const origem = values.since ? `desde ${values.since}, mais o working tree` : 'no working tree';
  if (saidaJson()) {
    emitirJson({ raiz, desde: values.since ?? null, total: artefatos.length, artefatos: artefatos.map((a) => ({ ...a, comando: comandoSugerido(a, values.server ?? '<servidor>') })) });
    return;
  }
  if (artefatos.length === 0) {
    console.log(`nada a publicar ${origem} (${raiz}).`);
    return;
  }

  console.log(`${artefatos.length} artefato(s) alterado(s) ${origem} — rode na raiz ${raiz}:`);
  for (const a of artefatos) {
    console.log(`  ${comandoSugerido(a, values.server ?? '<servidor>')}`);
    if (a.tipo === 'form' && a.camposNovos.length > 0) {
      console.log(`      campos novos (exigem --new-version): ${a.camposNovos.join(', ')}`);
    }
    if (a.tipo === 'form' && a.htmlNovo) console.log('      formulário novo no git: confira se já existe no servidor');
    if (a.tipo === 'process') console.log(`      eventos alterados: ${a.eventos.join(', ')}`);
  }
  console.log('\nTire o --dry-run de cada um depois de conferir. Nada foi enviado.');
}

function comandoSkill(argv: string[]): void {
  const sub = argv[0] ?? 'ls';
  const uso =
    'uso: fluigctl skill [ls]\n' +
    '     fluigctl skill install [--dir <pasta>] [--copy] [--force] [--dry-run]\n' +
    '     fluigctl skill uninstall [--dir <pasta>] [--dry-run]';

  if (sub === 'ls') {
    if (argv.length > 1) throw new ErroFluigctl('uso: fluigctl skill ls [--json]', 2);
    let origens: string[];
    try {
      origens = origensDasSkills();
    } catch (erro) {
      throw new ErroFluigctl((erro as Error).message, 3);
    }
    if (saidaJson()) {
      emitirJson({ skills: origens, instalacoes: estadoDaSkill(undefined, origens).map((e) => ({ destino: e.destino, pastaExiste: e.pastaExiste, instalada: e.instalada, ...(e.como === undefined ? {} : { como: e.como }), ...(e.nossa === undefined ? {} : { nossa: e.nossa }), desatualizada: !!e.desatualizada })) });
      return;
    }
    console.log('estas são as skills que vêm com o fluigctl:');
    for (const o of origens) console.log(`  ${o}`);
    console.log('');
    for (const e of estadoDaSkill(undefined, origens)) {
      const situacao = !e.instalada
        ? e.pastaExiste
          ? 'não instalada'
          : 'não instalada (a pasta de skills ainda não existe)'
        : e.nossa !== true
          ? 'ocupada por outra coisa, e o fluigctl não mexe nela'
          : `${e.como === 'link' ? 'instalada como link para o repositório' : 'instalada como cópia'}${e.desatualizada ? ', e desatualizada' : ''}`;
      console.log(`  ${e.destino}\n      ${situacao}`);
    }
    console.log('\n"fluigctl skill install" põe as skills onde os agentes procuram.');
    return;
  }

  if (sub !== 'install' && sub !== 'uninstall') throw new ErroFluigctl(uso, 2);

  const { values } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      dir: { type: 'string' },
      copy: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const comuns = {
    ...(values.dir === undefined ? {} : { dir: values.dir }),
    dryRun: values['dry-run'],
  };

  if (sub === 'install') {
    const r = instalarSkill({ ...comuns, copiar: values.copy, forcar: values.force });
    for (const f of r.feito) {
      console.log(`${f.acao === 'ja estava' ? 'já estava' : f.acao === 'atualizada' ? 'atualizada' : 'instalada'}: ${f.destino} (${f.como === 'link' ? 'link para o repositório' : 'cópia'})`);
    }
    for (const x of r.recusados) console.log(`recusado: ${x.destino} — ${x.motivo}`);
    if (values['dry-run']) console.log('[dry-run] Nada foi escrito.');
    else if (r.feito.length > 0) console.log('\nUm agente que leia esse diretório passa a ver as skills na próxima sessão.');
    if (r.recusados.length > 0) throw new ErroFluigctl('havia skill ocupada; nada dela foi tocado', 6);
    return;
  }

  const r = removerSkill(comuns);
  for (const d of r.removidos) console.log(`removida: ${d}`);
  for (const x of r.recusados) console.log(`recusado: ${x.destino} — ${x.motivo}`);
  if (r.removidos.length === 0 && r.recusados.length === 0) console.log('não havia skill do fluigctl instalada.');
  if (values['dry-run']) console.log('[dry-run] Nada foi removido.');
}

async function comandoGroup(argv: string[]): Promise<void> {
  const sub = argv[0];
  const uso =
    'uso: fluigctl group ls --server <nome>\n' +
    '     fluigctl group show <grupo> --server <nome>\n' +
    '     fluigctl group add <grupo> --server <nome> [--description D] [--dry-run]\n' +
    '     fluigctl group add-member <grupo> <login> --server <nome> [--dry-run]\n' +
    '     fluigctl group users <grupo> --server <nome>\n' +
    '     fluigctl group remove-member <grupo> <login> --server <nome> [--dry-run]\n' +
    '     fluigctl group update <grupo> --server <nome> --description D [--dry-run]\n' +
    '     fluigctl group delete <grupo> --server <nome> [--dry-run]';
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      description: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (!values.server || !sub) throw new ErroFluigctl(uso, 2);
  const servidor = resolveServer(loadConfig(), values.server);
  const o = { server: servidor, senha: resolvePassword(servidor), prompt: promptPassword };
  const alvo = `${values.server} (${serverUrl(servidor)})`;
  const dry = values['dry-run'];

  if (sub === 'ls') {
    const grupos = await listarGrupos(o);
    if (saidaJson()) { emitirJson(grupos.sort((a, b) => a.groupId.localeCompare(b.groupId))); return; }
    if (grupos.length === 0) console.log(`nenhum grupo em ${alvo}`);
    for (const g of grupos.sort((a, b) => a.groupId.localeCompare(b.groupId))) console.log(`${g.groupId}${g.descricao && g.descricao !== g.groupId ? `  ${g.descricao}` : ''}`);
    return;
  }
  const grupo = positionals[0];
  if (!grupo) throw new ErroFluigctl(uso, 2);
  if (sub === 'show') {
    const r = await verGrupo(o, grupo);
    if (saidaJson()) { emitirJson({ grupo: r.grupo, membros: r.membros }); return; }
    console.log(`${r.grupo.groupId}  ${r.grupo.descricao}`);
    console.log(r.membros.length ? r.membros.map((m) => `  ${m}`).join('\n') : '  (sem membros)');
    return;
  }
  if (sub === 'add') {
    const r = await criarGrupo(o, grupo, values.description ?? grupo, dry);
    if (r.jaExistia) console.log(`o grupo ${grupo} já existe em ${alvo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] o grupo ${grupo} seria criado em ${alvo}. Nada foi enviado.`);
    else console.log(`grupo ${grupo} criado em ${alvo} (conferido na lista do servidor)`);
    return;
  }
  if (sub === 'add-member') {
    const usuario = positionals[1];
    if (!usuario) throw new ErroFluigctl(uso, 2);
    const r = await adicionarMembro(o, grupo, usuario, dry);
    if (r.jaEstava) console.log(`${usuario} (${r.colleagueId}) já está no grupo ${grupo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] ${usuario} (${r.colleagueId}) entraria no grupo ${grupo} em ${alvo}. Nada foi enviado.`);
    else console.log(`${usuario} (${r.colleagueId}) entrou no grupo ${grupo} (conferido no servidor)`);
    return;
  }
  if (sub === 'users') {
    const r = await usuariosDoGrupo(o, grupo);
    if (saidaJson()) { emitirJson(r.usuarios); return; }
    if (r.usuarios.length === 0) console.log(`o grupo ${r.grupo.code} não tem membros`);
    for (const u of r.usuarios) console.log(semControle(linhaDeUsuario(u)));
    return;
  }
  if (sub === 'remove-member') {
    const usuario = positionals[1];
    if (!usuario) throw new ErroFluigctl(uso, 2);
    const r = await removerMembro(o, grupo, usuario, dry);
    if (r.naoEstava) console.log(`${usuario} (${r.colleagueId}) não está no grupo ${grupo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] ${usuario} (${r.colleagueId}) sairia do grupo ${grupo} em ${alvo}. Nada foi enviado.`);
    else console.log(`${usuario} (${r.colleagueId}) saiu do grupo ${grupo} (conferido no servidor)`);
    return;
  }
  if (sub === 'update') {
    if (values.description === undefined) throw new ErroFluigctl(uso, 2);
    const r = await alterarGrupo(o, grupo, values.description, dry);
    if (r.igual) console.log(`o grupo ${grupo} já tem essa descrição; nada foi feito`);
    else if (dry) console.log(`[dry-run] a descrição do grupo ${grupo} mudaria em ${alvo}. Nada foi enviado.`);
    else console.log(`descrição do grupo ${grupo} alterada em ${alvo} (conferido no servidor)`);
    return;
  }
  if (sub === 'delete') {
    const r = await excluirGrupo(o, grupo, dry);
    if (r.naoExistia) console.log(`o grupo ${grupo} não existe em ${alvo}; nada foi feito`);
    else if (dry) console.log(`[dry-run] o grupo ${grupo} seria excluído em ${alvo}; ${r.membros} membro(s) saem dele, e tarefa atribuída ao grupo fica sem responsável. Nada foi enviado.`);
    else console.log(`grupo ${grupo} excluído em ${alvo} (conferido no servidor)`);
    return;
  }
  throw new ErroFluigctl(uso, 2);
}

async function comandoProcess(argv: string[]): Promise<void> {
  const sub = argv[0];
  if (sub === 'open-requests') return comandoAbertas(argv.slice(1));
  if (ehProcessAdmin(sub)) return comandoProcessAdmin(sub, argv.slice(1));
  const uso =
    'uso: fluigctl process versions <processId> --server <nome>\n' +
    '     fluigctl process release <processId> --server <nome> [--dry-run]\n' +
    '     fluigctl process open-requests [<processId>] --server <nome> [--lista] [--json]';
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: { server: { type: 'string', short: 's' }, 'dry-run': { type: 'boolean', default: false } },
  });
  const processId = positionals[0];
  if (!values.server || !processId || (sub !== 'versions' && sub !== 'release')) throw new ErroFluigctl(uso, 2);
  const servidor = resolveServer(loadConfig(), values.server);
  const o = { server: servidor, senha: resolvePassword(servidor), prompt: promptPassword };
  if (sub === 'versions') {
    const versoes = await versoesDoProcesso(o, processId);
    if (versoes.length === 0) throw new ErroFluigctl(`o processo "${processId}" não existe em ${serverUrl(servidor)}`, 6);
    if (saidaJson()) { emitirJson(versoes); return; }
    for (const v of versoes) {
      const estado = v.emUso ? 'em uso (liberada)' : v.emEdicao ? 'em edição' : v.ativa ? 'liberada' : 'antiga';
      console.log(`v${v.versao}  ${estado}${v.bloqueada ? ', bloqueada' : ''}`);
    }
    return;
  }
  const r = await liberarVersao(o, processId, values['dry-run']);
  if (values['dry-run']) console.log(`[dry-run] a versão ${r.versao} de ${processId} seria liberada. Nada foi enviado.`);
  else console.log(`versão ${r.versao} de ${processId} liberada${r.mensagem ? ` — ${r.mensagem.slice(0, 200)}` : ''}`);
}

async function comandoDataset(argv: string[]): Promise<void> {
  if (argv[0] === 'new') return comandoDatasetNovo(argv.slice(1));
  if (SUBCOMANDOS_DATASET_ADMIN.includes(argv[0] ?? '')) return comandoDatasetAdmin(argv);
  const uso =
    'uso: fluigctl dataset run <nome> --server <nome> [--where campo=valor]... [--param nome=valor]... [--fields a,b] [--order a,b] [--limit N] [--json | --full]\n     fluigctl dataset new <nome> [--folder <pasta>] [--required NOME]... [--constraint NOME]... [--column NOME]...';
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      where: { type: 'string', multiple: true },
      param: { type: 'string', multiple: true },
      fields: { type: 'string' },
      order: { type: 'string' },
      limit: { type: 'string' },
      json: { type: 'boolean', default: false },
      full: { type: 'boolean', default: false },
    },
  });
  const nome = positionals[0];
  if (argv[0] !== 'run' || !nome || positionals.length !== 1 || !values.server) throw new ErroFluigctl(uso, 2);
  const lista = (v: string | undefined) => v?.split(',').map((x) => x.trim()).filter(Boolean);
  let limite: number | undefined;
  if (values.limit !== undefined) {
    limite = Number(values.limit);
    if (!Number.isInteger(limite) || limite < 1) throw new ErroFluigctl(`--limit "${values.limit}": use um inteiro positivo`, 2);
  }
  const servidor = resolveServer(loadConfig(), values.server);
  const r = await rodarDataset(
    {
      server: servidor,
      senha: resolvePassword(servidor),
      campos: lista(values.fields),
      restricoes: (values.where ?? []).map(lerRestricao),
      parametros: (values.param ?? []).map(lerParametro),
      ordem: lista(values.order),
      limite,
    },
    nome,
  );
  if (values.json) {
    console.log(JSON.stringify(r.linhas, null, 2));
    return;
  }
  console.log(formatarTabela(r, values.full ? Infinity : undefined));
  console.log(`\n${r.linhas.length} linha(s)`);
  for (const aviso of r.avisos) console.log(`aviso: ${aviso}`);
}

async function comandoRequest(argv: string[]): Promise<void> {
  const sub = argv[0];
  if (sub === 'diagnose') return comandoDiagnose(argv.slice(1));
  if (sub === 'stuck') return comandoFila(argv.slice(1));
  if (sub === 'find') return comandoFind(argv.slice(1));
  if (sub === 'prazos') return comandoPrazos(argv.slice(1));
  if (sub === 'health') return comandoSaude(argv.slice(1));
  if (sub === 'clone') return comandoClone(argv.slice(1));
  if (sub === 'attachments' || sub === 'observations' || sub === 'observe') return comandoAnexos(sub, argv.slice(1));
  const uso =
    'uso: fluigctl request start <processId> --server <nome> [--field campo=valor]... [--comment C] [--to <estado>] [--assignee X | --no-send] [--wait] [--dry-run]\n' +
    '     fluigctl request show <número> --server <nome> [--form] [--wait] [--json]\n' +
    '     fluigctl request move <número> --to <estado> --server <nome> [--field campo=valor]... [--comment C] [--assignee X] [--from <estado>] [--wait] [--dry-run]\n' +
    '     fluigctl request clone|attachments|observations|observe <número> ... (veja fluigctl help)\n' +
    '     fluigctl request cancel <número> --server <nome> --comment <motivo> [--dry-run]\n' +
    '     fluigctl request diagnose <número> --server <nome> [--log] [--json]\n' +
    '     fluigctl request stuck --server <nome> [--process <id>] [--parada-ha 3d] [--todas] [--limite 30] [--json]';
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      field: { type: 'string', multiple: true },
      comment: { type: 'string' },
      to: { type: 'string' },
      from: { type: 'string' },
      assignee: { type: 'string' },
      'no-send': { type: 'boolean', default: false },
      form: { type: 'boolean', default: false },
      wait: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const alvo = positionals[0];
  if (!values.server || !alvo || positionals.length !== 1 || !['start', 'show', 'move', 'cancel'].includes(sub ?? '')) throw new ErroFluigctl(uso, 2);
  const inteiro = (v: string | undefined, nome: string) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new ErroFluigctl(`${nome} "${v ?? ''}": use um número inteiro positivo`, 2);
    return n;
  };
  const servidor = resolveServer(loadConfig(), values.server);
  const o = { server: servidor, senha: resolvePassword(servidor), prompt: promptPassword, nome: values.server };
  const campos = Object.fromEntries((values.field ?? []).map(lerCampo));
  const responsavel = values.assignee === undefined ? undefined : await resolverResponsavel(o, values.assignee);
  const dry = values['dry-run'];
  const mostrar = async (id: number) => {
    const s = values.wait ? await aguardar(o, id) : await lerSolicitacao(o, id);
    // Com --form, as linhas pai-filho saem agrupadas por tabela e em ordem de rowId, em vez de campo___N soltos.
    const tabelas = values.form
      ? await tabelasDaSolicitacao(o, id).catch((e: Error) => { console.error(`aviso: não consegui ler as tabelas pai-filho: ${e.message}`); return undefined; })
      : undefined;
    if (tabelas) s.campos = Object.fromEntries(Object.entries(s.campos).filter(([k]) => !/___\d+$/.test(k)));
    if (values.json) console.log(JSON.stringify(tabelas ? { ...s, tabelas } : s, null, 2));
    else console.log(formatarSolicitacao(s, values.form) + (tabelas?.length ? `\n\n${formatarTabelas(tabelas)}` : ''));
  };

  if (sub === 'show') return mostrar(inteiro(alvo, 'número'));
  if (sub === 'start') {
    const r = await abrirSolicitacao(o, alvo, campos, values.comment, dry, {
      ...(values.to === undefined ? {} : { estado: inteiro(values.to, '--to') }),
      ...(responsavel === undefined ? {} : { responsavel }),
      semEnviar: values['no-send'],
    });
    if (dry) {
      const para = values['no-send'] ? ', parada na atividade inicial' : `${values.to ? `, indo para a etapa ${values.to}` : ''}${responsavel ? ` com ${responsavel}` : ''}`;
      console.log(`[dry-run] abriria uma solicitação de ${alvo} em ${values.server} com ${Object.keys(campos).length} campo(s)${para}. Nada foi enviado.`);
      return;
    }
    console.log(`solicitação ${r.id} aberta\n`);
    return mostrar(r.id!);
  }
  if (sub === 'cancel') {
    if (!values.comment) throw new ErroFluigctl(`request cancel pede --comment com o motivo, que fica no histórico\n${uso}`, 2);
    const id = inteiro(alvo, 'número');
    const s = await cancelarSolicitacao(o, id, values.comment, dry);
    console.log(dry ? `[dry-run] a solicitação ${id} (${s.processId} v${s.versao}) seria cancelada. Nada foi enviado.` : `solicitação ${id} cancelada (conferido no servidor)`);
    return;
  }
  if (!values.to) throw new ErroFluigctl(uso, 2);
  const id = inteiro(alvo, 'número');
  const r = await moverSolicitacao(o, id, inteiro(values.to, '--to'), campos, values.comment, dry, values.from === undefined ? undefined : inteiro(values.from, '--from'), responsavel);
  const de = `${r.de.estado} "${r.de.nomeEstado}"`;
  if (dry) {
    console.log(`[dry-run] a solicitação ${id} iria de ${de} para ${values.to}${r.assumida ? ', assumindo a tarefa do pool antes' : ''}. Nada foi enviado.`);
    return;
  }
  console.log(`solicitação ${id} movimentada de ${de} para ${values.to}${r.assumida ? ' (tarefa do pool assumida antes)' : ''}\n`);
  return mostrar(id);
}

async function comandoForm(argv: string[]): Promise<void> {
  const sub = argv[0];
  if (sub === 'fields' || sub === 'records') return comandoFormRecords(argv);
  const uso =
    'uso: fluigctl form new <nome> --field <campo[!][:tipo[:Rótulo]]>... [--title T] [--forms <pasta>]\n' +
    '     fluigctl form bootstrap --server <nome>\n' +
    '     fluigctl form open <pasta-ou-html> [--no-open] [--foreground] [--server <nome>]\n' +
    '                          [--modo ADD|MOD|VIEW] [--atividade <n>] [--usuario <login>]\n' +
    '     fluigctl form close <pasta-ou-html>';

  const lerModo = (valor: string): ModoPreview => {
    if (valor !== 'ADD' && valor !== 'MOD' && valor !== 'VIEW') {
      throw new ErroFluigctl(`--modo "${valor}": use ADD, MOD ou VIEW`, 2);
    }
    return valor;
  };
  const lerAtividade = (valor: string, flag: string): number => {
    if (!/^\d+$/.test(valor) || !Number.isSafeInteger(Number(valor))) {
      throw new ErroFluigctl(`${flag} "${valor}": use um inteiro não negativo`, 2);
    }
    return Number(valor);
  };
  const lerUsuario = (valor: string): string => {
    if (valor.length === 0) throw new ErroFluigctl('--usuario: informe um login não vazio', 2);
    return valor;
  };

  if (sub === 'bootstrap') {
    const { values } = parseArgs({ args: argv.slice(1), options: { server: { type: 'string' } } });
    if (!values.server) throw new ErroFluigctl(uso, 2);
    const servidor = resolveServer(loadConfig(), values.server);
    const senha = resolvePassword(servidor);
    const baseUrl = serverUrl(servidor);
    const cookie = await login(baseUrl, servidor.username, senha);
    const manifesto = await baixarStyleGuide({ baseUrl, cookie });
    console.log(`style guide em cache: ${Object.keys(manifesto.arquivos).length} arquivo(s) em ${diretorioDoCache()}`);
    return;
  }

  if (sub === 'open') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        'no-open': { type: 'boolean', default: false },
        foreground: { type: 'boolean', default: false },
        server: { type: 'string' },
        modo: { type: 'string', default: 'ADD' },
        atividade: { type: 'string', default: '0' },
        usuario: { type: 'string', default: 'preview' },
      },
    });
    const arquivo = positionals[0];
    if (!arquivo || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    const contexto: ContextoPreview = {
      modo: lerModo(values.modo),
      atividade: lerAtividade(values.atividade, '--atividade'),
      usuario: lerUsuario(values.usuario),
    };
    const instancia = await abrirPreview({
      arquivo,
      abrirNavegador: !values['no-open'],
      foreground: values.foreground,
      contexto,
      ...(values.server === undefined ? {} : { servidorAlias: values.server }),
    });
    console.log(`${instancia.reutilizada ? 'preview já aberto' : 'preview aberto'}: ${instancia.url}`);
    console.log(`pid: ${instancia.registro.pid}`);
    return;
  }

  if (sub === 'close') {
    const arquivo = argv[1];
    if (!arquivo || argv.length !== 2) throw new ErroFluigctl(uso, 2);
    const fechado = await fecharPreview(arquivo);
    console.log(fechado ? `preview encerrado: ${fechado.arquivo}` : `não havia preview aberto para ${resolve(arquivo)}`);
    return;
  }

  // É a entrada privada do processo em segundo plano. Não aparece no help para
  // que ninguém precise conhecer token nem diretório de registro.
  if (sub === 'serve') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        token: { type: 'string' },
        'registry-dir': { type: 'string' },
        'cache-dir': { type: 'string' },
        modo: { type: 'string' },
        atividade: { type: 'string' },
        usuario: { type: 'string' },
        processo: { type: 'string' },
        empresa: { type: 'string' },
        server: { type: 'string' },
      },
    });
    const arquivo = positionals[0];
    if (!arquivo || !values.token || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    const contexto: ContextoPreview = {
      modo: lerModo(values.modo ?? 'ADD'),
      atividade: lerAtividade(values.atividade ?? '0', '--atividade'),
      usuario: lerUsuario(values.usuario ?? 'preview'),
      ...(values.processo === undefined ? {} : { processo: lerAtividade(values.processo, '--processo') }),
      ...(values.empresa === undefined ? {} : { empresa: lerAtividade(values.empresa, '--empresa') }),
    };
    const dataset = values.server === undefined ? undefined : await consultaDoServidor(values.server);
    await executarServidorPreview({
      arquivo,
      token: values.token,
      contexto,
      ...(dataset === undefined ? {} : { dataset }),
      ...(values['registry-dir'] === undefined ? {} : { registroDir: values['registry-dir'] }),
      ...(values['cache-dir'] === undefined ? {} : { cacheDir: values['cache-dir'] }),
    });
    return;
  }

  if (sub !== 'new') throw new ErroFluigctl(uso, 2);
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      field: { type: 'string', multiple: true },
      title: { type: 'string' },
      forms: { type: 'string', default: 'forms' },
    },
  });
  const nome = positionals[0];
  if (!nome || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
  const campos = (values.field ?? []).map(lerCampoDeFormulario);
  const criados = criarFormulario({ nome, campos, pasta: values.forms, ...(values.title === undefined ? {} : { titulo: values.title }) });
  console.log(`criado o formulário ${nome}: ${campos.length} campo(s)`);
  for (const c of criados) console.log(`  ${c}`);
  console.log(`  próximo passo: fluigctl push form ${values.forms}/${nome} --server <nome> --create --dry-run`);
}

async function comandoDiagram(argv: string[]): Promise<void> {
  const sub = argv[0];
  const uso =
    'uso: fluigctl diagram open <arquivo.process> [--no-open] [--foreground]\n' +
    '     fluigctl diagram close <arquivo.process>\n' +
    '     fluigctl diagram check <arquivo.process> [--except <id>]... [--group <id>] [--json] [--fix]\n' +
    '     fluigctl diagram new <processId> --name <nome> [--lane <raia>]... [--form <id|nome>] [--category <c>] [--server <nome>] [--workflow <pasta>]';

  if (ehComandoDeEdicao(sub)) return comandoEdicaoDiagrama(sub!, argv.slice(1));

  if (sub === 'new') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        name: { type: 'string' },
        lane: { type: 'string', multiple: true },
        form: { type: 'string' },
        category: { type: 'string' },
        server: { type: 'string' },
        workflow: { type: 'string', default: 'workflow' },
      },
    });
    const id = positionals[0];
    if (!id || positionals.length !== 1 || !values.name) throw new ErroFluigctl(uso, 2);
    const pasta = join(values.workflow, 'diagrams');
    const arquivo = join(pasta, `${id}.process`);
    if (existsSync(arquivo)) throw new ErroFluigctl(`${arquivo} já existe; o diagram new não sobrescreve`, 2);
    let xml: string;
    try {
      xml = novoProcesso({
        id,
        nome: values.name,
        raias: values.lane?.length ? values.lane : ['Solicitante'],
        ...(values.form === undefined ? {} : { formulario: values.form }),
        ...(values.category === undefined ? {} : { categoria: values.category }),
        ...(values.server === undefined ? {} : { servidor: values.server }),
      });
    } catch (e) {
      if (e instanceof EdicaoInvalida) throw new ErroFluigctl(e.message, 2);
      throw e;
    }
    mkdirSync(pasta, { recursive: true });
    writeFileSync(arquivo, xml, { encoding: 'latin1', flag: 'wx' });
    console.log(`criado ${arquivo}: pool "${values.name}", raia(s) ${(values.lane?.length ? values.lane : ['Solicitante']).join(', ')}, início ligado ao fim`);
    if (values.form === undefined) console.log('  sem formulário: --form <id|nome> ou o Studio associam um antes de publicar');
    console.log(`  próximo passo: fluigctl diagram open ${arquivo}`);
    return;
  }

  if (sub === 'check') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        except: { type: 'string', multiple: true },
        group: { type: 'string' },
        json: { type: 'boolean', default: false },
        fix: { type: 'boolean', default: false },
      },
    });
    const arquivo = positionals[0];
    if (!arquivo || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    if (values.fix) {
      // Só os reparos que não mudam o desenho de ninguém: as fontes que
      // faltam, os losangos sem pontos, a parte visual das formas que não têm
      // estilo nenhum e a bolinha de erro que ficou fora do canto da tarefa.
      // Passa pelo histórico do visualizador, então o Desfazer de lá volta o
      // arquivo.
      const antes = readFileSync(arquivo, 'latin1');
      const fontes = textosSemFonte(antes);
      const losangos = poligonosSemPontos(antes);
      const semEstilo = formasSemEstilo(antes);
      const soltos = errosForaDoCanto(antes);
      const reparar = (xml: string) => encaixarErros(garantirVisual(garantirLosangos(garantirFontes(xml))));
      if (reparar(antes) === antes) console.log(`--fix: nada a reparar em ${arquivo}`);
      else {
        aplicarEdicao(arquivo, join(diretorioDeEstado(), 'edicoes'), reparar);
        const feito = [
          fontes ? `fonte em ${fontes} texto(s)` : '',
          losangos ? `pontos em ${losangos} polígono(s)` : '',
          semEstilo ? `estilo do Studio em ${semEstilo} forma(s) e ligação(ões)` : '',
          soltos ? `${soltos} evento(s) de erro de volta ao canto da tarefa` : '',
        ].filter(Boolean).join(', ');
        console.log(`--fix: ${feito || 'cores do fundo'} em ${arquivo} (desfaz pelo visualizador)`);
      }
    }
    const achados = checarDiagrama(readFileSync(arquivo, 'utf8'), {
      excecoes: values.except ?? [],
      ...(values.group === undefined ? {} : { grupo: values.group }),
    });
    const erros = achados.filter((a) => a.nivel === 'erro').length;
    if (values.json) console.log(JSON.stringify(achados, null, 2));
    else {
      for (const a of achados) console.log(`${a.nivel === 'erro' ? 'erro ' : 'aviso'}  ${a.grupo === 'estrutura' ? 'estrutura' : 'padrão   '}  ${a.onde}: ${a.mensagem}`);
      console.log(`${achados.length === 0 ? 'ok: ' : ''}${erros} erro(s), ${achados.length - erros} aviso(s) em ${arquivo}`);
    }
    if (erros > 0) throw new ErroFluigctl(`${arquivo}: ${erros} erro(s)`, 6);
    return;
  }

  if (sub === 'open') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        'no-open': { type: 'boolean', default: false },
        foreground: { type: 'boolean', default: false },
      },
    });
    const arquivo = positionals[0];
    if (!arquivo || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    const instancia = await abrirVisualizador({
      arquivo,
      abrirNavegador: !values['no-open'],
      foreground: values.foreground,
    });
    console.log(`${instancia.reutilizada ? 'visualizador já aberto' : 'visualizador aberto'}: ${instancia.url}`);
    console.log(`pid: ${instancia.registro.pid}`);
    return;
  }

  if (sub === 'close') {
    const arquivo = argv[1];
    if (!arquivo || argv.length !== 2) throw new ErroFluigctl(uso, 2);
    const fechado = await fecharVisualizador(arquivo);
    console.log(fechado ? `visualizador encerrado: ${fechado.arquivo}` : `não havia visualizador aberto para ${resolve(arquivo)}`);
    return;
  }

  // É a entrada privada do processo em segundo plano. Não aparece no help para
  // que ninguém precise conhecer token nem diretório de registro.
  if (sub === 'serve') {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        token: { type: 'string' },
        'registry-dir': { type: 'string' },
        'undo-dir': { type: 'string' },
      },
    });
    const arquivo = positionals[0];
    if (!arquivo || !values.token || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
    await executarServidor({
      arquivo,
      token: values.token,
      ...(values['registry-dir'] === undefined ? {} : { registroDir: values['registry-dir'] }),
      ...(values['undo-dir'] === undefined ? {} : { undoDir: values['undo-dir'] }),
    });
  }

  throw new ErroFluigctl(uso, 2);
}

async function comandoUi(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: { 'no-open': { type: 'boolean', default: false } },
  });
  if (positionals.length > 1) throw new ErroFluigctl('uso: fluigctl ui [pasta] [--no-open]', 2);
  await runWebApp(positionals[0] ?? process.cwd(), { openBrowser: !values['no-open'] });
}

async function main(argv: string[]): Promise<void> {
  const comando = argv[0];

  if (!comando || comando === '--help' || comando === '-h' || comando === 'help') {
    console.log(USO);
    return;
  }

  if (comando === 'ui') return comandoUi(argv.slice(1));
  if (comando === 'server') return comandoServer(argv.slice(1));
  if (comando === 'rm') return comandoRm(argv.slice(1));
  if (comando === 'sentence') return comandoSentence(argv.slice(1));
  if (comando === 'db') return comandoDb(argv.slice(1));
  if (comando === 'sql') return comandoSql(argv.slice(1));
  if (comando === 'skill') return comandoSkill(argv.slice(1));
  if (comando === 'diagram') return comandoDiagram(argv.slice(1));
  if (comando === 'form') return comandoForm(argv.slice(1));
  if (comando === 'group') return comandoGroup(argv.slice(1));
  if (comando === 'user') return comandoUser(argv.slice(1));
  if (comando === 'role') return comandoRole(argv.slice(1));
  if (comando === 'replacement') return comandoReplacement(argv.slice(1));
  if (comando === 'document') return comandoDocument(argv.slice(1));
  if (comando === 'process') return comandoProcess(argv.slice(1));
  if (comando === 'api') return comandoApi(argv.slice(1));
  if (comando === 'dataset') return comandoDataset(argv.slice(1));
  if (comando === 'job') return comandoJob(argv.slice(1));
  if (comando === 'request') return comandoRequest(argv.slice(1));
  if (comando === 'task') return comandoTask(argv.slice(1));
  if (comando === 'changed') return comandoChanged(argv.slice(1));
  if (comando === 'lint') return comandoLint(argv.slice(1));
  if (comando === 'activity') return comandoActivity(argv.slice(1));
  if (comando === 'context') return comandoContext(argv.slice(1));
  if (comando === 'propose') return comandoPropose(argv.slice(1));
  if (comando === 'proposals') return comandoProposals(argv.slice(1));
  if (comando === 'ask') return comandoAsk(argv.slice(1));
  if (comando === 'questions') return comandoQuestions(argv.slice(1));
  if (comando === 'inbox') return comandoInbox(argv.slice(1));
  if (comando === 'policy') return comandoPolicy(argv.slice(1));
  if (comando === 'compare') return comandoCompare(argv.slice(1));
  if (comando === 'diff') return comandoDiff(argv.slice(1));
  if (comando === 'watch') return comandoWatch(argv.slice(1));
  if (comando === 'logs') return comandoLogs(argv.slice(1));
  if (comando === 'usages') return comandoUsages(argv.slice(1));
  if (comando === 'status') return comandoStatus(argv.slice(1));
  if (comando === 'promote') return comandoPromote(argv.slice(1));
  if (comando === 'script' && argv[1] === 'new') return comandoScriptNovo(argv.slice(2));
  if (comando === 'mechanism' && argv[1] === 'new') return comandoMecanismoNovo(argv.slice(2));
  if (comando === 'push') return comandoPush(argv.slice(1));
  if (comando === 'pull') return comandoPull(argv.slice(1));

  throw new ErroFluigctl(`comando desconhecido: ${comando}\n\n${USO}`, 2);
}

/** Deixa uma linha no diário de execução (quem, o quê, onde, resultado); o que abre algo que fica de pé registra só o início. */
async function comDiario(argv: string[]): Promise<void> {
  const primeira = argv[0];
  // Ajuda e a leitura do próprio diário não entram nele.
  if (!primeira || primeira === '--help' || primeira === '-h' || primeira === 'help' || primeira === 'activity') return main(argv);
  const inicio = Date.now();
  const d = descreverComando(argv);
  // Os comandos de leitura que só imprimiam texto ganham o --json pelo mesmo ponto: ele sai dos argumentos e o comando pergunta saidaJson().
  if (argv.includes('--json') && COMANDOS_COM_JSON_GERAL.has(d.comando)) { ativarSaidaJson(); argv = argv.filter((a) => a !== '--json'); }
  const ator = detectarAtor();
  // Um agente não escreve em produção (nem em nenhum servidor, com a política "todas"): propõe, e a pessoa aprova na tela.
  if (ator === 'agente' && d.efeito === 'servidor' && !d.simulacao) {
    const aprovacao = lerPolitica().aprovacao;
    const producao = servidorEhProducao(d.servidor);
    if (aprovacao === 'todas' || (aprovacao === 'producao' && producao)) {
      const erro = new ErroFluigctl(`esta escrita ${producao ? 'em produção ' : ''}é da pessoa: um agente não a executa, propõe. Proponha com: fluigctl propose ${argv.join(' ')}  — e peça para ela aprovar em fluigctl ui → Pendentes (em produção, com a senha digitada)`, 5);
      registrar({ ator, comando: d.comando, efeito: d.efeito, simulacao: false, ...(d.servidor ? { servidor: d.servidor } : {}), projeto: process.cwd(), args: d.args, estado: 'erro', codigo: 5, mensagem: `exige aprovação da pessoa (${producao ? 'produção' : 'política todas'})`, ms: 0 });
      throw erro;
    }
  }
  const base = { ator, comando: d.comando, efeito: d.efeito, simulacao: d.simulacao, ...(d.servidor ? { servidor: d.servidor } : {}), projeto: process.cwd(), args: d.args };
  if (d.efeito === 'sessao') registrar({ ...base, estado: 'iniciado' });
  try {
    await main(argv);
  } catch (erro) {
    if (d.efeito !== 'sessao') registrar({ ...base, estado: 'erro', codigo: erro instanceof ErroFluigctl ? erro.codigo : 1, mensagem: ((erro as Error).message ?? '').split('\n')[0] ?? '', ms: Date.now() - inicio });
    throw erro;
  }
  if (d.efeito !== 'sessao') {
    const codigo = Number(process.exitCode ?? 0);
    registrar({ ...base, estado: codigo === 0 ? 'ok' : 'erro', codigo, ms: Date.now() - inicio });
  }
}

comDiario(process.argv.slice(2)).catch((erro: unknown) => {
  const e = erro as Error;
  console.error(`fluigctl: ${e.message}`);
  process.exit(erro instanceof ErroFluigctl ? erro.codigo : 1);
});
