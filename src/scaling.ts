// SCALING: WHOLE NUMBER (src/settings.ts). Every game pixel becomes an exact k x k block of device pixels: the canvas's
// backing store is the picture at k times its size, shown at exactly that many device pixels, starting on a device
// pixel. A canvas drawn at any other size or position is resampled by the browser, and its pixels come out uneven
// again. The math is here, DOM-free (test/scaling.ts); src/app/layout.ts applies it.
import { SCREEN_H, SCREEN_W } from './machine.ts';

/** A device pixel's 1/256, asked for on top of each size and offset. Chrome lays out in 1/64 device pixel steps from
 *  a CSS length it keeps as a 32-bit float, so a size like 224k / 2.625 CSS px can land a step short of 224k device px
 *  (a picture drawn a column short), or a step long. With this much more it lands on the whole number whether the
 *  step is taken down or to the nearest (test/scaling.ts). Chrome 158 measured exact without it in the cases of
 *  test/e2e/scaling.mjs, so it is a margin, not a fix of something seen. */
export const LAYOUT_SLACK = 1 / 256;

/** The largest whole k with the picture at k device pixels per game pixel inside a box of `cssW` x `cssH` CSS pixels
 *  (where the picture goes with FIT), at `dpr` device pixels per CSS pixel; 1 at least. */
export function wholeScale(cssW: number, cssH: number, dpr: number): number {
  const fit = Math.min((cssW * dpr) / SCREEN_W, (cssH * dpr) / SCREEN_H);
  return Math.max(1, Math.floor(fit + 1e-6));
}

/** The canvas's backing size, and the CSS size that shows it at exactly that many device pixels. */
export function wholeSize(k: number, dpr: number): { w: number; h: number; cssW: number; cssH: number } {
  const w = SCREEN_W * k, h = SCREEN_H * k;
  return { w, h, cssW: (w + LAYOUT_SLACK) / dpr, cssH: (h + LAYOUT_SLACK) / dpr };
}

/** How far (CSS pixels) to move a box whose edge lies at `css` CSS pixels so that it lies on the nearest device pixel.
 *  The move is a length of its own (`left` / `top`), and Chrome drops what is below a layout step toward zero, for a
 *  move left or up too: so the slack goes on away from zero. Added to a move left it left the box a step (1/64 device
 *  pixel) short of the pixel (measured in Chrome 158 at 412 x 915 CSS px, 2.55). */
export function snapOffset(css: number, dpr: number): number {
  const dev = css * dpr;
  const move = Math.round(dev) - dev;
  return (move + (move < 0 ? -LAYOUT_SLACK : LAYOUT_SLACK)) / dpr;
}
