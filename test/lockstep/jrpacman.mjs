// Optional real-board smoke test. Run with node test/lockstep/jrpacman.mjs path/to/jrpacman.zip
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importRomBuffers, isGameReady } from '../../src/board/romset.ts';
import { createMachine, expectedRomCrc } from '../../src/games.ts';
import { DEFAULT_SETTINGS } from '../../src/settings.ts';

const pool = {};
if (!process.argv[2]) throw Error('Supply the path to your jrpacman.zip');
await importRomBuffers(pool, [{ name: 'jrpacman.zip', data: readFileSync(process.argv[2]) }]);
assert.ok(isGameReady('jrpacman', pool), 'incomplete set');

function boot(settings = {}) {
  const m = createMachine('jrpacman', { ...DEFAULT_SETTINGS, ...settings }, pool);
  assert.equal(m.romCrc, expectedRomCrc(m.kind, m.settings, pool));
  m.powerOn(true);
  assert.ok(m.booted && !m.inGame && !m.high);
  return m;
}

function advance(m, frames) {
  for (let i = 0; i < frames; i++) m.frame();
  assert.equal(m.board.resets, 0);
}

function start(m, players) {
  advance(m, 25);
  if (m.credits !== -1) {
    for (let i = 0; i < players; i++) m.coin();
    advance(m, 55);
    assert.equal(m.credits, players);
  }
  m.pressStart(players);
  advance(m, 350);
  assert.ok(m.inMaze && m.players === players && m.level === 1);
}

const game = boot();
start(game, 1);
assert.equal(game.lives, 3);
assert.equal(game.high, game.scores[0]);
assert.ok(game.high > 0 && game.board.jrVideo[8] > 104);
const saved = game.snapshot();
const copy = boot();
copy.restore(saved);
assert.deepEqual(copy.snapshot(), saved);
for (const dir of [2, 3, 0, 1]) {
  game.dir = copy.dir = dir;
  advance(game, 86);
  advance(copy, 86);
  assert.deepEqual(copy.snapshot(), game.snapshot(), 'saved machine diverged after CONT');
}
const score = game.high;
const fresh = boot();
fresh.injectHigh(score);
assert.equal(fresh.high, score);
assert.deepEqual(fresh.board.mem.slice(0x476d, 0x4773), game.board.mem.slice(0x476d, 0x4773));

// A real bonus-life crossing, with the score seeded one dot below the first threshold.
const bonus = boot({ jrLives: 1, jrBonus: 10000 });
bonus.coin();
advance(bonus, 60);
bonus.pressStart(1);
for (let f = 0; f < 500 && bonus.board.mem[0x4e04] !== 3; f++) bonus.frame();
assert.ok(bonus.inMaze);
bonus.board.mem.set([0x90, 0x99, 0], 0x4e80);
let awards = 0;
for (let f = 0; f < 120; f++) {
  bonus.frame();
  if (bonus.events().includes('extraLife')) awards++;
}
assert.equal(bonus.lives, 2);
assert.equal(awards, 1, 'exactly one extra-life buzz at 10000');

const pair = boot({ jrLives: 1, cocktail: true });
start(pair, 2);
let flipped = false;
for (let i = 0; i < 4000 && pair.inGame; i++) {
  pair.frame();
  if (pair.player === 1 && pair.flip) flipped = true;
}
assert.ok(flipped && !pair.inGame && pair.scores.every(n => n > 0), '2P turns and game over');

const free = boot({ jrCoinage: 'free', jrHard: true, rackTest: true });
assert.equal(free.credits, -1);
start(free, 1);
advance(free, 50);
free.rack = true;
advance(free, 10);
free.rack = false;
for (let i = 0; i < 2400 && free.level === 1; i++) free.frame();
assert.equal(free.level, 2, 'rack advance');
console.log('JR MACHINE OK');
