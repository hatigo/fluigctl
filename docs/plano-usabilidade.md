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

Feito: **1** (estrutura, com Servidor em três itens de menu) e **2** (ações do suporte: mover, repetir e cancelar, com simulação e
senha só em produção). **3** (Rodar dataset, em Servidor) e **4** (Publicar mudanças, v1: dataset, mecanismo, evento, scripts do processo e diagrama; formulário, widget e
layout pelo terminal). Falta a 5.

1. **Estrutura:** menu por tarefa, cabeçalho por área, faixa fixa de PRODUÇÃO, Suporte em duas colunas, nomes e cores novos.
2. **Ações do suporte:** mover, repetir e cancelar com simulação e confirmação (senha só em produção).
3. **Rodar dataset.**
4. **Mudanças / publicar.**
5. **Revisão de Arquivos, Integrações (RM), Consulta SQL e Conexões/Contexto** (precisa de uma conversa à parte: o que dói em cada uma).

## Ainda em aberto

- **Consulta SQL em produção:** continua com confirmação (recomendado) ou abre a leitura.
- O que dói em Arquivos, Integrações (RM), Consulta SQL e Conexões/Contexto (fase 5).
- "Mover", "Repetir etapa" e "Cancelar" dependem das APIs que o fluigctl já usa (`request move/cancel`); "repetir etapa" precisa
  decidir de onde vem o destino (o diagnóstico já sugere o `request move`).
