// Fitting the picture, the bar and the D-pad into the window, in portrait and landscape, and telling Android which
// part of the screen edge belongs to the game.
import { H, W } from '../board/render.ts';
import { setGestureExclusion } from './android.ts';
import { ensureLoop } from './clock.ts';
import { barEl, canvas, dpadEl, muteBtn, overlayOpen, padEl } from './dom.ts';
import { session, settings } from './state.ts';

const MIN_PAD_H = 128;   // 3 x 36 px D-pad buttons + 12 px gaps + 8 px margin

/** Canvas pixels per pixel of the board's 224 x 288 picture. */
let scale = 1;
/** The bar's height as last laid out, to notice when it wraps onto a second row. */
let barHeight = 0;
/** In portrait the picture was made smaller to keep the D-pad usable under a two-row bar. */
let barShrunkForWrap = false;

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
  const hasRect = Number.isFinite(top) && bottom > top;
  setGestureExclusion(hasRect ? top : 0, hasRect ? bottom : 0);
}

/** Size the canvas to the largest whole-pixel picture that leaves room for the bar and the D-pad. */
export function resize() {
  const dpr = window.devicePixelRatio || 1;
  const bs = getComputedStyle(document.body);
  const insetY = px(bs.paddingTop) + px(bs.paddingBottom);
  const insetX = px(bs.paddingLeft) + px(bs.paddingRight);
  const availW = Math.max(160, innerWidth - insetX);
  const room = Math.max(160, innerHeight - insetY);
  const land = availW > room && availW >= 480;
  const shortLand = land && room < 500;
  const padShown = settings.pad !== 'hidden';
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
    const reserve = padShown ? Math.min(room * 0.3, 330) : 0;   // room for the D-pad
    // With PAD shown, a wrapped second bar row comes out of the D-pad's room unless that would squeeze the D-pad
    // below MIN_PAD_H (short / split screens); with PAD hidden there is no D-pad room, so reserve the bar's full
    // height.
    cs = Math.max(0.5, Math.min(availW / W, (room - (padShown ? oneRow : fullBar) - reserve) / H));
    if (padShown && fullBar > oneRow && room - Math.floor(H * cs) - fullBar < MIN_PAD_H) {
      cs = Math.max(0.5, Math.min(availW / W, (room - fullBar - MIN_PAD_H) / H));
      barShrunkForWrap = true;
    }
  }
  canvas.style.width = `${Math.floor(W * cs)}px`;
  canvas.style.height = `${Math.floor(H * cs)}px`;
  canvas.width = Math.round(Math.floor(W * cs) * dpr);
  canvas.height = Math.round(Math.floor(H * cs) * dpr);
  scale = canvas.width / W;
  barHeight = barEl.offsetHeight;
  fitPad();
  updateGestureExclusion();
  session.dirty = true;
  ensureLoop();
}

/** Size the D-pad cleanly inside #pad (both portrait under-bar and landscape side panel). */
function fitPad() {
  if (!dpadEl) return;
  dpadEl.style.removeProperty('--s');
  const pcs = getComputedStyle(padEl);
  const padY = px(pcs.paddingTop) + px(pcs.paddingBottom);
  const padX = px(pcs.paddingLeft) + px(pcs.paddingRight);
  const roomH = padEl.clientHeight - Math.max(12, padY);
  const roomW = padEl.clientWidth - Math.max(24, padX);
  const maxBox = Math.min(roomH, roomW);
  if (document.body.classList.contains('land')) {
    const cell = Math.min(96, Math.max(36, Math.floor((maxBox - 12) / 3)));
    dpadEl.style.setProperty('--s', `${cell}px`);
  } else if (dpadEl.offsetHeight > roomH || dpadEl.offsetWidth > roomW) {
    dpadEl.style.setProperty('--s', `${Math.max(36, Math.floor((maxBox - 12) / 3))}px`);
  }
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
  const height = barEl.offsetHeight;
  if (height === barHeight || document.body.classList.contains('land')) return;
  barHeight = height;
  if (settings.pad === 'hidden' || barShrunkForWrap || padEl.clientHeight < MIN_PAD_H) {
    resize();
  } else {
    fitPad();
    updateGestureExclusion();
  }
}
