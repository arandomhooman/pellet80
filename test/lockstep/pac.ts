// Lockstep check of the Pac-Man board (src/board/board.ts: Pac-Man, Ms. Pac-Man, Pac-Man Plus) against MAME 0.289's
// per-frame reference dumps of its pacman driver. See README.md here. Run:
//   node test/lockstep/pac.ts --roms <dir with the ROM zips> --dumps <dumps dir> [options]
// The ROM zips are read at run time through the app's own import (src/board/romset.ts); nothing derived from them is
// kept.
import { createBoard, FRAME_T, VBL_T, WATCHDOG_FRAMES, type Board, type BoardSnapshot } from '../../src/board/board.ts';
import { PacMachine } from '../../src/board/machine.ts';
import { buildGamePack, importRomBuffers, type ChipPool, type PacGameKind, type RomViews } from '../../src/board/romset.ts';
import { DEFAULT_SETTINGS } from '../../src/settings.ts';
import type { Z80State } from '../../src/z80/z80.mjs';

// ---- Node built-ins through process.getBuiltinModule, typed here (the repo has no @types/node)
interface Fs {
  readFileSync(p: string, enc?: string): any;
  readdirSync(p: string): string[];
  existsSync(p: string): boolean;
  statSync(p: string): { size: number };
  openSync(p: string, flags: string): number;
  readSync(fd: number, buf: Uint8Array, off: number, len: number, pos: number): number;
  closeSync(fd: number): void;
  writeFileSync(p: string, data: string): void;
}
declare const process: { argv: string[]; exit(code: number): never; getBuiltinModule(id: string): unknown };
const fs = process.getBuiltinModule('node:fs') as Fs;
const NL = String.fromCharCode(10);
const join = (...p: string[]) => p.join('/').replace(/\\/g, '/').replace(/\/+/g, '/');

// ---- arguments
const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const has = (name: string) => args.includes(name);
const romDir = opt('--roms'), dumpDir = opt('--dumps');
if (!romDir || !dumpDir) {
  console.log('usage: node test/lockstep/pac.ts --roms <dir> --dumps <dir> [--set pacman|mspacman|pacplus]' + NL +
    '         [--scenario <name>] [--frames <n>] [--keep-going] [--quiet] [--machine] [--roundtrip <n>]' + NL +
    '         [--trace <from>-<to> --trace-out <file>]');
  process.exit(2);
}
const onlySet = opt('--set'), onlyScen = opt('--scenario');
const maxFrames = opt('--frames') ? Number(opt('--frames')) : Infinity;
const quiet = has('--quiet'), keepGoing = has('--keep-going'), machineMode = has('--machine');
const roundTrip = opt('--roundtrip') !== undefined ? Number(opt('--roundtrip')) : 0;
// --trace F-G: every instruction the board starts in MAME's frames F+1..G (record F to record G; F = start: from
// power-on), in the line format of the reference tooling's pactrace.lua
const traceWin = (opt('--trace') ?? '').split('-').filter(Boolean).map((v) => (v === 'start' ? -1 : Number(v)));
const traceOut = opt('--trace-out');

// ---- the three sets: MAME's name, the app's game, the zips the chips come from
const SETS: Record<string, PacGameKind> = { pacman: 'pacman', mspacman: 'mspac', pacplus: 'pacplus' };
const ZIPS = ['pacman.zip', 'mspacman.zip', 'pacplus.zip'];
let poolCache: ChipPool | null = null;
async function packOf(set: string) {
  if (!poolCache) {
    poolCache = {};
    const files = ZIPS.filter((z) => fs.existsSync(join(romDir!, z)))
      .map((z) => ({ name: z, data: fs.readFileSync(join(romDir!, z)) as Uint8Array }));
    await importRomBuffers(poolCache, files);
  }
  return buildGamePack(SETS[set], poolCache);
}
/** patch.txt: "OFF=VV,..." in hex, offsets in MAME's maincpu region: below 0x4000 the program as Pac-Man and Pac-Man
 *  Plus run it and Ms. Pac-Man's plain view (with its copy at 0x8000), 0x10000 up Ms. Pac-Man's decoded view. */
function applyPatch(views: RomViews, text: string): RomViews {
  const pac = new Uint8Array(views.pac), ms = views.ms === views.pac ? pac : new Uint8Array(views.ms);
  for (const m of text.matchAll(/([0-9a-fA-F]+)=([0-9a-fA-F]{2})/g)) {
    const off = parseInt(m[1], 16), v = parseInt(m[2], 16);
    if (off < 0x4000) { pac[off] = v; pac[off + 0x8000] = v; }
    else if (off >= 0x10000 && off < 0x20000 && ms !== pac) ms[off - 0x10000] = v;
    else throw new Error(`patch outside the program: ${m[0]}`);
  }
  return { pac, ms };
}

// ---- scenarios (format: the reference tooling's pacdump.lua)
const INPUTS: Record<string, [0 | 1, number]> = {
  P1_UP: [0, 0x01], P1_LEFT: [0, 0x02], P1_RIGHT: [0, 0x04], P1_DOWN: [0, 0x08], COIN1: [0, 0x20], COIN2: [0, 0x40],
  SERVICE1: [0, 0x80], P2_UP: [1, 0x01], P2_LEFT: [1, 0x02], P2_RIGHT: [1, 0x04], P2_DOWN: [1, 0x08],
  START1: [1, 0x20], START2: [1, 0x40],
};
interface Ev { frame: number; kind: 'press' | 'release' | 'dip'; name: string; value: number }
function parseScenario(text: string) {
  let frames = 0;
  const events: Ev[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const w = raw.replace(/#.*$/, '').trim().split(/\s+/).filter(Boolean);
    if (w.length === 0) continue;
    if (w[0] === 'frames') frames = Number(w[1]);
    else if (w[0] === 'dip') events.push({ frame: 0, kind: 'dip', name: w[1], value: Number(w[2]) });
    else if (w[0] === 'at') {
      const f = Number(w[1]);
      if (w[2] === 'dip') events.push({ frame: f, kind: 'dip', name: w[3], value: Number(w[4]) });
      else for (const n of w.slice(3)) {
        if (!INPUTS[n]) throw new Error('unknown input ' + n);
        events.push({ frame: f, kind: w[2] as 'press' | 'release', name: n, value: 0 });
      }
    }
  }
  events.sort((a, b) => a.frame - b.frame);           // stable: same-frame events keep their order
  return { frames, events };
}
/** The switches of each frame, folded from the events (frame F holds every event with frame <= F). MAME runs frame 0
 *  on its default port values whatever the scenario says (they were latched before the script ran). */
class InputPlayer {
  private i = 0;
  private readonly events: Ev[];
  readonly held = [0, 0];                              // IN0, IN1 bits held (active high here)
  readonly dip: Record<string, number> = { DSW1: 0xc9, IN0: 0x10, IN1: 0x90 };
  constructor(events: Ev[]) { this.events = events; }
  advanceTo(f: number) {
    if (f < 1) return;
    while (this.i < this.events.length && this.events[this.i].frame <= f) {
      const e = this.events[this.i++];
      if (e.kind === 'dip') {
        if (!(e.name in this.dip)) throw new Error('unknown dip port ' + e.name);
        this.dip[e.name] = e.value & 0xff;
      } else {
        const [p, bit] = INPUTS[e.name];
        this.held[p] = e.kind === 'press' ? this.held[p] | bit : this.held[p] & ~bit;
      }
    }
  }
  /** The switches as the board's inputs (no coin lockout: the board gets what the player does). */
  io(kind: PacGameKind) {
    return {
      in0: (0xff & ~this.held[0] & ~0x10) | (this.dip.IN0 & 0x10),
      in1: (0xff & ~this.held[1] & ~0x90) | (this.dip.IN1 & 0x90),
      dsw1: kind === 'mspac' ? (this.dip.DSW1 & 0x7f) | 0x80 : this.dip.DSW1,   // Ms. Pac-Man: bit 7 is unused (1)
      dsw2: 0,
    };
  }
}
/** MAME's port bytes for a frame: Ms. Pac-Man's aux board wires latch bit 6 to the coin lockout (MAME
 *  coin_lockout_global_w(!q6)), and MAME then reads both coin inputs as released for the whole frame. */
function mamePorts(io: { in0: number; in1: number; dsw1: number; dsw2: number }, kind: PacGameKind, q6: number) {
  return [kind === 'mspac' && !q6 ? io.in0 | 0x60 : io.in0, io.in1, io.dsw1, io.dsw2];
}

// ---- dump files, read one record at a time
class Rec {
  private fd: number;
  readonly buf: Uint8Array;
  readonly count: number;
  readonly size: number;
  constructor(path: string, size: number) {
    this.size = size;
    this.fd = fs.openSync(path, 'r');
    this.buf = new Uint8Array(size);
    this.count = Math.floor(fs.statSync(path).size / size);
  }
  read(n: number): Uint8Array {
    fs.readSync(this.fd, this.buf, 0, this.size, n * this.size);
    return this.buf;
  }
  close() { fs.closeSync(this.fd); }
}
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const i64 = (b: Uint8Array, o: number) => { let v = 0; for (let k = 7; k >= 0; k--) v = v * 256 + b[o + k]; return v; };
const hx = (v: number, n = 2) => v.toString(16).toUpperCase().padStart(n, '0');

// ---- the probe: the board's own CPU loop, one instruction at a time, through the board's Z80 object.
// runFrame() calls cpu.run, cpu.runBp and cpu.step on that object, so the probe replaces those three with versions that
// step the same core one instruction at a time (behaviour-neutral: the tool checks every frame that an unprobed board,
// run exactly as the app runs it, is in the same state). With skip off, runBp never reports the idle loop, so the
// board runs every pass of it.
interface Side {
  t: number; cpu: Z80State; R: number; latch: number[]; sound: number[]; spriteXY: number[]; irqEnable: number;
  vector: number; wdFrames: number; msLatch: number; ram: Uint8Array;
}
interface Probe {
  /** The instruction (or interrupt acknowledge, or HALT cycle) that ran over the frame's last VBLANK edge: the state
   *  before it and after it (the moment MAME's record shows, before the edge's IRQ, watchdog tick and reset). */
  before: Side | null; after: Side | null;
  /** The whole board at that moment (for a look at the instruction after it). */
  snap: BoardSnapshot | null;
  /** Instructions run this frame (a HALT cycle and an interrupt acknowledge do not count). */
  instructions: number;
  trace: ((pc: number) => void) | null;
}
const NEAR = 24;                                       // the longest step (DD CB d op) is 23 T
function sideOf(b: Board, withRam: true): Side {
  const s = b.cpu.state();
  return {
    t: b.cpu.t, cpu: s, R: (s.r & 0x7f) | s.r7, latch: Array.from(b.latch), sound: Array.from(b.sound),
    spriteXY: Array.from(b.spriteXY), irqEnable: b.irqEnable, vector: b.vector, wdFrames: b.wdFrames,
    msLatch: b.kind === 'mspac' ? b.snapshot().msLatch : 1, ram: withRam && b.mem.slice(0x4000, 0x5000),
  };
}
function attachProbe(b: Board, skip: boolean): Probe {
  const cpu = b.cpu as unknown as Record<string, any>;
  const step0 = cpu.step as () => void;
  const p: Probe = { before: null, after: null, snap: null, instructions: 0, trace: null };
  let edge = 0, near: Side | null = null;
  const step = () => {
    if (edge - cpu.t <= NEAR) near = sideOf(b, true);
    const counts = !cpu.halted && !(cpu.irqLine && cpu.iff1 && !cpu.afterEi);
    if (counts) {
      p.instructions++;
      if (p.trace) p.trace(cpu.pc);
    }
    step0();
    if (cpu.t >= edge && near && near.t < edge) {
      p.before = near;
      p.after = sideOf(b, true);
      p.snap = b.snapshot();
    }
    if (cpu.t >= edge) near = null;
  };
  const run = (tEnd: number) => { edge = tEnd; while (cpu.t < tEnd) step(); };
  cpu.step = step;
  cpu.run = run;
  cpu.runBp = (tEnd: number, bp: number) => {
    edge = tEnd;
    if (!skip) { run(tEnd); return false; }
    while (cpu.t < tEnd) {
      if (cpu.irqLine && cpu.iff1 && !cpu.afterEi) { step(); continue; }
      if (cpu.pc === bp && !cpu.halted) return true;
      step();
    }
    return false;
  };
  return p;
}
/** The instruction the board runs right after its crossing one (the edge's IRQ not yet raised), on a scratch board
 *  restored from the crossing moment: MAME's record can fall inside it (see README.md, frame alignment). */
function lookahead(scratch: Board, snap: BoardSnapshot): { before: Side; after: Side } {
  scratch.restore({ ...snap, nextVbl: snap.nextVbl + FRAME_T });   // past the edge: restore checks t < nextVbl
  const before = sideOf(scratch, true);
  scratch.cpu.step();
  return { before, after: sideOf(scratch, true) };
}
/** A pass-through count of the app's path: frames where the idle loop was fast-forwarded. */
function attachCounter(b: Board) {
  const cpu = b.cpu as unknown as Record<string, any>;
  const run0 = cpu.run as (t: number) => void, runBp0 = cpu.runBp as (t: number, bp: number) => boolean;
  const c = { instructions: 0 };
  cpu.run = (t: number) => { run0(t); c.instructions = cpu.ic; };
  cpu.runBp = (t: number, bp: number) => { const r = runBp0(t, bp); if (!r) c.instructions = cpu.ic; return r; };
  return c;
}

// ---- the comparison of one record
interface Stats {
  frames: number; ramExact: number; inside: number; regsExact: number; skipFrames: number;
  skipped: number; trips: number; past: number[]; resets: number; firstFail: string | null;
}
const REG16 = ['PC', 'SP', 'AF', 'BC', 'DE', 'HL', 'IX', 'IY', "AF'", "BC'", "DE'", "HL'"] as const;
function regsOfMame(r: Uint8Array) {
  const v: Record<string, number> = {};
  REG16.forEach((n, k) => { v[n] = u16(r, k * 2); });
  Object.assign(v, { WZ: u16(r, 24), I: r[26], R: r[27], IM: r[28], IFF1: r[29], IFF2: r[30], HALT: r[31] });
  return v;
}
function regsOfBoard(s: Side) {
  const c = s.cpu;
  const w = (h: number, l: number) => (h << 8) | l;
  return {
    PC: c.pc, SP: c.sp, AF: w(c.a, c.f), BC: w(c.b, c.c), DE: w(c.d, c.e), HL: w(c.h, c.l), IX: c.ix, IY: c.iy,
    "AF'": w(c.a_, c.f_), "BC'": w(c.b_, c.c_), "DE'": w(c.d_, c.e_), "HL'": w(c.h_, c.l_), WZ: c.wz, I: c.i, R: s.R,
    IM: c.im, IFF1: +c.iff1, IFF2: +c.iff2, HALT: +c.halted,
  } as Record<string, number>;
}
/** MAME's value of a register at a record that falls inside an instruction: the value before it, after it, or a state
 *  MAME passes through inside it (PC partly past the instruction's bytes, R between its M1 cycles, SP mid push or pop,
 *  a 16-bit pair with one half updated). */
function insideOk(name: string, m: number, b: number, a: number): boolean {
  if (m === b || m === a) return true;
  if (name === 'PC') { for (let k = 1; k <= 4; k++) if (m === ((b + k) & 0xffff)) return true; }
  if (name === 'R') { const lo = b & 0x7f; for (let k = 1; k <= 2; k++) if ((m & 0x7f) === ((lo + k) & 0x7f)) return true; }
  if (name === 'SP') return m >= Math.min(a, b) && m <= Math.max(a, b);
  if (name.length >= 2 && name !== 'IM' && name !== 'R' && !name.startsWith('IFF') && name !== 'HALT' && name !== 'I') {
    const hiOk = (m >> 8) === (b >> 8) || (m >> 8) === (a >> 8), loOk = (m & 0xff) === (b & 0xff) || (m & 0xff) === (a & 0xff);
    return hiOk && loOk;
  }
  return false;
}

/** Inside the 5-cycle tail of a repeating LDIR, LDDR, CPIR or CPDR, MAME (z80.lst ldir, cpir) has done the LDI, LDD,
 *  CPI or CPD part and not yet the repeat: PC past the instruction, F's X/Y still from that part's rule and WZ as that
 *  part leaves it (CPI +1, CPD -1, LDI and LDD unchanged), not yet PC + 1. Those values, or null for any other
 *  instruction. */
function blockMid(before: Side, after: Side, byteAt: (a: number) => number): Record<string, number> | null {
  const c = before.cpu, x = after.cpu;
  const op = byteAt((c.pc + 1) & 0xffff);
  if (byteAt(c.pc) !== 0xed || ![0xb0, 0xb8, 0xb1, 0xb9].includes(op) || x.pc !== c.pc) return null;
  const v = byteAt((c.h << 8) | c.l);
  if (v < 0) return null;
  const n = op === 0xb0 || op === 0xb8 ? (c.a + v) & 0xff : (c.a - v - ((x.f & 0x10) ? 1 : 0)) & 0xff;
  const f = (x.f & ~0x28) | ((n & 0x02) << 4) | (n & 0x08);
  const wz = op === 0xb1 ? (c.wz + 1) & 0xffff : op === 0xb9 ? (c.wz - 1) & 0xffff : c.wz;
  return { PC: (c.pc + 2) & 0xffff, AF: (x.a << 8) | f, WZ: wz };
}

async function runScenario(set: string, dir: string, st: Stats): Promise<boolean> {
  const kind = SETS[set];
  const pack = await packOf(set);
  let views = pack.views;
  if (fs.existsSync(join(dir, 'patch.txt'))) {
    const text = (fs.readFileSync(join(dir, 'patch.txt'), 'utf8') as string).trim();
    views = applyPatch(views, text);
    if (!quiet) console.log(`  program ROM patched: ${text}`);
  }
  const scen = parseScenario(fs.readFileSync(join(dir, 'scenario.txt'), 'utf8') as string);
  if (machineMode && scen.events.length) {
    st.firstFail = '--machine runs only scenarios without inputs';
    return false;
  }
  const files = { ram: new Rec(join(dir, 'ram.bin'), 4096), regs: new Rec(join(dir, 'regs.bin'), 64),
    io: new Rec(join(dir, 'io.bin'), 64) };
  const n = Math.min(files.ram.count, scen.frames || Infinity, maxFrames);
  // the checked board (probed, idle skip off) and the board as the app runs it (skip on); in --machine mode the
  // checked board is a PacMachine's, with default settings
  const machine = machineMode ? new PacMachine({ ...DEFAULT_SETTINGS }, { ...pack, views }) : null;
  let board: Board = machine ? machine.board : createBoard(kind, views);
  if (!machine) board.powerOn();
  let probe = attachProbe(board, !!machine);   // the machine's board keeps the app's idle skip
  let plain = createBoard(kind, views);
  plain.powerOn();
  const scratch = createBoard(kind, views);
  let counter = attachCounter(plain);
  const player = new InputPlayer(scen.events), ahead = new InputPlayer(scen.events);
  const traceLines: string[] = [];
  let tracing = false, abs0 = 0;                       // the board's cycles before the current frame
  const traceFn = (pc: number) => {
    if (!tracing) return;
    const c = board.cpu.state();
    const w = (h: number, l: number) => hx((h << 8) | l, 4);
    traceLines.push(`${abs0 + board.cpu.t} ${hx(pc, 4)} ${hx(c.sp, 4)} ${w(c.a, c.f)} ${w(c.b, c.c)} ${w(c.d, c.e)} ` +
      `${w(c.h, c.l)} ${hx(c.ix, 4)} ${hx(c.iy, 4)} ${w(c.a_, c.f_)} ${w(c.b_, c.c_)} ${w(c.d_, c.e_)} ${w(c.h_, c.l_)} ` +
      `${hx(c.wz, 4)} ${hx(c.i)} ${hx((c.r & 0x7f) | c.r7)} ${+c.iff1} ${+c.iff2} ${c.im}`);
  };
  if (traceWin.length === 2) probe.trace = traceFn;
  let ok = true;
  const fail = (f: number, msg: string) => {
    if (st.firstFail === null) st.firstFail = `frame ${f}: ${msg}`;
    if (!quiet || st.firstFail === `frame ${f}: ${msg}`) console.log(`  FAIL frame ${f}: ${msg}`);
    ok = false;
  };
  const setInputs = (io: ReturnType<InputPlayer['io']>) => {
    for (const b of machine ? [plain] : [board, plain]) Object.assign(b.io, io);
  };
  // The board's own cycle count since power-on: runFrame() moves the CPU's clock back by whole frames after each edge
  // to keep the numbers small, so the tool adds those moves up. base = the count at the clock's 0 for this frame.
  let base = 0;
  const nextVblOf = (b: Board) => b.snapshot().nextVbl;
  const frame = (run: () => void) => {
    const nv = nextVblOf(board), v0 = board.vbls;
    run();
    const edge = base + nv;                              // this frame's (first) edge, in the board's count
    base += Math.max(0, nv + FRAME_T * (board.vbls - v0 - 1));
    return edge;
  };
  // A board whose first VBLANK is at line 224 of a frame that starts at power-on (43,008 T, or a cycle before) has one
  // edge more than MAME before the start-up code's first interrupt: the code waits for that interrupt in a HALT, which
  // the board's first edge (interrupt mask still off) does not end, so the board's frame k+1 is MAME's frame k from
  // then on (measured; README.md). Its extra frame runs here first, on the default switches.
  const extra = nextVblOf(board) <= VBL_T;
  if (extra) {
    tracing = traceWin.length === 2 && traceWin[0] < 0;
    abs0 = 0;
    setInputs(player.io(kind));
    frame(() => { if (machine) machine.frame(); else board.runFrame(); });
    plain.runFrame();
  }
  // MAME zeroes the CPU's cycle count when the watchdog resets the machine (device_execute_interface::
  // interface_pre_reset); the count since power-on is MAME's count plus its counts at the records before each reset
  let mameBase = 0, resetsBefore = board.resets;
  for (let f = 0; f < n; f++) {
    abs0 = base;                                       // the trace shows the board's own cycle count since power-on
    player.advanceTo(f);
    const io = player.io(kind);
    setInputs(io);
    tracing = traceWin.length === 2 && f > traceWin[0] && f <= traceWin[1];
    probe.before = probe.after = null;
    probe.instructions = 0;
    const bAbs = base;
    const edge = frame(() => { if (machine) machine.frame(); else board.runFrame(); });
    plain.runFrame();
    st.frames++;
    if (!machine && counter.instructions < probe.instructions) {
      st.skipFrames++;
      st.skipped += probe.instructions - counter.instructions;
    }
    if (!machine && JSON.stringify(plain.snapshot()) !== JSON.stringify(board.snapshot())) {
      fail(f, 'the board as the app runs it (idle skip on) is in another state than the board with the skip off');
    }
    let before = probe.before!, after = probe.after!;
    const latchAtEdge = after.latch;
    const mregs = files.regs.read(f);
    const mTotal = i64(mregs, 32) + mameBase, mRef = u32(mregs, 44);
    if (board.resets !== resetsBefore) {               // the board's watchdog reset the CPU at this frame's edge
      resetsBefore = board.resets;
      mameBase = mTotal;
      st.resets++;
    }
    const atBoundary = mRef === 0xffff00;
    let bStart = before.t + bAbs, bEnd = after.t + bAbs;
    if (mTotal > bEnd && bEnd === edge) {
      // MAME stopped past the edge cycle because its scheduler asked for one cycle more there (README.md, early
      // frames): it is inside the next instruction
      ({ before, after } = lookahead(scratch, probe.snap!));
      bStart = before.t + bAbs;
      bEnd = after.t + bAbs;
      st.past.push(f);
    }
    const inside = !atBoundary && mTotal > bStart && mTotal <= bEnd;
    if (inside) st.inside++;
    if (atBoundary ? mTotal !== bEnd : !inside) {
      fail(f, `total cycles: MAME ${mTotal} (${atBoundary ? 'between instructions' : `inside one, ref ${hx(mRef, 6)}`}), ` +
        `the board's last instruction ran ${bStart}-${bEnd}`);
    }
    // -- RAM 0x4000-0x4FFF: a byte the straddling instruction wrote may hold either value when MAME is inside it
    const mram = files.ram.read(f);
    const diffs: string[] = [];
    for (let a = 0; a < 4096; a++) {
      const m = mram[a], o = after.ram[a];
      if (m === o) continue;
      if (inside && m === before.ram[a]) continue;
      diffs.push(`${hx(0x4000 + a, 4)}:${hx(o)}/${hx(m)}`);
    }
    if (diffs.length === 0) st.ramExact++;
    else fail(f, `RAM differs (${diffs.length} bytes, address:board/mame): ${diffs.slice(0, 8).join(' ')}`);
    // -- the I/O page: WSG registers, sprite coordinates, latch, IRQ mask, vector, watchdog, Ms. Pac-Man's decode latch
    const mio = files.io.read(f);
    const latchByte = (s: Side) => s.latch.reduce((v, bit, k) => v | (bit << k), 0);
    const items: [string, (s: Side) => number, number][] = [];
    for (let k = 0; k < 32; k++) items.push([`WSG ${hx(0x5040 + k, 4)}`, (s) => s.sound[k], mio[k]]);
    for (let k = 0; k < 16; k++) items.push([`sprite ${hx(0x5060 + k, 4)}`, (s) => s.spriteXY[k], mio[32 + k]]);
    items.push(['latch', latchByte, mio[48]], ['IRQ mask', (s) => s.irqEnable, mio[49]],
      ['vector', (s) => s.vector, mio[50]], ['watchdog counter', (s) => WATCHDOG_FRAMES - s.wdFrames, mio[51]],
      ['sound enable', (s) => s.latch[1], mio[52]], ['flip', (s) => s.latch[3], mio[53]]);
    if (kind === 'mspac') items.push(['decode latch', (s) => s.msLatch, mio[54]]);
    for (const [name, get, m] of items) {
      const o = get(after);
      if (o !== m && !(inside && get(before) === m)) fail(f, `${name}: board ${hx(o)} mame ${hx(m)}`);
    }
    // -- the port bytes MAME latched for the next frame, against the scenario and the latch
    ahead.advanceTo(f + 1);
    const want = mamePorts(ahead.io(kind), kind, latchAtEdge[6]);
    ['IN0', 'IN1', 'DSW1', 'DSW2'].forEach((p, k) => {
      if (want[k] !== mio[56 + k]) fail(f, `port ${p} for frame ${f + 1}: expected ${hx(want[k])} mame ${hx(mio[56 + k])}`);
    });
    if (u32(mio, 60) !== f) fail(f, `MAME's record number is ${u32(mio, 60)}`);
    // -- CPU: registers (exact between instructions; inside one, each as before, after or a state MAME passes
    // through), the IRQ line
    const mr = regsOfMame(mregs), ra = regsOfBoard(after), rb = regsOfBoard(before);
    // what the board's bus reads at an address (ROM through the view the decode latch selects, RAM; -1: I/O)
    const byteAt = (a: number) => {
      const m = a & 0x5fff;
      if (a & 0x4000) return m < 0x4800 || (m >= 0x4c00 && m < 0x5000) ? before.ram[m - 0x4000] : m < 0x5000 ? 0xbf : -1;
      return (kind === 'mspac' && before.msLatch ? views.ms : views.pac)[a];
    };
    const mid = inside ? blockMid(before, after, byteAt) : null;
    const bad: string[] = [];
    let exact = true;
    for (const name of Object.keys(mr)) {
      const m = mr[name], a = ra[name];
      if (m === a) continue;
      exact = false;
      if (inside && (insideOk(name, m, rb[name], a) || (mid && m === mid[name]))) continue;
      const wide = name.length > 1 && !['IM', 'R', 'I', 'IFF1', 'IFF2', 'HALT'].includes(name);
      bad.push(`${name} board ${hx(a, wide ? 4 : 2)}${inside ? ` (before ${hx(rb[name], wide ? 4 : 2)})` : ''} ` +
        `mame ${hx(m, wide ? 4 : 2)}`);
    }
    if (exact) st.regsExact++;
    if (bad.length) fail(f, `registers: ${bad.join(', ')}`);
    const irq = +after.cpu.irqLine;
    if (irq !== (mregs[40] ? 1 : 0) && !(inside && +before.cpu.irqLine === (mregs[40] ? 1 : 0))) {
      fail(f, `IRQ line: board ${irq} mame ${mregs[40]}`);
    }
    // -- save state: continue on boards restored from JSON snapshots
    if (roundTrip > 0 && !machine && f % roundTrip === roundTrip - 1) {
      st.trips++;
      const json = JSON.stringify(board.snapshot()), pjson = JSON.stringify(plain.snapshot());
      const fresh = createBoard(kind, views), freshPlain = createBoard(kind, views);
      try {
        fresh.restore(JSON.parse(json) as BoardSnapshot);
        freshPlain.restore(JSON.parse(pjson) as BoardSnapshot);
      } catch (e) {
        fail(f, `the board's own snapshot does not load: ${(e as Error).message}`);
        break;
      }
      if (JSON.stringify(fresh.snapshot()) !== json) fail(f, 'snapshot round trip changed the state');
      board = fresh;
      plain = freshPlain;
      const tr = probe.trace;
      probe = attachProbe(board, false);
      probe.trace = tr;
      counter = attachCounter(plain);
    }
    if (!ok && !keepGoing) break;
  }
  for (const r of Object.values(files)) r.close();
  if (traceLines.length) {
    const text = traceLines.join(NL) + NL;
    if (traceOut) fs.writeFileSync(traceOut, text); else console.log(text);
  }
  return ok;
}

// ---- main
let allOk = true;
const summary: string[] = [];
for (const set of Object.keys(SETS).filter((s) => !onlySet || s === onlySet)) {
  const setDir = join(dumpDir, set);
  if (!fs.existsSync(setDir)) continue;
  for (const name of fs.readdirSync(setDir).sort()) {
    if (onlyScen && name !== onlyScen) continue;
    const dir = join(setDir, name);
    if (!fs.existsSync(join(dir, 'io.bin')) || !fs.existsSync(join(dir, 'scenario.txt'))) continue;
    const st: Stats = { frames: 0, ramExact: 0, inside: 0, regsExact: 0, skipFrames: 0, skipped: 0, trips: 0,
      past: [], resets: 0, firstFail: null };
    const t0 = Date.now();
    if (!quiet) console.log(`${set}/${name}${machineMode ? ' (through PacMachine, default settings)' : ''}`);
    const ok = await runScenario(set, dir, st);
    allOk = allOk && ok;
    const line = `${ok ? 'PASS' : 'FAIL'} ${set}/${name}${machineMode ? ' (machine)' : ''}: ${st.frames} frames; ` +
      `RAM exact ${st.ramExact}; registers exact ${st.regsExact}, record inside an instruction ${st.inside} ` +
      `(${st.past.length} past the edge${st.past.length ? `: frames ${st.past.slice(0, 12).join(' ')}` +
        (st.past.length > 12 ? ' ...' : '') : ''}); ` +
      `idle skip in ${st.skipFrames} frames (${st.skipped} instructions)` +
      (st.resets ? `; watchdog resets ${st.resets}` : '') + (st.trips ? `; save-state round trips ${st.trips}` : '') +
      ` (${((Date.now() - t0) / 1000).toFixed(1)} s)` + (st.firstFail ? `${NL}     first failure: ${st.firstFail}` : '');
    summary.push(line);
    console.log(line);
  }
}
console.log(NL + summary.join(NL));
if (!summary.length) {
  console.log(`no recording found under ${dumpDir}${onlyScen ? ` named ${onlyScen}` : ''}`);
  allOk = false;
}
console.log(allOk ? 'PAC LOCKSTEP OK' : 'PAC LOCKSTEP FAILED');
process.exit(allOk ? 0 : 1);
