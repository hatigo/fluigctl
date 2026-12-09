import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { ErroFluigctl } from '../errors.js';
import { iniciarServidorMcp } from '../mcp/server.js';

export const USO_MCP = `  fluigctl mcp [pasta]
  fluigctl mcp config [pasta]
      sobe um servidor MCP (Model Context Protocol, JSON-RPC 2.0 sobre stdio) para clientes sem terminal
      (Claude Desktop, Cursor, Windsurf, Antigravity). Expõe leitura/diagnóstico e cooperação (fluig_context,
      fluig_check, fluig_usages, fluig_status, fluig_dataset_run, fluig_request_diagnose, fluig_propose,
      fluig_approve, fluig_proposals, fluig_ask, fluig_inbox) e recursos fluig://context, fluig://pendentes e fluig://inbox.
      Nenhuma ferramenta escreve diretamente em servidor: alterações viram proposta (fluig_propose) e só são executadas
      quando a pessoa aprova no diálogo do fluig_approve, o único caminho de aprovação
      "mcp config" imprime o bloco JSON pronto para colar na configuração do cliente MCP`;

export function configMcp(pasta: string): { mcpServers: { fluigctl: { command: string; args: string[] } } } {
  return {
    mcpServers: {
      fluigctl: {
        command: 'fluigctl',
        args: ['mcp', resolve(pasta)],
      },
    },
  };
}

export async function comandoMcp(argv: string[]): Promise<void> {
  if (argv[0] === 'config') {
    if (argv.length > 2) throw new ErroFluigctl('uso: fluigctl mcp config [pasta]', 2);
    console.log(JSON.stringify(configMcp(argv[1] ?? process.cwd()), null, 2));
    return;
  }
  if (argv.length > 1 || (argv[0] && argv[0].startsWith('-'))) {
    throw new ErroFluigctl(`uso: fluigctl mcp [pasta]\n     fluigctl mcp config [pasta]`, 2);
  }
  const cwd = resolve(argv[0] ?? process.cwd());
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
    throw new ErroFluigctl(`não encontrei a pasta ${cwd}`, 3);
  }
  await iniciarServidorMcp(process.stdin, process.stdout, { cwd });
}
