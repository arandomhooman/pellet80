// The Pac-Man board as the app's Machine (src/board/machine.ts), on blank ROMs (zero copyrighted bytes): the sound
// frame's tuple, the lamps, saved states (round trip, foreign and damaged ones, the game events under way) and what
// src/games.ts says about saves before a machine runs. Run via `npm test`.
import { PAC_BOARD, PacMachine, type PacSnapshot } from '../src/board/machine.ts';
import type { GamePack, PacGameKind } from '../src/board/romset.ts';
import { expectedRomCrc, isSnapshotOf } from '../src/games.ts';
import type { GameKind, Machine } from '../src/machine.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };

const blankPack = (kind: GameKind): GamePack => ({
  kind,
  views: { pac: new Uint8Array(0x10000), ms: new Uint8Array(0x10000) },
  romCrc: 0x1234,
  gfx: { tiles: {}, sprites: {}, palette: {}, lookup: {} },
  waves: Array.from({ length: 8 }, () => new Array(32).fill(0)),
});
/** The games on the Pac-Man board. */
const PAC_GAMES: readonly PacGameKind[] = ['pacman', 'mspac', 'pacplus'];
const make = (kind: GameKind = 'pacman') => new PacMachine({ ...DEFAULT_SETTINGS }, blankPack(kind));

// ---- what runs, and what the sound driver gets
{
  const m: Machine = make('mspac');
  check(m.kind === 'mspac' && m.romCrc === 0x1234, 'kind and CRC come from the pack');
  check(m.frameMs === 16.5, `one video frame is 16.5 ms (${m.frameMs})`);
  check(m.soundSetup.kind === 'wsg' && m.soundSetup.waves.length === 8, 'the WSG waveforms are the sound setup');
}

// ---- the WSG frame: frequencies from their nibbles, volumes only with sound enabled, waveforms in 3 bits
{
  const m = make();
  const R = m.board.sound;
  R.forEach((_, i) => { R[i] = (i * 7 + 3) & 15; });
  const f0 = R[0x10] | (R[0x11] << 4) | (R[0x12] << 8) | (R[0x13] << 12) | (R[0x14] << 16);
  const f1 = (R[0x16] << 4) | (R[0x17] << 8) | (R[0x18] << 12) | (R[0x19] << 16);
  const f2 = (R[0x1b] << 4) | (R[0x1c] << 8) | (R[0x1d] << 12) | (R[0x1e] << 16);
  const waves = [R[0x05] & 7, R[0x0a] & 7, R[0x0f] & 7];
  const off = m.soundFrame();
  check(off.kind === 'wsg' && JSON.stringify(off.regs) === JSON.stringify([f0, f1, f2, 0, 0, 0, ...waves]),
    `sound disabled: frequencies and waveforms, no volume (${JSON.stringify(off.regs)})`);
  m.board.latch[1] = 1;
  const on = m.soundFrame();
  check(Array.isArray(on.regs) && on.regs.length === 9 &&
    JSON.stringify(on.regs) === JSON.stringify([f0, f1, f2, R[0x15], R[0x1a], R[0x1f], ...waves]),
  `sound enabled: the volumes too (${JSON.stringify(on.regs)})`);
}

// ---- lamps and flip from the latch
{
  const m = make();
  check(!m.lamps[0] && !m.lamps[1] && !m.flip, 'lamps off and no flip at power-on');
  m.board.latch[4] = 1;
  check(m.lamps[0] && !m.lamps[1], '1P lamp');
  m.board.latch[5] = 1;
  m.board.latch[3] = 1;
  check(m.lamps[0] && m.lamps[1] && m.flip, '2P lamp and flip');
}

// ---- saved states: a round trip through JSON, another game's, a damaged one
{
  const a = make();
  a.board.mem[0x4c10] = 0x5a;
  const snap = JSON.parse(JSON.stringify(a.snapshot())) as PacSnapshot;
  const b = make();
  b.restore(snap);
  check(JSON.stringify(b.snapshot()) === JSON.stringify(a.snapshot()), 'a restored machine snapshots the same');
  check(b.board.mem[0x4c10] === 0x5a, 'RAM comes back');

  const ms = make('mspac');
  const before = JSON.stringify(ms.snapshot());
  let threw = false;
  try { ms.restore(snap); } catch { threw = true; }
  check(threw && JSON.stringify(ms.snapshot()) === before, 'another game\'s snapshot throws and changes nothing');

  for (const bad of [null, 5, 'x', {}, { ...snap, booted: 1 }, { ...snap, frames: -1 }, { ...snap, board: null }]) {
    let t = false;
    try { b.restore(bad); } catch { t = true; }
    check(t, `a damaged snapshot throws (${JSON.stringify(bad)?.slice(0, 40)})`);
  }
}

// ---- restore takes the game events under way as seen; a new machine has seen nothing
{
  const a = make();
  const mem = a.board.mem;
  mem[0x4e00] = 3;      // mode: play
  mem[0x4e04] = 3;      // the maze is being played
  mem[0x4da5] = 1;      // caught by a ghost
  const snap = { ...a.snapshot(), booted: true };
  const b = make();
  b.restore(snap);
  check(b.inMaze && b.events().length === 0, 'after a restore the death under way is not news');
  const c = make();
  c.restore(snap);
  c.board.mem[0x4da5] = 0;
  c.events();
  c.board.mem[0x4da5] = 1;
  check(c.events().join() === 'death', 'a new death after it is');
  a.booted = true;
  check(a.events().join() === 'death', 'a machine that has seen nothing reports it');
}

// ---- each game takes its own SPEEDUP setting and ignores the other games' ones
{
  const own: Record<PacGameKind, 'speedupPac' | 'speedupMs' | 'speedupPlus'> =
    { pacman: 'speedupPac', mspac: 'speedupMs', pacplus: 'speedupPlus' };
  for (const kind of PAC_GAMES) {
    const m = make(kind);
    const calls: boolean[] = [];
    m.board.setSpeedup = (fast) => { calls.push(fast); };
    for (const k of PAC_GAMES) m.settings[own[k]] = k === kind;
    m.applySettings();
    for (const k of PAC_GAMES) m.settings[own[k]] = k !== kind;
    m.applySettings();
    check(calls.join() === 'true,false', `${kind}: FAST only from ${own[kind]} (${calls.join()})`);
  }
}

// ---- what is known before a machine runs: whose snapshot it is, and the program CRC a save must carry
{
  const snap = make('pacplus').snapshot();
  check(isSnapshotOf('pacplus', snap) && !isSnapshotOf('pacman', snap), 'a snapshot belongs to its own game');
  check(!isSnapshotOf('pacman', null) && !isSnapshotOf('pacman', 7) && !isSnapshotOf('pacman', { board: 'pacman' }),
    'anything else belongs to no game');
  check(PAC_GAMES.every((k) => PAC_BOARD.isSnapshotOf(k, { board: { kind: k } })), 'the board knows all its games');
  check(!isSnapshotOf('superpac', snap) && !isSnapshotOf('pacnpal', snap), 'the Super Pac-Man board games refuse it');
  const crc = (k: GameKind) => expectedRomCrc(k, DEFAULT_SETTINGS, {});
  check(crc('pacman') === 0x6e8347cf && crc('mspac') === 0x6f06848b && crc('pacplus') === 0,
    'expected program CRCs (Pac-Man Plus has none fixed)');
  check(crc('superpac') === 0 && crc('pacnpal') === 0, 'Super Pac-Man board games: 0 without their chips');
}

console.log(fails ? `${fails} failures` : 'MACHINE OK');
process.exit(fails ? 1 : 0);
