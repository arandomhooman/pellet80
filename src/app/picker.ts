// The game picker, shown at start and by GAME / Back on a title screen, and powering on the board of the game picked.
import wsgWorkletUrl from '../wsg-worklet.ts?worker&url';
import { setGfxPack } from '../board/gfx.ts';
import { Machine } from '../board/machine.ts';
import { resetRenderCache } from '../board/render.ts';
import {
  BASE_CHIPS, CHIP_SPECS, EXCLUSIVE_CHIPS, GAME_CHIPS, PROM_CHIPS,
  buildGamePack, hasAnyGameChips, isGameReady, missingChips,
  type GameKind, type GamePack,
} from '../board/romset.ts';
import { forgetShownStatus, showToast, syncUi } from './bar.ts';
import { onBoot } from './cabinet.ts';
import { ensureLoop, restartClock } from './clock.ts';
import { byoHelpBtn, byoHelpEl, manageBtn, pickerEl, romInput } from './dom.ts';
import { resize, updateGestureExclusion } from './layout.ts';
import { forgetSavedGame, saveHigh, savedLevelFor } from './saves.ts';
import { chipPool, haptics, quitConfirm, session, settings, sound, startConfirm } from './state.ts';
import { store } from './storage.ts';

export const gameLabel = (kind: GameKind): string =>
  kind === 'mspac' ? 'MS. PAC-MAN' : kind === 'pacplus' ? 'PAC-MAN PLUS' : 'PAC-MAN';

/** A stored or data-game id as a game; anything unknown is Pac-Man. */
const parseGameKind = (raw: string | null | undefined): GameKind =>
  raw === 'mspac' ? 'mspac' : raw === 'pacplus' ? 'pacplus' : 'pacman';

const gameButtons = () => pickerEl.querySelectorAll<HTMLButtonElement>('button[data-game]');

/** Everything the board needs to run `kind`, or null while some of its chips are missing. */
function getGamePack(kind: GameKind): GamePack | null {
  return isGameReady(kind, chipPool) ? buildGamePack(kind, chipPool) : null;
}

/** The `?` next to IMPORT: which ROM zips the games need. */
export function setByoHelp(open: boolean) {
  byoHelpEl.hidden = !open;
  byoHelpBtn.setAttribute('aria-expanded', String(open));
  byoHelpBtn.classList.toggle('open', open);
}

/** What a partly imported game still needs, as the tag on its button (accurate for split pacman.zip / puckman.zip /
 *  mspacman.zip / pacplus.zip sets). */
function partialBadge(kind: GameKind): string {
  const missing = missingChips(kind, chipPool);
  if (missing.every((m) => PROM_CHIPS.includes(m.id))) {
    return kind === 'pacplus' ? 'NEED 82s126.1m' : 'NEED puckman.zip';
  }
  const hasOwnChips = EXCLUSIVE_CHIPS.mspac.every((c) => !!chipPool[c]);
  if (kind === 'mspac' && hasOwnChips && missing.every((m) => BASE_CHIPS.includes(m.id))) return 'NEED pacman.zip';
  const need = GAME_CHIPS[kind];
  return `INCOMPLETE (${need.length - missing.length}/${need.length})`;
}

/** Bring the picker's buttons in line with the imported chips: which games are ready, and their saved levels. */
export function syncPickerUi() {
  const lastGame = parseGameKind(store.get('game'));
  for (const b of gameButtons()) {
    const kind = parseGameKind(b.dataset.game);
    const tag = b.querySelector<HTMLElement>('.pick-tag');
    const ready = isGameReady(kind, chipPool);
    const haveAny = GAME_CHIPS[kind].some((c) => !!chipPool[c]);
    const partial = !ready && (hasAnyGameChips(kind, chipPool) || (kind === 'pacman' && haveAny));
    const level = ready ? savedLevelFor(kind) : 0;
    b.classList.toggle('last', ready && kind === lastGame);
    b.classList.toggle('empty', !ready);
    if (tag) {
      tag.hidden = false;
      tag.className = 'pick-tag' + (level ? ' saved' : ready ? ' ok' : partial ? ' part' : '');
      tag.textContent = level ? `READY · LVL ${level} SAVED`
        : ready ? 'READY'
        : partial ? partialBadge(kind)
        : 'TAP TO IMPORT .ZIP';
    }
  }
  manageBtn.hidden = !CHIP_SPECS.some((s) => !!chipPool[s.id]);
}

export function showPicker() {
  sound.stopAll();
  sound.flushStream();
  sound.suspend();
  quitConfirm.disarm();
  startConfirm.disarm();
  showToast(null);
  syncPickerUi();
  pickerEl.hidden = false;
  updateGestureExclusion();
}

/** Power on the picked game's board, at its title screen (a saved game waits on CONT). A game whose ROMs are not
 *  all imported yet opens the file chooser instead. */
function choose(kind: GameKind) {
  const pack = getGamePack(kind);
  if (!pack) {
    romInput.click();
    return;
  }
  store.set('game', kind);
  pickerEl.hidden = true;
  sound.resume();
  void sound.unlock();
  saveHigh();   // the last board is switched off

  session.serviceSwitch = false;
  session.testSession = false;
  session.paused = false;
  session.rackFrames = 0;
  haptics.reset();
  session.padDir = -1;
  session.dirPulse = 0;
  quitConfirm.disarm();
  startConfirm.disarm();
  showToast(null);

  session.romCrc = pack.romCrc;
  setGfxPack(pack.gfx);
  resetRenderCache();
  session.machine = new Machine(settings, kind, pack.views);
  forgetSavedGame();
  sound.setWaves(pack.waves);
  sound.openStream(wsgWorkletUrl);
  sound.flushStream();
  session.streamReset = false;
  session.machine.powerOn(false);   // run the ROM's own power-on self-test (a tap skips it)
  onBoot();

  forgetShownStatus();
  restartClock();
  session.dirty = true;
  syncUi();
  resize();
  ensureLoop();
}

export function wirePicker() {
  byoHelpBtn.addEventListener('click', () => setByoHelp(Boolean(byoHelpEl.hidden)));
  for (const b of gameButtons()) {
    b.addEventListener('click', () => choose(parseGameKind(b.dataset.game)));
  }
}
