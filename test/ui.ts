// UI logic outside the DOM: the SETTINGS rows, their blocks and help texts, settings parsing, cycling and latching,
// the bar / TEST / Back / keep-screen-on rules (src/ui.ts), the two-step confirm and the high-score policy
// (src/highscore.ts).
// Run via `npm test`.
import {
  CHOICES, DEFAULT_SETTINGS, IN_GAME, LATCHED, LIVE, OPTIONS, ROWS, SECTIONS, NOTE, NOTE_IN_GAME, NOTE_VERSION,
  highScoreText, isLatched, latch, restoredSwitches, savedSwitches,
  lockedInGame, needsReset, pendingKeys, nextValue,
  noteShown, noteText, parseSettings, defaultPadForViewport, rowShown, screenBlocks, valueLabel, type Settings,
} from '../src/settings.ts';
import { ALL_GAMES, GAME_NAMES, type GameKind } from '../src/machine.ts';
import { barButtons, barMode, backAction, keepScreenOn, testVisible, Confirm, type UiState } from '../src/ui.ts';
import { SCORE_MAX, mergeHigh, parseHigh, resumeHigh } from '../src/highscore.ts';
import { readGamepad } from '../src/input.ts';
import { LiveSound, type LiveAudioCtx } from '../src/stream-audio.ts';

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
declare const process: { exit(c: number): void };

// ---- the SETTINGS rows: order, blocks, the * marks and the help texts
{
  const order = (s: string) => ROWS.filter((r) => r.section === s).map((r) => r.label).join(',');
  check(
    order('game') === 'COINAGE,LIVES,BONUS LIFE,DIFFICULTY,SPEEDUP,SPEEDUP,SPEEDUP,VERSION,COINAGE,LIVES,BONUS LIFE,DIFFICULTY,COINAGE,LIVES,' +
      'BONUS LIFE,DIFFICULTY',
    `rows of a game alone: ${order('game')}`,
  );
  check(order('board') === 'COINAGE,LIVES,BONUS LIFE,DIFFICULTY', `the Pac-Man board's shared rows: ${order('board')}`);
  check(order('all') === '2P ORIENTATION,SAVE HIGH SCORE,RESUME LEVEL', `rows for every game: ${order('all')}`);
  check(order('advanced') === 'GHOST NAMES,DEMO SOUNDS,RACK TEST,TEST BUTTONS,SCREEN EFFECT,SCALING',
    `advanced rows: ${order('advanced')}`);
  check(order('app') === 'SKIP STARTUP TEST,VOLUME,HAPTICS,PAD,SWIPE SENSITIVITY', `app rows: ${order('app')}`);
  check(SECTIONS.map((s) => (typeof s.heading === 'string' ? s.heading : s.heading.join('+'))).join('|') ===
    'running game|pacman+mspac+pacplus|ALL GAMES|ADVANCED SETTINGS|APP', 'blocks and their headings, in order');
  check(ROWS.filter((r) => ALL_GAMES.some((k) => isLatched(r.key, k))).map((r) => r.key).sort().join() ===
    [...LATCHED].sort().join(), 'the * is on the latched switches only');
  check(ROWS.length === Object.keys(OPTIONS).length && new Set(ROWS.map((r) => r.key)).size === ROWS.length,
    'one row per setting');
  check(ROWS.filter((r) => r.section === 'board').every((r) => r.games?.join() === 'pacman,mspac,pacplus') &&
    ROWS.filter((r) => r.section === 'game').every((r) => r.games?.length === 1) &&
    ROWS.filter((r) => r.section === 'all').every((r) => !r.games || r.games.length === ALL_GAMES.length),
  'a game\'s block holds one game\'s rows, the board block the three Pac-Man board games\', ALL GAMES every game\'s');
  check(ROWS.filter((r) => /^SPEEDUP/.test(r.label)).map((r) => `${r.key}:${r.label}:${r.games}`).join() ===
    'speedupPac:SPEEDUP:pacman,speedupMs:SPEEDUP:mspac,speedupPlus:SPEEDUP:pacplus',
  'SPEEDUP under each Pac-Man board game\'s own name, with its stored key');
  check(ROWS.every((r) => r.help.length > 20 && r.help.endsWith('.')), 'every row has a help text');
  check(ROWS.every((r) => !/\bkey(board)?\b/i.test(r.help)), 'no keyboard keys in the help');
  check(NOTE === '* Takes effect when the game restarts: after QUIT, or at once with RESTART TO APPLY, which shows ' +
    'here when you change one.', 'the note names QUIT and RESTART TO APPLY');
  check(NOTE_VERSION === `${NOTE} After QUIT the game keeps its VERSION.`,
    'the note beside VERSION says QUIT does not change it');
  check(/takes effect when you tap RESTART TO APPLY, or the next time you pick the game\.$/
    .test(ROWS.find((r) => r.key === 'spVersion')!.help), 'VERSION help: RESTART TO APPLY or a pick');
  {
    const sp = (versions: boolean) => ({ kind: 'superpac' as const, features: { testMode: true, button: true, versions } });
    check(noteText(sp(true)) === NOTE_VERSION && noteText(sp(false)) === NOTE && noteText(null) === NOTE,
      'the note names VERSION only while its row shows');
  }
  const help = (k: keyof Settings) => ROWS.find((r) => r.key === k)!.help;
  check(
    help('cocktail') === 'NORMAL keeps the screen upright for both players. FLIPPED turns it 180° on player 2\'s ' +
      'turn, for a cocktail table where the players sit on opposite sides.',
    '2P ORIENTATION help, with the real degree sign',
  );
  check(help('hard').startsWith('HARD makes each level play like a later one.'), 'DIFFICULTY help says "a later one"');
  // what both boards' service screens show: the Pac-Man board's MEMORY OK and its switches; the Super Pac-Man
  // board's RAM OK and ROM OK, its switches, and SOUND nn, which a press steps (test/lockstep/machine.ts)
  check(
    help('showTest') === 'ON shows a TEST button on the start screen and when paused. It opens the board\'s service ' +
      'screen, which checks the memory and shows how the switches are set. On Super Pac-Man and Pac & Pal it also ' +
      'has a sound test. Press TEST again to leave.',
    'TEST BUTTONS help',
  );
  check(
    help('coinage') === 'This is what one coin buys. 2 COINS 1 CREDIT means you tap COIN twice for each game. ' +
      'FREE PLAY needs no coins.',
    'COINAGE help',
  );
  check(help('spCoinage').includes('2 COINS 3 CREDITS gives 3 credits for every 2 coins.') &&
    help('ppCoinage') === help('spCoinage'), 'the Super Pac-Man board\'s COINAGE help names 2 COINS 3 CREDITS');
  check(help('crt').startsWith('OFF shows the game\'s pixels sharp and plain. SCANLINES ') &&
    /CRT draws it the way an arcade monitor shows it/.test(help('crt')) &&
    /dark lines running down the picture/.test(help('crt')) &&    help('crt').endsWith('If the phone cannot draw CRT, you get SCANLINES instead.'),
  'SCREEN EFFECT help: each value, and the fallback');
  check(help('scaling').startsWith('FIT makes the picture as big as the screen allows') &&
    /WHOLE NUMBER draws every game pixel as the same square of screen pixels/.test(help('scaling')),
  'SCALING help: both values');
  // k is the largest whole number that fits FIT's box, so the picture can lose almost a third of its size (k 2 where
  // FIT scales 2.9: measured on the emulator in landscape at a device pixel ratio of 2.55); "a little" would mislead
  check(help('scaling').endsWith('On some screens that makes the picture quite a bit smaller.'),
    'SCALING help: says the picture can come out quite a bit smaller');
  const rack = ROWS.find((r) => r.key === 'rackTest')!;
  check(rack.games?.join() === 'pacman,mspac,pacplus,superpac,jrpacman' && /On Super Pac-Man it works the board's freeze switch/
    .test(rack.help), `RACK TEST: the Pac-Man board's games and Super Pac-Man, its help says what SKIP does there (${rack.games})`);
}

// ---- values: labels and cycling
/** A SETTINGS row of setting `k` showing `value` fits on one line of a `w` px wide screen, its label wrapped only
 *  between words. src/style.css (#dip): the text is Press Start 2P (one em per character) at min(10px, 2.5vw), the
 *  screen has 16 px padding each side, the row's gaps are 8 px, the "?" button is 40 px, and the value button, which
 *  never shrinks, is its text plus 2 x 10 px (padding and border), at least min(140px, 34vw). */
function rowFits(k: keyof Settings, value: string, w: number): boolean {
  const em = Math.min(10, 0.025 * w);
  const row = ROWS.find((r) => r.key === k)!;
  const label = row.label + (ALL_GAMES.some((g) => isLatched(k, g)) ? ' *' : '');
  const word = Math.max(...label.split(' ').map((t) => t.length));
  const button = Math.max(value.length * em + 20, Math.min(140, 0.34 * w));
  return word * em + 8 + 40 + 8 + button <= w - 32;
}
{
  check(rowFits('spCoinage', '2 COINS 3 CREDITS', 320) && !rowFits('spCoinage', '2 COINS 3 CREDITS AND MORE', 320),
    'the row fit rule takes 17 characters on COINAGE and refuses a far longer value');
  // the HIGH SCORE row adds the score (one em a digit, 8 px gap) before its RESET? button
  for (const w of [320, 360]) {
    const em = Math.min(10, 0.025 * w), digits = Math.max(...ALL_GAMES.map((k) => String(SCORE_MAX[k]).length));
    const button = Math.max('RESET?'.length * em + 20, Math.min(140, 0.34 * w));
    check('SCORE'.length * em + 8 + 40 + 8 + digits * em + 8 + button <= w - 32,
      `the HIGH SCORE row fits its ${digits}-digit score beside RESET? on a ${w} px wide screen`);
  }
  check(valueLabel('cocktail', false) === 'NORMAL' && valueLabel('cocktail', true) === 'FLIPPED',
    '2P ORIENTATION values');
  check(
    valueLabel('showTest', false) === 'OFF' && valueLabel('pad', 'hidden') === 'HIDDEN' &&
    valueLabel('pad', 'left') === 'LEFT' && valueLabel('volume', 75) === '75%',
    'labels',
  );
  check(
    valueLabel('swipe', 14) === 'NORMAL' && valueLabel('coinage', '2c1c') === '2 COINS 1 CREDIT' &&
    valueLabel('bonus', 0) === 'NONE',
    'labels 2',
  );
  for (const k of Object.keys(OPTIONS) as (keyof Settings)[]) {
    const opts = OPTIONS[k] as unknown[];
    let v = DEFAULT_SETTINGS[k]; const seen: unknown[] = [];
    for (let i = 0; i < opts.length; i++) { seen.push(v); v = nextValue(k, v as never); }
    check(v === DEFAULT_SETTINGS[k] && new Set(seen).size === opts.length,
      `${k}: a tap steps through every value and wraps`);
    check(opts.includes(DEFAULT_SETTINGS[k]), `${k}: the default is an option`);
    for (const lives of [3, 5] as const) {
      const s = { spLives: lives, ppLives: lives };
      for (const w of [320, 360]) {
        check(opts.every((o) => valueLabel(k, o as never, s).length > 0 && rowFits(k, valueLabel(k, o as never, s), w)),
          `${k}: every value fits its row on a ${w} px wide screen (${lives} lives)`);
      }
    }
  }
  // The Super Pac-Man board's switches, as MAME names them
  check(valueLabel('spVersion', 'namco') === 'NAMCO' && valueLabel('spVersion', 'midway') === 'MIDWAY', 'VERSION');
  check(valueLabel('spCoinage', '1c7c') === '1 COIN 7 CREDITS' && valueLabel('ppCoinage', '3c1c') === '3 COINS 1 CREDIT',
    `Super Pac-Man board COINAGE (${valueLabel('spCoinage', '1c7c')}, ${valueLabel('ppCoinage', '3c1c')})`);
  check(valueLabel('spCoinage', '2c3c') === '2 COINS 3 CREDITS' && valueLabel('ppCoinage', '2c3c') === '2 COINS 3 CREDITS' &&
    OPTIONS.spCoinage.join() === '1c1c,1c2c,1c3c,1c6c,1c7c,2c1c,2c3c,3c1c' &&
    OPTIONS.ppCoinage.join() === OPTIONS.spCoinage.join(),
  `2 COINS 3 CREDITS on both games, after 2 COINS 1 CREDIT (${OPTIONS.spCoinage}; ${OPTIONS.ppCoinage})`);
  check(OPTIONS.spLives.join() === '1,2,3,5' && OPTIONS.ppLives.join() === '1,2,3,5', 'LIVES 1, 2, 3, 5');
  const bonus = (k: 'spBonus' | 'ppBonus', lives: 3 | 5) =>
    OPTIONS[k].map((v) => valueLabel(k, v, { spLives: lives, ppLives: lives })).join('|');
  check(bonus('spBonus', 3) === 'NONE|30K|30K, 120K, +120K|30K, 100K, +100K|30K, 80K, +80K|30K & 120K|30K & 80K|' +
    '30K & 100K', `Super Pac-Man BONUS LIFE: ${bonus('spBonus', 3)}`);
  check(bonus('spBonus', 5) === 'NONE|40K|30K|40K, 120K, +120K|30K, 100K, +100K|40K & 120K|30K & 120K|30K & 100K',
    `Super Pac-Man BONUS LIFE with 5 lives: ${bonus('spBonus', 5)}`);
  check(bonus('ppBonus', 3) === '30K|30K & 100K|30K & 80K|30K & 70K|20K & 70K|30K, 80K, +80K|20K, 70K, +70K|NONE',
    `Pac & Pal BONUS LIFE: ${bonus('ppBonus', 3)}`);
  check(bonus('ppBonus', 5) === '40K|30K|40K & 120K|30K & 100K|30K & 80K|40K, 100K, +100K|30K, 80K, +80K|NONE',
    `Pac & Pal BONUS LIFE with 5 lives: ${bonus('ppBonus', 5)}`);
  check(valueLabel('spBonus', DEFAULT_SETTINGS.spBonus) === '30K & 100K' &&
    valueLabel('ppBonus', DEFAULT_SETTINGS.ppBonus) === '20K, 70K, +70K', 'BONUS LIFE defaults are MAME\'s');
  check(valueLabel('spRank', 0) === 'RANK 0 NORMAL' && valueLabel('spRank', 11) === 'RANK B HARDEST' &&
    valueLabel('ppRank', 'a') === 'RANK A' && valueLabel('spDemo', true) === 'ON', 'DIFFICULTY and DEMO SOUNDS');
  // MAME's names for the 16 positions of SW1:1-4 (mappy.cpp, superpac)
  check(OPTIONS.spRank.map((v) => valueLabel('spRank', v)).join() === 'RANK 0 NORMAL,RANK 1 EASIEST,RANK 2,RANK 3,' +
    'RANK 4,RANK 5,RANK 6 MEDIUM,RANK 7,RANK 8 DEFAULT,RANK 9,RANK A,RANK B HARDEST,RANK C EASY AUTO,RANK D AUTO,' +
    'RANK E AUTO,RANK F HARD AUTO', 'Super Pac-Man\'s ranks carry MAME\'s names');
  // Super Pac-Man's DIFFICULTY is picked from a list: the set ranks, then the auto ranks, every rank once
  check(Object.keys(CHOICES).join() === 'spRank' &&
    CHOICES.spRank!.map((g) => `${g.heading}:${g.values.join(' ')}`).join('|') ===
      'SET RANKS:0 1 2 3 4 5 6 7 8 9 10 11|AUTO RANKS:12 13 14 15',
  'DIFFICULTY (Super Pac-Man) is the one setting picked from a list, in two groups');
  for (const k of Object.keys(CHOICES) as (keyof Settings)[]) {
    const groups = CHOICES[k]!, listed = groups.flatMap((g) => [...g.values] as unknown[]);
    check(listed.length === OPTIONS[k].length && (OPTIONS[k] as unknown[]).every((o) => listed.includes(o)),
      `${k}: the list holds every option once`);
    check(groups.every((g) => g.about.length > 20 && g.about.endsWith('.')), `${k}: every group of the list says what it is`);
    // a list button is as wide as the screen less its 16 px padding each side; its text takes one em a character
    // plus 2 x 10 px (src/style.css, #dip)
    check(listed.every((o) => valueLabel(k, o as never).length * Math.min(10, 0.025 * 320) + 20 <= 320 - 32),
      `${k}: every value fits its list button on a 320 px wide screen`);
    check(/^How hard the game plays\. Tap the value to pick a rank from the list\./.test(ROWS.find((r) => r.key === k)!.help),
      `${k}: the help says the value opens a list`);
  }
  {
    const sp = ROWS.find((r) => r.key === 'spRank')!.help, pp = ROWS.find((r) => r.key === 'ppRank')!.help;
    check(/RANK 1 is the easiest and RANK B the hardest/.test(sp) && /RANK 0 NORMAL is the standard level/.test(sp) &&
      /RANK 8 DEFAULT is the one the cabinets left the factory with/.test(sp) &&
      /On the four AUTO ranks the game changes the difficulty itself/.test(sp),
    'Super Pac-Man DIFFICULTY help: the easiest, the hardest, NORMAL, DEFAULT and the AUTO ranks');
    check(/four ranks, RANK A to RANK D/.test(pp) && /RANK A is the factory setting/.test(pp) &&
      /A is the easiest rank and D the hardest/.test(pp), 'Pac & Pal DIFFICULTY help: four ranks, the factory one, the order');
  }
  // the picker's high score line fits a game's button on a 320 px wide screen with the highest score each board
  // keeps: the button is min(320px, 100%) in 16 px padding each side, less 3 px border and 14 px padding each side;
  // the text is Press Start 2P at min(8.5px, 2.2vw) with 0.4 px letter spacing (src/style.css, #picker)
  {
    const room = 320 - 2 * 16 - 2 * 3 - 2 * 14, ch = Math.min(8.5, 0.022 * 320) + 0.4;
    for (const kind of ALL_GAMES) {
      const text = highScoreText(SCORE_MAX[kind]);
      check(text.length * ch <= room, `${kind}: the picker's ${text} fits on one line at 320 px`);
    }
    check(highScoreText(12340) === 'HIGH SCORE 12340', 'the picker names the high score as the games do');
  }
  check(nextValue('volume', 100) === 75 && nextValue('volume', 25) === 100, 'VOLUME steps down from 100% and wraps');
  check(OPTIONS.crt.map((v) => valueLabel('crt', v)).join() === 'OFF,SCANLINES,CRT' &&
    nextValue('crt', 'off') === 'scanlines' && nextValue('crt', 'scanlines') === 'crt' && nextValue('crt', 'crt') === 'off',
  `SCREEN EFFECT: OFF -> SCANLINES -> CRT -> OFF (${OPTIONS.crt.map((v) => valueLabel('crt', v))})`);
  check(OPTIONS.scaling.map((v) => valueLabel('scaling', v)).join() === 'FIT,WHOLE NUMBER' &&
    nextValue('scaling', 'fit') === 'whole' && nextValue('scaling', 'whole') === 'fit',
  `SCALING: FIT -> WHOLE NUMBER -> FIT (${OPTIONS.scaling.map((v) => valueLabel('scaling', v))})`);
  check(nextValue('swipe', 14) === 10 && nextValue('swipe', 7) === 20,
    'SWIPE SENSITIVITY: NORMAL -> HIGH ... VERY HIGH -> LOW');
  check(['light', 'normal', 'strong', 'off'].map((v, i, a) => nextValue('haptics', v as never) === a[(i + 1) % 4] &&
    valueLabel('haptics', v as never) === v.toUpperCase()).every(Boolean),
    'HAPTICS: LIGHT -> NORMAL -> STRONG -> OFF -> LIGHT');
}

// ---- stored settings: defaults, bad values, the old PAD key; latching
{
  const d = parseSettings({});
  check(JSON.stringify(d) === JSON.stringify(DEFAULT_SETTINGS), 'empty -> defaults');
  check(!d.showTest && d.volume === 100 && d.haptics === 'light' && d.pad === 'center' && d.swipe === 14,
    'defaults: TEST BUTTONS OFF, 100%, haptics LIGHT, pad center, 14 px');
  const s = parseSettings({
    lives: 5, coinage: 'free', hard: true, showTest: true, volume: 50, swipe: 7, pad: 'right', haptics: 'strong',
    cocktail: 'yes', bonus: 12345,
  });
  check(
    s.lives === 5 && s.coinage === 'free' && s.hard && s.showTest && s.volume === 50 && s.swipe === 7 &&
    s.pad === 'right' && s.haptics === 'strong',
    'stored values kept',
  );
  check(parseSettings({ haptics: true }).haptics === 'light' && parseSettings({ haptics: false }).haptics === 'off' &&
    parseSettings({ haptics: 'loud' }).haptics === 'light',
    'HAPTICS stored as a boolean: ON -> LIGHT, OFF -> OFF; an unknown level -> LIGHT');
  check(s.cocktail === false && s.bonus === 10000, 'invalid values -> default');
  check(d.spVersion === 'namco' && d.spCoinage === '1c1c' && d.spLives === 3 && d.spBonus === 7 && d.spRank === 0 &&
    d.spDemo && d.ppCoinage === '1c1c' && d.ppLives === 3 && d.ppBonus === 6 && d.ppRank === 'a',
  'the Super Pac-Man board\'s switches default to MAME\'s');
  const sp = parseSettings({ spVersion: 'midway', spLives: 5, spRank: 11, ppRank: 'd', ppBonus: 7 });
  check(sp.spVersion === 'midway' && sp.spLives === 5 && sp.spRank === 11 && sp.ppRank === 'd' && sp.ppBonus === 7,
    'their stored values kept');
  const c23 = parseSettings({ spCoinage: '2c3c', ppCoinage: '2c3c' });
  check(c23.spCoinage === '2c3c' && c23.ppCoinage === '2c3c', '2 COINS 3 CREDITS is kept when stored');
  const bad = parseSettings({ spVersion: 'atari', spLives: 4, spRank: 16, ppRank: 'e', ppCoinage: 'free', spDemo: 1 });
  check(bad.spVersion === 'namco' && bad.spLives === 3 && bad.spRank === 0 && bad.ppRank === 'a' &&
    bad.ppCoinage === '1c1c' && bad.spDemo === true, 'their invalid values -> default (no free play on that board)');
  check(parseSettings(null).lives === 3 && parseSettings('x').lives === 3, 'garbage -> defaults');
  check(d.crt === 'off' && d.scaling === 'fit', 'SCREEN EFFECT OFF and SCALING FIT by default: the picture as before');
  check(parseSettings({ crt: true }).crt === 'scanlines' && parseSettings({ crt: false }).crt === 'off',
    'CRT SCANLINES stored as a boolean: ON -> SCANLINES, OFF -> OFF');
  check(['off', 'scanlines', 'crt'].every((v) => parseSettings({ crt: v }).crt === v) &&
    parseSettings({ scaling: 'whole' }).scaling === 'whole',
  'SCREEN EFFECT and SCALING values kept when stored');
  check([1, 0, 'ON', 'true', null, {}, 'CRT'].every((v) => parseSettings({ crt: v }).crt === 'off') &&
    [true, 'WHOLE', 2].every((v) => parseSettings({ scaling: v }).scaling === 'fit'),
  'an unreadable SCREEN EFFECT -> OFF, an unreadable SCALING -> FIT');
  check(
    parseSettings({ pad: true }).pad === 'center' && parseSettings({ pad: false }).pad === 'hidden',
    'an old boolean PAD migrates cleanly',
  );
  check(!('test' in parseSettings({ test: true })), 'unknown keys dropped');
  const sw = { ...DEFAULT_SETTINGS }, latched = latch(sw);
  check(!parseSettings({}).skipBoot && parseSettings({ skipBoot: true }).skipBoot, 'startup test defaults on, can be skipped');
  for (const kind of ALL_GAMES) {
    const applied = { ...latched, lives: 5, spLives: 5, ppLives: 5, jrLives: 5 } as Settings;
    const record = savedSwitches(kind, applied)!;
    const restored = restoredSwitches(kind, JSON.parse(JSON.stringify(record)));
    check(!('volume' in record) && !('skipBoot' in record), 'a save leaves live settings alone');
    check(!!restored && !needsReset(restored, applied, kind) && needsReset(restored, sw, kind),
      `${kind} remembers what the saved game actually applied`);
    check(!restoredSwitches(kind, undefined) && !restoredSwitches(kind, {}) &&
      !restoredSwitches(kind, { ...record, [Object.keys(record)[0]]: 'bad' }), 'unknown switches stay unknown');
  }
  sw.volume = 25; sw.showTest = true; sw.rackTest = true; sw.resume = false;
  check(ALL_GAMES.every((k) => !needsReset(latched, sw, k) && pendingKeys(latched, sw, k).length === 0),
    'live settings never wait for a restart');
  const midway = { ...sw, spVersion: 'midway' as const };
  check(needsReset(latched, midway, 'superpac', true) && !needsReset(latched, midway, 'superpac', false) &&
    !needsReset(midway, latched, 'superpac', false), 'VERSION waits for restart only when both programs are available');
  check(needsReset(latched, { ...midway, spLives: 5 }, 'superpac', false), 'fallback still offers restart for LIVES');
  sw.lives = 5; sw.cocktail = true; sw.ppLives = 5;
  check(needsReset(latched, sw, 'pacman') && pendingKeys(latched, sw, 'pacman').join() === 'lives,cocktail',
    `latched changes are pending until the next reset (${pendingKeys(latched, sw, 'pacman')})`);
  check(pendingKeys(latched, sw, 'superpac').join() === 'cocktail',
    `Super Pac-Man: only the cabinet switch of these (${pendingKeys(latched, sw, 'superpac')})`);
  check(pendingKeys(latched, sw, 'pacnpal').join() === 'ppLives',
    `Pac & Pal reads the cabinet switch live: only its LIVES waits (${pendingKeys(latched, sw, 'pacnpal')})`);
  check((LIVE as readonly string[]).includes('crt') && (LIVE as readonly string[]).includes('scaling'),
    'SCREEN EFFECT and SCALING act at once, in every game');
  check([...LATCHED, ...LIVE].sort().join() === Object.keys(DEFAULT_SETTINGS).sort().join() &&
    !LATCHED.some((k) => (LIVE as readonly string[]).includes(k)), 'every setting is either latched or live');
}

// ---- which rows show for the machine running, in which block: its game's own rows under its name, the Pac-Man
// board's shared switches under its three games' names, then ALL GAMES, ADVANCED SETTINGS and APP
{
  const machine = (kind: GameKind, testMode = true, versions = false) =>
    ({ kind, features: { testMode, button: kind === 'superpac' || kind === 'pacnpal', versions } });
  type M = ReturnType<typeof machine> | null;
  /** The screen as text: each block's heading, then its rows' labels with their * marks. */
  const screen = (m: M) => screenBlocks(m).map((b) =>
    `${typeof b.heading === 'string' ? b.heading : b.heading.map((k) => GAME_NAMES[k]).join(', ')}: ` +
    b.rows.map((r) => r.label + (isLatched(r.key, m?.kind ?? null) ? ' *' : '')).join(',')).join(' / ');
  const board = 'PAC-MAN, MS. PAC-MAN, PAC-MAN PLUS: COINAGE *,LIVES *,BONUS LIFE *,DIFFICULTY *';
  const allGames = (mark: string) => `ALL GAMES: 2P ORIENTATION${mark},SAVE HIGH SCORE,RESUME LEVEL`;
  const app = 'APP: SKIP STARTUP TEST,VOLUME,HAPTICS,PAD,SWIPE SENSITIVITY';
  const want: Record<string, string> = {
    jrpacman: `JR. PAC-MAN: COINAGE *,LIVES *,BONUS LIFE *,DIFFICULTY * / ${allGames(' *')} / ` +
      `ADVANCED SETTINGS: RACK TEST,TEST BUTTONS,SCREEN EFFECT,SCALING / ${app}`,
    pacman: `PAC-MAN: SPEEDUP / ${board} / ${allGames(' *')} / ` +
      `ADVANCED SETTINGS: GHOST NAMES *,RACK TEST,TEST BUTTONS,SCREEN EFFECT,SCALING / ${app}`,
    mspac: `MS. PAC-MAN: SPEEDUP / ${board} / ${allGames(' *')} / ` +
      `ADVANCED SETTINGS: RACK TEST,TEST BUTTONS,SCREEN EFFECT,SCALING / ${app}`,
    pacplus: `PAC-MAN PLUS: SPEEDUP / ${board} / ${allGames(' *')} / ` +
      `ADVANCED SETTINGS: GHOST NAMES *,RACK TEST,TEST BUTTONS,SCREEN EFFECT,SCALING / ${app}`,
    superpac: `SUPER PAC-MAN: COINAGE *,LIVES *,BONUS LIFE *,DIFFICULTY * / ${allGames(' *')} / ` +
      `ADVANCED SETTINGS: DEMO SOUNDS *,RACK TEST,TEST BUTTONS,SCREEN EFFECT,SCALING / ${app}`,
    pacnpal: `PAC & PAL: COINAGE *,LIVES *,BONUS LIFE *,DIFFICULTY * / ${allGames('')} / ` +
      `ADVANCED SETTINGS: TEST BUTTONS,SCREEN EFFECT,SCALING / ${app}`,
  };
  for (const k of ALL_GAMES) check(screen(machine(k)) === want[k], `${k}'s SETTINGS: ${screen(machine(k))}`);
  check(screen(machine('superpac', true, true)) === `SUPER PAC-MAN: VERSION *,${want.superpac.slice(15)}`,
    `Super Pac-Man with both versions imported: VERSION first (${screen(machine('superpac', true, true))})`);
  check(!screen(machine('pacman', false)).includes('TEST BUTTONS'), 'no TEST BUTTONS on a machine without test mode');
  // every row a game has is on its screen exactly once, in the block its section names; no other row is
  for (const k of ALL_GAMES) {
    for (const versions of [false, true]) {
      const m = machine(k, true, versions);
      const placed = screenBlocks(m).flatMap((b) => b.rows.map((r) => ({ key: r.key, block: b.id, section: r.section })));
      const keys = placed.map((p) => p.key);
      check(new Set(keys).size === keys.length && placed.every((p) => p.block === p.section),
        `${k}${versions ? ' (both versions)' : ''}: each row once, in its own block`);
      check(ROWS.every((r) => keys.includes(r.key) === rowShown(r, m)),
        `${k}${versions ? ' (both versions)' : ''}: the rows on screen are exactly the rows it shows`);
    }
  }
  check(ROWS.every((r) => ALL_GAMES.some((k) => rowShown(r, machine(k, true, true)))),
    'every row shows for some game');
  check(screenBlocks(machine('superpac')).every((b) => b.id !== 'board') &&
    screenBlocks(machine('pacnpal')).every((b) => b.id !== 'board'),
  'the Super Pac-Man board\'s games have no shared block');
  check(screen(null) === 'ALL GAMES: SAVE HIGH SCORE,RESUME LEVEL / ADVANCED SETTINGS: SCREEN EFFECT,SCALING / ' + app,
    `with no machine only the app options: ${screen(null)}`);
  // the note under the rows shows only with a * row on screen; with no machine nothing is marked
  check(ALL_GAMES.every((k) => noteShown(machine(k))) && !noteShown(null), 'the * note: on every game\'s screen');
  // headings fit a 360 px wide phone: 11 px Press Start 2P (one em per character) in 360 - 2 x 16 px; a list of
  // names may wrap, but only between names, so each name must fit
  const room = Math.floor((360 - 2 * 16) / 11);
  for (const k of ALL_GAMES) {
    for (const b of screenBlocks(machine(k, true, true))) {
      const parts = typeof b.heading === 'string' ? [b.heading] : b.heading.map((g) => `${GAME_NAMES[g]},`);
      check(parts.every((t) => t.length <= room), `${k} ${b.id}: the heading fits ${room} characters (${parts})`);
    }
  }
}

// ---- bar rules
const S = (o: Partial<UiState> = {}): UiState => ({
  svc: false, testSession: false, serviceSwitch: false, idle: true, paused: false, freePlay: false,
  rackTest: false, showTest: false,
  ...o,
});
const boot = S({ svc: true }), attract = S(), play = S({ idle: false }), paused = S({ idle: false, paused: true });
const test = S({ svc: true, testSession: true, serviceSwitch: true });
{
  check(
    barMode(boot) === 'boot' && barMode(attract) === 'attract' && barMode(play) === 'play' &&
    barMode(paused) === 'paused' && barMode(test) === 'test',
    'modes',
  );
  // TEST visibility
  for (const show of [false, true]) {
    const o = { showTest: show };
    check(!testVisible({ ...boot, ...o }), `TEST hidden during the power-on self-test (TEST BUTTONS ${show})`);
    check(!testVisible({ ...play, ...o }), `TEST hidden in play (TEST BUTTONS ${show})`);
    check(testVisible({ ...attract, ...o }) === show && testVisible({ ...paused, ...o }) === show,
      `TEST on the start screen and paused only with TEST BUTTONS ON (${show})`);
    check(testVisible({ ...test, ...o }), `TEST shown in test mode (TEST BUTTONS ${show})`);
    check(testVisible({ ...test, serviceSwitch: false, ...o }),
      `TEST stays while the switch is OFF inside the test session (exit grid, hidden picture) (${show})`);
    check(testVisible({ ...play, serviceSwitch: true, ...o }),
      `TEST shown whenever the service switch is ON (${show})`);
  }
  const on = (b: ReturnType<typeof barButtons>) => Object.entries(b).filter(([, v]) => v).map(([k]) => k).sort().join();
  check(on(barButtons(play)) === 'coin,pause,sound', `play: PAUSE, SOUND, COIN only (${on(barButtons(play))})`);
  check(on(barButtons({ ...play, rackTest: true, showTest: true })) === 'coin,pause,skip,sound',
    'play with rack test: + SKIP, never TEST');
  check(on(barButtons({ ...play, freePlay: true })) === 'pause,sound', 'play in free play: no COIN');
  check(on(barButtons(paused)) === 'pause,quit,set,sound',
    `paused: RESUME, QUIT, SET, SOUND (${on(barButtons(paused))})`);
  check(on(barButtons({ ...paused, showTest: true, rackTest: true })) === 'pause,quit,set,sound,test',
    'paused with TEST BUTTONS: + TEST, no SKIP');
  check(on(barButtons(attract)) === 'coin,p1,p2,set,sound',
    `attract: COIN 1P 2P SET SOUND (${on(barButtons(attract))})`);
  check(on(barButtons({ ...attract, freePlay: true, showTest: true })) === 'p1,p2,set,sound,test',
    'attract, free play, TEST BUTTONS');
  check(on(barButtons({ ...test, freePlay: true })) === 'coin,p1,p2,set,sound,test',
    'test mode: raw COIN even in free play, SET, TEST');
  check(on(barButtons(boot)) === 'sound', 'power-on self-test: SOUND only');
  check(!barButtons(play).set && !barButtons(boot).set && barButtons(paused).set,
    'SET from the start screens, test mode and a paused game; never in play or the self-test');
  // SETTINGS over a paused game: only the app's own options change; every switch a board reads stays locked
  check([...IN_GAME].sort().join() === 'crt,haptics,pad,scaling,skipBoot,swipe,volume', `open in a game: ${IN_GAME.join()}`);
  check(ROWS.filter((r) => !lockedInGame(r.key)).every((r) => !r.games && !LATCHED.includes(r.key)),
    'no row a machine reads, and no latched switch, is open in a game');
  check(['saveHigh', 'resume', 'showTest', 'rackTest', 'speedupPac', 'cocktail', 'spVersion', 'coinage', 'ppRank']
    .every((k) => lockedInGame(k as keyof Settings)), 'what is kept of the game, the bar and the switches are locked');
  check(NOTE_IN_GAME === 'A game is paused. The greyed settings can be changed from the title screen.', 'its note');
}

// ---- Back, keep-screen-on
{
  check(backAction(play, true) === 'close' && backAction(attract, true) === 'close',
    'Back closes the settings screen first');
  check(backAction(play, false) === 'pause', 'Back pauses a running game');
  check(backAction(attract, false) === 'picker' && backAction(boot, false) === 'picker',
    'Back goes from a title screen or the self-test to the game picker');
  check(backAction(paused, false) === 'exit' && backAction(test, false) === 'exit',
    'Back with nothing to close lets the app exit');
  check(
    keepScreenOn(play) && !keepScreenOn(paused) && !keepScreenOn(attract) && !keepScreenOn(test) &&
    !keepScreenOn(boot),
    'screen kept on only in play',
  );
}

// ---- two-step confirm
{
  const c = new Confirm(3000);
  check(!c.press('quit', 0) && c.armed('quit', 10), 'first press arms');
  check(c.press('quit', 2999) && !c.armed('quit', 3000), 'second press within 3 s confirms and disarms');
  check(!c.press('quit', 5000) && !c.press('quit', 8001) && c.armed('quit', 8002), 'a press after 3 s only re-arms');
  c.disarm(); check(!c.armed('quit', 8002), 'disarm');
  check(!c.press('1', 0) && !c.press('2', 100) && c.press('2', 200), 'another button re-arms for itself');
}

// ---- high score (SAVE HIGH SCORE)
{
  check(
    parseHigh('12340', 'pacman') === 12340 && parseHigh(null, 'mspac') === 0 && parseHigh('-5', 'pacman') === 0 &&
    parseHigh('9999999', 'pacman') === 0 && parseHigh('abc', 'pacplus') === 0,
    'parseHigh',
  );
  check(parseHigh('999990', 'pacman') === 999990 && parseHigh('1000000', 'pacman') === 0 &&
    parseHigh('1000000', 'superpac') === 1000000 && parseHigh('9999990', 'pacnpal') === 9999990 &&
    parseHigh('10000000', 'superpac') === 0, 'parseHigh: six score digits on the Pac-Man board, seven on Super Pac-Man\'s');
  check(mergeHigh(50000, 2000) === 50000 && mergeHigh(2000, 50000) === 50000,
    'turning SAVE HIGH SCORE ON never lowers the stored score');
  const save = { high: 50000, scores: [12340, 800] };
  check(resumeHigh(true, 0, save) === 50000 && resumeHigh(true, 60000, save) === 60000,
    'ON: the save brings its high score back');
  check(resumeHigh(false, 0, save) === 12340 && resumeHigh(false, 20000, save) === 20000,
    'OFF: only the save\'s own scores count');
}

// ---- gamepad reader (D-pad, stick deadzone & dominant axis, buttons)
{
  const mk = (btns: number[], axes: number[] = [0, 0]) => ({
    axes,
    buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: btns.includes(i) })),
  });
  check(readGamepad(mk([])).dir === -1, 'idle gamepad -> neutral');
  check(
    readGamepad(mk([12])).dir === 0 && readGamepad(mk([14])).dir === 1 && readGamepad(mk([13])).dir === 2 &&
    readGamepad(mk([15])).dir === 3,
    'gamepad D-pad directions',
  );
  check(readGamepad(mk([], [0.3, -0.3])).dir === -1, 'analog stick inside deadzone -> neutral');
  check(readGamepad(mk([], [0.8, -0.2])).dir === 3 && readGamepad(mk([], [-0.8, 0.2])).dir === 1,
    'analog stick left/right');
  check(readGamepad(mk([], [0.2, -0.8])).dir === 0 && readGamepad(mk([], [0.2, 0.8])).dir === 2,
    'analog stick up/down');
  check(readGamepad(mk([14], [0.9, 0])).dir === 1, 'D-pad takes priority over analog stick');
  const b = readGamepad(mk([0, 1, 8, 9]));
  check(b.a && b.b && b.select && b.start && !b.x && !b.y, 'gamepad face & start/select buttons');
}

// ---- the sound driver tells the app when its AudioWorklet cannot load (src/app/bar.ts: soundFailed shows a toast)
{
  const fakeCtx = (audioWorklet?: { addModule: (url: string) => Promise<void> }) => ({
    sampleRate: 48000, state: 'suspended', destination: {}, audioWorklet,
    resume: () => Promise.resolve(), suspend: () => Promise.resolve(),
    createGain: () => ({ gain: { value: 0 }, connect() {} }),
  }) as unknown as LiveAudioCtx;
  const warn = console.warn;
  console.warn = () => {};   // the driver's own warnings, expected here
  let calls = 0;
  const none = new LiveSound();
  none.init(fakeCtx());
  none.openStream('worklet.js', () => { calls++; });
  check(calls === 1, `no AudioWorklet: the callback is called at once (${calls})`);
  // a context made later (unlock) retries the open with the callback given before
  calls = 0;
  const late = new LiveSound();
  late.openStream('worklet.js', () => { calls++; });
  late.init(fakeCtx());
  late.unlock();
  check(calls === 1, `no AudioWorklet, found on the retry from unlock: the callback still comes (${calls})`);
  const failing = new LiveSound();
  failing.init(fakeCtx({ addModule: () => Promise.reject(new Error('blocked')) }));
  let failed = false;
  failing.openStream('worklet.js', () => { failed = true; });
  await new Promise((r) => setTimeout(r, 0));
  console.warn = warn;
  check(failed, 'a worklet that fails to load: the callback is called');
}

// ---- tablet default pad alignment
{
  check(defaultPadForViewport(412, 915) === 'center', 'phone portrait defaults pad to center');
  check(defaultPadForViewport(915, 412) === 'center', 'phone landscape defaults pad to center');
  check(defaultPadForViewport(1280, 800) === 'right', 'tablet landscape defaults pad to right');
  check(defaultPadForViewport(800, 1280) === 'right', 'tablet portrait defaults pad to right');
  check(parseSettings({}, 'right').pad === 'right', 'fallback pad used when unset');
  check(parseSettings({ pad: 'center' }, 'right').pad === 'center', 'explicit saved pad overrides fallback');
  check(parseSettings({ pad: 'right', padExplicit: false }, 'center').pad === 'center',
    'non-explicit saved pad defers to current viewport fallback');
  check(parseSettings({ pad: 'right', padExplicit: true }, 'center').pad === 'right',
    'explicit saved pad overrides viewport fallback');
}

console.log(fails ? `${fails} failures` : 'UI OK');
process.exit(fails ? 1 : 0);
