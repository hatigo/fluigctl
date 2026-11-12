import { randomBytes, timingSafeEqual } from 'node:crypto';
import { serverUrl, type Server } from '../config.js';
import { lintarPasta } from '../commands/lint.js';
import { lerProjeto } from '../commands/usages.js';
import { carregarTodasAsVersoes, versoesDoProcesso } from '../commands/process-versions.js';
import { carregarDados, montarFila, paraMs, type DadosDaFila } from '../commands/request-fila.js';
import { arquivoDePrazos, lerArquivoDePrazos, prazosDe } from '../commands/prazos.js';
import { lerEResumir } from '../commands/logs-resumo.js';
import { carregarSaude } from '../commands/request-saude.js';
import { carregarBusca, lerFiltros, montarBusca, type FiltrosDaBusca } from '../commands/request-find.js';
import { redigirRat } from '../commands/request-rat.js';
import { diagnosticar, formatarDiagnostico, limparMensagem, type Diagnostico } from '../commands/request-diagnose.js';
import { lerSolicitacao, type Solicitacao } from '../commands/request.js';
import { compararLados, codigoDoProcesso, trechosDeDiferenca, type Lado } from '../compare/compare.js';
import { ErroFluigctl } from '../errors.js';
import { lerArtefatos, TIPOS, type Lido, type Tipo } from '../fluig/leitura.js';
import { abrirLeitorDeLog, ErroLogFluig, NIVEIS_DE_LOG, type ParametrosDeLog, type ResultadoLog } from '../fluig/logs.js';
import { REGRAS } from '../lint/lint.js';
import { IndiceDoProjeto, usosEmArvore } from '../usages/usos.js';
import { lineDiff } from './diff.js';
import { ProjectError, type openProject } from './project.js';
import type { serverSettings } from './servers.js';

type Project = ReturnType<typeof openProject>;

/**
 * A aba Diagnóstico: o `lint`, o `usages`, o `compare` e o `logs` na tela. Lint e usages leem o projeto aberto; compare e logs
 * leem servidores cadastrados. Tudo só lê. Servidor de produção fica de fora (como na Consulta SQL: lá é pelo terminal), e a
 * tela não instala o dataset de log: se faltar, mostra o comando.
 */
export interface DiagnosticoOptions {
  /** Só para testes: o relógio da liberação de produção. */
  agora?: () => number;
  /** O prazos.json; o padrão é o que fica ao lado do servers.json. */
  prazosFile?: string;
  /** Só para testes: troca a leitura do servidor (o navegador nunca fornece). */
  ler?: (server: Server, senha: string, tipos: readonly Tipo[]) => Promise<Lido>;
  logs?: (o: { server: Server; nome: string; senha: string; parametros: ParametrosDeLog }) => Promise<ResultadoLog>;
  /** Só para testes: os dados em lote da fila do suporte. */
  fila?: (server: Server, senha: string, processId?: string) => Promise<DadosDaFila>;
  busca?: (server: Server, senha: string, filtros: FiltrosDaBusca) => Promise<Array<Record<string, unknown>>>;
  /** Só para testes: a solicitação e a versão que roda do processo dela. */
  solicitacao?: (server: Server, senha: string, id: number) => Promise<{ solicitacao: Solicitacao; versaoEmUso?: number }>;
}

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const so = (body: unknown, permitidas: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  if (Object.keys(body).some((k) => !permitidas.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
};
/** A tela agrupa, ordena e filtra no navegador, então recebe mais do que mostra de uma vez. */
const MAX_FILA = 1000;
const MAX_BUSCA = 500;
const CAMPO_SECRETO = /senha|password|passwd|token|secret|apikey/i;
const MAX_CAMPOS = 200, MAX_VALOR = 500, MAX_MOVIMENTOS = 200;
/**
 * O que a tela mostra além do texto: os campos do formulário (valores de campo com cara de credencial não saem), a linha do tempo e,
 * para cada service task que falhou, o script dela no projeto, os datasets que ele chama e a linha provável do erro. Só lê.
 */
function detalhesDaSolicitacao(project: Project, s: Solicitacao, d: Diagnostico) {
  const campos = Object.entries(s.campos).sort(([a], [b]) => a.localeCompare(b)).slice(0, MAX_CAMPOS)
    .map(([nome, valor]) => ({ nome, valor: CAMPO_SECRETO.test(nome) ? '(oculto)' : valor.length > MAX_VALOR ? `${valor.slice(0, MAX_VALOR)}…` : valor }));
  const linhaDoTempo = [...s.movimentos].sort((a, b) => a.sequencia - b.sequencia).slice(0, MAX_MOVIMENTOS)
    .map((m) => ({ sequencia: m.sequencia, estado: m.nomeEstado || `estado ${m.estado}`, ativo: m.ativo, ...(m.quandoMs === undefined ? {} : { quandoMs: m.quandoMs }), tarefas: m.tarefas.map((t) => { const o = limparMensagem(t.observacao).slice(0, 300); return { responsavel: t.responsavel, status: t.status, ...(o ? { observacao: o } : {}) }; }) }));
  const codigo: Array<{ estado: string; arquivo?: string; datasets: Array<{ nome: string; arquivo?: string }>; linha?: number; trecho?: string }> = [];
  if (d.falhas.length) {
    let arquivos: ReadonlyArray<{ caminho: string; texto: string }> = [];
    try { arquivos = lerProjeto(project.root).arquivos; } catch { /* sem projeto legível: só a lista sem o código */ }
    const base = (c: string) => (c.split('/').pop() ?? '').replace(/\.[^.]*$/, '');
    for (const f of d.falhas.filter((x, i, todas) => todas.findIndex((y) => y.estado === x.estado) === i)) {
      const script = arquivos.find((a) => /(^|\/)workflow\/scripts\//.test(a.caminho) && base(a.caminho) === `${s.processId}.servicetask${f.estado}`);
      if (!script) { codigo.push({ estado: f.nomeEstado, datasets: [] }); continue; }
      const nomes = [...new Set([...script.texto.matchAll(/getDataset\(\s*["']([^"']+)["']/g)].map((m) => m[1]!))].slice(0, 20);
      const datasets = nomes.map((nome) => { const a = arquivos.find((x) => /(^|\/)datasets\//.test(x.caminho) && base(x.caminho) === nome); return { nome, ...(a ? { arquivo: a.caminho } : {}) }; });
      const msg = f.mensagem.toLowerCase();
      let achado: { linha: number; trecho: string } | undefined;
      script.texto.split(/\r\n|\r|\n/).some((l, i) => {
        const achou = [...l.matchAll(/["']([^"']{12,})["']/g)].some((m) => msg.includes(m[1]!.toLowerCase()));
        if (achou) achado = { linha: i + 1, trecho: l.trim().slice(0, 200) };
        return achou;
      });
      codigo.push({ estado: f.nomeEstado, arquivo: script.caminho, datasets, ...(achado ?? {}) });
    }
  }
  return { campos, linhaDoTempo, codigo };
}

const bloqueado = (nome: string, comando: string, liberavel = false) => ({ blocked: true as const, message: liberavel ? 'Servidor de produção: digite a senha para liberar a leitura desta ferramenta por 15 minutos (ou use o terminal: ' + comando + ').' : `Servidor de produção: a tela não lê neste destino. Use o terminal: ${comando}`, command: comando, server: nome, ...(liberavel ? { precisaLiberar: true as const } : {}) });

const lado = (lido: Lido, tipo: Tipo): Lado | undefined => {
  if (tipo === 'datasets') return lido.datasets;
  if (tipo === 'eventos') return lido.eventos && new Map([...lido.eventos].map(([id, codigo]) => [id, { codigo }]));
  if (tipo === 'mecanismos') return lido.mecanismos && new Map([...lido.mecanismos].map(([id, m]) => [id, { codigo: m.codigo, descricao: m.descricao }]));
  return lido.processos && new Map([...lido.processos].map(([id, eventos]) => [id, { codigo: eventos === undefined ? undefined : codigoDoProcesso(eventos) }]));
};

export function diagnostico(settings: ReturnType<typeof serverSettings>, options: DiagnosticoOptions = {}) {
  const ler = options.ler ?? ((server, senha, tipos) => lerArtefatos(server, senha, tipos, () => {}));
  let busy = false;
  const agora = options.agora ?? Date.now;
  // Leitura de produção: a pessoa digita a senha (o porteiro da produção, como no terminal) e a leitura de solicitações fica liberada
  // por 15 minutos para aquele servidor. A senha digitada só autoriza: quem vai ao servidor é a do ambiente. Fica só na memória.
  const LIBERACAO_MS = 15 * 60_000, MAX_ERROS = 5, TRAVA_MS = 60_000;
  const liberacoes = new Map<string, number>();
  const erros = { n: 0, ate: 0 };
  const liberada = (nome: string): boolean => (liberacoes.get(nome) ?? 0) > agora();
  const iguais = (a: string, b: string): boolean => { const x = Buffer.from(a, 'utf8'), y = Buffer.from(b, 'utf8'); return x.length === y.length && timingSafeEqual(x, y); };
  // A última comparação fica na memória (para mostrar a diferença de um item sem ler tudo de novo) e vale por 10 minutos.
  let ultima: { id: string; ate: number; origem: Record<string, Lado | undefined>; destino: Record<string, Lado | undefined>; de: string; para: string } | undefined;
  async function guarded<T>(work: () => Promise<T>): Promise<T> {
    if (busy) return fail(409, 'Há uma leitura de servidor em andamento. Aguarde.');
    busy = true;
    try { return await work(); } finally { busy = false; }
  }
  const falha = (erro: unknown): never => {
    if (erro instanceof ProjectError) throw erro;
    if (erro instanceof ErroLogFluig && (erro.codigo === 3 || erro.codigo === 7)) return fail(422, erro.message);
    if (erro instanceof ErroFluigctl && erro.codigo === 2) return fail(400, erro.message);
    if (erro instanceof ErroFluigctl && erro.codigo === 3) return fail(404, erro.message);
    return fail(502, 'Não foi possível concluir a leitura do servidor. Confira a URL, a rede, as credenciais e o acesso.');
  };

  return {
    regras: () => ({ regras: REGRAS }),

    /** O lint do projeto aberto (tudo, ou só o que o git alterou). */
    lint(project: Project, body: unknown) {
      const b = so(body, ['escopo']);
      if (b['escopo'] !== 'todos' && b['escopo'] !== 'alterados') return fail(400, 'Escopo inválido.');
      try {
        const r = lintarPasta({ base: project.root, changed: b['escopo'] === 'alterados' });
        const erros = r.achados.filter((a) => a.severidade === 'erro').length;
        return { conferidos: r.conferidos, erros, avisos: r.achados.length - erros, achados: r.achados.slice(0, 2000), truncado: r.achados.length > 2000 };
      } catch (erro) { return falha(erro instanceof ErroFluigctl && erro.codigo === 3 ? new ProjectError(409, erro.message) : erro); }
    },

    /** Onde um dataset, sentença, mecanismo ou processo é usado, no projeto aberto. */
    usos(project: Project, body: unknown) {
      const b = so(body, ['nome', 'indireto']);
      if (typeof b['nome'] !== 'string' || !/^[^\s]{1,200}$/.test(b['nome'])) return fail(400, 'Informe o nome, sem espaços (até 200 caracteres).');
      const { arquivos } = lerProjeto(project.root);
      const indice = new IndiceDoProjeto(arquivos);
      return { arvore: usosEmArvore(indice, b['nome'], b['indireto'] === true ? 4 : 1), arquivosLidos: arquivos.length, chamadasDinamicas: indice.dinamicas().slice(0, 20), totalDinamicas: indice.dinamicas().length };
    },

    /** O que difere entre dois servidores cadastrados, e a diferença de cada item sob demanda. */
    comparar(body: unknown) {
      const b = so(body, ['from', 'to', 'revision', 'tipos']);
      if (typeof b['from'] !== 'string' || typeof b['to'] !== 'string' || b['from'] === b['to']) return fail(400, 'Escolha dois servidores diferentes.');
      const tipos = Array.isArray(b['tipos']) && b['tipos'].length ? b['tipos'] : ['datasets', 'eventos', 'mecanismos'];
      if (tipos.some((t) => typeof t !== 'string' || !(TIPOS as readonly string[]).includes(t))) return fail(400, 'Tipo inválido.');
      return guarded(async () => {
        const origem = settings.access(b['from'], b['revision']), destino = settings.access(b['to'], b['revision']);
        for (const [a, nome] of [[origem, b['from']], [destino, b['to']]] as const) if (a.server.prod) return bloqueado(String(nome), `fluigctl compare --from ${String(b['from'])} --to ${String(b['to'])}`);
        try {
          const lidoO = await ler(origem.server, origem.password, tipos as Tipo[]);
          const lidoD = await ler(destino.server, destino.password, tipos as Tipo[]);
          origem.validate(); destino.validate();
          const grupos: Record<string, ReturnType<typeof compararLados>> = {};
          const lo: Record<string, Lado | undefined> = {}, ld: Record<string, Lado | undefined> = {};
          for (const t of tipos as Tipo[]) { lo[t] = lado(lidoO, t); ld[t] = lado(lidoD, t); grupos[t] = compararLados(lo[t] ?? new Map(), ld[t] ?? new Map()); }
          ultima = { id: randomBytes(12).toString('hex'), ate: Date.now() + 10 * 60_000, origem: lo, destino: ld, de: String(b['from']), para: String(b['to']) };
          return { blocked: false as const, id: ultima.id, de: ultima.de, para: ultima.para, urlOrigem: serverUrl(origem.server), urlDestino: serverUrl(destino.server), grupos };
        } catch (erro) { return falha(erro); }
      });
    },
    diferenca(body: unknown) {
      const b = so(body, ['id', 'tipo', 'nome']);
      if (!ultima || ultima.ate < Date.now() || b['id'] !== ultima.id) return fail(409, 'A comparação expirou. Compare de novo.');
      if (typeof b['tipo'] !== 'string' || typeof b['nome'] !== 'string') return fail(400, 'Campos inválidos.');
      const o = ultima.origem[b['tipo']]?.get(b['nome']), d = ultima.destino[b['tipo']]?.get(b['nome']);
      if (!o || !d) return fail(404, 'Esse item não existe nos dois servidores.');
      if (o.codigo === undefined || d.codigo === undefined) return fail(409, 'Um dos lados não pôde ser lido.');
      const diff = lineDiff(o.codigo.replace(/\r\n?/g, '\n'), d.codigo.replace(/\r\n?/g, '\n'));
      if (diff.limited) return fail(413, 'Grande demais para mostrar a diferença aqui. Use pull nos dois servidores e compare os arquivos.');
      const trechos = trechosDeDiferenca(diff.rows).slice(0, 200);
      return { de: ultima.de, para: ultima.para, trechos, igual: trechos.length === 0 };
    },

    /** A fila do suporte: as solicitações abertas com problema, em consultas em lote. */
    fila(body: unknown) {
      const b = so(body, ['server', 'revision', 'processo', 'paradaHa', 'todas']);
      if (b['processo'] !== undefined && (typeof b['processo'] !== 'string' || !/^[\w.-]{1,100}$/.test(b['processo']))) return fail(400, 'Processo inválido.');
      let paradaHumanaMs: number | undefined;
      try { paradaHumanaMs = typeof b['paradaHa'] === 'string' && b['paradaHa'] ? paraMs(b['paradaHa']) : undefined; } catch { return fail(400, 'Prazo inválido: use 12h, 3d, 7d.'); }
      let prazosDoArquivo: ReturnType<typeof lerArquivoDePrazos>;
      try { prazosDoArquivo = lerArquivoDePrazos(options.prazosFile ?? arquivoDePrazos()); } catch (erro) { return fail(400, erro instanceof ErroFluigctl ? erro.message : 'prazos.json inválido.'); }
      return guarded(async () => {
        const acesso = settings.access(b['server'], b['revision']);
        const nome = String(b['server']);
        if (acesso.server.prod && !liberada(nome)) return bloqueado(nome, `fluigctl request stuck --server ${nome}`, true);
        try {
          const dados = await (options.fila ?? carregarDados)(acesso.server, acesso.password, typeof b['processo'] === 'string' ? b['processo'] : undefined);
          const fila = await montarFila(dados, Date.now(), { ...(paradaHumanaMs === undefined ? {} : { paradaHumanaMs }), prazos: (p: string) => prazosDe(prazosDoArquivo, nome, p), todas: b['todas'] === true, nomesAte: 100, ...(typeof b['processo'] === 'string' ? { processId: b['processo'] } : {}) });
          acesso.validate();
          return { blocked: false as const, ...fila, itens: fila.itens.slice(0, MAX_FILA), truncado: fila.itens.length > MAX_FILA, totalItens: fila.itens.length };
        } catch (erro) { return falha(erro); }
      });
    },

    /** `request health`: o painel por processo. Produção é bloqueada. */
    saude(body: unknown) {
      const b = so(body, ['server', 'revision', 'paradaHa']);
      let paradaHumanaMs: number | undefined;
      try { paradaHumanaMs = typeof b['paradaHa'] === 'string' && b['paradaHa'] ? paraMs(b['paradaHa']) : undefined; } catch { return fail(400, 'Prazo inválido: use 12h, 3d, 7d.'); }
      return guarded(async () => {
        const acesso = settings.access(b['server'], b['revision']);
        const nome = String(b['server']);
        if (acesso.server.prod && !liberada(nome)) return bloqueado(nome, `fluigctl request health --server ${nome}`, true);
        try {
          const dados = await (options.fila ?? carregarDados)(acesso.server, acesso.password);
          const saude = await carregarSaude(dados, Date.now(), { servidor: nome, ...(paradaHumanaMs === undefined ? {} : { paradaHumanaMs }), ...(options.prazosFile ? { arquivoDePrazos: options.prazosFile } : {}) });
          acesso.validate();
          return { blocked: false as const, ...saude };
        } catch (erro) { return falha(erro); }
      });
    },

    /** `logs summary`: as chamadas lentas e os erros de dataset do server.log. Precisa do dataset de log; produção é bloqueada. */
    resumoDoLog(body: unknown) {
      const b = so(body, ['server', 'revision', 'desdeMin']);
      if (b['desdeMin'] !== undefined && (typeof b['desdeMin'] !== 'number' || !Number.isInteger(b['desdeMin']) || b['desdeMin'] < 1 || b['desdeMin'] > 10_080)) return fail(400, 'Período inválido.');
      return guarded(async () => {
        const acesso = settings.access(b['server'], b['revision']);
        const nome = String(b['server']);
        if (acesso.server.prod) return bloqueado(nome, `fluigctl logs summary --server ${nome}`);
        try {
          const ler = (parametros: ParametrosDeLog) => (options.logs ?? (async (o) => abrirLeitorDeLog({ server: o.server, nome: o.nome, senha: o.senha }).ler(o.parametros)))({ server: acesso.server, nome, senha: acesso.password, parametros });
          const resumo = await lerEResumir(ler, { ...(typeof b['desdeMin'] === 'number' ? { desdeMin: b['desdeMin'] } : {}), top: 30 });
          acesso.validate();
          return { blocked: false as const, naoInstalado: false as const, ...resumo };
        } catch (erro) {
          if (erro instanceof ErroLogFluig && erro.codigo === 3) return { blocked: false as const, naoInstalado: true as const, message: erro.message, command: `fluigctl logs install --server ${nome}` };
          return falha(erro);
        }
      });
    },

    /**
     * Libera por 15 minutos a leitura de solicitações (fila, saúde, busca e diagnóstico) de um servidor de produção. Exige a senha digitada,
     * que confere com a do ambiente; erra 5 vezes e trava por 1 minuto. Não libera log, comparação nem SQL.
     */
    liberarProducao(body: unknown) {
      const b = so(body, ['server', 'revision', 'senha']);
      if (typeof b['senha'] !== 'string' || !b['senha'] || b['senha'].length > 4096) return fail(400, 'Digite a senha.');
      const digitada = b['senha'];
      if (agora() < erros.ate) return fail(429, 'Muitas tentativas erradas. Aguarde um minuto.');
      const acesso = settings.access(b['server'], b['revision']);
      if (!acesso.server.prod) return fail(400, 'Este servidor não é de produção: não precisa de liberação.');
      if (!iguais(digitada, acesso.password)) {
        erros.n++;
        if (erros.n >= MAX_ERROS) { erros.n = 0; erros.ate = agora() + TRAVA_MS; }
        return fail(403, 'A senha digitada não confere.');
      }
      erros.n = 0;
      const ate = agora() + LIBERACAO_MS;
      liberacoes.set(String(b['server']), ate);
      return { liberado: true as const, ate };
    },

    revogarProducao(body: unknown) {
      const b = so(body, ['server', 'revision']);
      liberacoes.delete(String(b['server']));
      return { liberado: false as const };
    },

    /** `request find`: as solicitações por processo, situação, solicitante, versão e período. Produção é bloqueada. */
    busca(body: unknown) {
      const b = so(body, ['server', 'revision', 'processo', 'status', 'solicitante', 'versao', 'desde', 'ate']);
      const texto = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
      const processo = texto(b['processo']), solicitante = texto(b['solicitante']);
      if (b['processo'] !== undefined && processo !== undefined && !/^[\w.-]{1,100}$/.test(processo)) return fail(400, 'Processo inválido.');
      if (solicitante !== undefined && !/^[\w.@-]{1,100}$/.test(solicitante)) return fail(400, 'Solicitante inválido.');
      let filtros: FiltrosDaBusca;
      try {
        filtros = lerFiltros({ status: texto(b['status']), process: processo, solicitante, versao: b['versao'] === undefined || b['versao'] === '' ? undefined : String(b['versao']), desde: texto(b['desde']), ate: texto(b['ate']) }, Date.now());
      } catch (erro) { return fail(400, erro instanceof ErroFluigctl ? erro.message : 'Filtro inválido.'); }
      return guarded(async () => {
        const acesso = settings.access(b['server'], b['revision']);
        const nome = String(b['server']);
        if (acesso.server.prod && !liberada(nome)) return bloqueado(nome, `fluigctl request find --server ${nome}${processo ? ` --process ${processo}` : ''}`, true);
        try {
          const linhas = await (options.busca ?? carregarBusca)(acesso.server, acesso.password, filtros);
          const r = montarBusca(linhas, MAX_BUSCA, filtros);
          acesso.validate();
          return { blocked: false as const, achadas: r.achadas, total: r.total, truncado: r.total > r.achadas.length };
        } catch (erro) { return falha(erro); }
      });
    },

    /** O diagnóstico de uma solicitação, já escrito como no terminal, com a seção de log se pedida. */
    solicitacao(project: Project, body: unknown) {
      const b = so(body, ['server', 'revision', 'numero', 'log', 'feito']);
      const feito = b['feito'];
      if (feito !== undefined && (!Array.isArray(feito) || feito.length > 20 || feito.some((f) => typeof f !== 'string' || f.length > 500))) return fail(400, 'O que foi feito: até 20 itens de até 500 caracteres.');
      if (typeof b['numero'] !== 'number' || !Number.isInteger(b['numero']) || b['numero'] < 1 || b['numero'] > 2_147_483_647) return fail(400, 'Informe o número da solicitação.');
      const numero = b['numero'];
      return guarded(async () => {
        const acesso = settings.access(b['server'], b['revision']);
        const nome = String(b['server']);
        if (acesso.server.prod && !liberada(nome)) return bloqueado(nome, `fluigctl request diagnose ${numero} --server ${nome}`, true);
        try {
          const lido = await (options.solicitacao ?? (async (server, senha, id) => {
            const opcoes = { server, senha, prompt: async () => '' };
            const solicitacao = await lerSolicitacao(opcoes, id);
            let versaoEmUso: number | undefined;
            try { versaoEmUso = (await versoesDoProcesso({ ...opcoes, linhas: await carregarTodasAsVersoes(server, senha) }, solicitacao.processId)).find((v) => v.emUso)?.versao; } catch { versaoEmUso = undefined; }
            return { solicitacao, ...(versaoEmUso === undefined ? {} : { versaoEmUso }) };
          }))(acesso.server, acesso.password, numero);
          const agora = Date.now();
          const d = diagnosticar(lido.solicitacao, agora, { prazos: prazosDe(lerArquivoDePrazos(options.prazosFile ?? arquivoDePrazos()), nome, lido.solicitacao.processId), servidor: nome, ...(lido.versaoEmUso === undefined ? {} : { versaoEmUso: lido.versaoEmUso }) });
          let logs: { entradas: string[] } | { aviso: string } | undefined;
          if (b['log'] === true) {
            const maisAntigo = Math.min(...[...d.posicoes.map((p) => p.desdeMs), ...d.falhas.map((f) => f.quandoMs)].filter((x): x is number => typeof x === 'number'), agora);
            const desdeMin = Math.min(Math.max(Math.ceil((agora - maisAntigo) / 60_000) + 5, 10), 1440);
            try { logs = { entradas: (await (options.logs ?? (async (o) => abrirLeitorDeLog({ server: o.server, nome: o.nome, senha: o.senha }).ler(o.parametros)))({ server: acesso.server, nome, senha: acesso.password, parametros: { grep: String(numero), desdeMin, linhas: 15 } })).entradas }; }
            catch (erro) { if (erro instanceof ErroLogFluig && erro.codigo === 3) logs = { aviso: `o dataset de log não está instalado neste servidor: rode no terminal fluigctl logs install --server ${nome}` }; else throw erro; }
          }
          acesso.validate();
          return { blocked: false as const, diagnostico: d, texto: formatarDiagnostico(d, agora, logs), rat: redigirRat(d, agora, { feito: (feito as string[] | undefined) ?? [], logConsultado: !!logs && 'entradas' in logs }), ...detalhesDaSolicitacao(project, lido.solicitacao, d) };
        } catch (erro) { return falha(erro); }
      });
    },

    /** O fim do server.log pelo dataset auxiliar; se faltar, devolve o comando, não instala. */
    log(body: unknown) {
      const b = so(body, ['server', 'revision', 'linhas', 'grep', 'nivel', 'desdeMin', 'aPartirDe']);
      const parametros: ParametrosDeLog = {
        ...(typeof b['linhas'] === 'number' ? { linhas: b['linhas'] } : {}), ...(typeof b['grep'] === 'string' && b['grep'] ? { grep: b['grep'] } : {}),
        ...(typeof b['nivel'] === 'string' && b['nivel'] ? { nivel: b['nivel'] } : {}), ...(typeof b['desdeMin'] === 'number' ? { desdeMin: b['desdeMin'] } : {}),
        ...(typeof b['aPartirDe'] === 'number' ? { aPartirDe: b['aPartirDe'] } : {}),
      };
      if (parametros.nivel && !(NIVEIS_DE_LOG as readonly string[]).includes(parametros.nivel.toUpperCase())) return fail(400, 'Nível inválido.');
      return guarded(async () => {
        const acesso = settings.access(b['server'], b['revision']);
        const nome = String(b['server']);
        if (acesso.server.prod) return bloqueado(nome, `fluigctl logs --server ${nome}`);
        try {
          const r = await (options.logs ?? (async (o) => abrirLeitorDeLog({ server: o.server, nome: o.nome, senha: o.senha }).ler(o.parametros)))({ server: acesso.server, nome, senha: acesso.password, parametros });
          acesso.validate();
          return { blocked: false as const, naoInstalado: false as const, ...r };
        } catch (erro) {
          if (erro instanceof ErroLogFluig && erro.codigo === 3) return { blocked: false as const, naoInstalado: true as const, message: erro.message, command: `fluigctl logs install --server ${nome}` };
          return falha(erro);
        }
      });
    },
  };
}
