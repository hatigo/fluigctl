import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { ErroFluigctl } from '../errors.js';
import { loadRmConfig, resolveRm, resolveRmPassword } from '../rm/config.js';
import { executarSqlLivreRm } from '../rm/consulta-livre.js';
import { criarClienteRm } from '../rm/dataserver.js';
import { paraCsv, paraJson, paraTexto } from '../rm/tabela.js';

export const USO_SQL = `  fluigctl sql run --rm <nome> (--query "SELECT ..." | --file consulta.sql) [--limit N] [--json|--csv [--sep ;]]
      executa um SELECT livre no RM e mostra as linhas. O RM só executa sentenças gravadas, então o fluigctl
      grava o SQL numa sentença de trabalho (ZZ.FLCTL.<6 letras>, uma por pessoa e máquina) e a executa.
      Por isso não roda em RM de produção; para produção grave uma sentença e use sentence run`;

export async function comandoSql(argv: string[]): Promise<void> {
  const [sub, ...resto] = argv;
  if (sub !== 'run') throw new ErroFluigctl(`uso: fluigctl sql run --rm <nome> (--query "..." | --file arq.sql)\n\n${USO_SQL}`, 2);
  const { values } = parseArgs({
    args: resto,
    allowPositionals: false,
    options: {
      rm: { type: 'string' }, query: { type: 'string' }, file: { type: 'string' }, limit: { type: 'string' },
      json: { type: 'boolean', default: false }, csv: { type: 'boolean', default: false }, sep: { type: 'string' },
    },
  });
  if (!values.rm) throw new ErroFluigctl('informe --rm <nome>', 2);
  if ((values.query === undefined) === (values.file === undefined)) throw new ErroFluigctl('informe o SQL com --query ou com --file (um dos dois)', 2);
  if (values.json && values.csv) throw new ErroFluigctl('use --json ou --csv, não os dois', 2);
  if (values.sep !== undefined && (!values.csv || values.sep.length !== 1)) throw new ErroFluigctl('--sep vale só com --csv e é um caractere', 2);
  const limite = values.limit === undefined ? undefined : Number(values.limit);
  if (limite !== undefined && (!Number.isInteger(limite) || limite < 1)) throw new ErroFluigctl('--limit precisa ser um inteiro positivo', 2);
  let sql = values.query;
  if (values.file !== undefined) {
    try { sql = readFileSync(values.file, 'utf8'); } catch { throw new ErroFluigctl(`não consegui ler ${values.file}`, 6); }
  }
  const rm = resolveRm(loadRmConfig(), values.rm);
  const r = await executarSqlLivreRm({ rm, cliente: criarClienteRm(rm, resolveRmPassword(rm)), sql: sql! });
  const tabela = { colunas: r.colunas, linhas: limite === undefined ? r.linhas : r.linhas.slice(0, limite) };
  process.stdout.write(values.json ? paraJson(tabela) : values.csv ? paraCsv(tabela, values.sep === undefined ? {} : { separador: values.sep }) : paraTexto(tabela));
  console.error(`${r.linhas.length} linha(s)${tabela.linhas.length < r.linhas.length ? `, mostrando ${tabela.linhas.length}` : ''} em ${Math.round(r.tempoMs)} ms · ${rm.url} · sentença de trabalho ${r.codigo}`);
}
