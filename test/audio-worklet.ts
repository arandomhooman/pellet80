// Pure ROM-free unit tests for the sound driver: WsgSynthCore (src/board/worklet-core.ts), the sound driver's messages
// (src/stream-audio.ts: LiveSound) and the worklet's router (src/wsg-worklet.ts: SynthRouter).
// Uses synthetic sine/square waveforms (zero copyrighted sound PROM bytes).
import { WsgSynthCore, isWsgFrame } from '../src/board/worklet-core.ts';
import { LiveSound } from '../src/stream-audio.ts';
import { SynthRouter, type SynthOptions } from '../src/wsg-worklet.ts';
import { N15XX_ENABLED, N15XX_LOG, N15XX_LOGGED } from '../src/mappy/n15xx-core.ts';

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
declare const process: { exit(c: number): void };

const syntheticWaves = Array.from({ length: 8 }, (_, w) =>
  Array.from({ length: 32 }, (_, i) => {
    if (w === 0) return Math.round(7.5 + 7.5 * Math.sin((2 * Math.PI * i) / 32));
    return i < 16 ? 15 : 0;
  }),
);

// 1. Silence without waves or with zero volume
{
  const core = new WsgSynthCore(48000);
  const out = core.renderFrame([0x1000, 0, 0, 15, 0, 0, 0, 0, 0]);
  check(out.length > 700 && out.every((s) => s === 0), 'no waves loaded -> exact silence');
  core.setWaves(syntheticWaves);
  const s0 = core.renderFrame([0x1000, 0, 0, 0, 0, 0, 0, 0, 0]);
  check(s0.every((s) => s === 0), 'zero volume -> exact silence');
}

// 2. Active voice produces bounded AC signal across 44.1 / 48 / 96 kHz
for (const rate of [44100, 48000, 96000]) {
  const core = new WsgSynthCore(rate, 4, 9, syntheticWaves);
  let peak = 0;
  let total = 0;
  for (let n = 0; n < 6; n++) {
    const out = core.renderFrame([0x2400, 0x1800, 0x0c00, 12, 8, 6, 0, 1, 0]);
    total += out.length;
    for (let i = 0; i < out.length; i++) {
      const a = Math.abs(out[i]);
      if (a > peak) peak = a;
    }
  }
  check(peak > 0.05 && peak <= 1.0, `${rate} Hz peak bounded (${peak.toFixed(4)})`);
  const expected = Math.round((6 * 1584 * rate) / 96000);
  check(Math.abs(total - expected) <= 40, `${rate} Hz output length matches rate (${total} vs ${expected})`);
}

// 3. Queue cushion, overflow trim, process() pull, and flush()
{
  const core = new WsgSynthCore(48000, 4, 9, syntheticWaves);
  const tone = [0x2000, 0, 0, 10, 0, 0, 0, 0, 0] as const;
  for (let i = 0; i < 12; i++) core.pushFrame(tone);
  check(core.queued <= 9, `overflow trimmed queue (${core.queued})`);
  const block = new Float32Array(128);
  let nonZero = 0;
  for (let b = 0; b < 30; b++) {
    core.process(block);
    for (let i = 0; i < block.length; i++) if (Math.abs(block[i]) > 1e-4) nonZero++;
  }
  check(nonZero > 500, `process() produced active audio (${nonZero} non-zero samples)`);
  core.flush();
  check(core.queued === 0 && !core.on && !core.playing, 'flush resets playback queue');
  block.fill(1);
  core.process(block);
  check(block.every((s) => s === 0), 'process() after flush outputs silence');
}

// 3b. The WSG's samples, bit for bit: a pseudo-random register sequence (tones, silence, bursty pushes that overflow,
//     underruns, flushes) through process() at three rates. GOLDEN is the hash this code gives with the WSG core that
//     test/refcheck/pac-sound.mjs measured against MAME 0.289, so a later change to the synthesizer, the shared queue or
//     the resampler shows here.
{
  const GOLDEN = { samples: 2304000, hash: 'e1a852d6' };
  let s = 0x5eed1234;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(rnd() * n);
  const vol = () => (rnd() < 0.3 ? 0 : int(16));
  let hash = 2166136261, samples = 0;
  const bits = new Uint32Array(1), f32 = new Float32Array(bits.buffer);
  for (const rate of [44100, 48000, 96000]) {
    const core = new WsgSynthCore(rate, 4, 9, syntheticWaves);
    const block = new Float32Array(128);
    let held = 0;
    let fr: number[] = [];
    for (let step = 0; step < 6000; step++) {
      const posts = rnd() < 0.02 ? 12 : int(4) === 0 ? 0 : 1;
      for (let k = 0; k < posts; k++) {
        if (held <= 0) {
          fr = rnd() < 0.25
            ? [int(0x100000), int(0x10000) << 4, int(0x10000) << 4, 0, 0, 0, int(8), int(8), int(8)]
            : [int(0x100000), int(0x10000) << 4, int(0x10000) << 4, vol(), vol(), vol(), int(8), int(8), int(8)];
          held = 1 + int(8);
        }
        core.pushFrame(fr.slice() as unknown as readonly [number, number, number, number, number, number, number, number, number]);
        held--;
      }
      if (rnd() < 0.002) core.flush();
      core.process(block);
      for (let i = 0; i < 128; i++) { f32[0] = block[i]; hash = Math.imul(hash ^ bits[0], 16777619) >>> 0; }
      samples += 128;
    }
  }
  const got = { samples, hash: hash.toString(16).padStart(8, '0') };
  check(got.samples === GOLDEN.samples && got.hash === GOLDEN.hash,
    `WSG output bit-identical to the pinned core (${JSON.stringify(got)} vs ${JSON.stringify(GOLDEN)})`);
}

// 4. Regression: a stuck pending non-gesture ctx.resume() must NOT block a real gesture unlock() or resume()
{
  let resumeCalls = 0;
  let state: AudioContextState = 'suspended';
  const fakeCtx = {
    sampleRate: 48000,
    get state() { return state; },
    destination: {} as AudioDestinationNode,
    createGain: () => ({ gain: { value: 1 }, connect() {} }) as unknown as GainNode,
    suspend: () => { state = 'suspended'; return Promise.resolve(); },
    resume: () => {
      resumeCalls++;
      // First call simulates Chromium leaving non-gesture pointerdown resume() pending forever
      if (resumeCalls === 1) return new Promise<void>(() => {});
      state = 'running';
      return Promise.resolve();
    },
  };
  const s = new LiveSound();
  s.init(fakeCtx);
  s.suspend();
  s.resume();        // call #1 (stuck pending)
  s.unlock();        // call #2 (real pointerup/click gesture must force-retry!)
  check(resumeCalls === 2 && fakeCtx.state === 'running',
    `unlock() recovers from stuck pending resume (${resumeCalls}, ${fakeCtx.state})`);
}

// 5. suspend() / setHidden(true) called while ctx.resume() is still in flight must re-suspend once resume resolves
{
  let resolveResume!: () => void;
  let suspendCalls = 0;
  let state: AudioContextState = 'suspended';
  const fakeCtx = {
    sampleRate: 48000,
    get state() { return state; },
    destination: {} as AudioDestinationNode,
    createGain: () => ({ gain: { value: 1 }, connect() {} }) as unknown as GainNode,
    suspend: () => { suspendCalls++; state = 'suspended'; return Promise.resolve(); },
    resume: () => new Promise<void>((res) => {
      resolveResume = () => { state = 'running'; res(); };
    }),
  };
  const s = new LiveSound();
  s.init(fakeCtx);
  s.resume();        // resume() in flight (state is still 'suspended')
  s.suspend();       // user pauses before resume() resolves
  resolveResume();   // in-flight resume() completes after suspend()
  await new Promise((r) => setTimeout(r, 0));
  check(state === 'suspended' && suspendCalls >= 1,
    `in-flight resume re-suspends when held (${state}, suspendCalls=${suspendCalls})`);

  // Same race for setHidden(true) -> setHidden(false) while still held
  s.resume();
  s.setHidden(true);
  resolveResume();
  await new Promise((r) => setTimeout(r, 0));
  check(state === 'suspended', `in-flight resume re-suspends when hidden (${state})`);
  s.suspend();
  s.setHidden(false); // must clear wasRunning while held so later unhide doesn't spuriously resume
  check(state === 'suspended', 'unhiding while held keeps audio suspended');
}

// 6. The sound chip's setup and frames: the WSG's waveforms reach the worklet, and each frame is posted as the plain
//    9-number array the worklet takes, only while the stream plays
{
  const posted: unknown[] = [];
  let options: AudioWorkletNodeOptions | undefined;
  const g = globalThis as unknown as { AudioWorkletNode?: unknown };
  const saved = g.AudioWorkletNode;
  g.AudioWorkletNode = class {
    port = { postMessage: (m: unknown) => { posted.push(m); } };
    constructor(_c: unknown, _name: string, o?: AudioWorkletNodeOptions) { options = o; }
    connect() {}
  };
  const fakeCtx = {
    sampleRate: 48000,
    state: 'running' as AudioContextState,
    destination: {} as AudioDestinationNode,
    createGain: () => ({ gain: { value: 1 }, connect() {} }) as unknown as GainNode,
    suspend: () => Promise.resolve(),
    resume: () => Promise.resolve(),
    audioWorklet: { addModule: () => Promise.resolve() } as unknown as AudioWorklet,
  };
  const s = new LiveSound();
  s.init(fakeCtx);
  s.setup({ kind: 'wsg', waves: syntheticWaves });
  s.openStream('wsg-worklet.js');
  await new Promise((r) => setTimeout(r, 0));
  const opts = options?.processorOptions as { waves?: unknown } | undefined;
  check(opts?.waves === syntheticWaves, 'setup() hands the WSG waveforms to the worklet it opens');
  const regs = [0x2400, 0x1800, 0x0c00, 12, 8, 6, 0, 1, 0] as const;
  s.pushFrame({ kind: 'wsg', regs });
  const msg = posted[0];
  check(posted.length === 1 && Array.isArray(msg) && msg.length === 9 && msg.every((v, i) => v === regs[i]),
    `a WSG frame is posted as its 9 numbers (${JSON.stringify(posted)})`);
  s.setup({ kind: 'wsg', waves: syntheticWaves });
  check(posted.length === 2 && (posted[1] as { type?: string }).type === 'waves',
    'setup() with the worklet open posts the waveforms to it');
  s.setMuted(true);
  s.pushFrame({ kind: 'wsg', regs });
  check(posted.length === 2, 'no frame is posted while muted');
  g.AudioWorkletNode = saved;
}

// 7. Switching boards in one session: what reaches the worklet. A Pac-Man session posts exactly what it always has
//    (the waves message, 9-number frames, 'flush'), also after a Super Pac-Man session; the 15XX gets its own setup
//    message and Uint32Array frames; a stream opened late is set up for the board set up last.
{
  const g = globalThis as unknown as { AudioWorkletNode?: unknown };
  const saved = g.AudioWorkletNode;
  const fakeCtx = {
    sampleRate: 48000,
    state: 'running' as AudioContextState,
    destination: {} as AudioDestinationNode,
    createGain: () => ({ gain: { value: 1 }, connect() {} }) as unknown as GainNode,
    suspend: () => Promise.resolve(),
    resume: () => Promise.resolve(),
    audioWorklet: { addModule: () => Promise.resolve() } as unknown as AudioWorklet,
  };
  const open = async (before: (s: LiveSound) => void) => {
    const posted: unknown[] = [];
    let options: AudioWorkletNodeOptions | undefined;
    g.AudioWorkletNode = class {
      port = { postMessage: (m: unknown) => { posted.push(m); } };
      constructor(_c: unknown, _name: string, o?: AudioWorkletNodeOptions) { options = o; }
      connect() {}
    };
    const s = new LiveSound();
    s.init(fakeCtx);
    before(s);
    s.openStream('wsg-worklet.js');
    await new Promise((r) => setTimeout(r, 0));
    return { s, posted, options: options?.processorOptions as Record<string, unknown> | undefined };
  };
  const spWaves = syntheticWaves.map((w) => w.map((x) => 15 - x));
  const wsgRegs = [0x2400, 0x1800, 0x0c00, 12, 8, 6, 0, 1, 0] as const;
  const words = new Uint32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  /** A Pac-Man session: set up, two frames, a flush. */
  const pacSession = (s: LiveSound) => {
    s.setup({ kind: 'wsg', waves: syntheticWaves });
    s.pushFrame({ kind: 'wsg', regs: wsgRegs });
    s.pushFrame({ kind: 'wsg', regs: wsgRegs });
    s.flushStream();
  };
  const shape = (m: unknown) =>
    Array.isArray(m) ? `[${m.join(',')}]` : m instanceof Uint32Array ? `u32[${[...m].join(',')}]`
      : typeof m === 'string' ? m : JSON.stringify(Object.keys(m as object));

  const a = await open(() => {});
  pacSession(a.s);
  const pacOnly = a.posted.map(shape);
  check(JSON.stringify(Object.keys(a.options ?? {})) === '["cushion","max","waves"]' && a.options?.waves === null,
    `a stream opened before any setup has the old options (${JSON.stringify(a.options)})`);
  check(JSON.stringify(pacOnly) === JSON.stringify(['["type","waves"]', `[${wsgRegs.join(',')}]`, `[${wsgRegs.join(',')}]`, 'flush']),
    `a Pac-Man session posts the waves message, its 9-number frames and 'flush' (${JSON.stringify(pacOnly)})`);

  a.posted.length = 0;
  a.s.setup({ kind: 'n15xx', waves: spWaves });
  a.s.pushFrame({ kind: 'n15xx', regs: words });
  a.s.flushStream();
  const sp = a.posted;
  check(sp.length === 3 && (sp[0] as { type?: string }).type === 'n15xx' && (sp[0] as { waves?: unknown }).waves === spWaves &&
    sp[1] instanceof Uint32Array && sp[1] === words && sp[2] === 'flush',
    `a Super Pac-Man session posts its setup, Uint32Array frames and 'flush' (${JSON.stringify(sp.map(shape))})`);
  check(!sp.some((m) => Array.isArray(m)), 'no 15XX message is a plain array (the e2e shim counts 9-number arrays as WSG frames)');

  a.posted.length = 0;
  pacSession(a.s);
  check(JSON.stringify(a.posted.map(shape)) === JSON.stringify(pacOnly),
    `back to Pac-Man: the same messages as a Pac-Man-only session (${JSON.stringify(a.posted.map(shape))})`);

  const late15 = await open((s) => s.setup({ kind: 'n15xx', waves: spWaves }));
  const o15 = late15.options as { synth?: string; n15xx?: unknown } | undefined;
  check(o15?.synth === 'n15xx' && o15.n15xx === spWaves && late15.posted.length === 0,
    'a stream opened after a 15XX setup is set up for the 15XX');
  const lateWsg = await open((s) => {
    s.setup({ kind: 'n15xx', waves: spWaves });
    s.setup({ kind: 'wsg', waves: syntheticWaves });
  });
  check(JSON.stringify(Object.keys(lateWsg.options ?? {})) === '["cushion","max","waves"]' && lateWsg.options?.waves === syntheticWaves,
    `a stream opened after switching back to the WSG has the WSG's options only (${JSON.stringify(Object.keys(lateWsg.options ?? {}))})`);
  g.AudioWorkletNode = saved;
}

// 8. The worklet's router (src/wsg-worklet.ts). A setup message starts the new game from silence and a clean state,
//    whatever played before (the same chip included): what follows plays exactly as on a fresh worklet. A message
//    that is not whole is dropped or ignored: no throw, no NaN, and the output equals a router that never saw it.
//    Waveforms that are not 8 rows of 32 leave that chip silent until a good setup.
{
  const msWaves = syntheticWaves.map((w) => w.map((x) => 15 - x));
  const spWaves = syntheticWaves.map((w, k) => w.map((x, i) => (x + i + k) & 15));
  const palWaves = spWaves.map((w) => w.map((x) => 15 - x));
  const tone = (i: number) => [0x2000 + 0x100 * (i % 7), 0x1400 + 0x80 * (i % 5), 0x0c00, 12, 8, i % 3 ? 6 : 0, i & 7, 1, 2];
  const word15 = (freq: number, vol: number, wave = 0) => ((freq & 0xfffff) | ((wave & 7) << 20) | ((vol & 15) << 23)) >>> 0;
  const f15 = (i: number) => {
    const f = new Uint32Array(N15XX_LOG);
    f[0] = N15XX_ENABLED;
    f[1] = word15(9000 + 300 * (i % 6), 12, i & 7);
    f[3] = word15(14000, 9, 2);
    return f;
  };
  const block = new Float32Array(128);
  const pull = (r: SynthRouter, n: number) => {
    const out = new Float32Array(128 * n);
    for (let b = 0; b < n; b++) { r.process(block); out.set(block, 128 * b); }
    return out;
  };
  const hasNaN = (a: Float32Array) => a.some((x) => x !== x);
  const peakOf = (a: Float32Array) => a.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
  const same = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((x, i) => x === b[i]);
  type Game = { open: SynthOptions; setup: unknown; frame: (i: number) => unknown };
  const games: Record<string, Game> = {
    pacman: { open: { waves: syntheticWaves }, setup: { type: 'waves', waves: syntheticWaves }, frame: tone },
    mspac: { open: { waves: msWaves }, setup: { type: 'waves', waves: msWaves }, frame: (i) => tone(i + 3) },
    superpac: { open: { synth: 'n15xx', n15xx: spWaves }, setup: { type: 'n15xx', waves: spWaves }, frame: f15 },
    pacnpal: { open: { synth: 'n15xx', n15xx: palWaves }, setup: { type: 'n15xx', waves: palWaves }, frame: (i) => f15(i + 2) },
  };
  /** The new game's first frames on a worklet that has never played anything. */
  const freshRun = (g: Game) => {
    const fresh = new SynthRouter(48000, { cushion: 4, max: 9 });
    fresh.onMessage(g.setup);
    pull(fresh, 3);
    for (let i = 0; i < 8; i++) fresh.onMessage(g.frame(i));
    return pull(fresh, 40);
  };
  for (const [a, b] of [['pacman', 'mspac'], ['pacman', 'superpac'], ['superpac', 'pacman'], ['superpac', 'pacnpal']] as const) {
    const g1 = games[a], g2 = games[b];
    const r = new SynthRouter(48000, { cushion: 4, max: 9, ...g1.open });
    for (let i = 0; i < 7; i++) r.onMessage(g1.frame(i));
    const before = pull(r, 12);                          // mid-game: voices sounding, resampler history
    for (let i = 7; i < 10; i++) r.onMessage(g1.frame(i));   // and frames still queued
    r.onMessage(g2.setup);                               // the new game's setup, with no flush of its own
    const gap = pull(r, 3);
    for (let i = 0; i < 8; i++) r.onMessage(g2.frame(i));
    const got = pull(r, 40);
    check(peakOf(before) > 0 && gap.every((x) => x === 0), `${a} -> ${b}: the old game sounds, and nothing of it is left after the setup`);
    check(peakOf(got) > 0 && !hasNaN(got) && same(got, freshRun(g2)), `${a} -> ${b}: the new game plays exactly as on a fresh worklet`);
  }

  check(isWsgFrame([0xfffff, 0xfffff, 0xfffff, 15, 15, 15, 7, 7, 7]) && isWsgFrame([0, 0, 0, 0, 0, 0, 0, 0, 0])
    && Array.from({ length: 40 }, (_, i) => tone(i)).every(isWsgFrame), "WSG frames at the registers' extremes are whole");

  // malformed frames among good ones, for each chip: the output equals a router that only got the good ones
  const sparse: unknown[] = new Array(9);
  const junk: unknown[] = [
    [], [1, 2, 3], sparse, [0x2000, 0, 0, NaN, 0, 0, 0, 0, 0], [0x2000, 0, 0, '12', 0, 0, 0, 0, 0],
    [0x100000, 0, 0, 12, 0, 0, 0, 0, 0], [-1, 0, 0, 12, 0, 0, 0, 0, 0], [0x2000, 0, 0, 16, 0, 0, 0, 0, 0],
    [0x2000, 0, 0, 1.5, 0, 0, 0, 0, 0], [0x2000, 0, 0, 12, 0, 0, -1, 0, 0], [...tone(0), 0],
    new Uint32Array(3), new Uint32Array(8), new Float32Array(9), new Uint8Array(9),
    Uint32Array.of(N15XX_ENABLED | N15XX_LOGGED | (5 << 8), 0, 0, 0, 0, 0, 0, 0, 0, (10 << 16) | 0x30f, (20 << 16) | 0x40c),
    Uint32Array.of(N15XX_ENABLED | N15XX_LOGGED | (1 << 8), 0, 0, 0, 0, 0, 0, 0, 0, (4000 << 16) | 0x30f),
    null, undefined, 42, 'other', {}, { type: 'other' }, { type: 42, waves: syntheticWaves },
  ];
  for (const name of ['pacman', 'superpac'] as const) {
    const g = games[name];
    const clean = new SynthRouter(48000, { cushion: 4, max: 9, ...g.open });
    const dirty = new SynthRouter(48000, { cushion: 4, max: 9, ...g.open });
    let threw = 0;
    const outC: Float32Array[] = [], outD: Float32Array[] = [];
    for (let i = 0; i < 40; i++) {
      clean.onMessage(g.frame(i));
      try { dirty.onMessage(junk[i % junk.length]); } catch { threw++; }
      dirty.onMessage(g.frame(i));
      try { dirty.onMessage(junk[(i + 11) % junk.length]); } catch { threw++; }
      outC.push(pull(clean, 6));
      outD.push(pull(dirty, 6));
    }
    const c = Float32Array.from(outC.flatMap((x) => [...x])), d = Float32Array.from(outD.flatMap((x) => [...x]));
    check(threw === 0 && !hasNaN(d) && peakOf(c) > 0 && same(c, d),
      `${name}: ${junk.length} kinds of malformed message are dropped without a throw or NaN (thrown ${threw})`);
  }

  // setups with bad waveforms (also when the worklet opens): no throw, that chip silent, then a good setup plays
  const badTables: unknown[] = [
    [null, ...syntheticWaves.slice(1)], syntheticWaves.slice(0, 7), syntheticWaves.map((w) => w.slice(0, 31)),
    'waves', null, undefined, { length: 8 }, [1, 2, 3, 4, 5, 6, 7, 8],
  ];
  for (const name of ['pacman', 'superpac'] as const) {
    const g = games[name];
    const type = name === 'pacman' ? 'waves' : 'n15xx';
    for (const bad of badTables) {
      const r = new SynthRouter(48000, { cushion: 4, max: 9, waves: syntheticWaves });
      let threw = false;
      try { r.onMessage({ type, waves: bad }); } catch { threw = true; }
      for (let i = 0; i < 8; i++) r.onMessage(g.frame(i));
      const silent = pull(r, 30);
      r.onMessage(g.setup);
      pull(r, 3);
      for (let i = 0; i < 8; i++) r.onMessage(g.frame(i));
      const after = pull(r, 40);
      check(!threw && silent.every((x) => x === 0) && same(after, freshRun(g)),
        `${type} setup with bad waveforms (${JSON.stringify(bad)?.slice(0, 40)}): no throw, silence, then a good setup plays`);
    }
    let threw = false;
    try {
      const opened = new SynthRouter(48000, name === 'pacman'
        ? { cushion: 4, max: 9, waves: badTables[0] as never }
        : { cushion: 4, max: 9, waves: null, synth: 'n15xx', n15xx: badTables[3] as never });
      for (let i = 0; i < 8; i++) opened.onMessage(g.frame(i));
      check(pull(opened, 30).every((x) => x === 0), `${name}: a worklet opened with bad waveforms plays silence`);
    } catch { threw = true; }
    check(!threw, `${name}: a worklet opened with bad waveforms does not throw`);
  }

  // waveform rows may be typed arrays (structured clones of a Uint8Array PROM slice): the same sound as number rows
  const typed = new SynthRouter(48000, { cushion: 4, max: 9 });
  typed.onMessage({ type: 'n15xx', waves: spWaves.map((w) => Uint8Array.from(w)) });
  pull(typed, 3);
  for (let i = 0; i < 8; i++) typed.onMessage(f15(i));
  const typedOut = pull(typed, 40);
  check(peakOf(typedOut) > 0 && same(typedOut, freshRun(games.superpac)), 'waveform rows as Uint8Array play as number rows do');
}

console.log(fails ? `${fails} failures` : 'AUDIO WORKLET OK');
process.exit(fails ? 1 : 0);
