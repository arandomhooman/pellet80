// What the player does to the running cabinet: pause, the TEST switch, QUIT, COIN and the start buttons, CONT, the
// rack-test switch, and the moment its program finishes booting. src/app/controls.ts wires buttons, keys, touch and
// gamepads to these.
import { HIDDEN_FRAMES } from '../hidden.ts';
import { resumeHigh } from '../highscore.ts';
import type { Machine } from '../machine.ts';
import { latch, needsReset, restoredSwitches } from '../settings.ts';
import { barMode } from '../ui.ts';
import { showToast, syncUi } from './bar.ts';
import { ensureLoop, restartClock } from './clock.ts';
import { coinBtn, overlayOpen, p1Btn, p2Btn } from './dom.ts';
import { dropSave, saveGame, saveHigh, savedGame, storedHigh, storedHighTable } from './saves.ts';
import {
  canStart, quitConfirm, rawSwitches, session, settings, sound, startConfirm, uiState,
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

// ---- sound held while the window has no focus
/** A title screen or the self-test was sounding when the window lost focus: its sound is held until the focus is
 *  back or the player uses the app. */
let focusHeld = false;

/** The window lost focus, or the headphones were unplugged, with nothing to pause (a game in play was just paused,
 *  which holds its sound): hold the sound of a title screen or the self-test, so that a demo's or the sound test's
 *  does not play on. A screen over the game, the picker and a hidden page hold it already. */
export function holdSoundForFocus() {
  if (session.paused || !session.machine || overlayOpen() || document.hidden) return;
  sound.suspend();
  focusHeld = true;
}

/** The focus is back, the page shows again, or the player used the app (a touch, a key, a gamepad's coin, start or
 *  stick): let the held sound go on, unless a pause or a screen over the game holds it now. While the page is hidden
 *  the hold stays for the page's return: the sound driver resumes nothing there. */
export function releaseSoundHold() {
  if (!focusHeld || document.hidden) return;
  focusHeld = false;
  if (!session.paused && session.machine && !overlayOpen()) sound.resume();
}

/** The player did something (a button, a key, a gamepad's button or stick): a sound held for lost focus goes on, and
 *  the audio is unlocked, which browsers allow only from such an action. */
export function gesture() {
  releaseSoundHold();
  void sound.unlock();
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

/** Flip the service (TEST) switch. TEST's session (session.testSession) starts with the first frame the program
 *  runs with the switch on (src/app/frame.ts: stepBoard), not here: a switch flipped on and off again before any
 *  frame was never seen by the program, which then does not reset, so nothing would end the session. */
export function setServiceSwitch(on: boolean) {
  // turned off after the program has seen it on: the program resets, and takes the switches in again
  if (!on && session.serviceSwitch && session.testSession) resetBegins();
  session.serviceSwitch = on;
  if (on) {
    saveHigh();
    startConfirm.disarm();
    showToast(null);
    sound.flushStream();
    session.streamReset = false;
    setPaused(false);   // the program must run to see the switch
  }
  syncUi();
  ensureLoop();
}

/** A hidden run of this machine (QUIT's power-on, a skipped self-test) is spread over display frames: its frames
 *  are too costly to run all at once (Machine.hiddenBatch). */
const spreadsHidden = (m: Machine): boolean => m.hiddenBatch < HIDDEN_FRAMES;

/** A reset of the board begins: note the switches as they stand, which its program takes in during its start-up
 *  (onBoot keeps them as the latched ones). */
function resetBegins() {
  session.nextLatch = latch(settings);
}

/** Power board `m` on: its program resets and takes the switches in. `selfTest`: the program's own power-on
 *  self-test shows, which a tap may skip (a game picked). Otherwise it runs hidden to the title screen (QUIT, RESTART
 *  TO APPLY): at once, or on a board whose self-test is long, over the next display frames, the screen black meanwhile
 *  (src/app/frame.ts: stepHidden). */
export type BootAction = 'pick' | 'continue' | 'restart';

export function powerOn(m: Machine, selfTest: boolean, action: BootAction = 'restart') {
  pendingBootHigh = null;
  bootAction = action;
  resumed = false;
  resetBegins();
  if (action === 'continue' && continueCold(m)) return;
  if (selfTest) {
    m.powerOn(false);
  } else if (spreadsHidden(m)) {
    m.powerOn(false);
    session.hiddenLeft = HIDDEN_FRAMES;
  } else {
    m.powerOn(true);
  }
  onBoot();
}

/** CONT on the picker: straight to the saved frame, with no boot behind a black screen first, when the save has all
 *  the machine needs for that. False leaves it to onBoot, at the end of a hidden run. */
function continueCold(m: Machine): boolean {
  const save = savedGame();
  if (!save || !m.continuesCold(save.snap)) return false;
  m.powerOn(false);
  return continueGame();
}

/** QUIT (paused only): the first tap arms it (QUIT? for 3 s) and saves the game (RESUME LEVEL); the second powers
 *  the board on again, without the self-test, to its title screen. On a board whose self-test is long, the screen is
 *  black while the program runs it hidden over the next display frames (src/app/frame.ts: stepHidden), with only
 *  SOUND on the bar, as in the power-on self-test; a tap there changes nothing, and Back goes to the game picker. */
export function pressQuit() {
  const m = session.machine;
  if (!m || barMode(uiState()) !== 'paused') return;
  if (!quitConfirm.press('quit', performance.now())) {
    const saved = saveGame();
    const message = saved ? 'Your game is saved, and CONT picks it up.'
      : savedGame() ? 'This moment was not saved. CONT will load an earlier save.'
      : 'This game will be lost.';
    showToast(
      'Press QUIT? again to go back to the title screen. ' + message,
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
  powerOn(m, false);
  session.dirty = true;
  syncUi();
  ensureLoop();
}

/** 1P / 2P on a start screen. While a saved game is offered, the first press only warns (a new game drops the save)
 *  and a second one within 3 s starts. The start never waits for the audio: the context's resume() can stay pending
 *  until the touch's pointerup (the activation event), and the start tune streams from then on. */
export function start(players: 1 | 2) {
  sound.setMuted(session.muted);
  gesture();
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
      store.set('played', '1');
      showToast(null);
    }
  }
  syncUi();
}

/** CONT: put the saved machine back (it takes the game events under way in it as seen) and stop there, paused,
 *  until a tap. */
export function continueGame(): boolean {
  const m = session.machine;
  if (!m) return false;
  const save = savedGame();
  // an older save needs the factory table captured at the end of boot
  if (!save || !(m.settled || m.continuesCold(save.snap))) return false;
  const prevHigh = m.high === m.defaultHigh ? 0 : m.high;
  try {
    m.restore(save.snap);
  } catch {
    dropSave();
    syncUi();
    showToast('Saved game could not be loaded and was cleared.');
    return false;
  }
  // the program put back never saw TEST (no game is saved in TEST's session), and the one that did is gone with
  // its reset: without this, CONT in the frame before that reset left the session on, and the game unsaved
  pendingBootHigh = null;
  bootAction = 'restart';
  session.nextLatch = null;
  session.testSession = false;
  session.latched = restoredSwitches(m.kind, save.switches);
  resumed = true;
  store.set('played', '1');
  const current = Math.max(m.defaultHigh, prevHigh, settings.saveHigh ? storedHigh(m.kind) : 0);
  m.setHigh(resumeHigh(settings.saveHigh && !save.noHigh, current, { high: m.high, scores: m.scores }));
  // RESET invalidates only the table carried by the old save. A later import is still current.
  if (!settings.saveHigh || save.noHigh) m.resetHighTable();
  if (settings.saveHigh) {
    const table = storedHighTable(m.kind);
    if (table) m.injectHighTable(table);
  }
  sound.flushStream();
  session.streamReset = false;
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
  gesture();
  if (k === 'coin') m.coin();
  else if (rawSwitches()) m.holdStart(playersOf(k), true);
  else if (!SWITCH_BUTTON[k].disabled) start(playersOf(k));
  syncUi();
}

export function releaseSwitch(k: Switch) {
  if (k !== 'coin') session.machine?.holdStart(playersOf(k), false);
}

/** The rack-test (cheat) switch: SKIP and the R key close it for a few frames. The machine reads it only while it
 *  is fitted (Machine.rackFitted). */
export function pressRack() {
  session.rackFrames = 6;
}

// ---- booting
/** The board whose boot still waits for `settled` before the kept high score and BEST-5 table go back (Super Pac-Man's
 *  boot frame 395 is one frame before 0xC000: JSR 0xEB3B builds the factory table on frame 396). */
let pendingBootHigh: Machine | null = null;
let bootAction: BootAction = 'restart';
let resumed = false;

/** A continued game keeps its original switches. Restore the chosen ones for the next game without losing credits. */
export function endOfGame(m: Machine) {
  dropSave();
  if (!resumed) return;
  resumed = false;
  if (session.latched && !needsReset(session.latched, settings, m.kind, m.features.versions)) return;
  if (m.credits > 0) {
    showToast('Saved game ended. Open SET and restart to apply your cabinet settings.', 6000);
    return;
  }
  sound.flushStream();
  session.streamReset = true;
  powerOn(m, false);
}

function firstPlayHint(m: Machine) {
  if (store.get('played') || savedGame()) return;
  const cost = m.kind === 'superpac' ? settings.spCoinage : m.kind === 'pacnpal' ? settings.ppCoinage
    : m.kind === 'jrpacman' ? settings.jrCoinage : settings.coinage;
  const coins = cost.startsWith('3c') ? ' three times' : cost.startsWith('2c') ? ' twice' : '';
  showToast(cost === 'free' || canStart(1) ? 'Tap 1P to play.' : `Tap COIN${coins}, then 1P to play.`, 6000);
}

/** The first attract frame after a reset: the machine's status is valid from here, and the switches the program took in
 *  are recorded (those noted when the reset began, or as they stand for a watchdog reset). Writing the kept high score
 *  and BEST-5 table waits for `settled` (the boot frame itself on the Pac-Man board and on every hidden run; frame 397
 *  on Super Pac-Man and frame 806 on Pac & Pal on a live boot, past frame 396's 0xEB3B table build and the self-test
 *  crosshatch). */
export function onBoot() {
  const m = session.machine;
  if (!m) {
    pendingBootHigh = null;
    return;
  }
  if (!m.booted) {
    if (pendingBootHigh === m) pendingBootHigh = null;
    return;
  }
  if (m.justBooted) {
    m.justBooted = false;
    resumed = false;
    session.latched = session.nextLatch ?? latch(settings);
    if (m.kind === 'superpac' && m.version) session.latched.spVersion = m.version;
    session.nextLatch = null;
    session.testSession = false;
    pendingBootHigh = m;
    if (!m.settled) syncUi();
  }
  if (pendingBootHigh === m && m.settled) {
    pendingBootHigh = null;
    if (settings.saveHigh) {
      m.injectHigh(storedHigh(m.kind));
      const table = storedHighTable(m.kind);
      if (table) m.injectHighTable(table);
    }
    syncUi();   // CONT can be offered now, even if the bar already switched to attract.
    session.dirty = true;
    const action = bootAction;
    bootAction = 'restart';
    if (action === 'continue') {
      if (savedGame()) continueGame();
      else showToast('Saved game unavailable. Choose 1P or 2P to start a new game.');
    } else if (action === 'pick' && !overlayOpen()) {
      firstPlayHint(m);
    }
  }
}

/** The board is still in its power-on self-test (not one entered with TEST), which a tap may skip. */
export const inPowerOnTest = (): boolean => {
  const m = session.machine;
  return !!m && !m.booted && !session.serviceSwitch && !session.testSession;
};

/** A tap during the board's own power-on test: run it to its end at full speed (the same state, just sooner). A long
 *  one runs hidden over the next display frames, the screen black (src/app/frame.ts: stepHidden); a tap while it
 *  runs changes nothing. */
export function skipBoot() {
  const m = session.machine;
  if (!m || session.hiddenLeft > 0) return;
  if (spreadsHidden(m)) {
    session.hiddenLeft = HIDDEN_FRAMES;
    session.dirty = true;
    syncUi();
    ensureLoop();
    return;
  }
  for (let k = 0; k < HIDDEN_FRAMES && !m.settled; k++) {
    m.service = session.serviceSwitch;
    m.frame();
  }
  onBoot();
  restartClock();
  session.dirty = true;
  ensureLoop();
}
