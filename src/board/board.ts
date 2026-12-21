// The Pac-Man main board (plus the Ms. Pac-Man aux-board decode latch) around the Z80 core, with a working watchdog.
//
// Memory map (MAME pacman_map / mspacman_map):
//   0x0000-0x3FFF ROM (0x8000-0xBFFF: mirror on Pac-Man, aux ROM on Ms. Pac-Man); writes ignored.
//   0x4000-0x43FF video RAM, 0x4400-0x47FF colour RAM, 0x4800-0x4BFF reads 0xBF, 0x4C00-0x4FEF RAM,
//   0x4FF0-0x4FFF sprite RAM; the whole 0x4000-0x5FFF block mirrors with mask 0xA000.
//   reads: 0x5000 IN0, 0x5040 IN1, 0x5080 DSW1, 0x50C0 DSW2 (0). writes: 0x5000-0x5007 latch bit D0 (0 IRQ enable,
//   1 sound enable, 3 flip, 4/5 lamps, 6 coin lockout, 7 coin counter); 0x5040-0x505F WSG; 0x5060-0x506F sprite X/Y;
//   0x50C0 watchdog. OUT (0),a latches the IM2 vector byte. Ms. Pac-Man only (MAME mspacman wires latch bit 6 to
//   coin_lockout_global_w): while bit 6 is 0 the coin lockout is on and IN0 shows both coin inputs released, decided
//   at each VBLANK for the frame it starts, as MAME latches its ports then.
// Timing: 3.072 MHz, 192 T per line, 264 lines (50,688 T per frame, 60.606 Hz); VBLANK IRQ at line 224, held until
// latch 0 is written 0. The watchdog (MAME set_vblank_count 16) resets the CPU after 16 VBLANKs without a 0x50C0
// write.
// Ms. Pac-Man: any access to 0x3FF8-0x3FFF selects the Ms. view, any access to the seven clear traps selects plain
// Pac-Man; it starts set. The IM2 vector word is read through this map.
// Sound: every write to the WSG registers and every change of the sound enable bit can be reported with its time
// (onSoundWrite), so the synthesizer can apply each one at MAME's sample (src/board/worklet-core.ts).
import { createZ80, type Z80, type Z80State } from '../z80/z80.mjs';
import type { GameKind } from '../machine.ts';
import { applySpeedupPatch, type RomViews } from '../roms/romset.ts';
import { WSG_ENABLE } from './worklet-core.ts';

export const LINE_T = 192, FRAME_T = 264 * LINE_T, VBL_T = 224 * LINE_T;
/** The main loop's idle poll (ld hl,(#4c82); ld a,(hl); and a; jp m,#238d): 37 T and R + 4 a pass. */
export const IDLE_PC = 0x238d;
const TRAPS_CLEAR = [0x0038, 0x03b0, 0x1600, 0x2120, 0x3ff0, 0x8000, 0x97f0];
const TRAPS_SET = [0x3ff8];
/** Read-only Ms. Pac-Man ROM trap table (1 = set latch, 2 = clear it); allocated lazily only when Ms. Pac-Man runs. */
let msTrap: Uint8Array | null = null;
function getMsTrap(): Uint8Array {
  if (!msTrap) {
    msTrap = new Uint8Array(0x10000);
    for (const t0 of TRAPS_CLEAR) for (let k = 0; k < 8; k++) msTrap[t0 + k] = 2;
    for (const t0 of TRAPS_SET) for (let k = 0; k < 8; k++) msTrap[t0 + k] = 1;
  }
  return msTrap;
}
export const WATCHDOG_FRAMES = 16;
/** The first VBLANK edge, in CPU cycles from power-on; each later one is a frame (50,688 T) after the one before.
 *  MAME's screen starts at line 224, the start of VBLANK, so its first VBLANK comes a whole frame after power-on; and
 *  MAME runs the CPU in whole cycles up to each timer, with a cycle (325,520,833,333 as) a little longer than 1/50,688
 *  of its frame (16,499,999,999,932,416 as), so the CPU has run 50,688 * (n + 1) - 1 cycles when VBLANK n begins (for the
 *  first 6.4 million frames). The VBLANK IRQ is taken at the first instruction boundary at or after that cycle. */
export const FIRST_VBL = FRAME_T - 1;

// ---- snapshot helpers
function unb64(s: string): Uint8Array {
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function b64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x2000) s += String.fromCharCode(...b.subarray(i, i + 0x2000));
  return btoa(s);
}
const isBytes = (a: unknown, n: number, max = 255): a is number[] =>
  Array.isArray(a) && a.length === n && a.every((v) => Number.isInteger(v) && v >= 0 && v <= max);
const isIntIn = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const isNonNegSafe = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const REGS8 = [
  'a', 'f', 'b', 'c', 'd', 'e', 'h', 'l', 'a_', 'f_', 'b_', 'c_', 'd_', 'e_', 'h_', 'l_', 'i', 'r7',
] as const;
const REGS16 = ['ix', 'iy', 'sp', 'pc', 'wz'] as const;
const BOOLS = ['iff1', 'iff2', 'halted', 'afterEi', 'irqLine'] as const;
/** A snapshot's RAM: base64, or the plain array of 4096 bytes that older saves hold; null when damaged. */
function ramOf(x: unknown): Uint8Array | null {
  if (typeof x === 'string') {
    try {
      const b = unb64(x);
      return b.length === 0x1000 ? b : null;
    } catch {
      return null;
    }
  }
  return isBytes(x, 0x1000) ? Uint8Array.from(x) : null;
}

export interface BoardSnapshot {
  kind: GameKind;
  cpu: Z80State;
  /** 0x4000-0x4FFF as base64. Older saves hold a plain array of 4096 bytes, which restore() still accepts. */
  ram: string | number[];
  /** Ms. Pac-Man: the coin lockout for this frame, 1 = on (older saves lack it: it is then taken from latch bit 6). */
  coinLock?: number;
  latch: number[];
  jrVideo?: number[];
  sound: number[];
  spriteXY: number[];
  irqEnable: number;
  vector: number;
  msLatch: number;
  nextVbl: number;
  vbls: number;
  wdFrames: number;
  resets: number;
}

export interface Board {
  readonly kind: GameKind;
  readonly cpu: Z80;
  /** RAM at its canonical addresses 0x4000-0x4FFF (index = address). */
  readonly mem: Uint8Array;
  /** Inputs, active low except DSW2. Changed by the shell between frames. */
  readonly io: { in0: number; in1: number; dsw1: number; dsw2: number };
  readonly latch: Uint8Array;
  /** Jr.'s second 259 latch (0-7) and the pixel scroll register (8). */
  readonly jrVideo?: Uint8Array;
  readonly sound: Uint8Array;      // 32 WSG nibbles as last written
  readonly spriteXY: Uint8Array;   // 0x5060-0x506F
  readonly irqEnable: number;
  /** The IM2 vector byte from OUT (0): 0xFA during the self-test, 0xFC once the game program runs (0x234B). */
  readonly vector: number;
  readonly vbls: number;
  readonly resets: number;         // watchdog resets so far
  /** Frames since the last watchdog kick. */
  readonly wdFrames: number;
  /** Called on every write to a WSG register (reg 0-31 for 0x5040-0x505F in any mirror, value its low 4 bits as the
   *  register keeps them) and on every change of the sound enable bit (latch bit 1: reg WSG_ENABLE, value 0 or 1),
   *  with the CPU cycle at which MAME's Z80 makes that write, counted from the start of the frame's first 192 kHz
   *  sample, one cycle after the VBLANK edge the frame starts at. null by default. */
  onSoundWrite: ((reg: number, value: number, cycle: number) => void) | null;
  /** Run to the next VBLANK edge (the moment MAME draws the frame), skipping exact idle-loop passes. */
  runFrame(): void;
  /** Toggle the classic 1980s `pacfast.6f` speedup chip patch on this board's ROM views. */
  setSpeedup(fast: boolean): void;
  /** Power-on: RAM cleared, CPU and latches reset. */
  powerOn(): void;
  snapshot(): BoardSnapshot;
  /** Put a snapshot back. Everything is checked first: a damaged or foreign one throws and leaves the board as it
   *  was. */
  restore(s: BoardSnapshot): void;
}

export function createBoard(kind: GameKind, views: RomViews): Board {
  const mem = new Uint8Array(0x5000);                 // index = address; only 0x4000-0x4FFF is used
  const latch = new Uint8Array(8), sound = new Uint8Array(32), spriteXY = new Uint8Array(16);
  const io = { in0: 0xff, in1: 0xff, dsw1: 0xc9, dsw2: 0x00 };
  let irqEnable = 0, vector = 0, wdFrames = 0, resets = 0;
  const v = views;
  const isMs = kind === 'mspac';
  const jrVideo = kind === 'jrpacman' ? new Uint8Array(9) : undefined;
  let coinMask = isMs ? 0x60 : 0;                      // IN0's coin bits forced released while the lockout is on
  // Clone ROM views so live speedup patching never mutates shared or cached buffers.
  const pacRom = new Uint8Array(v.pac);
  const msView = isMs ? new Uint8Array(v.ms) : pacRom;
  const origFfdPac = pacRom[0x1ffd];
  const origFfdMs = msView[0x1ffd];
  const hasIdleLoop = (rom: Uint8Array) =>
    rom[0x238d] === 0x2a && rom[0x238e] === 0x82 && rom[0x238f] === 0x4c && rom[0x2390] === 0x7e &&
    rom[0x2391] === 0xa7 && rom[0x2392] === 0xfa && rom[0x2393] === 0x8d && rom[0x2394] === 0x23;
  const canFastIdle = !jrVideo && hasIdleLoop(pacRom) && (!isMs || hasIdleLoop(msView));
  let msLatch = 1, view = isMs ? msView : pacRom;
  const setSpeedup = (fast: boolean) => {
    if (jrVideo) return;
    applySpeedupPatch(pacRom, fast, origFfdPac);
    if (isMs) applySpeedupPatch(msView, fast, origFfdMs);
  };
  const trapHit = (k: number) => {
    if (k === 1) {
      msLatch = 1;
      view = msView;
    } else {
      msLatch = 0;
      view = pacRom;
    }
  };

  function ioRead(a: number): number {
    a &= 0x5fff;
    if (a < 0x4800) return mem[a];
    if (a < 0x4c00) return 0xbf;
    if (a < 0x5000) return mem[a];
    switch (a & 0xc0) {
      case 0x00: return io.in0 | coinMask;
      case 0x40: return io.in1;
      case 0x80: return io.dsw1;
      default: return io.dsw2;
    }
  }
  function ioWrite(a: number, val: number) {
    a &= 0x5fff;
    if (a < 0x4800) { mem[a] = val; return; }
    if (a < 0x4c00) return;
    if (a < 0x5000) { mem[a] = val; return; }
    const lo = a & 0xff;
    if (lo < 0x40) {
      const k = lo & 7, bit = val & 1;
      if (k === 1 && bit !== latch[1] && onSoundWrite !== null) onSoundWrite(WSG_ENABLE, bit, soundCycle(a));
      latch[k] = bit;
      if (k === 0) {
        irqEnable = bit;
        if (!bit) cpu.irq(0);
      }
    } else if (lo < 0x60) {
      const v = val & 0x0f;
      sound[lo - 0x40] = v;
      if (onSoundWrite !== null) onSoundWrite(lo - 0x40, v, soundCycle(a));
    } else if (lo < 0x70) spriteXY[lo - 0x60] = val;
    else if (lo >= 0xc0) wdFrames = 0;
  }

  // Jr. decodes the full address. The upper program ends at DFFF and RAM includes 4800-4BFF.
  function jrRead(a: number): number {
    if (a < 0x4000 || (a >= 0x8000 && a < 0xe000)) return pacRom[a];
    if (a < 0x5000) return mem[a];
    if (a < 0x50c0) return ioRead(a);
    return 0xff;
  }
  function jrWrite(a: number, val: number) {
    if (a < 0x4000 || a > 0x50c0) return;
    if (a < 0x5000) mem[a] = val;
    else if (a <= 0x5007 || (a >= 0x5040 && a < 0x5070) || a === 0x50c0) ioWrite(a, val);
    else if (a >= 0x5070 && a <= 0x5077) jrVideo![a & 7] = val & 1;
    else if (a === 0x5080) jrVideo![8] = val;
  }

  // ---- the time of a sound write
  let onSoundWrite: Board['onSoundWrite'] = null;
  /** The last two bytes the CPU fetched as opcodes (M1 cycles: a prefix, then the opcode after it). */
  let op0 = 0, op1 = 0;
  /** What the CPU would read at `a`, without the Ms. Pac-Man traps. */
  const peek = jrVideo ? jrRead : (a: number) => ((a & 0x4000) ? ioRead(a) : view[a]);
  /** The cycle of the write to `a` (masked to 0x5FFF) being made, as MAME's Z80 makes it, from the start of the
   *  frame's first 192 kHz sample. The core has already counted the whole instruction when it writes (z80.mjs adds an
   *  instruction's T-states before running it, and a repeat's 5 after), while MAME's Z80 (z80.lst) makes each write at
   *  the start of its own 3-cycle memory cycle. So the write comes 3 cycles before the end of the instruction for
   *  every instruction that writes once (LD (nn),A, LD (HL),r, LD (HL),n, LD (IX+d),r and the others); 5 before it for
   *  LDI, LDD, LDIR and LDDR, whose 2 internal cycles follow the write; and for LD (nn),HL, LD (nn),IX, LD (nn),IY and
   *  ED's LD (nn),rr, 6 before it for the low byte at nn and 3 for the high byte. The three programs write the sound
   *  registers and the latch with LDIR, LD (nn),A, LD (HL),A and LD (HL),n, and MAME's write log has every one of
   *  those writes on the cycle this gives (test/refcheck/pac-sound.mjs). Writes through the stack (PUSH, CALL, RST,
   *  EX (SP),HL, an interrupt) are taken as 3 cycles before the end too, which is not MAME's time for them; no program
   *  puts its stack on the sound registers. Each frame's VBLANK edge is FIRST_VBL cycles after the frame's first
   *  sample (MAME's cycle runs a little long), so the frame starts at nextVbl - FIRST_VBL. */
  function soundCycle(a: number): number {
    let lag = -3;
    // 0x22 first: a 0xED before it can be the opcode of the instruction before (SET 5,L is CB ED), and the ED and
    // CB pages' 0x22 do not write
    if (op1 === 0x22) {
      if (a === operandWord()) lag = -6;
    } else if (op0 === 0xed) {
      if ((op1 & 0xe7) === 0xa0) lag = -5;
      else if ((op1 & 0xcf) === 0x43 && a === operandWord()) lag = -6;
    }
    return cpu.t + lag - nextVbl + FIRST_VBL;
  }
  /** The word the instruction being run took as its operand nn (the two bytes before PC), masked as a write is. */
  const operandWord = () => (peek((cpu.pc - 2) & 0xffff) | (peek((cpu.pc - 1) & 0xffff) << 8)) & 0x5fff;

  // The Ms. Pac-Man bus checks every ROM access against the latch traps; the plain board skips that and never allocates
  // the 64 KB trap table. Each opcode fetch is kept for soundCycle().
  const bus = isMs ? (() => {
    const trap = getMsTrap();
    return {
      read(a: number) {
        if (a & 0x4000) return ioRead(a);
        const k = trap[a];
        if (k !== 0) trapHit(k);
        return view[a];
      },
      fetch(a: number) {
        let v: number;
        if (a & 0x4000) v = ioRead(a);
        else {
          const k = trap[a];
          if (k !== 0) trapHit(k);
          v = view[a];
        }
        op0 = op1;
        op1 = v;
        return v;
      },
      write(a: number, val: number) {
        if (a & 0x4000) { ioWrite(a, val); return; }
        const k = trap[a];
        if (k !== 0) trapHit(k);
      },
      input: () => 0,
      output: (p: number, val: number) => { if ((p & 0xff) === 0) vector = val; },
      ack: () => vector,
    };
  })() : {
    read: peek,
    fetch(a: number) {
      const v = peek(a);
      op0 = op1;
      op1 = v;
      return v;
    },
    write: jrVideo ? jrWrite : (a: number, val: number) => { if (a & 0x4000) ioWrite(a, val); },
    input: () => 0,
    output: (p: number, val: number) => { if ((p & 0xff) === 0) vector = val; },
    ack: () => vector,
  };
  const cpu = createZ80(bus, {});
  let nextVbl = FIRST_VBL, vbls = 0;
  const fresh = cpu.state();

  /** The watchdog's reset, as MAME's soft reset does it: the Z80 restarts at 0 with I, R, the interrupt flip-flops and
   *  HALT cleared (z80_device::device_reset) and keeps every other register, IM included; the 74LS259 latch clears
   *  (interrupt mask off, so the IRQ line drops). RAM, the IM2 vector byte and Ms. Pac-Man's decode latch are kept. */
  function resetCpu() {
    cpu.load({
      ...cpu.state(), pc: 0, wz: 0, i: 0, r: 0, r7: 0, iff1: false, iff2: false, halted: false, afterEi: false,
      afterLdair: false, irqLine: false,
    });
    latch.fill(0);
    jrVideo?.fill(0, 0, 8);
    irqEnable = 0;
  }
  function vblEdge() {
    while (cpu.t >= nextVbl) {
      if (irqEnable) cpu.irq(1);
      coinMask = isMs && !latch[6] ? 0x60 : 0;           // before a watchdog reset clears the latch, as MAME's order
      nextVbl += FRAME_T;
      vbls++;
      if (++wdFrames >= WATCHDOG_FRAMES) {
        resets++;
        wdFrames = 0;
        resetCpu();
      }
    }
  }
  function runFrame() {
    if (!canFastIdle) {
      cpu.run(nextVbl);
    } else {
      for (;;) {
        if (!cpu.runBp(nextVbl, IDLE_PC)) break;
        // Exact idle fast-forward: while the task queue head (RAM via (0x4C82)) has bit 7 set and no interrupt can
        // come before the edge, every pass of the 37 T loop reads the same RAM and leaves the same registers, so
        // skip them.
        const hlp = mem[0x4c82] | (mem[0x4c83] << 8);
        const head = (hlp & 0x4000) ? mem[hlp & 0x5fff] : 0;
        if ((head & 0x80) && cpu.iff1 && !cpu.irqLine && !cpu.afterEi && !cpu.halted &&
            (hlp & 0xff00) === 0x4c00) {
          if (nextVbl - cpu.t > 74) {
            for (let k = 0; k < 4; k++) cpu.step();
            const n = Math.floor((nextVbl - cpu.t) / 37) - 1;
            if (n > 0) {
              cpu.t += 37 * n;
              cpu.r += 4 * n;
            }
          }
          cpu.run(nextVbl);
          break;
        }
        cpu.step();                                      // a task is queued: leave the idle loop
      }
    }
    vblEdge();
    // Keep the counters small integers: past 2^30 (V8 Smi limit in 32-bit WebViews) V8 boxes them and frames slow
    // down. Only differences of t matter (every deadline is nextVbl), and only R's low 7 bits are ever read
    // ((r & 0x7f) | r7).
    const shift = nextVbl - FRAME_T;
    if (shift > 0) {
      cpu.t -= shift;
      nextVbl -= shift;
    }
    cpu.r &= 0x7f;
    cpu.ic = 0;
  }
  function powerOn() {
    jrVideo?.fill(0);
    mem.fill(0);
    sound.fill(0);
    spriteXY.fill(0);
    cpu.load({ ...fresh, t: 0 });
    cpu.ic = 0;
    latch.fill(0);
    irqEnable = 0;
    vector = 0;
    msLatch = 1;
    view = isMs ? msView : pacRom;
    nextVbl = FIRST_VBL;
    coinMask = isMs ? 0x60 : 0;
    vbls = 0;
    wdFrames = 0;
    resets = 0;
  }
  return {
    kind, cpu, mem, io, latch, sound, spriteXY, jrVideo,
    get irqEnable() { return irqEnable; },
    get vector() { return vector; },
    get vbls() { return vbls; },
    get resets() { return resets; },
    get wdFrames() { return wdFrames; },
    get onSoundWrite() { return onSoundWrite; },
    set onSoundWrite(fn) { onSoundWrite = fn; },
    runFrame, setSpeedup, powerOn,
    snapshot(): BoardSnapshot {
      return {
        kind,
        cpu: cpu.state(),
        ram: b64(mem.subarray(0x4000, 0x5000)),
        latch: Array.from(latch),
        ...(jrVideo && { jrVideo: Array.from(jrVideo) }),
        sound: Array.from(sound),
        spriteXY: Array.from(spriteXY),
        irqEnable, vector, msLatch, nextVbl, vbls, wdFrames, resets, coinLock: coinMask ? 1 : 0,
      };
    },
    restore(s: BoardSnapshot) {
      if (!s || typeof s !== 'object') throw new Error('no snapshot');
      if (s.kind !== kind) throw new Error('snapshot is for ' + s.kind);
      const ram = ramOf(s.ram);
      if (jrVideo && (!isBytes(s.jrVideo, 9) || s.jrVideo!.some((n, i) => i < 8 && n > 1))) {
        throw new Error('damaged video registers');
      }
      if (!ram || !isBytes(s.latch, 8, 1) || !isBytes(s.sound, 32, 15) || !isBytes(s.spriteXY, 16)) {
        throw new Error('damaged snapshot');
      }
      if (!isIntIn(s.irqEnable, 0, 1) || !isIntIn(s.vector, 0, 255) || !isIntIn(s.msLatch, 0, 1) ||
          !isNonNegSafe(s.nextVbl) || !isNonNegSafe(s.vbls) || !isIntIn(s.wdFrames, 0, WATCHDOG_FRAMES) ||
          !isNonNegSafe(s.resets) || (s.coinLock !== undefined && !isIntIn(s.coinLock, 0, 1))) {
        throw new Error('damaged snapshot');
      }
      const c = s.cpu as unknown as Record<string, unknown> | null;
      if (!c || typeof c !== 'object' ||
          !REGS8.every((k) => isIntIn(c[k], 0, 255)) ||
          !REGS16.every((k) => isIntIn(c[k], 0, 0xffff)) ||
          !BOOLS.every((k) => typeof c[k] === 'boolean') ||
          !isIntIn(c.im, 0, 2) || !isNonNegSafe(c.r) || !isNonNegSafe(c.t) ||
          (c.afterLdair !== undefined && typeof c.afterLdair !== 'boolean')) {
        throw new Error('damaged snapshot');
      }
      const rem = s.nextVbl - (c.t as number);
      if (rem <= 0 || rem > FRAME_T + 64) throw new Error('damaged snapshot');
      cpu.load(s.cpu);
      cpu.ic = 0;
      mem.set(ram, 0x4000);
      latch.set(s.latch);
      if (jrVideo) jrVideo.set(s.jrVideo!);
      sound.set(s.sound);
      spriteXY.set(s.spriteXY);
      irqEnable = s.irqEnable;
      vector = s.vector;
      msLatch = s.msLatch;
      view = isMs && msLatch ? msView : pacRom;
      nextVbl = s.nextVbl;
      vbls = s.vbls;
      wdFrames = s.wdFrames;
      resets = s.resets;
      coinMask = isMs && (s.coinLock ?? (s.latch[6] ? 0 : 1)) ? 0x60 : 0;
    },
  };
}
