/**
 * Texto que veio do servidor ou do banco (nome de dataset, entrada de log, diferença de código) pode ter caracteres de
 * controle, e uma sequência de escape impressa no terminal reescreve a tela. `semControle` troca por `?` tudo que é
 * controle, menos a quebra de linha e o tab quando `manterQuebras`.
 */
export function semControle(texto: string, manterQuebras = false): string {
  return texto.replace(manterQuebras ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g : /[\u0000-\u001f\u007f-\u009f]/g, '?');
}
