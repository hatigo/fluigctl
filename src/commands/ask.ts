import { parseArgs } from 'node:util';

import { detectarAtor } from '../diario.js';
import { ErroFluigctl } from '../errors.js';
import { criarPergunta, lerPergunta, limparEsperaPergunta, listarPerguntas, MAX_OPCAO, MAX_OPCOES, MAX_TEXTO, registrarEsperaPergunta, type Pergunta } from '../perguntas.js';
import { emitirJson } from '../saida-json.js';

export const USO_ASK = `  fluigctl ask "<pergunta>" [--opcoes a,b,c] [--server <nome>] [--wait [--timeout 600]] [--json]
      quando você precisa de uma decisão da pessoa, pergunte em vez de adivinhar: a pergunta aparece na tela (fluigctl ui, aba Pendentes), com
      as opções como botões e um campo para outra resposta. Sem --wait só guarda e imprime o id; com --wait espera e imprime a resposta (sai
      com 0 se foi respondida, 1 se a pessoa dispensou, 6 se o tempo acabou). A resposta é o que a pessoa digitou: nunca autoriza escrever em
      produção (isso é só pela aprovação de uma proposta, no diálogo do fluig_approve). Até ${MAX_TEXTO} caracteres, ${MAX_OPCOES} opções de até ${MAX_OPCAO}
  fluigctl questions [--todas] [--json] | show <id> | wait <id> [--timeout 600]
      as perguntas (pendentes primeiro), uma em detalhe, ou espera a resposta`;

const atual = (id: string): Pergunta => { const p = lerPergunta(id); if (!p) throw new ErroFluigctl(`não achei a pergunta ${id}`, 3); return p; };

const mostrar = (p: Pergunta): string => [`Pergunta ${p.id} · ${p.estado} · ${p.texto}`, ...(p.opcoes.length ? [`  opções: ${p.opcoes.join(' | ')}`] : []), ...(p.resposta ? [`  resposta: ${p.resposta}`] : [])].join('\n');

/** Espera a decisão da pessoa; devolve a pergunta decidida, ou lança o código 6 se o tempo acabar. */
export async function esperarPergunta(id: string, timeoutS: number, esperar: (ms: number) => Promise<void> = (ms) => new Promise<void>((r) => setTimeout(r, ms))): Promise<Pergunta> {
  const fim = Date.now() + timeoutS * 1000;
  let p = atual(id);
  try {
    while (p.estado === 'pendente' && Date.now() < fim) { registrarEsperaPergunta(id); await esperar(2000); p = lerPergunta(id) ?? p; }
  } finally { limparEsperaPergunta(id); }
  if (p.estado === 'pendente') throw new ErroFluigctl(`a pergunta ${id} continua sem resposta depois de ${timeoutS}s: a pessoa não respondeu`, 6);
  return p;
}

function tempoLimite(v: string | undefined): number {
  const n = v === undefined ? 600 : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 86_400) throw new ErroFluigctl('--timeout vai de 1 a 86400 segundos', 2);
  return n;
}

/** A saída de quem esperou: a resposta pura no texto (fácil de capturar), o objeto no --json; só "respondida" sai com 0. */
function resultado(p: Pergunta, json: boolean): void {
  if (json) emitirJson(p);
  else console.log(p.estado === 'respondida' ? p.resposta ?? '' : 'A pessoa dispensou a pergunta.');
  if (p.estado !== 'respondida') process.exitCode = 1;
}

export async function comandoAsk(argv: string[], cwd: string = process.cwd(), deps: { esperar?: (ms: number) => Promise<void> } = {}): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { opcoes: { type: 'string' }, server: { type: 'string', short: 's' }, wait: { type: 'boolean', default: false }, timeout: { type: 'string' }, json: { type: 'boolean', default: false } } });
  if (positionals.length !== 1) throw new ErroFluigctl(`uso: fluigctl ask "<pergunta>" [--opcoes a,b,c] [--wait]\n\n${USO_ASK}`, 2);
  const limite = tempoLimite(values.timeout);
  const p = criarPergunta({ ator: detectarAtor(), projeto: cwd, texto: positionals[0]!, ...(values.opcoes ? { opcoes: values.opcoes.split(',') } : {}), ...(values.server ? { servidor: values.server } : {}) });
  if (!values.wait) {
    if (values.json) emitirJson(p); else console.log(`${mostrar(p)}\n\nA pessoa responde em fluigctl ui → Pendentes. Espere com: fluigctl questions wait ${p.id}`);
    return;
  }
  process.stderr.write(`Pergunta ${p.id} enviada. Aguardando a pessoa responder na tela (fluigctl ui → Pendentes)…\n`);
  resultado(await esperarPergunta(p.id, limite, deps.esperar), values.json);
}

export async function comandoQuestions(argv: string[], deps: { esperar?: (ms: number) => Promise<void> } = {}): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { todas: { type: 'boolean', default: false }, json: { type: 'boolean', default: false }, timeout: { type: 'string' } } });
  const [sub, id] = positionals;
  if (sub === 'show' || sub === 'wait') {
    if (!id || positionals.length > 2) throw new ErroFluigctl(`uso: fluigctl questions ${sub} <id>`, 2);
    if (sub === 'show') { const p = atual(id); if (values.json) emitirJson(p); else console.log(mostrar(p)); return; }
    resultado(await esperarPergunta(id, tempoLimite(values.timeout), deps.esperar), values.json);
    return;
  }
  if (sub !== undefined) throw new ErroFluigctl('uso: fluigctl questions [--todas] | show <id> | wait <id>', 2);
  const todas = listarPerguntas();
  const mostradas = values.todas ? todas : [...todas.filter((p) => p.estado === 'pendente'), ...todas.filter((p) => p.estado !== 'pendente').slice(0, 10)];
  if (values.json) { emitirJson(mostradas); return; }
  console.log(mostradas.length ? mostradas.map(mostrar).join('\n') : 'Nenhuma pergunta.');
}
