// The bar, TEST button, Back button and keep-screen-on rules, and the two-step confirm used by QUIT and by 1P / 2P over
// a saved game. Pure: src/app/state.ts builds the UiState, src/app/bar.ts applies the result; test/ui.ts checks it.

export interface UiState {
  /** The board runs its built-in diagnostic program: the power-on self-test, or test mode. */
  svc: boolean;
  /** That program was entered with the service switch: test mode, its exit grid and the hidden-picture sequence, until
   *  the game starts again. False for the plain power-on self-test. */
  testSession: boolean;
  /** The service (TEST) switch. */
  serviceSwitch: boolean;
  /** No game in progress: the attract list, the coin screen or the demo. */
  idle: boolean;
  paused: boolean;
  freePlay: boolean;
  /** RACK TEST fitted. */
  rackTest: boolean;
  /** TEST BUTTONS setting. */
  showTest: boolean;
}

/** boot = the power-on self-test, test = test mode (entered with TEST), attract = title / coin screen / demo,
 *  play = a game running, paused = a game paused. */
export type BarMode = 'boot' | 'test' | 'attract' | 'play' | 'paused';
export function barMode(s: UiState): BarMode {
  if (s.svc) return s.testSession || s.serviceSwitch ? 'test' : 'boot';
  if (s.idle) return 'attract';
  return s.paused ? 'paused' : 'play';
}

/** TEST shows while the service switch is ON or its test session runs (so it can be turned off, and on again for the
 *  hidden picture), and with TEST BUTTONS ON on the start screens and while paused. Never in play or during the
 *  power-on self-test. */
export function testVisible(s: UiState): boolean {
  const m = barMode(s);
  return s.serviceSwitch || m === 'test' || (s.showTest && (m === 'attract' || m === 'paused'));
}

export interface BarButtons {
  test: boolean;
  skip: boolean;
  quit: boolean;
  coin: boolean;
  p1: boolean;
  p2: boolean;
  set: boolean;
  sound: boolean;
  pause: boolean;
}
/** Which bar buttons show. In play only PAUSE, SOUND, COIN (not in free play) and SKIP (rack test fitted); paused adds
 *  QUIT, SET and TEST and drops COIN and SKIP; the start screens and test mode have COIN, 1P, 2P and SET. In test mode
 *  COIN, 1P and 2P are the raw switches, so COIN shows even in free play. SETTINGS opened over a paused game lets only
 *  the app's own options change (src/settings.ts: IN_GAME). */
export function barButtons(s: UiState): BarButtons {
  const m = barMode(s), start = m === 'attract' || m === 'test';
  return {
    test: testVisible(s),
    skip: m === 'play' && s.rackTest,
    quit: m === 'paused',
    coin: m === 'test' || ((m === 'attract' || m === 'play') && !s.freePlay),
    p1: start, p2: start, set: start || m === 'paused',
    sound: true,
    pause: m === 'play' || m === 'paused',
  };
}

/** The screen may stay on only while a game is being played (not paused, not attract, not test mode). */
export const keepScreenOn = (s: UiState): boolean => barMode(s) === 'play';

/** Android Back over the game: close the settings screen, pause a running game, go from a title screen or the
 *  power-on self-test to the game picker, otherwise let the app go to the background, as Home does (a paused game
 *  was saved when it paused). */
export type BackAction = 'close' | 'pause' | 'picker' | 'exit';
export function backAction(s: UiState, settingsOpen: boolean): BackAction {
  if (settingsOpen) return 'close';
  const mode = barMode(s);
  if (mode === 'play') return 'pause';
  return mode === 'attract' || mode === 'boot' ? 'picker' : 'exit';
}

/** A two-step confirm: the first press arms it for `ms`; a second press of the same button within that time
 *  confirms. */
export class Confirm {
  readonly ms: number;
  private key: string | null = null;
  private until = 0;

  constructor(ms = 3000) {
    this.ms = ms;
  }

  /** True when this press confirms (and disarms); otherwise arms, or re-arms, for `key`. */
  press(key: string, now: number): boolean {
    if (this.armed(key, now)) {
      this.disarm();
      return true;
    }
    this.key = key;
    this.until = now + this.ms;
    return false;
  }

  armed(key: string, now: number): boolean {
    return this.key === key && now < this.until;
  }

  disarm() {
    this.key = null;
    this.until = 0;
  }
}
