# Origem dos dicionários

Estes dados alimentam `fluigctl db` (consulta offline, só leitura). Não são código do fluigctl.

- `fluig.json.gz` — dicionário das tabelas do banco do TOTVS Fluig: 333 tabelas, 2.809 colunas e 568
  relacionamentos. Vem do projeto https://github.com/isacfg/fluig-sql-docs (commit `c522462b…`, versão 1.8.2),
  que o descreve como derivado de código decompilado: tem descrição por tabela e coluna, e a "confiança"
  de cada coluna. Trate como referência, não como especificação do TOTVS.
- `rm.db.gz` — banco SQLite com o dicionário do TOTVS RM: `GDIC` (tabela, coluna, descrição; a linha com
  coluna `#` é a descrição da própria tabela) e `GLINKSREL` (relações mestre/filho entre tabelas).

Ambos foram extraídos do pacote `consulta-sql-fluig 0.3.1` (Grupo Strategi, https://github.com/isacfg/sql-editor),
cuja licença está declarada como "unknown". A cópia para este repositório foi autorizada por quem mantém o
dicionário. Se a origem mudar de licença ou pedir a retirada, apague esta pasta: o `fluigctl db` é a única coisa
que a usa.

SHA-256 dos arquivos copiados:

    cc5336daa9ea79d12f93b8708225dade01e4a14debf4c902ed2accd0569708ff  data/dicionario/fluig.json.gz
    22eb22dd1e10accf8f5a9ba111f9330a30fb3bb064b5826228993ed0635626c4  data/dicionario/rm.db.gz
