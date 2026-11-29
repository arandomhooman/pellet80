// Score arithmetic and score display from the arcade ROM: six BCD digits in three bytes, P1 at
// 0x4E80-0x4E82, P2 at 0x4E84-0x4E86, high score at 0x4E88-0x4E8A. DOM-free.

/** Largest score the six digits hold. */
export const SCORE_MAX = 999990;

/** 0x2A68-0x2A77: the three-byte BCD add drops the carry out of the top byte, so the score wraps: 999,990 + 10 = 0. */
export const addScore = (score: number, points: number): number => (score + points) % 1000000;

/** 0x2A7A-0x2A83: the extra-life test looks at digits 5 and 4 (ten-thousands, thousands) only, compared with the
 *  bonus dip in BCD thousands (10, 15, 20). The flag 0x4E83 / 0x4E87 allows one award per game. */
export const bonusReached = (score: number, bonus: number): boolean =>
  bonus > 0 && Math.floor(score / 1000) % 100 >= bonus / 1000;

/** Where the ROM writes each score: 0x2ABE stores six digit tiles from this video RAM address down, and in the top two
 *  rows a lower address is the next cell to the right. P1 0x43FC (0x2AB5, 0x2AF2), high score 0x43F2 (0x2AAA), P2
 *  0x43E9 (0x2ABB, 0x2AFE). */
export const SCORE_VRAM = { p1: 0x43fc, high: 0x43f2, p2: 0x43e9 } as const;
/** Row-1 column of the first (leftmost) digit at `addr`: row 1 is video RAM 0x3E2-0x3FD, column 29 - (offset - 0x3E0)
 *  (MAME pacman_scan_rows; src/mspac/render.ts screenOffset). P1 cols 1-6, high score 11-16, P2 20-25. */
export const scoreCol = (addr: number): number => 0x3fd - (addr - 0x4000);

/** 0x2ABE / 0x2ACE: the six digit tiles of a score, left to right. Digits are tiles 0x00-0x09 and a blank is 0x40.
 *  Up to `blank` leading zeros print as blanks (0x2AAF / 0x2AA7 / 0x2AEC load bc = 0304: 3 bytes, c = 4, so 0 shows as
 *  "00"); 0x2B07 draws P2 with c = 6 in a one-player game, which blanks a zero score completely. */
export function scoreTiles(n: number, blank = 4): number[] {
  let c = blank;
  const out: number[] = [];
  for (const ch of String(Math.floor(n) % 1000000).padStart(6, '0')) {
    const d = ch.charCodeAt(0) - 48;
    if (d) { c = 0; out.push(d); } else if (c) { c--; out.push(0x40); } else out.push(0);
  }
  return out;
}
