// What a frame does (src/app/clock.ts decides when): one video frame of the board with its sound, haptics and
// status changes, and once per display frame the autosave, the bar and the picture.
import type { VibrationPattern } from '../haptics.ts';
import type { Machine } from '../board/machine.ts';
import { renderBoard } from '../board/render.ts';
import { showLamps, syncUi, syncUiIfStatusChanged } from './bar.ts';
import { onBoot } from './cabinet.ts';
import { ctx } from './dom.ts';
import { canvasScale } from './layout.ts';
import { dropSave, saveGame, saveHigh } from './saves.ts';
import { haptics, rawSwitches, session, settings, sound } from './state.ts';

const AUTOSAVE_MS = 4000;
let lastSave = 0;

function vibrate(pattern: VibrationPattern) {
  if (!settings.haptics) return;
  try {
    navigator.vibrate?.(pattern);
  } catch { /* unsupported */ }
}

/** Run the board for one video frame: set its switches, run it, pass its sound registers on, and act on what
 *  happened. */
export function stepBoard(m: Machine) {
  m.service = session.serviceSwitch;
  m.rack = session.rackFrames > 0;
  if (session.rackFrames > 0) session.rackFrames--;
  if (rawSwitches()) {
    // test mode: a swipe or key is a press let go after `dirPulse` frames; then the D-pad, if still held, takes over
    if (session.dirPulse > 0) session.dirPulse--;
    else m.dir = session.padDir;
  }
  const wasInGame = m.inGame;
  m.frame();
  session.dirty = true;

  if (sound.streamActive) {
    if (session.streamReset) {
      sound.flushStream();
      session.streamReset = false;
    }
    sound.pushWsgFrame(m.wsg());
  } else {
    session.streamReset = true;
  }

  const buzz = haptics.update(m.board.mem, m.inMaze);
  if (buzz !== null) vibrate(buzz);

  onBoot();
  if (m.inGame !== wasInGame) {
    saveHigh();
    if (wasInGame && m.booted) dropSave();   // GAME OVER (a reset mid-game keeps the last save)
    syncUi();
  }
}

/** Once per display frame: save the game every few seconds of play, sync the bar if the board's status changed,
 *  and redraw the picture from the board's memory if it is stale. */
export function presentBoard(m: Machine, now: number) {
  if (m.playing && !session.paused && now - lastSave > AUTOSAVE_MS) {
    lastSave = now;
    saveGame();
  }
  syncUiIfStatusChanged(m);
  if (session.dirty) {
    session.dirty = false;
    showLamps();
    const scale = canvasScale();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.imageSmoothingEnabled = false;
    renderBoard(ctx, m.board, session.paused);
  }
}
