# Webapp local — projeto, diagramas e servidores

Base de navegação do webapp descrito em [plano-webapp-local.md](plano-webapp-local.md), com a extensão solicitada para reutilizar o editor de `fluigctl diagram open`. Inclui cadastro/teste de servidores e comparação contextual de datasets customizados; importação e publicação ainda não estão disponíveis.

## Abrir e encerrar

```sh
npm run build
fluigctl ui /caminho/do/projeto
# ou, dentro do projeto:
fluigctl ui
# para escolher manualmente o navegador:
fluigctl ui /caminho/do/projeto --no-open
```

O processo fica em primeiro plano, escuta apenas em `127.0.0.1` com portas dinâmicas e mostra um endereço privado de sessão. Ctrl+C ou SIGTERM encerra a interface, o editor incorporado e suas conexões. A abertura inicial lê metadados do cadastro global e revisiona cadastro/env no backend para preencher o seletor superior; não resolve senhas para login nem consulta o Fluig. A seção Servidores carrega seu formulário/lista quando aberta; Testar e Salvar fazem login somente após confirmação do usuário. Scripts do projeto não são executados.

O endereço completo contém uma credencial temporária no fragmento (`#…`). Não o compartilhe. O browser retira o fragmento do endereço ao iniciar e conserva a credencial em memória e, quando permitido, no sessionStorage da aba, para permitir atualizar a página. Se esse armazenamento estiver bloqueado, reabra o endereço completo após atualizar. A credencial principal não é enviada na URL das requisições nem persistida em localStorage ou nos arquivos do projeto.

**Depois de atualizar o fluigctl, reinicie o comando.** Os assets são carregados quando o processo inicia; atualizar apenas a aba não atualiza um servidor antigo.

## O que a tela oferece

- Áreas **Projeto** e **Servidores**, com navegação por clique ou setas/Home/End nas abas. Trocar de área preserva o diagrama aberto e os campos do cadastro; não equivale a trocar de arquivo nem descartar rascunhos. A aba indica rascunho ou operação em andamento.
- **Contexto no cabeçalho:** um projeto e um servidor opcional ativos por vez. O seletor de projeto oferece até 12 pastas recentes desta sessão. **Abrir outra pasta** recebe o caminho absoluto no computador onde o processo está rodando e pede confirmação; não é um seletor nativo do sistema nem uma enumeração de todos os workspaces. Nenhuma preferência/associação projeto-servidor é gravada.
- Explorador lateral com pastas expandidas sob demanda, nomes relativos e seleção destacada. Atualizar a árvore conserva as pastas expandidas. Cabeçalho mostra nome e caminho do arquivo; estados de abertura, falha e prévia indisponível não ficam disfarçados de código vazio. Em telas menores, o explorador fica acima da prévia.
- Arquivos `.process` abrem no **mesmo visualizador/editor de `diagram open`**, incorporado à tela: navegação, zoom, ajuste à tela, seleção e propriedades. Não é uma imagem estática nem um editor reimplementado.
- O botão **Editar**, dentro do painel, habilita as ações existentes: renomear e mover elementos, criar/remover elementos e ligações, ajustar rotas/raias/pools, organizar e editar propriedades suportadas pelo editor. **As alterações são gravadas automaticamente no projeto local.** Use Desfazer/Refazer no painel. Os formulários de propriedades têm confirmação própria; não há um salvamento global separado. Ao trocar/reler um arquivo, o webapp consulta as pendências e pede confirmação antes de descartar campos. Durante uma gravação, pede que você aguarde. O editor preserva sua preferência de modo de edição conforme o comportamento original.
- A criação de service tasks pode também criar os esqueletos de scripts em `workflow/scripts/`. Desfazer/refazer usa o mesmo mecanismo existente, inclusive proteção de scripts modificados externamente.
- **Tela cheia** amplia o editor; Esc retorna ao webapp.
- Demais arquivos de texto em UTF-8, inclusive HTML, SVG e JavaScript, continuam exibidos como **texto somente leitura**, sem executar o conteúdo.
- Atualização manual da árvore e releitura do arquivo. O editor acompanha alterações externas. Renomeação e formulários de propriedades conservam sua versão-base enquanto há campos pendentes; uma mudança externa impede o salvamento obsoleto, sem apagar o rascunho. Após um conflito de propriedades, reabra o painel para começar sobre a versão atual.
- Avisos para pasta vazia, arquivo removido, formato indisponível, arquivo grande, erro de leitura ou perda da conexão.

Não há edição livre de código, terminal, previews de HTML/imagens arbitrárias, importação ou publicação. O editor de formulários não foi incorporado.

## Projeto e servidor ativos

O seletor **Servidor ativo** é compartilhado pelas áreas, não repetido por arquivo. A sessão começa em **Sem servidor · trabalho local**. Selecionar um cadastro só muda o contexto: não testa conexão, não faz login e não grava configuração. Consultas remotas usam esse servidor e confirmam projeto/arquivo/destino antes da rede. O cadastro em **Servidores** continua global; editar um cadastro não equivale a selecioná-lo como destino.

- Trocar servidor preserva o arquivo e os campos do editor de diagramas, mas invalida resultados/listas da comparação. Nenhum arquivo é alterado.
- Trocar ou reabrir uma pasta encerra/revoga o editor anterior, limpa arquivo/comparação e **desmarca o servidor** para evitar carregar um destino do outro projeto. Campos pendentes do diagrama pedem confirmação adicional; uma gravação em andamento impede a troca pela interface. O formulário global de cadastro mantém seu rascunho.
- Recentes existem somente na memória deste processo. Reiniciar elimina a lista e a seleção de servidor; atualizar a página relê o contexto atual. Não há vínculo permanente da pasta a um servidor.
- Controles indicam carregamento e ficam desabilitados enquanto a seleção é confirmada pelo backend. Consultas já iniciadas impedem troca do contexto no backend: retornam ao projeto/servidor originais, nunca são redirecionadas. Alterações externas no cadastro/env invalidam o servidor selecionado quando o contexto é relido; ele precisa ser escolhido novamente.
- A interface envia `X-Fluigctl-Context`, uma revisão opaca, nas APIs de projeto. Uma versão antiga é recusada, mesmo que o caminho relativo exista na nova pasta. Após a primeira troca, omitir essa revisão também é recusado. As chamadas legadas de leitura/abertura sem revisão só são compatíveis com o contexto inicial, antes de qualquer troca.
- Uma resposta perdida de seleção é recuperada apenas por leitura de metadados, sem repetir a seleção nem uma transferência. Confira o contexto exibido. Se nem os metadados puderem ser lidos, atualize a página antes de continuar.
- Contexto, editor e lista remota são compartilhados por todas as abas desta sessão: **use uma aba ativa**. Não há workspaces/editor independentes por aba; as confirmações de campos locais só consultam o editor da própria tela. Uma tela antiga não pode continuar lendo outra raiz silenciosamente.
- Configuração inválida/indisponível não impede explorar o projeto local: o cabeçalho informa a indisponibilidade e permanece sem servidor.

Produção aparece destacada, mas um cadastro não marcado não é prova de homologação. A seleção não autoriza publicação: a regra de produção exclusiva pelo terminal continua intacta.

## Cadastro e teste de servidores

Abra a aba **Servidores**. Selecione um cadastro para editar ou use **Novo servidor**. O nome identifica o cadastro e não pode ser renomeado nesta etapa. Informe host sem protocolo/porta/caminho, porta, HTTPS e login. Empresa e código do usuário são descobertos pelo cliente existente de login/ping/consulta de usuário.

- **Testar conexão** consulta o destino sem salvar nada. **Validar e salvar** valida novamente antes de escrever, mesmo após um teste bem-sucedido. Ambas as ações pedem confirmação e não publicam artefatos.
- A lista mostra endereço, login e destaque de produção. O formulário separa endereço, credenciais e ambiente, identifica campos obrigatórios/opcionais e sinaliza mudanças reais em relação ao cadastro aberto. **Fechar edição** confirma o descarte se necessário; restaurar os valores originais elimina o aviso de rascunho.
- A confirmação de teste/salvamento identifica nome, destino, login e produção, sem senha. Andamento, sucesso e erro são informados junto da área de servidores; controles ficam indisponíveis durante a operação.
- Depois de um salvamento confirmado, apenas metadados da lista e do contexto são relidos automaticamente. Se essa leitura falhar, a tela informa que o cadastro foi salvo e oferece **Recarregar cadastro**, sem repetir a gravação. Uma perda de resposta do salvamento é apresentada como resultado possivelmente incerto; confira o cadastro antes de tentar de novo.
- O cadastro continua em `$XDG_CONFIG_HOME/fluigctl/servers.json` (padrão `~/.config/fluigctl/servers.json`); a senha nova vai apenas ao arquivo `env` ao lado, com permissão `0600`. Nada disso é gravado no projeto.
- Senha vazia preserva a credencial resolvida no backend: variável do processo, depois arquivo `env` do fluigctl. Referência de senha omitida conserva a existente; num cadastro novo usa `FLUIG_<NOME>_PASSWORD`. A tela não busca/decripta credenciais do VS Code, para não modificar `.gitignore` ou depender de credenciais externas implicitamente. Importe-as pelo CLI, quando necessário.
- A senha digitada é apagada do campo ao enviar, inclusive em falhas, e nunca é devolvida nas respostas. Um teste com senha nova não a armazena: redigite-a para salvar. Campos não secretos permanecem em caso de erro/conflito. Variável do processo diferente da senha nova ou referência compartilhada impede substituição silenciosa; use uma referência exclusiva ou ajuste pelo terminal.
- Produção existente não pode ser desmarcada pela web. Um novo alias do mesmo host normalizado/porta/HTTPS conhecido como produção herda a proteção. Não identificamos aliases DNS nem descobrimos se um host desconhecido é produção; a marcação inicial correta é responsabilidade do usuário. **Nenhuma publicação, inclusive em produção, existe nesta etapa**; o guard de terminal do CLI não foi alterado.
- O teste tem prazo de 15 segundos e recebe cancelamento no encerramento da sessão. Um teste/cadastro por sessão de cada vez; o formulário não pode ser substituído enquanto salva. Troca de cadastro/atualização pede confirmação antes de descartar campos pendentes; sair da página também protege pendências.
- Cada formulário usa uma revisão opaca ligada ao conteúdo dos dois arquivos. Mudanças externas durante o login ou antes da gravação recusam a edição obsoleta. **Atualizar** ou **Recarregar cadastro** recarrega a versão atual, mediante confirmação para descartar campos. Depois de perda de conexão, confira o cadastro antes de repetir uma gravação; não há retry automático.
- Arquivos são preparados com nomes aleatórios e `0600`, com lock cooperativo entre sessões web e substituição por rename. A senha é substituída antes do cadastro; se a segunda substituição falhar, a senha anterior é restaurada. Se a compensação falhar, o erro informa falha parcial e bloqueia novos acessos nesta sessão até conferência pelo terminal/reinício. **Não é uma transação durável contra crash/queda de energia**, nem um lock observado por outros programas/CLI. Um crash pode deixar `.web-servers-lock`/arquivos temporários privados na pasta: confira cadastro e senha pelo terminal antes de removê-los.
- JSON HTTP: até 16 KiB; cadastro e arquivo de senhas: até 1 MiB cada, UTF-8. Links simbólicos/hard links, arquivos especiais e pastas de configuração via symlink são recusados. Não é um sandbox contra processos locais maliciosos com os mesmos privilégios.

## Comparar um dataset do projeto com o servidor

1. Na área **Projeto**, abra um arquivo `.js` em `datasets/` ou suas subpastas. Arquivos não textuais, grandes ou com identificador incompatível não oferecem esta ação.
2. Use **Comparar com servidor**, ao lado das ações do arquivo. O painel fica no próprio Projeto e relê o contexto/metadados locais a cada abertura, conservando o servidor ativo se a revisão continua válida, sem login automático no Fluig. Não há seletor de servidor por arquivo nem botão Atualizar servidores no painel.
3. Se necessário, escolha **Servidor ativo** no cabeçalho e aguarde a seleção terminar. Use **Comparar**. A confirmação identifica pasta do projeto, arquivo, dataset, destino, login e produção; nunca inclui senha. A escolha é reutilizada nos próximos arquivos e áreas.
4. A interface verifica se o mesmo identificador existe como **CUSTOM** e lê somente seu código. Mostra o resultado **Igual pela comparação do CLI** ou **Diferente do local** e uma diff unificada na própria área de código: duas colunas de números de linha, `−` vermelho para linhas locais e `+` verde para linhas remotas. Identidade do servidor permanece visível; caminho/descrição ficam em Detalhes da comparação. Use Comparar novamente para atualizar; **Fechar comparação** retorna ao código aberto.

Não existe mais aba Catálogo nem segunda lista de datasets: a árvore do Projeto é o ponto de entrada. Trocar ou reler o arquivo descarta a comparação anterior; respostas atrasadas não aparecem sobre outro arquivo. Se o arquivo for removido/movido durante a consulta, o resultado não é mostrado como arquivo novo nem como comparação de outro destino. A futura busca/importação de itens ainda não locais deverá ser uma ação em Projeto, não uma lista permanente; **essa importação não foi implementada**.

**Nada é importado, publicado ou executado neste fluxo.** Não há botão/endpoint de execução de transferência nem instalação de helper. Formulários, processos, widgets, eventos, mecanismos e layouts ainda não têm catálogo nesta interface; E3 completo permanece pendente. A consulta pode usar produção, mas isso não autoriza publicação web nem altera o guard do CLI.

- Usa as credenciais existentes, resolvidas somente no backend (ambiente/env próprio, nunca busca implícita no VS Code). Senha/cookie/envelopes e detalhes brutos de erro não são devolvidos pela API. A consulta não modifica o cadastro nem o projeto; autenticação pode abrir uma sessão no Fluig.
- Lista via SOAP `findAllFormulariesDatasets`, filtrando CUSTOM; código via login e REST `loadDataset`, sem `dataset run`. Falhas de conexão/autenticação/permissão/TLS são erro de consulta, não uma lista vazia. A mensagem não tenta classificar precisamente a causa do erro SOAP; também pode indicar incompatibilidade de versão. Fonte ausente ou tipo não confirmado como CUSTOM impede a comparação.
- Uma operação remota por sessão de cada vez; cada listagem/leitura tem prazo de rede de 20 segundos, cancelamento no encerramento do processo. SOAP/WSDL compartilham até 4 MiB de respostas e até 32 imports; cada resposta REST também tem limite de 4 MiB, sem truncamento. O modo web recusa redirects e imports WSDL fora da origem cadastrada, credenciais na URL ou imports de arquivos locais. Esses limites são opcionais nos clientes existentes e não mudam os padrões standalone.
- Até 1.000 identificadores, sem lista parcial. A listagem é interna à comparação, não uma área de navegação. Seu ID opaco é substituído a cada nova consulta e expira em dez minutos; abas do mesmo processo compartilham essa lista. Cadastro/env alterados antes ou durante a consulta invalidam a revisão. Uma tentativa de salvar servidor pela interface descarta as prévias, inclusive quando a confirmação da gravação se perde. Use **Comparar com servidor** novamente para reler o cadastro, selecione e confirme a nova comparação; essa recuperação só relê metadados locais, sem repetir login automaticamente.
- Destino: arquivo único em `datasets/**/<id>.js`. A comparação na interface exige que seja exatamente o arquivo local selecionado e ainda exista. O serviço de preparação também pode propor `datasets/<id>.js` para um item novo, mas essa capacidade não é exposta por esta ação e não cria a pasta. Mais de uma correspondência é conflito. A busca examina até 2.000 entradas no total e respeita profundidade máxima de 32 componentes. Ao contrário da árvore visual, uma busca incompleta **recusa** escolher destino. Links em qualquer ponto dessa árvore, subpastas protegidas/ocultas, destino especial/hard link, arquivo binário ou acima de 512 KiB também recusam a comparação. São recusas conservadoras, não uma busca que ignora destinos potencialmente ambíguos.
- O conteúdo local é relido depois da consulta remota; a comparação é um retrato daquele momento. Fonte remota também deve ser texto UTF-8 permitido, até 512 KiB. Não se promete detectar segredos embutidos no código.
- A igualdade segue o CLI: normaliza fim de linha, espaços finais e caracteres fora de Latin-1. A diff, porém, compara o **texto exato**, inclusive espaços finais, CRLF/LF/CR e ausência de quebra final. Se a normalização igualar textos distintos, a tela avisa explicitamente e ainda destaca essas diferenças. Não confundir igualdade normalizada com identidade de bytes.
- A diff é somente leitura, sem executar HTML/JavaScript. Renderiza até 200 linhas por página, com Página anterior/Próxima página e Próxima diferença. A matriz de comparação é limitada a um milhão de células; regiões maiores usam agrupamento explícito de remoções/adições, sem perder conteúdo, mas sem prometer agrupamento mínimo. Acima de 20.000 linhas combinadas, informa a limitação e mostra ambos os textos completos, sem truncar nem montar uma DOM ilimitada.
- Abertura/releitura de arquivo, expansão/atualização de pastas, carga de cadastro, comparação, teste e salvamento de servidor têm estado de carregamento com indicador visual e `aria-busy`. Controles da operação ficam desabilitados até a resposta/erro; não há porcentagem fictícia nem bloqueio da navegação entre áreas. O indicador respeita a preferência de movimento reduzido.
- O ID da lista e a revisão de leitura **não são autorização de importação**. O backend não conserva o código remoto como plano executável. E4 precisará congelar os bytes/destinos, obter confirmação e revalidar conflitos antes de qualquer escrita; esta prévia não pode ser executada depois como se já tivesse sido confirmada.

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
- Cada projeto aberto é resolvido para uma raiz canônica e sua identidade é revalidada: substituição da pasta no disco é recusada, não adotada silenciosamente. Só a ação explícita de abrir projeto pode escolher outra raiz, inclusive reabrir a mesma pasta num novo contexto. Leitura de arquivos continua limitada a caminhos relativos sob a raiz ativa; caminhos absolutos, traversal e links nessas leituras são recusados. No Linux o descritor aberto também é conferido por `/proc/self/fd` antes de retornar conteúdo.
- A abertura de um diagrama faz uma pré-validação pelo renderizador puro: até 5.000 objetos, geometria de até 100.000 unidades e SVG gerado de até 4 MiB. Diagrama inválido, sem formas ou fora dos limites recebe erro, nunca fallback silencioso para XML. Depois da abertura, as operações e validações estruturais são as do editor existente.

Esses filtros **não são um scanner de segredos**. Um segredo embutido num arquivo-fonte comum pode ser visualizado pelo usuário autorizado. Não exponha uma pasta não confiável a terceiros. A política também não promete isolamento contra outro processo local malicioso com os mesmos privilégios do usuário; não é um sandbox do sistema operacional.

## Contratos para as próximas etapas

As escritas são as ações do editor de diagramas existente, limitadas ao projeto, e o cadastro global pelo serviço específico de servidores. Não há executor genérico de comandos, escrita livre de arquivos ou rotas de execução de transferências. A API principal oferece metadados/listagem/leitura, prévia SVG de leitura, abertura/fechamento autenticados do editor e `GET /api/servers`, `POST /api/servers/test`, `POST /api/servers/save`, `POST /api/catalog/datasets/list` e `POST /api/catalog/datasets/prepare`. As duas últimas são somente consulta/comparação; o browser envia servidor/revisão ou lista/identificador, nunca URL, senha, flags ou destino local. `GET /api/context` fornece o contexto e metadados sem segredos; `POST /api/context` seleciona servidor ou abre explicitamente uma pasta, com revisão obrigatória e schema finito. Apenas essa ação de abrir projeto recebe um caminho absoluto de pasta. As demais APIs mantêm seus caminhos relativos confinados. POST exige bearer e Origin exata; não aceita comandos/flags arbitrários.

As próximas etapas deverão reutilizar `config.ts`, os serviços em `commands/` e os clientes em `fluig/`, mas **não por simples cópia do fluxo atual do TUI**:

- Manter as salvaguardas de cadastro implementadas em E2: credencial antes da persistência, preservação de senha/referência/produção, revisão dos dois arquivos e compensação de falhas.
- Passar a raiz explicitamente às transferências; não usar `process.chdir()` durante handlers.
- Separar preparação e aplicação do pull para que os bytes confirmados e destinos verificados sejam os gravados. O `aplicarPull` existente não é, por si só, transação ou confinamento de caminhos.
- Vincular confirmação de push ao alvo/configuração e conteúdo revisados; impedir confirmação repetida, obsoleta ou em destino promovido a produção.
- Preservar o guard de terminal em produção. Nenhuma integração de produção foi criada ou enfraquecida.

A matriz de capacidades e a sequência E3–E6 continuam no plano. O incremento de datasets não declara aceite completo de E3 e não implementa E4/E5.

## Build, testes e pacote

`npm run build` compila TypeScript e copia os três assets versionados de `src/web/assets/` para `dist/src/web/assets/`. O módulo puro de diff (`src/web/diff.ts`) é compilado para `dist/src/web/diff.js` e servido em `/diff.js`, importado pelo script ES module da interface. `npm test` usa o mesmo build e prepara suas fixtures. O pacote já inclui `dist`, sem depender dos fontes da instalação para servir a interface.

```sh
npm run typecheck
npm run build
FLUIGCTL_FONTE_STUDIO=arial node --test dist/test/web-*.test.js
npm test
```

O teste de UI real é opt-in: requer Firefox já instalado, usa perfil/configuração/projeto temporários e um cliente Fluig falso, sem download automático de navegador. Depois do build, prepare as fixtures e execute:

```sh
cp -r test/fixtures dist/test/
FLUIGCTL_WEB_BROWSER=1 node --test dist/test/web-ui.test.js dist/test/web-catalog-ui.test.js dist/test/web-context-ui.test.js
# Opcional: guardar capturas somente das fixtures sintéticas
FLUIGCTL_WEB_BROWSER=1 FLUIGCTL_WEB_SCREENSHOTS=.tmp/webapp-ux/screenshots node --test dist/test/web-ui.test.js
```

Sem `FLUIGCTL_WEB_BROWSER=1`, essas suítes são explicitamente ignoradas, não contam como QA de navegador. `test/web-catalog.test.ts` cobre o serviço, HTTP e os clientes reais contra um Fluig sintético; a suíte contextual no Firefox cobre ausência da aba Catálogo, entrada pelo arquivo local, confirmação, comparação inerte, respostas atrasadas, arquivo movido, estado obsoleto, leitura lenta, carregamento de arquivo/pastas/cadastro, diff colorida/numerada, paginação, fallback por limite, preservação de rascunho e telas estreitas. `test/web-diff.test.ts` verifica reconstrução exata, repetição de linhas, fins de linha, limites e agrupamento. `test/web-context.test.ts` cobre revisão, destino ativo, exclusão de trocas durante consulta, configuração inválida, recentes limitados e revogação do editor. `test/web-context-ui.test.ts` exercita reutilização do servidor, seleção com resposta atrasada, troca/reabertura de pasta, descarte/cancelamento do diagrama, preservação do rascunho global e perda de resposta da seleção. O teste nativo de clique espera o fim da seleção assíncrona antes de clicar no botão habilitado e pode usar Brave instalado; não comprova a causa do relato anterior de cliques sem resposta. As suítes também cobrem navegação por teclado, rascunhos, conflitos, leitura indisponível, conexão recusada, perda de confirmação de gravação, recuperação sem retry, telas estreitas e o editor existente entre áreas, com save/undo.

Os testes usam projetos temporários e conteúdo sintético, sem credenciais reais. Evidências locais: `.tmp/webapp-e01/`, `.tmp/webapp-diagram/`, `.tmp/webapp-editor/`, `.tmp/webapp-e2/`, `.tmp/webapp-ux/`, `.tmp/webapp-e3-datasets/` e `.tmp/webapp-context/`, fora do pacote e de qualquer commit automático. Testes HTTP/CLI, QA em navegador real e validação de pacote são verificações distintas.
