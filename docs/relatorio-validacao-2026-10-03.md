# Relatório de validação — fluigctl, 03/10/2026

Branch `feat/push-widget`, HEAD `01522b8`, PR [#1](https://github.com/hatigo/fluigctl/pull/1)
aberto para a `main` (29 commits; o PR aponta para o mesmo HEAD). Revalidado do
zero ao fim do dia, depois do reinício da máquina.

## Resumo

| | antes desta sessão | agora |
|---|---|---|
| Testes (`npm test`, sem rede) | 302 | **313, todos passando** |
| `npm run typecheck` | ok | ok |
| `.process` reais que convertem sem recusa | 369 / 475 | **435 / 475** |
| Gabaritos do Studio batendo em todos os filhos | 68 / 72 | **67 / 71** (ver "Corpus") |
| Filho 5 do ecm30 comparado pelo harness | não | sim, 71 / 71 |
| Mapeamentos conferidos no HML | fase 3 | + 7 cortes (8 a 14) |

Nenhuma regressão: a mudança nos gabaritos vem do corpus, não do código.

## 1. Validação refeita agora

### Testes e tipos

- `npm run typecheck`: sai com 0.
- `npm test`: 313 testes, 313 passam, 0 falham, 0 pulados (1,4 s).

### Harness diferencial (`npm run diff-diagramas -- ~/fluig/workspaces <corpus>`)

109 pares `.process`/`.ecm30.xml`, nenhum ilegível.

- **Gabaritos: 71, dos quais 67 batem em todos os filhos comparados.** Por filho:
  0=71 1=70 2=68 3=70 4=71 5=71 7=71 8=69 9=71 10=71 11=69 12=70 13=71 14=71
  15=71 16=71 17=71 18=71 19=71.
- Os 4 que não batem são os mesmos já documentados no plano, sem regra derivável:
  `messageData` (1), diagrama inteiro deslocado depois do export (2) e um com
  configuração e condição vazias onde o conversor segue a maioria (1).
- Filhos por atributo (gabaritos com o atributo): 7 e 13 em 2/2, 14 em 16/16,
  17 em 6/6, 18 em 2/2.
- "Mesma versão" (links a mais no ecm30): 14 pares, 12 batem inteiros.

**Corpus.** Na medição anterior eram 72 gabaritos e 68 batendo. A diferença é um
único par: `fluigCetencoMinutas/validacao_minutas`. No alinhamento de branches
(item de segurança, abaixo) o worktree avançou dois commits que já estavam no
remoto; neles o `.process` foi para a versão 3 e o `.ecm30.xml` só para a 2. O par
deixou de ser "gabarito" (versões iguais) e virou "antigo". O código não mudou
entre as duas medições.

### Conversão de todos os `.process`

435 de 475 convertem sem recusa. Os 40 restantes têm motivos de 1 a 9 arquivos
cada e nenhum tem par do Studio para conferir: subprocesso ad hoc (101),
banco de dados, `BpmnGroup`, gateway 121, tarefa de e-mail (`messageData`),
`scriptFileName` de outro processo, `appsConfiguration` na tarefa 81, atribuição
por Usuário ou "Associado" em caminho de gateway, `expression` no fluxo,
`activeProcess`, propriedades estendidas no gateway, o fluxo sem origem das 5
cópias do `cotacao` da Cetenco e 2 arquivos que não são XML válido (um deles
com marcador de conflito do git).

### Imagem gerada contra o Studio

- Marcas de evento: 405 iguais ao `.processimage.svg` do Studio; as 8 diferentes
  são de um único SVG que desenha cada evento duas vezes.
- Posição dos ícones de tarefa: 420 de 427 iguais; as 7 restantes são de SVGs do
  Studio desatualizados em relação ao `.process`.

### Servidor e CLI

- `fluigctl server test cetenco-hml`: login ok, ping ok, Integracao.Fluig,
  companyId 1.
- `fluigctl push diagram` do processo de teste em `--dry-run`: converte, 1 script,
  imagem gerada. O XML é idêntico ao publicado na versão 18.
- O `.process` do processo de teste abre no Eclipse (Fluig Studio), conferido por
  você. Antes disso uma checagem de consistência do Graphiti achou e corrigiu uma
  referência quebrada no `pictogramLinks` causada pela minha edição; depois da
  correção, todas as referências resolvem (8 conexões, 19 formas, 19 links).

## 2. O que mudou nesta sessão

### Conversor (`push diagram`) — cortes 8 a 14 do plano

Nenhum destes tem par do Studio. A regra veio do Studio decompilado
(fluig-agentic-development) e cada uma foi publicada numa versão própria do
`teste_fluigctl` no HML, conferida no export e, quando muda a execução, com uma
solicitação aberta e movida pela API.

| corte | o que entrou | conferência no HML | convertem |
|---|---|---|---|
| 8 | segurança de anexos (filho 5), `controlsAttachmentsSecurity`, `notifyManagerComplements` | v5, v6 | 384 |
| 9 | subprocesso sem os booleanos (ausente = `false`) | v7; solicitações 680/681 | 396 |
| 10 | caminho de gateway com mecanismo vazio | v8; solicitação 682 | 412 |
| 11 | regras de anexo: operadores 0–6, `amount` vazio, várias por elemento | v9 | 418 |
| 12 | Executor Atividade `All`; esforço previsto | v11; solicitação 685 | 423 |
| 13 | atribuição "Grupos Colaborador" | v13; solicitação 686 | 429 |
| 14 | `approve`/`reject` com o texto `"null"` | v15; solicitações 687/688 | 435 |

Correção: o aviso de subprocesso dizia que a publicação conferia o
processo-alvo no destino, mas não conferia. Agora confere e recusa com código 6
antes de criar versão.

Imagem gerada: marcas de evento e de gateway com a geometria do Studio e ícones
próprios nas tarefas (os do Studio são PNGs da TOTVS, que não foram copiados).
Conferida no portal do HML na versão 17.

### Processo de teste

Redesenhado sobre a geometria de um processo real
(`SolicitacaoDeConsultoriaGeral`, fluigbsm): pool com as raias "Solicitante" e
"Execução"; Aprovação (usuário) → Registrar aprovação (serviço, com erro anexado
e tratamento) → Conferência (usuário) → gateway "Aprovado?" por regra no campo
`aprovado`. Versão 18 no HML; solicitação 689 percorreu o gateway nos dois
sentidos e o serviço rodou duas vezes, até finalizar.

### Documentação

README, `docs/plano-push-diagrama.md` (cortes 8 a 14, imagem, processo de teste)
e a skill `fluig-deploy` (no ATLAS, sem commit).

### Segurança (repositório da Cetenco, local)

Nenhum branch local alcança mais `.vscode/servers.json` no histórico. Dois
branches com trabalho fora do remoto foram recriados sobre o histórico
reescrito; os demais, alinhados ao remoto; o branch de backup, apagado. O
`servers.json` de trabalho segue em cada worktree.

## 3. Limpeza do HML (pedida ao fim do dia)

Alvo: os processos `teste_fluigctl` (versões 1 a 18) e `teste_fluigctl_sub`
(versão 1), as 13 solicitações deles (677 a 689; 684, 685, 686, 687 e 688
abertas, as outras finalizadas) e o formulário `formTesteFluigctl` (documentId
1192, criado hoje por Integracao.Fluig). O processo `teste` ("Abertura de
Chamados"), que não é desta sessão, usa o formulário 0 e não foi tocado.

O que o servidor permite, pela API:

- **Solicitação:** não há exclusão (nem SOAP nem REST), só cancelamento
  (`ECMWorkflowEngineService.cancelInstance`).
- **Processo:** `DELETE /process-management/api/v2/processes/{id}` recusou com
  `BPMProcessDefinitionVersionNotLastestVersionException` — só exclui com uma
  versão. Remover a última versão recusou com
  `BPMProcessDefinitionVersionReleasedException` — versão liberada não se remove.
  Todas as 18 versões do `teste_fluigctl` foram liberadas.
- **Formulário:** `ECMDocumentService.deleteDocument` (lixeira) e
  `destroyDocument` (definitivo) existem, mas o formulário está ligado aos dois
  processos e aos registros das solicitações.

Nada foi removido: as duas tentativas de exclusão foram recusadas e o processo e
as solicitações seguem no servidor.

Depois disso, as solicitações abertas 685 e 686 foram finalizadas pela API
(levando as filhas 690 e 691 ao fim); a 684 ficou presa na regra de anexo da
versão 9. Em seguida você removeu os dois processos, as solicitações e o
formulário 1192 do HML. Conferido: nenhuma solicitação dos dois processos na
API, `teste_fluigctl` e `teste_fluigctl_sub` inexistentes para o fluigctl e o
documentId 1192 inexistente.

## 4. Pontos de atenção

- **Regras de anexo (v9).** O movimento sem anexo foi recusado com HTTP 500 e uma
  mensagem genérica, que não cita a regra. É indício de que a regra vale, não
  prova.
- **"Grupos Colaborador" (v13).** O teste usou AND com o próprio usuário: mostra
  que o servidor aceita e resolve o mecanismo, não o efeito isolado do `GroupsOf`.
- **Visualizador chamado direto.** `/webdesk/svgviewer?processId=…&version=…`
  passou a devolver 204 para todas as versões, inclusive as que antes
  respondiam; pela tela do processo a imagem carrega. Não investigado.
- **Um movimento do teste da v18** (Conferência com `aprovado = sim`) não pegou
  na primeira vez, num script com vários passos seguidos, e funcionou ao repetir
  sozinho. O motivo não foi capturado.
- **Pendências suas no repositório da Cetenco:** a regra do `servers.json` no
  `.gitignore` falta em `validacao-minutas`, `solicitacao-compras` e
  `medicao-contratos`; há 10 stashes, 2 apontando para o histórico antigo; e vale
  trocar as senhas dos servidores que estavam no `servers.json`.
