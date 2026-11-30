// Pellet80: Pac-Man, Ms. Pac-Man and Pac-Man Plus as their original arcade ROMs on an emulated Z80 board
// (src/board). The ROM handles its own power-on self-test, test mode, attract, coin and start logic, and DIP
// switches. The app (src/app) wraps the cabinet around it: switches, display, WSG audio, saved games and high scores.
//
// This file only starts things, in order: the frame loop gets its work, every listener is registered, then the
// stored ROMs are loaded and the game picker shows.
import './style.css';
import { syncUi } from './app/bar.ts';
import { setFrameWork } from './app/clock.ts';
import { wireAudioUnlock, wireBarButtons, wireKeyboard, wireSteering, wireTapGuard } from './app/controls.ts';
import { presentBoard, stepBoard } from './app/frame.ts';
import { resize } from './app/layout.ts';
import { wireLifecycle } from './app/lifecycle.ts';
import { showPicker, wirePicker } from './app/picker.ts';
import { loadStoredRoms, wireRoms } from './app/roms.ts';
import { session, settings, sound } from './app/state.ts';

if (import.meta.env.DEV) {
  Object.assign(window, { sound });
  Object.defineProperty(window, 'machine', { get: () => session.machine });
}

sound.setVolume(settings.volume / 100);
setFrameWork({ step: stepBoard, present: presentBoard });

// Listeners on the same target run in the order they are registered, and some of these share the window's keydown
// and pointerup: the audio unlock comes first, the steering last. The tap guard listens in the capture phase, so it
// sees every click before the buttons do.
addEventListener('resize', resize);
wireTapGuard();
wireLifecycle();
wireAudioUnlock();
wireBarButtons();
wireKeyboard();
wireSteering();
wireRoms();
wirePicker();

/** Wait for `work`, but no longer than `ms`. */
async function atMost(work: Promise<unknown>, ms: number) {
  let timer = 0;
  await Promise.race([work, new Promise((resolve) => { timer = window.setTimeout(resolve, ms); })]);
  clearTimeout(timer);
}

// Neither the font nor the stored ROMs hold the picker back for more than 2 s: it shows without them, and the ROMs
// fill it in when they arrive (src/app/roms.ts).
const PICKER_PATIENCE_MS = 2000;

(async () => {
  window.__pellet80Booted = true;
  document.getElementById('wvFallback')?.remove();
  try {
    const roms = loadStoredRoms(PICKER_PATIENCE_MS);
    await atMost(document.fonts.load('8px "Press Start 2P"').catch(() => undefined), PICKER_PATIENCE_MS);
    await roms;
    showPicker();
    syncUi();
    resize();
  } finally {
    document.body.classList.remove('booting');   // the picker now covers the controller
  }
})();
