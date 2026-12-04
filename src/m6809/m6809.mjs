// m6809.mjs: a Motorola MC6809 interpreter for the emulated Super Pac-Man board (two MC6809E at 1.536 MHz).
// Plain JavaScript (ES module), no dependencies, no DOM. MIT licence, like the rest of the project.
//
// Sources: the Motorola MC6809-MC6809E Programming Manual (1981: instruction set, flags, cycle table C-1,
// indexed postbytes table 2-1) for the documented behaviour; MAME 0.289's mc6809 core (src/devices/cpu/m6809,
// BSD-3-Clause, read for facts only) for the cycle-exact bus sequence it uses, for the undocumented opcodes and
// for the places where the manual says "undefined". MAME is the reference the board is checked against (RAM
// lockstep), so where MAME and the real chip are known to differ this core does what MAME does. Those cases, all
// behind undocumented opcodes or behaviour the manual calls undefined (the chip's side as measured by D. Banks):
//   * DAA: V is cleared (chip: V = the new C xor bit 7 of A);
//   * 0x18: 2 cycles (chip: 3);
//   * the page-3 0xC3 group adds U (chip: U | 0xFF00);
//   * HCF: an unmasked interrupt is entered and the count goes on from the handler (chip: only RESET ends it);
//   * a page-2/3 prefix before a byte that is no page-2/3 opcode: the byte is dropped and the next one runs as
//     page 1 (chip: the byte itself runs as page 1, one cycle longer);
//   * SYNC with a line already active takes 3 cycles (manual: at least 4);
//   * store-immediate (0x87, 0xC7, 0x8F, 0xCF and their page-2/3 forms): N and Z from the register, V cleared
//     (chip: they depend on the previous instruction);
//   * the undefined indexed postbytes use MAME's addresses and cycles.
//
// The MC6809E differs from the MC6809 only in its bus timing pins (external E/Q clocks, LIC, AVMA, BUSY, TSC).
// Bus timing below the instruction level is not modelled, so this core serves both.
//
// What it implements
//   * every opcode of page 1, page 2 (0x10) and page 3 (0x11), documented and undocumented, all addressing modes
//     (inherent, immediate, direct, extended, relative 8/16, indexed with every postbyte form);
//   * the condition codes E F H I N Z V C as on the chip; the manual's "undefined" H (ASL, ASR, CMP, NEG, SBC,
//     SUB) is left unchanged, as on the chip and in MAME;
//   * cycles per instruction as Table C-1 (with MAME's counts for the undocumented opcodes and for SYNC), the
//     extra cycles of each indexed postbyte form, +1 for a taken page-2 long branch, +1 per byte pushed or pulled
//     by PSHS/PSHU/PULS/PULU, 6 or 15 for RTI depending on E;
//   * NMI (edge triggered, ignored until S has been loaded since reset), FIRQ and IRQ (level, masked by F and I),
//     19/10/19 cycles to enter, priority NMI > FIRQ > IRQ, taken between instructions; SWI/SWI2/SWI3; RESET;
//     SYNC (waits for any interrupt line, masked or not) and CWAI (stacks the entire state first, then waits);
//   * the real bus reads that MAME makes besides operand fetches: CLR reads its operand before writing 0, PSHS/PSHU
//     read the stack pointer's address once before pushing, and every pull (PULS/PULU/RTS/RTI) ends with one read
//     at the final stack address. The other "dead" cycles (MAME reads PC+n or 0xFFFF) are counted but not put on
//     the bus: on this board those addresses are ROM, where a read changes nothing.
//
// Interface
//   const cpu = createM6809({ read(addr), write(addr, value) }, { strict, trace, code })
//   cpu.step()        one instruction, or one interrupt entry, or one cycle of a SYNC/CWAI wait; returns its cycles
//                     (always at least 1, so `while (cpu.t < end) cpu.step()` always ends)
//   cpu.run(tEnd)     step while cpu.t < tEnd; a wait that nothing can end jumps straight to tEnd
//   cpu.runFit(tEnd)  run(), but only steps that surely end by tEnd (the bound comes from the opcode, read from
//                     opts.code = { mem, base }: memory at base.. that reads as the bus would, without side effects;
//                     inside runFit its code fetches there read it directly); it returns before a step that might end
//                     later, or whose opcode lies outside opts.code. The inputs must not change while it runs. A spin
//                     loop that reads only opts.code and opts.ram (RAM that only this CPU's writes change meanwhile)
//                     and whose turn changed no register has its turns up to near tEnd counted at once
//   cpu.runBp(tEnd, bp), cpu.runUntil(tEnd, pcSet)   run(), but stop before the instruction at bp (or at an
//                     address in pcSet) starts, as the Z80 core's methods of the same names do
//   cpu.irq(level), cpu.firq(level)   level inputs; cpu.nmi(level) arms an NMI on a rising edge
//   cpu.reset()       the /RESET input: the next step() fetches the reset vector (4 cycles)
//   cpu.state() / cpu.load(obj)       every register and latch as plain numbers and booleans; load() checks the
//                     object first (isM6809State) and throws, changing nothing, when it is not a valid state
//   cpu.setTrace(fn)  fn(pc) before each instruction's opcode fetch; null turns it off (one test per step)
//   cpu.undoc         counts of undocumented opcode and postbyte uses by kind; opts.strict throws on the first one
//   plus property accessors: a b d dp cc x y u s pc t ic (instructions started), and read-only wait, idle,
//   irqLine, firqLine, nmiLine.
//
// Design: one closure holds every register as a local variable (fast in V8). exec() sends opcodes to three
// groups: the read-modify-write group (0x00-0x0F, 0x40-0x7F), the accumulator/memory group (0x80-0xFF) and the
// rest (0x10-0x3F) in one switch. Pages 2 and 3 are their own small switches. Cycles come from the three tables
// below; the code adds only what depends on data (postbyte, push/pull mask, taken long branch, RTI's E).
// step() allocates nothing.

export const CC_C = 0x01, CC_V = 0x02, CC_Z = 0x04, CC_N = 0x08, CC_I = 0x10, CC_H = 0x20, CC_F = 0x40, CC_E = 0x80;
export const VEC_SWI3 = 0xfff2, VEC_SWI2 = 0xfff4, VEC_FIRQ = 0xfff6, VEC_IRQ = 0xfff8, VEC_SWI = 0xfffa,
  VEC_NMI = 0xfffc, VEC_RESET = 0xfffe;

/** Cycles to enter each hardware interrupt and to come out of reset, including the vector fetch. */
export const CYC_NMI = 19, CYC_IRQ = 19, CYC_FIRQ = 10, CYC_RESET = 4;

// ---- cycle tables
// Page 1: Table C-1 of the programming manual. Indexed entries are the "n+" base (the ,R form); indexed() adds the
// postbyte's extra cycles. The 0x10/0x11 prefixes cost nothing here: the page tables hold the full count.
// Data-dependent extras are added by the code: PSHS/PULS/PSHU/PULU +1 per byte, RTI +9 when E is set, SYNC +1 when
// it ends, CWAI +4 when it fetches the interrupt vector (the manual's 20). Undocumented opcodes use MAME's counts:
// 0x14/0x15/0xCD (HCF) 1 and then 1 per cycle, 0x18 2, 0x38 4, 0x3E 19, 0x87/0xC7 2, 0x8F/0xCF 3.
const CYC1 = Uint8Array.from([
  //0  1  2  3  4  5  6  7  8  9  A  B  C  D  E  F
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 3, 6,       // 0x  direct: NEG .. CLR, JMP 3
  0, 0, 2, 2, 1, 1, 5, 9, 2, 2, 3, 2, 3, 2, 8, 6,       // 1x  prefixes, NOP, SYNC, HCF, LBRA, LBSR, X18, DAA, ORCC, NOP, ANDCC, SEX, EXG, TFR
  3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,       // 2x  short branches
  4, 4, 4, 4, 5, 5, 5, 5, 4, 5, 3, 6, 16, 11, 19, 19,   // 3x  LEAX LEAY LEAS LEAU PSHS PULS PSHU PULU XANDCC RTS ABX RTI CWAI MUL XRES SWI
  2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,       // 4x  A inherent
  2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,       // 5x  B inherent
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 3, 6,       // 6x  indexed: NEG .. CLR, JMP 3
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 4, 7,       // 7x  extended: NEG .. CLR, JMP 4
  2, 2, 2, 4, 2, 2, 2, 2, 2, 2, 2, 2, 4, 7, 3, 3,       // 8x  A immediate, SUBD 4, CMPX 4, BSR 7, LDX 3, XSTX 3
  4, 4, 4, 6, 4, 4, 4, 4, 4, 4, 4, 4, 6, 7, 5, 5,       // 9x  A direct, SUBD 6, CMPX 6, JSR 7, LDX 5, STX 5
  4, 4, 4, 6, 4, 4, 4, 4, 4, 4, 4, 4, 6, 7, 5, 5,       // Ax  A indexed
  5, 5, 5, 7, 5, 5, 5, 5, 5, 5, 5, 5, 7, 8, 6, 6,       // Bx  A extended
  2, 2, 2, 4, 2, 2, 2, 2, 2, 2, 2, 2, 3, 1, 3, 3,       // Cx  B immediate, ADDD 4, LDD 3, HCF, LDU 3, XSTU 3
  4, 4, 4, 6, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5,       // Dx  B direct, ADDD 6, LDD STD LDU STU 5
  4, 4, 4, 6, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5,       // Ex  B indexed
  5, 5, 5, 7, 5, 5, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6]);     // Fx  B extended

// Pages 2 and 3: the full count including the prefix byte (Table C-1: e.g. CMPD #, 5; LDS ext, 7; SWI2, 20). A taken
// long branch adds 1. A further 0x10/0x11 costs 1 more. Any other second byte costs 2 (prefix and that byte) and the
// next byte then runs as a page-1 opcode with its own count (MAME's behaviour, see exec2).
function pageTable(entries) {
  const tab = new Uint8Array(256).fill(2);
  for (const [op, n] of entries) tab[op] = n;
  return tab;
}
const CYC2 = pageTable([
  [0x10, 1], [0x11, 1],
  [0x20, 5], [0x21, 5], [0x22, 5], [0x23, 5], [0x24, 5], [0x25, 5], [0x26, 5], [0x27, 5],
  [0x28, 5], [0x29, 5], [0x2a, 5], [0x2b, 5], [0x2c, 5], [0x2d, 5], [0x2e, 5], [0x2f, 5],
  [0x3e, 20], [0x3f, 20],
  [0x83, 5], [0x87, 3], [0x8c, 5], [0x8e, 4], [0x8f, 4],
  [0x93, 7], [0x9c, 7], [0x9e, 6], [0x9f, 6],
  [0xa3, 7], [0xac, 7], [0xae, 6], [0xaf, 6],
  [0xb3, 8], [0xbc, 8], [0xbe, 7], [0xbf, 7],
  [0xc3, 5], [0xc7, 3], [0xce, 4], [0xcf, 4],
  [0xd3, 7], [0xde, 6], [0xdf, 6],
  [0xe3, 7], [0xee, 6], [0xef, 6],
  [0xf3, 8], [0xfe, 7], [0xff, 7],
]);
const CYC3 = pageTable([
  [0x10, 1], [0x11, 1],
  [0x3e, 20], [0x3f, 20],
  [0x83, 5], [0x87, 3], [0x8c, 5], [0x8f, 4],
  [0x93, 7], [0x9c, 7],
  [0xa3, 7], [0xac, 7],
  [0xb3, 8], [0xbc, 8],
  [0xc3, 5], [0xc7, 3], [0xcf, 4],
  [0xd3, 7], [0xe3, 7], [0xf3, 8],
]);
/** Bytes moved by a PSH/PUL postbyte: PC, U/S, Y, X are 2 bytes each, DP, B, A, CC 1 byte each. */
const STACK_BYTES = new Uint8Array(256);
for (let m = 0; m < 256; m++) {
  let n = 0;
  for (let k = 0; k < 8; k++) if (m & (1 << k)) n += k < 4 ? 1 : 2;
  STACK_BYTES[m] = n;
}
export const TABLES = { CYC1, CYC2, CYC3, STACK_BYTES };

// The most cycles one step can take for each opcode of page 1, 2 and 3, over every postbyte and register state: the
// table's count plus the extras the code adds (an indexed postbyte with indirection up to 8, a push or pull of every
// register 12, RTI with E set 9, SYNC with a line active 1, CWAI with an interrupt pending 4, a taken long branch 1).
const MAX1 = new Uint8Array(256), MAX2 = new Uint8Array(256), MAX3 = new Uint8Array(256);
for (let op = 0; op < 256; op++) {
  const hi = op & 0xf0, idx = hi === 0xa0 || hi === 0xe0;
  MAX1[op] = CYC1[op] + (idx || hi === 0x60 || (op >= 0x30 && op <= 0x33) ? 8 : 0) +
    (op >= 0x34 && op <= 0x37 ? 12 : 0) + (op === 0x3b ? 9 : 0) + (op === 0x13 ? 1 : 0) + (op === 0x3c ? 4 : 0);
  MAX2[op] = CYC2[op] + (idx ? 8 : 0) + (op >= 0x20 && op <= 0x2f ? 1 : 0);
  MAX3[op] = CYC3[op] + (idx ? 8 : 0);
}
/** The longest step: CWAI with an interrupt pending, SWI2 and SWI3 (20 cycles). */
const MAX_STEP = 20;
/** Page-1 opcodes a spin loop may hold (runFit): each changes registers only, in a fixed number of cycles, and reads
 *  at most one byte, at an address its bytes give. 1: short branches and NOP (no read); 2: a read at a direct address
 *  (8-bit loads, compares, tests and arithmetic, TST); 3: the same at an extended address. */
const SPIN = new Uint8Array(256);
for (let op = 0x20; op <= 0x2f; op++) SPIN[op] = 1;
SPIN[0x12] = 1;
for (const lo of [0x0, 0x1, 0x2, 0x4, 0x5, 0x6, 0x8, 0x9, 0xa, 0xb]) {
  SPIN[0x90 | lo] = 2; SPIN[0xd0 | lo] = 2; SPIN[0xb0 | lo] = 3; SPIN[0xf0 | lo] = 3;
}
SPIN[0x0d] = 2; SPIN[0x7d] = 3;

/** Kinds counted in cpu.undoc. Created up front so counting never changes the object's shape. */
const UNDOC_KINDS = [
  'NEG alias',      // 0x01 0x41 0x51 0x61 0x71: bit 0 of the opcode is ignored
  'LSR alias',      // 0x05 0x45 0x55 0x65 0x75
  'NOP alias',      // 0x1B
  'XNC',            // 0x02 0x42 0x52 0x62 0x72: NEG when C=0, COM when C=1
  'XDEC',           // 0x0B 0x4B 0x5B 0x6B 0x7B: DEC that sets C when the operand was not 0
  'XCLR',           // 0x4E 0x5E: CLR that keeps C
  'X18',            // 0x18
  'XANDCC',         // 0x38: a 4-cycle ANDCC
  'XRES',           // 0x3E: SWI through the reset vector, E not set
  'HCF',            // 0x14 0x15 0xCD: the address-counting test mode, until reset
  'XST',            // store immediate: 0x87 0xC7 0x8F 0xCF and the page 2/3 forms
  'XLBRA',          // 0x10 0x20: LBRA in 6 cycles
  'XSWI2',          // 0x10 0x3E
  'XFIRQ',          // 0x11 0x3E
  'XADD',           // 0x10/0x11 0xC3 0xD3 0xE3 0xF3: ADDD/ADDU flags without the result
  'extra prefix',   // 0x10 or 0x11 after a prefix
  'page fallback',  // a prefix followed by a byte that is not a page 2/3 opcode
  'indexed postbyte', // the undefined postbytes (x7, xA, xE, [,R+], [,-R], non-indirect x1111, [n] with RR != 0)
];

const sex8 = (v) => (v & 0x80 ? v - 0x100 : v);
const isInt = (v, lo, hi) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const isBool = (v) => typeof v === 'boolean';
const REGS8 = ['a', 'b', 'dp', 'cc'];
const REGS16 = ['x', 'y', 'u', 's', 'pc'];
const FLAGS = ['irqLine', 'firqLine', 'nmiLine', 'nmiPending', 'nmiArmed', 'freeRun', 'resetPending'];

/** True when s is a complete, in-range M6809 state (what state() returns). */
export function isM6809State(s) {
  if (!s || typeof s !== 'object') return false;
  return REGS8.every((k) => isInt(s[k], 0, 0xff)) &&
    REGS16.every((k) => isInt(s[k], 0, 0xffff)) &&
    FLAGS.every((k) => isBool(s[k])) &&
    isInt(s.wait, 0, 2) && isInt(s.chain, 0, 3) &&
    typeof s.t === 'number' && Number.isSafeInteger(s.t) && s.t >= 0;
}

export function createM6809(bus, opts = {}) {
  const rd = bus.read, wr = bus.write;
  const strict = !!opts.strict;
  let trace = typeof opts.trace === 'function' ? opts.trace : null;
  // opts.code: memory that reads as the bus would, without side effects (ROM). runFit() reads its code from there.
  const code = opts.code ? opts.code.mem : null;
  const codeBase = code ? opts.code.base : 0;
  const codeLen = code ? Math.min(code.length, 0x10000 - codeBase) : 0;
  // opts.ram: memory that reads as the bus would, without side effects, and that only this CPU's own writes change
  // while runFit() runs. A spin loop may read it (runFit).
  const ramMem = opts.ram ? opts.ram.mem : null;
  const ramBase = ramMem ? opts.ram.base : 0;
  const ramLen = ramMem ? Math.min(ramMem.length, 0x10000 - ramBase) : 0;
  /** Inside runFit(): code fetches in the code window read it directly. */
  let fetchFast = false;

  // ---- registers (power-on: all zero; reset() below then sets I, F and DP = 0 as the chip's reset does)
  let a = 0, b = 0, dp = 0, cc = 0, x = 0, y = 0, u = 0, s = 0, pc = 0;
  // ---- inputs and internal latches
  let irqLine = false, firqLine = false, nmiLine = false;
  let nmiPending = false;     // an NMI edge was latched and waits to be taken
  let nmiArmed = false;       // S has been loaded since reset (LDS, LEAS, TFR r,S); NMI edges before that are ignored
  let wait = 0;               // 0 running, 1 waiting in SYNC, 2 waiting in CWAI (entire state already stacked)
  let chain = 0;              // a prefixed opcode continues at the next step: 1 page 1, 2 page 2, 3 page 3
  let freeRun = false;        // HCF: every cycle reads the next address, until reset
  let resetPending = false;   // the reset vector fetch comes at the next step
  let t = 0;                  // cycles since power-on (exact integer up to 2^53)
  let ic = 0;                 // instructions started (statistics only; a prefixed opcode counts once)

  const undoc = Object.create(null);
  for (const k of UNDOC_KINDS) undoc[k] = 0;
  function note(kind) {
    undoc[kind]++;
    if (strict) throw new Error('m6809: undocumented ' + kind + ' at pc ' + pc.toString(16).padStart(4, '0'));
  }

  // ---- bus helpers
  const rdpc = () => {
    const k = pc - codeBase;
    const v = fetchFast && k >= 0 && k < codeLen ? code[k] : rd(pc);
    pc = (pc + 1) & 0xffff;
    return v;
  };
  const rdpc16 = () => { const hi = rdpc(); return (hi << 8) | rdpc(); };
  const rd16 = (ad) => (rd(ad) << 8) | rd((ad + 1) & 0xffff);
  const wr16 = (ad, v) => { wr(ad, v >> 8); wr((ad + 1) & 0xffff, v & 0xff); };
  /** JSR/BSR/LBSR: PC low byte first, then high, onto S. */
  function pushPc() {
    s = (s - 1) & 0xffff; wr(s, pc & 0xff);
    s = (s - 1) & 0xffff; wr(s, pc >> 8);
  }

  // PSHS/PSHU order: PC, U or S, Y, X, DP, B, A, CC (so CC ends at the lowest address). Cycles are the caller's.
  function pushRegs(mask, onU) {
    let sp = onU ? u : s;
    if (mask & 0x80) { sp = (sp - 1) & 0xffff; wr(sp, pc & 0xff); sp = (sp - 1) & 0xffff; wr(sp, pc >> 8); }
    if (mask & 0x40) {
      const r = onU ? s : u;
      sp = (sp - 1) & 0xffff; wr(sp, r & 0xff); sp = (sp - 1) & 0xffff; wr(sp, r >> 8);
    }
    if (mask & 0x20) { sp = (sp - 1) & 0xffff; wr(sp, y & 0xff); sp = (sp - 1) & 0xffff; wr(sp, y >> 8); }
    if (mask & 0x10) { sp = (sp - 1) & 0xffff; wr(sp, x & 0xff); sp = (sp - 1) & 0xffff; wr(sp, x >> 8); }
    if (mask & 0x08) { sp = (sp - 1) & 0xffff; wr(sp, dp); }
    if (mask & 0x04) { sp = (sp - 1) & 0xffff; wr(sp, b); }
    if (mask & 0x02) { sp = (sp - 1) & 0xffff; wr(sp, a); }
    if (mask & 0x01) { sp = (sp - 1) & 0xffff; wr(sp, cc); }
    if (onU) u = sp; else s = sp;
  }
  // PULS/PULU order: CC, A, B, DP, X, Y, U or S, PC; then one read at the final stack address (a dead cycle that
  // the chip puts on the bus).
  function pullRegs(mask, onU) {
    let sp = onU ? u : s;
    if (mask & 0x01) { cc = rd(sp); sp = (sp + 1) & 0xffff; }
    if (mask & 0x02) { a = rd(sp); sp = (sp + 1) & 0xffff; }
    if (mask & 0x04) { b = rd(sp); sp = (sp + 1) & 0xffff; }
    if (mask & 0x08) { dp = rd(sp); sp = (sp + 1) & 0xffff; }
    if (mask & 0x10) { x = rd16(sp); sp = (sp + 2) & 0xffff; }
    if (mask & 0x20) { y = rd16(sp); sp = (sp + 2) & 0xffff; }
    if (mask & 0x40) {
      const r = rd16(sp); sp = (sp + 2) & 0xffff;
      if (onU) s = r; else u = r;
    }
    if (mask & 0x80) { pc = rd16(sp); sp = (sp + 2) & 0xffff; }
    rd(sp);
    if (onU) u = sp; else s = sp;
  }

  // ---- flags
  /** N and Z from an 8-bit value, V cleared (loads, stores, AND/OR/EOR/BIT, TST). */
  const nz8 = (v) => { cc = (cc & ~(CC_N | CC_Z | CC_V)) | (v & 0x80 ? CC_N : 0) | (v === 0 ? CC_Z : 0); };
  const nz16 = (v) => { cc = (cc & ~(CC_N | CC_Z | CC_V)) | (v & 0x8000 ? CC_N : 0) | (v === 0 ? CC_Z : 0); };
  /** r + m + c: H N Z V C. */
  function add8(r, m, c) {
    const res = r + m + c, v = res & 0xff;
    cc = (cc & ~(CC_H | CC_N | CC_Z | CC_V | CC_C)) |
      ((r ^ m ^ res) & 0x10 ? CC_H : 0) | (v & 0x80 ? CC_N : 0) | (v === 0 ? CC_Z : 0) |
      ((r ^ res) & (m ^ res) & 0x80 ? CC_V : 0) | (res & 0x100 ? CC_C : 0);
    return v;
  }
  /** r - m - c: N Z V C (C is the borrow); H unchanged. */
  function sub8(r, m, c) {
    const res = r - m - c, v = res & 0xff;
    cc = (cc & ~(CC_N | CC_Z | CC_V | CC_C)) |
      (v & 0x80 ? CC_N : 0) | (v === 0 ? CC_Z : 0) |
      ((r ^ m) & (r ^ res) & 0x80 ? CC_V : 0) | (res & 0x100 ? CC_C : 0);
    return v;
  }
  function add16(r, m) {
    const res = r + m, v = res & 0xffff;
    cc = (cc & ~(CC_N | CC_Z | CC_V | CC_C)) |
      (v & 0x8000 ? CC_N : 0) | (v === 0 ? CC_Z : 0) |
      ((r ^ res) & (m ^ res) & 0x8000 ? CC_V : 0) | (res & 0x10000 ? CC_C : 0);
    return v;
  }
  function sub16(r, m) {
    const res = r - m, v = res & 0xffff;
    cc = (cc & ~(CC_N | CC_Z | CC_V | CC_C)) |
      (v & 0x8000 ? CC_N : 0) | (v === 0 ? CC_Z : 0) |
      ((r ^ m) & (r ^ res) & 0x8000 ? CC_V : 0) | (res & 0x10000 ? CC_C : 0);
    return v;
  }

  // The read-modify-write operations, k = low nibble of the opcode. CLR here is the documented one (C cleared).
  function rmw(k, v) {
    let res;
    switch (k) {
      case 0x1: note('NEG alias'); return sub8(0, v, 0);
      case 0x0: return sub8(0, v, 0);                                   // NEG: C set unless v was 0
      case 0x2: note('XNC'); if (cc & CC_C) return rmw(0x3, v); return sub8(0, v, 0);
      case 0x3: res = v ^ 0xff; nz8(res); cc |= CC_C; return res;       // COM: V cleared, C set
      case 0x5: note('LSR alias');                                      // falls through
      case 0x4:                                                         // LSR: N cleared, V kept
        res = v >> 1; cc = (cc & ~(CC_N | CC_Z | CC_C)) | (res === 0 ? CC_Z : 0) | (v & 1); return res;
      case 0x6:                                                         // ROR: C into bit 7, V kept
        res = (v >> 1) | ((cc & CC_C) << 7);
        cc = (cc & ~(CC_N | CC_Z | CC_C)) | (res & 0x80 ? CC_N : 0) | (res === 0 ? CC_Z : 0) | (v & 1); return res;
      case 0x7:                                                         // ASR: bit 7 kept, V kept
        res = (v >> 1) | (v & 0x80);
        cc = (cc & ~(CC_N | CC_Z | CC_C)) | (res & 0x80 ? CC_N : 0) | (res === 0 ? CC_Z : 0) | (v & 1); return res;
      case 0x8:                                                         // ASL: V = bit 7 xor bit 6
        res = (v << 1) & 0xff;
        cc = (cc & ~(CC_N | CC_Z | CC_V | CC_C)) | (res & 0x80 ? CC_N : 0) | (res === 0 ? CC_Z : 0) |
          (((v >> 7) ^ (v >> 6)) & 1 ? CC_V : 0) | (v >> 7);
        return res;
      case 0x9:                                                         // ROL: C into bit 0, V = bit 7 xor bit 6
        res = ((v << 1) & 0xff) | (cc & CC_C);
        cc = (cc & ~(CC_N | CC_Z | CC_V | CC_C)) | (res & 0x80 ? CC_N : 0) | (res === 0 ? CC_Z : 0) |
          (((v >> 7) ^ (v >> 6)) & 1 ? CC_V : 0) | (v >> 7);
        return res;
      case 0xb:                                                         // XDEC: DEC, and C = (v != 0)
        note('XDEC'); cc = (cc & ~CC_C) | (v !== 0 ? CC_C : 0);         // falls through
      case 0xa:                                                         // DEC: V when v was 0x80, C kept
        res = (v - 1) & 0xff;
        cc = (cc & ~(CC_N | CC_Z | CC_V)) | (res & 0x80 ? CC_N : 0) | (res === 0 ? CC_Z : 0) | (v === 0x80 ? CC_V : 0);
        return res;
      case 0xc:                                                         // INC: V when v was 0x7F, C kept
        res = (v + 1) & 0xff;
        cc = (cc & ~(CC_N | CC_Z | CC_V)) | (res & 0x80 ? CC_N : 0) | (res === 0 ? CC_Z : 0) | (v === 0x7f ? CC_V : 0);
        return res;
      default:                                                          // 0xF CLR (TST 0xD and JMP 0xE: callers)
        cc = (cc & ~(CC_N | CC_V | CC_C)) | CC_Z; return 0;
    }
  }

  // ---- branch conditions, k = low nibble of the opcode (BRA BRN BHI BLS BCC BCS BNE BEQ BVC BVS BPL BMI BGE BLT
  // BGT BLE)
  function cond(k) {
    switch (k) {
      case 0x0: return true;
      case 0x1: return false;
      case 0x2: return (cc & (CC_Z | CC_C)) === 0;
      case 0x3: return (cc & (CC_Z | CC_C)) !== 0;
      case 0x4: return (cc & CC_C) === 0;
      case 0x5: return (cc & CC_C) !== 0;
      case 0x6: return (cc & CC_Z) === 0;
      case 0x7: return (cc & CC_Z) !== 0;
      case 0x8: return (cc & CC_V) === 0;
      case 0x9: return (cc & CC_V) !== 0;
      case 0xa: return (cc & CC_N) === 0;
      case 0xb: return (cc & CC_N) !== 0;
      case 0xc: return (((cc >> 3) ^ (cc >> 1)) & 1) === 0;                         // N == V
      case 0xd: return (((cc >> 3) ^ (cc >> 1)) & 1) !== 0;                         // N != V
      case 0xe: return (((cc >> 3) ^ (cc >> 1)) & 1) === 0 && (cc & CC_Z) === 0;
      default: return (((cc >> 3) ^ (cc >> 1)) & 1) !== 0 || (cc & CC_Z) !== 0;
    }
  }

  // ---- addressing modes (their base cycles are in the tables)
  const direct = () => (dp << 8) | rdpc();
  const extended = () => rdpc16();
  function setIndexReg(rr, v) {
    switch (rr) { case 0x00: x = v; break; case 0x20: y = v; break; case 0x40: u = v; break; default: s = v; }
  }
  /** Reads the postbyte (and any offset), updates an auto-incremented/decremented register, adds the postbyte's
   *  extra cycles (Table 2-1 / C-1 "+" counts) and returns the effective address. */
  function indexed() {
    const post = rdpc();
    const rr = post & 0x60;
    let r = rr === 0x00 ? x : rr === 0x20 ? y : rr === 0x40 ? u : s;
    if ((post & 0x80) === 0) {                                          // 5-bit offset, -16..15: +1
      t += 1;
      return (r + (post & 0x0f) - (post & 0x10)) & 0xffff;
    }
    let ea;
    switch (post & 0x0f) {
      case 0x0: ea = r; setIndexReg(rr, (r + 1) & 0xffff); t += 2; break;        // ,R+    +2
      case 0x1: ea = r; setIndexReg(rr, (r + 2) & 0xffff); t += 3; break;        // ,R++   +3
      case 0x2: ea = (r - 1) & 0xffff; setIndexReg(rr, ea); t += 2; break;       // ,-R    +2
      case 0x3: ea = (r - 2) & 0xffff; setIndexReg(rr, ea); t += 3; break;       // ,--R   +3
      case 0x4: ea = r; break;                                                   // ,R     +0
      case 0x5: ea = r + sex8(b); t += 1; break;                                 // B,R    +1
      case 0x6: ea = r + sex8(a); t += 1; break;                                 // A,R    +1
      case 0x8: ea = r + sex8(rdpc()); t += 1; break;                            // n8,R   +1
      case 0x9: ea = r + rdpc16(); t += 4; break;                                // n16,R  +4
      case 0xb: ea = r + ((a << 8) | b); t += 4; break;                          // D,R    +4
      case 0xc: { const o = sex8(rdpc()); ea = pc + o; t += 1; break; }          // n8,PCR +1 (PC after the offset)
      case 0xd: { const o = rdpc16(); ea = pc + o; t += 5; break; }              // n16,PCR +5
      case 0xf: ea = rdpc16(); t += 2; break;                                    // [n16]: +2, +3 indirect below
      default: ea = 0; t -= 1; break;                                            // x7 xA xE: address 0, postbyte only
    }
    if ((post & 0x0f) === 0x7 || (post & 0x0f) === 0xa || (post & 0x0f) === 0xe ||
        (post & 0x1d) === 0x10 || ((post & 0x0f) === 0xf && (post & 0x70) !== 0x10)) {
      note('indexed postbyte');
    }
    ea &= 0xffff;
    if (post & 0x10) { ea = rd16(ea); t += 3; }                                   // indirect: +3
    return ea;
  }
  /** Effective address for the 0x80-0xFF group's mode (1 direct, 2 indexed, 3 extended). */
  const eaOf = (mode) => (mode === 1 ? direct() : mode === 2 ? indexed() : extended());

  // ---- TFR/EXG register codes: 0 D, 1 X, 2 Y, 3 U, 4 S, 5 PC, 8 A, 9 B, 10 CC, 11 DP; other codes read 0xFFFF
  // and ignore writes. An 8-bit register read into a 16-bit one reads as 0xFF00 | r; CC and DP read as both bytes
  // when an EXG starts with an 8-bit register or in TFR (MAME read_tfr_exg_816_register / read_exg_168_register).
  function regRead(k, both) {
    switch (k) {
      case 0: return (a << 8) | b;
      case 1: return x; case 2: return y; case 3: return u; case 4: return s; case 5: return pc;
      case 8: return 0xff00 | a;
      case 9: return 0xff00 | b;
      case 10: return both ? (cc << 8) | cc : 0xff00 | cc;
      case 11: return both ? (dp << 8) | dp : 0xff00 | dp;
      default: return 0xffff;
    }
  }
  function regWrite(k, v) {
    switch (k) {
      case 0: a = v >> 8; b = v & 0xff; break;
      case 1: x = v; break; case 2: y = v; break; case 3: u = v; break; case 4: s = v; break; case 5: pc = v; break;
      case 8: a = v & 0xff; break; case 9: b = v & 0xff; break;
      case 10: cc = v & 0xff; break; case 11: dp = v & 0xff; break;
      default: break;
    }
  }

  // ---- interrupts
  /** The vector of the interrupt that would be taken now, or 0. */
  function pendingVector() {
    if (nmiPending) return VEC_NMI;
    if (firqLine && !(cc & CC_F)) return VEC_FIRQ;
    if (irqLine && !(cc & CC_I)) return VEC_IRQ;
    return 0;
  }
  /** Hardware interrupt entry between instructions (NMI and IRQ 19 cycles, FIRQ 10). */
  function enterInterrupt(vec) {
    if (vec === VEC_FIRQ) {
      t += CYC_FIRQ;
      cc &= ~CC_E;
      pushRegs(0x81, false);
      cc |= CC_I | CC_F;
    } else {
      t += vec === VEC_NMI ? CYC_NMI : CYC_IRQ;
      if (vec === VEC_NMI) nmiPending = false;
      cc |= CC_E;
      pushRegs(0xff, false);
      cc |= vec === VEC_NMI ? CC_I | CC_F : CC_I;
    }
    pc = rd16(vec);
  }
  /** The end of a CWAI wait: the state is already stacked with E set; mask and fetch the vector (4 cycles). */
  function cwaiVector(vec) {
    t += 4;
    wait = 0;
    if (vec === VEC_NMI) nmiPending = false;
    cc |= vec === VEC_IRQ ? CC_I : CC_I | CC_F;
    pc = rd16(vec);
  }
  /** SWI, SWI2, SWI3 and the undocumented XRES/XSWI2/XFIRQ: stack everything, then the vector. */
  function softwareInterrupt(vec, setE, mask) {
    if (setE) cc |= CC_E;
    pushRegs(0xff, false);
    cc |= mask;
    pc = rd16(vec);
  }

  // ---- page 1
  function exec(op) {
    t += CYC1[op];
    if (op >= 0x80) { execAccumulator(op); return; }
    if (op < 0x10 || op >= 0x40) { execRmw(op); return; }
    let v;
    switch (op) {
      case 0x10: exec2(rdpc()); break;
      case 0x11: exec3(rdpc()); break;
      case 0x12: break;                                                 // NOP
      case 0x13:                                                        // SYNC: wait for any interrupt line
        if (nmiPending || firqLine || irqLine) t += 1;                  // one already active: 1 cycle, go on
        else wait = 1;
        break;
      case 0x14: case 0x15: note('HCF'); freeRun = true; break;
      case 0x16: v = rdpc16(); pc = (pc + v) & 0xffff; break;           // LBRA
      case 0x17: v = rdpc16(); pushPc(); pc = (pc + v) & 0xffff; break; // LBSR
      case 0x18:                                                        // X18: reads the next byte, PC stays
        note('X18'); v = rd(pc);
        cc = (((cc & v) << 1) & 0xff) | ((cc & CC_Z) >> 1);
        break;
      case 0x19: daa(); break;
      case 0x1a: cc |= rdpc(); break;                                   // ORCC
      case 0x1b: note('NOP alias'); break;
      case 0x1c: cc &= rdpc(); break;                                   // ANDCC
      case 0x1d:                                                        // SEX: N Z from D, V unchanged
        a = b & 0x80 ? 0xff : 0x00;
        cc = (cc & ~(CC_N | CC_Z)) | (b & 0x80 ? CC_N : 0) | (b === 0 ? CC_Z : 0);
        break;
      case 0x1e: {                                                      // EXG
        const post = rdpc(), hi = post >> 4, lo = post & 0x0f;
        const both = (post & 0x80) !== 0;
        const r1 = regRead(hi, both), r2 = regRead(lo, both);
        regWrite(lo, r1);
        regWrite(hi, r2);
        break;
      }
      case 0x1f: {                                                      // TFR
        const post = rdpc();
        regWrite(post & 0x0f, regRead(post >> 4, true));
        if ((post & 0x0f) === 4) nmiArmed = true;
        break;
      }
      case 0x30: x = indexed(); cc = (cc & ~CC_Z) | (x === 0 ? CC_Z : 0); break;   // LEAX: Z only
      case 0x31: y = indexed(); cc = (cc & ~CC_Z) | (y === 0 ? CC_Z : 0); break;   // LEAY
      case 0x32: s = indexed(); nmiArmed = true; break;                            // LEAS: no flags
      case 0x33: u = indexed(); break;                                             // LEAU
      case 0x34: v = rdpc(); rd(s); t += STACK_BYTES[v]; pushRegs(v, false); break; // PSHS
      case 0x35: v = rdpc(); t += STACK_BYTES[v]; pullRegs(v, false); break;        // PULS
      case 0x36: v = rdpc(); rd(u); t += STACK_BYTES[v]; pushRegs(v, true); break;  // PSHU
      case 0x37: v = rdpc(); t += STACK_BYTES[v]; pullRegs(v, true); break;         // PULU
      case 0x38: note('XANDCC'); cc &= rdpc(); break;
      case 0x39: pullRegs(0x80, false); break;                                     // RTS
      case 0x3a: x = (x + b) & 0xffff; break;                                      // ABX: B unsigned
      case 0x3b:                                                                   // RTI
        cc = rd(s); s = (s + 1) & 0xffff;
        if (cc & CC_E) { t += 9; pullRegs(0xfe, false); } else pullRegs(0x80, false);
        break;
      case 0x3c: {                                                                 // CWAI
        cc &= rdpc();
        cc |= CC_E;
        pushRegs(0xff, false);
        wait = 2;
        const vec = pendingVector();
        if (vec !== 0) cwaiVector(vec);
        break;
      }
      case 0x3d: {                                                                 // MUL: Z, C = bit 7 of B
        const r = a * b;
        a = r >> 8; b = r & 0xff;
        cc = (cc & ~(CC_Z | CC_C)) | (r === 0 ? CC_Z : 0) | (r & 0x80 ? CC_C : 0);
        break;
      }
      case 0x3e: note('XRES'); softwareInterrupt(VEC_RESET, false, 0); break;
      case 0x3f: softwareInterrupt(VEC_SWI, true, CC_I | CC_F); break;            // SWI
      default:                                                                     // 0x20-0x2F short branches
        v = sex8(rdpc());
        if (cond(op & 0x0f)) pc = (pc + v) & 0xffff;
    }
  }

  // DAA (MAME's form: the correction as documented; C is set by a carry out of the correction and otherwise kept;
  // V is cleared. The real chip sets V = C xor bit 7 of the result instead.)
  function daa() {
    const msn = a & 0xf0, lsn = a & 0x0f;
    let corr = 0;
    if (lsn > 0x09 || (cc & CC_H)) corr |= 0x06;
    if (msn > 0x80 && lsn > 0x09) corr |= 0x60;
    if (msn > 0x90 || (cc & CC_C)) corr |= 0x60;
    const res = a + corr;
    a = res & 0xff;
    cc = (cc & ~(CC_N | CC_Z | CC_V)) | (a & 0x80 ? CC_N : 0) | (a === 0 ? CC_Z : 0) | (res & 0x100 ? CC_C : 0);
  }

  // 0x00-0x0F direct, 0x40-0x4F A, 0x50-0x5F B, 0x60-0x6F indexed, 0x70-0x7F extended.
  function execRmw(op) {
    const k = op & 0x0f, hi = op >> 4;
    if (hi === 4 || hi === 5) {
      let r = hi === 4 ? a : b;
      if (k === 0xd) { nz8(r); return; }                                // TSTA/TSTB
      if (k === 0xe) { note('XCLR'); cc = (cc & ~(CC_N | CC_V)) | CC_Z; r = 0; }
      else r = rmw(k, r);
      if (hi === 4) a = r; else b = r;
      return;
    }
    const ea = hi === 0 ? direct() : hi === 6 ? indexed() : extended();
    if (k === 0xe) { pc = ea; return; }                                 // JMP
    const v = rd(ea);                                                   // CLR reads too, as the chip does
    if (k === 0xd) { nz8(v); return; }                                  // TST
    wr(ea, rmw(k, v));
  }

  // 0x80-0xFF: high nibble 8/C immediate, 9/D direct, A/E indexed, B/F extended; 0x80-0xBF use A (and X, D for
  // SUBD, BSR/JSR), 0xC0-0xFF use B (and D, U).
  function execAccumulator(op) {
    const lo = op & 0x0f, mode = (op >> 4) & 3, onB = op >= 0xc0;
    let v, ea;
    switch (lo) {
      case 0x3:                                                         // SUBD (A half) / ADDD (B half)
        v = mode === 0 ? rdpc16() : rd16(eaOf(mode));
        v = onB ? add16((a << 8) | b, v) : sub16((a << 8) | b, v);
        a = v >> 8; b = v & 0xff;
        return;
      case 0x7:                                                         // STA / STB
        v = onB ? b : a;
        if (mode === 0) { note('XST'); rdpc(); nz8(v); return; }        // store immediate: reads, writes nothing
        wr(eaOf(mode), v); nz8(v);
        return;
      case 0xc:                                                         // CMPX (A half) / LDD (B half)
        v = mode === 0 ? rdpc16() : rd16(eaOf(mode));
        if (onB) { a = v >> 8; b = v & 0xff; nz16(v); } else sub16(x, v);
        return;
      case 0xd:
        if (!onB) {
          if (mode === 0) { v = sex8(rdpc()); pushPc(); pc = (pc + v) & 0xffff; }   // BSR
          else { ea = eaOf(mode); pushPc(); pc = ea; }                              // JSR
        } else if (mode === 0) { note('HCF'); freeRun = true; }                     // 0xCD
        else { ea = eaOf(mode); v = (a << 8) | b; wr16(ea, v); nz16(v); }           // STD
        return;
      case 0xe:                                                         // LDX / LDU
        v = mode === 0 ? rdpc16() : rd16(eaOf(mode));
        if (onB) u = v; else x = v;
        nz16(v);
        return;
      case 0xf:                                                         // STX / STU
        if (mode === 0) { xst16(onB ? u : x); return; }
        ea = eaOf(mode);                                                // first: STX ,X++ stores the stepped X
        v = onB ? u : x;
        wr16(ea, v); nz16(v);
        return;
      default: {                                                        // the 8-bit operations
        v = mode === 0 ? rdpc() : rd(eaOf(mode));
        const r = onB ? b : a;
        let res;
        switch (lo) {
          case 0x0: res = sub8(r, v, 0); break;                         // SUB
          case 0x1: sub8(r, v, 0); return;                              // CMP
          case 0x2: res = sub8(r, v, cc & CC_C); break;                 // SBC
          case 0x4: res = r & v; nz8(res); break;                       // AND
          case 0x5: nz8(r & v); return;                                 // BIT
          case 0x6: res = v; nz8(res); break;                           // LD
          case 0x8: res = r ^ v; nz8(res); break;                       // EOR
          case 0x9: res = add8(r, v, cc & CC_C); break;                 // ADC
          case 0xa: res = r | v; nz8(res); break;                       // OR
          default: res = add8(r, v, 0); break;                          // 0xB ADD
        }
        if (onB) b = res; else a = res;
      }
    }
  }
  /** 16-bit store immediate (undocumented): reads the operand's first byte, writes the register's low byte over
   *  the second, flags from the whole register. */
  function xst16(v) {
    note('XST');
    rdpc();
    wr(pc, v & 0xff); pc = (pc + 1) & 0xffff;
    nz16(v);
  }

  /** CMP16 / LD16 / ST16 / XADD16 operand for pages 2 and 3: mode from the opcode's high nibble (8 imm, 9 direct,
   *  A indexed, B extended; C..F the same). */
  const operand16 = (op) => { const m = (op >> 4) & 3; return m === 0 ? rdpc16() : rd16(eaOf(m)); };

  // ---- page 2 (0x10)
  function exec2(op) {
    t += CYC2[op];
    let v;
    switch (op) {
      case 0x10: case 0x11: note('extra prefix'); chain = 2; break;    // only the first prefix counts
      case 0x3e: note('XSWI2'); softwareInterrupt(VEC_SWI2, false, 0); break;
      case 0x3f: softwareInterrupt(VEC_SWI2, true, 0); break;           // SWI2: I and F unchanged
      // the operand first: its addressing may step the register being compared (CMPY ,Y++ uses the new Y)
      case 0x83: case 0x93: case 0xa3: case 0xb3: v = operand16(op); sub16((a << 8) | b, v); break;  // CMPD
      case 0x8c: case 0x9c: case 0xac: case 0xbc: v = operand16(op); sub16(y, v); break;             // CMPY
      case 0x8e: case 0x9e: case 0xae: case 0xbe: y = operand16(op); nz16(y); break;          // LDY
      case 0xce: case 0xde: case 0xee: case 0xfe: s = operand16(op); nz16(s); nmiArmed = true; break; // LDS
      case 0x9f: case 0xaf: case 0xbf: wr16(eaOf((op >> 4) & 3), y); nz16(y); break;         // STY
      case 0xdf: case 0xef: case 0xff: wr16(eaOf((op >> 4) & 3), s); nz16(s); break;         // STS
      case 0x87: note('XST'); rdpc(); nz8(a); break;
      case 0xc7: note('XST'); rdpc(); nz8(b); break;
      case 0x8f: xst16(y); break;
      case 0xcf: xst16(s); break;
      case 0xc3: case 0xd3: case 0xe3: case 0xf3: note('XADD'); v = operand16(op); add16((a << 8) | b, v); break;
      default:
        if (op >= 0x20 && op <= 0x2f) {                                 // long branches: +1 when taken
          if (op === 0x20) note('XLBRA');
          v = rdpc16();
          if (cond(op & 0x0f)) { pc = (pc + v) & 0xffff; t += 1; }
        } else {
          // Not a page-2 opcode: MAME drops this byte and runs the next one as a page-1 opcode, at the next step
          // (no interrupt in between). The chip instead runs this byte as page 1, one cycle longer.
          note('page fallback');
          chain = 1;
        }
    }
  }

  // ---- page 3 (0x11)
  function exec3(op) {
    t += CYC3[op];
    let v;
    switch (op) {
      case 0x10: case 0x11: note('extra prefix'); chain = 3; break;
      case 0x3e: note('XFIRQ'); softwareInterrupt(VEC_FIRQ, false, 0); break;
      case 0x3f: softwareInterrupt(VEC_SWI3, true, 0); break;           // SWI3: I and F unchanged
      case 0x83: case 0x93: case 0xa3: case 0xb3: v = operand16(op); sub16(u, v); break;     // CMPU (operand first)
      case 0x8c: case 0x9c: case 0xac: case 0xbc: v = operand16(op); sub16(s, v); break;     // CMPS
      case 0x87: note('XST'); rdpc(); nz8(a); break;
      case 0xc7: note('XST'); rdpc(); nz8(b); break;
      case 0x8f: xst16(x); break;
      case 0xcf: xst16(u); break;
      case 0xc3: case 0xd3: case 0xe3: case 0xf3: note('XADD'); v = operand16(op); add16(u, v); break; // XADDU (MAME: U)
      default: note('page fallback'); chain = 1;
    }
  }

  // ---- one step
  function step() {
    const t0 = t;
    if (resetPending) {                                                 // the reset vector fetch
      resetPending = false;
      t += CYC_RESET;
      pc = rd16(VEC_RESET);
      return t - t0;
    }
    if (chain !== 0) {                                                  // the rest of a prefixed opcode
      const page = chain;
      chain = 0;
      if (page === 1) exec(rdpc()); else if (page === 2) exec2(rdpc()); else exec3(rdpc());
      return t - t0;
    }
    if (wait === 1) {                                                   // SYNC: any line ends it, masked or not
      t += 1;
      if (nmiPending || firqLine || irqLine) wait = 0;
      return t - t0;
    }
    if (wait === 2) {                                                   // CWAI: an unmasked interrupt ends it
      const vec = pendingVector();
      if (vec !== 0) cwaiVector(vec); else t += 1;
      return t - t0;
    }
    const vec = pendingVector();
    if (vec !== 0) { enterInterrupt(vec); return t - t0; }
    if (trace !== null) trace(pc);
    if (freeRun) {                                                      // HCF: one address per cycle
      rd(pc); pc = (pc + 1) & 0xffff; t += 1;
      return t - t0;
    }
    ic++;
    exec(rdpc());
    return t - t0;
  }
  /** True while a SYNC or CWAI wait cannot end until an input changes. */
  function idle() {
    if (wait === 1) return !(nmiPending || firqLine || irqLine);
    if (wait === 2) return pendingVector() === 0;
    return false;
  }
  function run(tEnd) {
    while (t < tEnd) {
      if (wait !== 0 && idle()) { t = tEnd; return; }
      step();
    }
  }
  /** True when the next step() starts the instruction at pc: no reset fetch, prefix rest, wait, HCF or interrupt
   *  entry comes first. */
  function atInstruction() {
    return chain === 0 && wait === 0 && !resetPending && !freeRun && pendingVector() === 0;
  }
  /** run(), but return true as soon as the instruction at bp is about to start; false when tEnd is reached. */
  function runBp(tEnd, bp) {
    while (t < tEnd) {
      if (pc === bp && atInstruction()) return true;
      if (wait !== 0 && idle()) { t = tEnd; return false; }
      step();
    }
    return false;
  }
  /** run(), but return pc as soon as an instruction at an address in pcs (a Set) is about to start; -1 at tEnd. */
  function runUntil(tEnd, pcs) {
    while (t < tEnd) {
      if (pcs.has(pc) && atInstruction()) return pc;
      if (wait !== 0 && idle()) { t = tEnd; return -1; }
      step();
    }
    return -1;
  }

  /** An upper bound of the cycles the next step() takes, or 0 when it cannot tell without a bus read (the opcode lies
   *  outside opts.code, or a prefix chain goes on). The order of the cases is step()'s. */
  function nextMax() {
    if (resetPending) return CYC_RESET;
    if (chain !== 0) return 0;
    if (wait === 1) return 1;
    if (wait === 2) return 4;
    const vec = pendingVector();
    if (vec !== 0) return vec === VEC_FIRQ ? CYC_FIRQ : vec === VEC_NMI ? CYC_NMI : CYC_IRQ;
    if (freeRun) return 1;
    const k = pc - codeBase;
    if (k < 0 || k >= codeLen) return 0;
    const op = code[k];
    if (op !== 0x10 && op !== 0x11) return MAX1[op];
    if (k + 1 >= codeLen) return 0;
    return op === 0x10 ? MAX2[code[k + 1]] : MAX3[code[k + 1]];
  }
  /** The n instructions from address at (1 or 2; the second at `next`) form a spin loop: each in SPIN, its read in
   *  opts.code or opts.ram. */
  function spinLoop(at, n, next) {
    let k = at - codeBase;
    for (let i = 0; i < n; i++) {
      if (k < 0 || k + 3 > codeLen) return false;
      const op = code[k], kind = SPIN[op];
      let ea = -1;
      if (kind === 0) return false;
      if (kind === 2) ea = (dp << 8) | code[k + 1];
      else if (kind === 3) ea = (code[k + 1] << 8) | code[k + 2];
      if (ea >= 0 && !(ea - codeBase >= 0 && ea - codeBase < codeLen) && !(ea - ramBase >= 0 && ea - ramBase < ramLen)) {
        return false;
      }
      k += kind === 1 ? (op === 0x12 ? 1 : 2) : kind;
      if (i === 0 && n === 2 && k + codeBase !== next) return false;
    }
    return true;
  }
  /** run(), but only steps that surely end by tEnd: it returns before a step that might end later, so that the caller
   *  can run that one its own way. A wait that nothing can end jumps to tEnd.
   *  A spin loop (one or two instructions that read only opts.code and opts.ram and change only registers, see SPIN)
   *  whose turn left every register as it was turns the same way until tEnd: inputs and that memory cannot change
   *  while runFit runs, so its turns up to near tEnd are counted at once (t and ic) instead of run. */
  function runFit(tEnd) {
    fetchFast = code !== null;
    let p1 = -1, p2 = -1, steps = 0;                            // the PCs one and two steps back; steps run
    // a spin loop's turn under watch: its start, its instructions (1 or 2) and the second one's address, and the
    // step count, time, instruction count and registers when it started
    let lp = -1, ln = 0, lnext = -1, lsteps = 0, lt = 0, lic = 0;
    let la = 0, lb = 0, lx = 0, ly = 0, lu = 0, ls = 0, ldp = 0, lcc = 0;
    try {
      while (t < tEnd) {
        if (wait !== 0 && idle()) { t = tEnd; return; }
        if (t + MAX_STEP > tEnd) {
          const m = nextMax();
          if (m === 0 || t + m > tEnd) return;
        } else if (pc === p1 || pc === p2) {
          // Back at the start of the turn under watch after exactly its instructions, with every register as it
          // was: every further turn is the same.
          if (pc === lp && steps - lsteps === ln && ic - lic === ln && (ln === 1 || (p2 === lp && p1 === lnext)) &&
              a === la && b === lb && x === lx && y === ly && u === lu && s === ls && dp === ldp && cc === lcc &&
              trace === null && atInstruction()) {
            const len = t - lt, k = Math.floor((tEnd - t) / len) - 1;
            if (k > 0) { t += k * len; ic += k * ln; }
            lp = -1;
          } else {
            const n = pc === p1 ? 1 : 2;
            if (spinLoop(pc, n, p1)) {
              lp = pc; ln = n; lnext = p1; lsteps = steps; lt = t; lic = ic;
              la = a; lb = b; lx = x; ly = y; lu = u; ls = s; ldp = dp; lcc = cc;
            }
          }
        }
        p2 = p1;
        p1 = pc;
        steps++;
        step();
      }
    } finally {
      fetchFast = false;
    }
  }

  function reset() {
    nmiPending = false;
    nmiArmed = false;
    freeRun = false;
    wait = 0;
    chain = 0;
    dp = 0;
    cc |= CC_I | CC_F;
    resetPending = true;
  }

  const cpu = {
    step, run, runFit, runBp, runUntil, reset,
    irq(level) { irqLine = !!level; },
    firq(level) { firqLine = !!level; },
    nmi(level) {
      const l = !!level;
      if (l && !nmiLine && nmiArmed) nmiPending = true;
      nmiLine = l;
    },
    get irqLine() { return irqLine; },
    get firqLine() { return firqLine; },
    get nmiLine() { return nmiLine; },
    get wait() { return wait; },
    get idle() { return idle(); },
    setTrace(fn) { trace = typeof fn === 'function' ? fn : null; },
    undoc,
    state() {
      return {
        a, b, dp, cc, x, y, u, s, pc,
        irqLine, firqLine, nmiLine, nmiPending, nmiArmed, wait, chain, freeRun, resetPending, t,
      };
    },
    load(st) {
      if (!isM6809State(st)) throw new Error('m6809: not a valid state');
      ({
        a, b, dp, cc, x, y, u, s, pc,
        irqLine, firqLine, nmiLine, nmiPending, nmiArmed, wait, chain, freeRun, resetPending, t,
      } = st);
    },
  };
  // plain property accessors for the board, tests and tools (not on the hot path)
  const props = {
    a: [() => a, (v) => { a = v & 0xff; }], b: [() => b, (v) => { b = v & 0xff; }],
    d: [() => (a << 8) | b, (v) => { a = (v >> 8) & 0xff; b = v & 0xff; }],
    dp: [() => dp, (v) => { dp = v & 0xff; }], cc: [() => cc, (v) => { cc = v & 0xff; }],
    x: [() => x, (v) => { x = v & 0xffff; }], y: [() => y, (v) => { y = v & 0xffff; }],
    u: [() => u, (v) => { u = v & 0xffff; }], s: [() => s, (v) => { s = v & 0xffff; }],
    pc: [() => pc, (v) => { pc = v & 0xffff; }], t: [() => t, (v) => { t = v; }],
    ic: [() => ic, (v) => { ic = v; }],
  };
  for (const [k, [g, set]] of Object.entries(props)) Object.defineProperty(cpu, k, { get: g, set, enumerable: true });
  reset();
  return cpu;
}

export const hex2 = (v) => v.toString(16).padStart(2, '0');
export const hex4 = (v) => v.toString(16).padStart(4, '0');
