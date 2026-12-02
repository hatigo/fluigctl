import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { comandoServer, type DepsDoServer } from '../src/commands/server-cli.js';
import { ErroFluigctl } from '../src/errors.js';

const SENHA = 's3cr3t-que-nunca-aparece';

/** Uma pasta de configuração descartável e um Fluig falso: só a senha certa entra. */
function ambiente(t: { after(fn: () => void): void }, servidores: Record<string, unknown> = {}) {
  const casa = mkdtempSync(join(tmpdir(), 'fluigctl-senha-'));
  mkdirSync(join(casa, 'fluigctl'), { recursive: true });
  writeFileSync(join(casa, 'fluigctl', 'servers.json'), JSON.stringify({ version: 1, servers: servidores }));
  const antes = { xdg: process.env['XDG_CONFIG_HOME'], vscode: process.env['FLUIGCTL_NO_VSCODE'], pw: process.env['FLUIG_BSM_PROD_PASSWORD'] };
  process.env['XDG_CONFIG_HOME'] = casa;
  process.env['FLUIGCTL_NO_VSCODE'] = '1';
  delete process.env['FLUIG_BSM_PROD_PASSWORD'];
  const log = console.log, err = console.error;
  const saidas: string[] = [];
  console.log = (...p: unknown[]) => { saidas.push(p.join(' ')); };
  console.error = (...p: unknown[]) => { saidas.push(p.join(' ')); };
  t.after(() => {
    console.log = log; console.error = err;
    for (const [k, v] of [['XDG_CONFIG_HOME', antes.xdg], ['FLUIGCTL_NO_VSCODE', antes.vscode], ['FLUIG_BSM_PROD_PASSWORD', antes.pw]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(casa, { recursive: true, force: true });
  });
  const logins: string[] = [];
  const perguntas: string[] = [];
  const deps = (resposta?: string): DepsDoServer => ({
    login: (async (_u: string, _usuario: string, senha: string) => { logins.push(senha); if (senha !== SENHA) throw new ErroFluigctl('login recusado', 4); return 'cookie'; }) as never,
    findUserByLogin: (async () => ({ companyId: 1, userCode: 'ayrton' })) as never,
    perguntarSenha: async (m: string) => { perguntas.push(m); if (resposta === undefined) throw new Error('sem tty'); return resposta; },
  });
  const arquivo = (conteudo: string) => { const p = join(casa, `segredo-${Math.random()}`); writeFileSync(p, conteudo); return p; };
  const env = () => { try { return readFileSync(join(casa, 'fluigctl', 'env'), 'utf8'); } catch { return ''; } };
  const config = () => JSON.parse(readFileSync(join(casa, 'fluigctl', 'servers.json'), 'utf8')) as { servers: Record<string, { passwordCmd?: string; prod?: boolean; userCode?: string }> };
  return { casa, deps, logins, perguntas, arquivo, env, config, saidas };
}

const ADD = ['add', 'bsm-prod', '--host', 'bsm.invalid', '--ssl', '--user', 'ayrton.sales', '--prod'];

test('server add --password-file: faz login, cadastra e guarda a senha no arquivo de senhas (0600), sem Keychain e sem imprimi-la', async (t) => {
  const h = ambiente(t);
  await comandoServer([...ADD, '--password-file', h.arquivo(`${SENHA}\n`)], '', h.deps());
  assert.deepEqual(h.logins, [SENHA], 'a quebra de linha do fim sai');
  assert.deepEqual([h.config().servers['bsm-prod']!.prod, h.config().servers['bsm-prod']!.userCode, h.config().servers['bsm-prod']!.passwordCmd], [true, 'ayrton', undefined]);
  assert.match(h.env(), new RegExp(`FLUIG_BSM_PROD_PASSWORD='?${SENHA}`));
  assert.equal(statSync(join(h.casa, 'fluigctl', 'env')).mode & 0o777, 0o600);
  assert.deepEqual(h.perguntas, [], 'não pergunta quando vem do arquivo');
  assert.ok(!h.saidas.join('\n').includes(SENHA), 'a senha não aparece na saída');
  assert.match(h.saidas.join('\n'), /bsm-prod cadastrado: .*senha em .*env \(FLUIG_BSM_PROD_PASSWORD\) · PRODUÇÃO/);
});

test('server add sem senha guardada pergunta no terminal; sem terminal, diz como passar a senha', async (t) => {
  const h = ambiente(t);
  await comandoServer(ADD, '', h.deps(SENHA));
  assert.deepEqual(h.perguntas, ['Senha de ayrton.sales@bsm.invalid: ']);
  assert.match(h.env(), /FLUIG_BSM_PROD_PASSWORD/);
  const h2 = ambiente(t);
  await assert.rejects(comandoServer(ADD, '', h2.deps()), (e) => e instanceof ErroFluigctl && e.codigo === 4 && /--password-file/.test(e.message));
  assert.deepEqual(Object.keys(h2.config().servers), [], 'nada cadastrado');
});

test('server add com senha errada ou vazia não grava nada; --password-file e --password-cmd juntos são recusados', async (t) => {
  const h = ambiente(t);
  await assert.rejects(comandoServer([...ADD, '--password-file', h.arquivo('errada')], '', h.deps()), /login recusado/);
  assert.deepEqual([Object.keys(h.config().servers), h.env()], [[], '']);
  await assert.rejects(comandoServer([...ADD, '--password-file', h.arquivo('\n')], '', h.deps()), /veio vazia/);
  await assert.rejects(comandoServer([...ADD, '--password-file', join(h.casa, 'nao-existe')], '', h.deps()), /não consegui ler o arquivo de senha/);
  await assert.rejects(comandoServer([...ADD, '--password-file', h.arquivo(SENHA), '--password-cmd', 'echo x'], '', h.deps()), /só um entre --password-file e --password-cmd/);
  assert.deepEqual(h.logins, ['errada']);
});

test('server password troca a senha depois de conferir com login, e tira o comando de senha que a esconderia', async (t) => {
  const srv = { host: 'bsm.invalid', port: 443, ssl: true, username: 'ayrton.sales', companyId: 1, userCode: 'ayrton', passwordEnv: 'FLUIG_BSM_PROD_PASSWORD', passwordCmd: 'security find-generic-password -s fluig-bsm-prod -w', prod: true };
  const h = ambiente(t, { 'bsm-prod': srv });
  await assert.rejects(comandoServer(['password', 'bsm-prod', '--password-file', h.arquivo('errada')], '', h.deps()), /login recusado/);
  assert.deepEqual([h.env(), h.config().servers['bsm-prod']!.passwordCmd], ['', srv.passwordCmd], 'senha errada não mexe em nada');
  await comandoServer(['password', 'bsm-prod'], '', h.deps(SENHA));
  assert.match(h.env(), /FLUIG_BSM_PROD_PASSWORD/);
  assert.equal(h.config().servers['bsm-prod']!.passwordCmd, undefined);
  assert.match(h.saidas.join('\n'), /bsm-prod: senha conferida .* o comando de senha foi removido/);
  await assert.rejects(comandoServer(['password', 'nao-existe'], '', h.deps(SENHA)), /não está cadastrado/);
  await assert.rejects(comandoServer(['password'], '', h.deps(SENHA)), /uso: fluigctl server password/);
});
