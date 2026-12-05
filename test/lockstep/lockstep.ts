// Lockstep check of the Super Pac-Man board (src/mappy/board.ts) against MAME 0.289's per-frame reference dumps.
// See README.md here. Run:
//   node test/lockstep/lockstep.ts --roms <dir with the ROM zips> --dumps <ref\dumps> [options]
// The ROM zips are read at run time with the app's own unzip (src/board/zip.ts); nothing derived from them is kept.
import { createMappyBoard, defaultInputs, type MappyBoard, type MappyGame, type MappyInputs, type MappySnapshot }
  from '../../src/mappy/board.ts';
import { unzip, crc32 } from '../../src/board/zip.ts';

// ---- Node built-ins through process.getBuiltinModule, typed here (the repo has no @types/node)
interface Fs {
  readFileSync(p: string, enc?: string): any;
  readdirSync(p: string): string[];
  existsSync(p: string): boolean;
  statSync(p: string): { size: number; isDirectory(): boolean };
  openSync(p: string, flags: string): number;
  readSync(fd: number, buf: Uint8Array, off: number, len: number, pos: number): number;
  closeSync(fd: number): void;
  writeFileSync(p: string, data: string): void;
}
declare const process: {
  argv: string[];
  exit(code: number): never;
  getBuiltinModule(id: string): unknown;
  stdout: { write(s: string): void };
};
const fs = process.getBuiltinModule('node:fs') as Fs;
const NL = String.fromCharCode(10);
const join = (...p: string[]) => p.join('/').replace(/\\/g, '/').replace(/\/+/g, '/');

// ---- arguments
const args = process.argv.slice(2);
function opt(name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
const has = (name: string) => args.includes(name);
const romDir = opt('--roms'), dumpDir = opt('--dumps');
if (!romDir || (!dumpDir && !has('--perf'))) {
  console.log('usage: node test/lockstep/lockstep.ts --roms <dir> --dumps <dir> [--set superpac|superpacm|pacnpal]\n' +
    '         [--scenario <name>] [--frames <n>] [--snapshot-at <n>] [--roundtrip <n>] [--sndlog] [--quiet]' + NL +
    '         [--keep-going]' + NL +
    '         [--trace <from>-<to> --trace-cpu main|sub --trace-out <file>] [--perf <frames> [--repeat <k>]]');
  process.exit(2);
}
const onlySet = opt('--set'), onlyScen = opt('--scenario');
const maxFrames = opt('--frames') ? Number(opt('--frames')) : Infinity;
const snapAt = opt('--snapshot-at') !== undefined ? Number(opt('--snapshot-at')) : -1;
// --roundtrip N: after every N-th frame, save both boards' states as JSON and go on with boards restored from them
const roundTrip = opt('--roundtrip') !== undefined ? Number(opt('--roundtrip')) : 0;
const quiet = has('--quiet'), keepGoing = has('--keep-going'), checkSndlog = has('--sndlog');
// --trace F-G: log every instruction one CPU starts in frames F+1..G (from record F to record G, as MAME's trace
// windows in ref/traces; F = start: from power-on), one line each in the format of ref/traces/README.md without the
// beam columns.
const traceWin = (opt('--trace') ?? '').split('-').map((v) => (v === 'start' ? -1 : Number(v)));
const traceCpu = opt('--trace-cpu') === 'sub' ? 1 : 0;
const traceOut = opt('--trace-out');

// ---- ROM sets: chips by CRC (MAME -listxml), placed in MappyRoms.main (from 0xA000) and .sub
interface SetDef { game: MappyGame; zips: string[]; main: [number, number][]; sub: number }
const SETS: Record<string, SetDef> = {
  superpac: { game: 'superpac', zips: ['superpac.zip'], main: [[0x4bb33d9c, 0x2000], [0x846fbb4a, 0x4000]],
    sub: 0x04445ddb },
  superpacm: { game: 'superpac', zips: ['superpacm.zip', 'superpac.zip'], main: [[0x1a38c30e, 0x2000],
    [0x730e95a9, 0x4000]], sub: 0x04445ddb },
  pacnpal: { game: 'pacnpal', zips: ['pacnpal.zip'], main: [[0xed64a565, 0x0000], [0x15308bcf, 0x2000],
    [0x3cac401c, 0x4000]], sub: 0x330e20de },
};
async function loadRoms(set: string) {
  const def = SETS[set];
  const chips = new Map<number, Uint8Array>();
  for (const z of def.zips) {
    const p = join(romDir!, z);
    if (!fs.existsSync(p)) continue;
    for (const e of await unzip(fs.readFileSync(p) as Uint8Array)) {
      const c = crc32(e.data);
      if (!chips.has(c)) chips.set(c, e.data);
    }
  }
  const get = (crc: number) => {
    const d = chips.get(crc);
    if (!d) throw new Error(`${set}: chip with CRC ${crc.toString(16).padStart(8, '0')} not found in ${def.zips}`);
    return d;
  };
  const main = new Uint8Array(0x6000);
  for (const [crc, at] of def.main) main.set(get(crc), at);
  return { game: def.game, roms: { main, sub: get(def.sub) } };
}

// ---- scenarios (format: ref/lua/dump.lua)
const INPUTS: Record<string, keyof MappyInputs> = {
  COIN1: 'coin1', COIN2: 'coin2', SERVICE1: 'serviceCoin', P1_BUTTON1: 'p1Button', P2_BUTTON1: 'p2Button',
  START1: 'start1', START2: 'start2', P1_UP: 'p1Up', P1_RIGHT: 'p1Right', P1_DOWN: 'p1Down', P1_LEFT: 'p1Left',
  P2_UP: 'p2Up', P2_RIGHT: 'p2Right', P2_DOWN: 'p2Down', P2_LEFT: 'p2Left',
};
interface Ev { frame: number; kind: 'press' | 'release' | 'dip'; name: string; value: number }
function parseScenario(text: string) {
  let frames = 0;
  const events: Ev[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const w = raw.replace(/#.*$/, '').trim().split(/\s+/).filter(Boolean);
    if (w.length === 0) continue;
    if (w[0] === 'frames') frames = Number(w[1]);
    else if (w[0] === 'dip') events.push({ frame: 0, kind: 'dip', name: w[1], value: Number(w[2]) });
    else if (w[0] === 'at') {
      const f = Number(w[1]);
      if (w[2] === 'dip') events.push({ frame: f, kind: 'dip', name: w[3], value: Number(w[4]) });
      else for (const n of w.slice(3)) {
        if (!INPUTS[n]) throw new Error('unknown input ' + n);
        events.push({ frame: f, kind: w[2] as 'press' | 'release', name: n, value: 0 });
      }
    }
  }
  events.sort((a, b) => a.frame - b.frame);           // stable: same-frame events keep their order
  return { frames, events };
}
/** The input state of each frame, folded from the events (frame F holds every event with frame <= F). */
class InputPlayer {
  private i = 0;
  private events: Ev[];
  readonly state: MappyInputs;
  constructor(events: Ev[], game: MappyGame) { this.events = events; this.state = defaultInputs(game); }
  advanceTo(f: number) {
    const s = this.state as unknown as Record<string, boolean | number>;
    while (this.i < this.events.length && this.events[this.i].frame <= f) {
      const e = this.events[this.i++];
      if (e.kind === 'dip') {
        if (e.name === 'DSW0') {
          this.state.cocktail = (e.value & 4) === 0;
          this.state.service = (e.value & 8) === 0;
        } else if (e.name === 'DSW1') this.state.dsw1 = e.value & 0xff;
        else if (e.name === 'DSW2') this.state.dsw2 = e.value & 0xff;
        else throw new Error('unknown dip port ' + e.name);
      } else s[INPUTS[e.name]] = e.kind === 'press';
    }
  }
}
/** MAME's port bytes for a frame's inputs (what the board latches), for the misc.bin port check. */
function portsOf(i: MappyInputs, lockout: boolean): number[] {
  const c1 = i.coin1 && !lockout, c2 = i.coin2 && !lockout;
  return [
    0x0f & ~((c1 ? 1 : 0) | (c2 ? 2 : 0) | (i.serviceCoin ? 8 : 0)),
    0x0f & ~((i.p1Up ? 1 : 0) | (i.p1Right ? 2 : 0) | (i.p1Down ? 4 : 0) | (i.p1Left ? 8 : 0)),
    0x0f & ~((i.p2Up ? 1 : 0) | (i.p2Right ? 2 : 0) | (i.p2Down ? 4 : 0) | (i.p2Left ? 8 : 0)),
    0x0f & ~((i.p1Button ? 1 : 0) | (i.p2Button ? 2 : 0) | (i.start1 ? 4 : 0) | (i.start2 ? 8 : 0)),
    0x03 | (i.cocktail ? 0 : 4) | (i.service ? 0 : 8), i.dsw1 & 0xff, i.dsw2 & 0xff,
  ];
}

// ---- dump files, read one record at a time
class Rec {
  private fd: number;
  readonly buf: Uint8Array;
  readonly count: number;
  readonly size: number;
  constructor(path: string, size: number) {
    this.size = size;
    this.fd = fs.openSync(path, 'r');
    this.buf = new Uint8Array(size);
    this.count = Math.floor(fs.statSync(path).size / size);
  }
  read(n: number): Uint8Array {
    fs.readSync(this.fd, this.buf, 0, this.size, n * this.size);
    return this.buf;
  }
  close() { fs.closeSync(this.fd); }
}
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const i64 = (b: Uint8Array, o: number) => {
  let v = 0;
  for (let k = 7; k >= 0; k--) v = v * 256 + b[o + k];
  return v;                                            // totals stay far below 2^53
};
const hx = (v: number, n = 2) => v.toString(16).toUpperCase().padStart(n, '0');

// ---- the comparison of one record
interface Stats {
  frames: number;
  ramExact: number; unplaced: number;
  regsExact: number; regsWithin: number;
  cycleExact: number;
  sndWrites: number; sndWritesExact: number;
  /** The board without probes made the same sound writes at the same times. */
  sndPlainSame: boolean;
  /** Save-state round trips made, and how many of them caught a CPU inside an instruction. */
  trips: number; tripsInside: number;
  firstFail: string | null;
}
const REGN = ['PC', 'A', 'B', 'X', 'Y', 'U', 'S', 'DP', 'CC'];
function regsOf(b: Uint8Array, o: number): number[] {
  return [u16(b, o), b[o + 2], b[o + 3], u16(b, o + 4), u16(b, o + 6), u16(b, o + 8), u16(b, o + 10), b[o + 12],
    b[o + 13]];
}
function coreRegs(board: MappyBoard, i: 0 | 1): number[] {
  const c = i === 0 ? board.main : board.sub;
  return [c.pc, c.a, c.b, c.x, c.y, c.u, c.s, c.dp, c.cc];
}

/** Checks one CPU's registers against MAME's, which MAME may have dumped in the middle of an instruction: each
 *  register must hold its value from before or after the instruction that ran over MAME's cycle count (S and U may
 *  lie between, while bytes are pushed or pulled; PC may also point into the instruction's bytes). Returns null when
 *  consistent, or a description. Sets exact when every register equals the value after the instruction. */
function checkRegs(board: MappyBoard, i: 0 | 1, mame: number[], mameTotal: number, out: { exact: boolean }) {
  const now = coreRegs(board, i);
  out.exact = now.every((v, k) => v === mame[k]);
  if (out.exact) return null;
  const p = board.probes![i];
  // A CPU held in reset keeps the registers MAME had when it stopped inside its last instruction.
  if (!board.heldInReset(i) && !(mameTotal > p.start && mameTotal <= p.end)) {
    return `MAME's cycle ${mameTotal} is outside the last instruction [${p.start}, ${p.end}): ${diffRegs(now, mame)}`;
  }
  const bad: string[] = [];
  for (let k = 0; k < 9; k++) {
    const m = mame[k], b = p.before[k], a = now[k];
    if (m === b || m === a) continue;
    if (k === 0 && pcBetween(m, b, a)) continue;
    if ((k === 5 || k === 6) && m >= Math.min(a, b) && m <= Math.max(a, b)) continue;   // U, S mid push/pull
    // MAME loads a 16-bit register one byte at a time
    const wide = k === 0 || (k >= 3 && k <= 6);
    if (wide && ((m >> 8) === (b >> 8) || (m >> 8) === (a >> 8)) && ((m & 0xff) === (b & 0xff) || (m & 0xff) === (a & 0xff))) continue;
    bad.push(`${REGN[k]} mame ${hx(m, wide ? 4 : 2)} before ${hx(b, wide ? 4 : 2)} after ${hx(a, wide ? 4 : 2)}`);
  }
  return bad.length ? bad.join(', ') : null;
}
/** MAME's PC inside an instruction: past some of its bytes (before + 1..5), or with one byte of a pulled or loaded
 *  PC (after) and the other of before + 0..5. */
function pcBetween(m: number, b: number, a: number): boolean {
  for (let k = 0; k <= 5; k++) {
    const bk = (b + k) & 0xffff;
    if (m === bk) return true;
    if (((m >> 8) === (bk >> 8) || (m >> 8) === (a >> 8)) && ((m & 0xff) === (bk & 0xff) || (m & 0xff) === (a & 0xff))) {
      return true;
    }
  }
  return false;
}
function diffRegs(ours: number[], mame: number[]) {
  return REGN.map((n, k) => ours[k] === mame[k] ? null : `${n} ours ${hx(ours[k])} mame ${hx(mame[k])}`)
    .filter(Boolean).join(', ');
}

async function runScenario(set: string, dir: string, st: Stats): Promise<boolean> {
  const { game, roms } = await loadRoms(set);
  // A scenario played on patched main ROM bytes (patch.txt: "ADDR=VV,..." in hex, CPU addresses), as MAME played it.
  // For a watchdog reset: move the address of the watchdog write the attract mode makes, and lower a fill byte of the
  // same chip by as much as that change added, so the ROM checksum passes and the game does not stop in its self-test.
  if (fs.existsSync(join(dir, 'patch.txt'))) {
    const text = fs.readFileSync(join(dir, 'patch.txt'), 'utf8') as string;
    for (const m of text.matchAll(/([0-9a-fA-F]{4})=([0-9a-fA-F]{2})/g)) {
      const at = parseInt(m[1], 16);
      if (at < 0xa000) throw new Error(`patch outside the main ROM: ${m[0]}`);
      roms.main[at - 0xa000] = parseInt(m[2], 16);
    }
    if (!quiet) console.log(`  main ROM patched: ${text.trim()}`);
  }
  const scen = parseScenario(fs.readFileSync(join(dir, 'scenario.txt'), 'utf8') as string);
  const files = {
    main: new Rec(join(dir, 'main.bin'), 8192), shared: new Rec(join(dir, 'shared.bin'), 960),
    snd: new Rec(join(dir, 'sndregs.bin'), 64), io: new Rec(join(dir, 'io.bin'), 32),
    cpu: new Rec(join(dir, 'cpu.bin'), 64), misc: new Rec(join(dir, 'misc.bin'), 128),
  };
  const n = Math.min(files.main.count, scen.frames || Infinity, maxFrames);
  let board = createMappyBoard(game, roms, { probe: true });
  // The board as the app runs it (no probes, the core's own run loop): its whole state must stay the same.
  let plain = createMappyBoard(game, roms);
  let plainOk = true;
  let unplacedBefore = 0;                             // unplaced steps of boards left behind by save-state round trips
  let sparePlain: MappyBoard | null = null;           // the app's-path board left behind by the last round trip
  const player = new InputPlayer(scen.events, game);
  const ahead = new InputPlayer(scen.events, game);   // one frame ahead, for MAME's port bytes
  // the sound register write log, per frame: [frame, cpu, offset, value, attoseconds since the frame start]
  const sndOurs: number[][] = [];
  const hook = (off: number, v: number, cycles: number, cpu: number) => {
    sndOurs.push([board.frames, cpu, off, v, cycles * 651041666666]);
  };
  // the same log from the board without probes: the sound driver takes its write times from that path
  const sndPlain: number[][] = [];
  const plainHook = (off: number, v: number, cycles: number, cpu: number) => {
    sndPlain.push([plain.frames, cpu, off, v, cycles * 651041666666]);
  };
  if (checkSndlog) { board.onSoundWrite = hook; plain.onSoundWrite = plainHook; }
  const traceLines: string[] = [];
  let tracing = false, lastTotal = -1, lastPc = -1;
  const h2 = (v: number) => hx(v, 2).toUpperCase(), h4 = (v: number) => hx(v, 4).toUpperCase();
  const attachTrace = (b: MappyBoard) => {
    if (traceWin.length !== 2) return;
    const core = traceCpu === 0 ? b.main : b.sub;
    core.setTrace((pc) => {
      if (!tracing) return;
      const total = b.probes![traceCpu].start;
      // the board runs an instruction again when a read MAME makes later sees a new value: one line for it
      if (total === lastTotal && pc === lastPc) traceLines.pop();
      lastTotal = total;
      lastPc = pc;
      traceLines.push(`I ${traceLines.length} ${total} ${h4(pc)} ${h2(core.a)} ${h2(core.b)} ${h4(core.x)} ` +
        `${h4(core.y)} ${h4(core.u)} ${h4(core.s)} ${h2(core.dp)} ${h2(core.cc)}`);
    });
  };
  attachTrace(board);
  let ok = true;
  const fail = (f: number, msg: string) => {
    if (st.firstFail === null) st.firstFail = `frame ${f}: ${msg}`;
    if (!quiet || st.firstFail === `frame ${f}: ${msg}`) console.log(`  FAIL frame ${f}: ${msg}`);
    ok = false;
  };
  for (let f = 0; f < n; f++) {
    player.advanceTo(f);
    Object.assign(board.inputs, player.state);
    Object.assign(plain.inputs, player.state);
    tracing = traceWin.length === 2 && f > traceWin[0] && f <= traceWin[1];
    board.runFrame();
    plain.runFrame();
    st.frames++;
    if (plainOk && JSON.stringify(plain.snapshot()) !== JSON.stringify(board.snapshot())) {
      plainOk = false;
      fail(f, 'the board without probes is in another state than the board with probes');
    }
    // -- main RAM and shared RAM / sound registers
    const mram = files.main.read(f), shared = files.shared.read(f), sregs = files.snd.read(f);
    const diffs: [number, number, number][] = [];
    for (let a = 0; a < 0x2000; a++) if (board.ram[a] !== mram[a]) diffs.push([a, board.ram[a], mram[a]]);
    for (let a = 0; a < 960; a++) if (board.snd[0x40 + a] !== shared[a]) diffs.push([0x4040 + a, board.snd[0x40 + a], shared[a]]);
    for (let a = 0; a < 64; a++) if (board.snd[a] !== sregs[a]) diffs.push([0x4000 + a, board.snd[a], sregs[a]]);
    if (diffs.length === 0) st.ramExact++;
    else {
      fail(f, `RAM differs (${diffs.length} bytes, address:ours/mame): ` +
        diffs.slice(0, 8).map(([a, o, m]) => `${hx(a, 4)}:${hx(o)}/${hx(m)}`).join(' '));
    }
    // -- I/O chips (a write MAME has not made yet counts as for RAM)
    const iob = files.io.read(f);
    const ioDiffs: [number, number, number][] = [];
    for (let k = 0; k < 32; k++) {
      const ours = board.io[k >> 4].read(k & 15);
      if (ours !== iob[k]) ioDiffs.push([0x4800 + k, ours & 0x0f, iob[k] & 0x0f]);
    }
    if (ioDiffs.length) {
      fail(f, `I/O chip RAM differs (address:ours/mame): ` +
        ioDiffs.map(([a, o, m]) => `${hx(a, 4)}:${hx(o)}/${hx(m)}`).join(' '));
    }
    // -- latch, masks, flip, watchdog, mux, sound enable, chip internals, ports, frame number
    const misc = files.misc.read(f);
    const want: [string, number, number][] = [
      ['latch', board.latch, misc[0]], ['main mask', +board.mainIrqMask, misc[1]], ['sub mask', +board.subIrqMask, misc[2]],
      ['flip', board.flip ? 0xff : 0, misc[3]], ['watchdog', board.watchdog, misc[4]], ['mux', board.mux, misc[5]],
      ['sound enable', +board.soundEnable, misc[6]],
    ];
    for (let c = 0; c < 2; c++) {
      const chip = board.io[c], b = 8 + 12 * c;
      const vals = [+chip.reset, chip.credits, chip.coins[0], chip.coins[1], chip.coinsPerCred[0], chip.credsPerCoin[0],
        chip.coinsPerCred[1], chip.credsPerCoin[1], chip.lastCoins, chip.lastButtons, 0];
      const names = ['reset', 'credits', 'coins0', 'coins1', 'cpc0', 'cpc_0', 'cpc1', 'cpc_1', 'lastcoins', 'lastbuttons', 'in_count'];
      for (let k = 0; k < 11; k++) want.push([`chip ${c + 1} ${names[k]}`, vals[k] & 0xff, misc[b + k]]);
    }
    ahead.advanceTo(f + 1);
    const ports = portsOf(ahead.state, board.coinLockout);
    const pn = ['COINS', 'P1', 'P2', 'BUTTONS', 'DSW0', 'DSW1', 'DSW2'];
    for (let k = 0; k < 7; k++) want.push([`port ${pn[k]} for frame ${f + 1}`, ports[k], misc[116 + k]]);
    want.push(['frame number', f, misc[112] | (misc[113] << 8) | (misc[114] << 16)]);
    for (const [name, o, m] of want) if (o !== m) fail(f, `${name}: ours ${o} mame ${m}`);
    // -- CPUs: total cycles, IRQ line, reset hold, registers
    const cpub = files.cpu.read(f);
    let allExact = true, allWithin = true, cycOk = true;
    for (const i of [0, 1] as const) {
      const o = i * 32, mame = regsOf(cpub, o), mTotal = i64(cpub, o + 14);
      const ours = board.totalCycles(i);
      if (ours !== mTotal) { cycOk = false; fail(f, `${i ? 'sub' : 'main'} total cycles ours ${ours} mame ${mTotal}`); }
      const irq = +(i === 0 ? board.main.irqLine : board.sub.irqLine);
      if (irq !== cpub[o + 22]) fail(f, `${i ? 'sub' : 'main'} IRQ line ours ${irq} mame ${cpub[o + 22]}`);
      const susp = board.heldInReset(i) ? 2 : 0;
      if (susp !== cpub[o + 25]) fail(f, `${i ? 'sub' : 'main'} suspend ours ${susp} mame ${cpub[o + 25]}`);
      const ex = { exact: false };
      const why = checkRegs(board, i, mame, mTotal, ex);
      if (!ex.exact) allExact = false;
      if (why !== null) { allWithin = false; fail(f, `${i ? 'sub' : 'main'} registers: ${why}`); }
    }
    if (allExact) st.regsExact++;
    if (allWithin) st.regsWithin++;
    if (cycOk) st.cycleExact++;
    // -- save state: snapshot both boards here and continue on boards restored from them (a new checked board; for
    // the app's path, a board that has run before)
    if (f === snapAt || (roundTrip > 0 && f % roundTrip === roundTrip - 1)) {
      const snap = board.snapshot();
      const json = JSON.stringify(snap);
      st.trips++;
      if (snap.open[0].length > 0 || snap.open[1].length > 0) st.tripsInside++;
      const fresh = createMappyBoard(game, roms, { probe: true });
      // the app's path restores into a used board: the one left behind by the trip before, when there is one
      const fromPlain = sparePlain ?? createMappyBoard(game, roms);
      let restored = true;
      try {
        fresh.restore(JSON.parse(json) as MappySnapshot);
        fromPlain.restore(JSON.parse(JSON.stringify(plain.snapshot())) as MappySnapshot);
      } catch (e) {
        restored = false;
        fail(f, `the board's own snapshot was rejected: ${(e as Error).message}`);
      }
      if (restored) {
        if (JSON.stringify(fresh.snapshot()) !== json) fail(f, 'snapshot round trip changed the state');
        fresh.onSoundWrite = board.onSoundWrite;
        unplacedBefore += board.probes![0].unplaced + board.probes![1].unplaced;
        board = fresh;
        sparePlain = plain;
        plain = fromPlain;
        if (checkSndlog) plain.onSoundWrite = plainHook;
        attachTrace(board);
        if (!quiet && f === snapAt) {
          console.log(`  frame ${f}: continuing on a board restored from a snapshot (${json.length} bytes)`);
        }
      }
    }
    if (!ok && !keepGoing) break;
  }
  for (const r of Object.values(files)) r.close();
  st.unplaced = unplacedBefore + board.probes![0].unplaced + board.probes![1].unplaced;
  for (const p of board.probes!) if (p.unplaced && !quiet) console.log(`  last unplaced step: ${p.lastUnplaced}`);
  if (traceLines.length) {
    const text = traceLines.join(NL);
    if (traceOut) fs.writeFileSync(traceOut, text + NL);
    else console.log(text);
  }
  if (checkSndlog) {
    st.sndPlainSame = sndPlain.length === sndOurs.length &&
      sndPlain.every((r, k) => r.every((x, j) => x === sndOurs[k][j]));
    if (!st.sndPlainSame) {
      ok = false;
      const msg = 'the board without probes made other sound writes, or at other times, than the board with probes';
      if (st.firstFail === null) st.firstFail = msg;
      console.log(`  FAIL ${msg}`);
    }
    ok = compareSndlog(dir, sndOurs, st, n) && ok;
  }
  return ok;
}

/** The sound register writes of the frames MAME logged, in order, with their time since the frame started. A write
 *  that differs fails at once; the same write at another time fails the scenario too, and the comparison goes on so
 *  that the count of time-exact writes says how many are off. */
function compareSndlog(dir: string, ours: number[][], st: Stats, n: number): boolean {
  const p = join(dir, 'sndlog.txt');
  if (!fs.existsSync(p)) {
    st.firstFail ??= '--sndlog was asked for, and this recording has no sndlog.txt';
    return false;
  }
  const lines = (fs.readFileSync(p, 'utf8') as string).split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
  const mame = lines.map((l) => l.split(/\s+/)).map((w) => [Number(w[0]), w[5] === 'main' ? 0 : 1,
    parseInt(w[7], 16), parseInt(w[8], 16), Number(w[4])]).filter((r) => r[0] < n);
  if (mame.length === 0) return true;
  const from = mame[0][0], to = mame[mame.length - 1][0];
  const mine = ours.filter((r) => r[0] >= from && r[0] <= to);
  let ok = true, shown = 0;
  const len = Math.max(mine.length, mame.length);
  for (let k = 0; k < len; k++) {
    const a = mine[k], b = mame[k];
    st.sndWrites++;
    if (a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]) {
      if (Math.abs(a[4] - b[4]) < 1e6) {
        st.sndWritesExact++;
        continue;
      }
      ok = false;
      const late = `sndlog write #${k} frame ${b[0]}: time ours ${a[4].toFixed(0)} mame ${b[4]} as ` +
        `(${((a[4] - b[4]) / 651041666666).toFixed(2)} cycles)`;
      if (st.firstFail === null) st.firstFail = late;
      if (shown++ < 5) console.log(`  FAIL ${late}`);
      continue;
    }
    ok = false;
    if (st.firstFail === null) st.firstFail = `sndlog write #${k}: ours ${a} mame ${b}`;
    console.log(`  FAIL sndlog write #${k}: ours ${a ? a.slice(0, 4).join(',') : '-'} mame ${b ? b.slice(0, 4).join(',') : '-'}`);
    break;
  }
  return ok;
}

// ---- main
const sets = Object.keys(SETS).filter((s) => !onlySet || s === onlySet);
// --perf N: frames per second of the board as the app runs it (no probes, no comparison), N frames after power-on.
if (opt('--perf') !== undefined) {
  const n = Number(opt('--perf'));
  // --repeat K: each pass on a new board in the same process, as when a player switches games. Many laptop CPUs boost
  // their clock only for the first seconds of a busy process, so the later passes show the speed over a session.
  const repeat = Number(opt('--repeat') ?? 1);
  const f3 = (v: number) => v.toFixed(3);
  for (let r = 0; r < repeat; r++) {
    for (const set of sets) {
      const { game, roms } = await loadRoms(set);
      const board = createMappyBoard(game, roms);
      const times = new Float64Array(n);
      let both = -1;                                     // the first frame after the sub CPU's release
      const t0 = performance.now();
      for (let f = 0; f < n; f++) {
        const a = performance.now();
        board.runFrame();
        times[f] = performance.now() - a;
        if (both < 0 && !board.heldInReset(1)) both = f + 1;
      }
      const ms = performance.now() - t0;
      let line = `${set}${repeat > 1 ? ` (pass ${r + 1})` : ''}: ${n} frames in ${(ms / 1000).toFixed(2)} s: ` +
        `${(n / ms * 1000).toFixed(0)} frames/s, ${f3(ms / n)} ms/frame`;
      if (both >= 0 && both < n) {
        const run = Array.from(times.subarray(both)).sort((x, y) => x - y);
        const mean = run.reduce((s, v) => s + v, 0) / run.length;
        line += `; both CPUs running (frames ${both}-${n - 1}): mean ${f3(mean)}, ` +
          `99th percentile ${f3(run[Math.floor(run.length * 0.99)])}, slowest ${f3(run[run.length - 1])} ms ` +
          `(frame ${both + times.subarray(both).indexOf(run[run.length - 1])})`;
      }
      console.log(line);
    }
  }
  process.exit(0);
}
let allOk = true;
const summary: string[] = [];
for (const set of sets) {
  const setDir = join(dumpDir!, set);
  if (!fs.existsSync(setDir)) continue;
  for (const name of fs.readdirSync(setDir).sort()) {
    if (onlyScen && name !== onlyScen) continue;
    const dir = join(setDir, name);
    if (!fs.existsSync(join(dir, 'misc.bin')) || !fs.existsSync(join(dir, 'scenario.txt'))) continue;
    const st: Stats = { frames: 0, ramExact: 0, unplaced: 0, regsExact: 0, regsWithin: 0, cycleExact: 0,
      sndWrites: 0, sndWritesExact: 0, sndPlainSame: false, trips: 0, tripsInside: 0, firstFail: null };
    const t0 = Date.now();
    if (!quiet) console.log(`${set}/${name}`);
    const ok = await runScenario(set, dir, st);
    allOk = allOk && ok;
    const line = `${ok ? 'PASS' : 'FAIL'} ${set}/${name}: ${st.frames} frames; RAM and I/O exact ${st.ramExact}; ` +
      `cycles exact ${st.cycleExact}; registers exact ${st.regsExact}, ` +
      `within the straddling instruction ${st.regsWithin}; unplaced steps ${st.unplaced}` +
      (st.sndWrites ? `; sound writes ${st.sndWrites}, time-exact ${st.sndWritesExact}` +
        (st.sndPlainSame ? ', the same without probes' : '') : '') +
      (st.trips ? `; save-state round trips ${st.trips} (inside an instruction ${st.tripsInside})` : '') +
      ` (${((Date.now() - t0) / 1000).toFixed(1)} s)` + (st.firstFail ? `\n     first failure: ${st.firstFail}` : '');
    summary.push(line);
    console.log(line);
  }
}
console.log('\n' + summary.join('\n'));
if (!summary.length) {
  // an empty or mistyped --dumps or --scenario must not read as a pass
  console.log(`no recording found under ${dumpDir}${onlyScen ? ` named ${onlyScen}` : ''}`);
  allOk = false;
}
console.log(allOk ? 'LOCKSTEP OK' : 'LOCKSTEP FAILED');
process.exit(allOk ? 0 : 1);
