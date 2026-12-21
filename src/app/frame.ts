// What a frame does (src/app/clock.ts decides when): one video frame of the board with its sound, haptics and
// status changes, and once per display frame the autosave, the bar and the picture.
import { atLevel, buzzFor, type VibrationPattern } from '../haptics.ts';
import { runHidden } from '../hidden.ts';
import { SCREEN_H, SCREEN_W, type Machine } from '../machine.ts';
import { vibrate } from './android.ts';
import { showLamps, syncUi, syncUiIfStatusChanged } from './bar.ts';
import { endOfGame, onBoot } from './cabinet.ts';
import { restartClock } from './clock.ts';
import { presentCrt } from './crt.ts';
import { ctx } from './dom.ts';
import { canvasScale } from './layout.ts';
import { dropSave, observeScores, saveGame, saveHigh } from './saves.ts';
import { rawSwitches, releaseHeld, session, settings, sound } from './state.ts';

const AUTOSAVE_MS = 4000;
let lastSave = 0;

/** Buzz `pattern` at the HAPTICS setting's strength; nothing when it is OFF. */
export function buzz(pattern: VibrationPattern) {
  const b = atLevel(pattern, settings.haptics);
  if (b) vibrate(b.pattern, b.strength);
}

/** Run the board for one video frame: set its switches, run it, pass its sound registers on, and act on what
 *  happened. */
export function stepBoard(m: Machine) {
  m.service = session.serviceSwitch;
  if (m.service) session.testSession = true;   // the program sees the switch in this frame: it will reset
  m.rack = session.rackFrames > 0;
  // Pac & Pal's name-entry routine (0xB000) runs its first button poll (0xB15C) on the very frame it starts while its
  // edge-latch is 0, so a button held across the post-death GAME OVER banner would lock 'A' into slot 0 before
  // `inNameEntry` is observed; gate the button while dead before name entry starts.
  m.button = session.button !== 0 && !(m.inGame && !m.playing && !m.inNameEntry && m.lives === 0);
  if (session.rackFrames > 0) session.rackFrames--;
  if (rawSwitches() || m.inNameEntry) {
    // test mode and name entry: a swipe or key is a press let go after `dirPulse` frames; then the D-pad or gamepad,
    // if still held, takes over
    if (session.dirPulse > 0) session.dirPulse--;
    else m.dir = session.padDir;
  }
  const wasInGame = m.inGame;
  const wasPlaying = m.playing;
  const wasStartingTurn = m.startingTurn;
  const wasInNameEntry = m.inNameEntry;
  m.frame();
  observeScores(m);
  session.dirty = true;

  if (sound.streamActive) {
    if (session.streamReset) {
      sound.flushStream();
      session.streamReset = false;
    }
    sound.pushFrame(m.soundFrame());
  } else {
    session.streamReset = true;
  }

  const event = buzzFor(m.events());
  if (event !== null) buzz(event);

  onBoot();
  // The game-over banner precedes attract by several seconds. Retire the previous life immediately, unless the other
  // player still has lives: the last save is then all there is of the game until their turn is under way.
  // Pac & Pal can go straight into the next player's start tune without leaving the game.
  if (m.inGame && !session.testSession && !m.skipping) {
    if (m.startingTurn && !wasStartingTurn) {
      dropSave();
      saveGame();
    } else if ((wasPlaying || wasStartingTurn) && !m.playing && !m.startingTurn && !m.otherPlayerIn) {
      dropSave();
    }
  }
  if (m.inNameEntry !== wasInNameEntry) {
    if (m.inNameEntry) {
      // entering name entry: centre the stick carried from maze play, let go of any held touch/button, and drop the
      // stale pre-death RESUME LEVEL save now rather than waiting for attract (kept while the other player is still in)
      m.dir = -1;
      session.dirPulse = 0;
      releaseHeld();
      if (m.booted && !session.testSession && !m.otherPlayerIn) dropSave();
      saveHigh();
      syncUi();
    } else {
      // leaving name entry: drop any leftover pulse direction (e.g. before P2's turn in 2P) and save completed initials
      m.dir = -1;
      session.dirPulse = 0;
      saveHigh();
    }
  }
  if (m.inGame !== wasInGame) {
    saveHigh();
    // GAME OVER. A reset mid-game keeps the last save, the one TEST brings too: Pac & Pal's program reports itself
    // booted for a frame after its game has ended there (src/app/saves.ts: saveGame)
    if (wasInGame && m.booted && !session.testSession) endOfGame(m);
    syncUi();
  }
}

/** A display frame gives a hidden run's frames about this long at most (the frame that crosses it still runs whole),
 *  so that the page keeps drawing and taking input on a slow phone too. */
const HIDDEN_BUDGET_MS = 20;

/** One display frame's share of a hidden run spread over display frames (src/hidden.ts; started by QUIT or a tap
 *  that skips the self-test, src/app/cabinet.ts). Its frames take no sound frame and no game event, as in a run done
 *  in one call. When it is over, act on the boot as that run does (the kept high score goes back), start the board's
 *  time from now, and flush the sound stream before its next frame. */
export function stepHidden(m: Machine) {
  session.hiddenLeft = runHidden(m, session.hiddenLeft, () => performance.now(), HIDDEN_BUDGET_MS);
  if (session.hiddenLeft > 0) return;
  onBoot();
  restartClock();
  session.streamReset = true;
  session.dirty = true;
  syncUi();
}

/** Once per display frame: save the game every few seconds of play, sync the bar if the board's status changed,
 *  and redraw the board's picture if it is stale (black while a hidden run is under way): through the CRT shader
 *  with SCREEN EFFECT CRT (src/app/crt.ts), else on #screen. */
export function presentBoard(m: Machine, now: number) {
  if (m.playing && !session.paused && now - lastSave > AUTOSAVE_MS) {
    lastSave = now;
    saveGame();
  }
  syncUiIfStatusChanged(m);
  if (session.dirty) {
    session.dirty = false;
    showLamps();
    if (presentCrt(m, session.hiddenLeft > 0, session.paused)) return;
    const scale = canvasScale();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.imageSmoothingEnabled = false;
    if (session.hiddenLeft > 0) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
    } else {
      m.render(ctx, session.paused);
    }
  }
}
