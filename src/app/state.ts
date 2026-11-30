// What the app modules share: the settings, the sound driver, the imported ROM chips and the session. It imports no
// other app module except storage, so any of them can import it without forming a cycle.
import { Haptics } from '../haptics.ts';
import { loadSettings, type Settings } from '../settings.ts';
import { LiveSound } from '../stream-audio.ts';
import { Confirm, type UiState } from '../ui.ts';
import type { Machine } from '../board/machine.ts';
import type { ChipPool } from '../board/romset.ts';
import { store } from './storage.ts';

/** The physical switches and the app options: the SETTINGS screen sets them (saved at once). The board reads its
 *  switches live (DSW1, the cabinet bit, rack test); its program takes the DIPs in at each reset. */
export const settings: Settings = loadSettings();

/** The 96 kHz Namco WSG synthesis runs on the dedicated AudioWorklet thread; this is its main-thread driver. */
export const sound = new LiveSound();

/** The MAME ROM chips the user has imported, read from IndexedDB at startup. */
export const chipPool: ChipPool = {};

/** Remembers the last frame's game events, so each one buzzes once (src/haptics.ts). */
export const haptics = new Haptics();

/** Two-step confirms on the bar (src/ui.ts): QUIT, and 1P / 2P over a saved game. */
export const quitConfirm = new Confirm(3000);
export const startConfirm = new Confirm(3000);

/** What is running and how the cabinet's switches stand. One object, so every module sees the same values; each
 *  field names the modules that write it. */
export interface Session {
  /** The board of the game picked (null until one is). While the picker shows, it is neither run nor drawn.
   *  Written by picker.ts (power-on) and roms.ts (its ROMs were removed). */
  machine: Machine | null;
  /** CRC-32 of the running program image: a saved game belongs to exactly one image. Written by picker.ts. */
  romCrc: number;
  /** The board is held between frames. Written by cabinet.ts (pause, QUIT, CONT) and picker.ts (power-on). */
  paused: boolean;
  /** The SOUND button. Written by cabinet.ts. */
  muted: boolean;
  /** The service (TEST) switch, IN1 bit 4: a toggle on the bar, not saved (a cabinet is powered on with it OFF).
   *  Turned ON in attract or play, the program resets itself (0x01CC: jp 0), runs its self-test and stays in test
   *  mode. Written by cabinet.ts and picker.ts (power-on). */
  serviceSwitch: boolean;
  /** The board's program was entered with the service switch (test mode, its exit grid, the hidden picture): TEST
   *  stays on the bar until the game starts again, also while the switch is OFF in between. Written by cabinet.ts
   *  and picker.ts (power-on). */
  testSession: boolean;
  /** Frames the rack-test switch (IN0 bit 4) stays closed after SKIP. Written by cabinet.ts, counted down by
   *  frame.ts, cleared by picker.ts (power-on). */
  rackFrames: number;
  /** The D-pad direction held (-1: none). Written by controls.ts and picker.ts (power-on). */
  padDir: number;
  /** Frames left of a swipe or key press in test mode, where the joystick is a press and release. Written by
   *  controls.ts, counted down by frame.ts, cleared by picker.ts (power-on). */
  dirPulse: number;
  /** The audio stream stood still (muted, suspended, not open yet): flush it before the next frame is pushed, so
   *  stale frames are not played. Written by cabinet.ts, frame.ts and picker.ts. */
  streamReset: boolean;
  /** The picture on the canvas is stale; the next display frame redraws it. Set by whoever changes what it shows,
   *  cleared by frame.ts. */
  dirty: boolean;
}

export const session: Session = {
  machine: null,
  romCrc: 0,
  paused: false,
  muted: store.get('muted') === '1',
  serviceSwitch: false,
  testSession: false,
  rackFrames: 0,
  padDir: -1,
  dirPulse: 0,
  streamReset: false,
  dirty: true,
};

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
    rackTest: settings.rackTest,
    showTest: settings.showTest,
  };
}
