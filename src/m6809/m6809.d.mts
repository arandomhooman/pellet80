// TypeScript declarations for m6809.mjs.

export interface M6809Bus {
  read(addr: number): number;
  write(addr: number, value: number): void;
}
export interface M6809Opts {
  /** Throw on the first undocumented opcode or indexed postbyte (for debugging). */
  strict?: boolean;
  /** Called with PC before each instruction's opcode fetch. */
  trace?: ((pc: number) => void) | null;
  /** Memory from `base` (ROM) that reads exactly as bus.read would, without side effects. runFit() takes each step's
   *  cycle bound from the opcode there, and its code fetches there read it directly. */
  code?: { mem: Uint8Array; base: number } | null;
  /** Memory from `base` (RAM) that reads exactly as bus.read would, without side effects, and that nothing but this
   *  CPU's own writes changes while runFit() runs. A spin loop in runFit may read it (and opts.code). */
  ram?: { mem: Uint8Array; base: number } | null;
}
export interface M6809State {
  a: number; b: number; dp: number; cc: number;
  x: number; y: number; u: number; s: number; pc: number;
  irqLine: boolean; firqLine: boolean; nmiLine: boolean;
  /** An NMI edge was latched and waits to be taken. */
  nmiPending: boolean;
  /** S has been loaded since reset; NMI edges before that are ignored. */
  nmiArmed: boolean;
  /** 0 running, 1 waiting in SYNC, 2 waiting in CWAI (entire state already stacked). */
  wait: number;
  /** A prefixed opcode continues at the next step: 0 none, 1 page 1, 2 page 2, 3 page 3. */
  chain: number;
  /** HCF test mode (one address per cycle until reset). */
  freeRun: boolean;
  /** The reset vector fetch comes at the next step. */
  resetPending: boolean;
  /** Cycles since power-on. */
  t: number;
}
export interface M6809 {
  /** One instruction, interrupt entry, reset vector fetch or wait cycle; returns its cycles (at least 1). */
  step(): number;
  /** Step while t < tEnd; a SYNC/CWAI wait that no input can end jumps to tEnd. */
  run(tEnd: number): void;
  /** run(), but only steps that surely end by tEnd: it returns before a step that might end later. An instruction
   *  whose opcode lies outside opts.code counts as the longest step, 20 cycles. The inputs (irq, firq, nmi) must not
   *  change while it runs. A spin loop (one or two instructions that change only registers and read only opts.code
   *  and opts.ram) whose turn left every register as it was is not run turn by turn: its turns up to near tEnd are
   *  added to t and ic at once, with the same result. */
  runFit(tEnd: number): void;
  /** run(), but return true as soon as the instruction at bp is about to start; false when tEnd is reached. */
  runBp(tEnd: number, bp: number): boolean;
  /** run(), but return pc as soon as an instruction at an address in pcs is about to start; -1 at tEnd. */
  runUntil(tEnd: number, pcs: Set<number>): number;
  /** The /RESET input: DP = 0, I and F set, NMI disarmed; the next step() fetches the reset vector. */
  reset(): void;
  irq(level: boolean | number): void;
  firq(level: boolean | number): void;
  /** NMI input; a rising edge (once S has been loaded) latches an NMI. */
  nmi(level: boolean | number): void;
  readonly irqLine: boolean;
  readonly firqLine: boolean;
  readonly nmiLine: boolean;
  /** 0 running, 1 in SYNC, 2 in CWAI. */
  readonly wait: number;
  /** True while a SYNC/CWAI wait cannot end until an input changes (every step() is then one idle cycle). */
  readonly idle: boolean;
  setTrace(fn: ((pc: number) => void) | null): void;
  /** Counts of undocumented opcode / postbyte uses by kind. */
  readonly undoc: Record<string, number>;
  state(): M6809State;
  /** Put a state back; throws (changing nothing) when isM6809State(s) is false. */
  load(s: M6809State): void;
  a: number; b: number; d: number; dp: number; cc: number;
  x: number; y: number; u: number; s: number; pc: number; t: number;
  /** Instructions started (statistics only; a prefixed opcode counts once). */
  ic: number;
}
export function createM6809(bus: M6809Bus, opts?: M6809Opts): M6809;
export function isM6809State(s: unknown): s is M6809State;
export const CC_C: number, CC_V: number, CC_Z: number, CC_N: number, CC_I: number, CC_H: number, CC_F: number,
  CC_E: number;
export const VEC_SWI3: number, VEC_SWI2: number, VEC_FIRQ: number, VEC_IRQ: number, VEC_SWI: number,
  VEC_NMI: number, VEC_RESET: number;
export const CYC_NMI: number, CYC_IRQ: number, CYC_FIRQ: number, CYC_RESET: number;
export const TABLES: { CYC1: Uint8Array; CYC2: Uint8Array; CYC3: Uint8Array; STACK_BYTES: Uint8Array };
export function hex2(v: number): string;
export function hex4(v: number): string;
