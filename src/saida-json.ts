/**
 * `--json` para quem lê a saída por programa (um agente, um script): só JSON no stdout, avisos e erros no stderr, e o código de saída diz se
 * deu certo (veja `CODIGOS_DE_SAIDA`). Os comandos de leitura que ainda imprimiam só texto entram por aqui: o `--json` é tirado dos
 * argumentos antes do comando rodar e o comando pergunta `saidaJson()`. Os que já tratavam o `--json` por conta própria seguem como estão.
 */
const estado = { json: false };

/** Comandos (as palavras do comando, como o diário as descreve) que usam a saída JSON geral. */
export const COMANDOS_COM_JSON_GERAL = new Set([
  'server ls', 'server test', 'rm ls', 'rm test', 'skill', 'skill ls', 'changed', 'request prazos', 'policy',
  'sentence ls', 'group ls', 'group show', 'group users', 'process versions',
  'user ls', 'user show', 'user groups', 'user roles', 'role ls', 'role show', 'role users', 'replacement ls', 'replacement show',
  'sentence ls', 'group ls', 'group show', 'process versions',
  'dataset ls', 'dataset structure', 'dataset info', 'dataset history', 'dataset draft-check', 'job ls',
]);

export const saidaJson = (): boolean => estado.json;
export const ativarSaidaJson = (): void => { estado.json = true; };
export const emitirJson = (dados: unknown): void => { console.log(JSON.stringify(dados, null, 2)); };
