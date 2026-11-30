// TypeScript declarations for z80.mjs.

export interface Z80Bus {
  read(a: number): number;
  write(a: number, v: number): void;
  fetch?(a: number): number;
  input(port: number): number;
  output(port: number, v: number): void;
  ack(): number;
}
export interface Z80Opts { undocFlags?: boolean; rOnIrq?: boolean; strict?: boolean }
export interface Z80State {
  a: number; f: number; b: number; c: number; d: number; e: number; h: number; l: number;
  a_: number; f_: number; b_: number; c_: number; d_: number; e_: number; h_: number; l_: number;
  ix: number; iy: number; sp: number; pc: number; wz: number; i: number; r: number; r7: number;
  iff1: boolean; iff2: boolean; im: number; halted: boolean; afterEi: boolean; irqLine: boolean; t: number;
  /** Set right after LD A,I / LD A,R, so an interrupt taken next can clear P/V (the NMOS quirk). Absent in saves
   *  written before the core tracked it, which load as false. */
  afterLdair?: boolean;
}
export interface Z80 {
  step(): void;
  run(tEnd: number): void;
  /** run() that also returns true when PC == bp at an instruction boundary; false when tEnd was reached. */
  runBp(tEnd: number, bp: number): boolean;
  runUntil(tEnd: number, pcs: Set<number>): number;
  irq(level: boolean | number): void;
  readonly irqLine: boolean;
  readonly undoc: Record<string, number>;
  state(): Z80State;
  load(s: Z80State): void;
  readonly R: number;
  a: number; f: number; b: number; c: number; d: number; e: number; h: number; l: number;
  sp: number; pc: number; ix: number; iy: number; i: number; r: number; t: number; ic: number;
  iff1: boolean; iff2: boolean; im: number; halted: boolean; afterEi: boolean;
}
export function createZ80(bus: Z80Bus, opts?: Z80Opts): Z80;
export const CF: number, NF: number, PF: number, XF: number, HF: number, YF: number, ZF: number, SF: number;
export const TABLES: Record<string, Uint8Array>;
export function hex2(v: number): string;
export function hex4(v: number): string;
