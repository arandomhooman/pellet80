// The SETTINGS screen, opened by SET from the title screens, test mode or a paused game. Its rows, blocks and help
// texts are data in src/settings.ts; this builds them, and applies and saves each change at once. Over a paused game
// only the app's own options can change (src/settings.ts: IN_GAME); the other rows show their values, locked.
import {
  isLatched, lockedInGame, markPadExplicit, needsReset, nextValue, noteShown, noteText, saveSettings, screenBlocks,
  valueLabel, CHOICES, NOTE_IN_GAME, type ChoiceGroup, type Heading, type Row, type Settings,
} from '../settings.ts';
import { barMode, Confirm } from '../ui.ts';
import { BUZZ } from '../haptics.ts';
import { highRowState } from '../highscore.ts';
import type { GameKind } from '../machine.ts';
import { backupBlock } from './backup-screen.ts';
import { showToast, syncUi } from './bar.ts';
import { ensureLoop, restartClock } from './clock.ts';
import { make, pickerEl, settingsEl } from './dom.ts';
import { buzz } from './frame.ts';
import { applyScalingSetting, updateGestureExclusion } from './layout.ts';
import { focusIfShown } from './menu.ts';
import { gameClass, gameLabel, restartGame } from './picker.ts';
import { clearStoredHigh, dropSavedHigh, personalBest, saveHigh, storedHigh, storedHighTable } from './saves.ts';
import { quitConfirm, session, settings, sound, startConfirm, uiState } from './state.ts';

/** The screen was opened over a paused game: the rows a game in progress must not change are locked. It cannot change
 *  while the screen is open (the board stands still under it). */
let inGame = false;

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
  return { line, help, ask, value };
}

/** Redraw every setting's value: a value's name can depend on another setting (BONUS LIFE on LIVES). */
let redraws: (() => void)[] = [];

/** A block's heading: its text, or the games it names, each in its picker colour and kept on one line (a long list
 *  wraps between names). */
function blockHeading(heading: Heading) {
  if (typeof heading === 'string') return make('h2', '', heading);
  const h = make('h2', 'games');
  heading.forEach((kind, i) => {
    if (i > 0) h.append(', ');
    h.append(make('span', gameClass(kind), gameLabel(kind)));
  });
  return h;
}

/** Closes the list of values a row has open (one at a time). Null while none is open. */
let closeOpenList: (() => void) | null = null;

/** Close the open list of values. False when none is open. Back closes it before it closes the screen. */
export function closeSettingsList(): boolean {
  if (!closeOpenList) return false;
  closeOpenList();
  return true;
}

/** The click on the value button of a row whose value is picked from a list (src/settings.ts: CHOICES): it opens the
 *  list under the row and its help, and closes it again. A tap on a value takes it and closes the list. The list is
 *  on the page only while it is open. Opened with a gamepad or the keyboard, the focus goes to the value in use, and
 *  back to the value button when the list closes with the focus in it. */
function listToggle<K extends keyof Settings>(
  key: K, groups: readonly ChoiceGroup<Settings[K]>[], value: HTMLButtonElement, help: HTMLElement,
) {
  let list: HTMLUListElement | null = null;
  value.setAttribute('aria-haspopup', 'true');
  value.setAttribute('aria-expanded', 'false');
  const close = () => {
    const focusInside = !!list && list.contains(document.activeElement);
    list?.remove();
    list = null;
    if (focusInside) value.focus();
    value.setAttribute('aria-expanded', 'false');
    value.classList.remove('open');
    if (closeOpenList === close) closeOpenList = null;
  };
  const open = () => {
    closeOpenList?.();
    const ul = make('ul', 'choices');
    ul.id = `list-${key}`;
    for (const group of groups) {
      ul.append(make('li', 'group', group.heading), make('li', 'about', group.about));
      for (const v of group.values) {
        const item = make('li'), pick = make('button', 'choice', valueLabel(key, v, settings));
        const chosen = settings[key] === v;
        pick.classList.toggle('on', chosen);
        pick.setAttribute('aria-pressed', String(chosen));
        pick.addEventListener('click', () => {
          setSetting(key, v);
          for (const redraw of redraws) redraw();
          close();
          value.focus();
        });
        item.append(pick);
        ul.append(item);
      }
    }
    help.after(ul);
    list = ul;
    value.setAttribute('aria-controls', ul.id);
    value.setAttribute('aria-expanded', 'true');
    value.classList.add('open');
    closeOpenList = close;
    focusIfShown(ul.querySelector<HTMLElement>('.choice.on') ?? ul.querySelector<HTMLElement>('.choice'));
  };
  return () => { if (list) close(); else open(); };
}

/** A setting's row: a tap on the value steps to the next one, or opens the list of values for a setting picked from
 *  a list. The * marks a switch the running game reads only at a reset. Over a paused game a row that must wait for
 *  the title screen shows its value but takes no tap. */
function settingRow<K extends keyof Settings>(row: Row & { key: K }, kind: GameKind | null) {
  const { line, help, value } = buildRow(
    row.label + (isLatched(row.key, kind) ? ' *' : ''),
    `About ${row.label}`,
    `help-${row.key}`,
    row.help,
  );
  const locked = inGame && lockedInGame(row.key);
  value.disabled = locked;
  line.classList.toggle('locked', locked);
  const draw = () => {
    const shown = inGame && isLatched(row.key, kind) ? session.latched : settings;
    value.textContent = shown ? valueLabel(row.key, shown[row.key], shown) : 'UNKNOWN';
  };
  const groups = CHOICES[row.key] as readonly ChoiceGroup<Settings[K]>[] | undefined;
  const tap = groups ? listToggle(row.key, groups, value, help) : () => {
    setSetting(row.key, nextValue(row.key, settings[row.key]));
    for (const redraw of redraws) redraw();
  };
  value.addEventListener('click', () => { if (!locked) tap(); });
  redraws.push(draw);
  draw();
  return [line, help];
}

/** The HIGH SCORE row under SAVE HIGH SCORE, shown while it is ON: the game's high score, and RESET, then RESET?
 *  within 3 s, which clears `kind`'s stored and running high score. With SAVE HIGH SCORE OFF the stored one is not in
 *  use and not shown, so the row goes too (the running one goes at the next reset). Super Pac-Man's two versions
 *  keep one high score (src/app/saves.ts), so the row shows the same one for both. */
function highScoreResetRow(kind: GameKind) {
  const { line, help, ask, value } = buildRow(
    'HIGH SCORE',
    'About HIGH SCORE reset',
    'help-resetHigh',
    'Clears the personal best, high score and initials for this game. Other games and imported ROMs stay. ' +
      'Tap twice to confirm.',
    'val danger',
  );
  // the score RESET would clear, beside it: the value button then reads RESET and no longer shows the score
  const score = make('span', 'score');
  value.before(score);
  const draw = () => {
    line.hidden = !settings.saveHigh;
    if (line.hidden) {
      help.hidden = true;
      ask.classList.remove('open');
      ask.setAttribute('aria-expanded', 'false');
    }
    const m = session.machine;
    // RESET puts back the high score and factory BEST-5 table a fresh boot shows, so it has something to do whenever a
    // stored or running score beats that default, or whenever a custom BEST-5 table is stored or live on the board
    // (even when the top score equals the default). Otherwise the row shows the fresh score on the value button, as
    // the game does. The board knows its boot default from its last boot, so in test mode too; the running score counts
    // only while booted. Over a paused game RESET is locked, like SAVE HIGH SCORE above it: the game holds the score.
    const stored = storedHigh(kind);
    const record = highRowState({
      fresh: m?.defaultHigh ?? 0,
      stored,
      storedTable: storedHighTable(kind),
      booted: !!m?.booted,
      running: m?.high ?? 0,
      hasCustomTable: !!m?.hasCustomTable,
    });
    const best = personalBest(kind);
    const live = record.live || best > 0 || stored > 0;
    const shownScore = live ? Math.max(best, stored, record.live ? record.score : 0) : record.score;
    const armed = highConfirm.armed('high', performance.now());
    value.disabled = !live || inGame;
    line.classList.toggle('locked', inGame);
    value.classList.toggle('confirm', armed && live);
    value.textContent = !live ? String(shownScore) : armed ? 'RESET?' : 'RESET';
    score.hidden = !live;
    score.textContent = live ? String(shownScore) : '';
  };
  value.addEventListener('click', () => {
    if (inGame) return;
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
  redraws.push(draw);
  draw();
  return [line, help];
}

/** RESTART TO APPLY is offered: a switch the running game takes in only at a reset differs from the one it took in
 *  at its last reset. Never over a paused game, whose rows with the * are locked and which a restart would end. */
function restartOffered(): boolean {
  const m = session.machine;
  if (!m || inGame) return false;
  // Unknown after CONT from an older save: a restart is the way to the chosen switches once the board is up. Known
  // switches are compared in test mode too, where the board is not booted.
  return session.latched ? needsReset(session.latched, settings, m.kind, m.features.versions) : m.booted;
}

/** The RESTART TO APPLY button under the note: shown while restartOffered, it closes the screen and powers the game
 *  on again with the switches as they stand (src/app/picker.ts: restartGame). */
function restartButton() {
  const button = make('button', 'restart', 'RESTART TO APPLY');
  const draw = () => { button.hidden = !restartOffered(); };
  button.addEventListener('click', () => {
    if (!restartOffered()) return;
    closeSettings();
    restartGame();
  });
  redraws.push(draw);
  draw();
  return button;
}

export function openSettings() {
  inGame = barMode(uiState()) === 'paused';
  startConfirm.disarm();
  quitConfirm.disarm();   // an armed QUIT? does not wait behind the screen
  disarmHighReset();
  showToast(null);
  sound.suspend();

  settingsEl.replaceChildren(make('h1', '', 'SETTINGS'));
  if (inGame) settingsEl.append(make('p', 'note paused', NOTE_IN_GAME));
  redraws = [];
  closeOpenList = null;
  const m = session.machine;
  // flat: headings, rows and help texts are all children of the screen, in order
  for (const block of screenBlocks(m)) {
    settingsEl.append(blockHeading(block.heading));
    for (const row of block.rows) {
      settingsEl.append(...settingRow(row, m?.kind ?? null));
      if (row.key === 'saveHigh' && m) settingsEl.append(...highScoreResetRow(m.kind));
    }
  }
  const done = make('button', 'done', 'DONE');
  done.addEventListener('click', closeSettings);
  const github = make('a', 'github', 'GITHUB');
  github.href = 'https://github.com/arandomhooman/pellet80';
  github.rel = 'noreferrer';
  github.setAttribute('aria-label', 'Open Pellet80 on GitHub');
  if (!window.AndroidApp) github.target = '_blank';
  if (noteShown(m)) settingsEl.append(make('p', 'note', noteText(m)));
  settingsEl.append(
    restartButton(),
    backupBlock(inGame, closeSettings),
    github,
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
  closeSettingsList();
  settingsEl.hidden = true;
  applyScalingSetting();   // SCALING: the picture's new size, now that it shows again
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
  if (inGame && lockedInGame(key)) return;
  settings[key] = value;
  if (key === 'pad') markPadExplicit();
  saveSettings(settings);
  if (key === 'saveHigh' && settings.saveHigh) saveHigh();   // never lowers the stored one
  if (key === 'volume') sound.setVolume(settings.volume / 100);
  if (key === 'haptics') buzz([...BUZZ.powerPellet]);   // a sample at the new strength
  session.machine?.applySettings();   // what it takes in only when told: SPEEDUP MOD patches the program
  syncUi();   // TEST BUTTONS, RACK TEST (SKIP), PAD, RESUME LEVEL (CONT), SCREEN EFFECT
}
