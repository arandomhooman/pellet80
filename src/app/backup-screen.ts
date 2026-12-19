// The BACKUP block at the end of SETTINGS: EXPORT writes the high scores and settings to a file (src/backup.ts), and
// IMPORT reads one back. In the app the shell saves the file where the user picks (MainActivity: saveBackup); in a
// plain browser it downloads. IMPORT goes through the page's file input, as the ROM import does, after a second tap
// to confirm, since it replaces the settings. Over a paused game IMPORT is locked, like the rows above.
import { backupFileName, backupText, BACKUP_HEADING, BACKUP_HELP, BACKUP_TEXT, MAX_BACKUP_BYTES } from '../backup.ts';
import { barMode, Confirm } from '../ui.ts';
import { showToast } from './bar.ts';
import { make, settingsEl } from './dom.ts';
import { restartGame } from './picker.ts';
import { backupContents, importBackup } from './saves.ts';
import { session, settings, sound, uiState } from './state.ts';

declare global {
  interface Window {
    /** MainActivity calls it when Android's save picker is done: 'saved', 'failed' (the file could not be written,
     *  or no picker was found) or 'cancelled' (closed without a place). */
    __pellet80BackupSaved?: (result: string) => void;
  }
}

/** MainActivity's saveBackup on the AndroidApp bridge: true when the save picker is on its way. Absent in a plain
 *  browser and in a shell from before it. */
type SaveBackup = (text: string, name: string) => boolean;

/** The file input IMPORT opens (index.html): outside SETTINGS, which is rebuilt each time it opens. */
const backupInput = document.getElementById('backupInput') as HTMLInputElement;

/** The block on the screen now: its status line, and what IMPORT needs. Null before SETTINGS first opens. */
let current: { say: (text: string | null, error?: boolean) => void; inGame: boolean; close: () => void } | null = null;
/** The timer that takes IMPORT? back if it is not confirmed. */
let importTimer = 0;

/** A download of `text` as file `name`, for a plain browser. */
function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function exportBackup() {
  if (!current) return;
  const now = new Date();
  let text: string;
  try {
    text = backupText(backupContents(), __BUILD__.version, now);
  } catch {
    current.say('Could not read all records. No backup was created. Try again.', true);
    return;
  }
  const name = backupFileName(now);
  const bridge = window.AndroidApp as { saveBackup?: SaveBackup } | undefined;
  if (typeof bridge?.saveBackup === 'function') {
    let started = false;
    try {
      started = bridge.saveBackup(text, name);
    } catch { /* no picker */ }
    // the picker's outcome comes back through __pellet80BackupSaved
    current.say(started ? null : BACKUP_TEXT.saveFailed, !started);
    return;
  }
  download(text, name);
  current.say(BACKUP_TEXT.downloaded);
}

window.__pellet80BackupSaved = (result: string) => {
  if (result === 'saved') current?.say(BACKUP_TEXT.saved);
  else if (result === 'failed') current?.say(BACKUP_TEXT.saveFailed, true);
  else current?.say(null);
};

/** The file picked after IMPORT?: read, checked and applied (src/app/saves.ts: importBackup), or refused with the
 *  reason under the buttons. Applied, SETTINGS closes and the game is powered on again, as RESTART TO APPLY does:
 *  the board takes in the imported switches and puts the stored high score back on its title. */
async function importFile(file: File | undefined) {
  const block = current;
  if (!file || !block) return;
  try {
    if (block.inGame || barMode(uiState()) === 'paused') {
      block.say(BACKUP_TEXT.inGame, true);
      return;
    }
    if (file.size > MAX_BACKUP_BYTES) {
      block.say(BACKUP_TEXT.tooLarge, true);
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      block.say(BACKUP_TEXT.readFailed, true);
      return;
    }
    if (block !== current || settingsEl.hidden) return;   // SETTINGS was closed meanwhile
    const result = importBackup(text);
    if (!result.ok) {
      block.say(result.message, true);
      return;
    }
    sound.setVolume(settings.volume / 100);
    block.close();
    // IMPORT has already saved the outgoing board. Saving it again can overwrite imported initials.
    if (session.machine) restartGame(true);
    showToast(result.keptHigher ? `${BACKUP_TEXT.imported} ${BACKUP_TEXT.keptHigher}` : BACKUP_TEXT.imported, 5000);
  } finally {
    backupInput.value = '';
  }
}

backupInput.addEventListener('change', () => { void importFile(backupInput.files?.[0]); });

/** The BACKUP block: its heading, EXPORT and IMPORT, a status line and the help sentence. A `section`, so the screen's
 *  own children stay its headings, rows and help texts. `inGame`: SETTINGS is open over a paused game. `close` closes
 *  SETTINGS. */
export function backupBlock(inGame: boolean, close: () => void): HTMLElement {
  clearTimeout(importTimer);
  const block = make('section', 'backup');
  const exportBtn = make('button', 'backup-export', 'EXPORT');
  const importBtn = make('button', 'backup-import danger', 'IMPORT');
  const status = make('p', 'backup-status');
  status.setAttribute('role', 'status');
  status.hidden = true;
  const say = (text: string | null, error = false) => {
    status.hidden = !text;
    status.textContent = text ?? '';
    status.classList.toggle('err', error);
  };
  current = { say, inGame, close };

  const confirm = new Confirm(3000);
  const draw = () => {
    const armed = confirm.armed('import', performance.now());
    importBtn.classList.toggle('confirm', armed);
    importBtn.textContent = armed ? 'IMPORT?' : 'IMPORT';
  };
  importBtn.disabled = inGame;
  exportBtn.addEventListener('click', exportBackup);
  importBtn.addEventListener('click', () => {
    if (inGame) return;
    clearTimeout(importTimer);
    if (!confirm.press('import', performance.now())) {
      say(null);
      draw();
      importTimer = window.setTimeout(() => {
        confirm.disarm();
        draw();
      }, confirm.ms);
      return;
    }
    draw();
    backupInput.value = '';
    backupInput.click();
  });

  block.append(make('h2', '', BACKUP_HEADING), exportBtn, importBtn, status, make('p', 'backup-help', BACKUP_HELP));
  return block;
}
