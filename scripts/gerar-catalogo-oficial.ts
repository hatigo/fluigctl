import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Gera `src/fluig/api-catalogo-oficial.ts` a partir dos `swagger.json` que o Fluig publica em https://api.fluig.com/latest.
 *
 * Uso: node dist/scripts/gerar-catalogo-oficial.js <pasta>
 *   A pasta tem `cards.json` (https://api.fluig.com/latest/assets/data/cards.json) e, para cada grupo habilitado, o
 *   `<grupo>.json` (https://api.fluig.com/latest/<grupo>/swagger-ui/swagger.json), onde <grupo> é o começo do `link` do card.
 * Só lê arquivos; a saída é reproduzível, então rodar de novo com os mesmos arquivos não muda nada.
 */
type Json = { [k: string]: unknown };
const pasta = process.argv[2];
if (!pasta) { console.error('uso: gerar-catalogo-oficial <pasta com cards.json e os <grupo>.json>'); process.exit(2); }

const ler = (arquivo: string): Json => JSON.parse(readFileSync(join(pasta, arquivo), 'utf8')) as Json;
const cards = (ler('cards.json')['items'] as Array<{ enable: boolean; title: string; link: string }>).filter((c) => c.enable);
const METODOS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const AVISO = 'Em produção só o terminal faz esta escrita, com a senha digitada.';
const corta = (t: string, n: number): string => { const s = t.replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const slug = (t: string): string => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function exemplo(esquema: unknown, defs: Json, fundo = 0): unknown {
  if (!esquema || typeof esquema !== 'object' || fundo > 4) return null;
  const s = esquema as Json;
  if (typeof s['$ref'] === 'string') return exemplo(defs[s['$ref'].replace('#/definitions/', '')], defs, fundo + 1);
  if (s['example'] !== undefined) return s['example'];
  if (Array.isArray(s['enum']) && s['enum'].length > 0) return s['enum'][0];
  if (s['type'] === 'array') return [exemplo(s['items'], defs, fundo + 1)];
  if (s['type'] === 'object' || s['properties']) {
    const o: Json = {};
    for (const [k, v] of Object.entries((s['properties'] ?? {}) as Json)) o[k] = exemplo(v, defs, fundo + 1);
    return o;
  }
  if (s['type'] === 'integer' || s['type'] === 'number') return 0;
  if (s['type'] === 'boolean') return false;
  return '';
}

const entradas: Json[] = [];
const usados = new Set<string>();
for (const card of cards) {
  const arquivo = `${card.link.replace(/^\.\//, '').split('/')[0]}.json`;
  const doc = ler(arquivo);
  const defs = (doc['definitions'] ?? {}) as Json;
  const base = String(doc['basePath'] ?? '');
  const consumeDoc = (doc['consumes'] as string[] | undefined)?.[0];
  for (const [rota, ops] of Object.entries((doc['paths'] ?? {}) as Json)) {
    const op = ops as Json;
    for (const m of METODOS) {
      const o = op[m] as Json | undefined;
      if (!o) continue;
      const params = [...((op['parameters'] as Json[] | undefined) ?? []), ...((o['parameters'] as Json[] | undefined) ?? [])];
      const query = params.filter((p) => p['in'] === 'query').map((p) => {
        const e = Array.isArray(p['enum']) ? (p['enum'] as unknown[]).join(' | ') : '';
        const nota = [corta(String(p['description'] ?? ''), 160), p['required'] === true ? 'obrigatório' : '', e ? `valores: ${e}` : ''].filter(Boolean).join(' · ');
        const ex = (p['enum'] as unknown[] | undefined)?.[0] ?? p['default'] ?? p['example'];
        return { nome: String(p['name']), descricao: nota || String(p['type'] ?? ''), ...(ex !== undefined ? { exemplo: String(ex) } : {}) };
      });
      const corpo = params.find((p) => p['in'] === 'body');
      const multipart = params.some((p) => p['in'] === 'formData');
      const tipo = ((o['consumes'] as string[] | undefined)?.[0] ?? consumeDoc ?? 'application/json').split(';')[0]!.trim();
      const sumario = corta(String(o['summary'] ?? o['operationId'] ?? `${m} ${rota}`), 120);
      const ruim = m === 'get' ? undefined : AVISO;
      let id = `${slug(card.title)}-${slug(String(o['operationId'] ?? `${m}-${rota}`))}`;
      for (let i = 2; usados.has(id); i++) id = `${id.replace(/-\d+$/, '')}-${i}`;
      usados.add(id);
      entradas.push({
        id, grupo: card.title, nome: sumario, metodo: m.toUpperCase(),
        caminho: base + rota,
        descricao: corta(String(o['description'] || o['summary'] || ''), 400) || sumario,
        efeito: m === 'get' ? 'leitura' : 'escrita', fonte: 'documentacao',
        ...(query.length ? { query } : {}),
        ...(corpo && !multipart ? { tipoDoCorpo: tipo, corpo: JSON.stringify(exemplo(corpo['schema'], defs), null, 2) } : {}),
        ...(multipart ? { aviso: `Envia arquivo (multipart/form-data): esta tela e o api call não montam esse corpo. ${ruim ?? ''}`.trim() } : ruim ? { aviso: ruim } : {}),
      });
    }
  }
}

const linhas = entradas.map((e) => `  ${JSON.stringify(e)},`).join('\n');
writeFileSync(new URL('../../src/fluig/api-catalogo-oficial.ts', import.meta.url), `import type { EntradaDaApi } from './api-catalogo.js';

/**
 * GERADO por scripts/gerar-catalogo-oficial.ts a partir dos swagger.json de https://api.fluig.com/latest (não edite à mão).
 * ${entradas.length} operações de ${cards.length} grupos. O efeito vem só do método: GET lê, o resto escreve (o que a documentação
 * chama de "consulta" mas manda por POST também conta como escrita aqui, o lado seguro). Nada disto foi exercitado contra um servidor.
 */
export const CATALOGO_OFICIAL: readonly EntradaDaApi[] = [
${linhas}
];
`);
console.log(`${entradas.length} operações de ${cards.length} grupos`);
