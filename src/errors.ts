/** 0 ok · 1 achado do lint ou erro inesperado · 2 uso · 3 config/arquivo · 4 credencial · 5 gate de produção · 6 resolução · 7 servidor */
export type CodigoSaida = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export class ErroFluigctl extends Error {
  constructor(
    message: string,
    readonly codigo: CodigoSaida,
    readonly detalhes?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ErroFluigctl';
  }
}

/** O que cada código de saída quer dizer, para quem lê a saída por programa (`fluigctl context --json`). 2 a 6 são decididos antes de enviar qualquer coisa. */
export const CODIGOS_DE_SAIDA: Record<CodigoSaida, string> = {
  0: 'feito',
  1: 'o lint achou erro, ou erro inesperado do próprio fluigctl',
  2: 'uso errado, inclusive um push de formulário sem a escolha de versão',
  3: 'servidor, arquivo ou solicitação não encontrado',
  4: 'a variável da senha não está definida, ou a senha foi recusada',
  5: 'precisa de uma pessoa: o portão de produção (senha digitada por quem roda no terminal) ou, para um agente, uma escrita em produção que é da pessoa (proponha e chame fluig_approve)',
  6: 'resolução ambígua ou faltando: a mensagem diz qual opção resolve',
  7: 'o servidor Fluig recusou a operação',
};
