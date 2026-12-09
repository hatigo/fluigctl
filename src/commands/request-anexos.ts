import { existsSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import { login } from '../fluig/session.js';
import { fluigSoapClient, invoke } from '../fluig/soap.js';
import { confirmProduction, type PromptSenha } from '../guard.js';
import { promptPassword } from '../prompt.js';
import { erroDoRest, lerSolicitacao, type OpcoesSolicitacao, type PortaSolicitacao } from './request.js';

export const USO_ANEXOS = `  fluigctl request attachments <número> --server <nome> [--download <seq> --out <arquivo>] [--json]
      lista os anexos da solicitação (sequência, nome, quem anexou e quando) e, com --download, baixa um para o arquivo do --out
      (não sobrescreve). O "(formulário)" da lista é o registro do formulário, não um arquivo: não se baixa. Só lê
  fluigctl request observations <número> --server <nome> [--json]
      lista as observações (os complementos) da solicitação, da mais antiga para a mais recente, com a etapa e quem escreveu. Só lê
  fluigctl request observe <número> --server <nome> --comment <texto> [--from <estado>] [--dry-run]
      registra uma observação na tarefa aberta sem movimentar a solicitação: ela fica na mesma etapa e com o mesmo responsável.
      Com tarefas paralelas, diga qual com --from`;

export interface Anexo {
  sequencia: number;
  descricao: string;
  documentId: number;
  versao: number;
  /** O registro do formulário: aparece na lista, mas não é um arquivo para baixar. */
  formulario: boolean;
  quem: string;
  quando: string;
  movimento: number;
}

export interface Observacao {
  quando: string;
  quem: string;
  estado: number;
  nomeEstado: string;
  movimento: number;
  texto: string;
}

/** O que toca o servidor; os testes trocam por um Fluig de mentira. */
export interface PortaAnexos {
  anexos(id: number): Promise<Anexo[]>;
  baixar(id: number, sequencia: number): Promise<Buffer>;
  observacoes(id: number): Promise<Observacao[]>;
  observar(id: number, thread: number, texto: string): Promise<void>;
}

interface UsuarioRest { code?: string; login?: string; name?: string }

export function portaAnexosReal(server: Server, senha: string): PortaAnexos {
  const url = serverUrl(server);
  let cookie: Promise<string> | undefined;
  const sessao = () => (cookie ??= login(url, server.username, senha));
  const obter = async (caminho: string, contexto: string, accept = 'application/json') => {
    const r = await fetch(`${url}${caminho}`, { headers: { cookie: await sessao(), accept } });
    if (!r.ok) throw erroDoRest(await r.text(), r.status, contexto);
    return r;
  };
  const quem = (u: UsuarioRest | undefined) => String(u?.login ?? u?.code ?? '');
  return {
    async anexos(id) {
      const r = await obter(`/process-management/api/v2/requests/${id}/attachments?pageSize=1000`, `listar os anexos da solicitação ${id}`);
      const itens = ((await r.json()) as { items?: Record<string, unknown>[] }).items ?? [];
      return itens.map((a) => ({
        sequencia: Number(a['attachmentSequence']),
        descricao: String(a['documentDescription'] ?? ''),
        documentId: Number(a['documentId']),
        versao: Number(a['documentVersion']),
        formulario: a['mainForm'] === true,
        quem: quem(a['user'] as UsuarioRest),
        quando: String(a['date'] ?? ''),
        movimento: Number(a['movementSequence']),
      }));
    },
    async baixar(id, sequencia) {
      // A rota singular. Na plural (/attachments/download) o `user` e o `replacedUser` têm a mesma anotação @QueryParam("user"),
      // bug do produto medido no fluig-mcp: o filtro por usuário substituído não funciona lá.
      const r = await obter(`/process-management/api/v2/requests/${id}/attachments/${sequencia}/download`, `baixar o anexo ${sequencia} da solicitação ${id}`, '*/*');
      return Buffer.from(await r.arrayBuffer());
    },
    async observacoes(id) {
      // O `histories` é a rota que a tela usa para o histórico; a especificação a chama de beta, mas é a única que separa as observações.
      const lidas: Observacao[] = [];
      for (let pagina = 1; ; pagina++) {
        const r = await obter(`/process-management/api/v2/requests/${id}/histories?types=observation&pageSize=1000&page=${pagina}`, `ler as observações da solicitação ${id}`);
        const corpo = (await r.json()) as { items?: Record<string, unknown>[]; hasNext?: boolean };
        for (const h of corpo.items ?? []) {
          const estado = (h['state'] ?? {}) as { sequence?: number; stateName?: string };
          lidas.push({
            quando: String(h['date'] ?? ''),
            quem: quem(h['user'] as UsuarioRest),
            estado: Number(estado.sequence ?? 0),
            nomeEstado: String(estado.stateName ?? ''),
            movimento: Number(h['movementSequence'] ?? 0),
            texto: String(h['observationDescription'] ?? ''),
          });
        }
        if (!corpo.hasNext || pagina >= 50) break;
      }
      return lidas.sort((a, b) => a.quando.localeCompare(b.quando));
    },
    async observar(id, thread, texto) {
      // Não há rota REST que grave observação; o SOAP tem, e é o que o hAPI.setTaskComments usa por baixo.
      const cliente = await fluigSoapClient(url, 'ECMWorkflowEngineService');
      const r = await invoke<{ result?: string }>(cliente, 'setTasksComments', {
        username: server.username,
        password: senha,
        companyId: server.companyId,
        processInstanceId: id,
        userId: server.userCode ?? server.username,
        threadSequence: thread,
        comments: texto,
      });
      if (r?.result !== 'OK') throw new ErroFluigctl(`o servidor não registrou a observação na solicitação ${id}: ${String(r?.result ?? 'sem resposta')}`, 7);
    },
  };
}

export async function listarAnexos(p: PortaAnexos, id: number): Promise<Anexo[]> {
  return (await p.anexos(id)).sort((a, b) => a.sequencia - b.sequencia);
}

export async function baixarAnexo(p: PortaAnexos, id: number, sequencia: number, destino: string): Promise<{ anexo: Anexo; bytes: number }> {
  if (existsSync(destino)) throw new ErroFluigctl(`${destino} já existe: o download não sobrescreve; apague ou escolha outro --out`, 2);
  const anexos = await p.anexos(id);
  const anexo = anexos.find((a) => a.sequencia === sequencia);
  if (!anexo) {
    throw new ErroFluigctl(`a solicitação ${id} não tem o anexo ${sequencia}; os que tem: ${anexos.map((a) => a.sequencia).join(', ') || '(nenhum)'}`, 6);
  }
  if (anexo.formulario) throw new ErroFluigctl(`o anexo ${sequencia} é o registro do formulário, não um arquivo: veja os campos com request show ${id} --form`, 6);
  const dados = await p.baixar(id, sequencia);
  writeFileSync(destino, dados);
  return { anexo, bytes: dados.length };
}

/** A observação vai para a tarefa aberta: a thread dela é o que o SOAP pede. */
export async function registrarObservacao(
  o: OpcoesSolicitacao,
  p: PortaAnexos,
  id: number,
  texto: string,
  dryRun: boolean,
  deEstado?: number,
): Promise<{ estado: number; nomeEstado: string; thread: number }> {
  if (texto.trim() === '') throw new ErroFluigctl('--comment vazio: a observação precisa de texto', 2);
  const s = await lerSolicitacao(o, id);
  if (s.status !== 0) throw new ErroFluigctl(`a solicitação ${id} não está aberta (${s.status === 1 ? 'cancelada' : 'finalizada'}): o Fluig não aceita observação nela`, 6);
  let abertos = s.movimentos.filter((m) => m.ativo && m.tarefas.some((t) => t.status === 0));
  if (deEstado !== undefined) abertos = abertos.filter((m) => m.estado === deEstado);
  if (abertos.length !== 1) {
    throw new ErroFluigctl(
      abertos.length === 0
        ? `a solicitação ${id} não tem tarefa aberta${deEstado !== undefined ? ` no estado ${deEstado}` : ''}`
        : `a solicitação ${id} tem ${abertos.length} tarefas abertas (${abertos.map((m) => `${m.estado} "${m.nomeEstado}"`).join(', ')}): diga qual com --from <estado>`,
      6,
    );
  }
  const m = abertos[0]!;
  const alvo = { estado: m.estado, nomeEstado: m.nomeEstado, thread: m.thread };
  if (dryRun) return alvo;
  await confirmProduction(o.server, o.senha, `registrar uma observação na solicitação ${id}`, o.prompt);
  await p.observar(id, m.thread, texto);
  return alvo;
}

const semHtml = (t: string) => t.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

export function formatarAnexos(id: number, anexos: Anexo[]): string {
  if (anexos.length === 0) return `a solicitação ${id} não tem anexos`;
  return anexos
    .map((a) => `${String(a.sequencia).padStart(3)}  ${a.formulario ? '(formulário)' : a.descricao}  ${a.quem}  ${a.quando}  doc ${a.documentId} v${a.versao}`)
    .join('\n');
}

export function formatarObservacoes(id: number, obs: Observacao[]): string {
  if (obs.length === 0) return `a solicitação ${id} não tem observações`;
  return obs.map((o) => `${o.quando}  ${o.estado} ${o.nomeEstado}  ${o.quem}\n    ${semHtml(o.texto)}`).join('\n');
}

interface Deps { porta?: PortaAnexos; solicitacao?: PortaSolicitacao; prompt?: PromptSenha }

/** `request attachments`, `request observations` e `request observe`: as opções de um não valem nos outros. */
export async function comandoAnexos(sub: 'attachments' | 'observations' | 'observe', argv: string[], deps: Deps = {}): Promise<void> {
  const uso = `uso:\n${USO_ANEXOS}`;
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      json: { type: 'boolean', default: false },
      download: { type: 'string' },
      out: { type: 'string' },
      comment: { type: 'string' },
      from: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const proprias = { attachments: ['download', 'out', 'json'], observations: ['json'], observe: ['comment', 'from', 'dry-run'] }[sub];
  const alheia = (['download', 'out', 'comment', 'from', 'dry-run', 'json'] as const).find((k) => !proprias.includes(k) && values[k] !== undefined && values[k] !== false);
  if (alheia) throw new ErroFluigctl(`request ${sub} não aceita --${alheia}\n${uso}`, 2);
  const numero = positionals[0];
  if (!values.server || !numero || positionals.length !== 1 || !/^\d+$/.test(numero)) throw new ErroFluigctl(uso, 2);
  const id = Number(numero);
  const server = resolveServer(loadConfig(), values.server);
  const senha = resolvePassword(server);
  const p = deps.porta ?? portaAnexosReal(server, senha);

  if (sub === 'observations') {
    const obs = await p.observacoes(id);
    // O histories não diz a etapa da observação, só o movimento: a etapa vem do histórico da solicitação.
    if (obs.some((x) => !x.estado)) {
      const o: OpcoesSolicitacao = { server, senha, prompt: async () => '', ...(deps.solicitacao ? { porta: deps.solicitacao } : {}) };
      const movimentos = new Map((await lerSolicitacao(o, id)).movimentos.map((m) => [m.sequencia, m]));
      for (const x of obs) {
        const m = movimentos.get(x.movimento);
        if (!x.estado && m) Object.assign(x, { estado: m.estado, nomeEstado: m.nomeEstado });
      }
    }
    console.log(values.json ? JSON.stringify(obs, null, 2) : formatarObservacoes(id, obs));
    return;
  }
  if (sub === 'observe') {
    if (values.comment === undefined) throw new ErroFluigctl(`request observe pede --comment com o texto\n${uso}`, 2);
    if (values.from !== undefined && !/^\d+$/.test(values.from)) throw new ErroFluigctl(`--from "${values.from}": use o número da etapa`, 2);
    const o: OpcoesSolicitacao = { server, senha, prompt: deps.prompt ?? promptPassword, nome: values.server, ...(deps.solicitacao ? { porta: deps.solicitacao } : {}) };
    const dry = values['dry-run'];
    const alvo = await registrarObservacao(o, p, id, values.comment, dry, values.from === undefined ? undefined : Number(values.from));
    const onde = `na tarefa ${alvo.estado} "${alvo.nomeEstado}" da solicitação ${id}`;
    console.log(dry ? `[dry-run] registraria a observação ${onde}. Nada foi enviado.` : `observação registrada ${onde} (confira com request observations ${id})`);
    return;
  }
  if ((values.download === undefined) !== (values.out === undefined)) throw new ErroFluigctl('--download <seq> e --out <arquivo> vão juntos', 2);
  if (values.download !== undefined) {
    if (!/^\d+$/.test(values.download)) throw new ErroFluigctl(`--download "${values.download}": use a sequência do anexo (a primeira coluna da lista)`, 2);
    const r = await baixarAnexo(p, id, Number(values.download), values.out!);
    console.log(values.json ? JSON.stringify({ ...r.anexo, arquivo: values.out, bytes: r.bytes }, null, 2) : `anexo ${r.anexo.sequencia} (${r.anexo.descricao}) gravado em ${values.out}: ${r.bytes} bytes`);
    return;
  }
  const anexos = await listarAnexos(p, id);
  console.log(values.json ? JSON.stringify(anexos, null, 2) : formatarAnexos(id, anexos));
}
