// The Super Pac-Man board's sound (the Namco 15XX: src/mappy/n15xx-core.ts, src/mappy/sound.ts) against MAME 0.289.
//
//   node test/refcheck/sound.mjs --roms <dir> --dumps <dir> [--dumps <dir> ...] [--only <text>] [--perf]
//                                [--out <file.md>]
//
// --roms   folder of MAME ROM zips. The 15XX waveform PROM (superpac.3m, pap1-3.3m) is found by size and CRC-32 in
//          any zip there (a split clone takes it from its parent's zip). With pacman.zip (and mspacman.zip) there too,
//          the Pac-Man board runs headless for the loudness comparison.
// --dumps  folder of reference dumps: every folder up to two levels down with sndregs.bin, misc.bin and scenario.txt
//          (ref/lua/dump.lua's output) is a scenario. sndlog.txt (every register write with its time) and sound.wav
//          (MAME's -wavwrite, at 192 kHz or 48 kHz) are used when present; a sndlog.txt without the
//          attoseconds_since_vblank column (an older dump) is left out with a line saying so.
// --only   check only the scenarios whose folder name contains one of these comma-separated texts.
// --perf   time the 15XX and the WSG synthesizers through process() and watch the garbage collector (run node with
//          --expose-gc so each timed minute starts from a clean heap).
// --out    also write the report to this file.
//
// What it checks, per scenario:
//  1. Register timing (sndlog.txt): when in the frame the program writes the registers, how often, and how far apart
//     the voices' writes are.
//  2. A literal model of MAME's 15XX at its own 192 kHz, driven by the logged writes at their exact times (from power
//     on, so the log must start at frame 0): equal sample for sample to a 192 kHz WAV; through a model of MAME's
//     default ("lofi") output resampler, against a 48 kHz WAV (close, not sample-exact: MAME's update times are not
//     modelled); and its voice counters against MAME's per record (misc.bin).
//  3. The app's synthesizer (N15xxSynthCore at 48 kHz, fed one frame per record as the board will feed it: with the
//     frame's register write log, and without one, the fallback) against the model driven by the same frames or
//     writes, against the model driven by MAME's exact write times, and against the WAV; pitch on steady notes;
//     loudness, also against the Pac-Man board's WSG.
//
// Exit code 0 when every gate passes (thresholds below). Nothing from the ROMs or dumps is written anywhere but --out
// (numbers only).
//
// Sources: MAME 0.289 src/devices/sound/namco.cpp + namco.h (BSD-3-Clause, Nicola Salmoria, Aaron Giles) for the
// 15XX; src/emu/sound.cpp (BSD-3-Clause, O. Galibert, Aaron Giles) for the stream timing and the WAV writer;
// src/emu/resampler.cpp (BSD-3-Clause, Olivier Galibert) for the lofi resampler model. Behaviour only, no code copied.
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { PerformanceObserver } from 'node:perf_hooks';
import { unzip } from '../../src/board/zip.ts';
import { N15xxSynthCore, N15XX_GAIN } from '../../src/mappy/n15xx-core.ts';
import { n15xxWords, n15xxWrite } from '../../src/mappy/sound.ts';
import { WsgSynthCore, WSG_ENABLED } from '../../src/board/worklet-core.ts';
import { PacMachine } from '../../src/board/machine.ts';
import { buildGamePack, importRomBuffers, isGameReady } from '../../src/board/romset.ts';
import { DEFAULT_SETTINGS } from '../../src/settings.ts';

// ---- arguments ----------------------------------------------------------------------------------------------------
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const opts = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const flag = (name) => args.includes(name);
const ROMS = opt('--roms'), DUMPS = opts('--dumps'), ONLY = opt('--only'), OUT = opt('--out'), PERF = flag('--perf');
if (!ROMS || !DUMPS.length) {
  console.error('usage: node test/refcheck/sound.mjs --roms <dir> --dumps <dir> [--dumps <dir> ...] [--only <text>] '
    + '[--perf] [--out <file.md>]');
  process.exit(2);
}

// ---- constants (MAME 0.289) -----------------------------------------------------------------------------------------
const RATE = 192000;                    // the 15XX stream: 24 kHz clock doubled 3 times
const FRAC = 18;                        // voice counter fraction bits at 192 kHz
const T_AS = 16499999999932416n;        // one video frame in attoseconds (264 lines x 384 pixels at 6.144 MHz)
const FRAME = 3168;                     // 192 kHz samples per frame (16.5 ms)
const CYCLES = 25344;                   // CPU cycles per frame (1.536 MHz)
const OUT_RATE = 48000;                 // the app's rate for the comparisons
const MASTER_GAIN = 0.77;               // src/stream-audio.ts
const PROM_CRC = { superpac: 0xad43688f, superpacm: 0xad43688f, pacnpal: 0x94782db5, pacnpal2: 0x94782db5, pacnchmp: 0x94782db5 };

// Pass thresholds
const GATE = {
  wav192Exact: 1.0,            // fraction of 192 kHz WAV samples the literal model must equal
  wav48Ser: 75,                // dB, model through the lofi resampler model vs a 48 kHz WAV (update times not modelled)
                               // (measured 81-82 dB at updates of 1024)
  counters: 1.0,               // fraction of voice counter checks that must hold
  serFrame: 40,                // dB, app vs the model on the same frames / writes (synthesis and resampling only)
                               // (measured 46-50 dB)
  serTimed: 40,                // dB, app with the write log vs the model on MAME's exact write times
                               // (serFrame's bound: the log's ceil(cycle / 8) is MAME's own sample)
  serWav: 20,                  // dB, app with the write log vs MAME's 192 kHz WAV (adds the AC coupling)
                               // (MAME keeps each waveform's mean, so each volume change is a DC step in MAME only;
                               // measured 29-31 dB)
  lsd50: 1.5,                  // dB, guide only: fallback without a log vs MAME, median third-octave spectrum difference
  levelDb: 0.25,               // |level difference| app vs model, dB
  pitchGap: 0.5,               // cents, |app - MAME| on the same steady notes, same estimator and window
  pitchCents: 5,               // cents, |app - freq x 192000 / 2^23|: the estimator's own error on short notes in a mix
  peak: 1.0,                   // app peak x MASTER_GAIN must stay below
};

const lines = [];
const say = (s = '') => { lines.push(s); console.log(s); };
const failures = [];
const gate = (ok, what) => { if (!ok) failures.push(what); return ok ? 'PASS' : 'FAIL'; };
const db = (x) => (x > 0 ? 10 * Math.log10(x) : -Infinity);
const f1 = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : String(x));
const dbTxt = (x) => (x === Infinity ? 'exact' : `${f1(x)} dB`);
const pct = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : NaN;
const sortNum = (a) => Float64Array.from(a).sort();

// ---- ROMs -------------------------------------------------------------------------------------------------------------
async function loadZips(dir) {
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.zip'));
  const byCrc = new Map();
  const raw = [];
  for (const f of files) {
    const data = readFileSync(join(dir, f));
    raw.push({ name: f, data: new Uint8Array(data) });
    try {
      for (const e of await unzip(new Uint8Array(data), new Set([256]))) byCrc.set(e.crc >>> 0, e.data);
    } catch { /* not a readable zip: skipped */ }
  }
  return { byCrc, raw };
}

// ---- dumps ------------------------------------------------------------------------------------------------------------
function findScenarios(dirs) {
  const out = [];
  const visit = (d, depth) => {
    if (existsSync(join(d, 'sndregs.bin')) && existsSync(join(d, 'misc.bin')) && existsSync(join(d, 'scenario.txt'))) {
      out.push(d);
      return;
    }
    if (depth >= 2) return;
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) visit(p, depth + 1);
    }
  };
  for (const d of dirs) visit(d, 0);
  return out.filter((d) => !ONLY || ONLY.split(',').some((t) => basename(d).includes(t))).sort();
}

function readScenario(dir) {
  const scen = readFileSync(join(dir, 'scenario.txt'), 'utf8');
  const set = /^set\s+(\S+)/m.exec(scen)?.[1];
  const regs = new Uint8Array(readFileSync(join(dir, 'sndregs.bin')));
  const misc = new Uint8Array(readFileSync(join(dir, 'misc.bin')));
  const n = regs.length / 64;
  const enable = new Uint8Array(n);
  for (let r = 0; r < n; r++) enable[r] = misc[r * 128 + 6];
  let log = null, logNote = null;
  if (existsSync(join(dir, 'sndlog.txt'))) {
    const text = readFileSync(join(dir, 'sndlog.txt'), 'utf8').split(/\r?\n/);
    // columns by the header line: frame line pixel cycles_since_vblank attoseconds_since_vblank cpu pc offset data
    const head = (text.find((ln) => ln.startsWith('#')) ?? '').replace(/^#\s*/, '').split(/\s+/);
    const names = { frame: 'frame', line: 'line', cyc: 'cycles_since_vblank', as: 'attoseconds_since_vblank', cpu: 'cpu',
      pc: 'pc', off: 'offset', val: 'data' };
    const c = Object.fromEntries(Object.entries(names).map(([k, name]) => [k, head.indexOf(name)]));
    const missing = Object.entries(c).filter(([, i]) => i < 0).map(([k]) => names[k]);
    if (missing.length) {
      logNote = `sndlog.txt has no ${missing.join(', ')} column (an older dump format): its writes are not used`;
    } else {
      const w = [];
      for (const ln of text) {
        if (!ln || ln[0] === '#') continue;
        const f = ln.split(/\s+/);
        w.push({ frame: +f[c.frame], line: +f[c.line], cyc: +f[c.cyc], as: BigInt(f[c.as]), cpu: f[c.cpu], pc: f[c.pc],
          off: parseInt(f[c.off], 16), val: parseInt(f[c.val], 16) });
      }
      const m = /^soundlog\s+(\d+)\s+(\d+)/m.exec(scen);
      log = { writes: w, from: m ? +m[1] : (w[0]?.frame ?? 0), to: m ? +m[2] : (w.at(-1)?.frame ?? 0) };
    }
  }
  let wav = null;
  if (existsSync(join(dir, 'sound.wav'))) wav = readWav(join(dir, 'sound.wav'));
  return { dir, name: basename(dir), set, regs, misc, n, enable, log, logNote, wav };
}

function readWav(path) {
  const b = readFileSync(path);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`${path}: not a WAV`);
  let p = 12, fmt = null, data = null;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4), size = b.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { ch: b.readUInt16LE(p + 10), rate: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
    if (id === 'data') data = { off: p + 8, size: Math.min(size, b.length - p - 8) };
    p += 8 + size + (size & 1);
  }
  if (!fmt || !data || fmt.bits !== 16) throw new Error(`${path}: need 16-bit PCM`);
  const frames = Math.floor(data.size / (2 * fmt.ch));
  const s = new Int16Array(frames);
  let same = true;
  for (let i = 0; i < frames; i++) {
    const o = data.off + 2 * i * fmt.ch;
    s[i] = b.readInt16LE(o);
    for (let c = 1; c < fmt.ch; c++) if (b.readInt16LE(o + 2 * c) !== s[i]) same = false;
  }
  return { rate: fmt.rate, ch: fmt.ch, same, s };
}

// ---- step 1: register timing --------------------------------------------------------------------------------------------
function timing(sc) {
  const { writes } = sc.log;
  const byFrame = new Map();
  for (const w of writes) {
    if (!byFrame.has(w.frame)) byFrame.set(w.frame, []);
    byFrame.get(w.frame).push(w);
  }
  const first = [], last = [], counts = new Map(), pcs = new Map(), cpus = new Map();
  let twice = 0, twiceDiff = 0;
  const spacing = new Map(), within = new Map();
  const late = [];
  for (const [fr, ws] of byFrame) {
    first.push(ws[0].cyc);
    last.push(ws.at(-1).cyc);
    counts.set(ws.length, (counts.get(ws.length) ?? 0) + 1);
    const seen = new Map();
    for (const w of ws) {
      pcs.set(w.pc, (pcs.get(w.pc) ?? 0) + 1);
      cpus.set(w.cpu, (cpus.get(w.cpu) ?? 0) + 1);
      if (seen.has(w.off)) { twice++; if (seen.get(w.off).val !== w.val) twiceDiff++; }
      seen.set(w.off, w);
    }
    if (ws.length === 32) {
      for (let v = 1; v < 8; v++) {
        const d = seen.get(8 * v + 3)?.cyc - seen.get(8 * (v - 1) + 3)?.cyc;
        if (Number.isFinite(d)) spacing.set(d, (spacing.get(d) ?? 0) + 1);
      }
      for (let v = 0; v < 8; v++) for (const r of [4, 5, 6]) {
        const d = seen.get(8 * v + r)?.cyc - seen.get(8 * v + 3)?.cyc;
        if (Number.isFinite(d)) within.set(`+${r}:${d}`, (within.get(`+${r}:${d}`) ?? 0) + 1);
      }
    }
    late.push([ws[0].cyc, fr, ws.length, ws[0].pc]);
  }
  const fs = sortNum(first), ls = sortNum(last);
  late.sort((a, b) => b[0] - a[0]);
  // the registers at the end of frame n (sndregs record n) are the logged state after the frame's writes
  const reg = new Uint8Array(64);
  let wi = 0, mismatch = 0, checked = 0;
  const sorted = writes;
  for (let r = sc.log.from; r <= Math.min(sc.log.to, sc.n - 1); r++) {
    while (wi < sorted.length && sorted[wi].frame <= r) { reg[sorted[wi].off] = sorted[wi].val; wi++; }
    if (sc.log.from === 0) {
      checked++;
      for (let i = 0; i < 64; i++) if (reg[i] !== sc.regs[r * 64 + i]) { mismatch++; break; }
    }
  }
  const sp = [...spacing].sort((a, b) => b[1] - a[1]);
  const fmtCyc = (c) => `${c} (${f1((c / CYCLES) * 16.5, 2)} ms)`;
  say(`  writes: ${writes.length} in ${byFrame.size} frames; per frame ${[...counts].map(([k, v]) => `${k} writes x ${v}`).join(', ')}; `
    + `cpu ${[...cpus].map(([k, v]) => `${k} ${v}`).join(', ')}; pc ${[...pcs].map(([k, v]) => `${k} ${v}`).join(', ')}`);
  say(`  first write of a frame, CPU cycles after the vblank that starts it (frame = ${CYCLES} = 16.5 ms): `
    + `min ${fmtCyc(fs[0])}, p50 ${fmtCyc(pct(fs, 0.5))}, p95 ${fmtCyc(pct(fs, 0.95))}, p99 ${fmtCyc(pct(fs, 0.99))}, max ${fmtCyc(fs.at(-1))}`);
  say(`  last write: p50 ${fmtCyc(pct(ls, 0.5))}, max ${fmtCyc(ls.at(-1))}; burst length p50 ${pct(sortNum(last.map((l, i) => l - first[i])), 0.5)} cycles`);
  say(`  latest bursts (first-write cycle, frame, writes, pc): ${late.slice(0, 6).map((x) => `${x[0]}@${x[1]}/${x[2]}/${x[3]}`).join(' ')}`);
  say(`  a register written twice in one frame: ${twice} (with a different value: ${twiceDiff})`);
  say(`  voice-to-voice spacing (cycles from 8v+3 to 8(v+1)+3): ${sp.map(([d, c]) => `${d} x ${c}`).join(', ')}`);
  say(`  within a voice (offset:cycles after 8v+3): ${[...within].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, c]) => `${k} x ${c}`).join(', ')}`);
  if (sc.log.from === 0) say(`  sndregs records equal to the logged writes applied up to their frame: ${checked - mismatch} of ${checked}`);
  return { firstP50: pct(fs, 0.5), spacing: sp[0]?.[0], twiceDiff, mismatch };
}

// ---- step 2: the literal model ---------------------------------------------------------------------------------------
/** Waveform table: 256 entries, nibble - 8 (MAME) or nibble - its waveform's mean (AC-coupled, as the app). */
function waveTable(prom, ac) {
  const t = new Float64Array(256);
  for (let w = 0; w < 8; w++) {
    let mean = 8;
    if (ac) { mean = 0; for (let i = 0; i < 32; i++) mean += prom[w * 32 + i] & 15; mean /= 32; }
    for (let i = 0; i < 32; i++) t[w * 32 + i] = (prom[w * 32 + i] & 15) - mean;
  }
  return t;
}

/** MAME's 15XX driven by the logged writes at their times, from power-on: sum of sample * volume per 192 kHz sample.
 *  byCycles: each write takes effect from sample 3168 * frame + ceil(cycles / 8), the time the board's log gives the
 *  app (src/mappy/sound.ts), instead of MAME's floor(t * 192000) + 1 from the exact time. */
function modelTimed(prom, writes, nSamples, ac, byCycles = false, enable = null) {
  const tab = waveTable(prom, ac);
  const out = new Float32Array(nSamples);
  const regs = new Uint8Array(64), freq = new Float64Array(8), vol = new Int32Array(8), ws = new Int32Array(8);
  const cnt = new Float64Array(8);        // uint32 counters kept as numbers
  let pos = 0;
  const renderTo = (end) => {
    end = Math.min(end, nSamples);
    while (pos < end) {
      const stop = Math.min(end, (Math.floor(pos / FRAME) + 1) * FRAME);
      if (enabledAt(enable, pos)) {
        for (let v = 0; v < 8; v++) {
          if (!vol[v]) continue;
          let c = cnt[v];
          const f = freq[v], g = vol[v], base = ws[v] << 5;
          for (let i = pos; i < stop; i++) {
            out[i] += tab[base + ((c >>> FRAC) & 31)] * g;
            c = (c + f) % 4294967296;
          }
          cnt[v] = c;
        }
      }
      pos = stop;
    }
  };
  const order = writes.map((w, i) => [byCycles ? BigInt(w.frame * FRAME + Math.ceil(w.cyc / 8) - 1)
    : (BigInt(w.frame) * T_AS + w.as) * BigInt(RATE) / 1000000000000000000n, i]);
  order.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
  for (const [idx, i] of order) {
    const w = writes[i];
    renderTo(Number(idx) + 1);           // the write's own sample still has the old state
    if (regs[w.off] === w.val) continue;
    regs[w.off] = w.val;
    const v = w.off >> 3, r = w.off & 7;
    if (r === 2) cnt[v] = (cnt[v] % (1 << FRAC)) + (w.val & 31) * (1 << FRAC);
    else if (r === 3) vol[v] = w.val & 15;
    else if (r >= 4 && r <= 6) {
      if (r === 6) ws[v] = (w.val >> 4) & 7;
      freq[v] = regs[v * 8 + 4] + (regs[v * 8 + 5] << 8) + ((regs[v * 8 + 6] & 15) << 16);
    }
  }
  renderTo(nSamples);
  return { out, counters: null };
}

/** Sound enable (latch Q3) for 192 kHz sample k: the record's value for the whole frame, as the app takes it. The log
 *  has no time for the latch write, and MAME applies a change back to its last stream update, so where enable changes
 *  under a sounding voice the switch inside that frame is not known (checkCounters counts those voices apart). */
function enabledAt(enable, k) {
  return !enable || enable[Math.min(enable.length - 1, Math.floor(k / FRAME))] !== 0;
}
/** How many of the samples from..to-1 have sound enabled. */
function enabledSamples(enable, from, to) {
  if (!enable) return Math.max(0, to - from);
  let n = 0;
  for (let k = from; k < to;) {
    const stop = Math.min(to, (Math.floor(k / FRAME) + 1) * FRAME);
    if (enabledAt(enable, k)) n += stop - k;
    k = stop;
  }
  return n;
}

/** The same 15XX driven by one register frame per record, as the app is: record n plays from sample n * 3168, voice v
 *  taking it at(n, v) samples later. Written apart from src/mappy/n15xx-core.ts (integers, no resampler) so the two
 *  can be compared. */
function modelFrames(prom, sc, at, ac) {
  const tab = waveTable(prom, ac);
  const out = new Float32Array(sc.n * FRAME);
  const freq = new Float64Array(8), vol = new Int32Array(8), ws = new Int32Array(8), ph = new Int32Array(8);
  const cnt = new Float64Array(8);
  const play = (v, from, to) => {
    if (!vol[v] || to <= from) return;
    let c = cnt[v];
    const f = freq[v], g = vol[v], base = ws[v] << 5;
    for (let i = from; i < to; i++) { out[i] += tab[base + ((c >>> FRAC) & 31)] * g; c = (c + f) % 4294967296; }
    cnt[v] = c;
  };
  for (let n = 0; n < sc.n; n++) {
    const r = sc.regs.subarray(n * 64, n * 64 + 64), on = sc.enable[n] !== 0, s0 = n * FRAME;
    for (let v = 0; v < 8; v++) {
      const a = at(n, v);
      play(v, s0, s0 + a);
      const p = r[8 * v + 2] & 31;
      if (p !== ph[v]) { ph[v] = p; cnt[v] = (cnt[v] % (1 << FRAC)) + p * (1 << FRAC); }
      vol[v] = on ? r[8 * v + 3] & 15 : 0;
      freq[v] = r[8 * v + 4] + (r[8 * v + 5] << 8) + ((r[8 * v + 6] & 15) << 16);
      ws[v] = (r[8 * v + 6] >> 4) & 7;
      play(v, s0 + a, s0 + FRAME);
    }
  }
  return out;
}

/** MAME's per-record voice counters (misc.bin) against the timed model: a silent voice's counter must be exact, a
 *  sounding one's may lag the record by the samples MAME had not generated yet (an exact multiple of its frequency).
 *  A voice with a volume when sound enable changes moved for a number of samples the log cannot give (enabledAt): its
 *  counter checks are skipped until MAME shows it silent, and then the model takes MAME's counter once (a resync). */
function checkCounters(sc) {
  // rerun the timed model, keeping the counters at each record's time
  const writes = sc.log.writes;
  const order = writes.map((w, i) => [(BigInt(w.frame) * T_AS + w.as) * BigInt(RATE) / 1000000000000000000n, i]);
  order.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
  const regs = new Uint8Array(64), freq = new Float64Array(8), vol = new Int32Array(8), cnt = new Float64Array(8);
  const unsure = new Uint8Array(8);
  let pos = 0, wi = 0, ok = 0, bad = 0, lagMax = 0, skipped = 0, resyncs = 0, edges = 0;
  const advance = (end) => {
    if (end <= pos) return;
    const k = enabledSamples(sc.enable, pos, end);
    for (let v = 0; v < 8; v++) if (vol[v]) cnt[v] = (cnt[v] + freq[v] * k) % 4294967296;
    pos = end;
  };
  for (let n = 0; n < sc.n; n++) {
    if (n > 0 && sc.enable[n] !== sc.enable[n - 1]) {
      // the voices with a volume when the frame starts, and any that get one in the frame
      let any = false;
      for (let v = 0; v < 8; v++) if (vol[v]) { unsure[v] = 1; any = true; }
      for (const w of writes) if (w.frame === n && (w.off & 7) === 3 && (w.val & 15)) { unsure[w.off >> 3] = 1; any = true; }
      if (any) edges++;
    }
    const recIdx = Number(BigInt(n + 1) * T_AS * BigInt(RATE) / 1000000000000000000n);   // samples generated through record n's time
    while (wi < order.length && order[wi][0] < BigInt(recIdx)) {
      const w = writes[order[wi][1]];
      advance(Number(order[wi][0]) + 1);
      wi++;
      if (regs[w.off] === w.val) continue;
      regs[w.off] = w.val;
      const v = w.off >> 3, r = w.off & 7;
      if (r === 2) cnt[v] = (cnt[v] % (1 << FRAC)) + (w.val & 31) * (1 << FRAC);
      else if (r === 3) vol[v] = w.val & 15;
      else if (r >= 4 && r <= 6) freq[v] = regs[v * 8 + 4] + (regs[v * 8 + 5] << 8) + ((regs[v * 8 + 6] & 15) << 16);
    }
    const base = n * 128 + 32;
    for (let v = 0; v < 8; v++) {
      const o = base + v * 10;
      const mc = (sc.misc[o] | (sc.misc[o + 1] << 8) | (sc.misc[o + 2] << 16) | (sc.misc[o + 3] << 24)) >>> 0;
      const mf = (sc.misc[o + 4] | (sc.misc[o + 5] << 8) | (sc.misc[o + 6] << 16) | (sc.misc[o + 7] << 24)) >>> 0;
      const mv = sc.misc[o + 8];
      // the model at the time of MAME's last update: back off up to 20 ms of samples (the sound manager's update period)
      let found = false;
      if (mf !== freq[v] || mv !== vol[v]) { bad++; continue; }
      if (unsure[v]) {
        if (mv === 0) { cnt[v] = mc; unsure[v] = 0; resyncs++; } else skipped++;
        continue;
      }
      const here = (cnt[v] + (vol[v] ? freq[v] * enabledSamples(sc.enable, pos, recIdx) : 0)) % 4294967296;
      if (!vol[v] || !freq[v]) found = here === mc;
      else {
        const diff = ((here - mc) % 4294967296 + 4294967296) % 4294967296;
        const lag = diff / freq[v];
        if (Number.isInteger(lag) && lag <= 3840 + 1) { found = true; lagMax = Math.max(lagMax, lag); }
        else if (freq[v] && (diff + 4294967296 * Math.ceil(lag)) % freq[v] === 0) {
          // wrapped: a lag that crosses 2^32 is fine too
          for (let k = 1; k < 4 && !found; k++) {
            const l2 = (diff + 4294967296 * k) / freq[v];
            if (Number.isInteger(l2) && l2 <= 3841) { found = true; lagMax = Math.max(lagMax, l2); }
          }
        }
      }
      if (found) ok++; else bad++;
    }
  }
  return { ok, bad, lagMax, skipped, resyncs, edges };
}

// The lofi resampler of MAME 0.289's src/emu/resampler.cpp, in float32 as MAME computes it: for a source rate fs above
// the target ft, sums of (1 + fs/ft) source samples averaged, then a 4-point cubic between them; the phase restarts at
// every stream update from the update's first output index.
const F = Math.fround;
const LOFI = (() => {
  const t0 = new Float32Array(0x1001), t1 = new Float32Array(0x1001);
  for (let i = 1; i < 4096; i++) { const p = F(i / 4096); t0[i] = F(F(p - F(F(p * p) * p)) / 6); }
  for (let i = 1; i < 2049; i++) { const p = F(i / 4096); t1[i] = F(p + F(F(F(p * p) - F(F(p * p) * p)) / 2)); }
  for (let i = 2049; i < 4096; i++) t1[i] = F(1.0 + t0[i] + t0[4096 - i] - t1[4096 - i]);
  t0[0] = 0; t0[0x1000] = 0; t1[0] = 0; t1[0x1000] = 1;
  return { t0, t1 };
})();
/** Resample the 15XX stream (src: float32 samples at fs, MAME's values) to ft in updates of `chunk` outputs. */
function lofi(src, fs, ft, nOut, chunk) {
  const divide = fs <= ft ? 1 : 1 + Math.floor(fs / ft);
  const step = Math.floor((fs * 0x1000000) / ft / divide);
  const out = new Int16Array(nOut);
  const { t0, t1 } = LOFI;
  for (let d0 = 0; d0 < nOut; d0 += chunk) {
    const n = Math.min(chunk, nOut - d0);
    const seconds = Math.floor(d0 / ft), dsamp = d0 % ft;
    const ssamp = Math.floor((dsamp * fs * 0x1000) / ft);
    let ssample = Math.floor(ssamp / 4096) + fs * seconds;
    let phase = ssamp & 0xfff;
    if (divide > 1) {
      const delta = ssample % divide;
      phase = Math.floor((phase | (delta << 12)) / divide);
      ssample -= delta;
    }
    ssample -= 4 * divide;
    let p = ssample;
    const read = () => {
      let sm = 0;
      for (let i = 0; i < divide; i++) { sm = F(sm + (p >= 0 && p < src.length ? src[p] : 0)); p++; }
      return F(sm / divide);
    };
    phase *= 4096;
    let s0 = read(), s1 = read(), s2 = read(), s3 = read();
    for (let j = 0; j < n; j++) {
      const c = Math.floor(phase / 4096);
      let x = F(F(-s0) * t0[0x1000 - c]);
      x = F(x + F(s1 * t1[0x1000 - c]));
      x = F(x + F(s2 * t1[c]));
      x = F(x - F(s3 * t0[c]));
      const y = Math.trunc(F(x * 32768));
      out[d0 + j] = Math.max(-32768, Math.min(32767, y));
      phase += step;
      if (phase >= 0x1000000) { phase -= 0x1000000; s0 = s1; s1 = s2; s2 = s3; s3 = read(); }
    }
  }
  return out;
}

// ---- step 3: the app, compared window by window in the frequency domain -----------------------------------------------
function makeFft(n) {
  const levels = Math.round(Math.log2(n));
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b); rev[i] = r; }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  const re = new Float64Array(n), im = new Float64Array(n);
  const hann = new Float64Array(n);
  for (let i = 0; i < n; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  /** Hann-windowed spectrum of x[start .. start+n) * scale (zeros outside x). */
  const spectrum = (x, start, scale) => {
    for (let i = 0; i < n; i++) {
      const k = start + i;
      re[rev[i]] = k >= 0 && k < x.length ? x[k] * scale * hann[i] : 0;
      im[i] = 0;
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size >> 1, st = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += st) {
          const a = i + j, b = a + half;
          const tr = re[b] * cos[k] + im[b] * sin[k], ti = im[b] * cos[k] - re[b] * sin[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    }
    return { re, im };
  };
  return spectrum;
}

const L = 4096;                              // app window at 48 kHz (85 ms); 4 L at 192 kHz
const K_LO = 2, K16 = Math.floor((16000 * L) / OUT_RATE), K20 = Math.floor((20000 * L) / OUT_RATE);
/** Third-octave band edges (bins) from 100 Hz to 16 kHz. */
const BANDS = Array.from({ length: 23 }, (_, i) => Math.round((100 * 2 ** (i / 3) * L) / OUT_RATE)).filter((k) => k <= K16);

/** Accumulates one comparison: a (the app or a model) against b (the reference), per bin and per window. */
class Compare {
  constructor(name, tau) {
    this.name = name;
    this.tau = tau;                          // a(t) = b(t + tau), tau in 192 kHz samples
    this.cr = new Float64Array(K20 + 1); this.ci = new Float64Array(K20 + 1);
    this.pa = new Float64Array(K20 + 1); this.pb = new Float64Array(K20 + 1);
    this.win = [];
    this.lsd = [];
    this.lvl = [];
  }
  add(A, B) {
    let s16 = 0, e16 = 0;
    // phase-blind: third-octave band powers from 100 Hz to 16 kHz
    const pa = new Float64Array(BANDS.length - 1), pb = new Float64Array(BANDS.length - 1);
    for (let b = 0; b + 1 < BANDS.length; b++) {
      for (let k = BANDS[b]; k < BANDS[b + 1]; k++) {
        pa[b] += A.re[k] * A.re[k] + A.im[k] * A.im[k];
        pb[b] += B.re[k] * B.re[k] + B.im[k] * B.im[k];
      }
    }
    const top = Math.max(...pb);
    let d2 = 0, nb = 0, ta = 0, tb = 0;
    for (let b = 0; b < pb.length; b++) {
      ta += pa[b]; tb += pb[b];
      if (pb[b] < top * 1e-3) continue;           // bands 30 dB below the window's loudest band are left out
      d2 += db(pa[b] / pb[b]) ** 2; nb++;
    }
    this.lsd.push(Math.sqrt(d2 / Math.max(1, nb)));
    this.lvl.push(Math.abs(db(ta / tb)));
    for (let k = K_LO; k <= K20; k++) {
      const w = (2 * Math.PI * k * this.tau) / (4 * L);
      const c = Math.cos(w), s = Math.sin(w);
      const br = B.re[k] * c - B.im[k] * s, bi = B.re[k] * s + B.im[k] * c;   // B * e^{j w tau}
      const ar = A.re[k], ai = A.im[k];
      this.cr[k] += ar * br + ai * bi; this.ci[k] += ai * br - ar * bi;
      this.pa[k] += ar * ar + ai * ai; this.pb[k] += br * br + bi * bi;
      if (k <= K16) { s16 += br * br + bi * bi; e16 += (ar - br) ** 2 + (ai - bi) ** 2; }
    }
    this.win.push([s16, e16]);
  }
  /** SER, level difference and correlation over bins K_LO..kMax, with an extra delay `extra` (192 kHz samples). */
  result(kMax = K16, extra = 0) {
    let sa = 0, sb = 0, cre = 0;
    for (let k = K_LO; k <= kMax; k++) {
      const w = (2 * Math.PI * k * extra) / (4 * L);
      cre += this.cr[k] * Math.cos(w) + this.ci[k] * Math.sin(w);
      sa += this.pa[k]; sb += this.pb[k];
    }
    const ser = db(sb / Math.max(1e-300, sa + sb - 2 * cre));
    const per = sortNum(this.win.filter(([s]) => s > 0).map(([s, e]) => db(s / Math.max(1e-300, e))));
    const lsd = sortNum(this.lsd), lvl = sortNum(this.lvl);
    return {
      ser, level: db(sa / sb), corr: cre / Math.sqrt(sa * sb), p5: pct(per, 0.05), p50: pct(per, 0.5),
      lsd50: pct(lsd, 0.5), lsd95: pct(lsd, 0.95), lvl50: pct(lvl, 0.5), lvl95: pct(lvl, 0.95),
    };
  }
  /** The extra delay (192 kHz samples) that maximizes the correlation over bins up to 16 kHz. */
  bestDelay() {
    let best = 0, bestV = -Infinity;
    for (let d = -6; d <= 6.0001; d += 0.01) {
      let v = 0;
      for (let k = K_LO; k <= K16; k++) {
        const w = (2 * Math.PI * k * d) / (4 * L);
        v += this.cr[k] * Math.cos(w) + this.ci[k] * Math.sin(w);
      }
      if (v > bestV) { bestV = v; best = d; }
    }
    return best;
  }
}

/** The app: N15xxSynthCore at OUT_RATE fed record n's registers (packed by src/mappy/sound.ts) as its frame n. */
function appRender(sc, waves, logs = null, rate = OUT_RATE, rawRate = 96000) {
  const core = new N15xxSynthCore(rate, 4, 9, waves, { rawRate });
  const parts = [];
  let total = 0;
  for (let n = 0; n < sc.n; n++) {
    const p = core.renderFrame(n15xxWords(sc.regs.subarray(n * 64, n * 64 + 64), sc.enable[n] !== 0, logs ? logs[n] ?? null : null));
    parts.push(p);
    total += p.length;
  }
  const out = new Float32Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** The constant delay (192 kHz samples) that best lines b up with a: a[i] ~ b[i + d], from a sparse correlation. */
function bestLag(a, b, from, to, stride = 7) {
  let best = 0, bestV = -Infinity;
  for (let d = from; d <= to; d++) {
    let v = 0;
    for (let i = 0; i + d < b.length && i < a.length; i += stride) if (i + d >= 0) v += a[i] * b[i + d];
    if (v > bestV) { bestV = v; best = d; }
  }
  return best;
}

/** Fundamental frequency near f0 in x[from, to) sampled at `rate`: the f that maximizes the summed power of its first
 *  harmonics (Goertzel, Hann window), searched on a fine grid. */
function fundamental(x, rate, from, to, f0) {
  const n = to - from;
  const hann = new Float64Array(n);
  for (let i = 0; i < n; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n);
  const power = (f) => {
    let p = 0;
    for (let h = 1; h <= 3 && h * f < 0.45 * rate; h++) {
      const w = (2 * Math.PI * h * f) / rate, c = 2 * Math.cos(w);
      let s1 = 0, s2 = 0;
      for (let i = 0; i < n; i++) { const s0 = x[from + i] * hann[i] + c * s1 - s2; s2 = s1; s1 = s0; }
      p += s1 * s1 + s2 * s2 - c * s1 * s2;
    }
    return p;
  };
  let lo = f0 * 0.97, hi = f0 * 1.03, best = f0;
  for (let pass = 0; pass < 3; pass++) {
    let bp = -1;
    const steps = 40;
    for (let s = 0; s <= steps; s++) {
      const f = lo + ((hi - lo) * s) / steps, p = power(f);
      if (p > bp) { bp = p; best = f; }
    }
    const span = (hi - lo) / steps;
    lo = best - span; hi = best + span;
  }
  return best;
}
const cents = (f, ref) => 1200 * Math.log2(f / ref);

/** Loudness: RMS of each 100 ms window that is not near silence, and the peak. */
function loudness(y, rate) {
  const w = Math.round(rate / 10), rms = [];
  let peak = 0;
  for (let i = 0; i + w <= y.length; i += w) {
    let s = 0;
    for (let j = i; j < i + w; j++) { s += y[j] * y[j]; peak = Math.max(peak, Math.abs(y[j])); }
    const r = Math.sqrt(s / w);
    if (r > 1e-3) rms.push(r);
  }
  const s = sortNum(rms);
  return { windows: s.length, p50: pct(s, 0.5), p90: pct(s, 0.9), max: s.at(-1) ?? 0, peak };
}
const dbfs = (x) => `${f1(20 * Math.log10(x), 1)} dBFS`;

// ---- the Pac-Man board, for loudness --------------------------------------------------------------------------------
async function pacmanLoudness(raw) {
  const pool = {};
  await importRomBuffers(pool, raw.filter((r) => /pac|ms/i.test(r.name)).map((r) => ({ name: r.name, data: r.data })));
  const out = {};
  for (const kind of ['pacman', 'mspac']) {
    if (!isGameReady(kind, pool)) continue;
    const pack = buildGamePack(kind, pool);
    const m = new PacMachine({ ...DEFAULT_SETTINGS }, pack);
    m.powerOn(false);
    const frames = [];
    let boot = -1, played = false;
    const dirs = [1, 0, 3, 2];
    for (let f = 0; f < 12000; f++) {
      if (m.booted && boot < 0) boot = f;
      if (boot >= 0) {
        const t = f - boot;
        if (t === 30) m.coin();
        if (t === 90) m.pressStart(1);
        if (t > 300) m.dir = dirs[Math.floor(t / 37) % 4];
      }
      m.frame();
      frames.push(m.soundFrame().regs);
      if (m.inGame) played = true;
      if (played && !m.inGame && boot >= 0 && f - boot > 400) break;
    }
    const core = new WsgSynthCore(OUT_RATE, 4, 9, pack.waves);
    const parts = frames.map((fr) => core.renderFrame(fr));
    const y = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0;
    for (const p of parts) { y.set(p, o); o += p.length; }
    out[kind] = { frames: frames.length, ...loudness(y, OUT_RATE) };
  }
  return out;
}

// ---- performance -----------------------------------------------------------------------------------------------------
function perf(sc, waves, logs, pacFrames, pacWaves) {
  const run = (name, makeCore, frames) => {
    const core = makeCore();
    const block = new Float32Array(128);
    let fi = 0;
    const feed = () => { while (core.queued < 6) { core.pushFrame(frames[fi]); fi = (fi + 1) % frames.length; } };
    for (let i = 0; i < 20000; i++) { feed(); core.process(block); }       // warm up the JIT
    globalThis.gc?.();                                                     // the checks' garbage, not this run's
    const gcs = [];
    const obs = new PerformanceObserver((list) => { for (const e of list.getEntries()) gcs.push(e); });
    obs.observe({ entryTypes: ['gc'] });
    const quanta = Math.round((60 * OUT_RATE) / 128);                      // one minute of audio
    const heap0 = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    for (let i = 0; i < quanta; i++) { feed(); core.process(block); }
    const ms = performance.now() - t0;
    const heap1 = process.memoryUsage().heapUsed;
    return new Promise((res) => setTimeout(() => {
      obs.disconnect();
      say(`  ${name}: ${f1(ms / 60, 2)} ms per second of audio (${f1((ms / 60) / 10, 2)} % of one core); `
        + `garbage collections during the minute: ${gcs.length}; heap change ${f1((heap1 - heap0) / 1024, 1)} KB`);
      res();
    }, 50));
  };
  const words = [];
  for (let n = 0; n < sc.n; n++) words.push(n15xxWords(sc.regs.subarray(n * 64, n * 64 + 64), sc.enable[n] !== 0, logs?.[n] ?? null));
  const loudWords = words.filter((w) => w[0] & 1 && w.subarray(1, 9).some((x) => (x >>> 23) & 15));
  return (async () => {
    await run(`15XX, ${sc.name} frames with sound and their write logs (${loudWords.length})`, () => new N15xxSynthCore(OUT_RATE, 4, 9, waves), loudWords);
    const all8 = new Uint32Array(9);
    all8[0] = 1;
    for (let v = 0; v < 8; v++) all8[1 + v] = ((1000 + 977 * v) | (v << 20) | (15 << 23)) >>> 0;
    await run('15XX, all 8 voices sounding', () => new N15xxSynthCore(OUT_RATE, 4, 9, waves), [all8]);
    await run('15XX at raw 192 kHz, all 8 voices', () => new N15xxSynthCore(OUT_RATE, 4, 9, waves, { rawRate: 192000 }), [all8]);
    if (pacFrames) {
      // sound enabled at the frame's end and a voice with a volume: registers 0x15, 0x1A and 0x1F, in word 3 bits
      // 20-23 and word 4 bits 8-11 and 28-31 (src/board/worklet-core.ts: WsgFrame)
      const loud = pacFrames.filter((f) => (f[0] & WSG_ENABLED) !== 0 &&
        (((f[3] >>> 20) & 15) | ((f[4] >>> 8) & 15) | ((f[4] >>> 28) & 15)) !== 0);
      await run(`WSG, Pac-Man frames with sound (${loud.length})`, () => new WsgSynthCore(OUT_RATE, 4, 9, pacWaves), loud);
    }
  })();
}

// ---- main ----------------------------------------------------------------------------------------------------------------
const { byCrc, raw } = await loadZips(ROMS);
const scenarios = findScenarios(DUMPS);
if (!scenarios.length) { console.error('no scenarios found'); process.exit(2); }
say('# 15XX sound against MAME 0.289');
say();
say(`app: N15xxSynthCore at ${OUT_RATE} Hz, raw 96 kHz, N15XX_GAIN ${N15XX_GAIN}`);
const summary = [];
const fft48 = makeFft(L), fft192 = makeFft(4 * L);
const copy = (s) => ({ re: Float64Array.from(s.re), im: Float64Array.from(s.im) });
let perfDone = false;

for (const dir of scenarios) {
  const sc = readScenario(dir);
  const crc = PROM_CRC[sc.set];
  const prom = crc !== undefined ? byCrc.get(crc) : undefined;
  say();
  say(`## ${sc.name} (${sc.set}, ${sc.n} records${sc.log ? `, sndlog frames ${sc.log.from}-${sc.log.to}` : ''}`
    + `${sc.wav ? `, WAV ${sc.wav.rate} Hz` : ''})`);
  if (sc.logNote) say(`  ${sc.logNote}`);
  if (!prom) { say(`  no waveform PROM (CRC ${crc?.toString(16)}) in ${ROMS}: skipped`); failures.push(`${sc.name}: PROM missing`); continue; }
  const waves = Array.from({ length: 8 }, (_, w) => Array.from(prom.subarray(w * 32, w * 32 + 32), (b) => b & 15));
  const row = { name: sc.name };

  // 1. timing
  if (sc.log) {
    say('### 1. register timing');
    row.timing = timing(sc);
  }

  // 2. exactness of the literal model
  const fullLog = sc.log && sc.log.from === 0 && sc.log.to >= sc.n - 1;
  let timedAC = null;
  if (fullLog) {
    say('### 2. literal model vs MAME');
    const nS = sc.n * FRAME + FRAME;
    const timed = modelTimed(prom, sc.log.writes, nS, false, false, sc.enable).out;
    let enableViolations = 0;
    { const vol = new Int32Array(8); for (const w of sc.log.writes) if ((w.off & 7) === 3) { vol[w.off >> 3] = w.val & 15; if (vol[w.off >> 3] && !sc.enable[Math.min(w.frame, sc.n - 1)]) enableViolations++; } }
    say(`  non-zero volume written while sound is disabled: ${enableViolations}`);
    if (sc.wav && sc.wav.rate === RATE) {
      const n = Math.min(sc.wav.s.length, nS);
      let eq = 0, firstBad = -1;
      for (let i = 0; i < n; i++) { if (sc.wav.s[i] === timed[i] * 32) eq++; else if (firstBad < 0) firstBad = i; }
      row.wav192 = eq / n;
      say(`  192 kHz WAV (${sc.wav.ch} ch, channels equal: ${sc.wav.same}): ${eq} of ${n} samples equal to the model x 32`
        + `${firstBad >= 0 ? `; first difference at ${firstBad}` : ''} -> ${gate(eq / n >= GATE.wav192Exact, `${sc.name}: WAV192 exact`)}`);
    }
    if (sc.wav && sc.wav.rate === 48000) {
      const src = new Float32Array(nS);
      for (let i = 0; i < nS; i++) src[i] = timed[i] / 1024;          // MAME's float sample
      const n = sc.wav.s.length;
      let best = null;
      for (const chunk of [960, 800, 1024, 480, 4800, 48000]) {
        const y = lofi(src, RATE, 48000, n, chunk);
        let eq = 0, maxd = 0, se = 0, ss = 0;
        for (let i = 0; i < n; i++) {
          const d = y[i] - sc.wav.s[i];
          if (d === 0) eq++;
          maxd = Math.max(maxd, Math.abs(d)); se += d * d; ss += sc.wav.s[i] * sc.wav.s[i];
        }
        const ser = se === 0 ? Infinity : db(ss / se);            // no error at all (a silent WAV too) is exact
        say(`  48 kHz WAV through the lofi resampler model, updates of ${chunk} samples: ${eq} of ${n} equal, `
          + `max |diff| ${maxd}, signal/error ${dbTxt(ser)}`);
        if (!best || eq > best.eq) best = { chunk, eq, maxd, ser };
        if (eq === n) break;
      }
      row.wav48 = best;
      // Not sample-exact: the resampler restarts its phase at each of MAME's stream updates, which fall at register
      // writes and timer ticks this model does not follow, so it uses constant update lengths and gates on signal/error.
      say(`  best: updates of ${best.chunk}: ${best.eq} of ${n} equal, max |diff| ${best.maxd}, signal/error ${dbTxt(best.ser)} -> `
        + `${gate(best.ser >= GATE.wav48Ser, `${sc.name}: WAV48 lofi model`)} (at least ${GATE.wav48Ser} dB)`);
    }
    const cc = checkCounters(sc);
    row.counters = cc;
    say(`  MAME's voice counters per record (misc.bin): ${cc.ok} of ${cc.ok + cc.bad} as the model has them `
      + `(sounding voices lag by up to ${cc.lagMax} samples, MAME's stream not yet updated) -> `
      + `${gate(cc.bad === 0, `${sc.name}: counters`)}`);
    if (cc.edges) {
      say(`    sound enable changed under a sounding voice ${cc.edges} time(s): the log has no time for the latch write, `
        + `so the model switches at the frame start, as the app does; ${cc.skipped} counter checks of those voices `
        + `skipped until MAME showed them silent, then ${cc.resyncs} resync(s) to MAME's counter`);
    }
    timedAC = modelTimed(prom, sc.log.writes, nS, true, false, sc.enable).out;
  }

  // 3. the app
  say('### 3. the app');
  // the board's write log, as src/mappy/sound.ts takes it: per frame, (cycles since the vblank, register, value)
  let logs = null;
  if (sc.log) {
    logs = new Array(sc.n).fill(null);
    for (let n = Math.max(0, sc.log.from); n <= Math.min(sc.log.to, sc.n - 1); n++) logs[n] = [];
    for (const w of sc.log.writes) if (w.frame < sc.n && logs[w.frame]) logs[w.frame].push(n15xxWrite(w.cyc, w.off, w.val));
  }
  const appScale = 1024 / N15XX_GAIN;                                   // app output -> MAME's sum units
  const appLog = logs ? appRender(sc, waves, logs) : null;
  const appFrame = appRender(sc, waves, null);
  const frameAC = modelFrames(prom, sc, () => 0, true);
  let logAC = null;
  if (timedAC) {
    logAC = modelTimed(prom, sc.log.writes, sc.n * FRAME + FRAME, true, true, sc.enable).out;
    let eq = 0, maxd = 0;
    for (let i = 0; i < timedAC.length; i++) {
      const d = Math.abs(logAC[i] - timedAC[i]);
      if (d === 0) eq++;
      maxd = Math.max(maxd, d);
    }
    say(`  writes at ceil(cycles / 8), as the board's log gives them, vs at MAME's exact times: ${eq} of ${timedAC.length} `
      + `192 kHz samples equal (largest difference ${maxd} of 960)`);
  }
  const wav192 = sc.wav?.rate === RATE ? sc.wav.s : null;
  const wav48 = sc.wav?.rate === 48000 ? sc.wav.s : null;
  let L48 = 0;
  const main = appLog ?? appFrame;
  if (wav48) {
    const appU = new Float32Array(main.length);
    for (let i = 0; i < main.length; i++) appU[i] = main[i] * appScale * 32;
    L48 = bestLag(appU, wav48, -8, 24, 3);
  }
  const tauApp = 0.5;                                                   // the app's 96 kHz raw samples average 192 kHz pairs
  const cmp = {
    appLog: new Compare('app with the write log vs the model on the same writes', tauApp),
    appTimed: new Compare('app with the write log vs the timed model (MAME, AC-coupled)', tauApp),
    appWav192: new Compare('app with the write log vs MAME 192 kHz WAV', tauApp),
    appFrame: new Compare('app without a log vs the model on the same frames', tauApp),
    frameTimed: new Compare('app without a log vs the timed model (phase-blind figures apply)', tauApp),
    appWav48: new Compare(`app${appLog ? ' with the write log' : ''} vs MAME 48 kHz WAV`, 0),
  };
  const windows = Math.floor(main.length / L);
  let active = 0;
  for (let w = 0; w < windows; w++) {
    const J = w * L, I = 4 * J;
    // active: the frame model has some sound in the window
    let e = 0;
    for (let i = I; i < I + 4 * L && i < frameAC.length; i += 4) e += frameAC[i] * frameAC[i];
    if (Math.sqrt(e / L) < 2) continue;
    active++;
    const Af = copy(fft48(appFrame, J, appScale));
    cmp.appFrame.add(Af, copy(fft192(frameAC, I, 0.25)));
    const A = appLog ? copy(fft48(appLog, J, appScale)) : Af;
    if (timedAC) {
      const Bt = copy(fft192(timedAC, I, 0.25));
      cmp.appTimed.add(A, Bt);
      cmp.frameTimed.add(Af, Bt);
      cmp.appLog.add(A, copy(fft192(logAC, I, 0.25)));
      if (wav192) cmp.appWav192.add(A, copy(fft192(wav192, I, 0.25 / 32)));
    }
    if (wav48) cmp.appWav48.add(A, copy(fft48(wav48, J + L48, 1 / 32)));
  }
  say(`  ${active} of ${windows} windows of ${L} samples (85 ms) have sound; compared from ${f1((K_LO * OUT_RATE) / L)} Hz to 16 kHz `
    + `(and to 20 kHz), with the app's own delay of ${tauApp} samples at 192 kHz taken out`);
  const show = (c, gateDb) => {
    if (!c.win.length) return null;
    const r = c.result(), r20 = c.result(K20), d = c.bestDelay();
    say(`  ${c.name}: signal/error ${f1(r.ser)} dB (to 20 kHz ${f1(r20.ser)} dB; per window p5 ${f1(r.p5)} / p50 ${f1(r.p50)} dB), `
      + `level ${r.level >= 0 ? '+' : ''}${f1(r.level, 3)} dB, correlation ${r.corr.toFixed(5)}, best extra delay ${f1(d, 2)} samples; `
      + `phase-blind: third-octave spectrum difference p50 ${f1(r.lsd50, 2)} / p95 ${f1(r.lsd95, 2)} dB, window level p50 ${f1(r.lvl50, 2)} / p95 ${f1(r.lvl95, 2)} dB`
      + (gateDb !== undefined ? ` -> ${gate(r.ser >= gateDb && Math.abs(r.level) <= GATE.levelDb, `${sc.name}: ${c.name}`)}` : ''));
    return r;
  };
  row.appFrame = show(cmp.appFrame, GATE.serFrame);
  if (timedAC) {
    row.appLog = show(cmp.appLog, GATE.serFrame);
    row.appTimed = show(cmp.appTimed, GATE.serTimed);
    if (wav192) row.appWav192 = show(cmp.appWav192, GATE.serWav);
    row.frameTimed = show(cmp.frameTimed);
    if (row.frameTimed) {
      // The spectrum figure is reported, not gated: voices start each frame at other phases than MAME's, and voices in
      // unison or an octave apart then add or cancel differently, which no synthesizer fed only the end-of-frame
      // registers can avoid (the app on those same frames is gated above). Loudness must still hold.
      say(`    -> the fallback without a log: level ${gate(Math.abs(row.frameTimed.level) <= GATE.levelDb,
        `${sc.name}: fallback level`)} (within ${GATE.levelDb} dB); third-octave p50 ${f1(row.frameTimed.lsd50, 2)} dB `
        + `(reported: ${row.frameTimed.lsd50 <= GATE.lsd50 ? 'within' : 'above'} the ${GATE.lsd50} dB guide)`);
    }
  }
  if (wav48) {
    const c = cmp.appWav48, d = c.bestDelay(), r = c.result(K16, d);
    say(`  ${c.name} (lag ${L48} samples at 48 kHz, best extra delay ${f1(d, 2)} samples at 192 kHz): signal/error ${f1(r.ser)} dB, `
      + `level ${r.level >= 0 ? '+' : ''}${f1(r.level, 3)} dB, correlation ${r.corr.toFixed(5)}; phase-blind p50 ${f1(r.lsd50, 2)} / p95 ${f1(r.lsd95, 2)} dB `
      + `(MAME's lofi resampler colours this one)`);
    row.appWav48 = r;
  }
  const app = main;

  // pitch on steady notes: a voice holding its frequency and waveform (volume may change) for 6+ records, with no
  // other sounding voice putting one of its first 3 harmonics within 6% of one of the note's first 3
  const regOf = (r, v) => {
    const b = r * 64 + 8 * v;
    return { vol: sc.regs[b + 3] & 15, freq: sc.regs[b + 4] | (sc.regs[b + 5] << 8) | ((sc.regs[b + 6] & 15) << 16), wave: (sc.regs[b + 6] >> 4) & 7 };
  };
  const clear = (r, v, f) => {
    for (let o = 0; o < 8; o++) {
      if (o === v) continue;
      const x = regOf(r, o);
      if (!x.vol || !x.freq) continue;
      for (let h = 1; h <= 3; h++) for (let g = 1; g <= 3; g++) if (Math.abs(h * f - g * x.freq) < 0.06 * h * f) return false;
    }
    return true;
  };
  const notes = [];
  for (let v = 0; v < 8; v++) {
    for (let n = 0; n < sc.n;) {
      const x = regOf(n, v);
      let e = n + 1;
      if (sc.enable[n] && x.vol && x.freq && clear(n, v, x.freq)) {
        while (e < sc.n && sc.enable[e]) {
          const y = regOf(e, v);
          if (!y.vol || y.freq !== x.freq || y.wave !== x.wave || !clear(e, v, x.freq)) break;
          e++;
        }
        if (e - n >= 6) notes.push({ from: n, to: e, v, freq: x.freq, wave: x.wave });
      }
      n = e;
    }
  }
  notes.sort((p, q) => p.from - q.from);
  const pick = notes.filter((_, i) => i % Math.max(1, Math.ceil(notes.length / 30)) === 0);
  // MAME's side: the timed model (equal to the 192 kHz WAV, step 2) without its DC, which biases low notes; else the WAV
  const mame = timedAC ?? wav192;
  let worstApp = 0, worstMame = 0, worstGap = 0;
  const rows = [];
  for (const nt of pick) {
    const f0 = (nt.freq * RATE) / 2 ** 23;
    const a = (nt.from + 1) * 792, b = Math.min((nt.to - 1) * 792, a + 8192);
    if (b - a < 2000) continue;
    const fa = fundamental(app, OUT_RATE, a, b, f0);
    worstApp = Math.max(worstApp, Math.abs(cents(fa, f0)));
    let fm = NaN;
    if (mame) {
      fm = fundamental(mame, RATE, 4 * a, 4 * b, f0);
      worstMame = Math.max(worstMame, Math.abs(cents(fm, f0)));
      worstGap = Math.max(worstGap, Math.abs(cents(fa, fm)));
    }
    rows.push({ err: Math.abs(cents(fa, f0)), text: `${nt.from}-${nt.to - 1} v${nt.v} wave ${nt.wave} freq ${nt.freq}: ${f1(f0, 2)} Hz; app ${f1(cents(fa, f0), 2)} c`
      + `${mame ? `, MAME ${f1(cents(fm, f0), 2)} c` : ''}` });
  }
  if (rows.length) {
    say(`  pitch on ${rows.length} steady notes (of ${notes.length}), cents from freq x 192000 / 2^23: app worst ${f1(worstApp, 2)}`
      + `${mame ? `, MAME worst ${f1(worstMame, 2)}, app vs MAME worst ${f1(worstGap, 2)}` : ''} -> `
      + `${gate(worstApp <= GATE.pitchCents && worstGap <= GATE.pitchGap, `${sc.name}: pitch`)} `
      + `(app vs MAME within ${GATE.pitchGap}, app within ${GATE.pitchCents} of the formula)`);
    for (const r of rows.slice(0, 4)) say(`    ${r.text}`);
    say('    largest errors:');
    for (const r of [...rows].sort((p, q) => q.err - p.err).slice(0, 3)) say(`    ${r.text}`);
  } else say('  no steady notes long enough for a pitch check');
  row.pitch = { notes: rows.length, worstApp, worstMame, worstGap };

  const ld = loudness(app, OUT_RATE);
  row.loud = ld;
  say(`  loudness of the app's output (100 ms windows with sound: ${ld.windows}): median ${dbfs(ld.p50)}, p90 ${dbfs(ld.p90)}, `
    + `loudest ${dbfs(ld.max)}, peak ${f1(ld.peak, 3)}; x MASTER_GAIN ${MASTER_GAIN}: peak ${f1(ld.peak * MASTER_GAIN, 3)} -> `
    + `${gate(ld.peak * MASTER_GAIN < GATE.peak, `${sc.name}: peak`)}`);
  summary.push(row);

  if (PERF && !perfDone && sc.n > 5000 && ld.windows >= 200) {   // a scenario with enough sound to time
    perfDone = true;
    say('### performance (Node, this machine)');
    const pac = raw.some((r) => /^pacman\.zip$/i.test(r.name)) ? await (async () => {
      const pool = {};
      await importRomBuffers(pool, raw.filter((r) => /pac/i.test(r.name)).map((r) => ({ name: r.name, data: r.data })));
      if (!isGameReady('pacman', pool)) return null;
      const pack = buildGamePack('pacman', pool);
      const m = new PacMachine({ ...DEFAULT_SETTINGS }, pack);
      m.powerOn(false);
      const fr = [];
      let boot = -1;
      for (let f = 0; f < 6000; f++) {
        if (m.booted && boot < 0) boot = f;
        if (boot >= 0 && f - boot === 30) m.coin();
        if (boot >= 0 && f - boot === 90) m.pressStart(1);
        if (boot >= 0 && f - boot > 300) m.dir = [1, 0, 3, 2][Math.floor((f - boot) / 37) % 4];
        m.frame();
        fr.push(m.soundFrame().regs);
      }
      return { fr, waves: pack.waves };
    })() : null;
    await perf(sc, waves, logs, pac?.fr, pac?.waves);
  }
}

// loudness against the Pac-Man board
say();
say('## loudness: the Pac-Man board (WSG) in the app, same rate');
const pac = await pacmanLoudness(raw);
for (const [k, v] of Object.entries(pac)) {
  say(`  ${k}: ${v.frames} frames (boot, coin, start, play until game over); windows with sound ${v.windows}: median ${dbfs(v.p50)}, `
    + `p90 ${dbfs(v.p90)}, loudest ${dbfs(v.max)}, peak ${f1(v.peak, 3)} (x ${MASTER_GAIN}: ${f1(v.peak * MASTER_GAIN, 3)})`);
}
const plays = summary.filter((r) => /play/.test(r.name) && r.loud?.windows);
if (plays.length && Object.keys(pac).length) {
  const pacMed = Object.values(pac).map((v) => 20 * Math.log10(v.p50));
  const spMed = plays.map((r) => 20 * Math.log10(r.loud.p50));
  const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const diff = avg(pacMed) - avg(spMed);
  say(`  median loudness in play: Pac-Man board ${f1(avg(pacMed))} dBFS, 15XX scenarios ${f1(avg(spMed))} dBFS `
    + `(${plays.map((r) => r.name).join(', ')}): difference ${f1(diff, 2)} dB; N15XX_GAIN ${N15XX_GAIN} would match at `
    + `${f1(N15XX_GAIN * 10 ** (diff / 20), 2)}`);
}

say();
say(failures.length ? `## ${failures.length} gate(s) failed:\n${failures.map((f) => `- ${f}`).join('\n')}` : '## SOUND GATES PASS');
if (OUT) writeFileSync(OUT, lines.join('\n') + '\n');
process.exit(failures.length ? 1 : 0);
