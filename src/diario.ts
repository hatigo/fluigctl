import { appendFileSync, closeSync, fsyncSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { garantirPastaSegura, pastaDeEstado } from './estado-local.js';
import { efeitoDosOperandos } from './fluig/api-catalogo.js';
import { efeitoDosOperandosRm } from './rm/api-catalogo.js';

/**
 * O diário de execução: uma linha por comando do `fluigctl`, de quem for (agente, pessoa ou a tela), para que a pessoa veja e analise o
 * que está sendo feito. Fica por usuário, em `$XDG_STATE_HOME/fluigctl/atividade/diario.jsonl` (arquivo 0600, pasta 0700).
 *
 * Nunca guarda código, conteúdo nem credenciais: do comando só ficam as palavras do comando, os operandos curtos (números, caminhos,
 * nomes) e os valores das opções que são nomes (servidor, processo, prazo). Texto livre (`--query`, `--campo`, `--comentario`…) vira `…`.
 * Gravar é melhor esforço: uma falha aqui nunca muda o resultado do comando.
 */
export type Ator = 'agente' | 'humano' | 'tela';
/** `servidor`: escreve num servidor; `arquivos`: escreve no projeto; `config`: muda cadastro ou skills; `sessao`: abre algo que fica de pé; `leitura`: só lê. */
export type Efeito = 'leitura' | 'servidor' | 'arquivos' | 'config' | 'sessao';
export interface EntradaDoDiario {
  em: string;
  ator: Ator;
  comando: string;
  efeito: Efeito;
  /** `--dry-run`: o efeito não aconteceu, só foi mostrado. */
  simulacao: boolean;
  servidor?: string;
  projeto: string;
  args: string;
  estado: 'ok' | 'erro' | 'iniciado';
  codigo?: number;
  mensagem?: string;
  ms?: number;
}

export function pastaDoDiario(): string {
  return pastaDeEstado('atividade');
}
const arquivoDoDiario = (): string => join(pastaDoDiario(), 'diario.jsonl');

const MAX_BYTES_DO_ARQUIVO = 1_000_000;
const MANTER_AO_ENXUGAR = 1000;
const MAX_BYTES_DA_LINHA = 3500;

/** Variáveis de ambiente que agentes e runners de automação definem, mesmo quando rodam dentro de um PTY. */
export const VARIAVEIS_DE_AGENTE = [
  'CLAUDECODE',
  'CURSOR_AGENT',
  'CODEX_CI',
  'CODEX_SANDBOX',
  'GEMINI_CLI',
  'ANTIGRAVITY_AGENT',
  'OPENCODE',
  'AIDER',
  'WINDSURF_AGENT',
  'CI',
] as const;

/** Quem está chamando: `FLUIGCTL_ATOR` manda; agentes e CI se anunciam por ambiente; sem terminal na entrada é um agente ou um script. */
export function detectarAtor(ambiente: NodeJS.ProcessEnv = process.env, stdinEhTerminal: boolean = !!process.stdin.isTTY): Ator {
  const forcado = ambiente['FLUIGCTL_ATOR'];
  if (forcado === 'agente' || forcado === 'humano') return forcado;
  if (VARIAVEIS_DE_AGENTE.some((k) => { const v = ambiente[k]; return typeof v === 'string' && v.length > 0 && v !== '0' && v.toLowerCase() !== 'false'; })) return 'agente';
  return stdinEhTerminal ? 'humano' : 'agente';
}

const SENSIVEIS = new Set(['query', 'campo', 'field', 'param', 'email', 'first-name', 'last-name', 'full-name', 'comentario', 'comment', 'motivo', 'password', 'senha', 'token', 'secret', 'valor', 'value', 'body', 'header', 'description', 'title', 'observacao', 'nota', 'sql', 'filter', 'key', 'context']);
/** Opções cujo valor é um nome ou um número, e por isso aparece no diário. */
const COM_VALOR = new Set(['server', 's', 'rm', 'from', 'to', 'process', 'status', 'solicitante', 'versao', 'desde', 'ate', 'limite', 'limit', 'since', 'file', 'xlsx', 'dir', 'forms', 'lane', 'persistence-type', 'dataset-name', 'document-id', 'parent-id', 'coligada', 'application', 'para', 'de', 'sep', 'parada-ha', 'principal', 'after', 'before', 'tipo', 'search', 'role', 'user', 'replaced-by', 'start', 'end', 'code', 'pool', 'movement', 'folder', 'parent', 'out', 'order', 'dataset', 'version', 'cron', 'requests', 'map', 'xml', 'sistema', 'from-form', 'to-form']);
const COM_SUBCOMANDO = new Set(['server', 'rm', 'sentence', 'db', 'sql', 'skill', 'diagram', 'form', 'group', 'process', 'dataset', 'request', 'logs', 'push', 'pull', 'script', 'mechanism', 'user', 'role', 'replacement', 'propose', 'proposals', 'questions', 'inbox', 'task', 'document', 'job', 'api', 'mcp', 'sim']);

const ESCRITA_NO_SERVIDOR = [/^push /, /^process release/, /^request (move|cancel|start|clone|observe|fire-job)/, /^logs install/, /^sql install/, /^group (add|add-member)/, /^request (move|cancel|start)/, /^group (add|add-member|remove-member|update|delete)/, /^user (create|update|activate|deactivate|add-group|remove-group|add-role|remove-role)/, /^role (create|update|delete|add-user|remove-user)/, /^replacement (set|remove)/, /^task assume/, /^document (upload|mkdir|move|delete)/, /^form records (create|update|delete|copy)/, /^dataset (sync|restore|enable|disable|delete)/, /^job (run|add|delete|reschedule)/, /^process (release|withdraw|delete-version|convert-requests)/, /^rm dataserver save/, /^watch$/];
const ESCRITA_EM_CONFIG = [/^server (add|rm|set-prod|import|password)/, /^rm (add|rm|password|set-prod)/, /^skill (install|uninstall)/, /^request prazos (set|add|rm|remove|reset)/];
const ESCRITA_EM_ARQUIVOS = [/^pull /, /^(dataset|form|script|mechanism|diagram) new/, /^diagram (add|timer|link|condition|assign|rename|remove|organize|straighten|undo|redo)/, /^sentence pull/, /^form bootstrap/, /^document download/];
const SESSAO = [/^ui$/, /^sim$/, /^mcp$/, /^diagram (open|close)/, /^form (open|close)/, /^server ui/];

export function efeitoDoComando(comando: string): Efeito {
  if (SESSAO.some((r) => r.test(comando))) return 'sessao';
  if (ESCRITA_NO_SERVIDOR.some((r) => r.test(comando))) return 'servidor';
  if (ESCRITA_EM_CONFIG.some((r) => r.test(comando))) return 'config';
  if (ESCRITA_EM_ARQUIVOS.some((r) => r.test(comando))) return 'arquivos';
  return 'leitura';
}

const curto = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const comTexto = (t: string): boolean => /\s/.test(t) || t.length > 120;

/** O que do comando vai para o diário: as palavras, os operandos curtos e as opções, sem os textos livres. */
export function descreverComando(argv: readonly string[]): { comando: string; efeito: Efeito; simulacao: boolean; servidor?: string; args: string } {
  const palavras: string[] = [];
  const operandos: string[] = [];
  const opcoes: string[] = [];
  const valores = new Map<string, string>();
  const limiteDePalavras = argv[0] === 'db' || argv[0] === 'propose' || (argv[0] === 'form' && argv[1] === 'records') || (argv[0] === 'rm' && argv[1] === 'dataserver') ? 3 : COM_SUBCOMANDO.has(argv[0] ?? '') ? 2 : 1;
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]!;
    if (t.startsWith('-')) {
      const [nome, junto] = t.replace(/^-+/, '').split(/=(.*)/s, 2) as [string, string | undefined];
      let valor = junto;
      if (valor === undefined && (COM_VALOR.has(nome) || SENSIVEIS.has(nome)) && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('-')) valor = argv[++i];
      if (valor === undefined) { opcoes.push(`--${nome}`); continue; }
      if (SENSIVEIS.has(nome)) opcoes.push(`--${nome}=…`);
      else { opcoes.push(`--${nome}=${comTexto(valor) ? '…' : curto(valor, 100)}`); if (!comTexto(valor)) valores.set(nome, valor); }
      continue;
    }
    if (palavras.length < limiteDePalavras && operandos.length === 0) palavras.push(t);
    else operandos.push(comTexto(t) ? '…' : curto(t, 100));
  }
  const comando = palavras.join(' ');
  // A cópia de registros lê na origem e escreve no destino: o servidor que conta (para o diário e para o porteiro) é o --to.
  const servidor = comando === 'form records copy'
    ? valores.get('to')
    : valores.get('server') ?? valores.get('s') ?? valores.get('rm') ?? (valores.get('from') && valores.get('to') ? `${valores.get('from')}→${valores.get('to')}` : valores.get('from'));
  const efeito: Efeito = comando === 'api call'
    ? (valores.has('rm') ? efeitoDosOperandosRm(operandos) : efeitoDosOperandos(operandos))
    : comando === 'pull widget' && argv.includes('--instalar-helper')
      ? 'servidor'
      : comando === 'sql run' && valores.has('rm')
        ? 'servidor'
        : efeitoDoComando(comando);
  return {
    comando,
    efeito,
    simulacao: argv.includes('--dry-run'),
    ...(servidor ? { servidor } : {}),
    args: curto([...operandos.slice(0, 3), ...opcoes].join(' '), 300),
  };
}

function garantirPasta(): void {
  garantirPastaSegura(pastaDoDiario(), 'do diário');
}

/** Mantém só as últimas linhas quando o arquivo passa do limite; o arquivo novo é outro (inode), e quem lia por posição recomeça. */
function enxugar(arquivo: string): void {
  const linhas = readFileSync(arquivo, 'utf8').split('\n').filter(Boolean);
  const temporario = `${arquivo}.${process.pid}.tmp`;
  const fd = openSync(temporario, 'wx', 0o600);
  try { writeFileSync(fd, linhas.slice(-MANTER_AO_ENXUGAR).join('\n') + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporario, arquivo);
}

export function registrar(entrada: Omit<EntradaDoDiario, 'em'> & { em?: string }): void {
  try {
    garantirPasta();
    const completa: EntradaDoDiario = { ...entrada, em: entrada.em ?? new Date().toISOString() };
    if (completa.mensagem !== undefined) completa.mensagem = curto(completa.mensagem.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' '), 300);
    let linha = JSON.stringify(completa);
    // Uma linha inteira por escrita, para que dois processos gravando ao mesmo tempo não se misturem.
    if (Buffer.byteLength(linha) > MAX_BYTES_DA_LINHA) linha = JSON.stringify({ ...completa, args: curto(completa.args, 100), mensagem: curto(completa.mensagem ?? '', 100), projeto: curto(completa.projeto, 200) });
    const arquivo = arquivoDoDiario();
    appendFileSync(arquivo, linha + '\n', { mode: 0o600 });
    if (statSync(arquivo).size > MAX_BYTES_DO_ARQUIVO) enxugar(arquivo);
  } catch { /* o diário é melhor esforço */ }
}

export interface LeituraDoDiario { entradas: EntradaDoDiario[]; posicao: number; geracao: string; reiniciado: boolean }

const entradaValida = (e: unknown): e is EntradaDoDiario => !!e && typeof e === 'object' && typeof (e as EntradaDoDiario).em === 'string' && typeof (e as EntradaDoDiario).comando === 'string' && typeof (e as EntradaDoDiario).ator === 'string';

/**
 * As entradas do diário, da mais antiga para a mais nova. Sem `desde`, as últimas `limite`; com `desde` e a mesma `geracao`, só o que veio
 * depois dessa posição (a tela pergunta de tempos em tempos). Se o arquivo foi enxugado (outra geração), recomeça do fim e avisa.
 */
export function lerDiario(opcoes: { desde?: number; geracao?: string; limite?: number } = {}): LeituraDoDiario {
  const limite = Math.max(1, Math.min(opcoes.limite ?? 200, 1000));
  try {
    const arquivo = arquivoDoDiario();
    const info = statSync(arquivo);
    const geracao = String(info.ino);
    const incremental = opcoes.desde !== undefined && opcoes.geracao === geracao && opcoes.desde <= info.size;
    const inicio = incremental ? opcoes.desde! : 0;
    const buffer = Buffer.alloc(info.size - inicio);
    const fd = openSync(arquivo, 'r');
    try { readSync(fd, buffer, 0, buffer.length, inicio); } finally { closeSync(fd); }
    // Uma linha incompleta (escrita em andamento) fica para a próxima leitura.
    const ultimaQuebra = buffer.lastIndexOf(0x0a);
    const lido = ultimaQuebra < 0 ? '' : buffer.subarray(0, ultimaQuebra + 1).toString('utf8');
    const entradas = lido.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) as unknown; } catch { return undefined; } }).filter(entradaValida);
    return { entradas: incremental ? entradas.slice(-1000) : entradas.slice(-limite), posicao: inicio + (ultimaQuebra < 0 ? 0 : ultimaQuebra + 1), geracao, reiniciado: opcoes.desde !== undefined && !incremental };
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === 'ENOENT') return { entradas: [], posicao: 0, geracao: '', reiniciado: opcoes.desde !== undefined };
    return { entradas: [], posicao: 0, geracao: '', reiniciado: false };
  }
}
