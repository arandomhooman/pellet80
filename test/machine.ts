// The Pac-Man board as the app's Machine (src/board/machine.ts), on blank ROMs and hand-written programs (zero
// copyrighted bytes): the sound frame and the time of each sound write, the lamps, saved states (round trip, foreign
// and damaged ones, the game events under way) and what src/games.ts says about saves before a machine runs. Run via
// `npm test`.
import { PAC_BOARD, PacMachine, WSG_MAX_WRITES, wsgWords, wsgWrite, type PacSnapshot } from '../src/board/machine.ts';
import type { GamePack } from '../src/roms/romset.ts';
import { WSG_ENABLE, WSG_ENABLED, WSG_FRAME, WSG_LOG, WSG_LOGGED } from '../src/board/worklet-core.ts';
import { expectedRomCrc, isSnapshotOf } from '../src/games.ts';
import type { GameKind, Machine } from '../src/machine.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';
import { jrOffset } from '../src/board/render.ts';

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
const PAC_GAMES = ['pacman', 'mspac', 'pacplus'] as const;
const make = (kind: GameKind = 'pacman') => new PacMachine({ ...DEFAULT_SETTINGS }, blankPack(kind));

// ---- what runs, and what the sound driver gets
{
  const m: Machine = make('mspac');
  check(m.kind === 'mspac' && m.romCrc === 0x1234, 'kind and CRC come from the pack');
  check(m.frameMs === 16.5, `one video frame is 16.5 ms (${m.frameMs})`);
  check(m.soundSetup.kind === 'wsg' && m.soundSetup.waves.length === 8, 'the WSG waveforms are the sound setup');
}

// ---- the WSG frame: the 32 registers and sound enable as the frame ends, and the frame's writes
{
  const m = make();
  const R = m.board.sound;
  R.forEach((_, i) => { R[i] = (i * 7 + 3) & 15; });
  const regsBack = (f: Int32Array) => Array.from({ length: 32 }, (_, r) => (f[1 + (r >> 3)] >>> ((r & 7) << 2)) & 15);
  const off = m.soundFrame();
  check(off.kind === 'wsg' && off.regs instanceof Int32Array && off.regs.length === WSG_LOG &&
    off.regs[0] === WSG_LOGGED && regsBack(off.regs).join() === Array.from(R).join(),
  `sound disabled: the registers, no write yet (${String(off.regs)})`);
  m.board.latch[1] = 1;
  const on = m.soundFrame();
  check(on.regs instanceof Int32Array && on.regs[0] === (WSG_LOGGED | WSG_ENABLED),
    `sound enabled (${String(on.regs)})`);
  const writes = Array.from({ length: 256 }, (_, i) => wsgWrite(i, i & 31, 15));
  const full = wsgWords(R, true, writes.slice(0, WSG_MAX_WRITES)), over = wsgWords(R, true, writes);
  check(WSG_MAX_WRITES === 255 && full.length === WSG_LOG + 255 &&
    full[0] === (WSG_ENABLED | WSG_LOGGED | (255 << 8)) && over.length === WSG_LOG && over[0] === WSG_ENABLED &&
    regsBack(over).join() === Array.from(R).join(),
  'a log of 255 writes goes; a longer one is left out and the frame goes without it');
  check(wsgWrite(-1, 5, 3) === ((0 << 16) | 0x503) && wsgWrite(16, 0x10, 7) === ((1 << 16) | 0x1007) &&
    wsgWrite(17, WSG_ENABLE, 1) === ((2 << 16) | 0x2001) &&
    wsgWrite(50687, 0x1f, 15) === ((WSG_FRAME << 16) | 0x1f0f) && wsgWrite(50700, 0, 0) === (WSG_FRAME << 16),
  'a write at cycle c takes effect from sample ceil(c / 16), within the frame');
}

// ---- the board's sound writes, each at the cycle MAME's Z80 makes it (z80.lst: a write at the start of its own
//      3-cycle memory cycle), counted from the frame's first 192 kHz sample
const programPack = (code: readonly number[], data: Record<number, number> = {}): GamePack => {
  const pack = blankPack('pacman');
  pack.views.pac.set(code);
  for (const [a, v] of Object.entries(data)) pack.views.pac[Number(a)] = v;
  return pack;
};
{
  const m = new PacMachine({ ...DEFAULT_SETTINGS }, programPack([
    0x31, 0xf0, 0x4f, //       0000 LD SP,4FF0       10 T
    0x3e, 0x0b, //             0003 LD A,0B           7
    0x32, 0x45, 0x50, //       0005 LD (5045),A      13  write at 10 of them
    0x21, 0x50, 0x50, //       0008 LD HL,5050       10
    0x77, //                   000B LD (HL),A         7  at 4
    0x36, 0x07, //             000C LD (HL),07       10  at 7
    0x21, 0x34, 0x12, //       000E LD HL,1234       10
    0xcb, 0xed, //             0011 SET 5,L           8  (its opcode byte is ED, like a prefix)
    0x22, 0x51, 0x50, //       0013 LD (5051),HL     16  at 10 and 13
    0x01, 0x02, 0x01, //       0016 LD BC,0102       10
    0xed, 0x43, 0x53, 0x50, // 0019 LD (5053),BC     20  at 14 and 17
    0x21, 0x40, 0x00, //       001D LD HL,0040       10
    0x11, 0x58, 0x50, //       0020 LD DE,5058       10
    0x01, 0x04, 0x00, //       0023 LD BC,0004       10
    0xed, 0xb0, //             0026 LDIR             21 a byte, 16 the last; at 11
    0x3e, 0x01, //             0028 LD A,01           7
    0x32, 0x01, 0x50, //       002A LD (5001),A      13  sound on, at 10
    0x32, 0x09, 0x50, //       002D LD (5009),A      13  the same bit through a mirror: no change
    0xaf, //                   0030 XOR A             4
    0x32, 0x01, 0x70, //       0031 LD (7001),A      13  sound off, at 10
    0x18, 0xfe, //             0034 JR 0034
  ], { 0x40: 0x0c, 0x41: 0x0d, 0x42: 0x0e, 0x43: 0x0f }));
  const seen: number[][] = [];
  const hook = m.board.onSoundWrite!;
  m.board.onSoundWrite = (reg, value, cycle) => { seen.push([reg, value, cycle]); hook(reg, value, cycle); };
  m.frame();
  const want = [[5, 11, 27], [0x10, 11, 44], [0x10, 7, 54], [0x11, 4, 85], [0x12, 2, 88], [0x13, 2, 115],
    [0x14, 1, 118], [0x18, 12, 162], [0x19, 13, 183], [0x1a, 14, 204], [0x1b, 15, 225], [WSG_ENABLE, 1, 247],
    [WSG_ENABLE, 0, 277]];
  check(JSON.stringify(seen) === JSON.stringify(want), `each write at MAME's cycle (${JSON.stringify(seen)})`);
  const f = m.soundFrame().regs as Int32Array;
  check(f.length === WSG_LOG + want.length && f[0] === (WSG_LOGGED | (want.length << 8)) &&
    want.every(([r, v, c], i) => f[WSG_LOG + i] === wsgWrite(c, r, v)), `the frame carries them (${String(f)})`);
  m.powerOn(false);
  check((m.soundFrame().regs as Int32Array).length === WSG_LOG, 'powerOn: none of the last frame\'s writes');
  const snap = m.snapshot();
  m.frame();
  check((m.soundFrame().regs as Int32Array).length === WSG_LOG + want.length, 'the next frame logs its own');
  m.restore(snap);
  check((m.soundFrame().regs as Int32Array).length === WSG_LOG, 'restore: none of the last frame\'s writes');
}
// a write every 42 cycles, over three frames: each at its cycle across the frame edges, and more than a log takes
{
  const m = new PacMachine({ ...DEFAULT_SETTINGS }, programPack([
    0x31, 0xf0, 0x4f, //       0000 LD SP,4FF0       10 T
    0xaf, //                   0003 XOR A             4
    0x3c, //                   0004 INC A             4
    0x32, 0x45, 0x50, //       0005 LD (5045),A      13  write at 10 of them
    0x32, 0xc0, 0x50, //       0008 LD (50C0),A      13  the watchdog
    0x18, 0xf7, //             000B JR 0004          12
  ]));
  let frame = 0, bad = 0, k = 0;
  const hook = m.board.onSoundWrite!;
  m.board.onSoundWrite = (reg, value, cycle) => {
    if (reg !== 5 || value !== ((k + 1) & 15) || cycle + 50688 * frame !== 28 + 42 * k) bad++;
    k++;
    hook(reg, value, cycle);
  };
  let unlogged = 0;
  for (frame = 0; frame < 3; frame++) {
    m.frame();
    const f = m.soundFrame().regs as Int32Array;
    if (f.length === WSG_LOG && (f[0] & WSG_LOGGED) === 0 && ((f[1] >>> 20) & 15) === m.board.sound[5]) unlogged++;
  }
  check(bad === 0 && k > 3600, `${k} writes over three frames, each at its cycle (${bad} not)`);
  check(unlogged === 3, 'a frame with more writes than its log takes goes without the log');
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
  const own: Record<typeof PAC_GAMES[number], 'speedupPac' | 'speedupMs' | 'speedupPlus'> =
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

// A hand-written Z80 program jumps to upper ROM, selects video banks, and scrolls the maze.
{
  const pack = blankPack('jrpacman');
  pack.views.pac.set([0xc3, 0x00, 0xc0]);
  pack.views.pac.set([
    0x3e, 0x01, 0x32, 0x74, 0x50, 0x32, 0x75, 0x50,
    0x32, 0x70, 0x50, 0x32, 0x71, 0x50, 0x32, 0x73, 0x50,
    0x32, 0x00, 0x4e, 0x3e, 0xfc, 0xd3, 0,
    0x3e, 0x75, 0x32, 0x80, 0x50, 0x32, 0x34, 0x48,
    0x3a, 0x34, 0x48, 0x32, 0x34, 0x4c, 0x76,
  ], 0xc000);
  const m = new PacMachine({ ...DEFAULT_SETTINGS, jrBonus: 30000 }, pack);
  m.frame();
  check(m.booted && m.board.io.dsw1 === 0xf9, 'Jr. executes upper ROM and reads 30K bonus DIP');
  check(m.board.mem[0x4c34] === 0x75, 'Jr. reads and writes expansion RAM');
  check(m.board.jrVideo?.join() === '1,1,0,1,1,1,0,0,117', 'Jr. video latch and scroll writes');
  const saved = m.snapshot();
  m.board.jrVideo!.fill(0);
  m.restore(saved);
  check(m.board.jrVideo![8] === 117 && m.board.jrVideo![5] === 1, 'Jr. CONT restores banks and pixel scroll');
  for (const jrVideo of [undefined, [1], [2, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 256]]) {
    let rejected = false;
    try { m.restore({ ...saved, board: { ...saved.board, jrVideo } }); } catch { rejected = true; }
    check(rejected && JSON.stringify(m.snapshot()) === JSON.stringify(saved), 'Jr. bad display state refused without mutation');
  }
  m.injectHigh(654320);
  check(m.high === 654320 && m.board.mem[0x4772] === 6 && m.board.mem[0x43f2] === 0, 'Jr. fixed HUD high score');
  m.setHigh(0);
  check(!m.high && m.board.mem.slice(0x476d, 0x4773).every(n => n === 0x40), 'Jr. score RESET blanks the fixed HUD');
  m.board.mem[0x4e00] = 3;
  m.board.mem[0x4e04] = 3;
  m.board.mem[0x4e9c] = 1;
  check(m.events().length === 0, 'Jr. prize bounces do not signal extra lives');
  m.board.mem[0x4e9c] = 4;
  check(m.events().join() === 'extraLife' && m.events().length === 0, 'Jr. bit 2 grants one extra-life event');
  m.board.mem[0x4e00] = 3;
  check(m.playing, 'a maze under way is playing');
  m.board.mem[0x4e04] = 7;
  check(!m.playing, 'the last GAME OVER banner is not playing: nothing is saved there');
  check(jrOffset(1, 11) === 0x772 && jrOffset(2, 53) === 0x40 && jrOffset(33, 0) === 0x6ff,
    'Jr. fixed HUD and both corners of the scrolling map');
}

console.log(fails ? `${fails} failures` : 'MACHINE OK');
process.exit(fails ? 1 : 0);
