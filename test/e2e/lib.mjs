// The harness plumbing: a static server for a built dist/, headless Chrome over the DevTools protocol (Node's
// built-in WebSocket, no dependencies), and a Page wrapper with the inputs and observations the walk uses.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- static server
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};
/** Serve `root` on 127.0.0.1 (a free port). Resolves to { url, close }. */
export function serve(root) {
  const base = path.resolve(root);
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    let p = path.normalize(path.join(base, decodeURIComponent(u.pathname)));
    if (!p.startsWith(base)) { res.writeHead(403); res.end(); return; }
    if (u.pathname.endsWith('/')) p = path.join(p, 'index.html');
    if (!existsSync(p)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(p));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}/`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

// ---------------------------------------------------------------- Chrome + CDP
export const DEFAULT_CHROME = process.env.CHROME_PATH ||
  (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
    : process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();   // `${sessionId}|${method}` -> [fn]
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message} ${msg.error.data || ''}`));
        else p.resolve(msg.result);
      } else {
        for (const fn of this.handlers.get(`${msg.sessionId || ''}|${msg.method}`) || []) fn(msg.params);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify(msg));
    });
  }
  on(method, fn, sessionId = '') {
    const k = `${sessionId}|${method}`;
    if (!this.handlers.has(k)) this.handlers.set(k, []);
    this.handlers.get(k).push(fn);
  }
}

/** `extra`: more command-line flags (test/e2e/scaling.mjs: a real --force-device-scale-factor and its window size). */
export async function launchChrome(chromePath = DEFAULT_CHROME, extra = []) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pellet80-e2e-chrome-'));
  const proc = spawn(chromePath, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run',
    '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--hide-scrollbars',
    '--disable-features=Translate,MediaRouter,OptimizationHints', '--window-size=1280,1000', ...extra, 'about:blank',
  ], { stdio: 'ignore' });
  const portFile = path.join(dir, 'DevToolsActivePort');
  for (let k = 0; k < 200 && !existsSync(portFile); k++) await sleep(50);
  if (!existsSync(portFile)) throw new Error('Chrome did not start (no DevToolsActivePort)');
  let lines = [];
  for (let k = 0; k < 50; k++) {
    try { lines = readFileSync(portFile, 'utf8').trim().split(/\r?\n/); } catch { /* still being written (EBUSY) */ }
    if (lines.length >= 2) break;
    await sleep(50);
  }
  const ws = new WebSocket(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  const cdp = new Cdp(ws);
  const close = async () => {
    try { await Promise.race([cdp.send('Browser.close'), sleep(3000)]); } catch { /* gone */ }
    try { ws.close(); } catch { /* ignore */ }
    await sleep(300);
    if (proc.exitCode === null) {
      try {
        if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
        else proc.kill('SIGKILL');
      } catch { /* already gone */ }
    }
    for (let k = 0; k < 20; k++) {
      try { rmSync(dir, { recursive: true, force: true }); break; } catch { await sleep(250); }
    }
  };
  return { cdp, proc, close };
}

const SHIM = readFileSync(path.join(HERE, 'shim.js'), 'utf8');

/** Viewports: CSS size, device pixel ratio, mobile (viewport meta and touch). */
export const VIEWPORTS = {
  phone: { width: 412, height: 915, dpr: 2.625, mobile: true },
  short: { width: 360, height: 640, dpr: 2, mobile: true },
  phoneLand: { width: 915, height: 412, dpr: 2.625, mobile: true },
  tablet: { width: 1280, height: 800, dpr: 1.5, mobile: true },
};

// ---------------------------------------------------------------- one page in a fresh browser context
export class Page {
  static async open(chrome, url, { viewport = VIEWPORTS.phone, fakeAudio = false, logEvents = false, tv = false } = {}) {
    const { cdp } = chrome;
    const { browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const p = new Page(cdp, sessionId, targetId, browserContextId, url);
    await p.setup(viewport, { fakeAudio, logEvents, tv });
    return p;
  }

  constructor(cdp, sessionId, targetId, contextId, url) {
    Object.assign(this, { cdp, sessionId, targetId, contextId, url });
    this.exceptions = [];
    this.console = [];
    this.choosers = [];
    this.lastChooser = null;
    this.ramHistory = [];   // per-tick RAM hashes of earlier page loads (reload() collects them)
  }

  send(method, params) { return this.cdp.send(method, params, this.sessionId); }

  async setup(viewport, opts) {
    const on = (m, fn) => this.cdp.on(m, fn, this.sessionId);
    on('Runtime.exceptionThrown', (e) => this.exceptions.push(e.exceptionDetails?.exception?.description || e.exceptionDetails?.text));
    on('Runtime.consoleAPICalled', (e) => {
      if (e.type === 'error' || e.type === 'warning' || e.type === 'assert') {
        this.console.push(`${e.type}: ${e.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
      }
    });
    on('Page.fileChooserOpened', (e) => { this.choosers.push(e); this.lastChooser = e; });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('DOM.enable');
    await this.send('Page.setInterceptFileChooserDialog', { enabled: true });
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await this.setViewport(viewport);
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__E2E_OPTS = ${JSON.stringify(opts)};\n${SHIM}` });
  }

  /** `settle`: on a live page, wait until the window has its new size and the resize event has been handled. */
  async setViewport(v, settle = false) {
    this.viewport = v;
    if (settle) await this.eval(`window.__e2eResized = 0; addEventListener('resize', () => { window.__e2eResized++; }, { once: true }); 1`);
    await this.send('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, deviceScaleFactor: v.dpr, mobile: v.mobile });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    if (settle) {
      await this.waitFor(`innerWidth === ${v.width} && innerHeight === ${v.height} && window.__e2eResized > 0`, 5000, 'resize');
      await this.flushInput();
      await this.flushInput();
      await sleep(200);
    }
  }

  async load() {
    await this.send('Page.navigate', { url: this.url });
    await this.waitFor(`!!window.__e2e && !document.getElementById('picker').hidden`, 15000, 'picker after load');
    await sleep(400);   // let late viewport resize events land before the first checkpoint
  }
  async reload() {
    try { this.ramHistory.push(...(await this.eval('__e2e.ramHashes()'))); } catch { /* none yet */ }
    await this.send('Page.reload', { ignoreCache: true });
    await sleep(100);
    await this.waitFor(`!!window.__e2e && window.__e2e.tick === 0 && !document.getElementById('picker').hidden`, 15000, 'picker after reload');
    await sleep(400);
  }

  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`eval failed: ${expr.slice(0, 120)}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  }
  /** Poll in real time, without moving the virtual clock (for real async work: IndexedDB, fonts, imports). */
  async waitFor(expr, ms = 10000, what = expr) {
    const end = Date.now() + ms;
    for (;;) {
      try { if (await this.eval(expr)) return; } catch { /* page not ready */ }
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleep(25);
    }
  }
  pump(n) { return this.eval(`__e2e.pump(${n})`); }
  /** Pump until a page predicate holds; the tick count it took is part of the trace. */
  async pumpUntil(predSrc, max) { return this.eval(`__e2e.pumpUntil(${JSON.stringify(predSrc)}, ${max})`); }

  async center(sel) {
    const r = await this.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null;
      if (e.closest('#dip, #roms, #picker')) e.scrollIntoView({ block: 'center' });
      const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width, r.height]; })()`);
    if (!r) throw new Error(`no element ${sel}`);
    return r;
  }
  /** A mouse click (pointerdown, pointerup, click; pointerType mouse). */
  async click(selOrXY) {
    const [x, y] = typeof selOrXY === 'string' ? await this.center(selOrXY) : selOrXY;
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }
  async mouseDown(selOrXY) {
    const [x, y] = typeof selOrXY === 'string' ? await this.center(selOrXY) : selOrXY;
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    return [x, y];
  }
  async mouseUp([x, y]) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }
  /** A finger tap through the gesture pipeline: touch pointer events, but no click. A dispatchTouchEvent start and end
   *  fire a click only when the touch was short in real time, which load can break, so the walk uses touch for the
   *  switches that act on pointerdown, for swipes and for the D-pad, and click() for buttons that act on click. */
  async tap(selOrXY) {
    const [x, y] = typeof selOrXY === 'string' ? await this.center(selOrXY) : selOrXY;
    await this.send('Input.synthesizeTapGesture', { x, y, gestureSourceType: 'touch' });
  }
  async touchStart(x, y, id = 1) { await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id }] }); }
  async touchMove(x, y, id = 1) {
    await this.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y, id }] });
    await this.flushInput();
  }
  /** Moves are rAF-aligned (held until the browser's next real frame): wait for one so they are delivered now. */
  flushInput() { return this.eval('new Promise((r) => __e2e.native.raf(() => r(1)))'); }
  async touchEnd() { await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
  /** Several fingers at once ([{ x, y, id }]). touchStart and touchMove list every finger on the screen after the
   *  event, and Chrome sends one pointer event per finger that went down or moved; touchEnd lists the fingers that
   *  lift (touchEnd() lifts them all). */
  async touches(type, points) {
    await this.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    if (type === 'touchMove') await this.flushInput();
  }
  /** A finger swipe from (x, y) by (dx, dy) in `steps` moves. */
  async swipe(x, y, dx, dy, steps = 6, framesPerMove = 0) {
    await this.touchStart(x, y);
    for (let k = 1; k <= steps; k++) {
      await this.touchMove(x + (dx * k) / steps, y + (dy * k) / steps);
      if (framesPerMove) await this.pump(framesPerMove);
    }
    await this.touchEnd();
  }
  async key(key, { up = true, down = true } = {}) {
    const KEYS = {
      ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'], ArrowLeft: [37, 'ArrowLeft'], ArrowRight: [39, 'ArrowRight'],
      Escape: [27, 'Escape'], Enter: [13, 'Enter'], ' ': [32, 'Space'],
    };
    const [code, codeName] = KEYS[key] || [key.toUpperCase().charCodeAt(0), /\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`];
    const text = key.length === 1 ? key : key === 'Enter' ? '\r' : undefined;
    if (down) await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code: codeName, windowsVirtualKeyCode: code, text });
    if (up) await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: codeName, windowsVirtualKeyCode: code });
  }
  /** Give the ROM file input `files`: through the file chooser if one was just opened, else straight to #romInput. */
  async setRomFiles(files) {
    let backendNodeId = this.lastChooser?.backendNodeId;
    this.lastChooser = null;
    if (!backendNodeId) {
      const { root } = await this.send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await this.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#romInput' });
      await this.send('DOM.setFileInputFiles', { files, nodeId });
    } else {
      await this.send('DOM.setFileInputFiles', { files, backendNodeId });
    }
    await this.waitFor(`document.getElementById('romInput').value === '' &&
      document.getElementById('byoStatus').textContent !== 'CHECKING ROMS...'`, 20000, 'ROM import');
  }
  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(file, Buffer.from(data, 'base64'));
  }
  async close() {
    try { await this.cdp.send('Target.closeTarget', { targetId: this.targetId }); } catch { /* gone */ }
    try { await this.cdp.send('Target.disposeBrowserContext', { browserContextId: this.contextId }); } catch { /* gone */ }
  }
}
