// The Super Pac-Man board (MAME driver mappy.cpp, "superpac" and "pacnpal" machines): two MC6809E CPUs at 1.536 MHz,
// the 15XX sound chip's registers and the RAM it shares between them, two Namco custom I/O chips (namcoio.ts), a
// 74LS259 latch and a watchdog. Video and sound synthesis live elsewhere; they read the RAM and registers below.
//
// Provenance: the memory maps, the latch wiring, the interrupt and I/O chip timing and the DIP and input wiring follow
// MAME 0.289's src/mame/namco/mappy.cpp (license BSD-3-Clause, copyright-holders Nicola Salmoria), the latch and the
// DIP multiplexer its src/devices/machine/74259.cpp and 74157.cpp (BSD-3-Clause, AJR), the watchdog its
// src/devices/machine/watchdog.cpp (BSD-3-Clause, Aaron Giles); the scheduling follows MAME's src/emu/schedule.cpp,
// diexec.cpp and screen.cpp (BSD-3-Clause, Aaron Giles), and where MAME's 6809 can stop inside an instruction and on
// which cycle each of its bus accesses falls (stopMask, instructionCycles) follow src/devices/cpu/m6809/m6809.lst,
// base6x09.lst and m6809.h (BSD-3-Clause, Nathan Woods), so that the board runs the games exactly as MAME does, frame
// by frame. The code is written for this project; no MAME code is copied.
//
// Main CPU map: 0000-07FF video RAM, 0800-1FFF work RAM (sprite registers at 0F80, 1780, 1F80), 2000 flip screen
// (a write sets it from bit 0; a read sets it and returns 0xFF), 4000-403F 15XX registers, 4040-43FF shared RAM,
// 4800-480F I/O chip 1, 4810-481F I/O chip 2 (0xF0 | nibble), 5000-500F latch (bit A3-A1 := A0), 8000 watchdog,
// A000-FFFF ROM. Everything else reads 0x00 and ignores writes.
// Sub CPU map: 0000-003F 15XX registers, 0040-03FF shared RAM (main 4040-43FF), 2000-200F the same latch, E000-FFFF
// ROM. Latch: Q0 sub IRQ enable, Q1 main IRQ enable (writing 0 clears a pending IRQ), Q3 sound enable, Q4 I/O chips
// running (0 holds both in reset), Q5 sub CPU running (0 holds it in reset).
//
// Timing (MAME): a frame is 264 lines of 384 pixels at 6.144 MHz (16.5 ms, 25,344 CPU cycles less a hair). At the
// start of vblank (line 224) the watchdog counts down, the main IRQ is raised if Q1 is set, each I/O chip not held
// in reset is scheduled to run 50 microseconds later, and the sub IRQ is raised if Q0 is set. MAME runs the CPUs in
// slices of at most 1/6000 s, main CPU first, and cuts a slice at every timer; how it counts cycles in a slice
// decides when one CPU sees what the other wrote, so the scheduler below is MAME's, step for step:
//   - Times are kept in units of 2 attoseconds relative to the start of the current frame (exact integers below
//     2^53). Each CPU has a local time; a slice asks each CPU for (target - local) / cycle cycles, using MAME's
//     shifted integer division, and moves the target back to a CPU's local time when that CPU stops short of it.
//   - The 6809 core runs whole instructions. MAME's 6809 can stop inside one; the board keeps MAME's cycle count for
//     each CPU (pos) next to the core's (core.t >= pos), so the slice grid, the totals and the interrupt points are
//     MAME's. The core runs an instruction that straddles the end of a slice at once, but its bus accesses happen on
//     MAME's cycles: writes after MAME's stop wait for the CPU's next slice, and reads after it are checked then
//     (the instruction runs again if one would now read another value).
//   - Writes that change an interrupt or reset line queue the change on a zero-length timer and stop the writing CPU
//     after that instruction, as MAME's synchronize() does; the line changes when the timer fires.

import { createM6809, isM6809State, type M6809, type M6809State } from '../m6809/m6809.mjs';
import { createNamcoIo, isNamcoIoState, type NamcoIo, type NamcoIoState } from './namcoio.ts';

/** The two board variants. superpacm is superpac with other program and character ROMs; pacnpal2 and pacnchmp are
 *  pacnpal likewise. */
export type MappyGame = 'superpac' | 'pacnpal';

/** The ROM bytes the board itself needs (graphics and PROMs are the renderer's and the sound driver's).
 *  main: MAME region "maincpu" from 0xA000, 0x6000 bytes (A000-FFFF), or 0x4000 bytes for C000-FFFF.
 *    superpac / superpacm: sp1-2.1c (spc-2.1c) at C000, sp1-1.1b (spc-1.1b) at E000; nothing at A000 (reads 0x00).
 *    pacnpal: pap1-3b.1d at A000, pap1-2b.1c at C000, pap3-1.1b at E000 (pacnpal2: pap1-3.1d, pap1-2.1c,
 *    pap1-1.1b; pacnchmp: pap3-3.1d, pap3-2.1c, pap3-1.1b).
 *  sub: region "sub" at 0xF000, 0x1000 bytes: spc-3.1k (Super Pac-Man) or pap1-4.1k (Pac & Pal). */
export interface MappyRoms {
  main: Uint8Array;
  sub: Uint8Array;
}

/** The cabinet's switches, set by the caller between frames; the board takes them in at the start of each frame
 *  (MAME latches its ports then). true = pressed / on. */
export interface MappyInputs {
  coin1: boolean;
  coin2: boolean;
  /** "Service 1": a service coin. The 56XX adds one credit for it (Super Pac-Man); Pac & Pal reads it as a raw bit. */
  serviceCoin: boolean;
  /** The service (test) switch, DSW0 bit 3 (0 = on): the games enter their test mode at reset or at once. */
  service: boolean;
  /** Cabinet DIP, DSW0 bit 2: false = upright (1), true = cocktail (0). */
  cocktail: boolean;
  start1: boolean;
  start2: boolean;
  p1Up: boolean; p1Right: boolean; p1Down: boolean; p1Left: boolean; p1Button: boolean;
  /** Player 2's controls, read in a cocktail cabinet. */
  p2Up: boolean; p2Right: boolean; p2Down: boolean; p2Left: boolean; p2Button: boolean;
  /** DIP switch bank DSW1 as MAME's port byte (a 0 bit is a switch on). Defaults: superpac 0xFF, pacnpal 0x77.
   *  superpac: bits 0-3 difficulty rank (0x0F rank 0 normal ... 0x00 rank F), bits 4-5 coin B (0x30 1C/1C, 0x20 1C/2C,
   *  0x10 2C/1C, 0x00 2C/3C), bit 6 demo sounds (1 on), bit 7 freeze / rack test (0 on).
   *  pacnpal: bits 0-2 coin A (7 1C/1C, 6 1C/2C, 5 1C/3C, 4 1C/6C, 3 1C/7C, 2 2C/1C, 1 2C/3C, 0 3C/1C), bits 3-5
   *  bonus life (0x30 20k, 70k and every 70k by default; 0x38 none), bits 6-7 lives (0x00 5, 0x40 3, 0x80 2, 0xC0 1). */
  dsw1: number;
  /** DIP switch bank DSW2 as MAME's port byte. Default 0xFF for both.
   *  superpac: bits 0-2 coin A (as pacnpal's coin A), bits 3-5 bonus life (0x38 30k and 100k only by default;
   *  0x00 none), bits 6-7 lives (0xC0 3, 0x80 1, 0x40 2, 0x00 5).
   *  pacnpal: bits 0-1 coin B (3 1C/1C, 2 1C/2C, 1 2C/1C, 0 2C/3C), bits 2-3 difficulty (0x0C rank A ... 0x00 rank
   *  D); bits 4-7 are never read. */
  dsw2: number;
}

export function defaultInputs(game: MappyGame): MappyInputs {
  return {
    coin1: false, coin2: false, serviceCoin: false, service: false, cocktail: false, start1: false, start2: false,
    p1Up: false, p1Right: false, p1Down: false, p1Left: false, p1Button: false,
    p2Up: false, p2Right: false, p2Down: false, p2Left: false, p2Button: false,
    dsw1: game === 'pacnpal' ? 0x77 : 0xff, dsw2: 0xff,
  };
}

// ---- MAME's timing constants, in units of 2 attoseconds
/** One CPU cycle at 1.536 MHz: 651,041,666,666 as. */
export const CYC = 325520833333;
/** One frame: 264 lines x 384 pixels at 6.144 MHz = 16,499,999,999,932,416 as. */
export const FRAME = 8249999999966208;
/** One line: 62,499,999,999,744 as. */
export const LINE = 31249999999872;
/** The vblank: 40 lines. */
const VBLANK = 40 * LINE;
/** The scheduling quantum, 1/6000 s: 166,666,666,666,666 as. */
const QUANTUM = 83333333333333;
/** The I/O chips run 50 microseconds after the start of vblank. */
const CHIP_DELAY = 25000000000000;
/** The sound manager's stream update timer (it changes nothing, but it cuts slices): every 20 ms. */
const SOUND_PERIOD = 10000000000000000n;
/** MAME divides (delta >> 9) by (cycle >> 9) to get a slice's cycles: 651041666666 >> 9. */
const DIVISOR = 1271565755;
/** Main CPU cycles in a frame, rounded up (for the fast path's budget checks). */
export const FRAME_CYCLES = 25344;
/** The watchdog resets the board after this many vblanks without a write to 0x8000. */
export const WATCHDOG_FRAMES = 8;

/** The cycles MAME gives a CPU for `delta` units of time: divu_64x32((delta_as >> 9), DIVISOR). */
export function sliceCycles(delta: number): number {
  const x = Math.floor(delta / 256);                  // (2 * delta) >> 9
  let q = Math.floor(x / DIVISOR);
  if (q * DIVISOR > x) q--;
  else if ((q + 1) * DIVISOR <= x) q++;
  return q;
}

/** The opcode uses indexed addressing (page 1, or 2/3 after a 0x10/0x11 prefix). */
function isIndexed(page: number, op: number): boolean {
  const hi = op & 0xf0;
  return hi === 0xa0 || hi === 0xe0 || (page === 1 && (hi === 0x60 || (op >= 0x30 && op <= 0x33)));
}

/** The cycles inside one instruction after which MAME's 6809 cannot stop (bit k set: no stop after cycle k).
 *  MAME's 6809 (m6809.lst, base6x09.lst) checks for the end of its slice only after the bus cycles marked "@" there
 *  and between an addressing mode and its operation; a multi-cycle dummy access is one mark. Everything not listed
 *  here can stop after any cycle. page: 1, or 2/3 for an opcode after a 0x10/0x11 prefix, counting from its opcode
 *  fetch (the prefix's own cycle comes before: shift the result left by one for the whole instruction). */
export function stopMask(page: number, op: number, post: number): number {
  if (isIndexed(page, op)) {
    if (!(post & 0x80)) return 0;                             // 5-bit offset: every cycle
    switch (post & 0x0f) {                                    // opcode 1, postbyte 2, then the mode's cycles
      case 0x0: case 0x2: return 0b10000;                     // ,R+  ,-R: dummy, 2-cycle dummy
      case 0x1: case 0x3: return 0b110000;                    // ,R++ ,--R: dummy, 3-cycle dummy
      case 0x9: case 0xb: return 0b1100000;                   // n16,R  D,R: two cycles, 3-cycle dummy
      case 0xd: return 0b11100000;                            // n16,PCR: two offset bytes, 4-cycle dummy
      default: return 0;
    }
  }
  if (page !== 1) return 0;
  switch (op) {
    case 0x1a: case 0x1c: return 0b100;                       // ORCC, ANDCC: the operand read has no stop
    case 0x1e: return 0b11111100;                             // EXG: postbyte, then one 6-cycle dummy
    case 0x1f: return 0b111100;                               // TFR: postbyte, then one 4-cycle dummy
    case 0x3d: return 0b11111111000;                          // MUL: one 9-cycle dummy
    case 0x8d: return 0b11000;                                // BSR: one 3-cycle dummy
    case 0x17: return 0b1110000;                              // LBSR: one 4-cycle dummy
    case 0x34: case 0x35: case 0x36: case 0x37: return 0b1000;   // PSHS/PULS/PSHU/PULU: one 2-cycle dummy
    default: return 0;
  }
}

// ---- when each bus access of an instruction happens
// MAME's 6809 spends exactly one cycle per bus access (dummy cycles included), so an access happens at a fixed cycle
// of its instruction. The core makes the same real accesses in the same order (code fetches, then the data accesses:
// CLR's read, PSHS's stack read and PULS's last read included); only the dummy cycles are missing. The tables below
// place each data access on MAME's cycle, counted from 1 at the instruction's first cycle.
const C_NONE = 0, C_RMW = 1, C_TST = 2, C_ONE = 3, C_TWO = 4, C_ADD16 = 5, C_CALL = 6, C_PSH = 7, C_PUL = 8,
  C_RTS = 9, C_SWI = 10, C_CWAI = 11;
/** What an opcode does to memory besides addressing: read-modify-write (NEG ... CLR), TST, one byte (loads, ALU,
 *  stores), two bytes (16-bit loads and stores), two reads and a dummy (ADDD, SUBD, CMPX/D/Y/U/S), a call (two
 *  pushes), PSH, PUL, RTS/RTI, SWI, CWAI. */
function opClass(page: number, op: number): number {
  if (page === 1) {
    if (op < 0x10 || (op >= 0x60 && op < 0x80)) {
      const k = op & 0x0f;
      return k === 0x0e ? C_NONE : k === 0x0d ? C_TST : C_RMW;  // JMP, TST, the rest
    }
    if (op < 0x80) {
      switch (op) {
        case 0x17: return C_CALL;                               // LBSR
        case 0x34: case 0x36: return C_PSH;
        case 0x35: case 0x37: return C_PUL;
        case 0x39: case 0x3b: return C_RTS;                     // RTS, RTI
        case 0x3c: return C_CWAI;
        case 0x3f: return C_SWI;
        default: return C_NONE;
      }
    }
    if (op === 0x8d) return C_CALL;                             // BSR
    if ((op & 0x30) === 0) return C_NONE;                       // immediate
    const lo = op & 0x0f;
    if (lo === 0x3) return C_ADD16;                             // SUBD, ADDD
    if (lo === 0xc) return op < 0xc0 ? C_ADD16 : C_TWO;         // CMPX, LDD
    if (lo === 0xd) return op < 0xc0 ? C_CALL : C_TWO;          // JSR, STD
    if (lo >= 0xe) return C_TWO;                                // LDX STX LDU STU
    return C_ONE;
  }
  if (op === 0x3f) return C_SWI;                                // SWI2, SWI3
  if (op < 0x80 || (op & 0x30) === 0) return C_NONE;
  const lo = op & 0x0f;
  if (lo === 0x3 || lo === 0xc) return C_ADD16;                 // CMPD CMPY / CMPU CMPS
  if (page === 2 && lo >= 0xe) return C_TWO;                    // LDY STY LDS STS
  return C_NONE;
}
/** The bytes of an instruction (prefix included), or 0 for an opcode without a documented length. */
export function instructionBytes(page: number, op: number, post: number): number {
  const ext = (post & 0x80) === 0 ? 0 : [0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 0, 0, 1, 2, 0, 2][post & 0x0f];
  if (page !== 1) {
    if (op >= 0x20 && op <= 0x2f) return 4;                   // long branches
    if (op === 0x3f) return 2;                                // SWI2, SWI3
    if (op < 0x80) return 0;
    switch ((op >> 4) & 3) {
      case 0: return 4;                                       // 16-bit immediate
      case 1: return 3;
      case 2: return 3 + ext;
      default: return 4;
    }
  }
  if (op < 0x10) return 2;                                    // direct
  if (op < 0x40) {
    if (op >= 0x20 && op <= 0x2f) return 2;                   // short branches
    if (op >= 0x30 && op <= 0x33) return 2 + ext;             // LEA
    switch (op) {
      case 0x12: case 0x13: case 0x19: case 0x1d: case 0x39: case 0x3a: case 0x3b: case 0x3d: case 0x3f: return 1;
      case 0x16: case 0x17: return 3;
      case 0x1a: case 0x1c: case 0x1e: case 0x1f: case 0x34: case 0x35: case 0x36: case 0x37: case 0x3c: return 2;
      default: return 0;
    }
  }
  if (op < 0x60) return 1;                                    // inherent A/B
  if (op < 0x70) return 2 + ext;
  if (op < 0x80) return 3;
  switch ((op >> 4) & 3) {
    case 0: {                                                 // immediate: 16-bit for SUBD CMPX LDX ADDD LDD LDU
      const lo = op & 0x0f;
      return lo === 0x3 || lo === 0xc || lo === 0xe ? 3 : 2;
    }
    case 1: return 2;
    case 2: return 2 + ext;
    default: return 3;
  }
}
/** MAME's cycles of an indexed mode between the postbyte and the effective address (or the indirect pointer). */
function indexedModeCycles(post: number): number {
  if (!(post & 0x80)) return 2;
  switch (post & 0x0f) {
    case 0x0: case 0x2: case 0xf: return 3;
    case 0x1: case 0x3: return 4;
    case 0x4: return 1;
    case 0x5: case 0x6: case 0x8: case 0xc: return 2;
    case 0x9: case 0xb: return 5;
    case 0xd: return 6;
    default: return 0;
  }
}
/** The cycles (1-based, within the instruction of `len` cycles) of its data accesses w[from .. from+n-1] (1 = write),
 *  written to out[0 .. n-1]. page 2/3: the instruction includes its prefix's cycle. False when the accesses do not
 *  have the pattern the opcode has in MAME. */
export function instructionCycles(page: number, op: number, post: number, len: number, w: Uint8Array, from: number,
  n: number, out: Int32Array): boolean {
  const sh = page === 1 ? 0 : 1;
  let i = 0;
  if (isIndexed(page, op) && (post & 0x90) === 0x90) {          // indirect: the pointer's two bytes come first
    if (n < 2 || w[from] || w[from + 1]) return false;
    const m = indexedModeCycles(post);
    out[0] = sh + 3 + m;
    out[1] = sh + 4 + m;
    i = 2;
  }
  const rest = n - i, a = from + i;
  switch (opClass(page, op)) {
    case C_NONE: return rest === 0;
    case C_RMW:                                                 // read, dummy, write
      if (rest !== 2 || w[a] || !w[a + 1]) return false;
      out[i] = len - 2; out[i + 1] = len;
      return true;
    case C_TST:                                                 // read, two dummies
      if (rest !== 1 || w[a]) return false;
      out[i] = len - 2;
      return true;
    case C_ONE:
      if (rest !== 1) return false;
      out[i] = len;
      return true;
    case C_TWO:
      if (rest !== 2 || w[a] !== w[a + 1]) return false;
      out[i] = len - 1; out[i + 1] = len;
      return true;
    case C_ADD16:                                               // two reads, dummy
      if (rest !== 2 || w[a] || w[a + 1]) return false;
      out[i] = len - 2; out[i + 1] = len - 1;
      return true;
    case C_CALL:                                                // two pushes at the end
      if (rest !== 2 || !w[a] || !w[a + 1]) return false;
      out[i] = len - 1; out[i + 1] = len;
      return true;
    case C_PSH:                                                 // opcode, postbyte, 2 dummies, a stack read, pushes
      if (rest < 1 || w[a]) return false;
      for (let k = 0; k < rest; k++) {
        if (k > 0 && !w[a + k]) return false;
        out[i + k] = 5 + k;
      }
      return out[n - 1] === len;
    case C_PUL: case C_RTS: {                                   // pulls, then one more stack read at the end
      const first = opClass(page, op) === C_PUL ? 5 : 3;        // PUL: opcode, postbyte, 2 dummies; RTS/RTI: 1 dummy
      if (rest < 1) return false;
      for (let k = 0; k < rest; k++) {
        if (w[a + k]) return false;
        out[i + k] = first + k;
      }
      return out[n - 1] === len;
    }
    case C_SWI: case C_CWAI: {                                  // pushes, then (SWI) the vector
      const first = (opClass(page, op) === C_SWI ? 4 : 5) + sh;
      let k = 0;
      while (k < rest && w[a + k]) { out[i + k] = first + k; k++; }
      if (opClass(page, op) === C_CWAI) return k === rest;
      if (rest - k !== 2) return false;
      out[i + k] = len - 2; out[i + k + 1] = len - 1;
      return true;
    }
    default: return false;
  }
}
/** The same for a step that is not an instruction: an interrupt entry (3 dummies, pushes, dummy, vector, dummy), the
 *  vector fetch that ends a CWAI wait or a reset (dummy, vector, dummy). */
export function entryCycles(len: number, w: Uint8Array, from: number, n: number, out: Int32Array): boolean {
  let k = 0;
  while (k < n && w[from + k]) { out[k] = 4 + k; k++; }
  if (n - k !== 2 || w[from + k + 1]) return false;
  out[k] = len - 2; out[k + 1] = len - 1;
  return k === 0 || out[k - 1] < out[k];
}

// ---- timers (ids index the timer arrays)
const T_VBL_BEGIN = 0, T_VBL_END = 1, T_SCAN0 = 2, T_CHIP0 = 3, T_CHIP1 = 4, T_SOUND = 5;
const T_SYNC_MAIN_IRQ = 6, T_SYNC_SUB_IRQ = 7, T_SYNC_SUB_RESET = 8, T_SOFT_RESET = 9;
const N_TIMERS = 10;
/** Line events queued on a sync timer. */
const ASSERT = 1, CLEAR = 0;
/** MAME's suspend reason for a CPU held in reset. */
const SUSPEND_RESET = 2;

/** One CPU's scheduling state next to its core. */
interface CpuSlot {
  core: M6809;
  /** Local time, units, relative to the frame start. Always a whole number of cycles away from MAME's time 0. */
  local: number;
  /** MAME's cycle count in core.t's coordinates: the core may be ahead by the rest of an instruction. */
  pos: number;
  /** MAME's total cycles (since this CPU's last reset) = base + pos. */
  base: number;
  suspend: number;
  nextSuspend: number;
  eat: boolean;
  nextEat: boolean;
  /** The last step taken near a slice end: start and end in core cycles, and its stopMask (whole instruction). */
  instStart: number;
  instEnd: number;
  instEx: number;
  /** The instruction MAME stopped inside at the end of a block, while core.t > pos (the core has run all of it; its
   *  accesses after oDone are still to happen, and MAME stops inside it again where stopMask allows): core cycle of
   *  its start, its length, the core cycle up to which MAME has run it (= pos), its code fetches, and whether it is
   *  an interrupt entry, vector fetch or the rest of a prefix rather than an instruction start. These and the lists
   *  below describe the last step that ran past the end of a block. */
  oT0: number;
  oLen: number;
  oDone: number;
  oCode: number;
  oEntry: boolean;
  /** Registers before it: pc, a, b, x, y, u, s, dp, cc. */
  oRegs: Int32Array;
  /** Its data accesses: address, value, 1 = write, core cycle. */
  oN: number;
  oA: Int32Array;
  oV: Int32Array;
  oW: Uint8Array;
  oC: Int32Array;
  /** Reads code bytes without side effects. */
  peek: (a: number) => number;
}

/** What a straddling-instruction probe saw for one CPU (lockstep tool only). */
export interface StepProbe {
  /** MAME total cycles at the start and the end of the last instruction the core ran. */
  start: number;
  end: number;
  /** Registers before it: pc, a, b, x, y, u, s, dp, cc. */
  before: number[];
  /** Steps near a slice end whose bus accesses had a pattern the board could not place on MAME's cycles. */
  unplaced: number;
  /** The last of them: PC, its first 4 bytes, cycles, and its accesses (r/w address). */
  lastUnplaced: string;
}

export interface MappySnapshot {
  game: MappyGame;
  version: 1;
  main: M6809State;
  sub: M6809State;
  /** Per CPU: local, pos, base, suspend, nextSuspend, eat, nextEat, instStart, instEnd, instEx. */
  sched: number[][];
  /** Per CPU, the instruction MAME is inside (empty when none): oT0, oLen, oDone, oCode, the 9 registers before it,
   *  then per data access: address, value, write (0/1), core cycle. */
  open: number[][];
  basetime: number;
  /** Per timer: active (0/1), expire, insertion sequence. */
  timers: number[][];
  seq: number;
  /** Sound timer, absolute, in units, as a decimal string; and the frame start's absolute time. */
  soundAbs: string;
  frameAbs: string;
  /** Pending line events per sync timer (main IRQ, sub IRQ, sub reset). */
  queues: number[][];
  suspendPending: number;
  vblankPending: number;
  frames: number;
  /** 0x0000-0x1FFF as base64. */
  ram: string;
  /** The 15XX's 0x400 bytes (registers 0x00-0x3F, shared RAM 0x40-0x3FF) as base64. */
  snd: string;
  latch: number;
  mainMask: number;
  subMask: number;
  flip: number;
  soundEnable: number;
  watchdog: number;
  resets: number;
  mux: number;
  lockout: number;
  lamps: number;
  coinCounter: number;
  io: NamcoIoState[];
}

export interface MappyBoard {
  readonly game: MappyGame;
  /** Main CPU RAM 0x0000-0x1FFF (index = address): video RAM 0x000-0x7FF (tile codes 0x000-0x3FF, attributes
   *  0x400-0x7FF), work RAM 0x800-0x1FFF with the sprite registers at 0xF80-0xFFF, 0x1780-0x17FF, 0x1F80-0x1FFF. */
  readonly ram: Uint8Array;
  /** The 15XX's 1 KB (index = sub CPU address = main address - 0x4000): sound registers 0x00-0x3F as last written
   *  (full bytes), shared RAM 0x40-0x3FF. */
  readonly snd: Uint8Array;
  /** The switches; change them between frames. */
  readonly inputs: MappyInputs;
  /** The two I/O chips: [0] at 0x4800, [1] at 0x4810. */
  readonly io: readonly [NamcoIo, NamcoIo];
  readonly main: M6809;
  readonly sub: M6809;
  /** The latch outputs Q0-Q7 (bit n = Qn). */
  readonly latch: number;
  readonly mainIrqMask: boolean;
  readonly subIrqMask: boolean;
  /** 15XX sound enable (latch Q3). */
  readonly soundEnable: boolean;
  /** Flip screen: tilemap flipped both ways and every sprite's flip bits inverted. */
  readonly flip: boolean;
  /** Vblanks left before the watchdog resets the board. */
  readonly watchdog: number;
  /** Watchdog resets so far. */
  readonly resets: number;
  /** The DIP multiplexer's select line (Super Pac-Man's chip 2 drives it). */
  readonly mux: number;
  /** Pac & Pal's I/O chip 1 output: LED 0 and 1 (start lamps), coin lockout, coin counter. */
  readonly lamps: readonly [boolean, boolean];
  readonly coinLockout: boolean;
  /** Frames run since power-on. */
  readonly frames: number;
  /** MAME's total cycles of a CPU since its last reset (0 main, 1 sub). */
  totalCycles(cpu: 0 | 1): number;
  /** The CPU is held in reset (MAME's suspend flag 0x02). */
  heldInReset(cpu: 0 | 1): boolean;
  /** The port bytes the I/O chips read this frame, as MAME presents them: COINS, P1, P2, BUTTONS, DSW0, DSW1, DSW2. */
  readonly ports: Uint8Array;
  /** Called on every sound register write (offset 0x00-0x3F) with the time since the frame started, in CPU cycles
   *  (fractional), and the CPU that wrote (0 main, 1 sub). null by default. */
  onSoundWrite: ((offset: number, value: number, cycles: number, cpu: number) => void) | null;
  /** Run one video frame: from the start of a vblank to the start of the next, stopping where MAME draws the frame
   *  (record n of a MAME dump is the state after n + 1 calls). */
  runFrame(): void;
  /** Power-on: RAM cleared, every chip reset, the first frame starts at the start of a vblank. */
  powerOn(): void;
  snapshot(): MappySnapshot;
  /** Put a snapshot back. Everything is checked first: a damaged or foreign one throws and leaves the board as it
   *  was. */
  restore(s: MappySnapshot): void;
  /** Lockstep tool only: the last instruction each CPU ran (needs createMappyBoard(..., { probe: true })). */
  readonly probes: readonly [StepProbe, StepProbe] | null;
}

/** The start lamps' four states (bit 0 LED 0, bit 1 LED 1), each a frozen pair, so that the lamps read every display
 *  frame make no new array. */
const LAMPS: readonly (readonly [boolean, boolean])[] = [
  Object.freeze([false, false] as const), Object.freeze([true, false] as const),
  Object.freeze([false, true] as const), Object.freeze([true, true] as const),
];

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
const isInt = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const isSafe = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
function bytesOf(x: unknown, n: number): Uint8Array | null {
  if (typeof x !== 'string') return null;
  try {
    const b = unb64(x);
    return b.length === n ? b : null;
  } catch {
    return null;
  }
}
/** An array of n arrays of m entries each (the caller checks the entries, by index, so holes fail). */
function isRows(a: unknown, n: number, m: number): a is number[][] {
  if (!Array.isArray(a) || a.length !== n) return false;
  for (let i = 0; i < n; i++) if (!Array.isArray(a[i]) || a[i].length !== m) return false;
  return true;
}
/** Limit for the counters in a snapshot (frames, cycles, timer numbers, resets): far beyond any run, with room to
 *  grow, so that a board restored near it can be saved and restored again. */
const COUNT_MAX = 2 ** 50;
/** Line changes a line may have queued in a snapshot (a frame queues one or two). */
const QUEUE_MAX = 16;
function bigOf(x: unknown): bigint | null {
  if (typeof x !== 'string' || !/^-?\d{1,30}$/.test(x)) return null;
  return BigInt(x);
}

export function createMappyBoard(game: MappyGame, roms: MappyRoms, opts: { probe?: boolean } = {}): MappyBoard {
  if (game !== 'superpac' && game !== 'pacnpal') throw new Error('unknown board variant ' + game);
  const mainRom = new Uint8Array(0x6000);                     // A000-FFFF
  if (roms.main.length === 0x6000) mainRom.set(roms.main);
  else if (roms.main.length === 0x4000) mainRom.set(roms.main, 0x2000);
  else throw new Error('main ROM must be 0x4000 or 0x6000 bytes');
  if (roms.sub.length !== 0x1000) throw new Error('sub ROM must be 0x1000 bytes');
  const subRom = new Uint8Array(0x2000);                      // E000-FFFF; E000-EFFF reads 0x00
  subRom.set(roms.sub, 0x1000);

  const isPacnpal = game === 'pacnpal';
  const ram = new Uint8Array(0x2000);
  const snd = new Uint8Array(0x400);
  const inputs = defaultInputs(game);
  const ports = new Uint8Array(7);
  const io: [NamcoIo, NamcoIo] = [createNamcoIo('56xx'), createNamcoIo(isPacnpal ? '59xx' : '56xx')];
  let latch = 0, mainMask = 0, subMask = 0, flip = 0, soundEnable = 0, watchdog = WATCHDOG_FRAMES, resets = 0;
  let mux = 0, lockout = 0, lamps = 0, coinCounter = 0;
  let onSoundWrite: MappyBoard['onSoundWrite'] = null;

  // ---- scheduler state
  const tActive = new Uint8Array(N_TIMERS);
  const tExpire = new Float64Array(N_TIMERS);
  const tSeq = new Float64Array(N_TIMERS);
  let seq = 0;
  let basetime = 0;
  let soundAbs = SOUND_PERIOD;                                // absolute units
  let frameAbs = 0n;                                          // absolute units of the current frame start
  let soundRelC = Number(SOUND_PERIOD);                       // soundAbs - frameAbs, or Infinity when far
  const queues: number[][] = [[], [], []];                    // main IRQ, sub IRQ, sub reset
  let suspendPending = false;
  let vblankPending = false;
  let frames = 0;
  /** runFrame() is under way (snapshot() and restore() belong between frames). */
  let inFrame = false;
  /** Slices and timer callbacks left in this frame before runFrame() gives up (see FRAME_BUDGET). */
  let budget = 0;
  /** The CPU running right now (null between slices): bus writes that sync stop it. */
  let executing: CpuSlot | null = null;
  let abortReq = false;
  /** Callback time while a timer runs (units). */
  let cbTime = 0;

  const probe = !!opts.probe;
  const probes: [StepProbe, StepProbe] | null = probe
    ? [{ start: 0, end: 0, before: [], unplaced: 0, lastUnplaced: '' },
      { start: 0, end: 0, before: [], unplaced: 0, lastUnplaced: '' }]
    : null;

  // ---- buses
  /** The time of the write being made (units), when the board makes a write after its step: NaN otherwise, and the
   *  write is at the end of the running step. */
  let writeTime = NaN;
  function sndWrite(off: number, v: number, cpu: number) {
    snd[off] = v;
    if (off < 0x40 && onSoundWrite !== null) {
      const c = slots[cpu];
      const at = writeTime === writeTime ? writeTime : c.local + (coreTime(c) - c.pos) * CYC;
      onSoundWrite(off, v, at / CYC, cpu);
    }
  }
  function mainRead(a: number): number {
    if (a < 0x2000) return ram[a];
    if (a >= 0xa000) return mainRom[a - 0xa000];
    if (a < 0x4000) {
      if (a === 0x2000) { flip = 1; return 0xff; }
      return 0;
    }
    if (a < 0x4400) return snd[a - 0x4000];
    if (a >= 0x4800 && a < 0x4820) return io[(a >> 4) & 1].read(a & 0x0f);
    return 0;
  }
  function mainWrite(a: number, v: number) {
    if (a < 0x2000) { ram[a] = v; return; }
    if (a < 0x4000) { if (a === 0x2000) flip = v & 1; return; }
    if (a < 0x4400) { sndWrite(a - 0x4000, v, 0); return; }
    if (a < 0x4800) return;
    if (a < 0x4820) { io[(a >> 4) & 1].write(a & 0x0f, v); return; }
    if (a >= 0x5000 && a < 0x5010) { latchWrite(a & 0x0f); return; }
    if (a === 0x8000) watchdog = WATCHDOG_FRAMES;
  }
  function subRead(a: number): number {
    if (a < 0x400) return snd[a];
    if (a >= 0xe000) return subRom[a - 0xe000];
    return 0;
  }
  function subWrite(a: number, v: number) {
    if (a < 0x400) { sndWrite(a, v, 1); return; }
    if (a >= 0x2000 && a < 0x2010) latchWrite(a & 0x0f);
  }

  // Near the end of a slice the board records a step's bus accesses instead of making its writes, then makes each
  // write at its own cycle: at once when MAME makes it before it stops, else when the CPU runs on.
  const CAP = 64;
  let capture = false;
  let capN = 0;
  const capA = new Int32Array(CAP), capV = new Int32Array(CAP), capW = new Uint8Array(CAP);
  /** While a step runs again: the values its first accesses read the first time (-1: read anew). */
  const ovr = new Int32Array(CAP);
  let ovrN = 0;
  function capRead(a: number, fresh: (a: number) => number): number {
    const v = capN < ovrN && ovr[capN] >= 0 ? ovr[capN] : fresh(a);
    if (capN < CAP) { capA[capN] = a; capV[capN] = v; capW[capN] = 0; capN++; }
    return v;
  }
  function capWrite(a: number, v: number, now: (a: number, v: number) => void) {
    if (capN < CAP) { capA[capN] = a; capV[capN] = v; capW[capN] = 1; capN++; }
    else now(a, v);
  }
  /** A main CPU read's side effect: reading 0x2000 sets flip, as MAME's flip-screen read handler does. */
  function readEffect(a: number) {
    if (a === 0x2000) flip = 1;
  }
  /** A main CPU read without its side effect: while a step's accesses are recorded, the effect waits for the read's
   *  own cycle (makeWrites). */
  function mainReadQuiet(a: number): number {
    return a === 0x2000 ? 0xff : mainRead(a);
  }
  const mainBus = {
    read: (a: number) => capture ? capRead(a, mainReadQuiet) : mainRead(a),
    write: (a: number, v: number) => { if (capture) capWrite(a, v, mainWrite); else mainWrite(a, v); },
  };
  const subBus = {
    read: (a: number) => capture ? capRead(a, subRead) : subRead(a),
    write: (a: number, v: number) => { if (capture) capWrite(a, v, subWrite); else subWrite(a, v); },
  };

  const slot = (core: M6809, peek: (a: number) => number): CpuSlot => ({
    core, local: 0, pos: 0, base: 0, suspend: 0, nextSuspend: 0, eat: false, nextEat: false,
    instStart: 0, instEnd: 0, instEx: 0,
    oT0: 0, oLen: 0, oDone: 0, oCode: 0, oEntry: false, oRegs: new Int32Array(9),
    oN: 0, oA: new Int32Array(CAP), oV: new Int32Array(CAP), oW: new Uint8Array(CAP), oC: new Int32Array(CAP),
    peek,
  });
  const slots: [CpuSlot, CpuSlot] = [
    // Inside a CPU's block (runFit) nothing else runs: its RAM changes only by its own writes, and its inputs only
    // between blocks (timers). The main CPU's work RAM is its own; the sub CPU's 15XX RAM is the main CPU's too, but
    // the main CPU does not run while the sub CPU does.
    slot(createM6809(mainBus, { code: { mem: mainRom, base: 0xa000 }, ram: { mem: ram, base: 0 } }),
      (a) => a >= 0xa000 ? mainRom[a - 0xa000] : a < 0x2000 ? ram[a] : 0),
    slot(createM6809(subBus, { code: { mem: subRom, base: 0xe000 }, ram: { mem: snd, base: 0 } }),
      (a) => a >= 0xe000 ? subRom[a - 0xe000] : a < 0x400 ? snd[a] : 0),
  ];
  const fresh = slots[0].core.state();

  // ---- timers
  function arm(id: number, expire: number) {
    tActive[id] = 1;
    tExpire[id] = expire;
    tSeq[id] = ++seq;
  }
  /** The earliest active timer (expire, then insertion order), or -1. */
  function headTimer(): number {
    let best = -1, be = Infinity, bs = Infinity;
    for (let i = 0; i < N_TIMERS; i++) {
      if (!tActive[i]) continue;
      const e = i === T_SOUND ? soundRel() : tExpire[i];
      if (e < be || (e === be && tSeq[i] < bs)) { best = i; be = e; bs = tSeq[i]; }
    }
    return best;
  }
  function headExpire(): number {
    const h = headTimer();
    return h < 0 ? Infinity : (h === T_SOUND ? soundRel() : tExpire[h]);
  }
  /** The sound timer relative to the frame start, or Infinity when it is more than a frame and a half away. */
  function soundRel(): number { return soundRelC; }
  function updateSoundRel() {
    const d = soundAbs - frameAbs;
    soundRelC = d > 12000000000000000n ? Infinity : Number(d);
  }
  /** MAME's time() for a timer made now: the running CPU's local time after this instruction, else the callback's
   *  time, else the slice base. */
  function nowTime(): number {
    if (writeTime === writeTime) return writeTime;
    if (executing !== null) return executing.local + (coreTime(executing) - executing.pos) * CYC;
    return cbTime;
  }
  /** c's core cycle during its step, without the jump that ends its run loop after a line change (queueLine). */
  function coreTime(c: CpuSlot): number {
    return c.core.t - (inRun && abortReq && c === executing ? RUN_STOP : 0);
  }

  // ---- input lines through sync timers (MAME's set_input_line -> set_state_synced -> synchronize)
  function queueLine(q: number, state: number) {
    const qu = queues[q];
    qu.push(state);
    if (qu.length === 1) {
      const id = T_SYNC_MAIN_IRQ + q;
      arm(id, nowTime());
      // A new timer at the head of the list stops the running CPU (MAME's abort_timeslice). Inside the core's own
      // run loop, a jump of its clock ends the loop after this instruction (execCpu takes the jump back; times
      // taken in the rest of the instruction leave it out, see coreTime).
      if (executing !== null && headTimer() === id) {
        if (inRun && !abortReq) executing.core.t += RUN_STOP;
        abortReq = true;
      }
    }
  }
  function applyLine(q: number) {
    const qu = queues[q];
    for (const st of qu) {
      if (q === 0) slots[0].core.irq(st === ASSERT);
      else if (q === 1) slots[1].core.irq(st === ASSERT);
      else {
        const c = slots[1];
        if (st === ASSERT) {
          c.nextSuspend |= SUSPEND_RESET;
          c.nextEat = true;
          suspendPending = true;
        } else if (c.nextSuspend & SUSPEND_RESET) {
          resetCpu(c);
          c.nextSuspend &= ~SUSPEND_RESET;
          suspendPending = true;
        }
      }
    }
    qu.length = 0;
  }
  /** A CPU device reset: the core fetches its reset vector next, MAME's total cycles restart at 0, every suspend
   *  reason is cleared. Its local time goes on. */
  function resetCpu(c: CpuSlot) {
    if (c.core.t > c.pos) abandon(c);
    c.core.reset();
    c.core.t = 0;
    c.pos = 0;
    c.base = 0;
    c.instStart = c.instEnd = c.instEx = 0;                   // the rest of an instruction under way never happens
    c.nextSuspend = 0;
    suspendPending = true;
  }

  // ---- the latch
  function latchWrite(k: number) {
    const bit = k >> 1, d = k & 1;
    if (((latch >> bit) & 1) === d) return;
    latch = (latch & ~(1 << bit)) | (d << bit);
    latchOut(bit, d);
  }
  function latchOut(bit: number, d: number) {
    switch (bit) {
      case 0: subMask = d; if (!d) queueLine(1, CLEAR); break;
      case 1: mainMask = d; if (!d) queueLine(0, CLEAR); break;
      case 3: soundEnable = d; break;
      case 4: io[0].setReset(!d); io[1].setReset(!d); break;
      case 5: queueLine(2, d ? CLEAR : ASSERT); break;
      default: break;                                         // Q2, Q6, Q7 are not connected
    }
  }
  /** The latch's reset: every output goes to 0, each changed one calls its output. */
  function latchReset() {
    const old = latch;
    latch = 0;
    for (let bit = 0; bit < 8; bit++) if ((old >> bit) & 1) latchOut(bit, 0);
  }

  // ---- I/O chip wiring
  const chip0In = (p: number) => ports[p];                    // COINS, P1, P2, BUTTONS
  const chip0Out = (p: number, v: number) => {
    if (!isPacnpal || p !== 0) return;
    lamps = v & 3;                                            // out_lamps: LED 0, LED 1, coin lockout, coin counter
    lockout = (v >> 2) & 1;
    coinCounter = (~v >> 3) & 1;
  };
  const chip1In = (p: number) => {
    if (p === 0) return mux ? (ports[6] >> 4) & 0x0f : ports[6] & 0x0f;   // DSW2 through the 74LS157
    if (p === 1) return ports[5];                             // DSW1 bits 0-3
    if (p === 2) return ports[5] >> 4;                        // DSW1 bits 4-7
    return ports[4];                                          // DSW0
  };
  const chip1Out = (p: number, v: number) => { if (p === 0) mux = v & 1; };

  /** MAME's port bytes for this frame (active low), with coins dropped while the coin lockout is on. */
  function latchPorts() {
    const i = inputs;
    const c1 = i.coin1 && !lockout, c2 = i.coin2 && !lockout;
    ports[0] = 0x0f & ~((c1 ? 1 : 0) | (c2 ? 2 : 0) | (i.serviceCoin ? 8 : 0));
    ports[1] = 0x0f & ~((i.p1Up ? 1 : 0) | (i.p1Right ? 2 : 0) | (i.p1Down ? 4 : 0) | (i.p1Left ? 8 : 0));
    ports[2] = 0x0f & ~((i.p2Up ? 1 : 0) | (i.p2Right ? 2 : 0) | (i.p2Down ? 4 : 0) | (i.p2Left ? 8 : 0));
    ports[3] = 0x0f & ~((i.p1Button ? 1 : 0) | (i.p2Button ? 2 : 0) | (i.start1 ? 4 : 0) | (i.start2 ? 8 : 0));
    ports[4] = 0x03 | (i.cocktail ? 0 : 4) | (i.service ? 0 : 8);
    ports[5] = i.dsw1 & 0xff;
    ports[6] = i.dsw2 & 0xff;
  }

  // ---- one CPU's share of a slice
  /** A step that starts this close to the end of a block (in cycles) may run past it: the longest step takes 20. */
  const NEAR = 19;
  /** While the core runs whole instructions in its own loop (execCpu), and the clock jump that stops it. */
  let inRun = false;
  const RUN_STOP = 1 << 28;
  /** The data access cycles of the step being placed. */
  const accCycles = new Int32Array(CAP);
  /** A write made by makeWrites queued a line change, which stops the CPU. */
  let lineStop = false;

  /** Run CPU c for MAME's `want` cycles; returns the cycles MAME counts as run: more when MAME's 6809 cannot stop
   *  where the slice ends (it stops only at certain cycles of an instruction, see stopMask), fewer when a sync
   *  stopped it. */
  function execCpu(c: CpuSlot, want: number): number {
    const core = c.core;
    const goal = c.pos + want;
    executing = c;
    abortReq = false;
    // Inside an instruction (the core is ahead of MAME): MAME goes on with it first, whether or not accesses are left.
    let stop = core.t > c.pos ? resumeOpen(c, goal) : -1;
    if (stop < 0) {
      stop = goal;
      const far = goal - NEAR;
      while (core.t < goal) {
        if (core.wait !== 0 && core.idle) { core.t = goal; break; }
        // Whole instructions as long as each surely ends by the end of the block (with probes: each that starts far
        // enough from it); MAME stops right after a write that queues a line change, which is the instruction's last
        // cycle. A step that might run past the end is timed (nearStep).
        if (probe) {
          if (core.t < far) {
            beginProbe(c);
            core.step();
            probes![c === slots[0] ? 0 : 1].end = c.base + core.t;
            if (abortReq) { abortReq = false; stop = core.t; break; }
            continue;
          }
        } else {
          inRun = true;
          core.runFit(goal);
          inRun = false;
          if (abortReq) {
            core.t -= RUN_STOP;
            abortReq = false;
            stop = core.t;
            break;
          }
          if (core.t >= goal) break;
        }
        const s = nearStep(c, goal);
        if (s >= 0) { stop = s; break; }
      }
    }
    executing = null;
    const ran = stop - c.pos;
    c.pos = stop;
    return ran;
  }
  function beginProbe(c: CpuSlot) {
    const p = probes![c === slots[0] ? 0 : 1], k = c.core;
    p.start = c.base + k.t;
    p.before = [k.pc, k.a, k.b, k.x, k.y, k.u, k.s, k.dp, k.cc];
  }
  /** The first core cycle at or after x where MAME's 6809 can stop inside the last instruction. */
  function stopAfter(c: CpuSlot, x: number): number {
    const len = c.instEnd - c.instStart;
    let k = x - c.instStart;
    while (k < len && (c.instEx >> k) & 1) k++;
    return c.instStart + k;
  }
  /** Fill c's access list (oA, oV, oW, oC, oN, oCode) and instEx from the step just captured (capA...): dic is 1 for
   *  an instruction, 0 for an interrupt entry or a vector fetch. */
  function placeAccesses(c: CpuSlot, dic: number, pc0: number) {
    const len = c.oLen;
    let k = 0, ok: boolean;
    if (dic === 1) {
      const op0 = c.peek(pc0);
      const page = op0 === 0x10 ? 2 : op0 === 0x11 ? 3 : 1;
      const at = page === 1 ? pc0 : (pc0 + 1) & 0xffff;
      const op = c.peek(at), post = c.peek((at + 1) & 0xffff);
      // the code fetches: the instruction's bytes, read first (data right after them is data)
      const bytes = instructionBytes(page, op, post) || CAP;
      while (k < capN && k < bytes && !capW[k] && capA[k] === ((pc0 + k) & 0xffff)) k++;
      c.instEx = page === 1 ? stopMask(1, op, post) : stopMask(page, op, post) << 1;
      ok = instructionCycles(page, op, post, len, capW, k, capN - k, accCycles);
    } else {
      c.instEx = 0;
      ok = capN === 0 || entryCycles(len, capW, 0, capN, accCycles);
    }
    const n = capN - k;
    c.oCode = k;
    c.oEntry = dic !== 1;
    c.oN = n;
    for (let i = 0; i < n; i++) {
      c.oA[i] = capA[k + i];
      c.oV[i] = capV[k + i];
      c.oW[i] = capW[k + i];
      c.oC[i] = c.oT0 + (ok ? accCycles[i] : len);            // a pattern not known: at the end, as most are
    }
    if (!ok && probe) {
      const p = probes![c === slots[0] ? 0 : 1], h = (v: number) => v.toString(16);
      p.unplaced++;
      p.lastUnplaced = `pc ${h(pc0)} [${[0, 1, 2, 3].map((d) => h(c.peek((pc0 + d) & 0xffff))).join(' ')}] ` +
        `${len} cycles, ${dic === 1 ? 'instruction' : 'entry'}: ` +
        Array.from({ length: capN }, (_, i) => (capW[i] ? 'w' : 'r') + h(capA[i])).join(' ');
    }
  }
  /** Make the instruction's writes after core cycle oDone up to cycle s, each at its own time, and the side effect of
   *  each read there (flip). A write that changes an interrupt or reset line stops the CPU at the next point it can
   *  (lineStop). Returns where the CPU stops. */
  function makeWrites(c: CpuSlot, s: number): number {
    lineStop = false;
    const onMain = c === slots[0];
    for (let i = 0; i < c.oN; i++) {
      const x = c.oC[i];
      if (x <= c.oDone) continue;
      if (x > s) break;
      if (!c.oW[i]) {
        if (onMain) readEffect(c.oA[i]);
        continue;
      }
      writeTime = c.local + (x - c.pos) * CYC;
      if (onMain) mainWrite(c.oA[i], c.oV[i]); else subWrite(c.oA[i], c.oV[i]);
      writeTime = NaN;
      if (abortReq) {
        abortReq = false;
        lineStop = true;
        s = Math.min(s, stopAfter(c, x));
      }
    }
    return s;
  }
  /** One step near the end of the block, with its bus accesses timed: the writes (and read side effects) MAME makes
   *  before it stops happen now, the rest stay with the instruction for the CPU's next block. Returns where the block
   *  stops when this step ends it (the end of the slice or a line change), else -1. */
  function nearStep(c: CpuSlot, goal: number): number {
    const core = c.core, r = c.oRegs;
    const t0 = core.t, pc0 = core.pc, ic0 = core.ic;
    r[0] = pc0; r[1] = core.a; r[2] = core.b; r[3] = core.x; r[4] = core.y; r[5] = core.u; r[6] = core.s;
    r[7] = core.dp; r[8] = core.cc;
    if (probe) beginProbe(c);
    capN = 0;
    capture = true;
    core.step();
    capture = false;
    const t = core.t;
    if (probe) probes![c === slots[0] ? 0 : 1].end = c.base + t;
    const onMain = c === slots[0];
    if (t <= goal) {
      // It ends inside the block: its writes and read side effects, in order, as if made during the step.
      for (let i = 0; i < capN; i++) {
        if (!capW[i]) { if (onMain) readEffect(capA[i]); continue; }
        if (onMain) mainWrite(capA[i], capV[i]); else subWrite(capA[i], capV[i]);
      }
      if (abortReq) { abortReq = false; return t; }
      return -1;
    }
    c.instStart = c.oT0 = t0;
    c.instEnd = t;
    c.oLen = t - t0;
    placeAccesses(c, core.ic - ic0, pc0);
    // The code fetches come first; their side effects (none on these boards' code) are made at once.
    if (onMain) for (let i = 0; i < c.oCode; i++) readEffect(capA[i]);
    // MAME stops inside it at the first point it can after the end of the block
    c.oDone = t0;
    const s = makeWrites(c, stopAfter(c, goal));
    c.oDone = s;
    return s;
  }
  /** What a read of address a by c's CPU returns now, without side effects. */
  function readNow(c: CpuSlot, a: number): number {
    return c === slots[0] ? mainReadQuiet(a) : subRead(a);
  }
  /** The block starts inside an instruction (core.t > pos): MAME goes on with it, making its accesses after oDone,
   *  and stops inside it again where it can if the block ends first. A read that would now see another value than
   *  the core saw runs the instruction again. Returns where the block stops when it reaches its goal inside the
   *  instruction (or at its end, when MAME cannot stop sooner) or a line change stops it, else -1: the block goes on
   *  after the instruction. */
  function resumeOpen(c: CpuSlot, goal: number): number {
    let end = c.oT0 + c.oLen;
    let s = goal >= end ? end : stopAfter(c, goal);
    // Only an instruction start runs again: the state before the rest of a prefix (its page) is not kept, and an
    // interrupt entry or vector fetch reads only the vectors in ROM.
    if (!c.oEntry) {
      for (let i = 0; i < c.oN; i++) {
        const x = c.oC[i];
        if (x > s) break;
        if (x > c.oDone && !c.oW[i] && readNow(c, c.oA[i]) !== c.oV[i]) {
          rerun(c);
          end = c.oT0 + c.oLen;
          s = goal >= end ? end : stopAfter(c, goal);
          break;
        }
      }
    }
    s = makeWrites(c, s);
    c.oDone = s;
    // The block ends here when it reached its goal (inside the instruction, or at its end when MAME cannot stop
    // before) or a line change stopped it; otherwise it goes on after the instruction.
    return s >= goal || lineStop ? s : -1;
  }
  /** Run the instruction MAME is inside again from its start: the reads MAME has made return what they read, the
   *  writes it has made are not made again (makeWrites skips them), the rest see memory as it is now. Another value
   *  read can take the instruction another way, with another length (RTI after a new CC): the new one counts. */
  function rerun(c: CpuSlot) {
    const core = c.core, r = c.oRegs;
    const st = core.state();
    st.pc = r[0]; st.a = r[1]; st.b = r[2]; st.x = r[3]; st.y = r[4]; st.u = r[5]; st.s = r[6]; st.dp = r[7];
    st.cc = r[8]; st.t = 0; st.chain = 0; st.wait = 0;
    core.load(st);
    ovr.fill(-1);
    for (let i = 0; i < c.oN; i++) if (!c.oW[i] && c.oC[i] <= c.oDone) ovr[c.oCode + i] = c.oV[i];
    ovrN = c.oCode + c.oN;
    const irq = core.irqLine, ic0 = core.ic;
    core.irq(false);                                          // MAME takes an interrupt only after the instruction
    capN = 0;
    capture = true;
    core.step();
    capture = false;
    ovrN = 0;
    core.irq(irq);
    c.oLen = core.t;
    c.instEnd = c.oT0 + c.oLen;
    core.t = c.instEnd;
    placeAccesses(c, core.ic - ic0, r[0]);
  }
  /** The register bytes a pull of `mask` loads, in order (PULS order: CC, A, B, DP, X, Y, U or S, PC; 16-bit ones
   *  high byte first): 0 CC, 1 A, 2 B, 3 DP, 4/5 X, 6/7 Y, 8/9 the other stack pointer, 10/11 PC. */
  function pullOrder(mask: number, out: number[]) {
    if (mask & 0x01) out.push(0);
    if (mask & 0x02) out.push(1);
    if (mask & 0x04) out.push(2);
    if (mask & 0x08) out.push(3);
    if (mask & 0x10) out.push(4, 5);
    if (mask & 0x20) out.push(6, 7);
    if (mask & 0x40) out.push(8, 9);
    if (mask & 0x80) out.push(10, 11);
  }
  /** MAME never finishes the instruction it is inside when the CPU is held in reset or reset: the core's registers
   *  go back to MAME's at its stop (core cycle pos) as far as the board knows them. That is the registers before the
   *  instruction, with:
   *  - the PC past the bytes fetched;
   *  - an auto-increment or auto-decrement index register stepped once its postbyte is in;
   *  - S or U and the pulled registers as far as the pushes and pulls went.
   *  Its remaining bus accesses are dropped. */
  function abandon(c: CpuSlot) {
    const core = c.core, k = c.pos - c.oT0;
    const reg = Array.from(c.oRegs);                         // pc a b x y u s dp cc
    let onU = false, pull = false, rti = false;
    const order: number[] = [];
    if (!c.oEntry) {
      const pc0 = reg[0], op0 = c.peek(pc0), page = op0 === 0x10 ? 2 : op0 === 0x11 ? 3 : 1;
      const at = page === 1 ? pc0 : (pc0 + 1) & 0xffff;
      const op = c.peek(at), post = c.peek((at + 1) & 0xffff);
      const bytes = instructionBytes(page, op, post);
      if (bytes) reg[0] = (pc0 + Math.min(k, bytes)) & 0xffff;
      if (isIndexed(page, op) && (post & 0x80) && (post & 0x0f) <= 3 && k >= (page === 1 ? 2 : 3)) {
        const r = [3, 4, 5, 6][(post >> 5) & 3];
        reg[r] = (reg[r] + [1, 2, -1, -2][post & 3]) & 0xffff;
      }
      if (page === 1) {
        onU = op === 0x36 || op === 0x37;
        if (op === 0x35 || op === 0x37) { pull = true; pullOrder(post, order); }
        else if (op === 0x39) { pull = true; pullOrder(0x80, order); }
        else if (op === 0x3b) { pull = true; rti = true; order.push(0); }
      }
    }
    const sp = onU ? 5 : 6, other = onU ? 6 : 5;
    let n = 0;
    for (let i = 0; i < c.oN; i++) {
      if (c.oC[i] > c.pos) break;
      if (c.oW[i]) {                                          // a push
        if (!pull) reg[sp] = (reg[sp] - 1) & 0xffff;
        continue;
      }
      if (!pull || n >= order.length) continue;              // the last read of a pull loads nothing
      const v = c.oV[i], what = order[n++];
      if (what <= 3) reg[[8, 1, 2, 7][what]] = v;
      else {
        const r = what <= 5 ? 3 : what <= 7 ? 4 : what <= 9 ? other : 0;
        reg[r] = (what & 1) === 0 ? (v << 8) | (reg[r] & 0xff) : (reg[r] & 0xff00) | v;
      }
      if (rti && n === 1) pullOrder((v & 0x80) ? 0xfe : 0x80, order);   // RTI: the rest depends on E
      reg[sp] = (reg[sp] + 1) & 0xffff;
    }
    core.pc = reg[0]; core.a = reg[1]; core.b = reg[2]; core.x = reg[3]; core.y = reg[4];
    core.u = reg[5]; core.s = reg[6]; core.dp = reg[7]; core.cc = reg[8];
    core.t = c.pos;
  }
  /** One CPU in a slice: MAME's per-device block of timeslice(). Returns the (maybe earlier) target. */
  function runSlot(c: CpuSlot, target: number): number {
    if (c.suspend !== 0 && !c.eat) return target;
    const delta = target - c.local;
    if (delta < CYC) return target;
    const want = sliceCycles(delta);
    let ran: number;
    if (c.suspend === 0) ran = execCpu(c, want);
    else {
      if (c.core.t > c.pos) abandon(c);                       // held in reset inside an instruction
      ran = want;
      c.pos += want;
      c.core.t = c.pos;
    }
    c.local += ran * CYC;
    if (c.local < target) target = Math.max(c.local, basetime);
    return target;
  }
  function applySuspendChanges() {
    let changed = 0;
    for (const c of slots) {
      changed |= c.suspend ^ c.nextSuspend;
      c.suspend = c.nextSuspend;
      c.eat = c.nextEat;
    }
    if (changed === 0) suspendPending = false;
  }

  // ---- timer callbacks
  function softReset() {
    resets++;
    resetCpu(slots[0]);
    resetCpu(slots[1]);
    // Line changes queued before the reset (this vblank's IRQs) stay queued, as in MAME; the latch's reset queues
    // its own after them.
    latchReset();
    watchdog = WATCHDOG_FRAMES;
    io[0].deviceReset();
    io[1].deviceReset();
  }
  /** The rest of the vblank-begin callback, after the point where MAME draws the frame (and the dumps are taken). */
  function vblankRest() {
    cbTime = 0;
    latchPorts();
    if (--watchdog === 0) arm(T_SOFT_RESET, 0);
    if (mainMask) queueLine(0, ASSERT);
    if (!io[0].reset) arm(T_CHIP0, CHIP_DELAY);
    if (!io[1].reset) arm(T_CHIP1, CHIP_DELAY);
    if (subMask) queueLine(1, ASSERT);
    arm(T_VBL_BEGIN, FRAME);
    arm(T_VBL_END, VBLANK);
  }
  /** Fire every timer due by basetime, in order. Returns true when the vblank-begin timer fired: the frame is done. */
  function executeTimers(): boolean {
    for (;;) {
      const id = headTimer();
      if (id < 0) return false;
      const exp = id === T_SOUND ? soundRel() : tExpire[id];
      if (!(exp <= basetime)) return false;
      if (--budget < 0) throw new Error('the frame does not end: damaged board state');
      cbTime = exp;
      if (id === T_SOUND) {
        soundAbs += SOUND_PERIOD;
        updateSoundRel();
        tSeq[id] = ++seq;
        continue;
      }
      tActive[id] = 0;
      switch (id) {
        case T_VBL_BEGIN:
          return true;
        case T_VBL_END:
          break;
        case T_SCAN0:
          arm(T_SCAN0, exp + FRAME);
          break;
        case T_CHIP0:
          io[0].run(chip0In, chip0Out);
          break;
        case T_CHIP1:
          io[1].run(chip1In, chip1Out);
          break;
        case T_SYNC_MAIN_IRQ: applyLine(0); break;
        case T_SYNC_SUB_IRQ: applyLine(1); break;
        case T_SYNC_SUB_RESET: applyLine(2); break;
        case T_SOFT_RESET: softReset(); break;
      }
    }
  }
  /** MAME's timeslice(): slices until the next timer, then the timers. True at the end of the frame. */
  function timeslice(): boolean {
    for (;;) {
      if (--budget < 0) throw new Error('the frame does not end: damaged board state');
      const head = headExpire();
      if (!(basetime < head)) break;
      let target = basetime + QUANTUM;
      if (head < target) target = head;
      if (suspendPending) applySuspendChanges();
      target = runSlot(slots[0], target);
      target = runSlot(slots[1], target);
      basetime = target;
    }
    return executeTimers();
  }
  /** Move every time to the new frame start (the vblank that just began) and fold the cores' cycle counts into the
   *  totals, so that the numbers stay small. */
  function rebase() {
    basetime -= FRAME;
    for (let i = 0; i < N_TIMERS; i++) if (tActive[i] && i !== T_SOUND) tExpire[i] -= FRAME;
    frameAbs += BigInt(FRAME);
    updateSoundRel();
    for (const c of slots) {
      c.local -= FRAME;
      const k = c.pos;
      c.core.t -= k;
      c.pos = 0;
      c.base += k;
      c.instStart -= k;
      c.instEnd -= k;
      c.oT0 -= k;
      c.oDone -= k;
      for (let i = 0; i < c.oN; i++) c.oC[i] -= k;
    }
  }

  /** Slices and timer callbacks one frame may take. Each slice runs a CPU at least a cycle or reaches the next timer,
   *  and each callback is a timer armed in the frame (at most one per instruction), so a frame takes far fewer than
   *  this (about 150 in the games); only a damaged state that got past restore() could reach it, and runFrame()
   *  then throws instead of never returning. */
  const FRAME_BUDGET = 8 * FRAME_CYCLES;
  function runFrame() {
    if (inFrame) throw new Error('runFrame() during runFrame()');
    inFrame = true;
    budget = FRAME_BUDGET;
    try {
      if (vblankPending) {
        vblankPending = false;
        vblankRest();
        if (executeTimers()) throw new Error('vblank inside a vblank');
      } else if (frames === 0) {
        latchPorts();
      }
      while (!timeslice()) { /* next slice */ }
      // At the start of the next vblank: MAME draws the frame here; the rest of the callback runs next frame.
      rebase();
      vblankPending = true;
      frames++;
    } finally {
      inFrame = false;
    }
  }

  /** A cold start (a power cycle, not a reset): every part of the board's state as createMappyBoard leaves it, so a
   *  reused board equals a new one. The inputs and onSoundWrite are the caller's and stay. */
  function powerOn() {
    io[0].powerOn();
    io[1].powerOn();
    ram.fill(0);
    snd.fill(0);
    ports.fill(0);
    flip = 0;
    soundEnable = 0;
    mux = 0;
    lockout = 0;
    lamps = 0;
    coinCounter = 0;
    resets = 0;
    frames = 0;
    tActive.fill(0);
    tExpire.fill(0);
    tSeq.fill(0);
    seq = 0;
    basetime = 0;
    frameAbs = 0n;
    soundAbs = SOUND_PERIOD;
    updateSoundRel();
    for (const q of queues) q.length = 0;
    vblankPending = false;
    executing = null;
    abortReq = false;
    cbTime = 0;
    for (const c of slots) {
      c.core.load({ ...fresh, t: 0 });
      c.core.reset();
      c.local = 0;
      c.pos = 0;
      c.base = 0;
      c.suspend = 0;
      c.nextSuspend = 0;
      c.eat = false;
      c.nextEat = false;
      c.instStart = c.instEnd = c.instEx = 0;
      c.oN = 0;
    }
    // Timers armed at start-up: the first vblank, the scanline-0 timer (line 0 = 40 lines in), the sound update.
    arm(T_VBL_BEGIN, FRAME);
    arm(T_SCAN0, VBLANK);
    tActive[T_SOUND] = 1;
    tSeq[T_SOUND] = ++seq;
    // Device resets in configuration order: the latch starts with every output high and its reset drops them all,
    // which holds the sub CPU and the I/O chips in reset; the watchdog starts full; the I/O chips clear their RAM.
    latch = 0xff;
    mainMask = 1;
    subMask = 1;
    io[0].setReset(false);
    io[1].setReset(false);
    latchReset();
    watchdog = WATCHDOG_FRAMES;
    io[0].deviceReset();
    io[1].deviceReset();
    suspendPending = true;
  }

  function snapshot(): MappySnapshot {
    if (inFrame) throw new Error('snapshot() during runFrame()');
    // The last timed step's start, end and stopMask matter only while MAME is inside it; otherwise they are 0.
    const inside = (c: CpuSlot) => c.core.t > c.pos;
    return {
      game, version: 1,
      main: slots[0].core.state(),
      sub: slots[1].core.state(),
      sched: slots.map((c) => [c.local, c.pos, c.base, c.suspend, c.nextSuspend, c.eat ? 1 : 0, c.nextEat ? 1 : 0,
        inside(c) ? c.instStart : 0, inside(c) ? c.instEnd : 0, inside(c) ? c.instEx : 0]),
      open: slots.map((c) => !inside(c) ? [] : [c.oT0, c.oLen, c.oDone, c.oCode, c.oEntry ? 1 : 0, ...c.oRegs,
        ...Array.from({ length: c.oN }, (_, i) => [c.oA[i], c.oV[i], c.oW[i], c.oC[i]]).flat()]),
      basetime,
      timers: Array.from({ length: N_TIMERS }, (_, i) => [tActive[i], tExpire[i], tSeq[i]]),
      seq,
      soundAbs: soundAbs.toString(),
      frameAbs: frameAbs.toString(),
      queues: queues.map((q) => q.slice()),
      suspendPending: suspendPending ? 1 : 0,
      vblankPending: vblankPending ? 1 : 0,
      frames,
      ram: b64(ram),
      snd: b64(snd),
      latch, mainMask, subMask, flip, soundEnable, watchdog, resets, mux, lockout, lamps, coinCounter,
      io: [io[0].state(), io[1].state()],
    };
  }

  /** Put a snapshot back. A save comes from storage, so everything is checked before anything changes: each field's
   *  type and range, and the facts that hold at every frame boundary (where snapshot() is taken). A snapshot that
   *  passes runs on as the saved board would have. */
  function restore(s: MappySnapshot) {
    if (inFrame) throw new Error('restore() during runFrame()');
    const bad = () => new Error('damaged snapshot');
    if (!s || typeof s !== 'object') throw new Error('no snapshot');
    if (s.game !== game) throw new Error('snapshot is for ' + String(s.game));
    if (s.version !== 1) throw bad();
    if (!isM6809State(s.main) || !isM6809State(s.sub)) throw bad();
    const ramB = bytesOf(s.ram, 0x2000), sndB = bytesOf(s.snd, 0x400);
    if (!ramB || !sndB) throw bad();
    // Counters, with room to grow: a board restored near a limit can still be saved again.
    if (!isInt(s.frames, 0, COUNT_MAX) || !isInt(s.seq, 0, COUNT_MAX) || !isInt(s.resets, 0, COUNT_MAX)) throw bad();
    // Times. Between frames the slice base is the frame start (0), MAME's frame start lies `frames` whole frames
    // after power-on, and the sound update is due within one period.
    const sa = bigOf(s.soundAbs), fa = bigOf(s.frameAbs);
    if (sa === null || fa === null || fa !== BigInt(s.frames) * BigInt(FRAME) || sa < fa || sa - fa > SOUND_PERIOD) {
      throw bad();
    }
    if (s.basetime !== 0) throw bad();
    if (!isInt(s.suspendPending, 0, 1) || !isInt(s.vblankPending, 0, 1)) throw bad();
    // Before the first frame the vblank callback has not begun; after any frame its second half is still to come.
    if (s.vblankPending !== (s.frames > 0 ? 1 : 0)) throw bad();
    // Timers: [active, expire, insertion number]. An active one (but the sound update, which runs on soundAbs) is due
    // within the coming frame; every one was armed before seq.
    if (!isRows(s.timers, N_TIMERS, 3)) throw bad();
    for (let i = 0; i < N_TIMERS; i++) {
      const [on, exp, sq] = s.timers[i];
      if (!isInt(on, 0, 1) || !isSafe(exp) || !isInt(sq, 0, s.seq)) throw bad();
      if (on === 1 && i !== T_SOUND && !(exp >= 0 && exp <= FRAME)) throw bad();
    }
    // Always armed: the sound update and scanline 0; the vblank too before the first frame (after one, its callback
    // arms it again).
    if (s.timers[T_SOUND][0] !== 1 || s.timers[T_SCAN0][0] !== 1) throw bad();
    if (s.vblankPending === 0 && s.timers[T_VBL_BEGIN][0] !== 1) throw bad();
    // Queued line changes (main IRQ, sub IRQ, sub reset): a line with any has its sync timer armed.
    if (!Array.isArray(s.queues) || s.queues.length !== 3) throw bad();
    for (let q = 0; q < 3; q++) {
      const qu = s.queues[q];
      if (!Array.isArray(qu) || qu.length > QUEUE_MAX) throw bad();
      for (let k = 0; k < qu.length; k++) if (!isInt(qu[k], 0, 1)) throw bad();
      if (qu.length > 0 && s.timers[T_SYNC_MAIN_IRQ + q][0] !== 1) throw bad();
    }
    // The latch, and the outputs the board keeps apart: Q0 sub IRQ mask, Q1 main IRQ mask, Q3 sound enable, Q4 the
    // I/O chips' reset (held while Q4 is 0).
    if (!isInt(s.latch, 0, 255) || !isInt(s.mainMask, 0, 1) || !isInt(s.subMask, 0, 1) || !isInt(s.flip, 0, 1) ||
        !isInt(s.soundEnable, 0, 1) || !isInt(s.watchdog, 1, WATCHDOG_FRAMES) || !isInt(s.mux, 0, 1) ||
        !isInt(s.lockout, 0, 1) || !isInt(s.lamps, 0, 3) || !isInt(s.coinCounter, 0, 1)) throw bad();
    if (s.subMask !== (s.latch & 1) || s.mainMask !== ((s.latch >> 1) & 1) ||
        s.soundEnable !== ((s.latch >> 3) & 1)) throw bad();
    if (!Array.isArray(s.io) || s.io.length !== 2) throw bad();
    for (let k = 0; k < 2; k++) {
      const x = s.io[k];
      if (!isNamcoIoState(x, io[k].kind) || x.reset !== (((s.latch >> 4) & 1) ^ 1)) throw bad();
    }
    // Per CPU: [local time, MAME's cycle (pos), MAME's cycles before it since the CPU's reset, suspend, next suspend,
    // eat, next eat, and the start, end and stopMask of the step MAME is inside]. Between frames pos is 0 and the
    // local time lies within a quantum of the frame start. Only the sub CPU is ever held (in reset), and a held CPU
    // eats its cycles.
    if (!isRows(s.sched, 2, 10)) throw bad();
    for (let i = 0; i < 2; i++) {
      const r = s.sched[i], held = i === 0 ? 0 : SUSPEND_RESET;
      if (!isSafe(r[0]) || Math.abs(r[0]) > QUANTUM || r[1] !== 0 || !isInt(r[2], 0, COUNT_MAX) ||
          (r[3] !== 0 && r[3] !== held) || (r[4] !== 0 && r[4] !== held) || !isInt(r[5], 0, 1) ||
          !isInt(r[6], 0, 1) || (r[3] !== 0 && r[5] !== 1) || (r[4] !== 0 && r[6] !== 1)) throw bad();
    }
    // The step MAME is inside, present exactly when the core is ahead of MAME: start, length, cycle reached (= pos),
    // code fetches, kind (0 an instruction start, 1 an interrupt entry, vector fetch or the rest of a prefix), the 9
    // registers before it, then per data access: address, value, write, core cycle, in order.
    if (!Array.isArray(s.open) || s.open.length !== 2) throw bad();
    for (let i = 0; i < 2; i++) {
      const o = s.open[i], st = i === 0 ? s.main : s.sub, r = s.sched[i];
      if (!Array.isArray(o)) throw bad();
      if (o.length === 0) {
        if (st.t !== 0 || r[7] !== 0 || r[8] !== 0 || r[9] !== 0) throw bad();
        continue;
      }
      const H = 14, n = (o.length - H) / 4;
      if (!(o.length >= H && Number.isInteger(n))) throw bad();
      const [t0, len, done, code, entry] = o;
      if (!isInt(len, 2, 64) || !isInt(t0, 1 - len, -1) || done !== 0 || st.t !== t0 + len || !isInt(code, 0, 8) ||
          code + n > CAP || !isInt(entry, 0, 1) || r[7] !== t0 || r[8] !== t0 + len || !isInt(r[9], 0, 0x7fffffff)) {
        throw bad();
      }
      for (let k = 0; k < 9; k++) if (!isInt(o[5 + k], 0, k === 0 || (k >= 3 && k <= 6) ? 0xffff : 0xff)) throw bad();
      let last = t0 + 1;
      for (let k = H; k < o.length; k += 4) {
        if (!isInt(o[k], 0, 0xffff) || !isInt(o[k + 1], 0, 0xff) || !isInt(o[k + 2], 0, 1) ||
            !isInt(o[k + 3], last, t0 + len)) throw bad();
        last = o[k + 3];
      }
    }

    slots[0].core.load(s.main);
    slots[1].core.load(s.sub);
    for (let i = 0; i < 2; i++) {
      const c = slots[i], r = s.sched[i];
      c.local = r[0]; c.pos = r[1]; c.base = r[2]; c.suspend = r[3]; c.nextSuspend = r[4];
      c.eat = r[5] === 1; c.nextEat = r[6] === 1;
      c.instStart = r[7]; c.instEnd = r[8]; c.instEx = r[9];
      const o = s.open[i];
      c.oN = 0;
      if (o.length > 0) {
        c.oT0 = o[0]; c.oLen = o[1]; c.oDone = o[2]; c.oCode = o[3]; c.oEntry = o[4] === 1;
        c.oRegs.set(o.slice(5, 14));
        c.oN = (o.length - 14) / 4;
        for (let k = 0; k < c.oN; k++) {
          c.oA[k] = o[14 + 4 * k]; c.oV[k] = o[15 + 4 * k]; c.oW[k] = o[16 + 4 * k]; c.oC[k] = o[17 + 4 * k];
        }
      }
    }
    basetime = s.basetime;
    for (let i = 0; i < N_TIMERS; i++) {
      tActive[i] = s.timers[i][0];
      tExpire[i] = s.timers[i][1];
      tSeq[i] = s.timers[i][2];
    }
    seq = s.seq;
    soundAbs = sa;
    frameAbs = fa;
    updateSoundRel();
    for (let q = 0; q < 3; q++) queues[q] = s.queues[q].slice();
    suspendPending = s.suspendPending === 1;
    vblankPending = s.vblankPending === 1;
    frames = s.frames;
    ram.set(ramB);
    snd.set(sndB);
    latch = s.latch; mainMask = s.mainMask; subMask = s.subMask; flip = s.flip; soundEnable = s.soundEnable;
    watchdog = s.watchdog; resets = s.resets; mux = s.mux; lockout = s.lockout; lamps = s.lamps;
    coinCounter = s.coinCounter;
    io[0].load(s.io[0]);
    io[1].load(s.io[1]);
    executing = null;
    abortReq = false;
  }

  powerOn();

  return {
    game, ram, snd, inputs, io, ports,
    main: slots[0].core,
    sub: slots[1].core,
    get latch() { return latch; },
    get mainIrqMask() { return mainMask === 1; },
    get subIrqMask() { return subMask === 1; },
    get soundEnable() { return soundEnable === 1; },
    get flip() { return flip === 1; },
    get watchdog() { return watchdog; },
    get resets() { return resets; },
    get mux() { return mux; },
    get lamps() { return LAMPS[lamps & 3]; },
    get coinLockout() { return lockout === 1; },
    get frames() { return frames; },
    totalCycles: (cpu) => slots[cpu].base + slots[cpu].pos,
    heldInReset: (cpu) => (slots[cpu].suspend & SUSPEND_RESET) !== 0,
    get onSoundWrite() { return onSoundWrite; },
    set onSoundWrite(fn) { onSoundWrite = fn; },
    runFrame, powerOn, snapshot, restore,
    probes,
  };
}
