// HAPTICS: which buzz, if any, the frame just run calls for. It reads the game's RAM and remembers the previous
// frame's values, so each event buzzes once, on its rising edge. DOM-free (test/haptics.ts checks it).
import type { HapticLevel } from './settings.ts';

/** A navigator.vibrate() pattern: one duration in ms, or alternating on / off durations. */
export type VibrationPattern = number | number[];

/** How each HAPTICS level buzzes: the motor's strength (1 to 255, or -1 for the phone's own) and a factor on how
 *  long each buzz lasts. STRONG lasts longer too, since the phone's own strength may already be its full one. A
 *  phone that cannot vary the strength buzzes LIGHT like NORMAL. */
export const LEVELS = {
  light: { strength: 102, stretch: 1 },
  normal: { strength: -1, stretch: 1 },
  strong: { strength: 255, stretch: 1.5 },
} as const satisfies Record<Exclude<HapticLevel, 'off'>, { strength: number; stretch: number }>;

/** `pattern` at a HAPTICS level: its buzzes (the even positions; the odd ones are pauses) stretched, and the strength
 *  to play them at. Null for OFF. */
export function atLevel(pattern: VibrationPattern, level: HapticLevel): { pattern: VibrationPattern; strength: number } | null {
  if (level === 'off') return null;
  const { strength, stretch } = LEVELS[level];
  const scale = (ms: number, i: number) => (i % 2 === 0 ? Math.round(ms * stretch) : ms);
  return { pattern: typeof pattern === 'number' ? scale(pattern, 0) : pattern.map(scale), strength };
}

const DYING = 0x4da5;            // set the moment a ghost catches the player
const FRIGHTENED = 0x4da6;       // set while a power pellet is in effect
const FRIGHT_LEFT = 0x4dcb;      // 16 bits, low byte first: goes back up when another power pellet is eaten
const SOUND_REQUESTS_1 = 0x4e9c; // bit 0: extra life
const SOUND_REQUESTS_3 = 0x4ebc; // bit 3: ghost eaten, bit 2: fruit eaten

export const BUZZ = {
  death: 250,
  extraLife: [25, 50, 40],
  powerPellet: [18, 22, 34],
  ghostEaten: 30,
  fruitEaten: 18,
} as const satisfies Record<string, number | readonly number[]>;

export class Haptics {
  private dying = 0;
  private frightened = 0;
  private frightLeft = 0;
  private requests1 = 0;
  private requests3 = 0;

  /** A board was powered on: nothing has been seen yet. */
  reset() {
    this.dying = 0;
    this.frightened = 0;
    this.frightLeft = 0;
    this.requests1 = 0;
    this.requests3 = 0;
  }

  /** A saved game was put back: take its RAM as already seen, so nothing that was under way in it buzzes again. */
  sync(mem: Uint8Array) {
    this.dying = mem[DYING];
    this.frightened = mem[FRIGHTENED];
    this.frightLeft = mem[FRIGHT_LEFT] | (mem[FRIGHT_LEFT + 1] << 8);
    this.requests1 = mem[SOUND_REQUESTS_1];
    this.requests3 = mem[SOUND_REQUESTS_3];
  }

  /** Call once after each frame the board runs. Returns the buzz for what newly happened in it, or null. Events
   *  count only while the maze is being played (`inMaze`; Ms. Pac-Man's first intermission, for one, sets the death
   *  flag for a frame), but the remembered values follow the RAM either way. Of several in one frame the strongest
   *  wins: death (felt at once, before the one-second freeze and the death sound), extra life, power pellet (also a
   *  second one eaten while the first is still in effect), ghost eaten, fruit eaten. */
  update(mem: Uint8Array, inMaze: boolean): VibrationPattern | null {
    const requests3 = mem[SOUND_REQUESTS_3];
    const new3 = inMaze ? requests3 & ~this.requests3 : 0;
    this.requests3 = requests3;

    const requests1 = mem[SOUND_REQUESTS_1];
    const new1 = inMaze ? requests1 & ~this.requests1 : 0;
    this.requests1 = requests1;

    const dying = mem[DYING];
    const died = inMaze && dying !== 0 && this.dying === 0;
    this.dying = dying;

    const frightened = mem[FRIGHTENED];
    const frightLeft = mem[FRIGHT_LEFT] | (mem[FRIGHT_LEFT + 1] << 8);
    const powerPellet = inMaze && frightened !== 0 && (this.frightened === 0 || frightLeft > this.frightLeft);
    this.frightened = frightened;
    this.frightLeft = frightLeft;

    if (died) return BUZZ.death;
    if (new1 & 0x01) return [...BUZZ.extraLife];
    if (powerPellet) return [...BUZZ.powerPellet];
    if (new3 & 0x08) return BUZZ.ghostEaten;
    if (new3 & 0x04) return BUZZ.fruitEaten;
    return null;
  }
}
