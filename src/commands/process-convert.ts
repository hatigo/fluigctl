import { serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { consulta, exigir2xx, type ChamadaApi } from '../fluig/api-rest.js';
import { abertasDaVersao, etapasAtivas, etapasPelaApi, exigirVersao, versaoDaSolicitacao, type EtapaApi } from '../fluig/process-api.js';
import { confirmProduction, type PromptSenha } from '../guard.js';

/**
 * Converter solicitações ABERTAS de uma versão do processo para outra, como o "Converter processos" do painel.
 *
 * É a escrita mais destrutiva do fluigctl: converter FINALIZA as tarefas abertas e cria outras na etapa de destino.
 * Mapeamento errado é trabalho em curso perdido, sem volta. Por isso:
 * - sem `--requests` nem `--all`, só mostra o plano (o mesmo do --dry-run);
 * - o de-para liga cada etapa à de mesma sequence no destino (como o fluigcli); `--map 66=29` completa ou troca. Uma etapa
 *   ocupada sem destino, ou um --map que aponta para etapa que não existe, recusa ANTES do primeiro envio (código 6);
 * - uma solicitação por chamada, e cada uma é conferida relendo a versão dela; a primeira que falha para o lote.
 *
 * A rota vem do fluig-mcp: `POST /process-management/api/v2/processes/convertProcess`, que não está no Swagger
 * (`@ApiOperation(hidden=true)`, conferida no bytecode). Tudo vai na QUERY STRING, sem corpo, com os parâmetros
 * repetidos; `actualStates` e `newStates` são pares posicionais (o i-ésimo atual vira o i-ésimo novo).
 */

export interface PedidoDeConversao {
  processId: string;
  de: number;
  para: number;
  /** As solicitações escolhidas; `'todas'` = as abertas da versão de origem; `undefined` = só o plano. */
  selecao?: number[] | 'todas';
  /** De-para manual: etapa de origem → etapa de destino. */
  mapa?: Map<number, number>;
}

export interface ParDeEtapas { de: number; nomeDe: string; para: number | undefined; nomePara: string; solicitacoes: number[]; manual: boolean }
export interface PlanoDeConversao {
  processId: string;
  de: number;
  para: number;
  abertas: number[];
  solicitacoes: Array<{ numero: number; etapas: number[] }>;
  pares: ParDeEtapas[];
  /** O que impede converter (o comando recusa com 6). */
  problemas: string[];
  /** O que vale olhar antes de confirmar. */
  avisos: string[];
}

export interface ResultadoDaConversao { numero: number; convertida: boolean; mensagem?: string }

const tipoBase = (bpmn: string): string => (/^TASK_SERVICE/.test(bpmn) ? 'service' : /^TASK/.test(bpmn) ? 'tarefa' : /^GATEWAY/.test(bpmn) ? 'gateway' : bpmn.replace(/_.*/, '').toLowerCase());

/** "66=29,72=13" (ou repetido) → mapa. */
export function lerMapa(valores: string[] | undefined): Map<number, number> {
  const mapa = new Map<number, number>();
  for (const parte of (valores ?? []).flatMap((v) => v.split(','))) {
    const m = /^\s*(\d+)\s*=\s*(\d+)\s*$/.exec(parte);
    if (!m) throw new ErroFluigctl(`--map "${parte}": use origem=destino, como --map 66=29 (as sequences das etapas)`, 2);
    if (mapa.has(Number(m[1]))) throw new ErroFluigctl(`--map: a etapa ${m[1]} aparece duas vezes`, 2);
    mapa.set(Number(m[1]), Number(m[2]));
  }
  return mapa;
}

/** "37254,37257" → números. */
export function lerSolicitacoes(texto: string): number[] {
  const nums = texto.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
  if (nums.length === 0 || nums.some((n) => !Number.isInteger(n) || n < 1)) throw new ErroFluigctl(`--requests "${texto}": use números separados por vírgula, como --requests 37254,37257`, 2);
  return [...new Set(nums)];
}

export async function planejarConversao(chamar: ChamadaApi, server: Server, p: PedidoDeConversao): Promise<PlanoDeConversao> {
  const onde = serverUrl(server);
  if (p.de === p.para) throw new ErroFluigctl('--from e --to são a mesma versão: não há o que converter', 2);
  const { versoes, alvo: destino } = await exigirVersao(chamar, p.processId, onde, p.para);
  if (!versoes.some((v) => v.versao === p.de)) throw new ErroFluigctl(`${p.processId} não tem a versão ${p.de} em ${onde}; as versões são ${versoes.map((v) => v.versao).join(', ')}`, 6);
  if (destino!.emEdicao) throw new ErroFluigctl(`a versão ${p.para} de ${p.processId} está em edição: libere-a antes (fluigctl process release) ou converta para uma liberada`, 6);

  const abertas = await abertasDaVersao(chamar, p.processId, p.de);
  const pedidas = Array.isArray(p.selecao) ? p.selecao : abertas;
  if (Array.isArray(p.selecao)) {
    const fora = p.selecao.filter((n) => !abertas.includes(n));
    if (fora.length) throw new ErroFluigctl(`não está(ão) aberta(s) na versão ${p.de} de ${p.processId}: ${fora.join(', ')}. Abertas nessa versão: ${abertas.slice(0, 30).join(', ') || 'nenhuma'}`, 6);
  }
  const [ativas, etapasDe, etapasPara] = await Promise.all([etapasAtivas(chamar, pedidas), etapasPelaApi(chamar, p.processId, p.de), etapasPelaApi(chamar, p.processId, p.para)]);
  const porSeq = (lista: EtapaApi[]) => new Map(lista.map((e) => [e.sequencia, e]));
  const de = porSeq(etapasDe), para = porSeq(etapasPara);
  const mapa = p.mapa ?? new Map<number, number>();
  const problemas: string[] = [], avisos: string[] = [];
  for (const [origem, alvo] of mapa) {
    if (!de.has(origem)) problemas.push(`--map ${origem}=${alvo}: a versão ${p.de} não tem a etapa ${origem}`);
    if (!para.has(alvo)) problemas.push(`--map ${origem}=${alvo}: a versão ${p.para} não tem a etapa ${alvo}`);
  }

  const ocupadas = new Map<number, number[]>();
  const solicitacoes = pedidas.map((numero) => ({ numero, etapas: [...(ativas.get(numero) ?? [])].sort((a, b) => a - b) }));
  for (const s of solicitacoes) {
    if (s.etapas.length === 0) problemas.push(`a solicitação ${s.numero} não tem etapa ativa no histórico: não dá para dizer de onde converter (veja fluigctl request show ${s.numero})`);
    for (const e of s.etapas) ocupadas.set(e, [...(ocupadas.get(e) ?? []), s.numero]);
  }
  const pares: ParDeEtapas[] = [...ocupadas.keys()].sort((a, b) => a - b).map((seq) => {
    const manual = mapa.has(seq);
    const destinoSeq = manual ? mapa.get(seq) : para.has(seq) ? seq : undefined;
    const eDe = de.get(seq), ePara = destinoSeq === undefined ? undefined : para.get(destinoSeq);
    if (destinoSeq === undefined) problemas.push(`a etapa ${seq} (${eDe?.nome ?? '?'}) tem solicitação aberta e não existe na versão ${p.para}: diga para onde com --map ${seq}=<etapa da v${p.para}>`);
    else if (eDe && ePara) {
      if (eDe.nome !== ePara.nome) avisos.push(`etapa ${seq} → ${destinoSeq}: o nome muda de "${eDe.nome}" para "${ePara.nome}"; confira se é a mesma etapa`);
      if (tipoBase(eDe.bpmn) !== tipoBase(ePara.bpmn)) avisos.push(`etapa ${seq} → ${destinoSeq}: o tipo muda de ${eDe.bpmn} para ${ePara.bpmn}`);
      if (eDe.atribuicao?.id !== ePara.atribuicao?.id) avisos.push(`etapa ${seq} → ${destinoSeq}: a atribuição muda de ${eDe.atribuicao?.id ?? '(nenhuma)'} para ${ePara.atribuicao?.id ?? '(nenhuma)'}; a tarefa nova pode ir para outra pessoa`);
    }
    return { de: seq, nomeDe: eDe?.nome ?? '', para: destinoSeq, nomePara: ePara?.nome ?? '', solicitacoes: ocupadas.get(seq)!, manual };
  });
  for (const origem of mapa.keys()) if (!ocupadas.has(origem) && de.has(origem)) avisos.push(`--map ${origem}=${mapa.get(origem)}: nenhuma solicitação escolhida está na etapa ${origem}; o par não será usado`);
  return { processId: p.processId, de: p.de, para: p.para, abertas, solicitacoes, pares, problemas, avisos };
}

export interface OpcoesConversao { server: Server; senha: string; prompt: PromptSenha; chamar: ChamadaApi }

/** Converte as solicitações do plano, uma a uma, conferindo cada uma. Recusa (6) se o plano tem problema. */
export async function converter(o: OpcoesConversao, plano: PlanoDeConversao, aoConverter: (r: ResultadoDaConversao) => void = () => {}): Promise<ResultadoDaConversao[]> {
  if (plano.problemas.length) throw new ErroFluigctl(`nada foi convertido. Resolva antes:\n  - ${plano.problemas.join('\n  - ')}`, 6);
  if (plano.solicitacoes.length === 0) return [];
  await confirmProduction(o.server, o.senha, `converter ${plano.solicitacoes.length} solicitação(ões) de ${plano.processId} da versão ${plano.de} para a ${plano.para} (as tarefas abertas são finalizadas)`, o.prompt);
  const destino = new Map(plano.pares.map((p) => [p.de, p.para!]));
  const resultados: ResultadoDaConversao[] = [];
  for (const s of plano.solicitacoes) {
    const qs = consulta({ processInstanceId: s.numero, newVersion: plano.para, actualStates: s.etapas, newStates: s.etapas.map((e) => destino.get(e)!) });
    let r: ResultadoDaConversao;
    try {
      exigir2xx(await o.chamar({ metodo: 'POST', caminho: `/process-management/api/v2/processes/convertProcess${qs}` }), `converter a solicitação ${s.numero}`);
      // O 2xx não basta: vale a versão que a solicitação tem agora.
      const agora = await versaoDaSolicitacao(o.chamar, s.numero);
      r = agora === plano.para ? { numero: s.numero, convertida: true } : { numero: s.numero, convertida: false, mensagem: `o servidor respondeu OK, mas a solicitação continua na versão ${agora ?? '?'}` };
    } catch (erro) {
      if (erro instanceof ErroFluigctl && erro.codigo !== 7) throw erro;
      r = { numero: s.numero, convertida: false, mensagem: (erro as Error).message };
    }
    resultados.push(r);
    aoConverter(r);
    if (!r.convertida) break;
  }
  return resultados;
}
