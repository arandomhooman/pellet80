// BACKUP on the SETTINGS screen (src/backup.ts, and EXPORT / IMPORT in src/app/saves.ts) over a localStorage kept in a
// Map: the file's round trip, every refused file changing nothing, scores that never go down, the table rule, unknown
// fields ignored, and the settings of an older or a newer app. Synthetic values only. Run via `npm test`.
import type { HighTable } from '../src/highscore.ts';
import type { Machine } from '../src/machine.ts';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };

const ls = new Map<string, string>();
/** A key the storage refuses to write (as when it is full), or null. */
let refused: string | null = null;
let failRead: string | null = null;
let readsBeforeFailure = 0;
Object.assign(globalThis, {
  localStorage: {
    getItem(k: string) {
      if (k === failRead && readsBeforeFailure-- === 0) {
        failRead = null;
        throw new Error('Storage unavailable');
      }
      return ls.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (k === refused) throw new Error('QuotaExceededError');
      ls.set(k, String(v));
    },
    removeItem: (k: string) => { ls.delete(k); },
  },
});

/** A phone that has played: two top scores, Super Pac-Man's table, settings someone chose, and a saved game. */
const TABLE: HighTable = [
  { score: 250000, stage: 12, name: 'ABC' },
  { score: 120000, stage: 7, name: 'D.E' },
  { score: 30000, stage: 0, name: '   ' },
  { score: 30000, stage: 0, name: '   ' },
  { score: 30000, stage: 0, name: '   ' },
];
const SAVE_TEXT = '{"v":1,"rom":1,"level":3,"snap":{}}';
function phone() {
  ls.clear();
  ls.set('pellet80.high', '54320');
  ls.set('pellet80.superpac.high', '250000');
  ls.set('pellet80.superpac.table', JSON.stringify(TABLE));
  ls.set('pellet80.pac.resume', SAVE_TEXT);
  ls.set('pellet80.settings', JSON.stringify({ volume: 50, pad: 'left', crt: 'crt', spRank: 11, padExplicit: true }));
}
phone();

// the app's modules read the stored settings when they load: after the storage above
const {
  BACKUP_FORMAT, BACKUP_TEXT, MAX_BACKUP_BYTES, backupFileName, backupText, mergeBackup, readBackup,
} = await import('../src/backup.ts');
const { DEFAULT_SETTINGS, OPTIONS, loadSettings } = await import('../src/settings.ts');
const { session, settings } = await import('../src/app/state.ts');
const saves = await import('../src/app/saves.ts');
const { highTablesEqual } = await import('../src/highscore.ts');

const WHEN = new Date(2026, 11, 7, 23, 5, 9);
const settingsObject = settings;
/** Load the stored settings into the app's settings object, as a launch does. */
const relaunch = () => { Object.assign(settings, loadSettings()); };
/** Everything stored, in a fixed order. */
const snapshot = () => JSON.stringify([...ls].sort(([a], [b]) => (a < b ? -1 : 1)));
const storedSettings = () => JSON.parse(ls.get('pellet80.settings') ?? 'null') as Record<string, unknown> | null;
/** The exported file of the phone as it is now, parsed. */
const exported = () => JSON.parse(backupText(saves.backupContents(), '1.1.0', WHEN)) as Record<string, any>;
/** A backup's text with `edit` applied to the parsed file first. */
const edited = (base: string, edit: (f: Record<string, any>) => void) => {
  const f = JSON.parse(base) as Record<string, any>;
  edit(f);
  return JSON.stringify(f);
};

relaunch();
check(settings.volume === 50 && settings.pad === 'left' && settings.spRank === 11, 'the phone\'s settings load');

// ---- EXPORT: every game's top score, the stored tables, the settings with the PAD flag; no saved game
const text = backupText(saves.backupContents(), '1.1.0', WHEN);
{
  const f = JSON.parse(text) as Record<string, any>;
  check(f.app === 'Pellet80' && f.format === BACKUP_FORMAT && f.appVersion === '1.1.0', 'names the app, format, version');
  check(f.saved === WHEN.toISOString(), 'says when it was made');
  check(JSON.stringify(f.highScores) === '{"pacman":54320,"mspac":0,"pacplus":0,"superpac":250000,"pacnpal":0,"jrpacman":0}',
    `every game's top score, 0 for none: ${JSON.stringify(f.highScores)}`);
  check(Object.keys(f.highTables).join() === 'superpac' && highTablesEqual(f.highTables.superpac, TABLE),
    'the stored table, and none for a game without one stored');
  const keys = Object.keys(OPTIONS);
  check(keys.every((k) => k in f.settings) && Object.keys(f.settings).length === keys.length + 1,
    'every setting, plus the PAD flag');
  check(f.settings.volume === 50 && f.settings.pad === 'left' && f.settings.padExplicit === true,
    'the settings as they stand, the PAD flag as stored');
  check(!text.includes(SAVE_TEXT) && !text.includes('"level"') && !text.includes('"snap"'), 'no saved game in it');
  check(text.startsWith('{\n  "app": "Pellet80",\n  "format": 1,') && text.endsWith('}\n'), 'readable, one field a line');
  const read = readBackup(text);
  check(read.ok, 'its own export reads back');
  if (read.ok) {
    check(JSON.stringify(read.contents) === JSON.stringify({
      highScores: f.highScores, highTables: f.highTables, settings: f.settings, personalBests: f.personalBests,
    }), 'read back unchanged');
  }
}
check(backupFileName(new Date(2026, 0, 5, 23, 59)) === 'pellet80-backup-2026-01-05.json', 'the file name, by local date');

// the running board's high score is stored before the export reads it
session.machine = {
  kind: 'mspac', booted: true, settled: false, high: 99990, defaultHigh: 0, hasCustomTable: false,
} as unknown as Machine;
check(exported().highScores.mspac === 99990, 'EXPORT stores the running board\'s high score first');
ls.delete('pellet80.mspac.high');
refused = 'pellet80.mspac.high';
let rejected = false;
try { exported(); } catch { rejected = true; }
check(rejected && !ls.has(refused), 'EXPORT refuses a file when the running score cannot be stored');
refused = null;
session.machine = null;
ls.delete('pellet80.mspac.high');

for (const key of ['high', 'superpac.table', 'superpac.best', 'settings']) {
  failRead = 'pellet80.' + key;
  readsBeforeFailure = 0;
  const before = snapshot();
  let failed = false;
  try { exported(); } catch { failed = true; }
  check(failed && snapshot() === before, `EXPORT aborts on an unreadable ${key} without changing storage`);
}
check(exported().highScores.pacman === 54320, 'retry after a read error exports the intact score');

// a fresh install that never stored its settings: PAD is still the screen's default, not a choice
{
  ls.clear();
  check(exported().settings.padExplicit === false, 'nothing stored: PAD goes as not chosen');
  ls.set('pellet80.settings', JSON.stringify({ volume: 75, pad: 'left' }));
  check(!('padExplicit' in exported().settings), 'stored without the flag (an older app): none goes, the loader decides');
  phone();
  relaunch();
}

// ---- IMPORT on a fresh install: everything comes back, saved games stay out
{
  ls.clear();
  relaunch();
  check(settings.volume === DEFAULT_SETTINGS.volume, 'fresh install: default settings');
  const r = saves.importBackup(text);
  check(r.ok && !r.keptHigher, `imports, nothing kept over it (${JSON.stringify(r)})`);
  check(ls.get('pellet80.high') === '54320' && ls.get('pellet80.superpac.high') === '250000',
    'the top scores are stored');
  check(highTablesEqual(JSON.parse(ls.get('pellet80.superpac.table') ?? 'null'), TABLE), 'the table is stored');
  check(!ls.has('pellet80.mspac.high') && !ls.has('pellet80.pacnpal.table'), 'a 0 score or a missing table stores nothing');
  check(!ls.has('pellet80.pac.resume'), 'no saved game');
  check(settings === settingsObject, 'the app\'s one settings object, changed in place');
  check(settings.volume === 50 && settings.pad === 'left' && settings.crt === 'crt' && settings.spRank === 11,
    'the settings are the file\'s');
  check(storedSettings()?.padExplicit === true && storedSettings()?.volume === 50, 'and stored');
  const now = JSON.stringify(settings);
  relaunch();
  check(JSON.stringify(settings) === now, 'the next launch loads the same settings');
  const again = exported();
  check(again.settings.padExplicit === true && JSON.stringify(again.highScores) === JSON.stringify(JSON.parse(text).highScores),
    'exported again, the same file');
}

// ---- later writes can fail even if there was space for settings
{
  const file = edited(text, f => {
    f.settings.volume = 25;
    f.highScores.jrpacman = 32000;
    f.personalBests = { superpac: 12000, jrpacman: 32000 };
    f.highTables.superpac[0].name = 'NEW';
  });
  const before = snapshot(), old = JSON.stringify(settings);
  for (const key of ['superpac.table', 'superpac.best', 'jrpacman.high', 'jrpacman.best']) {
    refused = 'pellet80.' + key;
    const r = saves.importBackup(file);
    check(!r.ok && snapshot() === before && JSON.stringify(settings) === old, 'roll back after refusing ' + key);
  }
  refused = null;
  check(saves.importBackup(file).ok && exported().personalBests.superpac === 12000 &&
    exported().personalBests.jrpacman === 32000 && exported().highTables.superpac[0].name === 'NEW',
    'personal bests and equal-score initials are imported');
  const legacy = edited(text, f => { delete f.personalBests; delete f.highScores.jrpacman; });
  check(saves.importBackup(legacy).ok && exported().personalBests.jrpacman === 32000, 'older backups retain new bests');
}

// A missing entry in a new backup means zero. Legacy files make no claim about personal bests.
{
  ls.clear();
  const empty = backupText(saves.backupContents(), '1.1.0', WHEN);
  ls.set('pellet80.superpac.best', '12000');
  const r = saves.importBackup(empty);
  check(r.ok && r.keptHigher && saves.personalBest('superpac') === 12000, 'sparse backup reports higher local best');
  const legacy = saves.importBackup(edited(empty, f => { delete f.personalBests; }));
  check(legacy.ok && !legacy.keptHigher && saves.personalBest('superpac') === 12000, 'legacy backup leaves bests alone');
}

// A failed read must never be interpreted as permission to overwrite or delete a record.
{
  phone();
  relaunch();
  ls.set('pellet80.superpac.best', '12000');
  const before = snapshot(), was = JSON.stringify(settings);
  const incoming = edited(text, f => {
    f.settings.volume = 25;
    f.highScores.pacman = 120;
    f.personalBests = { superpac: 250 };
    f.highTables.superpac[0].name = 'NEW';
  });
  for (const [key, count] of [['settings', 0], ['high', 0], ['superpac.best', 0], ['superpac.table', 1]] as const) {
    failRead = 'pellet80.' + key;
    readsBeforeFailure = count;
    refused = key === 'settings' ? failRead : null;
    const result = saves.importBackup(incoming);
    check(!result.ok && result.message === BACKUP_TEXT.storeFailed && failRead === null &&
      snapshot() === before && JSON.stringify(settings) === was, 'safe recovery after a failed read of ' + key);
    refused = null;
    failRead = null;
  }
}

// ---- every refused file changes nothing and says why
{
  phone();
  relaunch();
  const base = text;
  const cases: [string, string, string][] = [
    ['not JSON', 'not json {', BACKUP_TEXT.notBackup],
    ['an array', '[]', BACKUP_TEXT.notBackup],
    ['another app\'s', JSON.stringify({ app: 'Other', format: 1 }), BACKUP_TEXT.notBackup],
    ['no app name', edited(base, (f) => { delete f.app; }), BACKUP_TEXT.notBackup],
    ['too large', ' '.repeat(MAX_BACKUP_BYTES + 1), BACKUP_TEXT.tooLarge],
    ['format 2', edited(base, (f) => { f.format = 2; }), BACKUP_TEXT.newer],
    ['format 0', edited(base, (f) => { f.format = 0; }), BACKUP_TEXT.unknownFormat],
    ['format "1"', edited(base, (f) => { f.format = '1'; }), BACKUP_TEXT.unknownFormat],
    ['format 1.5', edited(base, (f) => { f.format = 1.5; }), BACKUP_TEXT.unknownFormat],
    ['no format', edited(base, (f) => { delete f.format; }), BACKUP_TEXT.unknownFormat],
    ['no highScores', edited(base, (f) => { delete f.highScores; }), BACKUP_TEXT.damaged],
    ['highScores an array', edited(base, (f) => { f.highScores = [1]; }), BACKUP_TEXT.damaged],
    ['no highTables', edited(base, (f) => { delete f.highTables; }), BACKUP_TEXT.damaged],
    ['settings null', edited(base, (f) => { f.settings = null; }), BACKUP_TEXT.damaged],
    ['a negative score', edited(base, (f) => { f.highScores.mspac = -10; }), BACKUP_TEXT.badScore],
    ['a score past the digits', edited(base, (f) => { f.highScores.pacman = 1000000; }), BACKUP_TEXT.badScore],
    ['Super Pac-Man\'s top on Pac-Man', edited(base, (f) => { f.highScores.pacman = 9999990; }), BACKUP_TEXT.badScore],
    ['a fraction', edited(base, (f) => { f.highScores.pacnpal = 12.5; }), BACKUP_TEXT.badScore],
    ['a score as text', edited(base, (f) => { f.highScores.mspac = '100'; }), BACKUP_TEXT.badScore],
    ['a null score', edited(base, (f) => { f.highScores.pacplus = null; }), BACKUP_TEXT.badScore],
    ['a huge score', edited(base, (f) => { f.highScores.superpac = 1e21; }), BACKUP_TEXT.badScore],
    ['a table of 4', edited(base, (f) => { f.highTables.superpac.pop(); }), BACKUP_TEXT.badTable],
    ['a table out of order', edited(base, (f) => { f.highTables.superpac[4].score = 990000; }), BACKUP_TEXT.badTable],
    ['a table name', edited(base, (f) => { f.highTables.superpac[0].name = 'ab'; }), BACKUP_TEXT.badTable],
    ['a table stage', edited(base, (f) => { f.highTables.superpac[1].stage = 100; }), BACKUP_TEXT.badTable],
    ['a table not a list', edited(base, (f) => { f.highTables.pacnpal = { score: 10 }; }), BACKUP_TEXT.badTable],
    ['VOLUME 33', edited(base, (f) => { f.settings.volume = 33; }), BACKUP_TEXT.badSetting],
    ['PAD TOP', edited(base, (f) => { f.settings.pad = 'top'; }), BACKUP_TEXT.badSetting],
    ['LIVES as text', edited(base, (f) => { f.settings.lives = '3'; }), BACKUP_TEXT.badSetting],
    ['HAPTICS as an old boolean', edited(base, (f) => { f.settings.haptics = true; }), BACKUP_TEXT.badSetting],
    ['the PAD flag as text', edited(base, (f) => { f.settings.padExplicit = 'yes'; }), BACKUP_TEXT.badSetting],
  ];
  for (const [what, bad, message] of cases) {
    const before = snapshot(), was = JSON.stringify(settings);
    const r = saves.importBackup(bad);
    check(!r.ok && r.message === message, `${what}: refused with "${message}" (${JSON.stringify(r)})`);
    check(snapshot() === before && JSON.stringify(settings) === was, `${what}: nothing changed`);
  }
  // storage that refuses the settings: nothing changes either
  refused = 'pellet80.settings';
  const before = snapshot(), was = JSON.stringify(settings);
  const r = saves.importBackup(edited(base, (f) => { f.highScores.mspac = 5000; f.settings.volume = 25; }));
  check(!r.ok && r.message === BACKUP_TEXT.storeFailed, `storage refuses: "${BACKUP_TEXT.storeFailed}"`);
  check(snapshot() === before && JSON.stringify(settings) === was, 'storage refuses: nothing changed');
  refused = null;
}

// ---- scores never go down
{
  phone();
  relaunch();
  const r = saves.importBackup(edited(text, (f) => {
    f.highScores.pacman = 10000;    // lower than the phone's 54,320
    f.highScores.mspac = 777770;    // the phone has none
    f.highScores.superpac = 250000; // the same
  }));
  check(r.ok && r.keptHigher, 'a higher score on the phone is said to be kept');
  check(ls.get('pellet80.high') === '54320', 'the phone\'s higher top score stays');
  check(ls.get('pellet80.mspac.high') === '777770', 'the file\'s higher one is stored');
  check(ls.get('pellet80.superpac.high') === '250000', 'an equal one stays');
  const zeros = saves.importBackup(edited(text, (f) => {
    for (const k of Object.keys(f.highScores)) f.highScores[k] = 0;
    f.highTables = {};
  }));
  check(zeros.ok && ls.get('pellet80.high') === '54320' && ls.get('pellet80.mspac.high') === '777770',
    'a file of zeros lowers nothing');
  check(highTablesEqual(JSON.parse(ls.get('pellet80.superpac.table') ?? 'null'), TABLE), 'nor the table');
}

// ---- tables: the file's replaces the phone's only when none of its five scores is lower, rank by rank
{
  const higher: HighTable = TABLE.map((e, i) => ({ ...e, score: e.score + (i === 0 ? 10 : 0), name: 'NEW' }));
  const mixed: HighTable = [
    { score: 900000, stage: 30, name: 'TOP' }, { score: 800000, stage: 20, name: 'TOP' },
    { score: 20000, stage: 1, name: 'LOW' }, { score: 10000, stage: 1, name: 'LOW' }, { score: 10, stage: 1, name: 'LOW' },
  ];
  const tied: HighTable = TABLE.map((e) => ({ ...e, name: 'TIE' }));
  const merge = (phoneTable: HighTable | null, fileTable: HighTable) => mergeBackup(
    { highScores: {}, highTables: { superpac: phoneTable } },
    { highScores: {}, highTables: { superpac: fileTable }, settings: {} },
  );
  let m = merge(TABLE, higher);
  check(highTablesEqual(m.highTables.superpac ?? null, higher) && !m.keptHigher, 'no rank lower: the file\'s table');
  m = merge(TABLE, mixed);
  check(m.highTables.superpac === undefined && m.keptHigher, 'one rank lower: the phone\'s table stays, all five');
  m = merge(null, mixed);
  check(highTablesEqual(m.highTables.superpac ?? null, mixed), 'no table on the phone: the file\'s');
  m = merge(TABLE, tied);
  check(highTablesEqual(m.highTables.superpac ?? null, tied) && !m.keptHigher, 'every score tied: the file\'s entries');
  m = merge(TABLE, TABLE);
  check(m.highTables.superpac === undefined && !m.keptHigher, 'the same table: nothing to store');
  // and through IMPORT
  phone();
  relaunch();
  let r = saves.importBackup(edited(text, (f) => { f.highTables.superpac = mixed; f.highTables.pacnpal = mixed; }));
  check(r.ok && r.keptHigher, 'IMPORT with a mixed table says a higher one was kept');
  check(highTablesEqual(JSON.parse(ls.get('pellet80.superpac.table') ?? 'null'), TABLE), 'the phone\'s table stays');
  check(highTablesEqual(JSON.parse(ls.get('pellet80.pacnpal.table') ?? 'null'), mixed), 'Pac & Pal had none: the file\'s');
  r = saves.importBackup(edited(text, (f) => { f.highTables.superpac = higher; }));
  check(r.ok && highTablesEqual(JSON.parse(ls.get('pellet80.superpac.table') ?? 'null'), higher), 'a higher one replaces it');
}

// ---- what the app does not know is left out
{
  phone();
  relaunch();
  const r = saves.importBackup(edited(text, (f) => {
    f.theme = 'dark';
    f.highScores.galaga = 5;
    f.highTables.pacman = [{ score: 1 }];   // a game that keeps no table here
    f.highTables.galaga = 'x';
    f.settings.newSetting = 3;
    f.settings.volume = 75;
  }));
  check(r.ok, `unknown fields, games and settings are ignored (${JSON.stringify(r)})`);
  check([...ls.keys()].every((k) => !/galaga|theme|pacman\.table/.test(k)), 'none of them is stored');
  check(!('newSetting' in settings) && !('newSetting' in (storedSettings() ?? {})) && settings.volume === 75,
    'an unknown setting stays out; the known ones apply');
}

// ---- an older app's file: settings it did not have take their defaults; a newer one's extra settings are ignored
{
  phone();
  relaunch();
  const older = edited(text, (f) => {
    f.appVersion = '1.1.0';
    delete f.settings.scaling;
    delete f.settings.swipe;
    delete f.settings.padExplicit;
  });
  ls.set('pellet80.settings', JSON.stringify({ ...settings, scaling: 'whole', swipe: 7, padExplicit: true }));
  relaunch();
  check(settings.scaling === 'whole' && settings.swipe === 7, 'before: the phone has its own SCALING and SWIPE');
  let r = saves.importBackup(older);
  check(r.ok && settings.scaling === DEFAULT_SETTINGS.scaling && settings.swipe === DEFAULT_SETTINGS.swipe,
    `missing settings take their defaults (${settings.scaling}, ${settings.swipe})`);
  check(settings.pad === 'left', 'no PAD flag in the file: a PAD value counts as chosen, as the loader reads one');
  const newer = edited(text, (f) => {
    f.appVersion = '9.0.0';
    f.settings.someFutureSwitch = 'on';
    f.highScores.someFutureGame = 1230;
  });
  r = saves.importBackup(newer);
  check(r.ok && !('someFutureSwitch' in settings), 'a newer app\'s file: its extra settings and games are ignored');
  // a value a newer app may add to a setting this one has is refused like damage: the file names it as unknown
  r = saves.importBackup(edited(newer, (f) => { f.settings.volume = 0; }));
  check(!r.ok && r.message === BACKUP_TEXT.badSetting, 'a value this app does not have is refused');
}

// ---- PAD: chosen on the phone it came from, it stays; left at that screen's default, this screen's default applies
{
  phone();
  relaunch();
  let r = saves.importBackup(edited(text, (f) => { f.settings.pad = 'right'; f.settings.padExplicit = false; }));
  check(r.ok && settings.pad === DEFAULT_SETTINGS.pad && storedSettings()?.padExplicit === false,
    `not chosen: this screen's default (${settings.pad})`);
  relaunch();
  check(settings.pad === DEFAULT_SETTINGS.pad, 'and so after the next launch');
  r = saves.importBackup(edited(text, (f) => { f.settings.pad = 'right'; f.settings.padExplicit = true; }));
  check(r.ok && settings.pad === 'right' && storedSettings()?.padExplicit === true, 'chosen: the file\'s PAD');
  relaunch();
  check(settings.pad === 'right', 'and so after the next launch');
}

console.log(fails ? `${fails} failures` : 'BACKUP OK');
process.exit(fails ? 1 : 0);
