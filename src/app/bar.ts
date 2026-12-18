// The bar under the picture, the toast over it, and the page state that follows from the session: which buttons
// show and what they say (the rules are src/ui.ts), the start-button lamps, mute and keep-screen-on.
import { barButtons, barMode, keepScreenOn } from '../ui.ts';
import type { Machine } from '../machine.ts';
import { setKeepScreenOn } from './android.ts';
import { applyPictureClasses } from './crt.ts';
import {
  coinBtn, contBtn, gameBtn, muteBtn, p1Btn, p2Btn, pauseBtn, quitBtn, rackBtn, setBtn, testBtn, toastEl,
} from './dom.ts';
import { applyPadSetting, refitAfterBarChange } from './layout.ts';
import { savedGame } from './saves.ts';
import { canStart, quitConfirm, session, settings, sound, startConfirm, uiState } from './state.ts';

let toastTimer = 0;

/** A short note over the maze (null hides it). When it times out, an armed QUIT? / new-game confirm is disarmed
 *  too. */
export function showToast(text: string | null, dur = 3000) {
  clearTimeout(toastTimer);
  toastEl.hidden = !text;
  if (!text) return;
  toastEl.textContent = text;
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
    quitConfirm.disarm();
    startConfirm.disarm();
    syncUi();
  }, dur);
}

/** The sound could not start has been said: once in a run of the app is enough, as every game picked after it would
 *  fail the same way. */
let soundFailSaid = false;
const SOUND_FAIL_TEXT = 'Sound could not start on this device.';

/** The sound driver could not load its AudioWorklet (src/stream-audio.ts: openStream), so the game is silent while
 *  SOUND shows on: say so, once. */
export function soundFailed() {
  if (soundFailSaid) return;
  soundFailSaid = true;
  showToast(SOUND_FAIL_TEXT, 5000);
}

/** The keep-screen-on flag as last sent to Android (null: not sent yet). */
let keepOn: boolean | null = null;

/** Bring the bar, CONT, the D-pad and the screen-on flag in line with the current state. Cheap enough to call after
 *  any change. */
export function syncUi() {
  const s = uiState(), b = barButtons(s), mode = barMode(s), now = performance.now();
  document.body.dataset.phase = s.svc ? 'service' : s.idle ? 'attract' : 'play';
  document.body.dataset.bar = mode;

  testBtn.hidden = !b.test;
  rackBtn.hidden = !b.skip;
  quitBtn.hidden = !b.quit;
  coinBtn.hidden = !b.coin;
  p1Btn.hidden = !b.p1;
  p2Btn.hidden = !b.p2;
  setBtn.hidden = !b.set;
  muteBtn.hidden = !b.sound;
  pauseBtn.hidden = !b.pause;
  p1Btn.disabled = !s.svc && !canStart(1);
  p2Btn.disabled = !s.svc && !canStart(2);
  testBtn.classList.toggle('on', session.serviceSwitch);
  testBtn.setAttribute('aria-pressed', String(session.serviceSwitch));
  muteBtn.textContent = session.muted ? 'MUTED' : 'SOUND';
  pauseBtn.textContent = session.paused ? 'RESUME' : 'PAUSE';

  if (!b.quit) quitConfirm.disarm();
  const quitArmed = quitConfirm.armed('quit', now);
  quitBtn.textContent = quitArmed ? 'QUIT?' : 'QUIT';
  quitBtn.classList.toggle('confirm', quitArmed);

  const level = mode === 'attract' && session.machine?.settled ? savedGame()?.level ?? 0 : 0;
  if (!level) startConfirm.disarm();
  p1Btn.classList.toggle('confirm', startConfirm.armed('1', now));
  p2Btn.classList.toggle('confirm', startConfirm.armed('2', now));
  contBtn.hidden = !level;
  if (level) contBtn.setAttribute('aria-label', `Continue level ${level}`);
  gameBtn.hidden = mode !== 'attract';   // back to the game picker from a start screen

  applyPadSetting();
  applyPictureClasses();
  sound.setMuted(session.muted);
  const on = keepScreenOn(s);   // only while a game is played: not paused, attract or test mode
  if (on !== keepOn) {
    keepOn = on;
    setKeepScreenOn(on);
  }
  refitAfterBarChange();
}

/** The start buttons' lamps, as the program lights them. */
export function showLamps() {
  const lamps = session.machine?.lamps;
  p1Btn.classList.toggle('lamp', !!lamps?.[0]);
  p2Btn.classList.toggle('lamp', !!lamps?.[1]);
}

/** The board status the bar was last drawn for (shownKind null: none yet, or forgotten). */
let shownKind: string | null = null;
let shownBooted = false, shownInGame = false, shownPaused = false, shownCredits = 0, shownService = false;

/** Polled every display frame: the program changes credits, mode and boot state on its own, and the bar follows. */
export function syncUiIfStatusChanged(m: Machine) {
  const kind = m.kind, booted = m.booted, inGame = m.inGame, paused = session.paused, credits = m.credits;
  const service = session.serviceSwitch;
  if (kind === shownKind && booted === shownBooted && inGame === shownInGame && paused === shownPaused &&
      credits === shownCredits && service === shownService) return;
  shownKind = kind;
  shownBooted = booted;
  shownInGame = inGame;
  shownPaused = paused;
  shownCredits = credits;
  shownService = service;
  syncUi();
}

/** Another board was powered on: sync the bar on its first frame whatever its status. */
export function forgetShownStatus() {
  shownKind = null;
}
