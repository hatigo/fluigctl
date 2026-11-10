import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { startPreviewCore } from '../src/form/preview-core.js';

// Integrated harness: executes the ACTUAL emitted control script, frame API,
// frame inspector and frame bootstrap inside VM contexts with a minimal DOM
// shim and a real Node MessageChannel. No inspector logic is mocked.

type Listener = (e: any) => void;

class Bus {
  #map = new Map<string, Set<Listener>>();
  addEventListener(n: string, f: Listener) { let s = this.#map.get(n); if (!s) { s = new Set(); this.#map.set(n, s); } s.add(f); }
  removeEventListener(n: string, f: Listener) { this.#map.get(n)?.delete(f); }
  dispatch(n: string, e: any) { for (const f of [...(this.#map.get(n) ?? [])]) f(e); }
  count(n: string) { return this.#map.get(n)?.size ?? 0; }
}

// Track actual deliveries, including messages posted by another message handler.
// Resolving in a microtask lets the real onmessage handler finish first.
class Deliveries {
  #pending = new Set<Promise<void>>();
  begin() {
    let resolve!: () => void;
    const done = new Promise<void>((r) => { resolve = r; });
    this.#pending.add(done);
    return () => { this.#pending.delete(done); resolve(); };
  }
  async drain() {
    while (this.#pending.size) await Promise.all([...this.#pending]);
  }
}

function extract(html: string, marker: string): string {
  for (const parte of html.split('<script>').slice(1)) {
    const corpo = parte.split('</script>')[0]!;
    if (corpo.includes(marker)) return corpo;
  }
  throw new Error(`script não encontrado: ${marker}`);
}

class TextNode {
  nodeType = 3; parentNode: any = null;
  constructor(public _text: string) {}
  get textContent(): string { return this._text; }
  set textContent(v: string) { this._text = String(v); }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
}

class El {
  nodeType = 1;
  style: any = {};
  children: any[] = [];
  parentNode: El | null = null;
  #listeners = new Map<string, Set<Function>>();
  #attrs = new Map<string, string>();
  #text = '';
  id = ''; className = ''; disabled = false; type = ''; value = ''; src = '';
  constructor(public tagName: string) { this.tagName = tagName.toUpperCase(); }
  get firstChild() { return this.children[0] ?? null; }
  appendChild(c: any) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c: any) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  setAttribute(k: string, v: any) { this.#attrs.set(k, String(v)); if (k === 'id') this.id = String(v); if (k === 'class') this.className = String(v); }
  getAttribute(k: string) { return this.#attrs.has(k) ? this.#attrs.get(k)! : null; }
  hasAttribute(k: string) { return this.#attrs.has(k); }
  addEventListener(n: string, f: Function) { let s = this.#listeners.get(n); if (!s) { s = new Set(); this.#listeners.set(n, s); } s.add(f); }
  removeEventListener(n: string, f: Function) { this.#listeners.get(n)?.delete(f); }
  dispatch(n: string, e: any) { for (const f of [...(this.#listeners.get(n) ?? [])]) f(e); }
  get textContent(): string { return this.#text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.#text = String(v); this.children = []; }
}

class Doc {
  body = new El('body');
  readyState = 'complete';
  documentElement = { clientWidth: 1024, clientHeight: 768 };
  #events = new Map<string, Set<Function>>();
  createElement(tag: string) { return new El(tag); }
  createTextNode(t: any) { return new TextNode(String(t)); }
  getElementById(id: string): any { return this.#find(this.body, id); }
  #find(node: any, id: string): any {
    if (node instanceof El && node.id === id) return node;
    for (const c of node.children ?? []) { const r = this.#find(c, id); if (r) return r; }
    return null;
  }
  querySelector(_sel: string): any { return null; }
  addEventListener(n: string, f: Function) { let s = this.#events.get(n); if (!s) { s = new Set(); this.#events.set(n, s); } s.add(f); }
  removeEventListener(n: string, f: Function) { this.#events.get(n)?.delete(f); }
}

async function open() {
  const dir = mkdtempSync(join(tmpdir(), 'p26-'));
  const sourcePath = join(dir, `${dir.split('/').pop()}.html`);
  writeFileSync(sourcePath, '<html><head></head><body><input name="campo" id="campo1" class="form-control"></body></html>');
  const revision = createHash('sha256').update(readFileSync(sourcePath, 'utf8')).digest('hex');
  const c = await startPreviewCore(dir);
  const closed = { done: false };
  const controlHtml = await (await fetch(c.url)).text();
  const nonce = controlHtml.match(/n=([a-f0-9]+)/)![1]!;
  const generation = controlHtml.match(/[?&]g=([a-f0-9]{32})/)![1]!;
  const frameHtml = await (await fetch(`http://127.0.0.1:${c.port}/frame?n=${nonce}&g=${generation}`)).text();
  const controlScript = controlHtml.match(/<script>([\s\S]*)<\/script>/)![1]!;
  const apiScript = extract(frameHtml, 'window.__fluigPreviewContexto');
  const inspectorScript = extract(frameHtml, "type:'inspect:ready'");
  const bootstrapScript = extract(frameHtml, "type:'hello'");

  const controlDoc = new Doc();
  const controlBus = new Bus();
  const frameBus = new Bus();
  const frameDocBus = new Bus();
  const deliveries = new Deliveries();
  const channels: any[] = [];
  const transferred: { data: any; ports: any[] }[] = [];
  const reloads = { n: 0 };
  let eventSource: any = null;

  class EventSourceFalso { onmessage: (() => void) | null = null; constructor(readonly url: string) { eventSource = this; } }
  class CapturingMessageChannel {
    port1: any; port2: any; closed = false;
    constructor() {
      const ch = new MessageChannel();
      this.port1 = ch.port1; this.port2 = ch.port2;
      for (const [sender, receiver] of [[ch.port1, ch.port2], [ch.port2, ch.port1]] as const) {
        const posted = sender.postMessage.bind(sender);
        const waiting: (() => void)[] = [];
        receiver.addEventListener('message', () => {
          const finish = waiting.shift();
          if (finish) queueMicrotask(finish);
        });
        receiver.start();
        sender.postMessage = ((...args: Parameters<typeof posted>) => {
          const finish = deliveries.begin();
          waiting.push(finish);
          try { posted(...args); } catch (error) { waiting.pop(); finish(); throw error; }
        }) as typeof sender.postMessage;
      }
      const original = ch.port1.close.bind(ch.port1);
      ch.port1.close = () => { this.closed = true; original(); };
      channels.push(this);
    }
  }

  const frameWindow: any = {
    parent: null as any,
    document: {
      readyState: 'complete',
      addEventListener: (n: string, f: Listener) => frameDocBus.addEventListener(n, f),
      removeEventListener: (n: string, f: Listener) => frameDocBus.removeEventListener(n, f),
      querySelector: () => null,
    },
    console: { warn() {}, log() {}, error() {} },
    addEventListener: (n: string, f: Listener) => frameBus.addEventListener(n, f),
    removeEventListener: (n: string, f: Listener) => frameBus.removeEventListener(n, f),
    setTimeout,
  };
  frameWindow.window = frameWindow;
  const parentObj: any = {
    postMessage: (data: any, _origin?: string, ports: any[] = []) => {
      const finish = deliveries.begin();
      queueMicrotask(() => {
        try { controlBus.dispatch('message', { source: frameWindow, data, ports }); }
        finally { finish(); }
      });
    },
  };
  frameWindow.parent = parentObj;
  frameWindow.postMessage = (data: any, _origin: string, ports: any[] = []) => {
    transferred.push({ data, ports });
    frameBus.dispatch('message', { source: parentObj, data, ports });
  };

  const iframe: any = new El('iframe');
  iframe.contentWindow = frameWindow;
  controlDoc.querySelector = (sel: string) => (sel === '#frame' ? iframe : null);

  const controlContext: any = {
    document: controlDoc,
    console: { warn() {}, log() {}, error() {} },
    addEventListener: (n: string, f: Listener) => controlBus.addEventListener(n, f),
    removeEventListener: (n: string, f: Listener) => controlBus.removeEventListener(n, f),
    location: { reload() { reloads.n += 1; } },
    EventSource: EventSourceFalso,
    MessageChannel: CapturingMessageChannel,
    fetch: () => Promise.reject(new Error('sem rede no harness')),
    setTimeout,
  };

  vm.runInNewContext(controlScript, controlContext);

  const inputEl: any = {
    nodeType: 1, tagName: 'INPUT', style: { outline: '0' }, id: 'campo1', className: 'form-control',
    _attrs: new Map<string, string>([['name', 'campo'], ['id', 'campo1'], ['class', 'form-control']]),
    getAttribute(k: string) { return this._attrs.has(k) ? this._attrs.get(k)! : null; },
    hasAttribute(k: string) { return this._attrs.has(k); },
    closest(sel: string) { return sel.includes('input') ? this : null; },
  };

  const button = () => controlDoc.getElementById('fluigctl-inspector-toggle') as any;
  const panel = () => controlDoc.getElementById('fluigctl-inspector-panel') as any;
  const runApi = () => vm.runInNewContext(apiScript, frameWindow);
  const runInspector = () => vm.runInNewContext(inspectorScript, frameWindow);
  const runBootstrap = () => vm.runInNewContext(bootstrapScript, frameWindow);
  const hello = () => controlBus.dispatch('message', { source: frameWindow, data: { v: 1, type: 'hello', nonce } });
  const pagehide = () => controlBus.dispatch('pagehide', {});
  const sseReload = () => { if (eventSource && eventSource.onmessage) eventSource.onmessage(); };
  const clickButton = () => button().dispatch('click', {});
  const frameClick = () => frameDocBus.dispatch('click', { target: inputEl, preventDefault() {}, stopPropagation() {} });
  const readyMessage = (over: Record<string, unknown> = {}) => ({
    v: 1, type: 'inspect:ready', id: `ready-${nonce}`, nonce, revision, generation, ...over,
  });
  const lastChannel = () => channels.at(-1);

  const cleanup = async () => {
    if (!closed.done) {
      closed.done = true;
      for (const ch of channels) { for (const p of [ch.port1, ch.port2]) { try { p.close(); } catch { /* já fechado */ } } }
      await c.close();
    }
  };

  return {
    c, dir, sourcePath, revision, nonce, generation, controlContext, controlDoc,
    controlBus, frameBus, frameDocBus, channels, transferred, reloads,
    button, panel, runApi, runInspector, runBootstrap, hello, pagehide, sseReload,
    clickButton, frameClick, readyMessage, lastChannel, cleanup, frameWindow, inputEl,
    drain: () => deliveries.drain(),
  };
}

// A2: handshake only moves transport to waiting; premature toggle sends no command;
// connect-before-install delivers ready and a valid selection renders.
test('A2 handshake does not activate; premature toggle sends no command; connect-before-install enables on valid ready and renders selection', async () => {
  const h = await open();
  try {
    h.runApi();
    h.runBootstrap();
    await h.drain();
    assert.equal(h.transferred.length, 1, 'hello transfers exactly one port');
    assert.equal(h.button().disabled, true, 'handshake alone must not enable the control');

    const sent: any[] = [];
    const original = h.controlContext.__fluigPreviewControlSend;
    assert.equal(typeof original, 'function', 'control sender installed by handshake');
    h.controlContext.__fluigPreviewControlSend = (m: any) => { sent.push(m); return original(m); };

    h.clickButton();
    await h.drain();
    assert.equal(sent.length, 0, 'premature toggle must send no inspect:mode command');
    assert.equal(h.panel(), null, 'premature toggle must render no panel');

    // Install inspector AFTER the transport connected: onConnected fires immediately.
    h.runInspector();
    await h.drain();
    assert.equal(h.button().disabled, false, 'valid current ready enables the control');

    h.clickButton();
    await h.drain();
    assert.equal(sent.length, 1, 'enabled toggle sends exactly one command');
    assert.equal(sent[0].type, 'inspect:mode');
    h.frameClick();
    await h.drain();
    assert.ok(h.panel(), 'valid selection renders the read-only panel');
    assert.match(h.panel().textContent, /campo/, 'panel contains the observed field name');
  } finally { await h.cleanup(); }
});

// A2: install-before-connect; malformed ready (nonce/generation/revision/id/extra)
// must not enable, only the exact current ready does.
test('A2 install-before-connect rejects malformed ready and enables only on exact current ready', async () => {
  const h = await open();
  try {
    h.runApi();
    h.runInspector();
    h.runBootstrap();
    await h.drain();
    const ch = h.lastChannel();
    assert.ok(ch, 'handshake created a captured channel');
    // The real inspector intentionally sends a valid ready, so start from a fresh
    // instance where auto-ready is prevented by not running the inspector yet.
    // Here we first prove the automatic valid ready enabled it.
    assert.equal(h.button().disabled, false, 'install-before-connect yields ready');

    // A second instance: transport only, inject malformed ready on the frame side.
    await h.cleanup();
    const g = await open();
    try {
      g.runApi();
      g.runBootstrap();
      await g.drain();
      assert.equal(g.button().disabled, true);
      const channel = g.lastChannel();
      const bad = [
        g.readyMessage({ nonce: 'wrong' }),
        g.readyMessage({ generation: '0'.repeat(32) }),
        g.readyMessage({ revision: '0'.repeat(64) }),
        g.readyMessage({ id: 'not-ready' }),
        { ...g.readyMessage(), extra: 1 },
      ];
      for (const m of bad) {
        channel.port2.postMessage(m);
        await g.drain();
        assert.equal(g.button().disabled, true, 'each malformed ready must leave control disabled');
      }
      channel.port2.postMessage(g.readyMessage());
      await g.drain();
      assert.equal(g.button().disabled, false, 'exact current ready enables');
    } finally { await g.cleanup(); }
  } finally { await h.cleanup(); }
});

// A3: pagehide/SSE detach revokes synchronously, closes the old port, removes the
// sender, clears selection and ignores stale callbacks/late hello; a fresh document works.
test('A3 detach revokes synchronously and the revoked document cannot be reactivated', async () => {
  for (const mode of ['pagehide', 'sse'] as const) {
    const h = await open();
    try {
      h.runApi();
      h.runInspector();
      h.runBootstrap();
      await h.drain();
      assert.equal(h.button().disabled, false, `${mode}: ready enables before detach`);
      h.clickButton();
      await h.drain();
      h.frameClick();
      await h.drain();
      assert.ok(h.panel(), `${mode}: panel rendered before detach`);
      const old = h.lastChannel();
      assert.ok(old);
      const oldSender = h.controlContext.__fluigPreviewControlSend;
      const oldCallback = old.port1.onmessage;
      assert.equal(typeof oldSender, 'function');
      assert.equal(typeof oldCallback, 'function');
      const posted: any[] = [];
      const oldPost = old.port1.postMessage.bind(old.port1);
      old.port1.postMessage = (m: any) => { posted.push(m); return oldPost(m); };

      if (mode === 'pagehide') h.pagehide(); else h.sseReload();

      assert.equal(h.button().disabled, true, `${mode}: button disabled synchronously`);
      assert.equal(h.button().textContent, 'Inspecionar', `${mode}: button text reset`);
      assert.equal(h.panel(), null, `${mode}: panel removed`);
      assert.equal(h.controlContext.__fluigPreviewControlSend, undefined, `${mode}: sender removed`);
      assert.equal(old.closed, true, `${mode}: old port closed`);
      if (mode === 'sse') assert.ok(h.reloads.n >= 1, 'sse: document reload requested');

      // Invoke references captured BEFORE detach, not the deleted global or a
      // replacement helper. A closed port alone must not hide a sender attempt.
      oldSender({ v: 1, type: 'inspect:mode', id: 'stale-mode', nonce: h.nonce,
        generation: h.generation, session: 'stale-session', enabled: true });
      assert.equal(posted.length, 0, `${mode}: captured sender must not post after detach`);
      oldCallback.call(old.port1, { data: h.readyMessage() });
      h.clickButton();
      assert.equal(h.button().disabled, true, `${mode}: captured port callback cannot enable`);
      assert.equal(h.button().textContent, 'Inspecionar', `${mode}: stale callback cannot toggle`);
      assert.equal(h.panel(), null, `${mode}: stale callback cannot restore selection`);
      assert.equal(posted.length, 0, `${mode}: revoked toggle sends no command`);

      const before = h.transferred.length;
      h.hello();
      await h.drain();
      assert.equal(h.transferred.length, before, `${mode}: late hello after revoke opens no channel`);
      assert.equal(h.button().disabled, true, `${mode}: late hello cannot enable`);
    } finally { await h.cleanup(); }
  }

  // A fresh control document is the supported reconnection.
  const fresh = await open();
  try {
    fresh.runApi();
    fresh.runInspector();
    fresh.runBootstrap();
    await fresh.drain();
    assert.equal(fresh.button().disabled, false, 'fresh document reaches ready');
    fresh.clickButton();
    await fresh.drain();
    fresh.frameClick();
    await fresh.drain();
    assert.ok(fresh.panel(), 'fresh document renders a valid selection');
  } finally { await fresh.cleanup(); }
});

// A4: the harness path preserves sandbox/CSP, keeps the token and edit routes out of the frame and never writes source by itself.
test('A4 integrated path preserves sandbox, connect-src none, token-gated edit routes and source bytes', async () => {
  const h = await open();
  try {
    h.runApi();
    h.runInspector();
    h.runBootstrap();
    await h.drain();
    const before = readFileSync(h.sourcePath, 'utf8');
    const control = await (await fetch(h.c.url)).text();
    assert.match(control, /sandbox="allow-scripts allow-forms allow-modals"/);
    assert.match(control, /Editar propriedades/);
    for (const path of ['/edit/apply/', '/edit/undo/', '/edit/redo/']) {
      const resp = await fetch(`http://127.0.0.1:${h.c.port}${path}${h.c.token}`, { method: 'POST', body: '{}' });
      assert.equal(resp.status, 403, `${path} without the control Origin must be refused`);
    }
    const frame = await (await fetch(`http://127.0.0.1:${h.c.port}/frame?n=${h.nonce}&g=${h.generation}`)).text();
    assert.match(frame, /connect-src 'none'/);
    assert.ok(!frame.includes(h.c.token), 'frame must not contain the control token');
    assert.ok(!frame.includes('/edit/'), 'frame must not know the edit routes');
    assert.equal(readFileSync(h.sourcePath, 'utf8'), before, 'source bytes unchanged');
  } finally { await h.cleanup(); }
});
