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

/** True for a WSG frame as the Pac-Man board makes it: 9 integers, the frequencies within 20 bits, the volumes 0-15
 *  and the waveform numbers not negative. synth() would turn anything else into NaN samples or a read past a
 *  waveform (a short tuple, a value that is not a number, a frequency of 2^20 or more). */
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

interface Kernel { half: number; taps: number; table: Float32Array }

function buildKernel(cutoff: number): Kernel {
  const half = Math.ceil(12 / (2 * cutoff));   // 12 zero crossings each side
  const taps = 2 * half;
  const table = new Float32Array((PHASES + 1) * taps);
  for (let p = 0; p <= PHASES; p++) {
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
  return { half, taps, table };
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
    this.k = buildKernel(cutoff);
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

/** The Pac-Man board's Namco WSG: 3 voices, 8 waveforms of PROM 82s126.1m, computed as MAME 0.289's sound/namco.cpp
 *  does at 192 kHz (twice the chip's 96 kHz clock) and averaged in pairs to the 96 kHz raw rate. */
export class WsgSynthCore extends StreamCore<WsgRegTuple> {
  private acc = [0, 0, 0];
  /** 8 AC-coupled waveforms (32 floats each), scaled by 1 / fullScale so vol * wave sums cleanly into [-1, 1]. */
  private waves: Float32Array[] | null = null;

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
    this.acc[0] = 0; this.acc[1] = 0; this.acc[2] = 0;
  }

  /** The three voices for one frame, with MAME's arithmetic: per 192 kHz sample a voice reads its waveform at counter
   *  bits 16-20, then adds its frequency to the 21-bit counter; a voice at volume 0 (or with sound disabled, which
   *  the frame gives as volume 0) holds its counter. Each pair of 192 kHz samples becomes one 96 kHz raw sample, as in
   *  the 15XX core. A frame with no waveforms or all volumes 0 is silent and moves no counter. */
  protected synth(f: WsgRegTuple): boolean {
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
}
