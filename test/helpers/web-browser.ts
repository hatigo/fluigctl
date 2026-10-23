import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

type Prompt = { context: string; message: string; type: string };
type Message = { id?: number; type: string; method?: string; params?: Prompt; result?: unknown; message?: string };

/** Opt-in real Firefox adapter. No browser dependency is installed or downloaded by tests. */
export async function webBrowser(t: TestContext, directory: string, url: string) {
  const profile = join(directory, 'firefox-profile');
  mkdirSync(profile);
  const process = spawn('firefox', ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', '0', 'about:blank'], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...globalThis.process.env, MOZ_HEADLESS: '1' },
  });
  const exited = once(process, 'exit');
  let socket: WebSocket | undefined;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  async function close() {
    socket?.close();
    if (process.exitCode === null) process.kill('SIGTERM');
    await exited;
  }
  t.after(close);
  const address = await new Promise<string>((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Firefox did not start within 15s')), 15_000);
    const data = (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/ws:\/\/127\.0\.0\.1:\d+/);
      if (match) { clearTimeout(timer); resolve(match[0]); }
    };
    process.stdout.on('data', data);
    process.stderr.on('data', data);
    process.once('error', (error) => { clearTimeout(timer); reject(error); });
    process.once('exit', () => { clearTimeout(timer); reject(new Error('Firefox exited during startup')); });
  });
  socket = new WebSocket(address + '/session');
  await once(socket, 'open');
  let sequence = 0;
  const prompts: Prompt[] = [];
  let waitingPrompt: ((prompt: Prompt) => void) | undefined;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(String(data)) as Message;
    if (message.method === 'browsingContext.userPromptOpened' && message.params) {
      if (waitingPrompt) waitingPrompt(message.params); else prompts.push(message.params);
    }
    if (message.id === undefined) return;
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.type === 'error') waiter.reject(new Error(message.message ?? 'Browser protocol error'));
    else waiter.resolve(message.result);
  });
  function command<T = unknown>(method: string, params: object): Promise<T> {
    const id = ++sequence;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Browser command timed out: ${method}`)); }, 20_000);
      pending.set(id, {
        resolve: (result) => { clearTimeout(timer); resolve(result as T); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      socket!.send(JSON.stringify({ id, method, params }));
    });
  }
  const session = await command<{ capabilities: { browserName: string; browserVersion: string } }>('session.new', { capabilities: { alwaysMatch: { unhandledPromptBehavior: 'ignore' } } });
  t.diagnostic(`${session.capabilities.browserName} ${session.capabilities.browserVersion}; synthetic project/config/client only`);
  const { context } = await command<{ context: string }>('browsingContext.create', { type: 'tab' });
  await command('session.subscribe', { events: ['browsingContext.userPromptOpened'] });
  async function evaluate<T = unknown>(expression: string, awaitPromise = false, target = context): Promise<T> {
    const result = await command<{ type: string; result?: { value: T }; exceptionDetails?: { text: string } }>('script.evaluate', { expression, target: { context: target }, awaitPromise });
    if (result.type === 'exception') throw new Error(result.exceptionDetails?.text ?? 'Browser script exception');
    return result.result?.value as T;
  }
  async function waitFor(expression: string, target = context) {
    // A condition barrier, not a sleep. Internal timeout keeps a failed check diagnosable.
    await evaluate(`new Promise((resolve,reject)=>{const ready=()=>(${expression});if(ready())return resolve(true);const observer=new MutationObserver(()=>{if(ready()){clearTimeout(timer);observer.disconnect();resolve(true)}});const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Condition not reached: '+${JSON.stringify(expression)}))},12000);observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true})})`, true, target);
  }
  async function click(selector: string) {
    const point = JSON.parse(await evaluate<string>(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw new Error('Missing click target');el.scrollIntoView({block:'center',inline:'center'});const r=el.getBoundingClientRect();return JSON.stringify({x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)})})()`)) as { x: number; y: number };
    await command('input.performActions', { context, actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', ...point }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
  }
  function fill(id: string, value: string, target = context) {
    return evaluate(`(()=>{const field=document.getElementById(${JSON.stringify(id)});field.value=${JSON.stringify(value)};field.dispatchEvent(new Event('input',{bubbles:true}))})()`, false, target);
  }
  async function key(value: string) {
    await command('input.performActions', { context, actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }] });
  }
  async function confirmAction(action: () => Promise<unknown>, accept = true) {
    // Attach the rejection handler immediately so a missing target cannot be unhandled.
    const done = action().then(() => undefined, (error: unknown) => error);
    const prompt = prompts.shift() ?? await new Promise<Prompt>((resolve, reject) => {
      const timer = setTimeout(() => { waitingPrompt = undefined; reject(new Error('Expected confirmation did not appear')); }, 10_000);
      waitingPrompt = (value) => { clearTimeout(timer); waitingPrompt = undefined; resolve(value); };
    });
    await command('browsingContext.handleUserPrompt', { context: prompt.context, accept });
    const error = await done;
    if (error) throw error;
    return prompt;
  }
  const viewport = (width: number, height: number) => command('browsingContext.setViewport', { context, viewport: { width, height } });
  async function screenshot(name: string) {
    const destination = globalThis.process.env['FLUIGCTL_WEB_SCREENSHOTS'];
    if (!destination) return;
    mkdirSync(destination, { recursive: true });
    const image = await command<{ data: string }>('browsingContext.captureScreenshot', { context });
    writeFileSync(join(destination, name + '.png'), Buffer.from(image.data, 'base64'));
  }
  await viewport(1440, 1000);
  await command('browsingContext.navigate', { context, url, wait: 'complete' });
  return { context, command, evaluate, waitFor, click, fill, key, confirmAction, viewport, screenshot, close };
}
