// Fitting the picture, the bar and the D-pad (with the game's button, for a game that has one) into the window, in
// portrait and landscape, and telling Android which part of the screen edge belongs to the game.
import { SCREEN_H as H, SCREEN_W as W, type GameKind } from '../machine.ts';
import { snapOffset, wholeScale, wholeSize } from '../scaling.ts';
import { isTv, setGestureExclusion } from './android.ts';
import { ensureLoop } from './clock.ts';
import { sizeCrt } from './crt.ts';
import { barEl, canvas, dpadEl, fireEl, muteBtn, overlayOpen, padEl, stageEl } from './dom.ts';
import { session, settings } from './state.ts';

/** The game's button as its label names it: what it does in that game ('' for a game without one). */
const BUTTON_LABELS: Record<GameKind, string> = {
  jrpacman: '',
  pacman: '', mspac: '', pacplus: '', superpac: 'SPEED', pacnpal: 'FIRE',
};

const MIN_PAD_H = 128;   // 3 x 36 px D-pad buttons + 12 px gaps + 8 px margin

/** The game's button shows (the machine has one). */
const fireShown = (): boolean => !fireEl.hidden;

/** Canvas pixels per pixel of the board's 224 x 288 picture. */
let scale = 1;
/** The bar's height as last laid out, to notice when it wraps onto a second row. */
let barHeight = 0;
/** In portrait the picture was made smaller to keep the D-pad usable under a two-row bar. */
let barShrunkForWrap = false;
/** The SCALING the picture was last laid out for. */
let laidOutScaling = settings.scaling;

export const canvasScale = (): number => scale;

const px = (v: string): number => parseFloat(v) || 0;

/** Swipes that start at the left or right screen edge steer the game instead of triggering Android's Back gesture,
 *  over the height of the picture and the D-pad (whichever of them comes within 40 px of an edge). Not while a
 *  screen covers the game or before one is picked: Back must work there. */
export function updateGestureExclusion() {
  if (overlayOpen() || !session.machine) {
    setGestureExclusion(0, 0);
    return;
  }
  let top = Infinity, bottom = 0;
  const include = (r: DOMRect | null) => {
    if (!r || r.width <= 0 || r.height <= 0) return;
    if (r.left < 40 || innerWidth - r.right < 40) {
      top = Math.min(top, r.top);
      bottom = Math.max(bottom, r.bottom);
    }
  };
  include(canvas.getBoundingClientRect());
  if (settings.pad !== 'hidden') include(dpadEl?.getBoundingClientRect() ?? null);
  if (fireShown()) include(fireEl.getBoundingClientRect());
  const hasRect = Number.isFinite(top) && bottom > top;
  setGestureExclusion(hasRect ? top : 0, hasRect ? bottom : 0);
}

/** WHOLE NUMBER: put the picture's top left corner on a device pixel, by moving #stage (relatively, so nothing else
 *  moves) by less than one device pixel. A canvas laid out between device pixels may be drawn resampled; Chrome 158
 *  snaps it when it paints (test/e2e/scaling.mjs), but that is not promised. FIT leaves #stage where the layout puts
 *  it. */
function snapStage(dpr: number) {
  if (settings.scaling !== 'whole') {
    if (stageEl.style.left || stageEl.style.top) {
      stageEl.style.left = '';
      stageEl.style.top = '';
    }
    return;
  }
  stageEl.style.left = '0px';
  stageEl.style.top = '0px';
  const r = canvas.getBoundingClientRect();
  stageEl.style.left = `${snapOffset(r.left, dpr)}px`;
  stageEl.style.top = `${snapOffset(r.top, dpr)}px`;
}

/** Size the canvas to the largest whole-pixel picture that leaves room for the bar and the D-pad. With SCALING WHOLE
 *  NUMBER, the largest picture in that room at a whole number of device pixels per game pixel (src/scaling.ts). */
export function resize() {
  const dpr = window.devicePixelRatio || 1;
  const bs = getComputedStyle(document.body);
  const insetY = px(bs.paddingTop) + px(bs.paddingBottom);
  const insetX = px(bs.paddingLeft) + px(bs.paddingRight);
  const availW = Math.max(160, innerWidth - insetX);
  const room = Math.max(160, innerHeight - insetY);
  const land = availW > room && availW >= 480;
  const shortLand = land && room < 500;
  const dpadShown = settings.pad !== 'hidden';
  const padShown = dpadShown || fireShown();
  document.body.classList.toggle('land', land);
  document.body.classList.toggle('short', shortLand);

  let cs: number;
  barShrunkForWrap = false;
  if (land) {
    // Landscape / tablet / handheld: centered maze; LEFT/RIGHT put the D-pad on a side column, CENTER puts it under
    // the maze on tall tablets (and falls back to a side column on short phone landscape so the maze stays full
    // height).
    const padCenter = settings.pad === 'center' && !shortLand;
    const sideMin = padShown && !padCenter
      ? Math.min(250, Math.max(148, availW * 0.24))
      : Math.min(180, Math.max(120, availW * 0.18));
    const padReserve = padCenter ? Math.max(MIN_PAD_H + 16, Math.min(room * 0.34, 240)) : 0;
    cs = Math.max(0.5, Math.min((availW - 2 * sideMin) / W, (room - padReserve - 12) / H));
  } else {
    const bcs = getComputedStyle(barEl);
    const oneRow = muteBtn.offsetHeight + px(bcs.paddingTop) + px(bcs.paddingBottom);
    const fullBar = Math.max(oneRow, barEl.offsetHeight);
    // room for the D-pad (and the game's button beside it), or for the button alone
    const reserve = dpadShown ? Math.min(room * 0.3, 330) : padShown ? Math.min(room * 0.16, 140) : 0;
    // With PAD shown, a wrapped second bar row comes out of the D-pad's room unless that would squeeze the D-pad
    // below MIN_PAD_H (short / split screens); with PAD hidden there is no D-pad room, so reserve the bar's full
    // height.
    cs = Math.max(0.5, Math.min(availW / W, (room - (padShown ? oneRow : fullBar) - reserve) / H));
    if (padShown && fullBar > oneRow && room - Math.floor(H * cs) - fullBar < MIN_PAD_H) {
      cs = Math.max(0.5, Math.min(availW / W, (room - fullBar - MIN_PAD_H) / H));
      barShrunkForWrap = true;
    }
  }
  if (settings.scaling === 'whole') {
    const size = wholeSize(wholeScale(Math.floor(W * cs), Math.floor(H * cs), dpr), dpr);
    canvas.style.width = `${size.cssW}px`;
    canvas.style.height = `${size.cssH}px`;
    canvas.width = size.w;
    canvas.height = size.h;
  } else {
    canvas.style.width = `${Math.floor(W * cs)}px`;
    canvas.style.height = `${Math.floor(H * cs)}px`;
    canvas.width = Math.round(Math.floor(W * cs) * dpr);
    canvas.height = Math.round(Math.floor(H * cs) * dpr);
  }
  scale = canvas.width / W;
  laidOutScaling = settings.scaling;
  barHeight = barEl.offsetHeight;
  fitPad();
  snapStage(dpr);
  sizeCrt(canvas.width, canvas.height);
  updateGestureExclusion();
  session.dirty = true;
  ensureLoop();
}

/** Lay the picture out again if SCALING changed since it was last laid out (the SETTINGS screen, on closing: it
 *  covers the picture until then, and stepping through the values there costs no resize). */
export function applyScalingSetting() {
  if (settings.scaling !== laidOutScaling) resize();
}

/** Where the game's button goes, for the other thumb from the one that steers (body[data-fire], src/style.css):
 *  'pad': in #pad, beside the D-pad on the side away from it (portrait, the tablet's row under the maze), or alone on
 *  the right with PAD HIDDEN; 'beside': in landscape with the D-pad on a side column, in the bar's column, between
 *  the bar and the screen edge; 'below': the same, under the bar, where that column is too narrow for both. */
type FirePlace = 'pad' | 'beside' | 'below';

/** Put the game's button in the element its place lays it out in: #pad, or the page's grid. */
function placeFire(place: FirePlace) {
  document.body.dataset.fire = place;
  const parent = place === 'pad' ? padEl : document.body;
  if (fireEl.parentElement !== parent) parent.insertBefore(fireEl, place === 'pad' ? null : padEl.nextSibling);
}

/** Size the D-pad cleanly inside #pad (both portrait under-bar and landscape side panel), and place and size the
 *  game's button: half the D-pad's width beside it, up to 120 px alone or in the bar's column. */
function fitPad() {
  if (!dpadEl) return;
  dpadEl.style.removeProperty('--s');
  const body = document.body.classList, land = body.contains('land');
  body.remove('tightbar');
  const fire = fireShown(), dpad = settings.pad !== 'hidden';
  const sideColumn = land && (settings.pad !== 'center' || body.contains('short'));
  if (fire) placeFire(dpad && sideColumn ? 'beside' : 'pad');
  const pcs = getComputedStyle(padEl);
  const padY = px(pcs.paddingTop) + px(pcs.paddingBottom);
  const padX = px(pcs.paddingLeft) + px(pcs.paddingRight);
  const roomH = padEl.clientHeight - Math.max(12, padY);
  const roomW = padEl.clientWidth - Math.max(24, padX);
  const beside = fire && dpad && !sideColumn;
  const boxW = beside ? roomW * 0.6 : roomW, boxH = roomH;
  const maxBox = Math.min(boxH, boxW);
  if (land) {
    const cell = Math.min(96, Math.max(36, Math.floor((maxBox - 12) / 3)));
    dpadEl.style.setProperty('--s', `${cell}px`);
  } else if (dpadEl.offsetHeight > boxH || dpadEl.offsetWidth > boxW) {
    dpadEl.style.setProperty('--s', `${Math.max(36, Math.floor((maxBox - 12) / 3))}px`);
  }
  if (!fire) return;
  let size: number;
  if (dpad && sideColumn) {
    // the bar's column, as wide as the D-pad's: the button between the bar and the screen edge if both fit, else
    // under the bar
    const bs = getComputedStyle(document.body);
    const colW = (innerWidth - px(bs.paddingLeft) - px(bs.paddingRight) - canvas.offsetWidth) / 2;
    const room = innerHeight - px(bs.paddingTop) - px(bs.paddingBottom);
    const nextTo = Math.min(120, colW - barEl.offsetWidth - 24, room * 0.4);
    if (nextTo >= 64) {
      size = nextTo;
    } else {
      placeFire('below');
      size = Math.min(120, colW - 24, room * 0.24);
    }
  } else {
    size = dpad ? dpadEl.offsetWidth * 0.5 : Math.min(120, Math.min(roomH, roomW) - 12);
  }
  fireEl.style.setProperty('--f', `${Math.max(48, Math.round(size))}px`);
  fitBar();
}

/** The number of buttons the bar showed when fitBar() last looked. */
let barButtons = 0;

/** Under the bar, the game's button takes its room from the bar: where the bar's buttons no longer all fit above it
 *  (a short screen in landscape, with CONT or TEST showing), they close up. What still does not fit is reached by
 *  sliding the bar. Run when the page is laid out and when the bar's buttons change. */
function fitBar() {
  const body = document.body.classList;
  barButtons = barEl.querySelectorAll('button:not([hidden])').length;
  body.remove('tightbar');
  if (document.body.dataset.fire === 'below' && barEl.scrollHeight > barEl.clientHeight) body.add('tightbar');
}

/** Show the game's button when the machine picked has one (MachineFeatures.button), with its label, and lay out
 *  again. Not on a TV, where the remote's OK is the button. */
export function applyButtonFeature() {
  const m = session.machine;
  const shown = !!m?.features.button && !isTv();
  if (m && shown) fireEl.textContent = BUTTON_LABELS[m.kind] || '●';
  if (fireShown() === shown) return;
  fireEl.hidden = !shown;
  document.body.classList.toggle('hasfire', shown);
  if (!shown) {
    delete document.body.dataset.fire;
    if (fireEl.parentElement !== padEl) padEl.append(fireEl);
  }
  resize();
}

/** Show the PAD setting on the page. A change in whether or where the D-pad shows needs a new layout. */
export function applyPadSetting() {
  const padShown = settings.pad !== 'hidden';
  const padChanged = document.body.dataset.pad !== settings.pad;
  document.body.dataset.pad = settings.pad;
  if (document.body.classList.contains('nopad') === padShown || padChanged) {
    document.body.classList.toggle('nopad', !padShown);
    resize();
  }
}

/** The bar wraps onto a second row when its buttons do not fit. In portrait the D-pad gives up the height; when
 *  PAD is hidden or the D-pad is already at its smallest, the picture does. Call after the bar's buttons changed. */
export function refitAfterBarChange() {
  if (document.body.classList.contains('land')) {
    // the bar is a column of fixed height here: only how close its buttons stand can change, when their number does
    const shown = barEl.querySelectorAll('button:not([hidden])').length;
    if (shown !== barButtons) fitBar();
    return;
  }
  const height = barEl.offsetHeight;
  if (height === barHeight) return;
  barHeight = height;
  if (settings.pad === 'hidden' || barShrunkForWrap || padEl.clientHeight < MIN_PAD_H) {
    resize();
  } else {
    fitPad();
    updateGestureExclusion();
  }
}
