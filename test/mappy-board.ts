// The Super Pac-Man board (src/mappy/board.ts) and its I/O chips (src/mappy/namcoio.ts) on hand-written 6809
// programs: the memory maps and open bus, the latch, the sub CPU's reset line, shared RAM, the sound registers and
// their write hook, the I/O chips' commands (coins, credits, starts, sticks, DIPs through the multiplexer, Pac & Pal's
// coin lockout and lamps), the main IRQ and its acknowledge, the watchdog, the frame length, saved states and their
// rejection, and the tables that time an instruction's bus accesses. No ROM data. Run via `node test/mappy-board.ts`.
// The board against MAME, frame by frame, is test/lockstep/ (it needs the ROMs and MAME's reference dumps).
import {
  createMappyBoard, defaultInputs, stopMask, instructionCycles, instructionBytes, entryCycles,
  FRAME_CYCLES, WATCHDOG_FRAMES, type MappyBoard, type MappyGame, type MappySnapshot,
} from '../src/mappy/board.ts';
import { createNamcoIo, isNamcoIoState } from '../src/mappy/namcoio.ts';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
const h = (v: number) => '0x' + v.toString(16);
const eq = (got: number, want: number, msg: string) => check(got === want, `${msg}: got ${h(got)}, want ${h(want)}`);
const throws = (fn: () => void, msg: string) => {
  try { fn(); } catch { return; }
  check(false, msg + ': did not throw');
};

// ---- ROM images: main A000-FFFF (0x6000 bytes), sub F000-FFFF (0x1000 bytes)
function roms(mainCode: [number, number[]][], subCode: [number, number[]][]) {
  const main = new Uint8Array(0x6000), sub = new Uint8Array(0x1000);
  for (const [at, bytes] of mainCode) main.set(bytes, at - 0xa000);
  for (const [at, bytes] of subCode) sub.set(bytes, at - 0xf000);
  return { main, sub };
}
const vec = (v: number) => [v >> 8, v & 0xff];

// The main program: memory map probes, then the latch (sub CPU, sound, I/O chips, IRQ), the I/O chip commands, a
// sound register and a shared RAM byte; then forever: copy both I/O chips' 32 cells to 0x1100 and feed the watchdog.
// The IRQ handler counts in 0x1200 and acknowledges through latch Q1.
const MAIN: [number, number[]][] = [
  [0xe000, [
    0x10, 0xce, 0x1f, 0xf0,   // E000 LDS #$1FF0
    0x86, 0x55,               // E004 LDA #$55
    0xb7, 0x10, 0x00,         // E006 STA $1000      work RAM
    0xb6, 0x30, 0x00,         // E009 LDA $3000      nothing there: 0
    0xb7, 0x10, 0x01,         // E00C STA $1001
    0xb6, 0x20, 0x00,         // E00F LDA $2000      flip screen: reads 0xFF and sets it
    0xb7, 0x10, 0x02,         // E012 STA $1002
    0xb6, 0x90, 0x00,         // E015 LDA $9000      nothing there: 0
    0xb7, 0x10, 0x03,         // E018 STA $1003
    0xb7, 0x50, 0x0b,         // E01B STA $500B      latch Q5 = 1: the sub CPU runs
    0xb7, 0x50, 0x07,         // E01E STA $5007      Q3 = 1: sound on
    0xb7, 0x50, 0x09,         // E021 STA $5009      Q4 = 1: the I/O chips run
    0x86, 0x04,               // E024 LDA #$04
    0xb7, 0x48, 0x08,         // E026 STA $4808      chip 1: command 4 (coins, credits, starts, sticks)
    0x86, 0x09,               // E029 LDA #$09
    0xb7, 0x48, 0x18,         // E02B STA $4818      chip 2: command 9 (DIPs through the multiplexer)
    0x86, 0x12,               // E02E LDA #$12
    0xb7, 0x40, 0x05,         // E030 STA $4005      sound register 5
    0x86, 0x33,               // E033 LDA #$33
    0xb7, 0x41, 0x01,         // E035 STA $4101      shared RAM (sub 0x0101)
    0x1c, 0xef,               // E038 ANDCC #$EF     IRQ on
    0xb7, 0x50, 0x03,         // E03A STA $5003      Q1 = 1: main IRQ enabled
    0x8e, 0x48, 0x00,         // E03D LDX #$4800
    0xce, 0x11, 0x00,         // E040 LDU #$1100
    0xc6, 0x20,               // E043 LDB #$20
    0xa6, 0x80,               // E045 LDA ,X+
    0xa7, 0xc0,               // E047 STA ,U+
    0x5a,                     // E049 DECB
    0x26, 0xf9,               // E04A BNE $E045
    0xb7, 0x80, 0x00,         // E04C STA $8000      watchdog
    0x20, 0xec,               // E04F BRA $E03D
  ]],
  [0xe100, [
    0x7c, 0x12, 0x00,         // E100 INC $1200
    0xb7, 0x50, 0x02,         // E103 STA $5002      Q1 = 0: clears the IRQ
    0xb7, 0x50, 0x03,         // E106 STA $5003      Q1 = 1
    0x3b,                     // E109 RTI
  ]],
  [0xfff8, [...vec(0xe100), 0, 0, 0, 0, ...vec(0xe000)]],
];
// The sub program: a byte to shared RAM, then forever: copy 0x0101 to 0x0102 and count in 0x0103.
const SUB: [number, number[]][] = [
  [0xf000, [
    0x10, 0xce, 0x03, 0xf0,   // F000 LDS #$03F0
    0x86, 0xaa,               // F004 LDA #$AA
    0xb7, 0x01, 0x00,         // F006 STA $0100
    0xb6, 0x01, 0x01,         // F009 LDA $0101
    0xb7, 0x01, 0x02,         // F00C STA $0102
    0x7c, 0x01, 0x03,         // F00F INC $0103
    0x20, 0xf5,               // F012 BRA $F009
  ]],
  [0xfffe, vec(0xf000)],
];
const STD = roms(MAIN, SUB);
const run = (b: MappyBoard, n: number) => { for (let i = 0; i < n; i++) b.runFrame(); };

// ---- power-on
{
  const b = createMappyBoard('superpac', STD);
  eq(b.latch, 0, 'power-on: latch outputs all 0');
  check(b.io[0].reset && b.io[1].reset, 'power-on: I/O chips held in reset (Q4 = 0)');
  eq(b.watchdog, WATCHDOG_FRAMES, 'power-on: watchdog full');
  eq(b.frames, 0, 'power-on: no frame yet');
  // the latch's reset queues the sub CPU's reset line, which takes hold in the first slice (as in MAME)
  const idle = createMappyBoard('superpac', { main: new Uint8Array(0x6000), sub: new Uint8Array(0x1000) });
  idle.runFrame();
  check(idle.heldInReset(1), 'first frame: sub CPU held in reset (Q5 = 0)');
  check(!idle.heldInReset(0), 'first frame: main CPU runs');
  const d = defaultInputs('superpac');
  eq(d.dsw1, 0xff, 'superpac default DSW1');
  eq(defaultInputs('pacnpal').dsw1, 0x77, 'pacnpal default DSW1');
  eq(d.dsw2, 0xff, 'default DSW2');
}

// ---- memory maps, latch, shared RAM, sound registers, IRQ
{
  const b = createMappyBoard('superpac', STD);
  const writes: number[][] = [];
  b.onSoundWrite = (off, v, cycles, cpu) => writes.push([off, v, cycles, cpu]);
  run(b, 5);
  eq(b.ram[0x1000], 0x55, 'main RAM write');
  eq(b.ram[0x1001], 0x00, 'open bus 0x3000 reads 0');
  eq(b.ram[0x1002], 0xff, 'a read of 0x2000 returns 0xFF');
  eq(b.ram[0x1003], 0x00, 'open bus 0x9000 reads 0');
  check(b.flip, 'a read of 0x2000 sets flip screen');
  eq(b.latch, 0x3a, 'latch Q1 Q3 Q4 Q5 set');
  check(b.soundEnable && b.mainIrqMask && !b.subIrqMask, 'latch outputs: sound on, main IRQ on, sub IRQ off');
  check(!b.heldInReset(1), 'Q5 = 1 lets the sub CPU run');
  check(!b.io[0].reset && !b.io[1].reset, 'Q4 = 1 lets the I/O chips run');
  eq(b.snd[0x100], 0xaa, 'sub write to shared RAM 0x0100');
  eq(b.snd[0x101], 0x33, 'main write to 0x4101 is sub 0x0101');
  eq(b.snd[0x102], 0x33, 'the sub CPU reads what the main CPU wrote');
  check(b.snd[0x103] > 0, 'the sub CPU loops');
  eq(b.snd[5], 0x12, 'main 0x4005 is sound register 5');
  check(writes.length === 1 && writes[0][0] === 5 && writes[0][1] === 0x12 && writes[0][3] === 0 &&
    writes[0][2] > 0 && writes[0][2] < FRAME_CYCLES, 'onSoundWrite: offset, value, cycles into the frame, CPU');
  const irqs = b.ram[0x1200];
  run(b, 10);
  eq(b.ram[0x1200] - irqs, 10, 'one main IRQ per frame, acknowledged through Q1');
  eq(b.resets, 0, 'a fed watchdog never fires');
  eq(b.frames, 15, 'frames counted');
  // the frame: 264 lines of 384 pixels at 6.144 MHz, 25,344 cycles less a hair; MAME's total may run into an instruction
  const total = b.totalCycles(0);
  check(Math.abs(total - 15 * FRAME_CYCLES) <= 20, `main CPU cycles after 15 frames: ${total}`);
  check(b.totalCycles(1) < total, 'the sub CPU counts from its reset');
}

// ---- I/O chips through the board: coins, credits, start, stick, button, DIPs, the multiplexer
{
  const b = createMappyBoard('superpac', STD);
  const cell = (chip: number, k: number) => b.ram[0x1100 + 16 * chip + k] & 0x0f;
  run(b, 4);
  eq(cell(0, 8), 4, 'chip 1 cell 8 holds command 4');
  eq(cell(0, 1), 0, 'no credits');
  b.inputs.coin1 = true;
  b.runFrame();
  eq(b.ports[0], 0x0e, 'COINS port latched at the start of the frame, active low');
  run(b, 2);
  b.inputs.coin1 = false;
  run(b, 3);
  eq(b.io[0].credits, 1, 'one coin, one credit (coinage 1/1 after reset)');
  eq(cell(0, 1), 1, 'credits in BCD, cell 1');
  eq(cell(0, 2), 1, 'cell 2: credits added');
  b.inputs.p1Left = true;
  b.inputs.p1Button = true;
  run(b, 3);
  eq(cell(0, 4), 8, 'P1 stick left in cell 4');
  eq(cell(0, 5), 2, 'P1 button held in cell 5');
  b.inputs.p1Left = false;
  b.inputs.p1Button = false;
  b.inputs.start1 = true;
  run(b, 3);
  b.inputs.start1 = false;
  run(b, 2);
  eq(b.io[0].credits, 0, 'start 1 takes a credit');
  eq(cell(0, 3), 1, 'cell 3: credits taken');
  b.inputs.dsw2 = 0x5a;
  b.inputs.dsw1 = 0x3c;
  b.inputs.cocktail = true;
  run(b, 3);
  eq(cell(1, 0), 0x5, 'chip 2 command 9: DSW2 low nibble through the multiplexer, inverted');
  eq(cell(1, 1), 0xa, 'chip 2 command 9: DSW2 high nibble');
  eq(cell(1, 2), 0x3, 'chip 2 command 9: DSW1 low nibble');
  eq(cell(1, 4), 0xc, 'chip 2 command 9: DSW1 high nibble');
  eq(cell(1, 6), 0x4, 'chip 2 command 9: DSW0 (cocktail on)');
  eq(b.mux, 1, 'command 9 leaves the multiplexer on the high nibble');
}

// ---- Pac & Pal: chip 1's out0 drives the lamps and the coin lockout
{
  const code: [number, number[]][] = [
    [0xe000, [
      0xb7, 0x50, 0x09,       // STA $5009       chips run
      0x86, 0x01,             // LDA #$01
      0xb7, 0x48, 0x08,       // STA $4808       chip 1: command 1 (switches; out0 = cell 9)
      0x86, 0x05,             // LDA #$05
      0xb7, 0x48, 0x09,       // STA $4809       cell 9: LED 0 on, lockout on
      0xb7, 0x80, 0x00,       // STA $8000
      0x20, 0xfb,             // BRA (STA $8000)
    ]],
    [0xfffe, vec(0xe000)],
  ];
  const b = createMappyBoard('pacnpal', roms(code, SUB));
  check(b.io[1].kind === '59xx' && b.io[0].kind === '56xx', 'Pac & Pal: chip 1 56XX, chip 2 59XX');
  run(b, 4);
  check(b.coinLockout, 'out0 bit 2: coin lockout');
  check(b.lamps[0] && !b.lamps[1], 'out0 bits 0-1: start lamps');
  b.inputs.coin1 = true;
  b.runFrame();
  eq(b.ports[0], 0x0f, 'coins do not reach the chips while locked out');
  eq(b.io[0].ram[0], 0, 'chip 1 command 1 sees no coin');
}

// ---- the watchdog: a program that never writes 0x8000 is reset every 8 vblanks
{
  const code = MAIN.map(([at, bytes]): [number, number[]] =>
    at === 0xe000 ? [at, bytes.map((v, i) => (i >= 0x4c && i < 0x4f ? 0x12 : v))] : [at, bytes]);   // NOP x3
  const b = createMappyBoard('superpac', roms(code, SUB));
  run(b, 7);
  eq(b.resets, 0, 'watchdog: no reset within 7 frames');
  run(b, 3);
  eq(b.resets, 1, 'watchdog: reset after 8 vblanks');
  check(b.totalCycles(1) < 2 * FRAME_CYCLES, 'watchdog reset: the latch drops Q5 and the sub CPU starts over');
  run(b, 8);
  eq(b.resets, 2, 'watchdog: again 8 vblanks later');
}

// ---- the sub CPU's reset line
{
  const code: [number, number[]][] = [
    [0xe000, [
      0xb7, 0x50, 0x0b,       // STA $500B   Q5 = 1
      0xb6, 0x40, 0x40,       // LDA $4040   wait until the sub CPU writes shared RAM
      0x27, 0xfb,             // BEQ
      0xb7, 0x50, 0x0a,       // STA $500A   Q5 = 0: hold it again
      0xb7, 0x80, 0x00,       // STA $8000
      0x20, 0xfb,             // BRA
    ]],
    [0xfffe, vec(0xe000)],
  ];
  const sub: [number, number[]][] = [[0xf000, [0x86, 0x01, 0xb7, 0x00, 0x40, 0x20, 0xfe]], [0xfffe, vec(0xf000)]];
  const b = createMappyBoard('superpac', roms(code, sub));
  run(b, 3);
  eq(b.snd[0x40], 1, 'the sub CPU ran after Q5 went to 1');
  check(b.heldInReset(1), 'Q5 back to 0 holds the sub CPU in reset');
  eq(b.latch & 0x20, 0, 'latch Q5 is 0');
}

// ---- saved states
function sameBoard(a: MappyBoard, b: MappyBoard): boolean {
  return JSON.stringify(a.snapshot()) === JSON.stringify(b.snapshot());
}
{
  const a = createMappyBoard('superpac', STD);
  run(a, 12);
  a.inputs.coin1 = true;
  run(a, 3);
  const json = JSON.stringify(a.snapshot());
  const b = createMappyBoard('superpac', STD);
  b.restore(JSON.parse(json) as MappySnapshot);
  check(JSON.stringify(b.snapshot()) === json, 'snapshot: restore then snapshot gives the same state');
  Object.assign(b.inputs, a.inputs);
  for (let i = 0; i < 40; i++) {
    if (i === 5) { a.inputs.coin1 = b.inputs.coin1 = false; }
    a.runFrame();
    b.runFrame();
  }
  check(sameBoard(a, b), 'snapshot: a restored board runs on exactly as the original');
  eq(b.io[0].credits, a.io[0].credits, 'snapshot: credits');

  const base = JSON.parse(json) as MappySnapshot;
  const before = JSON.stringify(b.snapshot());
  const bad: [string, (s: any) => void][] = [
    ['other game', (s) => { s.game = 'pacnpal'; }],
    ['version', (s) => { s.version = 2; }],
    ['RAM length', (s) => { s.ram = s.ram.slice(8); }],
    ['RAM not base64', (s) => { s.ram = '#'.repeat(s.ram.length); }],
    ['CPU state', (s) => { s.main.pc = 0x10000; }],
    ['scheduler row', (s) => { s.sched[1][1] = -1; }],
    ['scheduler row length', (s) => { s.sched[0].push(0); }],
    ['timer', (s) => { s.timers[0][1] = 1e300; }],
    ['open instruction', (s) => { s.open[0] = [1, 2, 3]; }],
    ['line queue', (s) => { s.queues[0] = [7]; }],
    ['watchdog', (s) => { s.watchdog = 0; }],
    ['latch', (s) => { s.latch = 256; }],
    ['I/O chip', (s) => { s.io[0].ram[3] = 16; }],
    ['I/O chip kind', (s) => { s.io = [s.io[1], s.io[0]]; s.io[0].kind = '59xx'; }],
    ['sound time', (s) => { s.soundAbs = 'x'; }],
    ['core ahead of MAME', (s) => { s.main.t = s.sched[0][1] + 1000; }],
    ['not an object', (s) => { for (const k of Object.keys(s)) delete s[k]; }],
  ];
  for (const [what, spoil] of bad) {
    const s = JSON.parse(json);
    spoil(s);
    throws(() => b.restore(s), `restore rejects a damaged snapshot (${what})`);
    check(JSON.stringify(b.snapshot()) === before, `a rejected snapshot leaves the board as it was (${what})`);
  }
  throws(() => b.restore(null as unknown as MappySnapshot), 'restore rejects null');
  const p = createMappyBoard('pacnpal', STD);
  throws(() => p.restore(base), 'restore rejects a snapshot of the other board');
}

// ---- programs timed against the frame end: ROMs of NOPs with every vector at the start (main A000, sub F000)
function nopRoms(mainProg: number[], subProg: number[] = [0x20, 0xfe]) {
  const main = new Uint8Array(0x6000).fill(0x12), sub = new Uint8Array(0x1000).fill(0x12);
  for (let v = 0x5ff2; v < 0x6000; v += 2) { main[v] = 0xa0; main[v + 1] = 0x00; }
  for (let v = 0x0ff2; v < 0x1000; v += 2) { sub[v] = 0xf0; sub[v + 1] = 0x00; }
  main.set(mainProg, 0);
  sub.set(subProg, 0);
  return { main, sub };
}
/** A delay loop of about `delay` x 8 cycles, then `pad` cycles of NOP (2) and BRN (3): code that reaches its end at
 *  a chosen cycle of the first frame. */
const delayed = (delay: number, pad: number) => [
  0x8e, delay >> 8, delay & 0xff,   // LDX #delay
  0x30, 0x1f,                       // LEAX -1,X
  0x26, 0xfc,                       // BNE (back to LEAX)
  ...Array(pad >> 1).fill(0x12), ...(pad & 1 ? [0x21, 0x00] : []),
];
/** Whether MAME's stop inside the step a CPU is inside (if any) is one its 6809 can make (stopMask). */
function stopAllowed(s: MappySnapshot, i: 0 | 1): boolean {
  if (s.open[i].length === 0) return true;
  const r = s.sched[i], k = r[1] - r[7];
  return ((r[9] >> k) & 1) === 0;
}
/** The board's own snapshot goes through JSON into a new board, which must give it back and run on the same. */
function roundTrip(b: MappyBoard, game: MappyGame, r: { main: Uint8Array; sub: Uint8Array }, what: string) {
  const json = JSON.stringify(b.snapshot());
  const c = createMappyBoard(game, r);
  try {
    c.restore(JSON.parse(json) as MappySnapshot);
  } catch (e) {
    check(false, `${what}: the board's own snapshot is rejected (${(e as Error).message})`);
    return;
  }
  check(JSON.stringify(c.snapshot()) === json, `${what}: restore then snapshot gives the same state`);
  b.runFrame();
  c.runFrame();
  check(sameBoard(b, c), `${what}: the restored board runs on as the original`);
}

// ---- a step MAME stops inside twice: the main CPU clears its IRQ mask (a line change, which ends the slice) a few
// cycles before the vblank while the sub CPU is inside a MUL, which has no bus access left after its third cycle and
// where MAME cannot stop from its fourth cycle to its last: the vblank's slice end then falls inside it too, and the
// sub CPU must run the MUL to its end
{
  const SUB_MUL = [0x3d, 0x3d, 0x3d, 0x3d, 0x3d, 0x3d, 0x20, 0xf8];       // MUL x6, BRA
  let toEnd = 0;
  for (let delay = 3160; delay <= 3166; delay++) {
    for (let pad = 0; pad < 16; pad++) {
      const main = [0xb7, 0x50, 0x0b, 0xb7, 0x50, 0x03, ...delayed(delay, pad), 0xb7, 0x50, 0x02, 0x20, 0xfe];
      const r = nopRoms(main, SUB_MUL);
      const b = createMappyBoard('superpac', r, { probe: true });
      b.runFrame();
      const s = b.snapshot();
      // the sub CPU's last step a MUL that MAME ran to its end, past the vblank
      const p = b.probes![1];
      if (p.end - p.start === 11 && p.end === b.totalCycles(1) && s.sched[1][0] > 0) toEnd++;
      check(stopAllowed(s, 0) && stopAllowed(s, 1), `MUL case ${delay}/${pad}: MAME stops only where its 6809 can`);
      roundTrip(b, 'superpac', r, `MUL case ${delay}/${pad}`);
    }
  }
  check(toEnd > 0, `MUL cases: some frame ends with a MUL run to its end past the vblank (${toEnd})`);
}

// ---- a prefix after a prefix (10 10 FE 00 00, LDS $0000) running over the vblank: the core runs it as two steps
{
  for (let pad = 0; pad < 20; pad++) {
    const r = nopRoms([...delayed(3164, pad), 0x10, 0x10, 0xfe, 0x00, 0x00, 0x20, 0xfe]);
    const b = createMappyBoard('superpac', r, { probe: true });
    b.runFrame();
    roundTrip(b, 'superpac', r, `double prefix case ${pad}`);
  }
}

// ---- the board as the app runs it (no probes: whole instructions while each surely ends inside the block, spin
// loops counted a turn at a time no more) against the board with probes (every step near a block end timed, every
// instruction run): the same state after every frame and the same sound writes at the same times. Both CPUs run a
// loop of mixed instructions (indexed indirect, MUL, pushes and pulls, page 2, JSR/RTS, a long branch,
// read-modify-write, sound register and I/O chip accesses, latch writes that queue line changes, a PSHU into the
// latch that queues two in one instruction) with IRQs and RTI, from 8 starting points; and the same with a spin loop
// on each CPU: the main CPU waits for its IRQ to set a flag in RAM, the sub CPU for the main CPU to set one in the
// shared RAM, as the games do.
{
  function mixRoms(padMain: number, padSub: number, spin: boolean) {
    const L = 0xa015 + padMain;
    const loop = [
      ...(spin ? [0x7f, 0x00, 0x80] : []),            // L: (CLR $0080)
      0xb7, 0x80, 0x00,                               // STA $8000
      0x8e, 0x08, 0x00, 0xa6, 0x80,                   // LDX #$0800, LDA ,X+
      0xb7, 0x40, 0x05,                               // STA $4005 (sound register)
      0x31, 0x9d, 0x00, 0x40,                         // LEAY [$0040,PCR]
      0x3d, 0x34, 0x36, 0x35, 0x36,                   // MUL, PSHS A,B,X,Y, PULS A,B,X,Y
      0x10, 0xbe, 0x08, 0x10, 0x10, 0xac, 0x81,       // LDY $0810, CMPY ,X++
      0xbd, 0, 0,                                     // JSR subr (below)
      0x10, 0x21, 0x00, 0x00,                         // LBRN
      0xfd, 0x40, 0x10, 0x7c, 0x08, 0x20,             // STD $4010 (two sound registers), INC $0820
      0xb6, 0x48, 0x00,                               // LDA $4800 (I/O chip)
      0xb7, 0x50, 0x02, 0xb7, 0x50, 0x03,             // Q1 := 0 (clears the main IRQ), Q1 := 1
      0xce, 0x50, 0x04, 0x36, 0x0f,                   // LDU #$5004, PSHU CC,A,B,DP: latch 3, 2 (Q1 := 0), 1, 0 (Q0 := 0)
      0xb7, 0x50, 0x01, 0xb7, 0x50, 0x03,             // Q0 := 1, Q1 := 1
      ...(spin ? [0x7c, 0x40, 0xfb, 0x96, 0x80, 0x27, 0xfc] : []),   // (INC $40FB; LDA <$80, BEQ *: wait for the IRQ)
    ];
    const subr = L + loop.length + 2, irq = subr + 1;
    const jsr = loop.indexOf(0xbd);
    loop[jsr + 1] = subr >> 8;
    loop[jsr + 2] = subr & 0xff;
    const main = [
      0x10, 0xce, 0x1f, 0x80,                         // LDS #$1F80
      0xb7, 0x50, 0x03, 0xb7, 0x50, 0x01,             // latch Q1, Q0: main and sub IRQ enabled
      0xb7, 0x50, 0x07, 0xb7, 0x50, 0x09, 0xb7, 0x50, 0x0b,   // Q3 sound, Q4 I/O chips, Q5 sub CPU running
      0x1c, 0xef,                                     // ANDCC #$EF
      ...Array(padMain).fill(0x12),
      ...loop,
      0x20, (-(loop.length + 2)) & 0xff,              // BRA L
      0x39,                                           // subr: RTS
      ...(spin ? [0x7c, 0x00, 0x80] : []),            // irq: (INC $0080)
      0xb7, 0x50, 0x02, 0xb7, 0x50, 0x03, 0x3b,       // clear and enable the main IRQ, RTI
    ];
    const M = 0xf006 + padSub;
    const sloop = [
      ...(spin ? [0x0f, 0xfb, 0x96, 0xfb, 0x27, 0xfc] : []),   // M: (CLR <$FB; LDA <$FB, BEQ *: wait for the main CPU)
      0xb6, 0x00, 0x40, 0xb7, 0x00, 0x10,             // LDA $0040, STA $0010 (sound register)
      0x3d, 0xe6, 0x9f, 0x00, 0x50,                   // MUL, LDB [$0050]
      0x34, 0x06, 0x35, 0x06,                         // PSHS A,B, PULS A,B
    ];
    const irqs = M + sloop.length + 2;
    const sub = [
      0x10, 0xce, 0x03, 0xf0, 0x1c, 0xef,             // LDS #$03F0, ANDCC #$EF
      ...Array(padSub).fill(0x12),
      ...sloop,
      0x20, (-(sloop.length + 2)) & 0xff,             // BRA M
      0xb7, 0x20, 0x00, 0xb7, 0x20, 0x01, 0x3b,       // irqs: clear and enable the sub IRQ, RTI
    ];
    check(main[subr - 0xa000] === 0x39 && main[irq - 0xa000] === (spin ? 0x7c : 0xb7) &&
      sub[irqs - 0xf000] === 0xb7, 'mix program: addresses');
    const r = nopRoms(main, sub);
    r.main.set([irq >> 8, irq & 0xff], 0x5ff8);
    r.sub.set([irqs >> 8, irqs & 0xff], 0x0ff8);
    return r;
  }
  for (const spin of [false, true]) {
    const inside = [0, 0];
    let writes = 0, diff = 0;
    for (let pad = 0; pad < 8; pad++) {
      const r = mixRoms(pad, (pad * 3) % 5, spin);
      const a = createMappyBoard('superpac', r, { probe: true }), b = createMappyBoard('superpac', r);
      const la: number[] = [], lb: number[] = [];
      a.onSoundWrite = (o, v, c, cpu) => { la.push(o, v, c, cpu); };
      b.onSoundWrite = (o, v, c, cpu) => { lb.push(o, v, c, cpu); };
      for (let f = 0; f < 40; f++) {
        a.runFrame();
        b.runFrame();
        const s = a.snapshot();
        if (JSON.stringify(s) !== JSON.stringify(b.snapshot()) || la.join() !== lb.join() ||
            a.main.ic !== b.main.ic || a.sub.ic !== b.sub.ic) {
          if (diff++ < 3) check(false, `mix ${pad}${spin ? ' with spin loops' : ''}, frame ${f}: the board without ` +
            'probes differs from the one with');
          break;
        }
        for (const i of [0, 1]) if (s.open[i].length > 0) inside[i]++;
        writes += la.length / 4;
        la.length = 0;
        lb.length = 0;
      }
    }
    check(inside[0] > 20 && inside[1] > 20 && writes > (spin ? 200 : 1000),
      `mix${spin ? ' with spin loops' : ''}: frames ending inside an instruction ${inside}, sound writes ${writes}`);
  }
}

// ---- flip on a read of 0x2000 happens at the read's cycle, also when the read comes after the vblank: a loop of
// LDA $2000 (flip := 1 at its last cycle), STB $2000 (B = 0: flip := 0 at its last cycle), the watchdog and 8 cycles
// more (23 in all, so the frame end falls at every point of the loop in turn)
{
  const LDA = 0xa001, STB = 0xa004;
  const r = nopRoms([
    0x5f,                       // A000 CLRB
    0xb6, 0x20, 0x00,           // A001 LDA $2000
    0xf7, 0x20, 0x00,           // A004 STB $2000
    0xf7, 0x80, 0x00,           // A007 STB $8000
    0x12,                       // A00A NOP
    0x21, 0x00,                 // A00B BRN
    0x20, 0xf2,                 // A00D BRA $A001
  ]);
  let b = createMappyBoard('superpac', r);
  let inLda = 0, flipped = 0;
  for (let f = 0; f < 60; f++) {
    b.runFrame();
    const s = b.snapshot();
    // the instruction under way at the frame end: the one MAME is inside, else the next one
    const at = s.open[0].length > 0 ? s.open[0][5] : b.main.pc;
    if (s.open[0].length > 0 && at === LDA) inLda++;
    const want = at === STB;                                   // after LDA's read and before STB's write
    if (want) flipped++;
    check(b.flip === want, `flip at the end of frame ${f}: ${b.flip}, want ${want} (at ${h(at)})`);
    const c = createMappyBoard('superpac', r);                 // and through a save state, every frame
    c.restore(JSON.parse(JSON.stringify(s)) as MappySnapshot);
    b = c;
  }
  check(inLda > 0 && flipped > 0, `flip: frames ended inside LDA $2000 (${inLda}) and before STB $2000 (${flipped})`);
}

// ---- powerOn() is a cold start: a used board equals a new one, the I/O chips' coin and button memory included
{
  const a = createMappyBoard('superpac', STD);
  run(a, 10);
  a.inputs.coin1 = true;
  a.inputs.start1 = true;
  run(a, 3);
  check(a.io[0].lastCoins !== 0 || a.io[0].lastButtons !== 0, 'cold start: the used board saw the coin and start');
  a.powerOn();
  const b = createMappyBoard('superpac', STD);
  check(sameBoard(a, b), 'cold start: powerOn() gives the state of a new board');
  Object.assign(b.inputs, a.inputs);                         // coin and start still held: both see a new edge
  run(a, 20);
  run(b, 20);
  check(sameBoard(a, b), 'cold start: with the same inputs, the used board runs on as a new one');
  eq(a.io[0].credits, b.io[0].credits, 'cold start: credits');
}

// ---- damaged snapshots: one field at a time, each mutant must be rejected (board unchanged) or run 200 frames
// within bounds and then save and restore again. The program idles in SYNC and feeds the watchdog from its vblank
// IRQ, so that frames cost little; its first frame ends inside a PSHS with pushes still to come. Bases: power-on
// (line changes queued), the end of that first frame, and a later frame (the sub CPU held in reset).
{
  type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
  const fuzzRoms = (delay: number, pad: number) => {
    const prog = [
      0x10, 0xce, 0x1f, 0xf0,                 // LDS #$1FF0
      ...delayed(delay, pad),
      0x34, 0xff,                             // PSHS all, over the first frame end
      0x32, 0x6c,                             // LEAS 12,S
      0xb7, 0x50, 0x03,                       // STA $5003   main IRQ on
      0x1c, 0xef,                             // ANDCC #$EF
      0x13,                                   // SYNC
      0x20, 0xfd,                             // BRA (to SYNC)
    ];
    const irq = 0xa000 + prog.length;
    prog.push(0xb7, 0x80, 0x00, 0xb7, 0x50, 0x02, 0xb7, 0x50, 0x03, 0x3b);   // watchdog, IRQ acknowledge, RTI
    const r = nopRoms(prog);
    r.main.set(vec(irq), 0x5ff8);
    return r;
  };
  let r = fuzzRoms(3164, 0), inside: MappySnapshot | null = null;
  for (let delay = 3163; delay <= 3165 && !inside; delay++) {
    for (let pad = 0; pad < 16 && !inside; pad++) {
      r = fuzzRoms(delay, pad);
      const b = createMappyBoard('superpac', r);
      b.runFrame();
      const s = b.snapshot();
      if (s.open[0].length > 14 && s.open[0][5] === 0xa000 + 4 + delayed(delay, pad).length) inside = s;
    }
  }
  check(inside !== null, 'fuzz: a frame end inside the PSHS, with pushes to come');
  const later = createMappyBoard('superpac', r);
  run(later, 4);
  const bases: [string, MappySnapshot][] = [
    ['power-on', createMappyBoard('superpac', r).snapshot()],
    ['inside', inside ?? later.snapshot()],
    ['sub held', later.snapshot()],
  ];
  check(bases[0][1].queues.some((q) => q.length > 0), 'fuzz: the power-on base has line changes queued');
  check(bases[2][1].sched[1][3] !== 0, 'fuzz: a base with the sub CPU held in reset');
  const numbers = (v: number): Json[] => [0, -1, v + 1, 2 ** 31, 2 ** 53, 1e300, 0.5, NaN, Infinity, null, '1'];
  const board = createMappyBoard('superpac', r), spare = createMappyBoard('superpac', r);
  let mutants = 0, accepted = 0;
  for (const [name, base] of bases) {
    const baseJson = JSON.stringify(base);
    // every leaf, and every array and object, by path
    const nodes: [(string | number)[], Json][] = [];
    const walk = (v: Json, p: (string | number)[]) => {
      nodes.push([p, v]);
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...p, i]));
      else if (v !== null && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], [...p, k]);
    };
    walk(JSON.parse(baseJson) as Json, []);
    for (const [p, v] of nodes) {
      if (p.length === 0) continue;
      const variants: ((x: Json) => Json | undefined)[] = [];
      const put = (n: Json | undefined) => variants.push(() => n);
      if (typeof v === 'number') numbers(v).forEach(put);
      else if (typeof v === 'string') ['', 'x', v.slice(1), v + 'AAAA', '#'.repeat(v.length), 0, null].forEach(put);
      else if (typeof v === 'boolean') [!v, 0, 1, null, 'true'].forEach(put);
      else if (Array.isArray(v)) {
        [null, {}, 'x'].forEach(put);
        variants.push((x) => { (x as Json[]).pop(); return x; });
        variants.push((x) => { (x as Json[]).push(0); return x; });
        variants.push((x) => { (x as Json[]).length += 1; return x; });   // a hole at the end
        variants.push((x) => { delete (x as Json[])[0]; return x; });     // a hole at the start
      } else if (v !== null && typeof v === 'object') [null, [], 'x', {}].forEach(put);
      put(undefined);                                          // the field missing
      for (const variant of variants) {
        const s = JSON.parse(baseJson) as Record<string | number, Json>;
        let parent = s;
        for (let k = 0; k < p.length - 1; k++) parent = parent[p[k]] as Record<string | number, Json>;
        const key = p[p.length - 1], n = variant(parent[key]);
        if (n === undefined) delete parent[key];
        else parent[key] = n;
        mutants++;
        board.restore(JSON.parse(baseJson) as MappySnapshot);
        const before = JSON.stringify(board.snapshot());
        const what = `fuzz ${name} ${p.join('.')}`;
        try {
          board.restore(s as unknown as MappySnapshot);
        } catch {
          check(JSON.stringify(board.snapshot()) === before, `${what}: a rejected snapshot changed the board`);
          continue;
        }
        accepted++;
        const m0 = Date.now();
        try {
          for (let f = 0; f < 200; f++) {
            const c0 = [board.totalCycles(0), board.totalCycles(1)];
            board.runFrame();
            for (const i of [0, 1] as const) {
              const c1 = board.totalCycles(i);
              if (c1 > c0[i] + 2 * FRAME_CYCLES) throw new Error(`CPU ${i} ran ${c1 - c0[i]} cycles in one frame`);
            }
          }
          spare.restore(JSON.parse(JSON.stringify(board.snapshot())) as MappySnapshot);
        } catch (e) {
          check(false, `${what}: accepted, then ${(e as Error).message}`);
        }
        if (Date.now() - m0 > 5000) check(false, `${what}: 200 frames took ${Date.now() - m0} ms`);
      }
    }
  }
  check(mutants > 5000 && accepted > 100, `fuzz: ${mutants} mutants, ${accepted} accepted`);
}

// ---- ROM sizes
throws(() => createMappyBoard('superpac', { main: new Uint8Array(0x5000), sub: new Uint8Array(0x1000) }), 'main ROM size');
throws(() => createMappyBoard('superpac', { main: new Uint8Array(0x4000), sub: new Uint8Array(0x800) }), 'sub ROM size');
throws(() => createMappyBoard('mappy' as MappyGame, STD), 'unknown variant');
{
  // a 0x4000-byte main ROM sits at C000; A000-BFFF reads 0
  const main = new Uint8Array(0x4000);
  main.set([0xb6, 0xa0, 0x00, 0xb7, 0x10, 0x00, 0x20, 0xfe], 0x2000);   // E000: LDA $A000; STA $1000; BRA *
  main.set(vec(0xe000), 0x3ffe);
  const b = createMappyBoard('superpac', { main, sub: new Uint8Array(0x1000) });
  b.ram[0x1000] = 0x77;
  b.runFrame();
  eq(b.ram[0x1000], 0, 'a 0x4000-byte main ROM: A000 reads 0');
}

// ---- the I/O chips alone
{
  const c = createNamcoIo('56xx');
  c.powerOn();
  const none = () => 0x0f;
  const out: number[] = [];
  const o = (p: number, v: number) => out.push(p, v);
  for (const [k, v] of [[8, 2], [9, 2], [10, 1], [11, 1], [12, 3]]) c.write(k, v);
  c.run(none, o);
  check(c.coinsPerCred[0] === 2 && c.credsPerCoin[0] === 1 && c.coinsPerCred[1] === 1 && c.credsPerCoin[1] === 3,
    '56XX command 2 sets the coinage');
  c.write(8, 4);
  let coins = 0x0f;
  const inp = (p: number) => (p === 0 ? coins : 0x0f);
  const pulse = (bit: number) => { coins = 0x0f & ~bit; c.run(inp, o); coins = 0x0f; c.run(inp, o); };
  pulse(1);
  eq(c.credits, 0, '2 coins per credit: one coin is not enough');
  pulse(1);
  eq(c.credits, 1, '2 coins per credit: the second coin gives one');
  pulse(2);
  eq(c.credits, 4, 'slot 2: one coin, 3 credits');
  for (let i = 0; i < 8; i++) pulse(8);                       // service coins: one credit each
  eq(c.credits, 12, 'service coin: one credit each');
  eq(c.read(0), 0xf1, 'BCD tens in cell 0 (read as 0xF0 | cell)');
  eq(c.read(1), 0xf2, 'BCD units in cell 1');
  const st = c.state();
  check(isNamcoIoState(st, '56xx') && !isNamcoIoState(st, '59xx'), 'chip state validates for its kind only');
  const d = createNamcoIo('56xx');
  d.load(st);
  eq(d.credits, 12, 'chip state round trip');
  throws(() => d.load({ ...st, ram: st.ram.map(() => 16) }), 'chip load rejects a bad cell');
  check(d.credits === 12, 'a rejected chip state changes nothing');
  c.setReset(true);
  eq(c.credits, 0, 'holding reset clears the credits');
  c.write(8, 1);
  c.setReset(false);
  c.run((p) => [0x0e, 0x0d, 0x0b, 0x07][p], o);
  check([0, 1, 2, 3].every((k) => c.ram[k] === [1, 2, 4, 8][k]), '56XX command 1 reads the four ports inverted');
  const n = createNamcoIo('59xx');
  n.write(8, 3);
  n.run((p) => [0x0e, 0x0d, 0x0b, 0x07][p], o);
  check(n.ram[4] === 1 && n.ram[5] === 4 && n.ram[6] === 2 && n.ram[7] === 8, '59XX command 3: ports 1 and 2 swapped');
}

// ---- the tables that place an instruction's bus accesses on MAME's cycles
{
  const out = new Int32Array(16);
  const W = (...w: number[]) => Uint8Array.from(w);
  const at = (n: number) => Array.from(out.subarray(0, n)).join(',');
  check(instructionCycles(1, 0xb7, 0x40, 5, W(1), 0, 1, out) && at(1) === '5', 'STA ext: the write on its last cycle');
  check(instructionCycles(1, 0xec, 0x84, 5, W(0, 0), 0, 2, out) && at(2) === '4,5', 'LDD ,X: reads on cycles 4, 5');
  check(instructionCycles(1, 0xbd, 0xe0, 8, W(1, 1), 0, 2, out) && at(2) === '7,8', 'JSR ext: pushes on 7, 8');
  check(instructionCycles(1, 0x7a, 0x40, 7, W(0, 1), 0, 2, out) && at(2) === '5,7', 'DEC ext: read 5, write 7');
  check(instructionCycles(1, 0x34, 0x06, 7, W(0, 1, 1), 0, 3, out) && at(3) === '5,6,7', 'PSHS A,B');
  check(instructionCycles(1, 0x35, 0x06, 7, W(0, 0, 0), 0, 3, out) && at(3) === '5,6,7', 'PULS A,B');
  check(instructionCycles(1, 0x39, 0, 5, W(0, 0, 0), 0, 3, out) && at(3) === '3,4,5', 'RTS');
  check(instructionCycles(1, 0xa6, 0x94, 7, W(0, 0, 0), 0, 3, out) && at(3) === '4,5,7', 'LDA [,X]: pointer, data');
  check(instructionCycles(2, 0xae, 0x84, 7, W(0, 0), 0, 2, out) && at(2) === '6,7', 'LDY ,X (page 2)');
  check(instructionCycles(1, 0xb3, 0x40, 7, W(0, 0), 0, 2, out) && at(2) === '5,6', 'SUBD ext: two reads, a dummy');
  check(!instructionCycles(1, 0xb7, 0x40, 5, W(0, 0), 0, 2, out), 'an access pattern the opcode cannot have');
  check(entryCycles(19, W(1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0), 0, 14, out) &&
    at(14) === '4,5,6,7,8,9,10,11,12,13,14,15,17,18', 'IRQ entry: 12 pushes, the vector');
  eq(stopMask(1, 0xf7, 0x80), 0, 'STB ext is not indexed (no stop limits)');
  eq(stopMask(1, 0xa7, 0x80), 0b10000, 'STA ,X+: no stop inside the 2-cycle dummy');
  eq(instructionBytes(1, 0x6e, 0x95), 2, 'JMP [B,X]: 2 bytes');
  eq(instructionBytes(1, 0xa6, 0x89), 4, 'LDA n16,X: 4 bytes');
  eq(instructionBytes(2, 0xce, 0), 4, 'LDS #: 4 bytes');
  eq(instructionBytes(1, 0x8e, 0), 3, 'LDX #: 3 bytes');
}

if (fails) {
  console.error(`${fails} failure(s)`);
  process.exit(1);
}
console.log('MAPPY BOARD OK');
