import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { webBrowser } from './helpers/web-browser.js';

test('persistent workbench shell, explicit connection labels, memory-only theme and independent panels', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 180_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-workbench-'));
  const root = join(home, 'project');
  const configFile = join(home, 'config/servers.json');
  mkdirSync(join(root, 'datasets'), { recursive: true });
  mkdirSync(join(home, 'config'));
  const passwordEnv = `FIXTURE_${randomBytes(8).toString('hex').toUpperCase()}`;
  const server = { host: 'example.invalid', port: 443, ssl: true, username: 'synthetic-user', companyId: 1, userCode: 'fixture', passwordEnv };
  writeFileSync(configFile, JSON.stringify({ version: 1, servers: { fixture: server } }), { mode: 0o600 });
  writeFileSync(join(home, 'config/env'), `export ${passwordEnv}='synthetic-password'\n`, { mode: 0o600 });
  writeFileSync(join(root, 'datasets/dsTheme.js'), 'const local = "theme";\nsecond();\n');
  const remote = 'const local = "remote";\nsecond();\n';
  const app = await startWebApp(root, { servers: { configFile }, catalog: { datasets: {
    list: async () => ['dsTheme'],
    load: async () => ({ tipo: 'CUSTOM', impl: remote, description: 'synthetic description' }),
  } } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | undefined;
  t.after(async () => {
    await browser?.close();
    await app.close();
    rmSync(home, { recursive: true, force: true });
  });
  browser = await webBrowser(t, home, app.url);
  const b = browser;
  const field = (id: string, property: string) => b.evaluate(`document.getElementById(${JSON.stringify(id)})[${JSON.stringify(property)}]`);
  const installFetchCounter = () => b.evaluate('window.__workbenchCalls=0;window.__workbenchFetch=window.fetch;window.fetch=(...args)=>{window.__workbenchCalls++;return window.__workbenchFetch(...args)}');
  const restoreFetch = () => b.evaluate('window.fetch=window.__workbenchFetch');

  await b.waitFor('document.querySelector("#files button")');
  await t.test('activities keep their IDs and roles; project and Fluig are named explicitly', async () => {
    assert.equal(await b.evaluate('document.querySelectorAll(".workspace-nav [role=tab]").length'), 13);
    assert.equal(await b.evaluate('[...document.querySelectorAll(".workspace-nav [role=tab]")].map((tab) => tab.textContent.replace(/\\s+/g, " ").trim()).join("|")'), 'Arquivos|Integrações|Consulta SQL|Qualidade|Solicitações|Log do servidor|Integrações lentas|Comparar servidores|Rodar dataset|Publicar mudanças|Pendentes|Atividade|Conexões');
    assert.equal(await b.evaluate('document.querySelector("#project-tab").getAttribute("aria-controls")'), 'project-panel');
    assert.equal(await b.evaluate('document.querySelector("#rm-tab").getAttribute("aria-controls")'), 'rm-panel');
    assert.equal(await b.evaluate('document.querySelector("#servers-tab").getAttribute("aria-controls")'), 'servers-panel');
    assert.equal(await b.evaluate('document.querySelector("#context-project").closest("label").textContent.includes("Workspace")'), true);
    assert.equal(await b.evaluate('document.querySelector("#catalog-server").closest("label").textContent.includes("Conexão Fluig")'), true);
    assert.equal(await field('project-name', 'textContent'), 'project');
    for (const id of ['project-panel', 'rm-panel', 'servers-panel', 'dataset-review', 'code-diff', 'confirmation-dialog', 'diagram-frame', 'files']) {
      assert.equal(await b.evaluate(`Boolean(document.getElementById(${JSON.stringify(id)}))`), true, id);
    }
  });

  await t.test('theme is accessible, applies to controls, diff and modal, and resets on reload because it is memory-only', async () => {
    const openConfirmation = async () => {
      if (await b.evaluate('document.querySelector("#context-folder-form").hidden')) await b.click('#context-open');
      await b.fill('context-folder', root);
      await b.click('#context-folder-submit');
      await b.waitFor('document.querySelector("#confirmation-dialog").open');
    };
    const closeConfirmation = async () => {
      await b.click('#confirmation-cancel');
      await b.waitFor('!document.querySelector("#confirmation-dialog").open');
    };
    assert.equal(await field('theme-toggle', 'ariaPressed'), 'false');
    assert.equal(await b.evaluate('document.documentElement.dataset.theme'), 'light');
    const lightBody = await b.evaluate('getComputedStyle(document.documentElement).backgroundColor');
    await openConfirmation();
    const lightDialog = await b.evaluate('getComputedStyle(document.querySelector("#confirmation-dialog")).backgroundColor');
    await closeConfirmation();
    await b.click('#theme-toggle');
    assert.equal(await field('theme-toggle', 'ariaPressed'), 'true');
    assert.equal(await b.evaluate('document.documentElement.dataset.theme'), 'dark');
    assert.notEqual(await b.evaluate('getComputedStyle(document.documentElement).backgroundColor'), lightBody);
    await openConfirmation();
    assert.notEqual(await b.evaluate('getComputedStyle(document.querySelector("#confirmation-dialog")).backgroundColor'), lightDialog);
    await closeConfirmation();
    await b.screenshot('workbench-dark-shell');
    await b.reload();
    await b.waitFor('document.querySelector("#files button")');
    assert.equal(await field('theme-toggle', 'ariaPressed'), 'false');
    assert.equal(await b.evaluate('document.documentElement.dataset.theme'), 'light');
  });

  await t.test('theme, context and sidebar toggles never make network requests', async () => {
    await installFetchCounter();
    await b.click('#theme-toggle');
    await b.click('#context-toggle');
    await b.click('#context-toggle');
    await b.click('#sidebar-toggle');
    await b.click('#sidebar-toggle');
    assert.equal(await b.evaluate('window.__workbenchCalls'), 0);
    await restoreFetch();
  });

  await t.test('wide layout starts with accessible context and explorer panels that can be toggled independently', async () => {
    assert.equal(await b.evaluate('document.querySelector("#context-summary").hidden'), false);
    assert.equal(await field('context-toggle', 'ariaExpanded'), 'true');
    assert.equal(await b.evaluate('document.querySelector("#project-sidebar").hidden'), false);
    assert.equal(await field('sidebar-toggle', 'ariaExpanded'), 'true');
    await b.click('#context-toggle');
    assert.equal(await b.evaluate('document.querySelector("#context-summary").hidden'), true);
    assert.equal(await field('context-toggle', 'ariaExpanded'), 'false');
    assert.equal(await b.evaluate('document.querySelector("#project-sidebar").hidden'), false);
    await b.click('#context-toggle');
    assert.equal(await b.evaluate('document.querySelector("#context-summary").hidden'), false);
  });

  await t.test('narrow initial layout collapses both panels; each control opens its own panel without horizontal overflow', async () => {
    await b.viewport(390, 844);
    await b.reload();
    await b.waitFor('document.querySelector("#files button")');
    assert.equal(await b.evaluate('document.querySelector("#context-summary").hidden'), true);
    assert.equal(await field('context-toggle', 'ariaExpanded'), 'false');
    assert.equal(await b.evaluate('document.querySelector("#project-sidebar").hidden'), true);
    assert.equal(await field('sidebar-toggle', 'ariaExpanded'), 'false');
    assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await b.click('#sidebar-toggle');
    assert.equal(await b.evaluate('document.querySelector("#project-sidebar").hidden'), false);
    assert.equal(await field('sidebar-toggle', 'ariaExpanded'), 'true');
    assert.equal(await b.evaluate('document.querySelector("#context-summary").hidden'), true);
    assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await b.click('#context-toggle');
    assert.equal(await b.evaluate('document.querySelector("#context-summary").hidden'), false);
    assert.equal(await field('context-toggle', 'ariaExpanded'), 'true');
    assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await b.screenshot('workbench-mobile-panels');
    await b.viewport(1440, 1000);
  });

  await t.test('context summary shows the real local project and Fluig connection; RM remains an independent caution', async () => {
    await b.evaluate('[...document.querySelectorAll("#files button")].find((button) => button.textContent.includes("datasets")).click()');
    await b.waitFor('document.querySelector(\'[data-file="datasets/dsTheme.js"]\')');
    await b.click('[data-file="datasets/dsTheme.js"]');
    await b.waitFor('document.querySelector("#content").textContent.includes("theme")');
    await b.waitFor('!document.getElementById("file-lint").hidden');
    assert.match(await b.evaluate<string>('document.getElementById("file-lint-resumo").textContent'), /^Conferência de código: \d+ erro\(s\), \d+ aviso\(s\) neste arquivo$/);
    assert.match(await b.evaluate<string>('document.getElementById("file-lint-lista").textContent'), /linha 1 · /);
    assert.equal(await b.evaluate('document.querySelector("#summary-project-name").textContent'), 'project');
    assert.match(await b.evaluate<string>('document.querySelector("#summary-project-path").textContent'), /project$/);
    assert.equal(await b.evaluate('document.querySelector("#summary-fluig-name").textContent'), 'Sem conexão · trabalho local');
    assert.equal(await b.evaluate('document.querySelector("#summary-rm").hidden'), false, 'a Conexão RM mora no Contexto, em qualquer área');
    await b.evaluate('(()=>{const f=document.querySelector("#catalog-server");f.value="fixture";f.dispatchEvent(new Event("change",{bubbles:true}))})()');
    await b.waitFor('!document.querySelector("#catalog-server").disabled && document.querySelector("#summary-fluig-name").textContent === "fixture"');
    assert.match(await b.evaluate<string>('document.querySelector("#summary-fluig-address").textContent'), /example\.invalid/);
    assert.equal(await b.evaluate('document.querySelector("#summary-fluig-badge").textContent'), 'Não marcado como produção');
    const summaryText = await b.evaluate<string>('document.querySelector("#context-summary").textContent');
    assert.equal(summaryText.includes('synthetic-password'), false);
    assert.equal(summaryText.includes(passwordEnv), false);
    await b.click('#compare-dataset');
    // U3 makes the remote read explicit: entering comparison must not query.
    await b.waitFor('!document.querySelector("#dataset-comparison").hidden && !document.querySelector("#catalog-query").disabled');
    await b.click('#catalog-query');
    await b.waitFor('!document.querySelector("#code-diff").hidden && !document.querySelector("#catalog-query").disabled');
    const lightDiff = await b.evaluate('getComputedStyle(document.querySelector("#code-diff .diff-lines")).backgroundColor');
    await b.click('#theme-toggle');
    assert.notEqual(await b.evaluate('getComputedStyle(document.querySelector("#code-diff .diff-lines")).backgroundColor'), lightDiff);
    await b.click('#comparison-close');
    await b.click('#rm-tab');
    await b.waitFor('!document.querySelector("#rm-panel").hidden');
    assert.equal(await b.evaluate('document.querySelector("#summary-rm").hidden'), false);
    assert.equal(await b.evaluate('document.querySelector("#summary-fluig-name").textContent'), 'fixture');
    assert.match(await b.evaluate<string>('document.querySelector("#summary-rm-note").textContent'), /independente da Conexão Fluig/);
    await b.click('#project-tab');
    assert.equal(await b.evaluate('document.querySelector("#content").textContent').then((value) => String(value).includes('theme')), true);
    assert.equal(await b.evaluate('document.querySelector("#summary-rm").hidden'), false);
    assert.equal(await b.evaluate('document.getElementById("summary-open-connections").hidden'), false);
    await b.click('#servers-tab');
    await b.waitFor('!document.querySelector("#servers-panel").hidden');
    assert.equal(await b.evaluate('document.getElementById("summary-open-connections").hidden'), true, 'já em Conexões, o atalho some');
    await b.click('#project-tab');
  });

  await t.test('switching activities and panels preserves the open file and an unsaved connection draft', async () => {
    await b.click('#servers-tab');
    await b.waitFor('!document.querySelector("#server-new").disabled');
    await b.click('#server-new');
    await b.fill('server-name', 'workbench-draft');
    await b.click('#project-tab');
    assert.equal(await b.evaluate('document.querySelector("#content").textContent').then((value) => String(value).includes('theme')), true);
    await b.click('#context-toggle');
    await b.click('#context-toggle');
    await b.click('#servers-tab');
    assert.equal(await field('server-name', 'value'), 'workbench-draft');
    assert.equal(await b.evaluate('document.querySelector("#server-draft").hidden'), false);
    await installFetchCounter();
    await b.click('#project-tab');
    await b.click('#servers-tab');
    assert.equal(await b.evaluate('window.__workbenchCalls'), 0);
    await restoreFetch();
  });

  await t.test('vertical activity tablist keeps focus and selection in sync with Up/Down', async () => {
    await b.click('#project-tab');
    await b.evaluate('document.querySelector("#project-tab").focus()');
    await b.key('\uE015');
    await b.waitFor('document.activeElement.id === "rm-tab" && !document.querySelector("#rm-panel").hidden');
    assert.equal(await b.evaluate('document.activeElement.id'), 'rm-tab');
    assert.equal(await field('rm-tab', 'ariaSelected'), 'true');
    await b.key('\uE013');
    assert.equal(await b.evaluate('document.activeElement.id'), 'project-tab');
    assert.equal(await field('project-tab', 'ariaSelected'), 'true');
  });
});
