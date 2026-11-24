import { ErroFluigctl } from '../errors.js';
import type { ServidorRm } from './config.js';
import { criarChamadaDataServer, resultado, type Fetch } from './dataserver.js';
import { codigoSemTextos, decodificarXml, PALAVRAS_PROIBIDAS } from './sentenca.js';

/**
 * Qualquer DataServer do RM (FopFuncData, FinLanDataBR, MovMovimentoTBCData...) pelo wsDataServer: o contrato
 * (GetSchema), a leitura por chave (ReadRecord) ou por filtro (ReadView) e a gravação pela camada de negócio
 * (SaveRecord), que respeita fórmula, consistência, numeração e rateio, ao contrário de um UPDATE no banco.
 */
export interface ClienteDataServer {
  /** O XSD do DataServer: as tabelas e os campos que o SaveRecord aceita. */
  schema(dataServer: string, contexto: string): Promise<string>;
  /** O XML do registro, ou `undefined` se a chave não existe. */
  lerRegistro(dataServer: string, chave: string, contexto: string): Promise<string | undefined>;
  /** O XML com os registros que casam com o filtro (vazio se nenhum). */
  lerVisao(dataServer: string, filtro: string, contexto: string): Promise<string>;
  /** Grava o XML e devolve a chave que o RM confirmou (ex.: `1;00123`). */
  salvar(dataServer: string, xml: string, contexto: string): Promise<string>;
}

export function validarNomeDataServer(nome: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_]{1,99}$/.test(nome)) {
    throw new ErroFluigctl(`nome de DataServer inválido: "${nome}" (ex.: FopFuncData, FinLanDataBR)`, 2);
  }
  return nome;
}

/**
 * O contexto do RM: `CODCOLIGADA=1;CODSISTEMA=G;CODUSUARIO=<usuário do cadastro>`. `bruto` substitui tudo
 * (para DataServer que pede outra chave, como CODFILIAL), mas no mesmo formato `CHAVE=VALOR;...`.
 */
export function montarContexto(rm: Pick<ServidorRm, 'username'>, o: { coligada?: number; sistema?: string; bruto?: string }): string {
  if (o.bruto !== undefined) {
    if (o.coligada !== undefined || o.sistema !== undefined) throw new ErroFluigctl('use --context sozinho, ou --coligada/--sistema', 2);
    const partes = o.bruto.split(';').filter((p) => p !== '');
    if (partes.length === 0 || partes.some((p) => !/^[A-Za-z_][A-Za-z0-9_]*=[^;=\r\n]*$/.test(p))) {
      throw new ErroFluigctl(`--context deve ser CHAVE=VALOR;CHAVE=VALOR (ex.: CODCOLIGADA=1;CODSISTEMA=P;CODUSUARIO=${rm.username})`, 2);
    }
    return partes.join(';');
  }
  const coligada = o.coligada ?? 1;
  if (!Number.isInteger(coligada) || coligada < 0 || coligada > 32767) throw new ErroFluigctl(`coligada inválida: ${coligada}`, 2);
  const sistema = o.sistema ?? 'G';
  if (!/^[A-Za-z0-9]$/.test(sistema)) throw new ErroFluigctl(`sistema inválido: "${sistema}" (uma letra: G, P, F, T...)`, 2);
  return `CODCOLIGADA=${coligada};CODSISTEMA=${sistema};CODUSUARIO=${rm.username}`;
}

/** A chave primária na ordem do DataServer, separada por `;` (ex.: `1;00123` para CODCOLIGADA;CHAPA). */
export function validarChave(chave: string): string {
  if (!chave.trim() || /[\r\n<>]/.test(chave) || chave.length > 500) {
    throw new ErroFluigctl('--key é a chave primária na ordem do DataServer, separada por ";" (ex.: 1;00123)', 2);
  }
  return chave;
}

const PROIBIDA = new RegExp(`(^|[^A-Za-z_@#$])(${PALAVRAS_PROIBIDAS.join('|')})(?![A-Za-z0-9_])`, 'i');

/**
 * O filtro do ReadView é um pedaço de WHERE que o RM cola no SQL dele. Recusa o que não é condição: `;`
 * fora de texto e as palavras que o `sentence run` também recusa (um filtro é leitura).
 */
export function validarFiltro(filtro: string): string {
  if (!filtro.trim()) throw new ErroFluigctl('--filter vazio leria o DataServer inteiro; informe a condição (ex.: "PFUNC.CODCOLIGADA=1 AND PFUNC.CHAPA=\'00123\'")', 2);
  const limpo = codigoSemTextos('--filter', filtro);
  if (limpo.includes(';')) throw new ErroFluigctl('--filter é uma condição só, sem ";"', 2);
  const proibida = PROIBIDA.exec(limpo);
  if (proibida) throw new ErroFluigctl(`--filter usa ${proibida[2]!.replace(/\s+/g, ' ').toUpperCase()}; o filtro é só uma condição de leitura`, 2);
  return filtro;
}

/**
 * O SaveRecord não falha por SOAP Fault: devolve a chave gravada (`1;00123`) ou, no mesmo campo, a mensagem
 * de erro seguida da pilha do .NET depois de uma linha de `=====`. Uma linha só com a cara de chave é
 * sucesso; texto com cara de erro é recusa. O que não é nem um nem outro também sai com erro, mas pedindo
 * para conferir antes de reenviar: se for uma chave estranha, reenviar duplicaria o registro.
 */
export function chaveGravada(texto: string): string {
  const t = texto.trim();
  const temCaraDeErro = /\r?\n|={5,}|\b(?:exception|erro|error)\b|exce[cç][aã]o/i.test(t);
  if (!temCaraDeErro && /^[^;\s]{1,100}(?:;[^;\s]{0,100}){0,19}$/.test(t)) return t;
  if (!temCaraDeErro && t !== '') {
    throw new ErroFluigctl(`o RM respondeu "${t.slice(0, 200)}", que não parece a chave gravada. Antes de reenviar, confira com "rm dataserver read" se a gravação ocorreu.`, 7);
  }
  const motivo = t.split(/\r?\n\s*={5,}/)[0]!.replace(/\s+/g, ' ').trim();
  throw new ErroFluigctl(`o RM recusou a gravação: ${motivo.slice(0, 500) || '(resposta vazia)'}`, 7);
}

export function criarClienteDataServer(rm: ServidorRm, senha: string, buscar: Fetch = fetch): ClienteDataServer {
  const chamar = criarChamadaDataServer(rm, senha, buscar);
  const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  /** O ReadRecord/ReadView com DataServer ou chave errados devolve o erro como texto no resultado, não como Fault. */
  const xmlOuErro = (texto: string, operacao: string): string => {
    const t = texto.trim();
    if (t !== '' && !t.startsWith('<')) throw new ErroFluigctl(`o RM respondeu ao ${operacao}: ${t.split(/\r?\n/)[0]!.slice(0, 300)}`, 7);
    return t;
  };

  return {
    async schema(dataServer, contexto) {
      const texto = xmlOuErro(resultado(await chamar('GetSchema', validarNomeDataServer(dataServer), '', contexto), 'GetSchema'), 'GetSchema');
      if (!texto) throw new ErroFluigctl(`o RM não devolveu o schema de ${dataServer}. Confira o nome do DataServer e o sistema do contexto.`, 7);
      return texto;
    },
    async lerRegistro(dataServer, chave, contexto) {
      const carga = `<tot:PrimaryKey>${esc(validarChave(chave))}</tot:PrimaryKey>`;
      const texto = xmlOuErro(resultado(await chamar('ReadRecord', validarNomeDataServer(dataServer), carga, contexto), 'ReadRecord'), 'ReadRecord');
      // Chave que não existe: o RM devolve vazio ou o DataSet sem nenhuma linha.
      return texto === '' || registrosDoXml(texto).length === 0 ? undefined : texto;
    },
    async lerVisao(dataServer, filtro, contexto) {
      const carga = `<tot:Filtro>${esc(validarFiltro(filtro))}</tot:Filtro>`;
      return xmlOuErro(resultado(await chamar('ReadView', validarNomeDataServer(dataServer), carga, contexto), 'ReadView'), 'ReadView');
    },
    async salvar(dataServer, xml, contexto) {
      const texto = resultado(await chamar('SaveRecord', validarNomeDataServer(dataServer), `<tot:XML>${esc(xml)}</tot:XML>`, contexto), 'SaveRecord');
      return chaveGravada(texto);
    },
  };
}

// ---- leitura do XML do DataSet e do XSD ---------------------------------------------------------

export interface Registro {
  tabela: string;
  campos: Record<string, string>;
}

/** Tira a declaração `<?xml ...?>` e comentários. */
function semPrologo(xml: string): string {
  return xml.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '').trim();
}

/**
 * As linhas de um DataSet do RM: `<Raiz><Tabela><CAMPO>valor</CAMPO>...</Tabela>...</Raiz>`, na ordem.
 * Campo vazio (`<CAMPO />`) vem como texto vazio.
 */
export function registrosDoXml(xml: string): Registro[] {
  const corpo = semPrologo(xml);
  const raiz = /^<([\w.:-]+)(?:\s[^>]*)?>([\s\S]*)<\/\1>$/.exec(corpo);
  if (!raiz) return [];
  const registros: Registro[] = [];
  for (const m of raiz[2]!.matchAll(/<([\w.-]+)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g)) {
    const campos: Record<string, string> = {};
    for (const c of m[2]!.matchAll(/<([\w.-]+)(?:\s[^>]*?)?\s*\/>|<([\w.-]+)(?:\s[^>]*)?>([\s\S]*?)<\/\2>/g)) {
      campos[(c[1] ?? c[2])!] = decodificarXml(c[3] ?? '');
    }
    registros.push({ tabela: m[1]!, campos });
  }
  return registros;
}

/** A raiz do XML a gravar (o nome do DataSet), ou erro de uso se não parece XML. */
export function raizDoXml(xml: string): string {
  const corpo = semPrologo(xml);
  const m = /^<([\w.:-]+)(?:\s[^>]*)?>[\s\S]*<\/\1>$/.exec(corpo);
  if (!m) throw new ErroFluigctl('o arquivo não parece o XML de um registro do DataServer (<Raiz><Tabela><CAMPO>valor</CAMPO></Tabela></Raiz>)', 2);
  return m[1]!;
}

export interface CampoSchema {
  nome: string;
  tipo: string;
  obrigatorio: boolean;
  tamanho?: number;
  descricao?: string;
}
export interface TabelaSchema {
  nome: string;
  campos: CampoSchema[];
}

const atributo = (attrs: string, nome: string): string | undefined => new RegExp(`(?:^|\\s)${nome}="([^"]*)"`).exec(attrs)?.[1];

/**
 * As tabelas e os campos do XSD que o GetSchema devolve (o de um DataSet do .NET): cada tabela é um
 * `<xs:element name="T"><xs:complexType><xs:sequence>` com um elemento por campo. Campo sem `minOccurs="0"`
 * é obrigatório; o tamanho vem do `maxLength` e a descrição do `msdata:Caption`, quando há.
 */
export function tabelasDoSchema(xsd: string): TabelaSchema[] {
  const tabelas: TabelaSchema[] = [];
  const padrao = /<(?:[\w]+:)?element\s([^>]*?)>\s*<(?:[\w]+:)?complexType\b[^>]*>\s*<(?:[\w]+:)?sequence\b[^>]*>([\s\S]*?)<\/(?:[\w]+:)?sequence>/g;
  for (const t of xsd.matchAll(padrao)) {
    const nome = atributo(t[1]!, 'name');
    if (!nome) continue;
    const campos: CampoSchema[] = [];
    for (const c of t[2]!.matchAll(/<(?:[\w]+:)?element\s([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w]+:)?element>)/g)) {
      const attrs = c[1]!;
      const nomeCampo = atributo(attrs, 'name');
      if (!nomeCampo) continue;
      const corpo = c[2] ?? '';
      const tipo = (atributo(attrs, 'type') ?? /base="([^"]+)"/.exec(corpo)?.[1] ?? '').replace(/^\w+:/, '');
      const tamanho = /maxLength\s+value="(\d+)"/.exec(corpo)?.[1];
      const caption = atributo(attrs, 'msdata:Caption');
      const descricao = caption === undefined ? undefined : decodificarXml(caption);
      campos.push({
        nome: nomeCampo,
        tipo: tipo || '?',
        obrigatorio: atributo(attrs, 'minOccurs') !== '0',
        ...(tamanho === undefined ? {} : { tamanho: Number(tamanho) }),
        ...(descricao ? { descricao } : {}),
      });
    }
    tabelas.push({ nome, campos });
  }
  return tabelas;
}

export function formatarSchema(dataServer: string, tabelas: TabelaSchema[]): string {
  if (tabelas.length === 0) return `${dataServer}: o schema não tem tabelas reconhecíveis (use --raw para ver o XSD).`;
  const linhas: string[] = [];
  for (const t of tabelas) {
    linhas.push(`${t.nome} (${t.campos.length} campo(s))`);
    const largura = Math.max(...t.campos.map((c) => c.nome.length), 1);
    for (const c of t.campos) {
      const tipo = `${c.tipo}${c.tamanho === undefined ? '' : `(${c.tamanho})`}`;
      linhas.push(`  ${c.nome.padEnd(largura)}  ${tipo.padEnd(14)} ${c.obrigatorio ? 'obrigatório' : '           '}${c.descricao ? `  ${c.descricao}` : ''}`.trimEnd());
    }
  }
  return linhas.join('\n');
}

/**
 * O que o XML a gravar tem e o schema não: tabela ou campo com nome errado. O SaveRecord ignora campo que o
 * DataServer não conhece sem avisar, então um nome digitado errado "grava" sem gravar aquele valor.
 * Também lista, por tabela, os campos obrigatórios que não vieram (aviso: num registro que já existe o RM
 * pode completá-los).
 */
export function conferirContraSchema(registros: Registro[], tabelas: TabelaSchema[]): { erros: string[]; avisos: string[] } {
  const erros: string[] = [];
  const avisos: string[] = [];
  const porNome = new Map(tabelas.map((t) => [t.nome.toUpperCase(), t]));
  const vistos = new Set<string>();
  for (const r of registros) {
    const t = porNome.get(r.tabela.toUpperCase());
    if (!t) {
      if (!vistos.has(`t:${r.tabela}`)) erros.push(`a tabela ${r.tabela} não existe no DataServer (tem: ${tabelas.map((x) => x.nome).join(', ')})`);
      vistos.add(`t:${r.tabela}`);
      continue;
    }
    const conhecidos = new Set(t.campos.map((c) => c.nome.toUpperCase()));
    for (const campo of Object.keys(r.campos)) {
      const chave = `c:${t.nome}.${campo}`;
      if (!conhecidos.has(campo.toUpperCase()) && !vistos.has(chave)) {
        erros.push(`o campo ${r.tabela}.${campo} não existe no DataServer; o RM o ignoraria sem avisar`);
        vistos.add(chave);
      }
    }
    const enviados = new Set(Object.keys(r.campos).map((c) => c.toUpperCase()));
    const faltam = t.campos.filter((c) => c.obrigatorio && !enviados.has(c.nome.toUpperCase())).map((c) => c.nome);
    const chave = `o:${t.nome}:${faltam.join(',')}`;
    if (faltam.length && !vistos.has(chave)) {
      avisos.push(`${t.nome}: obrigatório(s) ausente(s) no XML: ${faltam.join(', ')}`);
      vistos.add(chave);
    }
  }
  return { erros, avisos };
}
