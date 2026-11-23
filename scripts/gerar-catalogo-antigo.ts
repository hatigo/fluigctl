import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Gera `src/fluig/api-catalogo-antigo.ts` a partir das páginas `resource_*.html` da documentação antiga do Fluig
 * (https://api.fluig.com/old/), a API REST "pública", que fica sob `/api/public` no servidor.
 *
 * Uso: node dist/scripts/gerar-catalogo-antigo.js <pasta com os resource_*.html>
 * Só lê arquivos; rodar de novo com os mesmos arquivos gera o mesmo resultado.
 */
const pasta = process.argv[2];
if (!pasta) { console.error('uso: gerar-catalogo-antigo <pasta com os resource_*.html>'); process.exit(2); }

const BASE = '/api/public';
const AVISO = 'Em produção só o terminal faz esta escrita, com a senha digitada.';
const entidades: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ', '&#9;': '  ' };
const texto = (h: string): string => h.replace(/<[^>]+>/g, ' ').replace(/&#?\w+;/g, (e) => entidades[e] ?? ' ').replace(/\s+/g, ' ').trim();
const corta = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const slug = (t: string): string => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** O exemplo da documentação traz comentários `// ...` no fim das linhas: sai sem eles, para a pessoa poder editar e enviar. */
function exemploLimpo(pre: string): string {
  const cru = pre.replace(/<[^>]+>/g, '').replace(/&#?\w+;/g, (e) => (e === '&#9;' ? '  ' : entidades[e] ?? ' '));
  return cru.split('\n').map((l) => l.replace(/\s\/\/(?:[^"\n]*)$/, '').replace(/\s+$/, '')).filter((l) => l.trim() !== '').join('\n').trim();
}

const entradas: Record<string, unknown>[] = [];
const usados = new Set<string>();
const arquivos = readdirSync(pasta).filter((f) => /^resource_.+\.html$/.test(f)).sort();
for (const arquivo of arquivos) {
  const html = readFileSync(join(pasta, arquivo), 'utf8');
  const classe = /<h1 class="page-header">\s*(\w+)/.exec(html)?.[1] ?? arquivo.replace(/^resource_|\.html$/g, '');
  const resumo = texto(/<h1 class="page-header">[\s\S]*?<\/h1>\s*<p>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? '');
  const blocos = html.split(/(?=<div id="resource_[^"]+">\s*<h3>)/).filter((b) => b.startsWith('<div id="resource_'));
  for (const bloco of blocos) {
    const id0 = /^<div id="([^"]+)"/.exec(bloco)![1]!;
    const metodo = /class="resource-method">(\w+)</.exec(bloco)?.[1];
    const caminho = /class="resource-path">\s*([^\s<]+)/.exec(bloco)?.[1];
    if (!metodo || !caminho || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(metodo)) continue;
    const descricao = texto(/<\/h3>\s*<p>([\s\S]*?)<\/p>/.exec(bloco)?.[1] ?? '');
    const tabelas = [...bloco.matchAll(/<caption>([^<]+)<\/caption>([\s\S]*?)<\/table>/g)].map((m) => ({ nome: m[1]!.trim(), corpo: m[2]! }));
    const query: Record<string, string>[] = [];
    for (const l of tabelas.find((t) => t.nome === 'Request Parameters')?.corpo.matchAll(/<tr>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>/g) ?? []) {
      if (texto(l[2]!) !== 'query') continue;
      const nota = [corta(texto(l[3]!), 160), /required/i.test(l[4]!) ? 'obrigatório' : ''].filter(Boolean).join(' · ');
      query.push({ nome: texto(l[1]!), descricao: nota || 'parâmetro de consulta' });
    }
    const pedido = tabelas.find((t) => t.nome === 'Request Body')?.corpo;
    const tipo = pedido ? /<abbr[^>]*>([^<]+)<\/abbr>/.exec(pedido)?.[1]?.trim() : undefined;
    const pre = pedido ? /<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/.exec(pedido)?.[1] : undefined;
    const multipart = tipo === 'multipart/form-data';
    const exemplo = pre ? exemploLimpo(pre) : '';
    let id = `antiga-${slug(classe)}-${slug(id0.replace(/^resource_[^_]+_/, ''))}`;
    for (let i = 2; usados.has(id); i++) id = `${id.replace(/-\d+$/, '')}-${i}`;
    usados.add(id);
    const escreve = metodo !== 'GET';
    const nome = corta(descricao || `${metodo} ${caminho}`, 120);
    entradas.push({
      id, grupo: `API pública antiga · ${classe}`, nome, metodo,
      caminho: BASE + caminho,
      descricao: corta(descricao, 400) || (resumo ? `${resumo}: ${metodo} ${caminho}` : `${metodo} ${caminho}`),
      efeito: escreve ? 'escrita' : 'leitura', fonte: 'documentacao',
      ...(query.length ? { query } : {}),
      ...(tipo && !multipart && exemplo ? { tipoDoCorpo: tipo, corpo: exemplo } : {}),
      ...(multipart ? { aviso: `Envia arquivo (multipart/form-data): esta tela e o api call não montam esse corpo. ${escreve ? AVISO : ''}`.trim() } : escreve ? { aviso: AVISO } : {}),
    });
  }
}

writeFileSync(new URL('../../src/fluig/api-catalogo-antigo.ts', import.meta.url), `import type { EntradaDaApi } from './api-catalogo.js';

/**
 * GERADO por scripts/gerar-catalogo-antigo.ts a partir da documentação antiga do Fluig (https://api.fluig.com/old/), a API REST
 * pública, sob \`${BASE}\` (o prefixo é nosso: as páginas listam o caminho sem ele). ${entradas.length} operações de ${arquivos.length} recursos.
 * O efeito vem só do método (GET lê, o resto escreve, inclusive o que a documentação chama de consulta mas manda por POST).
 * Os exemplos de corpo são os da documentação, sem os comentários, e podem precisar de ajuste. Nada foi exercitado contra um servidor.
 */
export const CATALOGO_ANTIGO: readonly EntradaDaApi[] = [
${entradas.map((e) => `  ${JSON.stringify(e)},`).join('\n')}
];
`);
console.log(`${entradas.length} operações de ${arquivos.length} recursos`);
