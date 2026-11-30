// The SETTINGS screen, opened by SET from the title screens or test mode. Its rows, sections and help texts are data
// in src/settings.ts; this builds them, and applies and saves each change at once.
import {
  isLatched, markPadExplicit, nextValue, NOTE, ROWS, saveSettings, SECTIONS, valueLabel, type Row, type Settings,
} from '../settings.ts';
import { Confirm } from '../ui.ts';
import { BUZZ } from '../haptics.ts';
import type { GameKind } from '../board/romset.ts';
import { showToast, syncUi } from './bar.ts';
import { ensureLoop, restartClock } from './clock.ts';
import { make, pickerEl, settingsEl } from './dom.ts';
import { buzz } from './frame.ts';
import { updateGestureExclusion } from './layout.ts';
import { clearStoredHigh, dropSavedHigh, saveHigh, storedHigh } from './saves.ts';
import { session, settings, sound, startConfirm } from './state.ts';

/** Two-step confirm of the HIGH SCORE reset, and the timer that takes RESET? back if it is not confirmed. */
const highConfirm = new Confirm(3000);
let highConfirmTimer = 0;

function disarmHighReset() {
  highConfirm.disarm();
  clearTimeout(highConfirmTimer);
}

/** One row: a label, a `?` button that opens the help text under it, and the value button. */
function buildRow(label: string, about: string, helpId: string, helpText: string, valueClass = 'val') {
  const line = make('div', 'row'), help = make('p', 'help', helpText);
  const ask = make('button', 'ask', '?'), value = make('button', valueClass);
  help.hidden = true;
  help.id = helpId;
  ask.setAttribute('aria-expanded', 'false');
  ask.setAttribute('aria-controls', help.id);
  ask.setAttribute('aria-label', about);
  ask.addEventListener('click', () => {
    help.hidden = !help.hidden;
    ask.setAttribute('aria-expanded', String(!help.hidden));
    ask.classList.toggle('open', !help.hidden);
  });
  line.append(make('span', 'label', label), ask, value);
  return { line, help, value };
}

/** A setting's row: a tap on the value steps to the next one. The * marks a switch the game reads only at a
 *  reset. */
function settingRow(row: Row) {
  const { line, help, value } = buildRow(
    row.label + (isLatched(row.key) ? ' *' : ''),
    `About ${row.label}`,
    `help-${row.key}`,
    row.help,
  );
  const draw = () => { value.textContent = valueLabel(row.key, settings[row.key]); };
  value.addEventListener('click', () => {
    setSetting(row.key, nextValue(row.key, settings[row.key]));
    draw();
  });
  draw();
  return [line, help];
}

/** The HIGH SCORE row under SAVE HIGH SCORE: RESET, then RESET? within 3 s, clears `kind`'s stored and running high
 *  score. */
function highScoreResetRow(kind: GameKind) {
  const { line, help, value } = buildRow(
    'HIGH SCORE',
    'About HIGH SCORE reset',
    'help-resetHigh',
    'Clears the saved high score for this game without touching imported ROMs. Tap twice to confirm.',
    'val danger',
  );
  const draw = () => {
    const m = session.machine;
    const best = Math.max(storedHigh(kind), m?.booted ? m.high : 0);
    const armed = highConfirm.armed('high', performance.now());
    value.disabled = best <= 0;
    value.classList.toggle('confirm', armed && best > 0);
    value.textContent = best <= 0 ? '0' : armed ? 'RESET?' : 'RESET';
  };
  value.addEventListener('click', () => {
    clearTimeout(highConfirmTimer);
    if (!highConfirm.press('high', performance.now())) {
      draw();
      highConfirmTimer = window.setTimeout(() => {
        highConfirm.disarm();
        draw();
      }, highConfirm.ms);
      return;
    }
    clearStoredHigh(kind);
    dropSavedHigh(kind);
    // the self-test and test mode own the RAM and the screen; the board's next boot starts without a high score
    if (session.machine?.booted) session.machine.setHigh(0);
    session.dirty = true;
    draw();
  });
  draw();
  return [line, help];
}

export function openSettings() {
  startConfirm.disarm();
  disarmHighReset();
  showToast(null);
  sound.suspend();

  settingsEl.replaceChildren(make('h1', '', 'SETTINGS'));
  const kind = session.machine?.board.kind;
  // a row tied to one game shows only for that game's board, one tied to several only for theirs
  const shown = (r: Row) => (!r.game || r.game === kind) && (!r.games || (!!kind && r.games.includes(kind)));
  for (const section of SECTIONS) {
    if (section.title) settingsEl.append(make('h2', '', section.title));
    for (const row of ROWS.filter((r) => r.section === section.id && shown(r))) {
      settingsEl.append(...settingRow(row));
      if (row.key === 'saveHigh' && kind) settingsEl.append(...highScoreResetRow(kind));
    }
  }
  const done = make('button', 'done', 'DONE');
  done.addEventListener('click', closeSettings);
  settingsEl.append(
    make('p', 'note', NOTE),
    make('p', 'build', 'made by @arandomhooman'),
    make('p', 'build', `BUILD ${__BUILD__.version} ${__BUILD__.hash} ${__BUILD__.date}`),
    done,
  );
  settingsEl.hidden = false;
  settingsEl.scrollTop = 0;
  updateGestureExclusion();
}

export function closeSettings() {
  disarmHighReset();
  settingsEl.hidden = true;
  restartClock();
  session.dirty = true;
  if (!session.paused && session.machine && pickerEl.hidden && !document.hidden) sound.resume();
  syncUi();
  updateGestureExclusion();
  ensureLoop();
}

/** A change on the SETTINGS screen, saved at once. The board's switches change at once too (Machine reads the same
 *  settings object), but its program takes the * ones in only at the next reset; the app options act now. */
function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  settings[key] = value;
  if (key === 'pad') markPadExplicit();
  saveSettings(settings);
  if (key === 'saveHigh' && settings.saveHigh) saveHigh();   // never lowers the stored one
  if (key === 'volume') sound.setVolume(settings.volume / 100);
  if (key === 'haptics') buzz([...BUZZ.powerPellet]);   // a sample at the new strength
  if (key === 'speedupPac' || key === 'speedupMs' || key === 'speedupPlus') session.machine?.syncSpeedup();
  syncUi();   // TEST BUTTONS, RACK TEST (SKIP), PAD, RESUME LEVEL (CONT)
}
