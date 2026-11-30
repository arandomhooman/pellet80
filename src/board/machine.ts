// The emulated arcade cabinet: the board plus the switches the app drives (joystick, coin, start, TEST, rack
// test, DIPs, cabinet) and the status the shell reads from RAM. DOM-free.
import { createBoard, type Board, type BoardSnapshot } from './board.ts';
import type { GameKind, RomViews } from './romset.ts';
import { speedupKeyOf, type Settings } from '../settings.ts';
import type { WsgRegs } from '../stream-audio.ts';
import { scoreTiles } from '../score.ts';

/** DSW1 as the board's switches would be set. */
export function dswOf(s: Settings): number {
  return ({ free: 0, '1c1c': 1, '1c2c': 2, '2c1c': 3 } as const)[s.coinage] |
    ({ 1: 0, 2: 1, 3: 2, 5: 3 } as const)[s.lives] << 2 |
    ({ 10000: 0, 15000: 1, 20000: 2, 0: 3 } as const)[s.bonus] << 4 |
    (s.hard ? 0 : 0x40) |
    (s.altNames ? 0 : 0x80);
}

/** BCD, low byte first (0x4E80 / 0x4E84 / 0x4E88). */
export const bcd3 = (m: Uint8Array, a: number): number => {
  let n = 0;
  for (let k = 2; k >= 0; k--) {
    const b = m[a + k];
    n = n * 100 + (b >> 4) * 10 + (b & 15);
  }
  return n;
};
const toBcd = (n: number): number[] => {
  const s = String(Math.min(999999, Math.max(0, Math.floor(n)))).padStart(6, '0');
  return [4, 2, 0].map((i) => (+s[i] << 4) | +s[i + 1]);     // low byte first
};

/** Input directions (up 0, left 1, down 2, right 3, as the screen shows them) to joystick bits
 *  (IN0 / IN1: 0 up, 1 left, 2 right, 3 down). */
const DIR_BIT = [1, 2, 8, 4];
const COIN_FRAMES = 3, COIN_GAP = 3, START_FRAMES = 3;
export const MODE_ATTRACT = 1, MODE_COIN = 2, MODE_PLAY = 3;   // 0x4E00

export class Machine {
  readonly board: Board;
  /** The joystick direction held (0 up, 1 left, 2 down, 3 right, as shown on screen; mirrored while flipped), or -1. */
  dir = -1;
  /** The TEST (service) switch, IN1 bit 4. */
  service = false;
  /** The rack-test switch held (IN0 bit 4); only honoured when settings.rackTest. */
  rack = false;
  settings: Settings;
  /** True from the first frame of attract mode after a reset until the next reset: RAM-derived status is valid. */
  booted = false;
  /** Set on the frame `booted` turns true (the shell injects the high score then). */
  justBooted = false;
  frames = 0;
  /** Frames since `booted` turned true. */
  private sinceBoot = 0;
  private coins = 0;          // coins queued
  private coinT = 0;          // frames into the current coin pulse (closed, then open)
  private start = 0;          // frames left of a start press
  private startBit = 0x20;
  private held = 0;           // start switches held (IN1 0x20 / 0x40), test mode
  private heldMin = [0, 0];   // frames each held start lasts at least

  constructor(settings: Settings, kind: GameKind, views: RomViews) {
    this.settings = settings;
    this.board = createBoard(kind, views);
    this.board.setSpeedup(!!settings[speedupKeyOf(kind)]);
    this.board.powerOn();
  }

  /** Apply the live per-game SPEEDUP MOD setting to the board's ROM views. */
  syncSpeedup() { this.board.setSpeedup(!!this.settings[speedupKeyOf(this.board.kind)]); }

  /** Power on. `hidden` runs the ROM's own self-test at full speed with nothing shown (QUIT uses it to go straight
   *  back to the title screen). */
  powerOn(hidden: boolean) {
    this.board.powerOn();
    this.booted = false;
    this.justBooted = false;
    this.coins = 0;
    this.coinT = 0;
    this.start = 0;
    this.frames = 0;
    this.dir = -1;
    this.held = 0;
    this.heldMin = [0, 0];
    if (hidden) {
      const svc = this.service;
      this.service = false;
      for (let k = 0; k < 1200 && !this.booted; k++) this.frame();
      this.service = svc;
    }
  }

  coin() { if (this.coins < 9) this.coins++; }
  /** Press 1P / 2P for a few frames; the stick is centred (the last game's direction is not carried in). */
  pressStart(players: 1 | 2) {
    this.start = START_FRAMES;
    this.startBit = players === 2 ? 0x40 : 0x20;
    this.dir = -1;
  }
  /** Hold or release a start switch as the raw switch (test mode reads it directly: the hidden picture needs both held
   *  while TEST is flipped). A press lasts at least 8 frames, since the test program polls only every 5.25 frames. */
  holdStart(players: 1 | 2, on: boolean) {
    const bit = players === 2 ? 0x40 : 0x20;
    if (on) {
      this.held |= bit;
      this.heldMin[players - 1] = 8;
    } else {
      this.held &= ~bit;
    }
  }

  /** Run one video frame: set the switches, run to the VBLANK edge, update the status. */
  frame() {
    const b = this.board, io = b.io, s = this.settings;
    let in0 = 0xff, in1 = s.cocktail ? 0x7f : 0xff;
    if (this.dir >= 0) {
      // Screen-relative input: while the flip latch is set (cocktail, player 2) the app shows the picture rotated 180
      // degrees, so up/down and left/right swap. P2 reads IN1 in cocktail mode.
      const bit = DIR_BIT[b.latch[3] ? this.dir ^ 2 : this.dir];
      in0 &= ~bit;
      in1 &= ~bit;
    }
    // A coin in the first two frames of attract is lost by the ROM, so queued coins wait a few frames after a reset
    // (and through the self-test); in test mode the switch goes straight through.
    if (this.coins > 0 && (this.service || this.coinT > 0 || (this.booted && this.sinceBoot >= 4))) {
      if (this.coinT < COIN_FRAMES) in0 &= ~0x20;
      if (++this.coinT >= COIN_FRAMES + COIN_GAP) {
        this.coinT = 0;
        this.coins--;
      }
    }
    if (this.start > 0) {
      in1 &= ~this.startBit;
      this.start--;
    }
    for (let k = 0; k < 2; k++) {
      const bit = k ? 0x40 : 0x20;
      if ((this.held & bit) || this.heldMin[k] > 0) in1 &= ~bit;
      if (this.heldMin[k] > 0) this.heldMin[k]--;
    }
    if (this.rack && s.rackTest) in0 &= ~0x10;
    if (this.service) in1 &= ~0x10;
    io.in0 = in0;
    io.in1 = in1;
    io.dsw1 = dswOf(s);
    const resets = b.resets;
    b.runFrame();
    this.frames++;
    this.justBooted = false;
    const m = b.mem;
    if (b.resets !== resets || b.vector !== 0xfc || (this.booted && m[0x4e00] === 0)) {
      this.booted = false;
    } else if (!this.booted && m[0x4e00] === MODE_ATTRACT) {
      this.booted = true;
      this.justBooted = true;
      this.sinceBoot = 0;
    } else if (this.booted) {
      this.sinceBoot++;
    }
  }

  // ---- status from RAM (valid while booted)
  get mode(): number { return this.booted ? this.board.mem[0x4e00] : 0; }
  get playing(): boolean { return this.mode === MODE_PLAY; }
  /** A game is under way: play, or the start already accepted (mode 2 sub-state 0x4E03 >= 2: the start tune, about
   *  140 frames before mode 3). False on the attract and PUSH START screens. */
  get inGame(): boolean {
    const m = this.mode;
    return m === MODE_PLAY || (m === MODE_COIN && this.board.mem[0x4e03] >= 2) || (this.booted && this.start > 0);
  }
  /** Credits (BCD at 0x4E6E; 0xFF = free play, reported as -1). */
  get credits(): number {
    const c = this.board.mem[0x4e6e];
    return c === 0xff ? -1 : (c >> 4) * 10 + (c & 15);
  }
  get players(): number { return this.board.mem[0x4e70] + 1; }
  get player(): number { return this.board.mem[0x4e09]; }
  get level(): number { return this.board.mem[0x4e13] + 1; }
  get lives(): number { return this.board.mem[0x4e14]; }
  get scores(): [number, number] {
    const m = this.board.mem;
    return [bcd3(m, 0x4e80), bcd3(m, 0x4e84)];
  }
  get high(): number { return this.booted ? bcd3(this.board.mem, 0x4e88) : 0; }
  get flip(): boolean { return this.board.latch[3] === 1; }
  /** Level state 0x4E04 in play: 3 = the maze is being played; 0x20-0x22 = an intermission. */
  get levelState(): number { return this.board.mem[0x4e04]; }
  /** Play proper: mode 3 with the maze running, not an intermission or the level-end and READY! steps. The death and
   *  ghost buzz follow this, since Ms. Pac-Man's act 1 writes the death request for one frame. */
  get inMaze(): boolean { return this.playing && this.levelState < 0x20; }

  /** Put a remembered high score on the board (0x4E88-0x4E8A and the six HUD tiles 0x43F2-0x43ED), as the ROM's
   *  0x2A9B would after a score beat it. Only on an attract screen right after a reset. */
  injectHigh(n: number) {
    if (n <= 0 || n <= this.high) return;
    const m = this.board.mem;
    toBcd(n).forEach((v, k) => { m[0x4e88 + k] = v; });
    scoreTiles(n, 4).forEach((t, k) => { m[0x43f2 - k] = t; });
  }

  /** Set the high score to `n`, also lower (CONT with SAVE HIGH SCORE off: the restored RAM may hold a high score the
   *  board would have forgotten at power-off). 0 blanks the six HUD tiles, as a fresh boot shows them. */
  setHigh(n: number) {
    const m = this.board.mem;
    toBcd(n).forEach((v, k) => { m[0x4e88 + k] = v; });
    const tiles = n > 0 ? scoreTiles(n, 4) : [0x40, 0x40, 0x40, 0x40, 0x40, 0x40];
    tiles.forEach((t, k) => { m[0x43f2 - k] = t; });
  }

  /** This frame's WSG registers (all 19 writes land at lines 224-227, so the value at the edge is the frame's). */
  wsg(): WsgRegs & { freq: number[]; vol: number[]; wave: number[] } {
    const R = this.board.sound, on = this.board.latch[1];
    return {
      freq: [
        R[0x10] | (R[0x11] << 4) | (R[0x12] << 8) | (R[0x13] << 12) | (R[0x14] << 16),
        (R[0x16] << 4) | (R[0x17] << 8) | (R[0x18] << 12) | (R[0x19] << 16),
        (R[0x1b] << 4) | (R[0x1c] << 8) | (R[0x1d] << 12) | (R[0x1e] << 16),
      ],
      vol: on ? [R[0x15], R[0x1a], R[0x1f]] : [0, 0, 0],
      wave: [R[0x05] & 7, R[0x0a] & 7, R[0x0f] & 7],
    };
  }

  snapshot(): MachineSnapshot {
    return { board: this.board.snapshot(), booted: this.booted, frames: this.frames };
  }
  restore(s: MachineSnapshot) {
    if (!s || typeof s !== 'object' || typeof s.booted !== 'boolean' ||
        !Number.isSafeInteger(s.frames) || s.frames < 0) {
      throw new Error('damaged snapshot');
    }
    this.board.restore(s.board);
    this.booted = s.booted;
    this.frames = s.frames;
    this.sinceBoot = 100;
    this.coins = 0;
    this.coinT = 0;
    this.start = 0;
    this.justBooted = false;
    this.dir = -1;
    this.held = 0;
    this.heldMin = [0, 0];
  }
}

export interface MachineSnapshot {
  board: BoardSnapshot;
  booted: boolean;
  frames: number;
}
