// The Super Pac-Man board's sound chip, the Namco 15XX, for the AudioWorklet: 8 voices playing 32-sample 4-bit
// waveforms from a 256-byte PROM, one message per video frame, through the resampler and queue every board shares
// (src/board/worklet-core.ts). DOM-free; test/mappy-sound.ts checks it, test/refcheck/sound.mjs compares it with MAME.
//
// Provenance: the chip's behaviour follows MAME 0.289's src/devices/sound/namco.cpp and namco.h (license
// BSD-3-Clause, copyright-holders Nicola Salmoria, Aaron Giles): the 24 kHz clock (18.432 MHz / 768, from
// src/mame/namco/mappy.cpp, BSD-3-Clause, Nicola Salmoria) doubled to a 192 kHz stream with 18 fraction bits in
// each voice counter; the registers (8v+2 phase, 8v+3 volume, 8v+4..6 frequency and waveform); a write of the value
// already stored doing nothing, any other taking effect from the sample after the one it falls in; a waveform sample
// of PROM[wave * 32 + counter bits 18-22]; a voice at volume 0, or the whole chip with sound disabled, leaving its
// counter where it is. Written for this project, not copied.
import { StreamCore, isWaveTable, type WaveTable } from '../board/worklet-core.ts';

/** The 15XX stream's rate in MAME: its 24 kHz clock doubled until it reaches 192 kHz. */
export const N15XX_RATE = 192000;
/** 192 kHz samples per video frame of the board (16.5 ms: 264 lines of 384 pixels at 6.144 MHz). */
export const N15XX_FRAME = 3168;
/** Fraction bits of a voice counter at 192 kHz: 15 at the 24 kHz clock, one more per doubling. */
const FRAC = 18;
/** The counter bits that matter: 18 fraction bits and the 5-bit sample index. */
const MASK = (1 << (FRAC + 5)) - 1;

/** Output level: MAME scales a sample sum of (nibble - 8) * volume by 1 / 1024 (128 per voice); this gain on top of
 *  that makes the board about as loud as the Pac-Man board's WSG in the app (test/refcheck/sound.mjs measures it). */
export const N15XX_GAIN = 1;

/** One video frame of the 15XX, as the worklet takes it (src/mappy/sound.ts makes it):
 *  [0] flags: bit 0 sound enabled, bit 1 the frame's register writes are logged, bits 8-15 how many;
 *  [1..8] each voice's registers at the end of the frame, one word per voice: frequency (bits 0-19), waveform
 *  (20-22), volume (23-26) and the phase register's low 5 bits (27-31);
 *  [9..] the logged writes in the order made: the 192 kHz sample within the frame from which the write takes effect
 *  (bits 16-27, 0-3168), the register offset 0x00-0x3F (bits 8-13) and the value (bits 0-7).
 *  With a log, each write takes effect at its sample and the end-of-frame words only put right anything the log
 *  missed; without one, the words take effect at the start of the frame. */
export type N15xxFrame = Uint32Array;
export const N15XX_ENABLED = 1;
export const N15XX_LOGGED = 2;
/** Index of the first logged write in a frame. */
export const N15XX_LOG = 9;

/** True for a whole frame: the flags and 8 voice words, and with a log every write it counts, each at a sample
 *  within the frame. A shorter array would read missing voice words as 0 and silence the voices. */
export function isN15xxFrame(d: unknown): d is N15xxFrame {
  if (!(d instanceof Uint32Array) || d.length < N15XX_LOG) return false;
  if ((d[0] & N15XX_LOGGED) === 0) return true;
  const count = (d[0] >>> 8) & 255;
  if (d.length < N15XX_LOG + count) return false;
  for (let i = 0; i < count; i++) if (d[N15XX_LOG + i] >>> 16 > N15XX_FRAME) return false;
  return true;
}

export interface N15xxOptions {
  /** The rate the resampler takes: 96000 (pairs of 192 kHz samples averaged, the default) or 192000. */
  rawRate?: 96000 | 192000;
}

export class N15xxSynthCore extends StreamCore<N15xxFrame> {
  /** log2 of 192 kHz samples per raw sample. */
  private readonly shift: number;
  /** 8 AC-coupled waveforms of 32 floats, scaled so that volume * sample sums to the output level. */
  private waves: Float32Array[] | null = null;
  /** The registers as the chip holds them, and each voice's counter (low 23 bits) and parameters. */
  private readonly reg = new Uint8Array(64);
  private readonly cnt = new Int32Array(8);
  private readonly freq = new Int32Array(8);
  private readonly vol = new Int32Array(8);
  private readonly wave = new Int32Array(8);
  /** How far into the frame each voice has been played. */
  private readonly done = new Int32Array(8);

  constructor(rate: number, cushion = 4, max = 9, waves?: WaveTable | null, opts: N15xxOptions = {}) {
    const shift = opts.rawRate === 192000 ? 0 : 1;
    super(N15XX_RATE >> shift, N15XX_FRAME >> shift, rate, cushion, max);
    this.shift = shift;
    if (waves) this.setWaves(waves);
  }

  /** Load the PROM's 8 waveforms of 32 4-bit samples, AC-coupled (each waveform's mean taken off, as the WSG's are).
   *  Anything but a waveform table (isWaveTable) leaves the chip without waveforms, so it plays silence; returns
   *  true when it takes the table. */
  setWaves(waves: WaveTable): boolean {
    if (!isWaveTable(waves)) {
      this.waves = null;
      return false;
    }
    const scale = N15XX_GAIN / 1024;
    const out: Float32Array[] = [];
    for (let w = 0; w < 8; w++) {
      const src = waves[w];
      let sum = 0;
      for (let i = 0; i < 32; i++) sum += src[i] & 15;
      const mean = sum / 32;
      const dst = new Float32Array(32);
      for (let i = 0; i < 32; i++) dst[i] = ((src[i] & 15) - mean) * scale;
      out.push(dst);
    }
    this.waves = out;
    return true;
  }

  protected resetVoices() {
    this.reg.fill(0);
    this.cnt.fill(0);
    this.freq.fill(0);
    this.vol.fill(0);
    this.wave.fill(0);
  }

  protected synth(f: N15xxFrame): boolean {
    const on = (f[0] & N15XX_ENABLED) !== 0, logged = (f[0] & N15XX_LOGGED) !== 0;
    const count = logged ? Math.min((f[0] >>> 8) & 255, f.length - N15XX_LOG) : 0;
    if (!logged) for (let v = 0; v < 8; v++) this.settle(v, f[1 + v]);
    // does any voice sound in this frame?
    let loud = false;
    if (on && this.waves) {
      for (let v = 0; v < 8; v++) if (this.vol[v] !== 0) loud = true;
      for (let i = 0; i < count; i++) {
        const w = f[N15XX_LOG + i];
        if ((((w >>> 8) & 7) === 3) && (w & 15) !== 0) loud = true;
      }
    }
    if (!loud) {
      // nothing sounds and no counter moves; the registers still change
      for (let i = 0; i < count; i++) {
        const w = f[N15XX_LOG + i];
        this.write((w >>> 8) & 63, w & 255);
      }
      if (logged) for (let v = 0; v < 8; v++) this.settle(v, f[1 + v]);
      return false;
    }
    this.raw.fill(0);
    this.done.fill(0);
    for (let i = 0; i < count; i++) {
      const w = f[N15XX_LOG + i], off = (w >>> 8) & 63, val = w & 255;
      if (this.reg[off] === val) continue;
      const v = off >> 3, at = Math.min(N15XX_FRAME, w >>> 16);
      if (at > this.done[v]) { this.play(v, this.done[v], at); this.done[v] = at; }
      this.write(off, val);
    }
    for (let v = 0; v < 8; v++) this.play(v, this.done[v], N15XX_FRAME);
    if (logged) for (let v = 0; v < 8; v++) this.settle(v, f[1 + v]);
    return true;
  }

  /** A register write, as the chip takes it: the phase register sets counter bits 18-22, the volume and the
   *  frequency bytes (with the waveform in 8v+6) set the voice's parameters. */
  private write(off: number, val: number) {
    if (this.reg[off] === val) return;
    this.reg[off] = val;
    const v = off >> 3, r = off & 7, b = v << 3;
    if (r === 2) this.cnt[v] = (this.cnt[v] & ((1 << FRAC) - 1)) | ((val & 31) << FRAC);
    else if (r === 3) this.vol[v] = val & 15;
    else if (r >= 4 && r <= 6) {
      this.freq[v] = this.reg[b + 4] | (this.reg[b + 5] << 8) | ((this.reg[b + 6] & 15) << 16);
      this.wave[v] = (this.reg[b + 6] >> 4) & 7;
    }
  }

  /** Bring voice v's registers to a frame word (the state the board's registers end the frame in), writing only what
   *  differs. */
  private settle(v: number, word: number) {
    const b = v << 3, freq = word & 0xfffff, wave = (word >>> 20) & 7, vol = (word >>> 23) & 15, ph = word >>> 27;
    if ((this.reg[b + 2] & 31) !== ph) this.write(b + 2, ph);
    if ((this.reg[b + 3] & 15) !== vol) this.write(b + 3, vol);
    if (this.freq[v] !== freq || this.wave[v] !== wave) {
      this.write(b + 4, freq & 0xff);
      this.write(b + 5, (freq >> 8) & 0xff);
      this.write(b + 6, ((freq >> 16) & 15) | (wave << 4));
    }
  }

  /** Add voice v's 192 kHz samples [from, to) of this frame into `raw`, moving its counter on; nothing at volume 0. */
  private play(v: number, from: number, to: number) {
    if (this.vol[v] === 0 || to <= from) return;
    const raw = this.raw, sh = this.shift, w = this.waves![this.wave[v]], inc = this.freq[v];
    const g = this.vol[v] / (1 << sh);
    let a = this.cnt[v], i = from;
    if (sh === 1) {
      if (i & 1) { raw[i >> 1] += w[a >>> FRAC] * g; a = (a + inc) & MASK; i++; }
      for (; i + 1 < to; i += 2) {
        const s0 = w[a >>> FRAC];
        a = (a + inc) & MASK;
        raw[i >> 1] += (s0 + w[a >>> FRAC]) * g;
        a = (a + inc) & MASK;
      }
      if (i < to) { raw[i >> 1] += w[a >>> FRAC] * g; a = (a + inc) & MASK; }
    } else {
      for (; i < to; i++) { raw[i] += w[a >>> FRAC] * g; a = (a + inc) & MASK; }
    }
    this.cnt[v] = a;
  }
}
