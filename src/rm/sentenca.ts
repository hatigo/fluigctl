import { ErroFluigctl } from '../errors.js';

export interface Parametro {
  nome: string;
  tipo: string;
}

export interface Campo {
  nome: string;
  tipo: string;
}

export const OPCOES = [
  'DISPONIVEL',
  'DISPONIVELFILTRO',
  'DISPONIVELRELATORIO',
  'DISPONIVELVISAO',
  'DISPONIVELMENU',
  'SEMSEGCOLUNAS',
  'SEMSEGESTENDIDA',
] as const;
export type NomeOpcao = (typeof OPCOES)[number];

export const OPCOES_PADRAO: Record<NomeOpcao, string> = {
  DISPONIVEL: '0',
  DISPONIVELFILTRO: '1',
  DISPONIVELRELATORIO: '1',
  DISPONIVELVISAO: '1',
  DISPONIVELMENU: '0',
  SEMSEGCOLUNAS: '0',
  SEMSEGESTENDIDA: '0',
};

/** Campos da consulta que o fluigctl não edita, mas preserva num update. */
export const EXTRAS = ['IDGRUPO', 'NIVEL', 'IDDBCONNECTION', 'VERSAO', 'CONTROLE'] as const;

export interface Sentenca {
  codigo: string;
  titulo: string;
  coligada: number;
  aplicacao: string;
  sql: string;
  params: Parametro[];
  campos: Campo[];
  opcoes: Record<NomeOpcao, string>;
  extras: Record<string, string>;
}

const CODIGO = /^[A-Za-z0-9._-]{1,16}$/;
const NOME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TIPOS = new Set([
  'System.String',
  'System.Int16',
  'System.Int32',
  'System.Int64',
  'System.Decimal',
  'System.Double',
  'System.Single',
  'System.DateTime',
  'System.Boolean',
  'System.Byte',
]);

export function validarCodigo(codigo: string): string {
  if (!CODIGO.test(codigo)) {
    throw new ErroFluigctl(
      `código de sentença inválido: "${codigo}". Use letras, números, ponto, sublinhado ou hífen (até 16 caracteres).`,
      2,
    );
  }
  return codigo;
}

export function validarPrefixo(prefixo: string): string {
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(prefixo)) {
    throw new ErroFluigctl('prefixo inválido. Use letras, números, ponto, sublinhado ou hífen (até 40 caracteres).', 2);
  }
  return prefixo;
}

function semLiterais(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'/g, "''");
}

/** Nomes de parâmetro (`:NOME`) na ordem em que aparecem no SQL, sem repetir. */
export function parametrosNoSql(sql: string): string[] {
  const vistos: string[] = [];
  for (const m of semLiterais(sql).matchAll(/(?<![:\w]):([A-Za-z_][A-Za-z0-9_]*)/g)) {
    const nome = m[1]!;
    if (!vistos.some((v) => v.toUpperCase() === nome.toUpperCase())) vistos.push(nome);
  }
  return vistos;
}

export function paramsNaOrdemDoSql(params: Parametro[], sql: string): Parametro[] {
  const ordem = parametrosNoSql(sql).map((n) => n.toUpperCase());
  const posicao = (p: Parametro): number => {
    const i = ordem.indexOf(p.nome.toUpperCase());
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  return params
    .map((p, i) => ({ p, i }))
    .sort((a, b) => posicao(a.p) - posicao(b.p) || a.i - b.i)
    .map((x) => x.p);
}

/**
 * O que um SELECT não pode ter. A lista é lida sobre o texto já sem comentários e textos, com a palavra inteira, mas o
 * T-SQL separa número de palavra sem espaço (`1=1DELETE` e `SELECT 1FROM` valem; medido no servidor), então o limite da
 * palavra não é o `\b` do JavaScript: antes dela, tudo que não seja letra, `_`, `@`, `#` ou `$` (um dígito conta como
 * limite); depois dela, tudo que não seja letra, dígito ou `_`. Isso aceita um pouco menos do que o banco aceitaria
 * (um identificador como `col1delete` é recusado): para escrever uma palavra dessas como nome, ponha-a entre colchetes.
 * Mesma lista e mesma regra em data/fluig/dsFluigctlSql.js (o teste de paridade confronta os dois).
 *
 * É uma lista de palavras, não uma garantia: o que ela esquecer passa. O banco do Fluig é acessado com o usuário do
 * próprio datasource; quem quiser uma barreira de verdade restringe esse usuário a leitura.
 */
export const PALAVRAS_PROIBIDAS = [
  // escrita e esquema
  'insert', 'update', 'delete', 'drop', 'alter', 'create', 'truncate', 'merge', 'writetext', 'updatetext', 'readtext',
  // procedimentos, variáveis e controle de fluxo ou de transação
  'exec', 'execute', 'set', 'declare', 'print', 'use', 'begin', 'commit', 'rollback', 'save', 'raiserror', 'throw', 'goto', 'return', 'setuser', 'revert', 'checkpoint', 'reconfigure',
  // permissões, mensageria e chaves
  'grant', 'revoke', 'deny', 'send', 'receive', 'enable', 'disable', 'open',
  // o que cria tabela, trava ou sai do banco
  'into', 'waitfor', 'dbcc', 'openrowset', 'openquery', 'opendatasource', 'bulk', 'backup', 'restore', 'shutdown', 'kill',
  'xlock', 'updlock', 'holdlock', 'tablockx', 'tablock', 'paglock', 'repeatableread', 'serializable',
  // funções que leem arquivo do servidor e procedimentos de sistema
  'fn_trace_gettable', 'fn_xe_file_target_read_file', 'fn_get_audit_file', 'fn_dump_dblog', 'fn_dblog', 'dm_os_enumerate_filesystem', 'dm_os_file_exists', 'xp_cmdshell', 'sp_oacreate', 'sp_executesql',
  // duas palavras
  'for\\s+update', 'next\\s+value\\s+for',
];
const PROIBIDA = new RegExp(`(^|[^A-Za-z_@#$])(${PALAVRAS_PROIBIDAS.join('|')})(?![A-Za-z0-9_])`, 'i');

/**
 * O SQL é uma única consulta (SELECT ou WITH), sem comando de escrita. Vale para o que vai ao RM e
 * também para o que se executa a partir dele: `sentence run` recusa sentença do RM que não passe aqui.
 * Comentários e textos entre aspas não contam (um `'delete'` num literal não reprova).
 */
export function validarSomenteConsulta(codigo: string, sql: string): void {
  if (!sql.trim()) throw new ErroFluigctl(`${codigo}: o SQL está vazio`, 2);
  const limpo = codigoSemTextos(codigo, sql);
  if (!/^\s*(select|with)\b/i.test(limpo)) {
    throw new ErroFluigctl(`${codigo}: o SQL deve começar com SELECT (ou WITH)`, 2);
  }
  if (/;\s*\S/.test(limpo)) {
    throw new ErroFluigctl(`${codigo}: o SQL tem mais de um comando; sentença é uma única consulta`, 2);
  }
  // As chaves são o escape do JDBC ({call proc}, {fn ...}): não existem num SELECT comum.
  if (limpo.includes('{')) throw new ErroFluigctl(`${codigo}: o SQL tem { fora de um texto (escape do JDBC); sentença só consulta`, 2);
  const proibida = PROIBIDA.exec(limpo);
  if (proibida) {
    throw new ErroFluigctl(`${codigo}: o SQL usa ${proibida[2]!.replace(/\s+/g, ' ').toUpperCase()}; sentença só consulta`, 2);
  }
}

export function validarSentenca(s: Sentenca): void {
  validarCodigo(s.codigo);
  if (!s.titulo.trim()) throw new ErroFluigctl(`${s.codigo}: informe o título`, 2);
  if (!Number.isInteger(s.coligada) || s.coligada < 0 || s.coligada > 32767) {
    throw new ErroFluigctl(`${s.codigo}: coligada inválida: ${s.coligada}`, 2);
  }
  if (!/^[A-Za-z0-9]$/.test(s.aplicacao)) {
    throw new ErroFluigctl(`${s.codigo}: aplicação inválida: "${s.aplicacao}" (uma letra ou número)`, 2);
  }
  validarSomenteConsulta(s.codigo, s.sql);

  for (const p of s.params) {
    if (!NOME.test(p.nome)) throw new ErroFluigctl(`${s.codigo}: nome de parâmetro inválido: "${p.nome}"`, 2);
    if (!TIPOS.has(p.tipo)) {
      throw new ErroFluigctl(`${s.codigo}: tipo do parâmetro ${p.nome} inválido: "${p.tipo}". Aceitos: ${[...TIPOS].join(', ')}`, 2);
    }
  }
  for (const c of s.campos) {
    if (!NOME.test(c.nome)) throw new ErroFluigctl(`${s.codigo}: nome de campo inválido: "${c.nome}"`, 2);
    if (!TIPOS.has(c.tipo)) {
      throw new ErroFluigctl(`${s.codigo}: tipo do campo ${c.nome} inválido: "${c.tipo}". Aceitos: ${[...TIPOS].join(', ')}`, 2);
    }
  }

  const declarados = s.params.map((p) => p.nome.toUpperCase());
  const duplicado = declarados.find((n, i) => declarados.indexOf(n) !== i);
  if (duplicado) throw new ErroFluigctl(`${s.codigo}: parâmetro ${duplicado} declarado duas vezes`, 2);

  const usados = parametrosNoSql(s.sql).map((n) => n.toUpperCase());
  const naoDeclarado = usados.find((n) => !declarados.includes(n));
  if (naoDeclarado) {
    throw new ErroFluigctl(`${s.codigo}: o SQL usa :${naoDeclarado}, que não está declarado como "-- param: ${naoDeclarado} <tipo>"`, 2);
  }
  const naoUsado = declarados.find((n) => !usados.includes(n));
  if (naoUsado) throw new ErroFluigctl(`${s.codigo}: o parâmetro ${naoUsado} está declarado, mas o SQL não o usa`, 2);
}

/**
 * O SQL só com o que o banco executa: comentários viram espaço e o conteúdo de textos ('...') e de
 * identificadores ("...", [...], `...`) é esvaziado. É uma leitura de uma passada só: tirar os comentários
 * antes dos textos deixa `SELECT '--' AS A; DROP TABLE T` passar, porque o `--` dentro do texto parece
 * comentário e esconde o resto. Recusa o que o banco leria de outro jeito: comentário ou texto que não
 * fecha, e barra invertida dentro de texto (no MySQL ela escapa a aspa).
 */
const QUEBRAS_DE_LINHA = new Set(['\n', '\r', '\u2028', '\u2029', '\u0085']);

export function codigoSemTextos(codigo: string, sql: string): string {
  const recusa = (motivo: string): never => { throw new ErroFluigctl(`${codigo}: ${motivo}`, 2); };
  let saida = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === '-' && sql[i + 1] === '-') {
      // O SQL Server termina o comentário em \r sozinho, não só em \n (medido: `-- x\rUNION ALL SELECT 2` devolve as duas linhas).
      // Terminar em qualquer quebra faz o validador enxergar mais código, nunca menos.
      while (i < sql.length && !QUEBRAS_DE_LINHA.has(sql[i]!)) i++;
      saida += ' ';
    } else if (c === '/' && sql[i + 1] === '*') {
      let nivel = 1;
      i += 2;
      while (i < sql.length && nivel > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') { nivel++; i += 2; }
        else if (sql[i] === '*' && sql[i + 1] === '/') { nivel--; i += 2; }
        else i++;
      }
      if (nivel > 0) recusa('o SQL tem um comentário /* sem o */ que o feche');
      saida += ' ';
    } else if (c === "'" || c === '"' || c === '`' || c === '[') {
      const fecha = c === '[' ? ']' : c;
      i++;
      let fechou = false;
      while (i < sql.length) {
        const d = sql[i]!;
        if (d === '\\') recusa('o SQL tem uma barra invertida dentro de um texto; escreva o texto sem ela');
        if (d === fecha) {
          if (sql[i + 1] === fecha) { i += 2; continue; } // aspa dobrada é a própria aspa
          fechou = true;
          i++;
          break;
        }
        i++;
      }
      if (!fechou) recusa(`o SQL tem um texto ou identificador com ${c} que não fecha`);
      saida += c + fecha;
    } else {
      saida += c;
      i++;
    }
  }
  return saida;
}

const CABECALHO = /^--\s*([a-z]+):\s*(.*?)\s*$/i;
const CHAVES = new Set(['codigo', 'titulo', 'coligada', 'aplicacao', 'param', 'campo', ...OPCOES.map((o) => o.toLowerCase())]);

/** Lê o arquivo `.sql` de uma sentença: cabeçalho de comentários `-- chave: valor` e, depois, o SQL. */
export function lerArquivoSentenca(conteudo: string, origem = 'arquivo'): Sentenca {
  const linhas = conteudo.replace(/\r\n/g, '\n').split('\n');
  const meta: Record<string, string[]> = {};
  let i = 0;
  for (; i < linhas.length; i++) {
    const linha = linhas[i]!;
    if (linha.trim() === '') continue;
    const m = CABECALHO.exec(linha);
    if (!m || !CHAVES.has(m[1]!.toLowerCase())) break;
    (meta[m[1]!.toLowerCase()] ??= []).push(m[2]!);
  }
  const sql = linhas.slice(i).join('\n').trimEnd();

  const unico = (chave: string, padrao?: string): string => {
    const valores = meta[chave] ?? [];
    if (valores.length > 1) throw new ErroFluigctl(`${origem}: "-- ${chave}:" aparece mais de uma vez`, 2);
    const valor = valores[0] ?? padrao;
    if (valor === undefined || valor === '') throw new ErroFluigctl(`${origem}: falta o cabeçalho "-- ${chave}: ..."`, 2);
    return valor;
  };

  const par = (chave: string, rotulo: string): Parametro[] =>
    (meta[chave] ?? []).map((v) => {
      const partes = v.split(/\s+/);
      if (partes.length !== 2) throw new ErroFluigctl(`${origem}: "-- ${chave}: ${v}" deve ser "-- ${chave}: NOME System.Tipo" (${rotulo})`, 2);
      return { nome: partes[0]!, tipo: partes[1]! };
    });

  const opcoes = { ...OPCOES_PADRAO };
  for (const o of OPCOES) {
    const valor = meta[o.toLowerCase()]?.[0];
    if (valor !== undefined) {
      if (valor !== '0' && valor !== '1') throw new ErroFluigctl(`${origem}: "-- ${o.toLowerCase()}:" aceita 0 ou 1`, 2);
      opcoes[o] = valor;
    }
  }

  const coligadaTexto = unico('coligada', '0');
  if (!/^\d+$/.test(coligadaTexto)) throw new ErroFluigctl(`${origem}: coligada inválida: ${coligadaTexto}`, 2);

  const sentenca: Sentenca = {
    codigo: unico('codigo'),
    titulo: unico('titulo'),
    coligada: Number(coligadaTexto),
    aplicacao: unico('aplicacao', 'T'),
    sql,
    params: par('param', 'parâmetro'),
    campos: par('campo', 'campo').map((c) => ({ nome: c.nome, tipo: c.tipo })),
    opcoes,
    extras: {},
  };
  validarSentenca(sentenca);
  return sentenca;
}

export function escreverArquivoSentenca(s: Sentenca): string {
  const cab: string[] = [
    `-- codigo: ${s.codigo}`,
    `-- titulo: ${s.titulo}`,
    `-- coligada: ${s.coligada}`,
    `-- aplicacao: ${s.aplicacao}`,
  ];
  for (const p of paramsNaOrdemDoSql(s.params, s.sql)) cab.push(`-- param: ${p.nome} ${p.tipo}`);
  for (const c of s.campos) cab.push(`-- campo: ${c.nome} ${c.tipo}`);
  for (const o of OPCOES) if (s.opcoes[o] !== OPCOES_PADRAO[o]) cab.push(`-- ${o.toLowerCase()}: ${s.opcoes[o]}`);
  return `${cab.join('\n')}\n\n${s.sql.replace(/\r\n/g, '\n').trimEnd()}\n`;
}

function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function linha(tabela: string, campos: Array<[string, string]>): string {
  const corpo = campos.map(([k, v]) => `    <${k}>${esc(v)}</${k}>`).join('\n');
  return `  <${tabela}>\n${corpo}\n  </${tabela}>`;
}

/** O XML `<GlbConsSql>` que o GlbConsSqlData recebe no SaveRecord. */
export function montarXmlSentenca(s: Sentenca, edicao: boolean): string {
  validarSentenca(s);
  const id: Array<[string, string]> = [
    ['CODCOLIGADA', String(s.coligada)],
    ['APLICACAO', s.aplicacao],
    ['CODSENTENCA', s.codigo],
  ];
  const extras: Array<[string, string]> = EXTRAS.filter((k) => s.extras[k] !== undefined).map((k) => [k, s.extras[k]!]);
  const partes = [
    linha('GConsSql', [
      ...id,
      ['TITULO', s.titulo],
      ['SENTENCA', s.sql.replace(/\r\n/g, '\n')],
      ...OPCOES.map((o): [string, string] => [o, s.opcoes[o]]),
      ...extras,
    ]),
  ];
  const params = paramsNaOrdemDoSql(s.params, s.sql);
  if (edicao && params.length === 0) partes.push('  <GConsSqlParams />');
  for (const p of params) partes.push(linha('GConsSqlParams', [...id, ['NOME', p.nome], ['DESCRICAO', p.nome], ['TIPO', p.tipo]]));
  // Sem campos no arquivo, a lista não vai: o RM a deduz do SELECT. Uma lista vazia apagaria os campos do RM.
  for (const c of s.campos) partes.push(linha('GConsSqlCampos', [...id, ['COLUNA', c.nome], ['DESCRICAO', c.nome], ['TIPO', c.tipo]]));
  return `<GlbConsSql>\n${partes.join('\n')}\n</GlbConsSql>`;
}

export function decodificarXml(texto: string): string {
  return texto.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_m, e: string) => {
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'amp') return '&';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const codigo = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return String.fromCodePoint(codigo);
  });
}

export type LinhaXml = Record<string, string>;

/** Linhas planas (`<Tabela><Campo>valor</Campo>...</Tabela>`) de uma tabela do GlbConsSql. */
export function linhasDaTabela(xml: string, tabela: string): LinhaXml[] {
  const resultado: LinhaXml[] = [];
  for (const m of xml.matchAll(new RegExp(`<${tabela}>([\\s\\S]*?)</${tabela}>`, 'g'))) {
    const linhaXml: LinhaXml = {};
    for (const c of m[1]!.matchAll(/<([A-Za-z0-9_]+)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g)) {
      linhaXml[c[1]!] = decodificarXml(c[2]!);
    }
    resultado.push(linhaXml);
  }
  return resultado;
}

export function sentencasDoXml(xml: string): Sentenca[] {
  const params = linhasDaTabela(xml, 'GConsSqlParams');
  const campos = linhasDaTabela(xml, 'GConsSqlCampos');
  const mesma = (l: LinhaXml, g: LinhaXml): boolean =>
    l['CODCOLIGADA'] === g['CODCOLIGADA'] && l['APLICACAO'] === g['APLICACAO'] && l['CODSENTENCA'] === g['CODSENTENCA'];

  return linhasDaTabela(xml, 'GConsSql').map((g) => {
    const opcoes = { ...OPCOES_PADRAO };
    for (const o of OPCOES) if (g[o] !== undefined && g[o] !== '') opcoes[o] = g[o] === 'true' ? '1' : g[o] === 'false' ? '0' : g[o]!;
    const extras: Record<string, string> = {};
    for (const k of EXTRAS) if (g[k] !== undefined && g[k] !== '') extras[k] = g[k]!;
    return {
      codigo: g['CODSENTENCA'] ?? '',
      titulo: g['TITULO'] ?? '',
      coligada: Number(g['CODCOLIGADA'] ?? 0),
      aplicacao: g['APLICACAO'] ?? 'T',
      sql: (g['SENTENCA'] ?? '').replace(/\r\n/g, '\n'),
      params: params.filter((p) => mesma(p, g)).map((p) => ({ nome: p['NOME'] ?? '', tipo: p['TIPO'] ?? '' })),
      campos: campos.filter((c) => mesma(c, g)).map((c) => ({ nome: c['COLUNA'] ?? '', tipo: c['TIPO'] ?? '' })),
      opcoes,
      extras,
    };
  });
}

function normalizaSql(sql: string): string {
  return sql.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim();
}

const porNome = <T extends { nome: string }>(a: T, b: T): number => a.nome.localeCompare(b.nome);

/**
 * Diferenças entre a sentença local (`a`) e a do RM (`b`), ignorando a ordem de
 * parâmetros e campos e espaços no fim das linhas.
 *
 * Arquivo sem nenhum `-- campo:` deixa os campos seguirem o SELECT: o XML não
 * leva campos e o RM os deduz, na criação e no update (medido no rm-exemplo-hml,
 * inclusive tirando e pondo coluna). Então eles não contam como diferença.
 */
export function diferencas(a: Sentenca, b: Sentenca): string[] {
  const d: string[] = [];
  if (a.titulo.trim() !== b.titulo.trim()) d.push('título');
  if (normalizaSql(a.sql) !== normalizaSql(b.sql)) d.push('SQL');
  const chave = (l: Array<{ nome: string; tipo: string }>): string =>
    JSON.stringify([...l].sort(porNome).map((x) => [x.nome.toUpperCase(), x.tipo]));
  if (chave(a.params) !== chave(b.params)) d.push('parâmetros');
  if (a.campos.length > 0 && chave(a.campos) !== chave(b.campos)) d.push('campos');
  for (const o of OPCOES) if (a.opcoes[o] !== b.opcoes[o]) d.push(o.toLowerCase());
  return d;
}
