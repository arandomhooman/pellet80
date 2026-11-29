// Pure ROM-free unit tests for WsgSynthCore (src/mspac/worklet-core.ts).
// Uses synthetic sine/square waveforms (zero copyrighted sound PROM bytes).
import { WsgSynthCore } from '../src/mspac/worklet-core.ts';
import { LiveSound } from '../src/stream-audio.ts';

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
  check(core.q.length <= 9, `overflow trimmed queue (${core.q.length})`);
  const block = new Float32Array(128);
  let nonZero = 0;
  for (let b = 0; b < 30; b++) {
    core.process(block);
    for (let i = 0; i < block.length; i++) if (Math.abs(block[i]) > 1e-4) nonZero++;
  }
  check(nonZero > 500, `process() produced active audio (${nonZero} non-zero samples)`);
  core.flush();
  check(core.q.length === 0 && !core.on && core.cur === null, 'flush resets playback queue');
  block.fill(1);
  core.process(block);
  check(block.every((s) => s === 0), 'process() after flush outputs silence');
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
  check(resumeCalls === 2 && fakeCtx.state === 'running', `unlock() recovers from stuck pending resume (${resumeCalls}, ${fakeCtx.state})`);
}

// 5. Regression: suspend() / setHidden(true) called while ctx.resume() is still in-flight must re-suspend once resume resolves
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
  check(state === 'suspended' && suspendCalls >= 1, `in-flight resume re-suspends when held (${state}, suspendCalls=${suspendCalls})`);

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

console.log(fails ? `${fails} failures` : 'AUDIO WORKLET OK');
process.exit(fails ? 1 : 0);
