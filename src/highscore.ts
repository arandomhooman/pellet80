// SAVE HIGH SCORE (app option): how the stored high score is read, written and combined with a RESUME LEVEL save.
// DOM-free (test/ui.ts checks it).
import type { GameKind } from './machine.ts';

/** Largest score each game's score digits hold (scores end in 0): six digits on the Pac-Man board, seven on the
 *  Super Pac-Man board. A stored high score above it is damaged. */
export const SCORE_MAX: Record<GameKind, number> = {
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
