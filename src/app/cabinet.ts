// What the player does to the running cabinet: pause, the TEST switch, QUIT, COIN and the start buttons, CONT, the
// rack-test switch, and the moment its program finishes booting. src/app/controls.ts wires buttons, keys, touch and
// gamepads to these.
import { resumeHigh } from '../highscore.ts';
import { barMode } from '../ui.ts';
import { showToast, syncUi } from './bar.ts';
import { ensureLoop, restartClock } from './clock.ts';
import { coinBtn, p1Btn, p2Btn } from './dom.ts';
import { dropSave, saveGame, saveHigh, savedGame, storedHigh } from './saves.ts';
import {
  canStart, haptics, quitConfirm, rawSwitches, session, settings, sound, startConfirm, uiState,
} from './state.ts';
import { store } from './storage.ts';

/** Pause holds the board between frames (only in a game, never in test mode); it saves the game and the high
 *  score. */
export function setPaused(pause: boolean) {
  const m = session.machine;
  if (!m || !m.inGame || session.serviceSwitch) pause = false;
  if (pause !== session.paused) {
    session.paused = pause;
    session.dirty = true;
    if (pause) {
      sound.suspend();
      saveHigh();
      saveGame();
    } else {
      sound.resume();
      quitConfirm.disarm();
      showToast(null);
    }
  }
  syncUi();
  ensureLoop();
}

/** The SOUND button. Muting stops the audio stream; it is flushed when it starts again. */
export function toggleMute() {
  session.muted = !session.muted;
  store.set('muted', session.muted ? '1' : '0');
  if (session.muted) {
    sound.flushStream();
    session.streamReset = true;
  }
  syncUi();
}

/** Flip the service (TEST) switch. */
export function setServiceSwitch(on: boolean) {
  session.serviceSwitch = on;
  if (on) {
    saveHigh();
    startConfirm.disarm();
    showToast(null);
    sound.flushStream();
    session.streamReset = false;
    session.testSession = true;
    setPaused(false);   // the program must run to see the switch
  }
  syncUi();
  ensureLoop();
}

/** QUIT (paused only): the first tap arms it (QUIT? for 3 s) and saves the game (RESUME LEVEL); the second powers
 *  the board on again, without the self-test, to its title screen. */
export function pressQuit() {
  const m = session.machine;
  if (!m || barMode(uiState()) !== 'paused') return;
  if (!quitConfirm.press('quit', performance.now())) {
    saveGame();
    showToast(
      savedGame()
        ? 'Tap QUIT? again to go back to the title screen. Your game is saved, and CONT picks it up.'
        : 'Tap QUIT? again to go back to the title screen. This game will be lost.',
      quitConfirm.ms,
    );
    syncUi();
    return;
  }
  saveHigh();
  sound.flushStream();
  session.streamReset = false;
  sound.resume();
  session.paused = false;
  showToast(null);
  m.powerOn(true);
  onBoot();
  session.dirty = true;
  syncUi();
  ensureLoop();
}

/** 1P / 2P on a start screen. While a saved game is offered, the first press only warns (a new game drops the save)
 *  and a second one within 3 s starts. The start never waits for the audio: the context's resume() can stay pending
 *  until the touch's pointerup (the activation event), and the start tune streams from then on. */
export function start(players: 1 | 2) {
  sound.setMuted(session.muted);
  void sound.unlock();
  const m = session.machine;
  if (m && canStart(players)) {
    const save = savedGame();
    if (save && !startConfirm.press(String(players), performance.now())) {
      showToast(
        `Starting a new game drops your saved level ${save.level}. Tap ${players}P again to start.`,
        startConfirm.ms,
      );
    } else {
      dropSave();
      m.pressStart(players);
      showToast(null);
    }
  }
  syncUi();
}

/** CONT: put the saved machine back and stop there, paused, until a tap. */
export function continueGame(): boolean {
  const m = session.machine;
  const save = savedGame();
  if (!m || !save) return false;
  const prevHigh = m.high;
  try {
    m.restore(save.snap);
  } catch {
    dropSave();
    syncUi();
    showToast('Saved game could not be loaded and was cleared.');
    return false;
  }
  const current = settings.saveHigh ? Math.max(prevHigh, storedHigh(m.board.kind)) : prevHigh;
  m.setHigh(resumeHigh(settings.saveHigh && !save.noHigh, current, { high: m.high, scores: m.scores }));
  sound.flushStream();
  session.streamReset = false;
  haptics.sync(m.board.mem);
  session.paused = false;
  startConfirm.disarm();
  showToast(null);
  setPaused(true);
  session.dirty = true;
  ensureLoop();
  return true;
}

// ---- the cabinet's switches. In the self-test and test mode 1P / 2P are the raw switches, held while pressed (the
// hidden-picture sequence needs TEST flipped while both starts are held).
export type Switch = 'coin' | 'start1' | 'start2';
export const SWITCH_BUTTON: Record<Switch, HTMLButtonElement> = { coin: coinBtn, start1: p1Btn, start2: p2Btn };
const playersOf = (k: Switch): 1 | 2 => (k === 'start2' ? 2 : 1);

export function pressSwitch(k: Switch) {
  const m = session.machine;
  if (!m) return;
  void sound.unlock();
  if (k === 'coin') m.coin();
  else if (rawSwitches()) m.holdStart(playersOf(k), true);
  else if (!SWITCH_BUTTON[k].disabled) start(playersOf(k));
  syncUi();
}

export function releaseSwitch(k: Switch) {
  if (k !== 'coin') session.machine?.holdStart(playersOf(k), false);
}

/** IN0 bit 4, the "rack test" (cheat) switch: SKIP and the R key close it for a few frames. The board only has it
 *  with RACK TEST fitted (Machine checks the setting). */
export function pressRack() {
  session.rackFrames = 6;
}

// ---- booting
/** The first attract frame after a reset: the RAM-derived status is valid from here; put the kept high score
 *  back. */
export function onBoot() {
  const m = session.machine;
  if (!m || !m.justBooted) return;
  m.justBooted = false;
  session.testSession = false;
  if (settings.saveHigh) m.injectHigh(storedHigh(m.board.kind));
  syncUi();
}

/** The board is still in its power-on self-test (not one entered with TEST), which a tap may skip. */
export const inPowerOnTest = (): boolean => {
  const m = session.machine;
  return !!m && !m.booted && !session.serviceSwitch && !session.testSession;
};

/** A tap during the board's own power-on test: run it to its end at full speed (the same state, just sooner). */
export function skipBoot() {
  const m = session.machine;
  if (!m) return;
  for (let k = 0; k < 1200 && !m.booted; k++) {
    m.service = session.serviceSwitch;
    m.frame();
  }
  onBoot();
  restartClock();
  session.dirty = true;
  ensureLoop();
}
