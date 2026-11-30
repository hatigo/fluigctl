import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, watch as fsWatch } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, resolvePassword, resolveServer, serverUrl, type Server } from '../config.js';
import { detectarAtor, registrar } from '../diario.js';
import { ErroFluigctl, type CodigoSaida } from '../errors.js';
import { globalEventClient } from '../fluig/global-event-service.js';
import { mechanismClient } from '../fluig/mechanism-service.js';
import type { PromptSenha } from '../guard.js';
import { alvoDoArquivo, arquivosSob, chaveDoAlvo, PASTAS_DE_CODIGO, type AlvoLocal } from '../push/alvo-local.js';
import { semControle } from '../saida-segura.js';
import { raizDoRepositorio } from './changed.js';
import { lintAntesDoPush } from './lint-antes-do-push.js';
import { pushDataset } from './push-dataset.js';
import { pushEvent } from './push-event.js';
import { pushForm } from './push-form.js';
import { pushMechanism } from './push-mechanism.js';
import { pushProcess } from './push-process.js';

export const USO_WATCH = `  fluigctl watch --server <nome> [pasta...] [--debounce <ms>] [--no-lint] [--json]
      observa datasets/, events/, mechanisms/, forms/ e workflow/scripts/ (ou só as pastas dadas) e publica o
      artefato a cada salvamento, um por vez, com o push de cada tipo e o lint antes. Só ATUALIZA o que já existe
      no servidor (o novo falha com o comando de criação); formulário sempre com a versão mantida (campo novo pede
      push form --new-version); script de processo cria e libera uma versão nova do processo a cada publicação.
      Recusa servidor de produção logo de cara (código 5). Uma linha por publicação (--json: uma linha JSON por
      publicação); a falha de um arquivo não para o resto. Ctrl+C para parar`;

export type StatusPublicacao = 'publicado' | 'igual' | 'falhou';

/** Uma publicação: a linha que o `watch` imprime (e, com `--json`, a linha JSON). */
export interface Publicacao {
  quando: string;
  tipo: AlvoLocal['tipo'];
  nome: string;
  /** Os arquivos salvos que dispararam a publicação, relativos à raiz. */
  arquivos: string[];
  status: StatusPublicacao;
  mensagem: string;
  /** Na falha: o código de saída que o push daria. */
  codigo?: CodigoSaida;
  lint?: { erros: number; avisos: number };
  ms: number;
}

export interface ResultadoDoPublicador { status: 'publicado' | 'igual'; mensagem: string }
export type Publicador = (alvo: AlvoLocal) => Promise<ResultadoDoPublicador>;
/** Observa uma pasta inteira e chama `aoMudar` com o caminho absoluto de cada arquivo tocado. */
export type Vigia = (pasta: string, aoMudar: (caminho: string) => void) => { close(): void };

export interface OpcoesObservar {
  raiz: string;
  /** Absolutas, dentro da raiz. */
  pastas: string[];
  debounceMs: number;
  publicar: Publicador;
  emitir: (p: Publicacao) => void;
  lint?: (alvo: AlvoLocal) => Promise<{ erros: number; avisos: number } | undefined>;
  vigiar?: Vigia;
  aoFalharVigia?: (pasta: string, erro: Error) => void;
}

export interface Observacao {
  /** Para de observar; resolve quando a publicação em andamento (se houver) termina. */
  parar(): Promise<void>;
  publicando(): boolean;
}

const vigiaDoNode = (aoFalhar: (pasta: string, erro: Error) => void): Vigia => (pasta, aoMudar) => {
  // recursive funciona no macOS, no Windows e, desde o Node 20, no Linux.
  const w = fsWatch(pasta, { recursive: true }, (_evento, nome) => { if (nome) aoMudar(join(pasta, nome.toString())); });
  w.on('error', (erro) => aoFalhar(pasta, erro));
  return w;
};

function hashDe(caminho: string): string | undefined {
  try {
    if (!statSync(caminho).isFile()) return undefined;
    return createHash('sha256').update(readFileSync(caminho)).digest('hex');
  } catch { return undefined; }
}

const umaLinha = (texto: string): string => semControle(texto.replace(/\s*\n\s*/g, ' ').trim());

/**
 * O laço do `watch`, sem servidor: junta os salvamentos de uma rajada (o editor grava, renomeia e toca o arquivo), espera
 * `debounceMs` de silêncio, descobre o artefato de cada arquivo e publica um por vez.
 *
 * Salvar sem mudar o conteúdo não publica: o que vale é o hash do arquivo contra o último publicado (no começo, o do disco).
 * Uma falha deixa o arquivo como não publicado e não tenta de novo sozinha; o próximo salvamento (mesmo idêntico) tenta.
 */
export function observar(o: OpcoesObservar): Observacao {
  /** Arquivo → hash do último conteúdo publicado (no começo, o que estava no disco). */
  const conhecidos = new Map<string, string>();
  for (const pasta of o.pastas) for (const f of arquivosSob(pasta)) { const h = hashDe(f); if (h) conhecidos.set(f, h); }

  const sujos = new Set<string>();
  const fila = new Map<string, { alvo: AlvoLocal; arquivos: Map<string, string> }>();
  let espera: NodeJS.Timeout | undefined;
  let emAndamento: Promise<void> | undefined;
  let parado = false;
  const rel = (abs: string): string => relative(o.raiz, abs).split(sep).join('/');

  const assentar = (): void => {
    espera = undefined;
    for (const abs of sujos) {
      const h = hashDe(abs);
      // Apagado, pasta, ou o mesmo conteúdo do último publicado: nada a fazer.
      if (h === undefined || conhecidos.get(abs) === h) continue;
      let alvo: AlvoLocal | undefined;
      try { alvo = alvoDoArquivo(o.raiz, rel(abs)); } catch { alvo = undefined; }
      if (!alvo) continue;
      const chave = chaveDoAlvo(alvo);
      const item = fila.get(chave) ?? { alvo, arquivos: new Map<string, string>() };
      item.arquivos.set(abs, h);
      fila.set(chave, item);
    }
    sujos.clear();
    if (!emAndamento && fila.size > 0) emAndamento = trabalhar().finally(() => { emAndamento = undefined; });
  };

  const trabalhar = async (): Promise<void> => {
    // Uma publicação por vez: duas no mesmo servidor ao mesmo tempo se atropelam (exportações de processo se misturam, e
    // o saveEventList grava a lista inteira de eventos).
    while (!parado && fila.size > 0) {
      const [chave, item] = fila.entries().next().value!;
      fila.delete(chave);
      await publicarUm(item.alvo, item.arquivos);
    }
  };

  const publicarUm = async (alvo: AlvoLocal, arquivos: Map<string, string>): Promise<void> => {
    const inicio = Date.now();
    const base = { tipo: alvo.tipo, nome: alvo.nome, arquivos: [...arquivos.keys()].map(rel).sort() };
    let lint: Publicacao['lint'];
    try { lint = await o.lint?.(alvo); } catch { lint = undefined; }
    const comLint = lint && lint.erros + lint.avisos > 0 ? { lint } : {};
    try {
      const r = await o.publicar(alvo);
      for (const [abs, h] of arquivos) conhecidos.set(abs, h);
      o.emitir({ quando: new Date().toISOString(), ...base, status: r.status, mensagem: umaLinha(r.mensagem), ...comLint, ms: Date.now() - inicio });
    } catch (erro) {
      const codigo: CodigoSaida = erro instanceof ErroFluigctl ? erro.codigo : 7;
      const mensagem = umaLinha(erro instanceof Error ? erro.message : String(erro));
      o.emitir({ quando: new Date().toISOString(), ...base, status: 'falhou', mensagem, codigo, ...comLint, ms: Date.now() - inicio });
    }
  };

  const aoMudar = (abs: string): void => {
    if (parado) return;
    sujos.add(abs);
    if (espera) clearTimeout(espera);
    espera = setTimeout(assentar, o.debounceMs);
  };

  const vigiar = o.vigiar ?? vigiaDoNode(o.aoFalharVigia ?? (() => {}));
  const vigias = o.pastas.map((p) => vigiar(p, aoMudar));

  return {
    publicando: () => emAndamento !== undefined,
    async parar() {
      parado = true;
      if (espera) clearTimeout(espera);
      for (const v of vigias) v.close();
      await emAndamento;
    },
  };
}

/** O prompt de produção nunca é chamado: o `watch` recusa produção antes de começar. Se chegar aqui, recusa de novo. */
const semProducao: PromptSenha = async () => { throw new Error('o watch não publica em produção'); };

/** Num artefato que não existe no servidor, a recusa do push ganha o comando que o cria (o watch só atualiza). */
function soAtualiza(criar: string): (erro: unknown) => never {
  return (erro) => {
    if (erro instanceof ErroFluigctl && /não existe/i.test(erro.message)) {
      throw new ErroFluigctl(`${erro.message} O watch só atualiza; para criar: ${criar}`, erro.codigo);
    }
    throw erro;
  };
}

const conferido = (c: boolean | undefined): string => (c ? ', conferido' : '');

/** Publica cada alvo com o push do tipo, só atualizando. */
export function publicadorDoServidor(server: Server, senha: string, raiz: string, nomeDoServidor: string): Publicador {
  const comum = { server, senha, prompt: semProducao };
  const s = `--server ${nomeDoServidor}`;
  const url = serverUrl(server);

  return async (alvo) => {
    switch (alvo.tipo) {
      case 'dataset': {
        const r = await pushDataset({ ...comum, arquivo: join(raiz, alvo.arquivo) })
          .catch(soAtualiza(`fluigctl push dataset ${alvo.arquivo} ${s} --create --description "..."`));
        if (r.conferido === false) throw new ErroFluigctl(`o servidor aceitou, mas o código que ele devolve NÃO é o local.${r.backup ? ` O anterior está em ${r.backup}.` : ''}`, 7);
        return { status: 'publicado', mensagem: `${r.bytes} bytes${conferido(r.conferido)}${r.jaIgual ? ' (o servidor já tinha este código)' : ''}` };
      }
      case 'event': {
        // O push event cria o evento que não existe; o watch não. A prévia (só leitura) decide antes de gravar a lista.
        const cliente = await globalEventClient(url, server.companyId, server.username, senha);
        const arquivo = join(raiz, alvo.arquivo);
        const previa = await pushEvent({ ...comum, arquivo, dryRun: true, cliente });
        if (previa.novo) throw new ErroFluigctl(`o evento global "${alvo.nome}" não existe em ${url}. O watch só atualiza; para criar: fluigctl push event ${alvo.arquivo} ${s}`, 6);
        if (previa.jaIgual) return { status: 'igual', mensagem: 'o servidor já tem este código' };
        const r = await pushEvent({ ...comum, arquivo, cliente });
        if (r.conferido === false) throw new ErroFluigctl('o servidor aceitou, mas o código que ele devolve NÃO é o local.', 7);
        return { status: 'publicado', mensagem: `${r.bytes} bytes${conferido(r.conferido)}` };
      }
      case 'mechanism': {
        const cliente = await mechanismClient(url, server.companyId, server.username, senha);
        const arquivo = join(raiz, alvo.arquivo);
        const criar = `fluigctl push mechanism ${alvo.arquivo} ${s} --create --name "..."`;
        const previa = await pushMechanism({ ...comum, arquivo, dryRun: true, cliente }).catch(soAtualiza(criar));
        if (previa.jaIgual) return { status: 'igual', mensagem: 'o servidor já tem este código' };
        const r = await pushMechanism({ ...comum, arquivo, cliente }).catch(soAtualiza(criar));
        if (r.conferido === false) throw new ErroFluigctl('o servidor aceitou, mas o código que ele devolve NÃO é o local.', 7);
        return { status: 'publicado', mensagem: `${r.bytes} bytes${conferido(r.conferido)}` };
      }
      case 'form': {
        // Sempre com a versão mantida, como o fluigcli: criar versão a cada salvamento enche o formulário de versões. Campo
        // novo é coluna nova e o Fluig só aceita numa versão nova; o push form recusa e a mensagem diz o comando.
        const r = await pushForm({ ...comum, pasta: join(raiz, alvo.pasta), versionOption: '0' })
          .catch((erro: unknown) => {
            if (erro instanceof ErroFluigctl && /campo\(s\) novo\(s\)/.test(erro.message)) {
              throw new ErroFluigctl(`${erro.message} Publique esta vez com: fluigctl push form ${alvo.pasta}/ ${s} --new-version`, erro.codigo);
            }
            return soAtualiza(`fluigctl push form ${alvo.pasta}/ ${s} --create`)(erro);
          });
        const avisos = r.avisos.length ? `; aviso: ${r.avisos.join('; ')}` : '';
        return { status: 'publicado', mensagem: `documentId ${r.documentId}, versão mantida, ${r.anexos} anexo(s), ${r.eventos} evento(s)${avisos}` };
      }
      case 'process': {
        const r = await pushProcess({ ...comum, processId: alvo.nome, pastaWorkflow: join(raiz, 'workflow'), liberar: true });
        if (!r.publicado) {
          if (r.semEventoNoServidor.length > 0) {
            throw new ErroFluigctl(`o processo "${alvo.nome}" não tem no servidor o(s) evento(s) ${r.semEventoNoServidor.join(', ')}: evento novo vai com o diagrama (fluigctl push diagram workflow/diagrams/${alvo.prefixo}.process ${s})`, 6);
          }
          return { status: 'igual', mensagem: 'os scripts do servidor já são os locais' };
        }
        const novos = r.semEventoNoServidor.length ? `; sem evento no servidor (vai pelo push diagram): ${r.semEventoNoServidor.join(', ')}` : '';
        return { status: 'publicado', mensagem: `versão nova liberada; scripts ${r.alterados.join(', ')}${novos}` };
      }
    }
  };
}

/** O lint que o push roda antes de enviar, para o alvo; os achados vão para `escrever` (o erro padrão, ou nada com --json). */
export async function lintDoAlvo(alvo: AlvoLocal, raiz: string, escrever: (linha: string) => void): Promise<{ erros: number; avisos: number }> {
  const [tipo, argv]: [string, string[]] =
    alvo.tipo === 'process' ? ['process', [alvo.nome, '--workflow', join(raiz, 'workflow')]]
      : alvo.tipo === 'form' ? ['form', [join(raiz, alvo.pasta)]]
        : [alvo.tipo, [join(raiz, alvo.arquivo)]];
  const c = await lintAntesDoPush(tipo, argv, escrever);
  const erros = c.achados.filter((a) => a.severidade === 'erro').length;
  return { erros, avisos: c.achados.length - erros };
}

export function linhaDeTexto(p: Publicacao): string {
  const hora = p.quando.slice(11, 19);
  const lint = p.lint ? ` · lint: ${p.lint.erros} erro(s), ${p.lint.avisos} aviso(s)` : '';
  return `${hora}  ${p.status.padEnd(9)}  ${p.tipo} ${semControle(p.nome)} — ${p.mensagem}${lint}`;
}

export function lerDebounce(valor: string | undefined): number {
  if (valor === undefined) return 500;
  const m = /^(\d+)(ms|s)?$/.exec(valor.trim());
  if (!m) throw new ErroFluigctl(`--debounce aceita milissegundos (500, 500ms) ou segundos (2s) — recebi "${valor}"`, 2);
  return Number(m[1]) * (m[2] === 's' ? 1000 : 1);
}

/** As pastas a observar: as dadas (que existem, dentro do projeto, sem repetir uma que já está dentro de outra) ou as de convenção. */
export function pastasParaObservar(raiz: string, dadas: readonly string[], cwd: string = process.cwd()): string[] {
  let pastas: string[];
  if (dadas.length === 0) {
    pastas = PASTAS_DE_CODIGO.map((p) => join(raiz, p)).filter((p) => existsSync(p) && statSync(p).isDirectory());
    if (pastas.length === 0) throw new ErroFluigctl(`nenhuma pasta de código em ${raiz} (${PASTAS_DE_CODIGO.join(', ')}): rode na raiz do projeto Fluig ou passe as pastas`, 3);
  } else {
    pastas = dadas.map((p) => {
      const abs = resolve(cwd, p);
      if (!existsSync(abs)) throw new ErroFluigctl(`a pasta ${p} não existe`, 3);
      if (!statSync(abs).isDirectory()) throw new ErroFluigctl(`${p} não é uma pasta: o watch observa pastas (o formulário inteiro, datasets/, ...)`, 2);
      const r = relative(raiz, abs);
      if (r.startsWith('..') || resolve(raiz, r) !== abs) throw new ErroFluigctl(`${p} está fora do projeto ${raiz}`, 2);
      return abs;
    });
  }
  const unicas = [...new Set(pastas)];
  return unicas.filter((p) => !unicas.some((outra) => outra !== p && (p + sep).startsWith(outra + sep)));
}

export async function comandoWatch(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string', short: 's' },
      debounce: { type: 'string' },
      'no-lint': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  if (!values.server) throw new ErroFluigctl(`informe --server <nome>\n\n${USO_WATCH}`, 2);

  const servidor = resolveServer(loadConfig(), values.server);
  // Recusa antes de tudo, com terminal ou sem: publicar sozinho a cada salvamento é o oposto do portão de produção, que pede
  // a senha digitada para cada push. O push um por um continua valendo em produção.
  if (servidor.prod) {
    throw new ErroFluigctl(
      `${values.server} está marcado como produção: o watch não publica em produção, nem num terminal. ` +
        `Publique artefato por artefato com fluigctl push <tipo> <arquivo> --server ${values.server} (pede a senha digitada).`,
      5,
    );
  }
  const debounceMs = lerDebounce(values.debounce);
  let raiz = process.cwd();
  try { raiz = raizDoRepositorio(raiz); } catch { /* fora de um repositório git: a pasta atual é a raiz */ }
  const pastas = pastasParaObservar(raiz, positionals);
  const senha = resolvePassword(servidor);

  const json = values.json;
  const ator = detectarAtor();
  const emitir = (p: Publicacao): void => {
    console.log(json ? JSON.stringify(p) : linhaDeTexto(p));
    registrar({
      ator, comando: `push ${p.tipo}`, efeito: 'servidor', simulacao: false, servidor: values.server!, projeto: raiz,
      args: `${p.arquivos[0] ?? p.nome} (watch)`, estado: p.status === 'falhou' ? 'erro' : 'ok',
      ...(p.codigo === undefined ? {} : { codigo: p.codigo, mensagem: p.mensagem }), ms: p.ms,
    });
  };
  // Com --json o stdout é só NDJSON: os achados do lint não saem, a contagem vai na linha.
  const escreverLint = json ? () => {} : (l: string) => { console.error(l); };

  const obs = observar({
    raiz,
    pastas,
    debounceMs,
    publicar: publicadorDoServidor(servidor, senha, raiz, values.server),
    emitir,
    ...(values['no-lint'] ? {} : { lint: (alvo: AlvoLocal) => lintDoAlvo(alvo, raiz, escreverLint) }),
    aoFalharVigia: (pasta, erro) => { console.error(`watch: parei de observar ${relative(raiz, pasta) || '.'}: ${erro.message}`); },
  });

  const lista = pastas.map((p) => `${relative(raiz, p).split(sep).join('/') || '.'}/`).join(', ');
  console.error(`observando ${lista} → ${values.server} (${serverUrl(servidor)}); publica ${debounceMs} ms depois do último salvamento. Ctrl+C para parar.`);

  await new Promise<void>((pronto) => {
    const parar = (): void => {
      if (obs.publicando()) console.error('parando: esperando a publicação em andamento terminar (Ctrl+C de novo sai já).');
      process.once('SIGINT', () => process.exit(130));
      void obs.parar().then(pronto);
    };
    process.once('SIGINT', parar);
    process.once('SIGTERM', parar);
  });
}

