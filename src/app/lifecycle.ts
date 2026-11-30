// The app in its window: pausing and saving when it is hidden, loses focus or is closed, and Android's Back button.
import { backAction } from '../ui.ts';
import { setPaused } from './cabinet.ts';
import { ensureLoop, restartClock } from './clock.ts';
import { byoHelpEl, pickerEl, romsEl, settingsEl } from './dom.ts';
import { setByoHelp, showPicker } from './picker.ts';
import { closeRoms } from './roms.ts';
import { saveGame, saveHigh } from './saves.ts';
import { closeSettings } from './settings-screen.ts';
import { sound, uiState } from './state.ts';

/** Back closes the topmost thing: MANAGE ROMS, the picker's help, SETTINGS; from a title screen or the power-on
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
      closeSettings();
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

export function wireLifecycle() {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      setPaused(true);   // also saves the game (RESUME LEVEL)
      saveHigh();
      sound.setHidden(true);
    } else {
      restartClock();
      sound.setHidden(false);
      ensureLoop();
    }
  });
  addEventListener('pagehide', () => {
    saveHigh();
    saveGame();
  });
  addEventListener('blur', () => setPaused(true));   // the window lost focus: pause a running game
  // MainActivity calls these: on focus loss or unplugged headphones, and for the Back button
  window.__pellet80Blur = () => setPaused(true);
  window.__pellet80Back = handleBack;
}
