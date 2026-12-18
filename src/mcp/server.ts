import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

import { checarProjeto } from '../commands/check.js';
import { montarContexto } from '../commands/context.js';
import { lerParametro, lerRestricao, rodarDataset } from '../commands/dataset-run.js';
import { arquivoDePrazos, lerArquivoDePrazos, prazosDe } from '../commands/prazos.js';
import { versoesDoProcesso } from '../commands/process-versions.js';
import { propor, type DepsDePropor } from '../commands/propose.js';
import { diagnosticar } from '../commands/request-diagnose.js';
import { lerSolicitacao } from '../commands/request.js';
import { raizDoPacote } from '../commands/skill.js';
import { levantarStatus, type Sondas } from '../commands/status.js';
import { lerProjeto } from '../commands/usages.js';
import { loadConfig, resolvePassword, resolveServer } from '../config.js';
import { registrar, type Efeito } from '../diario.js';
import { ErroFluigctl } from '../errors.js';
import { criarPergunta, lerPergunta, listarPerguntas } from '../perguntas.js';
import { lerProposta, listarPropostas } from '../propostas.js';
import { concluirTarefa, lerTarefa, listarTarefas, marcarLida } from '../tarefas.js';
import { IndiceDoProjeto, usosEmArvore } from '../usages/usos.js';
import { criarAprovacao, type AprovacaoDeps, type Elicitacao, type Elicitar } from './aprovar.js';

/**
 * Servidor MCP (Model Context Protocol) sobre stdio (JSON-RPC 2.0 delimitado por quebra de linha),
 * sem dependências externas. Expõe ferramentas de leitura e cooperação (propostas, perguntas e inbox). O agente nunca escreve
 * em servidor por aqui: propõe com `fluig_propose`, e a escrita só acontece quando a pessoa aprova, num diálogo do próprio cliente
 * (`fluig_approve`, via elicitation). Não há outro caminho de aprovação.
 */

const VERSOES_SUPORTADAS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
const VERSAO_PADRAO = '2025-03-26';

export interface RequisicaoRpc {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
}

export interface RespostaRpc {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  efeito: Efeito;
  handler: (args: Record<string, unknown>, deps: McpDeps, sessao: Sessao) => Promise<unknown> | unknown;
}

/** O que a conexão atual oferece: `elicitar` só existe quando o cliente declarou suporte a elicitation no initialize. */
interface Sessao {
  elicitar: Elicitar | undefined;
  aprovar: () => ReturnType<typeof criarAprovacao>;
}

export interface McpDeps {
  cwd: string;
  sondasStatus?: Sondas;
  rodarDatasetFn?: typeof rodarDataset;
  lerSolicitacaoFn?: typeof lerSolicitacao;
  versoesFn?: typeof versoesDoProcesso;
  agora?: () => number;
  /** Envia um pedido ao cliente e espera a resposta (o transporte stdio preenche). */
  pedirAoCliente?: (method: string, params: unknown) => Promise<unknown>;
  aprovacao?: AprovacaoDeps;
  /** Para testes: como o fluig_propose lê servidores (a cópia de registros lê a origem ao propor). */
  propor?: DepsDePropor;
}

function versaoPacote(): string {
  try {
    return (JSON.parse(readFileSync(join(raizDoPacote(), 'package.json'), 'utf8')) as { version?: string }).version ?? '0.1.0';
  } catch {
    return '0.1.0';
  }
}

const str = (v: unknown, campo: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new ErroFluigctl(`parâmetro "${campo}" deve ser texto não vazio`, 2);
  return v.trim();
};

const optStr = (v: unknown, campo: string): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new ErroFluigctl(`parâmetro "${campo}" deve ser texto`, 2);
  return v.trim() || undefined;
};

const optBool = (v: unknown, campo: string): boolean | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') throw new ErroFluigctl(`parâmetro "${campo}" deve ser booleano`, 2);
  return v;
};

const optInt = (v: unknown, campo: string, min = 1): number | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) {
    throw new ErroFluigctl(`parâmetro "${campo}" deve ser inteiro >= ${min}`, 2);
  }
  return v;
};

/** As opções de criação/versão de um alvo do fluig_propose viram as flags do `propose push` (as mesmas do push direto). */
const CAMPOS_DE_ALVO = ['criar', 'pastaPai', 'nomeDataset', 'persistencia', 'semTabela', 'documentId', 'versao', 'descricao', 'nome'];
function flagsDoAlvo(o: Record<string, unknown>, prefixo: string): string[] {
  if (prefixo) {
    const estranho = Object.keys(o).find((k) => !CAMPOS_DE_ALVO.includes(k));
    if (estranho) throw new ErroFluigctl(`${prefixo}${estranho}: campo desconhecido (use ${CAMPOS_DE_ALVO.join(', ')})`, 2);
  }
  const f: string[] = [];
  if (optBool(o['criar'], `${prefixo}criar`)) f.push('--create');
  const pastaPai = optInt(o['pastaPai'], `${prefixo}pastaPai`, 1);
  if (pastaPai !== undefined) f.push(`--parent-id=${String(pastaPai)}`);
  const nomeDataset = optStr(o['nomeDataset'], `${prefixo}nomeDataset`);
  if (nomeDataset !== undefined) f.push(`--dataset-name=${nomeDataset}`);
  const persistencia = optStr(o['persistencia'], `${prefixo}persistencia`);
  if (persistencia !== undefined) f.push(`--persistence-type=${persistencia}`);
  if (optBool(o['semTabela'], `${prefixo}semTabela`)) f.push('--sem-tabela');
  const documentId = optInt(o['documentId'], `${prefixo}documentId`, 1);
  if (documentId !== undefined) f.push(`--document-id=${String(documentId)}`);
  const versao = optStr(o['versao'], `${prefixo}versao`);
  if (versao !== undefined && versao !== 'manter' && versao !== 'nova') throw new ErroFluigctl(`parâmetro "${prefixo}versao" é "manter" ou "nova"`, 2);
  if (versao) f.push(versao === 'manter' ? '--keep-version' : '--new-version');
  const descricao = optStr(o['descricao'], `${prefixo}descricao`);
  if (descricao !== undefined) f.push(`--description=${descricao}`);
  const nome = optStr(o['nome'], `${prefixo}nome`);
  if (nome !== undefined) f.push(`--name=${nome}`);
  return f;
}

const optStrArray = (v: unknown, campo: string): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
    throw new ErroFluigctl(`parâmetro "${campo}" deve ser lista de textos`, 2);
  }
  return v as string[];
};

function pastaProjeto(args: Record<string, unknown>, deps: McpDeps): string {
  const p = optStr(args['projeto'], 'projeto');
  return p ? resolve(deps.cwd, p) : deps.cwd;
}

const TOOLS: ToolDef[] = [
  {
    name: 'fluig_context',
    description: 'Retorna o contexto completo do workspace Fluig sem tocar rede nem credenciais: versão, ramo git, artefatos alterados, servidores cadastrados (com marca de produção), propostas/perguntas pendentes e mensagens novas da pessoa.',
    inputSchema: {
      type: 'object',
      properties: {
        projeto: { type: 'string', description: 'Pasta do projeto (opcional; padrão: pasta atual do servidor MCP).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    efeito: 'leitura',
    handler: (args, deps) => montarContexto(pastaProjeto(args, deps), deps.agora ? deps.agora() : Date.now()),
  },
  {
    name: 'fluig_check',
    description: 'Verificação unificada sem rede antes de propor ou publicar: lista artefatos Fluig alterados no git e executa lint completo (ES5 Rhino, console.*, assinaturas de eventos, colleague sem filtro, campos cruzados e estrutura/padrão de diagramas .process).',
    inputSchema: {
      type: 'object',
      properties: {
        projeto: { type: 'string', description: 'Pasta do projeto (opcional).' },
        alvos: { type: 'array', items: { type: 'string' }, description: 'Arquivos ou pastas específicos a conferir (opcional).' },
        changed: { type: 'boolean', description: 'Conferir apenas alterações do git.' },
        all: { type: 'boolean', description: 'Conferir todo o projeto, ignorando o filtro de alterações do git.' },
        since: { type: 'string', description: 'Referência git base (ex.: main) para comparar alterações.' },
        servidor: { type: 'string', description: 'Nome do servidor para montar os comandos sugeridos.' },
        strict: { type: 'boolean', description: 'Tratar avisos como falha (ok: false).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    efeito: 'leitura',
    handler: (args, deps) => {
      const alvos = optStrArray(args['alvos'], 'alvos');
      const changed = optBool(args['changed'], 'changed');
      const all = optBool(args['all'], 'all');
      const since = optStr(args['since'], 'since');
      const server = optStr(args['servidor'], 'servidor');
      const strict = optBool(args['strict'], 'strict');
      return checarProjeto({
        base: pastaProjeto(args, deps),
        ...(alvos ? { alvos } : {}),
        ...(changed !== undefined ? { changed } : {}),
        ...(all !== undefined ? { all } : {}),
        ...(since ? { since } : {}),
        ...(server ? { server } : {}),
        ...(strict !== undefined ? { strict } : {}),
      });
    },
  },
  {
    name: 'fluig_usages',
    description: 'Encontra onde um dataset, código de sentença RM, mecanismo ou processo é usado no repositório local (chamadas getDataset, mensagens, comentários e texto).',
    inputSchema: {
      type: 'object',
      required: ['nome'],
      properties: {
        nome: { type: 'string', description: 'Nome do dataset, código da sentença RM, mecanismo ou processo (sem espaços).' },
        projeto: { type: 'string', description: 'Pasta do projeto (opcional).' },
        indireto: { type: 'boolean', description: 'Seguir usos indiretos através de datasets intermediários.' },
        soCodigo: { type: 'boolean', description: 'Ocultar menções em logs, throws e comentários.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    efeito: 'leitura',
    handler: (args, deps) => {
      const nome = str(args['nome'], 'nome');
      if (/\s/.test(nome) || nome.length > 200) throw new ErroFluigctl('o nome não pode ter espaços e tem até 200 caracteres', 2);
      const raiz = pastaProjeto(args, deps);
      try { if (!statSync(raiz).isDirectory()) throw new Error(); } catch { throw new ErroFluigctl(`não encontrei a pasta ${raiz}`, 3); }
      const { arquivos, ignorados } = lerProjeto(raiz);
      const indice = new IndiceDoProjeto(arquivos);
      const indireto = optBool(args['indireto'], 'indireto') ?? false;
      const soCodigo = optBool(args['soCodigo'], 'soCodigo') ?? false;
      const arvore = usosEmArvore(indice, nome, indireto ? 4 : 1);
      const filtrar = (no: typeof arvore): typeof arvore => ({
        ...no,
        usos: soCodigo ? no.usos.filter((u) => u.tipo !== 'mensagem' && u.tipo !== 'comentario') : no.usos,
        indiretos: no.indiretos.map(filtrar),
      });
      return { ...filtrar(arvore), arquivosLidos: arquivos.length, ignorados, chamadasDinamicas: indice.dinamicas() };
    },
  },
  {
    name: 'fluig_status',
    description: 'Verifica quais servidores Fluig e RM cadastrados respondem, tempo de resposta, divergências de cadastro e versão dos datasets auxiliares (dsFluigctlSql/dsFluigctlLog). Só leitura; produção fica fora por padrão salvo se nomeada ou producao=true.',
    inputSchema: {
      type: 'object',
      properties: {
        servidores: { type: 'array', items: { type: 'string' }, description: 'Nomes específicos de servidores (opcional).' },
        producao: { type: 'boolean', description: 'Incluir servidores de produção (abre sessão de leitura).' },
        datasets: { type: 'boolean', description: 'Conferir versões dos datasets auxiliares (padrão: true).' },
        timeoutSegundos: { type: 'integer', description: 'Timeout por servidor em segundos (1 a 60; padrão: 10).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    efeito: 'leitura',
    handler: async (args, deps) => {
      const nomes = optStrArray(args['servidores'], 'servidores');
      const producao = optBool(args['producao'], 'producao');
      const datasets = optBool(args['datasets'], 'datasets');
      const timeoutSeg = optInt(args['timeoutSegundos'], 'timeoutSegundos', 1);
      if (timeoutSeg !== undefined && timeoutSeg > 60) throw new ErroFluigctl('timeoutSegundos vai de 1 a 60', 2);
      return levantarStatus(
        {
          ...(nomes ? { nomes } : {}),
          ...(producao !== undefined ? { producao } : {}),
          ...(datasets !== undefined ? { datasets } : {}),
          ...(timeoutSeg !== undefined ? { timeoutMs: timeoutSeg * 1000 } : {}),
        },
        deps.sondasStatus,
        deps.agora,
      );
    },
  },
  {
    name: 'fluig_dataset_run',
    description: 'Consulta um dataset num servidor Fluig e retorna as linhas. Atenção: o script do dataset executa no servidor — evite datasets que realizam gravação.',
    inputSchema: {
      type: 'object',
      required: ['nome', 'servidor'],
      properties: {
        nome: { type: 'string', description: 'Nome do dataset (ex.: colleague, dsSTG...).' },
        servidor: { type: 'string', description: 'Alias do servidor cadastrado no fluigctl.' },
        where: { type: 'array', items: { type: 'string' }, description: 'Filtros por coluna: campo=valor, campo!=valor, campo~valor, campo=ini..fim.' },
        param: { type: 'array', items: { type: 'string' }, description: 'Constraints passadas como parâmetro: nome=valor.' },
        fields: { type: 'array', items: { type: 'string' }, description: 'Lista de colunas a retornar.' },
        order: { type: 'array', items: { type: 'string' }, description: 'Lista de colunas para ordenação.' },
        limit: { type: 'integer', description: 'Limite máximo de linhas (1 a 500).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    efeito: 'leitura',
    handler: async (args, deps) => {
      const nome = str(args['nome'], 'nome');
      const servidorNome = str(args['servidor'], 'servidor');
      const where = optStrArray(args['where'], 'where') ?? [];
      const param = optStrArray(args['param'], 'param') ?? [];
      const fields = optStrArray(args['fields'], 'fields');
      const order = optStrArray(args['order'], 'order');
      const limit = optInt(args['limit'], 'limit', 1);
      if (limit !== undefined && limit > 500) throw new ErroFluigctl('limit vai de 1 a 500', 2);
      const servidor = resolveServer(loadConfig(), servidorNome);
      const senha = resolvePassword(servidor);
      const rodar = deps.rodarDatasetFn ?? rodarDataset;
      const r = await rodar(
        {
          server: servidor,
          senha,
          campos: fields,
          restricoes: where.map(lerRestricao),
          parametros: param.map(lerParametro),
          ordem: order,
          limite: limit,
        },
        nome,
      );
      return { dataset: nome, servidor: servidorNome, total: r.linhas.length, colunas: r.colunas, linhas: r.linhas, avisos: r.avisos };
    },
  },
  {
    name: 'fluig_request_diagnose',
    description: 'Diagnostica uma solicitação do Fluig (somente leitura): onde está parada, falhas de service tasks limpas, laços de retentativa, defasagem de versão e próximos passos.',
    inputSchema: {
      type: 'object',
      required: ['numero', 'servidor'],
      properties: {
        numero: { type: 'integer', description: 'Número da solicitação (processInstanceId).' },
        servidor: { type: 'string', description: 'Alias do servidor cadastrado no fluigctl.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    efeito: 'leitura',
    handler: async (args, deps) => {
      const numero = optInt(args['numero'], 'numero', 1);
      if (numero === undefined) throw new ErroFluigctl('parâmetro "numero" é obrigatório', 2);
      const servidorNome = str(args['servidor'], 'servidor');
      const servidor = resolveServer(loadConfig(), servidorNome);
      const semTerminal = () => Promise.reject(new Error('sem terminal interativo no servidor MCP'));
      const o = { server: servidor, senha: resolvePassword(servidor), prompt: semTerminal };
      const ler = deps.lerSolicitacaoFn ?? lerSolicitacao;
      const versoes = deps.versoesFn ?? versoesDoProcesso;
      const sol = await ler(o, numero);
      let versaoEmUso: number | undefined;
      try {
        versaoEmUso = (await versoes(o, sol.processId)).find((v) => v.emUso)?.versao;
      } catch { /* diagnóstico segue sem versão em uso */ }
      let prazos;
      try { prazos = prazosDe(lerArquivoDePrazos(arquivoDePrazos()), servidorNome, sol.processId); } catch { /* padrão */ }
      return diagnosticar(sol, deps.agora ? deps.agora() : Date.now(), {
        servidor: servidorNome,
        ...(versaoEmUso === undefined ? {} : { versaoEmUso }),
        ...(prazos ? { prazos } : {}),
      });
    },
  },
  {
    name: 'fluig_propose',
    description: 'Cria uma PROPOSTA para a pessoa revisar e aprovar (nunca escreve no servidor diretamente). Depois de propor, chame fluig_approve com o id para a pessoa decidir num diálogo do cliente. Suporta publicar artefatos (inclusive múltiplos tipos e --commitado), CRIAR artefatos que ainda não existem no servidor (criar + pastaPai/nomeDataset/persistencia para formulário, descricao para dataset, nome/descricao para mecanismo, criar para diagrama/processo novo), escolher a versão de um formulário existente (versao, documentId), mover/cancelar solicitação, mover VÁRIAS solicitações numa proposta só, com um cartão de aprovação (acao=request_move_batch: itens [{numero, de, para, processo?}], cada uma com etapas e processo próprios; a simulação lista todas e marca as que não batem, e a execução segue item por item mesmo quando uma falha), redisparar o job de uma service task parada (request_fire_job), criar grupo/adicionar membro, liberar versão de processo, agendar a sincronização de um dataset (acao=job_add: dataset, cron, descricao; a simulação avisa se o dataset já tem job, para não duplicar) ou apagar um job do agendador (acao=job_delete: jobId ou dataset) e COPIAR registros de formulário (com as linhas pai-filho) de outro servidor para o servidor da proposta (acao=form_records_copy: origem, formOrigem, formDestino, where, chave; os registros são lidos da origem ao propor e guardados na proposta, e é isso que se cria). É o caminho para levar uma funcionalidade nova à produção: dataset, formulário e diagrama numa proposta só (opcoesPorAlvo) ou em propostas separadas aprovadas nessa ordem.',
    inputSchema: {
      type: 'object',
      required: ['acao', 'servidor'],
      properties: {
        acao: {
          type: 'string',
          enum: ['push', 'request_move', 'request_move_batch', 'request_cancel', 'request_fire_job', 'group_add', 'group_add_member', 'process_release', 'job_add', 'job_delete', 'form_records_copy'],
          description: 'Operação proposta.',
        },
        servidor: { type: 'string', description: 'Alias do servidor alvo (na form_records_copy, o destino, onde os registros serão criados).' },
        motivo: { type: 'string', description: 'Explicação curta do porquê da proposta (mostrada no card da UI).' },
        projeto: { type: 'string', description: 'Pasta do projeto (opcional).' },
        tipoArtefato: { type: 'string', enum: ['dataset', 'form', 'process', 'diagram', 'event', 'mechanism', 'widget', 'layout'], description: 'Para acao=push: tipo único (opcional; omita para propor vários tipos juntos).' },
        alvos: { type: 'array', items: { type: 'string' }, description: 'Para acao=push: caminhos relativos ou processId(s) a publicar.' },
        desde: { type: 'string', description: 'Para acao=push: referência git base (ex.: main).' },
        commitado: { type: 'boolean', description: 'Para acao=push: permitir propor arquivos já commitados no disco.' },
        criar: { type: 'boolean', description: 'Para acao=push (form, dataset, mechanism, diagram): CRIAR o artefato que ainda não existe no servidor (--create). Formulário: veja pastaPai, nomeDataset, persistencia; dataset: descricao; mecanismo: nome e descricao; diagrama: cria o processo (o formulário é procurado pelo nome no servidor, então ele tem de existir antes).' },
        pastaPai: { type: 'integer', description: 'Para push de form com criar: documentId da pasta onde criar o formulário (--parent-id). Sem ela, vale a pasta dos formulários do servidor, e a simulação recusa se eles estiverem em mais de uma pasta.' },
        nomeDataset: { type: 'string', description: 'Para push de form com criar: nome do dataset do formulário (--dataset-name). Padrão: ds<nome da pasta>.' },
        persistencia: { type: 'string', enum: ['list', 'form'], description: 'Para push de form com criar: "list" (padrão, com tabela no banco) ou "form" (SEM tabela: exige semTabela true; consultas por documentid/tablename deixam de funcionar e não se corrige depois).' },
        semTabela: { type: 'boolean', description: 'Para push de form com criar e persistencia "form": confirma criar sem tabela no banco (--sem-tabela). Sem isso, "form" é recusado.' },
        documentId: { type: 'integer', description: 'Para push de form que já existe: documentId do formulário no servidor (--document-id), quando o nome não basta para achá-lo.' },
        versao: { type: 'string', enum: ['manter', 'nova'], description: 'Para push de form que já existe: "manter" sobrescreve a versão ativa (--keep-version; recusado com campo novo) ou "nova" cria a próxima versão (--new-version). Omitido: a simulação decide (campo novo = versão nova). Não vale com criar.' },
        nome: { type: 'string', description: 'Para push de mechanism: nome do mecanismo (--name).' },
        opcoesPorAlvo: {
          type: 'object',
          description: 'Para acao=push com vários alvos: as opções acima (criar, pastaPai, nomeDataset, persistencia, semTabela, documentId, versao, descricao, nome) por alvo, com a chave igual ao caminho em "alvos". Ex.: {"forms/formX": {"criar": true, "pastaPai": 1297906}, "workflow/diagrams/P.process": {"criar": true}}. Com um alvo só, use os campos de cima.',
          additionalProperties: { type: 'object' },
        },
        numero: { type: 'integer', description: 'Para request_move/request_cancel/request_fire_job: número da solicitação.' },
        para: { type: 'integer', description: 'Para request_move: número da etapa de destino.' },
        itens: {
          type: 'array',
          description: 'Para request_move_batch: as solicitações a mover (1 a 200), cada uma com a etapa de origem esperada (de) e a de destino (para); processo é opcional e, se vier, também tem de bater. Ex.: [{"numero": 10234, "de": 78, "para": 48, "processo": "cadastro-fornecedor"}, {"numero": 10301, "de": 348, "para": 347}]. Prefira isto a várias request_move: é um cartão só para a pessoa.',
          items: {
            type: 'object',
            required: ['numero', 'de', 'para'],
            properties: { numero: { type: 'integer' }, de: { type: 'integer' }, para: { type: 'integer' }, processo: { type: 'string' } },
            additionalProperties: false,
          },
        },
        de: { type: 'integer', description: 'Para request_move: etapa de origem esperada; para request_fire_job: qual service task redisparar, quando há mais de uma (opcional).' },
        gestor: { type: 'boolean', description: 'Para request_move: move como gestor, para tirar a solicitação de uma service task (System:Auto) que o job não rodou; o script dela não roda (opcional).' },
        comentario: { type: 'string', description: 'Para request_move/request_move_batch/request_cancel: comentário (obrigatório em cancel; no lote, vale para todas).' },
        grupo: { type: 'string', description: 'Para group_add/group_add_member: id do grupo.' },
        descricao: { type: 'string', description: 'Para group_add: descrição do grupo. Para job_add: descrição do job (padrão: "Sincronização de <dataset>"). Para push: descrição do dataset ou do mecanismo (--description), ou o nome do formulário no servidor.' },
        login: { type: 'string', description: 'Para group_add_member: login do usuário.' },
        processId: { type: 'string', description: 'Para process_release: id do processo.' },
        dataset: { type: 'string', description: 'Para job_add: id do dataset a sincronizar (jobType 23). Para job_delete: apaga o único job de sincronização dele (ou use jobId).' },
        cron: { type: 'string', description: 'Para job_add: expressão Quartz de 6 ou 7 campos (segundo minuto hora dia mês dia-da-semana [ano]), ex.: "0 0/10 * * * ? *" (a cada 10 minutos) ou "0 00 02 1/1 * ? *" (02:00 todo dia).' },
        jobId: { type: 'string', description: 'Para job_delete: id exato do job (veja fluigctl job ls); alternativa a "dataset".' },
        origem: { type: 'string', description: 'Para form_records_copy: alias do servidor de onde os registros são lidos (ex.: o homolog).' },
        formOrigem: { type: 'string', description: 'Para form_records_copy: documentId (ex.: "999503") ou nome/dataset do formulário na origem.' },
        formDestino: { type: 'string', description: 'Para form_records_copy: documentId (ex.: "2217848") ou nome/dataset do formulário no destino (servidor).' },
        where: { type: 'array', items: { type: 'string' }, description: 'Para form_records_copy: filtros campo=valor na origem (juntos com "e"). Sem eles, todos os registros.' },
        chave: { type: 'string', description: 'Para form_records_copy: campo que identifica o registro (ex.: codigo). Os registros cujo valor já existe no destino são pulados e listados na simulação: propor de novo não duplica.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    efeito: 'leitura',
    handler: async (args, deps) => {
      const acao = str(args['acao'], 'acao');
      const servidor = str(args['servidor'], 'servidor');
      const motivo = optStr(args['motivo'], 'motivo');
      const cwd = pastaProjeto(args, deps);
      const argv: string[] = [];
      if (acao === 'push') {
        const tipoArtefato = optStr(args['tipoArtefato'], 'tipoArtefato');
        const alvos = optStrArray(args['alvos'], 'alvos') ?? [];
        if (alvos.length === 0) throw new ErroFluigctl('acao=push exige "alvos" com ao menos um caminho', 2);
        argv.push('push');
        if (tipoArtefato) argv.push(tipoArtefato);
        const porAlvo = args['opcoesPorAlvo'];
        if (porAlvo !== undefined && (!porAlvo || typeof porAlvo !== 'object' || Array.isArray(porAlvo))) throw new ErroFluigctl('parâmetro "opcoesPorAlvo" deve ser um objeto', 2);
        const doTopo = flagsDoAlvo(args, '');
        if (doTopo.length && alvos.length > 1) throw new ErroFluigctl('com vários alvos, as opções de criação e versão vão em "opcoesPorAlvo" (chave = o caminho em "alvos")', 2);
        const porAlvoObj = (porAlvo ?? {}) as Record<string, unknown>;
        const desconhecido = Object.keys(porAlvoObj).find((k) => !alvos.includes(k));
        if (desconhecido) throw new ErroFluigctl(`"opcoesPorAlvo" tem "${desconhecido}", que não está em "alvos"`, 2);
        for (const alvo of alvos) {
          const o = porAlvoObj[alvo];
          if (o !== undefined && (!o || typeof o !== 'object' || Array.isArray(o))) throw new ErroFluigctl(`opcoesPorAlvo["${alvo}"] deve ser um objeto`, 2);
          argv.push(alvo, ...(alvos.length === 1 ? doTopo : []), ...(o ? flagsDoAlvo(o as Record<string, unknown>, `opcoesPorAlvo["${alvo}"].`) : []));
        }
        argv.push('--server', servidor);
        const desde = optStr(args['desde'], 'desde');
        if (desde) argv.push('--desde', desde);
        if (optBool(args['commitado'], 'commitado')) argv.push('--commitado');
      } else if (acao === 'request_move') {
        const numero = optInt(args['numero'], 'numero', 1);
        const para = optInt(args['para'], 'para', 1);
        if (numero === undefined || para === undefined) throw new ErroFluigctl('request_move exige "numero" e "para"', 2);
        argv.push('request', 'move', String(numero), '--to', String(para), '--server', servidor);
        const de = optInt(args['de'], 'de', 1);
        if (de !== undefined) argv.push('--from', String(de));
        if (optBool(args['gestor'], 'gestor')) argv.push('--as-manager');
        const comentario = optStr(args['comentario'], 'comentario');
        if (comentario) argv.push('--comment', comentario);
      } else if (acao === 'request_move_batch') {
        const itens = args['itens'];
        if (!Array.isArray(itens) || itens.length === 0) throw new ErroFluigctl('request_move_batch exige "itens": [{numero, de, para, processo?}, ...]', 2);
        argv.push('request', 'move-batch');
        itens.forEach((v, i) => {
          if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ErroFluigctl(`itens[${i}] deve ser um objeto {numero, de, para}`, 2);
          const o = v as Record<string, unknown>;
          const desconhecido = Object.keys(o).find((k) => !['numero', 'de', 'para', 'processo'].includes(k));
          if (desconhecido) throw new ErroFluigctl(`itens[${i}] tem "${desconhecido}"; use numero, de, para e processo`, 2);
          const numero = optInt(o['numero'], `itens[${i}].numero`, 1), de = optInt(o['de'], `itens[${i}].de`, 1), para = optInt(o['para'], `itens[${i}].para`, 1);
          if (numero === undefined || de === undefined || para === undefined) throw new ErroFluigctl(`itens[${i}] exige numero, de e para`, 2);
          const processo = optStr(o['processo'], `itens[${i}].processo`);
          if (processo !== undefined && !/^[\w.-]{1,100}$/.test(processo)) throw new ErroFluigctl(`itens[${i}].processo inválido`, 2);
          argv.push(`${processo ? `${processo}/` : ''}${numero}:${de}:${para}`);
        });
        argv.push('--server', servidor);
        const comentario = optStr(args['comentario'], 'comentario');
        if (comentario) argv.push('--comment', comentario);
      } else if (acao === 'request_fire_job') {
        const numero = optInt(args['numero'], 'numero', 1);
        if (numero === undefined) throw new ErroFluigctl('request_fire_job exige "numero"', 2);
        argv.push('request', 'fire-job', String(numero), '--server', servidor);
        const de = optInt(args['de'], 'de', 1);
        if (de !== undefined) argv.push('--from', String(de));
      } else if (acao === 'request_cancel') {
        const numero = optInt(args['numero'], 'numero', 1);
        const comentario = str(args['comentario'], 'comentario');
        if (numero === undefined) throw new ErroFluigctl('request_cancel exige "numero" e "comentario"', 2);
        argv.push('request', 'cancel', String(numero), '--comment', comentario, '--server', servidor);
      } else if (acao === 'group_add') {
        const grupo = str(args['grupo'], 'grupo');
        argv.push('group', 'add', grupo, '--server', servidor);
        const descricao = optStr(args['descricao'], 'descricao');
        if (descricao) argv.push('--description', descricao);
      } else if (acao === 'group_add_member') {
        const grupo = str(args['grupo'], 'grupo');
        const login = str(args['login'], 'login');
        argv.push('group', 'add-member', grupo, login, '--server', servidor);
      } else if (acao === 'process_release') {
        const processId = str(args['processId'], 'processId');
        argv.push('process', 'release', processId, '--server', servidor);
      } else if (acao === 'job_add') {
        argv.push('job', 'add', '--dataset', str(args['dataset'], 'dataset'), '--cron', str(args['cron'], 'cron'), '--server', servidor);
        const descricao = optStr(args['descricao'], 'descricao');
        if (descricao) argv.push('--description', descricao);
      } else if (acao === 'job_delete') {
        const jobId = optStr(args['jobId'], 'jobId');
        const dataset = optStr(args['dataset'], 'dataset');
        if ((jobId === undefined) === (dataset === undefined)) throw new ErroFluigctl('job_delete exige "jobId" ou "dataset" (um dos dois)', 2);
        argv.push('job', 'delete', ...(jobId === undefined ? ['--dataset', dataset!] : [jobId]), '--server', servidor);
      } else if (acao === 'form_records_copy') {
        const form = (v: unknown, campo: string): string => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? String(v) : str(v, campo));
        argv.push('form', 'records', 'copy', '--from', str(args['origem'], 'origem'), '--from-form', form(args['formOrigem'], 'formOrigem'), '--to', servidor, '--to-form', form(args['formDestino'], 'formDestino'));
        for (const w of optStrArray(args['where'], 'where') ?? []) argv.push('--where', w);
        const chave = optStr(args['chave'], 'chave');
        if (chave) argv.push('--key', chave);
      } else {
        throw new ErroFluigctl(`acao desconhecida: ${acao}`, 2);
      }
      if (motivo) argv.push('--motivo', motivo);
      const proposta = await propor(argv, cwd, deps.propor);
      return {
        proposta,
        instrucao: `Proposta registrada localmente (nada foi enviado ao servidor). Chame fluig_approve com id "${proposta.id}": a pessoa vê a simulação e decide num diálogo aqui mesmo. É o único jeito de aprovar uma proposta.`,
      };
    },
  },
  {
    name: 'fluig_approve',
    description: 'Leva uma proposta pendente à pessoa para decisão, sem sair do cliente (é o único caminho de aprovação): simula (nada é enviado), abre um diálogo de elicitation com o resultado (um cartão Aprovar/Recusar, sem campos, que aparece no Claude Code e no T3 Code) e só executa se a PESSOA aprovar. Você não decide nem responde o diálogo. Em produção, o aprovar do diálogo vale como a confirmação humana; a senha vem do cadastro (variável, arquivo ou Keychain). Retorna a decisão: aprovada (Accept; com o resultado da execução), recusada (Decline; pergunte no chat o que ajustar antes de propor de novo) ou nenhuma (diálogo fechado sem escolher; a proposta segue pendente).',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Id de 8 caracteres hex da proposta (retornado por fluig_propose).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    efeito: 'servidor',
    handler: (args, _deps, sessao) => {
      const id = str(args['id'], 'id');
      if (!sessao.elicitar) {
        throw new ErroFluigctl('este cliente MCP não mostra diálogos (elicitation), e o diálogo do fluig_approve é o único jeito de aprovar uma proposta. A proposta continua pendente: pare e peça à pessoa para conectar o MCP do fluigctl num cliente que mostre o diálogo (Claude Code).', 2);
      }
      return sessao.aprovar()(id, sessao.elicitar);
    },
  },
  {
    name: 'fluig_proposals',
    description: 'Lista propostas (pendentes primeiro) ou consulta uma proposta específica pelo id para ver se a pessoa aprovou ou recusou.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Id de 8 hex caracteres de uma proposta específica (opcional).' },
        todas: { type: 'boolean', description: 'Incluir todas as propostas decididas (padrão: pendentes + 10 recentes).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    efeito: 'leitura',
    handler: (args) => {
      const id = optStr(args['id'], 'id');
      if (id) {
        const p = lerProposta(id);
        if (!p) throw new ErroFluigctl(`não achei a proposta ${id}`, 3);
        return p;
      }
      const todas = listarPropostas();
      return optBool(args['todas'], 'todas')
        ? todas
        : [...todas.filter((p) => p.estado === 'pendente'), ...todas.filter((p) => p.estado !== 'pendente').slice(0, 10)];
    },
  },
  {
    name: 'fluig_ask',
    description: 'Envia uma pergunta para a pessoa responder em fluigctl ui → Pendentes (com opções prontas como botões) ou consulta uma pergunta já feita pelo id. Nunca autoriza escrita em produção.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Se informado, apenas consulta o estado/resposta desta pergunta.' },
        texto: { type: 'string', description: 'Texto da pergunta (obrigatório ao criar nova pergunta).' },
        opcoes: { type: 'array', items: { type: 'string' }, description: 'Até 6 opções curtas de resposta rápida.' },
        servidor: { type: 'string', description: 'Servidor relacionado à pergunta (opcional).' },
        projeto: { type: 'string', description: 'Pasta do projeto (opcional).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    efeito: 'leitura',
    handler: (args, deps) => {
      const id = optStr(args['id'], 'id');
      if (id) {
        const q = lerPergunta(id);
        if (!q) throw new ErroFluigctl(`não achei a pergunta ${id}`, 3);
        return q;
      }
      const texto = str(args['texto'], 'texto');
      const opcoes = optStrArray(args['opcoes'], 'opcoes');
      const servidor = optStr(args['servidor'], 'servidor');
      return criarPergunta({
        ator: 'agente',
        projeto: pastaProjeto(args, deps),
        texto,
        ...(opcoes ? { opcoes } : {}),
        ...(servidor ? { servidor } : {}),
      });
    },
  },
  {
    name: 'fluig_inbox',
    description: 'Gerencia a caixa de entrada de mensagens deixadas pela pessoa na interface (fluigctl ui): listar, marcar como lida ou concluir com resultado curto.',
    inputSchema: {
      type: 'object',
      properties: {
        acao: { type: 'string', enum: ['list', 'read', 'done'], description: 'Ação (padrão: list).' },
        id: { type: 'string', description: 'Id da mensagem (obrigatório em read/done).' },
        resultado: { type: 'string', description: 'Resumo curto do que foi feito (opcional em done).' },
        todas: { type: 'boolean', description: 'Em list: incluir mensagens já concluídas/canceladas.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    efeito: 'leitura',
    handler: (args) => {
      const acao = optStr(args['acao'], 'acao') ?? 'list';
      if (acao === 'list') {
        const todas = listarTarefas();
        return optBool(args['todas'], 'todas')
          ? todas
          : todas.filter((t) => t.estado === 'nova' || t.estado === 'lida');
      }
      const id = str(args['id'], 'id');
      if (acao === 'read') {
        if (!lerTarefa(id)) throw new ErroFluigctl(`não achei a mensagem ${id}`, 3);
        return marcarLida(id);
      }
      if (acao === 'done') {
        return concluirTarefa(id, optStr(args['resultado'], 'resultado') ?? '');
      }
      throw new ErroFluigctl(`acao inválida: ${acao}`, 2);
    },
  },
];

const TOOLS_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

const RESOURCES = [
  {
    uri: 'fluig://context',
    name: 'Contexto do workspace Fluig',
    description: 'Resumo completo sem rede (git, servidores, pendências e atividade recente).',
    mimeType: 'application/json',
  },
  {
    uri: 'fluig://pendentes',
    name: 'Propostas e perguntas pendentes',
    description: 'Propostas de escrita e perguntas aguardando decisão da pessoa em fluigctl ui.',
    mimeType: 'application/json',
  },
  {
    uri: 'fluig://inbox',
    name: 'Mensagens da pessoa (inbox)',
    description: 'Mensagens novas e em andamento deixadas pela pessoa na interface.',
    mimeType: 'application/json',
  },
] as const;

export function criarManipuladorMcp(deps: McpDeps) {
  const versao = versaoPacote();
  let clienteElicita = false;
  let aprovacao: ReturnType<typeof criarAprovacao> | undefined;
  const aprovar = (): ReturnType<typeof criarAprovacao> => (aprovacao ??= criarAprovacao(deps.aprovacao));
  const elicitar: Elicitar = (params) => deps.pedirAoCliente!('elicitation/create', params) as Promise<Elicitacao>;

  return async function lidar(req: RequisicaoRpc): Promise<RespostaRpc | null> {
    if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Requisição JSON-RPC 2.0 inválida.' } };
    }
    const temId = req.id !== undefined;
    const id = (req.id ?? null) as string | number | null;
    const ok = (result: unknown): RespostaRpc | null => (temId ? { jsonrpc: '2.0', id, result } : null);
    const err = (code: number, message: string, data?: unknown): RespostaRpc | null =>
      temId ? { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } } : null;

    if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') return null;
    if (req.method === 'ping') return ok({});

    if (req.method === 'initialize') {
      const p = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, unknown>;
      const solicitada = typeof p['protocolVersion'] === 'string' ? p['protocolVersion'] : VERSAO_PADRAO;
      const protocolVersion = VERSOES_SUPORTADAS.has(solicitada) ? solicitada : VERSAO_PADRAO;
      const capacidades = p['capabilities'] && typeof p['capabilities'] === 'object' ? p['capabilities'] as Record<string, unknown> : {};
      clienteElicita = !!capacidades['elicitation'] && typeof capacidades['elicitation'] === 'object';
      return ok({
        protocolVersion,
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'fluigctl', version: versao },
        instructions: 'Servidor MCP do fluigctl. Ferramentas de leitura são diretas; toda alteração em servidor Fluig passa por fluig_propose e depois fluig_approve, que mostra a simulação à pessoa num diálogo do cliente para ela aprovar ou recusar.',
      });
    }

    if (req.method === 'tools/list') {
      return ok({
        tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })),
      });
    }

    if (req.method === 'tools/call') {
      const p = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, unknown>;
      const nome = typeof p['name'] === 'string' ? p['name'] : '';
      const tool = TOOLS_BY_NAME.get(nome);
      if (!tool) return err(-32602, `Ferramenta desconhecida: ${nome}`);
      const rawArgs = p['arguments'];
      if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
        return err(-32602, 'arguments deve ser um objeto JSON.');
      }
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const inicio = Date.now();
      const servidor = typeof args['servidor'] === 'string' ? args['servidor'] : undefined;
      try {
        const resultado = await tool.handler(args, deps, { elicitar: clienteElicita && deps.pedirAoCliente ? elicitar : undefined, aprovar });
        registrar({
          ator: 'agente',
          comando: `mcp ${tool.name}`,
          efeito: tool.efeito,
          simulacao: false,
          ...(servidor ? { servidor } : {}),
          projeto: deps.cwd,
          args: '',
          estado: 'ok',
          codigo: 0,
          ms: Date.now() - inicio,
        });
        return ok({
          content: [{ type: 'text', text: JSON.stringify(resultado, null, 2) }],
          structuredContent: typeof resultado === 'object' && resultado !== null && !Array.isArray(resultado)
            ? resultado
            : { resultado },
        });
      } catch (erro) {
        const msg = erro instanceof Error ? erro.message : String(erro);
        const codigo = erro instanceof ErroFluigctl ? erro.codigo : 1;
        registrar({
          ator: 'agente',
          comando: `mcp ${tool.name}`,
          efeito: tool.efeito,
          simulacao: false,
          ...(servidor ? { servidor } : {}),
          projeto: deps.cwd,
          args: '',
          estado: 'erro',
          codigo,
          mensagem: msg.split('\n')[0] ?? '',
          ms: Date.now() - inicio,
        });
        return ok({
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, codigo, erro: msg }, null, 2) }],
        });
      }
    }

    if (req.method === 'resources/list') {
      return ok({ resources: RESOURCES });
    }

    if (req.method === 'resources/read') {
      const p = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, unknown>;
      const uri = typeof p['uri'] === 'string' ? p['uri'] : '';
      let dados: unknown;
      if (uri === 'fluig://context') {
        dados = montarContexto(deps.cwd, deps.agora ? deps.agora() : Date.now());
      } else if (uri === 'fluig://pendentes') {
        dados = {
          propostas: listarPropostas().filter((x) => x.estado === 'pendente'),
          perguntas: listarPerguntas().filter((x) => x.estado === 'pendente'),
        };
      } else if (uri === 'fluig://inbox') {
        dados = listarTarefas().filter((t) => t.estado === 'nova' || t.estado === 'lida');
      } else {
        return err(-32602, `Recurso desconhecido: ${uri}`);
      }
      return ok({
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(dados, null, 2) }],
      });
    }

    return err(-32601, `Método não suportado: ${req.method}`);
  };
}

export async function iniciarServidorMcp(
  entrada: NodeJS.ReadableStream = process.stdin,
  saida: NodeJS.WritableStream = process.stdout,
  deps: McpDeps = { cwd: process.cwd() },
): Promise<void> {
  const escrever = (msg: unknown): void => {
    saida.write(JSON.stringify(msg) + '\n');
  };
  // Pedidos do servidor ao cliente (elicitation) esperando resposta. A leitura não pode parar enquanto uma ferramenta espera,
  // senão a resposta do cliente nunca chega: cada requisição roda solta e responde quando terminar.
  const aguardando = new Map<string, { resolver: (v: unknown) => void; rejeitar: (e: Error) => void }>();
  let proximo = 0;
  const pedirAoCliente = (method: string, params: unknown): Promise<unknown> => new Promise((resolver, rejeitar) => {
    const id = `fluigctl-${++proximo}`;
    aguardando.set(id, { resolver, rejeitar });
    escrever({ jsonrpc: '2.0', id, method, params });
  });
  const lidar = criarManipuladorMcp({ pedirAoCliente, ...deps });
  const rl = createInterface({ input: entrada, crlfDelay: Infinity });

  for await (const linha of rl) {
    const limpa = linha.trim();
    if (!limpa) continue;
    let msg: RequisicaoRpc & { result?: unknown; error?: { message?: unknown } };
    try {
      msg = JSON.parse(limpa) as typeof msg;
    } catch {
      escrever({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido.' } });
      continue;
    }
    if (msg && typeof msg === 'object' && msg.method === undefined && aguardando.has(String(msg.id))) {
      const pendente = aguardando.get(String(msg.id))!;
      aguardando.delete(String(msg.id));
      if (msg.error) pendente.rejeitar(new Error(`o cliente recusou o pedido: ${String(msg.error.message ?? 'erro')}`));
      else pendente.resolver(msg.result);
      continue;
    }
    void lidar(msg).then(
      (resp) => { if (resp) escrever(resp); },
      (erro: unknown) => escrever({ jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32603, message: erro instanceof Error ? erro.message : String(erro) } }),
    );
  }
  for (const p of aguardando.values()) p.rejeitar(new Error('o cliente encerrou a conexão'));
}
