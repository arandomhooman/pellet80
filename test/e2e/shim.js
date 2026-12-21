// Injected into every page before the app's own scripts (Page.addScriptToEvaluateOnNewDocument). It makes time
// deterministic and records what the app does through the browser APIs, so two builds driven by the same inputs
// on the same frames can be compared. Everything lives on window.__e2e.
//
// - Virtual clock: performance.now(), requestAnimationFrame and setTimeout run on a clock that moves only when the
//   harness calls __e2e.pump(n). Each tick is one board video frame (16.5 ms), so the app runs exactly one board
//   frame per tick.
// - Stubs: navigator.vibrate, navigator.getGamepads (one controllable pad), document.hidden / visibilityState,
//   window.AndroidApp (the MainActivity bridge), and optionally AudioContext / AudioWorkletNode (opts.fakeAudio).
// - Logs: vibrate patterns, bridge calls, localStorage writes, WSG and 15XX frames posted to the audio worklet, the
//   sound driver's method calls (dev builds expose window.sound), uncaught errors, and a per-tick hash of the board's
//   RAM (dev builds expose window.machine).
//
// Two boards: the Pac-Man board's machine has board.mem (the Z80's 64 KB); the Super Pac-Man board's has board.ram
// (the main CPU's RAM 0x0000-0x1FFF) and board.snd (the 15XX and shared RAM, main CPU 0x4000-0x43FF). Everything
// recorded for a Pac-Man board game is exactly what this shim recorded before it knew the second board, since the
// same shim runs against older builds: the second board only adds what is recorded for its own games.
(() => {
  const opts = Object.assign({ fakeAudio: false, logEvents: false }, window.__E2E_OPTS || {});
  const native = {
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    perfNow: performance.now.bind(performance),
    raf: window.requestAnimationFrame.bind(window),
  };
  const TICK_MS = 16.5;   // 50,688 T at 3.072 MHz
  let now = 1000;
  let tick = 0;

  const fnv = (h, bytes) => {
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619) >>> 0;
    return h;
  };
  const fnvStr = (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    return h;
  };

  const log = { vib: [], bridge: [], ls: [], sound: [], events: [], errors: [], chooser: [] };
  const push = (k, v) => { log[k].push(Object.assign({ tick }, v)); if (log[k].length > 4000) log[k].shift(); };

  // ---- virtual time
  performance.now = () => now;
  let rafQ = [], rafSeq = 0;
  window.requestAnimationFrame = (cb) => { const id = ++rafSeq; rafQ.push({ id, cb }); return id; };
  window.cancelAnimationFrame = (id) => { rafQ = rafQ.filter((r) => r.id !== id); };
  const timers = new Map();
  let timerSeq = 0;
  window.setTimeout = (fn, ms = 0, ...args) => {
    const id = ++timerSeq;
    timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn, args, every: 0 });
    return id;
  };
  window.clearTimeout = (id) => { timers.delete(id); };
  window.setInterval = (fn, ms = 0, ...args) => {
    const id = ++timerSeq;
    const every = Math.max(1, Number(ms) || 0);
    timers.set(id, { at: now + every, fn, args, every });
    return id;
  };
  window.clearInterval = window.clearTimeout;
  const runTimers = () => {
    for (;;) {
      let best = null;
      for (const [id, t] of timers) if (t.at <= now && (!best || t.at < best[1].at || (t.at === best[1].at && id < best[0]))) best = [id, t];
      if (!best) return;
      const [id, t] = best;
      if (t.every) t.at += t.every; else timers.delete(id);
      try { typeof t.fn === 'function' ? t.fn(...t.args) : (0, eval)(String(t.fn)); }
      catch (e) { push('errors', { kind: 'timer', msg: String(e && e.stack || e) }); }
    }
  };

  // ---- per-tick board hash (dev builds) and synthetic RAM writes right after a board frame
  const ramHashes = [];
  let ramRolling = 2166136261;
  const pokes = [];   // { addr, or, set } applied after the next board frame
  /** The board's memory byte at a main CPU address, as [array, index]: the Pac-Man board's whole 64 KB, or the Super
   *  Pac-Man board's RAM (0x0000-0x1FFF) and its 15XX and shared RAM (0x4000-0x43FF). */
  const cell = (b, addr) => (b.mem ? [b.mem, addr]
    : addr < 0x2000 ? [b.ram, addr] : addr >= 0x4000 && addr < 0x4400 ? [b.snd, addr - 0x4000] : [null, 0]);
  /** __e2e.watchBoot(): the machine's snapshot on the frame it boots, before the app acts on the boot (onBoot puts the
   *  kept high score back), as JSON. */
  let bootWatch = false, bootSnap = null;
  let wrapped = null;
  const wrapMachine = () => {
    const m = window.machine;
    if (!m || m === wrapped) return;
    wrapped = m;
    const frame = m.frame.bind(m);
    m.frame = () => {
      frame();
      if (pokes.length) {
        for (const p of pokes.splice(0)) {
          const [mem, i] = cell(m.board, p.addr);
          if (mem) { if (p.set !== undefined) mem[i] = p.set; else mem[i] |= p.or; }
          push('sound', { call: 'poke', args: [p.addr, p.set ?? p.or] });
        }
      }
      // where a hidden run ends: the settled frame (a build without `settled` ends it on the boot frame)
      if (bootWatch && m.justBooted && (m.settled ?? true)) {
        bootWatch = false;
        bootSnap = JSON.stringify(m.snapshot());
      }
    };
  };
  const hashBoard = () => {
    const m = window.machine;
    if (!m) { ramHashes.push(0); return; }
    wrapMachine();
    const b = m.board;
    const h = b.mem ? fnv(2166136261, b.mem.subarray(0x4000, 0x5000)) : fnv(fnv(2166136261, b.ram), b.snd);
    ramHashes.push(h);
    ramRolling = Math.imul(ramRolling ^ h, 16777619) >>> 0;
  };

  function pumpOne() {
    tick++;
    now += TICK_MS;
    runTimers();
    const q = rafQ;
    rafQ = [];
    for (const r of q) {
      try { r.cb(now); } catch (e) { push('errors', { kind: 'raf', msg: String(e && e.stack || e) }); }
    }
    hashBoard();
  }

  // ---- stubs
  try {
    Object.defineProperty(Navigator.prototype, 'vibrate', {
      configurable: true, writable: true,
      value: function (p) { push('vib', { p: JSON.stringify(p) }); return true; },
    });
  } catch (e) { /* ignore */ }

  const blankPad = () => ({
    id: 'e2e pad (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: 0,
    axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
  });
  let pad = null;
  navigator.getGamepads = () => [pad, null, null, null];

  let hidden = false;
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });

  window.AndroidApp = {
    setKeepScreenOn(on) { push('bridge', { call: 'keepOn', args: [on] }); },
    setGestureExclusion(top, bottom) { push('bridge', { call: 'gesture', args: [Math.round(top * 100) / 100, Math.round(bottom * 100) / 100] }); },
    // logged like navigator.vibrate's pattern above, so a build that buzzes either way gives the same log; the
    // strength (the second argument, which navigator.vibrate has no room for) is not logged
    isTv: () => !!opts.tv,
    vibrate(text) { const s = String(text); push('vib', { p: s.includes(',') ? `[${s}]` : s }); return true; },
  };

  const lsSet = Storage.prototype.setItem, lsDel = Storage.prototype.removeItem;
  Storage.prototype.setItem = function (k, v) {
    push('ls', { op: 'set', k, len: String(v).length, h: fnvStr(String(v)) });
    return lsSet.call(this, k, v);
  };
  Storage.prototype.removeItem = function (k) {
    push('ls', { op: 'del', k });
    return lsDel.call(this, k);
  };

  // WSG frames posted to the worklet: real or fake, any MessagePort carrying Int32Arrays (registers, then the frame's
  // register writes) or 9-integer tuples. The 15XX's frames are Uint32Arrays (registers, then the frame's register
  // writes) and its set-up is { type: 'n15xx', waves }; they are counted apart, and observe() reports them only once
  // one has been seen.
  const wsg = { frames: 0, hash: 2166136261, flushes: 0, waves: 0, other: 0 };
  const n15xx = { frames: 0, hash: 2166136261, words: 0, setups: 0, seen: false };
  const recordPortMessage = (m) => {
    if (Array.isArray(m) && m.length === 9) {
      wsg.frames++;
      for (const v of m) wsg.hash = Math.imul(wsg.hash ^ (v & 0xffff), 16777619) >>> 0;
    } else if (m instanceof Int32Array) {
      wsg.frames++;
      for (const v of m) wsg.hash = Math.imul(wsg.hash ^ v, 16777619) >>> 0;
    } else if (m instanceof Uint32Array) {
      n15xx.seen = true;
      n15xx.frames++;
      n15xx.words += m.length;
      for (const v of m) n15xx.hash = Math.imul(n15xx.hash ^ v, 16777619) >>> 0;
    } else if (m && m.type === 'n15xx') {
      n15xx.seen = true;
      n15xx.setups++;
    } else if (m === 'flush') wsg.flushes++;
    else if (m && m.type === 'waves') wsg.waves++;
    else wsg.other++;
  };
  if (opts.fakeAudio) {
    class FakeParam { constructor() { this.value = 1; } }
    class FakeGain { constructor() { this.gain = new FakeParam(); } connect() {} disconnect() {} }
    class FakeAudioContext {
      constructor() {
        this.state = 'suspended'; this.sampleRate = 48000; this.destination = {};
        this.audioWorklet = { addModule: (url) => { push('sound', { call: 'ctx.addModule' }); return Promise.resolve(); } };
      }
      createGain() { return new FakeGain(); }
      resume() { this.state = 'running'; push('sound', { call: 'ctx.resume' }); return Promise.resolve(); }
      suspend() { this.state = 'suspended'; push('sound', { call: 'ctx.suspend' }); return Promise.resolve(); }
      close() { this.state = 'closed'; return Promise.resolve(); }
    }
    window.AudioContext = FakeAudioContext;
    window.webkitAudioContext = FakeAudioContext;
    window.AudioWorkletNode = class {
      constructor(ctx, name, o) {
        this.port = { postMessage: recordPortMessage };
        if (o?.processorOptions?.waves) wsg.waves++;
        if (o?.processorOptions?.n15xx) { n15xx.seen = true; n15xx.setups++; }
      }
      connect() {} disconnect() {}
    };
  } else {
    const mp = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (m, ...rest) { recordPortMessage(m); return mp.call(this, m, ...rest); };
  }

  // dev builds: the app does Object.assign(window, { sound }); wrap the driver's methods as it arrives
  const SOUND_METHODS = ['unlock', 'setMuted', 'setVolume', 'setWaves', 'set15xx', 'openStream', 'flushStream',
    'suspend', 'resume', 'setHidden'];
  let soundObj;
  Object.defineProperty(window, 'sound', {
    configurable: true,
    get: () => soundObj,
    set: (s) => {
      soundObj = s;
      for (const k of SOUND_METHODS) {
        if (typeof s[k] !== 'function') continue;
        const f = s[k].bind(s);
        s[k] = (...a) => {
          const args = k === 'setWaves' || k === 'set15xx' ? [a[0]?.length] : k === 'openStream' ? [] : a;
          const last = log.sound[log.sound.length - 1];
          // collapse runs of the same call on the same tick (unlock fires from several listeners per input)
          if (last && last.tick === tick && last.call === k && JSON.stringify(last.args) === JSON.stringify(args)) last.n = (last.n || 1) + 1;
          else push('sound', { call: k, args });
          return f(...a);
        };
      }
    },
  });

  addEventListener('error', (e) => push('errors', { kind: 'error', msg: String(e.error && e.error.stack || e.message) }));
  addEventListener('unhandledrejection', (e) => push('errors', { kind: 'rejection', msg: String(e.reason && e.reason.stack || e.reason) }));
  if (opts.logEvents) {
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click', 'touchstart', 'touchend', 'mousedown', 'keydown']) {
      addEventListener(type, (e) => {
        const t = e.target;
        push('events', { type, pt: e.pointerType || '', target: t && (t.id || (t.className && String(t.className)) || t.nodeName) });
      }, true);
    }
  }

  // ---- observing the page
  const BAR_IDS = ['gameBtn', 'testBtn', 'rackBtn', 'quitBtn', 'coinBtn', 'p1Btn', 'p2Btn', 'contBtn', 'setBtn', 'muteBtn', 'pauseBtn'];
  const $ = (s) => document.querySelector(s);
  const text = (el) => (el ? el.innerText.replace(/\s+/g, ' ').trim() : null);
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
  };
  function observeDom() {
    const bar = {};
    for (const id of BAR_IDS) {
      const b = document.getElementById(id);
      bar[id] = { hidden: b.hidden, disabled: b.disabled, text: b.textContent, cls: b.className,
        aria: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed') };
    }
    const picks = {};
    for (const b of document.querySelectorAll('#picker button[data-game]')) {
      if (b.id === 'pickSuperOther' && b.hidden) continue;
      const key = b.id === 'pickSuperOther' ? 'superpacOther' : b.dataset.game;
      const tag = b.querySelector('.pick-tag');
      const resume = b.parentElement.querySelector('.pick-resume');
      // the kept high score's line, only while it shows (builds without it record the same as before)
      const high = b.querySelector('.pick-high');
      picks[key] = { hidden: b.hidden, cls: b.className, tag: tag && !tag.hidden ? tag.textContent : null, tagCls: tag ? tag.className : null,
        ...(resume && !resume.hidden ? { resume: resume.textContent } : {}),
        ...(high && !high.hidden ? { high: high.textContent } : {}) };
    }
    const dpad = $('.dpad');
    const status = $('#byoStatus');
    const fire = $('#fire');
    // the game's button, for a game that has one (none of the Pac-Man board's games: their records stay as they were)
    const fireSeen = fire && !fire.hidden ? {
      fire: { rect: rect(fire), on: fire.classList.contains('on'), text: fire.textContent, aria: fire.getAttribute('aria-label'),
        parent: fire.parentElement && (fire.parentElement.id || fire.parentElement.nodeName), side: document.body.dataset.fire || null },
    } : {};
    return {
      body: { cls: document.body.className, phase: document.body.dataset.phase, bar: document.body.dataset.bar, pad: document.body.dataset.pad },
      bar,
      toast: $('#toast').hidden ? null : $('#toast').textContent,
      settings: $('#dip').hidden ? null : text($('#dip')),
      settingsOpenHelp: $('#dip').hidden ? null : Array.from(document.querySelectorAll('#dip .help')).filter((h) => !h.hidden).map((h) => h.id),
      roms: $('#roms').hidden ? null : text($('#roms')),
      picker: $('#picker').hidden ? null : {
        picks, head: !$('#pickHead').hidden, tools: !$('#byoTools').hidden, manage: !$('#manageBtn').hidden,
        status: status.hidden ? null : { cls: status.className, text: status.textContent },
        help: !$('#byoHelp').hidden, helpBtn: [$('#byoHelpBtn').getAttribute('aria-expanded'), $('#byoHelpBtn').className],
      },
      fallback: !!$('#wvFallback'),
      dpad: dpad ? { s: dpad.style.getPropertyValue('--s'), on: Array.from(dpad.querySelectorAll('.btn.on')).map((b) => b.dataset.dir), rect: rect(dpad) } : null,
      layout: { canvas: rect($('#screen')), bar: rect($('#bar')), pad: rect($('#pad')), stage: rect($('#stage')), barH: $('#bar').offsetHeight },
      ...fireSeen,
    };
  }
  function observeCanvas() {
    const c = document.getElementById('screen');
    let hash = 0;
    try {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      hash = fnv(2166136261, new Uint8Array(d.buffer));
    } catch (e) { hash = -1; }
    return { w: c.width, h: c.height, cssW: c.style.width, cssH: c.style.height, hash };
  }
  function observeStorage() {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i), v = localStorage.getItem(k);
      if (/resume$/.test(k)) {
        try {
          const s = JSON.parse(v);
          out[k] = { v: s.v, rom: s.rom, level: s.level, snap: fnvStr(JSON.stringify(s.snap)) };
        } catch { out[k] = { raw: fnvStr(v) }; }
      } else out[k] = v;
    }
    return out;
  }
  function observeMachine() {
    const m = window.machine;
    if (!m) return null;
    const b = m.board;
    if (!b.mem) {
      // the Super Pac-Man board: both CPUs, the RAM and the 15XX / shared RAM, the I/O chips, the latch
      return {
        kind: m.kind, version: m.version, booted: m.booted, inGame: m.inGame, playing: m.playing, inMaze: m.inMaze,
        credits: m.credits, level: m.level, lives: m.lives, players: m.players, player: m.player, scores: m.scores,
        high: m.high, flip: m.flip, lamps: m.lamps, ram: fnv(2166136261, b.ram), snd: fnv(2166136261, b.snd),
        main: b.main.state(), sub: b.sub.state(), latch: b.latch, soundEnable: b.soundEnable,
        io: b.io.map((c) => ({ ram: Array.from(c.ram), credits: c.credits })), frames: b.frames, resets: b.resets,
        dir: m.dir, button: m.button, service: m.service, skipping: m.skipping,
        freeze: m.kind === 'superpac' && (b.inputs.dsw1 & 0x80) === 0,
      };
    }
    return {
      kind: b.kind, booted: m.booted, inGame: m.inGame, playing: m.playing, inMaze: m.inMaze, mode: m.mode,
      credits: m.credits, level: m.level, lives: m.lives, players: m.players, scores: m.scores, high: m.high,
      ram: fnv(2166136261, b.mem.subarray(0x4000, 0x5000)), cpu: b.cpu.state(), latch: Array.from(b.latch),
      sound: Array.from(b.sound), io: { ...b.io }, vbls: b.vbls, resets: b.resets, dir: m.dir,
    };
  }

  window.__e2e = {
    native, opts,
    get tick() { return tick; },
    get now() { return now; },
    pump(n = 1) { for (let k = 0; k < n; k++) pumpOne(); return tick; },
    /** Pump until `pred()` holds (checked after each tick), at most `max` ticks. Returns the ticks pumped, or -1. */
    pumpUntil(src, max) {
      const pred = (0, eval)('(' + src + ')');
      for (let k = 0; k < max; k++) { if (pred()) return k; pumpOne(); }
      return pred() ? max : -1;
    },
    setHidden(h) { hidden = h; document.dispatchEvent(new Event('visibilitychange')); },
    connectPad() { pad = blankPad(); window.dispatchEvent(new Event('gamepadconnected')); },
    disconnectPad() { pad = null; window.dispatchEvent(new Event('gamepaddisconnected')); },
    /** Set pad buttons ({ index: pressed }) and axes ([x, y]). */
    setPad(buttons = {}, axes = null) {
      if (!pad) return;
      for (const [i, on] of Object.entries(buttons)) pad.buttons[i] = { pressed: !!on, touched: !!on, value: on ? 1 : 0 };
      if (axes) pad.axes = [axes[0], axes[1], 0, 0];
    },
    poke(addr, val, mode = 'or') { pokes.push(mode === 'set' ? { addr, set: val } : { addr, or: val }); },
    back() {
      const f = window.__pellet80Back || window.__pacBack;
      return f ? f() : 'no-hook';
    },
    blurHook() {
      const f = window.__pellet80Blur || window.__pacBlur;
      if (!f) return 'no-hook';
      f();
      return true;
    },
    hooks() { return { back: !!window.__pellet80Back, oldBack: !!window.__pacBack, blur: !!window.__pellet80Blur, oldBlur: !!window.__pacBlur }; },
    observe() {
      const o = {
        tick, now, dom: observeDom(), canvas: observeCanvas(), ls: observeStorage(), machine: observeMachine(),
        wsg: { ...wsg }, ramRolling,
        logs: { vib: log.vib.splice(0), bridge: log.bridge.splice(0), ls: log.ls.splice(0), sound: log.sound.splice(0), events: log.events.splice(0), errors: log.errors.splice(0) },
      };
      if (n15xx.seen) o.n15xx = { frames: n15xx.frames, hash: n15xx.hash, words: n15xx.words, setups: n15xx.setups };
      return o;
    },
    /** Record the machine's snapshot on the next frame it boots on, before the app acts on it (bootSnapshot()). */
    watchBoot() { bootWatch = true; bootSnap = null; return true; },
    bootSnapshot() { return bootSnap; },
    /** Where the one-call power-on of the machine ends: its snapshot right after powerOn(true) (QUIT), or after the
     *  frames a skipped self-test runs, with the service switch off and the other switches as they stand ('skip').
     *  The machine is put back as it was before, so the walk goes on from where it is. */
    bootReference(mode) {
      const m = window.machine;
      if (!m) return null;
      const before = m.snapshot();
      const keep = { dir: m.dir, button: m.button, service: m.service, rack: m.rack };
      if (mode === 'skip') {
        for (let k = 0; k < 1200 && !(m.settled ?? m.booted); k++) { m.service = false; m.frame(); }
      } else {
        m.powerOn(true);
      }
      const ref = JSON.stringify(m.snapshot());
      m.restore(before);
      Object.assign(m, keep);
      return ref;
    },
    /** Every pixel of the canvas is black. */
    canvasBlack() {
      const c = document.getElementById('screen');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) if (d[i] | d[i + 1] | d[i + 2]) return false;
      return true;
    },
    ramHashes(from = 0) { return ramHashes.slice(from); },
    async idb() {
      const names = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : [];
      const out = { names, chips: {} };
      if (!names.includes('pellet80-roms')) return out;
      const db = await new Promise((res, rej) => { const r = indexedDB.open('pellet80-roms'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      try {
        if (!db.objectStoreNames.contains('chips')) return out;
        await new Promise((res, rej) => {
          const tx = db.transaction('chips', 'readonly');
          const req = tx.objectStore('chips').openCursor();
          req.onsuccess = () => {
            const cur = req.result;
            if (!cur) { res(); return; }
            const v = cur.value instanceof ArrayBuffer ? new Uint8Array(cur.value) : cur.value;
            out.chips[String(cur.key)] = v && v.byteLength !== undefined ? [v.byteLength, fnv(2166136261, new Uint8Array(v.buffer || v, v.byteOffset || 0, v.byteLength))] : String(v);
            cur.continue();
          };
          req.onerror = () => rej(req.error);
        });
      } finally { db.close(); }
      return out;
    },
  };
})();
