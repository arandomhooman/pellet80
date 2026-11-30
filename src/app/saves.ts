// What the app keeps for each game across launches: its high score (SAVE HIGH SCORE) and one game in progress
// (RESUME LEVEL).
import { mergeHigh, parseHigh } from '../highscore.ts';
import type { MachineSnapshot } from '../board/machine.ts';
import { EXPECTED_VIEW_CRC, type GameKind } from '../board/romset.ts';
import { session, settings } from './state.ts';
import { store } from './storage.ts';

/** Per game: the storage keys of its high score and its saved game. Existing installs hold their scores and saves
 *  under exactly these names, irregular as Pac-Man's are (`high`, `pac.resume`), so they must stay as they are. */
const KEYS: Record<GameKind, { high: string; save: string }> = {
  pacman: { high: 'high', save: 'pac.resume' },
  mspac: { high: 'mspac.high', save: 'mspac.resume' },
  pacplus: { high: 'pacplus.high', save: 'pacplus.resume' },
};

// ---- SAVE HIGH SCORE (app option): OFF = like the board, whose RAM forgets the high score at power-off and on a
// reset; ON = kept per game and put back on the board's first attract frame after each reset. The stored value only
// grows (src/highscore.ts).

export const storedHigh = (kind: GameKind): number => parseHigh(store.get(KEYS[kind].high));

/** Store the running board's high score, if it beats the stored one. */
export function saveHigh() {
  const m = session.machine;
  if (!m || !m.booted || !settings.saveHigh) return;
  const kind = m.board.kind;
  store.set(KEYS[kind].high, String(mergeHigh(storedHigh(kind), m.high)));
}

/** RESET HIGH SCORE on the SETTINGS screen. */
export function clearStoredHigh(kind: GameKind) {
  store.del(KEYS[kind].high);
}

// ---- RESUME LEVEL (app option): the whole machine (CPU, RAM, latches) as a snapshot, saved on pause / hide / QUIT
// and every few seconds of play, dropped at GAME OVER, so CONT returns to the exact frame. One per game, tied to
// that program image's CRC.

interface SavedGame {
  v: 1;
  rom: number;
  level: number;
  snap: MachineSnapshot;
  /** Set by RESET HIGH SCORE: the high score in the snapshot no longer counts. */
  noHigh?: true;
}

/** The running game's save, read from storage once per power-on (undefined: not read yet). */
let cache: SavedGame | null | undefined;

const readSave = (kind: GameKind) => JSON.parse(store.get(KEYS[kind].save) ?? 'null') as SavedGame | null;

/** A save of `kind`'s game in the shape this app writes, at a real level, of a program image `romOk` accepts. */
const validSave = (v: SavedGame | null, kind: GameKind, romOk: (rom: unknown) => boolean): v is SavedGame =>
  !!v && v.v === 1 && romOk(v.rom) && v.snap?.board?.kind === kind && Number.isInteger(v.level) && v.level > 0;

/** The saved game CONT would continue, or null. */
export function savedGame(): SavedGame | null {
  const m = session.machine;
  if (!settings.resume || !m) return null;
  if (cache === undefined) {
    const kind = m.board.kind;
    try {
      const v = readSave(kind);
      cache = validSave(v, kind, (rom) => rom === session.romCrc) ? v : null;
    } catch {
      cache = null;
    }
  }
  return cache;
}

/** The level of `kind`'s saved game, for the picker (0: none). No board is running there, so the save's program
 *  image is checked against the expected CRC of the game's ROM set (Pac-Man Plus lists none: any CRC passes). */
export function savedLevelFor(kind: GameKind): number {
  if (!settings.resume) return 0;
  try {
    const v = readSave(kind);
    const expected = EXPECTED_VIEW_CRC[kind];
    const romOk = (rom: unknown) =>
      expected ? rom === expected : typeof rom === 'number' && Number.isInteger(rom) && rom !== 0;
    return validSave(v, kind, romOk) ? v.level : 0;
  } catch {
    return 0;
  }
}

/** Save the game being played. Only in play proper: the start tune may have no level yet. */
export function saveGame() {
  const m = session.machine;
  if (!m || !m.playing || !settings.resume) return;
  const save: SavedGame = { v: 1, rom: session.romCrc, level: m.level, snap: m.snapshot() };
  store.set(KEYS[m.board.kind].save, JSON.stringify(save));
  cache = save;
}

/** RESET HIGH SCORE: the saved game's snapshot still holds the old high score. Mark the save so that CONT does not
 *  put it back; CONT then counts only the save's own scores. */
export function dropSavedHigh(kind: GameKind) {
  try {
    const v = readSave(kind);
    if (v) store.set(KEYS[kind].save, JSON.stringify({ ...v, noHigh: true }));
  } catch { /* unreadable: no save CONT would use */ }
  if (cache && session.machine?.board.kind === kind) cache = { ...cache, noHigh: true };
}

export function dropSave() {
  const m = session.machine;
  if (m) store.del(KEYS[m.board.kind].save);
  cache = null;
}

/** Another board was powered on: its save has not been read yet. */
export function forgetSavedGame() {
  cache = undefined;
}
