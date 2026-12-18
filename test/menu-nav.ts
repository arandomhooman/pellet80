// Moving the focus through a screen with a gamepad or the arrow keys (src/menu-nav.ts): the rows the controls form,
// the step up, down, left and right, the control nearest a point and the held-direction repeat. And the gamepad
// polling (src/input.ts: PadPoller): the same events as before for the same frames, plus the new ones.
// Run via `npm test`.
import { HoldRepeat, nearest, rowsOf, step, type Box } from '../src/menu-nav.ts';
import { PadPoller, readGamepad, type Dir, type GamepadHandlers, type GamepadLike } from '../src/input.ts';

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
declare const process: { exit(c: number): void };

const UP: Dir = 0, LEFT: Dir = 1, DOWN: Dir = 2, RIGHT: Dir = 3;
const box = (left: number, top: number, w: number, h: number): Box => ({ left, top, right: left + w, bottom: top + h });

// ---- a SETTINGS screen: rows of a "?" after a label of any length and a value button at the right edge, a row
// whose value is locked, a full-width button, and two buttons side by side
{
  const b: Box[] = [
    box(120, 40, 40, 40), box(300, 38, 140, 44),   // 0 ?  1 value
    box(60, 100, 40, 40), box(300, 98, 140, 44),   // 2 ?  3 value (short label: the ? sits further left)
    box(200, 160, 40, 40),                         // 4 ?  (the value is locked: not a control)
    box(90, 220, 40, 40), box(300, 218, 140, 44),  // 5 ?  6 value
    box(16, 290, 424, 48),                         // 7 RESTART TO APPLY, full width
    box(16, 360, 208, 48), box(232, 360, 208, 48), // 8 EXPORT  9 IMPORT
    box(16, 430, 424, 48),                         // 10 DONE
  ];
  const rows = rowsOf(b);
  check(JSON.stringify(rows) === '[[0,1],[2,3],[4],[5,6],[7],[8,9],[10]]', `rows of SETTINGS: ${JSON.stringify(rows)}`);
  // down from a value stays on the values, whatever the ? positions; a row with one control is passed through and
  // the column comes back after it
  const walk = (from: number, dirs: Dir[]) => {
    const seen: number[] = [];
    let at = from, goal: number | null = null;
    for (const d of dirs) {
      const m = step(b, at, d, goal);
      if (!m) { seen.push(-1); continue; }
      at = m.to; goal = m.goal;
      seen.push(at);
    }
    return seen.join(',');
  };
  check(walk(1, [DOWN, DOWN, DOWN, DOWN, DOWN, DOWN, DOWN]) === '3,4,6,7,9,10,-1',
    `down the value column: ${walk(1, [DOWN, DOWN, DOWN, DOWN, DOWN, DOWN, DOWN])}`);
  check(walk(0, [DOWN, DOWN, DOWN]) === '2,4,5', `down the ? column: ${walk(0, [DOWN, DOWN, DOWN])}`);
  check(walk(10, [UP, UP, UP, UP, UP, UP, UP]) === '8,7,5,4,2,0,-1', `up from DONE: ${walk(10, [UP, UP, UP, UP, UP, UP, UP])}`);
  check(walk(2, [RIGHT, RIGHT, LEFT, LEFT]) === '3,-1,2,-1', `left and right along a row: ${walk(2, [RIGHT, RIGHT, LEFT, LEFT])}`);
  check(walk(9, [UP, DOWN]) === '7,9', `from IMPORT up to the wide button and back keeps the column: ${walk(9, [UP, DOWN])}`);
  check(walk(0, [UP, LEFT]) === '-1,-1', 'the top and the left edge stop the focus');
  // a control that was disabled while focused: moved from, never landed on
  const live = (i: number) => i !== 3;
  check(step(b, 3, DOWN, null, live)?.to === 4 && step(b, 3, UP, null, live)?.to === 1 &&
    step(b, 3, LEFT, null, live)?.to === 2, 'moving from a dead control');
  check(step(b, 1, DOWN, null, live)?.to === 2, 'a dead control is passed over (the row keeps its live one)');
  check(step(b, 99, DOWN, null) === null, 'an unknown control goes nowhere');
}

// ---- the picker on a short landscape screen: five cards in rows of three, centred, then IMPORT, ? and ROMS
{
  const b: Box[] = [
    box(20, 60, 240, 54), box(270, 60, 240, 54), box(520, 60, 240, 54),   // 0 PAC 1 MS 2 PLUS
    box(145, 124, 240, 54), box(395, 124, 240, 54),                      // 3 SUPER 4 PAL
    box(140, 190, 380, 48), box(528, 190, 48, 48), box(584, 190, 56, 48), // 5 IMPORT 6 ? 7 ROMS
  ];
  check(JSON.stringify(rowsOf(b)) === '[[0,1,2],[3,4],[5,6,7]]', `rows of the picker: ${JSON.stringify(rowsOf(b))}`);
  check(step(b, 2, DOWN, null)?.to === 4 && step(b, 0, DOWN, null)?.to === 3, 'down from the first row of cards');
  check(step(b, 2, RIGHT, null) === null, 'right from the last card of a row stops');
  const m = step(b, 7, UP, null)!;
  check(m.to === 4 && m.goal === 2 && step(b, 4, DOWN, m.goal)?.to === 7, 'ROMS up to PAL and down again keeps ROMS');
}

// ---- controls of different heights side by side, and a tall one beside two short ones
{
  const b: Box[] = [box(0, 0, 100, 40), box(110, 4, 40, 32), box(160, 0, 100, 120), box(0, 80, 100, 40)];
  check(JSON.stringify(rowsOf(b)) === '[[0,1,2],[3]]', `rows of mixed heights: ${JSON.stringify(rowsOf(b))}`);
  check(JSON.stringify(rowsOf([])) === '[]', 'no controls, no rows');
}

// ---- the control nearest a point: where the focus goes when its control was drawn again
{
  const b: Box[] = [box(0, 0, 100, 40), box(0, 60, 100, 40), box(200, 60, 100, 40)];
  check(nearest(b, 50, 75) === 1 && nearest(b, 240, 70) === 2 && nearest(b, 50, 10) === 0, 'nearest control');
  check(nearest([], 0, 0) === -1, 'no control is near nothing');
  check(nearest([box(0, 0, 10, 10), box(0, 0, 10, 10)], 5, 5) === 0, 'the first of equals');
}

// ---- a held direction: one step at the press (the caller's), again after the delay, then steadily, until let go
{
  const r = new HoldRepeat(400, 120);
  const frame = 16.5;
  const stepsAt: number[] = [];
  r.press(0);
  for (let t = frame; t <= 1000; t += frame) if (r.due(t)) stepsAt.push(Math.round(t));
  check(stepsAt[0] >= 400 && stepsAt[0] < 400 + frame, `first repeat after the delay (${stepsAt[0]} ms)`);
  const gaps = stepsAt.slice(1).map((t, i) => t - stepsAt[i]);
  check(gaps.every((g) => g >= 120 - frame && g <= 120 + frame), `steady repeats (${gaps.join(',')})`);
  check(stepsAt.length === 5, `repeats in the first second: ${stepsAt.length}`);
  r.release();
  check(!r.due(5000), 'no repeat once let go');
  r.press(10_000);
  check(!r.due(10_399) && r.due(10_400) && !r.due(10_401), 'a new press waits the delay again');
  check(r.due(20_000) && !r.due(20_001) && r.due(20_120), 'after a stalled frame one step, then on from there');
}

// ---- the gamepad polling: the same events as the polling before it, for random frames of one or two pads
{
  type Frame = (GamepadLike | null)[] | null;
  const pad = (buttons: number[], axes: [number, number] = [0, 0], connected = true): GamepadLike => ({
    connected, axes, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: buttons.includes(i) })),
  });
  /** The polling as it was (src/input.ts before PadPoller), kept here as the reference for its events. */
  function oldPoller(h: GamepadHandlers) {
    let prevDir: Dir | -1 = -1;
    let prev = { a: false, b: false, x: false, y: false, select: false, start: false };
    const releaseAll = () => {
      if (prevDir !== -1) { prevDir = -1; h.onDirRelease?.(); }
      if (prev.start) h.onStart1Release?.();
      if (prev.y) h.onStart2Release?.();
      if (prev.a) h.onPrimaryRelease?.();
      prev = { a: false, b: false, x: false, y: false, select: false, start: false };
    };
    return (frame: Frame) => {
      const pads = Array.from(frame ?? []).filter((g): g is GamepadLike => !!g && !!g.connected);
      if (!pads.length) { releaseAll(); return; }
      let dir: Dir | -1 = -1;
      let a = false, b = false, x = false, y = false, select = false, start = false;
      for (const gp of pads) {
        const s = readGamepad(gp);
        if (dir === -1 && s.dir !== -1) dir = s.dir;
        a = a || s.a; b = b || s.b; x = x || s.x; y = y || s.y; select = select || s.select; start = start || s.start;
      }
      if (dir !== prevDir) {
        prevDir = dir;
        if (dir !== -1) h.onDir(dir);
        else h.onDirRelease?.();
      }
      if ((select && !prev.select) || (x && !prev.x)) h.onCoin?.();
      if (start && !prev.start) h.onStart1?.();
      else if (!start && prev.start) h.onStart1Release?.();
      if (y && !prev.y) h.onStart2?.();
      else if (!y && prev.y) h.onStart2Release?.();
      if (a && !prev.a) h.onPrimary?.();
      else if (!a && prev.a) h.onPrimaryRelease?.();
      if (b && !prev.b) h.onBack?.();
      prev = { a, b, x, y, select, start };
    };
  }
  const recorder = (log: string[]): GamepadHandlers => ({
    onDir: (d) => log.push(`dir${d}`), onDirRelease: () => log.push('dirUp'), onCoin: () => log.push('coin'),
    onStart1: () => log.push('s1'), onStart1Release: () => log.push('s1Up'), onStart2: () => log.push('s2'),
    onStart2Release: () => log.push('s2Up'), onPrimary: () => log.push('a'), onPrimaryRelease: () => log.push('aUp'),
    onBack: () => log.push('b'),
  });
  let seed = 12345;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 32; };
  const BUTTONS = [0, 1, 2, 3, 4, 5, 8, 9, 12, 13, 14, 15];
  const randomPad = (): GamepadLike | null => {
    const r = rnd();
    if (r < 0.05) return null;
    const buttons = BUTTONS.filter(() => rnd() < 0.15);
    const axes: [number, number] = rnd() < 0.3 ? [rnd() * 2 - 1, rnd() * 2 - 1] : [0, 0];
    return pad(buttons, axes, rnd() > 0.05);
  };
  const frames: Frame[] = [];
  let held: Frame = [randomPad(), null];
  for (let k = 0; k < 4000; k++) {
    if (rnd() < 0.3) held = rnd() < 0.03 ? null : [randomPad(), rnd() < 0.3 ? randomPad() : null];
    frames.push(held);
  }
  const oldLog: string[] = [], newLog: string[] = [];
  const old = oldPoller(recorder(oldLog));
  const poller = new PadPoller(recorder(newLog));
  let disconnected = false;
  for (const f of frames) {
    // Reconnect at neutral in this comparison. Held buttons on reconnect are tested below.
    if (disconnected && f?.some(g => g?.connected)) {
      old([pad([])]);
      poller.step([pad([])]);
    }
    old(f);
    disconnected = !poller.step(f);
  }
  check(oldLog.length > 500, `the random frames give many events (${oldLog.length})`);
  const firstDiff = oldLog.findIndex((e, i) => e !== newLog[i]);
  check(firstDiff === -1 && oldLog.length === newLog.length,
    `the same events as before (first difference at ${firstDiff}: ${oldLog[firstDiff]} vs ${newLog[firstDiff]})`);

  // the new events: a direction held calls onDirHold on each later frame, L1 and R1 their handlers once per press
  const log: string[] = [];
  const p = new PadPoller({
    onDir: (d) => log.push(`dir${d}`), onDirHold: (d) => log.push(`hold${d}`), onDirRelease: () => log.push('dirUp'),
    onQuit: () => log.push('l1'), onSettings: () => log.push('r1'),
  });
  const seq: Frame[] = [
    [pad([13])], [pad([13])], [pad([13, 4])], [pad([13, 4])], [pad([5])], [pad([5])], [pad([], [0, -0.9])], [pad([])],
    null,
  ];
  const alive = seq.map((f) => p.step(f));
  check(log.join(' ') === 'dir2 hold2 hold2 l1 hold2 dirUp r1 dir0 dirUp',
    `held direction, L1 and R1: ${log.join(' ')}`);
  check(alive.join() === 'true,true,true,true,true,true,true,true,false', 'step says whether a pad is connected');
  const idle = new PadPoller(recorder(log));
  log.length = 0;
  const still = [pad([])];
  for (let k = 0; k < 10; k++) idle.step(still);
  check(log.length === 0, 'an idle pad calls nothing');
  const resumed: string[] = [];
  const guarded = new PadPoller({
    onDir: () => resumed.push('direction'), onPrimary: () => resumed.push('a'),
    onStart1: () => resumed.push('start'), onDisconnect: () => resumed.push('disconnect'),
  });
  const down = [pad([15, 0, 9])];
  guarded.step(down);
  guarded.suspend();
  guarded.step(down);
  guarded.step([pad([15])]);
  check(resumed.join() === 'direction,start,a', 'held controls do not wake a hidden game');
  guarded.step(still);
  guarded.step([pad([0]), pad([])]);
  guarded.step(still);
  check(resumed.join() === 'direction,start,a,a', 'a fresh press works and losing a spare pad is harmless');
  guarded.step([null, pad([15])]);
  check(resumed.join() === 'direction,start,a,a,disconnect', 'losing the active pad pauses even with a second pad held');
  guarded.step([null, pad([])]);
  guarded.step([null, pad([15])]);
  guarded.step([]);
  guarded.step(null);
  guarded.step(down);
  check(resumed.join() === 'direction,start,a,a,disconnect,direction,disconnect', 'one pause on last disconnect, neutral required on return');
  for (const disconnectDriver of [true, false]) {
    const actions: string[] = [];
    const two = new PadPoller({ onDir: d => actions.push(String(d)), onDisconnect: () => actions.push('pause') });
    const driver = pad([15]), other = pad([14]);
    two.step([driver, other]);
    two.step(disconnectDriver ? [null, other] : [driver, null]);
    check(actions.join() === (disconnectDriver ? '3,pause' : '3'), 'only the pad whose direction wins owns steering');
  }
  const g = readGamepad(pad([4, 5]));
  check(g.l1 && g.r1 && !g.a && g.dir === -1, 'L1 and R1 read');
}

if (fails) {
  console.error(`${fails} menu navigation check(s) failed`);
  process.exit(1);
}
console.log('menu navigation checks passed');
