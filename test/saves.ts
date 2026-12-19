// The saved games of src/app/saves.ts over a localStorage kept in a Map, with stand-in machines: each version of Super
// Pac-Man keeps its own game, and RESET HIGH SCORE marks every save of the game. test/e2e/walk-mappy.mjs does the same
// in the app. Run via `npm test`.
import type { Machine } from '../src/machine.ts';
import { highTablesEqual, type HighTable } from '../src/highscore.ts';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };

const ls = new Map<string, string>();
/** A key the storage refuses to write (as when it is full), or null. */
let refused: string | null = null;
let failReadOnce: string | null = null;
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => {
      if (k === failReadOnce) {
        failReadOnce = null;
        throw new Error('Read failed');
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
// the app's modules read the stored settings when they load: after the storage above
const { SUPERPAC_PROGRAM_CRC } = await import('../src/mappy/romset.ts');
const { session, settings } = await import('../src/app/state.ts');
const saves = await import('../src/app/saves.ts');

const NAMCO = 'pellet80.superpac.resume', MIDWAY = 'pellet80.superpac.midway.resume';
/** A board running Super Pac-Man's `version`, in play at level `level`; its snapshot says which it is. */
const board = (version: 'namco' | 'midway', level = 1) => ({
  kind: 'superpac', romCrc: SUPERPAC_PROGRAM_CRC[version], playing: true, booted: true, level,
  snapshot: () => ({ kind: 'superpac', board: { version, level } }),
}) as unknown as Machine;
/** Power on `m`: its save is read afresh. */
const run = (m: Machine) => { session.machine = m; saves.forgetSavedGame(); };
const stored = (key: string) => JSON.parse(ls.get(key) ?? 'null') as { rom: number; level: number; noHigh?: true } | null;

// each version saves under its own key, and neither start drops the other's
run(board('namco', 3));
saves.saveGame();
run(board('midway', 5));
check(saves.savedGame() === null, 'the Midway version is not offered the Namco game');
saves.dropSave();   // 1P on the Midway title with no save of its own
check(stored(NAMCO)?.level === 3, 'a Midway start leaves the Namco game');
saves.saveGame();
check(stored(MIDWAY)?.rom === SUPERPAC_PROGRAM_CRC.midway && stored(MIDWAY)?.level === 5, 'the Midway game under its key');
check(stored(NAMCO)?.rom === SUPERPAC_PROGRAM_CRC.namco && stored(NAMCO)?.level === 3, 'the Namco game unchanged by it');
check(saves.savedLevelFor('superpac', 'namco') === 3 && saves.savedLevelFor('superpac', 'midway') === 5,
  'the picker can display both save levels without changing the active program');
run(board('namco'));
check(saves.savedGame()?.level === 3, 'the Namco version continues its own game');
run(board('midway'));
check(saves.savedGame()?.level === 5, 'the Midway version continues its own game');

// RESET HIGH SCORE marks both versions' games: the high score is one for the game
saves.dropSavedHigh('superpac');
check(stored(NAMCO)?.noHigh === true && stored(MIDWAY)?.noHigh === true, 'RESET HIGH SCORE marks both saves');
check(saves.savedGame()?.noHigh === true, 'and the running version\'s, as read');
saves.dropSave();
check(stored(MIDWAY) === null && stored(NAMCO)?.level === 3, 'dropping the Midway game keeps the Namco one');

// a save of the other version's program under a version's key (damaged storage) is offered to neither
ls.clear();
ls.set(NAMCO, JSON.stringify({ v: 1, rom: SUPERPAC_PROGRAM_CRC.midway, level: 7, snap: { kind: 'superpac', board: {} } }));
run(board('namco'));
check(saves.savedGame() === null, 'the Namco version is not offered a Midway game under its key');
run(board('midway'));
check(saves.savedGame() === null && stored(NAMCO)?.level === 7, 'nor the Midway version, and it is left where it is');

// from TEST on until the board's next boot nothing is saved: the program is on its way into its self-test
ls.clear();
session.testSession = true;
run(board('namco', 6));
saves.saveGame();
check(ls.size === 0, 'no save while TEST\'s session runs');
session.testSession = false;
saves.saveGame();
check(stored(NAMCO)?.level === 6, 'saved again after it');

// a save that storage refuses (full) is not the saved game: CONT continues what is stored, the earlier save or none
refused = NAMCO;
session.machine = board('namco', 8);
check(!saves.saveGame(), 'QUIT cannot claim the new frame was saved when an earlier save survives');
check(saves.savedGame()?.level === 6, 'refused save: the earlier save is still the one CONT continues');
ls.clear();
saves.saveGame();
check(saves.savedGame() === null, 'refused save with nothing stored: no saved game (QUIT says the game will be lost)');
refused = null;
session.latched = { ...settings, spLives: 5 };
check(saves.saveGame() && saves.savedGame()?.switches?.spLives === 5, 'successful save records applied switches');
session.latched = null;
check(saves.saveGame() && !saves.savedGame()?.switches, 're-saving a legacy game does not invent switches');

// SAVE HIGH SCORE keeps what somebody scored, not the score the program starts with (Super Pac-Man's follows its
// switches): stored, a 40,000 from LIVES 5 would stay on the row after the switches go back
ls.clear();
const HIGH = 'pellet80.superpac.high';
const scoring = (high: number, defaultHigh: number) => ({ ...board('namco'), high, defaultHigh }) as unknown as Machine;
run(scoring(40000, 40000));
saves.saveHigh();
check(!ls.has(HIGH), `the program's own starting high score is not stored (${ls.get(HIGH)})`);
run(scoring(35000, 30000));
saves.saveHigh();
check(ls.get(HIGH) === '35000', `a scored high score is stored (${ls.get(HIGH)})`);
run(scoring(30000, 30000));
saves.saveHigh();
check(ls.get(HIGH) === '35000', 'and stays when the board shows its starting score again');

// the other games keep their one key
ls.clear();
session.machine = { ...board('namco'), kind: 'pacnpal', romCrc: 0x1234, snapshot: () => ({ kind: 'pacnpal', board: {} }) } as unknown as Machine;
saves.forgetSavedGame();
saves.saveGame();
check([...ls.keys()].join() === 'pellet80.pacnpal.resume', `Pac & Pal saves under its key (${[...ls.keys()]})`);

// ---- BEST-5 high-score tables: factory guard, Namco/Midway sharing, SAVE HIGH SCORE off, merge, corrupt JSON, RESET
{
  const game = { ...board('namco'), player: 0, players: 1, scores: [12000, 90000], high: 30000, defaultHigh: 30000 };
  run(game as unknown as Machine);
  settings.saveHigh = true;
  saves.clearStoredHigh('superpac');
  saves.observeScores(session.machine!);
  game.scores[0] = 0;
  saves.saveHigh();
  check(saves.personalBest('superpac') === 12000 && !saves.storedHigh('superpac'),
    'an earned best survives game over below the factory record and ignores an inactive player');
  game.players = 2;
  saves.observeScores(session.machine!);
  saves.saveGame();
  check(saves.personalBest('superpac') === 12000, 'stale P2 score before P2 first plays is ignored');
  game.player = 1;
  game.scores[1] = 20000;
  saves.observeScores(session.machine!);
  saves.saveGame();
  check(saves.personalBest('superpac') === 20000, 'the other player can beat the best');
  const best = 'pellet80.superpac.best';
  for (const save of [saves.saveHigh, saves.saveGame]) {
    ls.set(best, '88880');
    game.scores[1] = 120;
    saves.observeScores(session.machine!);
    failReadOnce = best;
    save();
    check(ls.get(best) === '88880', 'a failed read never lowers a personal best');
    game.scores[1] = 90000;
    saves.observeScores(session.machine!);
    failReadOnce = best;
    save();
    check(ls.get(best) === '88880', 'a failed read defers a new best');
    game.scores[1] = 0;
    save();
    check(ls.get(best) === '90000', 'a later save retries the pending best');
  }
  saves.clearStoredHigh('superpac');
  settings.saveHigh = false;
  saves.observeScores(session.machine!);
  settings.saveHigh = true;
  saves.saveHigh();
  check(!saves.personalBest('superpac'), 'RESET clears personal best and OFF does not accumulate points');
}
{
  const SP_TBL = 'pellet80.superpac.table', PP_TBL = 'pellet80.pacnpal.table';
  const T1: HighTable = [
    { score: 54320, stage: 5, name: 'J.P' },
    { score: 30000, stage: 0, name: 'A.A' },
    { score: 30000, stage: 0, name: 'B.B' },
    { score: 30000, stage: 0, name: 'C.C' },
    { score: 30000, stage: 0, name: 'D.D' },
  ];
  const T2: HighTable = [
    { score: 88800, stage: 8, name: 'M.W' },
    ...T1.slice(0, 4),
  ];
  const WEAKER: HighTable = [
    { score: 40000, stage: 2, name: 'W.W' },
    { score: 30000, stage: 0, name: 'A.A' },
    { score: 30000, stage: 0, name: 'B.B' },
    { score: 30000, stage: 0, name: 'C.C' },
    { score: 30000, stage: 0, name: 'D.D' },
  ];
  const withTable = (
    kind: 'superpac' | 'pacnpal' | 'pacman',
    version: 'namco' | 'midway',
    o: { high: number; defaultHigh: number; settled?: boolean; hasCustomTable: boolean; highTable: HighTable | null },
  ) => ({
    ...board(version),
    kind,
    high: o.high,
    defaultHigh: o.defaultHigh,
    settled: o.settled ?? true,
    hasCustomTable: o.hasCustomTable,
    highTable: o.highTable,
  }) as unknown as Machine;

  ls.clear();
  settings.saveHigh = true;
  // untouched factory table is never stored (even with LIVES 5 default 40,000)
  run(withTable('superpac', 'namco', { high: 40000, defaultHigh: 40000, hasCustomTable: false, highTable: WEAKER }));
  saves.saveHigh();
  check(!ls.has(SP_TBL) && !ls.has(HIGH), 'untouched factory table is not stored');

  // custom table with scalar high == defaultHigh (e.g. a 30,000 tie with custom initials) stores the table without
  // storing the DIP default as the scalar high score
  const TIE30: HighTable = [
    { score: 30000, stage: 3, name: 'T.T' },
    { score: 30000, stage: 0, name: 'A.A' },
    { score: 30000, stage: 0, name: 'B.B' },
    { score: 30000, stage: 0, name: 'C.C' },
    { score: 30000, stage: 0, name: 'D.D' },
  ];
  run(withTable('superpac', 'namco', { high: 30000, defaultHigh: 30000, hasCustomTable: true, highTable: TIE30 }));
  saves.saveHigh();
  check(!ls.has(HIGH) && highTablesEqual(saves.storedHighTable('superpac'), TIE30),
    'custom table at defaultHigh stores the table without storing defaultHigh');

  // Namco stores T1, Midway updates the same shared table to T2
  run(withTable('superpac', 'namco', { high: 54320, defaultHigh: 30000, hasCustomTable: true, highTable: T1 }));
  saves.saveHigh();
  check(ls.get(HIGH) === '54320' && highTablesEqual(saves.storedHighTable('superpac'), T1), 'Namco stores table and high');
  run(withTable('superpac', 'midway', { high: 88800, defaultHigh: 30000, hasCustomTable: true, highTable: T2 }));
  saves.saveHigh();
  check(ls.get(HIGH) === '88800' && highTablesEqual(saves.storedHighTable('superpac'), T2),
    'Midway shares and updates the same Super Pac-Man table');

  // SAVE HIGH SCORE OFF stores nothing; turning it back ON with a weaker table never lowers the stored one
  settings.saveHigh = false;
  run(withTable('superpac', 'namco', { high: 99990, defaultHigh: 30000, hasCustomTable: true, highTable: WEAKER }));
  saves.saveHigh();
  check(ls.get(HIGH) === '88800' && highTablesEqual(saves.storedHighTable('superpac'), T2),
    'SAVE HIGH SCORE OFF writes neither high nor table');
  settings.saveHigh = true;
  run(withTable('superpac', 'namco', { high: 40000, defaultHigh: 30000, hasCustomTable: true, highTable: WEAKER }));
  for (const key of [HIGH, SP_TBL]) {
    failReadOnce = key;
    saves.saveHigh();
    check(ls.get(HIGH) === '88800' && highTablesEqual(saves.storedHighTable('superpac'), T2),
      'a failed read preserves the higher score and initials table');
  }
  session.testSession = true;
  run(withTable('superpac', 'namco', { high: 40000, defaultHigh: 30000, hasCustomTable: true,
    highTable: T2.map(row => ({ ...row, name: 'B  ' })) }));
  saves.saveHigh();
  check(highTablesEqual(saves.storedHighTable('superpac'), T2), 'TEST never commits unfinished initials');
  session.testSession = false;
  run(withTable('superpac', 'namco', { high: 40000, defaultHigh: 30000, hasCustomTable: true, highTable: WEAKER }));
  saves.saveHigh();
  check(highTablesEqual(saves.storedHighTable('superpac'), T2),
    'turning SAVE HIGH SCORE ON with a weaker table keeps the stored one');

  // corrupt table in storage is ignored while scalar top score still loads
  ls.set(SP_TBL, 'not json');
  check(saves.storedHighTable('superpac') === null && saves.storedHigh('superpac') === 88800,
    'corrupt stored table is ignored and storedHigh still loads');
  ls.set(SP_TBL, JSON.stringify([{ score: 100, stage: 1, name: 'bad' }]));
  check(saves.storedHighTable('superpac') === null && saves.storedHigh('superpac') === 88800,
    'invalid table entries are ignored and storedHigh still loads');

  // Pac & Pal keeps its own key, and clearStoredHigh clears both high and table of that game only
  run(withTable('superpac', 'namco', { high: 88800, defaultHigh: 30000, hasCustomTable: true, highTable: T2 }));
  saves.saveHigh();
  run(withTable('pacnpal', 'namco', { high: 54320, defaultHigh: 30000, hasCustomTable: true, highTable: T1 }));
  saves.saveHigh();
  check(ls.has(PP_TBL) && highTablesEqual(saves.storedHighTable('pacnpal'), T1), 'Pac & Pal stores its own table');
  saves.clearStoredHigh('superpac');
  check(!ls.has(HIGH) && !ls.has(SP_TBL) && saves.storedHighTable('superpac') === null &&
    highTablesEqual(saves.storedHighTable('pacnpal'), T1),
  'clearStoredHigh removes both high and table of that game only');

  // Pac-Man board games never store a table
  run(withTable('pacman', 'namco', { high: 50000, defaultHigh: 0, hasCustomTable: false, highTable: null }));
  saves.saveHigh();
  check(saves.storedHighTable('pacman') === null && !ls.has('pellet80.pacman.table'),
    'Pac-Man has no stored table');
}

console.log(fails ? `${fails} failures` : 'SAVES OK');
process.exit(fails ? 1 : 0);
