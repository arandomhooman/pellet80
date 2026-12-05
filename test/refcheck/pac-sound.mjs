// The Pac-Man board's sound (the Namco WSG: src/board/worklet-core.ts WsgSynthCore, fed by src/board/machine.ts
// PacMachine.soundFrame) against MAME 0.289's pacman driver, for Pac-Man, Ms. Pac-Man and Pac-Man Plus.
//
//   node test/refcheck/pac-sound.mjs --roms <dir> --dumps <dir> [--dumps <dir> ...] [--only <text>] [--out <file.md>]
//                                    [--core <file>]
//
// --roms   folder of MAME ROM zips (pacman.zip, mspacman.zip, pacplus.zip): the waveform PROM 82s126.1m (CRC a9cc86bf,
//          the same chip in all three sets) is read through the app's own import (src/board/romset.ts) and, for the
//          decode check, straight from the zips.
// --dumps  folder of reference dumps: every folder up to two levels down with io.bin, iolog.bin and scenario.txt
//          (the reference tooling's pacdump.lua output) is a scenario. sound.wav (MAME's -wavwrite at -samplerate
//          192000, the WSG stream's own rate, so MAME does not resample it) is used when present.
// --only   check only the scenarios whose folder name contains one of these comma-separated texts.
// --out    also write the report to this file.
// --core   measure this copy of src/board/worklet-core.ts in place of the app's (a candidate change; outside the
//          repository give it the .mts extension). The raw-sample gate, which assumes the app's own arithmetic, is then
//          reported only, and the synthesis step is measured against the frame model with MAME's counter rules.
//
// Example (W = the work folder that holds the ROM zips and the recordings; about 4.5 minutes for the 12 recordings):
//   node test/refcheck/pac-sound.mjs --roms $W/roms --dumps $W/ref/dumps-pac-sound --out $W/ref/out/P3/gate.md
//
// What it checks, per scenario:
//  1. Register timing (iolog.bin, every write to 0x5000-0x50FF with its CPU cycle): when in the frame the program
//     writes the WSG registers, how often, which writes change a value, and that each io.bin record's registers are
//     the log replayed to the record's time.
//  2. A literal model of MAME's WSG (sound/namco.cpp, as the pacman driver configures it: 96 kHz clock doubled to its
//     192 kHz stream, 3 voices, MIX_RES 384, 16 fraction bits): every logged write at its exact time, the stream
//     updated at each write that changes a register and at the sound manager's 50 Hz tick, sound enable (latch Q1)
//     taking effect from the last update before it, as sound_enable_w does not update the stream. Its float samples x
//     32768, truncated, must equal MAME's 192 kHz WAV in every sample. The model's waveforms are the app's decode
//     (decodeWaves1m via buildGamePack), so an exact match also checks that decode; a direct check against the PROM's
//     bytes is made too.
//  3. The app: each record's registers and latch go through PacMachine.prototype.soundFrame (the app's packing) and
//     WsgSynthCore.renderFrame at 48 kHz, one frame per record, as src/app/frame.ts feeds the worklet. The difference
//     from MAME is taken apart in steps, each a model that changes one thing, compared up to 16 kHz in 85 ms windows
//     with a fitted constant delay:
//       DC          the timed model with each waveform's mean removed (as the app does) vs MAME;
//       once per    the registers taken once per frame, at the frame's start, with MAME's chip rules, vs the timed
//       frame       model without DC;
//       counter     the app's counter rules (counters run on at volume 0 and while sound is disabled; add, then read)
//       rules       vs MAME's (they hold; read, then add), both fed once per frame at 192 kHz;
//       rate        the app's arithmetic at its 96 kHz raw rate (one lookup where MAME makes two) vs at 192 kHz;
//       raw         the app's own raw 96 kHz samples (read from the core) vs that 96 kHz model: must be equal;
//       resampler   the app's 48 kHz output vs its raw 96 kHz samples;
//       synthesis   the app vs its own arithmetic at 192 kHz (rate and resampler together);
//     and the app vs the timed model without DC and vs MAME's WAV. The first two steps move each voice's phase, so
//     their signal/error is reported and they are gated on level and on loudness per frame instead. Pitch on steady
//     notes (each voice played alone, the app at 48 and 44.1 kHz), loudness, and when sound enable changes.
//
// Exit code 0 when every gate passes (thresholds in GATE below), 1 when one fails, 2 on bad arguments. Nothing from the
// ROMs or dumps is written anywhere but --out (numbers only).
//
// Sources: MAME 0.289 src/devices/sound/namco.cpp + namco.h (BSD-3-Clause, Nicola Salmoria, Aaron Giles) for the WSG;
// src/emu/sound.cpp + sound.h (BSD-3-Clause, O. Galibert, Aaron Giles) for the stream updates, the float mixing and the
// WAV writer; src/mame/pacman/pacman.cpp (BSD-3-Clause, Nicola Salmoria) for the clock and the latch wiring;
// src/devices/machine/74259.cpp (BSD-3-Clause, AJR) for the latch. Behaviour only, no code copied. The spectrum
// comparison, the pitch estimator and the loudness measure are taken from test/refcheck/sound.mjs.
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzip } from '../../src/board/zip.ts';
import { PacMachine } from '../../src/board/machine.ts';
import { buildGamePack, importRomBuffers, isGameReady } from '../../src/board/romset.ts';

// ---- arguments ----------------------------------------------------------------------------------------------------
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const opts = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const ROMS = opt('--roms'), DUMPS = opts('--dumps'), ONLY = opt('--only'), OUT = opt('--out'), CORE = opt('--core');
if (!ROMS || !DUMPS.length) {
  console.error('usage: node test/refcheck/pac-sound.mjs --roms <dir> --dumps <dir> [--dumps <dir> ...] [--only <text>] '
    + '[--out <file.md>] [--core <worklet-core.ts variant>]');
  process.exit(2);
}
// --core: measure another copy of src/board/worklet-core.ts (a candidate change) in place of the app's; the gates that
// assume the app's own arithmetic (raw) are then reported, not gated.
const { WsgSynthCore, isWsgFrame, SAMPLES_PER_FRAME, WSG_RATE } =
  await import(CORE ? pathToFileURL(resolve(CORE)).href : '../../src/board/worklet-core.ts');

// ---- constants (MAME 0.289, pacman driver) --------------------------------------------------------------------------
const RATE = 192000;                    // the WSG stream: 18.432 MHz / 6 / 32 = 96 kHz, doubled once to reach 192 kHz
const FRAC = 16;                        // counter fraction bits at 192 kHz (15 + the one doubling)
const MIX_RES = 384;                    // 128 x 3 voices
const AS_PER_CYCLE = 325520833333n;     // one 3.072 MHz CPU cycle in attoseconds (MAME's rounding)
const TICK_AS = 20000000000000000n;     // the sound manager's update period, 1/50 s
const E18 = 1000000000000000000n;
const FRAME_CYC = 50688;                // CPU cycles per video frame (264 lines x 192)
const FRAME = 3168;                     // 192 kHz samples per frame (50688 / 16)
const OUT_RATE = 48000;                 // the app's rate for the comparisons
const MASTER_GAIN = 0.77;               // src/stream-audio.ts
const PROM_CRC = 0xa9cc86bf;            // 82s126.1m, MAME region "namco" 0x000-0x0FF in pacman, mspacman and pacplus
const SETS = { pacman: 'pacman', mspacman: 'mspac', pacplus: 'pacplus' };

// Pass thresholds. The waveform-level (signal/error) gates apply only where the two sides keep the same phases: the
// app against its own arithmetic at MAME's rate, and the resampler. Taking the registers once per frame and the app's
// counter rules move each voice's phase (section "phase" below), so those steps are gated on level and on loudness per
// frame, and their signal/error is reported.
const GATE = {
  logReplay: 1.0,              // fraction of io.bin records whose registers equal the write log replayed to their time
  wav192Exact: 1.0,            // fraction of 192 kHz WAV samples the literal model must equal
  enableRecords: 1.0,          // fraction of records whose sound enable (io.bin) equals the model's at that time
  packing: 1.0,                // fraction of frames the app packs into MAME's voice parameters (isWsgFrame too)
  rawMax: 0.01,                // largest |app raw - 96 kHz model| in voice-sum units (full scale 3 x 15 x 8 = 360)
  serSynthesis: 24,            // dB, the app vs its own arithmetic at 192 kHz, same frames (the 96 kHz rate and the
                               // resampler; measured 26.9-33.5)
  serResamp: 80,               // dB to 16 kHz, the app's 48 kHz output vs its raw 96 kHz samples (measured 88.9-93.4)
  levelDb: 0.25,               // |level difference| of every step and of the app vs MAME without DC, after the app's scale
  frameLoud95: 1.5,            // dB, p95 of |loudness difference| per frame with sound, the app's arithmetic at 192 kHz
                               // (equal to its raw samples, the raw gate) vs the timed model, frames where no two voices
                               // share a pitch and none is under 60 Hz (measured 0.08-0.91; voices just off an octave
                               // beat slowly and are not excluded, so the spread depends on the recording)
  pitchGap: 0.5,               // cents, |app - MAME| on steady notes, each voice played alone, same estimator and window
  pitchCents: 5,               // cents, |app - freq x 96000 / 2^20|: the estimator's own error on short notes
  peak: 1.0,                   // app peak x MASTER_GAIN must stay below
};

const lines = [];
const say = (s = '') => { lines.push(s); console.log(s); };
const failures = [];
const gate = (ok, what) => { if (!ok) failures.push(what); return ok ? 'PASS' : 'FAIL'; };
const db = (x) => (x > 0 ? 10 * Math.log10(x) : -Infinity);
const f1 = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : String(x));
const pct = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : NaN;
const sortNum = (a) => Float64Array.from(a).sort();
const ms192 = (s) => `${f1((s / RATE) * 1000, 2)} ms`;

// ---- ROMs -------------------------------------------------------------------------------------------------------------
async function loadRoms(dir) {
  const files = readdirSync(dir).filter((f) => /^(pacman|mspacman|pacplus)\.zip$/i.test(f));
  const raw = files.map((f) => ({ name: f, data: new Uint8Array(readFileSync(join(dir, f))) }));
  const proms = [];
  for (const r of raw) {
    for (const e of await unzip(r.data, new Set([256]))) if ((e.crc >>> 0) === PROM_CRC) proms.push({ zip: r.name, name: e.name, data: e.data });
  }
  const pool = {};
  await importRomBuffers(pool, raw);
  return { pool, proms, files };
}

// ---- dumps ------------------------------------------------------------------------------------------------------------
function findScenarios(dirs) {
  const out = [];
  const visit = (d, depth) => {
    if (existsSync(join(d, 'io.bin')) && existsSync(join(d, 'iolog.bin')) && existsSync(join(d, 'scenario.txt'))) {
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
  const io = new Uint8Array(readFileSync(join(dir, 'io.bin')));
  const n = io.length / 64;
  const lb = readFileSync(join(dir, 'iolog.bin'));
  const nLog = lb.length / 8;
  const log = { cyc: new Float64Array(nLog), off: new Uint8Array(nLog), dat: new Uint8Array(nLog), pc: new Uint16Array(nLog) };
  for (let i = 0; i < nLog; i++) {
    log.cyc[i] = lb.readUInt32LE(8 * i);
    log.off[i] = lb[8 * i + 4];
    log.dat[i] = lb[8 * i + 5];
    log.pc[i] = lb.readUInt16LE(8 * i + 6);
  }
  const wav = existsSync(join(dir, 'sound.wav')) ? readWav(join(dir, 'sound.wav')) : null;
  return { dir, name: basename(dir), set, io, n, log, nLog, wav };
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

/** A record's WSG registers and latch: io.bin bytes 0-31 (as stored, 4 bits each), 48 (the latch's Q0-Q7), 52 (MAME's
 *  m_sound_enable). */
const regsOf = (sc, n) => sc.io.subarray(n * 64, n * 64 + 32);
const latchOf = (sc, n) => sc.io[n * 64 + 48];
const enableOf = (sc, n) => sc.io[n * 64 + 52];

/** MAME's voice parameters from the 32 registers, as pacman_sound_w computes them. */
function voicesOf(R) {
  return [0, 1, 2].map((ch) => ({
    freq: (ch === 0 ? R[0x10] : 0) + (R[ch * 5 + 0x11] << 4) + (R[ch * 5 + 0x12] << 8) + (R[ch * 5 + 0x13] << 12)
      + (R[ch * 5 + 0x14] << 16),
    vol: R[ch * 5 + 0x15],
    wave: R[0x05 + ch * 5] & 7,
  }));
}

const isWsg = (off) => off >= 0x40 && off < 0x60;
const isQ1 = (off) => off < 0x40 && (off & 7) === 1;     // latch 0x5000-0x5007 with its mirror bits 3-5

// ---- step 1: register timing --------------------------------------------------------------------------------------------
function timing(sc) {
  const { log } = sc;
  const regs = new Uint8Array(32);
  const pcs = new Map(), perFrame = new Map(), firstPos = [], lastPos = [], chgPos = [];
  let writes = 0, changing = 0, twiceDiff = 0, late = [], multiNibble = 0, interSamples = 0;
  let frame = -1, cnt = 0, fFirst = 0, fLast = 0;
  let seen = new Map();
  let lastFreqWrite = [-1, -1, -1], freqChanges = [new Set(), new Set(), new Set()];
  const flush = () => {
    if (frame < 0) return;
    perFrame.set(cnt, (perFrame.get(cnt) ?? 0) + 1);
    firstPos.push(fFirst); lastPos.push(fLast);
    for (let ch = 0; ch < 3; ch++) {
      if (freqChanges[ch].size > 1) { multiNibble++; interSamples += freqChanges[ch].size - 1; }
      freqChanges[ch].clear();
    }
  };
  for (let i = 0; i < sc.nLog; i++) {
    const off = log.off[i];
    if (!isWsg(off)) continue;
    const c = log.cyc[i], f = Math.floor(c / FRAME_CYC), pos = c - f * FRAME_CYC, r = off - 0x40, v = log.dat[i] & 15;
    if (f !== frame) { flush(); frame = f; cnt = 0; fFirst = pos; seen = new Map(); }
    cnt++; fLast = pos; writes++;
    pcs.set(log.pc[i], (pcs.get(log.pc[i]) ?? 0) + 1);
    if (seen.has(r) && seen.get(r) !== v) twiceDiff++;
    seen.set(r, v);
    if (regs[r] !== v) {
      changing++;
      chgPos.push(pos);
      if (pos > 1024) late.push({ f, pos, pc: log.pc[i], r });
      regs[r] = v;
      // a frequency nibble change: the 192 kHz sample it starts at, per voice
      const ch = r === 0x10 ? 0 : r >= 0x11 && r <= 0x14 ? 0 : r >= 0x16 && r <= 0x19 ? 1 : r >= 0x1b && r <= 0x1e ? 2 : -1;
      if (ch >= 0) freqChanges[ch].add(Math.ceil(c / 16));
    }
  }
  flush();
  // the io.bin records against the log replayed to their time
  regs.fill(0);
  let j = 0, bad = 0;
  for (let n = 0; n < sc.n; n++) {
    while (j < sc.nLog && sc.log.cyc[j] < FRAME_CYC * (n + 1)) {
      if (isWsg(sc.log.off[j])) regs[sc.log.off[j] - 0x40] = sc.log.dat[j] & 15;
      j++;
    }
    const R = regsOf(sc, n);
    for (let k = 0; k < 32; k++) if (R[k] !== regs[k]) { bad++; break; }
  }
  const fs = sortNum(firstPos), ls = sortNum(lastPos), cs = sortNum(chgPos);
  const cyc = (c) => `${c} (${f1((c / 3072), 3)} ms)`;
  say(`  WSG writes: ${writes} in ${firstPos.length} frames; per frame ${[...perFrame].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} x ${v}`).join(', ')}; `
    + `pc ${[...pcs].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k.toString(16).toUpperCase().padStart(4, '0')} ${v}`).join(', ')}`);
  say(`  first write of a frame, CPU cycles after the VBLANK that starts it (frame ${FRAME_CYC} = 16.5 ms): p50 ${cyc(pct(fs, 0.5))}, `
    + `p99 ${cyc(pct(fs, 0.99))}, max ${cyc(fs.at(-1))}; last write p50 ${cyc(pct(ls, 0.5))}, max ${cyc(ls.at(-1))}`);
  say(`  writes that change a register (MAME updates its stream at these): ${changing}; at cycle min ${cs[0]}, p50 ${pct(cs, 0.5)}, `
    + `p99 ${pct(cs, 0.99)}, max ${cs.at(-1)} of the frame; more than 1024 cycles in: ${late.length}`
    + (late.length ? ` (${late.slice(0, 6).map((x) => `frame ${x.f} cycle ${x.pos} reg ${x.r.toString(16)} pc ${x.pc.toString(16).toUpperCase()}`).join('; ')}${late.length > 6 ? '; ...' : ''})` : ''));
  say(`  a register written twice in one frame with different values: ${twiceDiff}; a voice's frequency changed by `
    + `nibbles at more than one sample in a frame: ${multiNibble} times (${interSamples} intermediate steps)`);
  say(`  io.bin records whose registers equal the log replayed to the record's time: ${sc.n - bad} of ${sc.n} -> `
    + `${gate((sc.n - bad) / sc.n >= GATE.logReplay, `${sc.name}: log replay`)}`);
  return { writes, changing, frames: firstPos.length, chgP50: pct(cs, 0.5), chgMin: cs[0], chgMax: cs.at(-1), late: late.length,
    firstMax: fs.at(-1), lastMax: ls.at(-1), twiceDiff, multiNibble };
}

// ---- step 2: the literal model ---------------------------------------------------------------------------------------
/** MAME's WSG driven by the write log at the writes' exact times, from power-on, for nSamples 192 kHz samples. Returns
 *  MAME's float sample per sample (f32: the voices' w x v / 384 summed in float32 in voice order, as add_int adds them),
 *  the same voices with each waveform's mean removed instead of 8 (ac, in voice-sum units), the enable state at each
 *  record's time, and the enable changes. nib: 256 waveform nibbles; means: each waveform's mean nibble. only: a voice
 *  number to put only that voice in ac (f32 is then not kept). */
function modelTimed(sc, nib, means, nSamples, only = -1) {
  const f32 = new Float32Array(only < 0 ? nSamples : 0), ac = new Float32Array(nSamples);
  const regs = new Uint8Array(32), freq = [0, 0, 0], vol = [0, 0, 0], wsel = [0, 0, 0], cnt = [0, 0, 0];
  let enable = false;               // device_start sets it, the latch's reset (Q 0xFF -> 0) clears it before the CPU runs
  let pos = 0, updates = 0;
  const gen = (idx) => {            // sound_stream::update: samples pos..idx inclusive with the state now
    const end = Math.min(idx + 1, nSamples);
    if (end <= pos) return;
    updates++;
    if (enable) {
      for (let v = 0; v < 3; v++) {
        const g = vol[v];
        if (!g) continue;                       // a voice at volume 0 is skipped and its counter holds
        let c = cnt[v];
        const f = freq[v], base = wsel[v] << 5, m = means[wsel[v]];
        if (only < 0) {
          for (let i = pos; i < end; i++) {
            const n4 = nib[base + ((c >>> FRAC) & 31)];
            f32[i] = Math.fround(f32[i] + Math.fround(((n4 - 8) * g) / MIX_RES));
            ac[i] += (n4 - m) * g;
            c = (c + f) % 4294967296;
          }
        } else if (v === only) {
          for (let i = pos; i < end; i++) { ac[i] = (nib[base + ((c >>> FRAC) & 31)] - m) * g; c = (c + f) % 4294967296; }
        } else c = (c + f * (end - pos)) % 4294967296;
        cnt[v] = c;
      }
    }
    pos = end;
  };
  const sampleAt = (t) => Number((t * BigInt(RATE)) / E18);   // get_current_sample_index: floor(t x rate)
  const recEnable = new Uint8Array(sc.n);
  const changes = [];
  let rec = 0, tick = 1n;
  const recTime = (n) => BigInt(FRAME_CYC * (n + 1)) * AS_PER_CYCLE;   // a record's time, to within 1e-4 cycles
  const doTicks = (t) => {
    while (tick * TICK_AS < t) { gen(sampleAt(tick * TICK_AS)); tick++; }
  };
  for (let i = 0; i < sc.nLog; i++) {
    const off = sc.log.off[i];
    if (!isWsg(off) && !isQ1(off)) continue;
    const t = BigInt(sc.log.cyc[i]) * AS_PER_CYCLE;
    doTicks(t);
    while (rec < sc.n && recTime(rec) < t) recEnable[rec++] = enable ? 1 : 0;
    if (isQ1(off)) {
      const e = (sc.log.dat[i] & 1) === 1;
      if (e !== enable) {
        changes.push({ cyc: sc.log.cyc[i], sample: sampleAt(t), lastUpdate: pos, on: e, sounding: vol.some((x) => x > 0),
          pc: sc.log.pc[i] });
        enable = e;
      }
      continue;
    }
    const r = off - 0x40, data = sc.log.dat[i] & 0x0f;
    if (regs[r] === data) continue;            // no change: no stream update
    gen(sampleAt(t));
    regs[r] = data;
    const ch = r < 0x10 ? Math.trunc((r - 5) / 5) : r === 0x10 ? 0 : Math.trunc((r - 0x11) / 5);
    if (ch < 0 || ch >= 3) continue;
    const k = r - ch * 5;
    if (k === 0x05) wsel[ch] = data & 7;
    else if (k >= 0x10 && k <= 0x14) {
      freq[ch] = (ch === 0 ? regs[0x10] : 0) + (regs[ch * 5 + 0x11] << 4) + (regs[ch * 5 + 0x12] << 8)
        + (regs[ch * 5 + 0x13] << 12) + (regs[ch * 5 + 0x14] << 16);
    } else if (k === 0x15) vol[ch] = data;
  }
  const tEnd = (BigInt(nSamples) * E18) / BigInt(RATE) + 1n;
  doTicks(tEnd);
  while (rec < sc.n) recEnable[rec++] = enable ? 1 : 0;
  gen(nSamples - 1);
  return { f32, ac, recEnable, changes, updates };
}

// ---- step 3: models fed one frame per record -------------------------------------------------------------------------
/** The WSG fed one register frame per record (the app's 9-number tuples, volumes already 0 while sound is disabled),
 *  record n from sample n x spf, in voice-sum units with each waveform's mean removed (as the app). mame: MAME's counter
 *  rules (32-bit counter read, then add; it holds while the voice is silent), else the app's (add, then read; it runs
 *  on at volume 0). rate 192000 (position = counter bits 16-20) or 96000 (the app: a 20-bit counter, bits 15-19). */
function modelFrames(frames, nib, means, { rate, mame }) {
  const spf = rate === RATE ? FRAME : SAMPLES_PER_FRAME;
  const shift = rate === RATE ? 2 ** FRAC : 2 ** 15, mod = rate === RATE ? 4294967296 : 0x100000;
  const out = new Float32Array(frames.length * spf);
  const cnt = [0, 0, 0];
  for (let n = 0; n < frames.length; n++) {
    const fr = frames[n], s0 = n * spf;
    for (let v = 0; v < 3; v++) {
      const f = fr[v], g = fr[3 + v], w = fr[6 + v] & 7;
      let c = cnt[v];
      if (!g) {
        if (!mame) c = (c + f * spf) % mod;
        cnt[v] = c;
        continue;
      }
      const base = w << 5, m = means[w];
      if (mame) {
        for (let i = s0; i < s0 + spf; i++) { out[i] += (nib[base + (Math.floor(c / shift) & 31)] - m) * g; c = (c + f) % mod; }
      } else {
        for (let i = s0; i < s0 + spf; i++) { c = (c + f) % mod; out[i] += (nib[base + (Math.floor(c / shift) & 31)] - m) * g; }
      }
      cnt[v] = c;
    }
  }
  return out;
}

/** The app: record n's registers and latch through PacMachine.soundFrame (the app's own packing), then
 *  WsgSynthCore.renderFrame at `rate`. Also returns the core's raw 96 kHz samples (read from the core after each frame;
 *  a frame with all volumes 0 is silent there) and the frames. only: a voice number to play that voice alone (the other
 *  volumes set to 0 in the frames the core gets). */
function appRender(sc, waves, rate, wantRaw, only = -1) {
  const core = new WsgSynthCore(rate, 4, 9, waves);
  const frames = [], parts = [];
  const raw = wantRaw ? new Float32Array(sc.n * SAMPLES_PER_FRAME) : null;
  let total = 0, packBad = 0, invalid = 0;
  const latch = new Uint8Array(8), sound = new Uint8Array(32);
  const fake = { board: { sound, latch } };
  for (let n = 0; n < sc.n; n++) {
    sound.set(regsOf(sc, n));
    const q = latchOf(sc, n);
    for (let b = 0; b < 8; b++) latch[b] = (q >> b) & 1;
    const f = PacMachine.prototype.soundFrame.call(fake);
    const t = f.regs;
    if (f.kind !== 'wsg' || !isWsgFrame(t)) invalid++;
    // against MAME's voice parameters, volume 0 while latch Q1 is clear
    const vs = voicesOf(regsOf(sc, n)), on = (q >> 1) & 1;
    for (let ch = 0; ch < 3; ch++) {
      if (t[ch] !== vs[ch].freq || t[3 + ch] !== (on ? vs[ch].vol : 0) || t[6 + ch] !== vs[ch].wave) { packBad++; break; }
    }
    frames.push(Array.from(t));
    const play = only < 0 ? t : t.map((x, i) => (i >= 3 && i < 6 && i - 3 !== only ? 0 : x));
    const p = core.renderFrame(play);
    if (raw && (play[3] || play[4] || play[5])) raw.set(core.raw, n * SAMPLES_PER_FRAME);
    parts.push(p);
    total += p.length;
  }
  const out = new Float32Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return { out, raw, frames, packBad, invalid };
}

// ---- spectra: the comparison, window by window -------------------------------------------------------------------------
function makeFft(n) {
  const levels = Math.round(Math.log2(n));
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b); rev[i] = r; }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  const hann = new Float64Array(n);
  for (let i = 0; i < n; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  /** Hann-windowed spectrum of x[start .. start+n) * scale (zeros outside x), as new arrays. */
  return (x, start, scale) => {
    const re = new Float64Array(n), im = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const k = start + i;
      re[rev[i]] = k >= 0 && k < x.length ? x[k] * scale * hann[i] : 0;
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
}

const L = 4096;                              // window at 48 kHz (85 ms); 2 L at 96 kHz, 4 L at 192 kHz
const K_LO = 2, K16 = Math.floor((16000 * L) / OUT_RATE), K20 = Math.floor((20000 * L) / OUT_RATE);
const BANDS = Array.from({ length: 23 }, (_, i) => Math.round((100 * 2 ** (i / 3) * L) / OUT_RATE)).filter((k) => k <= K16);

/** One comparison: a (the app or a model) against b (the reference), accumulated per bin and per window. Delays are in
 *  192 kHz samples: a(t) ~ b(t + d). Made without a delay it only gathers what bestDelay() needs; made with one it also
 *  keeps each window's signal/error at that delay. */
class Compare {
  constructor(name, d = null) {
    this.name = name;
    this.d = d;
    this.cr = new Float64Array(K20 + 1); this.ci = new Float64Array(K20 + 1);
    this.pa = new Float64Array(K20 + 1); this.pb = new Float64Array(K20 + 1);
    this.per = [];
    this.lsd = [];
    this.windows = 0;
    if (d !== null) {
      this.cs = new Float64Array(K16 + 1); this.sn = new Float64Array(K16 + 1);
      for (let k = 0; k <= K16; k++) { const w = (2 * Math.PI * k * d) / (4 * L); this.cs[k] = Math.cos(w); this.sn[k] = Math.sin(w); }
    }
  }
  add(A, B, tag = 0) {
    this.windows++;
    let s = 0, e = 0;
    for (let k = K_LO; k <= K20; k++) {
      const ar = A.re[k], ai = A.im[k], br = B.re[k], bi = B.im[k];
      const xr = ar * br + ai * bi, xi = ai * br - ar * bi, ea = ar * ar + ai * ai, eb = br * br + bi * bi;
      this.cr[k] += xr; this.ci[k] += xi; this.pa[k] += ea; this.pb[k] += eb;
      if (this.d !== null && k <= K16) { s += eb; e += ea + eb - 2 * (xr * this.cs[k] + xi * this.sn[k]); }
    }
    if (this.d === null) return;
    if (s > 0) {
      const w = db(s / Math.max(1e-300, e));
      this.per.push(w);
      // the worst windows with a loud reference (within 20 dB of the loudest seen so far)
      this.loudest = Math.max(this.loudest ?? 0, s);
      if (s >= this.loudest * 0.01) {
        (this.worst ??= []).push({ tag, ser: w });
        if (this.worst.length > 64) { this.worst.sort((p, q) => p.ser - q.ser); this.worst.length = 8; }
      }
    }
    const pa = new Float64Array(BANDS.length - 1), pb = new Float64Array(BANDS.length - 1);
    for (let b = 0; b + 1 < BANDS.length; b++) {
      for (let k = BANDS[b]; k < BANDS[b + 1]; k++) {
        pa[b] += A.re[k] * A.re[k] + A.im[k] * A.im[k];
        pb[b] += B.re[k] * B.re[k] + B.im[k] * B.im[k];
      }
    }
    const top = Math.max(...pb);
    let d2 = 0, nb = 0;
    for (let b = 0; b < pb.length; b++) {
      if (pb[b] < top * 1e-3 || pa[b] <= 0) continue;
      d2 += db(pa[b] / pb[b]) ** 2; nb++;
    }
    if (nb) this.lsd.push(Math.sqrt(d2 / nb));
  }
  corrAt(d, kMax = K16) {
    let v = 0;
    for (let k = K_LO; k <= kMax; k++) {
      const w = (2 * Math.PI * k * d) / (4 * L);
      v += this.cr[k] * Math.cos(w) + this.ci[k] * Math.sin(w);
    }
    return v;
  }
  /** The delay (192 kHz samples, within +-range) that maximizes the correlation up to 16 kHz. */
  bestDelay(range = 96) {
    let best = 0, bestV = -Infinity;
    for (let d = -range; d <= range; d += 0.25) { const v = this.corrAt(d); if (v > bestV) { bestV = v; best = d; } }
    const c = best;
    for (let d = c - 0.25; d <= c + 0.25; d += 0.005) { const v = this.corrAt(d); if (v > bestV) { bestV = v; best = d; } }
    return best;
  }
  /** Signal/error, level difference and correlation over bins K_LO..kMax at this comparison's delay. */
  result(kMax = K16) {
    const d = this.d ?? 0;
    let sa = 0, sb = 0;
    for (let k = K_LO; k <= kMax; k++) { sa += this.pa[k]; sb += this.pb[k]; }
    const cre = this.corrAt(d, kMax);
    const err = sa + sb - 2 * cre;
    const ser = err <= sb * 1e-15 ? Infinity : db(sb / err);
    const ps = sortNum(this.per), lsd = sortNum(this.lsd);
    return { ser, level: db(sa / sb), corr: cre / Math.sqrt(sa * sb), p5: pct(ps, 0.05), p50: pct(ps, 0.5),
      lsd50: pct(lsd, 0.5), lsd95: pct(lsd, 0.95), windows: this.windows };
  }
}

/** Fundamental frequency near f0 in x[from, to) sampled at `rate`: the f that maximizes the summed power of its first
 *  harmonics (Goertzel, Hann window), searched on a fine grid (as test/refcheck/sound.mjs). */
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

// ---- main ----------------------------------------------------------------------------------------------------------------
const roms = await loadRoms(ROMS);
const scenarios = findScenarios(DUMPS);
if (!scenarios.length) { console.error('no scenarios found'); process.exit(2); }
say('# Pac-Man board sound (Namco WSG) against MAME 0.289');
say();
say(`app: WsgSynthCore at ${OUT_RATE} Hz (raw ${WSG_RATE} Hz, ${SAMPLES_PER_FRAME} raw samples a frame), fed PacMachine.soundFrame once per record`);
if (CORE) {
  say(`--core ${CORE}: the resampler, synthesis, totals, loudness and pitch lines measure this core; the counter-rules and `
    + "96 kHz-rate lines are models of the app's own core and stay as they are");
}

// the waveform PROM: the app's decode against the chip's bytes
say();
say('## waveform PROM 82s126.1m');
const packs = {};
for (const [set, kind] of Object.entries(SETS)) if (isGameReady(kind, roms.pool)) packs[set] = buildGamePack(kind, roms.pool);
const prom = roms.proms[0]?.data;
if (!prom) { say(`  82s126.1m (CRC ${PROM_CRC.toString(16)}) not found in ${roms.files.join(', ') || 'no zips'}`); failures.push('PROM missing'); }
else {
  say(`  found as ${roms.proms.map((p) => `${p.zip}:${p.name}`).join(', ')}; every copy equal: `
    + `${roms.proms.every((p) => p.data.every((b, i) => b === prom[i]))}`);
  for (const [set, pack] of Object.entries(packs)) {
    let eq = 0;
    for (let w = 0; w < 8; w++) for (let i = 0; i < 32; i++) if (pack.waves[w][i] === (prom[w * 32 + i] & 0x0f)) eq++;
    say(`  ${set}: decodeWaves1m equals MAME's lookup (region "namco" byte & 0x0F, waveform w at 32 w) in ${eq} of 256 `
      + `-> ${gate(eq === 256, `${set}: PROM decode`)}`);
  }
}

const summary = [];
for (const dir of scenarios) {
  const sc = readScenario(dir);
  const pack = packs[sc.set];
  say();
  say(`## ${sc.name} (${sc.set}, ${sc.n} records = ${f1(sc.n * FRAME / RATE, 1)} s${sc.wav ? `, WAV ${sc.wav.rate} Hz ${sc.wav.ch} ch ${sc.wav.s.length} samples` : ', no WAV'})`);
  if (!pack) { say(`  no ROMs for ${sc.set}: skipped`); failures.push(`${sc.name}: ROMs missing`); continue; }
  const row = { name: sc.name, set: sc.set, n: sc.n };
  const waves = pack.waves;
  const nib = new Uint8Array(256), means = new Float64Array(8);
  for (let w = 0; w < 8; w++) for (let i = 0; i < 32; i++) { nib[w * 32 + i] = waves[w][i]; means[w] += waves[w][i] / 32; }
  let maxAbs = 0;
  for (let w = 0; w < 8; w++) for (let i = 0; i < 32; i++) maxAbs = Math.max(maxAbs, Math.abs(waves[w][i] - means[w]));
  const fullScale = 3 * 15 * maxAbs;            // the app's scale: its output x fullScale is in voice-sum units

  // 1. timing
  say('### 1. register timing');
  row.timing = timing(sc);

  // 2. the literal model
  say('### 2. literal model vs MAME');
  const nS = sc.n * FRAME;
  const tm = modelTimed(sc, nib, means, nS);
  let enOk = 0;
  for (let n = 0; n < sc.n; n++) if ((enableOf(sc, n) ? 1 : 0) === tm.recEnable[n]) enOk++;
  say(`  stream updates: ${tm.updates}; sound enable changes: ${tm.changes.length}; records whose m_sound_enable (io.bin) equals the `
    + `model's: ${enOk} of ${sc.n} -> ${gate(enOk / sc.n >= GATE.enableRecords, `${sc.name}: enable records`)}`);
  let silentMame = true;
  if (sc.wav) {
    if (sc.wav.rate !== RATE) { say(`  WAV at ${sc.wav.rate} Hz: not compared (needs ${RATE})`); }
    else {
      const n = Math.min(sc.wav.s.length, nS);
      let eq = 0, firstBad = -1, nz = 0;
      for (let i = 0; i < n; i++) {
        const y = Math.max(-32768, Math.min(32767, Math.trunc(tm.f32[i] * 32768)));
        if (sc.wav.s[i] !== 0) nz++;
        if (sc.wav.s[i] === y) eq++; else if (firstBad < 0) firstBad = i;
      }
      silentMame = nz === 0;
      row.wav = { eq, n, nz, len: sc.wav.s.length };
      say(`  192 kHz WAV: ${sc.wav.s.length} samples (${f1(sc.wav.s.length / FRAME, 1)} frames), ${nz} not zero; ${eq} of ${n} equal to the `
        + `model's trunc(sample x 32768)${firstBad >= 0 ? `; first difference at ${firstBad} (frame ${Math.floor(firstBad / FRAME)})` : ''} -> `
        + `${gate(eq / n >= GATE.wav192Exact, `${sc.name}: WAV192 exact`)}`);
    }
  }
  for (const c of tm.changes) {
    say(`    enable ${c.on ? 'on' : 'off'} at cycle ${c.cyc} (frame ${Math.floor(c.cyc / FRAME_CYC)}, pc ${c.pc.toString(16).toUpperCase()}), `
      + `takes effect from sample ${c.lastUpdate} (the last update, ${c.sample - c.lastUpdate + 1} samples = ${ms192(c.sample - c.lastUpdate + 1)} earlier); `
      + `a voice had a volume: ${c.sounding}`);
  }
  const sounding0 = [0, 0, 0];
  for (let n = 0; n < sc.n; n++) if (enableOf(sc, n)) voicesOf(regsOf(sc, n)).forEach((x, v) => { if (x.vol) sounding0[v]++; });
  say(`  records with sound enabled and a volume: voice 0 ${sounding0[0]}, voice 1 ${sounding0[1]}, voice 2 ${sounding0[2]}`);
  row.voices = sounding0;
  row.enable = { changes: tm.changes.length, sounding: tm.changes.filter((c) => c.sounding).length };

  // 3. the app
  say('### 3. the app');
  const app = appRender(sc, waves, OUT_RATE, true);
  say(`  frames packed by PacMachine.soundFrame: ${sc.n - app.packBad} of ${sc.n} equal MAME's voice parameters (volume 0 while `
    + `latch Q1 is clear), ${sc.n - app.invalid} pass isWsgFrame -> `
    + `${gate((sc.n - app.packBad) / sc.n >= GATE.packing && app.invalid === 0, `${sc.name}: packing`)}`);
  const f192 = modelFrames(app.frames, nib, means, { rate: RATE, mame: true });
  const a192 = modelFrames(app.frames, nib, means, { rate: RATE, mame: false });
  const a96 = modelFrames(app.frames, nib, means, { rate: WSG_RATE, mame: false });
  let rawMax = 0, rawNz = 0;
  for (let i = 0; i < a96.length; i++) {
    const d = Math.abs(app.raw[i] * fullScale - a96[i]);
    if (d > rawMax) rawMax = d;
    if (a96[i] !== 0) rawNz++;
  }
  say(`  the app's raw 96 kHz samples x ${f1(fullScale, 4)} (its full scale) vs the 96 kHz model with the app's rules: largest `
    + `difference ${rawMax.toExponential(2)} voice-sum units over ${a96.length} samples (${rawNz} not zero) -> `
    + (CORE ? 'reported only (--core)' : gate(rawMax <= GATE.rawMax, `${sc.name}: raw`)));
  const raw96 = app.raw;
  for (let i = 0; i < raw96.length; i++) raw96[i] *= fullScale;
  // the app's own arithmetic at 192 kHz: the reference for the synthesis step and the loudness per frame. A --core
  // candidate that follows MAME's counter rules is measured against the frame model with MAME's rules instead.
  const own = CORE ? f192 : a192;
  row.appSilent = app.out.every((x) => x === 0);

  // the steps, window by window: those where the timed model (without DC) or the frame model has sound
  const fft = { 48000: makeFft(L), 96000: makeFft(2 * L), 192000: makeFft(4 * L) };
  const specOf = (x, rate, J, scale) => fft[rate](x, J * (rate / OUT_RATE), scale * (OUT_RATE / rate));
  const NAMES = {
    dc: 'DC (removed by the app on purpose): the timed model without DC vs MAME',
    frame: 'once per frame: the registers at each frame start, MAME rules, vs the timed model (both without DC)',
    rules: "counter rules: the app's (counters run on, add then read) vs MAME's (hold, read then add), once per frame",
    r96: "rate: the app's arithmetic at 96 kHz vs at 192 kHz",
    resamp: "resampler: the app's 48 kHz output vs its raw 96 kHz samples",
    synthesis: `synthesis: the app vs ${CORE ? 'the frame model with MAME rules (--core)' : 'its own arithmetic at 192 kHz'}, same frames (rate and resampler)`,
    total: 'the app vs the timed model without DC (all but the DC)',
    wav: "the app vs MAME's WAV (all)",
  };
  const windows = Math.floor(app.out.length / L);
  const wavF = sc.wav && sc.wav.rate === RATE ? sc.wav.s : null;
  const activeWins = [];
  for (let w = 0; w < windows; w++) {
    const I = 4 * w * L;
    let e1 = 0, e2 = 0;
    for (let i = I; i < I + 4 * L && i < nS; i += 4) { e1 += tm.ac[i] * tm.ac[i]; e2 += f192[i] * f192[i]; }
    if (Math.sqrt(e1 / L) >= 1 || Math.sqrt(e2 / L) >= 1) activeWins.push(w);
  }
  const feed = (C, wins) => {
    for (const w of wins) {
      const J = w * L;
      const T = specOf(tm.ac, RATE, J, 1), Tdc = specOf(tm.f32, RATE, J, MIX_RES), F = specOf(f192, RATE, J, 1);
      const A192 = specOf(a192, RATE, J, 1), A96 = specOf(a96, WSG_RATE, J, 1), R96 = specOf(raw96, WSG_RATE, J, 1);
      const APP = specOf(app.out, OUT_RATE, J, fullScale);
      C.dc.add(T, Tdc, w);
      C.frame.add(F, T, w);
      C.rules.add(A192, F, w);
      C.r96.add(A96, A192, w);
      C.resamp.add(APP, R96, w);
      C.synthesis.add(APP, CORE ? F : A192, w);
      C.total.add(APP, T, w);
      if (wavF) C.wav.add(APP, specOf(wavF, RATE, J, MIX_RES / 32768), w);
    }
  };
  // pass 1: each comparison's delay from up to 400 windows spread over the run; pass 2: every window at that delay
  const probe = Object.fromEntries(Object.keys(NAMES).map((k) => [k, new Compare(NAMES[k])]));
  feed(probe, activeWins.filter((_, i) => i % Math.max(1, Math.ceil(activeWins.length / 400)) === 0));
  const C = Object.fromEntries(Object.keys(NAMES).map((k) => [k, new Compare(NAMES[k], probe[k].windows ? probe[k].bestDelay() : 0)]));
  feed(C, activeWins);
  const active = activeWins.length;
  row.active = active;
  const vOf = (n) => voicesOf(regsOf(sc, n));
  const hz = (f) => (f * 96000) / 2 ** 20;
  /** The voices sounding in record n, as text. */
  const sounding = (n) => vOf(n).map((x, v) => (enableOf(sc, n) && x.vol ? `v${v} ${f1(hz(x.freq), 0)} Hz wave ${x.wave} vol ${x.vol}` : null))
    .filter(Boolean).join(', ') || 'none';
  /** One step's figures; gate: 'ser' (signal/error and level), 'level' (level only) or none. */
  const show = (key, how, minDb) => {
    const c = C[key];
    if (!c.windows) return null;
    const r = c.result(), r20 = c.result(K20);
    let verdict = '';
    if (how === 'ser') {
      verdict = ` -> ${gate(r.ser >= minDb && Math.abs(r.level) <= GATE.levelDb, `${sc.name}: ${key}`)} (signal/error at least ${minDb} dB, level within ${GATE.levelDb} dB)`;
    } else if (how === 'level') {
      verdict = ` -> level ${gate(Math.abs(r.level) <= GATE.levelDb, `${sc.name}: ${key} level`)} (within ${GATE.levelDb} dB; signal/error reported: the phases differ)`;
    }
    say(`  ${c.name}: signal/error ${f1(r.ser)} dB (to 20 kHz ${f1(r20.ser)}; windows p5 ${f1(r.p5)} / p50 ${f1(r.p50)}), `
      + `level ${r.level >= 0 ? '+' : ''}${f1(r.level, 3)} dB, correlation ${r.corr.toFixed(5)}, delay ${f1(c.d, 2)}; `
      + `third-octave difference p50 ${f1(r.lsd50, 2)} / p95 ${f1(r.lsd95, 2)} dB${verdict}`);
    return { ...r, delay: c.d, ser20: r20.ser, worst: (c.worst ?? []).sort((p, q) => p.ser - q.ser).slice(0, 3) };
  };
  if (active) {
    say(`  ${active} of ${windows} windows of ${L} samples at 48 kHz (85 ms) have sound; compared from ${f1((K_LO * OUT_RATE) / L)} Hz `
      + `to 16 kHz (and to 20 kHz); each step with its own fitted constant delay (192 kHz samples; + = the first one leads)`);
    row.dc = show('dc');
    row.frame = show('frame', 'level');
    row.rules = show('rules', 'level');
    row.r96 = show('r96', 'ser', GATE.serSynthesis);
    for (const x of row.r96.worst) {
      const n = Math.floor(((x.tag + 0.5) * L * 4) / FRAME);
      say(`    worst window: ${f1(x.ser)} dB at ${f1((x.tag * L) / OUT_RATE, 2)} s (record ${n}: ${sounding(n)})`);
    }
    row.resamp = show('resamp', 'ser', GATE.serResamp);
    row.synthesis = show('synthesis', 'ser', GATE.serSynthesis);
    row.total = show('total', 'level');
    if (wavF) row.wavCmp = show('wav');
  } else {
    const silent = silentMame && row.appSilent;
    say(`  silent: MAME's WAV ${silentMame ? 'is all zero' : 'has sound'}, the app's output ${row.appSilent ? 'is all zero' : 'has sound'} -> `
      + `${gate(silent, `${sc.name}: silence`)}`);
  }

  // loudness per frame (16.5 ms): the phases differ but each voice's level and pitch do not, so where no two voices
  // share a pitch (unison or 2-4 x apart) a frame's RMS (its mean taken off: a voice's constant part is no sound) must
  // agree; where they do, their relative phase changes the mix. A voice under 60 Hz (or at frequency 0, a constant)
  // has less than a period in a frame, so its frames are counted apart too.
  if (active) {
    const D = Math.round(row.timing.chgP50 / 16);          // MAME applies a frame's changes this many samples in (median)
    const rms = (x, from) => {
      let s = 0, s2 = 0;
      for (let i = from; i < from + FRAME; i++) { s += x[i]; s2 += x[i] * x[i]; }
      return Math.sqrt(Math.max(0, s2 / FRAME - (s / FRAME) ** 2));
    };
    const kind = (n) => {
      const vs = vOf(n).filter((x) => enableOf(sc, n) && x.vol);
      if (vs.some((x) => hz(x.freq) < 60)) return 'low';
      for (let a = 0; a < vs.length; a++) for (let b = a + 1; b < vs.length; b++) {
        const hi = Math.max(vs[a].freq, vs[b].freq), lo = Math.min(vs[a].freq, vs[b].freq);
        if ([1, 2, 3, 4].some((k) => hi === k * lo)) return 'shared';
      }
      return 'plain';
    };
    const RANK = { plain: 0, shared: 1, low: 2 };
    const cls = Object.fromEntries(Object.keys(RANK).map((k) => [k, { frame: [], rules: [], both: [], worst: [] }]));
    const floor = 0.5;
    const dB = (x, y) => Math.abs(20 * Math.log10(Math.max(x, floor) / Math.max(y, floor)));
    let edges = 0;
    for (let n = 1; n + 1 < sc.n; n++) {
      const m = rms(tm.ac, n * FRAME + D), f = rms(f192, n * FRAME), a = rms(own, n * FRAME);
      if (Math.max(m, f, a) < 1) continue;
      if (Math.min(m, f, a) < 1) { edges++; continue; }      // a sound starts or stops within a few samples of the edge
      const k0 = kind(n), k1 = kind(n - 1), k = RANK[k0] >= RANK[k1] ? k0 : k1;   // the frame and the one before it
      const c = cls[k];
      c.frame.push(dB(f, m)); c.rules.push(dB(a, f)); c.both.push(dB(a, m));
      c.worst.push({ n, d: dB(a, m) });
      if (c.worst.length > 64) { c.worst.sort((p, q) => q.d - p.d); c.worst.length = 4; }
    }
    const stat = (xs) => { const s = sortNum(xs); return `p50 ${f1(pct(s, 0.5), 2)} / p95 ${f1(pct(s, 0.95), 2)} / max ${f1(s.at(-1), 2)} dB`; };
    const LABEL = { plain: 'no two voices share a pitch, none under 60 Hz', shared: 'two voices in unison or 2-4 x apart',
      low: 'a voice under 60 Hz or at frequency 0' };
    say(`  loudness per frame with sound (RMS over 16.5 ms without the frame's mean; MAME's frame ${D} samples later), |difference|:`);
    for (const k of Object.keys(RANK)) {
      const c = cls[k];
      if (!c.both.length) continue;
      c.worst.sort((p, q) => q.d - p.d);
      say(`    ${LABEL[k]} (${c.both.length} frames): once per frame ${stat(c.frame)}; counter rules ${stat(c.rules)}; both ${stat(c.both)}; `
        + `worst: ${c.worst.slice(0, 2).map((x) => `record ${x.n} ${f1(x.d, 1)} dB (${sounding(x.n)})`).join('; ')}`);
    }
    say(`    frames where one side is silent (under RMS 1) and another is not: ${edges}; a sound starts or stops at the frame's `
      + `edge, where MAME's change comes some samples into the frame`);
    const p95 = pct(sortNum(cls.plain.both), 0.95);
    const s95 = (k) => (cls[k].both.length ? pct(sortNum(cls[k].both), 0.95) : null);
    row.loudFrames = { edges, plain: cls.plain.both.length, shared: cls.shared.both.length, low: cls.low.both.length, p95,
      frame95: pct(sortNum(cls.plain.frame), 0.95), rules95: pct(sortNum(cls.plain.rules), 0.95), shared95: s95('shared'), low95: s95('low') };
    say(`    -> ${gate(!(p95 > GATE.frameLoud95), `${sc.name}: loudness per frame`)} (p95 of both, frames with no shared pitch and `
      + `no voice under 60 Hz, within ${GATE.frameLoud95} dB)`);
  }
  // free the big arrays before the per-voice renders
  tm.f32 = null;

  // pitch on steady notes, each voice played alone (the app's output for that voice, MAME's timed model for that voice):
  // a voice holding its frequency, waveform and volume for 6+ records with sound enabled
  const notes = [];
  for (let v = 0; v < 3; v++) {
    for (let n = 0; n < sc.n;) {
      const x = vOf(n)[v];
      let e = n + 1;
      if (enableOf(sc, n) && x.vol && x.freq) {
        while (e < sc.n && enableOf(sc, e)) {
          const y = vOf(e)[v];
          if (y.vol !== x.vol || y.freq !== x.freq || y.wave !== x.wave) break;
          e++;
        }
        if (e - n >= 6) notes.push({ from: n, to: e, v, freq: x.freq, wave: x.wave });
      }
      n = e;
    }
  }
  notes.sort((p, q) => p.from - q.from);
  const pick = notes.filter((_, i) => i % Math.max(1, Math.ceil(notes.length / 30)) === 0);
  let worstApp = 0, worstMame = 0, worstGap = 0, worst441 = 0;
  const prow = [];
  for (let v = 0; v < 3; v++) {
    const mine = pick.filter((nt) => nt.v === v);
    if (!mine.length) continue;
    const appV = appRender(sc, waves, OUT_RATE, false, v).out, app4 = appRender(sc, waves, 44100, false, v).out;
    const mameV = modelTimed(sc, nib, means, nS, v).ac;
    for (const nt of mine) {
      const f0 = hz(nt.freq);
      const a = (nt.from + 1) * 792, b = Math.min((nt.to - 1) * 792, a + 8192);
      if (b - a < 2000) continue;
      const fa = fundamental(appV, OUT_RATE, a, b, f0);
      const fm = fundamental(mameV, RATE, 4 * a, 4 * b, f0);
      const f4 = fundamental(app4, 44100, Math.round((a * 44100) / 48000), Math.round((b * 44100) / 48000), f0);
      worstApp = Math.max(worstApp, Math.abs(cents(fa, f0)));
      worstMame = Math.max(worstMame, Math.abs(cents(fm, f0)));
      worstGap = Math.max(worstGap, Math.abs(cents(fa, fm)));
      worst441 = Math.max(worst441, Math.abs(cents(f4, fm)));
      prow.push({ err: Math.abs(cents(fa, f0)), text: `${nt.from}-${nt.to - 1} v${nt.v} wave ${nt.wave} freq ${nt.freq}: ${f1(f0, 2)} Hz; `
        + `app ${f1(cents(fa, f0), 2)} c, app at 44.1 kHz ${f1(cents(f4, f0), 2)} c, MAME ${f1(cents(fm, f0), 2)} c` });
    }
  }
  if (prow.length) {
    say(`  pitch on ${prow.length} steady notes (of ${notes.length}), each voice alone, cents from freq x 96000 / 2^20: app worst `
      + `${f1(worstApp, 2)}, MAME worst ${f1(worstMame, 2)}, app vs MAME worst ${f1(worstGap, 2)} (at 44.1 kHz ${f1(worst441, 2)}) -> `
      + `${gate(worstApp <= GATE.pitchCents && worstGap <= GATE.pitchGap && worst441 <= GATE.pitchGap, `${sc.name}: pitch`)} `
      + `(app vs MAME within ${GATE.pitchGap}, app within ${GATE.pitchCents} of the formula)`);
    for (const r of [...prow].sort((p, q) => q.err - p.err).slice(0, 3)) say(`    ${r.text}`);
  } else say('  no steady notes long enough for a pitch check');
  row.pitch = { notes: prow.length, of: notes.length, worstApp, worstMame, worstGap, worst441 };

  const ld = loudness(app.out, OUT_RATE);
  row.loud = ld;
  if (ld.windows) {
    const wl = wavF ? loudness(Float32Array.from(wavF, (x) => x / 32768), RATE) : null;
    say(`  loudness of the app's output (100 ms windows with sound: ${ld.windows}): median ${dbfs(ld.p50)}, p90 ${dbfs(ld.p90)}, `
      + `loudest ${dbfs(ld.max)}, peak ${f1(ld.peak, 3)}${wl ? `; MAME's WAV: median ${dbfs(wl.p50)}, peak ${f1(wl.peak, 3)}` : ''}; `
      + `x MASTER_GAIN ${MASTER_GAIN}: peak ${f1(ld.peak * MASTER_GAIN, 3)} -> ${gate(ld.peak * MASTER_GAIN < GATE.peak, `${sc.name}: peak`)}`);
    row.wavLoud = wl;
  }
  row.fullScale = fullScale;
  summary.push(row);
}

say();
say('## summary');
say();
if (summary.length) {
  const fs = summary[0].fullScale;
  say(`The app's scale: output = voice sum / ${f1(fs, 1)} (3 x 15 x the largest |nibble - waveform mean|); MAME's float sample = `
    + `voice sum / ${MIX_RES}. At the same voices the app is ${f1(20 * Math.log10(MIX_RES / fs), 2)} dB louder than MAME's WAV (without `
    + `its DC), and ${f1(20 * Math.log10((MASTER_GAIN * MIX_RES) / fs), 2)} dB after MASTER_GAIN ${MASTER_GAIN} at VOLUME 100%.`);
  say();
}
const tot = (f) => summary.reduce((a, r) => a + f(r), 0);
say(`MAME's WAV equal to the literal model: ${tot((r) => r.wav?.eq ?? 0)} of ${tot((r) => r.wav?.n ?? 0)} samples in ${summary.filter((r) => r.wav).length} `
  + `recordings. Sound enable changed ${tot((r) => r.enable.changes)} times, ${tot((r) => r.enable.sounding)} of them with a voice at a volume.`);
say();
say('| scenario | WAV samples equal | windows with sound | once per frame | counter rules | 96 kHz rate | resampler | synthesis | all but DC: level, third-octave p50 | loudness per frame p95 (shared pitch) | pitch worst: app / app vs MAME |');
say('|---|---|---|---|---|---|---|---|---|---|---|');
const fx = (r) => (r ? `${f1(r.ser)} dB` : '-');
for (const r of summary) {
  say(`| ${r.name} | ${r.wav ? `${r.wav.eq} of ${r.wav.n}` : '-'} | ${r.active} | ${fx(r.frame)} | ${fx(r.rules)} | ${fx(r.r96)} | ${fx(r.resamp)} | `
    + `${fx(r.synthesis)} | ${r.total ? `${f1(r.total.level, 3)} dB, ${f1(r.total.lsd50, 2)} dB` : '-'} | `
    + `${r.loudFrames ? `${f1(r.loudFrames.p95, 2)} dB (${r.loudFrames.shared95 === null ? '-' : `${f1(r.loudFrames.shared95, 2)} dB`})` : '-'} | `
    + `${r.pitch.notes ? `${f1(r.pitch.worstApp, 2)} / ${f1(r.pitch.worstGap, 2)} c` : '-'} |`);
}
say();
say(failures.length ? `## PAC SOUND GATES FAILED: ${failures.length}\n${failures.map((f) => `- ${f}`).join('\n')}` : '## PAC SOUND GATES PASS');
if (OUT) writeFileSync(OUT, lines.join('\n') + '\n');
process.exit(failures.length ? 1 : 0);
