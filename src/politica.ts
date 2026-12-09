import { loadConfig, resolveServer } from './config.js';
import { loadRmConfig, resolveRm } from './rm/config.js';

/**
 * A regra para o que um agente escreve sozinho é fixa: em servidor de produção um agente não escreve, propõe (`fluigctl propose` ou
 * `fluig_propose`) e a pessoa decide no diálogo do cliente MCP (`fluig_approve`); nos outros servidores escreve normalmente. Não há
 * política configurável: um `policy.json` antigo ao lado do `servers.json` é ignorado.
 *
 * É um trilho para agentes que cooperam, não uma barreira de segurança: quem roda como o usuário pode se declarar humano.
 */

/** O servidor Fluig ou o RM cadastrado com esse nome é de produção? (Um nome que não existe não é: o comando falha por conta própria.) */
export function servidorEhProducao(nome: string | undefined): boolean {
  if (!nome) return false;
  // Um nome pode existir nos dois cadastros: basta um ser produção para o lado seguro valer.
  try { if (resolveServer(loadConfig(), nome).prod) return true; } catch { /* talvez seja só um RM */ }
  try { return !!resolveRm(loadRmConfig(), nome).prod; } catch { return false; }
}
