// A hidden run spread over display frames (src/hidden.ts): each share stops at the batch size, at the frame the
// machine settles on and at the time budget, holds the service switch off, and the shares together run exactly the
// frames a run done in one call runs. A stand-in machine counts its frames, boots on a chosen one and settles a chosen
// number of frames later; a stand-in clock moves only when told.
// Run via `npm test`.
import { HIDDEN_FRAMES, runHidden } from '../src/hidden.ts';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };

/** A machine that boots on frame `bootAt` (1-based; 0: never), settles `settle` frames after that, and spends
 *  `msPerFrame` of the clock on each frame. */
function fake(bootAt: number, hiddenBatch: number, clock: { t: number }, msPerFrame = 0, settle = 0) {
  return {
    hiddenBatch, booted: false, service: true, frames: 0, serviceSeen: [] as boolean[],
    get settled() { return this.booted && this.frames >= bootAt + settle; },
    frame() {
      this.serviceSeen.push(this.service);
      this.frames++;
      clock.t += msPerFrame;
      if (this.frames === bootAt) this.booted = true;
    },
  };
}

// a share runs at most the batch, and the shares add up to the run done in one call
{
  const clock = { t: 0 };
  const m = fake(806, 24, clock);
  const now = () => clock.t;
  let left = HIDDEN_FRAMES, shares = 0;
  const sizes: number[] = [];
  while (left > 0) {
    const before = m.frames;
    left = runHidden(m, left, now, 20);
    sizes.push(m.frames - before);
    shares++;
  }
  check(m.booted && m.frames === 806, `the run stops on the boot frame (${m.frames})`);
  check(sizes.slice(0, -1).every((n) => n === 24) && sizes.at(-1) === 806 - 24 * 33, `24 frames per share, the rest last (${sizes.at(-1)})`);
  check(shares === 34, `806 frames in 34 shares (${shares})`);
  check(m.serviceSeen.every((s) => s === false), 'the service switch is held off on every frame');

  const one = fake(806, Infinity, clock);
  const rest = runHidden(one, HIDDEN_FRAMES, now, 20);
  check(rest === 0 && one.frames === 806, `with no batch limit and a clock that stands still, one call runs the whole run (${one.frames})`);
}

// the time budget ends a share after the frame that crosses it
{
  const clock = { t: 100 };
  const m = fake(806, 24, clock, 7);
  const left = runHidden(m, HIDDEN_FRAMES, () => clock.t, 20);
  check(m.frames === 3 && left === HIDDEN_FRAMES - 3, `7 ms frames, 20 ms budget: 3 frames in the share (${m.frames})`);
  const slow = fake(806, 24, clock, 50);
  runHidden(slow, HIDDEN_FRAMES, () => clock.t, 20);
  check(slow.frames === 1, `a frame longer than the budget still runs, alone (${slow.frames})`);
}

// out of frames before the boot: the run is over, unbooted, as the one-call run gives up at the same frame
{
  const clock = { t: 0 };
  const m = fake(0, 24, clock);
  let left = HIDDEN_FRAMES;
  while (left > 0) left = runHidden(m, left, () => clock.t, 20);
  check(!m.booted && m.frames === HIDDEN_FRAMES, `a program that never boots: ${HIDDEN_FRAMES} frames, then over (${m.frames})`);
}

// a machine that settles two frames after it boots: the run goes on to that frame, in shares and in one call alike
{
  const clock = { t: 0 };
  const m = fake(806, 24, clock, 0, 2);
  let left = HIDDEN_FRAMES;
  while (left > 0) left = runHidden(m, left, () => clock.t, 20);
  check(m.settled && m.frames === 808, `the run stops on the settled frame, two after the boot (${m.frames})`);
  const one = fake(806, Infinity, clock, 0, 2);
  runHidden(one, HIDDEN_FRAMES, () => clock.t, 20);
  check(one.frames === 808, `in one call too (${one.frames})`);
}

// a machine already settled runs nothing
{
  const clock = { t: 0 };
  const m = fake(0, 24, clock);
  m.booted = true;
  check(m.settled && runHidden(m, 50, () => clock.t, 20) === 0 && m.frames === 0,
    'a settled machine: no frame, the run is over');
}

console.log(fails ? `${fails} failures` : 'HIDDEN RUN OK');
process.exit(fails ? 1 : 0);
