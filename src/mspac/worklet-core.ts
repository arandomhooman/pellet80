// Pure, DOM-free real-time Namco WSG synthesizer + band-limited polyphase sinc resampler + register-frame queue.
// Runs inside the AudioWorklet (src/wsg-worklet.ts) on the dedicated real-time audio thread (tested in test/audio-worklet.ts).
// Contains no copyrighted waveform ROM data: call setWaves(waves) with the 8x32 4-bit waveforms from PROM 82s126.1m.

export const WSG_RATE = 96000;
export const SAMPLES_PER_FRAME = 1584;   // 96000 / 60.60606 Hz (exact)
const PHASES = 256;

/** Packed WSG register snapshot for one video frame: [f0, f1, f2, v0, v1, v2, w0, w1, w2]. */
export type WsgRegTuple = readonly [number, number, number, number, number, number, number, number, number];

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

export class WsgSynthCore {
  readonly rate: number;
  readonly cushion: number;
  readonly max: number;
  private readonly step: number;
  private readonly k: Kernel;
  private readonly raw = new Float32Array(SAMPLES_PER_FRAME);
  private readonly buf: Float32Array;
  private len = 0;
  private bufStart = 0;
  private next = 0;
  private bufSilent = true;
  private acc = [0, 0, 0];
  /** 8 AC-coupled waveforms (32 floats each), scaled by 1 / fullScale so vol * wave sums cleanly into [-1, 1]. */
  private waves: Float32Array[] | null = null;
  /** Queued unplayed register frames. */
  q: WsgRegTuple[] = [];
  /** Currently playing resampled frame (never sliced mid-frame on overflow). */
  cur: Float32Array | null = null;
  pos = 0;
  on = false;

  constructor(rate: number, cushion = 4, max = 9, waves?: readonly (readonly number[])[] | null) {
    this.rate = Number.isFinite(rate) && rate > 0 ? rate : 48000;
    this.cushion = Math.max(1, cushion);
    this.max = Math.max(this.cushion + 1, max);
    this.step = WSG_RATE / this.rate;
    const cutoff = Math.min(0.46 * this.rate, 20000) / WSG_RATE;
    this.k = buildKernel(cutoff);
    this.buf = new Float32Array(SAMPLES_PER_FRAME + 4 * this.k.half + 8);
    if (waves) this.setWaves(waves);
  }

  /** Load the 8x32 4-bit waveforms (PROM 82s126.1m) and AC-couple + normalize them to hardware full scale. */
  setWaves(waves: readonly (readonly number[])[]) {
    if (!Array.isArray(waves) || waves.length < 8) return;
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
  }

  /** Enqueue one 60.606 Hz register frame; on overflow drop oldest unplayed frames back down to `cushion`. */
  pushFrame(frame: WsgRegTuple) {
    this.q.push(frame);
    if (this.q.length > this.max) {
      this.q.splice(0, this.q.length - this.cushion);
    }
  }

  /** Clear queued frames and resampler state (game switch, reset, unmute); keeps loaded waveforms. */
  flush() {
    this.q.length = 0;
    this.cur = null;
    this.pos = 0;
    this.on = false;
    this.len = 0;
    this.bufStart = 0;
    this.next = 0;
    this.bufSilent = true;
    this.acc[0] = 0; this.acc[1] = 0; this.acc[2] = 0;
  }

  /** Synthesize + resample one register frame into output-rate samples. */
  renderFrame(f: WsgRegTuple): Float32Array {
    const v0 = f[3], v1 = f[4], v2 = f[5];
    const silent = !this.waves || (v0 === 0 && v1 === 0 && v2 === 0);
    if (silent) {
      if (this.bufSilent) {
        this.acc[0] = (this.acc[0] + f[0] * SAMPLES_PER_FRAME) % 0x100000;
        this.acc[1] = (this.acc[1] + f[1] * SAMPLES_PER_FRAME) % 0x100000;
        this.acc[2] = (this.acc[2] + f[2] * SAMPLES_PER_FRAME) % 0x100000;
        return this.advanceSilent();
      }
      this.raw.fill(0);
      this.acc[0] = (this.acc[0] + f[0] * SAMPLES_PER_FRAME) % 0x100000;
      this.acc[1] = (this.acc[1] + f[1] * SAMPLES_PER_FRAME) % 0x100000;
      this.acc[2] = (this.acc[2] + f[2] * SAMPLES_PER_FRAME) % 0x100000;
      const y = this.resampleRaw();
      if (SAMPLES_PER_FRAME > 2 * this.k.half + 2) this.bufSilent = true;
      return y;
    }
    this.bufSilent = false;
    const raw = this.raw;
    raw.fill(0);
    const waves = this.waves!;
    for (let ch = 0; ch < 3; ch++) {
      const vol = f[3 + ch], inc = f[ch], w = waves[f[6 + ch] & 7];
      let a = this.acc[ch];
      if (vol === 0) {
        this.acc[ch] = (a + inc * SAMPLES_PER_FRAME) % 0x100000;
        continue;
      }
      for (let i = 0; i < SAMPLES_PER_FRAME; i++) {
        a += inc;
        if (a >= 0x100000) a -= 0x100000;
        raw[i] += w[a >> 15] * vol;
      }
      this.acc[ch] = a;
    }
    return this.resampleRaw();
  }

  private advanceSilent(): Float32Array {
    const newLen = this.len + SAMPLES_PER_FRAME;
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
    return new Float32Array(n);
  }

  private resampleRaw(): Float32Array {
    const buf = this.buf;
    buf.set(this.raw, this.len);
    this.len += SAMPLES_PER_FRAME;
    const { half, taps, table } = this.k;
    const lastAvail = this.bufStart + this.len - 1;
    let end = this.next;
    while (Math.floor(end * this.step) + half <= lastAvail) end++;
    const outLen = end - this.next;
    const y = new Float32Array(outLen);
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
    return y;
  }

  /** Fill one AudioWorklet output quantum (typically 128 samples). */
  process(out: Float32Array) {
    const n = out.length;
    if (!this.on) {
      if (this.q.length < this.cushion) { out.fill(0); return; }
      this.on = true;
    }
    let i = 0;
    while (i < n) {
      if (!this.cur) {
        const nextFrame = this.q.shift();
        if (!nextFrame) break;
        this.cur = this.renderFrame(nextFrame);
        this.pos = 0;
        if (this.cur.length === 0) { this.cur = null; continue; }
      }
      const k = Math.min(n - i, this.cur.length - this.pos);
      out.set(this.cur.subarray(this.pos, this.pos + k), i);
      i += k;
      this.pos += k;
      if (this.pos >= this.cur.length) this.cur = null;
    }
    if (i < n) { out.fill(0, i); this.on = false; }
  }
}
