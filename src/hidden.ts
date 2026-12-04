// A hidden run: the board's program run at full speed with nothing shown, up to the first frame worth showing once it
// has booted (Machine.settled), for QUIT's power-on and for a tap that skips the power-on self-test. A run of cheap
// frames is done in one call; a long one is spread over display frames (src/app/cabinet.ts, src/app/frame.ts). This is
// one display frame's share of it, DOM-free so test/hidden.ts can check it.
import type { Machine } from './machine.ts';

/** The most frames a hidden run takes (the programs boot in 298 to 806). */
export const HIDDEN_FRAMES = 1200;

/** Run the next frames of a hidden run that has `left` frames left: at most `m.hiddenBatch` of them, stopping on the
 *  frame the machine settles on, and after the frame on which `budgetMs` of `now()` time has gone by. The service
 *  switch is held off and the other switches stay as they stand, as in a run done in one call. Returns the frames
 *  left; 0 when the run is over (settled, or out of frames). */
export function runHidden(
  m: Pick<Machine, 'settled' | 'frame' | 'hiddenBatch'> & { service: boolean },
  left: number,
  now: () => number,
  budgetMs: number,
): number {
  const t0 = now();
  for (let k = 0; k < m.hiddenBatch && left > 0 && !m.settled; k++) {
    m.service = false;
    m.frame();
    left--;
    if (now() - t0 >= budgetMs) break;
  }
  return m.settled ? 0 : left;
}
