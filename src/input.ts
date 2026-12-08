export type Dir = 0 | 1 | 2 | 3;
const UP: Dir = 0, LEFT: Dir = 1, DOWN: Dir = 2, RIGHT: Dir = 3;

export interface GamepadLike {
  connected?: boolean;
  axes: readonly number[];
  buttons: readonly { pressed: boolean; value?: number }[];
}

export interface GamepadState {
  dir: Dir | -1;
  a: boolean;
  b: boolean;
  x: boolean;
  y: boolean;
  select: boolean;
  start: boolean;
}

const STICK_DEADZONE = 0.45;
const pressed = (gp: GamepadLike, idx: number): boolean => !!gp.buttons[idx]?.pressed;

/** Read a single standard gamepad snapshot (DOM-free for unit tests). D-pad takes priority over left analog stick. */
export function readGamepad(gp: GamepadLike): GamepadState {
  let dir: Dir | -1 = -1;
  if (pressed(gp, 12)) dir = UP;
  else if (pressed(gp, 14)) dir = LEFT;
  else if (pressed(gp, 13)) dir = DOWN;
  else if (pressed(gp, 15)) dir = RIGHT;
  else {
    const ax = gp.axes[0] ?? 0, ay = gp.axes[1] ?? 0;
    const mx = Math.abs(ax), my = Math.abs(ay);
    if (Math.max(mx, my) >= STICK_DEADZONE) {
      dir = mx > my ? (ax > 0 ? RIGHT : LEFT) : (ay > 0 ? DOWN : UP);
    }
  }
  return {
    dir,
    a: pressed(gp, 0),
    b: pressed(gp, 1),
    x: pressed(gp, 2),
    y: pressed(gp, 3),
    select: pressed(gp, 8),
    start: pressed(gp, 9),
  };
}

export interface GamepadHandlers {
  onDir: (d: Dir) => void;
  onDirRelease?: () => void;
  onCoin?: () => void;
  onStart1?: () => void;
  onStart1Release?: () => void;
  onStart2?: () => void;
  onStart2Release?: () => void;
  onPrimary?: () => void;
  onPrimaryRelease?: () => void;
  onBack?: () => void;
}

/** Poll connected Bluetooth / USB gamepads only while at least one gamepad is connected (zero overhead otherwise). */
export function setupGamepad(h: GamepadHandlers) {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
  let raf = 0;
  let prevDir: Dir | -1 = -1;
  let prev = { a: false, b: false, x: false, y: false, select: false, start: false };

  const activePads = () => {
    try { return Array.from(navigator.getGamepads()).filter((g): g is Gamepad => !!g && g.connected); }
    catch { return []; }
  };

  const releaseAll = () => {
    if (prevDir !== -1) { prevDir = -1; h.onDirRelease?.(); }
    if (prev.start) h.onStart1Release?.();
    if (prev.y) h.onStart2Release?.();
    if (prev.a) h.onPrimaryRelease?.();
    prev = { a: false, b: false, x: false, y: false, select: false, start: false };
  };

  const step = () => {
    raf = 0;
    const pads = activePads();
    if (!pads.length) {
      releaseAll();
      return;
    }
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
    raf = requestAnimationFrame(step);
  };

  const startLoop = () => { if (!raf && activePads().length) raf = requestAnimationFrame(step); };
  addEventListener('gamepadconnected', startLoop);
  addEventListener('gamepaddisconnected', () => {
    if (!activePads().length) {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      releaseAll();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && raf) { cancelAnimationFrame(raf); raf = 0; releaseAll(); }
    else if (!document.hidden) startLoop();
  });
  startLoop();
}

/** Keyboard (desktop testing), swipe-anywhere, and the on-screen D-pad all feed one callback. `onTap` gets a tap on
 *  the page outside the controls (`fromKey` false) and the Enter and Space keys (`fromKey` true). `swipeThreshold` is
 *  how far (CSS px) a finger must move before it counts as a swipe (SWIPE SENSITIVITY), read at every move. Returns a
 *  function that lets go of a swipe or D-pad press under way, for when its pointer's release will not come (each
 *  follows one pointer and takes no other press until it ends). */
export function setupInput(
  onDir: (d: Dir) => void,
  onTap: (fromKey: boolean) => void,
  swipeThreshold: () => number = () => 14,
  onPadHold?: (d: Dir | -1) => void,
): () => void {
  // W, A, S, D in both cases, so that Caps Lock or Shift does not stop the steering
  const keys: Record<string, Dir> = {
    ArrowUp: UP, ArrowLeft: LEFT, ArrowDown: DOWN, ArrowRight: RIGHT,
    w: UP, a: LEFT, s: DOWN, d: RIGHT, W: UP, A: LEFT, S: DOWN, D: RIGHT,
  };
  const modalOpen = () => !!document.querySelector('#dip:not([hidden]), #roms:not([hidden]), #picker:not([hidden])');
  addEventListener('keydown', (e) => {
    if (modalOpen()) return;
    if (e.key in keys) { onDir(keys[e.key]); e.preventDefault(); }
    else if (e.key === 'Enter' || e.key === ' ') {
      if ((e.target as Element | null)?.closest('button, a, input')) return;
      onTap(true);
    }
  });

  // Swipe: direction follows the finger; re-anchors so you can steer without lifting. Ignores extra fingers while
  // active.
  let ax = 0, ay = 0, id: number | null = null, swiped = false;
  addEventListener('pointerdown', (e) => {
    if (id !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as Element | null)?.closest('.btn, .dpad, .fire, button, #bar, #dip, #roms, #picker')) return;
    id = e.pointerId; ax = e.clientX; ay = e.clientY; swiped = false;
  });
  addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const dx = e.clientX - ax, dy = e.clientY - ay;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < swipeThreshold()) return;
    onDir(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? RIGHT : LEFT) : (dy > 0 ? DOWN : UP));
    ax = e.clientX; ay = e.clientY; swiped = true;
  });
  const end = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    if (!swiped) onTap(false);
    id = null;
  };
  addEventListener('pointerup', end);
  addEventListener('pointercancel', (e) => { if (e.pointerId === id) id = null; });
  const releaseSwipe = () => { id = null; };

  // On-screen D-pad: supports both tapping arrows and rolling/sliding a thumb across arrows without lifting.
  const dpad = document.querySelector<HTMLElement>('.dpad');
  const btns = Array.from(document.querySelectorAll<HTMLElement>('.dpad [data-dir]'));
  if (!dpad || !btns.length) return releaseSwipe;
  let padPid: number | null = null;
  let activePadDir: Dir | -1 = -1;

  const setActivePad = (d: Dir | -1) => {
    if (d === activePadDir) return;
    activePadDir = d;
    for (const b of btns) b.classList.toggle('on', Number(b.dataset.dir) === d);
    onPadHold?.(d);
    if (d !== -1) onDir(d);
  };

  const dirAtPoint = (x: number, y: number, allowCenterFallback: boolean): Dir | -1 => {
    for (const b of btns) {
      const r = b.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return Number(b.dataset.dir) as Dir;
    }
    if (!allowCenterFallback) return -1;
    const r = dpad.getBoundingClientRect();
    const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
    const dx = x - cx, dy = y - cy;
    const dist = Math.hypot(dx, dy);
    const radius = Math.min(r.width, r.height) / 2;
    if (dist < radius * 0.18 || dist > radius * 2.4) return -1;
    return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? RIGHT : LEFT) : (dy > 0 ? DOWN : UP);
  };

  dpad.addEventListener('pointerdown', (e) => {
    if (padPid !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    padPid = e.pointerId;
    try { dpad.setPointerCapture(e.pointerId); } catch { /* unsupported */ }
    const hitBtn = (e.target as Element | null)?.closest<HTMLElement>('[data-dir]');
    const d = hitBtn ? (Number(hitBtn.dataset.dir) as Dir) : dirAtPoint(e.clientX, e.clientY, true);
    if (d !== -1) setActivePad(d);
  });
  dpad.addEventListener('pointermove', (e) => {
    if (e.pointerId !== padPid) return;
    const d = dirAtPoint(e.clientX, e.clientY, true);
    if (d !== -1) setActivePad(d);
  });
  const endPad = (e: PointerEvent) => {
    if (e.pointerId !== padPid) return;
    padPid = null;
    setActivePad(-1);
  };
  dpad.addEventListener('pointerup', endPad);
  dpad.addEventListener('pointercancel', endPad);
  dpad.addEventListener('lostpointercapture', endPad);
  return () => {
    releaseSwipe();
    padPid = null;
    setActivePad(-1);
  };
}
