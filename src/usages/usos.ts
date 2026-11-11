import { parse as parseJs, type Node } from 'acorn';

/**
 * "Onde é usado": dado o nome de um dataset, o código de uma sentença do RM, um mecanismo ou um processo, acha as
 * referências no código do projeto. O JS é lido como árvore (o nome numa chamada `DatasetFactory.getDataset("dsX")`
 * é uso; o nome num comentário é só citação); o resto (formulário HTML, diagrama, sentença) é busca de texto por linha.
 * Módulo puro: os arquivos entram já lidos.
 */
export interface ArquivoLido { caminho: string; texto: string }

/** `chamada`: o nome em getDataset("..."). `texto`: outro texto com o nome. `mensagem`: dentro de log.* ou throw, que cita e não usa. */
export type TipoDeUso = 'chamada' | 'texto' | 'mensagem' | 'comentario';
export interface Uso { arquivo: string; linha: number; tipo: TipoDeUso; trecho: string }
export interface ResultadoUsos {
  nome: string;
  /** Arquivos que definem o item (o dataset, a sentença, o mecanismo ou o diagrama com esse nome). */
  definidoEm: string[];
  usos: Uso[];
}
export interface ChamadaDinamica { arquivo: string; linha: number }

/** O papel do arquivo no projeto, para agrupar a saída. */
export function categoriaDoArquivo(caminho: string): string {
  const partes = caminho.split('/');
  const pai = partes[partes.length - 2];
  if (/\.process$/i.test(caminho)) return 'diagrama';
  if (partes.includes('datasets')) return 'dataset';
  if (pai === 'scripts' && partes[partes.length - 3] === 'workflow') return 'script de workflow';
  if (pai === 'mechanisms') return 'mecanismo';
  if (partes.includes('forms')) return pai === 'events' ? 'evento de formulário' : 'formulário';
  if (pai === 'events') return 'evento global';
  if (partes.includes('sentencas') || /\.sql$/i.test(caminho)) return 'sentença';
  if (partes.includes('wcm')) return 'widget';
  if (partes.includes('templates_email')) return 'e-mail';
  return 'outro';
}

interface LinhaDoArquivo { linha: number; texto: string; tipo: TipoDeUso; chamada: boolean }
interface Indexado { caminho: string; linhas: string[]; refs: LinhaDoArquivo[]; dinamicas: ChamadaDinamica[] }

type N = Node & { [chave: string]: unknown };
const filhos = (no: N): N[] => {
  const saida: N[] = [];
  for (const [chave, valor] of Object.entries(no)) {
    if (chave === 'loc' || chave === 'type') continue;
    for (const v of Array.isArray(valor) ? valor : [valor]) if (v && typeof v === 'object' && typeof (v as { type?: unknown }).type === 'string') saida.push(v as N);
  }
  return saida;
};
const nomeDoCallee = (callee: N): string | undefined => (callee.type === 'Identifier' ? (callee['name'] as string) : callee.type === 'MemberExpression' && !callee['computed'] ? ((callee['property'] as N)['name'] as string | undefined) : undefined);

/** A tabela de referências de um arquivo JS: cada texto literal e cada comentário, com a linha. `undefined` se não parsear. */
function referenciasDeJs(texto: string): { refs: LinhaDoArquivo[]; dinamicas: number[] } | undefined {
  const refs: LinhaDoArquivo[] = [];
  const dinamicas: number[] = [];
  const comentarios: Array<{ texto: string; linha: number }> = [];
  let ast: N;
  try {
    // for each (x in y) é extensão do Rhino que o Fluig executa; trocar `each` por espaços mantém as posições.
    const fonte = texto.replace(/\bfor\s+each\s*\(/g, (m) => m.replace('each', '    '));
    ast = parseJs(fonte, {
      ecmaVersion: 'latest', sourceType: 'script', locations: true, allowReturnOutsideFunction: true, allowHashBang: true,
      onComment: (_b, t, _i, _f, inicio) => { comentarios.push({ texto: t, linha: (inicio as unknown as { line: number }).line }); },
    }) as unknown as N;
  } catch { return undefined; }
  const linhaDe = (n: N): number => (n['loc'] as { start: { line: number } }).start.line;
  // Um texto dentro de log.info(...) ou de um throw é uma mensagem que cita o nome, não um uso dele.
  const emMensagem = (pais: N[]): boolean => pais.some((p) => p.type === 'ThrowStatement' || (p.type === 'CallExpression' && (p['callee'] as N).type === 'MemberExpression' && ((p['callee'] as N)['object'] as N).type === 'Identifier' && ((p['callee'] as N)['object'] as N)['name'] === 'log'));
  const visita = (n: N, pais: N[]): void => {
    const pai = pais[pais.length - 1];
    if (n.type === 'Literal' && typeof n['value'] === 'string') {
      const chamada = !!pai && pai.type === 'CallExpression' && (pai['arguments'] as N[])[0] === n && nomeDoCallee(pai['callee'] as N) === 'getDataset';
      refs.push({ linha: linhaDe(n), texto: n['value'], tipo: chamada ? 'chamada' : emMensagem(pais) ? 'mensagem' : 'texto', chamada });
    } else if (n.type === 'TemplateElement') {
      refs.push({ linha: linhaDe(n), texto: String((n['value'] as { cooked?: string }).cooked ?? ''), tipo: emMensagem(pais) ? 'mensagem' : 'texto', chamada: false });
    } else if (n.type === 'CallExpression' && nomeDoCallee(n['callee'] as N) === 'getDataset') {
      const primeiro = (n['arguments'] as N[])[0];
      if (primeiro && !(primeiro.type === 'Literal' && typeof primeiro['value'] === 'string')) dinamicas.push(linhaDe(n));
    }
    const abaixo = [...pais, n];
    for (const f of filhos(n)) visita(f, abaixo);
  };
  visita(ast, []);
  for (const c of comentarios) refs.push({ linha: c.linha, texto: c.texto, tipo: 'comentario', chamada: false });
  return { refs, dinamicas };
}

const MAX_TRECHO = 140;
const trechoDe = (linha: string, nome: string): string => {
  const t = linha.trim().replace(/\s+/g, ' ');
  if (t.length <= MAX_TRECHO) return t;
  const i = Math.max(0, t.indexOf(nome) - 50);
  return `${i > 0 ? '…' : ''}${t.slice(i, i + MAX_TRECHO)}…`;
};

const escapar = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** O nome inteiro: sem letra, número ou _ colado (`dsA` não acha `dsAB`). */
const cercado = (nome: string): RegExp => new RegExp(`(?<![A-Za-z0-9_])${escapar(nome)}(?![A-Za-z0-9_])`);

export class IndiceDoProjeto {
  private readonly arquivos: Indexado[];

  constructor(lidos: readonly ArquivoLido[]) {
    this.arquivos = lidos.map(({ caminho, texto }) => {
      const linhas = texto.split(/\r\n|\r|\n/);
      if (/\.js$/i.test(caminho)) {
        const js = referenciasDeJs(texto);
        if (js) return { caminho, linhas, refs: js.refs, dinamicas: js.dinamicas.map((linha) => ({ arquivo: caminho, linha })) };
      }
      // Não é JS (ou não parseia): busca por linha.
      return { caminho, linhas, refs: linhas.map((t, i): LinhaDoArquivo => ({ linha: i + 1, texto: t, tipo: 'texto', chamada: false })), dinamicas: [] };
    });
  }

  /** `getDataset(nomeEmVariavel)`: o dataset chamado não dá para saber, então um uso pode ficar de fora. */
  dinamicas(): ChamadaDinamica[] { return this.arquivos.flatMap((a) => a.dinamicas); }

  private defineO(a: Indexado, nome: string): boolean {
    const arquivo = a.caminho.split('/').pop() ?? '';
    if (arquivo.replace(/\.[^.]*$/, '') === nome) return true;
    // Sentença: o código vem no cabeçalho `-- codigo: <código>`.
    return /\.sql$/i.test(a.caminho) && a.linhas.some((l) => new RegExp(`^\\s*--\\s*codigo\\s*:\\s*${escapar(nome)}\\s*$`, 'i').test(l));
  }

  procurar(nome: string): ResultadoUsos {
    const re = cercado(nome);
    const definidoEm: string[] = [];
    const usos: Uso[] = [];
    for (const a of this.arquivos) {
      if (this.defineO(a, nome)) { definidoEm.push(a.caminho); continue; }
      const vistos = new Set<string>();
      for (const r of a.refs) {
        if (!re.test(r.texto)) continue;
        // Um texto com várias linhas (comentário de bloco): a linha certa é a que tem o nome.
        const dentro = r.texto.split(/\r\n|\r|\n/);
        const deslocamento = dentro.findIndex((l) => re.test(l));
        const linha = r.linha + Math.max(0, deslocamento);
        const chave = `${linha}:${r.tipo}`;
        if (vistos.has(chave)) continue;
        vistos.add(chave);
        usos.push({ arquivo: a.caminho, linha, tipo: r.tipo, trecho: trechoDe(a.linhas[linha - 1] ?? dentro[Math.max(0, deslocamento)] ?? '', nome) });
      }
    }
    usos.sort((x, y) => (x.arquivo < y.arquivo ? -1 : x.arquivo > y.arquivo ? 1 : x.linha - y.linha));
    return { nome, definidoEm: definidoEm.sort(), usos };
  }
}

export interface NoDeUso { nome: string; definidoEm: string[]; usos: Uso[]; indiretos: NoDeUso[] }

/**
 * Quem usa o item e, indo além, quem usa os datasets que o usam: o que quebra se a sentença mudar. `profundidade` 1 é só o
 * uso direto. Um dataset já visitado não é expandido de novo (ciclos, e o mesmo dataset por dois caminhos).
 */
export function usosEmArvore(indice: IndiceDoProjeto, nome: string, profundidade: number, visitados: Set<string> = new Set([nome])): NoDeUso {
  const direto = indice.procurar(nome);
  const no: NoDeUso = { ...direto, indiretos: [] };
  if (profundidade <= 1) return no;
  for (const uso of direto.usos) {
    if (categoriaDoArquivo(uso.arquivo) !== 'dataset' || uso.tipo === 'comentario' || uso.tipo === 'mensagem') continue;
    const dataset = (uso.arquivo.split('/').pop() ?? '').replace(/\.js$/i, '');
    if (!dataset || visitados.has(dataset)) continue;
    visitados.add(dataset);
    no.indiretos.push(usosEmArvore(indice, dataset, profundidade - 1, visitados));
  }
  return no;
}
