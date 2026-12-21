// The app in its window: pausing and saving when it is hidden, loses focus or is closed, and Android's Back button.
import { backAction } from '../ui.ts';
import { holdSoundForFocus, releaseSoundHold, setPaused } from './cabinet.ts';
import { ensureLoop, restartClock } from './clock.ts';
import { redrawLost } from './crt.ts';
import { byoHelpEl, canvas, pickerEl, romsEl, settingsEl } from './dom.ts';
import { setByoHelp, showPicker } from './picker.ts';
import { closeRoms } from './roms.ts';
import { saveGame, saveHigh } from './saves.ts';
import { closeSettings, closeSettingsList } from './settings-screen.ts';
import { releaseHeld, session, sound, uiState } from './state.ts';

/** Back closes the topmost thing: MANAGE ROMS, the picker's help, a list of values open on SETTINGS, SETTINGS; from a
 *  title screen or the power-on
 *  self-test it goes to the game picker; in play it pauses. Returns false when there is nothing left to close (the
 *  picker itself, a paused game, test mode), and MainActivity sends the app to the background. */
export function handleBack(): boolean {
  if (!romsEl.hidden) {
    closeRoms();
    return true;
  }
  if (!pickerEl.hidden) {
    if (!byoHelpEl.hidden) {
      setByoHelp(false);
      return true;
    }
    return false;
  }
  switch (backAction(uiState(), !settingsEl.hidden)) {
    case 'close':
      if (!closeSettingsList()) closeSettings();
      return true;
    case 'pause':
      setPaused(true);
      return true;
    case 'picker':
      saveHigh();
      showPicker();
      return true;
    default:
      saveHigh();
      saveGame();
      return false;
  }
}

/** The window lost focus (the notification shade, a call, another app), or the headphones were unplugged: pause a
 *  running game, and let go of what is held, whose release may never arrive. A title screen and the self-test cannot
 *  pause: their sound is held instead (src/app/cabinet.ts), so that a demo's or the sound test's does not play on. */
function lostFocus() {
  releaseHeld();
  setPaused(true);
  holdSoundForFocus();
}

let gamepadFocus: ((focused: boolean) => void) | undefined;
export function bindGamepadFocus(handler: typeof gamepadFocus) { gamepadFocus = handler; }

export function wireLifecycle() {
  // A native overlay can take focus without hiding the WebView. Both focus signals must return.
  let nativeFocus = true, pageFocus = true;
  function focusChanged() {
    const active = nativeFocus && pageFocus;
    gamepadFocus?.(active);
    if (active) releaseSoundHold();
    else lostFocus();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      releaseHeld();
      setPaused(true);   // also saves the game (RESUME LEVEL)
      saveHigh();
      sound.setHidden(true);
    } else {
      restartClock();
      sound.setHidden(false);
      releaseSoundHold();   // the focus may have come back while the page was still hidden, where nothing resumes
      // draw the picture once more: the CRT shader's canvas keeps no drawing buffer, and a WebView may have dropped
      // what it showed while the app was in the background; a paused game would not draw again by itself
      session.dirty = true;
      ensureLoop();
    }
  });
  canvas.addEventListener('contextrestored', redrawLost);
  addEventListener('pagehide', () => {
    saveHigh();
    saveGame();
  });
  addEventListener('blur', () => { pageFocus = false; focusChanged(); });
  // the held sound goes on when the focus is back, and at a touch or a key (unplugged headphones take no focus
  // away); a gamepad's coin, start and stick release it in src/app/cabinet.ts and controls.ts
  addEventListener('focus', () => { pageFocus = true; focusChanged(); });
  addEventListener('pointerdown', releaseSoundHold, true);
  addEventListener('keydown', releaseSoundHold, true);
  window.__pellet80Blur = () => { nativeFocus = false; focusChanged(); };
  window.__pellet80Focus = () => { nativeFocus = true; focusChanged(); };
  window.__pellet80AudioNoisy = lostFocus;   // unplugging headphones has no matching focus event
  window.__pellet80Back = handleBack;
}
