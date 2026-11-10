import { fileURLToPath } from 'node:url';

/** Caminho de um arquivo de `data/dicionario/`, a partir de `dist/src/dicionario` ou de `src/dicionario`. */
export function arquivoDeDados(nome: string): string {
  const aqui = fileURLToPath(import.meta.url);
  const raiz = aqui.includes('/dist/') ? new URL('../../../', import.meta.url) : new URL('../../', import.meta.url);
  return fileURLToPath(new URL(`data/dicionario/${nome}`, raiz));
}

/** Minúsculas e sem acento, para comparar texto digitado com descrição. */
export function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}
