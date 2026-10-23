# Webapp local — projeto, diagramas e servidores

Base de navegação do webapp descrito em [plano-webapp-local.md](plano-webapp-local.md), com a extensão solicitada para reutilizar o editor de `fluigctl diagram open`. Inclui cadastro/teste de servidores; importação e publicação ainda não estão disponíveis.

## Abrir e encerrar

```sh
npm run build
fluigctl ui /caminho/do/projeto
# ou, dentro do projeto:
fluigctl ui
# para escolher manualmente o navegador:
fluigctl ui /caminho/do/projeto --no-open
```

O processo fica em primeiro plano, escuta apenas em `127.0.0.1` com portas dinâmicas e mostra um endereço privado de sessão. Ctrl+C ou SIGTERM encerra a interface, o editor incorporado e suas conexões. A abertura inicial não consulta servidores Fluig nem lê cadastros/senhas. A seção Servidores carrega o cadastro global quando aberta; Testar e Salvar fazem login somente após confirmação do usuário. Scripts do projeto não são executados.

O endereço completo contém uma credencial temporária no fragmento (`#…`). Não o compartilhe. O browser retira o fragmento do endereço ao iniciar e conserva a credencial em memória e, quando permitido, no sessionStorage da aba, para permitir atualizar a página. Se esse armazenamento estiver bloqueado, reabra o endereço completo após atualizar. A credencial principal não é enviada na URL das requisições nem persistida em localStorage ou nos arquivos do projeto.

**Depois de atualizar o fluigctl, reinicie o comando.** Os assets são carregados quando o processo inicia; atualizar apenas a aba não atualiza um servidor antigo.

## O que a tela oferece

- Áreas **Projeto** e **Servidores**, com navegação por clique ou setas/Home/End nas abas. Trocar de área preserva o diagrama aberto e os campos do cadastro; não equivale a trocar de arquivo nem descartar rascunhos. A aba indica rascunho ou operação em andamento.
- Uma pasta de projeto por sessão; reinicie o comando para trocar de projeto.
- Explorador lateral com pastas expandidas sob demanda, nomes relativos e seleção destacada. Atualizar a árvore conserva as pastas expandidas. Cabeçalho mostra nome e caminho do arquivo; estados de abertura, falha e prévia indisponível não ficam disfarçados de código vazio. Em telas menores, o explorador fica acima da prévia.
- Arquivos `.process` abrem no **mesmo visualizador/editor de `diagram open`**, incorporado à tela: navegação, zoom, ajuste à tela, seleção e propriedades. Não é uma imagem estática nem um editor reimplementado.
- O botão **Editar**, dentro do painel, habilita as ações existentes: renomear e mover elementos, criar/remover elementos e ligações, ajustar rotas/raias/pools, organizar e editar propriedades suportadas pelo editor. **As alterações são gravadas automaticamente no projeto local.** Use Desfazer/Refazer no painel. Os formulários de propriedades têm confirmação própria; não há um salvamento global separado. Ao trocar/reler um arquivo, o webapp consulta as pendências e pede confirmação antes de descartar campos. Durante uma gravação, pede que você aguarde. O editor preserva sua preferência de modo de edição conforme o comportamento original.
- A criação de service tasks pode também criar os esqueletos de scripts em `workflow/scripts/`. Desfazer/refazer usa o mesmo mecanismo existente, inclusive proteção de scripts modificados externamente.
- **Tela cheia** amplia o editor; Esc retorna ao webapp.
- Demais arquivos de texto em UTF-8, inclusive HTML, SVG e JavaScript, continuam exibidos como **texto somente leitura**, sem executar o conteúdo.
- Atualização manual da árvore e releitura do arquivo. O editor acompanha alterações externas. Renomeação e formulários de propriedades conservam sua versão-base enquanto há campos pendentes; uma mudança externa impede o salvamento obsoleto, sem apagar o rascunho. Após um conflito de propriedades, reabra o painel para começar sobre a versão atual.
- Avisos para pasta vazia, arquivo removido, formato indisponível, arquivo grande, erro de leitura ou perda da conexão.

Não há edição livre de código, terminal, previews de HTML/imagens arbitrárias, importação ou publicação. O editor de formulários não foi incorporado.

## Cadastro e teste de servidores

Abra a aba **Servidores**. Selecione um cadastro para editar ou use **Novo servidor**. O nome identifica o cadastro e não pode ser renomeado nesta etapa. Informe host sem protocolo/porta/caminho, porta, HTTPS e login. Empresa e código do usuário são descobertos pelo cliente existente de login/ping/consulta de usuário.

- **Testar conexão** consulta o destino sem salvar nada. **Validar e salvar** valida novamente antes de escrever, mesmo após um teste bem-sucedido. Ambas as ações pedem confirmação e não publicam artefatos.
- A lista mostra endereço, login e destaque de produção. O formulário separa endereço, credenciais e ambiente, identifica campos obrigatórios/opcionais e sinaliza mudanças reais em relação ao cadastro aberto. **Fechar edição** confirma o descarte se necessário; restaurar os valores originais elimina o aviso de rascunho.
- A confirmação de teste/salvamento identifica nome, destino, login e produção, sem senha. Andamento, sucesso e erro são informados junto da área de servidores; controles ficam indisponíveis durante a operação.
- Depois de um salvamento confirmado, apenas a lista é relida automaticamente. Se essa leitura falhar, a tela informa que o cadastro foi salvo e oferece **Recarregar cadastro**, sem repetir a gravação. Uma perda de resposta do salvamento é apresentada como resultado possivelmente incerto; confira o cadastro antes de tentar de novo.
- O cadastro continua em `$XDG_CONFIG_HOME/fluigctl/servers.json` (padrão `~/.config/fluigctl/servers.json`); a senha nova vai apenas ao arquivo `env` ao lado, com permissão `0600`. Nada disso é gravado no projeto.
- Senha vazia preserva a credencial resolvida no backend: variável do processo, depois arquivo `env` do fluigctl. Referência de senha omitida conserva a existente; num cadastro novo usa `FLUIG_<NOME>_PASSWORD`. A tela não busca/decripta credenciais do VS Code, para não modificar `.gitignore` ou depender de credenciais externas implicitamente. Importe-as pelo CLI, quando necessário.
- A senha digitada é apagada do campo ao enviar, inclusive em falhas, e nunca é devolvida nas respostas. Um teste com senha nova não a armazena: redigite-a para salvar. Campos não secretos permanecem em caso de erro/conflito. Variável do processo diferente da senha nova ou referência compartilhada impede substituição silenciosa; use uma referência exclusiva ou ajuste pelo terminal.
- Produção existente não pode ser desmarcada pela web. Um novo alias do mesmo host normalizado/porta/HTTPS conhecido como produção herda a proteção. Não identificamos aliases DNS nem descobrimos se um host desconhecido é produção; a marcação inicial correta é responsabilidade do usuário. **Nenhuma publicação, inclusive em produção, existe nesta etapa**; o guard de terminal do CLI não foi alterado.
- O teste tem prazo de 15 segundos e recebe cancelamento no encerramento da sessão. Um teste/cadastro por sessão de cada vez; o formulário não pode ser substituído enquanto salva. Troca de cadastro/atualização pede confirmação antes de descartar campos pendentes; sair da página também protege pendências.
- Cada formulário usa uma revisão opaca ligada ao conteúdo dos dois arquivos. Mudanças externas durante o login ou antes da gravação recusam a edição obsoleta. **Atualizar** ou **Recarregar cadastro** recarrega a versão atual, mediante confirmação para descartar campos. Depois de perda de conexão, confira o cadastro antes de repetir uma gravação; não há retry automático.
- Arquivos são preparados com nomes aleatórios e `0600`, com lock cooperativo entre sessões web e substituição por rename. A senha é substituída antes do cadastro; se a segunda substituição falhar, a senha anterior é restaurada. Se a compensação falhar, o erro informa falha parcial e bloqueia novos acessos nesta sessão até conferência pelo terminal/reinício. **Não é uma transação durável contra crash/queda de energia**, nem um lock observado por outros programas/CLI. Um crash pode deixar `.web-servers-lock`/arquivos temporários privados na pasta: confira cadastro e senha pelo terminal antes de removê-los.
- JSON HTTP: até 16 KiB; cadastro e arquivo de senhas: até 1 MiB cada, UTF-8. Links simbólicos/hard links, arquivos especiais e pastas de configuração via symlink são recusados. Não é um sandbox contra processos locais maliciosos com os mesmos privilégios.

## Ciclo de vida e confinamento do editor

Há **um editor ativo por sessão web**. Abrir outro diagrama encerra o anterior. Ao selecionar código ou sair da página, o browser solicita o encerramento do editor; se essa requisição não chegar, a próxima abertura ou o encerramento do processo libera o editor restante. Um fechamento atrasado do diagrama anterior não encerra sua substituição. Duas abas compartilhando a mesma sessão não têm editores independentes.

O visualizador original roda em outra porta de loopback, dentro de um iframe com sandbox e origem distinta da aplicação principal. Seu CSP autoriza como ancestral somente a origem desta sessão web. Ele não recebe o bearer principal, nem pode ler o sessionStorage ou DOM da aplicação. Conserva o token próprio na URL, como `diagram open`; esse endereço também é privado. Ambas as páginas usam `no-referrer`, e as operações do editor conferem sua própria origem. Um canal finito de `postMessage` consulta campos pendentes e encaminha a confirmação de Encerrar para a página principal, sem liberar modais no sandbox. As duas pontas conferem origem, janela remetente e o caminho-capacidade deste editor; respostas antigas não autorizam a navegação atual. O canal não aceita comandos de arquivos nem recebe o bearer principal. Não foi criado um proxy genérico de comandos ou de filesystem.

A integração revalida a raiz, o `.process` e as pastas auxiliares antes dos acessos, inclusive **depois de aguardar o corpo de uma edição**, antes de escrever. Links simbólicos no diagrama, nas pastas auxiliares ou nas entradas de `workflow/scripts/` bloqueiam o acesso. Nomes/destinos de scripts são conferidos antes da criação e antes de aplicar scripts registrados no histórico: uma operação recusada não cria um arquivo que bloquearia o próprio Desfazer. A descoberta de mecanismos não sobe além da raiz selecionada. Abra a raiz completa do projeto: um `.process` em `workflow/diagrams/` será recusado se a pasta irmã `workflow/scripts/` estiver fora da raiz escolhida.

A inspeção da pasta de scripts é conservadora: no máximo 2.000 entradas; scripts `.js` devem ser arquivos regulares, não ocultos/credenciais e ter até 512 KiB. Uma pasta auxiliar que não passe nessa inspeção bloqueia o editor, mesmo que o script problemático não esteja selecionado.

O registro de instância do visualizador fica numa pasta temporária privada, removida no encerramento normal da sessão web, sem substituir registros de `diagram open`. O histórico de desfazer/refazer continua no diretório de estado do editor existente, fora do projeto (`$XDG_STATE_HOME/fluigctl/diagramas/edicoes`, ou `~/.local/state/fluigctl/diagramas/edicoes`). O histórico contém conteúdo anterior dos arquivos: trate esse diretório como dados locais privados.

## Política de leitura

- Limite de texto: **512 KiB por arquivo**; sem envio parcial disfarçado de conteúdo completo. No editor web, uma edição que excederia esse limite no diagrama ou num script gerado é recusada **antes** de alterar arquivos ou histórico. Desfazer/refazer também conferem os conteúdos a restaurar. O CLI standalone não recebe esse limite novo.
- Listagem: até **500 entradas visíveis por pasta**, examinando no máximo **2.000 entradas**. Se atingir o limite, a tela informa que a lista está incompleta. Não há paginação nesta etapa.
- Profundidade máxima do caminho: **32 componentes**.
- Não exibir/abrir dotfiles e pastas ocultas, `node_modules`, `dist`, `build`, `target`, `vendor`, links simbólicos, arquivos especiais ou nomes conhecidos de credenciais (`env`, `servers.json`, `credentials.*`, `password.*`, `id_rsa` etc., chaves/certificados privados).
- A árvore não usa `.gitignore` como regra de autorização. Os filtros do servidor também valem para leitura direta por API.
- Arquivos com extensão não suportada, bytes binários ou codificação não UTF-8 recebem aviso sem conteúdo.
- A pasta inicial é resolvida para uma raiz canônica; a sessão recusa troca dessa raiz por outra pasta. Caminhos absolutos, traversal e links são recusados. No Linux o descritor aberto também é conferido por `/proc/self/fd` antes de retornar conteúdo.
- A abertura de um diagrama faz uma pré-validação pelo renderizador puro: até 5.000 objetos, geometria de até 100.000 unidades e SVG gerado de até 4 MiB. Diagrama inválido, sem formas ou fora dos limites recebe erro, nunca fallback silencioso para XML. Depois da abertura, as operações e validações estruturais são as do editor existente.

Esses filtros **não são um scanner de segredos**. Um segredo embutido num arquivo-fonte comum pode ser visualizado pelo usuário autorizado. Não exponha uma pasta não confiável a terceiros. A política também não promete isolamento contra outro processo local malicioso com os mesmos privilégios do usuário; não é um sandbox do sistema operacional.

## Contratos para as próximas etapas

As escritas são as ações do editor de diagramas existente, limitadas ao projeto, e o cadastro global pelo serviço específico de servidores. Não há executor genérico de comandos, escrita livre de arquivos ou rotas de transferências. A API principal oferece metadados/listagem/leitura, prévia SVG de leitura, abertura/fechamento autenticados do editor e `GET /api/servers`, `POST /api/servers/test`, `POST /api/servers/save`. POST exige bearer, Origin exata e schema finito, sem paths/comandos fornecidos pelo browser.

As próximas etapas deverão reutilizar `config.ts`, os serviços em `commands/` e os clientes em `fluig/`, mas **não por simples cópia do fluxo atual do TUI**:

- Manter as salvaguardas de cadastro implementadas em E2: credencial antes da persistência, preservação de senha/referência/produção, revisão dos dois arquivos e compensação de falhas.
- Passar a raiz explicitamente às transferências; não usar `process.chdir()` durante handlers.
- Separar preparação e aplicação do pull para que os bytes confirmados e destinos verificados sejam os gravados. O `aplicarPull` existente não é, por si só, transação ou confinamento de caminhos.
- Vincular confirmação de push ao alvo/configuração e conteúdo revisados; impedir confirmação repetida, obsoleta ou em destino promovido a produção.
- Preservar o guard de terminal em produção. Nenhuma integração de produção foi criada ou enfraquecida.

A matriz de capacidades e a sequência E3–E6 continuam no plano. Esta entrega não implementa transferências nem declara aceite dessas próximas etapas.

## Build, testes e pacote

`npm run build` compila TypeScript e copia os três assets versionados de `src/web/assets/` para `dist/src/web/assets/`. `npm test` usa o mesmo build e prepara suas fixtures. O pacote já inclui `dist`, sem depender dos fontes da instalação para servir a interface.

```sh
npm run typecheck
npm run build
FLUIGCTL_FONTE_STUDIO=arial node --test dist/test/web-*.test.js
npm test
```

O teste de UI real é opt-in: requer Firefox já instalado, usa perfil/configuração/projeto temporários e um cliente Fluig falso, sem download automático de navegador. Depois do build, prepare as fixtures e execute:

```sh
cp -r test/fixtures dist/test/
FLUIGCTL_WEB_BROWSER=1 node --test dist/test/web-ui.test.js
# Opcional: guardar capturas somente das fixtures sintéticas
FLUIGCTL_WEB_BROWSER=1 FLUIGCTL_WEB_SCREENSHOTS=.tmp/webapp-ux/screenshots node --test dist/test/web-ui.test.js
```

Sem `FLUIGCTL_WEB_BROWSER=1`, essa suíte é explicitamente ignorada, não conta como QA de navegador. Ela cobre navegação por teclado, rascunhos, conflitos, leitura indisponível, conexão recusada, perda de confirmação de gravação, recuperação sem retry, telas estreitas e o editor existente entre áreas, com save/undo.

Os testes usam projetos temporários e conteúdo sintético, sem credenciais reais. Evidências locais: `.tmp/webapp-e01/`, `.tmp/webapp-diagram/`, `.tmp/webapp-editor/`, `.tmp/webapp-e2/` e `.tmp/webapp-ux/`, fora do pacote e de qualquer commit automático. Testes HTTP/CLI, QA em navegador real e validação de pacote são verificações distintas.
