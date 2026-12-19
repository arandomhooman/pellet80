// When display frames run, and how many video frames of the board each one owes. The loop stops by itself when
// there is nothing to run or redraw (picker or SETTINGS open, app hidden, paused with a fresh picture), so an idle
// app costs nothing; whoever changes that calls ensureLoop().
//
// What a frame does lives in src/app/frame.ts and is handed in by main.ts. That keeps this module below the layout
// and bar code, which ask for frames and are in turn used by the frame.
import type { Machine } from '../machine.ts';
import { overlayOpen } from './dom.ts';
import { session } from './state.ts';

export interface FrameWork {
  /** Run the board for one video frame, and act on what happened in it. */
  step(m: Machine): void;
  /** Run this display frame's share of a hidden run (session.hiddenLeft), instead of the board's own frames. */
  hidden(m: Machine): void;
  /** Once per display frame, after the steps it owed (none while paused): bring the page up to date. */
  present(m: Machine, now: number): void;
}

let work: FrameWork = { step() {}, hidden() {}, present() {} };
/** Board time owed, in ms. */
let acc = 0;
let last = performance.now();
let rafId = 0;

export function setFrameWork(w: FrameWork) {
  work = w;
}

const needsFrame = (): boolean =>
  !document.hidden && !overlayOpen() && !!session.machine &&
  (!session.paused || session.dirty);

/** Start the loop if it stands still and there is something to run or redraw. */
export function ensureLoop() {
  if (!rafId && needsFrame()) {
    last = performance.now();
    rafId = requestAnimationFrame(displayFrame);
  }
}

/** Forget the time that passed while the board stood still (hidden, SETTINGS, a skipped self-test, power-on), so it
 *  is not made up for in a burst of frames. */
export function restartClock() {
  acc = 0;
  last = performance.now();
}

/** One display frame: run the board for the video frames that have elapsed, then let the page catch up. A long gap
 *  counts as 250 ms at most. The frame may already have queued the next one (a layout change calls ensureLoop()). */
function displayFrame(now: number) {
  rafId = 0;
  try {
    const dt = Math.min(250, Math.max(0, now - last));
    last = now;
    const m = session.machine;
    if (overlayOpen() || !m || document.hidden) {
      acc = 0;
      return;
    }
    if (session.paused) {
      acc = 0;
    } else if (session.hiddenLeft > 0) {
      acc = 0;
      work.hidden(m);
    } else {
      acc += dt;
      while (acc >= m.frameMs && !session.paused && !session.hiddenLeft) {
        acc -= m.frameMs;
        work.step(m);
      }
    }
    work.present(m, now);
  } finally {
    if (!rafId && needsFrame()) rafId = requestAnimationFrame(displayFrame);
  }
}
