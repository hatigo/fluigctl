import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { ErroFluigctl } from './errors.js';

/**
 * Armazenamento local seguro por usuário (`$XDG_STATE_HOME/fluigctl/...` e arquivos de configuração `0600`):
 * garante pasta `0700` pertencente ao usuário atual (sem symlink) e gravação atômica por arquivo temporário `wx`.
 */
export function pastaDeEstado(...partes: string[]): string {
  const xdg = process.env['XDG_STATE_HOME'];
  return join(xdg && xdg.length > 0 ? xdg : join(homedir(), '.local', 'state'), 'fluigctl', ...partes);
}

export function garantirPastaSegura(pasta: string, rotulo: string): string {
  mkdirSync(pasta, { recursive: true, mode: 0o700 });
  const info = lstatSync(pasta);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
  ) {
    throw new ErroFluigctl(`a pasta ${rotulo} não é segura (dono ou permissão)`, 3);
  }
  return pasta;
}

export function gravarJsonAtomico(
  arquivo: string,
  valor: unknown,
  opcoes: { fsync?: boolean; pastaSegura?: string } = {},
): void {
  if (opcoes.pastaSegura) garantirPastaSegura(dirname(arquivo), opcoes.pastaSegura);
  else mkdirSync(dirname(arquivo), { recursive: true, mode: 0o700 });
  const temporario = `${arquivo}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = openSync(temporario, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(valor, null, 2) + '\n', 'utf8');
    if (opcoes.fsync) fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporario, arquivo);
  chmodSync(arquivo, 0o600);
}

/** Tira arquivos decididos/antigos da listagem movendo para `.removida` (melhor esforço). Devolve quantos foram arquivados. */
export function arquivarArquivos(caminhos: readonly string[]): number {
  let n = 0;
  for (const caminho of caminhos) {
    try {
      renameSync(caminho, `${caminho}.removida`);
      n++;
    } catch { /* melhor esforço */ }
  }
  return n;
}

/** Sinal de presença (`.espera`) para o agente avisar a tela de que está aguardando ativamente. */
export function registrarPresenca(arquivo: string, rotuloPasta: string): void {
  try {
    garantirPastaSegura(dirname(arquivo), rotuloPasta);
    writeFileSync(arquivo, String(Date.now()), { mode: 0o600 });
  } catch { /* a espera funciona sem o sinal */ }
}

export function limparPresenca(arquivo: string): void {
  try { unlinkSync(arquivo); } catch { /* já não existe */ }
}

export function presencaAtiva(arquivo: string, validadeMs: number, agora: number = Date.now()): boolean {
  try { return agora - statSync(arquivo).mtimeMs < validadeMs; } catch { return false; }
}
