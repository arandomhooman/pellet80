// Pure, DOM-free real-time sound synthesis for the AudioWorklet (src/wsg-worklet.ts), shared by every board's sound
// chip: a queue of per-video-frame register frames, a band-limited polyphase sinc resampler from the chip's raw rate
// to the output rate, and the pull loop that fills each audio quantum. Each chip's synthesizer extends StreamCore and
// writes one frame of raw samples: the Pac-Man board's Namco WSG (WsgSynthCore, below) and the Super Pac-Man board's
// 15XX (src/mappy/n15xx-core.ts). Every buffer is sized when a core is made, so nothing is allocated while audio
// plays. test/audio-worklet.ts checks it. Holds no waveform data of its own: each chip gets its sound PROM's
// waveforms through setWaves().

export const WSG_RATE = 96000;
export const SAMPLES_PER_FRAME = 1584;   // 96000 / 60.60606 Hz (exact)
const PHASES = 256;

/** Packed WSG register snapshot for one video frame: [f0, f1, f2, v0, v1, v2, w0, w1, w2]. */
export type WsgRegTuple = readonly [number, number, number, number, number, number, number, number, number];

/** One video frame of the WSG with the register writes the program made in it, as the Pac-Man board's machine sends
 *  it (src/board/machine.ts: wsgWords). An Int32Array, so the worklet tells it from the 9-number tuple and from the
 *  15XX's Uint32Array:
 *  [0] flags: bit 0 sound enabled at the end of the frame, bit 1 the frame's writes are logged, bits 8-15 how many;
 *  [1..4] the 32 registers at the end of the frame, 4 bits each: register r in bits 4 (r & 7) to 4 (r & 7) + 3 of word
 *  1 + (r >> 3);
 *  [5..] the logged writes in the order made: the 192 kHz sample within the frame from which the write takes effect
 *  (bits 16-27, 0-3168), the register (bits 8-15: 0-31, or WSG_ENABLE for the sound enable bit) and the value (bits
 *  0-7: 0-15, or 0-1 for sound enable).
 *  With a log, each write takes effect at its sample and the end-of-frame registers only put right anything the log
 *  missed; without one, the registers take effect at the start of the frame, as a 9-number frame's do. */
export type WsgFrame = Int32Array;
export const WSG_ENABLED = 1;
export const WSG_LOGGED = 2;
/** Index of the first logged write in a frame. */
export const WSG_LOG = 5;
/** The register number a logged write of the sound enable bit (latch bit 1) carries. */
export const WSG_ENABLE = 32;
/** 192 kHz samples per video frame (50,688 CPU cycles of 16). */
export const WSG_FRAME = 3168;

/** A sound PROM's waveform table as setWaves() takes it: 8 rows (arrays or typed arrays) of 32 4-bit samples. */
export type WaveTable = readonly ArrayLike<number>[];

/** True for 8 rows of at least 32 samples each. Anything else would throw or read past a row in setWaves(). */
export function isWaveTable(waves: unknown): waves is WaveTable {
  if (!Array.isArray(waves) || waves.length < 8) return false;
  for (let w = 0; w < 8; w++) {
    const row: unknown = waves[w];
    if (row === null || typeof row !== 'object' || !((row as ArrayLike<number>).length >= 32)) return false;
  }
  return true;
}

/** True for a whole 9-number WSG frame: 9 integers, the frequencies within 20 bits, the volumes 0-15 and the waveform
 *  numbers not negative. synth() would turn anything else into NaN samples or a read past a waveform (a short tuple,
 *  a value that is not a number, a frequency of 2^20 or more). */
export function isWsgFrame(d: unknown): d is WsgRegTuple {
  if (!Array.isArray(d) || d.length !== 9) return false;
  for (let i = 0; i < 9; i++) {
    const x: unknown = d[i];
    if (typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x > (i < 3 ? 0xfffff : i < 6 ? 15 : 0x7fffffff)) {
      return false;
    }
  }
  return true;
}

/** True for a whole logged WSG frame (WsgFrame): known flags, a count that matches the length (none without the
 *  logged flag), and every write at a sample within the frame, in order, to a register that exists, with a value it
 *  can hold. Anything else could read past the frame or a waveform. */
export function isWsgLogFrame(d: unknown): d is WsgFrame {
  if (!(d instanceof Int32Array) || d.length < WSG_LOG) return false;
  const flags = d[0];
  if ((flags & ~0xff03) !== 0) return false;
  const count = (flags >>> 8) & 255;
  if ((count !== 0 && (flags & WSG_LOGGED) === 0) || d.length !== WSG_LOG + count) return false;
  let last = 0;
  for (let i = WSG_LOG; i < d.length; i++) {
    const w = d[i], at = w >>> 16, reg = (w >>> 8) & 255, val = w & 255;
    if (at > WSG_FRAME || at < last || reg > WSG_ENABLE || val > (reg === WSG_ENABLE ? 1 : 15)) return false;
    last = at;
  }
  return true;
}

interface Kernel { half: number; taps: number; table: Float32Array }

const kernelCache = new Map<string, Kernel>();

/** Build (or reuse) a windowed-sinc polyphase kernel. When `singlePhase` is set (integer resampling step, e.g. 48/96 kHz),
 *  `t` is always an integer so only phase 0 is ever read; otherwise all `PHASES + 1` rows are built. */
function getKernel(cutoff: number, singlePhase: boolean): Kernel {
  const fullKey = `${cutoff}:1`;
  const full = kernelCache.get(fullKey);
  if (full) return full;
  const key = singlePhase ? `${cutoff}:0` : fullKey;
  const cached = kernelCache.get(key);
  if (cached) return cached;
  const half = Math.ceil(12 / (2 * cutoff));   // 12 zero crossings each side
  const taps = 2 * half;
  const lastPhase = singlePhase ? 0 : PHASES;
  const table = new Float32Array((lastPhase + 1) * taps);
  for (let p = 0; p <= lastPhase; p++) {
    const frac = p / PHASES;
    let sum = 0;
    for (let t = 0; t < taps; t++) {
      const d = frac - (t - half + 1);
      const u = d / half;
      const win = Math.abs(u) >= 1 ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u);
      const arg = 2 * cutoff * d;
      const h = (arg === 0 ? 1 : Math.sin(Math.PI * arg) / (Math.PI * arg)) * win;
      table[p * taps + t] = h;
      sum += h;
    }
    for (let t = 0; t < taps; t++) table[p * taps + t] /= sum;
  }
  const kernel: Kernel = { half, taps, table };
  kernelCache.set(key, kernel);
  return kernel;
}

/** The machinery every sound chip shares: frames of type F queue up, each is synthesized at the chip's raw rate by
 *  the subclass's synth(), resampled to the output rate and played out by process(). */
export abstract class StreamCore<F> {
  readonly rate: number;
  readonly cushion: number;
  readonly max: number;
  /** Raw samples per video frame. */
  protected readonly spf: number;
  /** One video frame of raw samples, written by synth(). */
  protected readonly raw: Float32Array;
  private readonly step: number;
  private readonly k: Kernel;
  private readonly buf: Float32Array;
  private len = 0;
  private bufStart = 0;
  private next = 0;
  private bufSilent = true;
  /** The output samples of the frame being played (outLen of them). */
  private readonly frameOut: Float32Array;
  private outLen = 0;
  /** Queued unplayed frames: a ring of `count` frames from `head`. */
  private readonly ring: (F | null)[];
  private head = 0;
  private count = 0;
  /** A frame's output is being played out (never cut short when the queue overflows). */
  playing = false;
  pos = 0;
  on = false;

  constructor(rawRate: number, spf: number, rate: number, cushion: number, max: number) {
    this.rate = Number.isFinite(rate) && rate > 0 ? rate : 48000;
    this.cushion = Math.max(1, cushion);
    this.max = Math.max(this.cushion + 1, max);
    this.spf = spf;
    this.step = rawRate / this.rate;
    const cutoff = Math.min(0.46 * this.rate, 20000) / rawRate;
    this.k = getKernel(cutoff, Number.isInteger(this.step));
    this.raw = new Float32Array(spf);
    this.buf = new Float32Array(spf + 4 * this.k.half + 8);
    this.frameOut = new Float32Array(Math.ceil(spf / this.step) + 4);
    this.ring = new Array<F | null>(this.max + 1).fill(null);
  }

  /** Write frame f's raw samples (spf of them) into `raw` and return true; or, when no voice sounds in it, leave
   *  `raw` alone and return false. Either way the voices move on by one frame. */
  protected abstract synth(f: F): boolean;
  /** Put the voices back to their starting state (flush). */
  protected abstract resetVoices(): void;

  /** Frames queued and not yet played. */
  get queued(): number { return this.count; }

  /** Enqueue one 60.606 Hz register frame; on overflow drop oldest unplayed frames back down to `cushion`. */
  pushFrame(frame: F) {
    const cap = this.ring.length;
    this.ring[(this.head + this.count) % cap] = frame;
    this.count++;
    if (this.count > this.max) {
      for (let drop = this.count - this.cushion; drop > 0; drop--) {
        this.ring[this.head] = null;
        this.head = (this.head + 1) % cap;
        this.count--;
      }
    }
  }

  /** Clear queued frames, resampler state and the voices (game switch, reset, unmute); keeps loaded waveforms. */
  flush() {
    for (let i = 0; i < this.ring.length; i++) this.ring[i] = null;
    this.head = 0;
    this.count = 0;
    this.playing = false;
    this.pos = 0;
    this.outLen = 0;
    this.on = false;
    this.len = 0;
    this.bufStart = 0;
    this.next = 0;
    this.bufSilent = true;
    this.resetVoices();
  }

  /** Synthesize + resample one register frame; returns its output-rate samples as a new array (for tests and tools:
   *  process() plays frames without allocating). Not to be called while process() is playing a frame. */
  renderFrame(f: F): Float32Array {
    return this.frameOut.slice(0, this.renderInto(f));
  }

  /** Synthesize + resample one register frame into frameOut; returns how many output samples it made. */
  private renderInto(f: F): number {
    if (!this.synth(f)) {
      if (this.bufSilent) return this.advanceSilent();
      this.raw.fill(0);
      const n = this.resampleRaw();
      if (this.spf > 2 * this.k.half + 2) this.bufSilent = true;
      return n;
    }
    this.bufSilent = false;
    return this.resampleRaw();
  }

  private advanceSilent(): number {
    const newLen = this.len + this.spf;
    const lastAvail = this.bufStart + newLen - 1;
    let end = this.next;
    while (Math.floor(end * this.step) + this.k.half <= lastAvail) end++;
    const n = end - this.next;
    this.next = end;
    const keepFrom = Math.max(this.bufStart, Math.floor(this.next * this.step) - this.k.half + 1);
    const drop = keepFrom - this.bufStart;
    this.len = newLen - drop;
    this.bufStart = keepFrom;
    this.buf.fill(0, 0, this.len);
    this.frameOut.fill(0, 0, n);
    return n;
  }

  private resampleRaw(): number {
    const buf = this.buf;
    buf.set(this.raw, this.len);
    this.len += this.spf;
    const { half, taps, table } = this.k;
    const lastAvail = this.bufStart + this.len - 1;
    let end = this.next;
    while (Math.floor(end * this.step) + half <= lastAvail) end++;
    const outLen = end - this.next;
    const y = this.frameOut;
    const t0 = this.next * this.step - this.bufStart;
    const len = this.len;
    for (let j = 0; j < outLen; j++) {
      const t = t0 + j * this.step, c = Math.floor(t);
      const pf = (t - c) * PHASES, p = Math.floor(pf), w1 = pf - p, w0 = 1 - w1;
      const r0 = p * taps, k0 = c - half + 1;
      let s = 0;
      if (w1 === 0) {
        // Exact shortcut: kernel taps are finite and s starts at +0, so table[r0+i]*1 + table[r1+i]*0 equals table[r0+i] bit-for-bit.
        if (k0 >= 0 && k0 + taps <= len) {
          for (let i = 0; i < taps; i++) s += buf[k0 + i] * table[r0 + i];
        } else {
          for (let i = 0; i < taps; i++) {
            const idx = k0 + i;
            if (idx >= 0 && idx < len) s += buf[idx] * table[r0 + i];
          }
        }
      } else {
        const r1 = r0 + taps;
        if (k0 >= 0 && k0 + taps <= len) {
          for (let i = 0; i < taps; i++) s += buf[k0 + i] * (table[r0 + i] * w0 + table[r1 + i] * w1);
        } else {
          for (let i = 0; i < taps; i++) {
            const idx = k0 + i;
            if (idx >= 0 && idx < len) s += buf[idx] * (table[r0 + i] * w0 + table[r1 + i] * w1);
          }
        }
      }
      y[j] = s;
    }
    this.next = end;
    const keepFrom = Math.max(this.bufStart, Math.floor(this.next * this.step) - half + 1);
    const drop = keepFrom - this.bufStart;
    buf.copyWithin(0, drop, this.len);
    this.len -= drop;
    this.bufStart = keepFrom;
    return outLen;
  }

  /** Fill one AudioWorklet output quantum (typically 128 samples). */
  process(out: Float32Array) {
    const n = out.length;
    if (!this.on) {
      if (this.count < this.cushion) { out.fill(0); return; }
      this.on = true;
    }
    let i = 0;
    while (i < n) {
      if (!this.playing) {
        if (this.count === 0) break;
        const f = this.ring[this.head] as F;
        this.ring[this.head] = null;
        this.head = (this.head + 1) % this.ring.length;
        this.count--;
        this.outLen = this.renderInto(f);
        this.pos = 0;
        if (this.outLen === 0) continue;
        this.playing = true;
      }
      const k = Math.min(n - i, this.outLen - this.pos);
      const src = this.frameOut, from = this.pos;
      for (let j = 0; j < k; j++) out[i + j] = src[from + j];
      i += k;
      this.pos += k;
      if (this.pos >= this.outLen) this.playing = false;
    }
    if (i < n) { out.fill(0, i); this.on = false; }
  }
}

/** Which voice each WSG register sets (MAME's pacman_sound_w), or -1 for a register no voice reads. */
const VOICE_OF = Int8Array.from({ length: 32 }, (_, r) =>
  r === 0x05 ? 0 : r === 0x0a ? 1 : r === 0x0f ? 2 : r < 0x10 ? -1 : r === 0x10 ? 0 : Math.floor((r - 0x11) / 5));

/** The Pac-Man board's Namco WSG: 3 voices, 8 waveforms of PROM 82s126.1m, computed as MAME 0.289's sound/namco.cpp
 *  does at 192 kHz (twice the chip's 96 kHz clock) and averaged in pairs to the 96 kHz raw rate. It takes two kinds of
 *  frame, which share the voices' counters: the 9-number tuple, whose registers hold for the whole frame, and the
 *  logged frame (WsgFrame), whose writes take effect at their own samples. */
export class WsgSynthCore extends StreamCore<WsgRegTuple | WsgFrame> {
  /** Each voice's counter: 16 fraction bits and the 5-bit waveform position at 192 kHz. */
  private readonly acc = new Int32Array(3);
  /** 8 AC-coupled waveforms (32 floats each), scaled by 1 / fullScale so vol * wave sums cleanly into [-1, 1]. */
  private waves: Float32Array[] | null = null;
  /** The chip as logged frames leave it: its 32 registers, sound enable, and each voice's frequency, volume and
   *  waveform as pacman_sound_w derives them from the registers. */
  private readonly reg = new Uint8Array(32);
  private readonly freq = new Int32Array(3);
  private readonly vol = new Int32Array(3);
  private readonly wave = new Int32Array(3);
  private enabled = false;
  /** The registers above are not the last frame's (a new core, a flush, or a 9-number frame since): the next logged
   *  frame starts from its own end-of-frame registers. */
  private fresh = true;
  /** How far into the frame (192 kHz samples) each voice has been played. */
  private readonly done = new Int32Array(3);

  constructor(rate: number, cushion = 4, max = 9, waves?: WaveTable | null) {
    super(WSG_RATE, SAMPLES_PER_FRAME, rate, cushion, max);
    if (waves) this.setWaves(waves);
  }

  /** Load the 8x32 4-bit waveforms (PROM 82s126.1m) and AC-couple + normalize them to hardware full scale. Anything
   *  but a waveform table (isWaveTable) leaves the WSG without waveforms, so it plays silence; returns true when it
   *  takes the table. */
  setWaves(waves: WaveTable): boolean {
    if (!isWaveTable(waves)) {
      this.waves = null;
      return false;
    }
    const centered: Float32Array[] = [];
    let maxAbs = 0;
    for (let w = 0; w < 8; w++) {
      const src = waves[w];
      let sum = 0;
      for (let i = 0; i < 32; i++) sum += src[i] & 15;
      const mean = sum / 32;
      const dst = new Float32Array(32);
      for (let i = 0; i < 32; i++) {
        const v = (src[i] & 15) - mean;
        dst[i] = v;
        const av = Math.abs(v);
        if (av > maxAbs) maxAbs = av;
      }
      centered.push(dst);
    }
    const fullScale = 3 * 15 * (maxAbs || 1);
    for (const dst of centered) {
      for (let i = 0; i < 32; i++) dst[i] /= fullScale;
    }
    this.waves = centered;
    return true;
  }

  protected resetVoices() {
    this.acc.fill(0);
    this.reg.fill(0);
    this.freq.fill(0);
    this.vol.fill(0);
    this.wave.fill(0);
    this.enabled = false;
    this.fresh = true;
  }

  /** The three voices for one frame, with MAME's arithmetic: per 192 kHz sample a voice reads its waveform at counter
   *  bits 16-20, then adds its frequency to the 21-bit counter; a voice at volume 0 (or with sound disabled, which
   *  the frame gives as volume 0) holds its counter. Each pair of 192 kHz samples becomes one 96 kHz raw sample, as in
   *  the 15XX core. A frame with no waveforms or all volumes 0 is silent and moves no counter. */
  protected synth(f: WsgRegTuple | WsgFrame): boolean {
    if (f instanceof Int32Array) return this.synthLogged(f);
    this.fresh = true;
    const v0 = f[3], v1 = f[4], v2 = f[5];
    if (!this.waves || (v0 === 0 && v1 === 0 && v2 === 0)) return false;
    const raw = this.raw;
    raw.fill(0);
    const waves = this.waves;
    for (let ch = 0; ch < 3; ch++) {
      const vol = f[3 + ch], inc = f[ch], w = waves[f[6 + ch] & 7];
      if (vol === 0) continue;
      const g = vol * 0.5;
      let a = this.acc[ch];
      for (let i = 0; i < SAMPLES_PER_FRAME; i++) {
        const s0 = w[a >>> 16];
        a = (a + inc) & 0x1fffff;
        raw[i] += (s0 + w[a >>> 16]) * g;
        a = (a + inc) & 0x1fffff;
      }
      this.acc[ch] = a;
    }
    return true;
  }

  /** A logged frame, with MAME's rules: each write takes effect from its sample, and only when it changes the
   *  register (4 bits); the voices' frequencies, volumes and waveforms come from the registers as pacman_sound_w
   *  computes them (voice 0's frequency has 20 bits, the others 16 bits shifted up 4); while sound is disabled
   *  nothing is generated and no counter moves. Then the registers and sound enable are brought to the frame's end
   *  state, which only changes anything when the log missed a write (a watchdog reset clears the latch, a restored
   *  game, a dropped frame). A frame without a log, or the first since a flush or a 9-number frame, starts from its
   *  end state instead. */
  private synthLogged(f: WsgFrame): boolean {
    const logged = (f[0] & WSG_LOGGED) !== 0;
    const count = logged ? Math.min((f[0] >>> 8) & 255, f.length - WSG_LOG) : 0;
    if (!logged || this.fresh) this.settle(f);
    this.fresh = false;
    // does any voice sound in this frame: sound enabled at some point, and a voice with a volume at some point?
    let on = this.enabled, loud = this.vol[0] !== 0 || this.vol[1] !== 0 || this.vol[2] !== 0;
    for (let i = 0; i < count; i++) {
      const w = f[WSG_LOG + i], reg = (w >>> 8) & 255;
      if (reg === WSG_ENABLE) { if ((w & 1) !== 0) on = true; }
      else if ((reg === 0x15 || reg === 0x1a || reg === 0x1f) && (w & 15) !== 0) loud = true;
    }
    if (!this.waves || !on || !loud) {
      // nothing sounds and no counter moves; the registers still change
      for (let i = 0; i < count; i++) {
        const w = f[WSG_LOG + i];
        this.write((w >>> 8) & 255, w & 255);
      }
      if (logged) this.settle(f);
      return false;
    }
    this.raw.fill(0);
    this.done.fill(0);
    const done = this.done;
    for (let i = 0; i < count; i++) {
      const w = f[WSG_LOG + i], reg = (w >>> 8) & 255, val = w & 255, at = Math.min(WSG_FRAME, w >>> 16);
      if (reg === WSG_ENABLE) {
        if ((val !== 0) === this.enabled) continue;
        for (let v = 0; v < 3; v++) {
          if (at > done[v]) { this.play(v, done[v], at); done[v] = at; }
        }
        this.enabled = val !== 0;
        continue;
      }
      if (reg > 31 || this.reg[reg] === val) continue;
      const v = VOICE_OF[reg];
      if (v >= 0 && at > done[v]) { this.play(v, done[v], at); done[v] = at; }
      this.write(reg, val);
    }
    for (let v = 0; v < 3; v++) this.play(v, done[v], WSG_FRAME);
    if (logged) this.settle(f);
    return true;
  }

  /** Add voice v's 192 kHz samples [from, to) of this frame into `raw` (each pair averaged into one raw sample),
   *  moving its counter on; nothing while sound is disabled or at volume 0. */
  private play(v: number, from: number, to: number) {
    const vol = this.vol[v];
    if (!this.enabled || vol === 0 || to <= from) return;
    const raw = this.raw, w = this.waves![this.wave[v]], inc = this.freq[v], g = vol * 0.5;
    let a = this.acc[v], i = from;
    if (i & 1) { raw[i >> 1] += w[a >>> 16] * g; a = (a + inc) & 0x1fffff; i++; }
    for (; i + 1 < to; i += 2) {
      const s0 = w[a >>> 16];
      a = (a + inc) & 0x1fffff;
      raw[i >> 1] += (s0 + w[a >>> 16]) * g;
      a = (a + inc) & 0x1fffff;
    }
    if (i < to) { raw[i >> 1] += w[a >>> 16] * g; a = (a + inc) & 0x1fffff; }
    this.acc[v] = a;
  }

  /** A register write as the chip takes it (WSG_ENABLE: the sound enable bit). */
  private write(r: number, val: number) {
    if (r === WSG_ENABLE) { this.enabled = val !== 0; return; }
    if (r > 31) return;
    const R = this.reg;
    R[r] = val;
    const v = VOICE_OF[r];
    if (v < 0) return;
    const k = r - 5 * v, b = 5 * v;
    if (k === 0x05) this.wave[v] = val & 7;
    else if (k === 0x15) this.vol[v] = val;
    else if (k >= 0x10) {
      this.freq[v] = (v === 0 ? R[0x10] : 0) | (R[b + 0x11] << 4) | (R[b + 0x12] << 8) | (R[b + 0x13] << 12) |
        (R[b + 0x14] << 16);
    }
  }

  /** Bring the registers and sound enable to a frame's end state, writing only the registers that differ. */
  private settle(f: WsgFrame) {
    for (let r = 0; r < 32; r++) {
      const val = (f[1 + (r >> 3)] >>> ((r & 7) << 2)) & 15;
      if (this.reg[r] !== val) this.write(r, val);
    }
    this.enabled = (f[0] & WSG_ENABLED) !== 0;
  }
}
