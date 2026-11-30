// Wiring: the bar's buttons, the keyboard, touch and gamepads, each to the cabinet operation it stands for.
import { setupGamepad, setupInput, type Dir } from '../input.ts';
import { barMode } from '../ui.ts';
import type { Machine } from '../board/machine.ts';
import {
  continueGame, inPowerOnTest, pressQuit, pressRack, pressSwitch, releaseSwitch, setPaused, setServiceSwitch,
  skipBoot, start, toggleMute, SWITCH_BUTTON, type Switch,
} from './cabinet.ts';
import {
  coinBtn, contBtn, gameBtn, muteBtn, overlayOpen, p1Btn, p2Btn, pauseBtn, quitBtn, rackBtn, setBtn, testBtn,
} from './dom.ts';
import { handleBack } from './lifecycle.ts';
import { showPicker } from './picker.ts';
import { saveHigh } from './saves.ts';
import { openSettings } from './settings-screen.ts';
import { rawSwitches, session, settings, sound, uiState } from './state.ts';

/** Audio may only start after a user activation; for touch that is pointerup / click, not pointerdown (HTML
 *  activation rules), so the switch buttons, which act on pointerdown, get their sound unlocked here. */
export function wireAudioUnlock() {
  addEventListener('pointerup', () => { void sound.unlock(); });
  addEventListener('click', () => { void sound.unlock(); });
  addEventListener('keydown', () => { void sound.unlock(); });
}

/** The cabinet's switches (COIN, 1P, 2P, TEST, rack test) act on pointerdown: a synthetic or multi-finger touch
 *  never produces a click, and the hidden-picture sequence needs TEST flipped while both starts are held. */
function onPress(button: HTMLElement, action: () => void) {
  button.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    action();
  });
}

export function wireBarButtons() {
  pauseBtn.addEventListener('click', () => setPaused(!session.paused));
  muteBtn.addEventListener('click', toggleMute);
  quitBtn.addEventListener('click', pressQuit);

  for (const k of ['coin', 'start1', 'start2'] as const) {
    const button = SWITCH_BUTTON[k];
    onPress(button, () => pressSwitch(k));
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
      button.addEventListener(ev, () => releaseSwitch(k));
    }
  }
  onPress(testBtn, () => {
    void sound.unlock();
    setServiceSwitch(!session.serviceSwitch);
  });
  onPress(contBtn, () => {
    void sound.unlock();
    continueGame();
  });
  gameBtn.addEventListener('click', () => {
    if (barMode(uiState()) !== 'attract') return;
    saveHigh();
    showPicker();
  });
  setBtn.addEventListener('click', openSettings);
  onPress(rackBtn, pressRack);
}

/** Keys for desktop testing: R is SKIP, Escape is Android Back, 5 is COIN, 1 and 2 are the start buttons (held
 *  like them). The steering keys are in src/input.ts. */
export function wireKeyboard() {
  addEventListener('keydown', (e) => {
    if (e.key === 'r' || e.key === 'R') pressRack();
  });
  const KEY_SWITCH: Record<string, Switch> = { '5': 'coin', '1': 'start1', '2': 'start2' };
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.repeat) {
      handleBack();
      return;
    }
    const k = KEY_SWITCH[e.key];
    if (k && !e.repeat && !overlayOpen() && !SWITCH_BUTTON[k].hidden) pressSwitch(k);
  });
  addEventListener('keyup', (e) => {
    const k = KEY_SWITCH[e.key];
    if (k) releaseSwitch(k);
  });
}

/** The board the controls act on: none while a screen covers the game. */
const playable = (): Machine | null => (overlayOpen() ? null : session.machine);

/** Swipes, steering keys and the on-screen D-pad (src/input.ts). */
function wireTouch() {
  const steer = (d: Dir) => {
    const m = playable();
    if (!m) return;
    // test mode: a press, let go after 8 frames (the test program polls every 5.25) unless the D-pad is still held
    if (rawSwitches()) {
      m.dir = d;
      session.dirPulse = 8;
      return;
    }
    if (session.paused) setPaused(false);
    else if (!m.inGame) return;   // start screens: COIN, then 1P / 2P
    m.dir = d;   // held, as a joystick left in that direction; as on screen (Machine mirrors it while flipped)
  };
  const tap = () => {
    const m = playable();
    if (!m) return;
    void sound.unlock();
    if (inPowerOnTest()) skipBoot();
    else if (session.paused) setPaused(false);
  };
  setupInput(steer, tap, () => settings.swipe, (d) => { session.padDir = d; });
}

/** Bluetooth / USB gamepads: D-pad or stick steers, Select / X is COIN, Start is 1P or pause, Y is 2P, A continues
 *  or starts, B is Back. */
function wireGamepad() {
  setupGamepad({
    onDir: (d) => {
      const m = playable();
      if (!m) return;
      void sound.unlock();
      if (rawSwitches()) {
        session.padDir = d;
        m.dir = d;
        session.dirPulse = 8;
        return;
      }
      if (session.paused) setPaused(false);
      else if (!m.inGame) return;
      m.dir = d;
    },
    onDirRelease: () => { session.padDir = -1; },
    onCoin: () => {
      if (!playable() || coinBtn.hidden) return;
      pressSwitch('coin');
    },
    onStart1: () => {
      const m = playable();
      if (!m) return;
      void sound.unlock();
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
      void sound.unlock();
      if (rawSwitches()) {
        if (!p2Btn.hidden) pressSwitch('start2');
      } else if (!m.inGame && !p2Btn.hidden) {
        start(2);
      }
    },
    onStart2Release: () => { releaseSwitch('start2'); },
    onPrimary: () => {
      const m = playable();
      if (!m) return;
      void sound.unlock();
      if (inPowerOnTest()) {
        skipBoot();
      } else if (session.paused) {
        setPaused(false);
      } else if (!m.inGame) {
        if (!contBtn.hidden) continueGame();
        else if (!p1Btn.hidden) start(1);
      }
    },
    onBack: () => { handleBack(); },
  });
}

export function wireSteering() {
  wireTouch();
  wireGamepad();
}
