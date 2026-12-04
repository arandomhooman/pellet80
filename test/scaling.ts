// SCALING WHOLE NUMBER's math (src/scaling.ts): k, the canvas's sizes and the snap onto a device pixel, checked against
// how Chrome lays boxes out (in steps of 1/64 device pixel, the rest dropped or rounded). Run via `npm test`. The
// browser's own result is measured on screenshots by test/e2e/scaling.mjs.
import { LAYOUT_SLACK, snapOffset, wholeScale, wholeSize } from '../src/scaling.ts';
import { SCREEN_H, SCREEN_W } from '../src/machine.ts';

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
declare const process: { exit(c: number): void };

/** A length in CSS pixels as Chrome lays it out at `dpr`, in device pixels: the CSS length kept as a 32-bit float,
 *  times the zoom, in whole 1/64ths with the rest dropped (or rounded). */
const f = Math.fround;
const laid = (css: number, dpr: number, round = false) =>
  (round ? Math.round : Math.floor)(f(f(css) * f(dpr)) * 64) / 64;

const DPRS = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.625, 2.75, 3, 3.5, 4];

// ---- k: the largest whole number of device pixels per game pixel inside FIT's box, 1 at least
check(wholeScale(412, 529, 2.625) === 4, `a 412 x 529 CSS px box at 2.625: k 4 (${wholeScale(412, 529, 2.625)})`);
check(wholeScale(SCREEN_W, SCREEN_H, 3) === 3, 'the picture at 1 CSS px per game pixel, at 3: k 3');
check(wholeScale(SCREEN_W - 1, SCREEN_H, 1) === 1 && wholeScale(10, 10, 1) === 1, 'too small for 1: still 1');
check(wholeScale(SCREEN_W * 2, SCREEN_H * 5, 1) === 2 && wholeScale(SCREEN_W * 5, SCREEN_H * 2, 1) === 2,
  'the tighter side decides');
check(wholeScale((SCREEN_W * 4) / 2.625, (SCREEN_H * 4) / 2.625, 2.625) === 4,
  'exactly 4 device pixels per game pixel is 4, not 3 (no rounding loss)');
for (const dpr of DPRS) {
  for (const [w, h] of [[360, 640], [412, 600], [915, 412], [1280, 800], [300, 380]]) {
    const k = wholeScale(w, h, dpr);
    check(k >= 1 && (k === 1 || (SCREEN_W * k <= w * dpr + 1e-6 && SCREEN_H * k <= h * dpr + 1e-6)) &&
      (SCREEN_W * (k + 1) > w * dpr || SCREEN_H * (k + 1) > h * dpr),
    `${w} x ${h} at ${dpr}: k ${k} is the largest that fits`);
  }
}

// ---- the sizes: the backing store is exactly 224k x 288k, and the CSS size lays out at exactly that many device
// pixels, whether Chrome drops or rounds the part below 1/64
for (const dpr of DPRS) {
  for (let k = 1; k <= 8; k++) {
    const s = wholeSize(k, dpr);
    check(s.w === SCREEN_W * k && s.h === SCREEN_H * k, `k ${k}: backing ${s.w} x ${s.h}`);
    check(laid(s.cssW, dpr) === s.w && laid(s.cssH, dpr) === s.h && laid(s.cssW, dpr, true) === s.w &&
      laid(s.cssH, dpr, true) === s.h,
    `k ${k} at ${dpr}: ${s.cssW} x ${s.cssH} CSS px lay out at ${laid(s.cssW, dpr)} x ${laid(s.cssH, dpr)} device px`);
  }
}
// in this model some sizes asked for without the slack come out a step short (288 x 7 at 2.75: 2015.984 device px);
// Chrome 158 itself measured exact there (test/e2e/scaling.mjs), so the slack is a margin
check(laid((SCREEN_H * 7) / 2.75, 2.75) < SCREEN_H * 7,
  'the model can fall a step short without the slack, so the check above means something');
check(LAYOUT_SLACK > 0 && LAYOUT_SLACK < 1 / 128, 'the slack is below half a layout step');

// ---- the snap: an edge anywhere lands on a whole device pixel. The move is a length of its own (#stage's left or
// top), laid out in whole 1/64ths with the rest dropped toward zero (what Chrome 158 does, for a move left or up too)
// or rounded, and added to the edge's own laid-out place
const movedBy = (css: number, dpr: number, round: boolean) =>
  (round ? Math.round : Math.trunc)(f(f(css) * f(dpr)) * 64) / 64;
let movesBack = 0;
for (const dpr of [...DPRS, 2.55]) {
  for (let t = 0; t < 400; t++) {
    const at = laid((t * 7.37) % 900 / dpr + t / 997, dpr);   // a laid-out edge, in device px
    const move = snapOffset(at / dpr, dpr);
    if (move < 0) movesBack++;
    const moved = at + movedBy(move, dpr, false), moved2 = at + movedBy(move, dpr, true);
    if (!Number.isInteger(moved) || !Number.isInteger(moved2) || Math.abs(moved - at) > 0.5 + 1 / 64) {
      check(false, `an edge at ${at} device px at ${dpr} lands on ${moved} / ${moved2} device px`);
      break;
    }
  }
}
check(movesBack > 1000, `moves left or up are among the cases (${movesBack})`);
// the case measured in Chrome 158: 412 x 915 CSS px at 2.55, the picture's corner at 77.499998 device px
check(Math.abs(77.499998 + movedBy(snapOffset(77.499998 / 2.55, 2.55), 2.55, false) - 77) < 1e-5,
  'a corner just under half a device pixel moves back onto the pixel, not a step short of it');
check(Math.abs(snapOffset(0, 2.625) * 2.625) < 1 / 64, 'an edge already on a device pixel stays there');

console.log(fails ? `${fails} failures` : 'SCALING OK');
process.exit(fails ? 1 : 0);
