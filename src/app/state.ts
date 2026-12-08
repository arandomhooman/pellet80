// What the app modules share: the settings, the sound driver, the imported ROM chips and the session. It imports no
// other app module except storage, so any of them can import it without forming a cycle.
import { loadSettings, type Settings } from '../settings.ts';
import { LiveSound } from '../stream-audio.ts';
import { Confirm, type UiState } from '../ui.ts';
import type { Machine } from '../machine.ts';
import type { ChipPool } from '../board/romset.ts';
import { store } from './storage.ts';

/** The physical switches and the app options: the SETTINGS screen sets them (saved at once). The machine reads its
 *  switches live; its program takes the latched ones (src/settings.ts: LATCHED) in at each reset. */
export const settings: Settings = loadSettings();

/** The board's sound chip is synthesized on a dedicated AudioWorklet thread; this is its main-thread driver. */
export const sound = new LiveSound();

/** The MAME ROM chips the user has imported, read from IndexedDB at startup. */
export const chipPool: ChipPool = {};

/** Two-step confirms on the bar (src/ui.ts): QUIT, and 1P / 2P over a saved game. */
export const quitConfirm = new Confirm(3000);
export const startConfirm = new Confirm(3000);

/** What is running and how the cabinet's switches stand. One object, so every module sees the same values; each
 *  field names the modules that write it. */
export interface Session {
  /** The board of the game picked (null until one is). While the picker shows, it is neither run nor drawn.
   *  Written by picker.ts (power-on) and roms.ts (its ROMs were removed). */
  machine: Machine | null;
  /** The board is held between frames. Written by cabinet.ts (pause, QUIT, CONT) and picker.ts (power-on). */
  paused: boolean;
  /** The SOUND button. Written by cabinet.ts. */
  muted: boolean;
  /** The service (TEST) switch: a toggle on the bar, not saved (a cabinet is powered on with it OFF). Turned ON in
   *  attract or play, the program resets itself, runs its self-test and stays in test mode. Written by cabinet.ts
   *  and picker.ts (power-on). */
  serviceSwitch: boolean;
  /** The board's program was entered with the service switch (test mode, its exit grid, the hidden picture): TEST
   *  stays on the bar until the game starts again, also while the switch is OFF in between. Set by frame.ts with the
   *  first frame the program runs with the switch on, cleared by cabinet.ts (the next boot) and picker.ts
   *  (power-on). */
  testSession: boolean;
  /** Frames the rack-test switch stays closed after SKIP. Written by cabinet.ts, counted down by
   *  frame.ts, cleared by picker.ts (power-on). */
  rackFrames: number;
  /** The D-pad direction held (-1: none). Written by controls.ts, cleared by releaseHeld. */
  padDir: number;
  /** Frames left of a swipe or key press in test mode, where the joystick is a press and release. Written by
   *  controls.ts, counted down by frame.ts, cleared by picker.ts (power-on). */
  dirPulse: number;
  /** The game's button (Machine.button), one bit per source holding it (BUTTON_TOUCH, BUTTON_KEY, BUTTON_PAD).
   *  Written by controls.ts, cleared by releaseHeld. */
  button: number;
  /** Frames left of a hidden run spread over display frames (QUIT's power-on or a skipped self-test on a board whose
   *  hidden run is long: Machine.hiddenBatch); 0: none under way. While one runs the screen is black, the board's
   *  switches stay as the run found them, and no sound frame or game event is taken. Written by cabinet.ts (start),
   *  frame.ts (each display frame) and picker.ts (power-on). */
  hiddenLeft: number;
  /** The audio stream stood still (muted, suspended, not open yet): flush it before the next frame is pushed, so
   *  stale frames are not played. Written by cabinet.ts, frame.ts and picker.ts. */
  streamReset: boolean;
  /** The picture on the canvas is stale; the next display frame redraws it. Set by whoever changes what it shows,
   *  cleared by frame.ts. */
  dirty: boolean;
  /** The switches the board's program took in at its last reset (src/settings.ts: latch), which the SETTINGS screen
   *  compares with the switches as they stand to offer RESTART TO APPLY. Null from a power-on until the board's first
   *  boot. CONT does not change it: the game it puts back runs on whatever switches it was started with, which the
   *  app does not know. Written by cabinet.ts (each boot) and picker.ts (power-on). */
  latched: Settings | null;
  /** The switches as they stood when a reset began (a power-on, or TEST turned off, after which the program resets),
   *  for the boot it leads to; null when no such reset is under way. The program reads them during its start-up, so
   *  a change made in between is taken as still pending: RESTART TO APPLY may then be offered for a change the board
   *  has, but never missing for one it lacks. Written by cabinet.ts and picker.ts. */
  nextLatch: Settings | null;
}

export const session: Session = {
  machine: null,
  paused: false,
  muted: store.get('muted') === '1',
  serviceSwitch: false,
  testSession: false,
  rackFrames: 0,
  padDir: -1,
  dirPulse: 0,
  button: 0,
  hiddenLeft: 0,
  streamReset: false,
  dirty: true,
  latched: null,
  nextLatch: null,
};

/** What holds the game's button: the on-screen button, the keyboard, a gamepad. */
export const BUTTON_TOUCH = 1, BUTTON_KEY = 2, BUTTON_PAD = 4;

/** What else a held control keeps besides the session (the pointer it follows, its lit look), and how to let go of
 *  it: controls.ts adds these. */
const heldParts: (() => void)[] = [];
export const onReleaseHeld = (release: () => void) => { heldParts.push(release); };

/** Let go of everything held: the game's button from every source, the D-pad, a swipe under way. For whatever can
 *  end a press without its release ever arriving: the window losing focus (MainActivity's call too) or being hidden,
 *  and a game switch. A control that still follows a pointer would wait for that pointer forever, and take no other
 *  press. */
export function releaseHeld() {
  session.button = 0;
  session.padDir = -1;
  for (const release of heldParts) release();
}

/** The self-test and test mode read the raw switches: starts held while pressed, and the joystick pressed and let
 *  go (the hidden picture's joystick test wants each press released completely). */
export const rawSwitches = (): boolean => {
  const m = session.machine;
  return !!m && (session.serviceSwitch || !m.booted);
};

/** A start button would start a game: the board is on a start screen with enough credits (-1: free play). */
export const canStart = (players: 1 | 2): boolean => {
  const m = session.machine;
  return !!m && m.booted && !m.inGame && (m.credits === -1 || m.credits >= players);
};

/** The state the bar, Back and keep-screen-on rules work from (src/ui.ts). */
export function uiState(): UiState {
  const m = session.machine;
  return {
    svc: !!m && (session.serviceSwitch || !m.booted),
    testSession: session.testSession,
    serviceSwitch: session.serviceSwitch,
    idle: !m || !m.inGame,
    paused: session.paused,
    freePlay: m && m.booted ? m.credits === -1 : settings.coinage === 'free',
    rackTest: !!m && m.rackFitted,
    showTest: settings.showTest && (!m || m.features.testMode),
  };
}
