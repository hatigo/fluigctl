import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';

import { changedArtifacts, classificar, comandoSugerido, type Artefato } from '../commands/changed.js';
import { pushDataset, type ResultadoPushDataset } from '../commands/push-dataset.js';
import { pushDiagram, type ResultadoPushDiagram } from '../commands/push-diagram.js';
import { pushForm, type ResultadoPushForm } from '../commands/push-form.js';
import { pushEvent, type ResultadoPushEvento } from '../commands/push-event.js';
import { pushMechanism, type ResultadoPushMecanismo } from '../commands/push-mechanism.js';
import { pushWcm, type ResultadoPushWcm } from '../commands/push-wcm.js';
import { pushProcess, type ResultadoPushProcess } from '../commands/push-process.js';
import type { Server } from '../config.js';
import { ErroFluigctl } from '../errors.js';
import type { PromptSenha } from '../guard.js';
import type { OperationHistoryEntry } from './operation-history.js';
import { ProjectError, type openProject } from './project.js';
import { lerPastaFluig, listarPastasFluig, type PastaFluig } from './pastas-fluig.js';
import { validarOpcoesDePublicacao, type OpcoesDePublicacao } from '../propostas.js';
import type { serverSettings } from './servers.js';

/**
 * Mudanças do projeto na tela: lista o que o git diz que mudou (um artefato do Fluig por linha), simula o envio e publica, na ordem
 * certa (dataset antes do processo e do diagrama). Simular nunca escreve. Em produção, publicar pede a senha digitada, conferida com a
 * do ambiente. Formulário atualiza o que já existe (a versão vem da comparação de campos) ou cria um novo: aí a pessoa escolhe a pasta de
 * destino navegando nas pastas do servidor. Widget e layout sobem como .war. O que a simulação não resolve segue pelo terminal.
 */
type Projeto = ReturnType<typeof openProject>;
export interface PushDeps {
  dataset?: typeof pushDataset;
  diagram?: typeof pushDiagram;
  process?: typeof pushProcess;
  event?: typeof pushEvent;
  mechanism?: typeof pushMechanism;
  form?: typeof pushForm;
  wcm?: typeof pushWcm;
}
export interface PastasDeps { listar?: typeof listarPastasFluig; ler?: typeof lerPastaFluig }
export interface MudancasOptions {
  push?: PushDeps;
  pastas?: PastasDeps;
  agora?: () => number;
  /** Uma linha no histórico durável de operações (Operações → Carregar histórico local). */
  registrar?: (entrada: Partial<OperationHistoryEntry>) => void;
}

export interface ItemDeMudanca { id: string; tipo: string; rotulo: string; detalhe: string; suportado: boolean; comando: string; ordem: number }
/** `pasta`: formulário novo, falta escolher a pasta de destino no servidor. */
export interface ResultadoDoItem { id: string; rotulo: string; estado: 'ok' | 'erro' | 'nao-executado' | 'pasta'; resumo: string }

/** O que se escolhe ao criar um formulário novo na tela, além da pasta. */
interface OpcoesDoNovo { dataset?: string; persistencia?: 'form' | 'list' }

/** Formulário novo: a pasta de destino nunca é adivinhada, a pessoa escolhe. */
class PedePasta extends Error {}

const fail = (status: number, message: string): never => { throw new ProjectError(status, message); };
const so = (body: unknown, permitidas: string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Campos inválidos.');
  if (Object.keys(body).some((k) => !permitidas.includes(k))) return fail(400, 'Campos inválidos.');
  return body as Record<string, unknown>;
};
const iguais = (a: string, b: string): boolean => { const x = Buffer.from(a, 'utf8'), y = Buffer.from(b, 'utf8'); return x.length === y.length && timingSafeEqual(x, y); };
const REF = /^[\w./~^@-]{1,100}$/;
const MAX_ERROS = 5, TRAVA_MS = 60_000;

/** A ordem de publicação: o que os outros usam vem antes (dataset antes do processo e do diagrama que o chamam). */
const ORDEM: Record<string, number> = { dataset: 1, form: 2, mechanism: 3, event: 4, process: 5, diagram: 6, widget: 7, layout: 8 };

export function itemDe(a: Artefato, servidor: string): ItemDeMudanca | undefined {
  const comando = comandoSugerido(a, servidor);
  const base = { comando, suportado: true, ordem: 99 };
  switch (a.tipo) {
    case 'dataset': return { id: `dataset:${a.arquivo}`, tipo: 'Dataset', rotulo: a.nome, detalhe: a.arquivo, ...base, ordem: ORDEM['dataset']! };
    case 'mechanism': return { id: `mechanism:${a.arquivo}`, tipo: 'Mecanismo', rotulo: a.mecanismoId, detalhe: a.arquivo, ...base, ordem: ORDEM['mechanism']! };
    case 'event': return { id: `event:${a.arquivo}`, tipo: 'Evento global', rotulo: a.eventId, detalhe: a.arquivo, ...base, ordem: ORDEM['event']! };
    case 'process': return { id: `process:${a.processId}`, tipo: 'Scripts do processo', rotulo: a.processId, detalhe: a.eventos.join(', '), ...base, ordem: ORDEM['process']! };
    case 'diagram': return { id: `diagram:${a.arquivo}`, tipo: 'Diagrama', rotulo: a.arquivo.replace(/^.*\//, '').replace(/\.process$/, ''), detalhe: [a.arquivo, a.eventos.length ? `scripts: ${a.eventos.join(', ')}` : ''].filter(Boolean).join(' · '), ...base, ordem: ORDEM['diagram']! };
    case 'form': return { id: `form:${a.pasta}`, tipo: 'Formulário', rotulo: a.pasta, detalhe: a.camposNovos.length ? `campos novos: ${a.camposNovos.join(', ')}` : 'sem campo novo', ...base, ordem: ORDEM['form']! };
    case 'widget': return { id: `widget:${a.pasta}`, tipo: 'Widget', rotulo: a.pasta, detalhe: '', ...base, ordem: ORDEM['widget']! };
    case 'layout': return { id: `layout:${a.pasta}`, tipo: 'Layout', rotulo: a.pasta, detalhe: '', ...base, ordem: ORDEM['layout']! };
    case 'nao-suportado': return { id: `nao:${a.arquivo}`, tipo: 'Sem publicação', rotulo: a.arquivo, detalhe: a.motivo, comando: '', suportado: false, ordem: 99 };
    default: return undefined; // `gerado`: do Studio, não é fonte de publicação
  }
}

export function mudancasDoProjeto(settings: ReturnType<typeof serverSettings>, options: MudancasOptions = {}) {
  const agora = options.agora ?? Date.now;
  const erros = { n: 0, ate: 0 };
  let ocupada = false;
  const lista = (project: Projeto, desde: string | undefined, servidor: string) => {
    try {
      const { raiz, artefatos } = changedArtifacts(project.root, desde);
      const itens = artefatos.map((a) => ({ a, item: itemDe(a, servidor) })).filter((x): x is { a: Artefato; item: ItemDeMudanca } => !!x.item);
      itens.sort((x, y) => x.item.ordem - y.item.ordem || x.item.rotulo.localeCompare(y.item.rotulo));
      return { raiz, itens };
    } catch (erro) {
      if (erro instanceof ErroFluigctl) return fail(erro.codigo === 3 ? 422 : 400, erro.message);
      return fail(502, 'Não foi possível ler as mudanças do git.');
    }
  };
  const desdeDe = (v: unknown): string | undefined => {
    if (v === undefined || v === '') return undefined;
    if (typeof v !== 'string' || !REF.test(v) || v.startsWith('-')) return fail(400, 'Referência do git inválida.');
    return v;
  };

  return {
    /** As subpastas de uma pasta do servidor (para escolher onde criar um formulário novo). Só lê, então vale em produção sem senha. */
    async pastas(body: unknown) {
      const b = so(body, ['server', 'revision', 'pai']);
      const pai = b['pai'] === undefined ? 0 : b['pai'];
      if (typeof pai !== 'number' || !Number.isInteger(pai) || pai < 0 || pai > 2_147_483_647) return fail(400, 'Pasta inválida.');
      const acesso = settings.access(b['server'], b['revision']);
      try {
        const r = await navegarPastas(acesso.server, acesso.password, pai, options.pastas);
        acesso.validate();
        return r;
      } catch (erro) {
        if (erro instanceof ProjectError) throw erro;
        if (erro instanceof ErroFluigctl && erro.codigo === 3) return fail(404, erro.message);
        return fail(502, 'Não foi possível ler as pastas do servidor. Confira a URL, a rede e as credenciais.');
      }
    },

    /** O que mudou no git, um artefato por linha. Só lê. */
    listar(project: Projeto, body: unknown) {
      const b = so(body, ['desde', 'server']);
      const desde = desdeDe(b['desde']);
      const { itens } = lista(project, desde, typeof b['server'] === 'string' ? b['server'] : '<servidor>');
      return { desde: desde ?? null, itens: itens.map((x) => x.item) };
    },

    /** Simula (não escreve) ou publica os itens escolhidos, na ordem. A publicação em produção exige a senha digitada. */
    async executar(project: Projeto, body: unknown, opcoes: { permitirCommitados?: boolean } = {}) {
      const b = so(body, ['server', 'revision', 'desde', 'itens', 'simular', 'senha', 'pastas', 'novos', 'opcoes']);
      if (typeof b['simular'] !== 'boolean') return fail(400, 'Diga se é só simulação.');
      const simular = b['simular'];
      const permitirCommitados = opcoes.permitirCommitados === true;
      if (!Array.isArray(b['itens']) || b['itens'].length < 1 || b['itens'].length > 100 || b['itens'].some((i) => typeof i !== 'string' || i.length > 500)) return fail(400, 'Escolha de 1 a 100 itens.');
      const escolhidos = new Set(b['itens'] as string[]);
      // Pasta de destino de cada formulário novo: id do item -> documentId da pasta no servidor.
      const pastasEscolhidas = new Map<string, number>();
      // Opções do formulário novo (nome do dataset e tipo); sem elas valem o padrão do `push form` (ds<nome>, formulário).
      const opcoesDoNovo = new Map<string, OpcoesDoNovo>();
      if (b['pastas'] !== undefined) {
        const p = b['pastas'];
        if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).length > 100) return fail(400, 'Pastas inválidas.');
        for (const [item, id] of Object.entries(p)) {
          if (item.length > 500 || typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > 2_147_483_647) return fail(400, 'Pastas inválidas.');
          pastasEscolhidas.set(item, id);
        }
      }
      if (b['novos'] !== undefined) {
        const n = b['novos'];
        if (!n || typeof n !== 'object' || Array.isArray(n) || Object.keys(n).length > 100) return fail(400, 'Opções do formulário novo inválidas.');
        for (const [item, o] of Object.entries(n)) {
          if (item.length > 500 || !o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).some((k) => !['dataset', 'persistencia'].includes(k))) return fail(400, 'Opções do formulário novo inválidas.');
          const { dataset, persistencia } = o as { dataset?: unknown; persistencia?: unknown };
          if (dataset !== undefined && (typeof dataset !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(dataset))) return fail(400, 'Nome de dataset inválido: use letras, números e _, sem espaço.');
          if (persistencia !== undefined && persistencia !== 'form' && persistencia !== 'list') return fail(400, 'Tipo inválido: formulário ou lista.');
          opcoesDoNovo.set(item, { ...(dataset === undefined ? {} : { dataset }), ...(persistencia === undefined ? {} : { persistencia }) });
        }
      }
      // Opções de uma proposta (as flags do push direto: criar, pasta, versão...), item -> opções, conferidas com as mesmas regras.
      const opcoesDosItens = new Map<string, OpcoesDePublicacao>();
      if (b['opcoes'] !== undefined) {
        const o = b['opcoes'];
        if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).length > 100) return fail(400, 'Opções dos itens inválidas.');
        for (const [item, v] of Object.entries(o)) {
          if (item.length > 500 || !escolhidos.has(item)) return fail(400, 'Opções dos itens inválidas.');
          try { opcoesDosItens.set(item, validarOpcoesDePublicacao(item, v)); }
          catch (erro) { return fail(400, erro instanceof ErroFluigctl ? erro.message : 'Opções dos itens inválidas.'); }
        }
      }
      if (b['senha'] !== undefined && (typeof b['senha'] !== 'string' || b['senha'].length > 4096)) return fail(400, 'Senha inválida.');
      const senha = typeof b['senha'] === 'string' ? b['senha'] : '';
      const acesso = settings.access(b['server'], b['revision']);
      const servidor = acesso.server;
      if (!simular && servidor.prod) {
        if (!senha) return fail(400, 'Publicar em produção pede a senha digitada, para confirmar.');
        if (agora() < erros.ate) return fail(429, 'Muitas tentativas erradas. Aguarde um minuto.');
        if (!iguais(senha, acesso.password)) {
          erros.n++;
          if (erros.n >= MAX_ERROS) { erros.n = 0; erros.ate = agora() + TRAVA_MS; }
          return fail(403, 'A senha digitada não confere. Nada foi publicado.');
        }
        erros.n = 0;
      }
      if (ocupada) return fail(409, 'Há uma publicação em andamento. Aguarde.');
      ocupada = true;
      try {
        const { raiz, itens } = lista(project, desdeDe(b['desde']), String(b['server']));
        if (permitirCommitados) {
          const baseRef = desdeDe(b['desde']) ?? 'HEAD';
          for (const id of escolhidos) {
            if (itens.some((x) => x.item.id === id)) continue;
            const a = artefatoDoDiscoPorId(raiz, id, baseRef);
            const item = a ? itemDe(a, String(b['server'])) : undefined;
            if (a && item) itens.push({ a, item });
          }
          itens.sort((x, y) => x.item.ordem - y.item.ordem || x.item.rotulo.localeCompare(y.item.rotulo));
        }
        const faltando = [...escolhidos].filter((id) => !itens.some((x) => x.item.id === id));
        if (faltando.length) return fail(409, 'Algum item escolhido não está mais entre as mudanças. Atualize a lista.');
        const naoSuportado = itens.filter((x) => escolhidos.has(x.item.id) && !x.item.suportado);
        if (naoSuportado.length) return fail(400, `Estes itens só se publicam pelo terminal: ${naoSuportado.map((x) => x.item.rotulo).join(', ')}.`);
        const prompt: PromptSenha = async () => senha;
        const resultados: ResultadoDoItem[] = [];
        let parou = false;
        const alvoDoHistorico = `${String(b['server'])}${servidor.prod ? ' (produção)' : ''}`;
        for (const { a, item } of itens.filter((x) => escolhidos.has(x.item.id))) {
          const contexto: Contexto = { servidor, nomeServidor: String(b['server']), senha: acesso.password, prompt, simular, raiz, projeto: project.root, pasta: pastasEscolhidas.get(item.id), novo: opcoesDoNovo.get(item.id) ?? {}, opcoes: opcoesDosItens.get(item.id) ?? {}, pastas: options.pastas ?? {}, conferido: false };
          if (parou) { resultados.push({ id: item.id, rotulo: item.rotulo, estado: 'nao-executado', resumo: 'Não executado: um item anterior falhou.' }); continue; }
          try {
            const resumo = await publicarUm(a, contexto, options.push ?? {});
            resultados.push({ id: item.id, rotulo: item.rotulo, estado: 'ok', resumo });
            // O histórico só guarda o que foi enviado de verdade. "Conferido" só quando o próprio push releu o servidor (dataset).
            if (!simular) options.registrar?.({ domain: 'Publicação · mudanças', action: 'publicar', state: contexto.conferido ? 'verified' : 'accepted', id: item.rotulo, path: item.id.replace(/^[a-z]+:/, ''), target: alvoDoHistorico, message: resumo });
          } catch (erro) {
            if (!simular && !(erro instanceof ErroFluigctl && erro.codigo === 5)) {
              const antes = erro instanceof PedePasta || (erro instanceof ErroFluigctl && [2, 3, 6].includes(erro.codigo));
              options.registrar?.({ domain: 'Publicação · mudanças', action: 'publicar', state: antes ? 'failed' : 'uncertain', id: item.rotulo, path: item.id.replace(/^[a-z]+:/, ''), target: alvoDoHistorico, message: antes ? `Não enviado: ${erro instanceof PedePasta ? 'formulário novo sem pasta de destino' : (erro as ErroFluigctl).message}` : `Falha ao publicar: o efeito é incerto, confira o servidor antes de tentar de novo.${erro instanceof ErroFluigctl ? ` ${erro.message}` : ''}` });
            }
            if (erro instanceof PedePasta && simular) { resultados.push({ id: item.id, rotulo: item.rotulo, estado: 'pasta', resumo: 'Formulário novo: escolha a pasta de destino no servidor.' }); continue; }
            if (erro instanceof PedePasta) { resultados.push({ id: item.id, rotulo: item.rotulo, estado: 'erro', resumo: 'Formulário novo sem pasta de destino: simule de novo e escolha a pasta.' }); parou = true; continue; }
            if (erro instanceof ErroFluigctl && erro.codigo === 5) return fail(403, 'A senha digitada não confere. Nada foi publicado.');
            resultados.push({ id: item.id, rotulo: item.rotulo, estado: 'erro', resumo: erro instanceof ErroFluigctl ? erro.message : 'Falha inesperada ao publicar este item; confira o servidor antes de tentar de novo.' });
            if (!simular) parou = true;
          }
        }
        acesso.validate();
        return { simulado: simular, producao: !!servidor.prod, resultados };
      } finally { ocupada = false; }
    },
  };
}

interface Contexto {
  servidor: Server; nomeServidor: string; senha: string; prompt: PromptSenha; simular: boolean; raiz: string; projeto: string;
  /** Formulário novo pela tela: a pasta escolhida e o dataset/persistência. */
  pasta: number | undefined; novo: OpcoesDoNovo;
  /** Opções da proposta para este item (as flags do push direto); vazias = o padrão. */
  opcoes: OpcoesDePublicacao;
  pastas: PastasDeps; conferido: boolean;
}

/** Resolve um item `tipo:caminho` já commitado no disco (usado quando uma proposta inclui artefatos fora do working tree). */
function artefatoDoDiscoPorId(raiz: string, id: string, base: string): Artefato | undefined {
  const i = id.indexOf(':');
  if (i <= 0) return undefined;
  const tipo = id.slice(0, i), alvo = id.slice(i + 1).replace(/\/+$/, '');
  if (!alvo || /\.\./.test(alvo)) return undefined;
  if (tipo === 'process') {
    const pasta = join(raiz, 'workflow', 'scripts');
    if (!existsSync(pasta)) return undefined;
    const scripts = readdirSync(pasta).filter((n) => n.endsWith('.js')).map((n) => `workflow/scripts/${n}`);
    return classificar(raiz, scripts, base).find((a) => a.tipo === 'process' && a.processId === alvo);
  }
  const abs = join(raiz, alvo);
  if (!existsSync(abs)) return undefined;
  const arquivos = statSync(abs).isDirectory()
    ? readdirSync(abs).sort().filter((n) => n !== '.metadata' && n !== 'node_modules' && !n.startsWith('.')).map((n) => `${alvo}/${n}`)
    : [alvo];
  return classificar(raiz, arquivos, base).find((a) => a.tipo === tipo && (a.tipo === 'form' || a.tipo === 'widget' || a.tipo === 'layout' ? a.pasta === alvo : 'arquivo' in a && a.arquivo === alvo));
}

/** Um artefato: chama o mesmo código do `push` do terminal, com `dryRun` na simulação, e resume o que aconteceria (ou aconteceu). */
async function publicarUm(a: Artefato, c: Contexto, deps: PushDeps): Promise<string> {
  const seria = c.simular ? 'seria ' : '';
  const base = { server: c.servidor, senha: c.senha, dryRun: c.simular, prompt: c.prompt };
  const o = c.opcoes;
  if (a.tipo === 'dataset') {
    const r: ResultadoPushDataset = await (deps.dataset ?? pushDataset)({ ...base, arquivo: join(c.raiz, a.arquivo), ...(o.criar ? { create: true } : {}), ...(o.descricao === undefined ? {} : { description: o.descricao }) });
    c.conferido = !!r.conferido && !c.simular;
    return `${seria}${r.acao === 'create' ? 'criado' : 'atualizado'}${r.jaIgual ? ' (já era igual ao do servidor)' : ''} · ${r.bytes} bytes${r.backup ? ` · cópia do anterior: ${r.backup}` : ''}${r.conferido ? ' · conferido no servidor' : ''}`;
  }
  if (a.tipo === 'mechanism') {
    const r: ResultadoPushMecanismo = await (deps.mechanism ?? pushMechanism)({ ...base, arquivo: join(c.raiz, a.arquivo), ...(o.criar ? { criar: true } : {}), ...(o.nome === undefined ? {} : { nome: o.nome }), ...(o.descricao === undefined ? {} : { descricao: o.descricao }) });
    return `${seria}${r.acao === 'create' ? 'criado' : 'atualizado'}${r.jaIgual ? ' (já era igual ao do servidor)' : ''} · ${r.bytes} bytes`;
  }
  if (a.tipo === 'event') {
    const r: ResultadoPushEvento = await (deps.event ?? pushEvent)({ ...base, arquivo: join(c.raiz, a.arquivo) });
    return `${seria}${r.novo ? 'criado' : 'atualizado'}${r.jaIgual ? ' (já era igual ao do servidor)' : ''} · ${r.bytes} bytes`;
  }
  if (a.tipo === 'process') {
    const r: ResultadoPushProcess = await (deps.process ?? pushProcess)({ ...base, processId: a.processId, pastaWorkflow: join(c.projeto, 'workflow'), liberar: true });
    return `${seria}publicado: ${r.alterados.length} script(s) alterado(s)${r.alterados.length ? ` (${r.alterados.join(', ')})` : ''}, ${r.iguais.length} igual(is)${r.semScriptLocal.length ? `, ${r.semScriptLocal.length} sem script local` : ''}`;
  }
  if (a.tipo === 'diagram') {
    const r: ResultadoPushDiagram = await (deps.diagram ?? pushDiagram)({ server: c.servidor, nomeServidor: c.nomeServidor, arquivo: join(c.raiz, a.arquivo), dryRun: c.simular, senha: c.senha, prompt: c.prompt, liberar: true, ...(o.criar ? { criar: true } : {}) });
    if (c.simular && o.criar) return `seria CRIADO como processo novo e liberado (a simulação converte o .process sem abrir sessão: que o processo ainda não existe e o formulário, procurado pelo nome, só se conferem na execução)${r.avisos.length ? ` · aviso: ${r.avisos.join('; ')}` : ''}`;
    return c.simular ? 'seria publicado como nova versão do processo e liberado' : `publicado${r.criado ? ' (processo criado)' : ' como nova versão'}${r.liberado ? ' e liberado' : ''}${r.mensagemLiberacao ? ` · ${String(r.mensagemLiberacao).slice(0, 160)}` : ''}`;
  }
  if (a.tipo === 'form') {
    const pasta = join(c.raiz, a.pasta);
    const push = deps.form ?? pushForm;
    if (o.criar) return criarFormulario(pasta, push, base, c);
    // A versão pedida na proposta (--keep-version/--new-version) vale como está; sem ela, a simulação decide: campo novo (coluna nova)
    // exige versão nova; sem campo novo, mantém a versão ativa.
    const pedida = o.versao === 'nova' ? '2' as const : o.versao === 'manter' ? '0' as const : undefined;
    const doItem = { ...(o.documentId === undefined ? {} : { documentId: o.documentId }), ...(o.descricao === undefined ? {} : { description: o.descricao }) };
    let previa: ResultadoPushForm | undefined;
    try { previa = await push({ ...base, ...doItem, dryRun: true, pasta, ...(pedida ? { versionOption: pedida } : {}) }); }
    catch (erro) {
      // Só "não existe neste servidor" leva à criação; qualquer outra recusa segue como erro.
      if (!(erro instanceof ErroFluigctl && erro.codigo === 6 && /não existe neste servidor/.test(erro.message))) throw erro;
    }
    if (!previa) {
      if (Object.keys(o).length) throw new ErroFluigctl(`o formulário ${a.pasta} não existe neste servidor: para criá-lo, proponha de novo com --create (e --parent-id <pasta> se os formulários do servidor estiverem em mais de uma pasta)`, 6);
      return criarFormulario(pasta, push, base, c);
    }
    if (pedida) {
      const versao = pedida === '2' ? 'versão nova (pedida com --new-version)' : 'mantendo a versão ativa (pedido com --keep-version)';
      const campos = previa.camposNovos?.length ? ` · campo novo: ${previa.camposNovos.join(', ')}` : '';
      if (c.simular) return `seria atualizado, ${versao} · documentId ${previa.documentId}${campos} · ${previa.anexos} anexo(s), ${previa.eventos} evento(s)${previa.avisos.length ? ` · aviso: ${previa.avisos.join('; ')}` : ''}`;
      await push({ ...base, ...doItem, dryRun: false, pasta, versionOption: pedida });
      return `atualizado, ${versao} · documentId ${previa.documentId}`;
    }
    if (previa.camposNovos === undefined) throw new ErroFluigctl('não deu para ler o formulário publicado e saber se há campo novo; escolha a versão com --keep-version ou --new-version (no terminal ou na proposta)', 2);
    const nova = previa.camposNovos.length > 0;
    const versao = nova ? `versão nova (campo novo: ${previa.camposNovos.join(', ')})` : 'mantendo a versão ativa (sem campo novo)';
    if (c.simular) return `seria atualizado, ${versao} · documentId ${previa.documentId} · ${previa.anexos} anexo(s), ${previa.eventos} evento(s)${previa.avisos.length ? ` · aviso: ${previa.avisos.join('; ')}` : ''}`;
    await push({ ...base, ...doItem, dryRun: false, pasta, versionOption: nova ? '2' : '0' });
    return `atualizado, ${versao} · documentId ${previa.documentId}`;
  }
  if (a.tipo === 'widget' || a.tipo === 'layout') {
    const r: ResultadoPushWcm = await (deps.wcm ?? pushWcm)({ ...base, pasta: join(c.raiz, a.pasta), tipo: a.tipo });
    return c.simular
      ? `seria enviado como pacote .war: ${r.codigo} · ${r.entradas} arquivo(s), ${r.bytes} bytes${r.aviso ? ` · aviso: ${r.aviso}` : ''}`
      : `enviado: ${r.codigo} · ${r.bytes} bytes. O Fluig aceitou o pacote; a instalação roda em segundo plano, confira no servidor`;
  }
  throw new ErroFluigctl('este tipo de item só se publica pelo terminal', 2);
}

/**
 * Formulário que ainda não existe no servidor. Criar não se corrige por atualização (pasta e persistência). Pela tela, a pasta de destino
 * é sempre escolhida por quem publica, e escolher "form" é a confirmação de criar sem tabela. Pela proposta, valem as flags guardadas
 * (`--create`, `--parent-id`, `--dataset-name`, `--persistence-type`, `--sem-tabela`, `--description`) com as regras do `push form`:
 * sem `--parent-id`, a pasta é a dos formulários do servidor (se forem todos numa só). A simulação mostra pasta, dataset e persistência.
 */
async function criarFormulario(pasta: string, push: typeof pushForm, base: { server: Server; senha: string; prompt: PromptSenha }, c: Contexto): Promise<string> {
  const daProposta = c.opcoes.criar === true;
  const pai = daProposta ? c.opcoes.pastaPai : c.pasta;
  if (pai === undefined && !daProposta) throw new PedePasta();
  const destino = pai === undefined ? undefined : await (c.pastas.ler ?? lerPastaFluig)(c.servidor, c.senha, pai);
  if (pai !== undefined && !destino) throw new ErroFluigctl(`a pasta ${pai} não existe neste servidor ou não é uma pasta: escolha outra`, 6);
  const dataset = daProposta ? c.opcoes.nomeDataset : c.novo.dataset;
  const persistencia = daProposta ? c.opcoes.persistencia : c.novo.persistencia;
  const semTabela = daProposta ? c.opcoes.semTabela === true : c.novo.persistencia === 'form';
  const opcoes = { ...base, pasta, create: true, ...(destino ? { parentId: destino.id } : {}), ...(dataset ? { datasetName: dataset } : {}), ...(persistencia ? { persistenceType: persistencia } : {}), ...(semTabela ? { semTabela: true } : {}), ...(daProposta && c.opcoes.descricao ? { description: c.opcoes.descricao } : {}) };
  const previa = await push({ ...opcoes, dryRun: true });
  const onde = `${destino ? `pasta "${destino.nome}" (${destino.id})` : `pasta ${previa.criacao?.pasta ?? '?'} (a dos formulários do servidor)`}${previa.criacao ? `, dataset ${previa.criacao.dataset}, persistência ${previa.criacao.persistencia}` : ''}`;
  const aviso = previa.criacao?.persistencia === 'list'
    ? ' · atenção: o tipo lista ainda não foi testado num servidor real; depois de criar, o fluigctl confere que o formulário ficou com tabela e falha se não ficou'
    : previa.criacao?.persistencia === 'form' ? ' · atenção: formulário SEM tabela no banco: consulta por documentid e tablename não funciona e não se corrige depois por atualização' : '';
  if (c.simular) return `seria CRIADO (formulário novo; pasta, dataset e tipo não se corrigem depois por atualização): ${onde} · ${previa.anexos} anexo(s), ${previa.eventos} evento(s)${previa.avisos.length ? ` · ${previa.avisos.join('; ')}` : ''}${aviso}`;
  const r = await push({ ...opcoes, dryRun: false });
  const tabela = r.tabela?.conferido ? ` · conferido no servidor: tem tabela (metaListId ${r.tabela.metaListId})` : r.tabela && r.criacao?.persistencia === 'list' && r.avisos.length ? ` · aviso: ${r.avisos.at(-1)}` : '';
  return `criado${r.documentId === undefined ? '' : ` com documentId ${r.documentId}`}: ${onde}${tabela}`;
}

/** As pastas de documentos do servidor, uma pasta por vez, com o caminho até ela. `pai` ausente = a raiz. */
export async function navegarPastas(servidor: Server, senha: string, pai: number, deps: PastasDeps = {}): Promise<{ atual: PastaFluig | null; caminho: PastaFluig[]; pastas: PastaFluig[] }> {
  const ler = deps.ler ?? lerPastaFluig, listar = deps.listar ?? listarPastasFluig;
  const caminho: PastaFluig[] = [];
  for (let id = pai; id > 0 && caminho.length < 12; ) {
    const p = await ler(servidor, senha, id);
    if (!p) { if (caminho.length === 0) throw new ErroFluigctl(`a pasta ${pai} não existe neste servidor`, 3); break; }
    caminho.unshift(p); id = p.pai;
  }
  return { atual: caminho.at(-1) ?? null, caminho, pastas: await listar(servidor, senha, pai) };
}
