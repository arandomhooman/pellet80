// The Super Pac-Man board's sound, as the sound driver takes it (src/machine.ts: SoundSetup, SoundFrame): the 15XX's
// waveforms once, then once per video frame its registers and the writes the program made to them in that frame,
// packed for the AudioWorklet's 15XX synthesizer (src/mappy/n15xx-core.ts: N15xxFrame). Pure functions; the board's
// machine calls them.
//
// The registers: the 15XX's 64 bytes at chip offsets 0x00-0x3F, which the main CPU sees at 0x4000-0x403F and the
// sub CPU at 0x0000-0x003F (the shared RAM follows at 0x40). Voice v (0-7) uses 8v+2 (phase: counter bits 18-22
// from its low 5 bits), 8v+3 (volume, low 4 bits), 8v+4 and 8v+5 (frequency bits 0-15) and 8v+6 (frequency bits
// 16-19 in its low 4 bits, waveform in bits 4-6). Sound enable is output Q3 of the board's 74LS259 latch (main
// 0x5006/0x5007, sub 0x2006/0x2007).
//
// The write log: the sound program writes the registers in one burst early in each frame, voice by voice (volume,
// then the three frequency bytes, 20 CPU cycles apart; 97 cycles from one voice to the next), and the chip takes each
// write from the 192 kHz sample after the one it falls in. A frequency change therefore passes through two mixed
// values for a few samples, and the burst starts at a different time each frame; both move the voices' phases. With
// the log the synthesizer replays the writes at their times and follows MAME's waveforms sample for sample; without
// it (writes null) the frame's registers take effect at the frame's start, which sounds the same apart from the
// voices' phases (test/refcheck/sound.mjs measures both).
import type { SoundFrame, SoundSetup } from '../machine.ts';
import { N15XX_ENABLED, N15XX_FRAME, N15XX_LOG, N15XX_LOGGED } from './n15xx-core.ts';

/** The most writes one frame's log carries; a longer log is left out (the frame's registers still go). */
export const N15XX_MAX_WRITES = 255;

/** The setup for the 15XX from its waveform PROM (256 bytes: superpac.3m in Super Pac-Man, pap1-3.3m in Pac & Pal):
 *  8 waveforms of 32 samples, the low 4 bits of each byte. */
export function n15xxSetup(prom: ArrayLike<number>): SoundSetup {
  const waves: number[][] = [];
  for (let w = 0; w < 8; w++) {
    const wave: number[] = [];
    for (let i = 0; i < 32; i++) wave.push(prom[w * 32 + i] & 15);
    waves.push(wave);
  }
  return { kind: 'n15xx', waves };
}

/** One logged write, as the board records it: (cycle << 16) | (offset << 8) | value, where cycle is the CPU cycles
 *  (1.536 MHz) from the start of the frame (the start of vblank) to the write, offset the register (0x00-0x3F) and
 *  value the byte written. The board's cycle count can carry a fraction (src/mappy/board.ts: onSoundWrite): the CPUs
 *  write on whole cycles of their own clock, and the frame start drifts against that clock by about 8e-8 cycles a
 *  frame (0.001 after 14,000 frames, half a cycle only after a day of play), so the nearest whole cycle is the
 *  write's cycle. */
export const n15xxWrite = (cycle: number, offset: number, value: number): number =>
  ((Math.max(0, Math.min(0xffff, Math.round(cycle))) << 16) | ((offset & 63) << 8) | (value & 255)) >>> 0;

/** Pack the frame for the worklet (src/mappy/n15xx-core.ts: N15xxFrame) from the registers at the end of the frame
 *  (regs[base + 0x00] to regs[base + 0x3F]), the sound-enable latch bit and the frame's writes in the order made
 *  (n15xxWrite entries; null when the board does not log them). A write at cycle c takes effect from 192 kHz sample
 *  ceil(c / 8) of the frame (8 CPU cycles per sample), as in MAME. */
export function n15xxWords(regs: ArrayLike<number>, enabled: boolean, writes: ArrayLike<number> | null = null, base = 0): Uint32Array {
  const logged = writes !== null && writes.length <= N15XX_MAX_WRITES;
  const count = logged ? writes.length : 0;
  const out = new Uint32Array(N15XX_LOG + count);
  out[0] = (enabled ? N15XX_ENABLED : 0) | (logged ? N15XX_LOGGED : 0) | (count << 8);
  for (let v = 0; v < 8; v++) {
    const r = base + 8 * v;
    const freq = (regs[r + 4] & 0xff) | ((regs[r + 5] & 0xff) << 8) | ((regs[r + 6] & 15) << 16);
    out[1 + v] = (freq | (((regs[r + 6] >> 4) & 7) << 20) | ((regs[r + 3] & 15) << 23) | ((regs[r + 2] & 31) << 27)) >>> 0;
  }
  for (let i = 0; i < count; i++) {
    const w = writes![i] >>> 0;
    const at = Math.min(N15XX_FRAME, Math.ceil((w >>> 16) / 8));
    out[N15XX_LOG + i] = ((at << 16) | (w & 0x3fff)) >>> 0;
  }
  return out;
}

/** This frame's SoundFrame for the sound driver: n15xxWords tagged for the 15XX. */
export function n15xxFrame(regs: ArrayLike<number>, enabled: boolean, writes: ArrayLike<number> | null = null, base = 0): SoundFrame {
  return { kind: 'n15xx', regs: n15xxWords(regs, enabled, writes, base) };
}
