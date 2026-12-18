// The game events of a frame on the Pac-Man board (src/machine.ts: GameEvent), read from the game's RAM. It
// remembers the previous frame's values, so each event is reported once, on its rising edge. DOM-free
// (test/haptics.ts checks it).
import type { GameEvent, GameKind } from '../machine.ts';

const DYING = 0x4da5;            // set the moment a ghost catches the player
const FRIGHTENED = 0x4da6;       // set while a power pellet is in effect
const FRIGHT_LEFT = 0x4dcb;      // 16 bits, low byte first: goes back up when another power pellet is eaten
const SOUND_REQUESTS_1 = 0x4e9c;
const SOUND_REQUESTS_3 = 0x4ebc; // bit 3: ghost eaten, bit 2: fruit eaten

const NONE: readonly GameEvent[] = Object.freeze([]);

export class PacEvents {
  private dying = 0;
  private frightened = 0;
  private frightLeft = 0;
  private requests1 = 0;
  private requests3 = 0;
  private readonly extraLifeMask: number;

  constructor(kind: GameKind = 'pacman') {
    // Jr. uses bit 0 for each bounce of a prize and bit 2 for a bonus life.
    this.extraLifeMask = kind === 'jrpacman' ? 0x04 : 0x01;
  }

  /** A saved game was put back: take its RAM as already seen, so nothing that was under way in it is reported
   *  again. */
  sync(mem: Uint8Array) {
    this.dying = mem[DYING];
    this.frightened = mem[FRIGHTENED];
    this.frightLeft = mem[FRIGHT_LEFT] | (mem[FRIGHT_LEFT + 1] << 8);
    this.requests1 = mem[SOUND_REQUESTS_1];
    this.requests3 = mem[SOUND_REQUESTS_3];
  }

  /** Call once after each frame the board runs. Returns what newly happened in it: a death (the moment a ghost
   *  catches the player, before the one-second freeze and the death sound), an extra life, a power pellet (also a
   *  second one eaten while the first is still in effect), a ghost eaten, a fruit eaten. Events count only while the
   *  maze is being played (`inMaze`; Ms. Pac-Man's first intermission, for one, sets the death flag for a frame), but
   *  the remembered values follow the RAM either way. */
  update(mem: Uint8Array, inMaze: boolean): readonly GameEvent[] {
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

    const extraLife = new1 & this.extraLifeMask;
    if (!died && !extraLife && !powerPellet && !(new3 & 0x0c)) return NONE;
    const events: GameEvent[] = [];
    if (died) events.push('death');
    if (extraLife) events.push('extraLife');
    if (powerPellet) events.push('powerPellet');
    if (new3 & 0x08) events.push('ghostEaten');
    if (new3 & 0x04) events.push('fruitEaten');
    return events;
  }
}
