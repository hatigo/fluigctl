#!/usr/bin/env node
import { parseArgs } from 'node:util';

import { USO_ACTIVITY, comandoActivity } from './commands/activity.js';
import { USO_API, comandoApi } from './commands/api.js';
import { USO_ASK, comandoAsk, comandoQuestions } from './commands/ask.js';
import { USO_CHECK, comandoCheck } from './commands/check.js';
import { USO_COMPARE, comandoCompare } from './commands/compare.js';
import { USO_CONTEXT, comandoContext } from './commands/context.js';
import { USO_DB, comandoDb } from './commands/db.js';
import { comandoChanged, comandoDataset, comandoGroup, comandoProcess, comandoRequest, comandoSkill } from './commands/fluig-ops-cli.js';
import { comandoDiagram, comandoForm } from './commands/form-diagram-cli.js';
import { USO_INBOX, comandoInbox } from './commands/inbox.js';
import { USO_LINT, comandoLint } from './commands/lint.js';
import { USO_LOGS, comandoLogs } from './commands/logs.js';
import { USO_MCP, comandoMcp } from './commands/mcp.js';
import { USO_NOVO, comandoMecanismoNovo, comandoScriptNovo } from './commands/novo.js';
import { USO_PRAZOS } from './commands/prazos.js';
import { USO_ABERTAS } from './commands/process-abertas.js';
import { USO_PROMOTE, comandoPromote } from './commands/promote.js';
import { USO_PROPOSE, comandoProposals, comandoPropose } from './commands/propose.js';
import { USO_PULL_ALL } from './commands/pull-all.js';
import { comandoPull } from './commands/pull-cli.js';
import { comandoPush } from './commands/push-cli.js';
import { USO_DIAGNOSE } from './commands/request-diagnose.js';
import { USO_FILA } from './commands/request-fila.js';
import { USO_FIND } from './commands/request-find.js';
import { USO_SAUDE } from './commands/request-saude.js';
import { USO_RM, comandoRm, comandoSentence } from './commands/rm-cli.js';
import { comandoServer } from './commands/server-cli.js';
import { USO_SIM, comandoSim } from './commands/sim.js';
import { USO_SQL, comandoSql } from './commands/sql.js';
import { USO_STATUS, comandoStatus } from './commands/status.js';
import { USO_USAGES, comandoUsages } from './commands/usages.js';
import { descreverComando, detectarAtor, registrar } from './diario.js';
import { ErroFluigctl } from './errors.js';
import { servidorEhProducao } from './politica.js';
import { ativarErrosEmJson, ativarSaidaJson, COMANDOS_COM_JSON_GERAL, errosEmJson } from './saida-json.js';
import { runWebApp } from './web/session.js';
import { USO_USER, comandoUser } from './commands/user.js';
import { USO_ROLE, comandoRole } from './commands/role.js';
import { USO_REPLACEMENT, comandoReplacement } from './commands/replacement.js';
import { USO_CLONE } from './commands/request-clone.js';
import { USO_ANEXOS } from './commands/request-anexos.js';
import { USO_WATCH, comandoWatch } from './commands/watch.js';
import { USO_DIFF, comandoDiff } from './commands/diff.js';
import { USO_TASK, comandoTask } from './commands/task.js';
import { USO_PROCESS_ADMIN } from './commands/process-admin.js';
import { USO_DOCUMENT, comandoDocument } from './commands/document.js';
import { USO_FORM_RECORDS } from './commands/form-records.js';
import { USO_DATASET_ADMIN } from './commands/dataset-admin.js';
import { USO_JOB, comandoJob } from './commands/job.js';

const USO = `fluigctl — sobe datasets, formulários, widgets e processos para o TOTVS Fluig, e baixa esses artefatos

  fluigctl ui [pasta] [--no-open]
      abre um webapp local do workspace com cadastro/teste de servidores disponível,
      editor de diagramas, simulador local do Fluig e transferências controladas de datasets e sentenças RM.
      Edição local de código; produção fica no terminal. Ctrl+C encerra a sessão

${USO_SIM}

  fluigctl server ls [--json]
  fluigctl server add <nome> --host H [--port P] [--ssl] --user U [--prod] [--password-file <arquivo> | --password-cmd "cmd"]
      sem senha guardada, pergunta no terminal (sem eco); --password-file lê de um arquivo (o campo secreto de um agente).
      A senha só é gravada depois do login, no arquivo de senhas do fluigctl (0600)
  fluigctl server password <nome> [--password-file <arquivo>]   troca a senha (confere com login antes de gravar)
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
      (fluig-deploy), a escrever no padrão dos projetos (fluig-patterns) e a dar suporte (fluig-support);
      sem argumento, diz onde elas estão e onde daria para instalar

  fluigctl diagram open <arquivo.process> [--no-open] [--foreground]
      abre no navegador um visualizador local que acompanha mudanças no arquivo
  fluigctl diagram close <arquivo.process>
      encerra o visualizador desse arquivo

  fluigctl group ls --server <nome> [--json]
  fluigctl group show <grupo> --server <nome> [--json]
  fluigctl group add <grupo> --server <nome> [--description D] [--dry-run] [--json]
  fluigctl group add-member <grupo> <login> --server <nome> [--dry-run] [--json]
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
  fluigctl process release <processId> --server <nome> [--dry-run] [--json]
      as versões do processo (qual roda, quais ficaram em edição) e liberar a em edição

  fluigctl form new <nome> --field <campo[!][:tipo[:Rótulo]]>... [--title T] [--forms <pasta>]
      cria forms/<nome>/<nome>.html como os formulários do Studio (style guide, form
      name="form"); tipos text, textarea, number, date, email, select e radio, com as
      opções no tipo: decisao!:radio(aprovado=Aprovar|reprovado=Reprovar):Decisão;
      o ! marca obrigatório e gera events/validateForm.js; publica-se com push form --create
  fluigctl form check --server <nome> [--json]
      só leitura: lista os formulários do servidor sem tabela no banco (metaListId/COD_LISTA 0), onde consulta por
      documentid e tablename não funciona; criados com persistência form, só se corrigem recriando o formulário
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

${USO_DATASET_ADMIN}

${USO_JOB}

  fluigctl request start <processId> --server <nome> [--field campo=valor]... [--comment C]
                              [--to <estado>] [--assignee X | --no-send] [--wait] [--dry-run] [--json]
  fluigctl request show <número> --server <nome> [--form] [--wait] [--json]
  fluigctl request move <número> --to <estado> --server <nome> [--field campo=valor]... [--comment C]
                              [--assignee X] [--from <estado>] [--as-manager] [--wait] [--dry-run] [--json]
  fluigctl request cancel <número> --server <nome> --comment <motivo> [--dry-run] [--json]
  fluigctl request fire-job <número> --server <nome> [--from <estado>] [--wait] [--dry-run] [--json]
      abre, mostra, movimenta e cancela solicitações sem a tela do Fluig. O show traz o histórico
      com a mensagem de falha das service tasks; tarefa de pool é assumida antes do move;
      --wait espera o job do servidor rodar as service tasks com execução posterior.
      Service task parada (System:Auto): fire-job redispara o job (o script roda de novo e o gateway é
      reavaliado); move --as-manager pula a service task como gestor (o script NÃO roda).
      --to no start escolhe a etapa de destino; --assignee escolhe o responsável dela (login, código,
      Pool:Group:<grupo> ou Pool:Role:<papel>); --no-send cria e deixa na atividade inicial.
      "Usuário destino não foi informado!" e "Papel selecionado não encontrado" saem com o mecanismo
      da etapa e o que conferir. Em produção um agente propõe: várias solicitações de uma vez num cartão só com
      fluigctl propose request move-batch <número>:<de>:<para>... --server <nome> (veja propose)

${USO_CLONE}

${USO_ANEXOS}

${USO_TASK}

${USO_RM}

${USO_DB}

${USO_SQL}
${USO_API}

${USO_LINT}
${USO_CHECK}
${USO_CONTEXT}
${USO_ACTIVITY}
${USO_PROPOSE}
${USO_ASK}
${USO_INBOX}
${USO_MCP}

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

${USO_DIAGNOSE}

${USO_FILA}

${USO_FIND}

${USO_PRAZOS}

${USO_SAUDE}

${USO_PULL_ALL}

  fluigctl changed [--since <ref>] [--server <nome>] [--json]
      lista o que mudou no git como artefatos do Fluig e sugere o comando de cada um; não envia nada

  fluigctl push dataset <arquivo.js> --server <nome> [--create] [--description D] [--dry-run] [--json]
  fluigctl push form <pasta/> --server <nome> [--document-id N] [--principal A] [--description D]
                              (--keep-version | --new-version) [--dry-run] [--json]
                              [--create [--parent-id N] [--dataset-name D] [--persistence-type list|form --sem-tabela]]
      --create cria com persistência list (tabela no banco), o padrão; form (sem tabela) só passa com --sem-tabela. Depois
      de criar, confere no servidor que o formulário ficou com tabela e falha se não ficou
  fluigctl push process <processId> --server <nome> [--workflow <pasta>] [--dry-run] [--json]
                              [--no-release] [--save-export <arquivo.xml>] [--base <export.xml>]
      publica os scripts de workflow/scripts/ num processo que já existe — pelo nome do
      .process que tem este id, como o Studio, ou pelo próprio id; o diagrama vai pelo push diagram
  fluigctl push widget <wcm/widget/nome> --server <nome> [--dry-run] [--json]
      empacota a widget num .war e envia; o servidor instala ou atualiza em segundo plano
  fluigctl push layout <wcm/layout/nome> --server <nome> [--dry-run] [--json]
      o mesmo para um layout WCM; o application.type da pasta é conferido contra o comando
  fluigctl push diagram <arquivo.process> --server <nome> [--dry-run] [--save-xml <arquivo>]
                              [--create] [--no-release] [--json]
      publica o diagrama inteiro (formas, ligações, raias, dobras, condições, anotações e
      scripts de workflow/scripts/). Requer o formulário já no servidor (cardIndex) e, se
      o processo já existe, gera nova versão e libera (use --no-release para deixar em edição);
      para criar um processo que ainda não existe, passe --create
  fluigctl push event <events/<id>.js> --server <nome> [--dry-run] [--json]
      publica um evento global (substitui só este id na lista do servidor e preserva os outros)
  fluigctl push mechanism <mechanisms/<id>.js> --server <nome> [--create] [--name N] [--description D] [--dry-run] [--json]
      publica um mecanismo de atribuição (atualiza por padrão; --create cria um novo)
  fluigctl pull process <processId> --server <nome> [--workflow <pasta>] [--dry-run] [--overwrite] [--json]
  fluigctl pull dataset <nome> --server <nome> [--dry-run] [--overwrite] [--json]
  fluigctl pull form <pasta/> --server <nome> [--document-id N] [--dry-run] [--overwrite] [--json]
  fluigctl pull diagram <processId> --server <nome> [--workflow <pasta>] [--name <nome>] [--dry-run] [--overwrite] [--json]
  fluigctl pull widget [<code>] --server <nome> [--dry-run] [--overwrite] [--instalar-helper] [--json]
      sem código, lista as widgets do servidor; com código, baixa o .war e abre em wcm/widget/<code>.
      Requer a widget auxiliar do Fluiggers instalada no servidor (--instalar-helper a publica fora de produção)
  fluigctl pull event [<eventId>] --server <nome> [--dry-run] [--overwrite] [--json]
      sem id, baixa todos os eventos globais para events/; com id, só esse
  fluigctl pull mechanism [<id>] --server <nome> [--dry-run] [--overwrite] [--json]
      sem id, baixa todos os mecanismos de atribuição para mechanisms/; com id, só esse

A senha é lida da variável FLUIG_<NOME>_PASSWORD (ou da que foi configurada no servidor),
do comando de senha do servidor (server password-cmd; ex.: security find-generic-password -s fluig -w),
do arquivo de senhas do fluigctl (~/.config/fluigctl/env, permissão 600) ou do .vscode/servers.json
da extensão, da pasta atual para cima. O .vscode/servers.json é mantido no .gitignore.
Servidores marcados com --prod exigem digitar a senha no terminal antes de publicar.

Em push form, uma atualização exige escolher --keep-version (sobrescreve a versão ativa)
ou --new-version (cria uma nova versão no servidor).

No pull, arquivos locais diferentes dos do servidor não são sobrescritos sem --overwrite.
--dry-run existe em todo push e pull: mostra o alvo e o que mudaria, sem escrever.
O push confere o código com o lint antes de enviar e avisa no erro padrão, sem bloquear; --no-lint desliga.`;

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
  if (comando === 'sim') return comandoSim(argv.slice(1));
  if (comando === 'server') return comandoServer(argv.slice(1), USO);
  if (comando === 'rm') return comandoRm(argv.slice(1));
  if (comando === 'sentence') return comandoSentence(argv.slice(1));
  if (comando === 'db') return comandoDb(argv.slice(1));
  if (comando === 'sql') return comandoSql(argv.slice(1));
  if (comando === 'api') return comandoApi(argv.slice(1));
  if (comando === 'skill') return comandoSkill(argv.slice(1));
  if (comando === 'diagram') return comandoDiagram(argv.slice(1));
  if (comando === 'form') return comandoForm(argv.slice(1));
  if (comando === 'group') return comandoGroup(argv.slice(1));
  if (comando === 'user') return comandoUser(argv.slice(1));
  if (comando === 'role') return comandoRole(argv.slice(1));
  if (comando === 'replacement') return comandoReplacement(argv.slice(1));
  if (comando === 'document') return comandoDocument(argv.slice(1));
  if (comando === 'process') return comandoProcess(argv.slice(1));
  if (comando === 'dataset') return comandoDataset(argv.slice(1));
  if (comando === 'job') return comandoJob(argv.slice(1));
  if (comando === 'request') return comandoRequest(argv.slice(1));
  if (comando === 'task') return comandoTask(argv.slice(1));
  if (comando === 'changed') return comandoChanged(argv.slice(1));
  if (comando === 'lint') return comandoLint(argv.slice(1));
  if (comando === 'check') return comandoCheck(argv.slice(1));
  if (comando === 'activity') return comandoActivity(argv.slice(1));
  if (comando === 'context') return comandoContext(argv.slice(1));
  if (comando === 'propose') return comandoPropose(argv.slice(1));
  if (comando === 'proposals') return comandoProposals(argv.slice(1));
  if (comando === 'ask') return comandoAsk(argv.slice(1));
  if (comando === 'questions') return comandoQuestions(argv.slice(1));
  if (comando === 'inbox') return comandoInbox(argv.slice(1));
  if (comando === 'mcp') return comandoMcp(argv.slice(1));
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

/** Um argumento como se digita no shell: entre aspas simples quando tem espaço ou caractere especial. */
const citar = (a: string): string => (/^[\w./:=@%+,-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

/** Monta o comando `fluigctl propose ...` equivalente quando a escrita tem proposta; `undefined` quando não tem (ou usa flags fora da proposta). */
function comandoDeProposta(comando: string, argv: readonly string[]): string | undefined {
  const pushSuportados = new Set(['push dataset', 'push form', 'push process', 'push diagram', 'push event', 'push mechanism', 'push widget', 'push layout']);
  if (pushSuportados.has(comando)) {
    // As flags de criação e versão do push direto também vão para a proposta (form, dataset, mechanism, diagram); --no-lint não.
    const doTipo: Record<string, { booleanas: string[]; comValor: string[] }> = {
      'push form': { booleanas: ['--create', '--sem-tabela', '--keep-version', '--new-version'], comValor: ['--parent-id', '--dataset-name', '--persistence-type', '--document-id', '--description'] },
      'push dataset': { booleanas: ['--create'], comValor: ['--description'] },
      'push mechanism': { booleanas: ['--create'], comValor: ['--name', '--description'] },
      'push diagram': { booleanas: ['--create'], comValor: [] },
    };
    const booleanas = new Set(doTipo[comando]?.booleanas ?? []);
    const comValor = ['--server', '-s', '--desde', '--since', ...(doTipo[comando]?.comValor ?? [])];
    const limpos: string[] = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === '--no-lint') continue;
      if (booleanas.has(a)) { limpos.push(a); continue; }
      if (comValor.includes(a)) {
        if (argv[i + 1] === undefined) return undefined;
        limpos.push(a, argv[++i]!);
        continue;
      }
      if (comValor.some((f) => f.startsWith('--') && a.startsWith(`${f}=`)) || a === '--json') { limpos.push(a); continue; }
      if (a.startsWith('-')) return undefined;
      limpos.push(a);
    }
    return `fluigctl propose ${limpos.map(citar).join(' ')}`;
  }
  if (comando === 'request move' || comando === 'request cancel' || comando === 'request fire-job') {
    const limpos: string[] = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === '--wait') continue;
      if (a === '--as-manager' && comando === 'request move') { limpos.push(a); continue; }
      if (a === '--server' || a === '-s' || a === '--to' || a === '--from' || a === '--comment') {
        if (argv[i + 1] === undefined) return undefined;
        limpos.push(a, argv[++i]!);
        continue;
      }
      if (/^--(server|to|from|comment)=/.test(a) || a === '--json') { limpos.push(a); continue; }
      if (a.startsWith('-')) return undefined;
      limpos.push(a);
    }
    return `fluigctl propose ${limpos.map(citar).join(' ')}`;
  }
  if (comando === 'form records copy') {
    // As mesmas flags, sem o --dry-run (a proposta já simula no fluig_approve); argv começa em "form".
    const limpos: string[] = [];
    const comValor = ['--from', '--from-form', '--to', '--to-form', '--where', '--key'];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === '--dry-run') continue;
      if (comValor.includes(a)) {
        if (argv[i + 1] === undefined) return undefined;
        limpos.push(a, argv[++i]!);
        continue;
      }
      if (comValor.some((f) => a.startsWith(`${f}=`)) || a === '--json') { limpos.push(a); continue; }
      if (a.startsWith('-')) return undefined;
      limpos.push(a);
    }
    return `fluigctl propose ${limpos.map(citar).join(' ')}`;
  }
  if (comando === 'job add' || comando === 'job delete') {
    const comValor = comando === 'job add' ? ['--server', '-s', '--dataset', '--cron', '--description'] : ['--server', '-s', '--dataset'];
    const limpos: string[] = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (comValor.includes(a)) {
        if (argv[i + 1] === undefined) return undefined;
        limpos.push(a, argv[++i]!);
        continue;
      }
      if (comValor.some((f) => f.startsWith('--') && a.startsWith(`${f}=`)) || a === '--json') { limpos.push(a); continue; }
      if (a.startsWith('-')) return undefined;
      limpos.push(a);
    }
    return `fluigctl propose ${limpos.map(citar).join(' ')}`;
  }
  if (comando === 'group add' || comando === 'group add-member' || comando === 'process release') {
    const limpos: string[] = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === '--server' || a === '-s' || (comando === 'group add' && a === '--description')) {
        if (argv[i + 1] === undefined) return undefined;
        limpos.push(a, argv[++i]!);
        continue;
      }
      if (/^--server=/.test(a) || (comando === 'group add' && /^--description=/.test(a)) || a === '--json') { limpos.push(a); continue; }
      if (a.startsWith('-')) return undefined;
      limpos.push(a);
    }
    return `fluigctl propose ${limpos.map(citar).join(' ')}`;
  }
  return undefined;
}

/** Deixa uma linha no diário de execução (quem, o quê, onde, resultado); o que abre algo que fica de pé registra só o início. */
async function comDiario(argv: string[]): Promise<void> {
  const primeira = argv[0];
  if (argv.includes('--json')) ativarErrosEmJson();
  // Ajuda e a leitura do próprio diário não entram nele.
  if (!primeira || primeira === '--help' || primeira === '-h' || primeira === 'help' || primeira === 'activity') return main(argv);
  const inicio = Date.now();
  const d = descreverComando(argv);
  // Os comandos que usam a saída JSON geral têm --json retirado dos argumentos e perguntam saidaJson().
  if (argv.includes('--json') && COMANDOS_COM_JSON_GERAL.has(d.comando)) { ativarSaidaJson(); argv = argv.filter((a) => a !== '--json'); }
  const ator = detectarAtor();
  // Um agente não escreve em produção: propõe, e a pessoa decide no diálogo do cliente MCP (fluig_approve). Fora de produção escreve normalmente.
  if (ator === 'agente' && d.efeito === 'servidor' && !d.simulacao && !/^(sql|logs) install$/.test(d.comando) && servidorEhProducao(d.servidor)) {
    const proposta = comandoDeProposta(d.comando, argv);
    const mensagem = d.comando === 'api call'
      ? 'esta chamada escreve em produção e é da pessoa: um agente não a executa (o api call não tem proposta). Mostre-a com --dry-run e peça para ela chamar pelo terminal ou em fluigctl ui → APIs'
      : /^form records (create|update|delete)$/.test(d.comando)
        ? 'esta escrita em registros de formulário de produção é da pessoa: um agente não a executa. Para levar registros a produção, crie-os ou ajuste-os num servidor que não é produção e proponha a cópia: fluigctl propose form records copy --from <servidor de origem> --from-form <id|nome> --to ' +
          `${d.servidor ?? '<produção>'} --to-form <id|nome> [--key campo]  — e chame a ferramenta fluig_approve (MCP do fluigctl) com o id da proposta: a pessoa decide no diálogo. Para mudar ou apagar um registro em produção, mostre o plano com --dry-run e entregue o comando exato para ela executar no terminal`
      : proposta
        ? `esta escrita em produção é da pessoa: um agente não a executa, propõe. Proponha com: ${proposta}  — e chame a ferramenta fluig_approve (MCP do fluigctl) com o id da proposta: a pessoa decide no diálogo. Sem o MCP do fluigctl conectado, pare e peça para ela conectar (fluigctl mcp config)` +
          (d.comando === 'request move'
            ? `. Várias solicitações para mover: UMA proposta (um cartão só) com fluigctl propose request move-batch <número>:<de>:<para> ... --server ${d.servidor ?? '<produção>'} (no MCP, fluig_propose acao=request_move_batch com itens [{numero, de, para}])`
            : '')
        : 'esta escrita em produção é da pessoa: um agente não a executa (este comando não tem proposta no fluigctl propose). Mostre o plano (use --dry-run quando houver) e entregue o comando exato para ela executar no terminal';
    const erro = new ErroFluigctl(mensagem, 5, {
      ...(proposta ? { proposta } : {}),
      ...(d.servidor ? { servidor: d.servidor } : {}),
      producao: true,
    });
    registrar({ ator, comando: d.comando, efeito: d.efeito, simulacao: false, ...(d.servidor ? { servidor: d.servidor } : {}), projeto: process.cwd(), args: d.args, estado: 'erro', codigo: 5, mensagem: 'exige aprovação da pessoa (produção)', ms: 0 });
    throw erro;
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
  const codigo = erro instanceof ErroFluigctl ? erro.codigo : 1;
  if (errosEmJson()) {
    const detalhes = erro instanceof ErroFluigctl && erro.detalhes ? erro.detalhes : undefined;
    console.error(JSON.stringify({ ok: false, codigo, erro: e.message, ...(detalhes ?? {}) }));
  } else {
    console.error(`fluigctl: ${e.message}`);
  }
  process.exit(codigo);
});
