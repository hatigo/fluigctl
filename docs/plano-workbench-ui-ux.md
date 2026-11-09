# fluigctl — reestruturação da experiência de desenvolvimento

Status: direção visual aprovada pelo usuário (protótipo D, combinação A+C, com comparação revisada). A migração incremental U2–U5 foi implementada e validada com fixtures sintéticas: U2 (estrutura), U3 (Arquivos/Fluig), U4 (RM/conexões) e U5 (Operações comuns). Os commits `332169c` (importação de datasets e tarefas Fluig centradas no workspace, recortes U2/U3) e `582cde9` (tarefas RM e retorno de conexões, U4) foram feitos com autorização do usuário; U5, U6 e o ajuste de ajuda do CLI seguem sem commit, e não houve push. U6 executou a validação final disponível: typecheck/build em snapshot isolado, pacote tarball limpo instalado offline, testes focados e novos cenários de navegador em Firefox e, nas suítes com adaptador, em Brave, além da atualização desta documentação. A migração local foi entregue validada, com limites residuais explícitos. Isso **não** é certificação WCAG, auditoria independente de segurança nem validação contra servidores Fluig/RM reais. As capacidades de produto continuam parciais: o aceite integral de E3/E4/E5 e o restante de E5/E6 seguem pendentes.

## 1. Direção confirmada

O usuário começa abrindo o workspace do projeto. A partir dele explora arquivos, importa/exporta artefatos e trabalha com Fluig e integrações como RM. Futuramente editará arquivos e usará mais ferramentas de teste. O produto deve servir tanto a pessoas pela UI quanto a agentes pelo CLI, reutilizando serviços e regras de domínio.

Nesta proposta, **workspace** é a pasta de projeto ativa no processo atual. Não significa múltiplas raízes, associação persistente a servidores ou descoberta automática de projetos.

Objetivo: transformar a aplicação num ambiente de trabalho coerente, não numa coleção crescente de formulários. Priorizar uso diário em desktop, teclado, continuidade do trabalho e identificação inequívoca do alvo das ações.

## 2. Diagnóstico da estrutura atual

Registro do estado **anterior à migração U2–U5** (mantido como justificativa; a estrutura atual está descrita em [webapp-local.md](webapp-local.md)). Observado em `src/web/assets/index.html`, `app.js`, `rm.js`, `import.js` e `src/web/context.ts`:

- Projeto, Consultas RM e Servidores ocupam o mesmo nível, embora representem arquivo local, ferramenta de integração e configuração global.
- O cabeçalho chama o destino Fluig de “Servidor ativo”, mas RM tem seleção própria. Há texto explicando a navegação porque a estrutura não se explica suficientemente.
- A importação está acima do arquivo no mesmo painel; comparação/exportação aparecem abaixo. Mais de uma tarefa disputa o espaço central e pode produzir uma longa página.
- Contexto, instruções, operação, erro e recibo aparecem em lugares diferentes, dificultando perceber o que está ativo e onde continuar.
- Há bons contratos de segurança e recuperação, mas a apresentação depende de vários estados booleanos e chamadas cruzadas entre módulos. Mudar navegação não deve enfraquecer esses contratos.
- A aplicação mantém um editor de diagrama por sessão. Não assumir múltiplos documentos/editores independentes só porque uma proposta visual usa abas.

Esses pontos são análise da implementação, não resultados de uma pesquisa de usabilidade com usuários.

## 3. Alternativas de organização

### A — Páginas por produto/capacidade

Menu com Projeto, Datasets, Processos, Formulários, RM, Transferências e Servidores.

Vantagens: cada página pode ser implementada isoladamente; localização direta para quem já conhece o tipo de artefato.

Desvantagens: fragmenta o mesmo projeto em várias telas, duplica seletores e listas, incentiva uma página nova para cada feature e exige sair do arquivo para trabalhar nele. Reproduz parte do problema atual.

### B — Ambiente centrado no workspace (recomendado)

Estrutura persistente com navegação lateral, explorador/ferramentas contextuais, superfície central para a tarefa ativa e área de operações. Conexões ficam numa área de gerenciamento separada, sem perder o workspace aberto.

Vantagens: arquivos e ferramentas compartilham o contexto; comparação e transferência são tarefas com começo/fim; acomoda edição futura sem nova navegação geral.

Custo: requer explicitar estado e ciclo de vida de tarefas, distinguindo ocultar, fechar, invalidar preparação e cancelar. A migração deve ser incremental e testada.

**Escolha proposta: B.** Não copiar toda uma IDE nem introduzir terminal, sistema de plugins ou editor de código nesta entrega.

## 4. Estrutura visual proposta

```text
┌ fluigctl  /  Workspace: projeto ▾                Sessão local ┐
│ Atividades │ Painel lateral        │ Área de trabalho         │
│            │                       │                         │
│ Arquivos   │ Explorador            │ Caminho / título         │
│ Integrações│                       │ Ações do contexto       │
│            │ pastas e arquivos     │                         │
│            │                       │ Arquivo OU diagrama OU  │
│            │ Importar do Fluig…    │ comparação OU revisão   │
│            │                       │                         │
│ Conexões   │                       ├─────────────────────────│
│            │                       │ Operações da sessão ▴   │
└ Workspace / tipo de conteúdo / estado da tarefa ─────────────┘
```

### Workspace

- Nome visível; caminho completo acessível pelo seletor, sem ocupar permanentemente uma faixa extensa.
- Seletor oferece pastas recentes da sessão e Abrir pasta. Preservar confirmação, revogação de editor e limpeza de destinos ao trocar/reabrir projeto.
- Sem servidor selecionado é um estado válido para trabalho local.
- Não restaurar silenciosamente credenciais, autorização de escrita ou destino de outro workspace.

### Navegação de atividades

- **Arquivos:** árvore real do projeto e ações contextuais. Importar do Fluig é entrada dessa área, não um catálogo permanente.
- **Integrações:** nesta entrega contém RM → Consultas SQL. Futuras integrações entram quando houver capacidade real, sem itens “em breve”.
- **Conexões:** gerenciamento global, separado das atividades do projeto; grupos Fluig e RM, formulários e rascunhos preservados.
- **Operações:** acesso persistente ao andamento e aos recibos disponíveis; não uma área concorrente de navegação de arquivos.

Navegação com rótulos, não somente ícones. Painel lateral recolhível. Em telas estreitas, alternar painéis sem empilhar toda a aplicação numa página ou esconder ações essenciais.

### Área de trabalho

Uma tarefa principal visível de cada vez:

- Arquivo local com caminho, tipo, estado e ações compatíveis.
- Diagrama no editor existente, preservando isolamento e ciclo de vida.
- Comparação somente leitura.
- Importação: selecionar → revisar → aplicar localmente → resultado.
- Exportação: preparar → revisar → publicar → resultado.
- Consulta RM com sua revisão e publicação específicas.
- Gerenciamento de conexões, quando solicitado.

**Voltar ao arquivo** deve ser uma ação explícita. Trocar atividade não deve destruir o editor nem perder rascunhos. Fechar uma revisão descarta autorização não usada; não cancela envio já despachado.

Documentos de texto agora têm abas com rascunho e modo de edição independentes; trocar de aba não descarta trabalho. O editor de diagramas continua sendo **um único editor ativo por sessão** e as abas de texto ficam ocultas, sem descarte, enquanto ele está aberto. Não apresentar abas de diagramas independentes.

## 5. Contexto e vocabulário

| Conceito | Uso na interface |
| --- | --- |
| Workspace | Pasta local ativa |
| Conexão | Cadastro global Fluig ou RM |
| Origem | De onde o conteúdo será lido |
| Destino | Onde haverá a alteração |
| Revisão | Conteúdo/identidade preparados, ainda sem escrita |
| Operação | Aplicação iniciada com autorização específica |
| Resultado | Recibo do que ocorreu, independente da revisão atual |

Não usar “Servidor ativo” sem indicar o sistema. A seleção Fluig pode ser conservada na sessão para as próximas ações Fluig, mas deve aparecer no contexto da ferramenta como **Conexão Fluig**. RM tem **Conexão RM**, independente. Não colocar um seletor de todas as tecnologias no cabeçalho como se fosse um destino universal.

Revisões e confirmações sempre mostram nomes e endereços suficientes para distinguir:

- Importação: `Fluig / conexão / dataset → Workspace / caminho`.
- Exportação: `Workspace / caminho → Fluig / conexão / dataset`.
- RM: `Workspace / sentença → RM / conexão / código`.

Produção é textual e visual. “Não marcado como produção” não vira “Homologação”. Nenhum seletor faz login, consulta remota ou associação persistente por conta própria.

## 6. Fluxos cotidianos

### Explorar e comparar

1. Abrir workspace e navegar na árvore.
2. Abrir dataset: código somente leitura e ações compatíveis, sem formulários de transferência expostos.
3. Comparar com Fluig: mostrar conexão de origem e comparação como tarefa central.
4. Voltar ao arquivo ou iniciar nova preparação de publicação. A comparação não autoriza escrita.

### Importar

1. Arquivos → Importar do Fluig.
2. Selecionar conexão, consultar explicitamente e buscar dataset.
3. Selecionar item: revisão com caminho local, diff e criar/sobrescrever/idêntico.
4. Confirmar por modal específico; mostrar resultado e oferecer abrir/reler arquivo.
5. Fechar fluxo volta ao trabalho anterior; resultado continua acessível enquanto retido pela sessão.

### Exportar

1. A partir do arquivo, Publicar no Fluig.
2. Preparar para a conexão identificada.
3. Revisar diff, descrição e validade; uma ação principal por etapa.
4. Confirmar publicação, acompanhar e consultar resultado.
5. Em produção: orientar execução pessoal no terminal, sem executor web.

### Trabalhar com RM

1. Integrações → RM → Consultas SQL.
2. Conexão RM e arquivos locais ficam no contexto dessa ferramenta, sem confusão com Fluig.
3. Consulta remota explícita; seleção abre detalhe/revisão no centro.
4. Criação/atualização usa padrão visual comum, preservando as diferenças de domínio do RM.
5. Publicar sentença não executa SQL; não apresentar botão de teste ainda inexistente.

### Gerenciar conexões

Abrir Conexões sem fechar arquivo/diagrama. Cadastrar/testar/salvar conserva confirmação e segurança atuais. Voltar restaura o trabalho anterior. Editar cadastro não seleciona destino automaticamente.

## 6.1 O que está implementado hoje

O shell atual usa as atividades **Arquivos**, **Integrações** e **Conexões**, com um workspace e uma **Conexão Fluig** opcional no cabeçalho, resumo de contexto e tema somente em memória. **Arquivos** concentra explorador, código com edição local explícita, editor nativo de diagramas e as tarefas centrais de comparação, importação e exportação. **Integrações** contém RM → Consultas SQL, com uma tarefa central por vez. **Conexões** contém os cadastros globais Fluig/RM e oferece retorno explícito ao trabalho anterior.

A edição de código é local e explícita: **Editar** abre o texto, **Salvar** (ou Ctrl+S) grava com conferência de revisão, limite de 512 KiB e cópia privada anterior; não há autosave, execução, publicação ou terminal. A comparação abre uma tarefa sem consultar o Fluig; **Consultar versão no Fluig** é a ação explícita que inicia a leitura remota. A tela distingue identidade exata de igualdade normalizada do CLI e não transforma a prévia somente leitura em autorização de escrita. Importação e exportação mantêm preparações, modais e recibos próprios. **Operações** abre uma gaveta somente de apresentação com o último recibo retido em memória por domínio; preparação sem confirmação de despacho não é chamada de envio, e recuperação após perda de resposta usa apenas status local, sem replay nem nova leitura remota. Quando só a identidade da operação sobreviveu, o alvo aparece como indisponível, nunca como a conexão atualmente selecionada.

Limites atuais: um único recibo retido por domínio, sem histórico durável, fila, cancelamento pós-despacho ou lock global; há edição local explícita de arquivos de texto em abas, mas não execução de código, execução de SQL, publicação de produção pela web, novos comandos ou executor genérico. O editor de diagramas continua sendo um único editor ativo por sessão. Servidores reais não foram usados na validação.

## 7. Operações e estados difíceis

Área compacta, expansível, com domínio, ação, alvo e estado. Erros aparecem também na tarefa que os originou, não apenas em notificações temporárias.

- Preparação: atividade somente leitura; não chamar de envio.
- Em andamento: mostrar estágio real, sem porcentagem inventada.
- Conferido: dizer o que foi conferido, não afirmar execução correta de código.
- Falha anterior ao efeito: permitir nova preparação quando o serviço autorizar.
- Sem confirmação: consultar recibo; não disponibilizar “tentar novamente” que repita escrita.
- Incerto: aviso persistente, alvo original e bloqueio correspondente.
- Plano expirado ou contexto alterado: revisão inválida, ação de preparar novamente; modal antigo não autoriza.
- Sessão/recibo indisponível: orientar conferência do alvo; não inventar histórico.

**Limite atual:** serviços mantêm recibos limitados em memória, não histórico durável. A primeira UI deve representar os recibos realmente disponíveis, não prometer uma lista completa persistente. Ampliar retenção, fila, cancelamento e histórico é trabalho separado com contrato próprio.

O backend continua sendo autoridade para permissões, produção, revisões, TTL e efeitos. Um indicador visual global não cria um novo lock que contradiga os bloqueios por domínio existentes.

## 8. Organização técnica

Preservar HTTP local autenticado, APIs finitas, clientes, serviços de domínio e guard de produção. UI e CLI são adapters de entrada, não dependem um do outro via shell.

Módulos propostos, criados apenas quando a extração estiver justificada:

- **Estrutura de navegação:** workspace, atividade selecionada, painel lateral e tarefa central.
- **Documentos:** identidade do arquivo aberto e adaptação ao ciclo de vida do editor existente; leitura hoje, edição futuramente.
- **Fluxos por capacidade:** importação/exportação/consultas RM mantêm suas regras e estado; compartilham apresentação de destino, diff, etapas e resultado quando os contratos forem realmente iguais.
- **Conexões:** cadastro/teste, rascunhos e revisão, separado de seleção de origem/destino.
- **Operações:** apresentação dos recibos e ações de recuperação suportadas, sem replay.
- **Componentes de apresentação:** modal, mensagens, badges, seleção de conexão, diff e layout responsivo.

Call site desejado: a navegação abre uma tarefa identificada por tipo/artefato; o módulo da capacidade controla preparar/aplicar/recuperar e notifica estados. A estrutura não escreve campos DOM internos de outra capacidade para bloquear/desbloquear botões.

Seam externa já existente: leitores/publicadores injetados para rede, filesystem real temporário nos testes. Não criar registro genérico de plugins, barramento global ou executor universal de comandos.

Não escolher framework/editor pesado por antecipação. Primeiro validar interações; decidir ferramentas apenas se houver benefício concreto. Separar extrações sem mudança de comportamento das alterações visuais/funcionais para facilitar revisão.

## 9. Etapas e checkpoints

### U0 — Baseline e mapa de capacidades

- Registrar hashes/diffs do estado atual; distinguir consolidação RM, importação e trabalho herdado.
- Inventariar ações, estados, rascunhos, bloqueios, atalhos e contratos atuais.
- Identificar quais capacidades já compartilham serviços com CLI e quais têm orquestração específica; não prometer paridade inexistente.
- Sem commit automático; se autorizado depois, manter incrementos separáveis.

Aceite: nenhuma mudança funcional; mapa de regressões e limites explícito.

### U1 — Protótipo navegável isolado

Dados fictícios, sem endpoints reais, senhas, publicação ou escrita em projeto. Simular seis jornadas: abrir arquivo/comparar; importar/sobrescrever; exportar; consultar/publicar RM; editar conexão e voltar; recuperar resultado perdido/incerto.

Mostrar desktop e tela estreita, estados vazios/carregamento/erro/produção. Edição de texto não é simulada como capacidade já disponível. Todas as operações fictícias claramente identificadas.

**Checkpoint humano:** validar organização e termos antes de substituir a interface. O protótipo testa a hipótese de navegação, não segurança de backend.

### U2 — Extrações e estrutura da aplicação (implementado em recorte local)

Extrair coordenação da navegação e interfaces mínimas das capacidades, preservando comportamento. Depois introduzir estrutura visual, seletor de workspace e navegação, sem remover funcionalidades existentes.

Aceite: testes atuais de domínio continuam passando; rascunhos/editor não se perdem ao navegar; nenhum acesso remoto implícito.

### U3 — Arquivos e transferências Fluig (implementado em recorte local)

Migrar visualização/diagrama, comparação, importação e exportação para tarefas centrais. Compartilhar apresentação onde couber; preservar preparações independentes, bytes revisados e recibos.

Aceite: nenhuma pilha de revisões sob o arquivo; alvo/direção visíveis; cancelamento, conflito, expiração, produção e recuperação sem replay testados.

### U4 — RM e conexões (implementado em recorte local)

Migrar consultas RM e cadastros globais. Remover a aparência de produto separado sem misturar identidades Fluig/RM. Preservar rascunhos, senhas apagadas, validação antes de salvar e proteção de produção.

Aceite: alternar arquivo → RM → conexões → arquivo mantém trabalho; publicação não muda de alvo por navegação ou resposta tardia.

### U5 — Operações e consistência (implementado em recorte local)

Apresentar recibos existentes em superfície comum, sem mudar suas garantias de retenção/recuperação. Padronizar verbos, estados, erros, foco, densidade e detalhes técnicos progressivos.

Aceite: resultado perdido/incerto tem entrada visível e não exige reenviar; destino original permanece identificável.

### U6 — Validação e documentação (recorte local executado)

- Typecheck/build, testes focados e regressões de domínio.
- Firefox e Brave instalados, somente fixtures sintéticas; teclado e telas estreitas.
- Pacote instalado independente dos fontes do checkout.
- Suíte completa comparada ao baseline, documentando as duas falhas conhecidas de diagramas se persistirem.
- Revisão Standards e Spec separadas; revisão independente somente se realmente realizada.
- Atualizar operação/documentação. Sem alegar certificação WCAG ou validação em servidores reais.

Execução em 2026-11-04, sem alterar fontes de produto, assets, domínio, testes ou dependências: snapshot isolado copiado do workspace (sem `dist` do checkout), typecheck/build aprovados, tarball `fluigctl-0.1.0.tgz` instalado offline em prefixo limpo e testes focados executados a partir do pacote instalado. A suíte completa no snapshot isolado teve **933 testes, 918 aprovados, 2 falhas conhecidas de diagramas e 13 ignorados**; os novos cenários de navegador passaram em Firefox 158 e, nas suítes com adaptador Brave, também em Brave (a suíte `web-workbench-ui` tem apenas adaptador Firefox). As duas falhas (`diagram-layout` do acervo e `diagram-visual` de fidelidade) são as mesmas já registradas e não foram corrigidas nem mascaradas. Evidências, comandos, hashes e limitações da validação final em [`final-clean/report.md`](../.tmp/workbench-migration/u6/final-clean/report.md); o artefato/relatório anteriores ficam em [`historical`](../.tmp/workbench-migration/u6/historical/).

Esse recorte valida o que foi executado com fixtures; não declara aceite integral das capacidades de produto, WCAG, revisão independente ou operação contra servidor real.

## 10. Critérios de sucesso

- É possível abrir workspace e arquivo sem escolher servidor ou fazer login.
- Explorar, comparar, importar e publicar não exige entender a estrutura interna das APIs.
- Uma tarefa central e uma ação principal por etapa; nenhum resultado essencial enterrado sob outro fluxo.
- Antes de confirmar, o usuário consegue identificar origem, destino, arquivo/artefato e efeito da ação.
- Cancelar não grava; navegar não equivale a cancelar; fechar revisão não repete nem apaga operação iniciada.
- Fluig e RM são distinguíveis sem depender de texto de ajuda explicando qual seletor vale para qual tela.
- Conexões globais e contexto do workspace não são confundidos; rascunhos e diagrama sobrevivem à navegação permitida.
- Teclado, foco, mensagens e layout estreito são verificados em navegador real; sem confirmações nativas exceto beforeunload.
- Nenhuma capacidade atual desaparece; novas capacidades podem ocupar o padrão de tarefa sem nova aba principal por artefato.
- Nenhuma regra crítica reside apenas em botão desabilitado; contratos de CLI/backend continuam preservados.

## 11. Fora desta entrega

Edição livre de arquivos, editor de código, múltiplos projetos/raízes, múltiplos editores de diagrama, Git integrado, terminal web, execução de agentes pelo navegador, plugins, novas consultas/testes remotos, outras publicações, histórico durável, fila de tarefas, Electron, mudanças no Atlas e configurações reais.

Preparar a estrutura para essas possibilidades não significa implementá-las nem exibir botões desabilitados para todas elas.

## Próximo checkpoint

O recorte U2–U5 e a validação de U6 estão documentados, com a migração local entregue validada e os limites residuais registrados em [webapp-local.md](webapp-local.md). Os commits autorizados `332169c` e `582cde9` cobrem U2–U4; U5, U6 e o ajuste de ajuda do CLI seguem sem commit. Não houve push nem autorização para publicar, testar contra servidores reais ou alterar configurações reais.
