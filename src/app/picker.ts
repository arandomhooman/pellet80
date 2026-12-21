// The game picker, shown at start and by GAME / Back on a title screen, and powering on the board of the game picked.
import wsgWorkletUrl from '../wsg-worklet.ts?worker&url';
import {
  BASE_CHIPS, CHIP_SPECS, EXCLUSIVE_CHIPS, GAME_SETS, PROM_CHIPS, SUPERPAC_MIDWAY, SUPERPAC_SHARED,
  hasAnyGameChips, isGameReady, missingChips, neededChips,
} from '../roms/romset.ts';
import { createMachine } from '../games.ts';
import { ALL_GAMES, GAME_NAMES, type GameKind } from '../machine.ts';
import { highScoreText, saveSettings } from '../settings.ts';
import { forgetShownStatus, showToast, soundFailed, syncUi } from './bar.ts';
import { powerOn, type BootAction } from './cabinet.ts';
import { ensureLoop, restartClock } from './clock.ts';
import { byoHelpBtn, byoHelpEl, manageBtn, pickerEl, romInput } from './dom.ts';
import { applyButtonFeature, resize, updateGestureExclusion } from './layout.ts';
import { forgetSavedGame, personalBest, saveHigh, savedLevelFor, storedHigh } from './saves.ts';
import { chipPool, quitConfirm, releaseHeld, session, settings, sound, startConfirm } from './state.ts';
import { store } from './storage.ts';

/** Each game's name, as the status line and MANAGE ROMS show it. */
export const gameLabel = (kind: GameKind): string => GAME_NAMES[kind];
/** The class that gives a game's name its picker colour (src/style.css), in MANAGE ROMS and the SETTINGS headings. */
const GAME_CLASS: Record<GameKind, string> = {
  pacman: 'pac', mspac: 'ms', pacplus: 'plus', superpac: 'super', pacnpal: 'pal', jrpacman: 'jr',
};
export const gameClass = (kind: GameKind): string => GAME_CLASS[kind];

/** A stored or data-game id as a game; anything unknown is Pac-Man. */
const parseGameKind = (raw: string | null | undefined): GameKind => ALL_GAMES.find((k) => k === raw) ?? 'pacman';

const gameButtons = () => pickerEl.querySelectorAll<HTMLButtonElement>('button[data-game]');
const resumeButton = (b: HTMLButtonElement) => b.parentElement!.querySelector<HTMLButtonElement>('.pick-resume')!;

/** The `?` next to IMPORT: which ROM zips the games need. */
export function setByoHelp(open: boolean) {
  byoHelpEl.hidden = !open;
  byoHelpBtn.setAttribute('aria-expanded', String(open));
  byoHelpBtn.classList.toggle('open', open);
}

/** What a partly imported game still needs, as the tag on its button (accurate for split pacman.zip / puckman.zip /
 *  mspacman.zip / pacplus.zip sets, and for superpacm.zip, whose program needs superpac.zip's other chips). The count
 *  is of the chip set closest to complete. */
function partialBadge(kind: GameKind): string {
  const missing = missingChips(kind, chipPool);
  if (kind === 'superpac') {
    const midway = SUPERPAC_MIDWAY.every((c) => !!chipPool[c]);
    if (midway && missing.every((m) => SUPERPAC_SHARED.includes(m.id))) return 'NEED superpac.zip';
  } else if (kind !== 'pacnpal') {
    if (missing.every((m) => PROM_CHIPS.includes(m.id))) {
      return kind === 'jrpacman' ? 'NEED SOUND PROM 7P' : kind === 'pacplus' ? 'NEED 82s126.1m' : 'NEED puckman.zip';
    }
    const hasOwnChips = EXCLUSIVE_CHIPS.mspac.every((c) => !!chipPool[c]);
    if (kind === 'mspac' && hasOwnChips && missing.every((m) => BASE_CHIPS.includes(m.id))) return 'NEED pacman.zip';
  }
  const need = neededChips(kind, chipPool);
  return `INCOMPLETE (${need.length - missing.length}/${need.length})`;
}

/** Bring the picker's buttons in line with the imported chips: which games are ready, their saved levels, and the
 *  high scores kept for them. A high score shows on a ready game's button while SAVE HIGH SCORE is ON and one is
 *  stored: with it OFF the stored one is not in use (src/app/saves.ts). Super Pac-Man's two versions keep one. */
export function syncPickerUi() {
  const lastGame = parseGameKind(store.get('game'));
  const split = GAME_SETS.superpac.every(set => set.every(id => !!chipPool[id])) &&
    !!(savedLevelFor('superpac', 'namco') || savedLevelFor('superpac', 'midway'));
  for (const b of gameButtons()) {
    const kind = parseGameKind(b.dataset.game);
    const other = b.id === 'pickSuperOther';
    if (other) b.parentElement!.hidden = b.hidden = !split;
    const version = kind === 'superpac' && split
      ? (other ? settings.spVersion === 'namco' ? 'midway' : 'namco' : settings.spVersion) : undefined;
    if (version) b.dataset.version = version;
    else delete b.dataset.version;
    const tag = b.querySelector<HTMLElement>('.pick-tag');
    const ready = isGameReady(kind, chipPool);
    // The sound PROM alone can come from Jr. or Plus without any Pac-Man ROMs.
    const pacBase = kind === 'pacman' && BASE_CHIPS.some(c => c !== 'prom1m' && !!chipPool[c]);
    const partial = !ready && (hasAnyGameChips(kind, chipPool) || pacBase);
    const level = ready ? savedLevelFor(kind, version) : 0;
    b.classList.toggle('last', !other && ready && kind === lastGame);
    b.classList.toggle('empty', !ready);
    if (tag) {
      tag.className = 'pick-tag' + (ready ? ' ok' : partial ? ' part' : '');
      const label = version?.toUpperCase() ?? 'READY';
      tag.textContent = ready ? label
        : partial ? partialBadge(kind)
        : 'TAP TO IMPORT .ZIP';
    }
    const resume = resumeButton(b);
    resume.hidden = !level;
    b.classList.toggle('has-save', !!level);
    if (level) {
      resume.textContent = `CONT · LVL ${level} SAVED`;
      resume.setAttribute('aria-label', `Continue ${gameLabel(kind)}${version ? ' ' + version : ''}, level ${level}`);
    }
    const high = b.querySelector<HTMLElement>('.pick-high');
    const best = ready && settings.saveHigh ? personalBest(kind) : 0;
    const record = ready && settings.saveHigh ? storedHigh(kind) : 0;
    if (high) {
      high.hidden = !(best || record);
      high.textContent = [best ? `YOUR BEST ${best}` : '', record > best ? highScoreText(record) : '']
        .filter(Boolean).join('\n');
    }
  }
  manageBtn.hidden = !CHIP_SPECS.some((s) => !!chipPool[s.id]);
}

export function showPicker() {
  sound.flushStream();
  sound.suspend();
  quitConfirm.disarm();
  startConfirm.disarm();
  showToast(null);
  syncPickerUi();
  pickerEl.hidden = false;
  updateGestureExclusion();
}

/** Power on a new board for game `kind`, the last one switched off (its high score stored first), from a clean
 *  session: the TEST switch off and its session over, nothing paused or held, no hidden run or confirm under way. A
 *  new board, not the old one reset, so that it runs the program VERSION picks now. A direct CONT shows the saved
 *  frame at once, or after a boot offscreen for an older save (src/app/cabinet.ts: continueCold). */
function powerOnGame(kind: GameKind, mode: BootAction, alreadySaved = false) {
  sound.resume();
  void sound.unlock();
  if (!alreadySaved) saveHigh();

  session.serviceSwitch = false;
  session.testSession = false;
  session.paused = false;
  session.rackFrames = 0;
  releaseHeld();
  session.dirPulse = 0;
  session.hiddenLeft = 0;
  session.latched = null;
  quitConfirm.disarm();
  startConfirm.disarm();
  showToast(null);

  const m = createMachine(kind, settings, chipPool);
  session.machine = m;
  applyButtonFeature();
  forgetSavedGame();
  sound.setup(m.soundSetup);
  sound.openStream(wsgWorkletUrl, soundFailed);
  sound.flushStream();
  session.streamReset = false;
  powerOn(m, mode === 'pick' && !settings.skipBoot, mode);

  forgetShownStatus();
  restartClock();
  session.dirty = true;
  syncUi();
  resize();
  ensureLoop();
}

/** Power on the picked game's board, at its title screen (a saved game waits on CONT). A game whose ROMs are not
 *  all imported yet opens the file chooser instead. */
function choose(b: HTMLButtonElement, resume: boolean) {
  const kind = parseGameKind(b.dataset.game);
  if (!isGameReady(kind, chipPool)) {
    romInput.click();
    return;
  }
  const version = b.dataset.version;
  if (version === 'namco' || version === 'midway') {
    settings.spVersion = version;
    saveSettings(settings);
  }
  store.set('game', kind);
  pickerEl.hidden = true;
  powerOnGame(kind, resume ? 'continue' : 'pick');
}

/** RESTART TO APPLY on the SETTINGS screen: the running game's board powered on again with the switches as they
 *  stand, straight to its title screen. */
export function restartGame(alreadySaved = false) {
  const m = session.machine;
  if (m) powerOnGame(m.kind, 'restart', alreadySaved);
}

export function wirePicker() {
  byoHelpBtn.addEventListener('click', () => setByoHelp(Boolean(byoHelpEl.hidden)));
  for (const b of gameButtons()) {
    b.addEventListener('click', () => choose(b, false));
    resumeButton(b).addEventListener('click', () => choose(b, true));
  }
}
