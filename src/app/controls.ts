// Wiring: the bar's buttons, the keyboard, touch and gamepads, each to the cabinet operation it stands for.
import { setupGamepad, setupInput, type Dir } from '../input.ts';
import { barMode } from '../ui.ts';
import type { Machine } from '../machine.ts';
import {
  continueGame, gesture, inPowerOnTest, pressQuit, pressRack, pressSwitch, releaseSwitch, setPaused,
  setServiceSwitch, skipBoot, start, toggleMute, SWITCH_BUTTON, type Switch,
} from './cabinet.ts';
import {
  coinBtn, contBtn, fireEl, gameBtn, muteBtn, overlayOpen, p1Btn, p2Btn, pauseBtn, quitBtn, rackBtn, setBtn, testBtn,
} from './dom.ts';
import { bindGamepadFocus, handleBack } from './lifecycle.ts';
import {
  menuDir, menuDirHeld, menuDirPressed, menuDirReleased, menuOpen, menuPress, padUsed, wireMenus,
} from './menu.ts';
import { showPicker } from './picker.ts';
import { saveHigh } from './saves.ts';
import { openSettings } from './settings-screen.ts';
import {
  BUTTON_KEY, BUTTON_PAD, BUTTON_TOUCH, onReleaseHeld, rawSwitches, session, settings, sound, uiState,
} from './state.ts';

/** Audio may only start after a user activation; for touch that is pointerup / click, not pointerdown (HTML
 *  activation rules), so the switch buttons, which act on pointerdown, get their sound unlocked here. */
export function wireAudioUnlock() {
  addEventListener('pointerup', () => { void sound.unlock(); });
  addEventListener('click', () => { void sound.unlock(); });
  addEventListener('keydown', () => { void sound.unlock(); });
}

/** A tap's click goes to the button under the finger when it lifts, which need not be the one it pressed. CONT, the
 *  cabinet switches and a tap that skips the self-test act on the press and change the bar at once (CONT brings up
 *  the pause bar, with SOUND or RESUME where CONT was), and the bar can also change under a resting finger when a
 *  game ends. A click that lands on a different button from the one its pointer pressed is dropped. Each pointer is
 *  followed on its own, so a tap on PAUSE while another finger holds the D-pad still counts. Clicks from the
 *  keyboard or accessibility services (detail 0), and clicks whose press was not seen, pass. */
export function wireTapGuard() {
  const pressedOn = new Map<number, Element | null>();   // pointerId -> the button its press began on
  const buttonOf = (t: EventTarget | null) => (t instanceof Element ? t.closest('button') : null);
  addEventListener('pointerdown', (e) => {
    pressedOn.set(e.pointerId, buttonOf(e.target));
    if (pressedOn.size > 16) pressedOn.delete(pressedOn.keys().next().value!);   // pointers that never clicked
  }, true);
  addEventListener('click', (e) => {
    const id = (e as PointerEvent).pointerId;
    if (e.detail === 0 || !pressedOn.has(id)) return;
    const pressed = pressedOn.get(id);
    pressedOn.delete(id);
    if (buttonOf(e.target) !== pressed) {
      e.stopImmediatePropagation();
      e.preventDefault();
    }
  }, true);
}

/** The cabinet's switches (COIN, 1P, 2P, TEST, rack test) act on pointerdown: a synthetic or multi-finger touch
 *  never produces a click, and the hidden-picture sequence needs TEST flipped while both starts are held. */
function onPress(button: HTMLButtonElement, action: () => void, release?: () => void) {
  button.addEventListener('pointerdown', (e) => {
    if (overlayOpen() || button.hidden || button.disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    action();
  });
  // Keyboard and accessibility activation send a click without the pointer press.
  button.addEventListener('click', (e) => {
    if (e.detail !== 0 || overlayOpen() || button.hidden || button.disabled) return;
    action();
    release?.();
  });
}

export function wireBarButtons() {
  // A screen over the game (SETTINGS, the picker, MANAGE ROMS) covers the bar from a finger, but not from a keyboard's
  // Tab and Enter or a screen reader: the bar does nothing under one.
  const onBar = (action: () => void) => () => { if (!overlayOpen()) action(); };
  pauseBtn.addEventListener('click', onBar(() => setPaused(!session.paused)));
  muteBtn.addEventListener('click', onBar(toggleMute));
  quitBtn.addEventListener('click', onBar(pressQuit));

  for (const k of ['coin', 'start1', 'start2'] as const) {
    const button = SWITCH_BUTTON[k];
    onPress(button, () => pressSwitch(k), () => releaseSwitch(k));
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
      button.addEventListener(ev, () => releaseSwitch(k));
    }
  }
  onPress(testBtn, () => {
    gesture();
    setServiceSwitch(!session.serviceSwitch);
  });
  onPress(contBtn, () => {
    gesture();
    continueGame();
  });
  gameBtn.addEventListener('click', () => {
    if (overlayOpen() || barMode(uiState()) !== 'attract') return;
    saveHigh();
    showPicker();
  });
  setBtn.addEventListener('click', onBar(openSettings));
  onPress(rackBtn, pressRack);
}

/** Keys for desktop testing: R is SKIP, P is PAUSE / RESUME, M is SOUND, Escape is Android Back, 5 is COIN, 1 and 2
 *  are the start buttons (held like them), X is the game's button, and so is Enter (a TV remote's OK) in play. The
 *  steering keys are in src/input.ts. */
export function wireKeyboard() {
  const KEY_SWITCH: Record<string, Switch> = { '5': 'coin', '1': 'start1', '2': 'start2' };
  addEventListener('keydown', (e) => {
    // SKIP only where its button shows (in play, RACK TEST fitted): a press kept from a paused game or from under a
    // screen would skip the level on the first frames after it
    if ((e.key === 'r' || e.key === 'R') && !overlayOpen() && !rackBtn.hidden) pressRack();
    const ok = e.key === 'Enter' && !menuOpen() && !inPowerOnTest() && !(e.target as Element | null)?.closest('button');
    if ((e.key === 'x' || e.key === 'X' || ok) && !e.repeat) pressButton(BUTTON_KEY);
    // P and M act only where PAUSE and SOUND would: on the bar, with no screen over it
    if ((e.key === 'p' || e.key === 'P') && !e.repeat && !overlayOpen() && !pauseBtn.hidden) {
      setPaused(!session.paused);
    }
    if ((e.key === 'm' || e.key === 'M') && !e.repeat && !overlayOpen() && !muteBtn.hidden) toggleMute();
    if (e.key === 'Escape' && !e.repeat) {
      handleBack();
      return;
    }
    const k = KEY_SWITCH[e.key];
    if ((e.key === 'c' || e.key === 'C') && !e.repeat && !overlayOpen() && !contBtn.hidden) {
      gesture();
      continueGame();
    }
    if (k && !e.repeat && !overlayOpen() && !SWITCH_BUTTON[k].hidden) pressSwitch(k);
  });
  addEventListener('keyup', (e) => {
    if (e.key === 'x' || e.key === 'X' || e.key === 'Enter') releaseButton(BUTTON_KEY);
    const k = KEY_SWITCH[e.key];
    if (k) releaseSwitch(k);
  });
}

/** The board the controls act on: none while a screen covers the game. */
const playable = (): Machine | null => (overlayOpen() ? null : session.machine);
/** The board the stick acts on: none also while a hidden run is under way, whose switches stay as it found them
 *  (the D-pad still lights, and takes over once the run is over). */
const steerable = (): Machine | null => (session.hiddenLeft > 0 ? null : playable());

/** Press the game's button from `source` (BUTTON_*): held in play and in test mode, and a press while paused resumes
 *  the game. On the start screens it does nothing, like the stick. */
function pressButton(source: number) {
  const m = playable();
  if (!m || !m.features.button) return;
  gesture();
  if (!m.inGame && !rawSwitches()) return;
  if (session.paused) setPaused(false);
  session.button |= source;
}
const releaseButton = (source: number) => { session.button &= ~source; };

/** The on-screen button: held while a finger is on it. It follows that one finger (pointer) and takes no other press
 *  until it lifts, or until releaseHeld (src/app/state.ts) lets go of it. */
function wireFireButton() {
  let pid: number | null = null;
  const end = (e: PointerEvent) => {
    if (e.pointerId !== pid) return;
    pid = null;
    fireEl.classList.remove('on');
    releaseButton(BUTTON_TOUCH);
  };
  fireEl.addEventListener('pointerdown', (e) => {
    if (pid !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    pid = e.pointerId;
    try { fireEl.setPointerCapture(e.pointerId); } catch { /* unsupported */ }
    fireEl.classList.add('on');
    pressButton(BUTTON_TOUCH);
  });
  fireEl.addEventListener('pointerup', end);
  fireEl.addEventListener('pointercancel', end);
  fireEl.addEventListener('lostpointercapture', end);
  onReleaseHeld(() => {
    pid = null;
    fireEl.classList.remove('on');
  });
}

/** Swipes, steering keys and the on-screen D-pad (src/input.ts). */
function wireTouch() {
  const steer = (d: Dir) => {
    const m = steerable();
    if (!m) return;
    // test mode: a press, let go after 8 frames (the test program polls every 5.25) unless the D-pad is still held
    if (rawSwitches()) {
      m.dir = d;
      session.dirPulse = 8;
      return;
    }
    if (session.paused) setPaused(false);
    else if (!m.inGame) return;   // start screens: COIN, then 1P / 2P
    if (m.inNameEntry) {
      // name entry: a swipe or key pulses 3 frames (one letter on both Super Pac-Man and Pac & Pal), while a held
      // on-screen D-pad repeats via session.padDir once the pulse ends and stops on release
      m.dir = d;
      session.dirPulse = 3;
      return;
    }
    m.dir = d;   // held, as a joystick left in that direction; as on screen (Machine mirrors it while flipped)
  };
  // A tap on the picture skips the power-on self-test. It does not resume a paused game: a finger that brushes the
  // screen must not start it again. RESUME, a swipe, the D-pad, the game's button and the Enter key resume.
  const tap = (fromKey: boolean) => {
    const m = playable();
    if (!m) return;
    gesture();
    if (inPowerOnTest()) skipBoot();
    else if (fromKey && session.paused) setPaused(false);
  };
  onReleaseHeld(setupInput(steer, tap, () => settings.swipe, (d) => { session.padDir = d; }, {
    open: menuOpen,
    dir: menuDir,
    press: menuPress,
  }, () => !!session.machine?.inNameEntry));
}

/** Bluetooth / USB gamepads: D-pad or stick steers, Select / X is COIN, Start is 1P or pause, Y is 2P, A continues
 *  or starts (and is the game's button in play), B is Back, R1 is SET and L1 is QUIT where they show on the bar. On
 *  the picker, SETTINGS and MANAGE ROMS the D-pad or stick moves the focus between the controls and A presses the
 *  focused one (src/app/menu.ts); the other buttons do nothing there except B. */
function wireGamepad() {
  const focus = setupGamepad({
    onDisconnect: () => {
      if (session.machine?.inGame && !session.paused) setPaused(true);
    },
    onDir: (d) => {
      if (menuOpen()) {
        menuDirPressed(d);
        return;
      }
      const m = steerable();
      if (!m) return;
      gesture();
      if (rawSwitches()) {
        session.padDir = d;
        m.dir = d;
        session.dirPulse = 8;
        return;
      }
      if (session.paused) setPaused(false);
      else if (!m.inGame) return;
      if (m.inNameEntry) {
        session.padDir = d;
        m.dir = d;
        session.dirPulse = 3;
        return;
      }
      m.dir = d;
    },
    onDirHold: (d) => { if (menuOpen()) menuDirHeld(d); },
    onDirRelease: () => {
      session.padDir = -1;
      menuDirReleased();
    },
    onCoin: () => {
      if (!playable() || coinBtn.hidden) return;
      pressSwitch('coin');
    },
    onStart1: () => {
      const m = playable();
      if (!m) return;
      gesture();
      if (inPowerOnTest()) {
        skipBoot();
      } else if (rawSwitches()) {
        if (!p1Btn.hidden) pressSwitch('start1');
      } else if (m.inGame && !session.serviceSwitch) {
        setPaused(!session.paused);
      } else if (!p1Btn.hidden) {
        start(1);
      }
    },
    onStart1Release: () => { releaseSwitch('start1'); },
    onStart2: () => {
      const m = playable();
      if (!m) return;
      gesture();
      if (rawSwitches()) {
        if (!p2Btn.hidden) pressSwitch('start2');
      } else if (!m.inGame && !p2Btn.hidden) {
        start(2);
      }
    },
    onStart2Release: () => { releaseSwitch('start2'); },
    onPrimary: () => {
      if (menuOpen()) {
        menuPress();
        return;
      }
      const m = playable();
      if (!m) return;
      gesture();
      if (inPowerOnTest()) {
        skipBoot();
      } else if (m.features.button && (m.inGame || rawSwitches())) {
        pressButton(BUTTON_PAD);
      } else if (session.paused) {
        setPaused(false);
      } else if (!m.inGame) {
        if (!contBtn.hidden) continueGame();
        else if (!p1Btn.hidden) start(1);
      }
    },
    onPrimaryRelease: () => { releaseButton(BUTTON_PAD); },
    onBack: () => {
      padUsed();   // a screen Back uncovers or opens (the picker) shows its focus
      handleBack();
    },
    onQuit: () => { if (!overlayOpen() && !quitBtn.hidden) pressQuit(); },
    onSettings: () => {
      if (overlayOpen() || setBtn.hidden) return;
      padUsed();
      openSettings();
    },
  });
  bindGamepadFocus(focus);
}

export function wireSteering() {
  wireMenus();
  wireTouch();
  wireFireButton();
  wireGamepad();
}
