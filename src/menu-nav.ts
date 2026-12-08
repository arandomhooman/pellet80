// Moving a focus through a screen's controls with a D-pad, a stick or the arrow keys, worked out from where the
// controls sit on the screen: up and down from row to row, left and right along a row. src/app/menu.ts measures the
// controls and moves the focus; this part is DOM-free, so test/menu-nav.ts can check it.
import type { Dir } from './input.ts';

const LEFT: Dir = 1, DOWN: Dir = 2, RIGHT: Dir = 3;

/** A control's place on the screen, in CSS px (a DOMRect will do). */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const middle = (b: Box) => (b.top + b.bottom) / 2;

/** Two controls sit side by side: the middle of one lies within the height of the other. */
const sideBySide = (a: Box, b: Box): boolean =>
  (a.top < middle(b) && middle(b) < a.bottom) || (b.top < middle(a) && middle(a) < b.bottom);

/** The controls in rows, as indices into `boxes`: the rows from the top of the screen down, each from left to
 *  right. A control joins the row of the one above it in the list when the two sit side by side. */
export function rowsOf(boxes: readonly Box[]): number[][] {
  const order = boxes.map((_, i) => i).sort((i, j) => middle(boxes[i]) - middle(boxes[j]) || boxes[i].left - boxes[j].left);
  const rows: number[][] = [];
  for (const i of order) {
    const row = rows[rows.length - 1];
    if (row && sideBySide(boxes[row[0]], boxes[i])) row.push(i);
    else rows.push([i]);
  }
  for (const row of rows) row.sort((i, j) => boxes[i].left - boxes[j].left);
  return rows;
}

/** A move of the focus: the control it lands on, and the column up and down keep to from there. */
export interface Move {
  to: number;
  goal: number;
}

/** Where the focus goes from control `from` in direction `dir`. Up and down go to the nearest row above or below
 *  that has a control the focus may land on, to its control in column `goal` (counted from the left, the row's last
 *  when it has fewer), so that a run down the SETTINGS rows stays on the value buttons; null `goal` keeps the column
 *  `from` is in. Left and right go to the next control along the row. Controls that `live` refuses are passed over;
 *  `from` may be one of them (a control disabled or hidden while it had the focus). Null at the edge of the screen,
 *  where the focus stays. */
export function step(
  boxes: readonly Box[], from: number, dir: Dir, goal: number | null, live: (i: number) => boolean = () => true,
): Move | null {
  const rows = rowsOf(boxes);
  const r = rows.findIndex((row) => row.includes(from));
  if (r < 0) return null;
  const row = rows[r], at = row.indexOf(from);
  /** The column of the control at `k` in row `row`: how many controls the focus may land on lie left of it. */
  const column = (k: number) => row.slice(0, k).filter(live).length;
  if (dir === LEFT || dir === RIGHT) {
    const d = dir === RIGHT ? 1 : -1;
    for (let k = at + d; k >= 0 && k < row.length; k += d) {
      if (live(row[k])) return { to: row[k], goal: column(k) };
    }
    return null;
  }
  const col = goal ?? column(at);
  const d = dir === DOWN ? 1 : -1;
  for (let k = r + d; k >= 0 && k < rows.length; k += d) {
    const targets = rows[k].filter(live);
    if (targets.length) return { to: targets[Math.min(col, targets.length - 1)], goal: col };
  }
  return null;
}

/** The control nearest to point (x, y), by the distance to its middle; the first of equals. -1 when there is
 *  none. */
export function nearest(boxes: readonly Box[], x: number, y: number): number {
  let best = -1, bestD = Infinity;
  boxes.forEach((b, i) => {
    const d = Math.hypot((b.left + b.right) / 2 - x, middle(b) - y);
    if (d < bestD) {
      best = i;
      bestD = d;
    }
  });
  return best;
}

/** A held direction steps again after `delay` ms, then every `rate` ms, until it is let go. One step per call at
 *  most: after a stalled frame the steps go on from then rather than catch up. */
export class HoldRepeat {
  readonly delay: number;
  readonly rate: number;
  private next = Infinity;

  constructor(delay = 400, rate = 120) {
    this.delay = delay;
    this.rate = rate;
  }

  /** The direction was pressed at `now`; its first step is the caller's. */
  press(now: number) {
    this.next = now + this.delay;
  }

  release() {
    this.next = Infinity;
  }

  /** The direction is still held at `now`: true when it steps again. */
  due(now: number): boolean {
    if (now < this.next) return false;
    this.next += this.rate;
    if (this.next <= now) this.next = now + this.rate;
    return true;
  }
}
