import { normalizar } from '../push/process-events.js';

/**
 * Compara o mesmo tipo de artefato (datasets, eventos globais, mecanismos, scripts de processo) entre dois
 * servidores. Módulo puro: cada lado é um mapa nome → conteúdo, já lido; ler dos servidores é do comando.
 */
export interface Item {
  /** O código. `undefined` quando o servidor listou o item mas não deu para lê-lo. */
  codigo: string | undefined;
  descricao?: string;
}
export type Lado = Map<string, Item>;

export interface ResultadoGrupo {
  iguais: string[];
  /** O código difere (depois de normalizar fim de linha, espaço no fim e o latin1 do Studio). */
  diferentes: string[];
  /** O código é igual e só a descrição difere. */
  soDescricao: string[];
  /** Existe na origem e não no destino: candidato a subir. */
  soNaOrigem: string[];
  soNoDestino: string[];
  /** Existe nos dois, mas um lado não pôde ser lido: nada se afirma sobre ele. */
  ilegiveis: string[];
}

const ordem = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function compararLados(origem: Lado, destino: Lado): ResultadoGrupo {
  const r: ResultadoGrupo = { iguais: [], diferentes: [], soDescricao: [], soNaOrigem: [], soNoDestino: [], ilegiveis: [] };
  for (const [nome, o] of origem) {
    const d = destino.get(nome);
    if (!d) { r.soNaOrigem.push(nome); continue; }
    if (o.codigo === undefined || d.codigo === undefined) { r.ilegiveis.push(nome); continue; }
    if (normalizar(o.codigo) !== normalizar(d.codigo)) r.diferentes.push(nome);
    else if (o.descricao !== undefined && d.descricao !== undefined && o.descricao.trim() !== d.descricao.trim()) r.soDescricao.push(nome);
    else r.iguais.push(nome);
  }
  for (const nome of destino.keys()) if (!origem.has(nome)) r.soNoDestino.push(nome);
  for (const lista of Object.values(r)) lista.sort(ordem);
  return r;
}

/** Os scripts de um processo num só texto, em ordem de evento, para comparar e para mostrar a diferença. */
export function codigoDoProcesso(eventos: ReadonlyArray<{ eventId: string; codigo: string }>): string {
  return [...eventos]
    .sort((a, b) => ordem(a.eventId, b.eventId))
    .map((e) => `// ==== evento ${e.eventId}\n${e.codigo.replace(/\s+$/, '')}\n`)
    .join('\n');
}

export interface LinhaDeDiferenca { marca: ' ' | '-' | '+'; texto: string }

/**
 * As linhas que mudam, com `contexto` linhas de cada lado, no estilo do diff do git (`-` só na origem, `+` só no destino).
 * `trechos` separa as regiões; vazio quando os textos são iguais.
 */
export function trechosDeDiferenca(linhas: ReadonlyArray<{ kind: 'equal' | 'delete' | 'insert'; text: string }>, contexto = 3): LinhaDeDiferenca[][] {
  const mudou = linhas.map((l) => l.kind !== 'equal');
  const manter = new Array<boolean>(linhas.length).fill(false);
  mudou.forEach((m, i) => { if (m) for (let j = Math.max(0, i - contexto); j <= Math.min(linhas.length - 1, i + contexto); j++) manter[j] = true; });
  const trechos: LinhaDeDiferenca[][] = [];
  let atual: LinhaDeDiferenca[] | undefined;
  linhas.forEach((l, i) => {
    if (!manter[i]) { atual = undefined; return; }
    if (!atual) { atual = []; trechos.push(atual); }
    atual.push({ marca: l.kind === 'delete' ? '-' : l.kind === 'insert' ? '+' : ' ', texto: l.text });
  });
  return trechos;
}
