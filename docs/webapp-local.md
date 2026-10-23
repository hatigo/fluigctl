# Webapp local — navegação e editor de diagramas

Base de navegação do webapp descrito em [plano-webapp-local.md](plano-webapp-local.md), com a extensão solicitada para reutilizar o editor de `fluigctl diagram open`. **Não é ainda a central de servidores e transferências.**

## Abrir e encerrar

```sh
npm run build
fluigctl ui /caminho/do/projeto
# ou, dentro do projeto:
fluigctl ui
# para escolher manualmente o navegador:
fluigctl ui /caminho/do/projeto --no-open
```

O processo fica em primeiro plano, escuta apenas em `127.0.0.1` com portas dinâmicas e mostra um endereço privado de sessão. Ctrl+C ou SIGTERM encerra a interface, o editor incorporado e suas conexões. O comando não consulta servidores Fluig, não lê cadastros/senhas e não executa scripts do projeto.

O endereço completo contém uma credencial temporária no fragmento (`#…`). Não o compartilhe. O browser retira o fragmento do endereço ao iniciar e conserva a credencial em memória e, quando permitido, no sessionStorage da aba, para permitir atualizar a página. Se esse armazenamento estiver bloqueado, reabra o endereço completo após atualizar. A credencial principal não é enviada na URL das requisições nem persistida em localStorage ou nos arquivos do projeto.

**Depois de atualizar o fluigctl, reinicie o comando.** Os assets são carregados quando o processo inicia; atualizar apenas a aba não atualiza um servidor antigo.

## O que a tela oferece

- Uma pasta de projeto por sessão; reinicie o comando para trocar de projeto.
- Pastas expandidas sob demanda, com nomes relativos ao projeto.
- Arquivos `.process` abrem no **mesmo visualizador/editor de `diagram open`**, incorporado à tela: navegação, zoom, ajuste à tela, seleção e propriedades. Não é uma imagem estática nem um editor reimplementado.
- O botão **Editar**, dentro do painel, habilita as ações existentes: renomear e mover elementos, criar/remover elementos e ligações, ajustar rotas/raias/pools, organizar e editar propriedades suportadas pelo editor. **As alterações são gravadas automaticamente no projeto local.** Use Desfazer/Refazer no painel. Os formulários de propriedades têm confirmação própria; não há um salvamento global separado. Ao trocar/reler um arquivo, o webapp consulta as pendências e pede confirmação antes de descartar campos. Durante uma gravação, pede que você aguarde. O editor preserva sua preferência de modo de edição conforme o comportamento original.
- A criação de service tasks pode também criar os esqueletos de scripts em `workflow/scripts/`. Desfazer/refazer usa o mesmo mecanismo existente, inclusive proteção de scripts modificados externamente.
- **Tela cheia** amplia o editor; Esc retorna ao webapp.
- Demais arquivos de texto em UTF-8, inclusive HTML, SVG e JavaScript, continuam exibidos como **texto somente leitura**, sem executar o conteúdo.
- Atualização manual da árvore e releitura do arquivo. O editor acompanha alterações externas. Renomeação e formulários de propriedades conservam sua versão-base enquanto há campos pendentes; uma mudança externa impede o salvamento obsoleto, sem apagar o rascunho. Após um conflito de propriedades, reabra o painel para começar sobre a versão atual.
- Avisos para pasta vazia, arquivo removido, formato indisponível, arquivo grande, erro de leitura ou perda da conexão.

Não há edição livre de código, terminal, previews de HTML/imagens arbitrárias, cadastro de servidores, importação ou publicação. O editor de formulários não foi incorporado.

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

As únicas novas operações de escrita são as ações do editor de diagramas existente, limitadas ao projeto. Não há executor genérico de comandos, escrita livre de arquivos ou rotas de configuração/transferências. A API principal oferece metadados/listagem/leitura, prévia SVG de leitura e abertura/fechamento autenticados do editor.

As próximas etapas deverão reutilizar `config.ts`, os serviços em `commands/` e os clientes em `fluig/`, mas **não por simples cópia do fluxo atual do TUI**:

- Validar a credencial antes de persistir; preservar senha omitida, referência à credencial e marca `prod` em edições; tratar concorrência e falhas entre config e arquivo de senha.
- Passar a raiz explicitamente às transferências; não usar `process.chdir()` durante handlers.
- Separar preparação e aplicação do pull para que os bytes confirmados e destinos verificados sejam os gravados. O `aplicarPull` existente não é, por si só, transação ou confinamento de caminhos.
- Vincular confirmação de push ao alvo/configuração e conteúdo revisados; impedir confirmação repetida, obsoleta ou em destino promovido a produção.
- Preservar o guard de terminal em produção. Nenhuma integração de produção foi criada ou enfraquecida.

A matriz de capacidades e a sequência E2–E6 continuam no plano. Este documento não declara aceite dessas etapas.

## Build, testes e pacote

`npm run build` compila TypeScript e copia os três assets versionados de `src/web/assets/` para `dist/src/web/assets/`. `npm test` usa o mesmo build e prepara suas fixtures. O pacote já inclui `dist`, sem depender dos fontes da instalação para servir a interface.

```sh
npm run typecheck
npm run build
FLUIGCTL_FONTE_STUDIO=arial node --test dist/test/web-*.test.js
npm test
```

Os testes usam projetos temporários e conteúdo sintético, sem credenciais reais. Evidências locais: `.tmp/webapp-e01/`, `.tmp/webapp-diagram/` e `.tmp/webapp-editor/`, fora do pacote e de qualquer commit automático. Testes HTTP/CLI, QA em navegador real e validação de pacote são verificações distintas.
