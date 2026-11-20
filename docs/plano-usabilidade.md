# Plano de usabilidade da tela (`fluigctl ui`)

Decidido em entrevista com o usuário em 2026-11-12. Este arquivo é o combinado: o que foi escolhido, como a tela deve ficar e em que
ordem construir. O que ainda não foi decidido está no fim.

## Queixas que originaram o plano

- Distribuição das abas; a parte de suporte e o fluxo de trabalho.
- Coisas que só o terminal faz.
- Leitura de produção deve ser o padrão; senha só para escrever em produção (**já feito**, commit `7b80895`).
- Cores e uso no suporte e no diagnóstico confusos.
- Quer revisar também Arquivos, Integrações (RM), Consulta SQL e Conexões/Contexto.

## Decisões

### Menu por tarefa

```
DESENVOLVER   Arquivos · Integrações RM · Consulta SQL · Qualidade (lint, onde é usado)
SUPORTE       Solicitações (fila, busca, detalhe)
SERVIDOR      Log do servidor · Integrações lentas · Comparar servidores · Mudanças (publicar)  (um item de menu para cada)
CONEXÕES
```

O suporte sai de dentro do Diagnóstico. "Diagnóstico" deixa de ser uma área: lint e usos vão para Qualidade; log, comparar e
integrações lentas vão para Servidor.

### Cabeçalho muda conforme a área

- **Suporte e Servidor:** só o cliente (conexão) escolhido, com troca rápida (os últimos usados primeiro) e a **faixa amarela fixa
  de PRODUÇÃO** no topo quando for produção.
- **Desenvolver:** workspace e conexão, como hoje.
- Um cliente por vez (sem fila unificada de vários servidores).

### Suporte: lista e detalhe lado a lado

```
┌ Visão geral: [112 pedem ajuda] [medicao 106] [reembolso 26] [cotacao 20] [+6] ┐   <- chips; clicar filtra a fila
│ Buscar: [número / processo / solicitante] [período]                            │
├───────────────────────────────┬───────────────────────────────────────────────┤
│ FILA (agrupada por causa)     │ #14693 aprovacao_movimento v22   ● Erro        │
│  ▸ 4 · erro do RM             │ Etapa parada há 20 h: movimento não achado    │
│  ▸ 3 · documentid             │ [Mover ▸] [Repetir etapa] [Cancelar] [Copiar RAT]
│  ▸ 80 · sem causa registrada  │ ▾ Onde está  ▸ Linha do tempo  ▸ Campos        │
│                               │ ▸ Código  ▸ RAT                                │
└───────────────────────────────┴───────────────────────────────────────────────┘
```

- Rotina principal: ver a fila do que pede ajuda e buscar uma solicitação. A visão geral é secundária (faixa compacta). A
  atualização automática continua como opção, não é o foco.
- **Linha da fila, duas linhas:** `#número processo vN · idade` e, embaixo, `etapa · responsável · marca`. A causa do erro fica no
  cabeçalho do grupo.
- **Detalhe:** situação em uma frase e as ações no topo; seções recolhíveis (Onde está, Linha do tempo, Campos, Código, RAT), tudo
  numa rolagem.

### Nomes e cores das marcas

| Hoje | Passa a se chamar | Cor |
|---|---|---|
| FALHOU | Erro na integração | vermelho (só este) |
| PARADA | Etapa automática sem andar | âmbar |
| SEM-DONO | Aguardando alguém do grupo assumir | âmbar |
| COM-PESSOA | Aguardando uma pessoa decidir | cinza (espera normal) |
| NOVA | Nova | azul |
| produção | faixa fixa no topo | amarelo, reservado a PRODUÇÃO |

O nome técnico e a regra aparecem na dica (ao passar o mouse) e na documentação.

### Ações que escrevem (no detalhe da solicitação)

Mover para outra etapa, repetir a etapa de erro e cancelar com motivo. Todas seguem o mesmo fluxo: **simular, mostrar o que muda,
confirmar**; em produção o mesmo painel pede a **senha digitada**. Copiar o RAT e o diagnóstico não escreve nada.

### Outras ferramentas que vêm do terminal

- **Rodar um dataset** (parâmetros e saída completa). Em produção: dataset customizado do projeto pede senha (pode escrever); os
  datasets internos do Fluig (só leitura) rodam livres.
- **Publicar e promover**: uma **tela de mudanças** como o git. Lista o que mudou no projeto, escolhe o que enviar e o servidor,
  mostra a simulação e publica na ordem certa (dataset antes do diagrama). Em produção pede a senha.

## Ordem de construção

Feito: **1** (estrutura, com Servidor em três itens de menu), **2** (ações do suporte: mover, repetir e cancelar, com simulação e
senha só em produção), **3** (Rodar dataset) e **4** (Publicar mudanças: dataset, formulário, mecanismo, evento, scripts do
processo, diagrama, widget e layout; a versão do formulário vem da comparação de campos e o formulário novo é criado na pasta que a
pessoa escolhe, navegando nas pastas do servidor) e **5** (revisão, abaixo).

### Fase 5, o que ficou decidido e feito

- **Contexto único:** workspace, Conexão Fluig e Conexão RM são escolhidos no painel Contexto (à direita, aberto a partir de 1001 px).
  A barra de cima ficou só com a faixa de PRODUÇÃO. A Conexão RM vale para Integrações e para a Consulta SQL na base RM.
- **Ler produção é livre**, em todas as telas: Consulta SQL na base Fluig (só SELECT), executar sentença que já existe no RM, e no
  terminal `sql run --server` e `sentence run`. **Escrever** continua com a senha digitada. Exceção mantida: o SQL livre na base RM
  grava uma sentença de trabalho (`ZZ.FLCTL.*`) no RM, então não roda em produção; o caminho é gravar como sentença e executar.
  Instalar o dataset `dsFluigctlSql` em produção também é escrita: só pelo terminal.
- **Arquivos:** mostra a conferência de código (lint) do arquivo aberto.
- Menu lateral alargado (nomes longos cortados) e atalho "Abrir Conexões" some dentro de Conexões.

## Ainda em aberto

- Alertas agendados (precisa decidir o canal de saída).
- Distribuição do fluigctl para outras pessoas (pacote, README de instalação, versão).
- O tipo lista de formulário novo (`persistenceType` lista) existe na tela mas nunca foi testado num servidor real. Desde 2026-11 é o padrão do `push form --create` (e `form` exige `--sem-tabela`, porque sem tabela as consultas por `documentid` voltam as linhas de todas as solicitações). Depois de criar, o fluigctl confere o `metaListId` do documento novo, mas essa conferência também só foi testada contra um Fluig de mentira: falta uma criação real, em servidor de teste escolhido pela pessoa, para dar o `list` como validado.
