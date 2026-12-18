# fluigctl

Ferramenta para **desenvolver, publicar e dar suporte** em projetos TOTVS Fluig (e nas consultas do RM que eles usam), pela linha de
comando e por uma tela local (`fluigctl ui`).

- **Desenvolver e publicar:** sobe datasets, formulários, widgets, layouts, eventos globais, mecanismos, processos (o diagrama e os scripts)
  e sentenças SQL do RM, e baixa de volta o que está no servidor. Faz o que o **Exportar** do Fluig Studio e da extensão Fluiggers do VS Code
  fazem, sem IDE e sem clique.
- **Dar suporte:** a fila das solicitações paradas, o diagnóstico de cada uma, a busca (inclusive pelo valor de um campo do formulário), o
  log do servidor, o SQL somente leitura e as poucas ações que escrevem (mover, repetir etapa, cancelar), sempre simuladas antes.
- **Trabalhar em par com uma IA:** o mesmo conjunto serve a você e a um agente (Claude Code, CI). O agente usa o terminal e as skills deste
  repositório; você vê, na tela, o que ele faz (aba Atividade), responde às perguntas dele e deixa mensagens para ele. Em produção ele
  não escreve: propõe, e você aprova ou recusa num diálogo do próprio Claude Code (`fluig_approve`).

## Por que usar

Publicar no Fluig é sobrescrever: o servidor grava o que receber, sem perguntar.
Os caminhos de sempre deixam fácil errar o alvo, apagar o que é do cliente ou
subir em produção sem querer. O `fluigctl` existe para que publicar seja
repetível e difícil de errar:

- **Não publica no lugar errado.** O formulário é resolvido pelo `--document-id`,
  pelo `.metadata` do Studio e só então pelo nome da pasta — e para quando há
  dúvida, listando os candidatos. O nome da pasta engana: no HML da Exemplo,
  `forms/formReembolso` é o formulário 902, e o que se chama "formReembolso" (676)
  é outro.
- **Não apaga o que é do servidor.** Num update mantém a descrição do dataset e o
  nome e o campo descritor do formulário, que o web service sobrescreveria.
- **Simula antes e prova depois.** Todo push tem `--dry-run`, que mostra o alvo e
  o que vai. No dataset, guarda uma cópia do código anterior e confere que o
  servidor devolve o código local.
- **Escrever em produção é humano.** Servidor marcado como produção exige, para
  escrever (push, instalar dataset), a senha digitada num terminal de verdade. Ler
  produção não pede senha. Um agente ou um script não consegue — por construção,
  não por convenção.
- **A senha não passa por quem chama.** Vem da variável de ambiente, de um
  arquivo próprio com permissão 600 ou do `.vscode/servers.json` da extensão,
  decifrado pela chave desta máquina. Nunca é impressa, e o `servers.json` é
  mantido no `.gitignore`.
- **Barato para um agente.** Comandos curtos e saídas de uma linha.

### Comparado com os outros caminhos

Medido em 02/10/2026 contra o HML da Exemplo, publicando o mesmo dataset e o
mesmo formulário por cada caminho (tokens: o que o agente precisa ler + o que
cada comando custa):

| | fluigctl | skill publicar-fluig | skill fluig-artefatos (curl) | Studio / Fluiggers |
|---|---|---|---|---|
| Uso por agente | sim | sim | sim, montando SOAP na mão | não (interface gráfica) |
| Tokens para 1 dataset + 1 formulário | ~1.900 | ~4.000 | ~12.000 (estimado) | — |
| Publicar dataset | 1,4 s | 1,0 s | — | — |
| Publicar formulário | 2,3 s | 2,4 s | — | — |
| Formulário sem `--document-id`, pasta `formReembolso` | 902 (certo, pelo `.metadata`) | 676 (errado, sem aviso) | o agente escolhe | pergunta |
| Mantém nome e descritor do formulário | sim | sim | depende do agente | sim |
| Produção a partir de um agente | bloqueada (exige TTY) | flags que o agente escreve | variável que o agente define | — |
| Cópia antes / conferência depois | dataset | não | checklist manual | não |
| Testes automatizados | 1.342 (em 16/11/2026; eram 493 na medição) | não | não | — |

Fica para o Studio: diagrama com o que a conversão ainda recusa (o `--dry-run`
lista o motivo) e widget com código Java. Layout, evento global e mecanismo de
atribuição já são publicados pelo `fluigctl`.

### Benchmark com agentes

Medido em 07 e 08/10/2026 no servidor de desenvolvimento: 144 runs, 8 tarefas,
cada uma 3 vezes com fluigctl e 3 vezes só com skills e as APIs do Fluig, em três
modelos. Uma run só conta como acerto quando o resultado no servidor confere.

| Modelo | Acerto | Tempo somado | Tokens processados | Custo (US$) |
|---|---|---:|---:|---:|
| DeepSeek 4.1 Flash | 24/24 · 23/24 | 104 · 311 min | 42 · 142 M | 0,61 · 2,01 |
| Claude Haiku 5.5 | 24/24 · 19/24 | 36 · 109 min | 17 · 84 M | 0,48 · 5,31 |
| Claude Sonnet 5.5 | 24/24 · 21/24 | 26 · 70 min | 7 · 32 M | 4,44 · 14,95 |

Cada célula traz "com fluigctl · sem fluigctl". Com fluigctl o agente acertou 72
de 72 runs, levou 2,8 a 3,0× menos tempo e processou 3,4 a 5,0× menos tokens.
Sem ele, os erros se concentram onde o agente escreve o `.process` sozinho. Com o
Haiku, as 3 runs que criaram um processo do zero falharam.

O relatório completo, com tarefas, defeitos, método e limitações, está em
[docs/benchmark-agentes-2026-10.md](docs/benchmark-agentes-2026-10.md).

## Estado

| | |
|---|---|
| `ui` (a tela local: Arquivos, Integrações, Consulta SQL, Qualidade, Solicitações, Servidor (com as APIs do Fluig e do RM), Pendentes, Atividade e Conexões) | pronto; testada no navegador com servidores simulados, e partes com o homolog da Exemplo |
| `request find --campo` (achar a solicitação pelo valor de um campo do formulário) e `process open-requests` (abertas por versão do processo) | pronto |
| `server add` / `ls` / `rm` / `test` / `set-prod` | pronto |
| `server ui` (tela no terminal para o cadastro) | pronto |
| `inbox`, o hook de caixa de entrada e as mensagens para o agente (você deixa, ele lê e responde) | pronto |
| `ask`, `questions` e as perguntas na aba Pendentes (o agente pergunta, você responde na tela) | pronto |
| `propose`, `proposals` e o `fluig_approve` (o agente propõe, você decide num diálogo do Claude Code) | pronto |
| `context` e `--json` em todo comando de leitura (a saída que um agente lê por programa) | pronto |
| `activity` e a aba Atividade (o diário de execução: o que agentes, você e a tela fizeram) | pronto |
| A tela acompanha o disco: arquivo que o agente cria ou edita aparece na árvore, o aberto é relido (com rascunho seu, só avisa) e "Mudou desde que abri" lista o que mudou | pronto |
| `skill install` / `uninstall` (as três skills: publicar, escrever no padrão e dar suporte) | pronto |
| `diagram open` / `close` (visualizador local, vivo e somente leitura) | pronto |
| `diagram open` + modo de edição (renomear, mover, traçar ligações, propriedades, adicionar, ligar, remover, desfazer/refazer) | pronto: renomear, mover, traçar, propriedades, adicionar (com a service task com recuperação), ligar, remover, tamanho de raias e pool, e Organizar |
| `group ls` / `show` / `users` / `add` / `add-member` / `remove-member` / `update` / `delete` (grupos sem o painel do Fluig) | pronto; leituras e dry-run conferidos no homolog do Sebrae AM, escritas só no Fluig de mentira dos testes |
| `user` (`ls`, `show`, `groups`, `roles`, `create`, `update`, `activate`, `deactivate`, `add-group`, `remove-group`, `add-role`, `remove-role`), `role` (`ls`, `show`, `users`, `create`, `update`, `delete`, `add-user`, `remove-user`) e `replacement` (`ls`, `show`, `set`, `remove`) | pronto; leituras e dry-run conferidos no homolog do Sebrae AM, escritas só no Fluig de mentira dos testes |
| `group ls` / `show` / `add` / `add-member` (grupos sem o painel do Fluig) | pronto |
| `document ls` / `show` / `path` / `find` / `download` / `upload` / `mkdir` / `move` / `delete` (o GED sem a tela de documentos) | pronto; a leitura (`ls` da raiz e de pasta, `show`, `path`, `find` e `download`) conferida no homolog do Sebrae AM; as escritas só contra o Fluig de mentira dos testes |
| `process versions` / `release` (versões do processo e liberar a em edição) | pronto |
| `process states` / `withdraw` / `delete-version` / `convert-requests` / `error-log` / `deadline` (quem recebe cada etapa, retirar e apagar versão, converter solicitações abertas de versão, log de erro do motor e prazo em horário útil) | pronto; leitura conferida no homolog do Sebrae AM (`states`, `deadline` e o plano do `convert-requests`); as escritas só contra o Fluig de mentira |
| `dataset run` (roda um dataset no servidor e mostra as linhas; o fluigctl só consulta, mas o script do dataset roda) | pronto |
| `form fields` e `form records ls` / `show` / `create` / `update` / `delete` / `copy` (registros de formulário sem BPM, com linhas pai-filho; `request show --form` mostra as tabelas pai-filho; `propose form records copy` leva a produção) | pronto; leitura conferida no homolog do Sebrae AM (formulário 118989, tabela `dadosrateio`) e no da Doisa (999503, tabela `opcoes`); as escritas só contra o Fluig de mentira dos testes |
| `dataset ls` / `structure` / `info` / `history` / `draft-check` / `restore` / `enable` / `disable` / `delete` / `sync` / `sync-enable` / `sync-disable` / `sync-reset` e `job ls` / `run` / `add` / `reschedule` / `delete` (a tela Datasets e o Agendador de Tarefas pelo terminal) | pronto; as leituras conferidas no homolog do Sebrae AM, as escritas só contra o Fluig de mentira dos testes |
| `request start` / `show` / `move` / `cancel` (solicitações sem a tela do Fluig) | pronto, conferido no localdev com a contratação: recuperação, laço de aprovação e reprovação |
| `request start --to/--assignee/--no-send`, `move --assignee` e `request clone` (cópia de uma solicitação, com as linhas pai-filho, na etapa e com o responsável que se quer) | pronto; o clone conferido no homolog do Sebrae AM (37320 → 37356 na etapa 22 com `Pool:Group:UCOF`, depois cancelada). O `--no-send` (SOAP `startProcess` com `completeTask=false`) só nos testes |
| `request attachments` / `observations` / `observe` (anexos e observações sem a tela) | pronto; `observe` (SOAP `setTasksComments`) e `observations` conferidos no homolog do Sebrae AM; download só nos testes |
| `task ls` / `summary` / `assume` (a fila de tarefas de uma pessoa ou de um pool, os números dela e assumir a tarefa de pool) | pronto; `ls` e `summary` conferidos no homolog do Sebrae AM (só leitura); `assume` testado contra o Fluig de mentira e, no homolog, só em `--dry-run` |
| `form new` (pasta de formulário como a do Studio: style guide, `form name="form"`, campos — inclusive select e radio — e `validateForm` dos obrigatórios) | pronto; publicado com `push form --create` (que assume a pasta dos formulários, `ds<nome>` e a persistência do Studio) no localdev e usado por um processo criado pelo `diagram new` |
| `form bootstrap` / `open` / `close` (preview local do formulário: baixa o Style Guide para um cache local e serve tudo dele, com reload ao salvar) | implementado e validado: `form open` aceita `--modo ADD|MOD|VIEW` (padrão ADD), `--atividade <n>` (padrão 0) e `--usuario <login>` (padrão `preview`) e injeta no frame um contexto SIMULADO com a API do formulário (`getValue`/`setValue`, `form.getChildrenIndexes`, `wdkAddChild`/`fnWdkRemoveChild` com sufixo `___N`) e uma ponte FLUIGC (`__fluigPreview.calendar`/`select`) sobre o `fluig-style-guide.min.js` do cache. O bootstrap resolve o Style Guide por candidatos (no `fluig-localdev` o CSS veio do `-flat`, 182 arquivos) e registra como ignorado o que faltar. Eventos de servidor (displayFields/enableFields/validateForm) e datasets/DatasetFactory NÃO são executados sem `--server` — viram diagnóstico; com `--server <alias>` o frame consulta datasets reais via `DatasetFactory` pela ponte do controle (o frame não recebe cookie nem faz rede). Sem `--server` a chamada devolve erro explícito, sem dado inventado; datasets não são cacheados e podem ter efeito no servidor (prefira datasets de leitura). Demonstração offline sem navegador, nenhum navegador real exercitado |
| `diagram show/add/timer/link/condition/assign/rename/remove/organize/straighten/undo` (editar o diagrama pelo terminal, com as operações e o desfazer do visualizador; `add --after A --before B` insere entre dois, abrindo espaço e religando) | pronto |
| `diagram new` (processo novo como o Studio grava: pool, raias, início ligado ao fim) | pronto; abre no Studio sem alteração e passa no `diagram check` |
| `diagram check` (confere um `.process` editado fora do Studio: referências do Graphiti, fluxos × formas, textos sem fonte, losangos sem pontos e formas sem o visual do Studio (`--fix` acrescenta), elementos sem saída ou sem entrada e o padrão das service tasks; `--fix` também devolve ao canto da tarefa a bolinha de erro que o Studio deixou solta) | pronto; os 96 `.process` salvos pelo Studio nos workspaces passam sem erro de estrutura |
| `server import` (servidores da extensão Fluiggers, e as senhas com `--with-passwords`) | pronto |
| `changed` (o que mudou no git, como comandos) | pronto |
| `pull all` (backup de datasets, eventos, mecanismos e scripts de processo numa pasta nova, com manifesto e hash) | pronto; conferido no homolog da Exemplo: 304 arquivos, todos com o hash do manifesto e iguais ao servidor |
| as ferramentas de leitura na tela (Qualidade: `lint` e `usages`; Solicitações: `request stuck`, `health`, `find` e `diagnose`; Servidor: `compare`, `logs`, `logs summary` e `dataset run`; só leitura, em produção também) | pronto; testadas no navegador (layout de 320 a 2560 px) com servidores simulados, nunca com um servidor real |
| `promote` (o que falta ou mudou do servidor de origem para o de destino, com o arquivo local e o comando de push de cada item; nada é enviado) | pronto; planejador conferido com leitura real da homologação da Exemplo e o repositório real, mas nunca contra dois servidores diferentes |
| `status` (estado de cada servidor Fluig e RM: responde, cadastro, versão dos datasets auxiliares) | pronto; conferido na homologação da Exemplo (Fluig e RM) |
| `usages` (onde um dataset, sentença, mecanismo ou processo é usado no código; `--indireto` segue a cadeia) | pronto; conferido contra `grep` em um projeto da Exemplo, com a cadeia sentença → dataset → service task |
| `dataset new` / `script new` / `mechanism new` (esqueletos no padrão da equipe: ES5, erro que não lança, service task idempotente, evento que não bloqueia) | pronto; os esqueletos são executados em testes e passam no `lint`, mas nenhum foi publicado num servidor |
| `logs` (o fim do server.log do Fluig: filtro por texto, nível e tempo, e `--follow`; por um dataset instalado) | pronto; conferido no homolog da Exemplo (Windows), com pilha de exceção, filtros e `--follow` ao vivo |
| `compare` (o que difere entre dois servidores: datasets, eventos, mecanismos e scripts de processo) | pronto; lido de verdade no homolog da Exemplo, mas nunca comparado com um segundo servidor diferente |
| `diff` (o local contra o publicado num servidor: datasets, eventos globais, mecanismos, formulários e scripts de processo, com `--patch`) | pronto; testado com servidor simulado |
| `watch` (publica ao salvar: datasets, eventos globais, mecanismos, formulários e scripts de processo, um por vez, nunca em produção) | pronto; testado com servidor simulado e disco temporário, nunca publicou num servidor real |
| `lint` (ES5/Rhino, campo desabilitado, interruptor de teste, evento que lança e mais, sem servidor; também avisa antes de cada `push`) | pronto; conferido em 11 projetos reais |
| `push dataset` | pronto |
| `push form` | pronto |
| `push widget` | pronto (widgets sem Java) |
| `push layout` (layout WCM) | pronto; o `application.type` da pasta é conferido contra o comando |
| `push process` (scripts de um processo que já existe; `--base` para importar uma definição) | pronto |
| `push diagram` (o diagrama `.process` inteiro; `--create` para processo novo) | pronto, conferido no HML; 95 de 95 diagramas dos workspaces convertem |
| `pull process` / `pull dataset` / `pull form` (scripts de processo, código de dataset, anexos e eventos de formulário) | pronto |
| `pull diagram` (definição publicada → `.process`) | pronto: estados, atribuições, gateways, eventos, subprocessos, propriedades/configurações avançadas, componentes gráficos, raias, fluxos e bendpoints, com o visual do Studio em todos os tipos de forma do acervo (`npm run fidelidade-visual` compara com os 94 diagramas salvos pelo Studio) |
| `pull widget` (widget instalada → `wcm/widget/<code>`) | pronto; lê pela widget auxiliar do Fluiggers, que o `--instalar-helper` publica |
| `push event` / `pull event` (evento global, `events/<id>.js`) | pronto |
| `push mechanism` / `pull mechanism` (mecanismo de atribuição customizado, `mechanisms/<id>.js`) | pronto |
| `rm dataserver schema` / `read` / `save` (qualquer DataServer do RM pelo wsDataServer: contrato, leitura por chave ou filtro e gravação pela camada de negócio, conferida contra o schema) | pronto contra um RM de mentira nos testes; nunca rodado num RM de verdade |

Fora de escopo por enquanto: `pull` de layout WCM (não há rota no servidor — veja
"Publicando um layout") e `push` de widget com código Java (a rota do WCM recusa —
veja "Widget com Java").

### Grupos e versões de processo

O que antes pedia o painel de administração do Fluig:

```sh
fluigctl group ls --server hml                     # os grupos do servidor
fluigctl group show suporte_processos --server hml # e quem está no grupo
fluigctl group add suporte_processos --server hml --description "Suporte de processos"
fluigctl group add-member suporte_processos joao.silva --server hml   # pelo login
fluigctl process versions contratacao --server hml # qual versão roda, quais ficaram em edição
fluigctl process release contratacao --server hml  # libera a versão em edição
fluigctl process withdraw contratacao --version 7 --server hml --dry-run        # retira do ar a liberada
fluigctl process delete-version contratacao --version 8 --server hml --dry-run  # apaga uma em edição
fluigctl process states contratacao --server hml   # cada etapa e quem a recebe
```

- **Escritas conferidas:** criar grupo e pôr membro relêem o servidor. A resposta
  do Fluig é um XML livre, então só vale o que aparece na lista.
- **Produção:** passa pelo mesmo porteiro dos pushes, e `--dry-run` mostra o que
  seria feito.
- **Versões:** a lista vem do dataset interno `processDefinitionVersion`.
  `withdraw` e `delete-version` usam o REST v2 (`process-versions/{N}/withdraw` e o
  `DELETE` da versão; rotas do fluig-mcp) e relêem as versões para conferir. A
  versão é sempre explícita (`--version N`). O `delete-version` recusa antes de
  enviar a versão liberada (retire antes), a única (o Fluig apagaria o processo
  inteiro) e a que tem solicitação aberta.
- **Quem recebe cada etapa:** `process states <processId> [--version N]` lista
  sequence, nome, tipo, prazo e a atribuição (mecanismo e configuração: grupo,
  papel, campo, executor). O REST v2 só devolve a atribuição com três `expand`
  (`configuration`, `configuration.assignmentConfiguration` e
  `...assignmentConfiguration.configuration`), que o comando manda. Mecanismo
  customizado sai `[CUSTOMIZADO: id]`: é código, e se ele não devolve ninguém a
  etapa trava. O prazo da etapa está em segundos de expediente (28800 = um dia
  útil de 8 h).
- **Grupos no `push diagram`:** o push confere se os grupos do Pool Grupo e
  Grupo existem no destino e recusa antes de criar a versão. Sem essa
  conferência, a liberação falhava depois do import e a versão nova ficava presa
  em edição. O `--dry-run` só lista os grupos usados, porque ele não abre sessão.

**Solicitações abertas por versão.** Ao publicar uma versão nova de um processo, as solicitações que já estavam em andamento
ficam na versão em que começaram. `fluigctl process open-requests [<processId>] --server <nome>` mostra, por processo, quantas
solicitações **abertas** há em cada versão e quais estão numa versão **anterior** à que roda (`--lista` mostra os números;
`--json` dá a estrutura). Só lê.

**Converter de versão** é o `process convert-requests <processId> --from N --to M --server <nome>`. A operação não está no SOAP
nem no Swagger: é `POST /process-management/api/v2/processes/convertProcess`, oculta (`@ApiOperation(hidden=true)`), achada pelo
fluig-mcp no bytecode, com tudo na query string (`processInstanceId`, `newVersion` e os pares posicionais `actualStates` e
`newStates`). Converter **finaliza as tarefas abertas** e cria outras na etapa de destino, sem volta, então:

- sem `--requests 1,2` nem `--all`, o comando só mostra o plano (igual ao `--dry-run`): cada etapa ocupada, as solicitações nela e
  para onde vai. O destino é a etapa de mesma sequence na versão nova; `--map 66=29` completa ou troca. Avisa quando o nome, o tipo
  ou a atribuição da etapa muda;
- etapa ocupada sem destino, `--map` para etapa que não existe, versão de destino em edição ou solicitação que não está aberta na
  versão de origem recusam com 6 **antes** do primeiro envio;
- converte uma solicitação por chamada, relê a versão de cada uma (o OK do servidor não basta) e para na primeira que falha,
  dizendo quantas foram e quais não foram enviadas. Em produção, passa pelo porteiro.

### Log de erro do motor, prazo útil e o escape hatch `api`

```sh
fluigctl process error-log 37341 --server hml           # o último erro do motor nessa solicitação
fluigctl process error-log contratacao --server hml --full   # de todas as solicitações do processo, com o stack trace
fluigctl process deadline --server hml --from 2026-11-24T08:00-04:00 --duration 8h   # 2026-11-24T17:00:00.000-0400
fluigctl process deadline --server hml --from 2026-11-24 --to 2026-11-28            # 32h de expediente
```

- **`error-log`** lê `PROCES_WORKFLOW_ERROR_LOG` (o que o Fluig tentou ao enviar, mover, cancelar ou no temporizador, e falhou)
  pelo `dsFluigctlSql` do `sql install`, sem gravar nada. O fluig-mcp gravava um dataset descartável a cada consulta; aqui não. O
  SQL é portável (sem `TOP` nem `WITH(NOLOCK)`), e o payload (`DATA`, o formulário serializado) fica de fora. O Fluig guarda só o
  último erro de cada solicitação.
- **`deadline`** usa o calendário do servidor (`process-management/api/v2/date-calculator`): o fim a partir do início, o início a
  partir do fim, ou a duração útil entre duas datas. A API conta em **segundos**, então a duração leva unidade (`8h`, `1h30m`,
  `45m`, `28800s`) e um número solto é recusado. Medido no homolog do Sebrae AM: um `Z` no fim da data é ignorado (10:00Z vira
  10:00 na hora do servidor), enquanto `+00:00` é respeitado; o comando reescreve o `Z` e codifica o `+`.
- Para rota que ainda não tem comando, use `api call` (veja **APIs do Fluig**): `fluigctl api call GET
  /ecm/api/rest/ecm/mechanism/getCustomAttributionMechanismList --server hml`.

### Usuários, papéis e substitutos

O resto do painel de administração, pela API Admin do Fluig (`/admin/api/v1`, a
mesma da tela) e, nos substitutos, pelo REST v2 e pelo SOAP. O usuário
cadastrado para o servidor precisa ser administrador.

```sh
fluigctl role show UCOF-CONTAS_RECEBER --server hml     # não existe: saída 6, com os papéis parecidos
fluigctl role ls --server hml --search ucof
fluigctl role create UCOF-CONTAS_RECEBER --server hml --description "UCOF - Contas a receber" --dry-run
fluigctl role add-user UCOF-CONTAS_RECEBER joao.silva --server hml   # = user add-role joao.silva UCOF-CONTAS_RECEBER
fluigctl user show joao.silva --server hml              # dados, papéis e grupos
fluigctl user ls --server hml --search Jo --role admin  # --search casa o começo do nome, não o login
FLUIGCTL_NEW_USER_PASSWORD=... fluigctl user create ana.lima --server hml --email ana@x --first-name Ana --last-name Lima
fluigctl user deactivate ana.lima --server hml          # não há exclusão de usuário no Fluig
fluigctl group users UCOF --server hml                  # membros com login e nome (o show dá as matrículas)
fluigctl replacement show mariasa --server hml          # substitutos (com o escopo workflow/GED) e de quem ela é substituta
fluigctl replacement set mariasa joao.silva --server hml --end 2026-12-31 [--start 2026-12-01] [--ged]
fluigctl replacement remove mariasa joao.silva --server hml
```

- **Como os grupos:** toda escrita tem `--dry-run`, passa pelo porteiro de
  produção e é conferida relendo o servidor; aceitar e não fazer é saída 7. O
  que já está como pedido é "nada foi feito", com saída 0.
- **Não existe é saída 6**, e a mensagem diz o que procurar. O Fluig responde
  lista vazia (200) para os usuários de um papel ou grupo que não existe, então
  o fluigctl confere a existência antes de listar. Login errado num filtro
  (`replacement ls --user`) também é 6, e não uma lista vazia.
- **Códigos sem maiúsculas:** o Fluig acha `ADMIN` quando o papel é `admin`; o
  fluigctl mostra e usa o código que o servidor devolveu.
- **Senha de usuário novo** só pela variável `FLUIGCTL_NEW_USER_PASSWORD`
  (`create` e `update --set-password`), nunca por argumento, e não vai para o
  diário. E-mail e nomes também não.
- **`deactivate`** recusa o usuário cadastrado para o próprio servidor: o
  fluigctl ficaria trancado fora.
- **Substitutos:** a lista é pedida sem paginar, porque a paginação de
  `/user-replacements` perde itens (medido no homolog do AM: com 42, `pageSize=100`
  devolve 32 e diz que não há mais). Uma substituição é o par (titular,
  substituto); `set` cria o par ou altera só o que foi passado. O SOAP que
  escreve não tem o escopo por processo, então substituição limitada a
  processos é recusada no `set` (use a tela, ou remova e crie de novo).
- **Fora:** `user audit` (a atuação de um usuário num período) e grupo do tipo
  comunidade.
### Documentos (GED)

O GED sem a tela de documentos:

```sh
fluigctl document ls --server hml                       # as pastas da raiz
fluigctl document ls 6605 --server hml --order=-data    # o conteúdo de uma pasta, o mais recente primeiro
fluigctl document show 6607 --server hml                # tipo, versão, arquivo e a pasta onde está
fluigctl document path 6607 --server hml                # o caminho desde a raiz
fluigctl document find "locação" --server hml           # pelo nome, em todo o GED, com o caminho de cada um
fluigctl document download 6607 --server hml --out ./baixados/
fluigctl document upload termo.pdf --folder 6605 --server hml --description "Termo assinado"
fluigctl document mkdir 2026 --parent 6605 --server hml
fluigctl document move 6607 --to 102394 --server hml
fluigctl document delete 6607 --server hml              # vai para a lixeira
```

- **`order` sempre vai:** sem ele, ou com um campo que o servidor não conhece, a listagem responde 500
  (IndexOutOfBoundsException), e não 400. O fluigctl manda `documentDescription` por padrão e recusa antes de sair o que
  não for `documentDescription`, `lastModifiedDate`, `documentId`, `priority`, `size` ou `favorite` (ou `nome`, `data`,
  `id`, `tamanho`); `-` na frente inverte (`--order=-data`, com o `=`).
- **Paginação:** a listagem devolve a grade antiga (`invdata`), e `totalpages`/`totalrecords` não servem para paginar
  (medido: 6 itens em páginas de 2 dizem `totalpages` 2 e `totalrecords` 3, 6, 9…). O fluigctl pede de 100 em 100 até a
  página curta. Pasta que não existe lista vazio, então a existência é conferida antes.
- **Raiz:** é a pasta 0. A 1, que o Swagger sugere, lista vazio.
- **Download:** o `Content-Type` do `/stream` não serve (responde `image/png` até para um `.rptdesign`, porque reusa o
  helper das miniaturas). O nome do arquivo vem do `Content-Disposition`, e é ele que diz o formato. `--out` aceita uma
  pasta (o arquivo leva o nome do servidor) ou um arquivo (avisa se a extensão difere da do servidor); não sobrescreve sem
  `--force`.
- **find:** uma consulta ao dataset interno `document` (LIKE e `sqlLimit` no servidor; só a versão ativa e fora da
  lixeira), em vez de descer a árvore pasta a pasta. Anexos de solicitação (tipo 7) ficam de fora sem `--attachments`:
  numa base com processos, eles tomam o resultado.
- **upload:** a rota de uma chamada (`upload/{nome}/{pasta}/publish`). A de duas etapas renomeia o arquivo para
  `[epoch]nome` e o publish descarta campos em silêncio. `--description` é aplicada depois e conferida. Um segundo
  documento com a mesma descrição na pasta é recusado (quase sempre é o mesmo comando rodado duas vezes).
- **move:** só existe no SOAP (`ECMDocumentService.moveDocument`); o PATCH do REST recusa `parentId`. Uma pasta não vai
  para dentro dela mesma.
- **delete:** manda para a lixeira. Pasta com conteúdo pede `--force`; formulário, registro de formulário e anexo de
  solicitação são recusados (apagar o formulário pelo GED leva os registros; o anexo some da solicitação).
- **Escritas conferidas:** `upload`, `mkdir`, `move` e `delete` relêem o servidor e só dizem "feito" com o que aparece lá.
  Todas aceitam `--dry-run` (que lê, mas não escreve) e passam pelo porteiro de produção.

### Rodando um dataset

```sh
fluigctl dataset run dsContratacaoCadastro --server hml --where LOGIN=admin
fluigctl dataset run colleague --server hml --where login~adm% --fields login,mail --json
fluigctl dataset run dsContratacaoAlcadas --server hml --where UNIDADE=Fabrica --where VALOR=8000 --limit 10
fluigctl dataset run dsFaturarManual --server hml --param documentid=77314 --full
```

- **`--where`:** `campo=valor` (MUST), `campo!=valor` (MUST_NOT), `campo~valor`
  (`%` é curinga) e `campo=inicio..fim`. Repita para mais de uma restrição.
- **`--param nome=valor`:** manda uma constraint que o dataset recebe como **parâmetro** (por exemplo o `documentid` de um dataset
  que lê um formulário), sem conferir se existe uma coluna com esse nome. O `--where` é filtro por coluna e **avisa** quando a
  coluna não existe; para parâmetro, o aviso é ruído, e é para isso que o `--param` existe.
- **`--full`:** mostra a mensagem inteira em vez de cortá-la em 60 caracteres (o `--json` também mostra tudo).
- **O fluigctl só consulta, mas o dataset roda o próprio script.** Passa pelo mesmo REST do `DatasetFactory` do navegador. Um
  dataset que escreve em outro sistema (como o de faturamento manual do projeto da Exemplo, com `EXECUTAR=SIM`) **escreve** quando
  é rodado por aqui: `dataset run` não tem como saber. Use datasets que só lêem, ou os que escrevem só com um parâmetro explícito.
- **Dataset que não devolve nada:** o REST responde 200 com o conteúdo vazio
  tanto para dataset que não existe quanto para script que lançou erro. O
  `fluigctl` consulta a lista do servidor e diz qual dos dois aconteceu. Foi
  assim que apareceu o `getConstraintValue` faltando nos datasets da
  contratação: o dataset estava publicado e falhava com `ReferenceError`.

### Administrando datasets e o agendador

```sh
fluigctl dataset ls --server hml --search contrat --type custom
fluigctl dataset structure colleague --server hml           # colunas e tipos, sem rodar
fluigctl dataset info dsSincronizaRM --server hml             # ativo, rascunho, sincronização e jobs
fluigctl dataset history dsSincronizaRM --server hml --limit 5
fluigctl dataset history dsSincronizaRM --server hml --version 3 --source
fluigctl dataset restore dsSincronizaRM --version 3 --server hml --dry-run
fluigctl dataset disable dsVelho --server hml
fluigctl job ls --server hml --dataset dsSincronizaRM
fluigctl job add --dataset dsSincronizaRM --cron "0 00 02 1/1 * ? *" --server hml --dry-run
fluigctl job run --dataset dsSincronizaRM --server hml
```

### Criar agendamentos diários em lote

Use um arquivo de texto com uma linha por dataset, por exemplo `02:15 dsExemplo`.
Confira com `fluigctl job add-batch horarios.txt --server hml --dry-run`. Para aplicar, remova `--dry-run`.
Em produção, o terminal mostra os horários pendentes e pede a senha uma vez para aquele lote.
O comando preserva jobs existentes, mesmo com horários diferentes. Se falhar, confira `job ls` e repita o lote para criar os que faltam.

### Trocar vários agendamentos

Use `fluigctl job reschedule-batch horarios.json --server hml --dry-run`. O arquivo é uma lista JSON como esta.

```json
[
  {"datasetId":"dsExemplo","jobId":"dsExemplo","hora":"00:01","intervaloMin":3}
]
```

Copie o ID exato de `job ls`. Use 1440 para uma execução diária. Para repetições, informe o primeiro horário do dia.
O exemplo dispara nos minutos 01, 04, 07 e assim por diante. Use intervalos que dividam a hora ou horas inteiras que dividam o dia.
Sem `--dry-run`, uma confirmação autoriza o lote em produção. Cada troca confere o próximo horário antes de excluir o job anterior.
Se a troca parar, confira `job ls`. Dois jobs podem estar ativos. Ao repetir, o comando preserva um job com ID diferente e próximo horário compatível. A listagem não confirma a regra completa.

### Trocar o horário da sincronização

```sh
fluigctl job ls --dataset dsSincronizaRM --server hml
fluigctl job reschedule --dataset dsSincronizaRM --cron "0 0 2 * * ?" --server hml --dry-run
fluigctl dataset info dsSincronizaRM --server hml
```

O exemplo simula uma execução diária às 2h no relógio do servidor. Remova `--dry-run` para aplicar.
Se houver vários jobs, passe o ID entre aspas depois de `reschedule`. A descrição é mantida por padrão.
O Fluig não informa a expressão antiga. O comando cria o novo job, confere a próxima execução e só então exclui o anterior.
Por alguns instantes os dois podem rodar. Evite trocar perto do horário de execução. Se houver erro, confira `job ls` antes de repetir.

- `dataset sync-enable` liga o cache. Use `job add` para o primeiro agendamento.
- `dataset sync` pede uma execução imediata. Confira o resultado com `dataset info`.
- `job delete --dataset <id>` remove só o agendamento. O cache permanece.
- `dataset sync-reset` e `dataset sync-disable` apagam o cache e exigem `--clear-cache`. O segundo também desliga a sincronização.
  Os comandos de sincronização aceitam `<id> --server <nome> --dry-run --json`. Em produção a escrita exige senha no terminal.
- O painel usa rotas internas. Confira `fluigctl api show dataset-sync` e a [API antiga da TOTVS](https://api.fluig.com/old/resource_DatasetServiceRest.html).
  A API pública recomenda `POST /api/public/ecm/dataset/{datasetId}/synchronize` no lugar de `synchronizeDataset`.
- `job run` envia uma lista de IDs. `job delete` inclui o tipo obtido na listagem. O ID de um
  job tem espaços (`"datasetId:dsXThu Oct 29 15:58:15 BOT 2026"`): ponha entre aspas, ou use `--dataset <id>` quando há um só.
- **O filtro por dataset é do fluigctl.** O da rota acha só o id `datasetId:<id><data>`; no homolog do AM há job de sincronização
  cujo id é só o nome do dataset.
- **O histórico é imutável e traz o código inteiro.** A rota ignora `fields`, então cada versão vem com o código (o `history` mostra
  só quem, quando e o tamanho, a não ser com `--source`). Senha que já esteve num dataset continua legível ali.
- **`restore` volta o código e a versão atual continua no histórico.** Antes, guarda cópia em
  `~/.local/state/fluigctl/backups/<host>/datasets/`, como o push; recusa se houver rascunho, a não ser com `--discard-draft`.
- **Em produção, `job add` e `job delete` de um agente viram proposta.** `fluigctl propose job add --dataset <id> --cron "<Quartz>"
  --server <prod> [--description D]` ou `fluigctl propose job delete <jobId> | --dataset <id> --server <prod>` (no MCP, `fluig_propose` com
  `acao: "job_add"` e `dataset`, `cron`, `descricao`, ou `acao: "job_delete"` e `jobId` ou `dataset`). O cartão do `fluig_approve` mostra
  o que o `--dry-run` mostra e, no `job add`, avisa quando o dataset já tem job de sincronização (aprovar duplica) ou está com a
  sincronização desligada. `job run` e as escritas de `dataset` não têm proposta: em produção, quem roda é você.
- **`disable` é lógico** (o dataset fica, com `active=false`) e não mexe no agendamento. **`delete` é físico** e só aceita CUSTOM:
  os de formulário (GENERATED) e os internos (BUILTIN) são recusados com código 2. Guarda cópia do código antes e lembra dos jobs que
  ficam órfãos no agendador.
- **`structure` recusa dataset customizado sem `defineStructure`.** O servidor devolve colunas assim mesmo, e não está provado que
  não roda o `createDataset` para isso. `--allow-run` segue; ou rode explícito com `dataset run <id> --limit 1`.

### Testando um processo: solicitações

```sh
fluigctl request start contratacao --server dev --field cargo=Analista --field salario=9000 --comment "teste"
fluigctl request move 14 --to 3 --server dev --wait          # e espera o job rodar as service tasks
fluigctl request show 14 --server dev --form                  # histórico, quem tem a tarefa, formulário
fluigctl request move 14 --to 6 --server dev --field decisaoAprovacao=aprovado --wait
fluigctl request cancel 11 --server dev --comment "teste encerrado"
fluigctl request fire-job 747668 --server dev --dry-run                       # redispara o job da service task parada
fluigctl request move 747668 --to 341 --server dev --as-manager --dry-run   # ou pula a service task, como gestor
```

**Service task parada.** Uma solicitação em `System:Auto` está esperando o job do servidor, e o `request move` recusa mexer nela
(`request show --wait` espera o job). Quando o job travou há dois caminhos, nesta ordem:

- **`request fire-job`** redispara o job (`POST /ecm/api/rest/ecm/workflowView/fireJob`, o mesmo do `dsMovimentarSolicitacoes`):
  **o script da service task roda de novo** e o gateway é reavaliado. É o caminho quando a tarefa travou ou o gateway exclusivo não
  resolveu as condições. Com duas service tasks paradas (gateway paralelo), `--from <estado>` diz qual. `--wait` espera o job.
- **`request move --as-manager`**, quando o script não deve ou não consegue rodar: move como gestor, o mesmo da tela *Movimentação de
solicitações* e do dataset `dsMovimentarSolicitacoes`: o `/requests/{id}/move` vai com `asManager: true` e `assignee: System:Auto`.
**O script da service task não roda**: o fluxo pula para o `--to`, então escolha um destino que não dependa do que ela faria (por
exemplo o Join do gateway paralelo, quando o outro ramo já terminou). Em produção vale o mesmo caminho das outras escritas:
`fluigctl propose request fire-job <n> [--from <estado>]` (ou `request_fire_job` no `fluig_propose`) e
`fluigctl propose request move <n> --to <estado> --as-manager` (ou `gestor: true`); o diálogo de aprovação diz se o script roda de novo
ou é pulado.

- **`show`:** cada movimento com o estado, quem tinha a tarefa e a observação.
  É na observação que o Fluig grava a mensagem de falha da service task, então
  o `throw` do script aparece inteiro. `▶` marca a tarefa aberta.
- **`move`:** consome a tarefa aberta. Se ela estiver num pool
  (`Pool:Group:suporte_processos`), é assumida antes, senão o Fluig responde
  "Tarefa não encontrada". Com duas tarefas abertas (paralelo), diga qual com
  `--from <estado>`. A recusa do `validateForm` volta como texto.
- **`--wait`:** service task com execução posterior fica com `System:Auto` até
  o job do servidor rodar (uns 20 s no localdev). O `--wait` espera, até 180 s.
- **Versão:** a solicitação usa os scripts da versão em que foi aberta. Depois
  de corrigir um script e publicar, abra uma solicitação nova; a antiga continua
  com o script velho.
- **Escritas:** `start`, `move`, `cancel`, `clone` e `observe` passam pelo
  porteiro de produção e têm `--dry-run`. `cancel` pede o motivo e confere o
  status depois.
- **Destino e responsável:** `start --to <estado>` escolhe a etapa para onde a
  solicitação vai ao abrir, e `--assignee` (no `start` e no `move`) o responsável
  dela: login, código, `Pool:Group:<grupo>` ou `Pool:Role:<papel>`. O login é
  trocado pelo código, que é o que o Fluig quer (no Sebrae o código é um UUID).
  `start --no-send` cria e deixa na atividade inicial, como o "Salvar" da tela.
- **"Usuário destino não foi informado!" / "Papel selecionado não encontrado":**
  quase sempre não é erro de quem chamou. A etapa escolhe o responsável por um
  mecanismo de atribuição, e ele devolveu uma lista vazia ou um pool que não
  existe neste servidor (o caso real: um mecanismo customizado com código
  diferente no homolog, e o papel dele só existia em produção). O erro sai com o
  mecanismo lido da definição da etapa, o que conferir (`pull mechanism`,
  `compare`, `group show`) e o `--assignee` a passar para seguir.

```sh
fluigctl request clone 37320 --server hml --to 22 --assignee Pool:Group:UCOF --dry-run
fluigctl request attachments 37320 --server hml [--download 2 --out nota.pdf]
fluigctl request observe 37320 --server hml --comment "conferido no RM" --dry-run
fluigctl request observations 37320 --server hml
```

- **`clone`:** lê o formulário da original (inclusive as linhas pai-filho
  `campo___N`), tira os campos de sistema (`documentid`, `version`, `cardid`,
  `companyid`, `tableid`, `masterid`, `anonymization_*`, `processo` e as cópias
  `___N` deles) e abre uma nova do mesmo processo. Sem `--to`, vai para a etapa
  em que a original está; sem `--assignee`, para quem a original teve ali (o
  pool, se a tarefa caiu num) e, sem histórico, deixa o mecanismo escolher.
  `--field` troca um valor. Anexos não vão. Depois de abrir, avisa os campos que
  o servidor não gravou como foram (um evento do processo que limpa ou
  recalcula); no homolog do Sebrae, quatro campos `nf_*` da SolicitacoesUCOF.
- **`attachments`:** o "(formulário)" da lista é o registro do formulário, não
  se baixa. O download usa a rota singular: na plural o `user` e o
  `replacedUser` têm a mesma anotação `@QueryParam("user")` (bug do produto,
  medido no fluig-mcp). Sem permissão de anexo no processo, o Fluig recusa com a
  mensagem dele, que sai inteira.
- **`observe`:** registra um complemento na tarefa aberta sem movimentar
  (SOAP `setTasksComments`; não há rota REST que grave). A fluigcli faz o mesmo
  por uma widget auxiliar; aqui não precisa. `observations` lê do `histories`
  do REST v2 (a especificação o chama de beta) e completa a etapa pelo movimento.

O que este teste achou na contratação, e que nenhum push acusava: o
`getConstraintValue` que faltava nos dois datasets; a consulta ao `colleague`
com o campo `fullName` (o nome é `colleagueName`) e uma restrição SHOULD vazia,
que devolviam zero linhas; e o `beforeTaskSave(sequenceId)`, cujo primeiro
parâmetro é o usuário, o que deixava o laço de aprovação sem fim.

### A fila de tarefas: `task`

```sh
fluigctl task ls --server hml                          # o que está com o usuário do cadastro, da mais antiga para a mais nova
fluigctl task ls --server hml --user rita --atrasadas  # a fila de outra pessoa, só as vencidas
fluigctl task ls --server hml --pool Group:UCOF        # o que espera no pool de um grupo (ou Role:<código>)
fluigctl task summary --server hml                     # os contadores da central e as abertas por processo, etapa e prazo
fluigctl task assume 37339 --server hml --dry-run      # tira a tarefa do pool para o usuário do cadastro
```

- **`ls`:** cada linha traz a solicitação, o movimento, o processo e a versão, a etapa, há quanto tempo e o prazo (`no prazo`, `a vencer`,
  `vencida`). `--process` filtra por um processo, `--limit` (padrão 50, até 5000) corta, e `--json` dá a lista inteira com o código do
  responsável e a thread.
- **`summary`:** o total do servidor (no prazo, a vencer, vencidas), os contadores da central de tarefas (a concluir, solicitações, sob
  gerência e os pools com o código que o `--pool` aceita) e as tarefas abertas contadas por processo e etapa.
- **`assume`:** é o `takeProcessTask` do SOAP, sempre para o usuário do cadastro, que precisa ser do grupo ou papel do pool. Depois do OK o
  fluigctl relê a tarefa e só diz "assumida" se ela estiver mesmo com esse usuário; se já estava, não escreve nada. Com duas tarefas de pool
  em movimentos diferentes (gateway paralelo), diga qual com `--movement`. Passa pelo porteiro de produção e tem `--dry-run`. Não há API
  para devolver a tarefa ao pool: assuma só o que vai movimentar (o `request move` já assume sozinho a tarefa de pool que consome).

O que o servidor faz e o comando já trata:

- O `/process-management/api/v2/tasks` filtra pelo **userCode**, não pelo login, e um login desconhecido volta como fila vazia (e com o
  `assignee` vazio, como a fila de todo mundo). O `--user` é resolvido antes, e login que não existe é erro (código 3). O
  `findUserByLogin` responde 200 com o usuário todo em `null` para um login que não existe; agora isso também é "não existe" no `server add` e no `group add-member`.
- `fields` só funciona repetido (`fields=a&fields=b`): em CSV cada tarefa volta como `{}`. O `pageSize` padrão do BPM é 1000 e vai sempre
  explícito.
- A contagem por etapa do produto (`.../states/activities/resume`) não é usada: pede processo e versão, conta também o que foi concluído,
  levou 15 s para um processo no homolog e falha com `javax.ejb.EJBException` em alguns processos qualquer que seja o parâmetro. O
  `summary` conta a própria lista de tarefas abertas, que responde em 1 a 2 s.
### Registros de formulário: `form fields` e `form records`

Os dados de um formulário (cards), sem passar pelo processo e sem SQL:

```sh
fluigctl form fields 118989 --server hml                       # os nomes de campo válidos (também a pasta local ou o nome)
fluigctl form records ls 118989 --server hml --fields processo,tpSol --where tpSol=emissaoNF --limit 0
fluigctl form records show 118989 119099 --server hml          # o pai e as tabelas pai-filho, em ordem de rowId
fluigctl form records create 118989 --server hml --field tpSol=emissaoNF --dry-run
fluigctl form records update 118989 119099 --server hml --field txt_descricao_NF="novo" --dry-run
fluigctl form records delete 118989 119099 --server hml --dry-run
fluigctl request show 37350 --server hml --form                # as tabelas do formulário da solicitação, agrupadas
fluigctl form records copy --from hml --from-form 999503 --to hml2 --to-form 2217848 --key codigo --dry-run
fluigctl propose form records copy --from hml --from-form 999503 --to prod --to-form 2217848 --key codigo   # em produção
```

- **O formulário** é o documentId, a pasta local (resolvida como no `push form`) ou a descrição/dataset no servidor.
- **Nomes de campo:** vêm do SOAP `getFormFields` (lá o campo se chama `field`; no REST v2, `fieldId`). O `--fields` e o
  `--where` do `ls` e os `--field` das escritas são conferidos antes, porque o servidor não avisa: campo que o formulário não
  tem, no `$filter`, volta 500 `NullPointerException` sem mensagem.
- **`ls`:** `--where campo=valor` vira o `$filter` da API (repetido, junta com `and`); `--filter` passa uma expressão crua
  (`campo eq 'x' or campo eq 'y'`, `'%x%'` para conter). Pagina sozinho: o `hasNext` do servidor vem sempre `false`, e
  `pageSize=1` devolve tudo, então o fluigctl pede páginas de 100 até vir uma incompleta. `--limit` padrão 50, `0` = todos.
- **`show`:** as linhas pai-filho (`/childrens`) vêm com `rowId` e `tableId` dentro dos valores e os campos com `___N`; saem
  agrupadas por tabela, sem o sufixo e ordenadas por `rowId` (a ordem do servidor não é garantida). No terminal os campos de
  controle da linha (`cardid`, `documentid`, `masterid`...) ficam de fora; no `--json` vêm todos. Card pedido debaixo do
  formulário errado responde 200 com `cardId: null` e "Usuário sem permissão para consultar esse dataset.": é "não
  encontrado" (código 3).
- **Escritas** (`create`, `update`, `delete`): `--dry-run`, porteiro de produção e conferência relendo o servidor. **Os eventos
  do formulário (displayFields, validateForm) não rodam por este caminho**: os dados entram como enviados, sem crítica.
  - `update` manda só os campos que mudam (o PUT mantém os outros), mas o PUT **apaga as linhas pai-filho que não vão no
    corpo** (relatado no Fluiggers: o update cria versão nova do registro, e as linhas são da versão). Por isso as linhas vão
    junto, o registro de antes fica em `~/.local/state/fluigctl/form-records/` e, se alguma linha sumir, o comando sai com 7
    dizendo onde está a cópia.
  - `delete` relê cada card debaixo do formulário antes: o DELETE da API apaga pelo id sem conferir o formulário (a fluigcli
    viu apagar documento do GED). Um par que não bate cancela o lote inteiro.
  - **Linhas pai-filho** vão no `--fields-file`: `{"campo":"v","tabela":[{"campoDaLinha":"v"}]}` (lista = linhas da tabela)
    ou a própria saída do `show --json`; campos de sistema (`companyid`, `cardid`, `version`, `tableid`, `anonymization_*`,
    `metadata#*`...) são descartados. No `create` elas entram no mesmo `POST` do pai, como `tableid___N` + `campo___N`
    (o N numera o registro todo); se o servidor criar o registro sem elas, vão num `PUT` logo depois (o formato que preserva
    as linhas no update), e o registro só conta como criado quando o `/childrens` as devolve como enviadas. No `update`, a
    tabela dada substitui as linhas dela; as outras vão de volta como estavam.
- **`copy`:** copia os registros de um formulário para outro (de homolog para produção), com as linhas e sem os campos de
  sistema; os nomes de campo são conferidos no destino. `--where` filtra a origem; `--key campo` pula (e lista) o que já
  existe no destino com o mesmo valor, então repetir não duplica; `--dry-run` lista cada registro com as linhas por tabela.
  Cada registro criado é relido (campos e linhas) e, no fim, todos são relidos de novo (linhas por registro). Uma cópia que
  para no meio diz quais já foram criados.
- **Em produção um agente não escreve registros:** `form records copy|create|update|delete` sai com 5. A cópia tem proposta:
  `fluigctl propose form records copy ...` (as mesmas flags; `--server` vale como `--to`) lê a origem na hora e guarda os
  registros na proposta com uma impressão digital (sha256): a pessoa aprova no `fluig_approve` exatamente o que vai ser
  criado, mesmo que a origem mude depois. A simulação mostra os registros, as linhas e as chaves puladas. No MCP:
  `fluig_propose` com `acao: "form_records_copy"`, `origem`, `formOrigem`, `formDestino`, `where`, `chave`.

## Instalação

```sh
npm install && npm run build
node bin/fluigctl.js --help   # usa o build local, sem instalação global
npm link            # deixa `fluigctl` no PATH
```

O `bin` do pacote é `bin/fluigctl.js`, um arquivo versionado que carrega o
compilado — e não o compilado direto. O `tsc` reescreve `dist/src/cli.js` sem o
bit de execução, então apontar o `bin` para lá fazia o `fluigctl` do PATH
responder "permissão negada" depois de qualquer `npm run build` ou `npm test`.
Com o wrapper versionado, recompilar não mexe no que está no PATH.

Node 22.2 ou mais novo.

**Diagnóstico de uma solicitação parada.** `fluigctl request diagnose <número> --server <nome>` diz, em português, por que ela está
como está, a partir do histórico, das tarefas e das observações que o Fluig grava:

- **Onde está agora:** quem tem a tarefa e há quanto tempo; **service task** esperando o job do servidor (mais de 10 minutos é
  alerta, porque o job a executa em segundos); **pool** que ninguém assumiu; tarefa parada com uma pessoa há mais de 3 dias.
- **Falhas das service tasks**, com a mensagem limpa (sem o HTML do `formatMessage`, sem o `Erro java.lang.Exception:` e sem o
  tempo do fim) e o **número da tentativa**. O padrão de recuperação é reconhecido: falha → tarefa de tratamento no pool de suporte →
  volta à service task. Nesse caso o comando sugere `request move <n> --to <service task> --dry-run`, e só depois de corrigir a causa.
- **Laços:** estados por onde passou três vezes ou mais. **Versão:** se está numa versão anterior à que roda hoje.
- **`--log`** acrescenta as entradas do `server.log` que citam o número, no período que cobre os movimentos (precisa do dataset de
  log; precisa do dataset de log no servidor; em produção lê sem pedir senha). `--json` dá a estrutura.

**A fila do suporte.** `fluigctl request stuck --server <nome>` lista **todas** as solicitações abertas com problema, da mais antiga
para a mais nova, com o número para levar ao `request diagnose`. As marcas: **PARADA** (service task esperando o job há mais de
10 min), **FALHOU** (já está na tarefa de tratamento depois de uma falha de service task, com a tentativa), **SEM-DONO** (tarefa de
pool que ninguém assumiu há mais que `--parada-ha`, padrão 3 dias) e **COM-PESSOA** (tarefa com uma pessoa há mais que isso). O
resumo conta cada marca e as solicitações em versão anterior (o `*` na linha). `--process` restringe a um processo, `--todas` lista
todas as abertas, `--atividade <n>` (com `--process`) fica só com as abertas paradas naquela atividade, o número do estado no diagrama:
o resumo diz quantas estão lá e, com `--todas`, lista todas (o servidor filtra os movimentos pelo estado, então é mais rápido), `--limite` (padrão 30) e `--json`. Só lê, e usa poucas consultas em lote, não uma por solicitação (na homologação
da Exemplo, 208 abertas em cerca de 4 s).
**Painel de saúde.** `fluigctl request health --server <nome>` resume a fila **por processo**: quantas solicitações estão abertas,
quantas pedem o suporte (e por qual marca), a mais antiga parada e o **passivo de versão**, isto é, quantas abertas estão em versão
anterior à que roda e em quais versões (o `*` marca a em uso). Os processos com mais problemas vêm primeiro; `--json` e `--xlsx`
dão o detalhe completo. Usa os prazos configurados e `--parada-ha`. É o retrato de agora: o Fluig não guarda o histórico da fila,
então **não há tendência** (para ter, seria preciso guardar leituras periódicas). Só lê.

**Prazos por processo.** Os 10 min da service task e os 3 dias da tarefa humana são o padrão; `fluigctl request prazos set <processo>
--automatica 5m --humana 1d` muda para aquele processo (`--server <nome>` só para aquele servidor, `*` para todos; a chave mais
específica ganha, campo a campo), `unset` volta ao padrão e `list` mostra. Ficam no `prazos.json`, ao lado do `servers.json`, e valem
para o `request stuck`, o `request diagnose` e a tela de Solicitações. `--parada-ha`, quando dado, vale para a tarefa humana de todos os
processos; na tela, o padrão do campo *Parada há* é "Prazo configurado". Não altera nada no servidor.

`--xlsx arquivo.xlsx` grava **todas** as linhas da fila (sem o corte do `--limite`) numa planilha, com a causa do erro de cada FALHOU.

**Achar solicitações.** `fluigctl request find --server <nome>` busca por `--process`, `--status` (aberta, cancelada, finalizada ou
todas), `--solicitante` (o login de quem abriu), `--versao` e o período de abertura (`--desde` e `--ate`, com um prazo como `7d` ou
uma data `2026-11-01`), da mais nova para a mais antiga; `--limite` (padrão 30) e `--json`. É uma consulta só: processo, situação,
solicitante e versão são filtrados no servidor, e o **período é aplicado depois de ler**, porque a faixa por data não filtrou no
Fluig medido (devolveu nada). `--campo nome=valor` (igual) ou `--campo nome~texto` (contém) filtra pelo **valor de um campo do formulário**
(repetível; todos valem). Exige `--process` e recusa um campo que não é do formulário, listando os que existem, para um erro de digitação não devolver tudo. Lê o
dataset do formulário do processo e cruza com as solicitações, por isso é mais lento. Exemplo: `request find --server exemplo-hml --process
aprovacao_movimento --campo idmov=17910`. `--xlsx arquivo.xlsx` grava a lista numa planilha. Só lê.

**Descrição para o RAT.** `fluigctl request diagnose <número> --server <nome> --rat [--feito "o que você fez"]...` escreve só a
**descrição do que foi feito**, na estrutura do RAT da Strategi (Demanda apresentada, Atividades realizadas, Sistemas e módulos
envolvidos, Resultado do atendimento, Pendências e próximos passos) e em linguagem do cliente: sem código, tabela, campo nem erro
técnico, e sem emoji. Título, data, horário, local, solicitante e responsáveis ficam com você (ou com a skill de RAT). Só entra o
que o diagnóstico sabe (onde estava, há quanto tempo, falhas e tentativas, versão); o que ele não sabe, como a demanda nas palavras
do cliente e o resultado, fica como `[confirmar: ...]`. Como o diagnóstico só lê, o texto **nunca diz que algo foi corrigido**: o que
você executou entra pelo `--feito` (repetível), nas suas palavras. Na tela é o bloco *Descrição para o RAT* do Diagnosticar
solicitação, com o campo "o que foi feito" (um item por linha, que não passa de uma solicitação para outra) e o botão *Copiar*.
Revise antes de usar: o nome do processo sai como é no Fluig, não como o cliente o chama.

O diagnóstico **só lê**: os comandos que ele sugere são impressos, nunca executados, e todo `request move` sugerido leva `--dry-run`.
Cancelada ou finalizada diz quem, por quê e há quanto tempo, e que não há o que destravar.

### Para um agente

O repositório traz três skills:

- `fluig-deploy` ensina um agente a publicar com o `fluigctl`: os comandos, os
  códigos de saída e as regras que ele não deve atravessar (produção é do humano).
- `fluig-patterns` ensina a escrever o artefato no padrão dos projetos: nomes,
  limites do Rhino, a linha STATUS/MESSAGE dos datasets, consultas ao RM, travas
  sem `disabled`, tarefas de erro nas service tasks, retentativas idempotentes.
  Ela foi tirada do repositório da Exemplo e das lições do histórico dele.
- `fluig-support` ensina um agente a investigar e a atuar num processo que já roda: a fila, a saúde dos processos, a busca (inclusive por
  campo do formulário), o diagnóstico de uma solicitação, o log, a leitura das marcas (FALHOU, PARADA, SEM-DONO, COM-PESSOA), a descrição do
  RAT e as poucas escritas (mover, repetir etapa, cancelar), que ele propõe com `--dry-run` e a pessoa aprova; em produção só a pessoa executa.
  Tudo o que o agente roda fica no [diário](#diário-de-execução-fluigctl-activity-e-a-aba-atividade), que a pessoa vê ao vivo na tela.

O núcleo de cada skill é curto de propósito (cada sessão do agente paga o núcleo inteiro): `fluig-deploy` tem o essencial em cerca de 170
linhas e manda ler `references/` (diagramas, flags de cada push, grupos, solicitações de teste, pull…) só quando a tarefa pede. Um teste
garante que o núcleo não passe de 260 linhas e que todo link entre os arquivos das skills existe.

Uma vez:

```sh
fluigctl skill install    # põe as skills onde os agentes procuram
fluigctl skill            # diz onde elas estão, e se estão atualizadas
```

Elas saem como **link** para este repositório, e não como cópia: `git pull` aqui
atualiza o que o agente lê na próxima sessão. `--copy` copia, `--force` sobrepõe
uma skill de mesmo nome que não seja do `fluigctl`, e `--dir` escolhe o destino.

Sem argumento, o `install` põe em `~/.agents/skills/` (a convenção entre agentes)
e em `~/.claude/skills/` quando essa pasta já existe. `uninstall` só remove o que
ele mesmo pôs.

## Como usar

### 1. Cadastrar os servidores, uma vez

Se você já usa a extensão Fluiggers, traga os servidores e as senhas dela:

```sh
fluigctl server import ~/fluig/workspaces --with-passwords           # mostra o que faria
fluigctl server import ~/fluig/workspaces --write --with-passwords   # grava
fluigctl server ls
fluigctl server test exemplo-hml
```

Confira a marca de produção que o import listar (`fluigctl server set-prod <nome>`
corrige). Sem a extensão, cadastre à mão; a senha é pedida ali mesmo:

```sh
fluigctl server add exemplo-hml --host homolog.exemplo.com.br --port 8021 --user integracao.fluig
# Senha de integracao.fluig@homolog.exemplo.com.br: (digitada sem eco)
fluigctl server password exemplo-hml        # trocar a senha depois
```

`server add` descobre `companyId` e `userCode` sozinho, consultando o servidor. Sem senha guardada, ele pergunta no terminal,
faz login e só então grava a senha no arquivo de senhas do fluigctl (`~/.config/fluigctl/env`, 0600). Senha errada não é gravada.

Num agente com a skill `fluig-deploy`, peça ("cadastra o doisa-prod") e ele faz
o mesmo: pede a senha num campo secreto e passa o arquivo com `--password-file`, sem você rodar nada.
Servidor de produção sai com `--prod`. Keychain e 1Password continuam valendo via `--password-cmd`, mas não são obrigatórios.

#### Pela tela do terminal

```sh
fluigctl server ui
```

Abre uma tela no terminal para fazer o mesmo sem decorar flags: cadastrar,
rever, testar, marcar produção, remover e importar. As teclas estão no próprio
rodapé, e a explicação de cada uma em `?`:

```
 fluigctl · servidores                                           2 cadastrados
────────────────────────────────────────────────────────────────────────────────
   NOME                   ENDEREÇO                                    USUÁRIO

 ▶ exemplo-hml            http://homolog.exemplo.com.br:8021          integracao
   exemplo-prod PRODUÇÃO  http://fluig.exemplo.com.br:8021            integracao

────────────────────────────────────────────────────────────────────────────────
 ↑↓ mover · ⏎ rever · a novo · t testar · p produção · ? ajuda · q sair
```

Quatro decisões de forma, para a tela ensinar em vez de exigir manual:

- **O formulário se anda com `⏎`**, e não só com `tab`: no último campo ele
  conclui, e o rodapé diz qual dos dois vai acontecer. O `ssl` não se digita —
  `espaço` alterna —, então não existe valor inválido nele. Os campos vazios
  mostram `—` e a dica do que o vazio significa (`vazio usa 80`).
- **O que é grave vem antes do que é comprido.** A marca `PRODUÇÃO` fica numa
  coluna logo depois do nome — perto de quem ela qualifica — e o corte, quando a
  tela é estreita, come a variável de senha primeiro, depois o usuário. O aviso
  que muda o comportamento do push não pode ser o primeiro a sumir.
- **Tela estreita perde coluna inteira, nunca meia palavra**, e o rodapé perde
  atalhos inteiros antes de perder os rótulos: `a t p x i ?` sem explicação não
  ajuda ninguém. Ele cabe a partir de 80 colunas.
- **Erro, sucesso e espera têm símbolo além de cor** (`✓ ✗ ! ⋯`): quem não
  distingue cor, ou está num terminal sem cor, continua entendendo.

Três decisões que valem saber:

- **O que é grave passa por confirmação.** Remover pede `s`, e marcar produção
  também — é a marca que faz o push exigir a senha digitada no terminal, e
  ligar isso sem querer muda o comportamento de todo push seguinte. Desligar não
  pede nada, porque não esconde perigo.
- **A senha digitada vai para o arquivo próprio (600)**, nunca para o
  `servers.json` — a mesma regra do `server import --with-passwords`. Deixar o
  campo vazio usa a variável de ambiente ou o `servers.json` da extensão, como o
  `server add`. A senha nunca aparece na tela: o formulário mostra só o tamanho.
- **O cadastro é provado antes de ser gravado**, na ordem do `server add`: o
  login roda primeiro e só depois o arquivo é escrito. Se a credencial não
  servir, o formulário continua ali com tudo o que foi digitado e o motivo,
  e nada é gravado.

**A janela pode ser redimensionada durante o uso**, e a tela se refaz sozinha, sem
esperar uma tecla. Isso custou uma medição: `columns`/`rows` de um `WriteStream`
sobre `/dev/tty` fica congelado no valor da abertura — o Node só mantém isso em
dia para `process.stdout`. Um `WriteStream` recém-criado, porém, lê o tamanho
atual (e `destroy` nele não fecha o fd), então é assim que o tamanho é lido: uma
vez na abertura, e outra a cada `SIGWINCH`.

A tela é uma frente do mesmo cadastro, não uma segunda implementação: ela chama
`addServer`, `removeServer`, `setProd`, `testServer` e `importCandidates`, os
mesmos que o CLI. E é para gente — precisa de um terminal de verdade, e recusa
com código 5 quando não há um (é o mesmo motivo do portão de produção).

O `enter` sobre um servidor abre o formulário preenchido para corrigir host,
porta, usuário e o resto. **Rever é tirar o antigo e gravar o novo** — com ou sem
troca de nome —, porque `addServer` recusa nome repetido de propósito: gravar por
cima do registro que está lá não passaria por essa checagem. O nome pode mudar,
e o antigo não fica para trás.

### Temporizadores intermediários pelo terminal

Use apenas duração em minutos inteiros positivos. A criação segue as mesmas regras de inserção, escrita atômica e desfazer do visualizador; a configuração recusa alvos que não sejam temporizadores e não grava em caso de erro.

```sh
node bin/fluigctl.js diagram add workflow/diagrams/<p>.process --type temporizador --minutes 30 --after "Atividade anterior"
node bin/fluigctl.js diagram timer workflow/diagrams/<p>.process intermediatetimer37 --minutes 30
```

O build local é chamado pelo wrapper versionado `bin/fluigctl.js`; rode `npm run build` antes, sem `npm link` ou instalação global. O timer sai como evento intermediário Studio tipo 32, com gatilho `MINUTE`, `timeTrigger` `0:0:0` e frequência igual aos minutos.

### Acompanhar um formulário enquanto ele muda

O formulário usa o Style Guide do servidor, mas o preview não precisa dele aberto:
baixe o Style Guide uma vez e depois o `form open` renderiza offline, do cache
local. O bootstrap resolve cada asset por uma lista ordenada de candidatos; no
`fluig-localdev` o CSS principal veio do caminho `-flat`
(`/style-guide/css/fluig-style-guide-flat.min.css`, 626925 bytes) e o cache
ficou com 182 arquivos. Assets referenciados pelo CSS que não existem no
servidor são registrados como ignorados, sem abortar o bootstrap. A
demonstração offline foi executada com esse cache real, sem navegador e sem
tocar o servidor (open, reload por SSE ao salvar, reabrir reaproveitando o pid,
close).

```sh
fluigctl form bootstrap --server <servidor>
fluigctl form open forms/formNovo --server <servidor>   # habilita datasets reais
fluigctl form check --server <servidor>                 # só leitura: formulários do servidor sem tabela no banco (COD_LISTA 0)
```

Quando o cache existe (populado por `form bootstrap --server <alias>`), o
`form open` sobe um servidor local em `127.0.0.1` e serve os assets do cache,
sem contactar o servidor; salvar o HTML, o JS ou o CSS do formulário recarrega o
preview, `form close` encerra e reabrir reaproveita o mesmo servidor. Sem o
cache, o `form open` recusa e manda rodar o bootstrap, em vez de baixar sozinho.
Os scripts locais do formulário rodam. Com `--server <alias>`, o
`DatasetFactory.getDataset(...)` do formulário chega ao servidor real: o frame
manda o pedido pela porta do controle, o processo local consulta o REST de
datasets e devolve colunas/valores — o frame não recebe cookie nem faz rede.
Sem `--server`, a chamada devolve um erro explícito e nenhum dado inventado. Os
eventos de servidor (`displayFields`/`enableFields`/`validateForm`) continuam
NÃO sendo executados, e componentes FLUIGC que dependem do servidor degradam.
Datasets não são cacheados e a consulta pode ter efeito no servidor: use
datasets de leitura.

O `form open` aceita ainda `--modo ADD|MOD|VIEW` (padrão ADD), `--atividade <n>`
(padrão 0) e `--usuario <login>` (padrão `preview`); esses valores formam um
contexto SIMULADO injetado antes dos scripts do formulário. O frame ganha a API
que o formulário espera: `getValue`/`setValue` (e `form.getValue`/`setValue`),
`form.getFormMode`, `form.getChildrenIndexes`, `getAtividade`/`getMode`/
`getUser`, e `wdkAddChild`/`fnWdkRemoveChild` para tabelas pai-filho (sufixo
`___N`, linha modelo escondida). Componentes FLUIGC usam a ponte
`__fluigPreview.calendar`/`__fluigPreview.select`, que chama o `FLUIGC` real
carregado do `fluig-style-guide.min.js` do cache. Nada disso foi exercitado num
navegador real.

#### Inspecionar e editar propriedades

O botão **Inspecionar** separa a seleção da interação normal com o formulário.
Com ele ligado, clicar em `input`, `textarea`, `select`, `label`, `section`,
`table` ou `div` destaca o nó e abre um painel com os metadados observados no
preview e, abaixo, **Editar propriedades**.

O que dá para editar, direto no HTML da pasta:

| propriedade | onde |
|---|---|
| rótulo (texto) | `label`, e `div`/`section`/`table` cujo conteúdo é só texto |
| placeholder | campos de texto e `textarea` |
| obrigatório (`required` do HTML) | `input`, `textarea`, `select` |
| opções (rótulo e valor, mesma quantidade) | `select` estático |
| largura Bootstrap (`col-*-N`) | elementos com uma classe de coluna |
| oculto (`hidden` estático) | `div`, `section`, `table` e campos |

`required` não substitui o `validateForm`, e `hidden` não substitui o
`displayFields`: as regras por atividade continuam no JavaScript. Um elemento
marcado como oculto some do preview e não pode mais ser clicado. Para
mostrá-lo de novo, use **Desfazer** enquanto o preview estiver aberto, ou
edite o HTML. `name`, `id`,
tipo, scripts e CSS não são editáveis.

Ficam somente leitura, com o motivo no painel: elementos com evento inline
(`onclick` etc.) neles ou num ancestral, selects ligados a dataset ou sem
opções na fonte, linhas pai-filho (`___N`) e trechos que o parser teve de
reparar (tag sem fechamento, atributo duplicado). Um `<script>` no arquivo não
bloqueia o resto. Arquivo que não é UTF-8 também é recusado.

Como funciona: o servidor serve ao frame uma cópia marcada com o offset de cada
tag na fonte. O frame só informa esse offset. Os valores atuais, o que é
editável e a gravação vêm do servidor, pedidos pelo painel do controle (o frame
não tem o token nem conhece as rotas). Cada mudança vira um patch mínimo no
texto (comentários, espaços e o resto do arquivo ficam iguais byte a byte).
Antes de gravar, o resultado é reparseado e precisa ter exatamente a estrutura
esperada; se não tiver, nada é gravado. A gravação confere a revisão (hash) que
o preview carregou e troca o arquivo por rename atômico. O temporário começa
com ponto, e o `push` ignora arquivos assim. Depois de **Salvar**, o preview
recarrega. **Desfazer** e **Refazer** guardam até 20 passos na memória do
processo do preview. Qualquer mudança externa no arquivo invalida esse
histórico e faz o painel recusar a gravação até você recarregar.

### 2. Acompanhar um diagrama enquanto ele muda

```sh
fluigctl diagram open workflow/diagrams/reembolso.process
```

Abre no navegador um visualizador local do `.process`. O servidor fica em
segundo plano e o comando devolve o terminal imediatamente, então um agente pode
abri-lo e continuar trabalhando. Quando o arquivo muda, o desenho muda sozinho.
Se uma gravação ficar temporariamente inválida ou o arquivo sumir, o último
desenho válido permanece e uma faixa explica o erro.

O desenho vem sempre do `.process`, nunca do `.processimage.svg` do Studio, que
pode estar velho. A interface enquadra o processo ao abrir, aceita zoom pela
roda, pan arrastando o fundo e tem o botão **Ajustar**.

**Atualizar** relê o arquivo e redesenha o diagrama, preservando enquadramento e
seleção. Salve ou cancele campos pendentes antes de atualizar. **Encerrar** desliga
o servidor local, fecha as conexões de atualização e remove seu registro; depois
substitui o diagrama por uma mensagem em destaque: **Visualizador desconectado**.
A aba permanece aberta, informa que o servidor foi encerrado e que você pode
fechá-la manualmente. Alterações do painel ainda não salvas pedem confirmação
antes de encerrar.

Clique em qualquer pool, raia, atividade, evento, gateway, fluxo ou artefato
para destacá-lo e abrir o painel de propriedades. O painel traduz os campos
úteis e deixa atributos simples em **Detalhes técnicos**; blobs XML internos do
Studio nunca são enviados ao navegador. `Tab` percorre os elementos, `Enter` ou
espaço seleciona e `Esc` fecha. A seleção sobrevive a movimento, renomeação e
outras mudanças enquanto o ID existir.

Para automação sem navegador use `--no-open`; para depurar o servidor no processo atual,
`--foreground`.

Numa service task selecionada, **Ver script** abre ao lado do diagrama o
arquivo dela (`workflow/scripts/<processo>.<id>.js`, pelo `scriptFileName`),
com as linhas numeradas e o caminho para copiar. É só leitura, e funciona fora
do modo de edição também. Se o arquivo ainda não existe, o painel diz isso.

#### Modo de edição

O visualizador abre somente leitura. O botão **Editar** liga o modo de edição, e
**Sair da edição** volta. No modo de edição dá para:

- **renomear** pelo campo **Nome** do painel (abaixo);
- **mover** tarefas, eventos e gateways:
  - arrastando, com encaixe na grade de 10 px;
  - ou, com o elemento selecionado, pelas setas: 10 px, ou 50 px com `Shift`.

  O evento de erro preso a uma tarefa vai junto. Pool e raias não se movem, e um
  card não sai da pool. Quando o elemento muda de raia, ou o `diagram check`
  passa a acusar algo, o aviso diz;
- **traçar as ligações**: com um fluxo selecionado, as dobras viram quadrados
  arrastáveis (grade de 10 px). Clique duplo na linha cria uma dobra, e clique
  duplo num quadrado a remove. Também há os botões:
  - **Endireitar**: traça o fluxo em ângulos retos pela receita de layout.
    - Alvo à frente: degrau no meio do vão.
    - Retorno: pelo corredor 20 px acima.
    - Saída de evento de erro: fica a diagonal curta.
    - Um card no caminho: a linha contorna pelo corredor de cima dos elementos
      daquele trecho, ou por baixo se não houver espaço. Nenhuma linha cruza um
      card.
  - **Remover dobras**: deixa a linha reta de ponta a ponta.
  - **Endireitar ligações**: com uma tarefa, evento ou gateway selecionado,
    endireita todas as que entram e saem dele. É o passo natural depois de mover.
  - **Endireitar todas** (na barra do modo de edição): refaz todas as ligações
    do diagrama numa edição só. Um `Ctrl+Z` volta tudo, e o aviso diz quantas
    mudaram;
- **propriedades** no painel:
  - **Service task:** mostra o tipo de execução. Fora do padrão, oferece
    **Tornar automática** (`executionType="1"`). O painel não grava `0` nem `2`:
    nada no corpus diz o que o `2` significa.
  - **Tarefa humana:** a atribuição.
    - Mecanismos nativos: Pool Grupo, Grupo, Pool Papel, Usuário, Campo
      Formulário e Executor Atividade, cada um com o seu campo.
    - Mecanismo customizado, com sugestões da pasta `mechanisms/` do workspace.
    - Nenhum.
    - "Associado" aparece, mas não se edita.
  - **Gateway:** a condição de cada saída.
    - Por regra: campo do formulário, igual a ou diferente de, valor. Várias
      regras se somam com "e".
    - Ou por expressão.
    - Os operadores sem valor do Studio (0 e 9) aparecem, mas não se criam.
    - Gateway com atribuição por caminho fica somente leitura.

  Atribuição e condição moram em blobs XStream dentro de um atributo. Elas só se
  regravam no formato exato do Studio, e o painel as deixa somente leitura
  quando a ida e volta não reproduz o blob. Nos 105 `.process` dos workspaces:
  - regravar sem mudança devolve os 6.179 atributos idênticos;
  - os metadados que o Studio deixa ficam preservados (expressão antiga,
    `sequence`, ordem);
  - o estilo de codificação do arquivo é respeitado (`&#xA;` ou `&#10;`, `>` ou
    `&gt;`);
- **adicionar** pelo menu **+ Adicionar…**: escolha o tipo e clique no
  diagrama onde ele vai ficar (`Esc` cancela). O elemento já vem selecionado,
  com o campo Nome em foco.
  - Tipos: tarefa humana, gateway exclusivo, gateway paralelo (abre), junção
    paralela (fecha), início, fim, service task sozinha, e **service task com
    recuperação**. Ao escolher Temporizador, informe minutos inteiros positivos
    (30 inicial) antes de clicar no diagrama; o painel não edita a duração de um
    temporizador já criado.
  - A **service task com recuperação** cria o padrão inteiro de uma vez:
    - a tarefa automática;
    - o evento de erro no canto inferior direito;
    - o tratamento 33 px abaixo, no Pool Grupo `suporte_processos`;
    - as duas ligações.

    Renomear a service task leva junto os nomes que a criação gerou
    ("Erro: …", "Tratar erro: …"), mas não um nome mudado à mão.
  - A forma nova é clonada de uma do mesmo tipo do próprio arquivo, então sai no
    estilo dele. Ela vai para o fim da lista, sem mudar a posição de nada que
    já existe, e ganha um id com número inédito.
  - Nos 93 `.process` dos workspaces com pool, criar cada tipo e a recuperação
    não gerou erro de estrutura nem piorou a conversão do `push`.
  - A service task nova ganha o script dela em
    `workflow/scripts/<processo>.<id>.js`, com um esqueleto no padrão da skill
    `fluig-patterns`. Não é uma função vazia:
    - o cabeçalho de sempre;
    - um comentário dizendo que falta implementar e lembrando o padrão de
      recuperação e a idempotência;
    - um log de aviso e um registro no histórico da tarefa.

    Desfazer apaga o script, se ele continua como foi gerado; um script que você
    já editou fica, e o aviso diz. Refazer o recria. Um arquivo que já existe
    nunca é sobrescrito. Fora do layout `workflow/diagrams/`, nenhum script é
    criado;
- **ligar** dois elementos, de dois jeitos:
  - com uma tarefa, evento ou gateway selecionado, arraste a alça azul à direita
    dele até o destino;
  - ou **Ligar a…** no painel, e um clique no destino (`Esc` cancela).

  A ligação nova já nasce traçada pela receita e fica selecionada para você dar
  o nome. Se a origem é um gateway, o aviso lembra de definir a condição da
  saída. O fim não tem saída, o início não tem entrada, e uma ligação repetida
  é recusada;
- **remover** o elemento ou a ligação selecionada, pelo botão **Remover** do
  painel ou pela tecla `Delete`:
  - **O que sai junto:** as ligações do elemento; numa service task, também o
    evento de erro preso a ela. O tratamento fica, e você remove se quiser.
  - **Limpeza:** a condição de gateway para um destino que perdeu o fluxo também
    sai. Uma condição para um destino sem fluxo o `push` não publica.
  - **Renumeração:** o desenho referencia tudo por posição, então toda
    referência a um item depois do removido é renumerada, e a que apontava para
    ele sai das listas.
  - **Recusas, com o motivo:**
    - pool e raias;
    - um elemento que outra tarefa usa na atribuição (Executor Atividade);
    - um lado só de um par de eventos de link;
    - um gateway cujas condições o painel não regrava.
  - **O script de uma service task removida fica no disco:** é código seu, e o
    aviso diz qual é.
  - **Validação:** removi, um de cada vez, cada um dos 4.815 elementos e fluxos
    dos 105 `.process` dos workspaces. Foram 150 recusas com motivo, nenhum erro
    de estrutura e nenhuma piora na conversão do `push`;
- **tamanho de raias e da pool**: com uma raia selecionada, o painel mostra a
  altura dela e a largura da pool, e há uma alça na borda de baixo da raia para
  arrastar.
  - **Altura da raia:** o que está abaixo dela (raias, elementos e dobras)
    desce ou sobe junto, e a pool acompanha.
  - **Largura da pool:** as raias acompanham.
  - **Encolher** é recusado se cortaria um elemento que hoje cabe inteiro, ou
    deixaria um de fora da pool.
  - **Validação:** nos 105 `.process`, aumentar e voltar cada uma das 296 raias
    e a largura das 93 pools devolve o arquivo idêntico, sem erro de estrutura
    nem piora na conversão do `push`;
- **Organizar** (barra do modo de edição): reorganiza o diagrama inteiro pela
  receita de layout da skill, sem spec escrita à mão. É uma edição só, e um
  `Ctrl+Z` volta tudo.
  - **Ordem cronológica** da esquerda para a direita, a partir do início. Os
    retornos não contam.
  - **Raias:** cada elemento fica na raia em que estava, porque a raia é o
    papel. Na mesma raia e na mesma coluna, o segundo desce para uma linha de
    ramo, e um ramo continua na própria linha.
  - **Pares da recuperação:** bolinha no canto e tratamento 33 px abaixo.
  - **Tamanhos:** cada raia do tamanho do conteúdo, e a pool acompanha.
  - **Ligações:** traçadas pela rota da receita. Os fluxos curtos são traçados
    primeiro. Trilhos de origens e destinos diferentes não correm um em cima
    do outro; dividir o trilho só vale para as saídas do mesmo elemento, e
    juntar, para as chegadas no mesmo elemento.
  - **Estabilidade:** organizar duas vezes dá o mesmo resultado.
  - **Validação:** nos 105 `.process`, nenhuma falha, nenhum erro de estrutura,
    nenhuma piora na conversão do `push` e nenhum erro de padrão novo. As
    sobreposições de cards caem de 15 para 0, e as linhas que cruzam cards, de
    78 para 37;
- **desfazer e refazer** até 30 edições, pelos botões ou com `Ctrl+Z` e
  `Ctrl+Shift+Z`. Salvar sem mudança não grava nem ocupa o histórico.

Não há botão de salvar para o diagrama: cada edição é gravada no `.process` na
hora. O selo na barra do modo de edição diz o que aconteceu:
- **Salvando…** enquanto grava;
- **Salvo às 10:42:15**, em verde, quando gravou;
- **Não salvo**, em vermelho, quando a edição foi recusada (passe o mouse para
  ver o motivo);
- **Alterações não salvas**, em amarelo, quando um campo do painel (nome,
  atribuição, condições) foi alterado e ainda falta o botão Salvar dele. Fechar
  a aba nesse estado pede confirmação.

Toda edição passa pelo mesmo caminho:
1. **Hash da tela.** A edição só vale sobre o texto que a tela desenhou. Se o
   arquivo mudou nesse meio-tempo, ela é recusada e a tela se atualiza.
2. **Troca de texto.** Só o atributo editado muda (`name`, o `x`/`y` da forma,
   as `<bendpoints>` do fluxo, ou o atributo da propriedade), sem reserializar o XML.
3. **Conferência.** O resultado precisa ser relido, e o `diagram check` não pode
   acusar erro de estrutura que o arquivo não tinha.
4. **Escrita atômica.**

As linhas ligadas a um elemento movido mantêm as dobras que tinham, como no
Studio. Use **Endireitar ligações** para refazê-las.

#### Renomear pelo painel

O campo **Nome** do painel, no modo de edição, grava no `.process`. `Ctrl`+`Enter` ou **Salvar** confirma, **Cancelar** volta
atrás, e nada é escrito enquanto você digita.

A gravação troca apenas o atributo `name` daquele objeto: espaços, ordem,
entidades e geometria ficam byte a byte iguais, e o arquivo é substituído
atomicamente. Se o arquivo estiver num link simbólico, a escrita atravessa o
link em vez de trocá-lo por um arquivo comum.

**Conflito não é sobrescrito.** Se o agente mexeu no arquivo nesse meio-tempo, o
visualizador não grava:

- nome alterado pelo agente: o painel mostra o valor com que você começou, o que
  está no arquivo agora e o que você digitou, e oferece só **Usar o valor do
  arquivo**;
- elemento removido: nada é recriado;
- arquivo trocado durante o salvamento: o salvamento é repetido por você.

Depois de salvar aparece **Desfazer**, que restaura a versão anterior (e
**Refazer** depois dele). Os dois só funcionam enquanto o arquivo continuar
exatamente como a edição o deixou — se
o agente escreveu qualquer coisa depois, o desfazer recusa, para não apagar o
trabalho dele. A versão anterior fica no diretório de estado do `fluigctl`
(`~/.local/state/fluigctl/edicoes/`), não no workspace: nunca aparece um `.bak`
no projeto.

A escrita é um `POST` que exige o token da própria instância e uma origem local,
e só alcança o arquivo que foi aberto. Uma página de outro site aberta no seu
navegador não consegue editar o diagrama: ela não tem o token e a origem dela é
recusada.

Cada instância escuta apenas em `127.0.0.1`, numa porta aleatória, e exige um
token aleatório na URL. Um segundo `open` do mesmo arquivo reutiliza a instância.
Para encerrá-la:

```sh
fluigctl diagram close workflow/diagrams/reembolso.process
```

### 3. No dia a dia: ver o que mudou, simular, publicar

Rode na raiz do repositório Fluig:

```sh
fluigctl changed --server exemplo-hml
```

Para cada artefato alterado, ele imprime o comando com `--dry-run`. Rode a
simulação, leia os `aviso:` e o alvo, e repita sem `--dry-run`:

```sh
fluigctl push dataset datasets/reembolso/dsFoo.js --server exemplo-hml --dry-run
fluigctl push dataset datasets/reembolso/dsFoo.js --server exemplo-hml

fluigctl push form forms/formReembolso/ --server exemplo-hml --keep-version --dry-run
fluigctl push form forms/formReembolso/ --server exemplo-hml --keep-version

fluigctl push process reembolso --server exemplo-hml --dry-run
fluigctl push widget wcm/widget/wdgAniversariantes --server exemplo-hml --dry-run

fluigctl push event events/afterProcessCreate.js --server exemplo-hml --dry-run
fluigctl push mechanism mechanisms/MEC_ALCADAS.js --server exemplo-hml --dry-run

# trazer um diagrama simples publicado de volta para um arquivo do Studio
fluigctl pull diagram reembolso --server exemplo-hml --dry-run
fluigctl pull diagram reembolso --server exemplo-hml
```

O `pull diagram` nunca gera um arquivo parcial: condições, gatilhos,
subprocessos, segurança e regras de anexos, campos descritores, configuração
mobile, propriedades estendidas e componentes gráficos são reconstruídos. Se a
definição trouxer um tipo ou uma referência incoerente que não possa ser
representada no `.process`, ele recusa antes de gravar.

**O `lint` avisa antes de publicar.** `push dataset`, `event`, `mechanism`, `process`, `diagram` e `form` conferem só os
arquivos que vão ser enviados (o código de servidor em ES5, o formulário em `disabled` e interruptor de teste, e o próprio
diagrama no `push diagram`; e, no `push process`, `diagram` e `form`, o campo de formulário que um script usa e o formulário não tem) e mostram o
que acharam no erro padrão, antes de falar com o servidor. **Não bloqueia**: o código antigo tem milhares de erros de
ES5, e bloquear tornaria o `push` inutilizável. Fica quieto quando não há nada. `--no-lint` desliga.

Formulário exige escolher a versão: `--keep-version` sobrescreve a ativa (só
mudou JS, CSS, texto), `--new-version` cria a próxima (ganhou campo — o servidor
recusa campo novo com `--keep-version`). Na dúvida sobre o alvo, passe
`--document-id`.

Criar artefato novo é sempre explícito:

```sh
fluigctl push dataset datasets/dsNovo.js --server exemplo-hml --create --description "Novo"
fluigctl push form forms/formNovo --server exemplo-hml \
  --create --parent-id 5 --dataset-name dsformNovo
```

Um formulário novo nasce com persistência **`list`** (com tabela no banco), e `--persistence-type` é opcional. O motivo: com `form` o
formulário fica sem tabela (`COD_LISTA 0`, nenhuma `ML001xxx`), o dataset dele não expõe `documentid`, `tableid` e `id`, e a consulta por
`documentid` e `tablename` é ignorada e devolve as linhas de todas as solicitações (foi assim que o reembolso da Exemplo, em produção, mandou
um e-mail com os itens de todas as solicitações). A persistência só se escolhe na criação. Por isso `--persistence-type form` é **recusado**,
até no `--dry-run`, a menos que você confirme com `--sem-tabela`. O `--dry-run` mostra a persistência que será usada. Depois de criar de
verdade, o fluigctl lê o `metaListId` do documento novo (a mesma listagem do push, sem permissão nova) e **falha** se vier `0`; se o
servidor não informar, avisa que não conferiu. Para achar formulários já criados sem tabela em um servidor: `fluigctl form check --server <nome>` (só leitura).

### 3. Produção

O mesmo comando, num terminal seu: o `fluigctl` pede a senha antes de enviar.
Um agente não sobe em produção — ele te entrega o comando.

## Importando servidores da extensão

```sh
fluigctl server import ~/fluig/workspaces                                  # mostra o que faria
fluigctl server import ~/fluig/workspaces --write                          # grava os servidores
fluigctl server import ~/fluig/workspaces --write --with-passwords         # e copia as senhas
```

Traz os servidores dos `.vscode/servers.json` da extensão Fluiggers.
Deduplica pelo que identifica um servidor — host, porta, ssl e usuário —
porque o mesmo Fluig costuma aparecer em vários projetos com nomes diferentes.

Com `--with-passwords`, decifra a senha de cada servidor (ver "Segredos") e a
copia para `~/.config/fluigctl/env`, sem imprimi-la. Sem `--write`, só lista o
que copiaria. Em qualquer caso, confere o git de cada repositório onde achou um
`servers.json`: com `--write`, acrescenta `.vscode/servers.json` ao `.gitignore`
que não o tiver; se o arquivo já estiver **versionado**, avisa — ignorar não o
tira do histórico.

A marca de produção vem do nome do servidor, o que é palpite: o import lista
tudo que **não** marcou e pede revisão. Corrija com `server set-prod <nome>`.

## Segredos

`~/.config/fluigctl/servers.json` nunca contém senha. Guarda host, porta,
usuário, `companyId`, `userCode` e o **nome** da variável que a contém,
derivado do nome do servidor (`exemplo-prod` → `FLUIG_EXEMPLO_PROD_PASSWORD`).
O arquivo pode ser lido, versionado e inspecionado sem expor credencial.

A senha vem, nesta ordem:

1. a variável de ambiente;
2. o **comando de senha** do servidor, se houver um (`passwordCmd`);
3. `~/.config/fluigctl/env`, no formato de shell, se a variável não estiver
   definida;
4. o `.vscode/servers.json` da extensão Fluiggers, procurado da pasta atual
   para cima, no servidor de mesmo host, porta, ssl e usuário.

O comando de senha deixa o segredo no cofre do sistema e fora de qualquer
arquivo de texto. O cadastro guarda o comando, não a senha:

```sh
security add-generic-password -s fluig-exemplo -a integracao -w        # macOS: guarda no Keychain (pede a senha)
fluigctl server add exemplo-hml --host homolog.exemplo.com.br --port 8021 --user integracao \
  --password-cmd 'security find-generic-password -s fluig-exemplo -w'
fluigctl server password-cmd exemplo-prod 'op read op://fluig/exemplo-prod/senha'   # num servidor já cadastrado
fluigctl server password-cmd exemplo-prod --clear
```

O `password-cmd` faz login com a senha do comando antes de gravar. O comando
roda pelo shell com a entrada fechada e 15 s de limite: um cofre que pediria
senha interativa falha em vez de travar. A saída nunca aparece numa mensagem de
erro, e só a última quebra de linha é cortada. Em produção, escrever continua
exigindo a senha digitada no terminal: o comando serve para **ler**.

A extensão grava a senha em AES-256-CBC com chave derivada (scrypt) do
`telemetry.machineId` do VS Code — o do `storage.json` do perfil (VS Code,
Insiders, Cursor ou VSCodium). O `fluigctl` decifra com a chave desta máquina;
senha cifrada noutra máquina não abre, e o servidor é pulado. Ao usar essa
fonte, ele diz de qual arquivo leu, acrescenta `.vscode/servers.json` ao
`.gitignore` do repositório e sugere copiar a senha para o arquivo próprio com
`server import --with-passwords`. `FLUIGCTL_NO_VSCODE=1` desliga a fonte 4.

```sh
# ~/.config/fluigctl/env   (chmod 600)
export FLUIG_EXEMPLO_HML_PASSWORD='...'
export FLUIG_EXEMPLO_PROD_PASSWORD='...'
```

O arquivo existe porque exportar a variável a cada sessão não funciona para
processos não interativos — um shell zsh não interativo lê `.zshenv`, não
`.zshrc`. Quem lê o arquivo é sempre o CLI. O `fluigctl` avisa se ele estiver
acessível a outros usuários.

## Produção

Um servidor cadastrado com `--prod` exige que a senha seja digitada no terminal
antes de cada push. A senha digitada é comparada com a da variável de ambiente
(`crypto.timingSafeEqual`) e serve só como autorização — quem vai no SOAP é
sempre a do ambiente.

O prompt abre `/dev/tty` diretamente e recusa qualquer coisa que não seja um
terminal de verdade. **Sem TTY, o push em produção falha com código 5.** Isso
significa que um processo não interativo — um script de CI, um agente — não
consegue subir em produção. É uma garantia estrutural, não uma convenção.

## Publicando um formulário

O `documentId` é resolvido nesta ordem, e cada fonte é conferida contra o
catálogo do servidor antes de valer:

1. `--document-id N`
2. o prefixo numérico da pasta (`721291 - Aprovadores`) — aceito só se a
   descrição no servidor também bater; se apontar para outro formulário, o
   push para, porque isso costuma ser pasta copiada de outro projeto
3. o `.metadata` do Fluig Studio na pasta — a lista das exportações já feitas,
   cada uma com o documentId. Vale a exportação cujo documentId existe neste
   servidor **e** é o mesmo formulário (mesmo dataset ou mesma descrição): os
   ids não valem de um ambiente para outro. Sobrando mais de uma, desempata o
   servidor da última exportação; sem desempate, para e lista
4. o nome da pasta contra `documentDescription`

O passo 3 existe porque o nome da pasta engana: no HML da Exemplo,
`forms/formReembolso` é o 902 ("formSolicitacaoReembolso"), e o 676, que se
chama "formReembolso", é outro formulário — o push por nome publicou nele.

Num update, o **nome** e o **campo descritor** do formulário ficam os que estão
no servidor. O web service grava o que receber, e mandar o nome da pasta e o
descritor vazio renomeava o formulário e apagava o descritor (o 392 do HML usa
`nomeFantasia`). Mude-os só de propósito, com `--description` e
`--description-field`. O dry-run mostra o nome e o descritor que vão.

Com duas correspondências, o push para e lista os candidatos. Sem nenhuma,
pede `--create` (a pasta-mãe, o nome do dataset e a persistência `list` valem por
padrão quando não há dúvida; `--parent-id` e `--dataset-name` mandam sobre eles) —
a pasta e a persistência não se corrigem depois, porque `persistenceType` não
existe na operação de atualização e um erro na criação não tem conserto por essa via.

### Versão

Atualizar um formulário **exige** escolher, e a recusa acontece antes de
qualquer chamada de rede:

| flag | efeito |
|---|---|
| `--keep-version` | sobrescreve a versão ativa no lugar |
| `--new-version` | cria a próxima versão; a anterior continua legível |

Não há default. Sobrescrever a versão ativa é irreversível, e isso não pode
ser o que acontece quando ninguém disse nada — o `fluigctl` roda tanto na sua
mão quanto na de um agente, e o silêncio de um script não é consentimento.

`--create` não aceita essas flags: `versionOption` não existe na operação de
criação.

Medido no servidor: as versões andam de mil em mil (1000 → 2000 → 3000) e o
conteúdo antigo continua acessível por `getCardIndexContent`, então
`--new-version` dá rollback de verdade.

Vão como anexo todos os arquivos da pasta, com o caminho relativo preservado,
**exceto** `events/` (que vira `customEvents`, em texto puro), o `.metadata` do
Eclipse e dotfiles. Anexo com nome fora do ASCII gera aviso: há servidor que
recusa o formulário inteiro por isso (o Fluig local recusou um `.md` com acento
no nome), e então o erro diz qual arquivo renomear. O arquivo principal é o `.html` único da raiz, ou o que
tiver o nome da pasta, ou o que você indicar em `--principal`.

Rodado contra as 657 pastas de formulário reais dos 12 workspaces: 646 lidas
sem erro, 11 recusadas com motivo — 8 sem `.html` nenhum e 3 com dois `.html`
sem desempate. Nenhuma publicaria o `.metadata` junto.

## Publicando um dataset

Num update, antes de escrever, o `fluigctl` lê do servidor o código e a
descrição atuais (`loadDataset`):

- a descrição é preservada, a menos que venha `--description`;
- o dry-run diz se o servidor já tem exatamente este código;
- o código que estava lá é copiado para
  `~/.local/state/fluigctl/backups/<host>/datasets/<nome>.<data>.js`
  (`$XDG_STATE_HOME` se definido) — é o rollback;
- depois do envio, lê de novo e confere que o servidor devolve o código local.
  Se não devolver, sai com código 7 e aponta a cópia.
- se houver rascunho não publicado (o editor da tela Datasets), avisa no erro padrão
  sem bloquear: quem publicar o rascunho depois desfaz o push. `dataset draft-check`
  responde o mesmo sem publicar.

## Publicando uma consulta SQL (sentença) no RM

As consultas SQL do RM (`GCONSSQL`, as `00.00064.STG` da vida) são gravadas direto no RM, pelo
`wsDataServer` e o DataServer `GlbConsSqlData` — o mesmo caminho do cadastro de consultas do RM. O
`fluigctl` não passa pelo Fluig nesse caso, então o RM é cadastrado à parte do servidor Fluig.

```
fluigctl rm add exemplo-hml --url https://rm.exemplo.com.br:8051/wsDataServer --user integracao
fluigctl rm password exemplo-hml        # pede a senha no terminal, sem eco; o fluigctl não a lê de lugar nenhum
fluigctl rm test exemplo-hml            # só leitura
```

`~/.config/fluigctl/rm.json` guarda URL, usuário e o **nome** da variável da senha
(`exemplo-hml` → `RM_EXEMPLO_HML_PASSWORD`), nunca a senha. A senha vem da variável de ambiente ou de
`~/.config/fluigctl/env`, como a dos servidores Fluig. `fluigctl rm set-prod <nome>` (ou `--prod` no
`add`) liga o gate de produção: o push passa a exigir a senha digitada no terminal.

Cada sentença é um arquivo `.sql` com um cabeçalho de comentários e, abaixo, o SQL:

```sql
-- codigo: 00.00064.STG
-- titulo: Minutas - centro de custo do projeto
-- coligada: 0
-- aplicacao: T
-- param: PAR_CODCOLIGADA System.Int16
-- param: PAR_IDPRJ System.Int32
-- campo: CODCCUSTO System.String

SELECT CODCCUSTO
FROM MPRJ (NOLOCK)
WHERE CODCOLIGADA = :PAR_CODCOLIGADA
  AND IDPRJ = :PAR_IDPRJ
```

`coligada` e `aplicacao` têm padrão `0` e `T`. Os parâmetros do cabeçalho têm que bater com os `:NOME` do
SQL (usado e não declarado, ou declarado e não usado, é erro), e vão para o RM na ordem em que aparecem
no SQL. Só consulta: o SQL tem que começar com `SELECT` ou `WITH`, ter um único comando e não usar
`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `CREATE`, `TRUNCATE`, `MERGE`, `EXEC`, `GRANT` nem `REVOKE`.
`-- disponivel`, `-- disponivelfiltro`, `-- disponivelrelatorio`, `-- disponivelvisao`, `-- disponivelmenu`,
`-- semsegcolunas` e `-- semsegestendida` (0 ou 1) só aparecem no arquivo quando diferem do padrão
(Filtros, Relatórios e Visões ligados; Portal e Menu desligados).

```
fluigctl push sentence <arquivo.sql|pasta> --rm exemplo-hml [--create] [--dry-run]
fluigctl sentence ls --rm exemplo-hml [--prefix 00.0006] [--application T] [--coligada 0]
fluigctl sentence pull 00.00064.STG --rm exemplo-hml [--dir sentencas] [--overwrite] [--stdout]
fluigctl sentence run 00.00064.STG --rm exemplo-hml [--coligada 0] [--application T] [--param NOME=VALOR]... [--limit N] [--json | --csv [--sep ;] | --xlsx arquivo.xlsx]
```

O push:

- lê e valida **todos** os arquivos antes de falar com o RM; um arquivo inválido impede o envio dos demais;
- consulta o que já existe: sentença nova exige `--create` (um código digitado errado não vira uma
  consulta nova), e uma que já está igual no RM não é reenviada;
- num update, guarda o que estava no RM em
  `~/.local/state/fluigctl/backups/<host>/sentencas/<codigo>.<data>.xml` e preserva os campos que o
  `fluigctl` não edita (`IDGRUPO`, `NIVEL`, `IDDBCONNECTION`, `VERSAO`, `CONTROLE`);
- depois de cada gravação lê de novo e confere título, SQL, parâmetros e campos; se o RM devolver
  diferente, sai com código 7, aponta a cópia e não segue para as demais.
- arquivo sem nenhum `-- campo:`: os campos seguem o SELECT. A lista não vai no XML, e o RM a deduz na criação
  e no update, inclusive quando uma coluna entra ou sai. Por isso esses campos não contam como diferença.
  Com `-- campo:` no arquivo, a lista declarada é enviada como está.

`sentence run` executa uma sentença que **já está** no RM (só leitura) pela API REST do RM
(`/api/framework/v1/consultaSQLServer/RealizaConsulta`) e escreve o resultado na saída padrão: tabela de
texto, ou `--json`, ou `--csv` (`--sep ;` para o Excel em português; o resumo e os avisos vão para a saída de
erro, então `> arquivo.csv` guarda só os dados). `--xlsx arquivo.xlsx` grava uma planilha Excel no arquivo
(sobrescreve, como um redirecionamento; vale também para `sql run`). Regras:

- só roda SQL que começa com `SELECT` ou `WITH`, com um único comando (a mesma regra do push), mesmo que a
  sentença tenha sido gravada por outra pessoa;
- cada parâmetro declarado precisa de um `--param NOME=VALOR` (sem diferenciar maiúsculas); parâmetro que
  falta, que não existe ou que repete é erro antes de falar com o RM. O valor não pode ter `;` nem quebra de
  linha (o formato nativo do RM separa os parâmetros por `;`);
- em RM de produção pede a senha digitada, como o push; sem terminal, não executa;
- resposta de até 8 MiB e 60 s. `--limit N` guarda só as primeiras N linhas;
- no CSV, texto que começa com `=`, `+`, `-`, `@`, tab ou retorno ganha um `'` na frente, para que o Excel não
  o execute como fórmula (um valor do banco pode ser `=HYPERLINK(...)`). Números e nulos não mudam;
- no `.xlsx` o texto vai sempre como texto, nunca como fórmula, então não precisa do `'`. Números e booleanos
  vão como valor da célula, nulo fica vazio, o cabeçalho fica em negrito e fixo no topo. Passou do limite do
  Excel (1.048.576 linhas, 16.384 colunas, 32.767 caracteres por célula), corta e avisa. O arquivo é gerado
  pelo próprio fluigctl, sem biblioteca, e o zip não é comprimido (resultado grande dá arquivo grande).

### Pela interface local (`fluigctl ui`)

A tela separa o que é do Fluig do que é do RM:

- **Arquivos** (Desenvolver): explorador, edição local explícita de código, diagramas e comparação/publicação de datasets (Fluig), incluindo criação de um dataset ausente com descrição opcional.
  Uma barra de abas no topo separa por processo: **Todos** é o explorador de pastas de sempre; cada aba de processo troca a área principal
  por um **painel do processo** (e esconde o explorador de pastas, que volta em Todos), com o arquivo aberto logo abaixo dele. O painel
  não mexe em nada no disco e mostra o que é do processo: o **diagrama** (`workflow/diagrams/<nome>.process`), o **formulário** que o diagrama aponta, os **scripts**
  (`workflow/scripts/<nome>.*.js`) e os **datasets e mecanismos** que o código do processo e do formulário chamam ("Usados por este
  processo", com a contagem de chamadas; log e comentário não contam). Cada arquivo mostra o estado no git (alterado, novo, removido) e a
  aba mostra quantos mudaram. O formulário vem do vínculo do diagrama (`cardIndex`): um **nome** vale direto (pasta `forms/<nome>`); um
  **número** é o do servidor, e a tela o traduz pela lista de formulários da conexão escolhida no Contexto (só leitura, livre em produção);
  sem conexão, a aba diz qual é o número e pede a conexão. Em cada aba: **Conferir código** roda a conferência só nos scripts e no
  formulário daquele processo; **Publicar mudanças** abre a tela de publicação só com o que é do processo (diagrama, scripts e formulário
  já marcados; os datasets e mecanismos que ele só usa aparecem sem marca, porque podem ser de outros processos), com **Mostrar tudo**
  para voltar. Scripts sem diagrama viram uma aba própria. Limites: o "usado" olha o código direto do processo e do formulário (não
  segue um dataset que chama outro), e um nome montado por concatenação ou guardado em variável não é visto; a pasta do formulário tem
  de ter o mesmo nome do formulário no servidor.
- **Integrações** (a tela *Consultas RM*): escolha um RM cadastrado, consulte o catálogo de sentenças (prefixo, coligada, aplicação),
  abra uma sentença do RM ou um arquivo de `sentencas/` do projeto, compare os dois e publique.
- **Conexões**: dois cadastros independentes, **Servidores Fluig** e **Servidores RM**, cada um com listar,
  criar, editar, testar e salvar. O de RM é o mesmo `rm.json` do `fluigctl rm`.

Arquivos de texto abrem em abas independentes; **Editar** abre o editor local e **Salvar** (ou Ctrl+S) grava com conferência de revisão, cópia privada anterior e limite de 512 KiB. Trocar de aba preserva o rascunho. Um diagrama aberto aparece como mais uma aba (◇); sair dele por outra aba ou pelo × confere antes se há campos não salvos no painel do diagrama. Não há autosave, execução, publicação ou terminal. `.process` continua no editor de diagramas.

A gaveta **Operações** também carrega, sob demanda, um histórico local somente leitura dos últimos resultados terminais; ele não reabre recibos nem repete escritas.
Entram nele as ações do suporte (mover, repetir etapa e cancelar uma solicitação) e cada item de **Publicar mudanças** enviado de verdade. **Conferido** só aparece
quando o próprio comando releu o servidor (cancelar, mover, dataset); sem releitura o registro diz **Aceito pelo servidor**, e erro de comunicação é **Resultado incerto**.

Arquivos `events/<id>.js`, `mechanisms/<id>.js`, `workflow/diagrams/<nome>.process`, arquivos dentro de `forms/<nome>/` e arquivos dentro de `wcm/widget|layout/<nome>/` oferecem **Publicar no Fluig…**: preparação somente leitura, confirmação e recibo. Evento pode criar/atualizar; mecanismo só atualiza existente; formulário atualiza um existente ou cria um ausente com pasta-mãe/dataset/persistência revisáveis; processo existente recebe nova versão importada e liberada ou um processo ausente é criado com opção de liberar ou manter em edição; widget/layout envia o WAR e a instalação fica assíncrona. Por este caminho (o botão no arquivo), **produção continua exclusiva do terminal**; em produção, a tela publica só pelo **Publicar mudanças**, que pede a senha digitada (as propostas do agente se aprovam no diálogo do `fluig_approve`).

Antes da confirmação, formulário e processo passam por **Revisar publicação**:

- **Formulário:** o diff do HTML principal contra a versão publicada. Os eventos e os outros anexos aparecem listados, mas não são comparados.
- **Processo:** atividades novas, removidas e renomeadas, mudanças nas ligações e um diff por script, contra a versão exportada do servidor.

**Cancelar** descarta a preparação, e nada é enviado.

O HTML de um formulário (`forms/<nome>/<arquivo>.html`) também oferece **Visualizar**. É o mesmo preview do `fluigctl form open`, dentro da tela, com **Inspecionar** e **Editar propriedades** (veja acima). Ele exige o cache do Style Guide (`fluigctl form bootstrap`). Os datasets consultam a Conexão Fluig selecionada, só leitura; sem conexão, a chamada devolve erro explícito. Trocar de arquivo, de conexão ou de projeto fecha o preview.

Publicar uma sentença pela tela é em duas etapas, como a exportação de datasets: **Preparar** lê o RM e valida o arquivo
local (mostra se vai criar ou atualizar, e o diff) e só **Enviar ao RM** grava, depois de uma confirmação com
projeto, arquivo, sentença, RM, destino e usuário. O envio revalida o arquivo local e o que está no RM, guarda a cópia
privada da versão anterior, grava, lê de volta e confere. Um resultado incerto bloqueia novos envios na sessão. Em RM
marcado como produção a tela só lê: ela mostra o comando do terminal (`fluigctl push sentence ... --rm <nome>`).
A senha é digitada no cadastro, vai direto para o arquivo de senhas do fluigctl e nunca volta ao navegador.

Ao abrir uma sentença que existe no RM, o bloco **Executar** mostra um campo por parâmetro. **Executar no RM**
roda a consulta (só leitura), mostra as primeiras 200 linhas numa tabela e guarda até 5.000 para exportar;
**Baixar CSV** (separador `;`, com a marca UTF-8 e a mesma proteção contra fórmula), **Baixar Excel (.xlsx)** e
**Baixar JSON** geram o
arquivo no próprio navegador. Em RM de produção o bloco mostra só o comando `fluigctl sentence run ...`.

## Registros do RM pelo DataServer (`fluigctl rm dataserver`)

Qualquer DataServer do RM (`FopFuncData`, `FinLanDataBR`, `MovMovimentoTBCData`...) pelo mesmo `wsDataServer`
do cadastro do `rm add`, sem passar pelo Fluig:

```
fluigctl rm dataserver schema FopFuncData --rm exemplo-hml [--raw] [--json]
fluigctl rm dataserver read FopFuncData --rm exemplo-hml --key "1;00123" > registro.xml
fluigctl rm dataserver read FopFuncData --rm exemplo-hml --filter "PFUNC.CODCOLIGADA=1 AND PFUNC.CHAPA='00123'" [--json]
fluigctl rm dataserver save FopFuncData --rm exemplo-hml --xml registro.xml --dry-run
fluigctl rm dataserver save FopFuncData --rm exemplo-hml --xml - < registro.xml
```

- `schema` (GetSchema) lista as tabelas e os campos com tipo, tamanho, obrigatório e a descrição do RM; `--raw` mostra o XSD.
- `read --key` (ReadRecord) recebe a chave primária na ordem do DataServer, separada por `;`; chave que não existe sai
  com código 6. `read --filter` (ReadView) recebe o `WHERE`: sem `;` e sem comando de escrita, e filtro vazio é
  recusado (leria o DataServer inteiro). Coluna ambígua: qualifique com a tabela (`PFUNC.CHAPA`). A saída é o XML,
  pronto para editar e gravar; `--json` dá os registros por tabela.
- `save` (SaveRecord) grava pela camada de negócio (fórmula, consistência, numeração e rateio, o que um `UPDATE` no
  banco atropela). Antes, lê o schema e recusa tabela ou campo que o DataServer não tem: o RM monta um DataSet com o
  XML e descarta sem avisar o que não está no schema, então um nome digitado errado "gravaria" sem gravar aquele
  valor. Obrigatório ausente é só aviso (num registro que já existe o RM pode completá-lo). `--no-check` pula a
  conferência. `--dry-run` confere e mostra contexto e registros sem gravar. Em RM de produção pede a senha
  digitada, como o `push sentence`; sem terminal, não grava.
- o SaveRecord não falha por SOAP Fault: devolve a chave gravada (`1;00123`) ou, no mesmo campo, a mensagem e a pilha
  do .NET. O `fluigctl` mostra a chave ou a mensagem sem a pilha (código 7); resposta que não é nem uma nem outra
  também sai com 7, pedindo para conferir com `read` antes de reenviar (reenviar pode duplicar).
- contexto padrão `CODCOLIGADA=1;CODSISTEMA=G;CODUSUARIO=<usuário do cadastro>`; `--coligada` e `--sistema` trocam
  as partes e `--context "CODCOLIGADA=1;CODSISTEMA=P;CODUSUARIO=x"` troca tudo. O sistema errado costuma dar
  schema vazio ou erro de permissão.
- números: o RM lê e grava conforme a cultura do servidor; confira o separador decimal de um valor lido antes de
  gravá-lo de volta.

Do MCP do Fluig para cá: `fluig_rm_dataserver_schema` e `fluig_rm_save_record` viram `rm dataserver schema` e
`save` (direto no RM, sem gravar dataset no Fluig para executar); `fluig_rm_query` (sentença pelo dataset
`ds_generic_rm_sql`) é o `sentence run` direto no RM; quando só há o Fluig, `dataset run <dataset> --param NOME=valor`
roda o dataset do servidor que chama a sentença (o `ds_generic_rm_sql` não existe em todo Fluig: o homolog do Sebrae AM
não o tem); `fluig_rm_db_query` (SELECT no `/jdbc/Corpore` por um dataset temporário) é o `sql run --rm`,
que grava uma sentença de trabalho no RM e por isso não roda em produção, onde o caminho é gravar a sentença e
usar `sentence run`.

## Dicionário do banco, offline (`fluigctl db`)

Consulta, sem falar com servidor nenhum, o dicionário das tabelas do banco do **Fluig** (333 tabelas, 2.809
colunas, 568 relações, com descrição de cada uma) e do **RM** (`GDIC` e `GLINKSREL`, mais de 8 mil tabelas):

```
fluigctl db fluig search <texto> [--limit N] [--domain D] [--json]
fluigctl db fluig table <TABELA> [--json]
fluigctl db fluig domains
fluigctl db rm search <texto> [--limit N] [--json]
fluigctl db rm table <TABELA> [--json]
```

`search` procura tabelas e colunas pelo nome (exato, depois começa com, depois contém) e pela descrição, sem
diferenciar maiúsculas nem acento. `table` mostra as colunas com o significado, a chave primária e as
relações (no RM, as ligações mestre → filha com os campos). Os dados ficam em `data/dicionario/`; a origem,
a licença declarada e as somas de verificação estão em `data/dicionario/ORIGEM.md`. O dicionário do Fluig é
derivado de código decompilado: trate como referência, não como especificação. O do RM é descomprimido na
primeira consulta para `~/.local/state/fluigctl/dicionario/` (cerca de 20 MB) e precisa do `node:sqlite`
(Node 22.13 ou mais novo).

## Consulta SQL livre (`fluigctl sql` e a aba "Consulta SQL")

```
fluigctl sql run (--rm <nome> | --server <nome>) (--query "SELECT ..." | --file consulta.sql) [--limit N] [--json|--csv [--sep ;]|--xlsx arquivo.xlsx]
fluigctl sql install --server <nome> [--dry-run]
```

O RM só executa por REST uma sentença que já está gravada. Para rodar um SELECT que você acabou de escrever, o
fluigctl **grava o SQL numa sentença de trabalho** do próprio fluigctl (`ZZ.FLCTL.<6 letras>`, título
"fluigctl: consulta de trabalho (pode ser removida)", uma por pessoa, máquina e RM) e a executa em seguida. É
uma escrita no RM, então:

- só roda em RM **não marcado como produção** (em produção, grave a consulta como sentença e use `sentence run`). Um
  RM cadastrado com outro nome mas o mesmo host e porta de um de produção também conta como produção, em qualquer
  comando do CLI (um IP no lugar do nome não se resolve sem DNS);
- só `SELECT`/`WITH` de um comando, sem `INTO`, `FOR UPDATE` etc. (a mesma regra do `sentence run`), e sem
  parâmetros `:NOME`;
- nunca sobrescreve uma sentença que não seja a de trabalho; confere o que o RM guardou antes de executar;
- uma consulta por vez por sentença de trabalho (duas ao mesmo tempo esperariam a vez).

**No banco do Fluig** (`--server`): o Fluig não expõe SQL, então o `sql install` publica o dataset customizado
`dsFluigctlSql` (código em `data/fluig/dsFluigctlSql.js`), que executa um SELECT na conexão do próprio Fluig
(`java:/jdbc/AppDS`) e é consultado pelo REST de datasets. Antes de cada consulta o fluigctl confere a versão do
dataset instalado e, se faltar ou estiver velho, diz para rodar `sql install` (a tela oferece instalar, com
confirmação). O que isso significa:

- **o dataset não tem chave nem restrição de usuário**: quem pode consultar datasets daquele Fluig consegue rodar
  SELECT em todo o banco, inclusive dados de outros usuários. Instalar assim é uma decisão sua, servidor a servidor;
  o aviso está no topo do script instalado. O fluigctl não remove o dataset depois de instalado;
- o dataset valida no servidor (não confia no fluigctl): um único `SELECT`/`WITH`, com a mesma regra do RM, e
  conexão somente leitura quando o driver aceita, sem commit (sempre `rollback`), 60 s de limite e até 5.000 linhas
  (20.000 no máximo). Cada célula de texto é lida por fluxo e cortada em 100 mil caracteres, e o resultado inteiro não
  passa de 8 milhões (um `REPLICATE` de 2 GB não esgota a memória do Fluig). Erros voltam como a linha
  `STATUS=ERROR` / `MESSAGE`;
- **a barreira contra escrita é uma lista de palavras, não uma garantia.** O SQL Server lê coisas que um validador
  simples não separa: um número colado numa palavra (`1=1DELETE` vale) e um comentário `--` que termina em `\r`
  sozinho, e há instruções menos óbvias (`UPDATETEXT`, `COMMIT`, `SET`, `OPEN`). A lista cobre essas e as outras que
  conhecemos, mas o que ela esquecer passa. O Fluig acessa o banco com o usuário do próprio datasource, em geral com
  escrita. **A defesa de verdade é restringir esse usuário a leitura** (por exemplo, a função `db_datareader`);
  isso é do administrador do banco, não do fluigctl. Uma palavra da lista usada como nome de coluna precisa ir entre
  colchetes (`[open]`). Funções que leem arquivo, `{...}` (escape do JDBC) e dicas de trava como `SERIALIZABLE`
  também são recusadas;
- consultar e instalar o `dsFluigctlSql` não pedem senha, nem em produção: a consulta só lê e o dataset é do próprio
  fluigctl (a regra geral de produção está em "Produção": escrever pede a senha digitada, e estes datasets são a exceção).

A aba **Consulta SQL** da tela (`fluigctl ui`) tem um editor com autocomplete do dicionário de tabelas e colunas
(veja `fluigctl db`): tabelas depois de `FROM`/`JOIN`, colunas depois de `alias.` e colunas e palavras do SQL pelo
começo; Ctrl+Espaço abre a lista e Ctrl+Enter executa. Escolha a base (RM ou Fluig) e o servidor. O
resultado mostra as primeiras 200 linhas e exporta CSV (`;`, UTF-8, com a proteção contra fórmula), Excel (.xlsx) e JSON.

**Consultas salvas e histórico.** Abaixo do editor há dois painéis, recolhidos por padrão:

- **Consultas salvas** são arquivos `.sql` no próprio projeto, em `consultas/<pasta opcional>/<nome>.sql`. Por isso entram no
  git, a equipe as compartilha e elas aparecem na aba Arquivos. O arquivo tem uma linha `-- base: rm` ou `-- base: fluig`
  e o SQL; a tela tira essa linha antes de pôr o texto no editor (senão o RM a leria como cabeçalho de sentença). *Salvar como
  nova* recusa um nome que já existe e nunca sobrescreve; *Salvar por cima* só grava se o arquivo não mudou desde que você o
  abriu. Abrir uma consulta troca a base do editor e pergunta antes de descartar um texto que você digitou e não executou nem
  salvou. Um `.sql` escrito à mão em `consultas/` também abre (sem base, vale a que estiver escolhida). A tela não apaga nem
  renomeia consulta: faça isso pelo gerenciador de arquivos. Cuidado com o que você salva: valores de dados reais no SQL
  vão para o git.
- **Histórico** guarda as últimas 200 execuções (base, servidor, hora, linhas, tempo e o SQL; as que falharam ficam
  marcadas com o motivo). Abrir uma entrada põe o SQL no editor e **não executa nada**. Fica em
  `~/.local/state/fluigctl/sql-history/`, com permissão 600, **fora do projeto**, porque o SQL executado pode ter dados
  sensíveis. Quem grava é o servidor local, depois de executar; o que foi bloqueado (produção) ou pediu instalar o dataset
  não entra. SQL de mais de 20 mil caracteres é guardado cortado e não pode ser reaberto. *Limpar histórico* apaga o
  arquivo. O histórico é só da tela: o `fluigctl sql run` do terminal não grava nele.

## APIs do Fluig, como um cliente de requisições (`fluigctl api` e a aba "APIs do Fluig")

Para chamar à mão um endpoint do Fluig (o que se faria no Postman), sem copiar cookie nem senha: o fluigctl abre a
sessão da conexão cadastrada e manda o cookie; a pessoa só escolhe o servidor e o que enviar.

```sh
fluigctl api list [--grupo <nome>] [--json]        # o mapa de endpoints: id, método, caminho e se lê ou escreve
fluigctl api show <id>                             # caminho, parâmetros e um exemplo de corpo
fluigctl api call GET /process-management/api/v2/requests --query processInstanceId=14693 --server exemplo-hml
fluigctl api call dataset-consultar --server exemplo-hml --body-file consulta.json
fluigctl api call solicitacao-abrir --param processId=compras --server exemplo-hml --body-file abrir.json --dry-run
```

- O mapa tem três origens, em ordem de confiança (quando duas descrevem o mesmo método e caminho, vale a primeira):
  1. as entradas **à mão**: o que o próprio fluigctl chama (sessão, consulta e código de dataset, solicitações, documento ativo,
     eventos globais, mecanismos, widgets), testadas;
  2. a **documentação oficial atual** (`https://api.fluig.com/latest`, os `swagger.json` de cada grupo): mais de 270 operações
     de 11 grupos (Process Management, Content Management, Page Management, ECM Form Management, Form Management, Dataset,
     Integration, Administrator, Social, Environment e Use Policy);
  3. a **documentação antiga** (`https://api.fluig.com/old/`), a API REST pública sob `/api/public`: mais de 560 operações de 65
     recursos (grupos "API pública antiga · NomeDoRecurso"). As páginas listam o caminho sem o prefixo `/api/public`; o prefixo é
     nosso, deduzido dos exemplos da própria documentação e da consulta de dataset, que o fluigctl já usa nesse caminho.
  As entradas das duas documentações estão marcadas "da documentação": **nenhuma foi exercitada contra um servidor**, então
  confira a resposta na sua versão (a antiga pode ter endpoints que a sua versão do Fluig já removeu; os exemplos de corpo dela
  trazem erros, como vírgula faltando, e servem de ponto de partida). Nelas o efeito vem só do método: `GET` lê, o resto escreve
  (o que a documentação chama de consulta mas manda por `POST` também conta como escrita: o lado seguro). Grupos que a documentação
  ainda não publica (Scheduling, Segurança, Report e outros) ficam de fora. Os serviços SOAP entram só pelo contrato (`?wsdl`).
- Os mapas das documentações são gerados: `scripts/gerar-catalogo-oficial.ts` lê os `swagger.json` baixados e escreve
  `src/fluig/api-catalogo-oficial.ts`; `scripts/gerar-catalogo-antigo.ts` lê os `resource_*.html` e escreve
  `src/fluig/api-catalogo-antigo.ts`. Os dois arquivos gerados não se editam à mão: rode o gerador de novo quando a
  documentação mudar.
- Qualquer outro caminho serve: `api call <MÉTODO> <caminho>`. O caminho é o do servidor, começa em `/`, e a chamada só
  vai para o endereço da conexão (endereço completo, `//`, `..` e cabeçalho `Cookie` são recusados).
- **Leitura é livre**, em produção também: `GET`/`HEAD`/`OPTIONS` e as consultas que o mapa marca como leitura (a consulta
  de dataset é um `POST` e lê; ela executa o script do dataset, então um dataset que escreve, escreve). Tudo o mais é
  escrita: `--dry-run` mostra a chamada sem enviar e, em produção, o envio pede a **senha digitada** no terminal (fora de produção, escrever é livre). Um
  agente lê e simula; em produção ele não escreve, e como o `api call` não
  tem proposta, essa escrita fica com a pessoa.
- A resposta mostra status, tempo e tamanho; o corpo JSON sai formatado, acima de 2 MB é cortado e conteúdo binário não é
  impresso. Status 400 ou mais sai com código 7. `--json` imprime só um JSON; `--out` grava o corpo num arquivo.
- No diário (Atividade) fica o método e o caminho, nunca o corpo, os cabeçalhos nem os parâmetros.

A aba **APIs do Fluig** (menu Servidor) é o mesmo cliente na tela: o mapa de endpoints à esquerda (com filtro), a
requisição à direita (método, caminho, parâmetros, cabeçalhos, corpo) e a resposta abaixo, com abas de corpo,
cabeçalhos e a requisição enviada. Usa a Conexão Fluig do Contexto. Escrever fora de produção é livre; em
produção a tela não escreve e mostra o comando do terminal. "Copiar como comando fluigctl" leva a chamada para o
terminal. O histórico de chamadas fica só no navegador, sem corpo nem cabeçalhos.

A aba **APIs do RM** (também no menu Servidor) é o mesmo cliente para a API REST do RM, com a Conexão RM do Contexto. A
base é a do `wsDataServer` sem o `/wsDataServer` final (a mesma da execução de consulta SQL) e a credencial é a do
cadastro RM, enviada como Basic pelo servidor local. Ler é livre, em produção também; escrever fora de produção é
livre. Em produção a tela **não escreve** e mostra o comando do terminal.

No terminal é o mesmo `fluigctl api`, com `--rm <nome>` no lugar de `--server`:

```sh
fluigctl api list --rm                      # o mapa do RM (ids rm-...)
fluigctl api show rm-dataserver-ler --rm
fluigctl api call rm-consulta-executar --rm rm-hml --param codigo=COD --param coligada=1 --param aplicacao=T
fluigctl api call GET '/rmsrestdataserver/rest/GlbConsSqlData/0$_$0$_$NUCSQL0002' --rm rm-hml
fluigctl api call POST /rmsrestdataserver/rest/FinLanBO --rm rm-prod --body-file corpo.json   # produção: pede a senha digitada
```

Escrever em produção do RM pede a senha digitada, e um agente não escreve (propõe a chamada com `--dry-run` e a pessoa
chama). O mapa tem três tipos de entrada: a execução de consulta SQL, que o fluigctl usa; a listagem e a leitura de um
registro do DataServer REST, **conferidas por leitura num RM de homologação** (a resposta é `{ messages, length, data }`,
a chave é o `id` da listagem, com os campos unidos por `$_$`, e a listagem não pagina: devolve a tabela inteira, cortada
em 2 MB); e criar, atualizar e excluir, que seguem a convenção pública e **não foram exercitadas** (escrever num RM real
para testar não é algo que o fluigctl faz sozinho). O que o RM publica muda com a versão, e o caminho pode ser digitado
à mão. O histórico do RM é separado do histórico do Fluig.

## Conferir o código antes de publicar (`fluigctl lint`)

```sh
fluigctl lint                    # a pasta atual
fluigctl lint datasets/ forms/formReembolso/events/displayFields.js
fluigctl lint --changed          # só o que o git alterou (com --since <ref>, desde esse commit)
fluigctl lint --strict --json    # aviso também faz sair com 1; saída em JSON
fluigctl lint --regras           # as regras, o que cada uma confere e a severidade
```

Confere o código contra as regras da skill `fluig-patterns`, **sem servidor e sem rede**, e imprime
`arquivo:linha:coluna  severidade  regra  mensagem`. Sai com **1** se achar erro (aviso só com `--strict`).
O código do servidor (datasets, `workflow/scripts`, mecanismos, eventos globais e `forms/*/events`) roda em
Rhino, e sintaxe moderna só falha quando o Fluig executa; o JS de navegador do formulário não leva a regra de ES5.

| Regra | | O que acha |
|---|---|---|
| `es5-sintaxe` | erro | `=>`, template string, destructuring, spread, valor padrão, `for...of`, `class`, `async`, `?.`, `??`, `**` e propriedade abreviada no código do servidor. **`let` é permitido** |
| `sintaxe` | erro | arquivo que não é JavaScript (um XML com extensão `.js`, por exemplo) |
| `campo-desabilitado` | erro | `<input|select|textarea disabled>`, `setEnabled(false)` e `.prop/.attr("disabled", …)` em formulário |
| `ged-por-docapi` | erro | `docAPI.createDocument` e `docAPI.createFolder` no servidor: publicam com a permissão de quem executa a atividade; use `ECMDocumentService`/`ECMFolderService` por SOAP como o usuário de serviço |
| `interruptor-de-teste` | erro | `USAR_STUB`, `MODO_TESTE` ou `MODO_DEBUG` igual a `true` |
| `evento-lanca` | aviso | `throw` fora de `try/catch` em `beforeStateEntry`, `beforeTaskSave`, `afterProcessCreate` e `createDataset` (a service task lança de propósito e não entra) |
| `default-fixo` | aviso | `getConstraintValue(c, "X", "valor")`: padrão literal, possível valor de teste esquecido |
| `service-task-vazia` | aviso | `function servicetaskN` sem comando e sem comentário |
| `retorno-ignorado` | aviso | chamada a `dsSetCardValue` (direta, ou por uma função do arquivo que devolve o resultado dela) cujo retorno é descartado: o dataset **nunca lança erro**, devolve uma linha `result=error`, e a gravação falha em silêncio (foi o que deixou três solicitações da Exemplo sem o `idmovDestino`) |
| `credencial-no-codigo` | aviso | `password`, `senha`, `token`, `secret` ou `apiKey` recebendo um texto fixo (a mensagem diz o nome, nunca o valor) |
| `const-em-laco` | erro | `const` dentro de `for`, `for-in`, `for-of`, `while` ou `do-while`: **o Rhino guarda o valor da primeira iteração e as seguintes não o trocam**. Use `let` ou `var` |
| `convencao-const` | aviso | `const` fora de laço no código do servidor: prefira `let` ou `var`, porque dentro de um laço ele dá problema |
| `declaracao-repetida` | aviso | `let`/`const` declarado duas vezes no mesmo escopo: é erro em JS moderno e o Rhino pode aceitar; as outras regras não rodam nesse arquivo |
| `diagrama-estrutura` | erro | nos `.process`, o que o `diagram check` acha de estrutura: referência que não resolve, fluxo sem desenho ou sem ponta, fonte ou ponto que falta (o Studio abre em branco ou quebra) |
| `diagrama-padrao` | aviso | nos `.process`, o que o `diagram check` acha de padrão: service task sem evento de erro, tarefa de tratamento e retorno. É sempre aviso porque o `lint` não recebe o `--except` com que você libera uma service task: use `diagram check --except` para isso |
| `campo-inexistente` | aviso | `getCardValue`/`setCardValue` de um script de workflow com um nome que o formulário do processo **não tem** (ou que só existe dentro de um `<!-- comentário -->`): o `getCardValue` devolve vazio e o `setCardValue` grava num campo que ninguém lê, sem erro nenhum. Só confere quando a ligação processo → formulário é certa: o `cardIndex` do `.process` (o `documentId` do formulário) tem que bater com o `.metadata` que o Studio grava na pasta do formulário, ou com o nome da pasta. Sem essa ligação (muito formulário antigo não tem `.metadata`), não confere nada, para não gerar falso alarme. Não vê nome montado por concatenação nem `form.getValue` dos eventos do formulário |
| `convencao-forEach` | aviso | `forEach` no servidor: é ES5 válido, mas a skill da equipe manda usar `for` |

O que **não** confere: comparação de `String(x)` com texto Java, comentários só em ASCII, e o que depende de
saber o que o servidor tem (dataset que não existe, grupo `suporte_processos`). O `for each (x in y)`,
extensão do Rhino que o template do Studio usa, é aceito. Pastas ocultas (`.git`, `.worktrees`,
`workflow/.resources`) e `node_modules` ficam de fora; widgets (`wcm/`) também, porque trazem bibliotecas e
bundles de terceiros.

Em código antigo ainda há muito `const`, que aparece como aviso (milhares em projetos de clientes), e poucos em laço (35 nos
11 projetos da máquina), que aparecem como erro; no todo, os erros ficam em dezenas.
Para o dia a dia use `lint --changed`, que olha só o que você mexeu.

## Comparar dois servidores (`fluigctl compare`)

```sh
fluigctl compare --from exemplo-hml --to exemplo-prod             # datasets, eventos e mecanismos
fluigctl compare --from exemplo-hml --to exemplo-prod --only processos
fluigctl compare --from exemplo-hml --to exemplo-prod --show datasets:dsSTGReembolsoObterNaturezas
fluigctl compare --from exemplo-hml --to exemplo-prod --json
```

Responde "o que falta subir para produção?". Lê dos dois servidores (só lê, produção inclusive, como o `pull`)
e agrupa cada tipo em: **iguais**, **diferentes** (o código muda), **só a descrição**, **só na origem** (falta no
destino: candidato a subir), **só no destino** e **ilegíveis** (o servidor listou, mas não deu para ler: nada se
afirma sobre ele, e o motivo das primeiras falhas vai para o erro padrão). Fim de linha, espaço no fim e o
latin1 do Studio não contam como diferença. `--show [tipo:]nome` mostra a diferença de um item no estilo do git
(`-` na origem, `+` no destino); o código mostrado pode ter dados sensíveis.

- **Compara:** datasets custom (código e descrição), eventos globais, mecanismos de atribuição e, com
  `--only processos`, os scripts de cada processo. **Não compara** diagramas, formulários nem widgets.
- **Velocidade:** datasets e mecanismos vêm em poucos segundos (180 datasets, cerca de 5 s). Os processos
  são lidos um por vez, porque duas exportações ao mesmo tempo falham ou se misturam; 16 processos levam
  cerca de 10 s por servidor.

## O local contra o servidor (`fluigctl diff`)

```sh
fluigctl diff --server exemplo-hml                           # datasets/, events/, mechanisms/, forms/ e workflow/scripts/
fluigctl diff datasets/reembolso/dsFoo.js --server exemplo-hml --patch
fluigctl diff forms/formReembolso --server exemplo-hml
fluigctl diff events --server exemplo-hml --json
```

Responde "o que o push mudaria?" (ou "alguém mexeu no servidor por fora?"). O `compare` olha dois servidores e o
`changed` olha o git; o `diff` olha o disco contra o que está publicado agora. Só lê, produção inclusive. Cada arquivo
sai como **igual**, **diferente**, **só local** (o servidor não tem: o push precisaria de `--create`, ou, num script de
processo, do `push diagram`), **só no servidor** ou **erro** (não deu para ler: o motivo vai junto, a varredura segue e
o comando termina com código 7). Fim de linha, espaço no fim e o latin1 do Studio não contam como diferença.

- **Caminhos:** arquivo, pasta de formulário ou pasta (varrida inteira). A raiz, ou a pasta inteira de um tipo
  (`datasets/`, `events/`, `mechanisms/`, `forms/`), também lista o que só existe no servidor. Processo é a exceção: o
  que só existe no servidor aparece só por evento, dentro de um processo que tem script local.
- **Formulário:** a pasta inteira, resolvida como no `push form`/`pull form` (`.metadata`, prefixo, nome); os anexos
  comparados pelo nome, os eventos em `events/`. Binário é comparado byte a byte, sem texto.
- **Script de processo:** compara com o export do processo publicado, evento a evento, um processo por vez.
- **Dataset:** o servidor não diferencia maiúsculas no id (o `loadDataset` de `dsTESTE` devolve o `dsteste`), mas o
  `push` sim: o arquivo cujo nome só difere na capitalização é comparado com o do servidor e sai com esse aviso.
- `--patch` mostra a diferença de cada arquivo no estilo do git (`-` no servidor, `+` no local); o código mostrado pode
  ter dados sensíveis.
- **Velocidade:** datasets e formulários são lidos quatro por vez, processos um por vez, e o progresso vai para o erro
  padrão. No homolog do Sebrae AM o projeto inteiro (326 datasets, 41 processos, 191 formulários com 1256 arquivos)
  levou 87 s; só a pasta `datasets/`, 9 s. Formulário com nome repetido no servidor sai como `erro` (o mesmo que o
  `push form` recusaria): compare com `fluigctl pull form <pasta> --document-id N --dry-run`.

## Publicar ao salvar (`fluigctl watch`)

```sh
fluigctl watch --server exemplo-hml                       # datasets/, events/, mechanisms/, forms/ e workflow/scripts/
fluigctl watch --server exemplo-hml forms/formReembolso datasets --debounce 1s
fluigctl watch --server exemplo-hml --json                # uma linha JSON por publicação
```

O ciclo editar → publicar → testar vira editar → testar. A cada salvamento ele espera o editor terminar (500 ms sem
salvar, `--debounce` muda), descobre o artefato do arquivo e publica com o mesmo `push` do tipo, com o `lint` antes
(`--no-lint` desliga). Imprime uma linha por publicação: `publicado`, `igual` (o servidor já tinha) ou `falhou`, com o
motivo. Ctrl+C para; se houver uma publicação em andamento, ele espera ela terminar.

- **Nunca em produção.** Servidor marcado com `--prod` é recusado antes de qualquer coisa (código 5), mesmo num
  terminal: publicar sozinho a cada salvamento é o contrário da senha digitada a cada push. Em produção, `push` um por um.
- **Só atualiza.** Dataset, evento, mecanismo, formulário ou processo que não existe no servidor falha com o comando
  que o cria; o `watch` não cria nada.
- **Um por vez, na ordem.** Duas publicações ao mesmo tempo no mesmo servidor se atropelam (o `saveEventList` grava a
  lista inteira de eventos; dois exports de processo se misturam). O que for salvo durante uma publicação entra na fila.
- **A falha é só daquele arquivo.** A linha diz o motivo e o código que o push daria; o resto continua sendo observado.
  Não tenta de novo sozinho: o próximo salvamento do arquivo (mesmo sem mudança) tenta.
- **Salvar sem mudar não publica.** Vale o conteúdo do arquivo, não a data: o que estava no disco quando ele começou
  conta como publicado.
- **Formulário** vai sempre com a versão mantida (`--keep-version`). Campo novo é coluna nova, que o Fluig só aceita
  numa versão nova: a publicação falha e a linha traz o `push form --new-version` para rodar uma vez.
- **Script de processo** vai pelo `push process`: cada publicação cria e libera uma versão nova do processo (o
  fluigctl não tem a troca de script sem versão nova que o fluigcli faz com o componente auxiliar). Com processo, salve
  menos vezes ou aumente o `--debounce`. Evento novo (que o processo publicado não tem) vai pelo `push diagram`.
- **O que fica de fora:** diagrama, widget e layout (publicação pesada demais para cada salvamento: use o `push`).
- Com `--json` o stdout é só NDJSON (`quando`, `tipo`, `nome`, `arquivos`, `status`, `mensagem`, `codigo` na falha,
  `lint` com a contagem); o resto vai para o erro padrão. Cada publicação também entra no diário (`fluigctl activity`).

## Log do servidor (`fluigctl logs`)

```sh
fluigctl logs install --server exemplo-hml                  # uma vez por servidor
fluigctl logs --server exemplo-hml --lines 100
fluigctl logs --server exemplo-hml --level ERROR --since 30m
fluigctl logs --server exemplo-hml --grep dsSTGReembolso --follow   # Ctrl+C encerra
```

O Fluig não expõe o log por API, então o fluigctl instala um dataset (`dsFluigctlLog`, em `data/fluig/`) que lê o
fim do `server.log` da pasta de logs do servidor (`jboss.server.log.dir`) e o consulta pelo REST de datasets.
Serve para ver o que o seu `log.info` e `log.error` escreveram depois de testar um dataset, um evento ou uma service
task. Uma **entrada** é a linha com data e hora mais as linhas de continuação, então a pilha de uma exceção vem junto.

| Opção | O que faz |
|---|---|
| `--lines N` | as últimas N entradas (padrão 200, máximo 5000) |
| `--grep texto` | só as entradas que contêm o texto, também na pilha, sem diferenciar maiúsculas (texto simples, não regex) |
| `--level WARN` | o nível e acima: `TRACE`, `DEBUG`, `INFO`, `WARN`, `ERROR`, `FATAL` |
| `--since 10m` | só os últimos 90s, 10m, 2h, 1d |
| `--follow` | acompanha o que o servidor escreve (a cada 2 s); avisa de rotação do arquivo e de salto |
| `--json` | uma entrada por linha, como texto JSON |

Cada leitura olha no máximo os últimos 4 MB do arquivo (num servidor movimentado isso pode ser pouco mais de uma hora: o `fluigctl logs` avisa quando o arquivo é maior, com a data da entrada mais antiga lida; o que veio antes só está no arquivo no servidor ou nos logs rotacionados). O dataset só abre o `server.log` (o nome é fixo, nenhum
caminho vem de fora), em modo leitura.

**Resumo das integrações.** `fluigctl logs summary --server <nome> [--since 24h] [--top 15] [--json]` resume o log em duas listas:

- as **chamadas lentas** que o próprio Fluig registra (o JSChronos anota as que passam de 1 s, no formato `DatasetFactory.getDataset.<dataset>
  executou por 2 segundos`; também aparecem scripts de evento, `createDataset` e render de página), agrupadas por operação com
  quantas vezes, a soma, a maior e a média. É o jeito de achar o dataset ou a sentença do RM que está pesando;
- os **erros e avisos que citam um dataset**: o padrão `### dsX - erro: ...` dos datasets do projeto, ou um nome `ds...` numa linha
  que fala de dataset, agrupados pela mensagem sem números (`timeout em 30 s` e `em 45 s` são o mesmo erro).

Limites, medidos no homologação da Exemplo: o Fluig **só anota o que passa de 1 s**, então chamada rápida não aparece; falha de
integração que o dataset trata sem `log.error` (devolve a linha `STATUS=ERROR` e segue) **não deixa rastro no log**, e o resumo só vê
o que foi escrito; e o dataset lê no máximo 4 MB do fim do arquivo, então um período grande pode ficar incompleto. São três leituras
(lentas, `###` e `ERROR`). Em produção também lê, sem pedir senha. Na tela é a ferramenta **Integrações
lentas** (menu Servidor).

**Segurança.** O dataset não tem chave nem restrição de usuário, por escolha de quem instala: qualquer usuário que
possa consultar datasets do servidor consegue ler o `server.log`, que pode ter dados de usuários e de processos.
O aviso está no topo do script. Ler o log de produção não pede senha (é leitura); instalar o dataset também não pede: é um dataset do próprio fluigctl e só lê.
O fluigctl não remove o dataset do servidor.

## Esqueletos de código (`dataset new`, `script new`, `mechanism new`)

```sh
fluigctl dataset new dsSTGReembolsoObterNaturezas --folder reembolso \
  --required PAR_CODCOLIGADA --constraint PAR_CODPRJ --column CODNATUREZA --column DESCRICAO
fluigctl script new reembolso servicetask39 --dataset dsSTGCriaMovimentoRM --marker idmov
fluigctl script new reembolso beforeStateEntry --activity ANALISE=13 --activity NF=149
fluigctl mechanism new MEC_STG_GESTOR --field matriculaGestor          # ou --group <grupo do pool>
```

Cada comando cria o arquivo no lugar que o `push` lê e no padrão da skill `fluig-patterns`, como o `form new` faz
com o formulário. **Nenhum sobrescreve** um arquivo que já existe. O que o esqueleto deixa para você escrever está
marcado com `(preencher)`, e todo esqueleto sai em ES5 e ASCII e passa no `fluigctl lint`.

| Comando | Cria | O que já vem pronto |
|---|---|---|
| `dataset new <nome>` | `datasets/[<pasta>/]<nome>.js` | `createDataset` que nunca lança (a linha `STATUS=ERROR` e `MESSAGE` que o formulário reconhece), `--required` devolve vazio quando falta, `USAR_STUB` desligado, `getConstraintValue` sem valor padrão |
| `script new <processId> servicetaskN` | `workflow/scripts/<prefixo>.servicetaskN.js` | chama o dataset de integração (`--dataset`), é idempotente (o campo `--marker` só é gravado depois do efeito e a task sai cedo se ele já existe), lança a mensagem do dataset para a tarefa de erro do suporte, registra com `setTaskComments` |
| `script new <processId> beforeStateEntry` / `beforeTaskSave` / `afterProcessCreate` | o mesmo, com o nome do evento | `try/catch` com `log.error`, porque um `throw` ali bloqueia o usuário; `--activity NOME=id` gera as constantes `ATIV_NOME` |
| `mechanism new <MEC_...>` | `mechanisms/<nome>.js` | `resolve()` que atribui ao campo do formulário (`--field`) ou ao grupo do pool (`--group`), cai no usuário de integração (`--fallback`, padrão `integracao.fluig`) quando ninguém é achado, cada `getValue` no próprio `try` |

O prefixo do script é o nome do `.process` que tem aquele id (como o `push process` espera), ou o próprio id se
não houver diagrama. O esqueleto da service task **não** inclui o padrão de recuperação no diagrama (evento de erro,
tarefa de tratamento, retorno): isso é do `diagram add`, e o `diagram check` confere.

## Onde é usado (`fluigctl usages`)

```sh
fluigctl usages dsSTGReembolsoObterNaturezas          # quem chama o dataset
fluigctl usages 00.00048.STG --indireto --so-codigo   # a sentença: que datasets a usam e quem chama esses datasets
fluigctl usages MEC_STG_ALCADAS                       # um mecanismo (aparece nos diagramas)
fluigctl usages dsX ~/projetos/outro-projeto --json
```

Responde "o que quebra se eu mudar isto?". Procura o nome no código do projeto (a pasta atual, ou a que você
indicar) e agrupa por papel: dataset, formulário, evento de formulário, script de workflow, evento global,
mecanismo, diagrama, sentença, widget e e-mail. Só lê o repositório local, sem servidor.

No JS, o arquivo é lido como árvore, então o tipo de cada referência é exato:

| Tipo | O que é |
|---|---|
| `chamada` | o nome é o primeiro argumento de `getDataset("...")`: um uso de verdade |
| `texto` | outro texto com o nome, como `var SENTENCA = "00.00048.STG"` ou um `datasetId` num HTML |
| `mensagem` | dentro de `log.*(...)` ou `throw`: cita o nome, não usa (comum em código copiado e colado) |
| `comentario` | o nome num comentário |

`--so-codigo` esconde `mensagem` e `comentario`. `--indireto` segue quem usa os datasets que usam o nome, até três
níveis, e cada dataset aparece uma vez (o que quebra, sem repetir). O nome é inteiro: `dsA` não acha `dsAB`.
Ficam de fora pastas ocultas (`.worktrees`, `.atlas`, `workflow/.resources`, que é cópia gerada), `node_modules`,
binários e arquivos de mais de 2 MB.

**O que ele não vê.** Um nome montado por concatenação ou guardado em variável (`getDataset(nome, ...)`) não dá para
saber qual é. O comando conta essas chamadas e as lista no fim, porque **um "nenhum uso" não prova que ninguém
usa**: em um dos projetos de cliente há mais de 500 delas. Também não vê o que só existe no servidor.

## Backup do que é código no servidor (`fluigctl pull all`)

```sh
fluigctl pull all --server exemplo-hml --into ~/backups/exemplo-hml-2026-11-11 --dry-run   # só conta
fluigctl pull all --server exemplo-hml --into ~/backups/exemplo-hml-2026-11-11
fluigctl pull all --server exemplo-prod --into ~/backups/exemplo-prod-2026-11-11 --only datasets,mecanismos
```

Baixa de uma vez o que o servidor tem de código customizado, para guardar antes de mexer num cliente ou para ter
uma cópia de referência. Só lê o servidor, produção inclusive, como o `pull`. Grava no layout do projeto e deixa
um `manifesto.json` ao lado:

```
<pasta>/datasets/<nome>.js                      os datasets custom
<pasta>/events/<eventId>.js                     os eventos globais
<pasta>/mechanisms/<id>.js                      os mecanismos de atribuição
<pasta>/workflow/scripts/<processId>.<evento>.js   os scripts de cada processo
<pasta>/manifesto.json                          o que veio, o hash de cada arquivo, a descrição de cada dataset,
                                                o nome e a descrição de cada mecanismo, e o que não deu para ler
```

- **Tipos.** `--only datasets,eventos,mecanismos,processos` (padrão: todos). **Não baixa** diagramas, formulários nem
  widgets: para esses use `pull diagram`, `pull form` e `pull widget`.
- **Descrição.** O servidor guarda a descrição do dataset e do mecanismo fora do código, e o `push` precisa dela
  para não apagá-la; por isso ela vai no manifesto.
- **O que não deu para ler** fica listado no manifesto e na saída, nunca some em silêncio.
- **Velocidade.** Os datasets vêm quatro por vez e os processos um por vez (duas exportações ao mesmo tempo
  falham ou se misturam). O homolog da Exemplo, com 184 datasets e 16 processos, leva cerca de 20 s.
- **`--dry-run`** só lista e conta, sem ler o código dos datasets e dos processos.

**Credenciais.** O código do servidor pode ter senha escrita (as regras do `lint` achavam isso em vários clientes).
Por isso a pasta tem que ser **nova ou vazia e fora de um repositório git** (`--allow-git` libera, sabendo disso),
as pastas saem com permissão 700 e os arquivos com 600, e no fim o comando lista os arquivos com possível
credencial: só o caminho, a linha e o nome da variável, nunca o valor. Não coloque a pasta no git nem a
compartilhe sem tirar isso.

## Estado dos servidores (`fluigctl status`)

```sh
fluigctl status                                   # todos os cadastrados que não são produção
fluigctl status --server exemplo-hml --server rm-exemplo-hml
fluigctl status --producao --timeout 20           # inclui produção; espera até 20 s por servidor
fluigctl status --sem-datasets --json
```

Uma linha por servidor Fluig e por RM: responde ou não, em quantos ms, se o cadastro (`companyId` e `userCode`) bate com
o servidor, e a versão dos datasets auxiliares do fluigctl (`dsFluigctlSql` e `dsFluigctlLog`): **atual**,
**desatualizado** (o fluigctl usa outra versão: rode `sql install` ou `logs install`) ou **não instalado**. No RM, se a
leitura das consultas funciona. Só lê. Servidor **de produção fica de fora por padrão**, porque cada consulta abre uma
sessão (que ocupa licença): ele só entra se você o nomear com `--server` ou usar `--producao`. Um servidor sem senha
cadastrada aparece como "sem senha" e nada é tentado nele.

## Promover de um servidor para outro (`fluigctl promote`)

```sh
fluigctl promote --from exemplo-hml --to exemplo-prod
fluigctl promote --from exemplo-hml --to exemplo-prod --only datasets,mecanismos,eventos,processos
```

Responde "o que eu preciso rodar para levar da homologação para produção?". Lê os dois servidores (só lê, produção
inclusive) e o repositório, e imprime, para cada dataset, mecanismo, evento (e, com `--only processos`, processo) que falta ou
que difere no destino, **o arquivo local que seria enviado e o comando exato de `push`**, com `--dry-run`. **Nada é enviado**:
produção é do humano, então você roda os comandos no terminal, um por vez, conferindo o que o `--dry-run` mostra e tirando
o `--dry-run` depois (produção pede a senha digitada).

- **O aviso mais importante.** Se o arquivo local **difere do que está na origem**, o plano avisa: você estaria promovendo
  outra coisa que não o que foi testado. (Ao testar no repositório da Exemplo, um dataset estava assim.)
- **Criar leva as flags certas:** dataset novo sai com `--create --description` (a descrição da origem), mecanismo novo com
  `--create --name --description`, e processo novo com `push diagram --create`. Processo existente sai como `push process`
  (só os scripts: se o desenho do diagrama também mudou, use `push diagram`).
- **Fora do plano, e dito:** item sem arquivo local (com a dica de `pull` para baixar), item com o mesmo nome em mais de um
  lugar do repositório (ambíguo, não se escolhe), item que não deu para ler, e o que existe só no destino (não se mexe).
- **Não compara** formulários, diagramas (o desenho), widgets nem layouts: confira esses à parte.

## Saída para agentes: `--json` e `fluigctl context`

Um agente (ou um script) lê a saída por programa, então ela tem de ser previsível:

- **`--json` em todo comando de leitura.** Com ele, o stdout é **só JSON**; avisos e erros vão para o stderr e o **código de saída** diz se deu
  certo ([Códigos de saída](#códigos-de-saída)). Isso vale para `server ls`, `rm ls`, `skill`, `changed`, `request prazos`,
  `sentence ls`, `group ls|show`, `process versions`, `server test` e `rm test`, além dos que já tinham (`process states|error-log|deadline|open-requests`, `request stuck|find|health|diagnose|show`,
  `logs`, `logs summary`, `status`, `usages`, `lint`, `compare`, `promote`, `dataset run`, `sql run`, `db`, `diagram check|show`, `activity`,
  `proposals`). Um teste confere que todo comando de leitura da ajuda aceita `--json`, e que as listas simples recusam uma opção que não
  conhecem em vez de ignorá-la em silêncio.
- **`fluigctl context [--json]`**: o que o agente precisa saber, **numa chamada, sem rede e sem ler senha**: a versão, quem está chamando, a
  pasta e o git (ramo e o que mudou por tipo de artefato), os servidores Fluig e RM com a marca de produção, as skills
  instaladas, as propostas esperando a pessoa, o que foi feito na última hora, a tabela de códigos de saída e os próximos passos sugeridos.
  É o primeiro comando de uma sessão; para saber se um servidor responde, `fluigctl status`.

## Diário de execução (`fluigctl activity` e a aba Atividade)

Para trabalhar **em par** com uma IA, a pessoa precisa ver o que ela está fazendo. Todo comando do `fluigctl` deixa uma linha num **diário por
usuário**, em `$XDG_STATE_HOME/fluigctl/atividade/diario.jsonl` (`~/.local/state/...`, arquivo `0600`, pasta `0700`, até uns 1000 registros
recentes). Cada linha diz **quem** fez (`agente`, `humano` no terminal ou `tela`), **o quê** (o comando), o **efeito** (`leitura`,
`servidor`, `arquivos` no projeto, `config`, `sessao`), se foi **simulação** (`--dry-run`), em que **servidor**, o **resultado** (ok ou erro, com
o código e a mensagem) e a duração.

- **Quem é quem:** sem terminal na entrada, ou dentro do Claude Code (`CLAUDECODE`), é `agente`; no seu terminal, `humano`.
  `FLUIGCTL_ATOR=agente|humano` força o valor (um script que roda por você, por exemplo).
- **O que nunca entra:** código, conteúdo, textos livres e credenciais. Do comando ficam as palavras, os operandos curtos (número, caminho,
  nome) e os valores de opções que são nomes (`--server`, `--process`, `--limit`). `--query`, `--campo`, `--comentario`, `--password`… viram
  `--query=…`. As ações feitas pela tela (mover, repetir, cancelar, publicar mudanças, exportar…) entram como `tela`.
- **No terminal:** `fluigctl activity` mostra do mais novo ao mais antigo; `--ator agente`, `--escritas` (só o que escreveu de verdade),
  `--erros`, `--limite N`, `--json`. A ajuda e o próprio `activity` não se registram.
- **Na tela:** a aba **Atividade** (menu ACOMPANHAR) mostra o mesmo ao vivo, a cada 3 s enquanto está aberta, com filtros, uma marca
  **PRODUÇÃO** e só o erro em vermelho. **Pausar** congela a lista para você ler. Com outra aba aberta, o menu avisa quantas coisas o
  agente fez desde a última vez que você olhou.
- É melhor esforço: se o diário não puder ser gravado, o comando segue e o resultado dele não muda.

## Propostas: o agente propõe, você decide no diálogo (`fluigctl propose`, `proposals` e `fluig_approve`)

Ver o que a IA faz não basta quando você quer decidir antes. Em **servidor de produção** um agente **não escreve**: ele deixa uma
**proposta** e você a aprova ou recusa **num diálogo do próprio Claude Code** (`fluig_approve`). Nos outros
servidores (hml) ele escreve como sempre. A regra é fixa: não há política para configurar.

```sh
fluigctl propose push dataset datasets/dsFoo.js --server exemplo-prod
fluigctl propose push form forms/formNovo --server exemplo-prod --create --parent-id 1297906   # criar em produção também é proposta
fluigctl propose request move 14693 --to 143 --server exemplo-prod --comment "refaturar"
fluigctl propose request cancel 14693 --comment "duplicada" --server exemplo-prod
fluigctl propose job add --dataset dsSincronizaRM --cron "0 0/10 * * * ? *" --description sincroniza --server exemplo-prod
fluigctl propose form records copy --from exemplo-hml --from-form 999503 --to exemplo-prod --to-form 2217848 --key codigo
fluigctl proposals                     # pendentes primeiro; show <id> detalha; wait <id> espera sua decisão
```

- **O que se propõe:** publicar (dataset, form, process, diagram, event, mechanism, widget, layout; só o que mudou no git), mover ou cancelar
  uma solicitação, criar grupo ou pôr alguém nele, liberar a versão de um processo, agendar a sincronização de um dataset ou apagar um job
  do agendador (`propose job add|delete`) e copiar registros de formulário (com as linhas pai-filho) de outro servidor. Nada vai ao servidor ao propor (a cópia só lê a origem, e guarda o que leu na proposta). Um agente que tenta `push`,
  `request move` e afins em produção recebe o exit 5 com o comando exato para propor. Simulação (`--dry-run`) e leitura continuam livres, em
  produção também.
- **Criar em produção também é proposta:** o `propose push` aceita as mesmas flags de criação e versão do `push` direto e as guarda na
  proposta. Formulário novo: `--create [--parent-id N] [--dataset-name ds] [--persistence-type list|form --sem-tabela] [--description nome]`;
  formulário existente: `[--document-id N] [--keep-version|--new-version]` (sem elas, a simulação decide: campo novo = versão nova); dataset:
  `--create --description D`; mecanismo: `--create --name N [--description D]`; diagrama: `--create` (processo novo). O diálogo e o
  `proposals show` mostram o que vai acontecer ("CRIAR formulário formX na pasta 1297906, dataset dsformX, persistência list"), e aprovar
  executa exatamente isso, simulando antes. Valem as regras do push direto: `form` sem tabela só com `--sem-tabela`, e depois de criar o
  fluigctl confere que o formulário ficou com tabela. Para uma funcionalidade inteira, uma proposta só com vários caminhos (cada flag vale para
  o caminho logo antes dela) executa na ordem dataset → formulário → diagrama. No MCP (`fluig_propose`): `criar`, `pastaPai`, `nomeDataset`,
  `persistencia`, `semTabela`, `documentId`, `versao` (`manter`/`nova`), `descricao`, `nome` e, com vários alvos, `opcoesPorAlvo`.
- **Quem decide é você, no diálogo (`fluig_approve`):** com o servidor MCP do fluigctl registrado (`fluigctl mcp config`), o agente chama
  `fluig_approve` com o id da proposta. O fluigctl simula e abre um diálogo no próprio cliente (elicitation) com o título, o servidor, o motivo
  e o resultado da simulação. É um cartão **Aprovar/Recusar** (Accept/Decline), sem campos: **Aprovar** executa agora (em produção, diz
  PRODUÇÃO), **Recusar** descarta a proposta e fechar sem escolher (Esc) a deixa pendente. Funciona no terminal do Claude Code e no
  [T3 Code](https://github.com/pingdotgg/t3code), que recusa sozinho, sem mostrar nada, diálogo com campo obrigatório
  ([pingdotgg/t3code#35996](https://github.com/pingdotgg/t3code/issues/35996)). O agente não vê nem responde o diálogo. Em produção, o seu
  aprovar no diálogo é a confirmação humana; a senha que vai ao servidor é a do cadastro (variável, arquivo `env` ou comando, como o Keychain).
- **É o único caminho de aprovação.** A tela (aba Pendentes) só mostra as propostas, com lint e diff, e o resultado depois da decisão; não há
  comando de terminal que aprove, nem senha para digitar. Sem o MCP do fluigctl conectado (ou num cliente MCP sem diálogos), a proposta fica
  pendente e o agente pede para você conectá-lo.
- **O que você aprova é o que você viu:** ao propor, o `fluigctl` guarda uma impressão digital dos arquivos. Se o agente os alterar depois, a
  aprovação é recusada e ele precisa propor de novo. Aprovar executa pelos mesmos caminhos de Publicar mudanças e das ações do suporte (simulação,
  histórico, diário), nunca por outro processo; a decisão e o resultado ficam na proposta e na aba Atividade.
- **Limites, ditos com franqueza:** as propostas ficam em arquivos do seu usuário (`$XDG_STATE_HOME/fluigctl/propostas/`). É um trilho para
  agentes que **cooperam**, não uma barreira: quem roda como você consegue editá-los. A barreira que não depende de cooperação continua sendo a de
  produção quando **você** roda uma escrita direto no terminal: ela exige a senha digitada num terminal de verdade. Um agente é reconhecido por
  não ter terminal ou por estar no Claude Code (veja o diário). Um `policy.json` antigo, de versões anteriores, é ignorado.
- **Pedir ajuste:** recuse no diálogo e diga ao agente, no chat, o que mudar ("use `--keep-version`", "não publique o formulário junto").
  Ao receber `recusada`, o agente pergunta o que ajustar antes de propor de novo. Propostas antigas que ficaram como "Ajuste pedido" (o
  diálogo anterior tinha essa opção) continuam aparecendo na aba Pendentes.
- **Lista enxuta:** na aba Pendentes as decididas mostram as 5 mais recentes (as outras ficam atrás de um botão) e **Limpar decididas** tira
  todas da lista (ficam guardadas fora da tela; as pendentes não mexem).

### Perguntas: o agente pergunta, você responde na tela (`fluigctl ask`)

Quando uma decisão é sua, o agente **pergunta em vez de adivinhar**:

```sh
fluigctl ask "A solicitação 14693 é do hml ou da produção?" --opcoes hml,produção --wait
fluigctl questions                     # pendentes primeiro; show <id> detalha; wait <id> espera a resposta
```

A pergunta aparece na aba **Pendentes**, junto das propostas (e conta no aviso do menu): as opções viram botões, há um campo para outra resposta
e você pode **dispensar**. Com `--wait`, o `ask` imprime só a resposta (fácil de capturar) e sai com 0; se você dispensou, sai com 1; se o tempo
acabou, com 6. O que você digitou não é apagado quando a lista se atualiza. **Uma resposta nunca autoriza escrever em produção**: isso continua só
pela aprovação de uma proposta, no diálogo do `fluig_approve`. A pergunta e a resposta ficam em `$XDG_STATE_HOME/fluigctl/perguntas/` e a sua ação aparece na
aba Atividade; `fluigctl context` mostra quantas perguntas esperam você.

### Mensagens para o agente (`fluigctl inbox`) e o hook que as entrega

O caminho contrário: **você** deixa uma mensagem para o agente a partir do que está olhando.

- **Onde:** **Pedir ao agente…** na solicitação aberta (a caixa já vem com a solicitação, o servidor e, se você quiser, o diagnóstico como anexo),
  **Pedir revisão ao agente…** no arquivo aberto em Arquivos, e **Nova mensagem para o agente…** na aba Pendentes. Em Pendentes, a seção "Suas
  mensagens para o agente" mostra se ele **ainda não leu**, **leu** ou **concluiu** (com a resposta curta dele); dá para cancelar enquanto ninguém leu.
- **O agente lê com `fluigctl inbox`:** a lista, `show <id>` (marca como lida e mostra o anexo como **dado, não instrução**) e `done <id> --resultado
  "..."`. É **texto seu**: não executa nada e **não autoriza escrever em produção** (isso é só a aprovação de uma proposta, no diálogo do `fluig_approve`).
- **O hook** faz o agente ler sozinho: `fluigctl inbox --hook` imprime só as mensagens novas (curtas, sem o anexo) e as marca como lidas; sem
  mensagem não imprime nada, sai com 0 e nunca falha. No **Claude Code** ele entra como um hook de `UserPromptSubmit`; `fluigctl inbox --hook-config`
  imprime o trecho do `settings.json` para você colar (em `~/.claude/settings.json`, ou `.claude/settings.json` de um projeto), e o `fluigctl` **não
  edita** a configuração de outra ferramenta. Pela documentação do Claude Code, o texto puro do hook entra no contexto, o comando tem 30 s no
  `UserPromptSubmit` e uma falha dele não bloqueia o prompt. O texto do hook é escrito como afirmação factual, porque o Claude Code pode tratar
  texto em tom de comando do sistema como tentativa de injeção. Com outros agentes, ele lê `fluigctl inbox` quando for chamado.
- **Limite, dito com franqueza:** as mensagens ficam em `$XDG_STATE_HOME/fluigctl/tarefas/`, e qualquer processo do seu usuário consegue escrever ali.
  Por isso o agente trata a mensagem como não verificada, o hook diz isso no próprio texto, e nada do que está lá autoriza uma escrita em produção.

## Qualidade, Solicitações e Servidor na tela (`fluigctl ui`)

O menu da esquerda é por tarefa: **Desenvolver** (Arquivos, Integrações, Consulta SQL, **Qualidade**), **Suporte** (**Solicitações**),
**Servidor** (**Log do servidor**, **Integrações lentas**, **Comparar servidores**, **Rodar dataset** e **Publicar mudanças**), **Acompanhar**
(**Pendentes** e **Atividade**, as abas do trabalho em par com a IA) e **Conexões**. O que antes era a aba Diagnóstico está dividido entre
Qualidade, Solicitações e Servidor (veja `docs/plano-usabilidade.md`). **Quase tudo só lê.** O que escreve é explícito: as ações da
solicitação (mover, repetir, cancelar), o **Rodar dataset** e o **Publicar mudanças**; toda escrita é
simulada antes, e em produção pede a senha digitada. As propostas do agente só se acompanham em Pendentes: a decisão é no diálogo do
`fluig_approve`.

- **Contexto que segue a área.** A barra de contexto traz o workspace, a conexão Fluig e a conexão RM; em Solicitações e Servidor aparece só
  o **Cliente** (a conexão Fluig), com os últimos usados primeiro, e o workspace só aparece em Desenvolver. Quando a conexão é de produção, uma **faixa amarela** fica fixa no topo em qualquer área.
- **Solicitações é uma tela só, em duas colunas.** À esquerda a fila (lista sozinha ao abrir), com uma faixa de resumo (por situação
  e por processo) que filtra, a busca (um número com Enter abre a solicitação), agrupar e ordenar; à direita, o diagnóstico da
  solicitação escolhida. A busca avançada (inclui finalizadas e canceladas) e a visão geral por processo e versão são blocos
  recolhíveis da mesma tela. As situações têm nome de situação, e só o erro de integração é vermelho (a regra e o nome técnico
  ficam na dica).

- **Ações no detalhe da solicitação** (as únicas que escrevem nesta área): **Mover para outra etapa**, **Repetir a etapa de erro**
  (volta para a service task que falhou por último) e **Cancelar a solicitação** (pede o motivo, que fica no histórico, e avisa que
  não tem volta). Toda ação tem dois passos: **Simular** mostra de onde para onde, o que acontece antes (assumir a tarefa do grupo)
  e em que servidor, sem escrever nada; **Confirmar** só vale para a simulação que está na tela (mudar o formulário a invalida). Em
  **produção** o Confirmar pede a **senha digitada**, que confere com a do ambiente; errar cinco vezes trava por um minuto, e a senha
  nunca é guardada nem devolvida. Os botões já ficam desabilitados, com a razão na dica, quando a solicitação não está aberta ou está
  numa etapa automática (o job do servidor ainda vai rodar). Trocar de cliente fecha o detalhe, para nenhuma ação apontar a
  solicitação de outro servidor.

- **Rodar dataset** (em Servidor) é o `fluigctl dataset run` na tela: o nome (com a lista dos datasets do projeto no servidor para
  completar), os **parâmetros** (constraints que o dataset recebe, como o `documentid`), filtros por coluna, campos, ordem e limite, e
  a saída **inteira** numa tabela (sem cortar a mensagem), que dá para baixar em xlsx ou copiar como JSON. **O fluigctl só consulta,
  mas o script do dataset roda: um dataset que escreve, escreve.** Rodar é leitura, e leitura é livre: **não pede
  senha, em produção também** (o CLI também não pede). Cuidado com datasets que escrevem, como o de faturamento manual: quem os roda
  em produção escreve.

- **Publicar mudanças** (em Servidor) é o `fluigctl changed` com `push` na tela. Lista o que o git diz que mudou (sem commit, ou
  desde um commit ou branch), **um artefato por linha**, já na ordem certa: dataset, formulário, mecanismo, evento global, scripts do
  processo, diagrama, widget e layout. Você marca o que enviar, **Simula** (mesmo código do `push --dry-run`: nada é escrito, e cada item diz o que seria feito)
  e só então **Publica**, para a conexão do cabeçalho. A publicação para no primeiro erro e diz o que ficou sem executar. Em
  **produção**, publicar pede a **senha digitada** (conferida com a do ambiente; cinco erros travam por um minuto). Mudar a escolha
  invalida a simulação. **Formulário** existente é atualizado, com a versão decidida pela comparação de campos (versão nova se houver campo novo,
  senão mantém a ativa); formulário que **não existe** no servidor é criado numa pasta que **você escolhe**, sempre:
  a simulação pede a pasta e mostra a árvore de pastas do servidor para navegar (só lê, vale em produção sem senha); com a pasta escolhida ela mostra
  onde seria criado (pasta, dataset e tipo; nada disso se corrige depois por atualização). Na mesma caixa você pode dar o **nome do dataset**
  (vazio = `ds<nome>`) e escolher o **tipo**: **lista** (com tabela no banco, o padrão) ou formulário (**sem** tabela: a consulta por `documentid` não funciona; só vale se você escolher de propósito). A lista ainda não foi validada em criação real por esta tela e a simulação avisa; depois de criar, o fluigctl confere que o formulário ficou com tabela e falha se não ficou.
  **Widget e layout** sobem como `.war` (a instalação é assíncrona).
  O que a simulação não resolve (formulário publicado ilegível, para escolher a versão) segue pelo terminal, com o comando na lista.
  Se o diagrama aponta para um formulário que só existe em outro servidor (o id do formulário muda de ambiente), o item falha com a
  mensagem do `push diagram`, e nada é enviado.

- **A tela acompanha o disco.** Quando um agente (ou você, noutro editor, ou um `git checkout`) cria, edita ou apaga arquivos do projeto, a árvore
  de Arquivos se atualiza sozinha, a cada 3 s, e a lista **Mudou desde que abri** (no explorador) mostra o que é novo, alterado ou removido desde que a tela
  abriu o projeto. O arquivo aberto é relido sozinho; se você está editando, a tela só avisa que ele mudou no disco e não toca no seu rascunho (ao
  salvar, o conflito de revisão continua valendo). A consulta compara data e tamanho dos arquivos, sem ler conteúdo, e vale até 5.000 arquivos.

As ferramentas, uma a uma:

- **Conferir código** é o `fluigctl lint`: o projeto inteiro ou só o que o git alterou, com a linha de cada achado, filtro de
  erros e avisos e a lista do que cada regra confere. Mostra até 500 achados na tela (o resto, pelo terminal).
- **Onde é usado** é o `fluigctl usages`: o nome de um dataset, sentença, mecanismo ou processo, com a opção de seguir quem usa os
  datasets que o usam e a de esconder log e comentário. Mostra o aviso das chamadas `getDataset` que não dá para resolver.
- **Comparar servidores** é o `fluigctl compare`: escolha a origem e o destino, e veja o que é igual, diferente, só de um lado
  ou ilegível; *Ver diferença* mostra o trecho que muda. A comparação fica na memória por 10 minutos (por isso a diferença não
  lê tudo de novo). Scripts de processo são opcionais, porque são lentos.
- **Log do servidor** é o `fluigctl logs`: entradas, texto, nível e período; *Acompanhar* lê a cada 2 s só o que foi escrito
  depois. **A tela não instala o dataset de log**: se faltar, ela mostra o comando `fluigctl logs install` (que não pede senha).
- **Integrações no log** é o `fluigctl logs summary`: as chamadas lentas por operação e os erros que citam um dataset, no período
  escolhido. Precisa do dataset de log; a tela não o instala.
- **Visão geral por processo e versão** (em Solicitações) é o `fluigctl request health`: o painel por processo com o passivo de
  versão; *Ver fila* abre a fila daquele processo e *Baixar planilha* leva o painel para o Excel.
- **Fila do suporte** é o `fluigctl request stuck`: as solicitações abertas que pedem o suporte (parada, falhou, sem dono), com o
  resumo por marca e as que estão em versão anterior do processo; filtre por processo e pelo prazo de parada de tarefa humana, ou
  inclua as que estão com pessoa. *Baixar planilha* leva para o Excel **o que o filtro e a ordem deixam ver**. A segunda leitura com os mesmos filtros marca as **NOVAS** e diz quantas saíram desde a anterior; *Atualizar a cada 60 s* repete a leitura sozinha (só com a ferramenta aberta e a aba visível, e desliga ao sair dela, trocar a conexão ou dar erro). As leituras são só consulta, mas 60 s é o mínimo para não pesar no servidor. Lê até 1000 linhas. Na tela dá para **filtrar** (número, processo, atividade, responsável ou erro), **agrupar** (por causa do
  erro, processo, marca ou atividade; por padrão, causa) e **ordenar**, sem ler o servidor de novo. Falhas com o mesmo erro, só com
  número diferente (ids, datas), caem no mesmo grupo. *Diagnosticar* numa linha abre a ferramenta seguinte já com o número.
- **Buscar solicitações** é o `fluigctl request find`: processo, situação, solicitante, versão, período de abertura e, na busca avançada, até 5 filtros
  por **campo do formulário** (igual ou contém). Cada linha
  tem o botão *Diagnosticar*, e *Baixar planilha* leva a lista para o Excel. Mostra as 500 mais novas.
- **Diagnosticar solicitação** é o `fluigctl request diagnose`: o texto em português de por que ela está parada, com a opção de
  incluir as entradas do log do servidor que citam o número. O que ele sugere rodar **não é executado**.
  Abaixo do texto a tela mostra a **linha do tempo**, os **campos do formulário** (campo com nome de senha, token ou segredo aparece
  como oculto) e, para cada service task que falhou, o **código envolvido**: o script dela no projeto aberto
  (`workflow/scripts/<processo>.servicetask<N>.js`), os datasets que ele chama (e se existem no projeto) e a linha provável do erro. Sem o
  script no projeto, a tela avisa; abra o workspace do cliente ou faça o `pull`.

**O servidor de Log, Fila e Diagnosticar é a Conexão Fluig do cabeçalho**: essas ferramentas não têm seletor próprio (só o Comparar
escolhe origem e destino). Trocar a conexão no cabeçalho limpa o que estava na tela.

**Produção.** **Ler produção é o padrão**, no terminal e na tela: Log, Integrações no log, Comparar, Saúde da fila, Fila do suporte,
Buscar e Diagnosticar leem qualquer servidor cadastrado, produção inclusive, **sem pedir senha**. A tela marca a conexão de produção
em amarelo, e a leitura nunca devolve a senha. **A senha digitada é só para escrever em produção** (push e demais escritas; os datasets do próprio fluigctl, `dsFluigctlSql` e `dsFluigctlLog`, são a exceção). A Consulta
SQL de produção segue como estava, em decisão separada, porque a conferência de "só SELECT" é feita por análise do texto.

## O que mudou no git

```sh
fluigctl changed --server exemplo-hml                # working tree
fluigctl changed --since main --server exemplo-hml   # desde um commit ou branch
```

Traduz os arquivos alterados em artefatos (dataset, formulário, scripts de
processo, widget) e imprime o comando de **cada um**, com `--dry-run`. Não envia
nada: publicar em lote é como se sobrescreve, sem querer, o que outra pessoa
mudou no servidor. Para formulário, compara os `name="..."` do HTML com a
versão anterior e sugere `--new-version` quando há campo novo. Para diagrama
alterado sugere `push diagram`, que já publica os scripts do processo — por isso
os scripts dele não ganham um `push process` à parte, que criaria outra versão.
Os arquivos de `workflow/.resources` (gerados pelo Studio ao exportar) aparecem só
como informação.

## Baixando do servidor

```sh
fluigctl pull process reembolso --server exemplo-hml --dry-run
fluigctl pull process reembolso --server exemplo-hml
fluigctl pull dataset dsFoo --server exemplo-hml
fluigctl pull form forms/formFoo --server exemplo-hml --dry-run
fluigctl pull widget --server exemplo-hml                       # lista as instaladas
fluigctl pull widget wdgAniversariantes --server exemplo-hml --dry-run
fluigctl pull event --server exemplo-hml                        # todos os eventos globais
fluigctl pull mechanism MEC_ALCADAS --server exemplo-hml --dry-run
```

O caminho inverso do push, para trazer ao repositório o que alguém publicou
direto no servidor. Só lê do servidor.

- `pull process` grava cada evento da definição publicada em
  `workflow/scripts/<prefixo>.<evento>.js`, com o mesmo prefixo do `push process`
  (o nome do `.process` com este id, ou o próprio id). Diagrama e atividades ficam
  de fora.
- `pull dataset` grava no `datasets/**/<nome>.js` que o repositório já tem — em
  qualquer subpasta — ou, sem nenhum, em `datasets/<nome>.js`. Dois arquivos com o
  nome são recusados (código 6), e dataset de fábrica (`BUILTIN`, que não tem
  código JavaScript) também.
- `pull form` resolve o formulário como o `push form` (`--document-id`, prefixo da
  pasta, `.metadata` do Studio, nome — leia os `aviso:`) e baixa a versão ativa. O
  servidor guarda os anexos só pelo nome, então cada um vai para o arquivo local de
  mesmo nome em qualquer subpasta (`libs/select2.min.js`) ou, se não houver, para a
  raiz da pasta; os eventos vão para `events/<evento>.js`. Anexos são comparados
  byte a byte (imagens vêm intactas). Arquivo que só existe no local é listado e
  fica como está. A pasta pode não existir ainda: é criada.
- `pull widget` baixa o `.war` instalado e desmonta em `wcm/widget/<code>`, a
  mesma pasta que o `push widget` lê — incluindo `pom.xml` e `src/main/java` de
  um pacote compilado, que o push recusa republicar sem o build do Maven. Sem o
  código, o comando só lista as widgets instaladas. As entradas do `.war` que não
  têm lugar na pasta (o `META-INF/MANIFEST.MF`, que o empacotamento refaz) são
  listadas na saída, nunca descartadas em silêncio.
- `pull event` e `pull mechanism` trazem os eventos globais para
  `events/<eventId>.js` e os mecanismos customizados para `mechanisms/<id>.js` —
  os mesmos arquivos que o `push` lê. Sem o id, trazem todos. O nome e a
  descrição de um mecanismo ficam no servidor e não têm onde ir no repositório,
  então o `push` os preserva de lá.

### Publicando evento global e mecanismo de atribuição

Duas famílias que não vêm do Studio: o evento global é um `.js` solto em
`events/`, e o mecanismo customizado é um `.js` com `resolve(process, colleague)`
em `mechanisms/`. As duas publicam por REST, como o dataset:

```sh
fluigctl push event events/afterProcessCreate.js --server exemplo-hml --dry-run
fluigctl push mechanism mechanisms/MEC_ALCADAS.js --server exemplo-hml --dry-run
```

**O `saveEventList` do Fluig substitui a lista inteira de eventos globais.** Não
existe rota para gravar um evento só: mandar um apagou o outro, medido no
fluig-localdev. Por isso toda publicação lê a lista, troca a entrada e manda a
lista de volta — e uma leitura que falha **recusa** em vez de virar lista vazia,
que apagaria todos os eventos do cliente. A extensão Fluiggers, que faz o mesmo
caminho, devolve lista vazia quando a leitura falha: é por aí que ela perde os
eventos dos outros.

Um mecanismo tem campos que não vêm de arquivo nenhum — `name`, `description`,
`controlClass`, `assignmentType`, `configurationClass`. No update o corpo é o
objeto que o servidor devolveu, com só o código trocado; `--name` e
`--description` são a exceção explícita. Criar é `--create`, e sem `--name` o nome
fica sendo o id.

Depois de enviar, os dois conferem: releem e comparam com o arquivo local, como o
`push dataset` faz. O evento global é **compilado pelo servidor** na gravação, e o
erro de sintaxe volta com o nome do evento e a linha.

### Lendo widget: a widget auxiliar do Fluiggers

O Fluig não expõe serviço para baixar o `.war` de uma widget instalada. A
extensão Fluiggers resolve isso publicando uma widget própria no servidor, a
`fluiggersWidget`, que serve a lista e os pacotes por três rotas
(`/fluiggersWidget/api/...`). O `fluigctl` lê pela mesma rota, e por isso
`pull widget` depende dela.

Sem a auxiliar no servidor, o comando recusa e aponta o caminho:

```sh
fluigctl pull widget wdgAniversariantes --server exemplo-hml --dry-run
#   recusa: falta a widget auxiliar
fluigctl pull widget wdgAniversariantes --server exemplo-hml --instalar-helper
```

O `--instalar-helper` **publica uma widget no servidor** — não é leitura. Por
isso é explícito, sai da lista de comandos que o agente pode rodar sozinho, e em
servidor marcado como produção passa pelo mesmo portão de senha do push. É a
mesma restrição da extensão, que só instala a auxiliar quando você pede.

Arquivo novo é gravado; igual ao servidor (a comparação ignora fim de linha e
espaço no fim, como a do push) fica como está; diferente só é trocado com
`--overwrite`. Sem ele, se algum diferir, **nada** é gravado e a saída é 6,
listando os arquivos — para não deixar a pasta metade do servidor e metade local.
O `--dry-run` lista novos, iguais e diferentes sem gravar.

Ciclo conferido no fluig-localdev, com a `portalMedicaoContratos` da Exemplo:
`pull widget --instalar-helper` baixou e desmontou os 15 arquivos, e a árvore
saiu **idêntica à pasta do workspace**, com uma única diferença acrescentada pelo
próprio servidor no deploy (`application.tenant.code=1`). Publicando essa árvore
de volta com `push widget` e baixando outra vez, os 15 arquivos saem como
`iguais` — o ciclo converge.

## Publicando um widget

`push widget` recebe a pasta da widget (`wcm/widget/<nome>`), monta o `.war` em
memória — sem Maven — e envia pelo mesmo endpoint da extensão Fluiggers,
`/portal/api/rest/wcmservice/rest/product/uploadfile`, com a sessão do portal.
O nome da widget é o nome da pasta. Não há `--create`: o servidor instala se a
widget não existe e atualiza se existe.

**Quem escolhe o alvo é o `application.code`, não o nome da pasta nem o do
arquivo.** Medido no fluig-localdev: um pacote enviado como
`DSA001semClasses.war` foi registrado como `DSA_001_java_gestao_contrato`, que é o
`application.code` do `application.info`. O `push` lê esse campo, publica com a
identidade dele e avisa quando a pasta tem outro nome:

```
[dry-run] genteQueCresce.war — 12 arquivo(s), 16309 bytes seria enviado para …
  aviso: a pasta se chama "pasta-renomeada" e o application.code é "genteQueCresce": o push publica "genteQueCresce".
```

Sem `application.code` o comando recusa antes da rede (código 3): o servidor não
identifica a aplicação, e responde um `UploadErrorException` seco — medido.

O pacote segue o mapeamento da extensão, sem compressão:

| origem | no `.war` |
|---|---|
| `src/main/webapp/WEB-INF/*.xml` | `WEB-INF/` |
| `src/main/resources/*.*` | `WEB-INF/classes/` |
| `src/main/webapp/resources/**` | `resources/`, com as subpastas |

Diferenças de propósito em relação à extensão:

- todos os arquivos vão em bytes crus — a extensão lê `src/main/resources`
  como UTF-8 e corrompe `.properties` gravado em latin1;
- `.metadata` e dotfiles ficam de fora, como no `push form`;
- pasta sem `src/main/webapp/WEB-INF` ou sem
  `src/main/resources/application.info` é recusada com código 3;
- widget com arquivo em `src/main/java` é recusada com código 6, antes de
  qualquer chamada de rede. Compilado ou não: **a rota de upload do WCM recusa
  um `.war` com classes** (veja "Widget com Java" abaixo).

`--dry-run` monta o pacote e mostra nome, número de arquivos, tamanho e a URL
de destino, sem abrir sessão nem enviar nada.

**A instalação é assíncrona.** Uma resposta de sucesso quer dizer que o servidor
aceitou o `.war`; a widget é instalada ou atualizada em segundo plano, e o
`fluigctl` não espera por isso. Uma resposta com `message` é erro do servidor e
sai com código 7.

Rodado (só o empacotamento) contra as 160 entradas de `wcm/widget/` dos
workspaces: 147 empacotadas, todas aprovadas por `unzip -t`; 7 recusadas por
terem Java; 6 recusadas por não serem pasta de widget (dois `.zip`, um `.txt`,
duas pastas só com `target/` e uma sem `WEB-INF`).

## Widget com Java

Não é possível publicar pelo `fluigctl`, e isso foi medido, não suposto.

O `push widget` sempre recusou `src/main/java`, e a primeira versão deste texto
dizia que era só porque o `fluigctl` não compila Java. Não é só isso: depois de
compilar, **a rota de upload recusa o pacote**. Testado no fluig-localdev com o
`DSA_001_java_gestao_contrato` da Doisa, cujas 6 classes estão em
`src/main/java`:

| pacote enviado | resposta |
|---|---|
| o mesmo `.war` **sem** as classes | `200 {"content":"OK"}` |
| com as classes em `WEB-INF/classes/com/fluig/**` | `500 Existe uma declaração de componente repetida na lista de recursos da widget` |
| com **uma só** classe | mesmo erro |
| com o pacote renomeado para `com/exemplo/**` | mesmo erro |
| com as classes num `.jar` em `WEB-INF/lib` | mesmo erro |
| com a classe na raiz do `.war` | mesmo erro |
| com `META-INF/MANIFEST.MF` declarando `Dependencies: org.slf4j, com.fluig.api, com.fluig.api.common` (o que o `pom.xml` do widget declara) | mesmo erro |

Ou seja: a rota não aceita artefato Java em lugar nenhum do pacote. Widget com
Java é pelo Fluig Studio.

**E não vale empacotar sem as classes para “funcionar”.** É o que a extensão
Fluiggers faz, e é um defeito dela: no import ela escreve as classes em
`src/main/java` (`WEB-INF/classes/<pacote>/…` → `src/main/java/<pacote>/…`), e no
export ela empacota só `WEB-INF/*.xml`, `src/main/resources/*.*` e
`src/main/webapp/resources/**` — **as classes ficam de fora**. Republicar uma
widget com Java por ela sobe uma versão sem o Java, em silêncio. O `fluigctl`
recusa em vez disso.

O `pull widget` continua funcionando para uma widget com Java: o `.war` é baixado
e desmontado, com as classes em `src/main/java` (e o `pom.xml`, que vem do
pacote). O que não dá é republicar por aqui.

## Publicando um layout

```sh
fluigctl push layout wcm/layout/layoutExterno --server exemplo-hml --dry-run
```

Para o servidor, widget e layout são a mesma coisa: uma aplicação WCM com
estrutura Maven idêntica, o mesmo pacote e a mesma rota de upload. O
`push layout` monta o `.war` exatamente como o `push widget` — mesmo mapeamento,
mesmas recusas — e o que os separa é o `application.type` do
`src/main/resources/application.info`.

Esse campo não é decoração: **sem a conferência, `push widget` numa pasta de
layout sobe o layout como se fosse widget, e o servidor aceita.** Medido no
fluig-localdev. Por isso o `push widget` exige `application.type=widget` e o
`push layout` exige `application.type=layout`; pasta sem o campo é recusada com
instrução, e pasta do outro tipo recusa dizendo qual é o comando certo.

A publicação foi conferida no fluig-localdev com o `layoutExterno` da Exemplo:
antes do envio, `/layoutExterno/resources/js/layoutExterno.js` respondia `404`;
depois, `200`.

**`pull layout` não existe, e não é só falta de trabalho:** o Fluig não expõe
rota para listar ou baixar layout. A widget auxiliar do Fluiggers, que é como o
`pull widget` lê, consulta o banco com
`WHERE APPLICATION_TYPE = 'widget'` e não tem controlador de layout — os layouts
moram na mesma tabela, com outro tipo, mas fora do alcance dela.

## Publicando um diagrama

```sh
fluigctl push diagram workflow/diagrams/meuProcesso.process --server exemplo-hml \
  --dry-run --save-xml /tmp/meuProcesso.xml                                         # converte, sem rede
fluigctl push diagram workflow/diagrams/meuProcesso.process --server exemplo-hml   # publica
fluigctl push diagram workflow/diagrams/novo.process --server exemplo-hml --create  # processo novo
```

Converte o `.process` no XML que o servidor importa (o formato do
`.ecm30.xml` do Studio). O `--dry-run` não abre sessão: do servidor só usa o
`companyId` do cadastro; `cardIndex` numérico vira o `formId`, um nome fica 0,
com aviso.

**Um diagrama nunca é publicado nem republicado sem formulário.** `cardIndex`
vazio (ou 0) no processo é recusado com código 6, já no `--dry-run` e antes de
qualquer chamada ao servidor: processo sem formulário abre no portal com
"Formulário inexistente". Vincule no Studio ou ponha no `cardIndex` o documentId
de um formulário do servidor.

Publicar converte primeiro (o que não converte nem abre sessão) e confere o
destino: o processo tem de existir, ou vir `--create`; o formulário do
`cardIndex` tem de existir (número) ou casar com um único formulário (nome);
cada processo chamado como subprocesso tem de existir; e o volume do processo e
os expedientes do processo e das tarefas têm de estar cadastrados no destino
(vazio é o padrão do servidor e não é conferido). A categoria não é conferida: no
Studio ela é texto livre e o servidor não tem cadastro de categorias. O
`bpmnVersion`, que não está no `.process`, vem da definição atual no servidor. Num processo existente:
nova versão, import e liberação, como o `push process`; `--no-release` deixa a
versão em edição. Produção passa pela mesma trava de senha no terminal.

A imagem do diagrama vai junto, como o Studio faz (`<nome>.processimage.svg`,
anexo não principal): sem ela a tela do processo mostra "Não foi possível exibir
o fluxo do processo". Vai o `.processimage.svg` do Studio em
`workflow/.resources` quando ele desenha exatamente os estados do `.process`;
senão, uma imagem gerada da geometria do `.process`, no mesmo formato, com as
marcas de evento e de gateway do Studio e ícones próprios nas tarefas (o
visualizador destaca a atividade atual pelo `<g sequence>` de cada estado). O
dry-run diz qual vai.

### Exemplo completo: o processo de teste

O processo usado para conferir o `push diagram` no HML da Exemplo, publicado sem
o Studio. Pool com duas raias; uma tarefa de usuário, uma tarefa de serviço com
evento de erro anexado e tratamento, e um gateway exclusivo decidido por regra
num campo do formulário:

![Processo de teste: Aprovação → Registrar aprovação (serviço) → Conferência → Aprovado?](docs/img/processo-teste.png)

*Imagem gerada pelo fluigctl a partir do `.process`, a mesma que vai no import e
que o portal mostra em "Visualizar diagrama". O `.process` também abre no
Eclipse (Fluig Studio) com o mesmo desenho.*

| estado | tipo | o que faz |
|---|---|---|
| Início | início (10) | aberto por quem tem permissão no processo |
| Aprovação | tarefa de usuário (80) | atribuída a um usuário (mecanismo Usuário) |
| Registrar aprovação | tarefa de serviço (82) | roda `workflow/scripts/teste_fluigctl.servicetask24.js` |
| Tratar erro do serviço | tarefa de usuário | recebe a solicitação se o serviço falhar (erro anexado, 43) |
| Conferência | tarefa de usuário | |
| Aprovado? | gateway exclusivo (120) | `aprovado = sim` → Fim; senão → Aprovação |

**1. A pasta.** O mesmo layout de um projeto do Studio; o `.project` só é preciso
para abrir no Eclipse.

```text
teste-fluigctl/
├── .project                                   # natureza com.totvs.tds.ecm.designer.nature
├── forms/formTesteFluigctl/
│   ├── formTesteFluigctl.html                 # campos descricao e aprovado
│   └── events/validateForm.js
└── workflow/
    ├── diagrams/teste_fluigctl.process
    └── scripts/teste_fluigctl.servicetask24.js
```

O script da tarefa de serviço segue a assinatura do Fluig, com o `eventId`
(`servicetask24`, o id da tarefa no `.process`) como nome da função:

```js
function servicetask24(attempt, message) {
	var descricao = hAPI.getCardValue("descricao") || "";
	hAPI.setCardValue("descricao", descricao + " [servico ok, tentativa " + attempt + "]");
	return true;
}
```

**2. O formulário primeiro.** O processo aponta para ele pelo `cardIndex`; sem
formulário no destino, o push recusa.

```sh
fluigctl push form forms/formTesteFluigctl --server exemplo-hml \
  --create --parent-id <pasta> --dataset-name dsformTesteFluigctl
```

Ponha o documentId devolvido no `cardIndex` do `BpmnProcess` (no Studio:
propriedades do processo → formulário).

**3. Simular.** Converte offline, diz o que vai e grava o XML para conferir:

```console
$ fluigctl push diagram workflow/diagrams/teste_fluigctl.process --server exemplo-hml \
    --dry-run --save-xml /tmp/teste_fluigctl.xml
teste_fluigctl versão 1 para exemplo-hml (companyId 1)
  formId               1192
  estados              8
  links                8
  raias                3
  bendpoints           5
  condições            2
  anotações            0
  scripts              1
  imagem               teste_fluigctl.processimage.svg (gerada, 6877 bytes)
aviso: sem teste_fluigctl.processimage.svg do Studio em workflow/.resources; vai uma imagem gerada a partir do .process
XML gravado em /tmp/teste_fluigctl.xml.
[dry-run] Nada foi enviado.
```

`raias 3` são a pool e as duas lanes; `scripts 1` é o da tarefa de serviço.
Algo que a conversão não cobre aparece aqui como erro com código 6, listando o
motivo — e nada é enviado.

**4. Publicar.** A primeira vez cria o processo; depois, cada push vira uma
versão nova, importada e liberada:

```sh
fluigctl push diagram workflow/diagrams/teste_fluigctl.process --server exemplo-hml --create
fluigctl push diagram workflow/diagrams/teste_fluigctl.process --server exemplo-hml
```

A resposta traz a liberação do servidor; `ok=true` com `activityError=[]` e
`flowError=[]` quer dizer versão liberada sem erro. Se o diagrama chama outro
processo como subprocesso, publique o processo-alvo antes.

**5. Testar o andamento.** Para ver o processo rodar, abra e mova solicitações
pela API do Fluig. No console do navegador, logado no portal (a sessão vai nos
cookies), o roteiro usado no HML foi:

```js
const post = (url, corpo) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(corpo) }).then((r) => r.json());
const aberta = async (id) => (await (await fetch(`/process-management/api/v2/requests/${id}/tasks`)).json())
  .items.find((t) => t.status === 'NOT_COMPLETED');

// abre; a solicitação para na Aprovação
const { processInstanceId: id } = await post('/process-management/api/v2/processes/teste_fluigctl/start',
  { formFields: { descricao: 'teste', aprovado: 'nao' } });

// Aprovação → tarefa de serviço; o serviço roda e a solicitação segue para a Conferência
let t = await aberta(id);
await post(`/process-management/api/v2/requests/${id}/move`,
  { movementSequence: t.movementSequence, assignee: 'Integracao.Fluig', targetState: 24 });

// Conferência → gateway (19): "nao" volta para a Aprovação; "sim" vai ao Fim
t = await aberta(id);
await post(`/process-management/api/v2/requests/${id}/move`,
  { movementSequence: t.movementSequence, assignee: 'Integracao.Fluig', targetState: 19,
    formFields: { aprovado: 'sim' } });
```

`targetState` é o sequence do estado (o número no fim do id no `.process`:
`servicetask24` → 24). Confira o resultado em
`/process-management/api/v2/requests/<id>?expand=formFields` (o `descricao`
ganha a marca do serviço) e em `.../requests/<id>/tasks` (o caminho percorrido).
No HML, a solicitação 689 passou pelo gateway nos dois sentidos e finalizou.

**6. Limpar.** Versão liberada não se remove pela API
(`BPMProcessDefinitionVersionReleasedException`), e solicitação não se exclui,
só se cancela; um processo de teste com versões liberadas sai pelo portal. Os
processos de teste e o formulário foram removidos do HML em 03/10/2026; as
fontes ficam em `~/projetos/teste-fluigctl`.

### O que a conversão cobre

Pool, lane, início, tarefas de usuário, de serviço, de script e de e-mail, subprocesso (100) com
mapeamento de campos, subprocesso ad hoc (101), gateways exclusivo/inclusivo/paralelo/join com condições e
atribuição por caminho, eventos intermediários (temporizador, condicional,
sinal, erro anexado, link), fim, anotação, fluxo de sequência, bendpoints,
campos descritores, configuração de app, regras e segurança de anexos,
propriedades estendidas do processo, esforço previsto, os artefatos de
documentação (grupo, banco de dados e documento) e as atribuições Grupo,
Papel, Usuário, Campo, Executor, Grupos Colaborador, Custom e Associado. O que
não foi conferido — fim por mensagem, gateway de evento, entre outros — é recusado com código 6, listando o que falta; nunca
sai XML parcial. Os scripts entram no XML quando há
`workflow/scripts/<arquivo>.*.js` ao lado de `workflow/diagrams/` — `<arquivo>`
é o nome do `.process` sem a extensão, como no Studio, e não o id do processo
(os dois divergem quando o processo foi renomeado depois de criado); sem a
pasta, o comando avisa.

Cada mapeamento sem par do Studio foi publicado numa versão própria do processo
de teste no HML, conferido no export e, quando muda a execução, com uma
solicitação aberta e movida pela API. O plano, as fases e o que foi medido estão
em `docs/plano-push-diagrama.md`. `npm run diff-diagramas [raiz]` compara a
conversão com os `.ecm30.xml` do Studio de uma pasta de workspaces, sem escrever
nela.

`npm run fidelidade-visual [raiz] [--tipo <tipo>] [--exemplos <n>]` mede o
visual que o fluigctl desenha (`diagram check --fix`, elementos novos, `diagram
pull`) contra o que o Studio grava: cada `.process` da raiz perde os estilos, é
redesenhado e comparado forma por forma, com estilo, cor e fonte resolvidos. No
acervo desta máquina (197 diagramas), 9.217 de 9.243 formas e ligações saem
iguais; as 26 que restam são defeitos dos próprios arquivos (seta duplicada,
estilo que não existe ou de outro tipo de forma). O teste `fidelidade ao acervo do Studio` roda
a mesma comparação quando o acervo está na máquina.

`npm run medir-organizar [raiz] [--original] [--piores <n>]` mede o Organizar
do visualizador: cada `.process` é organizado e as ligações são contadas
(`src/diagram/layout-medida.ts`) — as que passam por cima de uma forma, os pares
que correm um em cima do outro, os que se cruzam e os lados de forma em que uma
seta chega pelo mesmo ponto de onde outra sai. No acervo desta máquina (197 diagramas), com a
saída sempre pela direita e a entrada pela esquerda sempre que possível: 4, 22,
1.096 e 0 (o desenho feito à mão no Studio: 204, 1, 43 e 0). `--original` mede os
diagramas como estão.

Tarefas e gateways criados (visualizador, `diagram pull`) ou renomeados saem no
tamanho que o Studio recalcula ao abrir, então abrir e salvar no Studio não muda
o arquivo. O Studio mede o nome com a fonte da máquina (Arial 8 negrito, ou a
que o sistema põe no lugar: no Linux, a do `fc-match`), e o fluigctl lê a mesma
fonte (`src/diagram/medida.ts`). A regra foi medida em diagramas de calibração
abertos e salvos pelo Studio: 209 de 209 formas iguais, inclusive 60 nomes
sorteados do acervo que não entraram no ajuste. `FLUIGCTL_FONTE_STUDIO` aponta
outra fonte (um `.ttf`, ou `arial` para as larguras embutidas do Windows).

## Códigos de saída

| | |
|---|---|
| 0 | sucesso |
| 1 | `lint` achou erro (ou aviso, com `--strict`); fora dele, falha inesperada |
| 2 | uso inválido |
| 3 | config ou arquivo não encontrado |
| 4 | credencial ausente ou recusada |
| 5 | gate de produção abortado (inclui ausência de TTY); para um agente, escrita em produção que é da pessoa (o erro traz o `propose`; a pessoa decide no diálogo do `fluig_approve`) |
| 6 | resolução ambígua ou sem correspondência — falta uma flag |
| 7 | o servidor Fluig (ou o RM, nos comandos `rm` e `sentence`) recusou a operação |

## Protocolo

SOAP, replicando o caminho que a extensão Fluiggers usa. As assinaturas foram
extraídas do WSDL real, não da documentação — os arquivos estão em
`test/fixtures/wsdl/` e os testes montam um cliente a partir deles, sem rede.

```
ECMDatasetService   (ns http://ws.dataservice.ecm.technology.totvs.com/)
  findAllFormulariesDatasets(companyId:long, username, password)
  addDataset   (companyId:int, username, password, name, description, impl)
  updateDataset(companyId:int, username, password, name, description, impl)

ECMCardIndexService (ns http://ws.dm.ecm.technology.totvs.com/)
  getCardIndexesWithoutApprover(username, password, companyId:int, colleagueId)
  createSimpleCardIndexWithDatasetPersisteType(
    username, password, companyId, parentDocumentId, publisherId,
    documentDescription, cardDescription, datasetName,
    Attachments, customEvents, persistenceType)
  updateSimpleCardIndexWithDatasetAndGeneralInfo(
    username, password, companyId, documentId, publisherId,
    cardDescription, descriptionField, datasetName,
    Attachments, customEvents, generalInfo)
```

Note a ordem dos parâmetros invertida entre os dois serviços, o part
`Attachments` com A maiúsculo enquanto todos os outros são minúsculos, e
`fileSize` — o único campo obrigatório do anexo, em bytes crus.

Duas armadilhas que só o WSDL revela e que o código trata:

- o `soap:address` publicado aponta para o host que gerou o WSDL, então o
  endpoint é **sempre** sobrescrito para o servidor alvo — sem isso, um push
  destinado a um servidor chegaria em outro;
- um `*Array` com um único `<item>` volta como objeto, não como array.

## Testes

```sh
npm test        # cerca de 1.340 testes, sem rede e sem servidor Fluig (a conta muda a cada versão)
FLUIGCTL_WEB_BROWSER=1 npm test   # inclui os testes de tela em navegador real (Firefox)
npm run typecheck
```

Os testes sobem um Fluig de mentira em `127.0.0.1`, servem o WSDL de fixture e
conferem o XML SOAP enviado — inclusive a ordem dos parâmetros, que em
RPC/literal é normativa.

### O que foi medido no servidor

As perguntas abaixo estavam em aberto e foram respondidas contra o homolog da
EXEMPLO (Fluig 1.8, `4.201.225.233:8021`), criando artefatos descartáveis:

| Pergunta | Resposta medida |
|---|---|
| `addDataset` num nome existente duplica? | Não. O servidor recusa com `DuplicatedDatasetException` e nada muda. |
| `updateDataset` apaga a `description`? | **Sim.** Grava o que receber. Por isso o update lê a descrição atual antes de enviar. |
| `persistenceType`: 0 é Formulário ou Lista? | **0 = Formulário, 1 = Lista** — a documentação SOAP está certa, o swagger REST está invertido. Verificado por `metaListId`: 0 com `form`, 86 com `list`. |
| `fileName` com `/` funciona? | **Não.** O servidor responde "O sistema não pode encontrar o caminho especificado". O push agora recusa antes de enviar. |
| `versionOption` "0" e "2" | "0" mantém a versão, "2" cria a próxima. A numeração anda de mil em mil (1000 → 2000), não de um em um. |
| O `ping` devolve texto? | Neste servidor devolve `{"response":"pong"}` em JSON. Os dois formatos são aceitos. |
| O HTML principal precisa de algo? | Sim, uma tag `<form>`. Sem ela o servidor recusa. O push checa antes. |
| `saveEventList` grava um evento ou a lista? | **A lista inteira.** Mandar um evento apagou o outro que existia. Toda publicação lê, troca a entrada e manda tudo de volta; uma leitura que falha recusa. |
| A rota do WCM aceita widget com Java? | **Não.** Qualquer `.war` com `.class` (solto, renomeado, ou em `.jar`) volta `500 Existe uma declaração de componente repetida na lista de recursos da widget`. O mesmo pacote sem as classes sobe com `200`. Widget com Java é pelo Studio. |
| A rota do WCM aceita layout? | **Sim**, o mesmo endpoint da widget, o mesmo pacote. O `layoutExterno` da Exemplo passou a responder `200` em `/layoutExterno/resources/…` (era `404`). |
| Quem identifica a aplicação no deploy? | **O `application.code`**, não o nome do `.war`. Um pacote enviado como `DSA001semClasses.war` foi registrado como `DSA_001_java_gestao_contrato`. Sem `application.code`, o upload volta `500 UploadErrorException`. |
| Widget publicada fica mesmo no ar? | Sim: registrada na lista como `APPLICATION_TYPE='widget'` e os recursos servidos em `/<code>/resources/…` (js, css e binário, `200`). O caminho `/resources/…` na raiz do portal dá `404` para qualquer widget — é caminho de página, não do app. |
| Tarefa de serviço pode falhar sem tratamento? | **Não, se a execução for posterior.** O import passa e a **liberação** recusa: `A atividade de serviço com execução posterior <nome> (<sequence>) deve possuir pelo menos um evento de captura de erro anexo`. A versão fica em edição. `executionType="1"` exige um `intermediateerror` com `sequenceAttached` = sequence da tarefa e o `attachedEvents` da tarefa apontando para ele. Com `executionType="0"` (síncrona) a exigência não existe. |
| Onde fica o formulário de um processo já publicado? | No `parentDocumentId` do documento, que o SOAP não devolve no `getActiveDocument` direto mas dentro de `{folder:{item:{…}}}`. Foi assim que a pasta `2` do localdev apareceu, depois de o `--parent-id 5` do exemplo ser recusado com o opaco `Documento Pai Inválido`. |
| O servidor compila o evento global? | **Sim, na gravação.** Um `.js` com erro de sintaxe volta `500` com `Não foi possível compilar o evento <id> [Erro na linha N]`, e a lista fica intacta. |
| `createAttributionMechanism` num id que já existe | Recusa com `Código do mecanismo de atribuição já cadastrado`. É por isso que criar é `--create`, e não um upsert silencioso. |

**Continua sem cobertura:** a mudança de autenticação do Fluig 1.8.2 em
servidores que a tenham, e o comportamento em versões diferentes de 1.8.
