import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { ErroFluigctl } from '../errors.js';
import { prefixoDosScripts } from '../push/process-source.js';

/**
 * `dataset new`, `script new` e `mechanism new`: o esqueleto de cada artefato de código no padrão da equipe
 * (skill fluig-patterns), como `form new` faz com o formulário. Tudo sai em ES5 e ASCII (o Rhino do Fluig não
 * tem mais que isso), e nada sobrescreve um arquivo que já existe. Os textos que o esqueleto deixa para você
 * preencher estão marcados com "(preencher)".
 */

const IDENTIFICADOR = /^[A-Za-z][A-Za-z0-9_]*$/;
const GRUPO = /^[A-Za-z0-9_.-]+$/;

function identificador(valor: string, flag: string): string {
  if (!IDENTIFICADOR.test(valor)) throw new ErroFluigctl(`${flag} "${valor}": use letras, números e _ (começando por letra)`, 2);
  return valor;
}

/** O texto entra em comentário e em string do JS gerado: sem aspas, barra invertida, fecho de comentário nem controle. */
function seguroNoCodigo(valor: string, flag: string): string {
  if (/["'\\\u0000-\u001f]|\*\//.test(valor)) throw new ErroFluigctl(`${flag} "${valor}" tem aspas, barra invertida, fecho de comentário ou caractere de controle: o nome vira texto no código gerado`, 2);
  return valor;
}

/**
 * Grava o arquivo novo; recusa sobrescrever (o código que você já escreveu não se perde) e recusa sair da pasta de
 * destino: um nome com `../` ou um caminho absoluto não escreve fora dela.
 */
export function gravarNovo(arquivo: string, conteudo: string, pastaDeDestino?: string): void {
  if (pastaDeDestino !== undefined) {
    const base = resolve(pastaDeDestino) + sep;
    if (!resolve(arquivo).startsWith(base)) throw new ErroFluigctl(`${arquivo} fica fora de ${pastaDeDestino}: o nome não pode ter .. nem caminho absoluto`, 2);
  }
  if (existsSync(arquivo)) throw new ErroFluigctl(`${arquivo} já existe; o fluigctl não sobrescreve`, 2);
  mkdirSync(dirname(arquivo), { recursive: true });
  writeFileSync(arquivo, conteudo, 'utf8');
}

const CONSTRAINT_VALUE = `function getConstraintValue(constraints, fieldName, defaultValue) {
    if (constraints != null && constraints.length) {
        for (var i = 0; i < constraints.length; i++) {
            if (String(constraints[i].fieldName || "").toUpperCase() == String(fieldName || "").toUpperCase()) {
                var value = constraints[i].initialValue;
                if (value == null || String(value).trim() === "") return defaultValue;
                return value;
            }
        }
    }
    return defaultValue;
}`;

export interface PedidoDataset {
  nome: string;
  /** Lidas das constraints; as obrigatórias devolvem o dataset vazio quando faltam. */
  constraints: string[];
  obrigatorias: string[];
  colunas: string[];
}

export function datasetNovo(p: PedidoDataset): string {
  const colunas = p.colunas.length ? p.colunas : ['CODIGO', 'DESCRICAO'];
  const todas = [...p.obrigatorias, ...p.constraints.filter((c) => !p.obrigatorias.includes(c))];
  const lidas = todas.map((c) => `        var ${c.toLowerCase()} = String(getConstraintValue(constraints, "${c}", "")).trim();`).join('\n');
  const vazias = p.obrigatorias.length
    ? `        // Sem a constraint obrigatoria o formulario chama antes de o usuario escolher: devolve vazio, nao erro.\n        if (${p.obrigatorias.map((c) => `${c.toLowerCase()} == ""`).join(' || ')}) return novoDataset();\n`
    : '';
  const exemplo = colunas.map((c) => `"exemplo_${c.toLowerCase()}"`).join(', ');
  return `/*
 * ${p.nome}: (preencher) o que devolve e o que cada linha representa.
 * Origem dos dados: (preencher) sentenca do RM ou servico.
 * Constraints: ${todas.length ? todas.join(', ') : '(nenhuma)'}${p.obrigatorias.length ? ` (obrigatorias: ${p.obrigatorias.join(', ')})` : ''}.
 * Colunas: ${colunas.join(', ')}.
 * Usado por: (preencher) formulario ou service task.
 */
var USAR_STUB = false; // true devolve linhas ficticias, para testar sem a origem dos dados

function createDataset(fields, constraints, sortFields) {
    try {
${lidas ? `${lidas}\n` : ''}${vazias}        var ds = novoDataset();
        if (USAR_STUB) {
            ds.addRow([${exemplo}]);
            return ds;
        }
        // (preencher) busque os dados e acrescente uma linha por registro, com os valores em texto:
        // ds.addRow([${colunas.map((c) => `String(registro.${c.toLowerCase()})`).join(', ')}]);
        return ds;
    } catch (e) {
        // Um dataset nunca lanca: a linha STATUS=ERROR e MESSAGE e o que o formulario reconhece como falha.
        log.error("### ${p.nome} - erro: " + e);
        return datasetDeErro(e);
    }
}

function novoDataset() {
    var ds = DatasetBuilder.newDataset();
${colunas.map((c) => `    ds.addColumn("${c}");`).join('\n')}
    return ds;
}

${CONSTRAINT_VALUE}

function datasetDeErro(e) {
    var erro = DatasetBuilder.newDataset();
    erro.addColumn("STATUS");
    erro.addColumn("MESSAGE");
    erro.addRow(["ERROR", String(e)]);
    return erro;
}
`;
}

export type EventoDeScript = 'servicetask' | 'beforeStateEntry' | 'beforeTaskSave' | 'afterProcessCreate';

export interface PedidoScript {
  /** O prefixo dos scripts do processo (o nome do .process). */
  prefixo: string;
  /** `servicetask39`, ou o nome do evento. */
  evento: string;
  tipo: EventoDeScript;
  /** Service task: o dataset de integração e o campo que marca "feito". */
  dataset?: string;
  marcador?: string;
  /** Eventos de atividade: `NOME=id`, viram constantes `ATIV_NOME`. */
  atividades: Array<{ nome: string; id: number }>;
}

const FORMAT_MESSAGE = `function formatMessage(type, message) {
    return "<ul style='list-style-type: disc; padding-left:90px' class='alert alert-" + type + "'>" + message + "</ul>";
}`;

export function scriptNovo(p: PedidoScript): string {
  const quem = `${p.prefixo}.${p.evento}`;
  const constantes = p.atividades.map((a) => `var ATIV_${a.nome.toUpperCase()} = ${a.id};`).join('\n');
  const porAtividade = (variavel: string): string => p.atividades.map((a) => `        if (${variavel} == ATIV_${a.nome.toUpperCase()}) {\n            // (preencher)\n        }`).join('\n');
  if (p.tipo === 'servicetask') {
    const chave = p.marcador!.toUpperCase();
    return `/*
 * ${quem}: (preencher) o que a service task faz.
 * Chama o dataset ${p.dataset}, que devolve uma linha status ("success" ou "error"), message e ${chave}.
 * Idempotente: o card e desfeito quando a task lanca, entao ${p.marcador} so existe se o efeito ja aconteceu,
 * e so e gravado depois dele. A task lanca de proposito: a mensagem abre a tarefa de tratamento de erro do suporte.
 */
function ${p.evento}(attempt, message) {
    var user = getValue("WKUser");
    var idfluig = getValue("WKNumProces");
    var documentId = getValue("WKCardId");

    var existente = String(hAPI.getCardValue("${p.marcador}") || "").trim();
    if (existente) {
        hAPI.setTaskComments(user, idfluig, 0, formatMessage("success", "Ja feito (${p.marcador} " + existente + ")."));
        return;
    }

    var ds = DatasetFactory.getDataset("${p.dataset}", null, new Array(
        DatasetFactory.createConstraint("documentid", documentId, documentId, ConstraintType.MUST),
        DatasetFactory.createConstraint("NUMFLUIG", idfluig, idfluig, ConstraintType.MUST)
    ), null);

    if (!ds || ds.rowsCount == 0 || ds.getValue(0, "status") != "success") {
        // Mensagem em portugues que o suporte consiga agir sobre.
        throw ds && ds.rowsCount > 0 ? ds.getValue(0, "message") : "${p.dataset} sem retorno.";
    }

    var resultado = String(ds.getValue(0, "${chave}"));
    hAPI.setCardValue("${p.marcador}", resultado);
    hAPI.setTaskComments(user, idfluig, 0, formatMessage("success", "Concluido (${p.marcador} " + resultado + ")."));
}

${FORMAT_MESSAGE}
`;
  }
  const assinatura = { beforeStateEntry: 'sequenceId', beforeTaskSave: 'colleagueId, nextSequenceId, userList', afterProcessCreate: 'processId' }[p.tipo];
  const quando = {
    beforeStateEntry: 'prepara a tarefa em que o processo esta entrando. Limpe a decisao da rodada anterior na entrada de cada tarefa de decisao: sem isso ela volta marcada',
    beforeTaskSave: 'captura o que o usuario acabou de decidir, para os eventos seguintes do mesmo movimento',
    afterProcessCreate: 'grava idfluig no card, cria a pasta do GED, monta links',
  }[p.tipo];
  const variavel = p.tipo === 'beforeStateEntry' ? 'sequenceId' : 'nextSequenceId';
  const corpo = p.atividades.length && p.tipo !== 'afterProcessCreate' ? porAtividade(variavel) : '        // (preencher)';
  return `/*
 * ${quem}: ${quando}.
 * Este evento NUNCA lanca: um throw aqui bloqueia a movimentacao do usuario. Captura tudo e registra em log.error.
 */
${constantes ? `${constantes}\n\n` : ''}function ${p.evento}(${assinatura}) {
    try {
${corpo}
    } catch (e) {
        // Um throw aqui BLOQUEIA a movimentacao do usuario.
        log.error("${quem}: " + e);
    }
}
`;
}

export interface PedidoMecanismo {
  nome: string;
  /** Um dos dois: o campo do formulário com a matrícula, ou o grupo do pool. */
  campo?: string | undefined;
  grupo?: string | undefined;
  /** O usuário de integração, para a tarefa nunca ficar sem responsável. */
  reserva: string;
}

export function mecanismoNovo(p: PedidoMecanismo): string {
  const etiqueta = `[${p.nome}]`;
  const por = p.campo
    ? `        var matricula = "";
        try { matricula = String(hAPI.getCardValue("${p.campo}") || "").trim(); } catch (e1) { log.warn("${etiqueta} nao li ${p.campo}: " + e1); }
        if (matricula != "") {
            userList.add(matricula);
            atribuidos = matricula;
        }`
    : `        var grupo = "${p.grupo}";
        userList.add("Pool:Group:" + grupo);
        atribuidos = "grupo " + grupo;`;
  return `/*
 * ${p.nome}: mecanismo de atribuicao. Atribui a tarefa a ${p.campo ? `quem esta no campo ${p.campo} do formulario` : `o grupo ${p.grupo}`}.
 * So tem resolve(process, colleague); devolve uma java.util.ArrayList de matriculas ou "Pool:Group:<grupo>".
 * Cai no usuario de integracao quando ninguem e encontrado, para a tarefa aparecer em algum lugar e nao em lugar nenhum.
 */
function resolve(process, colleague) {
    var userList = new java.util.ArrayList();
    var atribuidos = "";
    try {
${por}
    } catch (e) {
        log.error("${etiqueta} erro ao resolver: " + e);
    }

    if (userList.size() == 0) {
        log.warn("${etiqueta} ninguem encontrado; aplicando a reserva ${p.reserva}.");
        userList.add("${p.reserva}");
        atribuidos = "reserva ${p.reserva}";
    }
    try {
        hAPI.setTaskComments(getValue("WKUser"), getValue("WKNumProces"), 0, "Atribuido a: " + atribuidos);
    } catch (e2) {
        log.warn("${etiqueta} nao consegui registrar o comentario: " + e2);
    }
    log.info("${etiqueta} process=" + process + " | atribuidos=" + atribuidos);
    return userList;
}
`;
}

// ---------------------------------------------------------------------------------------------------------------
// Comandos

export const USO_NOVO = `  fluigctl dataset new <nome> [--folder <pasta>] [--required NOME]... [--constraint NOME]... [--column NOME]... [--datasets <pasta>]
      cria datasets/<nome>.js no padrão da equipe: createDataset que nunca lança (linha STATUS=ERROR e MESSAGE),
      constraint obrigatória que devolve vazio, interruptor USAR_STUB desligado. Não sobrescreve
  fluigctl script new <processId> <servicetaskN | beforeStateEntry | beforeTaskSave | afterProcessCreate>
                      [--dataset <dsIntegracao> --marker <campo>] [--activity NOME=id]... [--workflow <pasta>]
      cria workflow/scripts/<prefixo>.<evento>.js: a service task chama o dataset de integração e é idempotente
      (o campo --marker só é gravado depois do efeito); os outros eventos nascem com o try/catch que não bloqueia
      o usuário. Em --activity, NOME=id vira a constante ATIV_NOME
  fluigctl mechanism new <MEC_STG_NOME> (--field <campo> | --group <grupo>) [--fallback <login>] [--mechanisms <pasta>]
      cria mechanisms/<nome>.js: resolve() que atribui ao campo do formulário ou ao grupo do pool e cai no usuário
      de integração (padrão integracao.fluig) quando ninguém é encontrado`;

export function comandoDatasetNovo(argv: string[]): void {
  const uso = 'uso: fluigctl dataset new <nome> [--folder <pasta>] [--required NOME]... [--constraint NOME]... [--column NOME]... [--datasets <pasta>]';
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { folder: { type: 'string' }, required: { type: 'string', multiple: true }, constraint: { type: 'string', multiple: true }, column: { type: 'string', multiple: true }, datasets: { type: 'string', default: 'datasets' } },
  });
  const nome = positionals[0];
  if (!nome || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
  identificador(nome, 'o nome do dataset');
  const lista = (v: string[] | undefined, flag: string): string[] => [...new Set((v ?? []).map((x) => identificador(x, flag)))];
  const arquivo = join(values.datasets, ...(values.folder ? [values.folder] : []), `${nome}.js`);
  gravarNovo(arquivo, datasetNovo({ nome, obrigatorias: lista(values.required, '--required'), constraints: lista(values.constraint, '--constraint'), colunas: lista(values.column, '--column') }), values.datasets);
  console.log(`criado ${arquivo}`);
  if (!nome.startsWith('ds')) console.log('  aviso: o padrão da equipe começa o nome do dataset com ds (dsSTG<Processo><Verbo><Coisa>)');
  console.log(`  próximo passo: preencha os (preencher), confira com fluigctl lint ${arquivo} e publique com fluigctl push dataset ${arquivo} --server <nome> --create --dry-run`);
}

const EVENTOS: EventoDeScript[] = ['beforeStateEntry', 'beforeTaskSave', 'afterProcessCreate'];

export async function comandoScriptNovo(argv: string[]): Promise<void> {
  const uso = 'uso: fluigctl script new <processId> <servicetaskN | beforeStateEntry | beforeTaskSave | afterProcessCreate>\n' +
    '                           [--dataset <dsIntegracao> --marker <campo>]   (service task)\n' +
    '                           [--activity NOME=id]...   (beforeStateEntry e beforeTaskSave)\n' +
    '                           [--workflow <pasta>]';
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { dataset: { type: 'string' }, marker: { type: 'string' }, activity: { type: 'string', multiple: true }, workflow: { type: 'string', default: 'workflow' } },
  });
  const [processId, alvo] = positionals;
  if (!processId || !alvo || positionals.length !== 2) throw new ErroFluigctl(uso, 2);
  if (!GRUPO.test(processId) || /^\.+$/.test(processId)) throw new ErroFluigctl(`o id do processo "${processId}" usa letras, números, _, . e -`, 2);
  let evento = alvo;
  let tipo: EventoDeScript;
  if (/^(servicetask)?\d+$/.test(alvo)) { evento = alvo.startsWith('servicetask') ? alvo : `servicetask${alvo}`; tipo = 'servicetask'; }
  else if ((EVENTOS as string[]).includes(alvo)) tipo = alvo as EventoDeScript;
  else throw new ErroFluigctl(`"${alvo}" não é uma service task (servicetask39 ou 39) nem um destes eventos: ${EVENTOS.join(', ')}`, 2);
  if (tipo === 'servicetask') {
    if (!values.dataset || !values.marker) throw new ErroFluigctl('a service task precisa de --dataset <dsIntegracao> e --marker <campo>: o dataset que faz o trabalho e o campo que diz "já foi feito" (a retentativa depende dele)', 2);
    identificador(values.dataset, '--dataset'); identificador(values.marker, '--marker');
  } else if (values.dataset || values.marker) throw new ErroFluigctl('--dataset e --marker são só da service task', 2);
  if ((values.activity?.length ?? 0) > 0 && tipo !== 'beforeStateEntry' && tipo !== 'beforeTaskSave') throw new ErroFluigctl('--activity vale só para beforeStateEntry e beforeTaskSave', 2);
  const atividades = (values.activity ?? []).map((a) => {
    const m = /^([A-Za-z][A-Za-z0-9_]*)=(\d+)$/.exec(a);
    if (!m) throw new ErroFluigctl(`--activity "${a}": use NOME=id, como ANALISE=13`, 2);
    return { nome: m[1]!, id: Number(m[2]) };
  });
  const { prefixo } = await prefixoDosScripts(values.workflow, processId);
  seguroNoCodigo(prefixo, 'o nome do .process');
  if (/[\\/]/.test(prefixo)) throw new ErroFluigctl(`o nome do .process "${prefixo}" tem barra`, 2);
  const arquivo = join(values.workflow, 'scripts', `${prefixo}.${evento}.js`);
  gravarNovo(arquivo, scriptNovo({ prefixo, evento, tipo, atividades, ...(values.dataset ? { dataset: values.dataset } : {}), ...(values.marker ? { marcador: values.marker } : {}) }), join(values.workflow, 'scripts'));
  console.log(`criado ${arquivo}`);
  console.log(`  próximo passo: preencha os (preencher), confira com fluigctl lint ${arquivo}${tipo === 'servicetask' ? ' e use fluigctl diagram check para ver se a service task tem o padrão de recuperação' : ''}, e publique com fluigctl push process ${processId} --server <nome> --dry-run`);
}

export function comandoMecanismoNovo(argv: string[]): void {
  const uso = 'uso: fluigctl mechanism new <MEC_STG_NOME> (--field <campo> | --group <grupo>) [--fallback <login>] [--mechanisms <pasta>]';
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { field: { type: 'string' }, group: { type: 'string' }, fallback: { type: 'string', default: 'integracao.fluig' }, mechanisms: { type: 'string', default: 'mechanisms' } },
  });
  const nome = positionals[0];
  if (!nome || positionals.length !== 1) throw new ErroFluigctl(uso, 2);
  if ((values.field === undefined) === (values.group === undefined)) throw new ErroFluigctl(`informe --field <campo> (a matrícula vem do formulário) ou --group <grupo> (o pool), um dos dois\n${uso}`, 2);
  identificador(nome, 'o nome do mecanismo');
  if (values.field !== undefined) identificador(values.field, '--field');
  if (values.group !== undefined && !GRUPO.test(values.group)) throw new ErroFluigctl(`--group "${values.group}": use letras, números, _, . e -`, 2);
  if (!GRUPO.test(values.fallback)) throw new ErroFluigctl(`--fallback "${values.fallback}": use um login (letras, números, _, . e -)`, 2);
  const arquivo = join(values.mechanisms, `${nome}.js`);
  gravarNovo(arquivo, mecanismoNovo({ nome, campo: values.field, grupo: values.group, reserva: values.fallback }), values.mechanisms);
  console.log(`criado ${arquivo}`);
  if (!nome.startsWith('MEC_')) console.log('  aviso: o padrão da equipe é MEC_STG_<NOME>');
  console.log(`  próximo passo: confira com fluigctl lint ${arquivo} e publique com fluigctl push mechanism ${arquivo} --server <nome> --create --dry-run`);
}
