import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { apiDoServidor, caminhoDaApi, mensagemDeErro, type ChamadaApi, type RespostaApi } from '../fluig/api-rest.js';
import { confirmProduction, type PromptSenha } from '../guard.js';
import { promptPassword } from '../prompt.js';

export const USO_API = `  fluigctl api get <caminho> --server <nome> [--json]
  fluigctl api post <caminho> --body <arquivo|-> --server <nome> [--form] [--dry-run]
      escape hatch: uma chamada autenticada (o cookie do login do portal) a qualquer rota REST do Fluig, para o que ainda não tem
      comando. get só lê e imprime o corpo (JSON indentado); --json dá {status, tipo, corpo}. post é ESCRITA: passa pelo porteiro de
      produção e --dry-run mostra o que iria sem enviar; --body - lê o corpo do stdin, --form manda como x-www-form-urlencoded.
      O caminho é relativo ao servidor (/api/public/..., /process-management/api/v2/..., /ecm/api/rest/...); resposta fora de 2xx sai com 7`;

export interface OpcoesApi {
  server: Server;
  senha: string;
  prompt: PromptSenha;
  /** Para testes. */
  chamar?: ChamadaApi;
}

function corpoLegivel(r: RespostaApi): unknown {
  if (!/json/i.test(r.tipo) && !/^\s*[[{]/.test(r.texto)) return r.texto;
  try { return JSON.parse(r.texto) as unknown; } catch { return r.texto; }
}

export async function apiGet(o: OpcoesApi, caminho: string): Promise<RespostaApi> {
  return (o.chamar ?? apiDoServidor(o.server, o.senha))({ metodo: 'GET', caminho: caminhoDaApi(caminho) });
}

export interface ResultadoPost { enviado: boolean; caminho: string; bytes: number; resposta?: RespostaApi }

export async function apiPost(o: OpcoesApi, caminho: string, corpo: string, opcoes: { form?: boolean; dryRun?: boolean } = {}): Promise<ResultadoPost> {
  const c = caminhoDaApi(caminho);
  const bytes = Buffer.byteLength(corpo, 'utf8');
  if (!opcoes.form && corpo.trim() !== '') {
    // Um JSON quebrado o servidor recusa com um 500 genérico; aqui a mensagem diz onde está o erro.
    try { JSON.parse(corpo); } catch (erro) { throw new ErroFluigctl(`o corpo não é JSON válido (${(erro as Error).message}); para x-www-form-urlencoded use --form`, 2); }
  }
  if (opcoes.dryRun) return { enviado: false, caminho: c, bytes };
  await confirmProduction(o.server, o.senha, `POST ${c.split('?')[0]}`, o.prompt);
  const resposta = await (o.chamar ?? apiDoServidor(o.server, o.senha))({
    metodo: 'POST', caminho: c, corpo, tipoDoCorpo: opcoes.form ? 'application/x-www-form-urlencoded' : 'application/json',
  });
  return { enviado: true, caminho: c, bytes, resposta };
}

function imprimir(r: RespostaApi, json: boolean): void {
  const corpo = corpoLegivel(r);
  if (json) console.log(JSON.stringify({ status: r.status, tipo: r.tipo, corpo }, null, 2));
  else console.log(typeof corpo === 'string' ? corpo : JSON.stringify(corpo, null, 2));
}

function falhou(r: RespostaApi, contexto: string): void {
  if (r.status >= 200 && r.status < 300) return;
  throw new ErroFluigctl(`${contexto}: HTTP ${r.status} — ${mensagemDeErro(r.texto)}`, 7);
}

function lerCorpo(origem: string): string {
  try { return readFileSync(origem === '-' ? 0 : origem, 'utf8'); } catch { throw new ErroFluigctl(`não consegui ler o corpo de ${origem === '-' ? 'stdin' : origem}`, 3); }
}

export async function comandoApi(argv: string[], prompt: PromptSenha = promptPassword): Promise<void> {
  const uso = `uso: fluigctl api get <caminho> --server <nome> [--json]\n     fluigctl api post <caminho> --body <arquivo|-> --server <nome> [--form] [--dry-run]\n\n${USO_API}`;
  const sub = argv[0];
  const { values, positionals } = parseArgs({
    args: argv.slice(1), allowPositionals: true,
    options: { server: { type: 'string', short: 's' }, json: { type: 'boolean', default: false }, body: { type: 'string' }, form: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false } },
  });
  const caminho = positionals[0];
  if ((sub !== 'get' && sub !== 'post') || !caminho || positionals.length > 1 || !values.server) throw new ErroFluigctl(uso, 2);
  if (sub === 'get' && (values.body !== undefined || values.form || values['dry-run'])) throw new ErroFluigctl('api get só lê: --body, --form e --dry-run são do api post', 2);
  if (sub === 'post' && values.body === undefined) throw new ErroFluigctl('api post precisa de --body <arquivo> (ou --body - para ler do stdin); para um POST sem corpo, passe um arquivo vazio', 2);
  caminhoDaApi(caminho);
  const server = resolveServer(loadConfig(), values.server);
  if (sub === 'post' && values['dry-run']) {
    const r = await apiPost({ server, senha: '', prompt }, caminho, lerCorpo(values.body!), { form: values.form, dryRun: true });
    console.log(`[dry-run] POST ${serverUrl(server)}${r.caminho} com ${r.bytes} byte(s) (${values.form ? 'x-www-form-urlencoded' : 'JSON'}). Nada foi enviado.`);
    return;
  }
  const o: OpcoesApi = { server, senha: resolvePassword(server), prompt };
  if (sub === 'get') {
    const r = await apiGet(o, caminho);
    falhou(r, `GET ${caminhoDaApi(caminho).split('?')[0]}`);
    imprimir(r, values.json);
    return;
  }
  const r = await apiPost(o, caminho, lerCorpo(values.body!), { form: values.form });
  falhou(r.resposta!, `POST ${r.caminho.split('?')[0]}`);
  imprimir(r.resposta!, values.json);
}
