// z80.mjs: a complete Zilog Z80 interpreter for the emulated arcade board (src/board/board.ts).
// Plain JavaScript (ES module), no dependencies, no DOM.
//
// What it implements
//   * every opcode of the unprefixed, CB, ED, DD, FD, DDCB and FDCB pages, documented and undocumented
//     (IXh/IXl/IYh/IYl forms, SLL, DDCB register copies, ED mirrors of NEG/RETN/IM, IN F,(C), OUT (C),0);
//   * flags S Z H P/V N C exactly; the undocumented bits 3 (X) and 5 (Y) behind opts.undocFlags (default on);
//     MEMPTR (WZ) is kept for BIT n,(HL) bits 3/5. LDIR, LDDR, CPIR and CPDR set X/Y from the high byte of their own
//     address when they repeat, as MAME 0.289's z80.lst does; the other block instructions follow the classic rules;
//   * T-states per instruction as MAME's z80.cpp tables (cc_op, cc_cb, cc_ed, cc_xy, cc_xycb, cc_ex, read from
//     mame0240): conditional jr/call/ret extra cycles, djnz 13/8, block repeats 21/16, indexed 19/23, DDCB 23/20;
//   * the refresh register R: low 7 bits +1 per M1 cycle. Every opcode fetch is an M1, so each prefix byte counts
//     (CB xx = 2, ED xx = 2, DD xx = 2, DD CB d op = 2: d and op are plain memory reads), each HALT cycle counts 1,
//     the interrupt acknowledge counts 1 (opts.rOnIrq, default on, as current MAME z80.lst take_interrupt; MAME
//     0.240's z80.cpp did not). Bit 7 is only written by LD R,A. LD A,R returns (R & 0x7F) | R7 and sets
//     S Z from A, H = N = 0, P/V = IFF2, C kept. The NMOS quirk (an interrupt accepted right after LD A,R/I
//     clears P/V) is behind opts.ldairQuirk, default off as in MAME 0.289 (z80.inc: HAS_LDAIR_QUIRK 0);
//   * IFF1/IFF2, EI delay (no interrupt is accepted between EI and the next instruction), HALT (4 T + 1 R per
//     cycle), IM 0 (RST n on the bus only), IM 1, IM 2 (vector word read through the bus at (I << 8) | bus byte).
//
// Interface
//   const cpu = createZ80(bus, opts)
//   bus = { read(a), write(a, v), fetch(a) (M1 read; defaults to read), input(port16), output(port16, v),
//           ack() -> data-bus byte for the interrupt acknowledge }
//   cpu.step()           one instruction, or one interrupt acknowledge, or one HALT cycle
//   cpu.run(tEnd)        step while cpu.t < tEnd (returns at an instruction boundary with t >= tEnd)
//   cpu.runUntil(tEnd, pcSet)  like run but also stops when PC is in pcSet (a Set) at a boundary
//   cpu.irq(level)       drive the (level-triggered) INT line
//   cpu.state() / cpu.load(obj)  all registers and the pending-quirk flags (afterEi, afterLdair), so a snapshot
//                        taken at any instruction boundary resumes exactly; plus property getters/setters
//                        (cpu.pc, cpu.t, cpu.r, ...)
//   cpu.undoc            counts of undocumented/undefined opcode executions by kind
//
// Design: one closure holds every register as a local variable (fast in V8); exec() is a 256-way switch, the
// prefixed pages are separate switch functions. Flags come from precomputed 256-entry tables (SZ, SZP, inc/dec).

export const CF = 0x01, NF = 0x02, PF = 0x04, XF = 0x08, HF = 0x10, YF = 0x20, ZF = 0x40, SF = 0x80;

// ---- T-state tables (MAME mame0240 src/devices/cpu/z80/z80.cpp)
const OPT = Uint8Array.from([
  4,10, 7, 6, 4, 4, 7, 4, 4,11, 7, 6, 4, 4, 7, 4,
  8,10, 7, 6, 4, 4, 7, 4,12,11, 7, 6, 4, 4, 7, 4,
  7,10,16, 6, 4, 4, 7, 4, 7,11,16, 6, 4, 4, 7, 4,
  7,10,13, 6,11,11,10, 4, 7,11,13, 6, 4, 4, 7, 4,
  4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
  4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
  4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
  7, 7, 7, 7, 7, 7, 4, 7, 4, 4, 4, 4, 4, 4, 7, 4,
  4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
  4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
  4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
  4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
  5,10,10,10,10,11, 7,11, 5,10,10, 0,10,17, 7,11,
  5,10,10,11,10,11, 7,11, 5, 4,10,11,10, 0, 7,11,
  5,10,10,19,10,11, 7,11, 5, 4,10, 4,10, 0, 7,11,
  5,10,10, 4,10,11, 7,11, 5, 6,10, 4,10, 0, 7,11]);
const CBT = new Uint8Array(256), EDT = new Uint8Array(256), XYT = new Uint8Array(256), XYCBT = new Uint8Array(256);
for (let o = 0; o < 256; o++) {
  CBT[o] = (o & 7) === 6 ? ((o & 0xc0) === 0x40 ? 12 : 15) : 8;
  XYCBT[o] = (o & 0xc0) === 0x40 ? 20 : 23;
  XYT[o] = OPT[o] + 4;                                   // DD/FD + an opcode that does not use HL: main + 4
  EDT[o] = 8;                                            // undefined ED xx: 8 T (two NOPs)
}
// indexed forms (MAME cc_xy)
for (const o of [0x34, 0x35]) XYT[o] = 23;
for (const o of [0x36, 0x46, 0x4e, 0x56, 0x5e, 0x66, 0x6e, 0x7e, 0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x77,
  0x86, 0x8e, 0x96, 0x9e, 0xa6, 0xae, 0xb6, 0xbe]) XYT[o] = 19;
XYT[0xcb] = 0; XYT[0xdd] = 4; XYT[0xed] = 4; XYT[0xfd] = 4; // the next page adds its own cost
// ED page (MAME cc_ed)
for (let o = 0x40; o < 0x80; o++) {
  const lo = o & 7;
  EDT[o] = [12, 12, 15, 20, 8, 14, 8, 9][lo];
}
EDT[0x67] = 18; EDT[0x6f] = 18; EDT[0x77] = 8; EDT[0x7f] = 8;
for (const o of [0xa0, 0xa1, 0xa2, 0xa3, 0xa8, 0xa9, 0xaa, 0xab, 0xb0, 0xb1, 0xb2, 0xb3, 0xb8, 0xb9, 0xba, 0xbb]) {
  EDT[o] = 16;
}
export const TABLES = { OPT, CBT, EDT, XYT, XYCBT };

export function createZ80(bus, opts = {}) {
  const rd = bus.read, wr = bus.write, fetch = bus.fetch || bus.read;
  const inp = bus.input || (() => 0xff), outp = bus.output || (() => {});
  const ack = bus.ack || (() => 0xff);
  const YX = opts.undocFlags === false ? 0 : (YF | XF);   // the undocumented-flags switch
  const rOnIrq = opts.rOnIrq !== false;
  const ldairQuirk = opts.ldairQuirk === true;
  const strict = !!opts.strict;                           // throw on undefined opcodes

  // ---- flag tables
  const SZ = new Uint8Array(256), SZP = new Uint8Array(256),
    SZHVinc = new Uint8Array(256), SZHVdec = new Uint8Array(256);
  const SZBIT = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let p = 0; for (let k = 0; k < 8; k++) p ^= (i >> k) & 1;
    SZ[i] = (i & SF) | (i === 0 ? ZF : 0) | (i & YX);
    SZBIT[i] = (i & SF) | (i === 0 ? ZF | PF : 0);       // BIT: Z and P/V set when the bit is 0, S when bit 7 set
    SZP[i] = SZ[i] | (p ? 0 : PF);
    SZHVinc[i] = SZ[i] | (i === 0x80 ? PF : 0) | ((i & 0x0f) === 0 ? HF : 0);
    SZHVdec[i] = SZ[i] | NF | (i === 0x7f ? PF : 0) | ((i & 0x0f) === 0x0f ? HF : 0);
  }

  // ---- registers (MAME device_start/reset values: IX = IY = 0xFFFF, F = ZF, everything else 0)
  let a = 0, f = ZF, b = 0, c = 0, d = 0, e = 0, h = 0, l = 0;
  let a_ = 0, f_ = 0, b_ = 0, c_ = 0, d_ = 0, e_ = 0, h_ = 0, l_ = 0;
  let ix = 0xffff, iy = 0xffff, sp = 0, pc = 0, wz = 0, i = 0, r = 0, r7 = 0;
  let iff1 = false, iff2 = false, im = 0, halted = false, afterEi = false, afterLdair = false, irqLine = false;
  let t = 0;                                              // T-states since power-on (exact integer up to 2^53)
  let ic = 0;                                             // instructions executed (statistics only)
  const undoc = Object.create(null);
  const note = (k) => {
    undoc[k] = (undoc[k] || 0) + 1;
    if (strict) throw new Error('undocumented ' + k + ' at pc ' + hex4(pc));
  };

  // ---- bus helpers
  const m1 = () => { r++; const v = fetch(pc); pc = (pc + 1) & 0xffff; return v; };
  const imm = () => { const v = rd(pc); pc = (pc + 1) & 0xffff; return v; };
  const imm16 = () => { const lo = imm(); return lo | (imm() << 8); };
  const rd16 = (ad) => rd(ad) | (rd((ad + 1) & 0xffff) << 8);
  const wr16 = (ad, v) => { wr(ad, v & 0xff); wr((ad + 1) & 0xffff, v >> 8); };
  const push = (v) => { sp = (sp - 1) & 0xffff; wr(sp, v >> 8); sp = (sp - 1) & 0xffff; wr(sp, v & 0xff); };
  const pop = () => { const v = rd(sp) | (rd((sp + 1) & 0xffff) << 8); sp = (sp + 2) & 0xffff; return v; };
  const sb = (v) => (v < 128 ? v : v - 256);

  // ---- ALU
  function add8(v, cy) {
    const res = a + v + cy;
    f = SZ[res & 0xff] | ((res >> 8) & CF) | ((a ^ v ^ res) & HF) | ((((a ^ ~v) & (a ^ res)) & 0x80) >> 5);
    a = res & 0xff;
  }
  function sub8(v, cy) {
    const res = a - v - cy;
    f = SZ[res & 0xff] | NF | ((res >> 8) & CF) | ((a ^ v ^ res) & HF) | ((((a ^ v) & (a ^ res)) & 0x80) >> 5);
    a = res & 0xff;
  }
  function cp8(v) {                                       // like SUB, but X/Y come from the operand
    const res = a - v;
    f = (SZ[res & 0xff] & ~YX) | (v & YX) | NF | ((res >> 8) & CF) | ((a ^ v ^ res) & HF) |
      ((((a ^ v) & (a ^ res)) & 0x80) >> 5);
  }
  const and8 = (v) => { a &= v; f = SZP[a] | HF; };
  const xor8 = (v) => { a = (a ^ v) & 0xff; f = SZP[a]; };
  const or8 = (v) => { a = (a | v) & 0xff; f = SZP[a]; };
  function alu(k, v) {
    switch (k) {
      case 0: add8(v, 0); break; case 1: add8(v, f & CF); break;
      case 2: sub8(v, 0); break; case 3: sub8(v, f & CF); break;
      case 4: and8(v); break; case 5: xor8(v); break; case 6: or8(v); break; default: cp8(v);
    }
  }
  const inc8 = (v) => { v = (v + 1) & 0xff; f = (f & CF) | SZHVinc[v]; return v; };
  const dec8 = (v) => { v = (v - 1) & 0xff; f = (f & CF) | SZHVdec[v]; return v; };
  function add16(x, y) {                                  // ADD HL/IX/IY,rr: S Z P/V kept
    const res = x + y; wz = (x + 1) & 0xffff;
    f = (f & (SF | ZF | PF)) | ((res >> 16) & CF) | (((x ^ y ^ res) >> 8) & HF) | ((res >> 8) & YX);
    return res & 0xffff;
  }
  function adc16(y) {
    const x = (h << 8) | l, res = x + y + (f & CF); wz = (x + 1) & 0xffff;
    f = ((res >> 8) & SF) | ((res & 0xffff) ? 0 : ZF) | ((res >> 16) & CF) | (((x ^ y ^ res) >> 8) & HF) |
      ((((x ^ ~y) & (x ^ res)) & 0x8000) >> 13) | ((res >> 8) & YX);
    h = (res >> 8) & 0xff; l = res & 0xff;
  }
  function sbc16(y) {
    const x = (h << 8) | l, res = x - y - (f & CF); wz = (x + 1) & 0xffff;
    f = ((res >> 8) & SF) | ((res & 0xffff) ? 0 : ZF) | ((res >> 16) & CF) | (((x ^ y ^ res) >> 8) & HF) |
      ((((x ^ y) & (x ^ res)) & 0x8000) >> 13) | NF | ((res >> 8) & YX);
    h = (res >> 8) & 0xff; l = res & 0xff;
  }
  function daa() {                                        // as MAME z80.cpp daa()
    let v = a;
    if (f & NF) { if ((f & HF) || (a & 0x0f) > 9) v -= 6; if ((f & CF) || a > 0x99) v -= 0x60; }
    else { if ((f & HF) || (a & 0x0f) > 9) v += 6; if ((f & CF) || a > 0x99) v += 0x60; }
    v &= 0xff;
    f = (f & (CF | NF)) | (a > 0x99 ? CF : 0) | ((a ^ v) & HF) | SZP[v];
    a = v;
  }
  // CB rotates and shifts: k = (op >> 3) & 7
  function rot(k, v) {
    let res, cy;
    switch (k) {
      case 0: cy = v >> 7; res = ((v << 1) | cy) & 0xff; break;                  // RLC
      case 1: cy = v & 1; res = (v >> 1) | (cy << 7); break;                      // RRC
      case 2: cy = v >> 7; res = ((v << 1) | (f & CF)) & 0xff; break;             // RL
      case 3: cy = v & 1; res = (v >> 1) | ((f & CF) << 7); break;                // RR
      case 4: cy = v >> 7; res = (v << 1) & 0xff; break;                          // SLA
      case 5: cy = v & 1; res = (v >> 1) | (v & 0x80); break;                     // SRA
      case 6: cy = v >> 7; res = ((v << 1) | 1) & 0xff; note('sll'); break;       // SLL (undocumented)
      default: cy = v & 1; res = v >> 1;                                          // SRL
    }
    f = SZP[res] | cy;
    return res;
  }
  const bitf = (n, v, yxsrc) => { f = (f & CF) | HF | SZBIT[v & (1 << n)] | (yxsrc & YX); };

  // register access by 3-bit index (6 = (HL) handled by callers)
  function getr(k) {
    switch (k) {
      case 0: return b; case 1: return c; case 2: return d; case 3: return e;
      case 4: return h; case 5: return l; case 7: return a;
    }
    return rd((h << 8) | l);
  }
  function setr(k, v) {
    switch (k) {
      case 0: b = v; break; case 1: c = v; break; case 2: d = v; break; case 3: e = v; break;
      case 4: h = v; break; case 5: l = v; break; case 7: a = v; break; default: wr((h << 8) | l, v);
    }
  }

  // ---- unprefixed page
  function exec(op) {
    t += OPT[op];
    let v, w, ad;
    switch (op) {
      case 0x00: break;
      case 0x01: c = imm(); b = imm(); break;
      case 0x02: ad = (b << 8) | c; wr(ad, a); wz = ((ad + 1) & 0xff) | (a << 8); break;
      case 0x03: if (++c === 256) { c = 0; b = (b + 1) & 0xff; } break;
      case 0x04: b = inc8(b); break;
      case 0x05: b = dec8(b); break;
      case 0x06: b = imm(); break;
      case 0x07: a = ((a << 1) | (a >> 7)) & 0xff; f = (f & (SF | ZF | PF)) | (a & (YX | CF)); break;
      case 0x08: v = a; a = a_; a_ = v; v = f; f = f_; f_ = v; break;
      case 0x09: w = add16((h << 8) | l, (b << 8) | c); h = w >> 8; l = w & 0xff; break;
      case 0x0a: ad = (b << 8) | c; a = rd(ad); wz = (ad + 1) & 0xffff; break;
      case 0x0b: if (--c < 0) { c = 0xff; b = (b - 1) & 0xff; } break;
      case 0x0c: c = inc8(c); break;
      case 0x0d: c = dec8(c); break;
      case 0x0e: c = imm(); break;
      case 0x0f: f = (f & (SF | ZF | PF)) | (a & CF); a = (a >> 1) | ((a & 1) << 7); f |= a & YX; break;
      case 0x10: v = imm(); b = (b - 1) & 0xff; if (b) { pc = (pc + sb(v)) & 0xffff; wz = pc; t += 5; } break;
      case 0x11: e = imm(); d = imm(); break;
      case 0x12: ad = (d << 8) | e; wr(ad, a); wz = ((ad + 1) & 0xff) | (a << 8); break;
      case 0x13: if (++e === 256) { e = 0; d = (d + 1) & 0xff; } break;
      case 0x14: d = inc8(d); break;
      case 0x15: d = dec8(d); break;
      case 0x16: d = imm(); break;
      case 0x17: v = ((a << 1) | (f & CF)) & 0xff; f = (f & (SF | ZF | PF)) | (a >> 7) | (v & YX); a = v; break;
      case 0x18: v = imm(); pc = (pc + sb(v)) & 0xffff; wz = pc; break;
      case 0x19: w = add16((h << 8) | l, (d << 8) | e); h = w >> 8; l = w & 0xff; break;
      case 0x1a: ad = (d << 8) | e; a = rd(ad); wz = (ad + 1) & 0xffff; break;
      case 0x1b: if (--e < 0) { e = 0xff; d = (d - 1) & 0xff; } break;
      case 0x1c: e = inc8(e); break;
      case 0x1d: e = dec8(e); break;
      case 0x1e: e = imm(); break;
      case 0x1f: v = (a >> 1) | ((f & CF) << 7); f = (f & (SF | ZF | PF)) | (a & CF) | (v & YX); a = v; break;
      case 0x20: v = imm(); if (!(f & ZF)) { pc = (pc + sb(v)) & 0xffff; wz = pc; t += 5; } break;
      case 0x21: l = imm(); h = imm(); break;
      case 0x22: ad = imm16(); wr(ad, l); wr((ad + 1) & 0xffff, h); wz = (ad + 1) & 0xffff; break;
      case 0x23: if (++l === 256) { l = 0; h = (h + 1) & 0xff; } break;
      case 0x24: h = inc8(h); break;
      case 0x25: h = dec8(h); break;
      case 0x26: h = imm(); break;
      case 0x27: daa(); break;
      case 0x28: v = imm(); if (f & ZF) { pc = (pc + sb(v)) & 0xffff; wz = pc; t += 5; } break;
      case 0x29: w = (h << 8) | l; w = add16(w, w); h = w >> 8; l = w & 0xff; break;
      case 0x2a: ad = imm16(); l = rd(ad); h = rd((ad + 1) & 0xffff); wz = (ad + 1) & 0xffff; break;
      case 0x2b: if (--l < 0) { l = 0xff; h = (h - 1) & 0xff; } break;
      case 0x2c: l = inc8(l); break;
      case 0x2d: l = dec8(l); break;
      case 0x2e: l = imm(); break;
      case 0x2f: a ^= 0xff; f = (f & (SF | ZF | PF | CF)) | HF | NF | (a & YX); break;
      case 0x30: v = imm(); if (!(f & CF)) { pc = (pc + sb(v)) & 0xffff; wz = pc; t += 5; } break;
      case 0x31: sp = imm16(); break;
      case 0x32: ad = imm16(); wr(ad, a); wz = ((ad + 1) & 0xff) | (a << 8); break;
      case 0x33: sp = (sp + 1) & 0xffff; break;
      case 0x34: ad = (h << 8) | l; wr(ad, inc8(rd(ad))); break;
      case 0x35: ad = (h << 8) | l; wr(ad, dec8(rd(ad))); break;
      case 0x36: v = imm(); wr((h << 8) | l, v); break;
      case 0x37: f = (f & (SF | ZF | PF)) | CF | (a & YX); break;
      case 0x38: v = imm(); if (f & CF) { pc = (pc + sb(v)) & 0xffff; wz = pc; t += 5; } break;
      case 0x39: w = add16((h << 8) | l, sp); h = w >> 8; l = w & 0xff; break;
      case 0x3a: ad = imm16(); a = rd(ad); wz = (ad + 1) & 0xffff; break;
      case 0x3b: sp = (sp - 1) & 0xffff; break;
      case 0x3c: a = inc8(a); break;
      case 0x3d: a = dec8(a); break;
      case 0x3e: a = imm(); break;
      case 0x3f: f = ((f & (SF | ZF | PF | CF)) | ((f & CF) << 4) | (a & YX)) ^ CF; break;
      // LD r,r'
      case 0x40: break; case 0x41: b = c; break; case 0x42: b = d; break; case 0x43: b = e; break;
      case 0x44: b = h; break; case 0x45: b = l; break; case 0x46: b = rd((h << 8) | l); break; case 0x47: b = a; break;
      case 0x48: c = b; break; case 0x49: break; case 0x4a: c = d; break; case 0x4b: c = e; break;
      case 0x4c: c = h; break; case 0x4d: c = l; break; case 0x4e: c = rd((h << 8) | l); break; case 0x4f: c = a; break;
      case 0x50: d = b; break; case 0x51: d = c; break; case 0x52: break; case 0x53: d = e; break;
      case 0x54: d = h; break; case 0x55: d = l; break; case 0x56: d = rd((h << 8) | l); break; case 0x57: d = a; break;
      case 0x58: e = b; break; case 0x59: e = c; break; case 0x5a: e = d; break; case 0x5b: break;
      case 0x5c: e = h; break; case 0x5d: e = l; break; case 0x5e: e = rd((h << 8) | l); break; case 0x5f: e = a; break;
      case 0x60: h = b; break; case 0x61: h = c; break; case 0x62: h = d; break; case 0x63: h = e; break;
      case 0x64: break; case 0x65: h = l; break; case 0x66: h = rd((h << 8) | l); break; case 0x67: h = a; break;
      case 0x68: l = b; break; case 0x69: l = c; break; case 0x6a: l = d; break; case 0x6b: l = e; break;
      case 0x6c: l = h; break; case 0x6d: break; case 0x6e: l = rd((h << 8) | l); break; case 0x6f: l = a; break;
      case 0x70: wr((h << 8) | l, b); break; case 0x71: wr((h << 8) | l, c); break;
      case 0x72: wr((h << 8) | l, d); break; case 0x73: wr((h << 8) | l, e); break;
      case 0x74: wr((h << 8) | l, h); break; case 0x75: wr((h << 8) | l, l); break;
      case 0x76: halted = true; break;                  // HALT: PC stays after the HALT byte; cycles in step()
      case 0x77: wr((h << 8) | l, a); break;
      case 0x78: a = b; break; case 0x79: a = c; break; case 0x7a: a = d; break; case 0x7b: a = e; break;
      case 0x7c: a = h; break; case 0x7d: a = l; break; case 0x7e: a = rd((h << 8) | l); break; case 0x7f: break;
      // ALU A,r
      case 0x80: add8(b, 0); break; case 0x81: add8(c, 0); break;
      case 0x82: add8(d, 0); break; case 0x83: add8(e, 0); break;
      case 0x84: add8(h, 0); break; case 0x85: add8(l, 0); break;
      case 0x86: add8(rd((h << 8) | l), 0); break; case 0x87: add8(a, 0); break;
      case 0x88: add8(b, f & CF); break; case 0x89: add8(c, f & CF); break;
      case 0x8a: add8(d, f & CF); break; case 0x8b: add8(e, f & CF); break;
      case 0x8c: add8(h, f & CF); break; case 0x8d: add8(l, f & CF); break;
      case 0x8e: add8(rd((h << 8) | l), f & CF); break; case 0x8f: add8(a, f & CF); break;
      case 0x90: sub8(b, 0); break; case 0x91: sub8(c, 0); break;
      case 0x92: sub8(d, 0); break; case 0x93: sub8(e, 0); break;
      case 0x94: sub8(h, 0); break; case 0x95: sub8(l, 0); break;
      case 0x96: sub8(rd((h << 8) | l), 0); break; case 0x97: sub8(a, 0); break;
      case 0x98: sub8(b, f & CF); break; case 0x99: sub8(c, f & CF); break;
      case 0x9a: sub8(d, f & CF); break; case 0x9b: sub8(e, f & CF); break;
      case 0x9c: sub8(h, f & CF); break; case 0x9d: sub8(l, f & CF); break;
      case 0x9e: sub8(rd((h << 8) | l), f & CF); break; case 0x9f: sub8(a, f & CF); break;
      case 0xa0: and8(b); break; case 0xa1: and8(c); break; case 0xa2: and8(d); break; case 0xa3: and8(e); break;
      case 0xa4: and8(h); break; case 0xa5: and8(l); break;
      case 0xa6: and8(rd((h << 8) | l)); break; case 0xa7: and8(a); break;
      case 0xa8: xor8(b); break; case 0xa9: xor8(c); break; case 0xaa: xor8(d); break; case 0xab: xor8(e); break;
      case 0xac: xor8(h); break; case 0xad: xor8(l); break;
      case 0xae: xor8(rd((h << 8) | l)); break; case 0xaf: xor8(a); break;
      case 0xb0: or8(b); break; case 0xb1: or8(c); break; case 0xb2: or8(d); break; case 0xb3: or8(e); break;
      case 0xb4: or8(h); break; case 0xb5: or8(l); break;
      case 0xb6: or8(rd((h << 8) | l)); break; case 0xb7: or8(a); break;
      case 0xb8: cp8(b); break; case 0xb9: cp8(c); break; case 0xba: cp8(d); break; case 0xbb: cp8(e); break;
      case 0xbc: cp8(h); break; case 0xbd: cp8(l); break;
      case 0xbe: cp8(rd((h << 8) | l)); break; case 0xbf: cp8(a); break;
      // returns, jumps, calls, stack
      case 0xc0: if (!(f & ZF)) { pc = pop(); wz = pc; t += 6; } break;
      case 0xc1: c = rd(sp); b = rd((sp + 1) & 0xffff); sp = (sp + 2) & 0xffff; break;
      case 0xc2: ad = imm16(); wz = ad; if (!(f & ZF)) pc = ad; break;
      case 0xc3: pc = imm16(); wz = pc; break;
      case 0xc4: ad = imm16(); wz = ad; if (!(f & ZF)) { push(pc); pc = ad; t += 7; } break;
      case 0xc5: push((b << 8) | c); break;
      case 0xc6: add8(imm(), 0); break;
      case 0xc7: push(pc); pc = 0x00; wz = pc; break;
      case 0xc8: if (f & ZF) { pc = pop(); wz = pc; t += 6; } break;
      case 0xc9: pc = pop(); wz = pc; break;
      case 0xca: ad = imm16(); wz = ad; if (f & ZF) pc = ad; break;
      case 0xcb: execCB(m1()); break;
      case 0xcc: ad = imm16(); wz = ad; if (f & ZF) { push(pc); pc = ad; t += 7; } break;
      case 0xcd: ad = imm16(); wz = ad; push(pc); pc = ad; break;
      case 0xce: add8(imm(), f & CF); break;
      case 0xcf: push(pc); pc = 0x08; wz = pc; break;
      case 0xd0: if (!(f & CF)) { pc = pop(); wz = pc; t += 6; } break;
      case 0xd1: e = rd(sp); d = rd((sp + 1) & 0xffff); sp = (sp + 2) & 0xffff; break;
      case 0xd2: ad = imm16(); wz = ad; if (!(f & CF)) pc = ad; break;
      case 0xd3: v = imm(); outp(v | (a << 8), a); wz = ((v + 1) & 0xff) | (a << 8); break;
      case 0xd4: ad = imm16(); wz = ad; if (!(f & CF)) { push(pc); pc = ad; t += 7; } break;
      case 0xd5: push((d << 8) | e); break;
      case 0xd6: sub8(imm(), 0); break;
      case 0xd7: push(pc); pc = 0x10; wz = pc; break;
      case 0xd8: if (f & CF) { pc = pop(); wz = pc; t += 6; } break;
      case 0xd9: v = b; b = b_; b_ = v; v = c; c = c_; c_ = v; v = d; d = d_; d_ = v;
        v = e; e = e_; e_ = v; v = h; h = h_; h_ = v; v = l; l = l_; l_ = v; break;
      case 0xda: ad = imm16(); wz = ad; if (f & CF) pc = ad; break;
      case 0xdb: v = imm(); ad = v | (a << 8); a = inp(ad); wz = (ad + 1) & 0xffff; break;
      case 0xdc: ad = imm16(); wz = ad; if (f & CF) { push(pc); pc = ad; t += 7; } break;
      case 0xdd: execXY(m1(), false); break;
      case 0xde: sub8(imm(), f & CF); break;
      case 0xdf: push(pc); pc = 0x18; wz = pc; break;
      case 0xe0: if (!(f & PF)) { pc = pop(); wz = pc; t += 6; } break;
      case 0xe1: l = rd(sp); h = rd((sp + 1) & 0xffff); sp = (sp + 2) & 0xffff; break;
      case 0xe2: ad = imm16(); wz = ad; if (!(f & PF)) pc = ad; break;
      case 0xe3:
        v = rd(sp); w = rd((sp + 1) & 0xffff); wr(sp, l); wr((sp + 1) & 0xffff, h);
        l = v; h = w; wz = (h << 8) | l;
        break;
      case 0xe4: ad = imm16(); wz = ad; if (!(f & PF)) { push(pc); pc = ad; t += 7; } break;
      case 0xe5: push((h << 8) | l); break;
      case 0xe6: and8(imm()); break;
      case 0xe7: push(pc); pc = 0x20; wz = pc; break;
      case 0xe8: if (f & PF) { pc = pop(); wz = pc; t += 6; } break;
      case 0xe9: pc = (h << 8) | l; break;
      case 0xea: ad = imm16(); wz = ad; if (f & PF) pc = ad; break;
      case 0xeb: v = d; d = h; h = v; v = e; e = l; l = v; break;
      case 0xec: ad = imm16(); wz = ad; if (f & PF) { push(pc); pc = ad; t += 7; } break;
      case 0xed: execED(m1()); break;
      case 0xee: xor8(imm()); break;
      case 0xef: push(pc); pc = 0x28; wz = pc; break;
      case 0xf0: if (!(f & SF)) { pc = pop(); wz = pc; t += 6; } break;
      case 0xf1: f = rd(sp); a = rd((sp + 1) & 0xffff); sp = (sp + 2) & 0xffff; break;
      case 0xf2: ad = imm16(); wz = ad; if (!(f & SF)) pc = ad; break;
      case 0xf3: iff1 = iff2 = false; break;
      case 0xf4: ad = imm16(); wz = ad; if (!(f & SF)) { push(pc); pc = ad; t += 7; } break;
      case 0xf5: push((a << 8) | f); break;
      case 0xf6: or8(imm()); break;
      case 0xf7: push(pc); pc = 0x30; wz = pc; break;
      case 0xf8: if (f & SF) { pc = pop(); wz = pc; t += 6; } break;
      case 0xf9: sp = (h << 8) | l; break;
      case 0xfa: ad = imm16(); wz = ad; if (f & SF) pc = ad; break;
      case 0xfb: iff1 = iff2 = true; afterEi = true; break;
      case 0xfc: ad = imm16(); wz = ad; if (f & SF) { push(pc); pc = ad; t += 7; } break;
      case 0xfd: execXY(m1(), true); break;
      case 0xfe: cp8(imm()); break;
      case 0xff: push(pc); pc = 0x38; wz = pc; break;
    }
  }

  // ---- CB page
  function execCB(op) {
    t += CBT[op];
    const k = op & 7, n = (op >> 3) & 7;
    let v = getr(k);
    switch (op >> 6) {
      case 0: setr(k, rot(n, v)); break;
      case 1: bitf(n, v, k === 6 ? wz >> 8 : v); break;
      case 2: setr(k, v & ~(1 << n)); break;
      default: setr(k, v | (1 << n));
    }
  }

  // ---- ED page
  function execED(op) {
    t += EDT[op];
    let v, w, ad;
    switch (op) {
      case 0x40: case 0x48: case 0x50: case 0x58: case 0x60: case 0x68: case 0x78: {      // IN r,(C)
        ad = (b << 8) | c; v = inp(ad); f = (f & CF) | SZP[v]; setr((op >> 3) & 7, v); wz = (ad + 1) & 0xffff; break;
      }
      case 0x70: ad = (b << 8) | c; v = inp(ad); f = (f & CF) | SZP[v]; wz = (ad + 1) & 0xffff; note('in f,(c)'); break;
      case 0x41: case 0x49: case 0x51: case 0x59: case 0x61: case 0x69: case 0x79:        // OUT (C),r
        ad = (b << 8) | c; outp(ad, getr((op >> 3) & 7)); wz = (ad + 1) & 0xffff; break;
      case 0x71: ad = (b << 8) | c; outp(ad, 0); wz = (ad + 1) & 0xffff; note('out (c),0'); break;
      case 0x42: sbc16((b << 8) | c); break; case 0x52: sbc16((d << 8) | e); break;
      case 0x62: sbc16((h << 8) | l); break; case 0x72: sbc16(sp); break;
      case 0x4a: adc16((b << 8) | c); break; case 0x5a: adc16((d << 8) | e); break;
      case 0x6a: adc16((h << 8) | l); break; case 0x7a: adc16(sp); break;
      case 0x43: ad = imm16(); wr(ad, c); wr((ad + 1) & 0xffff, b); wz = (ad + 1) & 0xffff; break;
      case 0x53: ad = imm16(); wr(ad, e); wr((ad + 1) & 0xffff, d); wz = (ad + 1) & 0xffff; break;
      case 0x63: ad = imm16(); wr(ad, l); wr((ad + 1) & 0xffff, h); wz = (ad + 1) & 0xffff; note('ed63'); break;
      case 0x73: ad = imm16(); wr16(ad, sp); wz = (ad + 1) & 0xffff; break;
      case 0x4b: ad = imm16(); c = rd(ad); b = rd((ad + 1) & 0xffff); wz = (ad + 1) & 0xffff; break;
      case 0x5b: ad = imm16(); e = rd(ad); d = rd((ad + 1) & 0xffff); wz = (ad + 1) & 0xffff; break;
      case 0x6b: ad = imm16(); l = rd(ad); h = rd((ad + 1) & 0xffff); wz = (ad + 1) & 0xffff; note('ed6b'); break;
      case 0x7b: ad = imm16(); sp = rd16(ad); wz = (ad + 1) & 0xffff; break;
      case 0x44: case 0x4c: case 0x54: case 0x5c: case 0x64: case 0x6c: case 0x74: case 0x7c:   // NEG
        if (op !== 0x44) note('neg mirror'); v = a; a = 0; sub8(v, 0); break;
      case 0x45: case 0x55: case 0x65: case 0x75: case 0x4d: case 0x5d: case 0x6d: case 0x7d:   // RETN / RETI
        if (op !== 0x45 && op !== 0x4d) note('retn mirror'); pc = pop(); wz = pc; iff1 = iff2; break;
      case 0x46: case 0x66: im = 0; if (op !== 0x46) note('im mirror'); break;
      case 0x4e: case 0x6e: im = 0; note('im 0/1'); break;
      case 0x56: case 0x76: im = 1; if (op !== 0x56) note('im mirror'); break;
      case 0x5e: case 0x7e: im = 2; if (op !== 0x5e) note('im mirror'); break;
      case 0x47: i = a; break;
      case 0x4f: r = a; r7 = a & 0x80; break;                                                     // LD R,A
      case 0x57: a = i; f = (f & CF) | SZ[a] | (iff2 ? PF : 0); afterLdair = true; break;          // LD A,I
      case 0x5f: a = (r & 0x7f) | r7; f = (f & CF) | SZ[a] | (iff2 ? PF : 0); afterLdair = true; break; // LD A,R
      case 0x67: ad = (h << 8) | l; v = rd(ad); wr(ad, ((a << 4) | (v >> 4)) & 0xff); a = (a & 0xf0) | (v & 0x0f);
        f = (f & CF) | SZP[a]; wz = (ad + 1) & 0xffff; break;                                      // RRD
      case 0x6f: ad = (h << 8) | l; v = rd(ad); wr(ad, ((v << 4) | (a & 0x0f)) & 0xff); a = (a & 0xf0) | (v >> 4);
        f = (f & CF) | SZP[a]; wz = (ad + 1) & 0xffff; break;                                      // RLD
      case 0x77: case 0x7f: note('ed nop'); break;
      case 0xa0: case 0xa8: case 0xb0: case 0xb8: {                                               // LDI LDD LDIR LDDR
        const step = op & 8 ? -1 : 1;
        v = rd((h << 8) | l); wr((d << 8) | e, v);
        w = (((h << 8) | l) + step) & 0xffff; h = w >> 8; l = w & 0xff;
        w = (((d << 8) | e) + step) & 0xffff; d = w >> 8; e = w & 0xff;
        w = (((b << 8) | c) - 1) & 0xffff; b = w >> 8; c = w & 0xff;
        const n = (v + a) & 0xff;
        f = (f & (SF | ZF | CF)) | (w ? PF : 0) | (((n & 0x02) << 4) | (n & 0x08)) & YX;
        if (op & 0x10 && w) { pc = (pc - 2) & 0xffff; wz = (pc + 1) & 0xffff; t += 5; f = (f & ~YX) | ((pc >> 8) & YX); }
        break;
      }
      case 0xa1: case 0xa9: case 0xb1: case 0xb9: {                                               // CPI CPD CPIR CPDR
        const step = op & 8 ? -1 : 1;
        v = rd((h << 8) | l); const res = (a - v) & 0xff;
        w = (((h << 8) | l) + step) & 0xffff; h = w >> 8; l = w & 0xff;
        w = (((b << 8) | c) - 1) & 0xffff; b = w >> 8; c = w & 0xff;
        wz = (wz + step) & 0xffff;
        f = (f & CF) | (SZ[res] & ~YX) | ((a ^ v ^ res) & HF) | (w ? PF : 0) | NF;
        const n = (res - ((f & HF) ? 1 : 0)) & 0xff;
        f |= (((n & 0x02) << 4) | (n & 0x08)) & YX;
        if (op & 0x10 && w && res) {
          pc = (pc - 2) & 0xffff; wz = (pc + 1) & 0xffff; t += 5; f = (f & ~YX) | ((pc >> 8) & YX);
        }
        break;
      }
      case 0xa2: case 0xaa: case 0xb2: case 0xba: {                                               // INI IND INIR INDR
        const step = op & 8 ? -1 : 1;
        v = inp((b << 8) | c); wz = (((b << 8) | c) + step) & 0xffff;
        wr((h << 8) | l, v); b = (b - 1) & 0xff;
        w = (((h << 8) | l) + step) & 0xffff; h = w >> 8; l = w & 0xff;
        const k = v + ((c + step) & 0xff);
        f = SZ[b] | ((v & 0x80) ? NF : 0) | (k > 0xff ? HF | CF : 0) | (SZP[(k & 7) ^ b] & PF);
        if (op & 0x10 && b) { pc = (pc - 2) & 0xffff; t += 5; }
        break;
      }
      case 0xa3: case 0xab: case 0xb3: case 0xbb: {                                               // OUTI OUTD OTIR OTDR
        const step = op & 8 ? -1 : 1;
        v = rd((h << 8) | l); b = (b - 1) & 0xff; wz = (((b << 8) | c) + step) & 0xffff;
        outp((b << 8) | c, v);
        w = (((h << 8) | l) + step) & 0xffff; h = w >> 8; l = w & 0xff;
        const k = v + l;
        f = SZ[b] | ((v & 0x80) ? NF : 0) | (k > 0xff ? HF | CF : 0) | (SZP[(k & 7) ^ b] & PF);
        if (op & 0x10 && b) { pc = (pc - 2) & 0xffff; t += 5; }
        break;
      }
      default: note('ed ' + hex2(op));                                                            // 8 T NOP
    }
  }

  // ---- DD / FD page: IX or IY replaces HL; (HL) becomes (IX+d) (and then H/L stay H/L)
  function execXY(op, isIY) {
    let xy = isIY ? iy : ix, v, w, ad;
    switch (op) {
      case 0x09: t += 15; xy = add16(xy, (b << 8) | c); break;
      case 0x19: t += 15; xy = add16(xy, (d << 8) | e); break;
      case 0x29: t += 15; xy = add16(xy, xy); break;
      case 0x39: t += 15; xy = add16(xy, sp); break;
      case 0x21: t += 14; xy = imm16(); break;
      case 0x22: t += 20; ad = imm16(); wr16(ad, xy); wz = (ad + 1) & 0xffff; break;
      case 0x2a: t += 20; ad = imm16(); xy = rd16(ad); wz = (ad + 1) & 0xffff; break;
      case 0x23: t += 10; xy = (xy + 1) & 0xffff; break;
      case 0x2b: t += 10; xy = (xy - 1) & 0xffff; break;
      case 0x24: t += 8; note('xyh'); xy = (inc8(xy >> 8) << 8) | (xy & 0xff); break;
      case 0x25: t += 8; note('xyh'); xy = (dec8(xy >> 8) << 8) | (xy & 0xff); break;
      case 0x26: t += 11; note('xyh'); xy = (imm() << 8) | (xy & 0xff); break;
      case 0x2c: t += 8; note('xyl'); xy = (xy & 0xff00) | inc8(xy & 0xff); break;
      case 0x2d: t += 8; note('xyl'); xy = (xy & 0xff00) | dec8(xy & 0xff); break;
      case 0x2e: t += 11; note('xyl'); xy = (xy & 0xff00) | imm(); break;
      case 0x34: t += 23; ad = (xy + sb(imm())) & 0xffff; wz = ad; wr(ad, inc8(rd(ad))); break;
      case 0x35: t += 23; ad = (xy + sb(imm())) & 0xffff; wz = ad; wr(ad, dec8(rd(ad))); break;
      case 0x36: t += 19; ad = (xy + sb(imm())) & 0xffff; wz = ad; wr(ad, imm()); break;
      case 0xe1: t += 14; xy = pop(); break;
      case 0xe5: t += 15; push(xy); break;
      case 0xe3: t += 23; v = rd(sp) | (rd((sp + 1) & 0xffff) << 8); wr16(sp, xy); xy = v; wz = v; break;
      case 0xe9: t += 8; pc = xy; break;
      case 0xf9: t += 10; sp = xy; break;
      case 0xcb: {                                       // DD CB d op: d and op are memory reads, not M1 (no R)
        ad = (xy + sb(imm())) & 0xffff; wz = ad;
        const o = imm(); t += XYCBT[o];
        const k = o & 7, n = (o >> 3) & 7;
        v = rd(ad);
        if ((o & 0xc0) === 0x40) { bitf(n, v, ad >> 8); break; }
        // (bug found by the sound comparison, option_a_core.md 9: the RES branch tested `o < 0x80`, so RES ran as SET)
        if (o < 0x40) v = rot(n, v); else if (o < 0xc0) v = v & ~(1 << n); else v = v | (1 << n);
        wr(ad, v);
        if (k !== 6) { note('xycb copy'); setr(k, v); }  // undocumented: result also lands in a register
        break;
      }
      default:
        if ((op & 0xc0) === 0x40 && op !== 0x76) {      // LD r,r' forms
          const dst = (op >> 3) & 7, src = op & 7;
          if (src === 6) { t += 19; ad = (xy + sb(imm())) & 0xffff; wz = ad; setr(dst, rd(ad)); break; }
          if (dst === 6) { t += 19; ad = (xy + sb(imm())) & 0xffff; wz = ad; wr(ad, getr(src)); break; }
          if (dst === 4 || dst === 5 || src === 4 || src === 5) {
            t += 8; note('xyhl');
            v = src === 4 ? xy >> 8 : src === 5 ? xy & 0xff : getr(src);
            if (dst === 4) xy = (v << 8) | (xy & 0xff); else if (dst === 5) xy = (xy & 0xff00) | v; else setr(dst, v);
            break;
          }
        } else if ((op & 0xc0) === 0x80) {              // ALU A,r forms
          const src = op & 7, k = (op >> 3) & 7;
          if (src === 6) { t += 19; ad = (xy + sb(imm())) & 0xffff; wz = ad; alu(k, rd(ad)); break; }
          if (src === 4 || src === 5) { t += 8; note('xyhl'); alu(k, src === 4 ? xy >> 8 : xy & 0xff); break; }
        }
        // the prefix does not apply: it costs 4 T (its M1 was already counted in R) and the opcode runs as usual
        if (op !== 0xdd && op !== 0xfd && op !== 0xed) note('dd/fd ignored');
        if (isIY) iy = xy; else ix = xy;
        t += 4; exec(op);
        return;
    }
    if (isIY) iy = xy; else ix = xy;
  }

  // ---- interrupt acknowledge (INT line, maskable)
  function takeIrq() {
    halted = false;
    iff1 = iff2 = false;
    if (rOnIrq) r++;                                     // the acknowledge cycle is an M1 cycle
    if (ldairQuirk && afterLdair) f &= ~PF;
    const vec = ack() & 0xff;
    if (im === 2) {
      push(pc); const va = (i << 8) | vec; pc = rd(va) | (rd((va + 1) & 0xffff) << 8); t += 19;
    } else if (im === 1) {
      push(pc); pc = 0x38; t += 13;
    } else if ((vec & 0xc7) === 0xc7) {
      push(pc); pc = vec & 0x38; t += 13;
    } else { note('im0 non-rst'); t += 6; }
    wz = pc;
  }

  function step() {
    if (irqLine && iff1 && !afterEi) { takeIrq(); afterLdair = false; return; }
    afterEi = false; afterLdair = false;
    if (halted) { r++; t += 4; return; }
    ic++; exec(m1());
  }
  function run(tEnd) {
    while (t < tEnd) {
      if (irqLine && iff1 && !afterEi) { takeIrq(); afterLdair = false; continue; }
      afterEi = false; afterLdair = false;
      if (halted) {                                      // HALT cycles, 4 T and 1 R each, up to tEnd
        const n = Math.max(1, Math.ceil((tEnd - t) / 4)); r += n; t += 4 * n; continue;
      }
      ic++; exec(m1());
    }
  }
  function runBp(tEnd, bp) {                             // run(), but also return when PC == bp at a boundary
    while (t < tEnd) {
      if (irqLine && iff1 && !afterEi) { takeIrq(); afterLdair = false; continue; }
      if (pc === bp && !halted) return true;
      afterEi = false; afterLdair = false;
      if (halted) { const n = Math.max(1, Math.ceil((tEnd - t) / 4)); r += n; t += 4 * n; continue; }
      ic++; exec(m1());
    }
    return false;
  }
  function runUntil(tEnd, pcs) {
    while (t < tEnd) {
      if (pcs.has(pc)) return pc;
      step();
    }
    return -1;
  }

  const cpu = {
    step, run, runBp, runUntil, exec,
    irq(level) { irqLine = !!level; },
    get irqLine() { return irqLine; },
    undoc,
    state() {
      return {
        a, f, b, c, d, e, h, l, a_, f_, b_, c_, d_, e_, h_, l_, ix, iy, sp, pc, wz, i, r, r7,
        iff1, iff2, im, halted, afterEi, afterLdair, irqLine, t,
      };
    },
    load(s) {
      ({
        a, f, b, c, d, e, h, l, a_, f_, b_, c_, d_, e_, h_, l_, ix, iy, sp, pc, wz, i, r, r7,
        iff1, iff2, im, halted, afterEi, irqLine, t,
      } = s);
      afterLdair = !!s.afterLdair;   // absent from older saved games, which load as false
    },
    get R() { return (r & 0x7f) | r7; },
  };
  // plain property accessors for the board and for debugging (not on the hot path)
  const props = {
    a: [() => a, (x) => { a = x; }], f: [() => f, (x) => { f = x; }], b: [() => b, (x) => { b = x; }],
    c: [() => c, (x) => { c = x; }], d: [() => d, (x) => { d = x; }], e: [() => e, (x) => { e = x; }],
    h: [() => h, (x) => { h = x; }], l: [() => l, (x) => { l = x; }], sp: [() => sp, (x) => { sp = x; }],
    pc: [() => pc, (x) => { pc = x; }], ix: [() => ix, (x) => { ix = x; }], iy: [() => iy, (x) => { iy = x; }],
    i: [() => i, (x) => { i = x; }], r: [() => r, (x) => { r = x; }], t: [() => t, (x) => { t = x; }],
    ic: [() => ic, (x) => { ic = x; }], iff1: [() => iff1, (x) => { iff1 = x; }],
    iff2: [() => iff2, (x) => { iff2 = x; }], im: [() => im, (x) => { im = x; }],
    halted: [() => halted, (x) => { halted = x; }], afterEi: [() => afterEi, (x) => { afterEi = x; }],
  };
  for (const [k, [g, s]] of Object.entries(props)) Object.defineProperty(cpu, k, { get: g, set: s, enumerable: true });
  return cpu;
}

export const hex2 = (v) => v.toString(16).padStart(2, '0');
export const hex4 = (v) => v.toString(16).padStart(4, '0');
