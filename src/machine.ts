// The app's one view of a running cabinet: a game's program on its emulated board. The app (src/app, src/main.ts)
// powers it on, runs it one video frame at a time, sets its switches, reads its status, draws its picture, feeds its
// sound to the sound driver and buzzes for its game events, all through the Machine interface below. Each board
// implements it (the Pac-Man board: PacMachine in src/board/machine.ts; the Super Pac-Man board: MappyMachine in
// src/mappy/machine.ts), and src/games.ts makes the machine for a game.
// Board-neutral, with no runtime imports, so the boards and the app can both use it.
import type { ChipPool } from './roms/romset.ts';
import type { WsgFrame, WsgRegTuple } from './board/worklet-core.ts';
import type { HighTable } from './highscore.ts';
import type { Settings } from './settings.ts';

/** The games, by the id the app stores them under (the picker's data-game, the per-game storage keys). */
export type GameKind = 'pacman' | 'mspac' | 'pacplus' | 'superpac' | 'pacnpal' | 'jrpacman';
/** Every game, in picker order. */
export const ALL_GAMES: readonly GameKind[] = ['pacman', 'mspac', 'pacplus', 'superpac', 'pacnpal', 'jrpacman'];
/** Each game's name as the picker, MANAGE ROMS, the status line and the SETTINGS headings show it. */
export const GAME_NAMES: Readonly<Record<GameKind, string>> = {
  jrpacman: 'JR. PAC-MAN',
  pacman: 'PAC-MAN', mspac: 'MS. PAC-MAN', pacplus: 'PAC-MAN PLUS', superpac: 'SUPER PAC-MAN', pacnpal: 'PAC & PAL',
};

/** Every board draws a 224 x 288 portrait picture: the canvas and the layout are sized for it. */
export const SCREEN_W = 224, SCREEN_H = 288;

/** Something that happened in play that the phone buzzes for (src/haptics.ts). A fruit is any bonus item. */
export type GameEvent = 'death' | 'extraLife' | 'powerPellet' | 'ghostEaten' | 'fruitEaten';

/** What the sound driver (src/stream-audio.ts) needs once for a board's sound chip, tagged by the chip.
 *  wsg: the Namco WSG's 8 waveforms of 32 4-bit samples, from its sound PROM.
 *  n15xx: the Namco 15XX's 8 waveforms of 32 4-bit samples, from its sound PROM. */
export type SoundSetup =
  | { kind: 'wsg'; waves: readonly (readonly number[])[] }
  | { kind: 'n15xx'; waves: readonly (readonly number[])[] };
/** One video frame of a board's sound chip, as the sound driver posts it to the AudioWorklet, tagged by the chip.
 *  wsg: the registers and the frame's register writes, as src/board/machine.ts packs them (WsgFrame), or the register
 *  tuple (WsgRegTuple), for src/board/worklet-core.ts.
 *  n15xx: the registers and the frame's register writes, as src/mappy/sound.ts packs them for src/mappy/n15xx-core.ts. */
export type SoundFrame = { kind: 'wsg'; regs: WsgFrame | WsgRegTuple } | { kind: 'n15xx'; regs: Uint32Array };

/** What the bar and the SETTINGS screen offer only on a machine that has it. */
export interface MachineFeatures {
  /** The service switch puts the program in a test mode: the bar's TEST button and the TEST BUTTONS row. */
  readonly testMode: boolean;
  /** The game has a button besides the joystick (Machine.button): the on-screen button, its key and pad button. */
  readonly button: boolean;
  /** The game can run either of two program versions, both imported: the VERSION row. */
  readonly versions: boolean;
}

export interface Machine {
  /** The program actually loaded, independent of a pending VERSION change. */
  readonly version?: 'namco' | 'midway';
  // ---- what runs
  /** The game. */
  readonly kind: GameKind;
  /** CRC-32 of the program image: a saved game belongs to exactly one image. */
  readonly romCrc: number;
  /** One video frame of the board in ms: the frame loop runs one per this much real time. */
  readonly frameMs: number;
  /** What the bar and the SETTINGS screen offer for it. */
  readonly features: MachineFeatures;

  // ---- running
  /** Power on. `hidden` runs the program's own power-on self-test at full speed with nothing shown, up to its first
   *  attract frame (QUIT uses it to go straight back to the title screen). */
  powerOn(hidden: boolean): void;
  /** Video frames a hidden run (QUIT's power-on, a tap that skips the self-test) may take in one display frame, so
   *  that the page keeps drawing and taking input while it runs. Infinity: the whole run at once, for a board whose
   *  self-test is over in a moment. */
  readonly hiddenBatch: number;
  /** Run one video frame with the switches as they stand, then bring the status up to date. */
  frame(): void;
  /** True from the first attract frame after a reset until the next reset: the status below is valid. */
  readonly booted: boolean;
  /** Booted, and the frames that still show the end of the self-test are over: the first frame a hidden run
   *  (src/hidden.ts) shows. On the Pac-Man board that is the boot frame itself. */
  readonly settled: boolean;
  /** Set on the frame `booted` turns true, and still set when the machine settles. The app clears it once it has
   *  acted on it (it puts the kept high score back then). */
  justBooted: boolean;

  // ---- the switches, set by the app between frames
  /** The joystick direction held (0 up, 1 left, 2 down, 3 right, as the screen shows them), or -1. */
  dir: number;
  /** The game's button held (features.button; a machine without one ignores it). */
  button: boolean;
  /** The service (TEST) switch. */
  service: boolean;
  /** The rack-test switch (SKIP) held. */
  rack: boolean;
  /** The rack-test switch is fitted (a setting): SKIP shows in play. */
  readonly rackFitted: boolean;
  /** Drop a coin in: the machine queues it and pulses the coin switch when the program can count it. */
  coin(): void;
  /** Press 1P / 2P for a few frames to start a game; the stick is centred. */
  pressStart(players: 1 | 2): void;
  /** Hold or release a start switch as the raw switch, which the self-test and test mode read directly. */
  holdStart(players: 1 | 2, on: boolean): void;

  // ---- status, valid while booted
  /** A game is under way: play, or a start already accepted. False on the attract and start screens. */
  readonly inGame: boolean;
  /** Play proper, past the start tune. */
  readonly playing: boolean;
  /** A player handoff with a valid snapshot, before the next maze starts. */
  readonly startingTurn?: boolean;
  /** A two-player game goes on after the player up goes out: the other one still has lives. Left out by a board whose
   *  `playing` holds until both are out. */
  readonly otherPlayerIn?: boolean;
  /** A service skip must never be captured halfway through. */
  readonly skipping?: boolean;
  /** The maze is being played, not an intermission or the steps between levels: game events count only then. */
  readonly inMaze: boolean;
  /** Accepting letter input on the program's name-entry screen (the app pulses left/right stick inputs instead of
   *  holding them, and clears pre-held controls on entry). False on boards without name entry. */
  readonly inNameEntry: boolean;
  /** Credits, or -1 in free play. */
  readonly credits: number;
  /** Players in the game: 1 or 2. */
  readonly players: number;
  /** The player up: 0 (1P) or 1 (2P). */
  readonly player: number;
  /** The level being played, from 1. */
  readonly level: number;
  /** Lives left of the player up. */
  readonly lives: number;
  /** 1P's and 2P's scores. */
  readonly scores: readonly [number, number];
  /** The high score; 0 until booted. */
  readonly high: number;
  /** The high score a fresh boot shows, which setHigh(0) puts back: none (0) on the Pac-Man board, the program's own
   *  on the Super Pac-Man board. */
  readonly defaultHigh: number;
  /** The picture is turned 180 degrees (a cocktail table on player 2's turn); `dir` turns with it. */
  readonly flip: boolean;

  // ---- the high score
  /** Put a remembered high score on the board if it beats the one there. Only on an attract screen right after a
   *  reset. */
  injectHigh(n: number): void;
  /** Set the high score to `n`, also lower; 0 shows none (or the program's boot high score and factory BEST-5 table),
   *  as a fresh boot does. */
  setHigh(n: number): void;
  /** The board's five-entry BEST-5 table once `settled`, or null before `settled`, if damaged, or on a board without
   *  one. */
  readonly highTable: HighTable | null;
  /** True once `settled` when the live BEST-5 table differs from the factory table captured at boot. False on boards
   *  without a table. */
  readonly hasCustomTable: boolean;
  /** Put a validated five-entry BEST-5 table into RAM once `settled`, as stored, raising the scalar high score via
   *  `injectHigh` only if the table's top entry beats it. No-op before `settled` or on a board without a table. */
  injectHighTable(table: HighTable): void;
  /** Put back the factory BEST-5 table captured at boot (also called by `setHigh(0)`). No-op before `settled` or on a
   *  board without a table. */
  resetHighTable(): void;

  // ---- picture, lamps, sound, game events
  /** Draw the picture, SCREEN_W x SCREEN_H in the context's transform; `paused` adds PAUSED. */
  render(ctx: CanvasRenderingContext2D, paused: boolean): void;
  /** The browser lost the canvases the machine draws from (src/app/crt.ts: redrawLost): make them again. Left out by a
   *  machine that keeps none between frames. */
  forgetPicture?(): void;
  /** The 1P and 2P start lamps, as the program lights them. */
  readonly lamps: readonly [boolean, boolean];
  /** What the sound driver needs once, before the first frame. */
  readonly soundSetup: SoundSetup;
  /** This frame's sound registers, for the sound driver. */
  soundFrame(): SoundFrame;
  /** The game events of the frame just run, each reported once. Call once after each frame(). */
  events(): readonly GameEvent[];

  // ---- saved games
  /** The whole machine as plain JSON data, for a saved game. */
  snapshot(): unknown;
  /** `snap` has all this machine needs to go on from a cold start, without running its program up to the title screen
   *  first (restore() still checks it in full). False for older saves of the Super Pac-Man board's games, which lack
   *  the factory BEST-5 table. */
  continuesCold(snap: unknown): boolean;
  /** Put a snapshot back. A damaged one, or another game's, throws and leaves the machine as it was. The game events
   *  under way in it count as already seen. */
  restore(snap: unknown): void;

  // ---- settings
  /** A setting changed: apply what the machine takes in only when told. The switches it reads every frame need
   *  nothing. */
  applySettings(): void;
}

/** Making and recognising one board's machines, for each of its games (src/games.ts). */
export interface MachineMaker {
  /** Power on `kind`'s machine from the imported ROM chips, all of them present (romset.ts: isGameReady). The machine
   *  reads `settings` live. */
  create(kind: GameKind, settings: Settings, pool: ChipPool): Machine;
  /** `snap` has the shape of a snapshot of `kind`'s machine (restore() checks it in full). */
  isSnapshotOf(kind: GameKind, snap: unknown): boolean;
  /** CRC-32 of the program image `kind`'s machine would run from these chips and settings (a game with two versions
   *  runs the one the settings pick), or 0 when that is not fixed. */
  expectedRomCrc(kind: GameKind, settings: Settings, pool: ChipPool): number;
}
