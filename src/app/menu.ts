// Moving through the game picker, SETTINGS and MANAGE ROMS with a gamepad or the arrow keys: the D-pad, the stick or
// an arrow key moves the focus between the top screen's controls, worked out from where they sit (src/menu-nav.ts),
// and A presses the focused one (Enter and Space press it through the browser). The focus shows only while a pad or
// the keyboard is in use: a touch hides it (src/style.css: html.navfocus). On a TV, whose remote has no other keys, the
// bar under the game is worked the same way whenever no game is being played.
import type { Dir } from '../input.ts';
import { HoldRepeat, nearest, step, type Box } from '../menu-nav.ts';
import { isTv } from './android.ts';
import { barEl, contBtn, p1Btn, coinBtn, pauseBtn, pickerEl, romsEl, settingsEl } from './dom.ts';

const SCREENS = [romsEl, pickerEl, settingsEl];

/** On a TV the arrows and OK work the bar, but in play they steer and are the game's button, and in the power-on
 *  self-test OK skips it (src/app/bar.ts: syncUi keeps data-bar). */
const barInUse = (): boolean => isTv() && ['attract', 'paused', 'test'].includes(document.body.dataset.bar ?? '');

/** The screen on top, which takes the pad and the arrow keys: MANAGE ROMS opens over the picker; SETTINGS opens
 *  alone. Null in the game. */
function topScreen(): HTMLElement | null {
  return SCREENS.find((s) => !s.hidden) ?? (barInUse() ? barEl : null);
}
/** The arrows and OK move and press a focus now, instead of playing the game. */
export const menuOpen = (): boolean => topScreen() !== null;

// ---- the focus shown, while a pad or the keyboard is in use
let shown = false;
function showFocus(on: boolean) {
  if (on === shown) return;
  shown = on;
  document.documentElement.classList.toggle('navfocus', on);
}

/** A gamepad button or direction was pressed: the focus shows from now until the next touch. */
export const padUsed = () => showFocus(true);

// ---- the controls
const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]';
/** A control the focus may land on: enabled, shown and focusable. */
const usable = (el: Element): el is HTMLElement =>
  el instanceof HTMLElement && el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0;
/** The controls of `screen` the focus may land on, in the page's order. */
const controls = (screen: HTMLElement): HTMLElement[] => [...screen.querySelectorAll(FOCUSABLE)].filter(usable);
const boxOf = (el: HTMLElement): Box => el.getBoundingClientRect();

/** Where the focus starts on a screen that opens: the card of the game played last on the picker (else the first
 *  game ready to play), the first setting a tap can change on SETTINGS, the next thing to press on a TV's bar (RESUME,
 *  CONT, 1P with a credit in, COIN), the first control elsewhere. */
function startControl(screen: HTMLElement, list: HTMLElement[]): HTMLElement | undefined {
  const first = (sel: string) => list.find((el) => el.matches(sel));
  if (screen === pickerEl) return first('[data-game].last') ?? first('[data-game]:not(.empty)') ?? list[0];
  if (screen === settingsEl) return first('.row .val') ?? list[0];
  if (screen === barEl) return [pauseBtn, contBtn, p1Btn, coinBtn].find((b) => list.includes(b)) ?? list[0];
  return list[0];
}

/** Each screen's control focused last, and where it was: the middle of its box in the screen's scrolled content, so
 *  that the focus can go back near it once the screen has drawn itself again (MANAGE ROMS does at each press). */
const lastFocus = new Map<HTMLElement, { el: HTMLElement; x: number; y: number }>();

const screenOf = (el: Element | null): HTMLElement | null =>
  (el && [...SCREENS, barEl].find((s) => s.contains(el))) ?? null;

/** The column up and down keep to (src/menu-nav.ts: step), while the focus is on `goalEl`. */
let goalEl: HTMLElement | null = null;
let goalCol = 0;

/** Focus `el` on `screen` and scroll it into view. The first and the last control bring the screen's top or end
 *  into view, with the heading over the first. */
function focusOn(el: HTMLElement, screen: HTMLElement, list: HTMLElement[]) {
  el.focus({ preventScroll: true });
  if (el === list[0]) screen.scrollTop = 0;
  else if (el === list[list.length - 1]) screen.scrollTop = screen.scrollHeight;
  else el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** The focus as it stands on `screen`: its focused control, or null when the focus is elsewhere. */
function focused(screen: HTMLElement): HTMLElement | null {
  const el = document.activeElement;
  return el instanceof HTMLElement && el !== screen && screen.contains(el) ? el : null;
}

/** Put the focus where it belongs on `screen` when it has none it can keep: near where it was last (its control
 *  drawn again, disabled or hidden), else on the start control. */
function placeFocus(screen: HTMLElement, list = controls(screen)) {
  goalEl = null;
  const last = lastFocus.get(screen);
  let el: HTMLElement | undefined;
  if (last && list.includes(last.el)) {
    el = last.el;
  } else if (last) {
    const dx = screen.scrollLeft, dy = screen.scrollTop;
    const at = nearest(list.map(boxOf), last.x - dx, last.y - dy);
    el = list[at];
  } else {
    el = startControl(screen, list);
  }
  if (el) focusOn(el, screen, list);
}

// ---- what the pad and the keys do on a screen
/** Move the focus one step in direction `d` on the top screen. With no focus shown yet, the first press only shows
 *  it. */
export function menuDir(d: Dir) {
  const screen = topScreen();
  const wasShown = shown;
  showFocus(true);
  if (!screen) return;
  const list = controls(screen);
  if (!list.length) return;
  const cur = focused(screen);
  if (!cur || !wasShown || cur.getClientRects().length === 0) {
    if (cur && usable(cur)) focusOn(cur, screen, list);
    else placeFocus(screen, list);
    return;
  }
  // a focused control that was disabled while it had the focus is moved from, but not landed on
  const els = list.includes(cur) ? list : [...list, cur];
  const move = step(els.map(boxOf), els.indexOf(cur), d, goalEl === cur ? goalCol : null, (i) => i < list.length);
  if (!move) return;
  goalEl = els[move.to];
  goalCol = move.goal;
  focusOn(els[move.to], screen, list);
}

/** Press the focused control (A). With no focus shown yet, the press only shows it. */
export function menuPress() {
  const screen = topScreen();
  const wasShown = shown;
  showFocus(true);
  if (!screen) return;
  const cur = focused(screen);
  if (!cur || !wasShown || !usable(cur)) {
    if (cur && usable(cur)) focusOn(cur, screen, controls(screen));
    else placeFocus(screen);
    return;
  }
  cur.click();
}

/** A pad direction held on a screen steps again after a short delay, then steadily (the keyboard repeats by
 *  itself). */
const repeat = new HoldRepeat();
export function menuDirPressed(d: Dir) {
  repeat.press(performance.now());
  menuDir(d);
}
export function menuDirHeld(d: Dir) {
  if (repeat.due(performance.now())) menuDir(d);
}
export const menuDirReleased = () => repeat.release();

/** Focus `el` on its screen when the pad or the keyboard is in use (a list of values opened on SETTINGS). */
export function focusIfShown(el: HTMLElement | null | undefined) {
  const screen = screenOf(el ?? null);
  if (!shown || !el || !screen || !usable(el)) return;
  focusOn(el, screen, controls(screen));
}

// ---- the screens opening, closing and drawing themselves again
/** The screens open at the last look, and the one on top then. */
let wasOpen: HTMLElement[] = [];
let wasTop: HTMLElement | null = null;

/** After any change to the screens: a screen that closed lets go of the focus in it (Enter must not press a control
 *  nobody sees). While the focus shows, a screen that opens gets it on its start control, a screen uncovered again
 *  (the picker, when MANAGE ROMS closes) gets back the control it had, and a focused control drawn again, disabled
 *  or hidden hands it to the control now nearest its place. */
function sync() {
  const active = document.activeElement;
  for (const s of SCREENS) {
    if (s.hidden && active instanceof HTMLElement && s.contains(active)) active.blur();
  }
  const top = topScreen();
  if (top !== wasTop) {
    // play goes on: OK is the game's button now, and must not press the bar's
    if (wasTop === barEl && active instanceof HTMLElement && barEl.contains(active)) active.blur();
    repeat.release();
    const fresh = !!top && !wasOpen.includes(top);
    if (fresh) lastFocus.delete(top!);   // a screen that opens starts afresh, also when the pad comes later
    if (top && shown) {
      const list = controls(top);
      const back = fresh ? undefined : lastFocus.get(top)?.el;
      const el = back && list.includes(back) ? back : startControl(top, list);
      goalEl = null;
      if (el) focusOn(el, top, list);
    }
  } else if (top && shown) {
    const cur = focused(top);
    if (cur ? !usable(cur) : lastFocus.has(top)) placeFocus(top);
  }
  wasTop = top;
  wasOpen = SCREENS.filter((s) => !s.hidden);
}

const MENU_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', ' ']);

export function wireMenus() {
  // the focus shows while a pad or the keyboard is in use, and goes at a touch or a click. On a screen, the arrow
  // keys, Enter and Space with no focus shown only show it (menuDir, menuPress); Enter or Space on a control a tap
  // left focused shows the focus there and does not press it.
  addEventListener('keydown', (e) => {
    const screen = topScreen();
    if (!screen || !MENU_KEYS.has(e.key)) {
      showFocus(true);
      return;
    }
    if (!shown && (e.key === 'Enter' || e.key === ' ') && focused(screen)) {
      showFocus(true);
      e.preventDefault();
    }
  }, true);
  addEventListener('pointerdown', () => showFocus(false), true);
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    const screen = el instanceof HTMLElement ? screenOf(el) : null;
    if (!screen || el === screen) return;
    const b = boxOf(el as HTMLElement);
    lastFocus.set(screen, {
      el: el as HTMLElement,
      x: (b.left + b.right) / 2 + screen.scrollLeft,
      y: (b.top + b.bottom) / 2 + screen.scrollTop,
    });
  });
  const watch = new MutationObserver(sync);
  if (isTv()) showFocus(true);   // a remote is all there is
  for (const s of isTv() ? [...SCREENS, barEl] : SCREENS) {
    watch.observe(s, { attributes: true, attributeFilter: ['hidden', 'disabled'], childList: true, subtree: true });
  }
  sync();
}
