import { parse as parseJs, type Node } from 'acorn';
import { parse as parseHtml, type DefaultTreeAdapterTypes } from 'parse5';

import { checarDiagrama } from '../diagram/check.js';

/**
 * Confere o código de um projeto Fluig contra as regras mecânicas da skill fluig-patterns, sem rede.
 * O script do servidor roda em Rhino (ES5): sintaxe moderna só falha quando o Fluig executa. Módulo puro,
 * texto entra e achados saem; ler arquivos e imprimir é do comando.
 */
export type Severidade = 'erro' | 'aviso';
/** `rhino`: roda no servidor (ES5 obrigatório). `cliente`: roda no navegador. `html`: página de formulário. `diagrama`: um `.process`. */
export type Classe = 'rhino' | 'cliente' | 'html' | 'diagrama';

export interface Achado {
  arquivo: string;
  linha: number;
  coluna: number;
  regra: string;
  severidade: Severidade;
  mensagem: string;
}

export interface RegraInfo { id: string; severidade: Severidade; aplica: string; descricao: string }

export const REGRAS: RegraInfo[] = [
  { id: 'sintaxe', severidade: 'erro', aplica: 'todo .js', descricao: 'o arquivo não é JavaScript válido' },
  { id: 'es5-sintaxe', severidade: 'erro', aplica: 'servidor (Rhino)', descricao: 'sintaxe posterior ao ES5: arrow, template, destructuring, spread, default, for-of, class, async, ?. e ?? (let é permitido)' },
  { id: 'const-em-laco', severidade: 'erro', aplica: 'servidor (Rhino)', descricao: 'const dentro de for, for-in, for-of, while ou do-while: o Rhino guarda o valor da primeira iteração e as seguintes não o trocam' },
  { id: 'convencao-const', severidade: 'aviso', aplica: 'servidor (Rhino)', descricao: 'const fora de laço no código do servidor: prefira let ou var (dentro de um laço ele dá problema)' },
  { id: 'declaracao-repetida', severidade: 'aviso', aplica: 'servidor (Rhino)', descricao: 'let/const declarado duas vezes no mesmo escopo: é erro em JS moderno; as outras regras não rodam no arquivo' },
  { id: 'convencao-forEach', severidade: 'aviso', aplica: 'servidor (Rhino)', descricao: 'forEach é ES5 válido, mas a skill da equipe manda usar for' },
  { id: 'campo-desabilitado', severidade: 'erro', aplica: 'eventos e JS de formulário, HTML', descricao: 'disabled e setEnabled(false): o Fluig apaga o valor do campo desabilitado' },
  { id: 'ged-por-docapi', severidade: 'erro', aplica: 'servidor (Rhino)', descricao: 'docAPI.createDocument ou docAPI.createFolder: publicam com a permissão de quem executa a atividade e falham para quem não a tem na árvore do GED; use ECMDocumentService/ECMFolderService por SOAP como o usuário de serviço' },
  { id: 'interruptor-de-teste', severidade: 'erro', aplica: 'todo .js', descricao: 'USAR_STUB, MODO_TESTE ou MODO_DEBUG ligado (true) no código' },
  { id: 'default-fixo', severidade: 'aviso', aplica: 'servidor (Rhino)', descricao: 'getConstraintValue com valor padrão literal: padrão de teste esquecido no código' },
  { id: 'service-task-vazia', severidade: 'aviso', aplica: 'workflow/scripts', descricao: 'função servicetaskN sem comando e sem comentário' },
  { id: 'evento-lanca', severidade: 'aviso', aplica: 'servidor (Rhino)', descricao: 'throw fora de try/catch em beforeStateEntry, beforeTaskSave, afterProcessCreate ou createDataset' },
  { id: 'campo-inexistente', severidade: 'aviso', aplica: 'script de workflow', descricao: 'getCardValue/setCardValue com um nome que o formulário do processo não tem (só quando o cardIndex do .process liga ao formulário pelo .metadata do Studio)' },
  { id: 'diagrama-estrutura', severidade: 'erro', aplica: 'diagrama (.process)', descricao: 'o que o `diagram check` acha de estrutura: referência que não resolve, fluxo sem ponta, fonte ou ponto que falta (o Studio abre em branco ou quebra)' },
  { id: 'diagrama-padrao', severidade: 'aviso', aplica: 'diagrama (.process)', descricao: 'o que o `diagram check` acha de padrão: service task sem evento de erro, tarefa de tratamento e retorno (use `diagram check --except` para uma exceção)' },
  { id: 'retorno-ignorado', severidade: 'aviso', aplica: 'servidor (Rhino)', descricao: 'chamada a dsSetCardValue (direta ou por uma função do arquivo que devolve o resultado dela) cujo retorno é descartado: o dataset nunca lança erro, devolve uma linha result=error, e a gravação falha em silêncio' },
  { id: 'console-no-servidor', severidade: 'erro', aplica: 'servidor (Rhino)', descricao: 'console.log/warn/error/info/debug em código do servidor: o objeto console não existe no Rhino do Fluig (ReferenceError); use log.info, log.warn ou log.error' },
  { id: 'assinatura-evento', severidade: 'aviso', aplica: 'servidor (Rhino)', descricao: 'evento do Fluig (validateForm, displayFields, beforeStateEntry, beforeTaskSave, createDataset, servicetaskN...) com parâmetros extras ou fora da ordem esperada pelo servidor' },
  { id: 'colleague-sem-filtro', severidade: 'aviso', aplica: 'servidor (Rhino)', descricao: 'getDataset("colleague" ou "colleagueGroup") sem constraints carrega todos os usuários da empresa em memória no Rhino; passe ao menos um filtro' },
  { id: 'credencial-no-codigo', severidade: 'aviso', aplica: 'todo .js', descricao: 'senha, token ou segredo escrito no código' },
];

/**
 * Decide como conferir um arquivo pelo caminho (com `/`). Nada a conferir devolve `undefined`.
 * Servidor: datasets, scripts de workflow, mecanismos e eventos (globais e de formulário).
 */
export function classeDoArquivo(caminho: string): Classe | undefined {
  const partes = caminho.split('/').filter(Boolean);
  const nome = partes[partes.length - 1] ?? '';
  if (/(^|\/)(node_modules|\.git|dist)\//.test(`/${caminho}`)) return undefined;
  if (/\.process$/i.test(nome)) return 'diagrama';
  if (/\.html?$/i.test(nome)) return partes.includes('forms') ? 'html' : undefined;
  if (!/\.js$/i.test(nome) || /\.min\.js$/i.test(nome)) return undefined;
  const pai = partes[partes.length - 2];
  const dentro = (pasta: string): boolean => partes.slice(0, -1).includes(pasta);
  if (pai === 'events' || pai === 'mechanisms' || dentro('datasets')) return 'rhino';
  if (pai === 'scripts' && partes[partes.length - 3] === 'workflow') return 'rhino';
  if (dentro('forms')) return 'cliente';
  return undefined;
}

interface Pos { line: number; column: number }
type N = Node & { [chave: string]: unknown };
const POR_ARQUIVO_VAZIO: Achado[] = [];

function filhos(no: N): N[] {
  const saida: N[] = [];
  for (const [chave, valor] of Object.entries(no)) {
    if (chave === 'loc' || chave === 'type') continue;
    for (const v of Array.isArray(valor) ? valor : [valor]) {
      if (v && typeof v === 'object' && typeof (v as { type?: unknown }).type === 'string') saida.push(v as N);
    }
  }
  return saida;
}

function percorrer(no: N, visita: (n: N, pais: N[]) => void, pais: N[] = []): void {
  visita(no, pais);
  const adiante = [...pais, no];
  for (const f of filhos(no)) percorrer(f, visita, adiante);
}

const SWITCHES = new Set(['USAR_STUB', 'MODO_TESTE', 'MODO_DEBUG']);
/** Datasets que contam a falha numa linha de retorno em vez de lançar erro: quem os chama e não lê o retorno não vê a falha. */
const DATASETS_DE_RETORNO = new Set(['dsSetCardValue']);

/** `DatasetFactory.getDataset("dsSetCardValue", ...)` (ou `getDataset(...)` solto): o nome do dataset de retorno, se for um. */
function datasetDeRetorno(n: N | undefined): string | undefined {
  if (!n || n.type !== 'CallExpression') return undefined;
  const c = n['callee'] as N;
  const nome = c.type === 'MemberExpression' && !c['computed'] ? nomeDe(c['property'] as N) : nomeDe(c);
  const primeiro = (n['arguments'] as N[])[0];
  if (nome !== 'getDataset' || !primeiro || primeiro.type !== 'Literal' || typeof primeiro['value'] !== 'string') return undefined;
  return DATASETS_DE_RETORNO.has(primeiro['value']) ? primeiro['value'] : undefined;
}

/** As funções do arquivo que devolvem o resultado de um dataset de retorno (`return getDataset(...)` ou `var r = getDataset(...); return r`). */
function funcoesQueDevolvemRetorno(ast: N): Map<string, string> {
  const achadas = new Map<string, string>();
  percorrer(ast, (n) => {
    if (n.type !== 'FunctionDeclaration') return;
    const nome = nomeDe(n['id'] as N);
    if (!nome) return;
    const variaveis = new Map<string, string>();
    let devolve: string | undefined;
    percorrer(n['body'] as N, (m) => {
      if (m.type === 'VariableDeclarator' && nomeDe(m['id'] as N)) {
        const ds = datasetDeRetorno(m['init'] as N | undefined);
        if (ds) variaveis.set(nomeDe(m['id'] as N)!, ds);
      }
      if (m.type === 'ReturnStatement') {
        const arg = m['argument'] as N | undefined;
        devolve = datasetDeRetorno(arg) ?? (arg && arg.type === 'Identifier' ? variaveis.get(nomeDe(arg)!) : undefined) ?? devolve;
      }
    });
    if (devolve) achadas.set(nome, devolve);
  });
  return achadas;
}

const EVENTOS_QUE_NAO_LANCAM = new Set(['beforeStateEntry', 'beforeTaskSave', 'afterProcessCreate', 'createDataset']);
const METODOS_CONSOLE = new Set(['log', 'warn', 'error', 'info', 'debug', 'dir', 'table', 'trace']);
const DATASETS_CAROS_SEM_FILTRO = new Set(['colleague', 'colleagueGroup']);
const ASSINATURAS_DE_EVENTO: Record<string, readonly string[]> = {
  displayFields: ['form', 'customHTML'],
  enableFields: ['form'],
  inputFields: ['form'],
  validateForm: ['form'],
  beforeStateEntry: ['sequenceId'],
  afterStateEntry: ['sequenceId'],
  beforeStateLeave: ['sequenceId'],
  afterStateLeave: ['sequenceId'],
  beforeTaskSave: ['colleagueId', 'nextSequenceId', 'userList'],
  afterTaskSave: ['colleagueId', 'nextSequenceId', 'userList'],
  beforeTaskComplete: ['colleagueId', 'nextSequenceId', 'userList'],
  afterTaskComplete: ['colleagueId', 'nextSequenceId', 'userList'],
  afterProcessCreate: ['processId'],
  beforeCancelProcess: ['colleagueId', 'processId'],
  afterCancelProcess: ['colleagueId', 'processId'],
  beforeProcessFinish: ['processId'],
  afterProcessFinish: ['processId'],
  createDataset: ['fields', 'constraints', 'sortFields'],
};
const NOME_DE_CREDENCIAL = /^(senha|password|passwd|pwd|secret|segredo|token|apikey|api_key)$/i;

function temDeclaracaoLocal(ast: N, nome: string): boolean {
  let achou = false;
  percorrer(ast, (n) => {
    if (achou) return;
    if (n.type === 'VariableDeclarator' && nomeDe(n['id'] as N) === nome) achou = true;
    if (n.type === 'FunctionDeclaration' && nomeDe(n['id'] as N) === nome) achou = true;
  });
  return achou;
}

function semConstraint(args: readonly N[]): boolean {
  if (args.length < 3) return true;
  const c = args[2]!;
  if (c.type === 'Literal' && c['value'] === null) return true;
  if (c.type === 'Identifier' && c['name'] === 'undefined') return true;
  if (c.type === 'ArrayExpression' && (c['elements'] as unknown[]).length === 0) return true;
  return false;
}

const nomeDe = (n: N | undefined): string | undefined => {
  if (!n) return undefined;
  if (n.type === 'Identifier') return n['name'] as string;
  if (n.type === 'Literal' && typeof n['value'] === 'string') return n['value'];
  return undefined;
};
const ehLiteral = (n: N | undefined, valor: unknown): boolean => !!n && n.type === 'Literal' && n['value'] === valor;

/** O `throw` chega a quem chamou? Dentro de um try com catch, não; no catch ou no finally, sim. */
function lancamentosQueEscapam(corpo: N): N[] {
  const achados: N[] = [];
  const ande = (n: N, protegido: boolean): void => {
    if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') return;
    if (n.type === 'ThrowStatement' && !protegido) achados.push(n);
    if (n.type === 'TryStatement') {
      const tem = !!n['handler'];
      ande(n['block'] as N, protegido || tem);
      if (n['handler']) ande(n['handler'] as N, protegido);
      if (n['finalizer']) ande(n['finalizer'] as N, protegido);
      return;
    }
    for (const f of filhos(n)) ande(f, protegido);
  };
  ande(corpo, false);
  return achados;
}

const LACOS = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement']);
const FUNCOES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** A declaração está dentro de um laço, sem uma função no meio (uma função dentro do laço tem o próprio escopo a cada chamada). */
function dentroDeLaco(pais: readonly N[]): boolean {
  for (let i = pais.length - 1; i >= 0; i--) {
    if (FUNCOES.has(pais[i]!.type)) return false;
    if (LACOS.has(pais[i]!.type)) return true;
  }
  return false;
}

function lintarJs(arquivo: string, texto: string, classe: 'rhino' | 'cliente'): Achado[] {
  const achados: Achado[] = [];
  const add = (pos: Pos, regra: string, severidade: Severidade, mensagem: string): void => {
    achados.push({ arquivo, linha: pos.line, coluna: pos.column + 1, regra, severidade, mensagem });
  };
  let ast: N;
  const comentarios: Array<[number, number]> = [];
  // `for each (x in y)` é extensão do Rhino (o template do Studio usa) e o Fluig executa; o parser padrão a recusa.
  // Trocar `each` por espaços mantém as posições e o for-in que sobra é o que importa para as regras.
  const fonte = texto.replace(/\bfor\s+each\s*\(/g, (m) => m.replace('each', '    '));
  try {
    ast = parseJs(fonte, { ecmaVersion: 'latest', sourceType: 'script', locations: true, allowReturnOutsideFunction: true, allowHashBang: true, onComment: (_bloco, _texto, inicio, fim) => { comentarios.push([inicio, fim]); } }) as unknown as N;
  } catch (erro) {
    const e = erro as { message: string; loc?: Pos };
    const posicao = e.loc ?? { line: 1, column: 0 };
    if (classe === 'rhino' && /has already been declared/.test(e.message)) {
      add(posicao, 'declaracao-repetida', 'aviso', `${e.message.replace(/\s*\(\d+:\d+\)$/, '')}: let/const declarado duas vezes no mesmo escopo é erro em JS moderno, e o Rhino pode aceitar; use var ou outro nome (as outras regras não rodaram neste arquivo)`);
    } else {
      add(posicao, 'sintaxe', 'erro', `JavaScript inválido: ${e.message.replace(/\s*\(\d+:\d+\)$/, '')} (o lint só entende JavaScript padrão e a extensão for each do Rhino)`);
    }
    return achados;
  }
  const loc = (n: N): Pos => (n['loc'] as { start: Pos }).start;
  const rhino = classe === 'rhino';
  const devolvemRetorno = rhino ? funcoesQueDevolvemRetorno(ast) : new Map<string, string>();
  const consoleDeclarado = rhino && temDeclaracaoLocal(ast, 'console');
  const es5 = (n: N, o: string): void => add(loc(n), 'es5-sintaxe', 'erro', `${o} não existe no Rhino do Fluig (ES5): escreva com var e function`);

  percorrer(ast, (n, pais) => {
    const dentroDePadrao = pais.some((p) => p.type === 'ObjectPattern' || p.type === 'ArrayPattern');
    if (rhino) {
      switch (n.type) {
        case 'VariableDeclaration':
          // let é permitido. const dá problema em laço (o Rhino guarda o valor da primeira iteração); fora dele é só preferência.
          if (n['kind'] === 'const') {
            if (dentroDeLaco(pais)) add(loc(n), 'const-em-laco', 'erro', 'const dentro de laço: o Rhino guarda o valor da primeira iteração e as seguintes não o trocam; use let ou var');
            else add(loc(n), 'convencao-const', 'aviso', 'const no código do servidor: prefira let ou var (dentro de um laço ele dá problema: o Rhino guarda o valor da primeira iteração)');
          }
          break;
        case 'ArrowFunctionExpression': es5(n, 'função de seta (=>)'); break;
        case 'TemplateLiteral': es5(n, 'template string (`...`)'); break;
        case 'ObjectPattern': case 'ArrayPattern': es5(n, 'destructuring'); break;
        case 'SpreadElement': case 'RestElement': es5(n, 'spread/rest (...)'); break;
        case 'AssignmentPattern': if (!dentroDePadrao) es5(n, 'valor padrão de parâmetro'); break;
        case 'ForOfStatement': es5(n, 'for...of'); break;
        case 'ClassDeclaration': case 'ClassExpression': es5(n, 'class'); break;
        case 'AwaitExpression': es5(n, 'await'); break;
        case 'ChainExpression': es5(n, 'encadeamento opcional (?.)'); break;
        case 'LogicalExpression': if (n['operator'] === '??') es5(n, 'coalescência nula (??)'); break;
        case 'BinaryExpression': if (n['operator'] === '**') es5(n, 'operador **'); break;
        case 'Property': if (!dentroDePadrao && (n['shorthand'] || n['computed'] || n['method'])) es5(n, 'propriedade abreviada, calculada ou método de objeto'); break;
        case 'FunctionDeclaration': case 'FunctionExpression':
          if (n['async']) es5(n, 'async');
          if (n['generator']) es5(n, 'generator (function*)');
          break;
        default: break;
      }
      if (n.type === 'CallExpression') {
        const c = n['callee'] as N;
        if (c.type === 'MemberExpression' && !c['computed'] && nomeDe(c['property'] as N) === 'forEach') {
          add(loc(n), 'convencao-forEach', 'aviso', 'a skill da equipe manda usar for em vez de forEach no código do servidor');
        }
      }
    }

    // O retorno de um dataset que conta a falha numa linha (dsSetCardValue) jogado fora: a gravação pode falhar e ninguém vê.
    if (rhino && n.type === 'ExpressionStatement') {
      const chamada = n['expression'] as N;
      const direto = datasetDeRetorno(chamada);
      const nomeLocal = chamada.type === 'CallExpression' && (chamada['callee'] as N).type === 'Identifier' ? nomeDe(chamada['callee'] as N) : undefined;
      const ds = direto ?? (nomeLocal ? devolvemRetorno.get(nomeLocal) : undefined);
      if (ds) {
        add(loc(n), 'retorno-ignorado', 'aviso', `o retorno de ${ds} é descartado${direto ? '' : ` (${nomeLocal} devolve o resultado dele)`}: esse dataset nunca lança erro, devolve uma linha com result="error" e a mensagem; confira o result, senão a gravação falha em silêncio`);
      }
    }

    if (n.type === 'CallExpression') {
      const c = n['callee'] as N;
      const args = n['arguments'] as N[];
      const metodo = c.type === 'MemberExpression' && !c['computed'] ? nomeDe(c['property'] as N) : undefined;
      if (rhino && metodo === 'setEnabled' && ehLiteral(args[0], false)) {
        add(loc(n), 'campo-desabilitado', 'erro', 'setEnabled(false) faz o Fluig apagar o valor do campo; trave com readonly ou data-readonly');
      }
      if (rhino && (metodo === 'createDocument' || metodo === 'createFolder') && c.type === 'MemberExpression' && nomeDe(c['object'] as N) === 'docAPI') {
        add(loc(n), 'ged-por-docapi', 'erro', `docAPI.${metodo} publica com a permissão de quem executa a atividade e falha para quem não a tem na árvore do GED (e a exceção suja a transação, escondendo a causa); use ${metodo === 'createDocument' ? 'ECMDocumentService (copyDocumentToUploadArea + createSimpleDocument)' : 'ECMFolderService (createSimpleFolder)'} por SOAP como o usuário de serviço`);
      }
      if (!rhino && (metodo === 'prop' || metodo === 'attr') && ehLiteral(args[0], 'disabled') && args.length > 1 && !ehLiteral(args[1], false)) {
        add(loc(n), 'campo-desabilitado', 'erro', 'campo desabilitado não é enviado e o Fluig apaga o valor; trave com readonly ou data-readonly');
      }
      if (rhino && (nomeDe(c) === 'getConstraintValue' || metodo === 'getConstraintValue') && args.length >= 3 && args[2]!.type === 'Literal' && args[2]!['value'] !== '' && args[2]!['value'] !== null) {
        add(loc(n), 'default-fixo', 'aviso', 'valor padrão literal em getConstraintValue: confira que não é um valor de teste esquecido');
      }
      if (rhino && !consoleDeclarado && c.type === 'MemberExpression' && !c['computed'] && nomeDe(c['object'] as N) === 'console' && metodo && METODOS_CONSOLE.has(metodo)) {
        add(loc(n), 'console-no-servidor', 'erro', `console.${metodo} não existe no Rhino do Fluig (ReferenceError em execução); use log.info, log.warn ou log.error`);
      }
      if (rhino && (nomeDe(c) === 'getDataset' || metodo === 'getDataset') && args[0]?.type === 'Literal' && typeof args[0]['value'] === 'string' && DATASETS_CAROS_SEM_FILTRO.has(args[0]['value']) && semConstraint(args)) {
        const dsNome = args[0]['value'];
        add(loc(n), 'colleague-sem-filtro', 'aviso', `getDataset("${dsNome}", ...) sem constraints carrega todos os registros de ${dsNome} em memória no Rhino; passe ao menos um filtro (ex.: colleagueId, mail ou active=true)`);
      }
    }

    // Interruptor de teste ligado: `var MODO_TESTE = true` ou `MODO_TESTE = true`.
    if (n.type === 'VariableDeclarator' && SWITCHES.has(nomeDe(n['id'] as N) ?? '') && ehLiteral(n['init'] as N, true)) {
      add(loc(n), 'interruptor-de-teste', 'erro', `${nomeDe(n['id'] as N)} está ligado (true): desligue antes de commitar`);
    }
    if (n.type === 'AssignmentExpression' && n['operator'] === '=' && SWITCHES.has(nomeDe(n['left'] as N) ?? '') && ehLiteral(n['right'] as N, true)) {
      add(loc(n), 'interruptor-de-teste', 'erro', `${nomeDe(n['left'] as N)} está ligado (true): desligue antes de commitar`);
    }

    // Senha escrita no código: nome de credencial recebendo texto.
    const chave = n.type === 'VariableDeclarator' ? (n['id'] as N) : n.type === 'Property' ? (n['key'] as N) : undefined;
    const valor = n.type === 'VariableDeclarator' ? (n['init'] as N | undefined) : n.type === 'Property' ? (n['value'] as N) : undefined;
    if (chave && valor && NOME_DE_CREDENCIAL.test(nomeDe(chave) ?? '') && valor.type === 'Literal' && typeof valor['value'] === 'string' && valor['value'] !== '') {
      add(loc(n), 'credencial-no-codigo', 'aviso', `${nomeDe(chave)} recebe um texto fixo no código: credencial não vai para o git`);
    }

    if (rhino && n.type === 'FunctionDeclaration') {
      const nome = nomeDe(n['id'] as N) ?? '';
      const corpo = n['body'] as N;
      const semComentario = !comentarios.some(([inicio, fim]) => inicio >= corpo.start && fim <= corpo.end);
      if (/^servicetask\d+$/.test(nome) && (corpo['body'] as N[]).length === 0 && semComentario) {
        add(loc(n), 'service-task-vazia', 'aviso', `${nome} está vazia e sem comentário: parece implementada e não faz nada; diga no comentário que está pendente e registre no log`);
      }
      if (EVENTOS_QUE_NAO_LANCAM.has(nome)) {
        for (const t of lancamentosQueEscapam(n['body'] as N)) {
          add(loc(t), 'evento-lanca', 'aviso', `${nome} lança fora de try/catch: ${nome === 'createDataset' ? 'devolva uma linha com STATUS=ERROR e MESSAGE' : 'um erro aqui trava o movimento do usuário; capture e registre com log.error'}`);
        }
      }
      if (pais.length === 1 && pais[0]?.type === 'Program') {
        const esperados = ASSINATURAS_DE_EVENTO[nome] ?? (/^servicetask\d+$/.test(nome) ? ['attempt', 'message'] : undefined);
        if (esperados) {
          const params = (n['params'] as N[]).map((p) => nomeDe(p) ?? '?');
          if (params.length > esperados.length) {
            add(loc(n), 'assinatura-evento', 'aviso', `${nome} recebe no máximo ${esperados.length} parâmetro(s) (${esperados.join(', ')}), mas foi declarada com ${params.length}: os extras ficam undefined no Fluig`);
          } else if (params.length >= 2) {
            const mapa = new Map(esperados.map((e, i) => [e.toLowerCase(), i]));
            const trocado = params.some((p, i) => {
              const esperadoIdx = mapa.get(p.toLowerCase());
              return esperadoIdx !== undefined && esperadoIdx !== i;
            });
            if (trocado) {
              add(loc(n), 'assinatura-evento', 'aviso', `${nome}(${params.join(', ')}) tem parâmetros fora da ordem do Fluig; a assinatura esperada é ${nome}(${esperados.join(', ')})`);
            }
          }
        }
      }
    }
  });
  return achados;
}

/** A linha do elemento com esse id no XML (1 quando o `onde` é um caminho do pictograma, que não tem linha própria). */
function linhaDoId(texto: string, onde: string): number {
  if (!/^[A-Za-z_][\w.-]*$/.test(onde)) return 1;
  const i = texto.indexOf(`id="${onde}"`);
  return i < 0 ? 1 : texto.slice(0, i).split('\n').length;
}

/**
 * O `diagram check` como achados do lint. A estrutura mantém o nível que ele dá; o padrão (a service task e o seu tratamento de
 * erro) vira aviso, porque o lint não recebe o `--except` com que o humano libera uma service task do padrão.
 */
function lintarDiagrama(arquivo: string, texto: string): Achado[] {
  let achados: ReturnType<typeof checarDiagrama>;
  try { achados = checarDiagrama(texto); } catch (erro) {
    return [{ arquivo, linha: 1, coluna: 1, regra: 'diagrama-estrutura', severidade: 'erro', mensagem: `não consegui ler o diagrama: ${erro instanceof Error ? erro.message : String(erro)}` }];
  }
  return achados.map((a) => ({
    arquivo, linha: linhaDoId(texto, a.onde), coluna: 1,
    regra: a.grupo === 'estrutura' ? 'diagrama-estrutura' : 'diagrama-padrao',
    severidade: a.grupo === 'padrao' ? 'aviso' : a.nivel,
    mensagem: `${a.onde ? `[${a.onde}] ` : ''}${a.mensagem}`,
  }));
}

const CAMPOS = new Set(['input', 'select', 'textarea']);

function lintarHtml(arquivo: string, texto: string): Achado[] {
  const achados: Achado[] = [];
  const raiz = parseHtml(texto.replace(/^﻿/, ''), { sourceCodeLocationInfo: true });
  const ande = (n: DefaultTreeAdapterTypes.ParentNode): void => {
    for (const filho of n.childNodes) {
      if ('tagName' in filho) {
        const el = filho as DefaultTreeAdapterTypes.Element;
        if (CAMPOS.has(el.tagName) && el.attrs.some((a) => a.name === 'disabled')) {
          const l = el.sourceCodeLocation;
          achados.push({ arquivo, linha: l?.startLine ?? 1, coluna: l?.startCol ?? 1, regra: 'campo-desabilitado', severidade: 'erro', mensagem: `<${el.tagName} disabled>: o campo não é enviado e o Fluig apaga o valor; use readonly (texto), data-readonly (select) ou pointer-events:none (radio)` });
        }
        if (el.tagName === 'template') ande((el as unknown as { content: DefaultTreeAdapterTypes.DocumentFragment }).content);
        ande(el);
      }
    }
  };
  ande(raiz);
  return achados;
}

/**
 * Confere um arquivo. `caminho` usa `/` e é relativo ao projeto; `undefined` na classe = nada a conferir. `classeForcada` vale
 * quando quem chama já sabe o que o arquivo é (o `push dataset` sabe que é código de servidor, esteja onde estiver).
 */
export function lintarArquivo(caminho: string, texto: string, classeForcada?: Classe): Achado[] {
  const classe = classeForcada ?? classeDoArquivo(caminho);
  if (!classe) return POR_ARQUIVO_VAZIO;
  if (classe === 'diagrama') return lintarDiagrama(caminho, texto).sort((a, b) => a.linha - b.linha);
  if (classe === 'html') return lintarHtml(caminho, texto);
  const achados = lintarJs(caminho, texto, classe);
  return achados.sort((a, b) => a.linha - b.linha || a.coluna - b.coluna);
}
