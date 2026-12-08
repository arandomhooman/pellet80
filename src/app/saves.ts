// What the app keeps for each game across launches: its high score and BEST-5 table (SAVE HIGH SCORE) and one game in
// progress (RESUME LEVEL), one per version of Super Pac-Man.
import {
  highTablesEqual, mergeHigh, mergeHighTable, parseHigh, parseHighTable, serializeHighTable, type HighTable,
} from '../highscore.ts';
import { expectedRomCrc, isSnapshotOf } from '../games.ts';
import type { GameKind } from '../machine.ts';
import { SUPERPAC_PROGRAM_CRC } from '../mappy/romset.ts';
import { chipPool, session, settings } from './state.ts';
import { store } from './storage.ts';

/** Per game: the storage keys of its high score, its BEST-5 table (where the game has one) and its saved game.
 *  Existing installs hold their scores and saves under exactly these names, irregular as Pac-Man's are (`high`,
 *  `pac.resume`), so they must stay as they are. */
const KEYS: Record<GameKind, { high: string; save: string; table?: string }> = {
  pacman: { high: 'high', save: 'pac.resume' },
  mspac: { high: 'mspac.high', save: 'mspac.resume' },
  pacplus: { high: 'pacplus.high', save: 'pacplus.resume' },
  superpac: { high: 'superpac.high', save: 'superpac.resume', table: 'superpac.table' },
  pacnpal: { high: 'pacnpal.high', save: 'pacnpal.resume', table: 'pacnpal.table' },
};

/** Super Pac-Man's Midway version keeps its saved game under a key of its own; the Namco version keeps the game's.
 *  The high score stays one for the game: both versions are the same game, with the same scoring and switches. */
const MIDWAY_SAVE = 'superpac.midway.resume';

// ---- SAVE HIGH SCORE (app option): OFF = like the board, whose RAM forgets the high score at power-off and on a
// reset (the stored one is neither read nor written, and stays for when it is ON again); ON = kept per game and put
// back on the board's first attract frame after each reset. The stored value only grows (src/highscore.ts).

export const storedHigh = (kind: GameKind): number => parseHigh(store.get(KEYS[kind].high), kind);

/** The stored BEST-5 table of `kind`, validated; null when missing, damaged, or for a game without one. Super Pac-Man's
 *  Namco and Midway versions share one stored table, as they share their high score. */
export const storedHighTable = (kind: GameKind): HighTable | null => {
  const key = KEYS[kind].table;
  return key ? parseHighTable(store.get(key), kind) : null;
};

/** Store the running board's BEST-5 table, when it has one and someone changed it from the boot factory table. Never
 *  stores the untouched factory table (Super Pac-Man's follows LIVES / BONUS LIFE), and never lowers any rank below the
 *  table already stored. */
export function saveHighTable() {
  const m = session.machine;
  if (!m || !m.settled || !settings.saveHigh || !m.hasCustomTable) return;
  const key = KEYS[m.kind].table;
  if (!key) return;
  const table = m.highTable;
  if (!table) return;
  const prev = storedHighTable(m.kind);
  const next = mergeHighTable(prev, table);
  if (!highTablesEqual(prev, next)) store.set(key, serializeHighTable(next));
}

/** Store the running board's high score (if it beats the stored one) and its BEST-5 table (if changed from boot). Not
 *  the scalar score the program itself starts with (Super Pac-Man's follows its BONUS LIFE and LIVES switches: 30,000,
 *  40,000 or none): nobody scored that, and stored, it would stay on the row after the switches change. */
export function saveHigh() {
  const m = session.machine;
  if (!m || !m.booted || !settings.saveHigh) return;
  const kind = m.kind;
  if (m.high !== m.defaultHigh) store.set(KEYS[kind].high, String(mergeHigh(storedHigh(kind), m.high)));
  saveHighTable();
}

/** RESET HIGH SCORE on the SETTINGS screen: clears both the stored top score and any stored BEST-5 table. */
export function clearStoredHigh(kind: GameKind) {
  store.del(KEYS[kind].high);
  const tableKey = KEYS[kind].table;
  if (tableKey) store.del(tableKey);
}

// ---- RESUME LEVEL (app option): the whole machine (CPU, RAM, latches) as a snapshot, saved on pause / hide / QUIT
// and every few seconds of play, dropped at GAME OVER, so CONT returns to the exact frame. One per game and program
// version, tied to that program image's CRC.

interface SavedGame {
  v: 1;
  rom: number;
  level: number;
  /** The machine's snapshot: its own data, which it checks when CONT restores it. */
  snap: unknown;
  /** Set by RESET HIGH SCORE: the high score in the snapshot no longer counts. */
  noHigh?: true;
}

/** The running game's save, read from storage once per power-on (undefined: not read yet). */
let cache: SavedGame | null | undefined;

const readSave = (key: string) => JSON.parse(store.get(key) ?? 'null') as SavedGame | null;

/** The key of `kind`'s saved game for the program image with this CRC. */
const saveKey = (kind: GameKind, rom: number): string =>
  kind === 'superpac' && rom === SUPERPAC_PROGRAM_CRC.midway ? MIDWAY_SAVE : KEYS[kind].save;

/** Every key a saved game of `kind` is kept under. */
const saveKeys = (kind: GameKind): string[] =>
  kind === 'superpac' ? [KEYS.superpac.save, MIDWAY_SAVE] : [KEYS[kind].save];

/** A save of `kind`'s game in the shape this app writes, at a real level, of a program image `romOk` accepts. */
const validSave = (v: SavedGame | null, kind: GameKind, romOk: (rom: unknown) => boolean): v is SavedGame =>
  !!v && v.v === 1 && romOk(v.rom) && isSnapshotOf(kind, v.snap) && Number.isInteger(v.level) && v.level > 0;

/** The saved game CONT would continue, or null. */
export function savedGame(): SavedGame | null {
  const m = session.machine;
  if (!settings.resume || !m) return null;
  if (cache === undefined) {
    const kind = m.kind;
    try {
      const v = readSave(saveKey(kind, m.romCrc));
      cache = validSave(v, kind, (rom) => rom === m.romCrc) ? v : null;
    } catch {
      cache = null;
    }
  }
  return cache;
}

/** The level of `kind`'s saved game, for the picker (0: none). No board is running there, so the save's program
 *  image is checked against the CRC of the program the game would run (Pac-Man Plus lists none: any CRC passes; a
 *  game with two versions runs the one the settings pick). */
export function savedLevelFor(kind: GameKind): number {
  if (!settings.resume) return 0;
  try {
    const expected = expectedRomCrc(kind, settings, chipPool);
    const v = readSave(saveKey(kind, expected));
    const romOk = (rom: unknown) =>
      expected ? rom === expected : typeof rom === 'number' && Number.isInteger(rom) && rom !== 0;
    return validSave(v, kind, romOk) ? v.level : 0;
  } catch {
    return 0;
  }
}

/** Save the game being played. Only in play proper: the start tune may have no level yet. Not from TEST on until the
 *  board's next boot (session.testSession): even a frame of TEST makes the program reset, Pac & Pal's up to 26
 *  frames later, and until then it still reports the game in play; a snapshot from then would continue into the
 *  self-test. This covers the autosave, pause, QUIT, Back and the page closing alike. */
export function saveGame() {
  const m = session.machine;
  if (!m || !m.playing || !settings.resume || session.testSession) return;
  const save: SavedGame = { v: 1, rom: m.romCrc, level: m.level, snap: m.snapshot() };
  const key = saveKey(m.kind, m.romCrc), json = JSON.stringify(save);
  store.set(key, json);
  // a write that storage refuses (full) is dropped without a word and leaves what was there: the save CONT would
  // use is then whatever is stored (an earlier save of this game, or none), which QUIT must not call this one
  cache = store.get(key) === json ? save : undefined;
}

/** RESET HIGH SCORE: the saved games' snapshots still hold the old high score. Mark each of the game's saves (both
 *  versions' for Super Pac-Man, whose high score is one) so that CONT does not put it back; CONT then counts only
 *  the save's own scores. */
export function dropSavedHigh(kind: GameKind) {
  for (const key of saveKeys(kind)) {
    try {
      const v = readSave(key);
      if (v) store.set(key, JSON.stringify({ ...v, noHigh: true }));
    } catch { /* unreadable: no save CONT would use */ }
  }
  if (cache && session.machine?.kind === kind) cache = { ...cache, noHigh: true };
}

/** Drop the running program's saved game (the game's other version keeps its own). */
export function dropSave() {
  const m = session.machine;
  if (m) store.del(saveKey(m.kind, m.romCrc));
  cache = null;
}

/** Another board was powered on: its save has not been read yet. */
export function forgetSavedGame() {
  cache = undefined;
}
