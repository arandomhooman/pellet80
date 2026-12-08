// Pure ROM-free unit tests for the sound driver: WsgSynthCore (src/board/worklet-core.ts), the sound driver's messages
// (src/stream-audio.ts: LiveSound) and the worklet's router (src/wsg-worklet.ts: SynthRouter).
// Uses synthetic sine/square waveforms (zero copyrighted sound PROM bytes).
import {
  WSG_ENABLE, WSG_ENABLED, WSG_FRAME, WSG_LOG, WSG_LOGGED, WsgSynthCore, isWsgFrame, isWsgLogFrame,
  type WsgFrame, type WsgRegTuple,
} from '../src/board/worklet-core.ts';
import { LiveSound } from '../src/stream-audio.ts';
import { SynthRouter, type SynthOptions } from '../src/wsg-worklet.ts';
import { N15XX_ENABLED, N15XX_LOG, N15XX_LOGGED, N15xxSynthCore } from '../src/mappy/n15xx-core.ts';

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
//     the resampler shows here. The same sequence sent as logged frames without a log (the frame a machine sends when
//     its log is too long) gives the same hash: such a frame plays its registers from its start, as a 9-number one.
const GOLDEN = { samples: 2304000, hash: 'e1a852d6' };
/** A seeded pseudo-random source (mulberry32). */
const seeded = (seed: number) => {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
/** The bits of every output sample at three rates, hashed, for a frame source (a new one for each rate) run through
 *  process() with bursty pushes, underruns and flushes. */
function hashRun(seed: number, source: () => (rnd: () => number) => WsgRegTuple | WsgFrame) {
  const rnd = seeded(seed);
  const int = (n: number) => Math.floor(rnd() * n);
  let hash = 2166136261, samples = 0;
  const bits = new Uint32Array(1), f32 = new Float32Array(bits.buffer);
  for (const rate of [44100, 48000, 96000]) {
    const core = new WsgSynthCore(rate, 4, 9, syntheticWaves);
    const block = new Float32Array(128);
    const frame = source();
    for (let step = 0; step < 6000; step++) {
      const posts = rnd() < 0.02 ? 12 : int(4) === 0 ? 0 : 1;
      for (let k = 0; k < posts; k++) core.pushFrame(frame(rnd));
      if (rnd() < 0.002) core.flush();
      core.process(block);
      for (let i = 0; i < 128; i++) { f32[0] = block[i]; hash = Math.imul(hash ^ bits[0], 16777619) >>> 0; }
      samples += 128;
    }
  }
  return { samples, hash: hash.toString(16).padStart(8, '0') };
}
/** GOLDEN's frames: tones and silence, each held for 1 to 8 frames. */
function tupleSource() {
  let held = 0;
  let fr: number[] = [];
  return (rnd: () => number) => {
    const int = (n: number) => Math.floor(rnd() * n);
    const vol = () => (rnd() < 0.3 ? 0 : int(16));
    if (held <= 0) {
      fr = rnd() < 0.25
        ? [int(0x100000), int(0x10000) << 4, int(0x10000) << 4, 0, 0, 0, int(8), int(8), int(8)]
        : [int(0x100000), int(0x10000) << 4, int(0x10000) << 4, vol(), vol(), vol(), int(8), int(8), int(8)];
      held = 1 + int(8);
    }
    held--;
    return fr.slice() as unknown as WsgRegTuple;
  };
}
/** The 32 registers a 9-number frame stands for (frequencies 1 and 2 have no low nibble). */
function regsOfTuple(t: readonly number[]): number[] {
  const R = new Array<number>(32).fill(0);
  for (let k = 0; k < 5; k++) R[0x10 + k] = (t[0] >> (4 * k)) & 15;
  for (let k = 0; k < 4; k++) { R[0x16 + k] = (t[1] >> (4 * k + 4)) & 15; R[0x1b + k] = (t[2] >> (4 * k + 4)) & 15; }
  [R[0x15], R[0x1a], R[0x1f], R[0x05], R[0x0a], R[0x0f]] = [t[3], t[4], t[5], t[6], t[7], t[8]];
  return R;
}
/** A logged WSG frame (src/board/worklet-core.ts: WsgFrame): the 32 end-of-frame registers, sound enable, and the
 *  writes as [sample, register, value] (null: no log). */
function logFrame(regs: ArrayLike<number>, enabled: boolean, log: readonly (readonly [number, number, number])[] | null): WsgFrame {
  const n = log ? log.length : 0;
  const f = new Int32Array(WSG_LOG + n);
  f[0] = (enabled ? WSG_ENABLED : 0) | (log ? WSG_LOGGED : 0) | (n << 8);
  for (let r = 0; r < 32; r++) f[1 + (r >> 3)] |= (regs[r] & 15) << ((r & 7) << 2);
  log?.forEach(([at, r, v], i) => { f[WSG_LOG + i] = (at << 16) | (r << 8) | v; });
  return f;
}
{
  const got = hashRun(0x5eed1234, tupleSource);
  check(got.samples === GOLDEN.samples && got.hash === GOLDEN.hash,
    `WSG output bit-identical to the pinned core (${JSON.stringify(got)} vs ${JSON.stringify(GOLDEN)})`);
  const unlogged = hashRun(0x5eed1234, () => {
    const tuples = tupleSource();
    return (rnd) => logFrame(regsOfTuple(tuples(rnd)), true, null);
  });
  check(unlogged.samples === GOLDEN.samples && unlogged.hash === GOLDEN.hash,
    `logged frames without a log play as 9-number frames do (${JSON.stringify(unlogged)} vs ${JSON.stringify(GOLDEN)})`);
}

// 3c. Logged WSG frames: each write takes effect from its own 192 kHz sample, by MAME 0.289's rules (sound/namco.cpp).
//     A direct model of the chip, one 192 kHz sample at a time, gives the raw samples the core must make; then the
//     end-of-frame resync, flush, the frame check, and a pinned hash of the logged path.
{
  const rawOf = (c: WsgSynthCore) => (c as unknown as { raw: Float32Array }).raw;
  // the core's waveforms: each one's mean taken off, scaled by 1 / (3 x 15 x the largest |sample - mean|)
  const means = syntheticWaves.map((w) => w.reduce((a, x) => a + x, 0) / 32);
  const full = 3 * 15 * Math.max(...syntheticWaves.flatMap((w, k) => w.map((x) => Math.abs(x - means[k]))));
  const W = syntheticWaves.map((w, k) => w.map((x) => Math.fround((x - means[k]) / full)));
  /** MAME's WSG: the registers, sound enable and the counters; play() makes one frame's raw samples. */
  class Model {
    R = new Array<number>(32).fill(0);
    on = false;
    cnt = [0, 0, 0];
    fresh = true;
    frame(f: WsgFrame): Float64Array {
      const end = Array.from({ length: 32 }, (_, r) => (f[1 + (r >> 3)] >>> ((r & 7) << 2)) & 15);
      const logged = (f[0] & WSG_LOGGED) !== 0;
      const settle = () => { this.R = end.slice(); this.on = (f[0] & WSG_ENABLED) !== 0; };
      if (!logged || this.fresh) settle();
      this.fresh = false;
      const ev = logged ? Array.from(f.subarray(WSG_LOG), (w) => [w >>> 16, (w >>> 8) & 255, w & 255]) : [];
      const s192 = new Float64Array(WSG_FRAME);
      let e = 0;
      for (let s = 0; s < WSG_FRAME; s++) {
        for (; e < ev.length && ev[e][0] === s; e++) {
          if (ev[e][1] === WSG_ENABLE) this.on = ev[e][2] === 1; else this.R[ev[e][1]] = ev[e][2];
        }
        if (!this.on) continue;
        const R = this.R;
        for (let v = 0; v < 3; v++) {
          const vol = R[0x15 + 5 * v];
          if (!vol) continue;
          const b = 5 * v;
          const fq = (v === 0 ? R[0x10] : 0) | (R[b + 0x11] << 4) | (R[b + 0x12] << 8) | (R[b + 0x13] << 12) | (R[b + 0x14] << 16);
          s192[s] += W[[R[5], R[10], R[15]][v] & 7][(this.cnt[v] >>> 16) & 31] * vol;
          this.cnt[v] = (this.cnt[v] + fq) & 0x1fffff;
        }
      }
      for (; e < ev.length; e++) if (ev[e][1] === WSG_ENABLE) this.on = ev[e][2] === 1; else this.R[ev[e][1]] = ev[e][2];
      if (logged) settle();
      const raw = new Float64Array(WSG_FRAME / 2);
      for (let i = 0; i < raw.length; i++) raw[i] = (s192[2 * i] + s192[2 * i + 1]) / 2;
      return raw;
    }
  }
  /** Random logged frames, as a board makes them: writes at increasing samples (to the voices' registers, now and
   *  then to sound enable or a register no voice reads), the end-of-frame registers the writes leave, and now and
   *  then a change the log missed. */
  const randomFrames = (seed: number, n: number) => {
    const rnd = seeded(seed), int = (k: number) => Math.floor(rnd() * k);
    const R = new Array<number>(32).fill(0);
    let on = true;
    const REGS = [0x05, 0x0a, 0x0f, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f];
    const out: WsgFrame[] = [];
    for (let k = 0; k < n; k++) {
      const at = Array.from({ length: int(14) }, () => int(WSG_FRAME + 1)).sort((a, b) => a - b);
      const log = at.map((s): [number, number, number] => {
        const pick = rnd();
        if (pick < 0.06) { on = !on; return [s, WSG_ENABLE, on ? 1 : 0]; }
        const r = pick < 0.1 ? int(5) : REGS[int(REGS.length)];
        R[r] = (r & 0x1f) === 0x15 || r === 0x1a || r === 0x1f ? (rnd() < 0.2 ? 0 : 1 + int(15)) : int(16);
        return [s, r, R[r]];
      });
      if (rnd() < 0.15) R[REGS[int(REGS.length)]] = int(16);      // a change the log missed
      if (rnd() < 0.05) on = !on;
      out.push(logFrame(R, on, log));
    }
    return out;
  };

  // the raw samples, frame by frame, against the model
  {
    const core = new WsgSynthCore(48000, 4, 9, syntheticWaves), model = new Model();
    let worst = 0, sounding = 0;
    for (const f of randomFrames(0x51ed, 300)) {
      rawOf(core).fill(0);
      core.renderFrame(f);
      const want = model.frame(f), got = rawOf(core);
      for (let i = 0; i < want.length; i++) worst = Math.max(worst, Math.abs(got[i] - want[i]));
      if (want.some((x) => x !== 0)) sounding++;
    }
    check(worst < 1e-6 && sounding > 100,
      `logged frames: the raw samples equal MAME's arithmetic sample by sample (largest difference ${worst.toExponential(2)}, ${sounding} frames with sound)`);
  }
  // a volume written at an odd sample sounds from the second half of a raw pair on
  {
    const R = regsOfTuple([0x3000, 0, 0, 0, 0, 0, 1, 0, 0]);
    const core = new WsgSynthCore(48000, 4, 9, syntheticWaves);
    core.renderFrame(logFrame(R, true, []));
    rawOf(core).fill(0);
    core.renderFrame(logFrame(regsOfTuple([0x3000, 0, 0, 9, 0, 0, 1, 0, 0]), true, [[1001, 0x15, 9]]));
    const raw = rawOf(core);
    check(raw.subarray(0, 500).every((x) => x === 0) && raw[500] === Math.fround(W[1][0] * 4.5) && raw[501] !== 0,
      `a write at sample 1001 takes effect from that sample (raw 499 ${raw[499]}, 500 ${raw[500]}, 501 ${raw[501]})`);
  }
  // the end-of-frame registers put right what the log missed: a frame that ends in another state than its log leaves
  // plays as if the change were logged at the frame's end (one voice, so that both add the same samples in the same
  // order)
  {
    const tone = regsOfTuple([0, 0x1800, 0, 0, 8, 0, 0, 1, 0]);
    const quiet = tone.slice();
    quiet[0x1a] = 0;
    const play = (frames: WsgFrame[]) => {
      const core = new WsgSynthCore(48000, 4, 9, syntheticWaves);
      for (const f of frames) core.pushFrame(f);
      return frames.map((f) => core.renderFrame(f)).flatMap((x) => [...x]);
    };
    const loud = (x: number[], k: number) => x.slice(792 * k + 100, 792 * (k + 1)).some((v) => v !== 0);
    const missed = play([logFrame(tone, true, []), logFrame(quiet, true, []), logFrame(quiet, true, []), logFrame(tone, false, []), logFrame(tone, false, [])]);
    const logged = play([logFrame(tone, true, []), logFrame(quiet, true, [[WSG_FRAME, 0x1a, 0]]), logFrame(quiet, true, []),
      logFrame(tone, false, [[WSG_FRAME, WSG_ENABLE, 0]]), logFrame(tone, false, [])]);
    check(loud(missed, 1) && !loud(missed, 2) && !loud(missed, 4) && missed.every((x, i) => x === logged[i]),
      'a register or sound enable change the log missed takes effect at the end of its frame');
  }
  // flush: what follows plays exactly as on a new core
  {
    const frames = randomFrames(0xf1, 40);
    const run = (core: WsgSynthCore, fs: WsgFrame[]) => {
      const out: number[] = [];
      for (const f of fs) out.push(...core.renderFrame(f));
      return out;
    };
    const a = new WsgSynthCore(48000, 4, 9, syntheticWaves);
    run(a, frames.slice(0, 20));
    a.flush();
    const after = run(a, frames.slice(20)), fresh = run(new WsgSynthCore(48000, 4, 9, syntheticWaves), frames.slice(20));
    check(after.some((x) => x !== 0) && after.every((x, i) => x === fresh[i]), 'logged frames after a flush play as on a new core');
  }
  // the frame check: whole frames pass, anything that could read past the frame or a waveform does not
  {
    const R = regsOfTuple([0xfffff, 0xffff0, 0xffff0, 15, 15, 15, 7, 7, 7]);
    const good = [logFrame(R, true, []), logFrame(R, false, null), logFrame(R, true, [[0, 0x1f, 15], [0, WSG_ENABLE, 1], [WSG_FRAME, 0, 0]]),
      logFrame(R, true, Array.from({ length: 255 }, (_, i) => [i, i & 31, 15] as const))];
    check(good.every(isWsgLogFrame), 'logged WSG frames at the extremes are whole');
    const bad: unknown[] = [
      new Int32Array(4), new Uint32Array(logFrame(R, true, [])), logFrame(R, true, []).subarray(0, 4), [...logFrame(R, true, [])],
      Int32Array.of(4, 0, 0, 0, 0), Int32Array.of(WSG_LOGGED | (2 << 8), 0, 0, 0, 0, 0), Int32Array.of(1 << 8, 0, 0, 0, 0, 0),
      Int32Array.of(WSG_LOGGED, 0, 0, 0, 0, 0), logFrame(R, true, [[WSG_FRAME + 1, 0, 0]]), logFrame(R, true, [[20, 0, 0], [10, 0, 0]]),
      logFrame(R, true, [[0, 33, 0]]), logFrame(R, true, [[0, 0, 16]]), logFrame(R, true, [[0, WSG_ENABLE, 2]]),
      Int32Array.of(WSG_LOGGED | (1 << 8), 0, 0, 0, 0, -1),
    ];
    const passed = bad.map((d, i) => (isWsgLogFrame(d) ? i : -1)).filter((i) => i >= 0);
    check(passed.length === 0, `malformed logged WSG frames fail the check (passed: ${passed.join(', ') || 'none'})`);
  }
  // the logged path, bit for bit: random logged frames (and now and then one without its log) through process() at
  // three rates. GOLDEN_LOG is the hash with the core test/refcheck/pac-sound.mjs measured against MAME 0.289.
  {
    const GOLDEN_LOG = { samples: 2304000, hash: '81919522' };
    const got = hashRun(0x10910a, () => {
      const frames = randomFrames(0xab1e, 4000);
      let k = 0;
      return (rnd) => {
        const f = frames[k++ % frames.length];
        return rnd() < 0.03 ? logFrame(Array.from({ length: 32 }, (_, r) => (f[1 + (r >> 3)] >>> ((r & 7) << 2)) & 15), (f[0] & 1) === 1, null) : f;
      };
    });
    check(got.samples === GOLDEN_LOG.samples && got.hash === GOLDEN_LOG.hash,
      `WSG logged-frame output bit-identical to the pinned core (${JSON.stringify(got)} vs ${JSON.stringify(GOLDEN_LOG)})`);
  }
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

// 6. The sound chip's setup and frames: the WSG's waveforms reach the worklet, and each frame is posted as the machine
//    packed it (the Int32Array with the frame's writes, or a 9-number array), only while the stream plays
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
  const regs = logFrame(regsOfTuple([0x2400, 0x1800, 0x0c00, 12, 8, 6, 0, 1, 0]), true, [[200, 0x15, 12]]);
  const tuple = [0x2400, 0x1800, 0x0c00, 12, 8, 6, 0, 1, 0] as const;
  s.pushFrame({ kind: 'wsg', regs });
  s.pushFrame({ kind: 'wsg', regs: tuple });
  check(posted.length === 2 && posted[0] === regs && posted[1] === tuple,
    `a WSG frame is posted as it was packed (${JSON.stringify(posted)})`);
  s.setup({ kind: 'wsg', waves: syntheticWaves });
  check(posted.length === 3 && (posted[2] as { type?: string }).type === 'waves',
    'setup() with the worklet open posts the waveforms to it');
  s.setMuted(true);
  s.pushFrame({ kind: 'wsg', regs });
  check(posted.length === 3, 'no frame is posted while muted');
  g.AudioWorkletNode = saved;
}

// 7. Switching boards in one session: what reaches the worklet. A Pac-Man session posts the waves message, its
//    Int32Array frames and 'flush', the same after a Super Pac-Man session; the 15XX gets its own setup message and
//    Uint32Array frames; a stream opened late is set up for the board set up last.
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
  const wsgRegs = logFrame(regsOfTuple([0x2400, 0x1800, 0x0c00, 12, 8, 6, 0, 1, 0]), true, [[180, 0x15, 12]]);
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
      : m instanceof Int32Array ? `i32[${[...m].join(',')}]`
        : typeof m === 'string' ? m : JSON.stringify(Object.keys(m as object));

  const a = await open(() => {});
  pacSession(a.s);
  const pacOnly = a.posted.map(shape);
  check(JSON.stringify(Object.keys(a.options ?? {})) === '["cushion","max","waves"]' && a.options?.waves === null,
    `a stream opened before any setup has the old options (${JSON.stringify(a.options)})`);
  check(JSON.stringify(pacOnly) === JSON.stringify(['["type","waves"]', shape(wsgRegs), shape(wsgRegs), 'flush']),
    `a Pac-Man session posts the waves message, its Int32Array frames and 'flush' (${JSON.stringify(pacOnly)})`);

  a.posted.length = 0;
  a.s.setup({ kind: 'n15xx', waves: spWaves });
  a.s.pushFrame({ kind: 'n15xx', regs: words });
  a.s.flushStream();
  const sp = a.posted;
  check(sp.length === 3 && (sp[0] as { type?: string }).type === 'n15xx' && (sp[0] as { waves?: unknown }).waves === spWaves &&
    sp[1] instanceof Uint32Array && sp[1] === words && sp[2] === 'flush',
    `a Super Pac-Man session posts its setup, Uint32Array frames and 'flush' (${JSON.stringify(sp.map(shape))})`);
  check(!sp.some((m) => Array.isArray(m) || m instanceof Int32Array),
    'no 15XX message is a plain array or an Int32Array (the e2e shim counts those as WSG frames)');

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
//    Waveforms that are not 8 rows of 32 leave that chip silent until a good setup. Pac-Man's frames are sent both as
//    9-number frames and as logged ones.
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
  const logTone = (i: number) => {
    const t = tone(i);
    return logFrame(regsOfTuple(t), true, [[100 + 7 * i, 0x15, t[3]], [900, 0x16, (t[1] >> 4) & 15], [901, 0x1f, t[5]]]);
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
    paclog: { open: { waves: syntheticWaves }, setup: { type: 'waves', waves: syntheticWaves }, frame: logTone },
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
  for (const [a, b] of [['pacman', 'mspac'], ['pacman', 'superpac'], ['superpac', 'pacman'], ['superpac', 'pacnpal'],
    ['paclog', 'superpac'], ['superpac', 'paclog'], ['pacman', 'paclog']] as const) {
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
    new Int32Array(4), Int32Array.of(WSG_LOGGED | (3 << 8), 0, 0, 0, 0, 0), Int32Array.of(0x10, 0, 0, 0, 0),
    Int32Array.of(WSG_ENABLED | WSG_LOGGED | (1 << 8), 0, 0, 0x000f0000, 0, (3169 << 16) | 0x150f),
    Int32Array.of(WSG_ENABLED | WSG_LOGGED | (2 << 8), 0, 0, 0, 0, (20 << 16) | 0x150f, (10 << 16) | 0x150f),
    Int32Array.of(WSG_ENABLED | WSG_LOGGED | (1 << 8), 0, 0, 0, 0, (20 << 16) | 0x2102),
    Int32Array.of(WSG_ENABLED | WSG_LOGGED | (1 << 8), 0, 0, 0, 0, (20 << 16) | 0x1510),
    Int32Array.of(WSG_ENABLED | WSG_LOGGED | (1 << 8), 0, 0, 0, 0, -1),
    null, undefined, 42, 'other', {}, { type: 'other' }, { type: 42, waves: syntheticWaves },
  ];
  for (const name of ['pacman', 'paclog', 'superpac'] as const) {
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

// 9. Resampler fast path (w1 === 0, single-phase integer-step kernel, shared kernel cache): bit-for-bit identical to
//    the full 257-phase table[r0+i]*w0 + table[r1+i]*w1 expression at 44.1 / 48 / 96 kHz on both synth cores.
{
  const PHASES = 256;
  function refResampler(rawRate: number, spf: number, rate: number) {
    const step = rawRate / rate;
    const cutoff = Math.min(0.46 * rate, 20000) / rawRate;
    const half = Math.ceil(12 / (2 * cutoff)), taps = 2 * half;
    const table = new Float32Array((PHASES + 1) * taps);
    for (let p = 0; p <= PHASES; p++) {
      const frac = p / PHASES;
      let sum = 0;
      for (let t = 0; t < taps; t++) {
        const d = frac - (t - half + 1), u = d / half;
        const win = Math.abs(u) >= 1 ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u);
        const arg = 2 * cutoff * d;
        const h = (arg === 0 ? 1 : Math.sin(Math.PI * arg) / (Math.PI * arg)) * win;
        table[p * taps + t] = h;
        sum += h;
      }
      for (let t = 0; t < taps; t++) table[p * taps + t] /= sum;
    }
    const buf = new Float32Array(spf + 4 * half + 8);
    const out = new Float32Array(Math.ceil(spf / step) + 4);
    let len = 0, bufStart = 0, next = 0, bufSilent = true;
    return (raw: Float32Array | null): Float32Array => {
      if (raw === null) {
        if (bufSilent) {
          const newLen = len + spf, lastAvail = bufStart + newLen - 1;
          let end = next;
          while (Math.floor(end * step) + half <= lastAvail) end++;
          const n = end - next;
          next = end;
          const keepFrom = Math.max(bufStart, Math.floor(next * step) - half + 1);
          len = newLen - (keepFrom - bufStart);
          bufStart = keepFrom;
          buf.fill(0, 0, len);
          out.fill(0, 0, n);
          return out.slice(0, n);
        }
        buf.fill(0, len, len + spf);
      } else {
        buf.set(raw, len);
        bufSilent = false;
      }
      len += spf;
      const lastAvail = bufStart + len - 1;
      let end = next;
      while (Math.floor(end * step) + half <= lastAvail) end++;
      const outLen = end - next, t0 = next * step - bufStart;
      for (let j = 0; j < outLen; j++) {
        const t = t0 + j * step, c = Math.floor(t);
        const pf = (t - c) * PHASES, p = Math.floor(pf), w1 = pf - p, w0 = 1 - w1;
        const r0 = p * taps, r1 = r0 + taps, k0 = c - half + 1;
        let s = 0;
        if (k0 >= 0 && k0 + taps <= len) {
          for (let i = 0; i < taps; i++) s += buf[k0 + i] * (table[r0 + i] * w0 + table[r1 + i] * w1);
        } else {
          for (let i = 0; i < taps; i++) {
            const idx = k0 + i;
            if (idx >= 0 && idx < len) s += buf[idx] * (table[r0 + i] * w0 + table[r1 + i] * w1);
          }
        }
        out[j] = s;
      }
      next = end;
      const keepFrom = Math.max(bufStart, Math.floor(next * step) - half + 1);
      buf.copyWithin(0, keepFrom - bufStart, len);
      len -= keepFrom - bufStart;
      bufStart = keepFrom;
      if (raw === null && spf > 2 * half + 2) bufSilent = true;
      return out.slice(0, outLen);
    };
  }
  const bitsEqual = (a: Float32Array, b: Float32Array): boolean => {
    if (a.length !== b.length) return false;
    const ua = new Uint32Array(a.buffer, a.byteOffset, a.length);
    const ub = new Uint32Array(b.buffer, b.byteOffset, b.length);
    for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false;
    return true;
  };
  const spWaves = syntheticWaves.map((w, k) => w.map((x, i) => (x + i + k) & 15));
  const word15 = (freq: number, vol: number, wave = 0) => ((freq & 0xfffff) | ((wave & 7) << 20) | ((vol & 15) << 23)) >>> 0;
  const wsgFrames: (WsgRegTuple | WsgFrame)[] = Array.from({ length: 30 }, (_, i) => {
    if (i === 5 || i === 6 || i === 18) return [0x2000, 0, 0, 0, 0, 0, 0, 0, 0] as const;
    if (i % 2 === 0) return [0x1c00 + i * 97, 0x1200 + i * 53, 0x0b00, 13, 9, 5, i & 7, 1, 0] as const;
    const R = regsOfTuple([0x2400 + i * 41, 0x1500, 0x0d00, 11, 7, 4, i & 7, 0, 1]);
    return logFrame(R, true, [[100 + i * 20, 0x15, 11], [1500, 0x1a, 7]]);
  });
  const n15Frames = Array.from({ length: 30 }, (_, i) => {
    const f = new Uint32Array(N15XX_LOG + (i % 2 === 0 ? 0 : 2));
    if (i === 5 || i === 6 || i === 18) { f[0] = 0; return f; }
    f[0] = N15XX_ENABLED | (i % 2 === 0 ? 0 : N15XX_LOGGED | (2 << 8));
    f[1] = word15(7000 + i * 311, 14, i & 7);
    f[3] = word15(13000 + i * 197, 10, (i + 2) & 7);
    if (i % 2 !== 0) {
      f[N15XX_LOG] = ((250 << 16) | (3 << 8) | 14) >>> 0;
      f[N15XX_LOG + 1] = ((1800 << 16) | (19 << 8) | 10) >>> 0;
    }
    return f;
  });
  const checkCore = <F>(label: string, core: WsgSynthCore | N15xxSynthCore, rawRate: number, spf: number, rate: number, frames: F[]) => {
    const ref = refResampler(rawRate, spf, rate);
    const rawArr = (core as unknown as { raw: Float32Array }).raw;
    let total = 0, nonZero = 0, bad = 0;
    for (const f of frames) {
      // sentinel in raw to detect whether synth() wrote samples or returned false (silent)
      rawArr[0] = NaN;
      const got = (core as unknown as { renderFrame(x: F): Float32Array }).renderFrame(f);
      const silent = Number.isNaN(rawArr[0]) || (rawArr.every((x) => x === 0) && got.every((x) => x === 0));
      const want = ref(silent ? null : rawArr);
      if (!bitsEqual(got, want)) bad++;
      total += got.length;
      for (let i = 0; i < got.length; i++) if (got[i] !== 0) nonZero++;
    }
    check(bad === 0 && total > 10000 && nonZero > 5000,
      `${label}: bit-identical to reference resampler across ${total} samples (${bad} differing frames)`);
  };
  // Test 48 kHz first, then 96 kHz, then 44.1 kHz (checks single-phase cache never shadows full-phase cache).
  for (const rate of [48000, 96000, 44100]) {
    checkCore(`WsgSynthCore @ ${rate} Hz`, new WsgSynthCore(rate, 4, 9, syntheticWaves), 96000, 1584, rate, wsgFrames);
    checkCore(`N15xxSynthCore @ ${rate} Hz (raw 96k)`, new N15xxSynthCore(rate, 4, 9, spWaves), 96000, 1584, rate, n15Frames);
    checkCore(`N15xxSynthCore @ ${rate} Hz (raw 192k)`, new N15xxSynthCore(rate, 4, 9, spWaves, { rawRate: 192000 }), 192000, 3168, rate, n15Frames);
  }
  const shared = new SynthRouter(48000, { synth: 'n15xx', waves: syntheticWaves, n15xx: spWaves });
  const kw = (shared.wsg as unknown as { k: object }).k;
  const kn = (shared.n15xx as unknown as { k: object }).k;
  check(kw === kn, 'SynthRouter shares the built resampler kernel between WSG and 15XX');
}

console.log(fails ? `${fails} failures` : 'AUDIO WORKLET OK');
process.exit(fails ? 1 : 0);
