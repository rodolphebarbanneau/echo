/* Drives the mock-up in a headless browser with real input: a press and its release are two events, with time
   between them, so what moves under the pointer shows. A check is a file that exports
   `default async (page) => result`.

     node checks/browser.mjs <check.mjs> [address] [width] [height] [scale]

   The page is index.html; ECHO_PAGE names another one (the built page, for one). The browser is Edge or Chrome
   where they are usually installed; BROWSER names another one. */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = resolve(process.env.ECHO_PAGE || join(HERE, '..', 'index.html'));
const SHOTS = join(HERE, 'shots');
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

function browser() {
  const env = process.env, mac = (name) => `/Applications/${name}.app/Contents/MacOS/${name}`;
  const places = {
    win32: [[env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'], [env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'], [env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'], [env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe']].filter(([root]) => root).map((parts) => join(...parts)),
    darwin: [mac('Google Chrome'), mac('Microsoft Edge'), mac('Chromium')],
  }[process.platform] || ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'].map((name) => `/usr/bin/${name}`);
  const found = env.BROWSER || places.find(existsSync);
  if (!found) throw new Error('no browser found: set BROWSER to the path of Edge, Chrome or Chromium');
  return found;
}

async function open(label, hash, width, height, scale) {
  /* The browser picks a free port itself and writes it in its profile, so two of them never meet. */
  const profile = mkdtempSync(join(tmpdir(), 'echo-mockup-')), told = join(profile, 'DevToolsActivePort');
  const proc = spawn(browser(), ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--disable-extensions', '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--window-size=${width},${height}`, 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let n = 0; n < 80 && !target; n += 1) {
    await sleep(150);
    try { target = (await (await fetch(`http://127.0.0.1:${readFileSync(told, 'utf8').split('\n')[0]}/json`, { signal: AbortSignal.timeout(3000) })).json()).find((t) => t.type === 'page' && t.url === 'about:blank'); } catch { /* not up yet */ }
  }
  if (!target) throw new Error('the browser did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.addEventListener('open', ok); ws.addEventListener('error', no); });
  let id = 0;
  const waits = new Map(), errors = [];
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.id && waits.has(d.id)) { waits.get(d.id)(d); waits.delete(d.id); }
  });
  const send = (method, params = {}) => new Promise((ok, no) => { id += 1; const mine = id, late = setTimeout(() => { waits.delete(mine); no(new Error(`${method}: no answer in 20 s`)); }, 20000); waits.set(mine, (d) => { clearTimeout(late); if (d.error) no(new Error(`${method}: ${d.error.message}`)); else ok(d.result); }); ws.send(JSON.stringify({ id: mine, method, params })); });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  await send('Page.navigate', { url: `${pathToFileURL(PAGE)}#${hash}` });
  await sleep(900);
  /* On a busy machine the page may take longer than that: a check starts once every script has run. */
  for (let n = 0; n < 60; n += 1) { const r = await send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }); if (r.result && r.result.value === 'complete') break; await sleep(250); }
  /* Nothing else that the browser opens may take the front: a page behind another stops drawing. */
  await send('Page.bringToFront');
  const page = {
    errors, sleep, send,
    /* The value of an expression in the page. */
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    /* Nothing takes time, so a size can be read as soon as it changes; and the page has the focus. */
    async still() {
      await send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await page.eval(`(document.head.insertAdjacentHTML('beforeend', '<style>*,*::before,*::after{animation-delay:-5s!important;animation-duration:.01s!important;transition:none!important}</style>'), 1)`);
    },
    /* Where an element is: the middle of its box. */
    async at(selector) {
      const b = await page.eval(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}); if(!e) return null; const r=e.getBoundingClientRect(); return [r.left+r.width/2, r.top+r.height/2, r.width, r.height];})()`);
      if (!b) throw new Error(`nothing matches ${selector}`);
      return b;
    },
    move: (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }),
    /* A press as a hand makes it: down, a moment, up, at the same place. */
    async press(x, y, hold = 110) {
      await page.move(x, y); await sleep(40);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await sleep(hold);
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(60);
    },
    async click(selector, hold) { const [x, y] = await page.at(selector); await page.press(x, y, hold); },
    wheel: (x, y, deltaY) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY }),
    async drag(x0, y0, x1, y1, steps = 8) {
      await page.move(x0, y0); await sleep(30);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 });
      for (let n = 1; n <= steps; n += 1) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + ((x1 - x0) * n) / steps, y: y0 + ((y1 - y0) * n) / steps, button: 'left', buttons: 1 }); await sleep(16); }
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(60);
    },
    async key(key, code = key, keyCode = 0, modifiers = 0) {
      const base = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers };
      await send('Input.dispatchKeyEvent', { type: key.length === 1 ? 'keyDown' : 'rawKeyDown', ...base, ...(key.length === 1 ? { text: key } : {}) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      await sleep(40);
    },
    type: (text) => send('Input.insertText', { text }),
    /* A picture of the page, in shots/, named after the check, the size and `name`. */
    async shot(name, clip) {
      /* The size is sent again first: now and then the browser forgets it and captures its own smaller window. */
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }); await sleep(120);
      const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { x: clip[0], y: clip[1], width: clip[2], height: clip[3], scale: 1 } } : {}) });
      mkdirSync(SHOTS, { recursive: true });
      const out = join(SHOTS, `${label}-${name}.png`);
      writeFileSync(out, Buffer.from(r.data, 'base64'));
      return out;
    },
    /* The browser is asked to quit, and its profile is removed once it has let go of it. */
    async close() {
      try { await Promise.race([send('Browser.close'), sleep(1500)]); } catch { /* gone */ }
      try { ws.close(); } catch { /* gone */ }
      proc.kill();
      for (let n = 0; n < 20; n += 1) { await sleep(300); try { rmSync(profile, { recursive: true, force: true }); return; } catch { /* still held */ } }
    },
  };
  return page;
}

/* Runs one check on the page opened at an address and a size: what it returns, and the errors the page threw. */
export async function run(check, hash = 'demo=home&v=home', width = 1680, height = 1000, scale = 1) {
  const file = resolve(check), page = await open(`${basename(file, '.mjs')}-${width}x${height}`, hash, +width, +height, +scale);
  let out;
  try { out = await (await import(pathToFileURL(file))).default(page); } catch (e) { out = `THROWN ${e.stack || e.message}`; }
  await page.close();
  return { out, errors: page.errors };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(await run(...process.argv.slice(2)), null, 1));
  process.exit(0);
}
