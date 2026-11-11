import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { lerArquivoSentenca } from '../src/rm/sentenca.js';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

const ARQUIVO = '-- codigo: 00.RUN\n-- titulo: Execução de teste\n-- param: PAR_N System.Int32\n-- campo: N System.Int32\n-- campo: TEXTO System.String\n\nSELECT :PAR_N AS N, \'x\' AS TEXTO\n';

test('RM browser: executar a sentença mostra a tabela e baixa CSV e JSON; produção mostra só o comando', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 120_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rm-run-ui-')), root = join(home, 'project'), config = join(home, 'config');
  mkdirSync(join(root, 'sentencas'), { recursive: true }); mkdirSync(config);
  writeFileSync(join(root, 'sentencas/00.RUN.sql'), ARQUIVO);
  const server = { url: 'https://alpha.invalid/wsDataServer', username: 'fake-user', passwordEnv: 'RUN_UI_A' };
  writeFileSync(join(config, 'rm.json'), JSON.stringify({ version: 1, rms: { alpha: server, production: { ...server, passwordEnv: 'RUN_UI_P', url: 'https://production.invalid/wsDataServer', prod: true } } }), { mode: 0o600 });
  writeFileSync(join(config, 'env'), "export RUN_UI_A='fake'\nexport RUN_UI_P='fake'\n", { mode: 0o600 });
  const execucoes: unknown[] = [];
  const app = await startWebApp(root, { servers: { configFile: join(config, 'servers.json') }, rm: {
    servers: { directory: config, probe: async () => ({ ok: true, consultas: 0 }) },
    sentences: { backupDirectory: join(home, 'backups'), client: () => ({
      listar: async () => [],
      ler: async () => ({ sentenca: lerArquivoSentenca(ARQUIVO), xml: '<x/>' }),
      executar: async (coligada, aplicacao, codigo, parametros) => {
        execucoes.push({ coligada, aplicacao, codigo, parametros });
        return { colunas: ['N', 'TEXTO'], linhas: [{ N: 7, TEXTO: '=cmd' }, { N: 8, TEXTO: 'a;b' }], tempoMs: 5 };
      },
      gravar: async () => '0;T;00.RUN',
    }) },
  } });
  const b = await webBrowser(t, home, app.url);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const select = (name: string) => b.evaluate(`(()=>{const f=document.querySelector('#rmf-server');f.value=${JSON.stringify(name)};f.dispatchEvent(new Event('change'))})()`);
  const abrir = async () => {
    await b.waitFor('document.querySelector("#rmf-locals [data-code=\\"00.RUN\\"]") && !document.querySelector("#rmf-server").disabled');
    await b.click('#rmf-locals [data-code="00.RUN"]');
    await b.waitFor('!document.querySelector("#rmf-detail").hidden && document.querySelector("#rmf-source").getAttribute("aria-busy") === "false"');
  };
  await b.waitFor('!document.querySelector("#context-project").disabled'); await b.click('#rm-tab');
  await b.waitFor('!document.querySelector("#rmf-server").disabled && document.querySelector("#rmf-locals button")');

  await t.test('sem RM selecionado não há bloco de execução', async () => {
    await abrir();
    assert.equal(await b.evaluate('document.querySelector("#rmf-run").hidden'), true);
  });

  await t.test('executa com o parâmetro digitado, mostra a tabela e baixa CSV (com ; e proteção de fórmula) e JSON', async () => {
    await select('alpha');
    await b.waitFor('!document.querySelector("#rmf-server").disabled && document.querySelector("#rmf-server").value === "alpha"');
    await abrir();
    await b.waitFor('!document.querySelector("#rmf-run").hidden');
    assert.equal(await b.evaluate('document.querySelectorAll("#rmf-run-params input").length'), 1);
    await b.evaluate('window.__baixados=[];URL.createObjectURL=(blob)=>{window.__baixados.push(blob);return "blob:teste"};HTMLAnchorElement.prototype.click=function(){window.__nomes=(window.__nomes||[]).concat(this.download)}');
    await b.evaluate('(()=>{const i=document.querySelector("#rmf-run-params input");i.value="7";i.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await b.click('#rmf-run-execute');
    await b.waitFor('!document.querySelector("#rmf-run-result").hidden');
    assert.deepEqual(execucoes, [{ coligada: 0, aplicacao: 'T', codigo: '00.RUN', parametros: [{ nome: 'PAR_N', valor: '7' }] }]);
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#rmf-run-table th")].map(e=>e.textContent))')), ['N', 'TEXTO']);
    assert.deepEqual(JSON.parse(await b.evaluate<string>('JSON.stringify([...document.querySelectorAll("#rmf-run-table tbody tr")].map(r=>[...r.children].map(c=>c.textContent).join("|")))')), ['7|=cmd', '8|a;b']);
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-run-summary").textContent'), /^2 linha\(s\) em \d+ ms/);

    await b.click('#rmf-run-csv');
    const csv = await b.evaluate<string>('window.__baixados[0].text()', true);
    assert.equal(csv, 'N;TEXTO\r\n7;\'=cmd\r\n8;"a;b"\r\n', 'Blob.text() descarta o BOM ao decodificar');
    assert.equal(await b.evaluate<string>('window.__baixados[0].arrayBuffer().then(a=>[...new Uint8Array(a).slice(0,3)].join(","))', true), '239,187,191', 'o arquivo começa com a marca UTF-8');
    await b.click('#rmf-run-json');
    assert.deepEqual(JSON.parse(await b.evaluate<string>('window.__baixados[1].text()', true)), [{ N: 7, TEXTO: '=cmd' }, { N: 8, TEXTO: 'a;b' }]);
    const nomes = JSON.parse(await b.evaluate<string>('JSON.stringify(window.__nomes)')) as string[];
    assert.match(nomes[0]!, /^00\.RUN-\d{8}-\d{6}\.csv$/);
    assert.match(nomes[1]!, /\.json$/);
    await b.click('#rmf-run-xlsx');
    assert.equal(await b.evaluate<string>('window.__baixados[2].arrayBuffer().then(a=>[...new Uint8Array(a).slice(0,4)].join(","))', true), '80,75,3,4', 'o arquivo é um zip (PK)');
    assert.match(await b.evaluate<string>('window.__baixados[2].text()', true), /<t xml:space="preserve">=cmd<\/t>/);
    assert.match(JSON.parse(await b.evaluate<string>('JSON.stringify(window.__nomes)'))[2], /^00\.RUN-\d{8}-\d{6}\.xlsx$/);
  });

  await t.test('em produção só aparece o comando do terminal, sem formulário', async () => {
    await select('production');
    await b.waitFor('!document.querySelector("#rmf-server").disabled && document.querySelector("#rmf-server").value === "production"');
    await abrir();
    await b.waitFor('!document.querySelector("#rmf-run").hidden');
    assert.equal(await b.evaluate('document.querySelector("#rmf-run-form").hidden'), true);
    assert.match(await b.evaluate<string>('document.querySelector("#rmf-run-command").textContent'), /^fluigctl sentence run '00\.RUN' --rm 'production' --coligada 0 --application 'T' --param PAR_N=VALOR$/);
    assert.equal(execucoes.length, 1, 'nada foi executado em produção');
  });
});
