import { normalizar } from '../push/process-events.js';
import type { Lido, Tipo } from '../fluig/leitura.js';

/**
 * Promoção de um servidor para outro (homologação → produção), só como plano: o que falta ou mudou no destino, o arquivo local
 * que o `push` enviaria e o comando exato. Nada é enviado: produção é do humano. O que mais vale aqui é conferir se o arquivo
 * local é igual ao que está na ORIGEM, para a pessoa promover o que foi testado e não outra coisa.
 */
export interface IndiceLocal {
  datasets: Map<string, string[]>;
  eventos: Map<string, string[]>;
  mecanismos: Map<string, string[]>;
  /** `<prefixo>.<eventId>` → caminho em workflow/scripts. */
  scripts: Map<string, string>;
  /** processId → caminho do `.process` (o prefixo dos scripts é o nome do arquivo). */
  diagramas: Map<string, string>;
}
export interface Destino { servidor: string; producao: boolean }
export interface ItemDoPlano { tipo: Tipo; nome: string; acao: 'criar' | 'atualizar'; arquivo: string; comando: string; avisos: string[] }
export interface Plano {
  itens: ItemDoPlano[];
  /** Está só na origem ou difere, mas não há arquivo local para enviar. */
  semArquivo: Array<{ tipo: Tipo; nome: string; acao: 'criar' | 'atualizar'; dica: string }>;
  /** Mais de um arquivo local com esse nome: não se escolhe. */
  ambiguos: Array<{ tipo: Tipo; nome: string; caminhos: string[] }>;
  soNoDestino: Array<{ tipo: Tipo; nome: string }>;
  ilegiveis: Array<{ tipo: Tipo; nome: string }>;
  iguais: Partial<Record<Tipo, number>>;
}

export const aspas = (t: string): string => `'${t.replace(/'/g, `'\\''`)}'`;
const ordem = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

type Lado = ReadonlyMap<string, { codigo: string | undefined; descricao?: string; nome?: string }>;
const ladoDe = (lido: Lido, tipo: Tipo): Lado | undefined => {
  if (tipo === 'datasets' && lido.datasets) return lido.datasets;
  if (tipo === 'eventos' && lido.eventos) return new Map([...lido.eventos].map(([id, codigo]) => [id, { codigo }]));
  if (tipo === 'mecanismos' && lido.mecanismos) return new Map([...lido.mecanismos].map(([id, m]) => [id, { codigo: m.codigo, descricao: m.descricao, nome: m.nome }]));
  return undefined;
};

export function planejar(origem: Lido, destino: Lido, tipos: readonly Tipo[], local: IndiceLocal, lerLocal: (caminho: string) => string | undefined, para: Destino, deOnde: string): Plano {
  const plano: Plano = { itens: [], semArquivo: [], ambiguos: [], soNoDestino: [], ilegiveis: [], iguais: {} };
  const aviso = (c: string | undefined, codigoOrigem: string): string[] => {
    const t = c === undefined ? undefined : lerLocal(c);
    return t !== undefined && normalizar(t) !== normalizar(codigoOrigem) ? [`o arquivo local difere do que está em ${deOnde}: você estaria promovendo outra coisa que não o que foi testado`] : [];
  };
  const escolhe = (tipo: Tipo, nome: string, acao: 'criar' | 'atualizar', caminhos: string[] | undefined, dica: string): string | undefined => {
    if (!caminhos || caminhos.length === 0) { plano.semArquivo.push({ tipo, nome, acao, dica }); return undefined; }
    if (caminhos.length > 1) { plano.ambiguos.push({ tipo, nome, caminhos: [...caminhos].sort() }); return undefined; }
    return caminhos[0];
  };

  for (const tipo of ['datasets', 'mecanismos', 'eventos'] as const) {
    if (!tipos.includes(tipo)) continue;
    const o = ladoDe(origem, tipo), d = ladoDe(destino, tipo);
    if (!o || !d) continue;
    let iguais = 0;
    for (const [nome, item] of [...o].sort((a, b) => ordem(a[0], b[0]))) {
      const noDestino = d.get(nome);
      if (item.codigo === undefined || (noDestino && noDestino.codigo === undefined)) { plano.ilegiveis.push({ tipo, nome }); continue; }
      const acao = noDestino ? (normalizar(item.codigo) !== normalizar(noDestino.codigo!) ? 'atualizar' : undefined) : 'criar';
      if (!acao) { iguais++; continue; }
      const local1 = tipo === 'datasets' ? local.datasets : tipo === 'eventos' ? local.eventos : local.mecanismos;
      const arquivo = escolhe(tipo, nome, acao, local1.get(nome), tipo === 'datasets' ? `fluigctl pull dataset ${nome} --server ${deOnde}` : tipo === 'eventos' ? `fluigctl pull event ${nome} --server ${deOnde}` : `fluigctl pull mechanism ${nome} --server ${deOnde}`);
      if (arquivo === undefined) continue;
      const criar = acao === 'criar';
      const comando = tipo === 'datasets'
        ? `fluigctl push dataset ${aspas(arquivo)} --server ${para.servidor}${criar ? ` --create --description ${aspas(item.descricao ?? nome)}` : ''} --dry-run`
        : tipo === 'eventos'
          ? `fluigctl push event ${aspas(arquivo)} --server ${para.servidor} --dry-run`
          : `fluigctl push mechanism ${aspas(arquivo)} --server ${para.servidor}${criar ? ` --create --name ${aspas(item.nome ?? nome)} --description ${aspas(item.descricao ?? nome)}` : ''} --dry-run`;
      plano.itens.push({ tipo, nome, acao, arquivo, comando, avisos: aviso(arquivo, item.codigo) });
    }
    plano.iguais[tipo] = iguais;
    for (const nome of [...d.keys()].sort(ordem)) if (!o.has(nome)) plano.soNoDestino.push({ tipo, nome });
  }

  if (tipos.includes('processos') && origem.processos && destino.processos) {
    let iguais = 0;
    const eventosDe = (m: ReadonlyMap<string, Array<{ eventId: string; codigo: string }> | undefined>, id: string) => m.get(id);
    for (const id of [...origem.processos.keys()].sort(ordem)) {
      const eo = eventosDe(origem.processos, id), noDestino = destino.processos.has(id), ed = eventosDe(destino.processos, id);
      if (eo === undefined || (noDestino && ed === undefined)) { plano.ilegiveis.push({ tipo: 'processos', nome: id }); continue; }
      const diagrama = local.diagramas.get(id);
      const prefixo = diagrama ? (diagrama.split('/').pop() ?? id).replace(/\.process$/i, '') : id;
      const iguaisEv = noDestino && ed !== undefined && eo.length === ed.length && eo.every((e) => { const x = ed.find((y) => y.eventId === e.eventId); return x !== undefined && normalizar(e.codigo) === normalizar(x.codigo); });
      if (iguaisEv) { iguais++; continue; }
      const avisos: string[] = [];
      for (const e of eo) {
        const caminho = local.scripts.get(`${prefixo}.${e.eventId}`);
        if (caminho === undefined) avisos.push(`o script ${e.eventId} não existe localmente (workflow/scripts/${prefixo}.${e.eventId}.js)`);
        else avisos.push(...aviso(caminho, e.codigo).map((a) => `${e.eventId}: ${a}`));
      }
      if (!noDestino) {
        const arquivo = escolhe('processos', id, 'criar', diagrama ? [diagrama] : undefined, `o diagrama do processo (workflow/diagrams/*.process com id ${id}); fluigctl pull diagram ${id} --server ${deOnde}`);
        if (arquivo !== undefined) plano.itens.push({ tipo: 'processos', nome: id, acao: 'criar', arquivo, comando: `fluigctl push diagram ${aspas(arquivo)} --server ${para.servidor} --create --dry-run`, avisos });
        continue;
      }
      if (eo.every((e) => local.scripts.get(`${prefixo}.${e.eventId}`) === undefined)) { plano.semArquivo.push({ tipo: 'processos', nome: id, acao: 'atualizar', dica: `fluigctl pull process ${id} --server ${deOnde}` }); continue; }
      plano.itens.push({ tipo: 'processos', nome: id, acao: 'atualizar', arquivo: `workflow/scripts/${prefixo}.*.js`, comando: `fluigctl push process ${aspas(id)} --server ${para.servidor} --dry-run`, avisos: [...avisos, 'se o desenho do diagrama também mudou, use push diagram (esta comparação só olha os scripts)'] });
    }
    plano.iguais['processos'] = iguais;
    for (const id of [...destino.processos.keys()].sort(ordem)) if (!origem.processos.has(id)) plano.soNoDestino.push({ tipo: 'processos', nome: id });
  }
  return plano;
}
