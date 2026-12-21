// The Pac-Man board as the app's Machine (src/machine.ts): the board plus the switches the app drives (joystick, coin,
// start, TEST, rack test, DIPs, cabinet), the status read from RAM, the picture, the WSG registers, the game events
// and saved states for the Z80 boards, including Jr.'s scrolling variant. DOM-free apart from render().
import type {
  GameEvent, GameKind, Machine, MachineFeatures, MachineMaker, SoundFrame, SoundSetup,
} from '../machine.ts';
import type { HighTable } from '../highscore.ts';
import type { Settings } from '../settings.ts';
import { createBoard, FRAME_T, type Board, type BoardSnapshot } from './board.ts';
import { PacEvents } from './events.ts';
import { setGfxPack } from './gfx.ts';
import { renderBoard, resetRenderCache } from './render.ts';
import { buildGamePack, EXPECTED_VIEW_CRC, type GamePack, type PacGameKind } from '../roms/romset.ts';
import { scoreTiles } from './score.ts';
import { WSG_ENABLED, WSG_FRAME, WSG_LOG, WSG_LOGGED, type WsgFrame } from './worklet-core.ts';

/** The most writes one frame's log carries; a longer log is left out (the frame's registers still go). */
export const WSG_MAX_WRITES = 255;

/** One logged sound write as the worklet takes it (worklet-core.ts: WsgFrame): (sample << 16) | (reg << 8) | value,
 *  from the board's report (board.ts: onSoundWrite). A write at CPU cycle c of the frame takes effect from 192 kHz
 *  sample ceil(c / 16) of the frame, as in MAME: there the write first brings the stream up to the sample its time
 *  falls in, floor(c x 325,520,833,333 as x 192,000 / 1e18) from power-on, and 16 of MAME's cycles are 5.3 as short
 *  of a sample, so that is ceil(c / 16) - 1 for every cycle below about 9e11 (3.5 days of play). Frames start on that
 *  grid: frame n's first sample is 3,168 n, at cycle 50,688 n. A write the CPU makes after the frame's edge, in the
 *  instruction that crosses it, is put on the frame's last sample boundary (3168). */
export const wsgWrite = (cycle: number, reg: number, value: number): number =>
  (Math.max(0, Math.min(WSG_FRAME, Math.ceil(cycle / 16))) << 16) | ((reg & 255) << 8) | (value & 255);

/** Pack one frame for the worklet (worklet-core.ts: WsgFrame) from the 32 registers at the end of the frame, the
 *  sound enable bit and the frame's writes in the order made (wsgWrite entries; null when the board does not log
 *  them). A log longer than WSG_MAX_WRITES is left out: the frame then goes without one. */
export function wsgWords(regs: ArrayLike<number>, enabled: boolean, writes: ArrayLike<number> | null = null): WsgFrame {
  const logged = writes !== null && writes.length <= WSG_MAX_WRITES;
  const count = logged ? writes.length : 0;
  const out = new Int32Array(WSG_LOG + count);
  out[0] = (enabled ? WSG_ENABLED : 0) | (logged ? WSG_LOGGED : 0) | (count << 8);
  for (let r = 0; r < 32; r++) out[1 + (r >> 3)] |= (regs[r] & 15) << ((r & 7) << 2);
  for (let i = 0; i < count; i++) out[WSG_LOG + i] = writes![i];
  return out;
}

/** DSW1's coinage, lives and bonus fields, by setting. */
const DSW_COINAGE = { free: 0, '1c1c': 1, '1c2c': 2, '2c1c': 3 } as const;
const DSW_LIVES = { 1: 0, 2: 1, 3: 2, 5: 3 } as const;
const DSW_BONUS = { 10000: 0, 15000: 1, 20000: 2, 0: 3 } as const;

/** DSW1 as the board's switches would be set. The program reads DSW1 (coinage, lives, bonus, difficulty, ghost
 *  names) and the cabinet bit (IN1 bit 7) once, in task 0x14 (0x26D0) of its start-up after a reset, so on the
 *  SETTINGS screen they are the latched rows (settings.ts: LATCHED); its test screen (0x3174) reads them live. The
 *  rack-test switch (IN0 bit 4) is read every frame (0x08CD). */
export function dswOf(s: Settings): number {
  return DSW_COINAGE[s.coinage] |
    DSW_LIVES[s.lives] << 2 |
    DSW_BONUS[s.bonus] << 4 |
    (s.hard ? 0 : 0x40) |
    (s.altNames ? 0 : 0x80);
}

export function jrDswOf(s: Settings): number {
  const bonus = s.jrBonus === 30000 ? 3 : DSW_BONUS[s.jrBonus];
  return DSW_COINAGE[s.jrCoinage] | (DSW_LIVES[s.jrLives] << 2) | (bonus << 4) | (s.jrHard ? 0x80 : 0xc0);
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
/** The start lamps' four states (bit 0 the 1P lamp, bit 1 the 2P lamp), each a frozen pair, so that the lamps read
 *  every display frame make no new array. */
const LAMPS: readonly (readonly [boolean, boolean])[] = [
  Object.freeze([false, false] as const), Object.freeze([true, false] as const),
  Object.freeze([false, true] as const), Object.freeze([true, true] as const),
];
/** Each game's SPEEDUP MOD setting. */
const speedupKey = (kind: GameKind): 'speedupPac' | 'speedupMs' | 'speedupPlus' =>
  kind === 'mspac' ? 'speedupMs' : kind === 'pacplus' ? 'speedupPlus' : 'speedupPac';
export const MODE_ATTRACT = 1, MODE_COIN = 2, MODE_PLAY = 3;   // 0x4E00

export class PacMachine implements Machine {
  readonly kind: GameKind;
  /** CRC-32 of the program image as the CPU sees it (Ms. Pac-Man: with its aux board's ROM). */
  readonly romCrc: number;
  /** One video frame in ms: 50,688 T at 3.072 MHz (60.606 Hz). */
  readonly frameMs = (1000 * FRAME_T) / 3_072_000;
  /** All three games have the ROM's test mode; none has a button besides the joystick, or a second version. */
  readonly features: MachineFeatures = { testMode: true, button: false, versions: false };
  /** The self-test is about 300 frames of one Z80, about 0.1 s on a laptop: a hidden run takes it in one call. */
  readonly hiddenBatch = Infinity;
  /** The WSG's waveforms, from sound PROM 82s126.1m. */
  readonly soundSetup: SoundSetup;
  readonly board: Board;
  /** The joystick direction held (0 up, 1 left, 2 down, 3 right, as shown on screen; mirrored while flipped), or -1. */
  dir = -1;
  /** The board has no button besides the joystick: ignored. */
  button = false;
  /** The TEST (service) switch, IN1 bit 4. Turned on in attract or play, the program resets itself (0x01CC: jp 0)
   *  and runs its self-test into test mode. */
  service = false;
  /** The rack-test switch held (IN0 bit 4); only honoured when settings.rackTest. */
  rack = false;
  /** The SETTINGS screen's switches, read live: DSW1, the cabinet bit, rack test, SPEEDUP MOD. */
  settings: Settings;
  /** True from the first frame of attract mode after a reset until the next reset: RAM-derived status is valid. */
  booted = false;
  /** Set on the frame `booted` turns true (the shell injects the high score then). */
  justBooted = false;
  /** The boot frame already shows the attract screen. */
  get settled(): boolean { return this.booted; }
  frames = 0;
  /** Frames since `booted` turned true. */
  private sinceBoot = 0;
  private coins = 0;          // coins queued
  private coinT = 0;          // frames into the current coin pulse (closed, then open)
  private start = 0;          // frames left of a start press
  private startBit = 0x20;
  private held = 0;           // start switches held (IN1 0x20 / 0x40), test mode
  private heldMin = [0, 0];   // frames each held start lasts at least
  /** The game events seen so far: a new machine has seen none. */
  private readonly seen: PacEvents;
  /** This frame's sound writes (wsgWrite). */
  private readonly log: number[] = [];

  /** Power on `pack`'s game. Its tiles and colours become the ones drawn, from an empty picture cache. */
  constructor(settings: Settings, pack: GamePack) {
    const kind = pack.kind;
    this.kind = kind;
    this.seen = new PacEvents(kind);
    this.romCrc = pack.romCrc;
    this.soundSetup = { kind: 'wsg', waves: pack.waves };
    this.settings = settings;
    setGfxPack(pack.gfx);
    resetRenderCache();
    this.board = createBoard(kind, pack.views);
    this.board.onSoundWrite = (reg, value, cycle) => {
      if (this.log.length <= WSG_MAX_WRITES) this.log.push(wsgWrite(cycle, reg, value));
    };
    this.applySettings();
    this.board.powerOn();
  }

  /** Apply the live per-game SPEEDUP MOD setting to the board's ROM views. The board's other switches are read every
   *  frame. */
  applySettings() {
    if (this.kind !== 'jrpacman') this.board.setSpeedup(!!this.settings[speedupKey(this.kind)]);
  }

  /** Power on. `hidden` runs the ROM's own self-test at full speed with nothing shown (QUIT uses it to go straight
   *  back to the title screen). */
  powerOn(hidden: boolean) {
    this.board.powerOn();
    this.log.length = 0;   // soundFrame() has the writes of the last frame run, and none has run since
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
    // Jr.'s fourth bonus choice is 30,000, and DSW1 bit 7 is unused.
    io.dsw1 = this.kind === 'jrpacman' ? jrDswOf(s) : dswOf(s);
    const resets = b.resets;
    this.log.length = 0;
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
  /** Not the last GAME OVER banner (0x4E04 = 7, about 2 s, every player out): nothing is left to save there. */
  get playing(): boolean { return this.mode === MODE_PLAY && this.board.mem[0x4e04] !== 7; }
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
  /** The program starts with no high score. */
  get defaultHigh(): number { return 0; }
  get flip(): boolean { return this.board.latch[3] === 1; }
  /** RACK TEST fitted: the board has the switch only then. */
  get rackFitted(): boolean { return this.settings.rackTest; }
  /** The 1P / 2P start lamps, latch 0x5004 / 0x5005 as the program writes them. */
  get lamps(): readonly [boolean, boolean] {
    return LAMPS[(this.board.latch[4] === 1 ? 1 : 0) | (this.board.latch[5] === 1 ? 2 : 0)];
  }
  /** Play proper: mode 3 with the maze running, not an intermission or the level-end and READY! steps. Level state
   *  0x4E04 in play: 3 = the maze is being played; 0x20-0x22 = an intermission. The death and ghost buzz follow this,
   *  since Ms. Pac-Man's act 1 writes the death request for one frame. */
  get inMaze(): boolean { return this.playing && this.board.mem[0x4e04] < 0x20; }
  /** The Pac-Man board's games have no name-entry screen or BEST-5 table. */
  readonly inNameEntry = false;
  readonly highTable: HighTable | null = null;
  readonly hasCustomTable = false;
  injectHighTable(_table: HighTable) { /* none */ }
  resetHighTable() { /* none */ }

  /** Put a remembered high score on the board (0x4E88-0x4E8A and the six HUD tiles 0x43F2-0x43ED), as the ROM's
   *  0x2A9B would after a score beat it. Only on an attract screen right after a reset. */
  injectHigh(n: number) {
    if (n <= 0 || n <= this.high) return;
    const m = this.board.mem;
    toBcd(n).forEach((v, k) => { m[0x4e88 + k] = v; });
    this.writeHighTiles(n);
  }

  /** Set the high score to `n`, also lower (CONT with SAVE HIGH SCORE off: the restored RAM may hold a high score the
   *  board would have forgotten at power-off). 0 blanks the six HUD tiles, as a fresh boot shows them. */
  setHigh(n: number) {
    const m = this.board.mem;
    toBcd(n).forEach((v, k) => { m[0x4e88 + k] = v; });
    this.writeHighTiles(n);
  }

  private writeHighTiles(n: number) {
    const end = this.kind === 'jrpacman' ? 0x4772 : 0x43f2;
    const tiles = n > 0 ? scoreTiles(n, 4) : [0x40, 0x40, 0x40, 0x40, 0x40, 0x40];
    tiles.forEach((t, k) => { this.board.mem[end - k] = t; });
  }

  /** Draw the picture from video, colour and sprite RAM, rotated while flipped; `paused` adds PAUSED. */
  render(ctx: CanvasRenderingContext2D, paused: boolean) { renderBoard(ctx, this.board, paused); }
  forgetPicture() { resetRenderCache(); }

  /** The game events of the frame just run, each once. Call once after each frame(). */
  events(): readonly GameEvent[] { return this.seen.update(this.board.mem, this.inMaze); }

  /** This frame's WSG registers and sound enable bit (latch 1) as they stand at the edge, with the writes the program
   *  made to them in the frame, each at the sample MAME applies it (wsgWords). */
  soundFrame(): SoundFrame {
    return { kind: 'wsg', regs: wsgWords(this.board.sound, this.board.latch[1] === 1, this.log) };
  }

  snapshot(): PacSnapshot {
    return { board: this.board.snapshot(), booted: this.booted, frames: this.frames };
  }
  /** A snapshot is all this board needs to go on. */
  continuesCold(): boolean { return true; }
  /** Put a snapshot back: the board checks its part in full first (a damaged one, or another game's, throws and
   *  leaves the machine as it was). The game events under way in it count as seen. */
  restore(snap: unknown) {
    const s = snap as PacSnapshot | null;
    if (!s || typeof s !== 'object' || typeof s.booted !== 'boolean' ||
        !Number.isSafeInteger(s.frames) || s.frames < 0) {
      throw new Error('damaged snapshot');
    }
    this.board.restore(s.board);
    this.log.length = 0;   // the same: no frame of this machine has run since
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
    this.seen.sync(this.board.mem);
  }
}

export interface PacSnapshot {
  board: BoardSnapshot;
  booted: boolean;
  frames: number;
}

/** Making and recognising the Pac-Man board's machines (src/games.ts uses it for each of its games). */
export const PAC_BOARD: MachineMaker = {
  create: (kind, settings, pool) => new PacMachine(settings, buildGamePack(kind as PacGameKind, pool)),
  isSnapshotOf: (kind, snap) => (snap as { board?: { kind?: unknown } } | null | undefined)?.board?.kind === kind,
  expectedRomCrc: (kind) => EXPECTED_VIEW_CRC[kind as PacGameKind],
};
