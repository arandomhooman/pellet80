// Pure ROM-free unit tests for the Super Pac-Man board's sound: the 15XX synthesizer (src/mappy/n15xx-core.ts), the
// frame packing (src/mappy/sound.ts) and the worklet's switching between the WSG and the 15XX (src/wsg-worklet.ts:
// SynthRouter). Synthetic waveforms only (zero sound PROM bytes).
import { WsgSynthCore } from '../src/board/worklet-core.ts';
import { N15XX_ENABLED, N15XX_GAIN, N15XX_LOG, N15XX_LOGGED, N15XX_RATE, N15xxSynthCore, isN15xxFrame } from '../src/mappy/n15xx-core.ts';
import { N15XX_MAX_WRITES, n15xxFrame, n15xxSetup, n15xxWords, n15xxWrite } from '../src/mappy/sound.ts';
import { SynthRouter } from '../src/wsg-worklet.ts';

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
declare const process: { exit(c: number): void };

// waveform 0: sine around 7.5; 1: square 15/0; 2: saw 0..15 (twice); 3: half-amplitude sine; 4-7: square
const waves = Array.from({ length: 8 }, (_, w) => Array.from({ length: 32 }, (_, i) => {
  if (w === 0) return Math.round(7.5 + 7.5 * Math.sin((2 * Math.PI * i) / 32));
  if (w === 2) return i & 15;
  if (w === 3) return Math.round(7.5 + 3.5 * Math.sin((2 * Math.PI * i) / 32));
  return i < 16 ? 15 : 0;
}));
const prom = waves.flat();

/** A voice word: the voice's registers as a frame carries them. */
const word = (freq: number, vol: number, wave = 0, phase = 0) =>
  ((freq & 0xfffff) | ((wave & 7) << 20) | ((vol & 15) << 23) | ((phase & 31) << 27)) >>> 0;
/** A frame without a write log: the voices' registers take effect at the frame's start. */
const frame = (voices: Record<number, number>, enabled = true) => {
  const f = new Uint32Array(N15XX_LOG);
  f[0] = enabled ? N15XX_ENABLED : 0;
  for (const [v, w] of Object.entries(voices)) f[1 + Number(v)] = w;
  return f;
};
/** A frame with a write log: [192 kHz sample in the frame, register, value] in order, and the registers it ends with. */
const logged = (end: Record<number, number>, writes: readonly (readonly [number, number, number])[], enabled = true) => {
  const f = new Uint32Array(N15XX_LOG + writes.length);
  f[0] = (enabled ? N15XX_ENABLED : 0) | N15XX_LOGGED | (writes.length << 8);
  for (const [v, w] of Object.entries(end)) f[1 + Number(v)] = w;
  writes.forEach(([at, off, val], i) => { f[N15XX_LOG + i] = ((at << 16) | (off << 8) | val) >>> 0; });
  return f;
};
const freqFor = (hz: number) => Math.round((hz * 2 ** 23) / N15XX_RATE);
const hzOf = (freq: number) => (freq * N15XX_RATE) / 2 ** 23;
/** The register writes that set voice v to (freq, vol, wave): volume, then the three frequency bytes. */
const voiceWrites = (v: number, freq: number, vol: number, wave: number, at: readonly number[]) => [
  [at[0], 8 * v + 3, vol], [at[1], 8 * v + 4, freq & 0xff], [at[2], 8 * v + 5, (freq >> 8) & 0xff],
  [at[3], 8 * v + 6, ((freq >> 16) & 15) | (wave << 4)],
] as const;

function render(core: N15xxSynthCore, frames: Uint32Array[]): Float32Array {
  const parts = frames.map((f) => core.renderFrame(f));
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const repeat = (f: Uint32Array, n: number) => Array.from({ length: n }, () => f);
const rms = (a: Float32Array, from = 0, to = a.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] * a[i];
  return Math.sqrt(s / Math.max(1, to - from));
};
const peak = (a: Float32Array, from = 0, to = a.length) => {
  let p = 0;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(a[i]));
  return p;
};
const maxDiff = (a: Float32Array, b: Float32Array, from = 0, to = Math.min(a.length, b.length)) => {
  let d = 0;
  for (let i = from; i < to; i++) d = Math.max(d, Math.abs(a[i] - b[i]));
  return d;
};
/** Pitch from upward zero crossings, interpolated, over [from, to). */
function pitch(a: Float32Array, rate: number, from = 0, to = a.length): number {
  let first = -1, last = -1, n = 0;
  for (let i = from + 1; i < to; i++) {
    if (a[i - 1] < 0 && a[i] >= 0) {
      const t = i - 1 + a[i - 1] / (a[i - 1] - a[i]);
      if (first < 0) first = t; else n++;
      last = t;
    }
  }
  return n > 0 ? (n * rate) / (last - first) : 0;
}
const core = (rate = 48000, rawRate: 96000 | 192000 = 96000) => new N15xxSynthCore(rate, 4, 9, waves, { rawRate });

// 1. Silence: no waveforms, all volumes 0, sound disabled
{
  const bare = new N15xxSynthCore(48000);
  const out = render(bare, repeat(frame({ 0: word(freqFor(440), 15) }), 3));
  check(out.length > 2000 && out.every((s) => s === 0), 'no waveforms loaded -> exact silence');
  const s0 = render(core(), repeat(frame({ 0: word(freqFor(440), 0), 5: word(freqFor(1000), 0) }), 3));
  check(s0.every((s) => s === 0), 'all volumes 0 -> exact silence');
  const regs = new Uint8Array(64);
  regs[3] = 15; regs[4] = 0x34; regs[5] = 0x12; regs[6] = 0x01;
  const off = render(core(), repeat(n15xxWords(regs, false), 3));
  check(off.every((s) => s === 0), 'sound disabled -> exact silence');
}

// 2. Frequency to pitch: f = freq * 192000 / 2^23, at 44.1 / 48 / 96 kHz output and with either raw rate
for (const rate of [44100, 48000, 96000]) {
  for (const rawRate of [96000, 192000] as const) {
    for (const hz of [110, 440, 1760, 5000]) {
      const f = freqFor(hz);
      const out = render(core(rate, rawRate), repeat(frame({ 2: word(f, 15) }), 40));
      const got = pitch(out, rate, rate / 10);
      check(Math.abs(got - hzOf(f)) < hzOf(f) * 0.002,
        `${rate} Hz out, raw ${rawRate}: freq ${f} plays ${got.toFixed(2)} Hz, expected ${hzOf(f).toFixed(2)}`);
    }
  }
}

// 3. Volume is linear: volume 15 vs 5 is 3x the level; the level matches the chip's scale times N15XX_GAIN
{
  const loud = render(core(), repeat(frame({ 0: word(freqFor(50), 15, 1) }), 20));   // slow square: flat tops
  const quiet = render(core(), repeat(frame({ 0: word(freqFor(50), 5, 1) }), 20));
  const ratio = rms(loud, 2000) / rms(quiet, 2000);
  check(Math.abs(ratio - 3) < 0.01, `volume 15 / volume 5 level ratio ${ratio.toFixed(4)}`);
  const top = (7.5 * 15 * N15XX_GAIN) / 1024;
  let flat = 0, n = 0;
  for (let i = 4000; i < loud.length; i++) {
    if (Math.abs(Math.abs(loud[i]) - top) < top * 0.002) flat++;
    n++;
  }
  check(flat > n * 0.8, `square at volume 15 sits at +-${top.toFixed(5)} (${flat} of ${n} samples within 0.2%)`);
}

// 4. Waveform select (register bits 4-6 of 8v+6): sine and square at the same pitch and volume differ in shape
{
  const regs = new Uint8Array(64);
  const f = freqFor(220);
  regs[8 + 3] = 15; regs[8 + 4] = f & 0xff; regs[8 + 5] = (f >> 8) & 0xff; regs[8 + 6] = ((f >> 16) & 15) | (0 << 4);
  const sine = render(core(), repeat(n15xxWords(regs, true), 20));
  regs[8 + 6] = ((f >> 16) & 15) | (1 << 4);
  const square = render(core(), repeat(n15xxWords(regs, true), 20));
  const cs = peak(sine, 2000) / rms(sine, 2000), cq = peak(square, 2000) / rms(square, 2000);
  check(Math.abs(cs - Math.SQRT2) < 0.06 && cq < 1.2, `waveform select: sine crest ${cs.toFixed(3)}, square ${cq.toFixed(3)}`);
  check(Math.abs(pitch(sine, 48000, 2000) - pitch(square, 48000, 2000)) < 0.5, 'waveform select keeps the pitch');
}

// 5. Eight voices mix: in phase, the same note, they add up to 8x one voice; the loudest possible mix (8 voices,
//    volume 15, full-range square) sits at 8 * 15 * 7.5 / 1024 * N15XX_GAIN
{
  const one = render(core(), repeat(frame({ 0: word(freqFor(300), 15) }), 10));
  const all: Record<number, number> = {};
  for (let v = 0; v < 8; v++) all[v] = word(freqFor(300), 15);
  const eight = render(core(), repeat(frame(all), 10));
  const ratio = rms(eight, 1000) / rms(one, 1000);
  check(Math.abs(ratio - 8) < 1e-3, `8 voices in phase = 8x one voice (${ratio.toFixed(5)})`);
  for (let v = 0; v < 8; v++) all[v] = word(freqFor(50), 15, 1);
  const max = render(core(), repeat(frame(all), 10));
  const full = (8 * 15 * 7.5 * N15XX_GAIN) / 1024;
  check(Math.abs(rms(max, 2000) - full) < full * 0.01, `full-scale 8-voice mix level ${rms(max, 2000).toFixed(4)} = ${full.toFixed(4)}`);
}

// 6. A voice at volume 0, or with sound disabled, keeps its counter: after muting it goes on exactly where it
//    stopped. At 48 kHz out (2 raw samples per output sample) and whole frames, the output after the mute equals a
//    straight run's after its first 4 frames, once the resampler's restart from silence (its kernel) has passed.
{
  const f = freqFor(333);
  const on = frame({ 0: word(f, 12) }), disabled = frame({ 0: word(f, 12) }, false);
  const zero = frame({ 0: word(f, 0) }), faint = frame({ 0: word(f, 1) });
  const straight = render(core(), repeat(on, 8));
  const gap = (mute: Uint32Array) => {
    const c = core();
    const at = render(c, repeat(on, 4)).length;
    render(c, repeat(mute, 7));
    const b = render(c, repeat(on, 4));
    let d = 0;
    for (let i = 100; i < b.length - 100; i++) d = Math.max(d, Math.abs(b[i] - straight[at + i]));
    return d;
  };
  check(gap(disabled) < 1e-6, `disabled: the counter holds while silent (${gap(disabled)})`);
  check(gap(zero) < 1e-6, `volume 0: the counter holds while silent (${gap(zero)})`);
  check(gap(faint) > 0.01, `a sounding voice's counter moves on (${gap(faint).toFixed(4)})`);
}

// 7. Without a log a frame's registers take effect at its start: a note starting in frame 3 starts at output sample
//    3 * 792 (48 kHz); a pitch change lands on the frame boundary
{
  const out = render(core(), [...repeat(frame({}), 3), ...repeat(frame({ 0: word(freqFor(1000), 15, 1) }), 3)]);
  const edge = 3 * 792, amp = peak(out);
  check(peak(out, 0, edge - 20) < amp * 1e-3, `nothing sounds before the frame boundary (${peak(out, 0, edge - 20)})`);
  check(peak(out, edge, edge + 20) > amp * 0.5, 'the note sounds right after the frame boundary');
  const out2 = render(core(), [...repeat(frame({ 0: word(freqFor(400), 15) }), 20), ...repeat(frame({ 0: word(freqFor(800), 15) }), 20)]);
  const p1 = pitch(out2, 48000, 2000, 20 * 792 - 100), p2 = pitch(out2, 48000, 20 * 792 + 100, out2.length);
  check(Math.abs(p1 - hzOf(freqFor(400))) < 0.5 && Math.abs(p2 - hzOf(freqFor(800))) < 0.5,
    `pitch changes at the frame boundary (${p1.toFixed(2)} -> ${p2.toFixed(2)})`);
}

// 8. With a log each write takes effect at its sample: a note whose volume is written at sample 1000 starts 1000
//    samples (192 kHz) into its frame; writes all at sample 0 equal the same registers without a log
{
  const f = freqFor(1000), w = word(f, 15, 1);
  const start = (fr: Uint32Array) => {
    const out = render(core(192000, 192000), [...repeat(frame({}), 3), fr, ...repeat(frame({ 0: w }), 2)]);
    const amp = peak(out);
    for (let i = 0; i < out.length; i++) if (Math.abs(out[i]) > amp / 2) return i;
    return -1;
  };
  const late = start(logged({ 0: w }, voiceWrites(0, f, 15, 1, [1000, 1000, 1000, 1000])));
  const now = start(frame({ 0: w }));
  check(late - now === 1000, `a volume written at sample 1000 starts the note 1000 samples in (${late - now})`);
  const a = render(core(), [logged({ 0: w }, voiceWrites(0, f, 15, 1, [0, 0, 0, 0])), ...repeat(frame({ 0: w }), 5)]);
  const b = render(core(), repeat(frame({ 0: w }), 6));
  check(maxDiff(a, b) === 0, 'writes at sample 0 = the frame registers without a log');
}

// 9. Logged writes as the chip takes them: a write of the value already there does nothing (not even to the phase);
//    another value of the phase register moves the waveform; a frequency written byte by byte plays the mixed
//    values in between (its phase ends elsewhere than with all three bytes at once)
{
  const f = freqFor(500), w = word(f, 15);
  const base = render(core(), repeat(frame({ 0: w }), 8));
  const sameAgain = render(core(), [frame({ 0: w }), ...repeat(logged({ 0: w }, [[700, 2, 0], [900, 3, 15], [1100, 4, f & 0xff]]), 7)]);
  check(maxDiff(base, sameAgain) === 0, 'rewriting the values already there changes nothing');
  const phased = render(core(), [frame({ 0: w }), logged({ 0: word(f, 15, 0, 16) }, [[700, 2, 16]]), ...repeat(frame({ 0: word(f, 15, 0, 16) }), 6)]);
  check(maxDiff(base, phased, 3000) > peak(base) * 0.5, 'a new phase register value moves the waveform');
  const f2 = 0x12345, w2 = word(f2, 15);
  const once = render(core(), [frame({ 0: w }), logged({ 0: w2 }, voiceWrites(0, f2, 15, 0, [400, 400, 400, 400])), ...repeat(frame({ 0: w2 }), 6)]);
  const bytes = render(core(), [frame({ 0: w }), logged({ 0: w2 }, voiceWrites(0, f2, 15, 0, [400, 403, 405, 408])), ...repeat(frame({ 0: w2 }), 6)]);
  check(maxDiff(once, bytes, 3000) > 1e-4 && Math.abs(pitch(bytes, 48000, 3000) - hzOf(f2)) < 1,
    'byte-by-byte frequency writes move the phase and end on the new pitch');
}

// 10. The end-of-frame registers put right what a log missed (from the next frame), and the enable flag: writes made
//     while sound is disabled still set the registers
{
  const f = freqFor(700), w = word(f, 15);
  const missed = render(core(), [...repeat(frame({}), 2), logged({ 0: w }, []), ...repeat(frame({ 0: w }), 3)]);
  check(peak(missed, 0, 3 * 792 - 20) === 0 && peak(missed, 3 * 792 + 20, 4 * 792) > 0.01,
    'a change the log missed sounds from the next frame');
  const quiet = render(core(), [...repeat(frame({}), 2), logged({ 0: w }, voiceWrites(0, f, 15, 0, [10, 20, 30, 40]), false), ...repeat(frame({ 0: w }), 3)]);
  check(peak(quiet, 0, 3 * 792 - 20) === 0 && peak(quiet, 3 * 792 + 20, 4 * 792) > 0.01,
    'writes while disabled are kept and sound once enabled');
}

// 11. Packing (src/mappy/sound.ts): registers 8v+2..8v+6 into the voice words, the enable and log flags, the base
//     offset, and each write's cycle into its 192 kHz sample, ceil(cycle / 8)
{
  const ram = new Uint8Array(0x400);
  const base = 0x100;
  for (let v = 0; v < 8; v++) {
    const r = base + 8 * v;
    ram[r + 0] = 0xaa; ram[r + 1] = 0x55; ram[r + 7] = 0xff;      // unused: ignored
    ram[r + 2] = 0xe0 | v;                                       // phase: low 5 bits only
    ram[r + 3] = 0xf0 | (v + 3);                                 // volume: low 4 bits only
    ram[r + 4] = 0x11 * v; ram[r + 5] = 0x80 | v; ram[r + 6] = 0x80 | (v << 4) | (15 - v);   // bit 7 unused
  }
  const w = n15xxWords(ram, true, null, base);
  let ok = w.length === N15XX_LOG && w[0] === N15XX_ENABLED;
  for (let v = 0; v < 8; v++) {
    const freq = (0x11 * v) | ((0x80 | v) << 8) | ((15 - v) << 16);
    const want = (freq | ((v & 7) << 20) | ((v + 3) << 23) | (((0xe0 | v) & 31) << 27)) >>> 0;
    if (w[1 + v] !== want) { ok = false; console.error(`voice ${v}: ${w[1 + v].toString(16)} != ${want.toString(16)}`); }
  }
  check(ok, 'register packing');
  const off = n15xxWords(ram, false, null, base);
  check(off[0] === 0 && off.subarray(1).every((x, v) => x === w[1 + v]), 'disabled: the flag clears, the registers stay');
  const log = [n15xxWrite(0, 3, 9), n15xxWrite(7, 4, 1), n15xxWrite(8, 5, 2), n15xxWrite(9, 6, 3), n15xxWrite(25343, 0x3f, 0xff), n15xxWrite(40000, 3, 1)];
  const lw = n15xxWords(ram, true, log, base);
  check(lw.length === N15XX_LOG + 6 && lw[0] === (N15XX_ENABLED | N15XX_LOGGED | (6 << 8)), 'a log sets the flag and the count');
  const at = Array.from(lw.subarray(N15XX_LOG), (x) => x >>> 16), regs = Array.from(lw.subarray(N15XX_LOG), (x) => x & 0x3fff);
  check(JSON.stringify(at) === '[0,1,1,2,3168,3168]' && JSON.stringify(regs) === JSON.stringify([0x309, 0x401, 0x502, 0x603, 0x3fff, 0x301]),
    `cycles to samples ceil(c / 8), capped at the frame end (${JSON.stringify(at)})`);
  check(n15xxWrite(760.0011, 3, 1) === n15xxWrite(760, 3, 1) && n15xxWrite(759.9999, 3, 1) === n15xxWrite(760, 3, 1)
    && n15xxWrite(-0.4, 3, 1) === n15xxWrite(0, 3, 1), "the board's fractional cycles go to the nearest whole cycle");
  const long = n15xxWords(ram, true, new Array(N15XX_MAX_WRITES + 1).fill(n15xxWrite(5, 3, 1)), base);
  check(long.length === N15XX_LOG && (long[0] & N15XX_LOGGED) === 0, 'a log longer than a frame can carry is left out');
  const full = n15xxWords(ram, true, new Array(N15XX_MAX_WRITES).fill(n15xxWrite(99999, 63, 255)), base);
  check([w, off, lw, long, full].every(isN15xxFrame) && (full[0] & N15XX_LOGGED) !== 0,
    'every frame n15xxWords makes is whole for the worklet (isN15xxFrame), the longest log and a write past the frame end included');
  const fr = n15xxFrame(ram, true, log, base);
  check(fr.kind === 'n15xx' && fr.regs instanceof Uint32Array && fr.regs.every((x, i) => x === lw[i]), 'n15xxFrame tags the words');
  const s = n15xxSetup(prom.map((x, i) => x | ((i * 16) & 0xf0)));   // high nibbles ignored
  check(s.kind === 'n15xx' && s.waves.length === 8 && s.waves.every((wv, k) => wv.every((x, i) => x === waves[k][i])),
    'setup from a 256-byte PROM: low 4 bits, 8 waveforms of 32');
}

// 12. The shared queue: cushion, overflow, flush (the same machinery as the WSG's)
{
  const c = core();
  const tone = frame({ 0: word(freqFor(700), 10) });
  for (let i = 0; i < 12; i++) c.pushFrame(tone);
  check(c.queued <= 9, `overflow trimmed queue (${c.queued})`);
  const block = new Float32Array(128);
  let nonZero = 0;
  for (let b = 0; b < 30; b++) {
    c.process(block);
    for (let i = 0; i < block.length; i++) if (Math.abs(block[i]) > 1e-4) nonZero++;
  }
  check(nonZero > 500, `process() produced active audio (${nonZero} non-zero samples)`);
  c.flush();
  check(c.queued === 0 && !c.on && !c.playing, 'flush resets playback queue');
  block.fill(1);
  c.process(block);
  check(block.every((x) => x === 0), 'process() after flush outputs silence');
  const fresh = render(core(), repeat(tone, 4));
  render(c, repeat(tone, 3));
  c.flush();
  const again = render(c, repeat(tone, 4));
  check(fresh.length === again.length && fresh.every((x, i) => x === again[i]), 'flush resets the voices and registers');
}

// 13. Raw rate 96 kHz (pairs averaged, the default) and 192 kHz agree closely. Averaging a pair puts its sample half
//     a 192 kHz step early (2.6 us, a constant latency), so the low notes match best; the levels match throughout.
{
  const f = frame({ 0: word(freqFor(523), 13, 0), 3: word(freqFor(1046), 9, 2), 6: word(freqFor(3000), 7, 1) });
  const a = render(core(), repeat(f, 20));
  const b = render(core(48000, 192000), repeat(f, 20));
  const n = Math.min(a.length, b.length) - 200;
  let e = 0, s = 0;
  for (let i = 1000; i < n; i++) { const d = a[i] - b[i]; e += d * d; s += b[i] * b[i]; }
  check(10 * Math.log10(s / e) > 20, `raw 96 kHz vs 192 kHz: signal / error ${(10 * Math.log10(s / e)).toFixed(1)} dB`);
  const lv = rms(a, 1000, n) / rms(b, 1000, n);
  check(Math.abs(lv - 1) < 0.01, `raw 96 kHz vs 192 kHz: level ratio ${lv.toFixed(4)}`);
  const low = frame({ 0: word(freqFor(220), 15, 0) });
  const la = render(core(), repeat(low, 20)), lb = render(core(48000, 192000), repeat(low, 20));
  e = 0; s = 0;
  for (let i = 1000; i < n; i++) { const d = la[i] - lb[i]; e += d * d; s += lb[i] * lb[i]; }
  check(10 * Math.log10(s / e) > 40, `raw 96 kHz vs 192 kHz on a 220 Hz sine: signal / error ${(10 * Math.log10(s / e)).toFixed(1)} dB`);
}

// 14. The worklet's router: setup messages pick the chip, frames for the other chip are dropped, and each chip plays
//     exactly as on its own after a session of the other
{
  const wsgFrame = [0x2400, 0x1800, 0x0c00, 12, 8, 6, 0, 1, 0] as const;
  const t = frame({ 0: word(freqFor(600), 12), 2: word(freqFor(900), 8, 1) });
  const q = new Float32Array(128);
  const pull = (play: (o: Float32Array) => void, n: number) => {
    const out = new Float32Array(128 * n);
    for (let b = 0; b < n; b++) { play(q); out.set(q, 128 * b); }
    return out;
  };
  const r = new SynthRouter(48000, { cushion: 4, max: 9, waves });
  check(r.active === r.wsg && r.n15xx === null, 'a router opened with WSG options plays the WSG');
  for (let i = 0; i < 6; i++) r.onMessage(t);
  check(r.wsg.queued === 0, 'a 15XX frame is dropped while the WSG plays');
  r.onMessage({ type: 'n15xx', waves });
  check(r.active === r.n15xx, 'the n15xx setup message makes the 15XX play');
  for (let i = 0; i < 6; i++) { r.onMessage(t); r.onMessage([...wsgFrame]); }
  check(r.wsg.queued === 0 && r.n15xx!.queued === 6, 'WSG frames are dropped while the 15XX plays');
  const got15 = pull((o) => r.process(o), 30);
  const ref15 = core();
  for (let i = 0; i < 6; i++) ref15.pushFrame(t);
  const want15 = pull((o) => ref15.process(o), 30);
  check(got15.some((x) => x !== 0) && got15.every((x, i) => x === want15[i]), 'the routed 15XX plays as a 15XX core on its own');
  r.onMessage({ type: 'waves', waves });
  check(r.active === r.wsg, "the WSG's waves message makes the WSG play again");
  check(r.n15xx!.queued === 0, 'the 15XX is flushed when the WSG takes over');
  for (let i = 0; i < 6; i++) { r.onMessage([...wsgFrame]); r.onMessage(t); }
  check(r.n15xx!.queued === 0 && r.wsg.queued === 6, 'the 15XX takes no frames once the WSG plays');
  const gotW = pull((o) => r.process(o), 30);
  const refW = new WsgSynthCore(48000, 4, 9, waves);
  for (let i = 0; i < 6; i++) refW.pushFrame([...wsgFrame]);
  const wantW = pull((o) => refW.process(o), 30);
  check(gotW.some((x) => x !== 0) && gotW.every((x, i) => x === wantW[i]), 'after a 15XX session the WSG plays bit-identically to a fresh WSG');
  r.onMessage('flush');
  check(r.wsg.queued === 0 && r.n15xx!.queued === 0, 'flush empties both');
  const r2 = new SynthRouter(48000, { cushion: 4, max: 9, waves: null, synth: 'n15xx', n15xx: waves });
  check(r2.active === r2.n15xx && r2.n15xx !== null, 'a router opened with 15XX options plays the 15XX');
}

console.log(fails ? `${fails} failures` : 'MAPPY SOUND OK');
process.exit(fails ? 1 : 0);
