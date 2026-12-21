// The Super Pac-Man board as the app's Machine (src/mappy/machine.ts), with zero copyrighted bytes: the DIP switch
// bytes of every setting against MAME's, the score encodings and HUD digits, the game events from the request
// bytes, and the machine itself on a few hand-written 6809 instructions (the switches it sets, the coin and start
// pulses, booting and resets, the high score, lives, snapshots). test/lockstep/machine.ts checks the same machine on
// the real programs. Run via `npm test`.
import type { MachineMaker } from '../src/machine.ts';
import { highTablesEqual, type HighTable } from '../src/highscore.ts';
import {
  MAPPY_BOARD, MappyEvents, MappyMachine, pacnpalDips, readHighTable, scoreBE, scoreBytes, scoreLE, scoreTiles,
  superpacDips, writeHighTable, type MappyMachineSnapshot,
} from '../src/mappy/machine.ts';
import type { MappyKind, MappyPack } from '../src/mappy/romset.ts';
import { DEFAULT_SETTINGS, OPTIONS, type Settings } from '../src/settings.ts';
import { romlessPack } from './fixtures/romless.ts';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
const hex = (n: number) => `0x${n.toString(16).padStart(2, '0')}`;

// ---- the DIP switches: MAME's port bytes for every setting (DSW1 and DSW2; a 0 bit is a switch on)
{
  const S = (o: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...o });
  const sp = superpacDips(DEFAULT_SETTINGS), pp = pacnpalDips(DEFAULT_SETTINGS);
  check(sp.dsw1 === 0xff && sp.dsw2 === 0xff, `Super Pac-Man defaults are MAME's 0xFF 0xFF (${hex(sp.dsw1)} ${hex(sp.dsw2)})`);
  check(pp.dsw1 === 0x77 && pp.dsw2 === 0xff, `Pac & Pal defaults are MAME's 0x77 0xFF (${hex(pp.dsw1)} ${hex(pp.dsw2)})`);

  const coinA = {
    '3c1c': 0x00, '2c3c': 0x01, '2c1c': 0x02, '1c7c': 0x03, '1c6c': 0x04, '1c3c': 0x05, '1c2c': 0x06, '1c1c': 0x07,
  };
  check(OPTIONS.spCoinage.every((c) => (superpacDips(S({ spCoinage: c })).dsw2 & 0x07) === coinA[c]) &&
    OPTIONS.ppCoinage.every((c) => (pacnpalDips(S({ ppCoinage: c })).dsw1 & 0x07) === coinA[c]),
  'COINAGE: coin A as MAME names it, on DSW2 (Super Pac-Man) and DSW1 (Pac & Pal)');
  check([...OPTIONS.spCoinage].sort().join() === Object.keys(coinA).sort().join() &&
    [...OPTIONS.ppCoinage].sort().join() === Object.keys(coinA).sort().join(), 'all eight coin A settings');
  // 2 coins 3 credits, the bytes test/lockstep's MAME recordings superpac-coin23 and pacnpal-coin23 were made with
  check(superpacDips(S({ spCoinage: '2c3c' })).dsw2 === 0xf9 && pacnpalDips(S({ ppCoinage: '2c3c' })).dsw1 === 0x71,
    `2 COINS 3 CREDITS: Super Pac-Man DSW2 0xF9, Pac & Pal DSW1 0x71 (${hex(superpacDips(S({ spCoinage: '2c3c' })).dsw2)} ` +
    `${hex(pacnpalDips(S({ ppCoinage: '2c3c' })).dsw1)})`);
  check(OPTIONS.spCoinage.every((c) => (superpacDips(S({ spCoinage: c })).dsw1 & 0x30) === 0x30) &&
    OPTIONS.ppCoinage.every((c) => (pacnpalDips(S({ ppCoinage: c })).dsw2 & 0x03) === 0x03),
  'coin B stays 1 coin 1 credit (the app has one coin slot)');

  const spLives = { 5: 0x00, 2: 0x40, 1: 0x80, 3: 0xc0 }, ppLives = { 5: 0x00, 3: 0x40, 2: 0x80, 1: 0xc0 };
  check(OPTIONS.spLives.every((n) => (superpacDips(S({ spLives: n })).dsw2 & 0xc0) === spLives[n]) &&
    OPTIONS.ppLives.every((n) => (pacnpalDips(S({ ppLives: n })).dsw1 & 0xc0) === ppLives[n]),
  'LIVES: each game\'s own encoding (0xC0 is 3 on Super Pac-Man, 1 on Pac & Pal)');
  check(OPTIONS.spBonus.every((b) => (superpacDips(S({ spBonus: b })).dsw2 & 0x38) === b << 3) &&
    OPTIONS.ppBonus.every((b) => (pacnpalDips(S({ ppBonus: b })).dsw1 & 0x38) === b << 3) &&
    OPTIONS.spBonus.length === 8 && OPTIONS.ppBonus.length === 8, 'BONUS LIFE: the 3 switches, all 8 settings');

  // Super Pac-Man's ranks: 0x0F Rank 0-Normal, 0x0E Rank 1-Easiest ... 0x04 Rank B-Hardest ... 0x00 Rank F-Hard Auto
  check(OPTIONS.spRank.every((n) => (superpacDips(S({ spRank: n })).dsw1 & 0x0f) === 15 - n), 'DIFFICULTY: RANK n');
  check((superpacDips(S({ spRank: 11 })).dsw1 & 0x0f) === 0x04 && (superpacDips(S({ spRank: 15 })).dsw1 & 0x0f) === 0,
    'RANK B HARDEST 0x04, RANK F HARD AUTO 0x00');
  const ppRank = { a: 0x0c, b: 0x08, c: 0x04, d: 0x00 };
  check(OPTIONS.ppRank.every((r) => (pacnpalDips(S({ ppRank: r })).dsw2 & 0x0c) === ppRank[r]) &&
    OPTIONS.ppRank.every((r) => (pacnpalDips(S({ ppRank: r })).dsw2 & 0xf0) === 0xf0),
  'Pac & Pal DIFFICULTY: RANK A 0x0C ... RANK D 0x00; the unread switches off');
  check((superpacDips(S({ spDemo: false })).dsw1 & 0x40) === 0 && (superpacDips(S({ spDemo: true })).dsw1 & 0x40) !== 0,
    'DEMO SOUNDS: 0x40 on');
  check((superpacDips(DEFAULT_SETTINGS).dsw1 & 0x80) !== 0 && (superpacDips(DEFAULT_SETTINGS, true).dsw1 & 0x80) === 0,
    'the freeze switch stays off unless asked for');
  // the fields are independent: a change to one leaves the others' bits alone
  const all = S({ spCoinage: '2c1c', spLives: 5, spBonus: 3, spRank: 6, spDemo: false });
  const a = superpacDips(all);
  check(a.dsw1 === (0x09 | 0x30 | 0x80) && a.dsw2 === (0x02 | 0x18 | 0x00),
    `Super Pac-Man, everything changed: ${hex(a.dsw1)} ${hex(a.dsw2)}`);
  const b = pacnpalDips(S({ ppCoinage: '1c3c', ppLives: 2, ppBonus: 4, ppRank: 'c' }));
  check(b.dsw1 === (0x05 | 0x20 | 0x80) && b.dsw2 === (0xf0 | 0x04 | 0x03),
    `Pac & Pal, everything changed: ${hex(b.dsw1)} ${hex(b.dsw2)}`);
}

// ---- scores: three BCD bytes of the score / 10; the HUD's 7 digit tiles
{
  const r = new Uint8Array(16);
  r.set([0x12, 0x34, 0x56], 0);
  r.set([0x56, 0x34, 0x12], 4);
  check(scoreBE(r, 0) === 1234560 && scoreLE(r, 4) === 1234560, 'BCD, high byte first and low byte first');
  check(scoreBytes(1234560).join() === [0x12, 0x34, 0x56].join() && scoreBytes(0).join() === '0,0,0' &&
    scoreBytes(99999990).join() === [0x99, 0x99, 0x99].join() && scoreBytes(-5).join() === '0,0,0',
  'a score as BCD bytes, held to 0 ... 9,999,990');
  check(scoreTiles(50000, 0x30, 0x20).join() === [0x30, 0x30, 0x30, 0x30, 0x35, 0x20, 0x20].join(),
    'Super Pac-Man HUD: ASCII digits, 10^0 first, leading zeros blank');
  check(scoreTiles(0, 0x00, 0x24).join() === [0x00, 0x00, 0x24, 0x24, 0x24, 0x24, 0x24].join(),
    'Pac & Pal HUD: digit tiles from 0, blank 0x24; 0 shows as "00"');
  check(scoreTiles(9999990, 0, 0x24).join() === [0, 9, 9, 9, 9, 9, 9].join(), 'all seven digits');
}

// ---- game events: a request byte rising from 0, the power state, only while the maze is played
{
  const ram = new Uint8Array(0x2000), snd = new Uint8Array(0x400);
  const sp = new MappyEvents('superpac');
  const step = (inMaze = true) => sp.update(ram, snd, inMaze).join();
  ram[0x1091] = 4;
  check(step() === '', 'nothing at first');
  snd[0x40 + 0x13] = 1;
  check(step() === 'death', 'Super Pac-Man: 0x4053 rises: death');
  check(step() === '', 'each event once: the request byte held is not another');
  snd[0x40 + 0x13] = 0; step();
  snd[0x40 + 0x14] = 3; snd[0x40 + 0x0d] = 1; snd[0x40 + 0x10] = 2;
  check(step() === 'extraLife,ghostEaten,fruitEaten', 'extra life 0x4054, ghost 0x404D, bonus item 0x4050 together');
  snd[0x40 + 0x0f] = 1;
  check(step() === 'fruitEaten', 'bonus item 0x404F');
  ram[0x1091] = 3;
  check(step() === 'powerPellet', 'one power pellet fewer (0x1091 down by 1)');
  ram[0x1091] = 0;
  check(step() === '', 'a round skipped (several at once) is not a power pellet');
  ram[0x1091] = 4; step();
  ram[0x1091] = 3; snd[0x40 + 0x13] = 0; snd.fill(0, 0x40, 0x60); step(true);
  snd[0x40 + 0x13] = 1;
  check(step(false) === '', 'outside the maze (the demo) nothing counts');
  snd[0x40 + 0x13] = 0; step(false);
  snd[0x40 + 0x13] = 1;
  sp.sync(ram, snd);
  check(step() === '', 'a restored game: what is under way counts as seen');

  ram.fill(0); snd.fill(0);
  const pp = new MappyEvents('pacnpal');
  const pstep = () => pp.update(ram, snd, true).join();
  pstep();
  snd[0x40 + 0x0e] = 1;
  check(pstep() === 'death', 'Pac & Pal: 0x404E rises: death');
  snd[0x40 + 0x10] = 1;
  check(pstep() === 'extraLife', 'extra life 0x4050');
  snd[0x40 + 0x04] = 1;
  check(pstep() === 'fruitEaten', 'bonus item 0x4044');
  snd[0x40 + 0x05] = 1;
  check(pstep() === 'fruitEaten', 'the high item sound 0x4045 without the power mode: a bonus item');
  snd[0x40 + 0x05] = 0; pstep();
  snd[0x40 + 0x05] = 1; ram[0x1110] = 1;
  check(pstep() === 'powerPellet', 'the power mode starts (0x1110 bit 0): a power pellet, not a bonus item');
  ram[0x1110] = 3;
  check(pstep() === '', 'the power mode going on is not another');
}

// ---- the machine on a few instructions of its own (test/fixtures/romless.ts). The main CPU loops: flip := RAM
// 0x1F00, then kicks the watchdog unless RAM 0x1F01 is set. The sub CPU waits. Nothing else runs, so the RAM holds
// what the test puts there.
const pack = (kind: MappyKind): MappyPack => romlessPack(kind);
const make = (kind: MappyKind, settings: Settings = { ...DEFAULT_SETTINGS }) => {
  const m = new MappyMachine(settings, pack(kind));
  m.powerOn(false);
  return m;
};
/** Make the program's boot sign show, and run until the machine sees it. */
const boot = (m: MappyMachine) => {
  const r = m.board.ram;
  if (m.kind === 'superpac') r[0x10e8] = 1;
  else { r[0x0839] = 0; r.set([0x00, 0x30, 0x00], 0x116d); }
  for (let k = 0; k < 3 && !m.booted; k++) m.frame();
};
const inputs = (m: MappyMachine) => {
  const i = m.board.inputs;
  return [i.p1Up, i.p1Left, i.p1Down, i.p1Right, i.p1Button, i.p2Up, i.p2Left, i.p2Down, i.p2Right, i.p2Button]
    .map((v) => +v).join('');
};

// ---- what runs
{
  const m = make('superpac');
  check(m.kind === 'superpac' && m.romCrc === 0x1234 && m.frameMs === 16.5, 'kind, CRC, 16.5 ms frames');
  check(m.features.testMode && m.features.button && !m.features.versions, 'features: test mode and a button');
  check(m.soundSetup.kind === 'n15xx' && m.soundSetup.waves.length === 8, 'the 15XX waveforms are the sound setup');
  const f = m.soundFrame();
  check(f.kind === 'n15xx', 'sound frames are the 15XX\'s');
  check(m.rackFitted === false && !m.booted && m.high === 0 && m.credits === 0, 'not booted: no status');
}

// ---- the stick and the button: player 1's controls, and player 2's too on a flipped (cocktail) turn
{
  const m = make('superpac');
  const seen: string[] = [];
  for (const d of [-1, 0, 1, 2, 3]) { m.dir = d; m.frame(); seen.push(inputs(m)); }
  check(seen.join() === '0000000000,1000000000,0100000000,0010000000,0001000000',
    `stick on player 1's controls: ${seen.join()}`);
  m.dir = -1; m.button = true; m.frame();
  check(inputs(m) === '0000100000', 'the button');
  m.board.ram[0x1f00] = 1; m.button = false; m.frame();
  check(m.flip, 'the program flips the screen');
  const flipped: string[] = [];
  for (const d of [0, 1, 2, 3]) { m.dir = d; m.frame(); flipped.push(inputs(m)); }
  check(flipped.join() === '0010000100,0001000010,1000010000,0100001000',
    `flipped: the stick turned 180 degrees, on both players' controls: ${flipped.join()}`);
  m.dir = -1; m.button = true; m.frame();
  check(inputs(m) === '0000100001', 'flipped: the button on both');
}

// ---- RACK TEST and SKIP: Super Pac-Man's freeze switch (DSW1 bit 7, closed = 0). A tap in the maze closes it, lets
// the button go for a frame and presses it for two, then keeps the switch closed until the program's spare task
// (0x1100) is back in the maze loop (0xE844); test/lockstep/machine.ts plays it on the real programs against MAME.
{
  const fitted = { ...DEFAULT_SETTINGS, rackTest: true };
  check(!make('superpac').rackFitted && make('superpac', fitted).rackFitted && !make('pacnpal', fitted).rackFitted,
    'RACK TEST fits a rack switch on Super Pac-Man only');
  const closed = (m: MappyMachine) => (m.board.inputs.dsw1 & 0x80) === 0;
  const m = make('superpac', fitted);
  m.rack = true;
  for (let k = 0; k < 6; k++) m.frame();
  check(!m.skipping && !closed(m), 'not booted: SKIP leaves the freeze switch open');
  m.rack = false;
  boot(m);
  const r = m.board.ram;
  r.set([0xe8, 0x44], 0x1100);   // task 0 idle in the maze loop
  m.rack = true; m.frame();
  check(!m.skipping && !closed(m), 'booted, not in the maze: SKIP does nothing');
  m.rack = false; m.frame();
  r[0x10c7] = 0; r[0x108b] = 1; r[0x1086] = 1; r.set([0xe8, 0x44], 0x1108);   // a game, task 1 in the maze loop
  check(m.inGame && m.inMaze && m.playing, 'in the maze');
  const seen: string[] = [];
  const step = () => { m.frame(); seen.push(`${+closed(m)}${+m.board.inputs.p1Button}`); };
  m.button = true;                               // the player holds the game button through it
  m.rack = true; step();
  check(m.skipping && !m.playing && !m.inMaze && m.inGame, 'SKIP: under way; not playing (no save) nor in the maze');
  r.set([0xe8, 0x6a], 0x1100);   // the program takes the press: task 0 runs the end of the round
  for (let k = 0; k < 5; k++) step();
  m.rack = false;
  for (let k = 0; k < 4; k++) step();
  check(seen.join() === '10,11,11,10,10,10,10,10,10,10',
    `the switch closed, the button let go for a frame, pressed for two, then let go whatever the player holds: ${seen}`);
  r.set([0xe8, 0x44], 0x1100);   // task 0 back in the maze loop: over
  step();
  check(!m.skipping && m.playing && m.inMaze, 'the skip is over the frame task 0 is back');
  step();
  check(seen.at(-1) === '01', `the switch open from the next frame, the player's button back (${seen.at(-1)})`);
  m.rack = true; m.frame();
  check(m.skipping, 'a new tap: another skip');
  m.rack = false; m.frame(); m.frame();
  check(!m.skipping, 'a press the program does not take (task 0 still idle after it): over at once');
  m.rack = true;
  for (let k = 0; k < 6; k++) { m.frame(); r.set([0xe8, 0x44], 0x1100); }
  m.rack = true; m.frame();
  check(!m.skipping, 'one tap held on starts one skip, not a second');
  m.rack = false; m.frame();
  // the switch opens at a restore, QUIT's power-on, TEST; a snapshot keeps the fields it had before RACK TEST
  const snap = m.snapshot();
  m.rack = true; m.frame(); m.rack = false;
  r.set([0xe8, 0x6a], 0x1100);
  m.frame();
  check(m.skipping && Object.keys(m.snapshot()).sort().join() === Object.keys(snap).sort().join(),
    'a snapshot mid-skip has the same fields');
  m.restore(m.snapshot()); m.frame();
  check(!m.skipping && !closed(m), 'restore: the switch open');
  m.rack = true; m.frame(); m.rack = false; r.set([0xe8, 0x6a], 0x1100); m.frame();
  m.service = true; m.frame();
  check(!m.skipping && !closed(m), 'TEST: the switch open on the same frame');
  m.service = false;
  boot(m); r[0x1086] = 1; r.set([0xe8, 0x44], 0x1108); r.set([0xe8, 0x44], 0x1100);
  m.rack = true; m.frame(); m.rack = false; r.set([0xe8, 0x6a], 0x1100); m.frame();
  m.powerOn(false); m.frame();
  check(!m.skipping && !closed(m), 'power-on: the switch open');
  const p = make('pacnpal', fitted);
  boot(p);
  p.board.ram[0x0839] = 0xff; p.board.ram[0x1100] = 0x11; p.board.ram[0x1175] = 3;
  p.rack = true;
  let moved = 0;
  for (let k = 0; k < 10; k++) { p.frame(); if (p.skipping || p.board.inputs.dsw1 !== 0x77) moved++; }
  check(p.inMaze && moved === 0, 'Pac & Pal: SKIP moves no switch');
}

// ---- switches written every frame: service, cabinet, DIPs follow the settings live
{
  const s = { ...DEFAULT_SETTINGS };
  const m = make('pacnpal', s);
  m.frame();
  check(m.board.inputs.dsw1 === 0x77 && m.board.inputs.dsw2 === 0xff && !m.board.inputs.cocktail &&
    !m.board.inputs.service, 'Pac & Pal\'s DIPs, upright, service off');
  s.ppLives = 5; s.cocktail = true; m.service = true; m.frame();
  check(m.board.inputs.dsw1 === 0x37 && m.board.inputs.cocktail && m.board.inputs.service,
    'a changed setting reaches the switches on the next frame');
  check(!m.board.inputs.coin2 && !m.board.inputs.serviceCoin, 'coin 2 and the service coin stay open');
}

// ---- booting: the program's sign, held for bootHold frames; settled settleFrames later; a reset (the watchdog)
// unboots
{
  const m = make('superpac');
  for (let k = 0; k < 5; k++) m.frame();
  check(!m.booted, 'no boot sign: not booted');
  m.board.ram[0x10e8] = 1; m.frame();
  check(m.booted && m.justBooted && !m.settled,
    'Super Pac-Man: booted the frame its sign shows, justBooted set, not settled (that frame shows the crosshatch)');
  m.frame();
  check(m.booted && m.justBooted && !m.settled, 'nor on the next (the crosshatch is still up)');
  m.frame();
  check(m.booted && m.justBooted && m.settled, 'settled on the one after; justBooted stays set until the app clears it');
  m.justBooted = false;
  m.frame();
  check(m.booted && !m.justBooted && m.settled, 'cleared, it stays clear');
  m.board.ram[0x1f01] = 1;
  let k = 0;
  for (; k < 20 && m.booted; k++) m.frame();
  check(!m.booted && m.board.resets === 1, `the watchdog resets the board: not booted (after ${k} frames)`);
  m.board.ram[0x1f01] = 0;

  const p = make('pacnpal');
  const r = p.board.ram;
  r[0x0839] = 0; p.frame();
  check(!p.booted, 'Pac & Pal: attract value without a high score is the RAM test, not a boot');
  r.set([0x00, 0x30, 0x00], 0x116d); p.frame();
  check(!p.booted, 'Pac & Pal: the sign must hold two frames');
  p.frame();
  check(p.booted && p.justBooted && p.high === 30000, `booted on the second, high score 30000 (${p.high})`);
  check(!p.settled, 'not settled on its boot frame: the start lamps are still lit from the self-test');
  r[0x0839] = 0x40; p.frame();
  check(p.booted, 'one frame without the sign is ridden over');
  r[0x0839] = 0xff; p.frame(); p.frame();
  check(p.booted && p.inGame, 'in a game (0x0839 = 0xFF) stays booted');
  r.fill(0, 0x116d, 0x1170); p.frame();
  check(p.high === 30000, 'the high score reading 0 for a frame keeps the last one');
}

// ---- coins: queued, then pulsed 3 frames closed and 3 open each, once the program counts coins
{
  const m = make('superpac');
  m.coin(); m.coin();
  const trace: number[] = [];
  for (let k = 0; k < 4; k++) { m.frame(); trace.push(+m.board.inputs.coin1); }
  check(trace.join('') === '0000', 'not booted: coins wait');
  boot(m);
  for (let k = 0; k < 18; k++) { m.frame(); trace.push(+m.board.inputs.coin1); }
  const after = trace.slice(4).join('');
  check(after === '000011100011100000',
    `booted: 4 frames, then 2 pulses of 3 frames 3 apart (${after})`);
  for (let k = 0; k < 12; k++) m.coin();
  let pulses = 0, prev = 0;
  for (let k = 0; k < 80; k++) { m.frame(); const c = +m.board.inputs.coin1; if (c && !prev) pulses++; prev = c; }
  check(pulses === 9, `at most 9 coins queued (${pulses})`);

  const t = make('superpac');
  t.service = true; t.coin(); t.frame();
  check(t.board.inputs.coin1, 'in test mode a coin goes straight through');
}

// ---- start: waits for the program to allow it, then 3 frames closed; inGame from the press
{
  const m = make('superpac');
  boot(m);
  m.dir = 2;
  m.pressStart(1);
  check(m.dir === -1, 'a start centres the stick');
  check(m.inGame, 'inGame from the press, while the program takes the credit');
  const io = m.board.io[0].ram;
  io[9] = 1;
  const t: number[] = [];
  for (let k = 0; k < 3; k++) { m.frame(); io[9] = 1; t.push(+m.board.inputs.start1); }
  io[9] = 0;
  for (let k = 0; k < 6; k++) { m.frame(); t.push(+m.board.inputs.start1); }
  check(t.join('') === '000111000', `Super Pac-Man: the press waits for I/O chip 1's cell 9 to clear (${t.join('')})`);
  for (let k = 0; k < 40; k++) m.frame();
  check(!m.inGame, 'a start the program never takes ends');

  const w = make('superpac');
  boot(w);
  w.board.io[0].ram[9] = 1;
  w.pressStart(2);
  let closed = 0;
  for (let k = 0; k < 70; k++) { w.frame(); w.board.io[0].ram[9] = 1; closed += +w.board.inputs.start2; }
  check(closed === 0 && !w.inGame, 'a start never allowed is dropped after 60 frames');

  const p = make('pacnpal');
  boot(p);
  p.pressStart(2);
  const pt: number[] = [];
  for (let k = 0; k < 4; k++) { p.frame(); pt.push(+p.board.inputs.start2); }
  check(pt.join('') === '1110', `Pac & Pal takes a start at once (${pt.join('')})`);
  p.board.ram[0x0839] = 0xff; p.frame();
  check(p.inGame, 'the program\'s own flag keeps inGame');

  const h = make('superpac');
  h.holdStart(1, true); h.holdStart(1, false);
  let held = 0;
  for (let k = 0; k < 12; k++) { h.frame(); held += +h.board.inputs.start1; }
  check(held === 8, `a raw start press lasts at least 8 frames (${held})`);
  h.holdStart(2, true);
  for (let k = 0; k < 20; k++) h.frame();
  check(h.board.inputs.start2, 'and as long as it is held');
}

// ---- status from RAM; lives drop when the next life starts
{
  const m = make('superpac');
  boot(m);
  const r = m.board.ram;
  r[0x10c0] = 0x12; r[0x1003] = 0x07; r[0x1082] = 1; r[0x1084] = 1;
  r.set([0x00, 0x12, 0x34], 0x1000); r.set([0x00, 0x56, 0x78], 0x1040);
  m.frame();
  check(m.credits === 12 && m.level === 7 && m.players === 2 && m.player === 1,
    `credits, level, players, player (${m.credits} ${m.level} ${m.players} ${m.player})`);
  check(m.scores.join() === '56780,12340', `player 2 up: the current block is player 2's (${m.scores.join()})`);
  r[0x1007] = 2; r[0x1086] = 1; m.frame();
  check(m.playing && !m.inMaze && m.lives === 2, `before the life starts: the whole count (${m.lives})`);
  r[0x1108] = 0xe8; r[0x1109] = 0x44; m.frame();
  check(m.inMaze && m.lives === 3, `a life started: the reserve and the one in play (${m.lives})`);
  r[0x1109] = 0; m.frame();
  check(!m.inMaze && m.lives === 3, 'between rounds it holds');
  r[0x1086] = 0; m.frame();
  check(!m.playing && m.lives === 2, 'out of play: the count as it stands');
  r[0x1047] = 2;
  check(m.otherPlayerIn, 'two players, the one waiting has lives');
  r[0x1047] = 0;
  check(!m.otherPlayerIn, 'the one waiting is out');
  r[0x1047] = 2; r[0x1082] = 0;
  check(!m.otherPlayerIn, 'one player: nobody waits');
}

// Pac & Pal keeps the previous game's inactive block until P2 starts. CONT reads these scores after RESET.
{
  const p = make('pacnpal');
  boot(p);
  const r = p.board.ram;
  r[0x0839] = 0xff;
  r.set([1, 0x50, 0], 0x1999);
  for (const flags of [0x15, 0xbd]) {
    r[0x1023] = flags;
    check(p.scores.join() === '0,0', '1P and the first 2P turn ignore stale points');
  }
  r.set([1, 0x35, 0], 0x116a);
  r[0x1023] = 0x9e;
  check(p.scores.join() === '50010,35010', 'P2 playing keeps the first player’s score');
  for (const flags of [0x9d, 0x95]) {
    r[0x1023] = flags;
    check(p.scores.join() === '35010,50010', 'P1 playing again keeps P2 points even after P2 is out');
  }
  r[0x19a4] = 0; r[0x1023] = 0xbd;
  check(p.players === 2 && p.otherPlayerIn, 'P1’s first turn: P2 has not played yet and is still in');
  r[0x1023] = 0x9d;
  check(!p.otherPlayerIn, 'P2 has played and is out');
  r[0x19a4] = 1;
  check(p.otherPlayerIn, 'P2 has a life left');
}

// ---- the high score: RAM and the HUD digits
{
  const m = make('superpac');
  const r = m.board.ram;
  r.set([0x00, 0x30, 0x00], 0x1087);
  boot(m);
  check(m.high === 30000, `the program's high score (${m.high})`);
  m.injectHigh(20000);
  check(m.high === 30000, 'a lower remembered one is not put on');
  m.injectHigh(1234560);
  check(m.high === 1234560 && [...r.subarray(0x1087, 0x108a)].join() === [0x12, 0x34, 0x56].join(),
    'a higher one goes into RAM');
  check([...r.subarray(0x03ee, 0x03f5)].join() === [0x30, 0x36, 0x35, 0x34, 0x33, 0x32, 0x31].join(),
    'and into the HUD digits');
  m.setHigh(500);
  check(m.high === 500 && [...r.subarray(0x03ee, 0x03f5)].join() === [0x30, 0x30, 0x35, 0x20, 0x20, 0x20, 0x20].join(),
    'setHigh also lowers it');
  r.set([0, 0x50, 0, 3], 0x1000);
  r.set([0, 0x40, 0, 2], 0x1040);
  r[0x10c7] = 0;
  r[0x108b] = 1;
  m.setHigh(0);
  check(m.scores.join() === '50000,40000', 'CONT keeps scores in an active game');
  r[0x10c7] = 1;
  m.setHigh(0);
  check(m.scores.join() === '0,0' && r[0x1003] === 3 && r[0x1043] === 2, 'idle RESET clears only the old score bytes');
  check(m.high === 30000 && m.defaultHigh === 30000, `setHigh(0) puts back the boot high score (${m.high})`);

  const p = make('pacnpal');
  boot(p);
  p.setHigh(1234560);
  const pr = p.board.ram;
  check(p.high === 1234560 && [...pr.subarray(0x116d, 0x1170)].join() === [0x56, 0x34, 0x12].join(),
    'Pac & Pal: low byte first');
  check([...pr.subarray(0x03ed, 0x03f4)].join() === '0,6,5,4,3,2,1', 'Pac & Pal HUD digits');
  p.setHigh(0);
  check(p.high === 30000 && pr[0x116e] === 0x30 && p.defaultHigh === 30000,
    `setHigh(0): its boot high score, never 0 (${p.high})`);
}

// ---- a frame's sound writes are that frame's: after powerOn and after restore there are none until the next frame
{
  const SOUNDING = [
    0xb6, 0x1f, 0x00, //     A000 LDA $1F00
    0xb7, 0x20, 0x00, //     A003 STA $2000   flip screen := bit 0
    0xb7, 0x40, 0x10, //     A006 STA $4010   a 15XX register, each pass (a few per frame, under the log's limit)
    0x8e, 0x04, 0x00, //     A009 LDX #$0400
    0x30, 0x1f, //           A00C LEAX -1,X
    0x26, 0xfc, //           A00E BNE $A00C
    0xf6, 0x1f, 0x01, //     A010 LDB $1F01
    0x26, 0x03, //           A013 BNE $A018
    0xb7, 0x80, 0x00, //     A015 STA $8000   watchdog
    0x20, 0xe6, //           A018 BRA $A000
  ];
  const pk = pack('superpac');
  pk.roms.main.set(SOUNDING);
  const m = new MappyMachine({ ...DEFAULT_SETTINGS }, pk);
  m.powerOn(false);
  const none = m.soundFrame().regs.length;
  m.frame();
  const snap = m.snapshot();
  check(m.soundFrame().regs.length > none, `a frame logs the program's sound writes (${none} words, then ${m.soundFrame().regs.length})`);
  m.powerOn(false);
  check(m.soundFrame().regs.length === none, `powerOn: none of the last frame's writes (${m.soundFrame().regs.length} words)`);
  m.frame();
  m.restore(snap);
  check(m.soundFrame().regs.length === none, `restore: none of the last frame's writes (${m.soundFrame().regs.length} words)`);
  m.frame();
  check(m.soundFrame().regs.length > none, 'and the next frame logs its own');
}

// ---- snapshots: exact continuation; foreign and damaged ones refused, the machine unchanged
{
  const m = make('superpac');
  boot(m);
  m.board.ram[0x1086] = 1; m.board.ram[0x1108] = 0xe8; m.board.ram[0x1109] = 0x44;
  for (let k = 0; k < 5; k++) m.frame();
  const snap = JSON.parse(JSON.stringify(m.snapshot())) as MappyMachineSnapshot;
  const n = make('superpac');
  n.restore(JSON.parse(JSON.stringify(snap)));
  check(n.booted && n.lives === m.lives && n.high === m.high && n.frames === m.frames, 'status comes back');
  for (let k = 0; k < 30; k++) { m.dir = k % 4; n.dir = k % 4; m.frame(); n.frame(); }
  check(JSON.stringify(m.snapshot()) === JSON.stringify(n.snapshot()), '30 frames on: the same machine');

  const maker: MachineMaker = MAPPY_BOARD;
  check(maker.isSnapshotOf('superpac', snap) && !maker.isSnapshotOf('pacnpal', snap) &&
    !maker.isSnapshotOf('superpac', null) && !maker.isSnapshotOf('superpac', { kind: 'superpac' }),
  'isSnapshotOf: its own game only');
  const before = JSON.stringify(n.snapshot());
  const bad: [string, unknown][] = [
    ['null', null], ['a number', 7], ['Pac & Pal\'s', { ...snap, kind: 'pacnpal' }],
    ['another program\'s', { ...snap, rom: 0x4321 }], ['booted not a boolean', { ...snap, booted: 1 }],
    ['bootRun too large', { ...snap, bootRun: 3 }], ['frames negative', { ...snap, frames: -1 }],
    ['a high score of 8 digits', { ...snap, lastHigh: 10000000 }], ['lifeStarted missing', { ...snap, lifeStarted: undefined }],
    ['no board', { ...snap, board: null }], ['a damaged board', { ...snap, board: { ...snap.board, ram: 'x' } }],
  ];
  for (const [what, s] of bad) {
    let threw = false;
    try { n.restore(s); } catch { threw = true; }
    check(threw && JSON.stringify(n.snapshot()) === before, `refused, machine unchanged: ${what}`);
  }
  const p = new MappyMachine({ ...DEFAULT_SETTINGS }, pack('pacnpal'));
  let threw = false;
  try { p.restore(snap); } catch { threw = true; }
  check(threw, 'a Pac & Pal machine refuses a Super Pac-Man snapshot');
}

// ---- BEST-5 table encoding, bootTable capture at settled, inject / reset / restore, and inNameEntry flags
{
  const FACTORY_SYNTH: HighTable = [
    { score: 30000, stage: 0, name: 'A.A' },
    { score: 30000, stage: 0, name: 'B.B' },
    { score: 30000, stage: 0, name: 'C.C' },
    { score: 30000, stage: 0, name: 'D.D' },
    { score: 30000, stage: 0, name: 'E.E' },
  ];
  const CUSTOM_SYNTH: HighTable = [
    { score: 1234560, stage: 99, name: 'K.Z' },
    { score: 54320, stage: 12, name: 'M N' },
    { score: 45000, stage: 4, name: 'P.Q' },
    { score: 30000, stage: 1, name: 'R  ' },
    { score: 0, stage: 0, name: '   ' },
  ];
  const LOWER_SYNTH: HighTable = [
    { score: 35000, stage: 3, name: 'L.L' },
    { score: 30000, stage: 0, name: 'A.A' },
    { score: 30000, stage: 0, name: 'B.B' },
    { score: 30000, stage: 0, name: 'C.C' },
    { score: 30000, stage: 0, name: 'D.D' },
  ];

  // pure RAM encode / decode + corruption checks for both games
  for (const kind of ['superpac', 'pacnpal'] as const) {
    const base = kind === 'pacnpal' ? 0x104d : 0x1138;
    const pad = kind === 'pacnpal' ? 0xff : 0x20;
    const ram = new Uint8Array(0x2000);
    ram[base - 1] = 0x55;
    writeHighTable(ram, kind, CUSTOM_SYNTH);
    check(ram[base - 1] === 0x55, `${kind}: writeHighTable does not touch the byte before the table`);
    check(highTablesEqual(readHighTable(ram, kind), CUSTOM_SYNTH), `${kind}: readHighTable / writeHighTable round trip`);
    // score BE in RAM for both games; byte +7 is 0x20 (superpac) or 0xFF (pacnpal)
    check(ram[base] === 0x12 && ram[base + 1] === 0x34 && ram[base + 2] === 0x56 && ram[base + 3] === 0x99 &&
      ram[base + 7] === pad, `${kind}: entry 0 BE BCD score, BCD stage and +7 sentinel`);
    // corrupt byte +7 (critical for Pac & Pal's 0xB2B4 0xFF terminator)
    const badPad = new Uint8Array(ram);
    badPad[base + 7] = pad ^ 1;
    check(readHighTable(badPad, kind) === null, `${kind}: rejects wrong +7 sentinel byte`);
    // corrupt BCD score nibble
    const badScore = new Uint8Array(ram);
    badScore[base + 1] = 0xab;
    check(readHighTable(badScore, kind) === null, `${kind}: rejects non-BCD score nibble`);
    // corrupt BCD stage nibble
    const badStage = new Uint8Array(ram);
    badStage[base + 3] = 0x0a;
    check(readHighTable(badStage, kind) === null, `${kind}: rejects non-BCD stage nibble`);
    // corrupt name character (including 0xFF inside a Pac & Pal name)
    const badChar = new Uint8Array(ram);
    badChar[base + 4] = kind === 'pacnpal' ? 0xff : 0x5b;
    check(readHighTable(badChar, kind) === null, `${kind}: rejects invalid name character byte`);
    // unsorted scores
    const unsorted = new Uint8Array(ram);
    unsorted.set(ram.subarray(base, base + 8), base + 8);
    unsorted.set(ram.subarray(base + 8, base + 16), base);
    check(readHighTable(unsorted, kind) === null, `${kind}: rejects unsorted table`);
  }

  // settled gate, bootTable capture, injectHighTable, resetHighTable, setHigh(0), and bootTable in snapshots
  for (const kind of ['superpac', 'pacnpal'] as const) {
    const m = make(kind);
    const r = m.board.ram;
    if (kind === 'superpac') r.set([0x00, 0x30, 0x00], 0x1087);
    boot(m);
    // booted but not settled yet (simulates Super Pac-Man frame 395 before frame 396's 0xEB3B)
    check(m.booted && !m.settled && m.highTable === null && !m.hasCustomTable,
      `${kind}: before settled, highTable is null and hasCustomTable is false`);
    m.injectHighTable(CUSTOM_SYNTH);
    check(readHighTable(r, kind) === null, `${kind}: injectHighTable before settled is a no-op`);
    // simulate the program writing its factory table before settled (frame 396 on Super Pac-Man)
    writeHighTable(r, kind, FACTORY_SYNTH);
    m.frame();
    check(!m.settled, `${kind}: frame +1 still not settled`);
    m.frame();
    check(m.settled && highTablesEqual(m.highTable, FACTORY_SYNTH) && !m.hasCustomTable,
      `${kind}: at settled, bootTable captured from RAM and hasCustomTable is false`);
    // injecting a table raises scalar high via injectHigh when entry 0 beats it
    m.injectHighTable(CUSTOM_SYNTH);
    check(m.hasCustomTable && highTablesEqual(m.highTable, CUSTOM_SYNTH) && m.high === 1234560,
      `${kind}: injectHighTable writes table and raises high via injectHigh`);
    // resetHighTable puts back bootTable without touching scalar high
    m.resetHighTable();
    check(!m.hasCustomTable && highTablesEqual(m.highTable, FACTORY_SYNTH) && m.high === 1234560,
      `${kind}: resetHighTable restores bootTable`);
    // setHigh(0) restores both defaultHigh and bootTable
    m.injectHighTable(CUSTOM_SYNTH);
    m.setHigh(0);
    check(!m.hasCustomTable && highTablesEqual(m.highTable, FACTORY_SYNTH) && m.high === 30000,
      `${kind}: setHigh(0) restores both boot high score and factory table`);
    // DIP default (e.g. 40,000) higher than stored table #1 (35,000): table written verbatim, scalar high stays 40,000
    m.setHigh(40000);
    m.injectHighTable(LOWER_SYNTH);
    check(m.high === 40000 && highTablesEqual(m.highTable, LOWER_SYNTH),
      `${kind}: table below current high writes verbatim without lowering scalar high`);
    // a snapshot carries bootTable; one from v1.2.1 or earlier has none, and restore() keeps the running machine's own
    const full = JSON.parse(JSON.stringify(m.snapshot())) as MappyMachineSnapshot;
    const { bootTable, ...snap } = full;
    check(bootTable?.length === 40 && m.continuesCold(full) && !m.continuesCold(snap) && !m.continuesCold(null),
      `${kind}: a snapshot with the factory table needs no boot first, an older one does`);
    m.resetHighTable();
    check(!m.hasCustomTable, `${kind}: factory table before restore`);
    m.restore(snap);
    check(m.hasCustomTable && highTablesEqual(m.highTable, LOWER_SYNTH),
      `${kind}: restore brings back snapshot RAM while keeping running machine's bootTable`);
    m.resetHighTable();
    check(!m.hasCustomTable && highTablesEqual(m.highTable, FACTORY_SYNTH),
      `${kind}: resetHighTable still restores running machine's bootTable after restore()`);
    // restoring onto a fresh unbooted machine must not capture snapshot's custom table as bootTable on later frames
    const fresh = make(kind);
    fresh.restore(snap);
    fresh.frame();
    check(!fresh.hasCustomTable && highTablesEqual(fresh.highTable, LOWER_SYNTH),
      `${kind}: fresh machine after restore does not mis-capture snapshot table as bootTable`);
    // with the factory table in the snapshot, a machine that never booted goes on as the one it was taken from
    const cold = make(kind);
    cold.restore(full);
    check(cold.settled && cold.hasCustomTable && highTablesEqual(cold.highTable, LOWER_SYNTH) && cold.high === 40000,
      `${kind}: a cold restore is settled, with the snapshot's own table`);
    cold.setHigh(0);
    check(!cold.hasCustomTable && highTablesEqual(cold.highTable, FACTORY_SYNTH) && cold.high === 30000,
      `${kind}: and RESET HIGH SCORE there puts back the factory table`);
    const kept = JSON.stringify(cold.snapshot());
    for (const bad of [[], bootTable!.slice(1), bootTable!.map(() => 256), bootTable!.map(() => 0xaa), 'x', null]) {
      let refused = false;
      try { cold.restore({ ...full, bootTable: bad }); } catch { refused = true; }
      check(refused && JSON.stringify(cold.snapshot()) === kept, `${kind}: a damaged factory table is refused, nothing changed`);
    }
    // a table the board cannot read back is left out, so that the save still loads (after a boot)
    const odd = make(kind);
    boot(odd);
    odd.frame();
    odd.frame();
    const plain = JSON.parse(JSON.stringify(odd.snapshot())) as MappyMachineSnapshot;
    check(odd.settled && !('bootTable' in plain) && !odd.continuesCold(plain), `${kind}: an unreadable factory table is left out`);
    odd.restore(plain);
    // watchdog reset clears bootTable until settled again
    m.board.ram[0x1f01] = 1;
    for (let k = 0; k < 20 && m.booted; k++) m.frame();
    check(!m.booted && m.highTable === null && !m.hasCustomTable, `${kind}: reset clears bootTable`);
  }

  // inNameEntry and Super Pac-Man playing excluding name-entry screen (2P guard)
  {
    const sp = make('superpac');
    boot(sp);
    const r = sp.board.ram;
    r[0x10c7] = 0; r[0x108b] = 1; r[0x1086] = 1;
    r[0x1108] = 0xe8; r[0x1109] = 0x44;
    check(sp.playing && sp.inMaze && !sp.inNameEntry, 'Super Pac-Man: maze play is playing and not inNameEntry');
    r[0x1108] = 0xec; r[0x1109] = 0x17;
    check(sp.inGame && sp.inNameEntry && !sp.playing && !sp.inMaze,
      'Super Pac-Man: 0xEC17 is inNameEntry and not playing (even with 0x1086 = 1 in 2P)');
    for (const lo of [0x33, 0x3c]) {
      r[0x1109] = lo;
      check(sp.inGame && !sp.inNameEntry && !sp.playing,
        `Super Pac-Man: 0xEC${hex(lo).slice(2)} outro is neither inNameEntry nor playing`);
    }

    const pp = make('pacnpal');
    boot(pp);
    const pr = pp.board.ram, ps = pp.board.snd;
    pr[0x0839] = 0xff; pr[0x1175] = 3; pr[0x1041] = 1; ps[0x55] = 1;
    check(!pp.inNameEntry && !pp.playing, 'Pac & Pal: start tune (lives > 0) is not inNameEntry');
    pr[0x1175] = 0; pr[0x1085] = 0; ps[0x55] = 0; ps[0x56] = 0;
    check(!pp.inNameEntry, 'Pac & Pal: without music request (non-qualifying check) is not inNameEntry');
    ps[0x55] = 1;
    check(pp.inGame && pp.inNameEntry && !pp.playing, 'Pac & Pal: 1st-place name entry (0x4055) is inNameEntry');
    ps[0x55] = 0; ps[0x56] = 1; pr[0x1085] = 2;
    check(pp.inNameEntry, 'Pac & Pal: 2nd-5th name entry (0x4056, slot 2) is inNameEntry');
    pr[0x1085] = 3;
    check(!pp.inNameEntry && !pp.playing, 'Pac & Pal: slot 3 (all letters confirmed) ends inNameEntry');
  }
}

console.log(fails ? `${fails} failures` : 'MAPPY MACHINE OK');
process.exit(fails ? 1 : 0);
