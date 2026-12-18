// SAVE HIGH SCORE (app option): how the stored high score and BEST-5 table are read, checked, written and combined
// with a RESUME LEVEL save. DOM-free (test/ui.ts and test/highscore.ts check it).
import type { GameKind } from './machine.ts';

/** Largest score each game's score digits hold (scores end in 0): six digits on the Pac-Man board, seven on the
 *  Super Pac-Man board. A stored high score above it is damaged. */
export const SCORE_MAX: Record<GameKind, number> = {
  jrpacman: 999990,
  pacman: 999990, mspac: 999990, pacplus: 999990, superpac: 9999990, pacnpal: 9999990,
};

/** The stored text as `kind`'s high score (0 when missing or damaged). */
export const parseHigh = (text: string | null, kind: GameKind): number => {
  const n = Math.floor(Number(text) || 0);
  return n >= 0 && n <= SCORE_MAX[kind] ? n : 0;
};
/** What to store: the stored high score only ever grows, so turning SAVE HIGH SCORE back ON after a session with it OFF
 *  never lowers it. */
export const mergeHigh = (stored: number, current: number): number => Math.max(stored, current);
/** The high score a RESUME LEVEL save continues with. ON: the larger of the current and the saved one. OFF: the save's
 *  high score is not brought back (the board forgets it at power-off); only the save's own scores count, since the
 *  program keeps the high score at least as large as every score. */
export function resumeHigh(
  saveHigh: boolean,
  current: number,
  save: { high: number; scores: readonly number[] },
): number {
  return saveHigh ? Math.max(current, save.high) : Math.max(current, ...save.scores);
}

// ---- BEST-5 high-score table (Super Pac-Man and Pac & Pal)

/** Number of entries in a BEST-5 table. */
export const HIGH_TABLE_ENTRIES = 5;

/** One row of a BEST-5 table: score (a multiple of 10), stage / round (0-99; 0 on factory rows), and three initials
 *  (uppercase A-Z, space or dot). */
export interface HighEntry {
  readonly score: number;
  readonly stage: number;
  readonly name: string;
}
/** A valid BEST-5 table: five entries in non-increasing score order. */
export type HighTable = readonly HighEntry[];

/** Games whose program keeps an in-RAM BEST-5 table with initials. */
export const hasHighTable = (kind: GameKind): boolean => kind === 'superpac' || kind === 'pacnpal';

/** The characters both Super Pac-Man and Pac & Pal can display in a table name: A-Z, space (unentered slot or Pac &
 *  Pal blank) and dot. */
const VALID_NAME = /^[A-Z .]{3}$/;

/** Check and normalize a parsed BEST-5 table for `kind`; null when the game has no table or any entry is damaged.
 *  Scores must be multiples of 10 within SCORE_MAX and non-increasing (ties are allowed: the factory tables start with
 *  five equal scores), stages 0-99 (two BCD digits), and names three characters from A-Z, space and dot. */
export function validateHighTable(raw: unknown, kind: GameKind): HighTable | null {
  if (!hasHighTable(kind) || !Array.isArray(raw) || raw.length !== HIGH_TABLE_ENTRIES) return null;
  const max = SCORE_MAX[kind];
  const entries: HighEntry[] = [];
  let prevScore = max;
  for (let i = 0; i < HIGH_TABLE_ENTRIES; i++) {
    const item = raw[i] as Record<string, unknown> | null | undefined;
    if (!item || typeof item !== 'object') return null;
    const { score, stage, name } = item;
    if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > max || score % 10 !== 0) {
      return null;
    }
    if (score > prevScore) return null;
    if (typeof stage !== 'number' || !Number.isInteger(stage) || stage < 0 || stage > 99) return null;
    if (typeof name !== 'string' || !VALID_NAME.test(name)) return null;
    entries.push({ score: score === 0 ? 0 : score, stage: stage === 0 ? 0 : stage, name });
    prevScore = score;
  }
  return entries;
}

/** Parse a stored JSON BEST-5 table for `kind`, returning null when missing or damaged. */
export function parseHighTable(text: string | null, kind: GameKind): HighTable | null {
  if (!text) return null;
  try {
    return validateHighTable(JSON.parse(text), kind);
  } catch {
    return null;
  }
}

/** Serialize a BEST-5 table to JSON for storage (five plain { score, stage, name } records). */
export function serializeHighTable(table: HighTable): string {
  return JSON.stringify(table.map(({ score, stage, name }) => ({ score, stage, name })));
}

/** True when two tables hold the exact same five entries. */
export function highTablesEqual(a: HighTable | null, b: HighTable | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].score !== b[i].score || a[i].stage !== b[i].stage || a[i].name !== b[i].name) return false;
  }
  return true;
}

/** What to store when SAVE HIGH SCORE is ON: keep `current` unless it would lower any rank's score below the table
 *  already stored (as when SAVE HIGH SCORE is turned back ON after a session with it OFF). */
export function mergeHighTable(stored: HighTable | null, current: HighTable): HighTable {
  if (!stored) return current;
  for (let i = 0; i < HIGH_TABLE_ENTRIES; i++) {
    if (current[i].score < stored[i].score) return stored;
  }
  return current;
}

/** What the SETTINGS HIGH SCORE row shows and whether RESET has anything to clear. `live` is true when a stored or
 *  running score beats `fresh` (the board's boot default), or when a custom BEST-5 table is stored or live on the
 *  board (even when the top score equals `fresh`). `score` is the number beside RESET while `live`, or `fresh` while
 *  not `live`. */
export function highRowState(s: {
  fresh: number;
  stored: number;
  storedTable: HighTable | null;
  booted: boolean;
  running: number;
  hasCustomTable: boolean;
}): { live: boolean; score: number } {
  const best = Math.max(s.stored, s.storedTable?.[0]?.score ?? 0, s.booted ? s.running : 0);
  const live = best > s.fresh || !!s.storedTable || s.hasCustomTable;
  return { live, score: live ? best : s.fresh };
}
