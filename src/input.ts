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
  /** The shoulder buttons L1 and R1 (standard buttons 4 and 5). */
  l1: boolean;
  r1: boolean;
}

const STICK_DEADZONE = 0.45;
const pressed = (gp: GamepadLike, idx: number): boolean => !!gp.buttons[idx]?.pressed;
const blankState = (): GamepadState =>
  ({ dir: -1, a: false, b: false, x: false, y: false, select: false, start: false, l1: false, r1: false });

/** Read one standard gamepad into `s`, which it returns. D-pad takes priority over left analog stick. */
function readInto(gp: GamepadLike, s: GamepadState): GamepadState {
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
  s.dir = dir;
  s.a = pressed(gp, 0);
  s.b = pressed(gp, 1);
  s.x = pressed(gp, 2);
  s.y = pressed(gp, 3);
  s.l1 = pressed(gp, 4);
  s.r1 = pressed(gp, 5);
  s.select = pressed(gp, 8);
  s.start = pressed(gp, 9);
  return s;
}

/** Read a single standard gamepad snapshot (DOM-free for unit tests). D-pad takes priority over left analog stick. */
export function readGamepad(gp: GamepadLike): GamepadState {
  return readInto(gp, blankState());
}

export interface GamepadHandlers {
  /** The controller in use or the last connected one disappeared. */
  onDisconnect?: () => void;
  onDir: (d: Dir) => void;
  /** The direction pressed on an earlier frame is still held: called on every frame until it changes. */
  onDirHold?: (d: Dir) => void;
  onDirRelease?: () => void;
  onCoin?: () => void;
  onStart1?: () => void;
  onStart1Release?: () => void;
  onStart2?: () => void;
  onStart2Release?: () => void;
  onPrimary?: () => void;
  onPrimaryRelease?: () => void;
  onBack?: () => void;
  /** L1. */
  onQuit?: () => void;
  /** R1. */
  onSettings?: () => void;
}

/** One frame after another of the connected gamepads, merged into one, and the handlers for what changed. It
 *  allocates nothing per frame. DOM-free, so test/menu-nav.ts can feed it frames. */
export class PadPoller {
  private connected = false;
  private activePad = -1;
  private waitForNeutral = false;

  suspend() {
    this.releaseAll();
    this.activePad = -1;
    this.waitForNeutral = true;
  }

  disconnect() {
    if (!this.connected) return;
    this.connected = false;
    this.suspend();
    this.h.onDisconnect?.();
  }
  private readonly h: GamepadHandlers;
  /** One pad's buttons, read into this on each frame. */
  private readonly s: GamepadState = blankState();
  /** The merged state on the last frame. */
  private dir: Dir | -1 = -1;
  private a = false;
  private b = false;
  private x = false;
  private y = false;
  private select = false;
  private start = false;
  private l1 = false;
  private r1 = false;

  constructor(h: GamepadHandlers) {
    this.h = h;
  }

  /** One frame of `pads`, as navigator.getGamepads() returns them. False when none is connected, after letting go
   *  of what was held. */
  step(pads: ArrayLike<GamepadLike | null | undefined> | null | undefined): boolean {
    let found = false;
    const lostActive = this.activePad >= 0 && !pads?.[this.activePad]?.connected;
    let active = -1;
    let dir: Dir | -1 = -1;
    let a = false, b = false, x = false, y = false, select = false, start = false, l1 = false, r1 = false;
    const n = pads ? pads.length : 0;
    for (let i = 0; i < n; i++) {
      const gp = pads![i];
      if (!gp || !gp.connected) continue;
      found = true;
      const s = readInto(gp, this.s);
      // The first stick that steers owns the direction. Buttons are a fallback when no pad steers.
      if (dir === -1 && s.dir !== -1) {
        dir = s.dir;
        active = i;
      } else if (active < 0 && (s.a || s.b || s.x || s.y || s.select || s.start || s.l1 || s.r1)) {
        active = i;
      }
      a = a || s.a; b = b || s.b; x = x || s.x; y = y || s.y; select = select || s.select; start = start || s.start;
      l1 = l1 || s.l1; r1 = r1 || s.r1;
    }
    if (!found) {
      this.disconnect();
      return false;
    }
    const h = this.h;
    this.connected = true;
    if (lostActive && h.onDisconnect) {
      this.suspend();
      h.onDisconnect();
    }
    if (this.waitForNeutral) {
      if (dir === -1 && !(a || b || x || y || select || start || l1 || r1)) this.waitForNeutral = false;
      return true;
    }
    if (active !== -1) this.activePad = active;
    if (dir !== this.dir) {
      this.dir = dir;
      if (dir !== -1) h.onDir(dir);
      else h.onDirRelease?.();
    } else if (dir !== -1) {
      h.onDirHold?.(dir);
    }
    if ((select && !this.select) || (x && !this.x)) h.onCoin?.();
    if (start && !this.start) h.onStart1?.();
    else if (!start && this.start) h.onStart1Release?.();
    if (y && !this.y) h.onStart2?.();
    else if (!y && this.y) h.onStart2Release?.();
    if (a && !this.a) h.onPrimary?.();
    else if (!a && this.a) h.onPrimaryRelease?.();
    if (b && !this.b) h.onBack?.();
    if (l1 && !this.l1) h.onQuit?.();
    if (r1 && !this.r1) h.onSettings?.();
    this.a = a; this.b = b; this.x = x; this.y = y; this.select = select; this.start = start;
    this.l1 = l1; this.r1 = r1;
    return true;
  }

  /** Let go of what is held: the pads are gone or the page is hidden. */
  releaseAll() {
    const h = this.h;
    if (this.dir !== -1) { this.dir = -1; h.onDirRelease?.(); }
    if (this.start) h.onStart1Release?.();
    if (this.y) h.onStart2Release?.();
    if (this.a) h.onPrimaryRelease?.();
    this.a = this.b = this.x = this.y = this.select = this.start = this.l1 = this.r1 = false;
  }
}

/** Poll connected Bluetooth / USB gamepads only while at least one gamepad is connected (zero overhead otherwise).
 *  The browser's getGamepads() returns a new list on each call; the polling itself allocates nothing per frame. */
export function setupGamepad(h: GamepadHandlers) {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
  let raf = 0;
  let focused = true;
  const poller = new PadPoller(h);

  const pads = () => {
    try { return navigator.getGamepads(); }
    catch { return null; }
  };
  const anyPad = (): boolean => {
    const list = pads();
    const n = list ? list.length : 0;
    for (let i = 0; i < n; i++) if (list![i]?.connected) return true;
    return false;
  };

  const step = () => {
    raf = 0;
    if (poller.step(pads())) raf = requestAnimationFrame(step);
  };

  const startLoop = () => { if (!raf && focused && !document.hidden && anyPad()) raf = requestAnimationFrame(step); };
  addEventListener('gamepadconnected', startLoop);
  addEventListener('gamepaddisconnected', () => {
    if (!anyPad()) {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      poller.disconnect();
    }
  });
  const syncPolling = () => {
    if (document.hidden || !focused) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      poller.suspend();
    } else startLoop();
  };
  document.addEventListener('visibilitychange', syncPolling);
  startLoop();
  return (active: boolean) => {
    focused = active;
    syncPolling();
  };
}

/** Keyboard (desktop testing), swipe-anywhere, and the on-screen D-pad all feed one callback. `onTap` gets a tap on
 *  the page outside the controls (`fromKey` false) and the Enter and Space keys (`fromKey` true). `swipeThreshold` is
 *  how far (CSS px) a finger must move before it counts as a swipe (SWIPE SENSITIVITY), read at every move. Returns a
 *  function that lets go of a swipe or D-pad press under way, for when its pointer's release will not come (each
 *  follows one pointer and takes no other press until it ends). While a screen covers the game, the arrow keys go to
 *  `menu.dir` instead, and Enter or Space with no control focused to `menu.press`; on a focused control the browser
 *  presses it. */
export function setupInput(
  onDir: (d: Dir) => void,
  onTap: (fromKey: boolean) => void,
  swipeThreshold: () => number = () => 14,
  onPadHold?: (d: Dir | -1) => void,
  menu?: { dir: (d: Dir) => void; press: () => void },
  singleSwipe?: () => boolean,
): () => void {
  // W, A, S, D in both cases, so that Caps Lock or Shift does not stop the steering
  const keys: Record<string, Dir> = {
    ArrowUp: UP, ArrowLeft: LEFT, ArrowDown: DOWN, ArrowRight: RIGHT,
    w: UP, a: LEFT, s: DOWN, d: RIGHT, W: UP, A: LEFT, S: DOWN, D: RIGHT,
  };
  const arrows: Record<string, Dir> = { ArrowUp: UP, ArrowLeft: LEFT, ArrowDown: DOWN, ArrowRight: RIGHT };
  const modalOpen = () => !!document.querySelector('#dip:not([hidden]), #roms:not([hidden]), #picker:not([hidden])');
  addEventListener('keydown', (e) => {
    if (modalOpen()) {
      if (!menu) return;
      if (e.key in arrows) {
        menu.dir(arrows[e.key]);
        e.preventDefault();   // the focus moves, and scrolls the screen as far as it needs
      } else if (e.key === 'Enter' || e.key === ' ') {
        // a held Enter would press the focused control again with each repeat, and confirm a two-step button
        if (e.repeat) e.preventDefault();
        else if (!(e.target as Element | null)?.closest('button, a, input')) menu.press();
      }
      return;
    }
    if (e.key in keys) { onDir(keys[e.key]); e.preventDefault(); }
    else if (e.key === 'Enter' || e.key === ' ') {
      if (e.repeat) { e.preventDefault(); return; }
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
    if (e.pointerId !== id || (swiped && singleSwipe?.())) return;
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

  const dirAtPoint = (x: number, y: number): Dir | -1 => {
    for (const b of btns) {
      const r = b.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return Number(b.dataset.dir) as Dir;
    }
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
    const d = hitBtn ? (Number(hitBtn.dataset.dir) as Dir) : dirAtPoint(e.clientX, e.clientY);
    if (d !== -1) setActivePad(d);
  });
  dpad.addEventListener('pointermove', (e) => {
    if (e.pointerId !== padPid) return;
    const d = dirAtPoint(e.clientX, e.clientY);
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
