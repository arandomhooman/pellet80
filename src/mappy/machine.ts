// The Super Pac-Man board as the app's Machine (src/machine.ts): Super Pac-Man (its Namco or its Midway program) and
// Pac & Pal. The board (board.ts) plus the switches the app drives (joystick, button, coin, start, TEST, cabinet and
// the DIP switches of the SETTINGS screen), the status read from RAM, the picture (video.ts), the 15XX's frames
// (sound.ts), the game events and saved states. DOM-free apart from render().
//
// Where each game keeps its state was found under MAME with the programs' code (the addresses below are the main
// CPU's). Both games run a full RAM test at power-on, at a watchdog reset and when the service switch is turned on,
// so RAM-derived status means something only while `booted`. The DIP switches (lives, coinage, bonus, rank, demo
// sounds) are read once, at the program's start-up after each reset; the cabinet switch at reset by Super Pac-Man
// and every frame by Pac & Pal; the service switch every frame by both, and Super Pac-Man's freeze switch every frame
// (SKIP works it, see GameMap.skipDone).
import type {
  GameEvent, GameKind, Machine, MachineFeatures, MachineMaker, SoundFrame, SoundSetup,
} from '../machine.ts';
import type { MappyCoinage, Settings } from '../settings.ts';
import {
  HIGH_TABLE_ENTRIES, SCORE_MAX, validateHighTable, type HighEntry, type HighTable,
} from '../highscore.ts';
import { createMappyBoard, type MappyBoard, type MappySnapshot } from './board.ts';
import { buildMappyPack, mappyRomCrc, type MappyKind, type MappyPack, type MappyVersion } from './romset.ts';
import { N15XX_MAX_WRITES, n15xxFrame, n15xxSetup, n15xxWrite } from './sound.ts';
import { decodeMappyGfx, MappyVideo, type MappyFont } from './video.ts';
import { MappyScreen } from './video-canvas.ts';

// ---- the DIP switches, as MAME's port bytes (a 0 bit is a switch on)
/** Coin A's switch values (both games): all eight, 3 coins 1 credit ... 1 coin 1 credit. */
const COIN_A: Record<MappyCoinage, number> = {
  '3c1c': 0, '2c3c': 1, '2c1c': 2, '1c7c': 3, '1c6c': 4, '1c3c': 5, '1c2c': 6, '1c1c': 7,
};
/** The lives switches, by LIVES: Super Pac-Man's DSW2 bits 6-7, Pac & Pal's DSW1 bits 6-7. */
const SP_LIVES = { 5: 0x00, 2: 0x40, 1: 0x80, 3: 0xc0 } as const;
const PP_LIVES = { 5: 0x00, 3: 0x40, 2: 0x80, 1: 0xc0 } as const;
/** Pac & Pal's rank switches (DSW2 bits 2-3), by DIFFICULTY. */
const PP_RANK = { a: 0x0c, b: 0x08, c: 0x04, d: 0x00 } as const;

/** Super Pac-Man's DSW1 and DSW2. DSW1: bits 0-3 the rank (RANK n is 15 - n), bits 4-5 coin B (1 coin 1 credit: the
 *  app has one coin slot), bit 6 demo sounds (1 on), bit 7 freeze (1 off; `freeze` closes it). DSW2: bits 0-2 coin
 *  A, bits 3-5 bonus life, bits 6-7 lives. */
export function superpacDips(s: Settings, freeze = false): { dsw1: number; dsw2: number } {
  return {
    dsw1: (15 - s.spRank) | 0x30 | (s.spDemo ? 0x40 : 0) | (freeze ? 0 : 0x80),
    dsw2: COIN_A[s.spCoinage] | (s.spBonus << 3) | SP_LIVES[s.spLives],
  };
}

/** Pac & Pal's DSW1 and DSW2. DSW1: bits 0-2 coin A, bits 3-5 bonus life, bits 6-7 lives. DSW2: bits 0-1 coin B
 *  (1 coin 1 credit), bits 2-3 the rank (A 0x0C ... D 0x00), bits 4-7 unread (off). */
export function pacnpalDips(s: Settings): { dsw1: number; dsw2: number } {
  return {
    dsw1: COIN_A[s.ppCoinage] | (s.ppBonus << 3) | PP_LIVES[s.ppLives],
    dsw2: 0xf0 | PP_RANK[s.ppRank] | 0x03,
  };
}

// ---- scores: BCD of the score / 10, three bytes
const bcd = (b: number): number => (b >> 4) * 10 + (b & 15);
const isBcd = (b: number): boolean => (b >> 4) <= 9 && (b & 15) <= 9;
const bcdByte = (n: number): number => ((Math.floor(n / 10) % 10) << 4) | (n % 10);
/** Three BCD bytes, the high one first (Super Pac-Man), as a score. */
export const scoreBE = (r: Uint8Array, a: number): number => (bcd(r[a]) * 10000 + bcd(r[a + 1]) * 100 + bcd(r[a + 2])) * 10;
/** Three BCD bytes, the low one first (Pac & Pal), as a score. */
export const scoreLE = (r: Uint8Array, a: number): number => (bcd(r[a + 2]) * 10000 + bcd(r[a + 1]) * 100 + bcd(r[a])) * 10;
/** A score as three BCD bytes, the high one first. */
export function scoreBytes(n: number): [number, number, number] {
  const s = String(Math.floor(Math.min(SCORE_MAX.superpac, Math.max(0, n)) / 10)).padStart(6, '0');
  return [0, 2, 4].map((i) => (+s[i] << 4) | +s[i + 1]) as [number, number, number];
}

// ---- BEST-5 high-score table (five 8-byte entries in main CPU RAM)
// Super Pac-Man (both Namco and Midway): 0x1138-0x115F. Each 8-byte entry is 3 bytes score/10 (BCD, high byte first),
// 1 byte stage (BCD), 3 bytes initials (0x40 '.', 0x41-0x5A 'A'-'Z', 0x20 space on unentered slots) and 1 unused 0x20
// padding byte (skipped by 0xECA1). Both versions share identical table addresses, code and glyphs for these codes.
//
// Pac & Pal: 0x104D-0x1074 (note: MAME's hiscore.dat starts 1 byte early at 0x104C, the 0xFF terminator of the scratch
// entry at 0x1045-0x104C, and omits 0x1074). Each 8-byte entry is 3 bytes score/10 (BCD, high byte first -- unlike the
// live score 0x116A and high score 0x116D, which are low byte first), 1 byte round (BCD), 3 bytes initials (0x0A-0x23
// 'A'-'Z', 0x24 space, 0x25 '.'), and a mandatory 0xFF string terminator at byte +7: the name-entry screen's string
// printer at 0xB2B4 scans until 0xFF, so any other byte at +7 overruns into the following rows and corrupts them.
const TABLE_BYTES = HIGH_TABLE_ENTRIES * 8;
const tableBase = (kind: MappyKind): number => (kind === 'pacnpal' ? 0x104d : 0x1138);
const tablePad = (kind: MappyKind): number => (kind === 'pacnpal' ? 0xff : 0x20);

function decodeTableChar(kind: MappyKind, b: number): string | null {
  if (kind === 'pacnpal') {
    if (b >= 0x0a && b <= 0x23) return String.fromCharCode(0x41 + b - 0x0a);
    if (b === 0x24) return ' ';
    if (b === 0x25) return '.';
    return null;
  }
  if (b >= 0x41 && b <= 0x5a) return String.fromCharCode(b);
  if (b === 0x20) return ' ';
  if (b === 0x40) return '.';
  return null;
}

function encodeTableChar(kind: MappyKind, ch: string): number {
  if (kind === 'pacnpal') {
    if (ch === ' ') return 0x24;
    if (ch === '.') return 0x25;
    return ch.charCodeAt(0) - 0x41 + 0x0a;
  }
  if (ch === ' ') return 0x20;
  if (ch === '.') return 0x40;
  return ch.charCodeAt(0);
}

/** Decode the 40-byte BEST-5 table from main CPU RAM for `kind`, or null if any byte or ordering is invalid. */
export function readHighTable(ram: Uint8Array, kind: MappyKind): HighTable | null {
  const base = tableBase(kind), pad = tablePad(kind);
  const entries: HighEntry[] = [];
  for (let i = 0; i < HIGH_TABLE_ENTRIES; i++) {
    const a = base + i * 8;
    if (!isBcd(ram[a]) || !isBcd(ram[a + 1]) || !isBcd(ram[a + 2]) || !isBcd(ram[a + 3]) || ram[a + 7] !== pad) {
      return null;
    }
    const c0 = decodeTableChar(kind, ram[a + 4]);
    const c1 = decodeTableChar(kind, ram[a + 5]);
    const c2 = decodeTableChar(kind, ram[a + 6]);
    if (c0 === null || c1 === null || c2 === null) return null;
    entries.push({ score: scoreBE(ram, a), stage: bcd(ram[a + 3]), name: c0 + c1 + c2 });
  }
  return validateHighTable(entries, kind);
}

/** `v` is the 40 bytes of a valid BEST-5 table, as a snapshot holds the factory one. */
function isTableBytes(v: unknown, kind: MappyKind): v is number[] {
  if (!Array.isArray(v) || v.length !== TABLE_BYTES || !v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) return false;
  const ram = new Uint8Array(0x2000);
  ram.set(v, tableBase(kind));
  return readHighTable(ram, kind) !== null;
}

/** Write a validated five-entry BEST-5 table into main CPU RAM for `kind`, including each entry's padding or 0xFF
 *  terminator byte. */
export function writeHighTable(ram: Uint8Array, kind: MappyKind, table: HighTable) {
  const base = tableBase(kind), pad = tablePad(kind);
  for (let i = 0; i < HIGH_TABLE_ENTRIES; i++) {
    const a = base + i * 8, e = table[i];
    const [b0, b1, b2] = scoreBytes(e.score);
    ram[a] = b0; ram[a + 1] = b1; ram[a + 2] = b2;
    ram[a + 3] = bcdByte(e.stage);
    ram[a + 4] = encodeTableChar(kind, e.name[0]);
    ram[a + 5] = encodeTableChar(kind, e.name[1]);
    ram[a + 6] = encodeTableChar(kind, e.name[2]);
    ram[a + 7] = pad;
  }
}
/** The 7 HUD tiles of a score, digit 10^k first (the tilemap puts a lower address further right): `zero` + the digit,
 *  or `blank` for a leading zero above the tens digit (a score of 0 shows "00", as the games draw it). */
export function scoreTiles(n: number, zero: number, blank: number): number[] {
  const s = String(Math.min(SCORE_MAX.superpac, Math.max(0, Math.floor(n)))).padStart(7, '0');
  const tiles: number[] = [];
  let lead = true;
  for (let i = 0; i < 7; i++) {
    const k = 6 - i, d = +s[i];
    if (d !== 0 || k <= 1) lead = false;
    tiles[k] = lead ? blank : zero + d;
  }
  return tiles;
}

// ---- each game's map of its own state
interface GameMap {
  font: MappyFont;
  /** The program's own sign that it has booted, this frame. */
  bootFlag(r: Uint8Array): boolean;
  /** Frames the boot sign must have changed for before `booted` follows it. */
  bootHold: number;
  /** Frames after the boot frame that still show the end of the self-test, which a hidden run runs past. */
  settleFrames: number;
  inGame(r: Uint8Array): boolean;
  playing(r: Uint8Array): boolean;
  inMaze(r: Uint8Array): boolean;
  /** Active letter-input phase of the name-entry screen (the app pulses stick inputs and drops stale saves here). */
  inNameEntry(r: Uint8Array, snd: Uint8Array): boolean;
  /** Start address of the 40-byte BEST-5 table in main CPU RAM. */
  tableAddr: number;
  credits(r: Uint8Array): number;
  players(r: Uint8Array): number;
  player(r: Uint8Array): number;
  level(r: Uint8Array): number;
  /** Lives left of the player up, counting the one being played and dropping when the next one starts (the meaning
   *  the Pac-Man board's has); `started`: a life of this game has started. */
  lives(r: Uint8Array, started: boolean): number;
  /** The player waiting still has lives (in a two-player game). */
  otherIn(r: Uint8Array): boolean;
  /** The current player's and the other player's scores. */
  scores(r: Uint8Array): [number, number];
  /** Player 1's score is the current player's. */
  p1Current(r: Uint8Array): boolean;
  high(r: Uint8Array): number;
  writeHigh(r: Uint8Array, n: number): void;
  /** The program reads 0 for its high score for a frame or two at times (it moves its RAM about): hold the last
   *  other value, and never write 0 there (Pac & Pal's boot sign needs a high score). */
  holdHigh: boolean;
  /** The program takes a start now (Super Pac-Man's 56XX takes one only while the program allows it). */
  startGate(b: MappyBoard): boolean;
  /** The board's freeze / rack-test switch (Super Pac-Man only): the program's spare task, which a skip runs, is back
   *  in the maze loop, so the skip is over. Null: the board has no such switch. */
  skipDone: ((r: Uint8Array) => boolean) | null;
  /** The request bytes (shared RAM 0x4040-0x405F, as offsets from 0x4040) of the game events, and where the power
   *  state is. */
  death: number;
  extraLife: number;
  ghostEaten: number;
  fruit: readonly number[];
}

/** Super Pac-Man: task 1's resume pointer 0x1108-0x1109 while the name-entry screen is up: 0xEC17 during active
 *  letter input (0xEC14: JSR 0xE2BB), 0xEC33 during the 60-frame confirmation flash (0xEC30), and 0xEC3C while waiting
 *  for the name-entry music (0x4044 / 0x4045) to finish. Identical addresses in Namco and Midway. */
const superpacEntryScreen = (r: Uint8Array): boolean =>
  r[0x1108] === 0xec && (r[0x1109] === 0x17 || r[0x1109] === 0x33 || r[0x1109] === 0x3c);

/** Super Pac-Man (both versions: the same RAM map). */
const SUPERPAC: GameMap = {
  font: 'superpac',
  // 0x10E8: written 1 at 0xE48C on frame 395, one frame before JMP 0xC000 runs 0xEB3B (frame 396) to build the factory
  // BEST-5 table at 0x1138-0x115F; the RAM test never leaves 1 there. Because 0xEB3B runs on frame 396, any table read
  // or write (and the bootTable capture) must wait until `settled` (frame 397), never frame 395.
  bootFlag: (r) => r[0x10e8] === 1,
  bootHold: 1,
  // the boot frame (395) and frame 396 still show the self-test's crosshatch and initialize the BEST-5 table (0xEB3B);
  // the title is drawn from frame 397 (`settled`), after which the factory table is stable until a reset
  settleFrames: 2,
  // 0x10C7: 1 while attract runs (0xC009), 0 from a start (0xE7AC); 0x108B: 1 from the first credit to attract
  inGame: (r) => r[0x10c7] === 0 && r[0x108b] === 1,
  // 0x1086: 1 from the end of the start tune (0xE7F5) to GAME OVER in 1P (0xEA7F), but in 2P it stays 1 across both
  // players' name entry until 0xEAD4; excluding the name-entry screen stops autosave from snapshotting it
  playing: (r) => r[0x1086] === 1 && !superpacEntryScreen(r),
  // task 1's resume pointer 0x1108 is 0xE844, the per-frame play loop, exactly while the maze runs
  inMaze: (r) => r[0x1086] === 1 && r[0x1108] === 0xe8 && r[0x1109] === 0x44,
  // task 1's resume pointer 0x1108 is 0xEC17 exactly while the letter-input loop runs
  inNameEntry: (r) => r[0x1108] === 0xec && r[0x1109] === 0x17,
  tableAddr: 0x1138,
  // 0x10C0: the 56XX's credit count, copied every frame by the IRQ (0xE369)
  credits: (r) => bcd(r[0x10c0]),
  // 0x1082: credits the start took, less one
  players: (r) => (r[0x1082] === 1 ? 2 : 1),
  player: (r) => r[0x1084] & 1,
  level: (r) => Math.max(1, bcd(r[0x1003])),
  // 0x1007: the whole count until the first life starts, then the lives in reserve: it drops on the first maze
  // frame of each life, and not at a round clear
  lives: (r, started) => r[0x1007] + (started ? 1 : 0),
  otherIn: (r) => r[0x1047] !== 0,   // the same count in the other player's block: they are between lives
  // the current player's block 0x1000-0x103F, the other's 0x1040-0x107F (swapped at each turn change)
  scores: (r) => [scoreBE(r, 0x1000), scoreBE(r, 0x1040)],
  p1Current: (r) => r[0x1084] === 0,
  high: (r) => scoreBE(r, 0x1087),
  writeHigh(r, n) {
    scoreBytes(n).forEach((v, k) => { r[0x1087 + k] = v; });
    scoreTiles(n, 0x30, 0x20).forEach((t, k) => { r[0x03ee + k] = t; });
  },
  holdHigh: false,
  // I/O chip 1's cell 9: the 56XX honours a start only while it is 0 (0xE73E clears it on the PUSH START screen)
  startGate: (b) => b.io[0].ram[9] === 0,
  // The freeze switch (DSW1 bit 7, read every frame into 0x10C6 bit 7): while it is closed the main loop (0xE224)
  // runs no task, unless task 1 is in the maze loop (0x1108 = 0xE844); then a new press of the button (0x10AC bit 4,
  // the 56XX's one-sample edge) aims task 0, which is idle at 0xE844 otherwise, at the round's end (0xE858), and task 0
  // alone plays the end of the round, the next round's start and READY (404 frames; 1005 with an intermission) and is
  // back at 0xE844, still frozen. When the switch opens task 1 plays on in the new round. The Midway program has the
  // same code at the same addresses.
  skipDone: (r) => r[0x1100] === 0xe8 && r[0x1101] === 0x44,
  death: 0x13, extraLife: 0x14, ghostEaten: 0x0d, fruit: [0x0f, 0x10],
};

const pacnpalTwoPlayers = (flags: number) => flags !== 0xff && (flags & 0xaa) !== 0;

/** Pac & Pal. */
const PACNPAL: GameMap = {
  font: 'pacnpal',
  // 0x0839: 0x00 / 0x01 on the attract screens and the demo, 0xFF in a game. Before attract the post-test clear zeroes
  // it, so outside a game the high score (set at 0xEEEA) must be there too.
  bootFlag: (r) => r[0x0839] === 0xff || (r[0x0839] <= 1 && (r[0x116d] | r[0x116e] | r[0x116f]) !== 0),
  // the high score reads 0 for a frame at GAME OVER and for two at a turn change: two frames ride over those
  bootHold: 2,
  // the boot frame and the next still light both start lamps, as the self-test left them, with no credit
  settleFrames: 2,
  inGame: (r) => r[0x0839] === 0xff,
  // 0x1175: the current player's lives; 0x1041: 1 during each start tune and name entry
  playing: (r) => r[0x0839] === 0xff && r[0x1175] !== 0 && r[0x1041] === 0,
  // 0x1100: the pointer to Pac-Man's cell in the maze map (0x11xx while he is in the maze, 0 between lives)
  inMaze: (r) => r[0x0839] === 0xff && r[0x1100] === 0x11 && r[0x1175] !== 0,
  // 0x1041 is 1 during start tunes (lives 0x1175 > 0) and 0xB000 name entry (0x1175 == 0); 0x1085 is the letter slot
  // (0-2 while taking input, 3 once done). Requiring a name-entry music request (0x4055 1st place or 0x4056 2nd-5th,
  // written only by 0xB000) also rules out the brief non-qualifying check 0xB002-0xB038 before 0xB247 clears 0x1041.
  inNameEntry: (r, snd) =>
    r[0x0839] === 0xff && r[0x1175] === 0 && r[0x1041] === 1 && r[0x1085] < 3 && (snd[0x55] !== 0 || snd[0x56] !== 0),
  tableAddr: 0x104d,
  // 0x085A: the program counts coins and credits itself
  credits: (r) => bcd(r[0x085a]),
  // 0x1023: game bits, 0xFF on the attract screens; bit 0 player 1's turn, bit 1 player 2's
  players: (r) => pacnpalTwoPlayers(r[0x1023]) ? 2 : 1,
  player: (r) => (r[0x1023] !== 0xff && (r[0x1023] & 2) !== 0 ? 1 : 0),
  level: (r) => Math.max(1, r[0x1168]),
  // 0x1175 counts the life in play; it drops a little after a death
  lives: (r) => r[0x1175],
  // the same count in the other player's block; before P2's first turn (bit 5) that block is the last game's
  otherIn: (r) => (r[0x1023] & 0x20) !== 0 || r[0x19a4] !== 0,
  // the current player's data 0x1151-0x11FF, the other's at 0x1980+ (swapped at each turn change, 0xE5E2)
  scores(r) {
    // The other block belongs to the previous game until P2 starts (bit 5 clears).
    const flags = r[0x1023];
    const otherPlayed = pacnpalTwoPlayers(flags) && (flags & 0x20) === 0;
    return [scoreLE(r, 0x116a), otherPlayed ? scoreLE(r, 0x1999) : 0];
  },
  p1Current: (r) => (r[0x1023] & 1) !== 0,
  high: (r) => scoreLE(r, 0x116d),
  writeHigh(r, n) {
    scoreBytes(n).forEach((v, k) => { r[0x116f - k] = v; });
    scoreTiles(n, 0x00, 0x24).forEach((t, k) => { r[0x03ed + k] = t; });
  },
  holdHigh: true,
  startGate: () => true,
  skipDone: null,
  death: 0x0e, extraLife: 0x10, ghostEaten: -1, fruit: [0x04],
};

/** Pac & Pal's default high score (0xEEE9), written when the app clears it: the program needs one. */
const PACNPAL_DEFAULT_HIGH = 30000;

/** The game events of a frame on this board, from the request bytes the main CPU sets in shared RAM (the sub CPU
 *  clears each when its sound ends, so a rise from 0 is an event) and the power state. It remembers the previous
 *  frame's values, so each event is reported once. */
export class MappyEvents {
  private readonly req = new Uint8Array(0x20);
  private power = 0;
  private readonly map: GameMap;
  private readonly pacnpal: boolean;

  constructor(kind: MappyKind) {
    this.pacnpal = kind === 'pacnpal';
    this.map = this.pacnpal ? PACNPAL : SUPERPAC;
  }

  /** Super Pac-Man: power and super pellets left (0x1091). Pac & Pal: the power mode bits (0x1110). */
  private powerOf(ram: Uint8Array): number { return ram[this.pacnpal ? 0x1110 : 0x1091]; }

  /** Request byte `i` (0x40 + i in shared RAM; -1: the game has none) has risen from 0 since the last frame. */
  private rose(snd: Uint8Array, i: number): boolean { return i >= 0 && snd[0x40 + i] !== 0 && this.req[i] === 0; }

  /** A saved game was put back: take what is under way in it as seen. */
  sync(ram: Uint8Array, snd: Uint8Array) {
    this.req.set(snd.subarray(0x40, 0x60));
    this.power = this.powerOf(ram);
  }

  /** Call once after each frame. Events count only while the maze is played (the attract demo makes the same
   *  sounds); the remembered values follow the RAM either way. */
  update(ram: Uint8Array, snd: Uint8Array, inMaze: boolean): readonly GameEvent[] {
    const m = this.map;
    const died = this.rose(snd, m.death), extra = this.rose(snd, m.extraLife), ghost = this.rose(snd, m.ghostEaten);
    let fruit = false;
    for (let k = 0; k < m.fruit.length && !fruit; k++) fruit = this.rose(snd, m.fruit[k]);
    const power = this.powerOf(ram);
    // Super Pac-Man: one fewer power or super pellet (a new round refills them; a skipped round empties them at once).
    // Pac & Pal: the power mode starts (bit 0), from a special item; its high-item sound 0x4045 is a bonus item
    // unless it starts the power mode.
    const powered = this.pacnpal ? (power & 1) !== 0 && (this.power & 1) === 0 : power === this.power - 1;
    if (this.pacnpal && this.rose(snd, 0x05) && !powered) fruit = true;
    for (let i = 0; i < 0x20; i++) this.req[i] = snd[0x40 + i];
    this.power = power;
    if (!inMaze || !(died || extra || powered || ghost || fruit)) return NONE;
    const events: GameEvent[] = [];
    if (died) events.push('death');
    if (extra) events.push('extraLife');
    if (powered) events.push('powerPellet');
    if (ghost) events.push('ghostEaten');
    if (fruit) events.push('fruitEaten');
    return events;
  }
}
const NONE: readonly GameEvent[] = Object.freeze([]);

const COIN_FRAMES = 3, COIN_GAP = 3, START_FRAMES = 3;
/** Frames a start press waits for the program to allow a start before it is dropped. */
const START_WAIT = 60;
/** Frames after a start press during which the game counts as under way while the program takes the credit. */
const START_HOLD = 30;
/** A hidden power-on runs the self-test this many frames at most (Super Pac-Man boots in 396, Pac & Pal in 806). */
const BOOT_FRAMES = 1200;
/** Frames of a hidden run per display frame: the self-test is hundreds of frames of two 6809s, about 0.5 s (Super
 *  Pac-Man) or 1.2 s (Pac & Pal) on a laptop and several times that on a phone, so the app spreads it out. 24 frames
 *  take about 40 ms on a laptop; the app also stops a batch early when it runs long (src/app/frame.ts). */
const HIDDEN_BATCH = 24;
/** SKIP on Super Pac-Man (GameMap.skipDone): the frame of the sequence on which the button is first pressed (the
 *  frame before, the switch is closed and the button let go, so that the press is new even if the player held it), the
 *  frames it is held, and the most frames the switch stays closed if the skip never ends (the longest seen, a skip
 *  into an intermission, is 1005). */
const SKIP_PRESS = 1, SKIP_HOLD = 2, SKIP_MAX = 3000;

export class MappyMachine implements Machine {
  readonly kind: MappyKind;
  readonly version: MappyVersion;
  /** CRC-32 of the program image (main CPU A000-FFFF, then the sub CPU's F000-FFFF). */
  readonly romCrc: number;
  /** One video frame in ms: 264 lines of 384 pixels at 6.144 MHz. */
  readonly frameMs = 16.5;
  readonly hiddenBatch = HIDDEN_BATCH;
  readonly features: MachineFeatures;
  readonly soundSetup: SoundSetup;
  readonly board: MappyBoard;
  readonly video: MappyVideo;
  /** The SETTINGS screen's switches, read live. */
  readonly settings: Settings;
  dir = -1;
  button = false;
  service = false;
  rack = false;
  booted = false;
  justBooted = false;
  frames = 0;

  protected readonly map: GameMap;
  private readonly font: MappyFont;
  private screen: MappyScreen | null = null;
  /** This frame's sound register writes (sound.ts: n15xxWrite). */
  private readonly log: number[] = [];
  private readonly seen: MappyEvents;
  /** Booted, and past the frames that still show the end of the self-test (GameMap.settleFrames). */
  get settled(): boolean { return this.booted && this.sinceBoot >= this.map.settleFrames; }
  /** Frames the boot sign has disagreed with `booted`. */
  private bootRun = 0;
  private sinceBoot = 0;
  /** A life of the game being played has started (its first maze frame): Super Pac-Man's lives count changes then. */
  private lifeStarted = false;
  /** The high score as last read other than 0 (holdHigh), as the program set it at boot (setHigh(0)), and the factory
   *  40-byte BEST-5 table captured once `settled` (snapshots carry it, so that a saved game needs no boot first). */
  private lastHigh = 0;
  private bootHigh = 0;
  private bootTable: Uint8Array | null = null;
  private coins = 0;
  private coinT = 0;
  /** A start press under way: the players, the frames it may still wait for the program, the frames the switch
   *  stays closed, and the frames after it while the program takes the start. */
  private startPlayers: 0 | 1 | 2 = 0;
  private startWait = 0;
  private startDown = 0;
  private startHold = 0;
  private held = 0;
  private heldMin = [0, 0];
  /** SKIP under way: the frame of its sequence (the freeze switch is closed throughout), or -1. It is never part of
   *  a snapshot: power-on, a reset, TEST and a restore all find the switch open. */
  private skipT = -1;
  /** This press of SKIP has started its sequence (the app holds the rack switch a few frames). */
  private rackTaken = false;

  constructor(settings: Settings, pack: MappyPack) {
    this.kind = pack.kind;
    this.version = pack.version;
    this.romCrc = pack.romCrc;
    this.settings = settings;
    this.map = pack.kind === 'pacnpal' ? PACNPAL : SUPERPAC;
    this.font = pack.font;
    this.features = { testMode: true, button: true, versions: pack.versions };
    this.soundSetup = n15xxSetup(pack.waves);
    this.board = createMappyBoard(pack.game, pack.roms);
    this.board.onSoundWrite = (offset, value, cycles) => {
      if (this.log.length <= N15XX_MAX_WRITES) this.log.push(n15xxWrite(cycles, offset, value));
    };
    this.video = new MappyVideo(decodeMappyGfx(pack.video));
    this.seen = new MappyEvents(pack.kind);
  }

  /** The DIP switches have no setting the machine takes in only when told: the board reads them every frame and the
   *  program at its start-up. */
  applySettings() { /* nothing */ }

  powerOn(hidden: boolean) {
    this.board.powerOn();
    this.log.length = 0;   // soundFrame() has the writes of the last frame run, and none has run since
    this.booted = false;
    this.justBooted = false;
    this.bootRun = 0;
    this.lastHigh = 0;
    this.bootTable = null;
    this.lifeStarted = false;
    this.frames = 0;
    this.coins = 0;
    this.coinT = 0;
    this.startPlayers = 0;
    this.startDown = 0;
    this.dir = -1;
    this.button = false;
    this.held = 0;
    this.heldMin = [0, 0];
    this.skipT = -1;
    this.rackTaken = false;
    if (hidden) {
      const svc = this.service;
      this.service = false;
      for (let k = 0; k < BOOT_FRAMES && !this.settled; k++) this.frame();
      this.service = svc;
    }
  }

  coin() { if (this.coins < 9) this.coins++; }

  /** Press 1P / 2P: the switch closes for a few frames once the program takes a start (Super Pac-Man allows one a
   *  couple of frames after the credit shows, and counts only a fresh press); the stick is centred. */
  pressStart(players: 1 | 2) {
    this.startPlayers = players;
    this.startWait = START_WAIT;
    this.startDown = 0;
    this.startHold = 0;
    this.dir = -1;
  }

  /** Hold or release a start switch as the raw switch (the self-test and the test screens read it). A press lasts at
   *  least 8 frames. */
  holdStart(players: 1 | 2, on: boolean) {
    const bit = players === 2 ? 2 : 1;
    if (on) {
      this.held |= bit;
      this.heldMin[players - 1] = 8;
    } else {
      this.held &= ~bit;
    }
  }

  /** Run one video frame with the switches as they stand, then bring the status up to date. */
  frame() {
    this.applyInputs();
    this.step();
  }

  /** Start switch k (0: 1P, 1: 2P) is closed this frame: held, or still within its shortest press (heldMin, counted
   *  down here). */
  private startHeld(k: 0 | 1): boolean {
    const on = (this.held & (k + 1)) !== 0 || this.heldMin[k] > 0;
    if (this.heldMin[k] > 0) this.heldMin[k]--;
    return on;
  }

  /** Set the board's switches for the next frame from the machine's. */
  protected applyInputs() {
    const b = this.board, i = b.inputs, s = this.settings;
    // On a cocktail table the program reads player 2's controls on player 2's turn, and flips the picture then; the
    // app shows the picture as the board draws it, so the stick turns with it.
    const p2 = b.flip;
    const d = this.dir < 0 ? -1 : p2 ? this.dir ^ 2 : this.dir;
    i.p1Up = d === 0; i.p1Left = d === 1; i.p1Down = d === 2; i.p1Right = d === 3;
    i.p2Up = p2 && d === 0; i.p2Left = p2 && d === 1; i.p2Down = p2 && d === 2; i.p2Right = p2 && d === 3;
    i.p1Button = this.button;
    i.p2Button = p2 && this.button;

    // SKIP (the rack switch, while RACK TEST is fitted): in the maze, close the freeze switch and press the button the
    // program reads (player 2's on a flipped turn) once; the player's own button is ignored until the skip is over
    if (this.skipT >= 0 && (this.service || !this.booted)) this.skipT = -1;   // TEST resets the board: switch open
    if (!this.rack) this.rackTaken = false;
    else if (this.skipT < 0 && !this.rackTaken && this.rackFitted && this.booted && !this.service &&
             this.map.inMaze(b.ram)) {
      this.skipT = 0;
      this.rackTaken = true;
    }
    if (this.skipT >= 0) {
      const press = this.skipT >= SKIP_PRESS && this.skipT < SKIP_PRESS + SKIP_HOLD;
      i.p1Button = press;
      i.p2Button = p2 && press;
    }

    // A coin before the program counts coins is lost (the self-test; Pac & Pal's coin lockout), so queued coins wait
    // for the attract screens; in test mode the switch goes straight through.
    let coin = false;
    if (this.coins > 0 && (this.coinT > 0 || ((this.service || (this.booted && this.sinceBoot >= 4)) && !b.coinLockout))) {
      coin = this.coinT < COIN_FRAMES;
      if (++this.coinT >= COIN_FRAMES + COIN_GAP) {
        this.coinT = 0;
        this.coins--;
      }
    }
    i.coin1 = coin;
    i.coin2 = false;
    i.serviceCoin = false;

    let start = 0;
    if (this.startPlayers) {
      if (this.startDown === 0 && this.startWait > 0) {
        if (this.booted && this.map.startGate(b)) {
          this.startDown = START_FRAMES;
          this.startWait = 0;
          this.startHold = START_HOLD;
        } else if (--this.startWait === 0) {
          this.startPlayers = 0;   // the program never allowed it
        }
      }
      if (this.startDown > 0) {
        start = this.startPlayers;
        this.startDown--;
      } else if (this.startWait === 0 && this.startHold > 0 && --this.startHold === 0) {
        this.startPlayers = 0;
      }
    }
    i.start1 = this.startHeld(0) || start === 1;
    i.start2 = this.startHeld(1) || start === 2;
    i.service = this.service;
    i.cocktail = s.cocktail;
    const dips = this.kind === 'pacnpal' ? pacnpalDips(s) : superpacDips(s, this.skipT >= 0);
    i.dsw1 = dips.dsw1;
    i.dsw2 = dips.dsw2;
  }

  /** Run the board for one frame and bring the status up to date. */
  protected step() {
    const b = this.board, r = b.ram, m = this.map;
    const resets = b.resets;
    this.log.length = 0;
    b.runFrame();
    this.frames++;
    if (b.resets !== resets) {
      this.booted = false;
      this.justBooted = false;
      this.bootRun = 0;
      this.bootTable = null;
    } else if (m.bootFlag(r) === this.booted) {
      this.bootRun = 0;
      if (this.booted) this.sinceBoot++;
    } else if (++this.bootRun >= m.bootHold) {
      this.bootRun = 0;
      this.booted = !this.booted;
      this.justBooted = this.booted;
      this.bootTable = null;
      if (this.booted) {
        this.sinceBoot = 0;
        this.bootHigh = m.high(r);
        this.lastHigh = this.bootHigh;
      }
    } else if (this.booted) {
      this.sinceBoot++;
    }
    // Capture the factory BEST-5 table on the exact frame `settled` is first reached (frame 397 on Super Pac-Man, one
    // frame after 0xC000: JSR 0xEB3B initializes 0x1138-0x115F on frame 396; frame 806 on Pac & Pal, after 0xCF3A on
    // frame 802). Checking sinceBoot === settleFrames avoids capturing a restored snapshot's custom table later.
    if (this.booted && this.sinceBoot === m.settleFrames && !this.bootTable) {
      this.bootTable = new Uint8Array(r.subarray(m.tableAddr, m.tableAddr + TABLE_BYTES));
    }
    if (this.booted) {
      const h = m.high(r);
      if (h !== 0) this.lastHigh = h;
    }
    // SKIP: over once the spare task is back in the maze loop after the press (at once if the press was not taken);
    // any reset, TEST or a skip that never ends opens the switch too
    if (this.skipT >= 0) {
      if (b.resets !== resets || !this.booted || this.service || this.skipT >= SKIP_MAX ||
          (this.skipT >= SKIP_PRESS && m.skipDone!(r))) {
        this.skipT = -1;
      } else {
        this.skipT++;
      }
    }
    if (!this.booted || !m.playing(r)) this.lifeStarted = false;
    else if (m.inMaze(r)) this.lifeStarted = true;
    // the program has taken the start: the press is over
    if (this.startPlayers && this.startDown === 0 && this.startWait === 0 && this.booted && m.inGame(r)) {
      this.startPlayers = 0;
    }
  }

  // ---- status from RAM (valid while booted)
  /** A game is under way: from a start press until the program is back on its attract screens. */
  get inGame(): boolean { return this.booted && (this.map.inGame(this.board.ram) || this.startPlayers !== 0); }
  /** Play proper. Not while SKIP runs: a saved game must not hold the closed freeze switch's half-done skip (a
   *  restore opens the switch), so the app takes none until it is over. */
  get playing(): boolean { return this.booted && this.skipT < 0 && this.map.playing(this.board.ram); }
  /** Pac & Pal plays the start tune again for P2. Bit 5 is clear once P2's block belongs to this game. */
  get startingTurn(): boolean {
    if (!this.booted || this.kind !== 'pacnpal') return false;
    const r = this.board.ram;
    return this.map.inGame(r) && this.players === 2 && !(r[0x1023] & 0x20) && r[0x1175] > 0 && r[0x1041] === 1;
  }
  /** Two players, and the one waiting has lives left. */
  get otherPlayerIn(): boolean { return this.booted && this.players === 2 && this.map.otherIn(this.board.ram); }
  /** The maze is played (not while SKIP runs: no game events then). */
  get inMaze(): boolean { return this.booted && this.skipT < 0 && this.map.inMaze(this.board.ram); }
  /** Active letter-input phase of the name-entry screen. */
  get inNameEntry(): boolean { return this.booted && this.map.inNameEntry(this.board.ram, this.board.snd); }
  /** SKIP is under way: the freeze switch is closed. */
  get skipping(): boolean { return this.skipT >= 0; }
  /** Credits (neither board has free play). */
  get credits(): number { return this.booted ? this.map.credits(this.board.ram) : 0; }
  get players(): number { return this.map.players(this.board.ram); }
  get player(): number { return this.map.player(this.board.ram); }
  get level(): number { return this.map.level(this.board.ram); }
  get lives(): number { return this.map.lives(this.board.ram, this.lifeStarted); }
  get scores(): [number, number] {
    const r = this.board.ram, [current, other] = this.map.scores(r);
    return this.map.p1Current(r) ? [current, other] : [other, current];
  }
  get high(): number {
    if (!this.booted) return 0;
    const h = this.map.high(this.board.ram);
    return h === 0 && this.map.holdHigh ? this.lastHigh : h;
  }
  get flip(): boolean { return this.board.flip; }
  /** RACK TEST fitted, on Super Pac-Man: SKIP works its board's freeze switch. Pac & Pal's board has none. */
  get rackFitted(): boolean { return !!this.map.skipDone && this.settings.rackTest; }
  /** Pac & Pal lights its start lamps through I/O chip 1; Super Pac-Man's board has none wired. */
  get lamps(): readonly [boolean, boolean] { return this.board.lamps; }

  /** Put a remembered high score on the board (its RAM and the 7 HUD tiles) if it beats the one there. The programs
   *  keep it from then on, and compare every score against it. */
  injectHigh(n: number) {
    if (n <= 0 || n <= this.high) return;
    this.writeHigh(n);
  }

  /** The high score the program sets at boot (Super Pac-Man: its first bonus threshold; Pac & Pal: 30,000). */
  get defaultHigh(): number { return this.bootHigh || (this.map.holdHigh ? PACNPAL_DEFAULT_HIGH : 0); }

  /** Set the high score, also lower. 0 puts back the one the program sets at boot and the factory BEST-5 table, which
   *  is what a fresh boot shows. */
  setHigh(n: number) {
    this.writeHigh(n <= 0 ? this.defaultHigh : n);
    if (n > 0) return;
    this.resetHighTable();
    if (this.kind === 'superpac' && !this.inGame) {
      // COIN compares both previous scores again. Clear only their BCD bytes on an idle RESET.
      this.board.ram.fill(0, 0x1000, 0x1003);
      this.board.ram.fill(0, 0x1040, 0x1043);
    }
  }

  /** The board's five-entry BEST-5 table once `settled`, or null before `settled` or if any byte is damaged. */
  get highTable(): HighTable | null {
    return this.settled ? readHighTable(this.board.ram, this.kind) : null;
  }

  /** True once `settled` when the live 40-byte BEST-5 table differs from the factory table captured at boot. */
  get hasCustomTable(): boolean {
    if (!this.settled || !this.bootTable) return false;
    const r = this.board.ram, base = this.map.tableAddr;
    for (let i = 0; i < TABLE_BYTES; i++) if (r[base + i] !== this.bootTable[i]) return true;
    return false;
  }

  /** Put a validated five-entry BEST-5 table into RAM once `settled`, as stored, without rewriting its entries to match
   *  DIP defaults. Raises the scalar high score via `injectHigh` only if the table's top entry beats it. No-op before
   *  `settled` (on Super Pac-Man, frame 396's 0xEB3B would otherwise overwrite it). */
  injectHighTable(table: HighTable) {
    if (!this.settled) return;
    const valid = validateHighTable(table, this.kind);
    if (!valid) return;
    writeHighTable(this.board.ram, this.kind, valid);
    this.injectHigh(valid[0].score);
  }

  /** Put back the factory BEST-5 table captured at boot (also called by `setHigh(0)`). */
  resetHighTable() {
    if (!this.settled || !this.bootTable) return;
    this.board.ram.set(this.bootTable, this.map.tableAddr);
  }

  private writeHigh(n: number) {
    const v = Math.min(SCORE_MAX[this.kind], Math.max(0, Math.floor(n / 10) * 10));
    this.map.writeHigh(this.board.ram, v);
    if (v !== 0) this.lastHigh = v;
  }

  /** Draw the picture as the board shows it (turned while flipped); `paused` adds PAUSED in the game's lettering. */
  render(ctx: CanvasRenderingContext2D, paused: boolean) {
    this.screen ??= new MappyScreen();
    this.screen.draw(ctx, this.video, this.font, this.board.ram, this.board.flip, paused);
  }

  /** This frame's 15XX registers with the writes the sound program made to them, at their times. */
  soundFrame(): SoundFrame { return n15xxFrame(this.board.snd, this.board.soundEnable, this.log); }

  events(): readonly GameEvent[] { return this.seen.update(this.board.ram, this.board.snd, this.inMaze); }

  snapshot(): MappyMachineSnapshot {
    const factory = this.bootTable && Array.from(this.bootTable);
    return {
      kind: this.kind, rom: this.romCrc, board: this.board.snapshot(), booted: this.booted, bootRun: this.bootRun,
      sinceBoot: this.sinceBoot, frames: this.frames, lastHigh: this.lastHigh, bootHigh: this.bootHigh,
      lifeStarted: this.lifeStarted, ...(isTableBytes(factory, this.kind) && { bootTable: factory }),
    };
  }

  /** A save from before snapshots carried the factory table needs a boot, which reads it from the program. */
  continuesCold(snap: unknown): boolean { return !!(snap as MappyMachineSnapshot | null)?.bootTable; }

  /** Put a snapshot back. The machine's part is checked first and the board checks its own in full; a damaged one,
   *  another game's or another version's throws and leaves the machine as it was. The game events under way in it
   *  count as seen. */
  restore(snap: unknown) {
    const s = snap as MappyMachineSnapshot | null;
    const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
    const score = (v: unknown) => count(v) && (v as number) <= SCORE_MAX[this.kind];
    if (!s || typeof s !== 'object' || s.kind !== this.kind || s.rom !== this.romCrc || typeof s.booted !== 'boolean' ||
        !count(s.bootRun) || s.bootRun > 2 || !count(s.sinceBoot) || !count(s.frames) || !score(s.lastHigh) ||
        !score(s.bootHigh) || typeof s.lifeStarted !== 'boolean' || !s.board || typeof s.board !== 'object' ||
        (s.bootTable !== undefined && !isTableBytes(s.bootTable, this.kind))) {
      throw new Error('damaged snapshot');
    }
    this.board.restore(s.board);
    this.log.length = 0;   // the same: no frame of this machine has run since
    this.booted = s.booted;
    this.bootRun = s.bootRun;
    this.sinceBoot = s.sinceBoot;
    this.frames = s.frames;
    this.lastHigh = s.lastHigh;
    this.bootHigh = s.bootHigh;
    if (s.bootTable) this.bootTable = Uint8Array.from(s.bootTable);
    // Both Super versions seed every factory row with that boot's bonus threshold.
    // Rebuild the score bytes even for older saves made with different DIP settings.
    if (this.kind === 'superpac' && this.bootTable) {
      const bytes = scoreBytes(this.bootHigh);
      for (let i = 0; i < TABLE_BYTES; i += 8) this.bootTable.set(bytes, i);
    }
    this.lifeStarted = s.lifeStarted;
    this.justBooted = false;
    this.coins = 0;
    this.coinT = 0;
    this.startPlayers = 0;
    this.startDown = 0;
    this.dir = -1;
    this.button = false;
    this.held = 0;
    this.heldMin = [0, 0];
    this.skipT = -1;
    this.rackTaken = false;
    this.seen.sync(this.board.ram, this.board.snd);
  }
}

export interface MappyMachineSnapshot {
  kind: GameKind;
  /** The program image's CRC: a snapshot fits only the program it was taken from. */
  rom: number;
  board: MappySnapshot;
  booted: boolean;
  bootRun: number;
  sinceBoot: number;
  frames: number;
  lastHigh: number;
  bootHigh: number;
  lifeStarted: boolean;
  /** The factory BEST-5 table's 40 bytes. Saves from v1.2.1 and earlier have none. */
  bootTable?: number[];
}

/** Making and recognising the Super Pac-Man board's machines (src/games.ts uses it for each of its games). */
export const MAPPY_BOARD: MachineMaker = {
  create: (kind, settings, pool) => new MappyMachine(settings, buildMappyPack(kind as MappyKind, settings, pool)),
  isSnapshotOf: (kind, snap) => {
    const s = snap as { kind?: unknown; board?: unknown } | null | undefined;
    return !!s && typeof s === 'object' && s.kind === kind && !!s.board && typeof s.board === 'object';
  },
  expectedRomCrc: (kind, settings, pool) => mappyRomCrc(kind as MappyKind, settings, pool),
};
