// Run the cabinet, autosave and CONT together on the user's ROMs. Keep storage in memory and stub only
// presentation and scheduling. Run with node test/lockstep/session.mjs <directory of ROM ZIPs>.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { importRomBuffers } from '../../src/board/romset.ts';
import { createMachine } from '../../src/games.ts';
import { DEFAULT_SETTINGS } from '../../src/settings.ts';

const dir = process.argv[2];
assert(dir, 'Pass the directory containing the seven arcade ZIPs');
const data = new Map();
globalThis.localStorage = {
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => data.set(key, String(value)),
  removeItem: key => data.delete(key),
};
const stubs = {
  'android.ts': 'export function vibrate() {}',
  'bar.ts': 'export function syncUi() {} export function showLamps() {} export function syncUiIfStatusChanged() {} ' +
    'export function showToast(message) { globalThis.toast = message; }',
  'clock.ts': 'export function ensureLoop() {} export function restartClock() {}',
  'crt.ts': 'export const presentCrt = () => true;',
  'dom.ts': 'export const ctx = {}, coinBtn = {}, p1Btn = {}, p2Btn = {}, overlayOpen = () => false;',
  'layout.ts': 'export const canvasScale = () => 1;',
};
registerHooks({
  load(url, context, next) {
    const source = stubs[url.split('/').at(-1)];
    if (source && url.includes('/src/app/')) return { format: 'module', shortCircuit: true, source };
    return next(url, context);
  },
});
const { session, settings, chipPool, sound } = await import('../../src/app/state.ts');
const { powerOn, setPaused, start, pressQuit, continueGame } = await import('../../src/app/cabinet.ts');
const { stepBoard, stepHidden, presentBoard } = await import('../../src/app/frame.ts');
const { forgetSavedGame, savedGame } = await import('../../src/app/saves.ts');
for (const name of ['suspend', 'resume', 'flushStream', 'setMuted', 'unlock']) sound[name] = () => {};
const sets = ['pacman', 'mspacman', 'pacplus', 'jrpacman', 'superpac', 'superpacm', 'pacnpal'];
await importRomBuffers(chipPool, sets.map(s => ({ name: s + '.zip', data: readFileSync(join(dir, s + '.zip')) })));

let now = 0;
function until(m, predicate, label) {
  for (let i = 0; i < 15000; i++) {
    if (predicate()) return;
    assert(!session.paused, 'Unexpected pause during ' + label);
    if (session.hiddenLeft) stepHidden(m);
    else stepBoard(m);
    now += m.frameMs;
    presentBoard(m, now);
  }
  assert.fail(m.kind + ' timed out during ' + label);
}
function boot(kind, resume = false) {
  const m = session.machine = createMachine(kind, settings, chipPool);
  session.paused = false;
  session.latched = null;
  forgetSavedGame();
  powerOn(m, false, resume ? 'continue' : 'pick');
  until(m, () => m.settled && !session.hiddenLeft, 'boot');
  return m;
}
function play(m, players = 1) {
  for (let i = 0; i < players; i++) m.coin();
  until(m, () => m.credits >= players, 'credits');
  start(players);
  until(m, () => m.playing && m.inMaze, 'start');
}

for (const set of sets) {
  const kind = set === 'mspacman' ? 'mspac' : set === 'superpacm' ? 'superpac' : set;
  const key = { superpac: 'spLives', pacnpal: 'ppLives', jrpacman: 'jrLives' }[kind] ?? 'lives';
  data.clear();
  Object.assign(settings, DEFAULT_SETTINGS, { [key]: 1, spVersion: set === 'superpacm' ? 'midway' : 'namco' });
  const first = boot(kind);
  assert.match(globalThis.toast, /COIN, then 1P/);
  play(first);
  setPaused(true);
  const frame = savedGame().snap.frames;
  settings[key] = 5;
  const m = boot(kind, true);
  assert(session.paused && m.playing && m.frames === frame);
  assert.equal(session.latched[key], 1);
  assert.equal(settings[key], 5);
  setPaused(false);
  if (kind === 'superpac' || kind === 'pacnpal') {
    until(m, () => !m.playing && m.lives === 0, 'last life');
    assert(m.inGame, 'Test the interval before the title screen');
    setPaused(true);
    assert.equal(savedGame(), null, 'No earlier life during GAME OVER');
    setPaused(false);
  }
  until(m, () => !m.inGame && m.settled && !session.hiddenLeft, 'return to title');
  assert.equal(savedGame(), null);
  play(m);
  assert.equal(m.lives, 5, 'Next game uses the selected switches');
  console.log('PASS', set, 'continue, game over and next game');
}

data.clear();
Object.assign(settings, DEFAULT_SETTINGS);
const m = boot('pacnpal');
play(m, 2);
until(m, () => m.player === 1 && m.startingTurn, 'P2 introduction');
setPaused(true);
const frame = m.frames;
pressQuit();
pressQuit();
until(m, () => m.settled && !session.hiddenLeft, 'QUIT');
assert(continueGame() && session.paused && m.frames === frame);
assert.equal(m.player, 1);
setPaused(false);
until(m, () => m.playing, 'P2 play');
assert.equal(m.player, 1);
console.log('PASS Pac & Pal player handoff');
