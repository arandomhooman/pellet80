// UI logic outside the DOM: the SETTINGS rows and their help texts, settings parsing, cycling and latching, the bar /
// TEST / Back / keep-screen-on rules (src/ui.ts), the two-step confirm and the high-score policy (src/highscore.ts).
// Run via `npm test`.
import {
  DEFAULT_SETTINGS, LATCHED, LIVE, OPTIONS, ROWS, SECTIONS, NOTE, isLatched, latch, needsReset, pendingKeys, nextValue,
  parseSettings, defaultPadForViewport, valueLabel, type Settings,
} from '../src/settings.ts';
import { barButtons, barMode, backAction, keepScreenOn, testVisible, Confirm, type UiState } from '../src/ui.ts';
import { mergeHigh, parseHigh, resumeHigh } from '../src/highscore.ts';
import { readGamepad } from '../src/input.ts';

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
declare const process: { exit(c: number): void };

// ---- the SETTINGS rows: order, sections, the * marks and the help texts
{
  const order = (s: string) => ROWS.filter((r) => r.section === s).map((r) => r.label).join(',');
  check(
    order('main') === 'COINAGE,LIVES,BONUS LIFE,DIFFICULTY,SPEEDUP (PAC-MAN),SPEEDUP (MS. PAC-MAN),' +
      'SPEEDUP (PAC-MAN PLUS),2P ORIENTATION,SAVE HIGH SCORE,RESUME LEVEL',
    `main rows: ${order('main')}`,
  );
  check(order('advanced') === 'GHOST NAMES,RACK TEST,TEST BUTTONS,CRT SCANLINES',
    `advanced rows: ${order('advanced')}`);
  check(order('app') === 'VOLUME,HAPTICS,PAD,SWIPE SENSITIVITY', `app rows: ${order('app')}`);
  check(SECTIONS.map((s) => s.title).join('|') === '|ADVANCED SETTINGS|APP', 'section headings');
  check(ROWS.filter((r) => isLatched(r.key)).map((r) => r.key).sort().join() === [...LATCHED].sort().join(),
    'the * is on the latched switches only');
  check(ROWS.length === Object.keys(OPTIONS).length && new Set(ROWS.map((r) => r.key)).size === ROWS.length,
    'one row per setting');
  check(ROWS.every((r) => r.help.length > 20 && r.help.endsWith('.')), 'every row has a help text');
  check(ROWS.every((r) => !/\bkey(board)?\b/i.test(r.help)), 'no keyboard keys in the help');
  check(NOTE === '* Takes effect after restart. Restart to apply', 'the note');
  const help = (k: keyof Settings) => ROWS.find((r) => r.key === k)!.help;
  check(
    help('cocktail') === 'NORMAL keeps the screen upright for both players. FLIPPED turns it 180° on player 2\'s ' +
      'turn, for a cocktail table where the players sit on opposite sides.',
    '2P ORIENTATION help, with the real degree sign',
  );
  check(help('hard').startsWith('HARD makes each level play like a later one.'), 'DIFFICULTY help says "a later one"');
  check(
    help('showTest') === 'ON shows a TEST button on the start screen and when paused. It opens the board\'s service ' +
      'screen with a memory check, a switch readout, and input and sound tests. Press it again to leave.',
    'TEST BUTTONS help',
  );
  check(
    help('coinage') === 'This is what one coin buys. 2 COINS 1 CREDIT means you tap COIN twice for each game. ' +
      'FREE PLAY needs no coins.',
    'COINAGE help',
  );
}

// ---- values: labels and cycling
{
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
    check(opts.every((o) => valueLabel(k, o as never).length > 0 && valueLabel(k, o as never).length <= 16),
      `${k}: labels fit the value button`);
  }
  check(nextValue('volume', 100) === 75 && nextValue('volume', 25) === 100, 'VOLUME steps down from 100% and wraps');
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
  check(parseSettings(null).lives === 3 && parseSettings('x').lives === 3, 'garbage -> defaults');
  check(
    parseSettings({ pad: true }).pad === 'center' && parseSettings({ pad: false }).pad === 'hidden',
    'an old boolean PAD migrates cleanly',
  );
  check(!('test' in parseSettings({ test: true })), 'unknown keys dropped');
  const sw = { ...DEFAULT_SETTINGS }, latched = latch(sw);
  sw.volume = 25; sw.showTest = true; sw.rackTest = true; sw.resume = false;
  check(!needsReset(latched, sw) && pendingKeys(latched, sw).length === 0, 'live settings never wait for a restart');
  sw.lives = 5; sw.cocktail = true;
  check(needsReset(latched, sw) && pendingKeys(latched, sw).join() === 'lives,cocktail',
    'latched changes are pending until the next reset');
  check([...LATCHED, ...LIVE].sort().join() === Object.keys(DEFAULT_SETTINGS).sort().join(),
    'every setting is either latched or live');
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
  check(on(barButtons(paused)) === 'pause,quit,sound', `paused: RESUME, QUIT, SOUND (${on(barButtons(paused))})`);
  check(on(barButtons({ ...paused, showTest: true, rackTest: true })) === 'pause,quit,sound,test',
    'paused with TEST BUTTONS: + TEST, no SKIP');
  check(on(barButtons(attract)) === 'coin,p1,p2,set,sound',
    `attract: COIN 1P 2P SET SOUND (${on(barButtons(attract))})`);
  check(on(barButtons({ ...attract, freePlay: true, showTest: true })) === 'p1,p2,set,sound,test',
    'attract, free play, TEST BUTTONS');
  check(on(barButtons({ ...test, freePlay: true })) === 'coin,p1,p2,set,sound,test',
    'test mode: raw COIN even in free play, SET, TEST');
  check(on(barButtons(boot)) === 'sound', 'power-on self-test: SOUND only');
  check(!barButtons(play).set && !barButtons(paused).set, 'SET only from the start screens and test mode');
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
    parseHigh('12340') === 12340 && parseHigh(null) === 0 && parseHigh('-5') === 0 && parseHigh('9999999') === 0 &&
    parseHigh('abc') === 0,
    'parseHigh',
  );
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
