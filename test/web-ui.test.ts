import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startWebApp } from '../src/web/server.js';
import { lerDiagrama } from '../src/push/diagram/modelo.js';
import { webBrowser } from './helpers/web-browser.js';

test('local UI/UX in real Firefox, without real servers or credentials', { skip: process.env['FLUIGCTL_WEB_BROWSER'] !== '1', timeout: 180_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'web-ui-'));
  const root = join(home, 'project'), configFile = join(home, 'config/servers.json');
  mkdirSync(join(root, 'datasets'), { recursive: true });
  mkdirSync(join(root, 'workflow/diagrams'), { recursive: true });
  mkdirSync(join(root, 'workflow/scripts'));
  const diagram = join(root, 'workflow/diagrams/flow.process');
  copyFileSync(new URL('./fixtures/diagrams/processoTeste.process', import.meta.url), diagram);
  writeFileSync(join(root, 'datasets/hello.js'), 'const message = "<script>window.executed = true</script>";');
  writeFileSync(join(root, 'binary.js'), Buffer.from([0, 1, 2]));
  writeFileSync(join(root, 'bad.process'), '<broken>');
  writeFileSync(join(root, '.env'), 'SYNTHETIC_SECRET=never-expose');
  const secret = 'synthetic-ui-password';
  let probes = 0, deny = false, pause = false, release: (() => void) | undefined;
  const app = await startWebApp(root, { diagramStateDirectory: join(home, 'diagram-state'), servers: {
    configFile,
    probe: async (_server, password) => {
      probes++;
      assert.equal(password, secret);
      if (deny) throw new Error(secret);
      if (pause) await new Promise<void>((resolve) => { release = resolve; });
      return { pingOk: true, companyId: 17, userCode: 'browser-user', divergencias: [] };
    },
  } });
  let browser: Awaited<ReturnType<typeof webBrowser>> | undefined;
  t.after(async () => {
    release?.();
    await browser?.close();
    await app.close();
    rmSync(home, { recursive: true, force: true });
  });
  browser = await webBrowser(t, home, app.url);
  const b = browser;
  const ui = (id: string, property: string) => b.evaluate(`document.getElementById(${JSON.stringify(id)})[${JSON.stringify(property)}]`);
  const submit = () => b.click('#server-save');
  const saveDone = () => b.waitFor('document.querySelector("#servers-status").dataset.tone === "success" && document.querySelector("#server-form").getAttribute("aria-busy") === "false"');

  await t.test('distinct work areas, keyboard tabs and lazy configuration access', async () => {
    await b.waitFor('document.querySelector("#files button")');
    assert.equal(await b.evaluate('location.hash'), '');
    assert.equal(await b.evaluate('document.querySelector(".brand strong").textContent'), 'fluigctl');
    assert.equal(await b.evaluate('Boolean(document.querySelector(".brand-mark"))'), false);
    assert.equal(await ui('project-tab', 'ariaSelected'), 'true');
    assert.equal(await ui('servers-panel', 'hidden'), true);
    assert.equal(await ui('file-state', 'hidden'), false);
    assert.equal(await ui('code', 'hidden'), true);
    assert.equal(await b.evaluate('document.querySelector("#files").textContent.includes(".env")'), false);
    await b.evaluate('document.querySelector("#project-tab").focus()');
    await b.key('\uE014'); // ArrowRight: RM is now the next top-level area.
    assert.equal(await b.evaluate('document.activeElement.id'), 'rm-tab');
    assert.equal(await ui('rm-panel', 'hidden'), false);
    assert.equal(probes, 0);
    await b.key('\uE014'); // The SQL console sits between RM and Connections; it reads only local dictionary files.
    assert.equal(await b.evaluate('document.activeElement.id'), 'sql-tab');
    assert.equal(await ui('sql-panel', 'hidden'), false);
    assert.equal(probes, 0);
    await b.key('\uE014'); // Qualidade: só lê o projeto.
    assert.equal(await b.evaluate('document.activeElement.id'), 'qualidade-tab');
    assert.equal(await ui('qualidade-panel', 'hidden'), false);
    assert.equal(probes, 0);
    await b.key('\uE014'); // Simulador: só lê o projeto local.
    assert.equal(await b.evaluate('document.activeElement.id'), 'sim-tab');
    assert.equal(await ui('sim-panel', 'hidden'), false);
    assert.equal(probes, 0);
    await b.key('\uE014'); // Solicitações: só lê servidores cadastrados, e só quando você pede.
    assert.equal(await b.evaluate('document.activeElement.id'), 'suporte-tab');
    assert.equal(await ui('suporte-panel', 'hidden'), false);
    assert.equal(probes, 0);
    for (const [id, painel] of [['servidor-log-tab', 'servidor-log-panel'], ['servidor-lentas-tab', 'servidor-lentas-panel'], ['servidor-comparar-tab', 'servidor-comparar-panel'], ['servidor-dataset-tab', 'servidor-dataset-panel'], ['apis-tab', 'apis-panel'], ['apisrm-tab', 'apisrm-panel'], ['mudancas-tab', 'mudancas-panel'], ['pendentes-tab', 'pendentes-panel'], ['atividade-tab', 'atividade-panel']] as const) {
      await b.key('\uE014'); // Servidor: log, integrações lentas e comparação, uma área cada; só leem quando você pede.
      assert.equal(await b.evaluate('document.activeElement.id'), id);
      assert.equal(await ui(painel, 'hidden'), false);
      assert.equal(probes, 0);
    }
    await b.key('\uE014');
    await b.waitFor('document.querySelector("#servers-status").textContent.includes("Cadastro carregado")');
    assert.equal(await b.evaluate('document.activeElement.id'), 'servers-tab');
    assert.equal(await ui('servers-tab', 'ariaSelected'), 'true');
    assert.equal(await ui('server-new', 'disabled'), false);
    assert.equal(existsSync(configFile), false);
    assert.equal(probes, 0);
    await b.key('\uE011'); // Home.
    assert.equal(await b.evaluate('document.activeElement.id'), 'project-tab');
    await b.screenshot('project-empty');
  });

  await t.test('read-only source, explicit unavailable/error states and expanded folders survive refresh', async () => {
    await b.evaluate('[...document.querySelectorAll("#files button")].find(b=>b.textContent.includes("datasets")).click()');
    await b.waitFor(`document.querySelector('[data-file="datasets/hello.js"]')`);
    await b.click('[data-file="datasets/hello.js"]');
    await b.waitFor('document.querySelector("#content").textContent.includes("window.executed")');
    assert.equal(await b.evaluate('Boolean(window.executed)'), false);
    assert.equal(await ui('file-name', 'textContent'), 'hello.js');
    assert.equal(await ui('file-path', 'textContent'), 'datasets/hello.js');
    assert.equal(await ui('code', 'hidden'), false);
    await b.click('#refresh');
    await b.waitFor(`document.querySelector('[data-file="datasets/hello.js"][aria-current=true]')`);
    await b.screenshot('project-code');
    await b.click('[data-file="binary.js"]');
    await b.waitFor('document.querySelector("#file-state").dataset.kind === "unsupported"');
    assert.equal(await ui('code', 'hidden'), true);
    await b.click('[data-file="bad.process"]');
    await b.waitFor('document.querySelector("#file-state").dataset.kind === "error"');
    assert.equal(await b.evaluate('document.querySelector("#status").dataset.tone'), 'error');
    await b.screenshot('project-error');
  });

  await t.test('server form confirmations, clear feedback, password clearing and draft retention', async () => {
    await b.click('#servers-tab');
    await b.click('#server-new');
    assert.equal(await b.evaluate('document.activeElement.id'), 'server-name');
    assert.equal(await b.evaluate('document.querySelector("#server-form").checkValidity()'), false);
    await b.fill('server-name', 'ui-fixture');
    await b.fill('server-host', 'example.invalid');
    await b.fill('server-username', 'browser-login');
    await b.fill('server-password', secret);
    await b.click('#server-prod');
    assert.equal(await ui('server-draft', 'hidden'), false);
    assert.equal(await b.evaluate('document.querySelector("#server-password-env").placeholder'), 'FLUIG_UI_FIXTURE_PASSWORD');
    await b.click('#project-tab');
    await b.click('#servers-tab');
    assert.equal(await ui('server-host', 'value'), 'example.invalid');
    assert.equal(await ui('server-password', 'value'), secret);
    const cancelled = await b.confirmAction(() => b.click('#server-test'), false);
    assert.ok(cancelled.message.includes('https://example.invalid:443'));
    assert.ok(cancelled.message.includes('PRODUÇÃO'));
    assert.ok(!cancelled.message.includes(secret));
    assert.equal(await ui('server-password', 'value'), secret);
    assert.equal(probes, 0);
    await b.click('#server-test'); await b.waitFor('document.querySelector("#confirmation-dialog").open');
    await b.fill('server-host', 'changed-while-modal.invalid');
    await b.click('#confirmation-accept');
    await b.waitFor('!document.querySelector("#confirmation-dialog").open');
    assert.equal(probes, 0); assert.equal(await ui('server-password', 'value'), secret);
    await b.fill('server-host', 'example.invalid');
    assert.deepEqual(b.nativePrompts(), []);
    deny = true;
    await b.confirmAction(() => b.click('#server-test'));
    await b.waitFor('document.querySelector("#servers-status").dataset.tone === "error"');
    assert.equal(existsSync(configFile), false);
    assert.equal(await ui('server-password', 'value'), '');
    assert.equal(await ui('server-host', 'value'), 'example.invalid');
    assert.equal(await b.evaluate(`document.body.textContent.includes(${JSON.stringify(secret)})`), false);
    assert.equal(await ui('server-new', 'disabled'), false);
    await b.screenshot('servers-validation-error');
    deny = false;
    await b.fill('server-password', secret);
    await b.confirmAction(() => b.click('#server-test'));
    await b.waitFor('document.querySelector("#servers-status").dataset.tone === "success"');
    assert.equal(existsSync(configFile), false);
    assert.ok(String(await ui('servers-status', 'textContent')).includes('Redigite'));
  });

  await t.test('active save survives work-area changes; successful write refreshes only metadata', async () => {
    await b.fill('server-password', secret);
    pause = true;
    await b.confirmAction(submit);
    await b.waitFor('document.querySelector("#server-fields").disabled');
    assert.equal(await ui('server-new', 'disabled'), true);
    assert.equal(await ui('servers-refresh', 'disabled'), true);
    assert.equal(await b.evaluate('document.querySelector("#server-save").dataset.loading'), 'true');
    await b.click('#project-tab');
    await b.click('#servers-tab');
    assert.equal(await ui('server-fields', 'disabled'), true);
    assert.equal(await ui('server-name', 'value'), 'ui-fixture');
    const before = probes;
    await b.evaluate('document.querySelector("#server-save").click();document.querySelector("#server-new").click()');
    assert.equal(probes, before);
    assert.ok(release);
    release(); pause = false;
    await saveDone();
    assert.equal(await b.evaluate('document.querySelector("#server-save").dataset.loading'), 'false');
    assert.equal(await ui('server-form', 'hidden'), true);
    assert.equal(await b.evaluate('document.querySelectorAll("#servers-list button").length'), 1);
    assert.equal(await ui('server-count', 'textContent'), '1');
    assert.equal(await ui('server-new', 'disabled'), false);
    const config = JSON.parse(readFileSync(configFile, 'utf8')) as { servers: Record<string, { prod: boolean }> };
    assert.equal(config.servers['ui-fixture']?.prod, true);
    await b.click('#servers-list button');
    assert.equal(await ui('server-name', 'readOnly'), true);
    assert.equal(await ui('server-prod', 'disabled'), true);
    assert.equal(await b.evaluate('document.querySelector("#servers-list button").getAttribute("aria-pressed")'), 'true');
    await b.screenshot('servers-edit');
  });

  await t.test('acknowledged save plus failed metadata read offers recovery without retrying the write', async () => {
    await b.fill('server-host', 'updated.invalid');
    await b.evaluate(`(()=>{const original=window.fetch;window.fetch=(...args)=>{if(args[0]==='/api/servers'){window.fetch=original;return Promise.reject(new Error('synthetic metadata failure'))}return original(...args)}})()`);
    const before = probes;
    await b.confirmAction(submit);
    await saveDone();
    assert.equal(probes, before + 1);
    assert.ok(String(await ui('servers-status', 'textContent')).includes('não repita a gravação'));
    assert.equal(await ui('servers-recovery', 'hidden'), false);
    assert.equal(await ui('server-new', 'disabled'), true);
    assert.equal(await b.evaluate('document.querySelectorAll("#servers-list button").length'), 0);
    await b.click('#servers-recovery');
    await b.waitFor('document.querySelector("#servers-status").textContent.includes("Cadastro carregado")');
    assert.equal(probes, before + 1);
    await b.click('#servers-list button');
    assert.equal(await ui('server-host', 'value'), 'updated.invalid');
  });

  await t.test('accurate dirty state, cancel/confirm discard, stale conflict and slow refresh', async () => {
    await b.fill('server-host', 'draft.invalid');
    assert.equal(await ui('server-draft', 'hidden'), false);
    assert.equal(await b.evaluate('(()=>{const e=new Event("beforeunload",{cancelable:true});dispatchEvent(e);return e.defaultPrevented})()'), true);
    await b.fill('server-host', 'updated.invalid');
    assert.equal(await ui('server-draft', 'hidden'), true);
    assert.equal(await b.evaluate('(()=>{const e=new Event("beforeunload",{cancelable:true});dispatchEvent(e);return e.defaultPrevented})()'), false);
    await b.fill('server-host', 'draft.invalid');
    await b.confirmAction(() => b.click('#server-cancel'), false);
    assert.equal(await ui('server-form', 'hidden'), false);
    await b.confirmAction(() => b.click('#servers-refresh'), false);
    assert.equal(await ui('server-host', 'value'), 'draft.invalid');
    writeFileSync(configFile, readFileSync(configFile, 'utf8') + ' ');
    const before = probes;
    await b.confirmAction(submit);
    await b.waitFor('document.querySelector("#servers-status").textContent.includes("Rascunho preservado")');
    assert.equal(probes, before);
    assert.equal(await ui('server-host', 'value'), 'draft.invalid');
    await b.screenshot('servers-conflict');
    await b.confirmAction(() => b.click('#servers-recovery'), false);
    await b.evaluate(`(()=>{const original=window.fetch;window.fetch=(...args)=>args[0]==='/api/servers'?new Promise(resolve=>{window.releaseCatalog=()=>{window.fetch=original;resolve(original(...args))}}):original(...args)})()`);
    await b.confirmAction(() => b.click('#servers-recovery'));
    await b.waitFor('document.querySelector("#server-fields").disabled');
    assert.equal(await ui('server-new', 'disabled'), true);
    await b.evaluate('window.releaseCatalog();delete window.releaseCatalog');
    await b.waitFor('document.querySelector("#server-form").hidden');
    await b.click('#servers-list button');
    assert.equal(await ui('server-host', 'value'), 'updated.invalid');
    await b.fill('server-host', 'discard.invalid');
    await b.confirmAction(() => b.click('#server-cancel'));
    assert.equal(await ui('server-form', 'hidden'), true);
    assert.equal(await b.evaluate('document.activeElement.id'), 'server-new');
    assert.equal(await ui('server-tab-state', 'textContent'), '');
  });

  await t.test('lost save acknowledgement is reported as uncertain and recovery never retries the write', async () => {
    await b.click('#servers-list button');
    for (const phase of ['headers', 'body']) {
      const host = `uncertain-${phase}.invalid`;
      await b.fill('server-host', host);
      await b.evaluate(`(()=>{const original=window.fetch;window.fetch=(...args)=>{if(args[0]==='/api/servers/save'){window.fetch=original;return original(...args).then(response=>{void response.body.cancel();if(${JSON.stringify(phase)}==='headers')throw new Error('synthetic lost acknowledgement');return {ok:response.ok,status:response.status,json:()=>Promise.reject(new TypeError('synthetic truncated body'))}})}return original(...args)}})()`);
      const before = probes;
      await b.confirmAction(submit);
      await b.waitFor('document.querySelector("#server-fields").disabled === false');
      assert.ok(String(await ui('servers-status', 'textContent')).includes('pode ser incerto'), `lost ${phase}`);
      assert.equal(probes, before + 1);
      assert.equal(await ui('server-form', 'hidden'), false);
      assert.equal(await ui('server-draft', 'hidden'), false);
      assert.equal(await ui('servers-recovery', 'hidden'), false);
      const current = JSON.parse(readFileSync(configFile, 'utf8')) as { servers: Record<string, { host: string }> };
      assert.equal(current.servers['ui-fixture']?.host, host);
      await b.screenshot(`servers-uncertain-${phase}`);
      await b.confirmAction(() => b.click('#servers-recovery'));
      await b.waitFor('document.querySelector("#server-form").hidden && !document.querySelector("#servers-refresh").disabled');
      assert.equal(probes, before + 1);
      await b.click('#servers-list button');
      assert.equal(await ui('server-host', 'value'), host);
    }
  });

  await t.test('mobile and narrow layouts keep controls reachable without horizontal page overflow', async () => {
    await b.click('#servers-list button');
    for (const width of [390, 320]) {
      await b.viewport(width, 844);
      assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `server viewport ${width}`);
      await b.screenshot(`servers-mobile-${width}`);
      await b.click('#project-tab');
      assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `project viewport ${width}`);
      await b.screenshot(`project-mobile-${width}`);
      await b.click('#servers-tab');
    }
    await b.viewport(1440, 1000);
  });

  await t.test('actual diagram editor and its unsaved draft survive switching areas; save and undo still work', async () => {
    await b.click('#project-tab');
    await b.evaluate('[...document.querySelectorAll("#files button")].find(b=>b.textContent.includes("workflow")).click()');
    await b.waitFor('[...document.querySelectorAll("#files button")].find(b=>b.textContent.includes("diagrams"))');
    await b.evaluate('[...document.querySelectorAll("#files button")].find(b=>b.textContent.includes("diagrams")).click()');
    await b.waitFor(`document.querySelector('[data-file="workflow/diagrams/flow.process"]')`);
    await b.click('[data-file="workflow/diagrams/flow.process"]');
    await b.waitFor('!document.querySelector("#diagram-viewer").hidden');
    const tree = await b.command<{ contexts: { children: { context: string }[] }[] }>('browsingContext.getTree', { root: b.context, maxDepth: 1 });
    const child = tree.contexts[0]?.children[0]?.context;
    assert.ok(child);
    await b.waitFor('document.querySelector("#canvas svg .fluig-hit[data-id=task5]")', child);
    await b.evaluate('document.querySelector(".fluig-hit[data-id=task5]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))', false, child);
    await b.waitFor('document.querySelector("#inspector").classList.contains("open")', child);
    await b.evaluate('document.querySelector("#edit-toggle").click()', false, child);
    await b.fill('name-input', 'Rascunho entre áreas', child);
    await b.waitFor('document.querySelector("#project-tab-state").textContent.includes("rascunho")');
    const url = await ui('diagram-frame', 'src');
    const original = readFileSync(diagram, 'utf8');
    await b.click('#servers-tab');
    await b.click('#project-tab');
    assert.equal(await ui('diagram-frame', 'src'), url);
    assert.equal(await b.evaluate('document.querySelector("#name-input").value', false, child), 'Rascunho entre áreas');
    assert.equal(readFileSync(diagram, 'utf8'), original);
    await b.evaluate('document.querySelector("#name-form").requestSubmit()', false, child);
    await b.waitFor('document.querySelector("#element-name").textContent === "Rascunho entre áreas"', child);
    assert.equal(lerDiagrama(readFileSync(diagram, 'utf8')).objetos.find((element) => element.attrs['id'] === 'task5')?.attrs['name'], 'Rascunho entre áreas');
    await b.evaluate('document.querySelector("#undo").click()', false, child);
    await b.waitFor('document.querySelector("#element-name").textContent !== "Rascunho entre áreas"', child);
    assert.equal(readFileSync(diagram, 'utf8'), original);
    await b.waitFor('document.querySelector("#project-tab-state").textContent === ""');
    await b.screenshot('project-diagram');
    await b.viewport(390, 844);
    assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await b.screenshot('diagram-mobile');
  });
});
