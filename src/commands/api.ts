import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl } from '../config.js';
import { detectarAtor } from '../diario.js';
import { ErroFluigctl } from '../errors.js';
import { CATALOGO_DE_APIS, entradaPorId, type EntradaDaApi } from '../fluig/api-catalogo.js';
import { executarRequisicao, montarRequisicao, type RequisicaoApi, type RespostaApi } from '../fluig/api-cliente.js';
import { CATALOGO_DE_APIS_RM, entradaRmPorId } from '../rm/api-catalogo.js';
import { baseRest, executarRequisicaoRm, montarRequisicaoRm } from '../rm/api-cliente.js';
import { comoServidorParaPorteiro, loadRmConfig, resolveRm, resolveRmPassword } from '../rm/config.js';
import { confirmProduction } from '../guard.js';
import { lerPolitica } from '../politica.js';
import { promptPassword } from '../prompt.js';

export const USO_API = `  fluigctl api list [--grupo <nome>] [--json]
      o mapa das APIs do Fluig que dá para chamar por aqui (id, método, caminho e se lê ou escreve)
  fluigctl api show <id> [--json]
      uma entrada do mapa: caminho, parâmetros e um exemplo de corpo
  fluigctl api call (<id> | <MÉTODO> <caminho>) --server <nome> [--param nome=valor] [--query chave=valor] [--header "Nome: valor"]
      [--body '<texto>' | --body-file arquivo] [--out arquivo] [--json] [--include] [--timeout <segundos>] [--dry-run]
      chama a API com a sessão da conexão (o fluigctl abre a sessão: você nunca informa credencial) e mostra a resposta.
      O caminho é o do servidor, por exemplo GET /process-management/api/v2/requests --query processInstanceId=14693.
      --param preenche {parametro} do caminho de uma entrada do mapa. --json imprime só um JSON com status, tempo, cabeçalhos e corpo.
      Só GET/HEAD/OPTIONS, e as consultas que o mapa marca como leitura, leem; o resto escreve: --dry-run mostra a chamada sem enviar
      e, em produção, o envio pede a senha digitada (um agente propõe, não escreve). HTTP 400 ou mais sai com código 7.
  fluigctl api list --rm | api show <id> --rm
      o mapa da API REST do RM (os ids começam com rm-)
  fluigctl api call (<id> | <MÉTODO> <caminho>) --rm <nome> [as mesmas opções]
      a mesma chamada para a API REST do RM, com a credencial do RM cadastrado (fluigctl rm ls) enviada como Basic.
      A base é o wsDataServer sem o /wsDataServer final. Em produção do RM, escrever pede a senha digitada, e só a pessoa escreve.`;

const lista = (valor: string[] | undefined): string[] => valor ?? [];

function par(texto: string, opcao: string, separador: string): [string, string] {
  const i = texto.indexOf(separador);
  if (i <= 0) throw new ErroFluigctl(`${opcao} espera nome${separador}valor (recebi "${texto.slice(0, 40)}")`, 2);
  return [texto.slice(0, i).trim(), texto.slice(i + separador.length).trim()];
}

/** Preenche `{parametro}` do caminho de uma entrada; um parâmetro sem valor é recusado, nunca enviado literal. */
export function preencherCaminho(caminho: string, valores: ReadonlyArray<readonly [string, string]>): string {
  const mapa = new Map(valores);
  const usados = new Set<string>();
  const pronto = caminho.replace(/\{([^}]+)\}/g, (_t, nome: string) => {
    const v = mapa.get(nome);
    if (v === undefined || v === '') throw new ErroFluigctl(`falta o parâmetro {${nome}} do caminho: informe --param ${nome}=<valor>`, 2);
    usados.add(nome);
    return encodeURIComponent(v);
  });
  const sobra = [...mapa.keys()].find((k) => !usados.has(k));
  if (sobra !== undefined) throw new ErroFluigctl(`--param ${sobra} não existe neste caminho (${caminho})`, 2);
  return pronto;
}

export function textoDaLista(entradas: readonly EntradaDaApi[]): string {
  const larg = Math.max(...entradas.map((e) => e.id.length));
  return entradas.map((e) => `${e.id.padEnd(larg)}  ${e.metodo.padEnd(6)} ${e.efeito === 'escrita' ? 'ESCREVE' : 'lê    '}  ${e.caminho}`).join('\n');
}

export function textoDaEntrada(e: EntradaDaApi): string {
  const l = [`${e.nome} (${e.id})`, `${e.metodo} ${e.caminho}`, `grupo: ${e.grupo} · ${e.efeito === 'escrita' ? 'ESCREVE no servidor' : 'só lê'} · ${e.fonte === 'fluigctl' ? 'usado pelo fluigctl' : e.fonte === 'testado' ? 'conferido por leitura contra um servidor real' : 'da documentação (não exercitado aqui: confira na sua versão)'}`, '', e.descricao];
  if (e.aviso) l.push('', `atenção: ${e.aviso}`);
  const params = [...(e.caminho.match(/\{([^}]+)\}/g) ?? []).map((p) => `  --param ${p.slice(1, -1)}=<valor>  (parte do caminho)`), ...(e.query ?? []).map((q) => `  --query ${q.nome}=${q.exemplo ?? '<valor>'}  ${q.descricao}`)];
  if (params.length) l.push('', 'parâmetros:', ...params);
  if (e.corpo) l.push('', `corpo (${e.tipoDoCorpo ?? 'texto'}):`, e.corpo);
  return l.join('\n');
}

function bonito(r: RespostaApi): string {
  if (r.binario) return `[conteúdo binário (${r.tipo}), ${r.bytes} bytes: não é mostrado]`;
  if (/json/i.test(r.tipo) || /^\s*[{[]/.test(r.corpo)) {
    try { return JSON.stringify(JSON.parse(r.corpo), null, 2); } catch { /* texto que parece JSON mas não é */ }
  }
  return r.corpo;
}

const tamanho = (b: number): string => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

export async function comandoApi(argv: string[]): Promise<void> {
  const [sub, ...resto] = argv;
  if (sub === 'list' || sub === 'show') {
    const { values, positionals } = parseArgs({ args: resto, allowPositionals: true, options: { grupo: { type: 'string' }, json: { type: 'boolean', default: false }, rm: { type: 'boolean', default: false } } });
    const mapa = values.rm ? CATALOGO_DE_APIS_RM : CATALOGO_DE_APIS, acharId = values.rm ? entradaRmPorId : entradaPorId;
    if (sub === 'show') {
      const e = positionals[0] === undefined ? undefined : acharId(positionals[0]);
      if (!e) throw new ErroFluigctl(`informe um id do mapa (fluigctl api list)${positionals[0] ? `: "${positionals[0]}" não existe` : ''}`, 2);
      console.log(values.json ? JSON.stringify(e, null, 2) : textoDaEntrada(e));
      return;
    }
    const grupo = values.grupo?.toLowerCase();
    const entradas = mapa.filter((e) => !grupo || e.grupo.toLowerCase().includes(grupo));
    if (entradas.length === 0) throw new ErroFluigctl(`nenhum grupo contém "${values.grupo}". Grupos: ${[...new Set(mapa.map((e) => e.grupo))].join(', ')}`, 2);
    console.log(values.json ? JSON.stringify(entradas, null, 2) : textoDaLista(entradas));
    return;
  }
  if (sub !== 'call') throw new ErroFluigctl(`uso: fluigctl api (list | show | call)\n\n${USO_API}`, 2);

  const { values, positionals } = parseArgs({
    args: resto, allowPositionals: true,
    options: {
      server: { type: 'string' }, rm: { type: 'string' }, param: { type: 'string', multiple: true }, query: { type: 'string', multiple: true }, header: { type: 'string', multiple: true },
      body: { type: 'string' }, 'body-file': { type: 'string' }, out: { type: 'string' }, json: { type: 'boolean', default: false }, include: { type: 'boolean', default: false },
      timeout: { type: 'string' }, 'dry-run': { type: 'boolean', default: false },
    },
  });
  if (values.server && values.rm) throw new ErroFluigctl('use só um entre --server (Fluig) e --rm (RM)', 2);
  if (!values.server && !values.rm) throw new ErroFluigctl('informe --server <nome> (Fluig) ou --rm <nome> (RM)', 2);
  if (values.body !== undefined && values['body-file'] !== undefined) throw new ErroFluigctl('use só um entre --body e --body-file', 2);
  const segundos = values.timeout === undefined ? undefined : Number(values.timeout);
  if (segundos !== undefined && (!Number.isFinite(segundos) || segundos < 1 || segundos > 600)) throw new ErroFluigctl('--timeout é em segundos, de 1 a 600', 2);

  let metodo: string, caminho: string, entrada: EntradaDaApi | undefined;
  if (positionals.length === 1) {
    entrada = (values.rm ? entradaRmPorId : entradaPorId)(positionals[0]!);
    if (!entrada) throw new ErroFluigctl(`"${positionals[0]}" não é um id do mapa (fluigctl api list). Para um caminho livre use: api call <MÉTODO> <caminho>`, 2);
    metodo = entrada.metodo; caminho = entrada.caminho;
  } else if (positionals.length === 2) {
    [metodo, caminho] = positionals as [string, string];
  } else throw new ErroFluigctl('informe <id> ou <MÉTODO> <caminho> (fluigctl api call GET /process-management/api/v2/processes --server <nome>)', 2);

  const params = lista(values.param).map((p) => par(p, '--param', '='));
  caminho = preencherCaminho(caminho, params);
  let corpo = values.body;
  if (values['body-file'] !== undefined) {
    try { corpo = readFileSync(values['body-file'], 'utf8'); } catch { throw new ErroFluigctl(`não consegui ler ${values['body-file']}`, 6); }
  }
  const cabecalhos: Record<string, string> = {};
  for (const h of lista(values.header)) { const [n, v] = par(h, '--header', ':'); cabecalhos[n] = v; }
  const req: RequisicaoApi = { metodo, caminho, query: lista(values.query).map((q) => par(q, '--query', '=')), cabecalhos, corpo };

  // O mesmo caminho para os dois: só o destino, a montagem, a credencial e o envio mudam.
  const alvo = values.rm
    ? (() => {
        const rm = resolveRm(loadRmConfig(), values.rm);
        return { prod: !!rm.prod, base: baseRest(rm), montada: montarRequisicaoRm(rm, req), credencial: 'Authorization: Basic <credencial do RM, enviada no envio>', porteiro: comoServidorParaPorteiro(rm), senha: () => resolveRmPassword(rm), enviar: (senha: string, m: ReturnType<typeof montarRequisicao>, o: { tempoMs?: number }) => executarRequisicaoRm(rm, senha, m, o) };
      })()
    : (() => {
        const server = resolveServer(loadConfig(), values.server!);
        return { prod: !!server.prod, base: serverUrl(server), montada: montarRequisicao(server, req), credencial: 'Cookie: <sessão da conexão, aberta no envio>', porteiro: server, senha: () => resolvePassword(server), enviar: (senha: string, m: ReturnType<typeof montarRequisicao>, o: { tempoMs?: number }) => executarRequisicao(server, senha, m, o) };
      })();
  const montada = alvo.montada;
  const escreve = montada.efeito === 'escrita';

  if (values['dry-run']) {
    console.log(`${montada.metodo} ${montada.url}\n${escreve ? 'ESCREVE no servidor' : 'só lê'}${alvo.prod && escreve ? ' · PRODUÇÃO: o envio pede a senha digitada' : ''}`);
    for (const [n, v] of Object.entries(montada.cabecalhos)) console.log(`${n}: ${v}`);
    console.log(alvo.credencial);
    if (montada.corpo !== undefined) console.log(`\n${montada.corpo}`);
    console.error('simulação: nada foi enviado');
    return;
  }

  // Defesa em profundidade: o portão do cli.ts já barra o agente por aqui; esta checagem vale também para quem chama a função direto.
  if (escreve && detectarAtor() === 'agente') {
    const a = lerPolitica().aprovacao;
    if (a === 'todas' || (a === 'producao' && alvo.prod)) throw new ErroFluigctl('esta chamada escreve no servidor e é da pessoa: um agente não a executa. Mostre-a com --dry-run e peça para ela chamar pelo terminal ou em fluigctl ui → APIs', 5);
  }
  const senha = alvo.senha();
  if (escreve) await confirmProduction(alvo.porteiro, senha, `${montada.metodo} ${montada.alvo.split('?')[0]}`, promptPassword);

  const r = await alvo.enviar(senha, montada, segundos === undefined ? {} : { tempoMs: segundos * 1000 });
  const resumo = `HTTP ${r.status}${r.statusTexto ? ` ${r.statusTexto}` : ''} · ${r.ms} ms · ${tamanho(r.bytes)}${r.cortado ? ' (cortado em 2 MB)' : ''} · ${montada.metodo} ${alvo.base}${montada.alvo.split('?')[0]}`;
  if (values.out !== undefined) {
    try { writeFileSync(values.out, r.corpo); } catch { throw new ErroFluigctl(`não consegui gravar ${values.out}`, 6); }
    console.error(`${resumo}\nresposta gravada em ${values.out}`);
  } else if (values.json) {
    let c: unknown = r.corpo;
    try { c = JSON.parse(r.corpo); } catch { /* fica texto */ }
    console.log(JSON.stringify({ status: r.status, ms: r.ms, tipo: r.tipo, bytes: r.bytes, cortado: r.cortado, cabecalhos: r.cabecalhos, corpo: r.binario ? null : c }, null, 2));
  } else {
    console.error(resumo);
    if (values.include) for (const [n, v] of Object.entries(r.cabecalhos)) console.error(`${n}: ${v}`);
    const t = bonito(r);
    if (t !== '') console.log(t);
  }
  if (r.status >= 400) process.exitCode = 7;
}
