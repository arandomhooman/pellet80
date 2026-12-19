// What the app keeps for each game across launches: its high score and BEST-5 table (SAVE HIGH SCORE) and one game in
// progress (RESUME LEVEL), one per version of Super Pac-Man.
import {
  highTablesEqual, mergeHigh, mergeHighTable, parseHigh, parseHighTable, serializeHighTable, type HighTable,
} from '../highscore.ts';
import { mergeBackup, readBackup, BACKUP_TEXT, type BackupContents } from '../backup.ts';
import { expectedRomCrc, isSnapshotOf } from '../games.ts';
import { ALL_GAMES, type GameKind, type Machine } from '../machine.ts';
import { SUPERPAC_PROGRAM_CRC } from '../mappy/romset.ts';
import { applyStoredSettings, savedSwitches } from '../settings.ts';
import { chipPool, session, settings } from './state.ts';
import { store, writeBatch, type ScoreStore } from './storage.ts';

/** Per game: the storage keys of its high score, its BEST-5 table (where the game has one) and its saved game.
 *  Existing installs hold their scores and saves under exactly these names, irregular as Pac-Man's are (`high`,
 *  `pac.resume`), so they must stay as they are. */
const KEYS: Record<GameKind, { high: string; save: string; table?: string }> = {
  pacman: { high: 'high', save: 'pac.resume' },
  mspac: { high: 'mspac.high', save: 'mspac.resume' },
  pacplus: { high: 'pacplus.high', save: 'pacplus.resume' },
  jrpacman: { high: 'jrpacman.high', save: 'jrpacman.resume' },
  superpac: { high: 'superpac.high', save: 'superpac.resume', table: 'superpac.table' },
  pacnpal: { high: 'pacnpal.high', save: 'pacnpal.resume', table: 'pacnpal.table' },
};

/** Super Pac-Man's Midway version keeps its saved game under a key of its own; the Namco version keeps the game's.
 *  The high score stays one for the game: both versions are the same game, with the same scoring and switches. */
const MIDWAY_SAVE = 'superpac.midway.resume';

// ---- SAVE HIGH SCORE (app option): OFF = like the board, whose RAM forgets the high score at power-off and on a
// reset (the stored one is neither read nor written, and stays for when it is ON again); ON = kept per game and put
// back on the board's first attract frame after each reset. The stored value only grows (src/highscore.ts).

export const storedHigh = (kind: GameKind, db: ScoreStore = store): number => parseHigh(db.get(KEYS[kind].high), kind);

// A personal record comes from actual play, even below a cabinet's factory threshold.
const bestKey = (kind: GameKind) => kind + '.best';
export const personalBest = (kind: GameKind, db: ScoreStore = store) => parseHigh(db.get(bestKey(kind)), kind);
const pendingBest = new Map<GameKind, number>();

/** Sample during play, before the ROM clears the scores at GAME OVER. No storage I/O per frame. */
export function observeScores(m: Machine) {
  if (!settings.saveHigh || session.testSession || !m.playing) return;
  // Pac & Pal leaves the previous game's P2 score in RAM until P2 gets a turn.
  const n = m.scores[m.player];
  if (n > (pendingBest.get(m.kind) ?? 0)) pendingBest.set(m.kind, n);
}

function stageBest(kind: GameKind, db: ScoreStore) {
  const n = pendingBest.get(kind);
  if (!n) return;
  if (n > personalBest(kind, db)) db.set(bestKey(kind), String(n));
}

/** The stored BEST-5 table of `kind`, validated; null when missing, damaged, or for a game without one. Super Pac-Man's
 *  Namco and Midway versions share one stored table, as they share their high score. */
export const storedHighTable = (kind: GameKind, db: ScoreStore = store): HighTable | null => {
  const key = KEYS[kind].table;
  return key ? parseHighTable(db.get(key), kind) : null;
};

/** Store the running board's BEST-5 table, when it has one and someone changed it from the boot factory table. Never
 *  stores the untouched factory table (Super Pac-Man's follows LIVES / BONUS LIFE), and never lowers any rank below the
 *  table already stored. */
function saveHighTable(db: ScoreStore) {
  const m = session.machine;
  if (!m || !m.settled || session.testSession || m.inNameEntry || !settings.saveHigh || !m.hasCustomTable) return;
  const key = KEYS[m.kind].table;
  if (!key) return;
  const table = m.highTable;
  if (!table) return;
  const prev = storedHighTable(m.kind, db);
  const next = mergeHighTable(prev, table);
  if (!highTablesEqual(prev, next)) db.set(key, serializeHighTable(next));
}

/** Store the running board's high score (if it beats the stored one) and its BEST-5 table (if changed from boot). Not
 *  the scalar score the program itself starts with (Super Pac-Man's follows its BONUS LIFE and LIVES switches: 30,000,
 *  40,000 or none): nobody scored that, and stored, it would stay on the row after the switches change. */
function stageHigh(db: ScoreStore) {
  const m = session.machine;
  if (!m || !settings.saveHigh) return;
  const kind = m.kind;
  stageBest(kind, db);
  if (!m.booted) return;
  if (m.high !== m.defaultHigh) db.set(KEYS[kind].high, String(mergeHigh(storedHigh(kind, db), m.high)));
  saveHighTable(db);
}

/** A failed read cannot be treated as a zero score. Keep pending points for the next save on failure. */
export function saveHigh() {
  const m = session.machine;
  if (m && settings.saveHigh && writeBatch(stageHigh) === 'saved') pendingBest.delete(m.kind);
}

/** RESET HIGH SCORE on the SETTINGS screen: clears both the stored top score and any stored BEST-5 table. */
export function clearStoredHigh(kind: GameKind) {
  pendingBest.delete(kind);
  store.del(bestKey(kind));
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
  switches?: ReturnType<typeof savedSwitches>;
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
export function savedLevelFor(kind: GameKind, version?: 'namco' | 'midway'): number {
  if (!settings.resume) return 0;
  try {
    const expected = kind === 'superpac' && version
      ? SUPERPAC_PROGRAM_CRC[version] : expectedRomCrc(kind, settings, chipPool);
    const v = readSave(saveKey(kind, expected));
    const romOk = (rom: unknown) =>
      expected ? rom === expected : typeof rom === 'number' && Number.isInteger(rom) && rom !== 0;
    return validSave(v, kind, romOk) ? v.level : 0;
  } catch {
    return 0;
  }
}

/** True only if storage has this exact frame. A first start tune may have no level yet, but Pac & Pal can save
 *  the handoff to the next player. Not from TEST on until the
 *  board's next boot (session.testSession): even a frame of TEST makes the program reset, Pac & Pal's up to 26
 *  frames later, and until then it still reports the game in play; a snapshot from then would continue into the
 *  self-test. This covers the autosave, pause, QUIT, Back and the page closing alike. */
export function saveGame(): boolean {
  const m = session.machine;
  if (m && settings.saveHigh && pendingBest.has(m.kind)) {
    if (writeBatch(db => stageBest(m.kind, db)) === 'saved') pendingBest.delete(m.kind);
  }
  if (!m || !(m.playing || m.startingTurn) || !settings.resume || session.testSession) return false;
  const save: SavedGame = {
    v: 1, rom: m.romCrc, level: m.level, snap: m.snapshot(), switches: savedSwitches(m.kind, session.latched),
  };
  const key = saveKey(m.kind, m.romCrc), json = JSON.stringify(save);
  store.set(key, json);
  // a write that storage refuses (full) is dropped without a word and leaves what was there: the save CONT would
  // use is then whatever is stored (an earlier save of this game, or none), which QUIT must not call this one
  cache = store.get(key) === json ? save : undefined;
  return cache !== undefined;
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

// ---- BACKUP (src/backup.ts): the stored values a backup holds, read for EXPORT and written by IMPORT. The saved
// games stay out of it.

/** src/settings.ts stores the settings under 'pellet80.settings': storage.ts's prefix and this key. */
const SETTINGS_KEY = 'settings';

/** Read the saved PAD preference for export. Only a missing setting may use the default. */
function storedSettings(db: ScoreStore): Record<string, unknown> | null {
  const v: unknown = JSON.parse(db.get(SETTINGS_KEY) ?? 'null');
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

/** The stored top scores (0: none) and BEST-5 tables of every game. */
function storedScores(db: ScoreStore = store) {
  const highScores: Partial<Record<GameKind, number>> = {};
  const highTables: Partial<Record<GameKind, HighTable>> = {};
  for (const kind of ALL_GAMES) {
    highScores[kind] = storedHigh(kind, db);
    const table = storedHighTable(kind, db);
    if (table) highTables[kind] = table;
  }
  return { highScores, highTables };
}

/** What EXPORT writes: each game's stored top score and BEST-5 table, the running board's stored first (saveHigh),
 *  and the settings as they stand. PAD's padExplicit flag goes as stored, so that IMPORT reads PAD as a launch would
 *  have: with no settings stored yet, PAD is still the screen size's default. */
export function backupContents(): BackupContents {
  // A missing key is fine. A failed read or score flush must stop export before we offer a partial file.
  let contents: BackupContents | undefined;
  const result = writeBatch(db => {
    stageHigh(db);
    contents = collectBackup(db);
  });
  if (result !== 'saved' || !contents) throw new Error('Could not read or save all records');
  if (session.machine && settings.saveHigh) pendingBest.delete(session.machine.kind);
  return contents;
}

function collectBackup(db: ScoreStore): BackupContents {
  const raw = storedSettings(db);
  const pad = raw === null ? { padExplicit: false }
    : typeof raw.padExplicit === 'boolean' ? { padExplicit: raw.padExplicit } : {};
  const personalBests: Partial<Record<GameKind, number>> = {};
  for (const kind of ALL_GAMES) {
    const best = personalBest(kind, db);
    if (best) personalBests[kind] = best;
  }
  return { ...storedScores(db), personalBests, settings: { ...settings, ...pad } };
}

export type BackupImport = { ok: true; keptHigher: boolean } | { ok: false; message: string };

/** Merge the live board and the backup in one batch. Keep the running settings until all writes succeed. */
export function importBackup(text: string): BackupImport {
  const read = readBackup(text);
  if (!read.ok) return read;
  const file = read.contents;
  let keptHigher = false;
  const result = writeBatch(db => {
    db.set(SETTINGS_KEY, JSON.stringify(file.settings));
    stageHigh(db);
    const merge = mergeBackup(storedScores(db), file);
    keptHigher = merge.keptHigher;
    for (const kind of ALL_GAMES) {
      const high = merge.highScores[kind];
      if (high !== undefined) db.set(KEYS[kind].high, String(high));
      const table = merge.highTables[kind], tableKey = KEYS[kind].table;
      if (table && tableKey) db.set(tableKey, serializeHighTable(table));
      // Current exports omit zeros. Legacy files have no personalBests section at all.
      if (file.personalBests) {
        const best = file.personalBests[kind] ?? 0;
        const current = personalBest(kind, db);
        if (best > current) db.set(bestKey(kind), String(best));
        if (best < current) keptHigher = true;
      }
    }
  });
  if (result !== 'saved') {
    return { ok: false, message: result === 'failed' ? BACKUP_TEXT.storeFailed : BACKUP_TEXT.partial };
  }
  if (session.machine && settings.saveHigh) pendingBest.delete(session.machine.kind);
  Object.assign(settings, applyStoredSettings(file.settings));
  return { ok: true, keptHigher };
}
