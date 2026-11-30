// Scores as the arcade ROM keeps and shows them: six BCD digits in three bytes, P1 at 0x4E80-0x4E82, P2 at
// 0x4E84-0x4E86, high score at 0x4E88-0x4E8A. DOM-free.
//
// The ROM's own score routines, for reference:
//   0x2A68-0x2A77  the three-byte BCD add. It drops the carry out of the top byte, so the score wraps:
//                  999,990 + 10 = 0.
//   0x2A7A-0x2A83  the extra-life test. It looks at digits 5 and 4 (ten-thousands, thousands) only, compared with
//                  the bonus DIP in BCD thousands (10, 15, 20). The flag 0x4E83 / 0x4E87 allows one award per game.
//   0x2ABE         stores a score's six digit tiles from a video RAM address down; in the top two rows a lower
//                  address is the next cell to the right. P1 from 0x43FC, high score from 0x43F2, P2 from 0x43E9.

/** Largest score the six digits hold. */
export const SCORE_MAX = 999990;

/** 0x2ABE / 0x2ACE: the six digit tiles of a score, left to right. Digits are tiles 0x00-0x09 and a blank is 0x40.
 *  Up to `blank` leading zeros print as blanks (0x2AAF / 0x2AA7 / 0x2AEC load bc = 0304: 3 bytes, c = 4, so 0 shows as
 *  "00"); 0x2B07 draws P2 with c = 6 in a one-player game, which blanks a zero score completely. */
export function scoreTiles(n: number, blank = 4): number[] {
  let c = blank;
  const out: number[] = [];
  for (const ch of String(Math.floor(n) % 1000000).padStart(6, '0')) {
    const d = ch.charCodeAt(0) - 48;
    if (d) {
      c = 0;
      out.push(d);
    } else if (c) {
      c--;
      out.push(0x40);
    } else {
      out.push(0);
    }
  }
  return out;
}
