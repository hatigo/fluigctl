import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

/** Opt-in installed Brave, private profile and CDP. Never installs a browser. */
export async function braveBrowser(t: TestContext, directory: string, url: string) {
  const profile = join(directory, 'brave-profile');
  mkdirSync(profile);
  const child = spawn('brave', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', 'about:blank'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  let socket: WebSocket | undefined;
  async function close() { socket?.close(); if (child.exitCode === null) child.kill('SIGTERM'); await exited; }
  t.after(close);
  const address = await new Promise<string>((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Brave did not start within 15s')), 15000);
    child.stderr.on('data', (data: Buffer) => {
      output += data.toString();
      const match = output.match(/ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+/);
      if (match) { clearTimeout(timer); resolve(match[0]); }
    });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', () => { clearTimeout(timer); reject(new Error('Brave exited during startup')); });
  });
  socket = new WebSocket(address);
  await once(socket, 'open');
  let sequence = 0, sessionId = '';
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const prompts: string[] = [];
  let acceptingReload = false, pageLoaded: (() => void) | undefined;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(String(data)) as { id?: number; method?: string; params?: { message: string; type?: string }; result?: unknown; error?: { message: string } };
    if (message.method === 'Page.javascriptDialogOpening' && message.params) {
      prompts.push(message.params.message);
      if (acceptingReload && message.params.type === 'beforeunload') void command('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    }
    if (message.method === 'Page.loadEventFired') pageLoaded?.();
    if (message.id === undefined) return;
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message)); else waiter.resolve(message.result);
  });
  function command<T = unknown>(method: string, params: object = {}, target = sessionId): Promise<T> {
    const id = ++sequence;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Brave command timed out: ${method}`)); }, 20000);
      pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value as T); }, reject: (error) => { clearTimeout(timer); reject(error); } });
      socket!.send(JSON.stringify({ id, method, params, ...(target ? { sessionId: target } : {}) }));
    });
  }
  const version = await command<{ product: string }>('Browser.getVersion');
  t.diagnostic(`${version.product}; installed Brave, synthetic config/client only`);
  const target = await command<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
  const attached = await command<{ sessionId: string }>('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  sessionId = attached.sessionId;
  await command('Page.enable'); await command('Runtime.enable');
  async function evaluate<T = unknown>(expression: string, awaitPromise = false): Promise<T> {
    const result = await command<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description: string } } }>('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  async function waitFor(expression: string) {
    await evaluate(`new Promise((resolve,reject)=>{const ready=()=>(${expression});if(ready())return resolve(true);const observer=new MutationObserver(()=>{if(ready()){clearTimeout(timer);observer.disconnect();resolve(true)}});const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Condition not reached: '+${JSON.stringify(expression)}))},12000);observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true})})`, true);
  }
  async function click(selector: string) {
    const point = JSON.parse(await evaluate<string>(`(async()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw new Error('Missing click target');el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const r=el.getBoundingClientRect();const point={x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};if(!el.contains(document.elementFromPoint(point.x,point.y)))throw new Error('Click target obscured: '+${JSON.stringify(selector)});return JSON.stringify(point)})()`, true)) as { x: number; y: number };
    await command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await command('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
    await command('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
  }
  async function key(value: string) {
    const keys: Record<string, [string, number]> = { '\uE010': ['End', 35], '\uE011': ['Home', 36], '\uE012': ['ArrowLeft', 37], '\uE013': ['ArrowUp', 38], '\uE014': ['ArrowRight', 39], '\uE015': ['ArrowDown', 40], '\uE007': ['Enter', 13], '\uE004': ['Tab', 9], '\uE00C': ['Escape', 27] };
    const entry = keys[value];
    if (!entry) throw new Error('Unsupported test key');
    const [key, windowsVirtualKeyCode] = entry;
    await command('Input.dispatchKeyEvent', { type: key === 'Enter' ? 'keyDown' : 'rawKeyDown', key, windowsVirtualKeyCode, ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
    await command('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode });
  }
  async function confirmAction(action: () => Promise<unknown>, accept = true) {
    await action();
    await waitFor('document.querySelector("#confirmation-dialog")?.open');
    const message = await evaluate<string>('document.querySelector("#confirmation-dialog").textContent');
    await click(accept ? '#confirmation-accept' : '#confirmation-cancel');
    return { message };
  }
  async function reload() {
    acceptingReload = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loaded = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Brave reload timed out')), 15000);
      pageLoaded = resolve;
    });
    try { await Promise.all([command('Page.reload'), loaded]); }
    finally { clearTimeout(timer); pageLoaded = undefined; acceptingReload = false; }
  }
  const viewport = (width: number, height: number) => command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  async function screenshot(name: string) {
    const directory = process.env['FLUIGCTL_WEB_SCREENSHOTS'];
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    const result = await command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(directory, name + '.png'), Buffer.from(result.data, 'base64'));
  }
  await viewport(1440, 1000);
  await command('Page.navigate', { url });
  await waitFor('document.readyState === "complete" && document.querySelector("#project-tab")');
  return { evaluate, waitFor, click, key, confirmAction, nativePrompts: () => [...prompts], reload, viewport, screenshot, close };
}
