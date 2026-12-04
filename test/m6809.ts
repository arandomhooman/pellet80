// The 6809 core (m6809.mjs) on hand-written programs: cycle counts from Table C-1 of the Motorola MC6809
// programming manual, every indexed postbyte form from Table 2-1, the flags of every instruction group, branches,
// TFR/EXG, the stacks, the interrupts (NMI, FIRQ, IRQ, SWI 1-3, SYNC, CWAI, reset), the undocumented opcodes as
// MAME 0.289's mc6809 runs them, saved states and the bus accesses. No ROM data. Run via `node test/m6809.ts`.
import {
  createM6809, isM6809State, type M6809, type M6809State,
  CC_C, CC_V, CC_Z, CC_N, CC_I, CC_H, CC_F, CC_E,
} from '../src/m6809/m6809.mjs';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
const h = (v: number) => '0x' + v.toString(16);
const eq = (got: number, want: number, msg: string) => check(got === want, `${msg}: got ${h(got)}, want ${h(want)}`);

// ---- a 64 KB RAM machine; code at 0x1000, vectors to fixed handler addresses
const mem = new Uint8Array(0x10000);
let log: string[] | null = null;
const bus = {
  read(a: number) { if (log) log.push('r' + a.toString(16)); return mem[a]; },
  write(a: number, v: number) { if (log) log.push('w' + a.toString(16)); mem[a] = v; },
};
const CODE = 0x1000, IRQH = 0x2000, FIRQH = 0x2100, NMIH = 0x2200, SWIH = 0x2300, SWI2H = 0x2400, SWI3H = 0x2500;
type Regs = Partial<Record<'a' | 'b' | 'd' | 'dp' | 'cc' | 'x' | 'y' | 'u' | 's' | 'pc', number>>;
function setVec(at: number, v: number) { mem[at] = v >> 8; mem[at + 1] = v & 0xff; }
/** Fresh memory and CPU, out of reset (the reset vector fetch done), with code at 0x1000 and the given registers. */
function machine(code: number[], regs: Regs = {}): M6809 {
  mem.fill(0);
  mem.set(code, CODE);
  setVec(0xfffe, CODE); setVec(0xfff8, IRQH); setVec(0xfff6, FIRQH); setVec(0xfffc, NMIH);
  setVec(0xfffa, SWIH); setVec(0xfff4, SWI2H); setVec(0xfff2, SWI3H);
  const cpu = createM6809(bus);
  cpu.step();
  cpu.x = 0x3000; cpu.y = 0x3100; cpu.u = 0x3200; cpu.s = 0x3800; cpu.dp = 0x30; cpu.cc = 0;
  Object.assign(cpu, regs);
  return cpu;
}
/** Run one step of `code` and return the CPU and the cycles it took. */
function one(code: number[], regs: Regs = {}, prep?: () => void) {
  const cpu = machine(code, regs);
  prep?.();
  const cycles = cpu.step();
  return { cpu, cycles };
}

// ---- power-on and reset
{
  mem.fill(0);
  setVec(0xfffe, 0x1234);
  const cpu = createM6809(bus);
  eq(cpu.step(), 4, 'reset: the vector fetch takes 4 cycles');
  eq(cpu.pc, 0x1234, 'reset: PC from 0xFFFE');
  eq(cpu.cc, CC_I | CC_F, 'reset: I and F set (all other bits 0 at power-on)');
  eq(cpu.dp, 0, 'reset: DP = 0');
  cpu.dp = 0x55; cpu.cc = CC_C; cpu.a = 0x11;
  cpu.reset();
  eq(cpu.dp, 0, 'reset(): DP cleared at once');
  eq(cpu.cc, CC_C | CC_I | CC_F, 'reset(): I and F set, the rest kept');
  eq(cpu.step(), 4, 'reset(): the next step fetches the vector');
  eq(cpu.a, 0x11, 'reset(): A kept');
}

// ---- cycles: Table C-1 (DP = 0x30, X/Y/U = 0x3000.., S = 0x3800; ",X" postbyte 0x84 for the indexed column)
{
  const cases: [string, number[], number][] = [];
  const add = (name: string, bytes: number[], cyc: number) => cases.push([name, bytes, cyc]);
  // read-modify-write group: NEG COM LSR ROR ASR ASL ROL DEC INC TST CLR
  for (const [n, lo] of [['NEG', 0x0], ['COM', 0x3], ['LSR', 0x4], ['ROR', 0x6], ['ASR', 0x7], ['ASL', 0x8],
    ['ROL', 0x9], ['DEC', 0xa], ['INC', 0xc], ['TST', 0xd], ['CLR', 0xf]] as [string, number][]) {
    add(n + 'A', [0x40 | lo], 2); add(n + 'B', [0x50 | lo], 2);
    add(n + ' direct', [0x00 | lo, 0x10], 6); add(n + ' indexed', [0x60 | lo, 0x84], 6);
    add(n + ' extended', [0x70 | lo, 0x30, 0x10], 7);
  }
  add('JMP direct', [0x0e, 0x10], 3); add('JMP indexed', [0x6e, 0x84], 3); add('JMP extended', [0x7e, 0x30, 0x10], 4);
  // inherent and immediate odds and ends
  add('NOP', [0x12], 2); add('DAA', [0x19], 2); add('SEX', [0x1d], 2); add('ABX', [0x3a], 3); add('MUL', [0x3d], 11);
  add('RTS', [0x39], 5); add('SWI', [0x3f], 19); add('SWI2', [0x10, 0x3f], 20); add('SWI3', [0x11, 0x3f], 20);
  add('ORCC', [0x1a, 0x00], 3); add('ANDCC', [0x1c, 0xff], 3); add('EXG', [0x1e, 0x12], 8); add('TFR', [0x1f, 0x12], 6);
  add('LBRA', [0x16, 0x00, 0x00], 5); add('LBSR', [0x17, 0x00, 0x00], 9); add('BSR', [0x8d, 0x00], 7);
  for (let op = 0x20; op <= 0x2f; op++) add('short branch ' + h(op), [op, 0x00], 3);
  add('LEAX', [0x30, 0x84], 4); add('LEAY', [0x31, 0x84], 4); add('LEAS', [0x32, 0x84], 4); add('LEAU', [0x33, 0x84], 4);
  add('PSHS none', [0x34, 0x00], 5); add('PSHS all', [0x34, 0xff], 17); add('PULS all', [0x35, 0xff], 17);
  add('PSHU CC', [0x36, 0x01], 6); add('PULU S', [0x37, 0x40], 7); add('PSHS PC,X', [0x34, 0x90], 9);
  // the 8-bit accumulator group: immediate 2, direct 4, indexed 4+, extended 5
  for (const lo of [0x0, 0x1, 0x2, 0x4, 0x5, 0x6, 0x8, 0x9, 0xa, 0xb]) {
    for (const hiA of [0x80, 0xc0]) {
      add(h(hiA | lo) + ' immediate', [hiA | lo, 0x01], 2);
      add(h(hiA | 0x10 | lo) + ' direct', [hiA | 0x10 | lo, 0x10], 4);
      add(h(hiA | 0x20 | lo) + ' indexed', [hiA | 0x20 | lo, 0x84], 4);
      add(h(hiA | 0x30 | lo) + ' extended', [hiA | 0x30 | lo, 0x30, 0x10], 5);
    }
  }
  add('STA direct', [0x97, 0x10], 4); add('STA indexed', [0xa7, 0x84], 4); add('STA extended', [0xb7, 0x30, 0x10], 5);
  add('STB direct', [0xd7, 0x10], 4); add('STB indexed', [0xe7, 0x84], 4); add('STB extended', [0xf7, 0x30, 0x10], 5);
  // 16-bit: SUBD CMPX ADDD 4/6/6+/7, LDX LDD LDU 3/5/5+/6, STX STD STU -/5/5+/6, JSR 7/7+/8
  for (const op of [0x83, 0x8c, 0xc3]) {
    add(h(op) + ' #', [op, 0x00, 0x01], 4); add(h(op | 0x10) + ' dir', [op | 0x10, 0x10], 6);
    add(h(op | 0x20) + ' idx', [op | 0x20, 0x84], 6); add(h(op | 0x30) + ' ext', [op | 0x30, 0x30, 0x10], 7);
  }
  for (const op of [0x8e, 0xcc, 0xce]) {
    add(h(op) + ' #', [op, 0x00, 0x01], 3); add(h(op | 0x10) + ' dir', [op | 0x10, 0x10], 5);
    add(h(op | 0x20) + ' idx', [op | 0x20, 0x84], 5); add(h(op | 0x30) + ' ext', [op | 0x30, 0x30, 0x10], 6);
  }
  for (const op of [0x9f, 0xdd, 0xdf]) {                // direct opcodes; indexed is +0x10, extended +0x20
    add(h(op) + ' dir', [op, 0x10], 5); add(h(op + 0x10) + ' idx', [op + 0x10, 0x84], 5);
    add(h(op + 0x20) + ' ext', [op + 0x20, 0x30, 0x10], 6);
  }
  add('JSR direct', [0x9d, 0x10], 7); add('JSR indexed', [0xad, 0x84], 7); add('JSR extended', [0xbd, 0x30, 0x10], 8);
  // pages 2 and 3: CMPD CMPY CMPU CMPS 5/7/7+/8, LDY LDS 4/6/6+/7, STY STS 6/6+/7
  for (const [p, op] of [[0x10, 0x83], [0x10, 0x8c], [0x11, 0x83], [0x11, 0x8c]]) {
    add(h(p) + h(op) + ' #', [p, op, 0x00, 0x01], 5); add(h(p) + h(op | 0x10) + ' dir', [p, op | 0x10, 0x10], 7);
    add(h(p) + h(op | 0x20) + ' idx', [p, op | 0x20, 0x84], 7);
    add(h(p) + h(op | 0x30) + ' ext', [p, op | 0x30, 0x30, 0x10], 8);
  }
  for (const op of [0x8e, 0xce]) {
    add('10' + h(op) + ' #', [0x10, op, 0x00, 0x01], 4); add('10' + h(op | 0x10) + ' dir', [0x10, op | 0x10, 0x10], 6);
    add('10' + h(op | 0x20) + ' idx', [0x10, op | 0x20, 0x84], 6);
    add('10' + h(op | 0x30) + ' ext', [0x10, op | 0x30, 0x30, 0x10], 7);
  }
  for (const op of [0x9f, 0xdf]) {
    add('10' + h(op) + ' dir', [0x10, op, 0x10], 6); add('10' + h(op + 0x10) + ' idx', [0x10, op + 0x10, 0x84], 6);
    add('10' + h(op + 0x20) + ' ext', [0x10, op + 0x20, 0x30, 0x10], 7);
  }
  // long branches: 5 not taken, 6 taken (CC = 0: BRN/BHI.. decided by the flags)
  add('LBRN', [0x10, 0x21, 0x00, 0x00], 5);
  add('LBHI taken (C=Z=0)', [0x10, 0x22, 0x00, 0x00], 6);
  add('LBLS not taken', [0x10, 0x23, 0x00, 0x00], 5);
  add('LBEQ not taken', [0x10, 0x27, 0x00, 0x00], 5);
  add('LBNE taken', [0x10, 0x26, 0x00, 0x00], 6);
  for (const [name, bytes, cyc] of cases) {
    const { cycles } = one(bytes);
    eq(cycles, cyc, 'cycles ' + name);
  }
  // RTI: 6 with E clear (PC and CC pulled), 15 with E set (everything)
  eq(one([0x3b], {}, () => { mem[0x3800] = 0x00; }).cycles, 6, 'cycles RTI, E clear');
  eq(one([0x3b], {}, () => { mem[0x3800] = CC_E; }).cycles, 15, 'cycles RTI, E set');
}

// ---- indexed addressing: every postbyte form of Table 2-1, read through LDA (4 cycles + the form's extra)
{
  const P = 0x4567;                                   // where every indirect pointer points
  type Form = { name: string; post: number[]; regs?: Regs; ea: (c: Regs) => number; cyc: number; ptr?: number;
    after?: Regs };
  const pcAfter = (n: number) => CODE + 1 + n;        // PC after the operand of an n-byte postbyte+offset
  const forms: Form[] = [
    { name: ',X', post: [0x84], ea: (r) => r.x!, cyc: 4 },
    { name: ',Y', post: [0xa4], ea: (r) => r.y!, cyc: 4 },
    { name: ',U', post: [0xc4], ea: (r) => r.u!, cyc: 4 },
    { name: ',S', post: [0xe4], ea: (r) => r.s!, cyc: 4 },
    { name: '5-bit +15,X', post: [0x0f], ea: (r) => r.x! + 15, cyc: 5 },
    { name: '5-bit -16,Y', post: [0x30], ea: (r) => r.y! - 16, cyc: 5 },
    { name: '5-bit -1,U', post: [0x5f], ea: (r) => r.u! - 1, cyc: 5 },
    { name: '5-bit 0,S', post: [0x60], ea: (r) => r.s!, cyc: 5 },
    { name: '8-bit +127,X', post: [0x88, 0x7f], ea: (r) => r.x! + 127, cyc: 5 },
    { name: '8-bit -128,S', post: [0xe8, 0x80], ea: (r) => r.s! - 128, cyc: 5 },
    { name: '16-bit +0x1234,X', post: [0x89, 0x12, 0x34], ea: (r) => r.x! + 0x1234, cyc: 8 },
    { name: '16-bit -0x100,Y', post: [0xa9, 0xff, 0x00], ea: (r) => r.y! - 0x100, cyc: 8 },
    { name: 'A,X (A negative)', post: [0x86], regs: { a: 0x80 }, ea: (r) => r.x! - 128, cyc: 5 },
    { name: 'B,U', post: [0xc5], regs: { b: 0x7f }, ea: (r) => r.u! + 127, cyc: 5 },
    { name: 'D,X (D negative)', post: [0x8b], regs: { d: 0xff00 }, ea: (r) => r.x! - 0x100, cyc: 8 },
    { name: ',X+', post: [0x80], ea: (r) => r.x!, cyc: 6, after: { x: 0x3001 } },
    { name: ',Y++', post: [0xa1], ea: (r) => r.y!, cyc: 7, after: { y: 0x3102 } },
    { name: ',-U', post: [0xc2], ea: (r) => r.u! - 1, cyc: 6, after: { u: 0x31ff } },
    { name: ',--S', post: [0xe3], ea: (r) => r.s! - 2, cyc: 7, after: { s: 0x37fe } },
    { name: '8-bit,PCR +0x10', post: [0x8c, 0x10], ea: () => pcAfter(2) + 0x10, cyc: 5 },
    { name: '8-bit,PCR -0x10', post: [0x8c, 0xf0], ea: () => pcAfter(2) - 0x10, cyc: 5 },
    { name: '16-bit,PCR +0x100', post: [0x8d, 0x01, 0x00], ea: () => pcAfter(3) + 0x100, cyc: 9 },
    // indirect: the pointer sits at the address the plain form would use
    { name: '[,X]', post: [0x94], ea: () => P, ptr: 0x3000, cyc: 7 },
    { name: '[8-bit,Y]', post: [0xb8, 0x10], ea: () => P, ptr: 0x3110, cyc: 8 },
    { name: '[16-bit,U]', post: [0xd9, 0x01, 0x00], ea: () => P, ptr: 0x3300, cyc: 11 },
    { name: '[A,X]', post: [0x96], regs: { a: 0x20 }, ea: () => P, ptr: 0x3020, cyc: 8 },
    { name: '[B,S]', post: [0xf5], regs: { b: 0xf0 }, ea: () => P, ptr: 0x37f0, cyc: 8 },
    { name: '[D,X]', post: [0x9b], regs: { d: 0x0200 }, ea: () => P, ptr: 0x3200, cyc: 11 },
    { name: '[,X++]', post: [0x91], ea: () => P, ptr: 0x3000, cyc: 10, after: { x: 0x3002 } },
    { name: '[,--Y]', post: [0xb3], ea: () => P, ptr: 0x30fe, cyc: 10, after: { y: 0x30fe } },
    { name: '[8-bit,PCR]', post: [0x9c, 0x40], ea: () => P, ptr: pcAfter(2) + 0x40, cyc: 8 },
    { name: '[8-bit,PCR] with RR = 11', post: [0xfc, 0x40], ea: () => P, ptr: pcAfter(2) + 0x40, cyc: 8 },
    { name: '[16-bit,PCR]', post: [0x9d, 0x10, 0x00], ea: () => P, ptr: pcAfter(3) + 0x1000, cyc: 12 },
    { name: '[16-bit address]', post: [0x9f, 0x50, 0x00], ea: () => P, ptr: 0x5000, cyc: 9 },
    // undefined postbytes, as MAME runs them: x7/xA/xE address 0 with only the postbyte cycle; [,R+] and [,-R]
    // act as ,R+ / ,-R then indirect; non-indirect x1111 takes a 16-bit address
    { name: 'undefined 0x87 (address 0)', post: [0x87], ea: () => 0, cyc: 3 },
    { name: 'undefined 0x8F (16-bit address)', post: [0x8f, 0x50, 0x00], ea: () => 0x5000, cyc: 6 },
    { name: 'undefined 0x90 [,X+]', post: [0x90], ea: () => P, ptr: 0x3000, cyc: 9, after: { x: 0x3001 } },
    { name: 'undefined 0x97 [address 0]', post: [0x97], ea: () => P, ptr: 0x0000, cyc: 6 },
  ];
  for (const f of forms) {
    const regs: Regs = { x: 0x3000, y: 0x3100, u: 0x3200, s: 0x3800, ...f.regs };
    const cpu = machine([0xa6, ...f.post], regs);
    if (f.ptr !== undefined) { mem[f.ptr] = P >> 8; mem[f.ptr + 1] = P & 0xff; }
    const ea = f.ea(regs) & 0xffff;
    mem[ea] = 0x5a;
    const cycles = cpu.step();
    eq(cpu.a, 0x5a, `indexed ${f.name}: operand read from ${h(ea)}`);
    eq(cycles, f.cyc, `indexed ${f.name}: cycles`);
    eq(cpu.pc, CODE + 1 + f.post.length, `indexed ${f.name}: PC after the operand`);
    for (const [k, v] of Object.entries(f.after ?? {})) eq(cpu[k as 'x'], v, `indexed ${f.name}: ${k} after`);
  }
  // a store through its own auto-stepped register stores the stepped value (the step happens in the addressing)
  for (const [name, code, regs, at, want] of [
    ['STX ,X++', [0xaf, 0x81], { x: 0x3000 }, 0x3000, 0x3002],
    ['STU ,--U', [0xef, 0xc3], { u: 0x3200 }, 0x31fe, 0x31fe],
    ['STY ,Y+', [0x10, 0xaf, 0xa0], { y: 0x3100 }, 0x3100, 0x3101],
    ['STS [,S++]', [0x10, 0xef, 0xf1], { s: 0x3800 }, 0x4000, 0x3802],
  ] as [string, number[], Regs, number, number][]) {
    const cpu = machine(code, regs);
    if (name === 'STS [,S++]') { mem[0x3800] = 0x40; mem[0x3801] = 0x00; }
    cpu.step();
    eq((mem[at] << 8) | mem[at + 1], want, `${name} stores the stepped register`);
  }
  // a compare with its own auto-stepped register compares the stepped value
  for (const [name, code, regs, at, value] of [
    ['CMPX ,X++', [0xac, 0x81], { x: 0x3000 }, 0x3000, 0x3002],
    ['CMPY ,Y++', [0x10, 0xac, 0xa1], { y: 0x3100 }, 0x3100, 0x3102],
    ['CMPU ,--U', [0x11, 0xa3, 0xc3], { u: 0x3200 }, 0x31fe, 0x31fe],
    ['CMPS ,S+', [0x11, 0xac, 0xe0], { s: 0x3800 }, 0x3800, 0x3801],
  ] as [string, number[], Regs, number, number][]) {
    const cpu = machine(code, { ...regs, cc: 0 });
    mem[at] = value >> 8; mem[at + 1] = value & 0xff;
    cpu.step();
    eq(cpu.cc & CC_Z, CC_Z, `${name} compares the stepped register`);
  }
  const xu = machine([0x11, 0xe3, 0xc1], { u: 0x3200, cc: 0 });            // XADDU ,U++: U + operand = 0
  mem[0x3200] = 0xcd; mem[0x3201] = 0xfe;                                   // 0x3202 + 0xCDFE = 0x10000
  xu.step();
  eq(xu.cc & (CC_Z | CC_C), CC_Z | CC_C, 'XADDU ,U++ adds the stepped U');
  // LEA computes without a memory access and wraps at 16 bits
  const { cpu } = one([0x30, 0x1f], { x: 0x0000 });                             // LEAX -1,X
  eq(cpu.x, 0xffff, 'LEAX -1,X wraps');
  check(!(cpu.cc & CC_Z), 'LEAX non-zero clears Z');
  eq(one([0x30, 0x84], { x: 0, cc: 0 }).cpu.cc, CC_Z, 'LEAX to 0 sets Z');
  eq(one([0x33, 0x84], { u: 0, cc: 0 }).cpu.cc, 0, 'LEAU sets no flag');
}

// ---- flags
{
  /** Run `code` (one instruction) with A, B, CC and return the result registers. */
  const alu = (code: number[], a: number, b: number, cc: number) => one(code, { a, b, cc }).cpu;
  const flags = (cpu: M6809, want: number, mask: number, msg: string) => eq(cpu.cc & mask, want, msg + ' flags');
  const NZVC = CC_N | CC_Z | CC_V | CC_C, HNZVC = CC_H | NZVC;
  let c: M6809;
  c = alu([0x8b, 0x01], 0x7f, 0, 0); eq(c.a, 0x80, 'ADDA 7F+1'); flags(c, CC_H | CC_N | CC_V, HNZVC, 'ADDA 7F+1');
  c = alu([0x8b, 0x01], 0xff, 0, 0); eq(c.a, 0x00, 'ADDA FF+1'); flags(c, CC_H | CC_Z | CC_C, HNZVC, 'ADDA FF+1');
  c = alu([0x8b, 0x80], 0x80, 0, 0); flags(c, CC_Z | CC_V | CC_C, HNZVC, 'ADDA 80+80');
  c = alu([0x89, 0x01], 0x0e, 0, CC_C); eq(c.a, 0x10, 'ADCA 0E+1+C'); flags(c, CC_H, HNZVC, 'ADCA half carry');
  c = alu([0xcb, 0x10], 0, 0x0f, CC_H); flags(c, 0, CC_H, 'ADDB clears H without a half carry');
  c = alu([0x80, 0x01], 0x80, 0, CC_H); eq(c.a, 0x7f, 'SUBA 80-1'); flags(c, CC_H | CC_V, HNZVC, 'SUBA 80-1 (H unchanged)');
  c = alu([0x80, 0x01], 0x00, 0, 0); flags(c, CC_N | CC_C, NZVC, 'SUBA 0-1 borrows');
  c = alu([0x82, 0x00], 0x00, 0, CC_C); eq(c.a, 0xff, 'SBCA 0-0-C'); flags(c, CC_N | CC_C, NZVC, 'SBCA 0-0-C');
  c = alu([0x81, 0x05], 0x05, 0, CC_N | CC_C); eq(c.a, 0x05, 'CMPA keeps A'); flags(c, CC_Z, NZVC, 'CMPA equal');
  c = alu([0xc1, 0x01], 0, 0x80, 0); flags(c, CC_V, NZVC, 'CMPB 80-1 overflow');
  c = alu([0x40], 0x80, 0, CC_H); eq(c.a, 0x80, 'NEGA 80'); flags(c, CC_H | CC_N | CC_V | CC_C, HNZVC, 'NEGA 80 (H unchanged)');
  c = alu([0x40], 0x00, 0, CC_C); flags(c, CC_Z, NZVC, 'NEGA 0 clears C');
  c = alu([0x40], 0x01, 0, 0); eq(c.a, 0xff, 'NEGA 1'); flags(c, CC_N | CC_C, NZVC, 'NEGA 1');
  c = alu([0x43], 0x00, 0, CC_V); eq(c.a, 0xff, 'COMA'); flags(c, CC_N | CC_C, NZVC, 'COMA: V cleared, C set');
  c = alu([0x44], 0x01, 0, CC_V | CC_N); eq(c.a, 0, 'LSRA 1'); flags(c, CC_Z | CC_V | CC_C, NZVC, 'LSRA: N cleared, V kept');
  c = alu([0x46], 0x02, 0, CC_C); eq(c.a, 0x81, 'RORA with C'); flags(c, CC_N, NZVC, 'RORA');
  c = alu([0x47], 0x81, 0, CC_H); eq(c.a, 0xc0, 'ASRA 81'); flags(c, CC_H | CC_N | CC_C, HNZVC, 'ASRA (H unchanged)');
  c = alu([0x48], 0x40, 0, 0); eq(c.a, 0x80, 'ASLA 40'); flags(c, CC_N | CC_V, NZVC, 'ASLA 40: V = b7 xor b6');
  c = alu([0x48], 0xc0, 0, CC_H); eq(c.a, 0x80, 'ASLA C0'); flags(c, CC_H | CC_N | CC_C, HNZVC, 'ASLA C0 (H unchanged)');
  c = alu([0x49], 0x80, 0, CC_C); eq(c.a, 0x01, 'ROLA 80 with C'); flags(c, CC_V | CC_C, NZVC, 'ROLA 80');
  c = alu([0x4c], 0x7f, 0, CC_C); eq(c.a, 0x80, 'INCA 7F'); flags(c, CC_N | CC_V | CC_C, NZVC, 'INCA 7F: C kept');
  c = alu([0x4c], 0xff, 0, 0); flags(c, CC_Z, NZVC, 'INCA FF');
  c = alu([0x4a], 0x80, 0, 0); eq(c.a, 0x7f, 'DECA 80'); flags(c, CC_V, NZVC, 'DECA 80');
  c = alu([0x4a], 0x00, 0, CC_C); flags(c, CC_N | CC_C, NZVC, 'DECA 0: C kept');
  c = alu([0x4d], 0x80, 0, CC_V | CC_C); flags(c, CC_N | CC_C, NZVC, 'TSTA: V cleared, C kept');
  c = alu([0x4f], 0x12, 0, NZVC); eq(c.a, 0, 'CLRA'); flags(c, CC_Z, NZVC, 'CLRA');
  c = alu([0x86, 0x80], 0, 0, CC_V); flags(c, CC_N, NZVC, 'LDA clears V');
  c = alu([0x84, 0x0f], 0xf0, 0, CC_V | CC_C); flags(c, CC_Z | CC_C, NZVC, 'ANDA: V cleared, C kept');
  c = alu([0x85, 0x80], 0x80, 0, 0); eq(c.a, 0x80, 'BITA keeps A'); flags(c, CC_N, NZVC, 'BITA');
  c = alu([0x88, 0xff], 0x0f, 0, 0); eq(c.a, 0xf0, 'EORA'); c = alu([0x8a, 0x01], 0x80, 0, 0); eq(c.a, 0x81, 'ORA');
  // 16-bit arithmetic
  c = one([0xc3, 0x00, 0x01], { d: 0x7fff, cc: 0 }).cpu; eq(c.d, 0x8000, 'ADDD'); flags(c, CC_N | CC_V, NZVC, 'ADDD 7FFF+1');
  c = one([0xc3, 0x00, 0x01], { d: 0xffff, cc: 0 }).cpu; flags(c, CC_Z | CC_C, NZVC, 'ADDD FFFF+1');
  c = one([0x83, 0x00, 0x01], { d: 0x8000, cc: 0 }).cpu; eq(c.d, 0x7fff, 'SUBD'); flags(c, CC_V, NZVC, 'SUBD 8000-1');
  c = one([0x83, 0x00, 0x01], { d: 0x0000, cc: 0 }).cpu; flags(c, CC_N | CC_C, NZVC, 'SUBD 0-1');
  c = one([0x8c, 0x12, 0x34], { x: 0x1234, cc: CC_N }).cpu; flags(c, CC_Z, NZVC, 'CMPX equal');
  c = one([0x10, 0x83, 0x80, 0x00], { d: 0x0000, cc: 0 }).cpu; flags(c, CC_N | CC_V | CC_C, NZVC, 'CMPD 0-8000');
  c = one([0x11, 0x8c, 0x00, 0x01], { s: 0x0001, cc: 0 }).cpu; flags(c, CC_Z, NZVC, 'CMPS');
  c = one([0xcc, 0x80, 0x00], { cc: CC_V }).cpu; flags(c, CC_N, NZVC, 'LDD clears V');
  // MUL, SEX, ABX, DAA
  c = one([0x3d], { a: 0x0c, b: 0x0b, cc: CC_Z }).cpu; eq(c.d, 0x0084, 'MUL 0C*0B'); flags(c, CC_C, CC_Z | CC_C, 'MUL: C = bit 7 of B');
  c = one([0x3d], { a: 0xff, b: 0xff, cc: 0 }).cpu; eq(c.d, 0xfe01, 'MUL FF*FF'); flags(c, 0, CC_Z | CC_C, 'MUL FF*FF');
  c = one([0x3d], { a: 0x00, b: 0x55, cc: CC_C }).cpu; flags(c, CC_Z, CC_Z | CC_C, 'MUL by 0');
  c = one([0x1d], { a: 0x00, b: 0x80, cc: CC_V }).cpu; eq(c.a, 0xff, 'SEX 80'); flags(c, CC_N | CC_V, NZVC, 'SEX: V unchanged');
  c = one([0x1d], { a: 0x55, b: 0x00, cc: 0 }).cpu; eq(c.a, 0x00, 'SEX 0'); flags(c, CC_Z, NZVC, 'SEX 0');
  eq(one([0x3a], { x: 0xffff, b: 0x02 }).cpu.x, 0x0001, 'ABX wraps');
  eq(one([0x3a], { x: 0x1000, b: 0xff }).cpu.x, 0x10ff, 'ABX: B unsigned');
  // DAA after an ADDA: 09+08 = 17 (H), 99+01 = 100 (both corrections), 50+50 = 100, C kept from before
  const daa = (a: number, add: number, cc = 0) => {
    const cpu = machine([0x8b, add, 0x19], { a, cc });
    cpu.step(); cpu.step();
    return cpu;
  };
  c = daa(0x09, 0x08); eq(c.a, 0x17, 'DAA 09+08'); flags(c, 0, CC_C, 'DAA 09+08');
  c = daa(0x99, 0x01); eq(c.a, 0x00, 'DAA 99+01'); flags(c, CC_Z | CC_C, CC_Z | CC_C, 'DAA 99+01');
  c = daa(0x50, 0x50); eq(c.a, 0x00, 'DAA 50+50'); flags(c, CC_Z | CC_C, CC_Z | CC_C, 'DAA 50+50');
  c = one([0x19], { a: 0x10, cc: CC_C | CC_V }).cpu; eq(c.a, 0x70, 'DAA with C set adds 0x60');
  // MAME clears V; the real chip would set V = C xor bit 7 here (1)
  flags(c, CC_C, CC_C | CC_V, 'DAA keeps C, clears V (MAME)');
}

// ---- branches: the manual's conditions for every NZVC combination
{
  const cond: ((n: number, z: number, v: number, c: number) => boolean)[] = [
    () => true, () => false, (n, z, v, c) => (c | z) === 0, (n, z, v, c) => (c | z) === 1,
    (n, z, v, c) => c === 0, (n, z, v, c) => c === 1, (n, z) => z === 0, (n, z) => z === 1,
    (n, z, v) => v === 0, (n, z, v) => v === 1, (n) => n === 0, (n) => n === 1,
    (n, z, v) => (n ^ v) === 0, (n, z, v) => (n ^ v) === 1, (n, z, v) => z === 0 && (n ^ v) === 0,
    (n, z, v) => z === 1 || (n ^ v) === 1,
  ];
  for (let k = 0; k < 16; k++) {
    for (let f = 0; f < 16; f++) {
      const n = (f >> 3) & 1, z = (f >> 2) & 1, v = (f >> 1) & 1, c = f & 1;
      const taken = cond[k](n, z, v, c);
      const s = one([0x20 + k, 0x10], { cc: f });
      eq(s.cpu.pc, CODE + 2 + (taken ? 0x10 : 0), `branch ${h(0x20 + k)} with NZVC=${f.toString(2).padStart(4, '0')}`);
      const l = one([0x10, 0x20 + k, 0xff, 0xf0], { cc: f });
      eq(l.cpu.pc, (CODE + 4 + (taken ? -0x10 : 0)) & 0xffff, `long branch 10 ${h(0x20 + k)} target`);
      eq(l.cycles, taken ? 6 : 5, `long branch 10 ${h(0x20 + k)} cycles`);
    }
  }
  const b = one([0x20, 0xfe]);
  eq(b.cpu.pc, CODE, 'BRA -2 loops on itself');
  const bsr = one([0x8d, 0x10], { s: 0x3800 });
  eq(bsr.cpu.pc, CODE + 0x12, 'BSR target'); eq(bsr.cpu.s, 0x37fe, 'BSR pushes 2 bytes');
  eq((mem[0x37fe] << 8) | mem[0x37ff], CODE + 2, 'BSR pushes the return address, high byte first in memory');
  const lbsr = one([0x17, 0x01, 0x00]);
  eq(lbsr.cpu.pc, CODE + 3 + 0x100, 'LBSR target'); eq((mem[0x37fe] << 8) | mem[0x37ff], CODE + 3, 'LBSR return address');
  const jsr = one([0xbd, 0x40, 0x00]);
  eq(jsr.cpu.pc, 0x4000, 'JSR extended'); eq((mem[0x37fe] << 8) | mem[0x37ff], CODE + 3, 'JSR return address');
  const rts = one([0x39], {}, () => { mem[0x3800] = 0x45; mem[0x3801] = 0x67; });
  eq(rts.cpu.pc, 0x4567, 'RTS'); eq(rts.cpu.s, 0x3802, 'RTS pops 2');
}

// ---- TFR / EXG
{
  let c = one([0x1f, 0x12], { x: 0x1234, y: 0 }).cpu; eq(c.y, 0x1234, 'TFR X,Y');
  c = one([0x1e, 0x01], { d: 0x1122, x: 0x3344 }).cpu; eq(c.d, 0x3344, 'EXG D,X: D'); eq(c.x, 0x1122, 'EXG D,X: X');
  c = one([0x1e, 0x89], { a: 0x11, b: 0x22 }).cpu; eq(c.a, 0x22, 'EXG A,B: A'); eq(c.b, 0x11, 'EXG A,B: B');
  c = one([0x1f, 0xa8], { cc: 0x5a }).cpu; eq(c.a, 0x5a, 'TFR CC,A');
  c = one([0x1f, 0x8a], { a: 0xff }).cpu; eq(c.cc, 0xff, 'TFR A,CC');
  c = one([0x1f, 0x8b], { a: 0x42 }).cpu; eq(c.dp, 0x42, 'TFR A,DP');
  c = one([0x1f, 0x51]).cpu; eq(c.x, CODE + 2, 'TFR PC,X: PC after the postbyte');
  c = one([0x1f, 0x15], { x: 0x4000 }).cpu; eq(c.pc, 0x4000, 'TFR X,PC jumps');
  c = one([0x1e, 0x15], { x: 0x4000 }).cpu; eq(c.pc, 0x4000, 'EXG X,PC jumps'); eq(c.x, CODE + 2, 'EXG X,PC: X = old PC');
  // mixed sizes and undefined codes, as MAME: an 8-bit source reads as FF:r, a 16-bit source gives its low byte
  c = one([0x1f, 0x81], { a: 0x12 }).cpu; eq(c.x, 0xff12, 'TFR A,X (mixed) = FF12');
  c = one([0x1f, 0x18], { x: 0x3456 }).cpu; eq(c.a, 0x56, 'TFR X,A (mixed) = low byte');
  c = one([0x1f, 0xa1], { cc: 0x34 }).cpu; eq(c.x, 0x3434, 'TFR CC,X = CC:CC');
  c = one([0x1e, 0x1a], { x: 0x1234, cc: 0x56 }).cpu; eq(c.cc, 0x34, 'EXG X,CC: CC = low X'); eq(c.x, 0xff56, 'EXG X,CC: X = FF:CC');
  c = one([0x1e, 0xa1], { x: 0x1234, cc: 0x56 }).cpu; eq(c.cc, 0x34, 'EXG CC,X: CC'); eq(c.x, 0x5656, 'EXG CC,X: X = CC:CC');
  c = one([0x1f, 0x61], { x: 0 }).cpu; eq(c.x, 0xffff, 'TFR from undefined code 6 = FFFF');
  c = one([0x1f, 0x16], { x: 0x1234 }).cpu; eq(c.x, 0x1234, 'TFR to undefined code 6 changes nothing');
}

// ---- stacks
{
  const cpu = machine([0x34, 0xff, 0x35, 0xff], { a: 0x11, b: 0x22, dp: 0x33, x: 0x4455, y: 0x6677, u: 0x8899, s: 0x3800, cc: 0x0a });
  cpu.step();
  eq(cpu.s, 0x3800 - 12, 'PSHS all: 12 bytes');
  const want = [0x0a, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, (CODE + 2) >> 8, (CODE + 2) & 0xff];
  check(want.every((v, k) => mem[0x37f4 + k] === v), 'PSHS all: CC A B DP X Y U PC from the lowest address');
  Object.assign(cpu, { a: 0, b: 0, dp: 0, x: 0, y: 0, u: 0, cc: 0 });
  cpu.step();
  eq(cpu.a, 0x11, 'PULS all: A'); eq(cpu.b, 0x22, 'PULS all: B'); eq(cpu.dp, 0x33, 'PULS all: DP');
  eq(cpu.x, 0x4455, 'PULS all: X'); eq(cpu.y, 0x6677, 'PULS all: Y'); eq(cpu.u, 0x8899, 'PULS all: U');
  eq(cpu.cc, 0x0a, 'PULS all: CC'); eq(cpu.pc, CODE + 2, 'PULS all: PC'); eq(cpu.s, 0x3800, 'PULS all: S back');
  const u = machine([0x36, 0x40, 0x37, 0x40], { u: 0x3200, s: 0x1234 });
  u.step();
  eq(u.u, 0x31fe, 'PSHU S'); eq((mem[0x31fe] << 8) | mem[0x31ff], 0x1234, 'PSHU S pushes S');
  u.s = 0; u.step();
  eq(u.s, 0x1234, 'PULU S'); eq(u.u, 0x3200, 'PULU S: U back');
}

// ---- interrupts
{
  // IRQ: masked by I, taken between instructions with the entire state, 19 cycles, then RTI (15)
  let cpu = machine([0x12, 0x12], { cc: CC_I, a: 0x11, b: 0x22, x: 0x3333, s: 0x3800 });
  mem[IRQH] = 0x3b;                                                             // RTI
  cpu.irq(1);
  eq(cpu.step(), 2, 'IRQ masked by I: the NOP runs');
  cpu.cc = 0x01;
  eq(cpu.step(), 19, 'IRQ entry: 19 cycles');
  eq(cpu.pc, IRQH, 'IRQ vector'); eq(cpu.s, 0x3800 - 12, 'IRQ stacks 12 bytes');
  eq(mem[0x37f4], 0x81, 'IRQ: stacked CC has E set'); eq(cpu.cc, 0x91, 'IRQ: E and I set, F unchanged');
  eq((mem[0x37fe] << 8) | mem[0x37ff], CODE + 1, 'IRQ: stacked PC is the next instruction');
  cpu.irq(0);
  cpu.a = 0; cpu.x = 0;
  eq(cpu.step(), 15, 'RTI with E: 15 cycles');
  eq(cpu.pc, CODE + 1, 'RTI: PC'); eq(cpu.a, 0x11, 'RTI: A'); eq(cpu.x, 0x3333, 'RTI: X'); eq(cpu.cc, 0x81, 'RTI: CC');
  // FIRQ: 10 cycles, PC and CC only with E clear, I and F set; RTI then 6
  cpu = machine([0x12], { cc: CC_E | CC_C, s: 0x3800 });
  mem[FIRQH] = 0x3b;
  cpu.firq(1);
  eq(cpu.step(), 10, 'FIRQ entry: 10 cycles');
  eq(cpu.pc, FIRQH, 'FIRQ vector'); eq(cpu.s, 0x37fd, 'FIRQ stacks 3 bytes');
  eq(mem[0x37fd], CC_C, 'FIRQ: stacked CC has E clear'); eq(cpu.cc, CC_C | CC_I | CC_F, 'FIRQ: I and F set');
  cpu.firq(0);
  eq(cpu.step(), 6, 'RTI without E: 6 cycles'); eq(cpu.pc, CODE, 'RTI from FIRQ: PC'); eq(cpu.s, 0x3800, 'RTI: S back');
  cpu = machine([0x12, 0x12], { cc: CC_F });
  cpu.firq(1);
  eq(cpu.step(), 2, 'FIRQ masked by F');
  // priority: NMI, then FIRQ, then IRQ
  cpu = machine([0x10, 0xce, 0x38, 0x00, 0x12], { cc: 0 });
  cpu.step();                                                                   // LDS arms NMI
  cpu.irq(1); cpu.firq(1); cpu.nmi(1);
  cpu.step(); eq(cpu.pc, NMIH, 'NMI first');
  eq(cpu.cc & (CC_I | CC_F | CC_E), CC_I | CC_F | CC_E, 'NMI sets E, I and F');
  cpu.cc = 0; cpu.step(); eq(cpu.pc, FIRQH, 'then FIRQ');
  cpu.firq(0); cpu.cc = 0; cpu.step(); eq(cpu.pc, IRQH, 'then IRQ');
  // NMI: ignored until S is loaded; an edge, not a level; 19 cycles even with I and F set
  cpu = machine([0x12, 0x10, 0xce, 0x38, 0x00, 0x12, 0x12, 0x12], { cc: CC_I | CC_F });
  cpu.nmi(1); cpu.nmi(0);
  eq(cpu.step(), 2, 'NMI before S is loaded is ignored');
  cpu.step();                                                                   // LDS #$3800
  cpu.nmi(1);
  eq(cpu.step(), 19, 'NMI entry: 19 cycles'); eq(cpu.pc, NMIH, 'NMI vector');
  cpu.pc = CODE + 5; cpu.cc = 0;
  eq(cpu.step(), 2, 'NMI held high does not retrigger');
  cpu.nmi(0); cpu.nmi(1);
  cpu.step(); eq(cpu.pc, NMIH, 'a new NMI edge is taken');
  for (const [code, why] of [[[0x32, 0x84], 'LEAS'], [[0x1f, 0x14], 'TFR X,S']] as [number[], string][]) {
    cpu = machine([...code, 0x12]);
    cpu.step(); cpu.nmi(1); cpu.step();
    eq(cpu.pc, NMIH, `${why} arms NMI`);
  }
  cpu = machine([0x10, 0xce, 0x38, 0x00, 0x12]);
  cpu.step(); cpu.reset(); cpu.step();
  cpu.nmi(1); cpu.step();
  eq(cpu.pc, CODE + 4, 'reset disarms NMI (the LDS at the reset vector runs)');
  // SWI, SWI2, SWI3: entire state with E; SWI sets I and F, SWI2/SWI3 leave them
  let s = one([0x3f], { cc: 0 }).cpu;
  eq(s.pc, SWIH, 'SWI vector'); eq(s.cc, CC_E | CC_I | CC_F, 'SWI sets E I F'); eq(mem[0x37f4], CC_E, 'SWI stacks E');
  s = one([0x10, 0x3f], { cc: 0 }).cpu; eq(s.pc, SWI2H, 'SWI2 vector'); eq(s.cc, CC_E, 'SWI2 leaves I and F');
  s = one([0x11, 0x3f], { cc: 0 }).cpu; eq(s.pc, SWI3H, 'SWI3 vector'); eq(s.cc, CC_E, 'SWI3 leaves I and F');
  eq((mem[0x37fe] << 8) | mem[0x37ff], CODE + 2, 'SWI3 stacks the address after it');
}

// ---- SYNC and CWAI
{
  // SYNC: 2 cycles, then 1-cycle waits; any line ends it (masked: execution goes on; unmasked: the interrupt)
  let cpu = machine([0x13, 0x4c], { cc: CC_I | CC_F });
  eq(cpu.step(), 2, 'SYNC: 2 cycles'); eq(cpu.wait, 1, 'SYNC waits');
  check(cpu.idle, 'SYNC with no line is idle');
  eq(cpu.step(), 1, 'SYNC wait: 1 cycle per step'); eq(cpu.pc, CODE + 1, 'SYNC: PC waits after SYNC');
  const t0 = cpu.t; cpu.run(t0 + 1000);
  eq(cpu.t, t0 + 1000, 'run() fast-forwards an idle SYNC to tEnd'); eq(cpu.wait, 1, 'still waiting');
  cpu.irq(1);
  check(!cpu.idle, 'a masked IRQ line ends the SYNC idle');
  eq(cpu.step(), 1, 'SYNC ends in 1 cycle'); eq(cpu.wait, 0, 'SYNC over');
  cpu.step(); eq(cpu.a, 1, 'masked IRQ: the next instruction runs (INCA)');
  cpu = machine([0x13, 0x4c], { cc: 0 });
  cpu.step(); cpu.irq(1); cpu.step(); cpu.step();
  eq(cpu.pc, IRQH, 'unmasked IRQ ends SYNC and is taken');
  eq((mem[0x37fe] << 8) | mem[0x37ff], CODE + 1, 'SYNC: the return address is the next instruction');
  cpu = machine([0x13], { cc: CC_I | CC_F });
  cpu.firq(1);
  eq(cpu.step(), 3, 'SYNC with a line already active: 3 cycles (MAME; the manual gives 4 as the minimum)');
  // CWAI: ANDs CC, stacks the entire state with E at once (16 cycles), then waits; the interrupt then only fetches
  // its vector (4 cycles, the manual's 20 in all)
  cpu = machine([0x3c, 0xef, 0x12], { cc: CC_I | CC_F | CC_C, a: 0x77, s: 0x3800 });
  eq(cpu.step(), 16, 'CWAI: 16 cycles to the wait'); eq(cpu.wait, 2, 'CWAI waits');
  eq(cpu.s, 0x37f4, 'CWAI stacked 12 bytes'); eq(mem[0x37f4], CC_E | CC_F | CC_C, 'CWAI: stacked CC = (CC & imm) | E');
  eq(cpu.step(), 1, 'CWAI wait: 1 cycle per step');
  cpu.firq(1);
  eq(cpu.step(), 1, 'CWAI: FIRQ still masked by F');
  cpu.irq(1);
  eq(cpu.step(), 4, 'CWAI: IRQ fetches its vector only'); eq(cpu.pc, IRQH, 'CWAI: IRQ vector');
  eq(cpu.s, 0x37f4, 'CWAI: nothing stacked twice'); eq(cpu.cc, CC_E | CC_F | CC_I | CC_C, 'CWAI + IRQ: I set');
  cpu = machine([0x3c, 0xaf, 0x12], { cc: CC_I | CC_F, a: 0x77 });
  mem[FIRQH] = 0x3b;
  cpu.step(); cpu.firq(1); cpu.step();
  eq(cpu.pc, FIRQH, 'CWAI + FIRQ'); eq(cpu.cc & (CC_I | CC_F), CC_I | CC_F, 'CWAI + FIRQ: I and F set');
  cpu.firq(0); cpu.a = 0;
  eq(cpu.step(), 15, 'RTI after CWAI + FIRQ restores the entire state'); eq(cpu.a, 0x77, 'A back');
  cpu = machine([0x3c, 0x00], { cc: CC_I });
  cpu.irq(1);
  eq(cpu.step(), 20, 'CWAI that unmasks a pending IRQ: 20 cycles');
}

// ---- saved states: round trip, in the middle of SYNC and CWAI, and rejection of damaged ones
{
  for (const [name, code, cc] of [['SYNC', [0x13, 0x4c], CC_I], ['CWAI', [0x3c, 0xef, 0x12], CC_I]] as [string, number[], number][]) {
    const a = machine(code, { cc, a: 5 });
    a.step(); a.step();
    const snap = a.state(), ram = mem.slice();
    check(isM6809State(snap), `${name}: state() is valid`);
    const json = JSON.parse(JSON.stringify(snap)) as M6809State;
    a.cc = 0; a.irq(1);
    const ra: number[] = [];
    for (let k = 0; k < 3; k++) ra.push(a.step(), a.pc, a.a);
    const after = mem.slice();
    mem.set(ram);
    const b = createM6809(bus);
    b.load(json);
    b.cc = 0; b.irq(1);
    const rb: number[] = [];
    for (let k = 0; k < 3; k++) rb.push(b.step(), b.pc, b.a);
    check(JSON.stringify(ra) === JSON.stringify(rb), `${name}: a restored state runs on identically`);
    check(mem.every((v, k) => v === after[k]), `${name}: the same memory writes after restore`);
  }
  const cpu = machine([0x12]);
  const good = cpu.state();
  const bad: [string, unknown][] = [
    ['null', null], ['missing x', { ...good, x: undefined }], ['A = 256', { ...good, a: 256 }],
    ['PC = -1', { ...good, pc: -1 }], ['wait = 3', { ...good, wait: 3 }], ['chain = 4', { ...good, chain: 4 }],
    ['irqLine "yes"', { ...good, irqLine: 'yes' }], ['t = 1.5', { ...good, t: 1.5 }], ['t = -1', { ...good, t: -1 }],
    ['S as a string', { ...good, s: '0' }],
  ];
  for (const [why, s] of bad) {
    check(!isM6809State(s), `isM6809State rejects ${why}`);
    cpu.a = 0x42;
    let threw = false;
    try { cpu.load(s as M6809State); } catch { threw = true; }
    check(threw && cpu.a === 0x42, `load(${why}) throws and changes nothing`);
  }
}

// ---- the trace hook, step() >= 1, bus accesses
{
  const pcs: number[] = [];
  const cpu = machine([0x12, 0x12, 0x12], { cc: 0 });
  mem[IRQH] = 0x12;
  cpu.setTrace((pc) => pcs.push(pc));
  cpu.step(); cpu.irq(1); cpu.step(); cpu.irq(0); cpu.step();
  cpu.setTrace(null); cpu.step();
  check(JSON.stringify(pcs) === JSON.stringify([CODE, IRQH]), 'trace: PC before each instruction, not at interrupt entry, off after setTrace(null)');

  const acc = (code: number[], regs: Regs = {}) => { const c = machine(code, regs); log = []; c.step(); const l = log; log = null; return l.join(' '); };
  check(acc([0x0f, 0x10]) === 'r1000 r1001 r3010 w3010', 'CLR direct reads its operand, then writes 0');
  check(acc([0x34, 0x02]) === 'r1000 r1001 r3800 w37ff', 'PSHS reads at S once, then pushes');
  check(acc([0x35, 0x02]) === 'r1000 r1001 r3800 r3801', 'PULS reads at the final S once more');
  check(acc([0xa6, 0x98, 0x10]) === 'r1000 r1001 r1002 r3010 r3011 r0', 'LDA [8,X]: pointer, then operand');
  check(acc([0x12]) === 'r1000', 'NOP: no dead-cycle reads on the bus');
  check(acc([0xfc, 0xff, 0xff]) === 'r1000 r1001 r1002 rffff r0', 'LDD extended at 0xFFFF wraps to 0x0000');

  // a step always takes at least one cycle: HCF, SYNC/CWAI waits, prefix chains
  const hcf = machine([0x14]);
  eq(hcf.step(), 1, 'HCF: 1 cycle');
  eq(hcf.step(), 1, 'HCF: 1 cycle per address'); eq(hcf.pc, CODE + 2, 'HCF: the address counts up');
  hcf.reset(); hcf.step(); eq(hcf.pc, CODE, 'HCF ends at reset');
  // as MAME runs it, HCF takes an unmasked interrupt (state stacked, PC = handler) and then counts on from there
  const hi = machine([0x14], { cc: 0 });
  hi.step(); hi.irq(1);
  eq(hi.step(), 19, 'HCF: an unmasked IRQ is entered'); hi.irq(0);
  eq(hi.pc, IRQH, 'HCF: the IRQ entry goes to the handler');
  hi.step(); eq(hi.pc, IRQH + 1, 'HCF: the count goes on from the handler');
}

// ---- runBp, runUntil and ic (the Z80 core's run variants)
{
  const cpu = machine([0x12, 0x10, 0x8e, 0x12, 0x34, 0x12, 0x20, 0xfe]);   // NOP; LDY #$1234; NOP; BRA *
  cpu.ic = 0;
  check(cpu.runBp(cpu.t + 1000, CODE + 5), 'runBp stops at bp');
  eq(cpu.pc, CODE + 5, 'runBp: PC at bp'); eq(cpu.y, 0x1234, 'runBp: the instructions before bp ran');
  eq(cpu.ic, 2, 'ic counts a prefixed opcode once');
  const t0 = cpu.t;
  check(cpu.runBp(cpu.t + 1000, CODE + 5), 'runBp at bp returns true at once');
  eq(cpu.t, t0, 'runBp at bp runs nothing');
  const end = cpu.t + 100;
  check(!cpu.runBp(end, 0x9999), 'runBp returns false when bp is not reached');
  check(cpu.t >= end, 'runBp runs to tEnd');
  // the opcode after a dropped page-2 byte runs in the step after the prefix; bp at its address does not stop there
  const ch = machine([0x10, 0x12, 0x4c, 0x20, 0xfe], { a: 0 });             // fallback INCA; BRA *
  check(!ch.runBp(ch.t + 100, CODE + 2), 'runBp does not stop inside a prefix chain');
  eq(ch.a, 1, 'runBp: the chained INCA ran once');
  // a pending interrupt is entered before bp is checked
  const ir = machine([0x20, 0xfe], { cc: 0 });
  mem[IRQH] = 0x20; mem[IRQH + 1] = 0xfe;                                   // handler: BRA *
  ir.irq(1);
  check(!ir.runBp(ir.t + 100, CODE), 'runBp enters a pending IRQ before stopping at bp');
  eq(ir.pc, IRQH, 'runBp: in the IRQ handler');
  // a wait that nothing can end jumps to tEnd
  const sy = machine([0x13]);
  const sEnd = sy.t + 500;
  check(!sy.runBp(sEnd, 0x9999), 'runBp in SYNC returns false'); eq(sy.t, sEnd, 'runBp: idle SYNC jumps to tEnd');
  const ru = machine([0x12, 0x12, 0x12, 0x20, 0xfe]);
  eq(ru.runUntil(ru.t + 100, new Set([CODE + 2, CODE + 3])), CODE + 2, 'runUntil returns the first address reached');
  eq(ru.runUntil(ru.t + 100, new Set([0x9999])), -1, 'runUntil returns -1 at tEnd');
}

// ---- the undocumented opcodes, as MAME runs them
{
  let c = one([0x02, 0x10], { cc: 0 }, () => { mem[0x3010] = 0x01; }).cpu;
  eq(mem[0x3010], 0xff, 'XNC with C=0 is NEG');
  c = one([0x42], { a: 0x01, cc: CC_C }).cpu; eq(c.a, 0xfe, 'XNCA with C=1 is COMA');
  c = one([0x01, 0x10], {}, () => { mem[0x3010] = 0x01; }).cpu; eq(mem[0x3010], 0xff, '0x01 is NEG');
  c = one([0x55], { b: 0x02 }).cpu; eq(c.b, 0x01, '0x55 is LSRB');
  c = one([0x4b], { a: 0x00, cc: CC_C }).cpu; eq(c.a, 0xff, 'XDECA 0'); eq(c.cc & CC_C, 0, 'XDECA 0 clears C');
  c = one([0x4b], { a: 0x05, cc: 0 }).cpu; eq(c.a, 0x04, 'XDECA 5'); eq(c.cc & CC_C, CC_C, 'XDECA sets C');
  c = one([0x5e], { b: 0x12, cc: CC_C | CC_N | CC_V }).cpu; eq(c.b, 0, 'XCLRB'); eq(c.cc, CC_C | CC_Z, 'XCLRB keeps C');
  let r = one([0x18, 0x12], { cc: 0xff });
  eq(r.cycles, 2, 'X18: 2 cycles'); eq(r.cpu.pc, CODE + 1, 'X18 reads the next byte without moving PC');
  eq(r.cpu.cc, 0x26, 'X18: CC = ((CC & next) << 1) | (Z >> 1)');
  eq(one([0x1b]).cycles, 2, '0x1B is a 2-cycle NOP');
  r = one([0x38, 0xfe], { cc: 0xff }); eq(r.cycles, 4, 'XANDCC: 4 cycles'); eq(r.cpu.cc, 0xfe, 'XANDCC');
  r = one([0x3e], { cc: CC_C });
  eq(r.cycles, 19, 'XRES: 19 cycles'); eq(r.cpu.pc, CODE, 'XRES: through the reset vector');
  eq(mem[0x37f4], CC_C, 'XRES: CC stacked without E'); eq(r.cpu.cc, CC_C, 'XRES: CC unchanged');
  r = one([0x87, 0x99], { a: 0x80, cc: CC_V | CC_Z }); eq(r.cycles, 2, 'XSTA #: 2 cycles');
  eq(r.cpu.pc, CODE + 2, 'XSTA #: skips its byte'); eq(r.cpu.cc, CC_N, 'XSTA #: N Z from A, V cleared (MAME)');
  eq(mem[CODE + 1], 0x99, 'XSTA #: writes nothing');
  r = one([0x8f, 0x11, 0x22], { x: 0x1234 }); eq(r.cycles, 3, 'XSTX #: 3 cycles');
  eq(mem[CODE + 2], 0x34, 'XSTX #: X low byte over the second operand byte'); eq(r.cpu.pc, CODE + 3, 'XSTX #: PC');
  r = one([0x10, 0xc3, 0x00, 0x01], { d: 0xffff, cc: 0 });
  eq(r.cpu.d, 0xffff, 'XADDD: D unchanged'); eq(r.cpu.cc, CC_Z | CC_C, 'XADDD: flags of D + operand'); eq(r.cycles, 5, 'XADDD #: 5');
  r = one([0x11, 0xc3, 0x80, 0x00], { u: 0x8000, cc: 0 });
  eq(r.cpu.u, 0x8000, 'XADDU: U unchanged'); eq(r.cpu.cc, CC_Z | CC_V | CC_C, 'XADDU: flags of U + operand (MAME)');
  r = one([0x10, 0x3e], { cc: 0 }); eq(r.cycles, 20, 'XSWI2: 20'); eq(r.cpu.pc, SWI2H, 'XSWI2 vector'); eq(mem[0x37f4], 0, 'XSWI2 no E');
  r = one([0x11, 0x3e], { cc: 0 }); eq(r.cycles, 20, 'XFIRQ: 20'); eq(r.cpu.pc, FIRQH, 'XFIRQ vector'); eq(r.cpu.cc, 0, 'XFIRQ: no mask');
  r = one([0x10, 0x20, 0x00, 0x10]); eq(r.cycles, 6, 'XLBRA (10 20): 6 cycles'); eq(r.cpu.pc, CODE + 0x14, 'XLBRA target');
  // prefix chains: only the first prefix counts, 1 cycle per extra prefix, no interrupt inside the chain
  let cpu = machine([0x10, 0x10, 0x8e, 0x12, 0x34], { cc: CC_I });
  const c1 = cpu.step();
  cpu.cc = 0; cpu.irq(1);                                                       // an IRQ arrives inside the chain
  const c2 = cpu.step();
  eq(c1 + c2, 5, '10 10 8E: LDY in 5 cycles'); eq(cpu.y, 0x1234, '10 10 8E loads Y');
  eq(cpu.pc, CODE + 5, 'no interrupt inside a prefix chain');
  cpu.irq(0);
  check(c1 >= 1 && c2 >= 1, 'each step of a chain takes at least 1 cycle');
  cpu = machine([0x11, 0x10, 0x83, 0x00, 0x05], { u: 5, cc: 0 });
  cpu.step(); cpu.step(); eq(cpu.cc & CC_Z, CC_Z, '11 10 83 is CMPU (page 3 kept)');
  // a prefix before a byte that is no page-2/3 opcode: MAME drops that byte and runs the next as page 1
  cpu = machine([0x10, 0x12, 0x4c, 0x4c], { a: 0 });
  const f1 = cpu.step(), f2 = cpu.step();
  eq(cpu.a, 1, '10 12 4C: 0x12 dropped, INCA runs'); eq(f1 + f2, 4, '10 12 4C: 4 cycles'); eq(cpu.pc, CODE + 3, 'fallback PC');
  check(cpu.undoc['page fallback'] === 1 && cpu.undoc['extra prefix'] === 0, 'undoc counts the fallback');
  const strict = createM6809(bus, { strict: true });
  mem.set([0x4e], CODE); setVec(0xfffe, CODE);
  strict.step();
  let threw = false;
  try { strict.step(); } catch { threw = true; }
  check(threw, 'strict mode throws on an undocumented opcode');
}

// ---- runFit: never a step that ends past tEnd, and the same instructions and results as step() by step()
{
  const fm = new Uint8Array(0x10000);
  const writes: number[] = [];
  const undo: number[] = [];
  const fbus = {
    read: (a: number) => fm[a],
    write: (a: number, v: number) => { writes.push(a, v); undo.push(a, fm[a]); fm[a] = v; },
  };
  const rollback = () => {
    for (let i = undo.length - 2; i >= 0; i -= 2) fm[undo[i]] = undo[i + 1];
    undo.length = 0;
    writes.length = 0;
  };
  for (let i = 0; i < 0x10000; i++) fm[i] = (i * 151 + (i >> 8) * 7 + 3) & 0xff;
  const fit = createM6809(fbus, { code: { mem: fm, base: 0 } });
  const ref = createM6809(fbus);
  const narrow = createM6809(fbus, { code: { mem: fm.subarray(0x8000), base: 0x8000 } });
  const st0: M6809State = {
    ...fit.state(), a: 0x12, b: 0x34, dp: 0x30, cc: 0, x: 0x3000, y: 0x3100, u: 0x3200, s: 0x3800, pc: 0x1000,
    nmiArmed: true, resetPending: false, t: 1000,
  };
  let cases = 0, bad = 0;
  const fail = (msg: string) => { if (bad++ < 10) check(false, msg); else fails++; };
  /** runFit to tEnd from st: no step past tEnd, and step() by step() reaches the same time, state and writes. */
  function fitCase(cpu: M6809, st: M6809State, tEnd: number, what: string) {
    cases++;
    cpu.load(st);
    cpu.runFit(tEnd);
    const t = cpu.t, got = JSON.stringify(cpu.state()), gotW = writes.join();
    rollback();
    if (t > tEnd) { fail(`${what}: runFit(${tEnd}) ran to ${t}`); return; }
    ref.load(st);
    while (ref.t < t) ref.step();
    const want = JSON.stringify(ref.state()), wantW = writes.join();
    rollback();
    if (ref.t !== t || got !== want || gotW !== wantW) fail(`${what}: runFit(${tEnd}) differs from step()`);
  }
  /** One instruction at 0x1000 (prefix, opcode, then bytes): no run past the end at its own length less one, and the
   *  same as step() with room for the longest step. */
  function opCase(bytes: number[], cc: number) {
    const keep = bytes.map((_, i) => fm[0x1000 + i]);
    fm.set(bytes, 0x1000);
    const st = { ...st0, cc };
    ref.load(st);
    const len = ref.step();
    rollback();
    fitCase(fit, st, st.t + len - 1, `${bytes.map(h).join(' ')} cc ${h(cc)}`);
    fitCase(fit, st, st.t + 20, `${bytes.map(h).join(' ')} cc ${h(cc)}`);
    fm.set(keep, 0x1000);
  }
  const allPost = (op: number) => { const hi = op & 0xf0; return hi === 0xa0 || hi === 0xe0 || hi === 0x60 || (op >= 0x30 && op <= 0x3b); };
  for (const cc of [0, 0x0f | CC_I | CC_F]) {
    for (let op = 0; op < 0x100; op++) {
      if (op === 0x10 || op === 0x11) continue;
      const posts = allPost(op) ? Array.from({ length: 256 }, (_, i) => i) : [0x00, 0x7f, 0x80, 0xff];
      for (const p of posts) opCase([op, p, 0x12, 0x34], cc);
    }
    for (const pre of [0x10, 0x11]) {
      for (let op = 0; op < 0x100; op++) {
        const posts = (op & 0xf0) === 0xa0 || (op & 0xf0) === 0xe0 ? Array.from({ length: 256 }, (_, i) => i) : [0x00, 0x80];
        for (const p of posts) opCase([pre, op, p, 0x12, 0x34], cc);
      }
    }
  }
  // RTI with E set and clear on the stack
  for (const e of [0, CC_E]) { fm[0x3800] = e | 0x05; opCase([0x3b], 0); }
  // the states other than an instruction start, each at every end from 0 to 24 cycles away
  const special: [string, Partial<M6809State>][] = [
    ['reset pending', { resetPending: true }],
    ['prefix chain', { chain: 1 }],
    ['SYNC, a masked line', { wait: 1, irqLine: true, cc: CC_I }],
    ['SYNC, no line', { wait: 1 }],
    ['CWAI, IRQ pending', { wait: 2, irqLine: true }],
    ['CWAI, nothing pending', { wait: 2, cc: CC_I | CC_F }],
    ['IRQ pending', { irqLine: true }],
    ['FIRQ pending', { firqLine: true }],
    ['NMI pending', { nmiPending: true }],
    ['HCF', { freeRun: true }],
  ];
  for (const [what, s] of special) for (let k = 0; k <= 24; k++) fitCase(fit, { ...st0, ...s }, st0.t + k, what);
  for (let k = 0; k <= 24; k++) fitCase(narrow, st0, st0.t + k, 'PC outside the code window');
  fm[0xffff] = 0x10;
  for (let k = 0; k <= 24; k++) fitCase(fit, { ...st0, pc: 0xffff }, st0.t + k, 'a prefix at the end of the code window');
  check(cases > 130000, `runFit cases: ${cases}`);
}

// ---- runFit and spin loops: a loop that changes only registers and reads only opts.code / opts.ram has its turns
// counted at once, with the same time, state and instruction count as step() by step(); any other loop runs turn by
// turn (a read with a side effect, a register that changes, an interrupt to take, a trace hook, a write)
{
  const sm = new Uint8Array(0x10000);
  let reads = 0, ioReads = 0, traced = 0;
  const sbus = {
    read: (a: number) => {
      if ((a < 0x8000 || a >= 0x8010) && a !== RTI_AT) reads++;          // data reads (code fetches differ)
      if (a >= 0x6000 && a < 0x6100) ioReads++;
      return sm[a];
    },
    write: (a: number, v: number) => { sm[a] = v; },
  };
  const RTI_AT = 0x9000;
  const fit = createM6809(sbus, {
    code: { mem: sm.subarray(0x8000), base: 0x8000 }, ram: { mem: sm.subarray(0, 0x6000), base: 0 },
  });
  const ref = createM6809(sbus);
  /** prog at 0x8000, from the registers given: runFit 5000 cycles on, against step() by step() to the same time.
   *  Returns the data reads of each (fewer for runFit when it counted turns at once). */
  function spinCase(what: string, prog: number[], regs: Partial<M6809State>, mem: [number, number][] = [],
    trace = false) {
    const setup = () => {
      sm.fill(0x12);
      sm.set(prog, 0x8000);
      sm[RTI_AT] = 0x3b;
      sm[0xfff8] = RTI_AT >> 8; sm[0xfff9] = RTI_AT & 0xff;
      for (const [a, v] of mem) sm[a] = v;
      reads = 0; ioReads = 0; traced = 0;
    };
    const st: M6809State = {
      ...ref.state(), a: 0, b: 0, dp: 0, cc: 0, x: 0, y: 0, u: 0x5000, s: 0x5800, pc: 0x8000, irqLine: false,
      firqLine: false, nmiLine: false, nmiPending: false, nmiArmed: true, wait: 0, chain: 0, freeRun: false,
      resetPending: false, t: 100, ...regs,
    };
    const hook = trace ? () => { traced++; } : null;
    setup();
    fit.load(st); fit.ic = 0; fit.setTrace(hook);
    fit.runFit(st.t + 5000);
    fit.setTrace(null);
    const t = fit.t, got = JSON.stringify(fit.state()), ic = fit.ic, mem1 = sm.slice();
    const fr = reads, fio = ioReads, ftr = traced;
    setup();
    ref.load(st); ref.ic = 0; ref.setTrace(hook);
    while (ref.t < t) ref.step();
    ref.setTrace(null);
    check(t <= st.t + 5000, `${what}: runFit ran past its end`);
    check(ref.t === t && got === JSON.stringify(ref.state()), `${what}: runFit's state differs from step()'s`);
    check(ic === ref.ic && fio === ioReads && ftr === traced,
      `${what}: instructions ${ic}/${ref.ic}, I/O reads ${fio}/${ioReads}, trace calls ${ftr}/${traced}`);
    check(sm.every((v, i) => v === mem1[i]), `${what}: memory differs`);
    check(ref.ic > 100, `${what}: the loop ran (${ref.ic} instructions)`);
    return { fit: fr, ref: reads };
  }
  /** A loop whose turns runFit must count at once (its reads show it: far fewer than step()'s). */
  const counted = (what: string, prog: number[], regs: Partial<M6809State>, mem: [number, number][] = []) => {
    const r = spinCase(what, prog, regs, mem);
    check(r.fit * 20 < r.ref, `${what}: runFit read ${r.fit} times, step() ${r.ref}: the turns were not counted`);
  };
  /** A loop runFit must run turn by turn. */
  const turned = (what: string, prog: number[], regs: Partial<M6809State>, mem: [number, number][] = [],
    trace = false) => {
    const r = spinCase(what, prog, regs, mem, trace);
    check(r.fit === r.ref, `${what}: runFit read ${r.fit} times, step() ${r.ref}`);
  };
  spinCase('BRA *', [0x20, 0xfe], {});
  spinCase('BRA *, a masked IRQ', [0x20, 0xfe], { irqLine: true, cc: CC_I });
  counted('LDA <$80, BEQ (flag 0)', [0x96, 0x80, 0x27, 0xfc], {}, [[0x80, 0]]);
  counted('LDA $108B, BNE (flag set)', [0xb6, 0x10, 0x8b, 0x26, 0xfb], {}, [[0x108b, 5]]);
  counted('TST <$80, BEQ, DP 0x12', [0x0d, 0x80, 0x27, 0xfc], { dp: 0x12 }, [[0x1280, 0]]);
  counted('ADDA <$80 (0), BRA', [0x9b, 0x80, 0x20, 0xfc], { a: 7 }, [[0x80, 0]]);
  counted('CMPA <$80, BNE', [0x91, 0x80, 0x26, 0xfc], { a: 7 }, [[0x80, 3]]);
  counted('LDB $9100 (ROM), BNE', [0xf6, 0x91, 0x00, 0x26, 0xfb], {});
  counted('LDA <$80, BEQ, a masked IRQ', [0x96, 0x80, 0x27, 0xfc], { irqLine: true, cc: CC_I }, [[0x80, 0]]);
  turned('DECB, BRA (B changes)', [0x5a, 0x20, 0xfd], { b: 200 });
  turned('LDA $6010 (a read with a side effect), BNE', [0xb6, 0x60, 0x10, 0x26, 0xfb], {}, [[0x6010, 1]]);
  turned('LDA <$80, BEQ, traced', [0x96, 0x80, 0x27, 0xfc], {}, [[0x80, 0]], true);
  turned('LDA <$80, BEQ, an IRQ to take on every turn (handler RTI)', [0x96, 0x80, 0x27, 0xfc], { irqLine: true },
    [[0x80, 0]]);
  turned('LDA <$80, STA <$81, BEQ (a write)', [0x96, 0x80, 0x97, 0x81, 0x27, 0xfa], {}, [[0x80, 0]]);
  turned('ADDA <$80 (1), BRA (A changes)', [0x9b, 0x80, 0x20, 0xfc], {}, [[0x80, 1]]);
  spinCase('ADDA #1, BRA', [0x8b, 0x01, 0x20, 0xfc], {});
  spinCase('LDA <$80, BEQ out, STA <$80, BRA back', [0x96, 0x80, 0x27, 0x04, 0x97, 0x80, 0x20, 0xf8, 0x20, 0xfe], {},
    [[0x80, 1]]);
}

if (fails) { console.error(`m6809: ${fails} failure(s)`); process.exit(1); }
console.log('M6809 OK');
