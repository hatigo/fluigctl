import { parseArgs } from 'node:util';

import { ErroFluigctl } from '../errors.js';
import { lerDiario, type EntradaDoDiario } from '../diario.js';
import { semControle } from '../saida-segura.js';

export const USO_ACTIVITY = `  fluigctl activity [--ator agente|humano|tela] [--escritas] [--erros] [--limite 30] [--json]
      mostra o diário de execução: o que o fluigctl fez neste computador, por agentes, por você no terminal e pela tela, do mais novo
      para o mais antigo. --escritas só o que escreve (servidor, projeto ou configuração) de verdade, sem simulação. A tela mostra o mesmo
      em Atividade. O diário não guarda código, textos livres nem senhas; este comando não se registra no diário`;

const ATORES = ['agente', 'humano', 'tela'];
const escreve = (e: EntradaDoDiario): boolean => e.efeito !== 'leitura' && e.efeito !== 'sessao' && !e.simulacao;

export function linhaDoDiario(e: EntradaDoDiario): string {
  const quando = new Date(e.em);
  const hora = Number.isNaN(quando.getTime()) ? e.em : quando.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });
  const marcas = [e.simulacao ? 'simulação' : e.efeito !== 'leitura' ? `escreve:${e.efeito}` : '', e.servidor ?? '', e.estado === 'erro' ? `ERRO${e.codigo ? ` ${e.codigo}` : ''}` : e.estado === 'iniciado' ? 'iniciado' : `ok${e.ms !== undefined ? ` ${e.ms}ms` : ''}`].filter(Boolean);
  const erro = e.estado === 'erro' && e.mensagem ? `\n      ${semControle(e.mensagem)}` : '';
  return `${semControle(`${hora}  ${e.ator.padEnd(6)}  ${e.comando}${e.args ? ` ${e.args}` : ''}  [${marcas.join(' · ')}]`)}${erro}`;
}

export function comandoActivity(argv: string[], deps: { ler?: typeof lerDiario } = {}): void {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { ator: { type: 'string' }, escritas: { type: 'boolean', default: false }, erros: { type: 'boolean', default: false }, limite: { type: 'string' }, json: { type: 'boolean', default: false } } });
  if (positionals.length > 0) throw new ErroFluigctl(`uso: fluigctl activity [opções]\n\n${USO_ACTIVITY}`, 2);
  if (values.ator !== undefined && !ATORES.includes(values.ator)) throw new ErroFluigctl('--ator é agente, humano ou tela', 2);
  const limite = values.limite === undefined ? 30 : Number(values.limite);
  if (!Number.isInteger(limite) || limite < 1 || limite > 1000) throw new ErroFluigctl('--limite vai de 1 a 1000', 2);
  const todas = (deps.ler ?? lerDiario)({ limite: 1000 }).entradas;
  const achadas = todas
    .filter((e) => (values.ator === undefined || e.ator === values.ator) && (!values.escritas || escreve(e)) && (!values.erros || e.estado === 'erro'))
    .slice(-limite).reverse();
  if (values.json) { console.log(JSON.stringify(achadas, null, 2)); return; }
  if (achadas.length === 0) { console.log('Nada no diário com esses filtros.'); return; }
  console.log(achadas.map(linhaDoDiario).join('\n'));
}
