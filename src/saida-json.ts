/**
 * `--json` para quem lê a saída por programa (um agente, um script): só JSON no stdout, avisos e erros no stderr, e o código de saída diz se
 * deu certo (veja `CODIGOS_DE_SAIDA`). Quando `--json` é passado, erros também vão estruturados em JSON no stderr (com stdout limpo).
 */
const estado = { json: false, errosJson: false };

/** Comandos (as palavras do comando, como o diário as descreve) que usam a saída JSON geral. */
export const COMANDOS_COM_JSON_GERAL = new Set([
  'server ls', 'server test', 'rm ls', 'rm test', 'skill', 'skill ls', 'changed', 'request prazos',
  'sentence ls', 'group ls', 'group show', 'group users', 'group add', 'group add-member', 'process versions', 'process release', 'form check',
  'push dataset', 'push form', 'push process', 'push diagram', 'push event', 'push mechanism', 'push widget', 'push layout',
  'pull dataset', 'pull form', 'pull process', 'pull diagram', 'pull widget', 'pull event', 'pull mechanism',
  'sim ls', 'sim dataset', 'sim run',
  'user ls', 'user show', 'user groups', 'user roles', 'role ls', 'role show', 'role users', 'replacement ls', 'replacement show',
  'dataset sync', 'dataset sync-enable', 'dataset sync-disable', 'dataset sync-reset',
  'dataset ls', 'dataset structure', 'dataset info', 'dataset history', 'dataset draft-check', 'job ls', 'job reschedule',
]);

export const saidaJson = (): boolean => estado.json;
export const errosEmJson = (): boolean => estado.errosJson;
export const ativarSaidaJson = (): void => { estado.json = true; estado.errosJson = true; };
export const ativarErrosEmJson = (): void => { estado.errosJson = true; };
export const emitirJson = (dados: unknown): void => { console.log(JSON.stringify(dados, null, 2)); };
