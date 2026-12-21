// Bringing in the user's own ROMs: importing MAME zips from the picker, the status line that reports the result, and
// the MANAGE ROMS screen that lists what is stored and removes it.
import { Confirm } from '../ui.ts';
import {
  CHIP_SPECS, GAME_CHIPS, SUPERPAC_MIDWAY, hasAnyGameChips, importRomBuffers, missingChips, neededChips, type ChipId,
  type ChipPool,
} from '../roms/romset.ts';
import {
  STORE_TIMEOUT_MS, clearAllRoms, loadChipPool, removeChips, removeGameRoms, saveChipPool,
} from '../roms/romstore.ts';
import { ALL_GAMES, type GameKind } from '../machine.ts';
import { importStatus, versionsReady, type Tone } from '../roms/romtext.ts';
import { byoStatusEl, importBtn, make, manageBtn, romInput, romsEl } from './dom.ts';
import { updateGestureExclusion } from './layout.ts';
import { gameClass, gameLabel, syncPickerUi } from './picker.ts';
import { chipPool, session } from './state.ts';

const MAX_ROM_FILE_BYTES = 32 * 1024 * 1024;
const MAX_ROM_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_ROM_FILES = 64;

// ---- the status line under the import button (repeated on the MANAGE ROMS screen)
let statusText: string | null = null;
let statusTone: Tone = '';
/** A file name in the status text, kept whole when the line wraps. */
let statusFile: string | null = null;

function setStatus(text: string | null, tone: Tone = '', file: string | null = null) {
  statusText = text;
  statusTone = tone;
  statusFile = file;
  byoStatusEl.hidden = !text;
  byoStatusEl.className = tone;
  fillStatus(byoStatusEl, text ?? '');
}

/** Put the status text in `el`, the file name in it in a `.whole` span (src/style.css) so that a wrap moves the name
 *  to the next line rather than breaking it at a hyphen; a name longer than the line still wraps. */
function fillStatus(el: HTMLElement, text: string) {
  const at = statusFile ? text.lastIndexOf(statusFile) : -1;
  if (!statusFile || at < 0) {
    el.textContent = text;
    return;
  }
  el.replaceChildren(text.slice(0, at), make('span', 'whole', statusFile), text.slice(at + statusFile.length));
}

const errorText = (err: unknown, fallback: string): string =>
  err instanceof Error ? err.message.toUpperCase() : fallback;

/** Redraw what shows the chip pool: the picker's buttons, and the MANAGE ROMS screen when it is open. */
function refreshRomViews() {
  syncPickerUi();
  if (!romsEl.hidden) renderRomsScreen();
}

// ---- the ROMs stored on the device, read at launch
const LOADING_TEXT = 'LOADING SAVED ROMS...';
const unreadText = (err: unknown) => `COULD NOT READ SAVED ROMS (${errorText(err, 'STORAGE ERROR')})`;
const SLOW_TEXT = unreadText(new Error('Storage not responding'));

/** Read the ROMs stored on the device into the pool. When that takes longer than `patienceMs`, the promise resolves
 *  anyway so the picker can show, its status line saying the ROMs are still loading. After STORE_TIMEOUT_MS the line
 *  says they could not be read, but the read goes on: ROMs that arrive later are still added and the picker redrawn.
 *  Chips imported in the meantime are kept, and so is a status line an import or a removal has set. */
export function loadStoredRoms(patienceMs: number): Promise<void> {
  return new Promise((resolve) => {
    let late = false;
    const unset = () => !statusText || statusText === LOADING_TEXT;
    const patience = window.setTimeout(() => {
      late = true;
      setStatus(LOADING_TEXT);
      resolve();
    }, patienceMs);
    const slow = window.setTimeout(() => {
      if (unset()) setStatus(SLOW_TEXT, 'err');
    }, STORE_TIMEOUT_MS);
    void loadChipPool(null).then(
      (stored) => {
        for (const spec of CHIP_SPECS) {
          const data = stored[spec.id];
          if (data && !chipPool[spec.id]) chipPool[spec.id] = data;
        }
        if (statusText === LOADING_TEXT || statusText === SLOW_TEXT) setStatus(null);
      },
      (err) => {
        if (unset() || statusText === SLOW_TEXT) setStatus(unreadText(err), 'err');
      },
    ).finally(() => {
      clearTimeout(patience);
      clearTimeout(slow);
      if (late) refreshRomViews();
      resolve();
    });
  });
}

// ---- import
/** Import the chosen files. They are matched into a copy of the chip pool first; only the new chips found go into
 *  the pool and the device store, so a REMOVE or CLEAR ALL confirmed while the files were read stands. The status
 *  line then says what happened (src/roms/romtext.ts). */
async function importRomFiles(files: FileList | null) {
  if (!files || !files.length) return;
  setStatus('CHECKING ROMS...', '');
  if (!romsEl.hidden) renderRomsScreen();
  try {
    const before: ChipPool = { ...chipPool };
    const staged: ChipPool = { ...chipPool };
    const added = new Set<ChipId>();
    const matched = new Set<string>();
    const unmatchedFiles: string[] = [];
    const errors: string[] = [];
    let totalBytes = 0;
    const list = Array.from(files);
    if (list.length > MAX_ROM_FILES) errors.push(`selected too many files (max ${MAX_ROM_FILES})`);
    for (const f of list.slice(0, MAX_ROM_FILES)) {
      if (f.size > MAX_ROM_FILE_BYTES) {
        errors.push(`${f.name}: file too large (> 32 MB)`);
        continue;
      }
      if (totalBytes + f.size > MAX_ROM_TOTAL_BYTES) {
        errors.push('import total exceeds 128 MB limit');
        break;
      }
      totalBytes += f.size;
      const data = await f.arrayBuffer();
      const one = await importRomBuffers(staged, [{ name: f.name, data }]);
      for (const c of one.addedChips) added.add(c);
      for (const c of one.matchedChips) matched.add(c);
      unmatchedFiles.push(...one.unmatchedFiles);
      errors.push(...one.errors);
    }
    let saveError: string | null = null;
    // Re-selecting the same ZIP must retry persistence if the previous import only reached memory.
    if (matched.size) {
      for (const id of added) chipPool[id] = staged[id];
      try {
        await saveChipPool(chipPool);
      } catch (err) {
        saveError = err instanceof Error ? err.message : 'storage error';
      }
    }
    // after: the pool, not `staged`, so stored ROMs that arrived meanwhile count and removed ones do not
    const { text, tone } = importStatus(
      { before, after: chipPool, added, matched: matched.size, errors, unmatchedFiles, saveError },
    );
    setStatus(text, tone, unmatchedFiles[0] ?? null);
  } catch (err) {
    setStatus(errorText(err, 'IMPORT FAILED'), 'err');
  } finally {
    romInput.value = '';
    refreshRomViews();
  }
}

// ---- the MANAGE ROMS screen

/** Two-step confirm of REMOVE (keyed by game) and CLEAR ALL, and the timer that redraws the screen when it lapses. */
const removeConfirm = new Confirm(3000);
let removeConfirmTimer = 0;
/** A removal is waiting on the store (up to STORE_TIMEOUT_MS): REMOVE and CLEAR ALL taps are ignored meanwhile. */
let removing = false;

function disarmRemove() {
  clearTimeout(removeConfirmTimer);
  removeConfirm.disarm();
}

interface RemoveSpec {
  /** Which removal the two-step confirm is armed for: a game, or 'all'. */
  key: string;
  cls: string;
  label: string;
  armedLabel: string;
  /** The status line when `remove` throws. */
  failText: string;
  remove: () => Promise<void>;
}

/** A REMOVE or CLEAR ALL button: the first tap arms it (it then reads `armedLabel`), a second one within 3 s runs
 *  `remove`, with REMOVING... on the status line until it ends. Either way the picker and this screen are redrawn.
 *  `now` is the time the screen is being drawn for. */
function removeButton(
  { key, cls, label, armedLabel, failText, remove }: RemoveSpec,
  now: number,
): HTMLButtonElement {
  const armed = removeConfirm.armed(key, now);
  const button = make('button', `${cls}${armed ? ' confirm' : ''}`, armed ? armedLabel : label);
  button.addEventListener('click', async () => {
    if (removing) return;
    if (!removeConfirm.press(key, performance.now())) {
      renderRomsScreen();
      clearTimeout(removeConfirmTimer);
      removeConfirmTimer = window.setTimeout(() => {
        removeConfirm.disarm();
        if (!romsEl.hidden) renderRomsScreen();
      }, removeConfirm.ms + 20);
      return;
    }
    clearTimeout(removeConfirmTimer);
    removing = true;
    setStatus('REMOVING...');
    renderRomsScreen();
    try {
      await remove();
    } catch (err) {
      setStatus(errorText(err, failText), 'err');
    } finally {
      removing = false;
    }
    syncPickerUi();
    renderRomsScreen();
  });
  return button;
}

/** Super Pac-Man's REMOVE MIDWAY: offered while its Midway version's own chips (superpacm.zip's) are stored beside
 *  other chips of the game, so that it removes less than REMOVE. It keeps the Namco version, and the chips both
 *  versions use. Nothing offers the Namco version's removal alone: the Midway version runs on its chips too. */
function midwayRemovable(): boolean {
  return SUPERPAC_MIDWAY.some((c) => !!chipPool[c]) &&
    GAME_CHIPS.superpac.some((c) => !SUPERPAC_MIDWAY.includes(c) && !!chipPool[c]);
}

/** One game's card: how many of its chips are stored (of the chip set closest to complete), which versions are
 *  complete for a game that has two, which chips are missing, and REMOVE once it has any of its own. REMOVE drops
 *  every version, and its confirm says so when there are two; Super Pac-Man may add REMOVE MIDWAY. */
function gameCard(kind: GameKind, now: number): HTMLElement {
  const card = make('div', 'rom-card'), head = make('div', 'rom-head');
  const need = neededChips(kind, chipPool), have = need.filter((c) => !!chipPool[c]).length;
  const ready = have === need.length, partial = !ready && have > 0;
  const count = `${have}/${need.length}`;
  head.append(
    make('span', `rom-title ${gameClass(kind)}`, gameLabel(kind)),
    make('span', `rom-state ${ready ? 'ok' : partial ? 'part' : ''}`, ready ? `READY (${count})` : count),
  );
  card.append(head);
  const versions = versionsReady(kind, chipPool);
  if (versions.length) {
    const text = versions.length > 1 ? `${versions.join(' AND ')} VERSIONS` : `${versions[0]} VERSION`;
    card.append(make('p', 'rom-ver', text));
  }
  if (!ready) {
    const missing = missingChips(kind, chipPool).map((m) => m.label).join(', ');
    card.append(make('p', 'rom-miss', `NEED: ${missing}`));
  }
  if (ready || hasAnyGameChips(kind, chipPool)) {
    const actions = make('div', 'rom-actions');
    const remove = async () => {
      await removeGameRoms(kind, chipPool);
      if (session.machine?.kind === kind) session.machine = null;
      setStatus(`REMOVED ${gameLabel(kind)} ROMS`, '');
    };
    const armedLabel = versions.length > 1 ? 'REMOVE BOTH VERSIONS?' : 'REMOVE?';
    actions.append(removeButton(
      { key: kind, cls: 'danger', label: 'REMOVE', armedLabel, failText: 'REMOVE FAILED', remove },
      now,
    ));
    if (kind === 'superpac' && midwayRemovable()) {
      const removeMidway = async () => {
        await removeChips(SUPERPAC_MIDWAY, chipPool);
        if (session.machine?.kind === kind) session.machine = null;
        setStatus(`REMOVED ${gameLabel(kind)} MIDWAY ROMS`, '');
      };
      actions.append(removeButton(
        {
          key: 'superpac-midway', cls: 'danger', label: 'REMOVE MIDWAY', armedLabel: 'REMOVE MIDWAY?',
          failText: 'REMOVE FAILED', remove: removeMidway,
        },
        now,
      ));
    }
    card.append(actions);
  }
  return card;
}

function renderRomsScreen() {
  romsEl.replaceChildren(make('h1', '', 'MANAGE ROMS'));
  if (statusText) {
    const status = make('p', `rom-status${statusTone ? ' ' + statusTone : ''}`);
    fillStatus(status, statusText);
    romsEl.append(status);
  }
  const now = performance.now();
  for (const kind of ALL_GAMES) romsEl.append(gameCard(kind, now));

  const importMore = make('button', 'act', 'IMPORT ROM (.ZIP)');
  importMore.addEventListener('click', () => romInput.click());
  romsEl.append(importMore);
  if (CHIP_SPECS.some((s) => !!chipPool[s.id])) {
    const clearAll = async () => {
      await clearAllRoms(chipPool);
      session.machine = null;
      setStatus(null);
    };
    romsEl.append(removeButton(
      {
        key: 'all', cls: 'act danger', label: 'CLEAR ALL ROMS', armedLabel: 'CLEAR ALL?', failText: 'CLEAR FAILED',
        remove: clearAll,
      },
      now,
    ));
  }
  const done = make('button', 'done', 'DONE');
  done.addEventListener('click', closeRoms);
  const note = 'ROMs are stored locally on this device. Removing one game keeps the chips it shares with the others.';
  romsEl.append(make('p', 'note', note), done);
}

function openRoms() {
  disarmRemove();
  renderRomsScreen();
  romsEl.hidden = false;
  romsEl.scrollTop = 0;
  updateGestureExclusion();
}

export function closeRoms() {
  disarmRemove();
  romsEl.hidden = true;
  syncPickerUi();
  updateGestureExclusion();
}

export function wireRoms() {
  importBtn.addEventListener('click', () => romInput.click());
  romInput.addEventListener('change', () => { void importRomFiles(romInput.files); });
  manageBtn.addEventListener('click', openRoms);
}
