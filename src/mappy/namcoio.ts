// The Namco custom I/O chips of the Super Pac-Man board: the 56XX and the 59XX, both a Fujitsu MB884x 4-bit MCU with
// a Namco program, modelled at the level MAME models them (no dump of their programs exists).
//
// Provenance: the behaviour below (the commands, the coin and credit counting, the reset) follows MAME 0.289's
// src/mame/namco/namcoio.cpp and namcoio.h (license BSD-3-Clause, copyright-holders Nicola Salmoria). The code is
// written for this project; no MAME code is copied.
//
// Each chip has 16 four-bit RAM cells that the main CPU reads (0xF0 | cell) and writes (low 4 bits) at any time.
// By convention the CPU puts a command in cell 8 and its parameters in cells 9-15, and the chip answers in cells 0-7.
// The chip acts only when the board runs it, once per frame 50 microseconds after the start of vblank, unless its
// reset line is held: it then executes the command in cell 8 once. Inputs are four 4-bit ports given as the board
// presents them (active low: a 0 bit is a pressed button or an "on" switch); the chip stores them inverted (1 = on).
// Two 4-bit outputs (out0, out1) go wherever the board wires them.

export type NamcoIoKind = '56xx' | '59xx';

/** Reads input port 0-3 (pins 38-41, 22-25, 26-29, 30-33), active low. Upper bits are ignored except where noted. */
export type NamcoIoIn = (port: number) => number;
/** Drives output 0 (pins 13-16) or 1 (pins 17-20) with a 4-bit value. */
export type NamcoIoOut = (port: number, value: number) => void;

/** A chip's whole state as plain data. */
export interface NamcoIoState {
  kind: NamcoIoKind;
  /** The 16 RAM cells, 0-15 each. */
  ram: number[];
  /** 1 while the reset line is held: the chip does not run and its coin counters stay cleared. */
  reset: number;
  credits: number;
  coins: number[];
  coinsPerCred: number[];
  credsPerCoin: number[];
  /** The coin and button inputs as last seen, inverted, low 8 bits (edge detection). */
  lastCoins: number;
  lastButtons: number;
  /** MAME keeps this counter but no command of these chips uses it. */
  inCount: number;
}

export interface NamcoIo {
  readonly kind: NamcoIoKind;
  /** The 16 RAM cells (low 4 bits each). */
  readonly ram: Uint8Array;
  /** The reset line is held. */
  readonly reset: boolean;
  /** Credits counted by the 56XX's coin command (command 4); it has no upper limit. */
  readonly credits: number;
  /** Coins inserted toward the next credit, per coin slot. */
  readonly coins: Int32Array;
  readonly coinsPerCred: Int32Array;
  readonly credsPerCoin: Int32Array;
  readonly lastCoins: number;
  readonly lastButtons: number;
  /** CPU read of cell `offset` (0-15). */
  read(offset: number): number;
  /** CPU write of cell `offset` (0-15). */
  write(offset: number, data: number): void;
  /** The reset line: holding it clears the coin counters and coinage (RAM is kept). */
  setReset(held: boolean): void;
  /** Power-on (a power cycle): the chip as made, every counter, the edge memory and the RAM at 0 and the reset line
   *  released, then its device reset. A reused chip then equals a new one. */
  powerOn(): void;
  /** MAME's device reset (a machine reset, as when the watchdog fires): RAM cleared; when the reset line is not held,
   *  the coin state is cleared. The coin and button edge memory (lastCoins, lastButtons) is kept. */
  deviceReset(): void;
  /** Execute the command in cell 8 once, reading the inputs now. */
  run(input: NamcoIoIn, output: NamcoIoOut): void;
  state(): NamcoIoState;
  /** Put a state back; throws, changing nothing, when it is not a valid state of this kind of chip. */
  load(s: NamcoIoState): void;
}

const isInt = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
/** An array of n integers in [lo, hi], every index present (a sparse array fails). */
function isIntArray(a: unknown, n: number, lo: number, hi: number): a is number[] {
  if (!Array.isArray(a) || a.length !== n) return false;
  for (let i = 0; i < n; i++) if (!isInt(a[i], lo, hi)) return false;
  return true;
}
/** Limits for the counters in a saved state: far beyond anything a game reaches, but finite. */
const COUNT_LIMIT = 1 << 24;

/** True when `s` is a well-formed state of a chip of `kind`. */
export function isNamcoIoState(s: unknown, kind: NamcoIoKind): s is NamcoIoState {
  if (!s || typeof s !== 'object') return false;
  const o = s as Record<string, unknown>;
  return o.kind === kind && isIntArray(o.ram, 16, 0, 15) && isInt(o.reset, 0, 1) &&
    isInt(o.credits, -COUNT_LIMIT, COUNT_LIMIT) && isIntArray(o.coins, 2, -COUNT_LIMIT, COUNT_LIMIT) &&
    isIntArray(o.coinsPerCred, 2, 0, 15) && isIntArray(o.credsPerCoin, 2, 0, 15) &&
    isInt(o.lastCoins, 0, 255) && isInt(o.lastButtons, 0, 255) && isInt(o.inCount, 0, COUNT_LIMIT);
}

export function createNamcoIo(kind: NamcoIoKind): NamcoIo {
  const ram = new Uint8Array(16);
  const coins = new Int32Array(2), coinsPerCred = new Int32Array(2), credsPerCoin = new Int32Array(2);
  let reset = 0, credits = 0, lastCoins = 0, lastButtons = 0, inCount = 0;

  function clearCoinState() {
    credits = 0;
    coins[0] = 0; coinsPerCred[0] = 1; credsPerCoin[0] = 1;
    coins[1] = 0; coinsPerCred[1] = 1; credsPerCoin[1] = 1;
    inCount = 0;
  }
  function setReset(held: boolean) {
    reset = held ? 1 : 0;
    if (held) clearCoinState();
  }
  function deviceReset() {
    ram.fill(0);
    if (!reset) {
      setReset(true);
      setReset(false);
    }
  }
  /** One coin slot's edge: count the coin and return the credits it adds (MAME's credit_add), or `prev`. */
  function coinEdge(slot: number, prev: number): number {
    coins[slot]++;
    const need = coinsPerCred[slot] & 7;
    if (coins[slot] >= need) {
      coins[slot] -= need;
      return credsPerCoin[slot] - (coinsPerCred[slot] >> 3);
    }
    return (coinsPerCred[slot] & 8) ? 1 : prev;
  }
  /** Command 4 of the 56XX: count coins and credits, take starts, read both sticks and the buttons. */
  function handleCoins(input: NamcoIoIn) {
    let val = ~input(0) & 0xff;                                   // coins, 1 = pressed
    let toggled = val ^ lastCoins;
    lastCoins = val;
    let add = 0, sub = 0;
    if (val & toggled & 0x01) add = coinEdge(0, add);
    if (val & toggled & 0x02) add = coinEdge(1, add);
    if (val & toggled & 0x08) add = 1;                            // service coin
    val = ~input(3) & 0xff;                                       // buttons
    toggled = val ^ lastButtons;
    lastButtons = val;
    if (ram[9] === 0) {                                           // the game accepts a start
      if (val & toggled & 0x04) {
        if (credits >= 1) sub = 1;
      } else if (val & toggled & 0x08) {
        if (credits >= 2) sub = 2;
      }
    }
    credits += add - sub;
    ram[0] = Math.trunc(credits / 10) & 0x0f;                     // BCD credits (C division)
    ram[1] = (credits % 10) & 0x0f;
    if (add) ram[2] = add & 0x0f;                                 // the game clears cells 2 and 3 itself
    if (sub) ram[3] = sub & 0x0f;
    ram[4] = ~input(1) & 0x0f;                                    // player 1 stick
    ram[5] = (((val & 0x05) << 1) | (val & toggled & 0x05)) & 0x0f;   // start 1 / button 1: held, new
    ram[6] = ~input(2) & 0x0f;                                    // player 2 stick
    ram[7] = ((val & 0x0a) | ((val & toggled & 0x0a) >> 1)) & 0x0f;   // start 2 / button 2: held, new
  }

  function run56(input: NamcoIoIn, output: NamcoIoOut) {
    switch (ram[8]) {
      case 1:                                                     // read the switches
        ram[0] = ~input(0) & 0x0f;
        ram[1] = ~input(1) & 0x0f;
        ram[2] = ~input(2) & 0x0f;
        ram[3] = ~input(3) & 0x0f;
        output(0, ram[9]);
        output(1, ram[10]);
        break;
      case 2:                                                     // coinage for both slots
        coinsPerCred[0] = ram[9];
        credsPerCoin[0] = ram[10];
        coinsPerCred[1] = ram[11];
        credsPerCoin[1] = ram[12];
        break;
      case 4:                                                     // coins, credits, starts and sticks
        handleCoins(input);
        break;
      case 7:                                                     // boot check (Libble Rabble)
        ram[2] = 0x0e;
        ram[7] = 0x06;
        break;
      case 8: {                                                   // boot check: sum of cells 9-15
        let sum = 0;
        for (let i = 9; i < 16; i++) sum += ram[i];
        ram[0] = (sum >> 4) & 0x0f;
        ram[1] = sum & 0x0f;
        break;
      }
      case 9:                                                     // read through a 2-way multiplexer on out0
        output(0, 0);
        ram[0] = ~input(0) & 0x0f;
        ram[2] = ~input(1) & 0x0f;
        ram[4] = ~input(2) & 0x0f;
        ram[6] = ~input(3) & 0x0f;
        output(0, 1);
        ram[1] = ~input(0) & 0x0f;
        ram[3] = ~input(1) & 0x0f;
        ram[5] = ~input(2) & 0x0f;
        ram[7] = ~input(3) & 0x0f;
        break;
      default:                                                    // 0 and unknown commands: nothing
        break;
    }
  }
  function run59(input: NamcoIoIn) {
    if (ram[8] === 3) {                                           // read the switches (ports 1 and 2 swapped)
      ram[4] = ~input(0) & 0x0f;
      ram[5] = ~input(2) & 0x0f;
      ram[6] = ~input(1) & 0x0f;
      ram[7] = ~input(3) & 0x0f;
    }
  }

  return {
    kind, ram, coins, coinsPerCred, credsPerCoin,
    get reset() { return reset === 1; },
    get credits() { return credits; },
    get lastCoins() { return lastCoins; },
    get lastButtons() { return lastButtons; },
    read: (offset) => 0xf0 | ram[offset & 0x0f],
    write: (offset, data) => { ram[offset & 0x0f] = data & 0x0f; },
    setReset,
    powerOn() {
      reset = 0; credits = 0; lastCoins = 0; lastButtons = 0; inCount = 0;
      coins.fill(0);
      coinsPerCred.fill(0);
      credsPerCoin.fill(0);
      deviceReset();
    },
    deviceReset,
    run(input, output) {
      if (kind === '56xx') run56(input, output);
      else run59(input);
    },
    state(): NamcoIoState {
      return {
        kind, ram: Array.from(ram), reset, credits,
        coins: Array.from(coins), coinsPerCred: Array.from(coinsPerCred), credsPerCoin: Array.from(credsPerCoin),
        lastCoins, lastButtons, inCount,
      };
    },
    load(s: NamcoIoState) {
      if (!isNamcoIoState(s, kind)) throw new Error('damaged I/O chip state');
      ram.set(s.ram);
      reset = s.reset;
      credits = s.credits;
      coins.set(s.coins);
      coinsPerCred.set(s.coinsPerCred);
      credsPerCoin.set(s.credsPerCoin);
      lastCoins = s.lastCoins;
      lastButtons = s.lastButtons;
      inCount = s.inCount;
    },
  };
}
