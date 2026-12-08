// Plays the Super Pac-Man board's games THROUGH THEIR MACHINE (src/mappy/machine.ts) the way the app does: the
// user's ROM zips go through the app's importer, the machine comes from the app's factory, and the game is driven by
// coin(), pressStart(), dir, button, service and the settings. Checks the machine's rules on the real programs: boot,
// credits, start, play, lives, death, game over, the high score, 2P on a cocktail table, test mode, QUIT's hidden
// power-on, saved games, the sound frames against MAME's own, the game events, and the speed of a frame.
// See README.md here. Run (the zips are read at run time; nothing derived from them is kept):
//   node test/lockstep/machine.ts --roms <dir with superpac.zip, superpacm.zip, pacnpal.zip> [--dumps <ref/dumps>]
//     [--set superpac|superpacm|pacnpal] [--quiet]
import { createMachine, expectedRomCrc, isSnapshotOf } from '../../src/games.ts';
import { HIDDEN_FRAMES, runHidden } from '../../src/hidden.ts';
import { highTablesEqual, type HighTable } from '../../src/highscore.ts';
import {
  CHIP_SPECS, GAME_CHIPS, importRomBuffers, isGameReady, missingChips, type ChipPool,
} from '../../src/board/romset.ts';
import { removeGameRoms } from '../../src/board/romstore.ts';
import { unzip, crc32 } from '../../src/board/zip.ts';
import type { GameEvent, GameKind } from '../../src/machine.ts';
import { defaultInputs, type MappyGame, type MappyInputs } from '../../src/mappy/board.ts';
import { MappyMachine, pacnpalDips, scoreBytes, superpacDips, type MappyMachineSnapshot } from '../../src/mappy/machine.ts';
import { SUPERPAC_PROGRAM_CRC, buildMappyPack, type MappyKind } from '../../src/mappy/romset.ts';
import { n15xxWords, n15xxWrite } from '../../src/mappy/sound.ts';
import { textCode, videoRamOffset, VIDEO_H, VIDEO_W, type MappyFont } from '../../src/mappy/video.ts';
import { DEFAULT_SETTINGS, type Settings } from '../../src/settings.ts';

// ---- Node built-ins through process.getBuiltinModule, typed here (the repo has no @types/node)
interface Fs {
  readFileSync(p: string, enc?: string): any;
  existsSync(p: string): boolean;
}
declare const process: { argv: string[]; exit(code: number): never; getBuiltinModule(id: string): unknown };
const fs = process.getBuiltinModule('node:fs') as Fs;
const join = (...p: string[]) => p.join('/').replace(/\\/g, '/').replace(/\/+/g, '/');

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const romDir = opt('--roms'), dumpDir = opt('--dumps'), onlySet = opt('--set');
const quiet = args.includes('--quiet');
if (!romDir) {
  console.log('usage: node test/lockstep/machine.ts --roms <dir> [--dumps <ref/dumps>] [--set <set>] [--quiet]');
  process.exit(2);
}

// ---- results
let fails = 0;
const lines: string[] = [];
let section = '';
function check(ok: boolean, msg: string) {
  const line = `${ok ? 'PASS' : 'FAIL'} ${section}: ${msg}`;
  lines.push(line);
  if (!ok) fails++;
  if (!ok || !quiet) console.log(line);
}
const note = (msg: string) => { if (!quiet) console.log(`     ${section}: ${msg}`); };

// ---- the user's zips, as the app imports them
const zipFile = (name: string) => ({ name, data: fs.readFileSync(join(romDir!, name)) as Uint8Array });
const have = (name: string) => fs.existsSync(join(romDir!, name));

/** A small fixed random sequence (the same every run). */
function rng(seed: number) {
  let s = seed >>> 0;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s >>> 8) % n;
  };
}

const settingsFor = (o: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...o });
const mappy = (kind: GameKind, s: Settings, pool: ChipPool) => createMachine(kind, s, pool) as MappyMachine;

/** Run frames until `pred` holds (checked after each frame), at most `max`; the frames run, or -1. */
function runUntil(m: MappyMachine, pred: () => boolean, max: number, each?: () => void): number {
  for (let k = 1; k <= max; k++) {
    each?.();
    m.frame();
    m.events();
    if (pred()) return k;
  }
  return -1;
}

/** Boot as the app does: power on, run to the first attract frame, put the kept high score back (cabinet.ts onBoot). */
function boot(m: MappyMachine, keptHigh = 0): { frames: number; justBooted: number } {
  m.powerOn(false);
  let frames = 0, just = 0;
  while (frames < 2000) {
    m.frame();
    m.events();
    frames++;
    if (m.justBooted) {
      just++;
      m.justBooted = false;
      if (keptHigh) m.injectHigh(keptHigh);
    }
    if (m.booted && frames > 0 && just) break;
  }
  return { frames, justBooted: just };
}

/** The 7 HUD digits of the high score as the screen shows them (blank leading digits as spaces). */
function hudHigh(m: MappyMachine): string {
  const r = m.board.ram, sp = m.kind === 'superpac';
  const base = sp ? 0x03ee : 0x03ed, zero = sp ? 0x30 : 0x00;
  let s = '';
  for (let k = 6; k >= 0; k--) {
    const t = r[base + k];
    s += t >= zero && t <= zero + 9 ? String(t - zero) : ' ';
  }
  return s;
}

/** The text of the tilemap's row `row` in the game's lettering ('?' for anything else). */
function rowText(m: MappyMachine, font: MappyFont, row: number): string {
  const codes = new Map<number, string>();
  for (const ch of '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ') codes.set(textCode(font, ch), ch);
  codes.set(textCode(font, ' '), ' ');
  let s = '';
  for (let col = 0; col < 28; col++) s += codes.get(m.board.ram[videoRamOffset(row, col)]) ?? '?';
  return s;
}
/** The number after "SOUND" on the test screen, or -1. */
function soundNumber(m: MappyMachine, font: MappyFont): number {
  for (let row = 0; row < 36; row++) {
    const t = rowText(m, font, row), at = t.indexOf('SOUND');
    if (at >= 0) {
      const n = /^\s*(\d+)/.exec(t.slice(at + 5));
      if (n) return Number(n[1]);
    }
  }
  return -1;
}

/** A random walk on the stick: a new direction every 20-60 frames. */
function walker(m: MappyMachine, seed: number) {
  const r = rng(seed);
  let left = 0;
  return () => {
    if (--left <= 0) {
      m.dir = r(4);
      left = 20 + r(40);
    }
  };
}

// =====================================================================================================================
// 1. ROM sets through the app's importer
async function romChecks() {
  section = 'roms';
  const zips = ['superpac.zip', 'superpacm.zip', 'pacnpal.zip'].filter(have);
  check(zips.length === 3, `the three zips are in --roms (${zips.join(', ')})`);
  // every chip of each zip that the table names, with its size and CRC as the zip has it
  for (const z of zips) {
    const entries = await unzip(zipFile(z).data);
    const known = entries.map((e) => CHIP_SPECS.find((s) => s.size === e.data.length && s.crc === crc32(e.data)));
    const names = entries.filter((_, i) => known[i]).map((e) => e.name);
    check(known.every((k, i) => !!k || !/\.(\d[a-z]|[0-9][a-z]{1,2}|\w+)$/.test(entries[i].name) ||
      entries[i].name.endsWith('.html')),
    `${z}: ${names.length} of ${entries.length} entries match the chip table (${entries.filter((_, i) => !known[i])
      .map((e) => e.name).join(', ') || 'none left over'})`);
    for (const e of entries) {
      const spec = CHIP_SPECS.find((s) => s.label === e.name);
      if (spec) check(spec.size === e.data.length && spec.crc === crc32(e.data), `${z}: ${e.name} size and CRC`);
    }
  }
  // superpacm.zip alone: its three chips, and the six shared ones still missing
  const pool: ChipPool = {};
  let rep = await importRomBuffers(pool, [zipFile('superpacm.zip')]);
  check(rep.addedChips.sort().join() === 'spm1b,spm1c,spm3c', `superpacm.zip alone adds its 3 chips (${rep.addedChips})`);
  check(!isGameReady('superpac', pool), 'superpacm.zip alone: Super Pac-Man not ready');
  const miss = missingChips('superpac', pool).map((s) => s.label).join(', ');
  check(miss === 'spc-3.1k, spv-2.3f, superpac.4c, superpac.4e, superpac.3l, superpac.3m',
    `superpacm.zip alone misses the shared chips (${miss})`);
  rep = await importRomBuffers(pool, [zipFile('superpac.zip')]);
  check(isGameReady('superpac', pool) && rep.readyAfter.includes('superpac'), '+ superpac.zip: ready');
  const both = buildMappyPack('superpac', settingsFor(), pool);
  const mid = buildMappyPack('superpac', settingsFor({ spVersion: 'midway' }), pool);
  check(both.versions && both.version === 'namco' && mid.version === 'midway' && both.romCrc !== mid.romCrc,
    `both versions complete: VERSION picks (namco ${both.romCrc.toString(16)}, midway ${mid.romCrc.toString(16)})`);
  check(both.romCrc === SUPERPAC_PROGRAM_CRC.namco && mid.romCrc === SUPERPAC_PROGRAM_CRC.midway,
    'each version\'s program CRC is the one its saved games are kept by (SUPERPAC_PROGRAM_CRC)');
  check(expectedRomCrc('superpac', settingsFor({ spVersion: 'midway' }), pool) === mid.romCrc &&
    expectedRomCrc('superpac', settingsFor(), pool) === both.romCrc, 'expectedRomCrc follows VERSION');
  // superpac.zip alone: the Namco version, no choice
  const p2: ChipPool = {};
  await importRomBuffers(p2, [zipFile('superpac.zip')]);
  const only = buildMappyPack('superpac', settingsFor({ spVersion: 'midway' }), p2);
  check(isGameReady('superpac', p2) && only.version === 'namco' && !only.versions,
    'superpac.zip alone: the Namco version, even with VERSION MIDWAY; no VERSION row');
  // a merged-style import of everything, then REMOVE keeps the other game's chips
  const all: ChipPool = {};
  rep = await importRomBuffers(all, zips.map(zipFile));
  check(rep.readyAfter.join() === 'superpac,pacnpal', `all three zips: ${rep.readyAfter}`);
  check(rep.addedChips.length === GAME_CHIPS.superpac.length + GAME_CHIPS.pacnpal.length,
    `all three zips: ${rep.addedChips.length} chips`);
  await removeGameRoms('superpac', all);
  check(!isGameReady('superpac', all) && isGameReady('pacnpal', all) && GAME_CHIPS.superpac.every((c) => !all[c]),
    'REMOVE Super Pac-Man drops all 12 of its chips and keeps Pac & Pal');
  return pool;
}

// =====================================================================================================================
// 2. one game, start to GAME OVER, through the machine
interface PlayLog { deaths: number; deathEvents: number; events: Record<string, number> }

function playChecks(set: string, kind: MappyKind, s: Settings, pool: ChipPool) {
  section = `${set} play`;
  const m = mappy(kind, s, pool);
  check(m.kind === kind && m.features.button && m.features.testMode && m.frameMs === 16.5, 'machine made');
  check(m.version === (set === 'superpacm' ? 'midway' : 'namco'), `version ${m.version}`);
  const b = boot(m, 50000);
  check(m.booted && b.justBooted === 1, `boots in ${b.frames} frames, justBooted once (${b.justBooted})`);
  check(m.high === 50000 && hudHigh(m) === '  50000', `the kept high score shows (high ${m.high}, HUD "${hudHigh(m)}")`);
  check(!m.inGame && !m.playing && !m.inMaze && m.credits === 0, `attract: no game, no credits (${m.credits})`);
  // power-on default high (before the injection): the program's own
  check(m.snapshot().bootHigh === 30000, `the program's boot high score is 30000 (${m.snapshot().bootHigh})`);

  runUntil(m, () => false, 30);
  m.coin();
  const tCoin = runUntil(m, () => m.credits === 1, 60);
  check(tCoin > 0, `a coin raises credits to 1 (${tCoin} frames)`);
  m.pressStart(1);
  check(m.inGame, 'inGame at once when 1P is pressed');
  let flick = false;
  const tPlay = runUntil(m, () => m.playing, 600, () => { if (!m.inGame) flick = true; });
  check(tPlay > 0 && !flick, `start: inGame throughout, playing after ${tPlay} frames`);
  check(m.credits === 0, `the start took the credit (${m.credits})`);
  const tMaze = runUntil(m, () => m.inMaze, 400);
  check(tMaze >= 0, `inMaze ${tMaze} frames after playing`);
  const startLives = m.lives;
  check(startLives === s[kind === 'pacnpal' ? 'ppLives' : 'spLives'],
    `lives at the start of play: ${startLives} (the LIVES setting, counting the one in play)`);
  check(m.level === 1 && m.players === 1 && m.player === 0, `level ${m.level}, players ${m.players}, player ${m.player}`);

  // play with a random stick and the button now and then, to GAME OVER
  const walk = walker(m, 7);
  const log: PlayLog = { deaths: 0, deathEvents: 0, events: {} };
  let lives = m.lives, maxLevel = m.level, maxScore = 0, frames = 0, livesDrops = 0, livesLog: string[] = [];
  let buttonT = 0;
  const r = rng(11);
  while (m.inGame && frames < 60000) {
    walk();
    if (buttonT > 0) buttonT--; else if (r(200) === 0) buttonT = 30;
    m.button = buttonT > 0;
    m.frame();
    frames++;
    const ev = m.events();
    for (const e of ev) log.events[e] = (log.events[e] ?? 0) + 1;
    if (ev.includes('death')) log.deathEvents++;
    if (m.lives !== lives) {
      livesLog.push(`${frames}:${lives}->${m.lives}${m.inMaze ? '' : '(not inMaze)'}`);
      if (m.lives < lives) livesDrops++;
      lives = m.lives;
    }
    maxLevel = Math.max(maxLevel, m.level);
    maxScore = Math.max(maxScore, m.scores[0]);
  }
  m.button = false;
  m.dir = -1;
  note(`lives changes: ${livesLog.join(' ')}`);
  note(`events: ${JSON.stringify(log.events)}; level reached ${maxLevel}; score ${maxScore}`);
  check(!m.inGame && m.booted, `GAME OVER back to attract after ${frames} frames (inGame ${m.inGame})`);
  check(maxScore > 0, `the score moved in play (${maxScore}); after GAME OVER player 1's reads ${m.scores[0]}`);
  check(livesDrops >= startLives - 1 && (log.events.death ?? 0) >= startLives,
    `deaths: ${log.events.death ?? 0} death events for ${startLives} lives, lives dropped ${livesDrops} times`);
  check(m.high === Math.max(50000, maxScore), `the high score stays ${m.high} after GAME OVER`);
  check(!m.playing && !m.inMaze, 'not playing after GAME OVER');
  // the kept high score after another reset: QUIT's hidden power-on, then the app puts it back
  const t0 = performance.now();
  m.powerOn(true);
  const ms = performance.now() - t0;
  check(m.booted && m.justBooted, `QUIT: hidden power-on boots (${m.snapshot().frames} frames, ${ms.toFixed(0)} ms)`);
  // the app spreads that run over display frames (src/hidden.ts): batches of m.hiddenBatch, and batches cut short by
  // a time budget, end on the same machine
  const oneCall = JSON.stringify(m.snapshot());
  for (const [what, now, budget] of [['batches', () => 0, 20], ['a 2 ms budget', () => performance.now(), 2]] as const) {
    m.powerOn(false);
    let left = HIDDEN_FRAMES, shares = 0;
    while (left > 0) { left = runHidden(m, left, now, budget); shares++; }
    check(m.justBooted && JSON.stringify(m.snapshot()) === oneCall,
      `QUIT spread over ${shares} display frames (${what}, at most ${m.hiddenBatch} frames each): the machine equals the one-call power-on's`);
  }
  m.justBooted = false;
  check(m.high === 30000, `after a reset the program's own high score (${m.high})`);
  m.injectHigh(Math.max(50000, maxScore));
  check(m.high === Math.max(50000, maxScore), `put back (${m.high})`);
  m.setHigh(0);
  check(m.high === 30000 && m.booted, `setHigh(0) puts back the boot high score (${m.high}), still booted`);
  runUntil(m, () => false, 10);
  check(m.booted && !m.justBooted, 'still booted 10 frames on (no false reboot)');
  // QUIT in the middle of a game, with a coin pulse under way and the stick and button held: the same board then
  // takes a coin and a start (the I/O chips must not hold on to switches seen before the reset)
  m.coin();
  runUntil(m, () => m.credits === 1, 60);
  m.pressStart(1);
  runUntil(m, () => m.playing, 600);
  m.button = true;
  m.dir = 1;
  m.coin();
  runUntil(m, () => m.board.inputs.coin1, 20);
  m.powerOn(true);
  check(m.booted && !m.inGame && m.credits === 0 && !m.button && m.dir === -1,
    `QUIT mid-game with a coin and the button down: the title, no credits (${m.credits})`);
  m.justBooted = false;
  m.coin();
  const tc = runUntil(m, () => m.credits === 1, 60);
  m.pressStart(1);
  const tp = runUntil(m, () => m.playing, 600);
  check(tc > 0 && tp > 0, `then a coin (${tc} frames) and 1P (${tp} frames to play) on the same board`);
  return log;
}

// =====================================================================================================================
// 3. 2P on a cocktail table: the picture flips on player 2's turn, and player 2's controls reach the program
function cocktailChecks(set: string, kind: MappyKind, s: Settings, pool: ChipPool) {
  section = `${set} 2P cocktail`;
  const m = mappy(kind, { ...s, cocktail: true }, pool);
  boot(m);
  runUntil(m, () => false, 30);
  m.coin();
  m.coin();
  runUntil(m, () => m.credits === 2, 120);
  check(m.credits === 2, `two coins, ${m.credits} credits`);
  m.pressStart(2);
  runUntil(m, () => m.playing, 600);
  check(m.players === 2 && m.player === 0 && !m.flip, `2P game: players ${m.players}, player 1 up, not flipped`);
  // player 1 dies without moving; then player 2's turn
  const t = runUntil(m, () => m.player === 1 && m.inMaze, 20000);
  check(t > 0 && m.flip, `player 2's turn after ${t} frames: flipped (${m.flip})`);
  // From the same moment: no stick; the stick as the machine routes it; the stick on player 1's controls only.
  // The sprites (0x0F80-0x0FFF, 0x1780-0x17FF) show where everyone is after 300 frames.
  const snap = JSON.stringify(m.snapshot());
  const sprites = (x: MappyMachine) =>
    [...x.board.ram.subarray(0x0f80, 0x1000), ...x.board.ram.subarray(0x1780, 0x1800)].join();
  const after = (x: MappyMachine, walk: boolean) => {
    x.restore(JSON.parse(snap));
    const w = walker(x, 3);
    let flipped = 0;
    for (let k = 0; k < 300; k++) {
      if (walk) w();
      x.frame();
      if (x.flip === (x.player === 1)) flipped++;
    }
    return { sprites: sprites(x), flipped };
  };
  const cs = { ...s, cocktail: true };
  const still = after(mappy(kind, cs, pool), false);
  const routed = after(mappy(kind, cs, pool), true);
  const p1only = after(new P1OnlyMachine(cs, buildMappyPack(kind, cs, pool)), true);
  check(routed.sprites !== still.sprites, 'on player 2\'s turn the stick moves the game');
  check(p1only.sprites !== routed.sprites,
    `on player 2's turn the program reads player 2's controls (player 1's only: ${p1only.sprites === still.sprites
      ? 'as if no stick' : 'different again'})`);
  check(routed.flipped === 300, `flip follows player 2's turn (${routed.flipped} of 300 frames)`);
}

/** The machine with player 2's controls left alone (to show that the program reads them on player 2's turn). */
class P1OnlyMachine extends MappyMachine {
  protected applyInputs() {
    super.applyInputs();
    const i = this.board.inputs;
    i.p2Up = i.p2Down = i.p2Left = i.p2Right = i.p2Button = false;
  }
}

// =====================================================================================================================
// 4. test mode: in, a press steps the sound test by one, out
function testModeChecks(set: string, kind: MappyKind, s: Settings, pool: ChipPool) {
  section = `${set} test mode`;
  const font: MappyFont = kind === 'pacnpal' ? 'pacnpal' : 'superpac';
  const m = mappy(kind, s, pool);
  boot(m);
  runUntil(m, () => false, 20);
  m.coin();
  runUntil(m, () => m.credits === 1, 60);
  m.service = true;
  const tOff = runUntil(m, () => !m.booted, 60);
  check(tOff > 0, `service on: booted false after ${tOff} frames`);
  const tScreen = runUntil(m, () => soundNumber(m, font) >= 0, 2000);
  const n0 = soundNumber(m, font);
  check(tScreen > 0, `the test screen shows SOUND ${n0} after ${tScreen} frames`);
  runUntil(m, () => false, 30);
  // the app's test-mode stick: a press let go after 8 frames (src/app/controls.ts)
  const pulse = (set: () => void, clear: () => void) => {
    set();
    runUntil(m, () => false, 8);
    clear();
    runUntil(m, () => false, 30);
  };
  const tries: [string, () => void, () => void][] = kind === 'pacnpal'
    ? [['1P', () => m.holdStart(1, true), () => m.holdStart(1, false)],
      ['2P', () => m.holdStart(2, true), () => m.holdStart(2, false)],
      ['button', () => { m.button = true; }, () => { m.button = false; }]]
    : [['left', () => { m.dir = 1; }, () => { m.dir = -1; }], ['right', () => { m.dir = 3; }, () => { m.dir = -1; }],
      ['up', () => { m.dir = 0; }, () => { m.dir = -1; }], ['button', () => { m.button = true; }, () => { m.button = false; }]];
  for (const [name, set, clear] of tries) {
    const before = soundNumber(m, font);
    pulse(set, clear);
    note(`${name}: SOUND ${before} -> ${soundNumber(m, font)}`);
  }
  const after = soundNumber(m, font);
  check(after !== n0, `presses step the sound test (${n0} -> ${after})`);
  m.service = false;
  const tBack = runUntil(m, () => m.booted, 3000);
  check(tBack > 0 && m.justBooted, `service off: booted again after ${tBack} frames`);
  check(m.credits === 0 && !m.inGame, `credits lost in test mode (${m.credits})`);
  // a coin during the test is not counted, a coin after it is
  m.coin();
  runUntil(m, () => m.credits === 1, 60);
  check(m.credits === 1, 'a coin after test mode counts');
}

// =====================================================================================================================
// 5. saved games: snapshot mid-game, restore into a new machine, both run on identically
function snapshotChecks(set: string, kind: MappyKind, s: Settings, pool: ChipPool) {
  section = `${set} snapshot`;
  const m = mappy(kind, s, pool);
  boot(m, 40000);
  runUntil(m, () => false, 20);
  m.coin();
  runUntil(m, () => m.credits === 1, 60);
  m.pressStart(1);
  runUntil(m, () => m.inMaze, 800);
  runUntil(m, () => false, 400, walker(m, 5));
  const snap = JSON.parse(JSON.stringify(m.snapshot())) as MappyMachineSnapshot;
  check(isSnapshotOf(kind, snap) && !isSnapshotOf(kind === 'pacnpal' ? 'superpac' : 'pacnpal', snap),
    'isSnapshotOf: its own game only');
  const c = mappy(kind, s, pool);
  c.restore(snap);
  check(JSON.stringify(c.snapshot()) === JSON.stringify(m.snapshot()), 'restored machine snapshots the same');
  check(c.inGame && c.playing && c.high === m.high && c.credits === m.credits, 'status comes back');
  const wa = walker(m, 9), wc = walker(c, 9);
  const r1 = rng(4), r2 = rng(4);
  let first = -1, sound = 0, events = 0;
  for (let k = 0; k < 3000; k++) {
    wa(); wc();
    const b1 = r1(90) === 0, b2 = r2(90) === 0;
    m.button = b1; c.button = b2;
    if (k === 1500) { m.coin(); c.coin(); }
    m.frame(); c.frame();
    const e1 = m.events().join(), e2 = c.events().join();
    if (e1 !== e2) events++;
    const w1 = (m.soundFrame().regs as Uint32Array), w2 = (c.soundFrame().regs as Uint32Array);
    if (w1.length !== w2.length || w1.some((v, i) => v !== w2[i])) sound++;
    if (first < 0 && (m.board.ram.some((v, i) => v !== c.board.ram[i]) || m.board.snd.some((v, i) => v !== c.board.snd[i]))) first = k;
  }
  check(first < 0 && sound === 0 && events === 0,
    `3000 frames on, with inputs: RAM, sound frames and events equal (first RAM difference ${first}, ` +
    `sound ${sound}, events ${events})`);
  check(JSON.stringify(c.snapshot()) === JSON.stringify(m.snapshot()), 'and the whole snapshot');
  // damaged and foreign snapshots change nothing
  const before = JSON.stringify(c.snapshot());
  let threw = 0;
  const bad: unknown[] = [null, 7, {}, { ...snap, kind: 'pacman' }, { ...snap, rom: 1 }, { ...snap, booted: 'y' },
    { ...snap, frames: -1 }, { ...snap, bootRun: 9 }, { ...snap, lastHigh: 1e9 },
    { ...snap, board: { ...snap.board, ram: 'x' } }];
  for (const x of bad) { try { c.restore(x); } catch { threw++; } }
  check(threw === bad.length && JSON.stringify(c.snapshot()) === before, `${threw}/${bad.length} bad snapshots rejected, machine unchanged`);
  // a restore does not replay events under way: none in the first frame unless new
  return snap;
}

// =====================================================================================================================
// 6. the sound frames the machine posts, against MAME's (a reference scenario replayed through the machine)
const INPUTS: Record<string, keyof MappyInputs> = {
  COIN1: 'coin1', COIN2: 'coin2', SERVICE1: 'serviceCoin', P1_BUTTON1: 'p1Button', P2_BUTTON1: 'p2Button',
  START1: 'start1', START2: 'start2', P1_UP: 'p1Up', P1_RIGHT: 'p1Right', P1_DOWN: 'p1Down', P1_LEFT: 'p1Left',
  P2_UP: 'p2Up', P2_RIGHT: 'p2Right', P2_DOWN: 'p2Down', P2_LEFT: 'p2Left',
};
interface Ev { frame: number; kind: string; name: string; value: number }
function parseScenario(text: string): Ev[] {
  const events: Ev[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const w = raw.replace(/#.*$/, '').trim().split(/\s+/).filter(Boolean);
    if (w[0] === 'dip') events.push({ frame: 0, kind: 'dip', name: w[1], value: Number(w[2]) });
    else if (w[0] === 'at') {
      const f = Number(w[1]);
      if (w[2] === 'dip') events.push({ frame: f, kind: 'dip', name: w[3], value: Number(w[4]) });
      else for (const n of w.slice(3)) events.push({ frame: f, kind: w[2], name: n, value: 0 });
    }
  }
  return events.sort((a, b) => a.frame - b.frame);
}
/** A machine whose switches come from a MAME scenario instead of the app (the rest of it runs as the app's). With
 *  `dipsFromSettings` the DIP switches are the machine's own, from its settings, and each frame on which they differ
 *  from the scenario's is counted in `dipMismatch`. */
class ScenarioMachine extends MappyMachine {
  private i = 0;
  private readonly evs: Ev[];
  protected readonly state: MappyInputs;
  private readonly dipsFromSettings: boolean;
  dipMismatch = 0;
  /** With `app`: the app's SKIP taps (the rack switch held 6 frames from each, as src/app/cabinet.ts holds it) and
   *  the player's game button work the machine, whose own DIP switches and buttons drive the board; the scenario's
   *  give the stick, coins and starts, and each frame on which the machine's switches differ from the scenario's is
   *  counted in `switchMismatch`. */
  private readonly app: { rack: number[]; button: [number, number][] } | null;
  switchMismatch = 0;
  constructor(s: Settings, pack: ReturnType<typeof buildMappyPack>, evs: Ev[], dipsFromSettings = false,
    app: { rack: number[]; button: [number, number][] } | null = null) {
    super(s, pack);
    this.evs = evs;
    this.state = defaultInputs(pack.game as MappyGame);
    this.dipsFromSettings = dipsFromSettings;
    this.app = app;
  }
  /** Fold the scenario's events up to this frame into `state`. */
  protected advance() {
    while (this.i < this.evs.length && this.evs[this.i].frame <= this.frames) {
      const e = this.evs[this.i++];
      if (e.kind === 'dip') {
        if (e.name === 'DSW0') { this.state.cocktail = (e.value & 4) === 0; this.state.service = (e.value & 8) === 0; }
        else if (e.name === 'DSW1') this.state.dsw1 = e.value & 0xff;
        else if (e.name === 'DSW2') this.state.dsw2 = e.value & 0xff;
      } else (this.state as unknown as Record<string, boolean>)[INPUTS[e.name]] = e.kind === 'press';
    }
  }
  protected applyInputs() {
    if (this.app) {
      const f = this.frames;
      this.rack = this.app.rack.some((t) => f >= t && f < t + 6);
      this.button = this.app.button.some(([a, b]) => f >= a && f < b);
      super.applyInputs();
      const i = this.board.inputs;
      const mine = { dsw1: i.dsw1, dsw2: i.dsw2, p1Button: i.p1Button, p2Button: i.p2Button };
      this.advance();
      Object.assign(i, this.state);
      if (mine.dsw1 !== this.state.dsw1 || mine.dsw2 !== this.state.dsw2 || mine.p1Button !== this.state.p1Button ||
          mine.p2Button !== this.state.p2Button) this.switchMismatch++;
      Object.assign(i, mine);
      return;
    }
    this.advance();
    Object.assign(this.board.inputs, this.state);
    if (this.dipsFromSettings) {
      const d = this.kind === 'pacnpal' ? pacnpalDips(this.settings) : superpacDips(this.settings);
      if (d.dsw1 !== this.state.dsw1 || d.dsw2 !== this.state.dsw2) this.dipMismatch++;
      this.board.inputs.dsw1 = d.dsw1;
      this.board.inputs.dsw2 = d.dsw2;
    }
  }
}
/** A reference recording's main CPU RAM (records of 8 KB), or null when it is not there. */
function recording(set: string, scen: string): { dir: string; main: Uint8Array; text: string; n: number } | null {
  if (!dumpDir) return null;
  const dir = join(dumpDir, set, `${set}-${scen}`);
  if (!fs.existsSync(join(dir, 'main.bin')) || !fs.existsSync(join(dir, 'scenario.txt'))) return null;
  const main = fs.readFileSync(join(dir, 'main.bin')) as Uint8Array;
  return { dir, main, text: fs.readFileSync(join(dir, 'scenario.txt'), 'utf8') as string, n: main.length / 8192 };
}
/** The first record at which the machine's main CPU RAM differs from the recording's, running `each` before every
 *  frame; -1 when none does. */
function replay(m: MappyMachine, rec: { main: Uint8Array; n: number }, each?: (frame: number) => void): number {
  let bad = -1;
  for (let k = 0; k < rec.n; k++) {
    each?.(k);
    m.frame();
    m.events();
    if (bad < 0 && m.board.ram.some((v, i) => v !== rec.main[k * 8192 + i])) bad = k;
  }
  return bad;
}
function soundChecks(set: string, kind: MappyKind, pool: ChipPool, settings: Settings) {
  if (!dumpDir) return;
  for (const scen of ['play', 'attract']) {
    section = `${set} sound ${scen}`;
    const dir = join(dumpDir, set, `${set}-${scen}`);
    if (!fs.existsSync(join(dir, 'sndlog.txt'))) { note('no sndlog'); continue; }
    const regs = fs.readFileSync(join(dir, 'sndregs.bin')) as Uint8Array;
    const misc = fs.readFileSync(join(dir, 'misc.bin')) as Uint8Array;
    const main = fs.readFileSync(join(dir, 'main.bin')) as Uint8Array;
    const text = fs.readFileSync(join(dir, 'scenario.txt'), 'utf8') as string;
    const n = regs.length / 64;
    const range = /^soundlog\s+(\d+)\s+(\d+)/m.exec(text);
    const from = range ? +range[1] : 0, to = Math.min(n - 1, range ? +range[2] : n - 1);
    const logs: number[][] = Array.from({ length: n }, () => []);
    for (const ln of (fs.readFileSync(join(dir, 'sndlog.txt'), 'utf8') as string).split('\n')) {
      if (!ln || ln[0] === '#') continue;
      const f = ln.split(' ');
      if (+f[0] < n) logs[+f[0]].push(n15xxWrite(+f[3], parseInt(f[7], 16), parseInt(f[8], 16)));
    }
    const m = new ScenarioMachine(settings, buildMappyPack(kind, settings, pool), parseScenario(text));
    let equal = 0, compared = 0, firstBad = -1, ramBad = -1;
    const events: Record<string, number> = {};
    for (let rec = 0; rec <= to; rec++) {
      m.frame();
      for (const e of m.events()) events[e] = (events[e] ?? 0) + 1;
      if (ramBad < 0 && m.board.ram.some((v, i) => v !== main[rec * 8192 + i])) ramBad = rec;
      if (rec < from) continue;
      const ours = m.soundFrame().regs as Uint32Array;
      const ref = n15xxWords(regs.subarray(rec * 64, rec * 64 + 64), misc[rec * 128 + 6] !== 0, logs[rec]);
      compared++;
      if (ours.length === ref.length && ours.every((v, i) => v === ref[i])) equal++;
      else if (firstBad < 0) firstBad = rec;
    }
    note(`game events in MAME's ${scen} run, through the machine: ${JSON.stringify(events)}`);
    check(ramBad < 0, `the replay through the machine keeps MAME's RAM at every record (first difference ${ramBad})`);
    check(equal === compared && compared > 0,
      `sound frames equal to MAME's (registers, enable, every write at its sample): ${equal} of ${compared}` +
      (firstBad >= 0 ? `, first difference at record ${firstBad}` : ''));
  }
}

// =====================================================================================================================
// 6b. COINAGE 2 COINS 3 CREDITS: the coins count as in MAME's recordings <set>-coin23 (the second coin gives 3
// credits, the fourth 6)
function coinageChecks(set: string, kind: MappyKind, pool: ChipPool, base: Settings) {
  section = `${set} 2 coins 3 credits`;
  const s = settingsFor({ ...base, spCoinage: '2c3c', ppCoinage: '2c3c' });
  const m = mappy(kind, s, pool);
  boot(m);
  runUntil(m, () => false, 30);
  const after: number[] = [];
  for (let k = 0; k < 5; k++) {
    m.coin();
    runUntil(m, () => false, 30);
    after.push(m.credits);
  }
  check(after.join() === '0,3,3,6,6', `credits after each of five coins through coin(): ${after.join()} (MAME: 0,3,3,6,6)`);
  m.pressStart(2);
  const tp = runUntil(m, () => m.playing, 600);
  check(tp > 0 && m.players === 2 && m.credits === 4, `2P takes 2 of them (${m.credits} left, ${m.players} players)`);
  const rec = recording(set, 'coin23');
  if (!rec) { note('no coin23 recording'); return; }
  const r = new ScenarioMachine(s, buildMappyPack(kind, s, pool), parseScenario(rec.text), true);
  const bad = replay(r, rec);
  check(bad < 0 && r.dipMismatch === 0,
    `MAME's recording replayed with the DIP switches from COINAGE 2 COINS 3 CREDITS: RAM equal at all ${rec.n} ` +
    `records (first difference ${bad}), the switches equal to the recording's on every frame (${r.dipMismatch} differ)`);
}

// =====================================================================================================================
// 6c. RACK TEST and SKIP: Super Pac-Man's freeze switch, worked by the machine; MAME's recordings <set>-rack were made
// from the switch changes the machine makes (ref/out/E3/genrack.mjs), and are replayed here with the app's taps
const freezeClosed = (m: MappyMachine) => (m.board.inputs.dsw1 & 0x80) === 0;
/** Tap SKIP as the app does (the rack switch held 6 frames), then run until the skip is over (at most `max` frames);
 *  the frames it took and the game events seen meanwhile, or -1 frames when it never started or never ended. */
function tapSkip(m: MappyMachine, max = 1200): { frames: number; events: number; saveable: number } {
  let frames = -1, events = 0, saveable = 0, started = false;
  for (let k = 0; k < max; k++) {
    m.rack = k < 6;
    m.frame();
    events += m.events().length;
    if (m.skipping) { started = true; if (m.playing) saveable++; }
    if (started && !m.skipping) { frames = k + 1; break; }
  }
  m.rack = false;
  return { frames: started ? frames : -1, events, saveable };
}
function rackChecks(set: string, kind: MappyKind, base: Settings, pool: ChipPool) {
  section = `${set} rack test`;
  // into the maze of a fresh 1P game
  const intoMaze = (m: MappyMachine) => {
    boot(m);
    runUntil(m, () => false, 30);
    m.coin();
    runUntil(m, () => m.credits >= 1, 60);
    m.pressStart(1);
    return runUntil(m, () => m.inMaze, 900);
  };
  if (kind === 'pacnpal') {
    const m = mappy(kind, settingsFor({ ...base, rackTest: true }), pool);
    check(!m.rackFitted, 'RACK TEST FITTED: no rack switch on Pac & Pal\'s board');
    intoMaze(m);
    const level = m.level, dips = m.board.inputs.dsw1;
    let changed = 0;
    for (let k = 0; k < 600; k++) { m.rack = k < 6; m.frame(); if (m.skipping || m.board.inputs.dsw1 !== dips) changed++; }
    check(changed === 0 && m.level === level, `SKIP does nothing: no switch moves, level ${m.level}`);
    return;
  }
  const off = mappy(kind, settingsFor({ ...base, rackTest: false }), pool);
  check(!off.rackFitted, 'RACK TEST NONE: not fitted');
  intoMaze(off);
  const offLevel = off.level, offRun = tapSkip(off, 600);
  check(offRun.frames < 0 && off.level === offLevel && !freezeClosed(off), 'RACK TEST NONE: the rack switch does nothing');

  const s = settingsFor({ ...base, rackTest: true });
  const m = mappy(kind, s, pool);
  check(m.rackFitted && !m.skipping && !freezeClosed(m), 'RACK TEST FITTED: fitted, the freeze switch open at power-on');
  boot(m);
  runUntil(m, () => false, 30);
  m.coin();
  runUntil(m, () => m.credits >= 1, 60);
  m.pressStart(1);
  runUntil(m, () => m.inGame && !m.inMaze, 10);
  const tune = tapSkip(m, 60);
  check(tune.frames < 0 && !freezeClosed(m), 'a tap before the maze (the start tune) does nothing');
  runUntil(m, () => m.inMaze, 900);
  const before = m.snapshot() as MappyMachineSnapshot;
  const level = m.level, lives = m.lives;
  m.rack = true;
  m.frame();
  check(m.skipping && freezeClosed(m) && !m.playing && !m.inMaze && m.inGame,
    'a tap in the maze closes the freeze switch; while it runs: in a game, not playing (no save), not in the maze');
  m.rack = false;
  const run = tapSkip(m, 1200);
  const lastClosed = freezeClosed(m);
  m.frame();
  check(run.frames > 0 && m.level === level + 1 && m.inMaze && m.playing && lastClosed && !freezeClosed(m) &&
    m.lives === lives,
  `the skip ends ${run.frames + 1} frames on, the switch open from the next frame: level ${level} -> ${m.level}, ` +
    `in the maze, lives ${lives} -> ${m.lives}`);
  check(run.events === 0 && run.saveable === 0, `no game events (${run.events}) and nothing to save (${run.saveable}) meanwhile`);
  const afterSkip = runUntil(m, () => false, 120);
  check(afterSkip < 0 && m.booted && m.inGame, 'play goes on');
  // the switch is open after a restore, QUIT's power-on and TEST, whatever the skip was doing
  const keys = Object.keys(before).sort().join();
  const mid = (): MappyMachineSnapshot => {
    m.restore(before);
    m.rack = true;
    for (let k = 0; k < 60; k++) { m.frame(); m.rack = k < 5; }
    m.rack = false;
    return m.snapshot() as MappyMachineSnapshot;
  };
  const half = mid();
  check(m.skipping && Object.keys(half).sort().join() === keys, 'mid-skip snapshot: the same fields as any other');
  m.restore(half);
  m.frame();
  check(!m.skipping && !freezeClosed(m) && m.booted, 'restore of a mid-skip snapshot: the switch open');
  mid();
  m.powerOn(true);
  check(!m.skipping && !freezeClosed(m) && m.booted && !m.inGame, 'QUIT mid-skip: the title, the switch open');
  m.justBooted = false;
  mid();
  m.service = true;
  m.frame();
  check(!m.skipping && !freezeClosed(m), 'TEST mid-skip: the switch opens at once');
  runUntil(m, () => false, 400);
  m.service = false;
  const back = runUntil(m, () => m.booted, 1500);
  check(back > 0 && !freezeClosed(m), `and the board boots again when TEST is off (${back} frames)`);

  // 2P on a cocktail table: on player 2's flipped turn the program reads player 2's button, which SKIP presses
  const c = mappy(kind, settingsFor({ ...s, cocktail: true }), pool);
  boot(c);
  runUntil(c, () => false, 30);
  c.coin();
  c.coin();
  runUntil(c, () => c.credits >= 2, 120);
  c.pressStart(2);
  const walk = walker(c, 3);
  const p2 = runUntil(c, () => c.player === 1 && c.flip && c.inMaze, 30000, walk);
  c.dir = -1;
  if (p2 < 0) { check(false, 'cocktail: player 2\'s turn never came'); return; }
  const p2Level = c.level;
  const p2Run = tapSkip(c, 1200);
  check(p2Run.frames > 0 && c.level === p2Level + 1 && c.player === 1 && c.flip,
    `cocktail, player 2's flipped turn: SKIP takes player 2 from level ${p2Level} to ${c.level}`);

  // MAME's recording of the machine's switch changes, replayed with the app's taps
  const rec = recording(set, 'rack');
  if (!rec) { note('no rack recording'); return; }
  const app = {
    rack: [...rec.text.matchAll(/^# app: rack (\d+)$/gm)].map((x) => Number(x[1])),
    button: [...rec.text.matchAll(/^# app: button (\d+)-(\d+)$/gm)].map((x) => [Number(x[1]), Number(x[2])] as [number, number]),
  };
  const r = new ScenarioMachine(s, buildMappyPack(kind, s, pool), parseScenario(rec.text), false, app);
  const bad = replay(r, rec);
  check(bad < 0 && r.switchMismatch === 0 && app.rack.length > 0,
    `MAME's recording replayed with ${app.rack.length} SKIP taps: RAM equal at all ${rec.n} records (first ` +
    `difference ${bad}); the machine's freeze switch and buttons equal to the recording's on every frame ` +
    `(${r.switchMismatch} differ)`);
}

// =====================================================================================================================
// 6d. BEST-5 table and initials: boot, inject synthetic table once settled, qualify, enter initials with pulsed inputs,
//     verify update, reset with setHigh(0), and restore across fresh hidden and non-hidden boots
function initialsChecks(set: string, kind: MappyKind, base: Settings, pool: ChipPool) {
  section = `${set} initials`;
  const synth: HighTable = [
    { score: 65000, stage: 6, name: 'A.B' },
    { score: 55000, stage: 5, name: 'C.D' },
    { score: 45000, stage: 4, name: 'E.F' },
    { score: 35000, stage: 3, name: 'G.H' },
    { score: 25000, stage: 2, name: 'I.J' },
  ];
  const s = settingsFor({ ...base, spLives: 1, ppLives: 1, ppBonus: 7 });
  const m = mappy(kind, s, pool);
  m.powerOn(true);
  m.justBooted = false;
  check(m.settled && m.highTable !== null && !m.hasCustomTable && !m.inNameEntry,
    'fresh settled boot: factory table readable, not custom, not in name entry');

  m.injectHighTable(synth);
  runUntil(m, () => false, 10);
  check(m.hasCustomTable && highTablesEqual(m.highTable, synth) && m.high === 65000,
    'synthetic table written once settled survives and raises high score to 65000');

  m.coin();
  runUntil(m, () => m.credits >= 1, 100);
  m.pressStart(1);
  runUntil(m, () => m.inMaze, 900);
  // force a qualifying 1st-place score (72,000) and stage/round 7 in RAM
  const [b0, b1, b2] = scoreBytes(72000);
  if (kind === 'pacnpal') {
    m.board.ram[0x116a] = b2; m.board.ram[0x116b] = b1; m.board.ram[0x116c] = b0;
    m.board.ram[0x1168] = 7;
  } else {
    m.board.ram[0x1000] = b0; m.board.ram[0x1001] = b1; m.board.ram[0x1002] = b2;
    m.board.ram[0x1003] = 0x07;
  }
  const tEntry = runUntil(m, () => m.inNameEntry, 20000);
  check(tEntry > 0 && m.inGame && m.inNameEntry && !m.playing && !m.inMaze,
    `reached name entry after ${tEntry} frames (inGame, inNameEntry, not playing)`);

  // enter "K.Z" using short 2-frame pulses (each slot starts on 'A')
  const pulseDir = (dir: number, steps: number) => {
    for (let i = 0; i < steps; i++) {
      m.dir = dir; runUntil(m, () => false, 2);
      m.dir = -1; runUntil(m, () => false, 2);
    }
  };
  const pulseBtn = () => {
    m.button = true; runUntil(m, () => false, 2);
    m.button = false; runUntil(m, () => false, 2);
  };
  const cycle = kind === 'pacnpal' ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ .' : '.ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const aIdx = cycle.indexOf('A');
  for (const ch of 'K.Z') {
    const tgt = cycle.indexOf(ch);
    const diff = (tgt - aIdx + cycle.length) % cycle.length;
    if (diff <= cycle.length / 2) pulseDir(3, diff);
    else pulseDir(1, cycle.length - diff);
    pulseBtn();
  }
  check(!m.inNameEntry, 'inNameEntry clears after the 3rd letter is confirmed');
  const tAttract = runUntil(m, () => !m.inGame, 3000);
  const saved = m.highTable;
  check(tAttract > 0 && saved !== null && m.hasCustomTable &&
    saved[0].name === 'K.Z' && saved[0].stage === 7 && saved[0].score >= 72000 &&
    saved[1].name === 'A.B' && saved[1].score === 65000 &&
    saved[4].name === 'G.H' && saved[4].score === 35000,
  `returned to attract (+${tAttract}f): K.Z inserted 1st (${saved?.[0].score} stg ${saved?.[0].stage}), A.B -> 2nd, I.J dropped`);

  // setHigh(0) restores both boot high score and factory table
  m.setHigh(0);
  check(!m.hasCustomTable && m.high === m.defaultHigh,
    `setHigh(0) restores factory table and default high (${m.high})`);

  // fresh hidden power-on: inject saved table once settled, check it persists
  m.powerOn(true);
  m.justBooted = false;
  check(m.settled && !m.hasCustomTable, 'after hidden power-on: factory table back');
  if (saved) {
    m.injectHighTable(saved);
    runUntil(m, () => false, 30);
    check(m.hasCustomTable && highTablesEqual(m.highTable, saved) && m.high === saved[0].score &&
      hudHigh(m).trim() === String(saved[0].score),
    `hidden power-on: restored table and HUD (${hudHigh(m).trim()}) hold 30 frames on`);

    // fresh non-hidden cold boot: wait until settled (past Super Pac-Man frame 396 0xEB3B!), inject and verify
    m.powerOn(false);
    runUntil(m, () => m.settled, 2000);
    m.justBooted = false;
    m.injectHighTable(saved);
    runUntil(m, () => false, 30);
    check(m.hasCustomTable && highTablesEqual(m.highTable, saved) && m.high === saved[0].score &&
      hudHigh(m).trim() === String(saved[0].score),
    `non-hidden cold boot: restored table and HUD (${hudHigh(m).trim()}) once settled hold 30 frames on`);
  }
}

// =====================================================================================================================
// 7. speed: frame() plus the picture, per game, and after switching games in one process
function perfChecks(pool: ChipPool, spPool: ChipPool) {
  section = 'speed';
  const out = new Uint32Array(VIDEO_W * VIDEO_H);
  const runs: [string, MappyKind, ChipPool, Settings][] = [
    ['superpac', 'superpac', spPool, settingsFor()], ['pacnpal', 'pacnpal', pool, settingsFor()],
    ['superpacm', 'superpac', spPool, settingsFor({ spVersion: 'midway' })], ['superpac', 'superpac', spPool, settingsFor()],
    ['pacnpal', 'pacnpal', pool, settingsFor()],
  ];
  const results: string[] = [];
  runs.forEach(([name, kind, p, s], order) => {
    const m = mappy(kind, s, p);
    m.powerOn(false);
    const walk = walker(m, 1);
    const times: number[] = [];
    for (let f = 0; f < 4000; f++) {
      if (f === 1000) m.coin();
      if (f === 1100) m.pressStart(1);
      if (f > 1100) walk();
      const t0 = performance.now();
      m.frame();
      m.events();
      m.soundFrame();
      m.video.render(m.board.ram, m.board.flip, out);
      times.push(performance.now() - t0);
    }
    const run = times.slice(1000).sort((a, b) => a - b);
    const mean = run.reduce((a, v) => a + v, 0) / run.length;
    const line = `${name} (machine ${order + 1} in this process): mean ${mean.toFixed(3)} ms, 99th percentile ` +
      `${run[Math.floor(run.length * 0.99)].toFixed(3)} ms, slowest ${run[run.length - 1].toFixed(2)} ms`;
    results.push(line);
    check(mean < 8, line);
  });
  return results;
}

// =====================================================================================================================
const allPool = await romChecks();
const ppPool: ChipPool = {};
await importRomBuffers(ppPool, [zipFile('pacnpal.zip')]);
const spPool: ChipPool = {};
await importRomBuffers(spPool, [zipFile('superpac.zip'), zipFile('superpacm.zip')]);
const SETS: [string, MappyKind, ChipPool, Settings][] = [
  ['superpac', 'superpac', spPool, settingsFor()],
  ['superpacm', 'superpac', spPool, settingsFor({ spVersion: 'midway' })],
  ['pacnpal', 'pacnpal', ppPool, settingsFor()],
];
void allPool;
for (const [set, kind, pool, s] of SETS) {
  if (onlySet && set !== onlySet) continue;
  playChecks(set, kind, s, pool);
  cocktailChecks(set, kind, s, pool);
  testModeChecks(set, kind, s, pool);
  snapshotChecks(set, kind, s, pool);
  soundChecks(set, kind, pool, s);
  if (set !== 'superpacm') coinageChecks(set, kind, pool, s);
  rackChecks(set, kind, s, pool);
  initialsChecks(set, kind, s, pool);
}
const perf = onlySet ? [] : perfChecks(ppPool, spPool);
console.log('\n' + lines.filter((l) => quiet || l.startsWith('FAIL')).join('\n'));
if (perf.length) console.log(perf.join('\n'));
console.log(fails ? `MACHINE TOOL: ${fails} failures` : 'MACHINE TOOL OK');
process.exit(fails ? 1 : 0);
