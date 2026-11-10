# Webapp local do fluigctl — servidores, projeto e transferências

Status: E0/E1/E1a commitados em `dafa71a`; E2 em `b89b721`; refinamento de UI/UX em `fcc02f4`. Primeiro incremento de E3 implementado: comparação contextual de datasets, diff e contexto global de projeto/servidor. Primeiro recorte de E5 implementado a pedido do usuário: exportação de datasets CUSTOM existentes fora de produção, com preparação e confirmação próprias. Comparação/contexto foram commitados em `aeb858b`; exportação/modais em `4eb1cd5`. A integração RM foi acrescentada em `efad912`, `6468609` e `1faf7ee`, com consolidação de contexto/recuperação descrita abaixo. O primeiro recorte de E4 foi implementado: importação contextual de código de datasets CUSTOM para arquivos locais. Sobre essa base, a migração visual do workbench U2–U5 foi implementada em recortes locais e validada com fixtures sintéticas; U6 executou a validação final disponível (typecheck/build isolados, pacote limpo instalado offline e novos cenários de navegador em Firefox e, nas suítes com adaptador, em Brave) e atualizou a documentação. Os commits `332169c` (importação de datasets e tarefas Fluig centradas no workspace, U2/U3) e `582cde9` (tarefas RM e retorno de conexões, U4) foram feitos com autorização do usuário; U5, U6 e o ajuste de ajuda do CLI seguem sem commit, sem push. A migração local foi entregue validada, com limites residuais explícitos. Os demais catálogos/tipos de E3/E4 e o restante de E5/E6 continuam pendentes; não há certificação WCAG, auditoria independente ou validação contra servidores reais. Extensões posteriores solicitadas pelo usuário: integrar o visualizador/editor existente de diagramas, conforme E1a abaixo; adicionar edição local explícita de código de texto, com revisão/backup; e publicar eventos globais, mecanismos de atribuição, formulários existentes, processos existentes, widgets/layouts WCM e criar datasets ausentes com descrição opcional e formulários/processos ausentes com opções de criação revisáveis. Nenhuma delas autoriza execução de código ou operações reais em servidores fora das confirmações existentes. Isso substitui a restrição inicial de diagrama somente leitura e adiciona edição local explícita de texto, sem autorizar execução de código ou operações reais em servidores.

## 1. Objetivo e escopo confirmado

Oferecer ao usuário uma interface web local que começa a substituir o Eclipse nos fluxos já atendidos pelo CLI:

- uma pasta de projeto ativa por vez, com troca explícita e projetos recentes na sessão;
- um servidor Fluig opcional ativo no cabeçalho, compartilhado pelas ações Fluig, sem vínculo permanente à pasta; um destino RM independente na área Consultas RM;
- cadastro, edição, listagem e teste de servidores;
- árvore de arquivos, visualização e edição local explícita de código de texto;
- catálogo remoto com busca e importação individual de artefatos;
- publicação individual, com validação/dry-run e confirmação explícita;
- andamento e resultado de cada operação;
- publicação em produção exclusivamente no terminal.

A interface reutiliza a configuração do usuário, as regras e os clientes existentes. Não executa publicações reais nem altera cadastros durante o desenvolvimento sem autorização específica do usuário.

Fora do escopo original (a edição local explícita foi adicionada depois, com revisão/backup): edição livre sem confirmação, criação de um novo editor visual (o editor existente de diagramas é integrado em E1a), execução de scripts do projeto, terminal web, múltiplos projetos ativos simultaneamente, descoberta automática de todos os workspaces, transferências em lote, instalação de helper pela interface, suporte novo a artefatos, mudanças no Atlas, commit e push automáticos.

## 2. Descobertas no repositório

- `src/cli.ts`: comandos e validação de argumentos existentes.
- `src/config.ts`: cadastro global em `configPath()`, senha separada em `envFilePath()`, resolução de credenciais exclusivamente no backend.
- `src/commands/server.ts`, `server-test.ts`, `server-ui.ts`: operações e fluxo atual de cadastro no terminal.
- `src/guard.ts`: confirmação de produção exige terminal; preservar integralmente.
- `src/commands/push-*.ts`: funções de domínio para publicar e fazer dry-run, com resultados tipados.
- `src/commands/pull.ts`: importação e comparação local, com funções que já aceitam raiz e outras que ainda dependem de `.`/caminhos fornecidos.
- `src/fluig/*-service.ts`: listagens de datasets customizados, formulários, processos, eventos e mecanismos.
- `src/fluig/widget-helper.ts`: catálogo e download de widgets dependem do helper; ausência não autoriza instalação automática.
- `src/form/preview-session.ts` e `src/diagram/viewer.ts`: precedentes de HTTP local e abertura do navegador; reaproveitar utilidades pequenas quando isso não acoplar os ciclos de vida.

Cuidados encontrados, a confirmar com testes antes de reaproveitar código:

1. O `salvar` de `server-ui.ts` grava senha fornecida antes de validar o login e depois reconstrói o cadastro. Não copiá-lo como se já oferecesse persistência transacional ou preservação de `prod`/`passwordEnv` em todas as edições.
2. `aplicarPull` não é, por si só, um confinamento seguro de paths nem uma transação de múltiplos arquivos. Há escrita sequencial. O contrato web precisa verificar todos os destinos antes de escrever e relatar corretamente falhas parciais.
3. Alguns pulls usam `aplicarPull('.', ...)`; nenhum handler deve mudar `process.cwd()` durante requisições concorrentes.
4. Os serviços de push validam e leem arquivos durante a operação. Um dry-run anterior não deve autorizar silenciosamente bytes ou destino diferentes na execução.

## 3. Matriz de capacidades

| Tipo na interface | Publicação | Importação/catalogação |
| --- | --- | --- |
| Dataset customizado | `pushDataset` | catálogo customizado + `pullDataset` |
| Sentença SQL RM (extensão posterior) | `push sentence`; web cria/atualiza via `GlbConsSqlData` fora de produção | listagem/comparação web; `sentence pull` somente no CLI |
| Formulário | `pushForm` | catálogo de formulários + `pullForm` por documentId selecionado |
| Processo — scripts | `pushProcess` | catálogo de processos + `pullProcess` |
| Processo — diagrama completo | `pushDiagram` | catálogo de processos + `pullDiagram` |
| Widget | `pushWcm`, tipo widget | catálogo/helper existente + `pullWidget` |
| Layout WCM | `pushWcm`, tipo layout | indisponível, explicar ausência de suporte |
| Evento global | `pushEvent` | catálogo + `pullEvent` com ID obrigatório na interface |
| Mecanismo de atribuição | `pushMechanism` | catálogo + `pullMechanism` com ID obrigatório na interface |

Ações de scripts e diagrama ficam claramente distintas: publicar o diagrama já inclui scripts; não disparar um segundo push de scripts automaticamente. Listagem remota não implica que todo item seja importável: recusas de conversão e permissões continuam visíveis. Não chamar dataset run automaticamente: datasets podem ter efeitos colaterais.

## 4. Arquitetura proposta

### Alternativas comparadas

**A. Interface sobre subprocessos CLI:** preserva isolamento de cwd e terminal, mas exige interpretar saída textual, dificulta catálogo/diff e torna o contrato da tela dependente de mensagens humanas. Melhor para um protótipo descartável.

**B. Interface HTTP tipada sobre funções existentes:** mantém erros e resultados estruturados, permite clientes falsos nos testes e concentra políticas de segurança. Exige resolver explicitamente raiz do projeto e preparação/execução de transferências.

Escolha proposta: **B**. Não oferecer um endpoint genérico para comandos, flags ou shell. Clientes externos e filesystem são seams justificadas por testes; não introduzir uma camada de plugin genérica ou registro extensível sem necessidade.

### Organização proposta

- `src/web/session.ts`: raiz canônica, ciclo de vida, abertura do navegador e encerramento.
- `src/web/server.ts`: HTTP, autenticação local, schemas e roteamento finito.
- `src/web/context.ts`: projeto/servidor ativos, revisões, recentes limitados à sessão e revogação na troca de projeto.
- `src/web/project.ts`: árvore e leitura confinadas a uma raiz imutável por abertura, classificação de artefatos e caminhos seguros.
- `src/web/servers.ts`: edição segura do cadastro existente e DTOs sem segredos.
- `src/web/catalog.ts`: catálogo por capacidade, busca e normalização dos resultados.
- `src/web/transfers.ts`: preparar, confirmar, executar e consultar operações individuais.
- assets de interface separados do servidor, com cópia explícita no build/pacote.
- funções compartilhadas pequenas em `src/commands/` quando CLI e web realmente usarem a mesma regra; não reescrever os comandos por conveniência da tela.

Frontend inicial: HTML/CSS e JavaScript modular, sem framework nem editor pesado como requisito. Visualização de código em texto escapado. Validar o processo de build/empacotamento antes de fixar caminhos de assets.

Entrada proposta: `fluigctl ui [pasta]`, raiz padrão no cwd. Servidor em primeiro plano, abre navegador e encerra com Ctrl+C. Uma raiz imutável por contexto de projeto, substituída apenas pela abertura explícita de outra pasta. Não alterar o ciclo de vida dos visualizadores standalone.

## 5. Contratos e salvaguardas

### HTTP e conteúdo local

- Escutar apenas em `127.0.0.1`, porta dinâmica; não usar `0.0.0.0`.
- Token aleatório por sessão; autenticação em todas as APIs, validação estrita de Host/Origin, sem CORS permissivo, proteção contra CSRF e DNS rebinding. Definir o bootstrap do token sem vazá-lo em logs, referers ou assets externos.
- CSP restritiva e `Referrer-Policy: no-referrer`; sem analytics/CDN.
- Arquivos do projeto são dados, nunca conteúdo executável: não servir HTML/SVG/JS do projeto como aplicação, nem usar innerHTML com conteúdo desses arquivos.
- Schemas finitos, limites de payload, tamanho de arquivo, profundidade/listagem e histórico. Sem leitura de arquivos por path absoluto enviado pelo browser; a única exceção é a seleção explícita da pasta de projeto em `POST /api/context`, com confirmação humana na tela e revisão obrigatória.
- Árvore sob raiz canônica; rejeitar traversal, paths codificados maliciosos, symlinks que escapam e arquivos especiais. Validar também nomes vindos do servidor e de arquivos compactados.
- Não expor `.env`, chaves, `.vscode/servers.json`, metadados Git ou outros arquivos conhecidos de credenciais. Não prometer detectar todo segredo embutido em código-fonte comum. Binários e arquivos grandes recebem aviso, não decodificação arbitrária.
- A raiz limita os arquivos do projeto; a configuração global do usuário continua acessível somente pelos serviços específicos de servidores, nunca pelo navegador de arquivos.

### Servidores e produção

- DTO de servidor sem senha/cookie; senha nova é entrada de uso restrito, nunca devolvida. Nenhuma leitura de arquivos reais de credenciais durante implementação/testes.
- Validar credenciais e descoberta de companyId/userCode antes da persistência. Senha omitida conserva a credencial atual; edição conserva `prod` e a referência à senha, salvo alteração explicitamente autorizada.
- Evitar gravação parcial e perda de atualização concorrente: versões/hashes para recusar edição obsoleta e escrita serializada da configuração. Definir compensação se falhar o segundo arquivo de uma atualização de configuração+senha.
- A web pode cadastrar servidor como produção ou manter a classificação existente, mas não desmarcar produção. Renomear/editar não remove essa marca. Alias diferente para um endpoint já conhecido como produção não autoriza publicação web.
- Validar host/porta/protocolo com schema próprio, sem credenciais embutidas na URL; preservar controles de autenticação/TLS existentes.
- Não se promete descobrir se um host novo é produção: a marcação inicial correta é responsabilidade do usuário. Não construir um classificador de ambientes nesta entrega.
- Recarregar a configuração e conferir produção no momento da execução, não apenas na montagem da tela. Bloqueio no backend além do botão desabilitado.
- Para produção: dry-run de leitura pode ser apresentado; execução web é recusada. Gerar comando de terminal com argumentos escapados, sem senha/token e sem execução automática. O guard atual continua intacto.

### Importação/publicação

- Preparação gera resumo ligado a servidor, identidade/configuração, artefato, opções e estado dos arquivos. Confirmação usa ID opaco, de uso único, com expiração e limite de retenção; não aceita flags extras do browser.
- Invalidar preparação após edição do servidor, troca de alvo/opções ou alteração dos arquivos relevantes. Revalidar antes do efeito. Não substituir revisão humana por um segundo dry-run que silenciosamente aceite novas mudanças.
- Serializar operações de transferência nesta primeira entrega; clique duplo/retry não publica duas vezes. Consulta de status pode ser repetida; execução não é automaticamente repetida.
- Push: explicitar criar/atualizar, versão de formulário, liberação de processo e demais opções suportadas. Preservar avisos de documentId, novos campos, grupos, widgets Java e substituição da lista de eventos globais.
- Pull: conferir todos os destinos e listar novos/iguais/diferentes. Diferenças exigem confirmação específica de sobrescrita; arquivos só locais não são apagados. Uma confirmação não autoriza mudanças locais posteriores.
- Preferir separar aquisição do payload e aplicação local: conteúdo importado precisa corresponder ao resumo confirmado. Se uma releitura remota mudar a preparação, exigir nova confirmação.
- Para push, usar fonte estável ou recusar mudança durante a execução; escolher a menor adaptação que garanta que o conteúdo enviado seja o confirmado. Não confundir isso com o redesenho pendente do inspetor de formulário.
- Cancelar antes da execução é seguro; depois que o servidor recebeu uma escrita, não prometer rollback/cancelamento. Timeout ou perda de conexão pode ter resultado remoto incerto: informar e orientar verificação, sem retry automático.
- Mostrar estado real: preparado, aguardando confirmação, executando, concluído, falhou ou resultado incerto. WCM aceito não significa instalação finalizada.

## 6. Etapas incrementais

Cada etapa é um checkpoint verificável, não um commit/push automático.

### E0 — Baseline e contratos de reutilização

Registrar HEAD, status e hashes, separando alterações herdadas. Levantar assinaturas/opções reais por tipo. Cobrir os riscos de cadastro e cwd apontados acima. Definir DTOs mínimos e fixtures de catálogo/transferência. Congelar a matriz de capacidades e os limites de segurança.

Aceite: nenhum arquivo herdado alterado; escolhas de raiz, credenciais e contrato de transferência testáveis e documentadas.

### E1 — Servidor local, navegação e visualização

Implementar sessão/CLI, segurança HTTP, assets empacotados, árvore e visualização somente leitura. Estados vazio, binário, grande, proibido, removido e sem conexão. Sem endpoint de edição.

Aceite: iniciar em projeto temporário e abrir arquivos; testes de token/Host/Origin, traversal/symlink e conteúdo malicioso; encerramento limpa recursos. Conteúdo do projeto não executa no contexto do app.

### E1a — Extensão solicitada: diagramas interativos e editáveis

Substituir a imagem estática pelo mesmo visualizador/editor de `fluigctl diagram open`, sem reimplementar suas ferramentas. A navegação é imediata; as ações existentes de edição gravam no projeto local, inclusive scripts de service tasks quando aplicável. Manter histórico/conflitos e os padrões do CLI standalone.

Incorporar o editor em origem separada, sem acesso à credencial/DOM da aplicação principal. A abertura é autenticada, há somente um editor ativo por sessão, e troca de arquivo/encerramento libera seus recursos. Confinar diagrama e scripts auxiliares à raiz escolhida; revalidar caminhos antes das operações, inclusive após ler corpos assíncronos. Não expor escrita genérica, editor de formulários ou novas capacidades de publicação.

Aceite: navegador real demonstra zoom/seleção, edição local, desfazer/refazer e leitura externa atualizada; testes de origem/token, troca de sessão, symlinks no diagrama/scripts e fechamento tardio; comportamento standalone preservado. [webapp-local.md](webapp-local.md) descreve operação, limites e histórico.

### E2 — Cadastro e edição de servidores

Adicionar listagem, criação, edição e teste de conexão, mantendo cadastro global e segredos no backend. Extrair apenas regras compartilhadas necessárias; qualquer ajuste do TUI fica em checkpoint próprio, com testes antes/depois, nunca como reescrita ampla.

Aceite: credencial inválida não muda cadastro nem senha; edição não perde marca prod; concorrência não sobrescreve cadastro recente; respostas/logs não expõem segredo; web não consegue desmarcar produção.

Implementação E2: serviço `src/web/servers.ts`, revisão opaca dos dois arquivos, cliente existente com sinal de cancelamento/prazo, persistência serializada com lock cooperativo web e compensação da senha se falhar o cadastro. Sem renomeação/remoção nesta etapa. Resolução de senha somente ambiente/env próprio, sem consulta implícita ao VS Code. Não há atomicidade durável contra crash nem exclusão de escritores externos que não respeitam o lock. UI e HTTP usam confirmação/schema finito; testes e QA usam somente dados sintéticos. Limites e operação em [webapp-local.md](webapp-local.md).

### E3 — Catálogo remoto e preparação de importação

Listar/buscar por tipo e selecionar por identidade estável, nunca só por nome exibido. Adaptar raízes explicitamente. Apresentar destino e comparação local. Layout e helper ausente mostram a limitação; não instalam nada.

Aceite: todos os catálogos suportados testados, uma seleção por vez, erros de conexão/permissão distintos de catálogo vazio; preparar não escreve nem localmente nem no servidor.

**Primeiro incremento autorizado de E3 — datasets, com correção de navegação aprovada pelo usuário:** não há aba Catálogo. A atividade **Arquivos** continua como entrada única para os arquivos; um dataset local oferece **Comparar com servidor**, usando a **Conexão Fluig** do cabeçalho, destino explícito na área de revisão e comparação individual igual/diferente. Na migração U3, abrir a comparação não consulta o Fluig: **Consultar versão no Fluig** é a ação explícita de leitura, sem confirmação extra; publicações continuam exigindo confirmação em modal. A listagem CUSTOM é apenas uma verificação interna do identificador selecionado, sem uma segunda lista de datasets. Importação de itens ainda não locais passa por **Importar dataset…** no explorador de Arquivos, implementada no primeiro recorte de E4 abaixo; não há aba permanente de catálogo. Reutiliza SOAP `listCustom`, login/REST `loadDataset` e a normalização de comparação do CLI; não executa dataset. O destino segue `datasets/**/<id>.js`, recusando ambiguidades e buscas incompletas. Campos, paths e comandos arbitrários não são aceitos. A revisão dos arquivos de cadastro/senha é conferida antes e depois da rede; uma lista opaca por sessão expira em dez minutos. O código remoto não é retido como plano executável e a comparação não autoriza E4. Limites de rede/arquivos, recusas conservadoras e operação estão em [webapp-local.md](webapp-local.md). Formulários, processos, widgets, eventos e mecanismos ainda não foram implementados na interface: **este recorte não declara o aceite integral de E3**. Desenvolvimento e testes usam somente configurações temporárias, clientes falsos e Fluig sintético em loopback.

### E4 — Importação confirmada

Implementar confirmação normal e de sobrescrita, aplicação confinada e atualização da árvore. Rejeitar plano expirado/repetido, alterações locais e destinos inseguros. Definir e testar comportamento de falha de disco: não declarar atomicidade multi-arquivo se não houver compensação demonstrada.

Aceite: sucesso por tipo, conflito sem escrita silenciosa, arquivos só locais preservados; hostil remoto não escreve fora da raiz nem em áreas protegidas; sem efeitos remotos.

**Primeiro recorte autorizado de E4 — datasets CUSTOM:** ação contextual em Projeto, usando o servidor Fluig do cabeçalho. Catálogo de importação separado do comparador; buscar/selecionar prepara conteúdo remoto congelado e destino único existente ou `datasets/<id>.js`. Não aceita código/destino/flags arbitrários do browser. Revisão mostra diff e distingue criar, sobrescrever e identidade exata, sem confundir igualdade normalizada com bytes iguais. Modal autoriza ID opaco de uso único, com TTL de cinco minutos e nova validação após confirmação.

Aplicação revalida contexto/cadastro/env/raiz/destino/hash local, guarda backup privado local antes de sobrescrever e usa staging com fsync. Criação não sobrescreve arquivo surgido depois; atualização usa rename após última revalidação. No Linux usa descritor validado da pasta. Não há CAS/lock de editores externos, rollback automático ou transação durável contra crash; falhas podem deixar backup/staging/pasta vazia, sem prometer ausência total de resíduos. Recibo local permite recuperar resposta perdida/reload sem replay ou nova leitura do Fluig. Incerteza após escrita bloqueia importações no processo. A origem pode ser produção porque não há escrita/execução no Fluig.

Interfaces em `src/web/dataset-import.ts` e capacidade específica em `project.ts`, sem adaptar o executor CLI `aplicarPull` como escrita genérica. Alternativa rejeitada: chamar pull após confirmar, pois isso releria conteúdo/destino em vez de aplicar os bytes revisados. A alternativa escolhida reutiliza o leitor/catálogo com limites existentes e mantém confirmação/aplicação confinada num módulo próprio. Testes HTTP/domínio e cenários Firefox/Brave usam apenas clientes/projetos sintéticos. Operação, limites e testes em [webapp-local.md](webapp-local.md). Não declara aceite integral de E4, suporte aos demais tipos ou autorização para operações reais/commit/push.

### E5 — Publicação manual

Descobrir/classificar artefatos locais, formulário de opções por tipo, dry-run, confirmação e execução. Reutilizar funções de push e checagens existentes. Produção recebe comando de terminal, nunca execução web. Aplicar controle de duplicidade e resultados incertos.

Aceite: cada tipo suportado cobre preparar/executar/erro com servidor falso; dry-run não escreve; duas confirmações não duplicam envio; bytes e alvo correspondem à confirmação; edição de cadastro ou promoção a prod revoga autorização.

**Primeiro recorte de E5 autorizado antes de E4 — datasets existentes:** botão contextual **Exportar para servidor**, usando o contexto ativo. Preparação somente leitura retém fonte/descrição remotas, código local e revisões; confirmação usa ID opaco de uso único e validade de cinco minutos. A execução prepara o escritor SOAP antes da última releitura remota, revalida arquivo/configuração/produção, guarda cópia privada anterior e só então envia o conteúdo congelado. Código e descrição são conferidos sem executar dataset. Erro após despacho é incerto e bloqueia novas exportações neste processo, inclusive após troca de projeto; perda de resposta recupera apenas o recibo, sem replay. Produção/aliases são recusados antes de resolver senha ou consultar o destino e recebem comandos de terminal para o humano. Não cria dataset, não importa nem publica outros tipos. A API do Fluig não tem CAS: não há garantia contra outro publicador entre última leitura e escrita. Operação/limites/testes em [webapp-local.md](webapp-local.md). Não declara aceite integral de E5 nem autorização para publicação/teste real, commit ou push automático.

### E6 — Validação integrada, revisão e documentação

Executar typecheck, build, testes focados e suíte completa; comparar falhas com baseline quando necessário, sem presumir preexistência. Testar pacote/árvore isolada com manifests commitados. Revisão independente Standards/Spec e revisão explícita da superfície de arquivos/credenciais/produção.

Exercitar no navegador: navegação por teclado, formulários, confirmação, conflito, erro de rede e bloqueio de produção. Clientes falsos/fixtures são padrão; testes com servidores reais somente com autorização específica e artefatos de teste escolhidos pelo usuário. Não publicar nem cadastrar servidores reais como efeito de teste automático.

Documentar comando de abertura/encerramento, artefatos suportados e limitações. Relatório distingue código implementado, testes automatizados, QA de browser e validação real; não inferir uma evidência da outra.

## 7. Critérios de aceite finais

1. Webapp inicia limitado a um projeto, sem expor interface de rede pública.
2. Usuário navega e visualiza código sem editá-lo ou executá-lo.
3. Usuário cadastra/edita/testa servidores usando o cadastro existente, sem vazamento ou perda silenciosa de credenciais.
4. Catálogo permite buscar e importar individualmente todos os tipos que o CLI consegue importar.
5. Importação mostra destino/conflitos e não sobrescreve sem confirmação específica.
6. Publicação individual de todos os tipos suportados passa por dry-run e confirmação; opções e avisos de cada tipo permanecem explícitos.
7. Produção é bloqueada no backend web; comando manual preserva guard de terminal; edição/alias não desmarca proteção conhecida.
8. Requisições inválidas, obsoletas, duplicadas ou fora da raiz não produzem efeitos.
9. Testes e revisão independentes não indicam regressão atribuível ao recorte; falhas externas são registradas com evidência.
10. CLI, visualizadores existentes, baseline não commitado e estado Atlas permanecem preservados.

## Revisão unificada de datasets e modais — refinamento aprovado

O usuário aprovou unificar comparação/exportação em uma área de revisão, com menos texto permanente, detalhes recolhidos, diff em destaque, ações no rodapé e etapas **Preparar → Revisar → Publicar**. Comparar com servidor inicia consulta com um clique; preparar é somente leitura e não tem modal adicional. Publicar exige modal próprio com destino e conteúdo revisados, preservando uso único/TTL, conferência remota, bloqueio de produção e recuperação sem replay. A passagem da comparação para exportação faz nova preparação; não transforma a prévia somente leitura em autorização de escrita.

As confirmações da interface principal (publicação, teste/save de servidor, troca de projeto e descarte de rascunhos, inclusive do editor incorporado) passam a usar modais HTML estilizados, com cancelamento por Escape, foco inicial seguro e retorno de foco. Não há `alert`/`confirm` nesse frontend. O aviso de saída de aba com pendências permanece nativo por limitação do navegador; `diagram open` standalone não foi alterado. A confirmação assíncrona revalida seleção/validade antes de agir. Não amplia escopo de publicação nem autoriza chamadas reais, commit ou push.

## Refinamento de UI/UX — escopo confirmado

Após o commit de E2, o usuário aprovou reorganizar as áreas Projeto/Servidores, melhorar aproveitamento da tela, formulários, feedback, estados vazios/carregamento, teclado e telas menores. O editor existente e as salvaguardas continuam intactos, sem novas funcionalidades de transferência. Trocar de área apenas oculta o painel: preserva iframe, rascunhos e gravações em andamento. A lista é atualizada por leitura após save confirmado, sem retry de escrita; falha de confirmação é apresentada como resultado incerto. Testes versionados em `test/web-ui.test.ts` rodam em Firefox somente quando explicitamente habilitados. Operação e limites continuam em [webapp-local.md](webapp-local.md).

## Contexto global de trabalho — extensão aprovada

O usuário aprovou manter o webapp com **um projeto e um servidor opcional ativos por vez**, selecionados no topo. Até 12 projetos recentes ficam disponíveis somente nesta sessão; abrir outra pasta exige caminho absoluto explícito e confirmação, sem varrer workspaces nem gravar preferências. Trocar projeto limpa arquivo/comparação, revoga o editor antigo e desmarca o servidor. Trocar servidor preserva o editor e seus campos, mas invalida comparações; selecionar não faz login nem persiste configuração. A área Servidores continua global e conserva seus rascunhos.

O backend vincula as APIs de projeto à revisão opaca do contexto. Trocas durante consultas são recusadas, versões antigas não leem a nova raiz e seleções com resposta perdida não são repetidas automaticamente. Reabrir a mesma pasta cria nova identidade de projeto e limpa a tela, evitando conservar um iframe revogado. Configuração inválida não bloqueia a exploração local. Todas as abas do processo compartilham o contexto: não há editor/workspace independente por aba. Operação, compatibilidade inicial de chamadas sem revisão e testes estão em [webapp-local.md](webapp-local.md). Importação, demais tipos de publicação e demais tipos de E3 continuam separados.

## Extensão RM e consolidação autorizada

Os commits `efad912`, `6468609` e `1faf7ee` adicionaram cadastro RM separado, CLI de sentenças e área **Consultas RM**, além das seções Fluig/RM em Servidores. Isso não reintroduz Catálogo Fluig: a comparação/exportação de datasets continua contextual em Projeto. O RM pode criar/atualizar sentenças fora de produção, mas não executa SQL, importa arquivos pela web ou amplia a publicação Fluig.

Após a inspeção, o usuário autorizou consolidar essa integração antes de ampliar capacidades:

- Invalidar catálogo/detalhe/diff/preparação ao mudar RM ou contexto; trocar/reabrir projeto também desmarca RM. Respostas atrasadas de metadados/listagem/leitura/preparação não podem repor seleção antiga. Revisão de contexto nova revoga o plano RM no backend, preservando recibos.
- Revalidar seleção, revisão e prazo **depois** do modal. Uma confirmação aberta não autoriza plano invalidado, expirado ou redirecionado.
- Separar recibo da revisão; conservar destino original mesmo após mudar projeto/RM. Antes do POST, persistir apenas identidade da operação ligada à sessão da aba. Recuperar por status local após resposta perdida/reload, sem retry de escrita nem releitura remota automática.
- Distinguir status pendente (`executing`, preparação sem confirmação e falha de status) de estados terminais. Resultado incerto bloqueia envios RM no processo; reload ou troca de projeto não liberam esse bloqueio. Não há journal durável, cancelamento pós-despacho ou garantia CAS.
- Atualizar navegação para três áreas/dois tipos de servidor; testar cenário RM em Firefox e Brave instalados com clientes falsos. Preservar modais estilizados e a exceção nativa de `beforeunload`.
- Sanitizar também falhas SOAP classificadas pelo CLI: código de erro conhecido não autoriza devolver texto bruto do servidor. Atualizar documentação distinguindo RM/Fluig e seus limites.

Evidências locais em `.tmp/webapp-rm-consolidation/`; operação, APIs e testes em [webapp-local.md](webapp-local.md). Esse incremento não é aceite integral de E3/E5/E6 nem uma auditoria de acessibilidade/segurança ou validação contra servidor real.

## Fechamento U6 — validação e documentação do workbench

A migração visual U2–U5 (shell, Arquivos/Fluig, RM/Conexões e Operações) foi validada com fixtures sintéticas. O fechamento U6 de 2026-11-04 executou, sem alterar fontes de produto, assets, domínio, testes, dependências ou configurações reais:

- snapshot isolado copiado do workspace sem o `dist` do checkout, com typecheck/build aprovados;
- `npm pack` e instalação offline do tarball em prefixo limpo, sem scripts, audit ou fund;
- execução de testes focados e novas suítes de UI a partir do pacote instalado, com Firefox 158 e Brave já instalados (a suíte `web-workbench-ui` tem apenas adaptador Firefox);
- conferência de que `/workbench.js`, `/operations.js` e `/import.js` são servidos pelo pacote instalado e de que o guard de produção do CLI permanece intacto;
- suíte completa no snapshot isolado: **933 testes, 918 aprovados, 2 falhas conhecidas de diagramas e 13 ignorados**, sem falha nova atribuída a U2–U5.

O workbench permanece com **um workspace e uma Conexão Fluig opcional**, atividades **Arquivos/Integrações/Conexões**, comparador com consulta remota explícita, distinção entre identidade exata e igualdade normalizada, e **Operações** mostrando somente o último recibo retido em memória por domínio. Preparação não é chamada de envio; recuperação após perda de resposta usa apenas status local, sem replay; alvo desconhecido aparece como indisponível, nunca como a conexão selecionada no momento. Não há histórico durável, fila, cancelamento pós-despacho, lock global, edição livre de código, execução de SQL, publicação web em produção, novos comandos ou executor genérico.

Evidências, comandos, contagens, hashes do snapshot/pacote e limitações ficam em `.tmp/workbench-migration/u6/`, com o artefato final em `final-clean/` e o anterior preservado como histórico. A migração local foi entregue validada; este fechamento não declara aceite integral de E3/E4/E5/E6, WCAG ou validação em servidor real.

## 8. Próxima ação

A migração local U2–U5 foi entregue validada e a validação de U6 está registrada, com os limites residuais em [webapp-local.md](webapp-local.md). Os commits autorizados `332169c` (U2/U3) e `582cde9` (U4) cobrem parte dessa migração; U5, U6 e o ajuste de ajuda do CLI seguem sem commit, sem push. Depois, delimitar o próximo tipo de artefato com o usuário, sem declarar E3/E4/E5 completos. Criação de datasets no servidor Fluig, demais tipos de transferência e revisão independente E6 continuam pendentes; não reintroduzir uma aba Catálogo independente. A autorização de implementação não autoriza testes/publicações reais, mudanças em configurações reais ou push automático. O que resta de U5/U6 deve permanecer incremento distinguível.
