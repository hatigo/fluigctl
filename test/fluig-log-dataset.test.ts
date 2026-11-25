import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { caminhoDoDatasetLog, versaoDoScriptLog } from '../src/fluig/logs.js';

const script = readFileSync(caminhoDoDatasetLog(), 'utf8');

/** Um servidor de mentira: o JVM com um server.log em memória, que anota o que o script abre. */
function ambiente(opcoes: { arquivo?: Buffer | undefined; pasta?: string | null; usuario?: string | null; admin?: boolean | string; grupos?: string[] } = {}) {
  const abertos: string[] = [];
  const conteudo = opcoes.arquivo;
  const pasta = opcoes.pasta === undefined ? '/fluig/log' : opcoes.pasta;
  const usuarioAtual = opcoes.usuario === undefined ? 'admin' : opcoes.usuario;
  const ehAdmin = opcoes.admin === undefined ? true : opcoes.admin;
  const grupos = opcoes.grupos ?? [];
  const linhas: unknown[][] = [], colunas: string[] = [];
  const contexto = {
    log: { info: () => undefined, error: () => undefined },
    getValue: (k: string) => (k === 'WKUser' ? usuarioAtual : null),
    ConstraintType: { MUST: 1 },
    DatasetFactory: {
      createConstraint: (fieldName: string, initialValue: string, finalValue: string, type: number) => ({ fieldName, initialValue, finalValue, type }),
      getDataset: (nome: string, _fields: unknown, constraints: Array<{ fieldName: string; initialValue: string }>) => {
        if (nome === 'colleague') {
          const id = constraints.find((c) => c.fieldName === 'colleaguePK.colleagueId')?.initialValue;
          if (!id || id !== usuarioAtual) return { rowsCount: 0, getValue: () => null };
          return { rowsCount: 1, getValue: (_i: number, c: string) => (c === 'adminUser' ? ehAdmin : null) };
        }
        if (nome === 'colleagueGroup') {
          const g = constraints.find((c) => c.fieldName === 'colleagueGroupPK.groupId')?.initialValue;
          return { rowsCount: g && grupos.includes(g) ? 1 : 0, getValue: () => null };
        }
        return { rowsCount: 0, getValue: () => null };
      },
    },
    DatasetBuilder: { newDataset: () => ({ addColumn: (c: string) => colunas.push(c), addRow: (r: unknown[]) => linhas.push(r) }) },
    java: {
      lang: {
        System: { getProperty: (nome: string) => (nome === 'jboss.server.log.dir' ? pasta : null) },
        Byte: { TYPE: 'byte' },
        reflect: { Array: { newInstance: (_t: string, n: number) => Buffer.alloc(n) } },
        String: function (bytes: Buffer, de: number, quantos: number, charset: string) { assert.equal(charset, 'UTF-8'); const t = bytes.subarray(de, de + quantos).toString('utf8'); return { toString: () => t }; },
      },
      io: {
        File: function (dir: string, nome: string) { const caminho = `${dir}/${nome}`; return { isFile: () => conteudo !== undefined, getPath: () => caminho }; },
        RandomAccessFile: function (arquivo: { getPath: () => string }, modo: string) {
          abertos.push(`${arquivo.getPath()} ${modo}`);
          let posicao = 0;
          return { length: () => conteudo!.length, seek: (p: number) => { posicao = p; }, readFully: (b: Buffer) => { conteudo!.copy(b, 0, posicao, posicao + b.length); }, close: () => abertos.push('close') };
        },
      },
    },
  };
  runInNewContext(script, contexto);
  const consultar = (restricoes: Record<string, string> = {}) => {
    linhas.length = 0; colunas.length = 0;
    const constraints = Object.entries(restricoes).map(([fieldName, initialValue]) => ({ fieldName, initialValue }));
    (contexto as unknown as { createDataset: (f: unknown, c: unknown, s: unknown) => unknown }).createDataset(null, constraints, null);
    const todas = JSON.parse(JSON.stringify(linhas)) as string[][];
    return { colunas: JSON.parse(JSON.stringify(colunas)) as string[], todas, meta: todas.find((l) => l[0] === 'META'), log: todas.filter((l) => l[0] === 'LOG').map((l) => l[6]!) };
  };
  return { abertos, consultar };
}

const agora = (menosMin = 0): string => {
  const d = new Date(Date.now() - menosMin * 60000), p = (n: number, t = 2) => String(n).padStart(t, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())},123`;
};
const arq = (...linhas: string[]) => Buffer.from(linhas.join('\n') + '\n', 'utf8');

test('o script é ES5 puro e ASCII, e a versão dele é a que o fluigctl espera', () => {
  const semComentarios = script.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/mg, '');
  for (const [nome, re] of [['arrow', /=>/], ['let', /\blet\b/], ['const', /\bconst\b/], ['template', /`/], ['forEach', /\.forEach\(/], ['spread', /\.\.\./]] as const) {
    assert.ok(!re.test(semComentarios.replace(/'[^'\n]*'|"[^"\n]*"/g, '""')), `usa ${nome}`);
  }
  assert.ok(!/[^\x00-\x7f]/.test(script), 'comentários e textos do servidor em ASCII');
  assert.equal(versaoDoScriptLog(script), '2');
  assert.match(script, /Controle de acesso:.*adminUser.*fluigctl/is, 'o cabeçalho documenta o controle de acesso');
});

test('OPERACAO=VERSAO devolve só a versão, sem abrir arquivo', () => {
  const a = ambiente({ arquivo: arq('x'), usuario: null, admin: false });
  const r = a.consultar({ OPERACAO: 'versao' });
  assert.deepEqual(r.colunas, ['VERSAO']);
  assert.deepEqual(r.todas, [['2']]);
  assert.deepEqual(a.abertos, []);
});

test('controle de acesso: libera administrador ou membro do grupo fluigctl e bloqueia o resto antes de abrir o log', () => {
  const comum = ambiente({ arquivo: arq(`${agora()} INFO  [x] (t) segredo`), usuario: 'maria', admin: false, grupos: [] });
  const negado = comum.consultar();
  assert.deepEqual(negado.colunas, ['STATUS', 'MESSAGE']);
  assert.match(String(negado.todas[0]![1]), /Acesso negado para o usuario maria/);
  assert.deepEqual(comum.abertos, [], 'não abriu o server.log');

  const semUser = ambiente({ arquivo: arq(`${agora()} INFO  [x] (t) segredo`), usuario: '', admin: false });
  const negadoSemUser = semUser.consultar();
  assert.deepEqual(negadoSemUser.colunas, ['STATUS', 'MESSAGE']);
  assert.match(String(negadoSemUser.todas[0]![1]), /WKUser vazio/);
  assert.deepEqual(semUser.abertos, []);

  const grupo = ambiente({ arquivo: arq(`${agora()} INFO  [x] (t) ok`), usuario: 'operador', admin: false, grupos: ['fluigctl'] });
  const okGrupo = grupo.consultar();
  assert.equal(okGrupo.log.length, 1);
  assert.deepEqual(grupo.abertos, ['/fluig/log/server.log r', 'close']);
});

test('lê só o server.log da pasta de logs, em modo leitura, e fecha o arquivo; nenhum caminho vem de fora', () => {
  const a = ambiente({ arquivo: arq(`${agora()} INFO  [x] (t) um`) });
  const r = a.consultar({ ARQUIVO: '../../etc/passwd', CAMINHO: '/etc/passwd', PASTA: '/etc' });
  assert.deepEqual(a.abertos, ['/fluig/log/server.log r', 'close']);
  assert.deepEqual(r.colunas, ['TIPO', 'POSICAO', 'TAMANHO', 'ROTACIONADO', 'PULADO', 'ARQUIVO', 'TEXTO']);
  assert.equal(r.meta![5], '/fluig/log/server.log');
});

test('uma entrada é a linha com data mais as linhas de continuação; as últimas LINHAS ficam', () => {
  const a = ambiente({ arquivo: arq(`${agora()} INFO  [a] (t) primeira`, `${agora()} ERROR [b] (t) boom`, 'java.lang.Exception: boom', '\tat x.y(Z.java:1)', `${agora()} INFO  [c] (t) terceira`) });
  const r = a.consultar();
  assert.equal(r.log.length, 3);
  assert.match(r.log[1]!, /boom\njava\.lang\.Exception: boom\n\tat x\.y\(Z\.java:1\)$/);
  assert.deepEqual(a.consultar({ LINHAS: '1' }).log.map((e) => e.endsWith('terceira')), [true]);
});

test('NIVEL: o nível pedido e acima; GREP sem diferenciar maiúsculas, também dentro da pilha', () => {
  const a = ambiente({ arquivo: arq(`${agora()} DEBUG [a] (t) d`, `${agora()} INFO  [a] (t) i`, `${agora()} WARN  [a] (t) w`, `${agora()} ERROR [a] (t) e`, 'Caused by: NullPointerException', `${agora()} FATAL [a] (t) f`) });
  assert.deepEqual(a.consultar({ NIVEL: 'warn' }).log.map((e) => e.split(' ')[2]), ['WARN', 'ERROR', 'FATAL']);
  assert.deepEqual(a.consultar({ NIVEL: 'ERROR' }).log.length, 2);
  assert.equal(a.consultar({ GREP: 'nullpointer' }).log.length, 1, 'acha o texto da pilha e devolve a entrada inteira');
  assert.deepEqual(a.consultar({ GREP: '[A-Z]+' }).log, [], 'o GREP é texto, não regex');
  const erro = a.consultar({ NIVEL: 'BANANA' });
  assert.deepEqual(erro.colunas, ['STATUS', 'MESSAGE']);
  assert.match(erro.todas[0]![1]!, /NIVEL deve ser/);
});

test('DESDE_MIN: só as entradas dos últimos N minutos', () => {
  const a = ambiente({ arquivo: arq(`${agora(90)} INFO  [a] (t) velha`, `${agora(20)} INFO  [a] (t) media`, `${agora(1)} INFO  [a] (t) nova`) });
  assert.deepEqual(a.consultar({ DESDE_MIN: '5' }).log.map((e) => e.split(' ').pop()), ['nova']);
  assert.deepEqual(a.consultar({ DESDE_MIN: '30' }).log.map((e) => e.split(' ').pop()), ['media', 'nova']);
});

test('A_PARTIR_DE: devolve só o que veio depois, e a linha que ainda está sendo escrita fica para a próxima', () => {
  const l1 = `${agora()} INFO  [a] (t) um`, l2 = `${agora()} INFO  [a] (t) dois`;
  const completo = arq(l1, l2);
  const a = ambiente({ arquivo: completo });
  const primeira = a.consultar();
  assert.equal(primeira.meta![1], String(completo.length));
  const parcial = Buffer.concat([completo, Buffer.from(`${agora()} INFO  [a] (t) tre`)]);
  const b = ambiente({ arquivo: parcial });
  const r = b.consultar({ A_PARTIR_DE: primeira.meta![1]! });
  assert.deepEqual(r.log, [], 'sem quebra de linha no fim, não consome');
  assert.equal(r.meta![1], String(completo.length), 'a posição não anda além da última linha inteira');
  const c = ambiente({ arquivo: Buffer.concat([parcial, Buffer.from('s\n')]) });
  const r2 = c.consultar({ A_PARTIR_DE: primeira.meta![1]! });
  assert.equal(r2.log.length, 1);
  assert.match(r2.log[0]!, /\(t\) tres$/);
});

test('arquivo menor que a posição anterior: foi trocado (rotação) e a leitura recomeça', () => {
  const a = ambiente({ arquivo: arq(`${agora()} INFO  [a] (t) novo`) });
  const r = a.consultar({ A_PARTIR_DE: '99999' });
  assert.equal(r.meta![3], '1');
  assert.equal(r.log.length, 1);
});

test('arquivo de mais de 4 MB: lê só o fim, descarta a primeira linha cortada e diz quantos bytes pulou', () => {
  const linha = `${agora()} INFO  [a] (t) ${'x'.repeat(70)}\n`;
  const total = Math.ceil((5 * 1024 * 1024) / linha.length);
  const grande = Buffer.from(linha.repeat(total) + `${agora()} ERROR [a] (t) final\n`, 'utf8');
  const a = ambiente({ arquivo: grande });
  const primeira = a.consultar({ LINHAS: '5000' });
  assert.ok(Number(primeira.meta![2]) > 4 * 1024 * 1024);
  assert.ok(primeira.log.length > 0 && primeira.log.length <= 5000);
  assert.ok(primeira.log.every((e) => /^\d{4}-\d{2}-\d{2} /.test(e)), 'nenhuma entrada cortada no começo');
  assert.match(primeira.log[primeira.log.length - 1]!, /ERROR \[a\] \(t\) final$/);
  const salto = a.consultar({ A_PARTIR_DE: '0' });
  assert.ok(Number(salto.meta![4]) > 0, 'PULADO > 0');
});

test('falhas viram uma linha STATUS=ERROR, nunca uma exceção', () => {
  for (const [a, texto] of [[ambiente({ pasta: null, arquivo: arq('x') }), /pasta de logs/], [ambiente({ arquivo: undefined }), /Nao achei o server\.log/]] as const) {
    const r = a.consultar();
    assert.deepEqual(r.colunas, ['STATUS', 'MESSAGE']);
    assert.equal(r.todas[0]![0], 'ERROR');
    assert.match(r.todas[0]![1]!, texto);
  }
});

test('o texto de uma entrada gigante é cortado', () => {
  const a = ambiente({ arquivo: arq(`${agora()} ERROR [a] (t) ${'y'.repeat(30000)}`) });
  const e = a.consultar().log[0]!;
  assert.ok(e.length < 20100);
  assert.match(e, /\[\.\.\. cortado\]$/);
});

test('log com fim de linha do Windows (CRLF): as entradas saem sem o retorno de carro', () => {
  const a = ambiente({ arquivo: Buffer.from(`${agora()} INFO  [a] (t) um\r\njava.lang.Exception\r\n\tat x\r\n${agora()} INFO  [a] (t) dois\r\n`) });
  const r = a.consultar();
  assert.equal(r.log.length, 2);
  assert.ok(r.log.every((e) => !e.includes('\r')));
  assert.match(r.log[0]!, /um\njava\.lang\.Exception\n\tat x$/);
});
