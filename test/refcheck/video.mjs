// Pixel check of the Super Pac-Man board renderer (src/mappy/video.ts) against MAME's own screenshots.
//
//   node test/refcheck/video.mjs --roms <dir> --dumps <dir> [--out <dir>] [--set <set>] [--scenario <name>]
//                                [--align] [--coverage] [--perf]
//
// --roms   folder of MAME ROM zips (superpac.zip, superpacm.zip, pacnpal.zip; split or merged). Chips are found by
//          size and CRC-32, so a split clone takes the chips it shares from its parent's zip.
// --dumps  folder of reference dumps <set>/<scenario>/ (index.json, main.bin, misc.bin, png/<record>.png), as the
//          reference rig writes them. Every scenario folder found two levels down is checked.
// --out    where to write, for each screenshot that differs, MAME | ours | difference side by side as PNG.
// --align  also render records n-1 and n+1 for every screenshot n and count which of the three match.
// --coverage  count, over the screenshots and over every record, the special cases the screenshots exercise.
// --perf   time the renderer on the dump frames.
//
// Screenshot png/<n>.png is MAME's picture of video frame n; it is compared with the picture rendered from record n
// of main.bin (the main CPU's RAM 0x0000-0x1FFF at the start of the vblank that ends frame n) and the flip latch of
// record n (misc.bin byte 3, 0x00 normal, 0xFF flipped).
//
// Nothing from the ROMs or the dumps is written anywhere but --out. Exit code 0 when every screenshot matches.
import { readFileSync, readdirSync, existsSync, statSync, openSync, readSync, closeSync, mkdirSync, writeFileSync }
  from 'node:fs';
import { join } from 'node:path';
import { inflateSync, deflateSync } from 'node:zlib';
import { unzip, crc32 } from '../../src/board/zip.ts';
import {
  decodeMappyGfx, MappyVideo, VIDEO_W, VIDEO_H, SPRITE_A, SPRITE_B, SPRITE_C, ATTR_BASE, videoRamOffset,
} from '../../src/mappy/video.ts';

// ---- arguments ----------------------------------------------------------------------------------------------------
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const flag = (name) => args.includes(name);
const ROMS = opt('--roms'), DUMPS = opt('--dumps'), OUT = opt('--out');
const ONLY_SET = opt('--set'), ONLY_SCEN = opt('--scenario');
if (!ROMS || !DUMPS) {
  console.error('usage: node test/refcheck/video.mjs --roms <dir> --dumps <dir> [--out <dir>] [--set s] [--scenario n] '
    + '[--align] [--coverage] [--perf]');
  process.exit(2);
}

// ---- ROM chips, by size and CRC-32 (MAME -listxml, SPEC section 2) ---------------------------------------------------
const CHIPS = {
  superpac: { chars: [0x1000, 0x91c5935c], sprites: [0x2000, 0x670a42f2], palette: [32, 0x9ce22c46],
    charLookup: [256, 0x1253c5c1], spriteLookup: [256, 0xd4d7026f] },
  superpacm: { chars: [0x1000, 0x78337e74], sprites: [0x2000, 0x670a42f2], palette: [32, 0x9ce22c46],
    charLookup: [256, 0x1253c5c1], spriteLookup: [256, 0xd4d7026f] },
  pacnpal: { chars: [0x1000, 0xa36b96cb], sprites: [0x2000, 0xfb6f56e3], palette: [32, 0x52634b41],
    charLookup: [256, 0xac46203c], spriteLookup: [256, 0x686bde84] },
};

const pool = new Map();   // "size:crc" -> bytes
for (const name of readdirSync(ROMS)) {
  if (!name.toLowerCase().endsWith('.zip')) continue;
  let entries;
  try { entries = await unzip(readFileSync(join(ROMS, name))); } catch (e) { console.error(`skip ${name}: ${e.message}`); continue; }
  for (const e of entries) {
    if (crc32(e.data) !== e.crc) continue;
    pool.set(`${e.data.length}:${e.crc >>> 0}`, e.data);
  }
}

const videoFor = new Map();
function videoOf(set) {
  if (videoFor.has(set)) return videoFor.get(set);
  const want = CHIPS[set];
  if (!want) throw new Error(`unknown set ${set}`);
  const roms = {};
  for (const [k, [size, crc]] of Object.entries(want)) {
    const b = pool.get(`${size}:${crc >>> 0}`);
    if (!b) throw new Error(`${set}: chip ${k} (size ${size}, CRC ${crc.toString(16)}) not found in ${ROMS}`);
    roms[k] = b;
  }
  const v = new MappyVideo(decodeMappyGfx(roms));
  videoFor.set(set, v);
  return v;
}

// ---- PNG ------------------------------------------------------------------------------------------------------------
function readPng(file) {
  const b = readFileSync(file);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (b[i] !== sig[i]) throw new Error(`${file}: not a PNG`);
  let p = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0;
  const idat = [];
  while (p < b.length) {
    const len = b.readUInt32BE(p), kind = b.toString('latin1', p + 4, p + 8), data = b.subarray(p + 8, p + 8 + len);
    if (kind === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12];
    } else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || (type !== 2 && type !== 6) || interlace !== 0) {
    throw new Error(`${file}: unsupported PNG (depth ${depth}, colour type ${type}, interlace ${interlace})`);
  }
  const bpp = type === 6 ? 4 : 3, stride = w * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const px = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0, up = y ? px[dst - stride + x] : 0;
      const c = x >= bpp && y ? px[dst - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += up;
      else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) {
        const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      } else if (f !== 0) throw new Error(`${file}: bad filter ${f}`);
      px[dst + x] = v & 0xff;
    }
  }
  // to RGB
  if (bpp === 3) return { w, h, rgb: px };
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) { rgb[3 * i] = px[4 * i]; rgb[3 * i + 1] = px[4 * i + 1]; rgb[3 * i + 2] = px[4 * i + 2]; }
  return { w, h, rgb };
}

function writePng(file, w, h, rgb) {
  const raw = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const chunk = (kind, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const kd = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc32(kd) >>> 0);
    return Buffer.concat([len, kd, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

// ---- dumps ------------------------------------------------------------------------------------------------------------
class Dump {
  constructor(dir) {
    this.dir = dir;
    this.index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
    this.set = this.index.set;
    this.records = this.index.records;
    this.mainBytes = this.index.files['main.bin'].record_bytes;
    this.miscBytes = this.index.files['misc.bin'].record_bytes;
    this.fdMain = openSync(join(dir, 'main.bin'), 'r');
    this.fdMisc = openSync(join(dir, 'misc.bin'), 'r');
    const pngDir = join(dir, 'png');
    this.pngs = existsSync(pngDir)
      ? readdirSync(pngDir).filter((f) => /^\d+\.png$/.test(f)).map((f) => Number(f.slice(0, -4))).sort((a, b) => a - b)
      : [];
  }
  ram(n, into) { readSync(this.fdMain, into, 0, 0x2000, n * this.mainBytes); return into; }
  flip(n) { const b = Buffer.alloc(4); readSync(this.fdMisc, b, 0, 4, n * this.miscBytes); return b[3] !== 0; }
  png(n) { return readPng(join(this.dir, 'png', String(n).padStart(6, '0') + '.png')); }
  close() { closeSync(this.fdMain); closeSync(this.fdMisc); }
}

function scenarioDirs() {
  const out = [];
  for (const set of readdirSync(DUMPS).sort()) {
    const sd = join(DUMPS, set);
    if (!statSync(sd).isDirectory() || (ONLY_SET && set !== ONLY_SET)) continue;
    for (const scen of readdirSync(sd).sort()) {
      const d = join(sd, scen);
      if (ONLY_SCEN && scen !== ONLY_SCEN) continue;
      if (existsSync(join(d, 'index.json')) && existsSync(join(d, 'main.bin'))) out.push(d);
    }
  }
  return out;
}

// ---- comparison -----------------------------------------------------------------------------------------------------
const frame = new Uint32Array(VIDEO_W * VIDEO_H);
const frameBytes = new Uint8Array(frame.buffer);   // R, G, B, A per pixel
const ram = new Uint8Array(0x2000);

function diffAgainst(ref) {
  let count = 0, x0 = VIDEO_W, y0 = VIDEO_H, x1 = -1, y1 = -1;
  for (let i = 0; i < VIDEO_W * VIDEO_H; i++) {
    if (frameBytes[4 * i] !== ref.rgb[3 * i] || frameBytes[4 * i + 1] !== ref.rgb[3 * i + 1]
      || frameBytes[4 * i + 2] !== ref.rgb[3 * i + 2]) {
      count++;
      const x = i % VIDEO_W, y = Math.floor(i / VIDEO_W);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  return { count, box: count ? [x0, y0, x1, y1] : null };
}

function writeDiffImage(file, ref) {
  const W3 = VIDEO_W * 3, rgb = new Uint8Array(W3 * VIDEO_H * 3);
  for (let y = 0; y < VIDEO_H; y++) {
    for (let x = 0; x < VIDEO_W; x++) {
      const i = y * VIDEO_W + x, r = 3 * i, o = 4 * i;
      const same = frameBytes[o] === ref.rgb[r] && frameBytes[o + 1] === ref.rgb[r + 1] && frameBytes[o + 2] === ref.rgb[r + 2];
      const put = (col, c0, c1, c2) => { const d = 3 * (y * W3 + col * VIDEO_W + x); rgb[d] = c0; rgb[d + 1] = c1; rgb[d + 2] = c2; };
      put(0, ref.rgb[r], ref.rgb[r + 1], ref.rgb[r + 2]);
      put(1, frameBytes[o], frameBytes[o + 1], frameBytes[o + 2]);
      if (same) put(2, ref.rgb[r] >> 2, ref.rgb[r + 1] >> 2, ref.rgb[r + 2] >> 2);
      else put(2, 255, 0, 255);
    }
  }
  writePng(file, W3, VIDEO_H, rgb);
}

// ---- coverage: which special cases a record exercises -----------------------------------------------------------------
const FEATURES = [
  ['sprites', 'enabled sprites with pixels on screen (max per frame)'],
  ['many', 'frames with 8 or more sprites on screen'],
  ['overlap', 'pixels where two sprites\' opaque pixels meet (draw order)'],
  ['cutLeft', 'sprites cut by the left edge (native x < 0)'],
  ['cutRight', 'sprites cut by the right edge (native x > 287)'],
  ['cutTop', 'sprites cut by the top edge (native y < 0)'],
  ['cutBottom', 'sprites cut by the bottom edge (native y > 223)'],
  ['offscreen', 'enabled sprites entirely off screen'],
  ['xmsb', 'sprites on screen with X bit 8 set'],
  ['ywrap', 'sprites whose Y wraps through & 0xFF'],
  ['dblW', 'double-width sprites on screen'],
  ['dblH', 'double-height sprites on screen'],
  ['flipSpr', 'sprites with flip X or flip Y set'],
  ['code128', 'sprites on screen with code >= 128'],
  ['color64', 'sprites on screen with colour byte >= 64'],
  ['flipScreen', 'flipped frames'],
  ['flipScreenSpr', 'flipped frames with sprites on screen'],
  ['prioTiles', 'frames with priority tiles (attribute bit 6) on screen'],
  ['hidden', 'sprite pixels hidden by a priority tile'],
  ['eyesOver', 'sprite pixels with lookup 0/1 drawn over a priority tile pixel'],
];

function coverageOf(v, ramb, flip) {
  const gfx = v.gfx, f = {};
  for (const [k] of FEATURES) f[k] = 0;
  if (flip) f.flipScreen = 1;
  // tile priority per pixel, computed here independently of the renderer's tile layer
  let anyPrio = false;
  const cellPrio = new Uint8Array(36 * 28), cellOff = new Int16Array(36 * 28);
  for (let r = 0; r < 36; r++) for (let c = 0; c < 28; c++) {
    const i = r * 28 + c, o = videoRamOffset(flip ? 35 - r : r, flip ? 27 - c : c);
    cellOff[i] = o;
    if (ramb[ATTR_BASE + o] & 0x40) { cellPrio[i] = 1; anyPrio = true; }
  }
  if (anyPrio) f.prioTiles = 1;
  const tilePrioAt = (u, v2) => {
    const i = (v2 >> 3) * 28 + (u >> 3);
    if (!cellPrio[i]) return false;
    const o = cellOff[i], code = ramb[o], pens = (ramb[ATTR_BASE + o] & 0x3f) << 2;
    let du = u & 7, dv = v2 & 7;
    const glyphs = flip ? gfx.charsFlipped : gfx.chars;
    return gfx.charColor[pens | glyphs[code * 64 + dv * 8 + du]] !== 31;
  };
  const owner = new Int8Array(VIDEO_W * VIDEO_H).fill(-1);
  let onScreen = 0;
  for (let s = 0; s < 64; s++) {
    const c0 = ramb[SPRITE_C + 2 * s], c1 = ramb[SPRITE_C + 2 * s + 1];
    if (c1 & 2) continue;
    const sizex = (c0 >> 2) & 1, sizey = (c0 >> 3) & 1;
    let fx = c0 & 1, fy = (c0 >> 1) & 1;
    const raw = 257 - ramb[SPRITE_B + 2 * s] - 16 * sizey;
    const sx = ramb[SPRITE_B + 2 * s + 1] + ((c1 & 1) << 8) - 40, sy = (raw & 0xff) - 32;
    const w = 16 << sizex, h = 16 << sizey;
    const visible = sx < 288 && sx + w > 0 && sy < 224 && sy + h > 0;
    if (!visible) { f.offscreen++; continue; }
    onScreen++;
    if (sx < 0) f.cutLeft++;
    if (sx + w > 288) f.cutRight++;
    if (sy < 0) f.cutTop++;
    if (sy + h > 224) f.cutBottom++;
    if (c1 & 1) f.xmsb++;
    if (raw !== (raw & 0xff)) f.ywrap++;
    if (sizex) f.dblW++;
    if (sizey) f.dblH++;
    if (fx || fy) f.flipSpr++;
    if (ramb[SPRITE_A + 2 * s] >= 128) f.code128++;
    if (ramb[SPRITE_A + 2 * s + 1] >= 64) f.color64++;
    if (flip) { fx ^= 1; fy ^= 1; }
    const base = ramb[SPRITE_A + 2 * s] & ~sizex & ~(sizey << 1), pens = (ramb[SPRITE_A + 2 * s + 1] & 0x3f) << 2;
    for (let yy = 0; yy < h; yy++) {
      const Y = sy + yy;
      if (Y < 0 || Y >= 224) continue;
      for (let xx = 0; xx < w; xx++) {
        const X = sx + xx;
        if (X < 0 || X >= 288) continue;
        const qx = xx >> 4, qy = yy >> 4;
        const code = (base + 2 * (qy ^ (sizey & fy)) + (qx ^ (sizex & fx))) & 0x7f;
        const lx = xx & 15, ly = yy & 15;
        const pix = gfx.sprites[code * 256 + (fy ? 15 - ly : ly) * 16 + (fx ? 15 - lx : lx)];
        const l = gfx.spriteColor[pens | pix];
        if (l === 15) continue;
        const u = 223 - Y, p = X * VIDEO_W + u;
        if (owner[p] >= 0) f.overlap++;
        owner[p] = l;
      }
    }
  }
  // final topmost sprite pixel against the tile priority
  for (let p = 0; p < owner.length; p++) {
    const l = owner[p];
    if (l < 0) continue;
    if (!tilePrioAt(p % VIDEO_W, Math.floor(p / VIDEO_W))) continue;
    if (l > 1) f.hidden++; else f.eyesOver++;
  }
  f.sprites = onScreen;
  f.many = onScreen >= 8 ? 1 : 0;
  if (flip && onScreen) f.flipScreenSpr = 1;
  return f;
}

function newTally() { const t = {}; for (const [k] of FEATURES) t[k] = { frames: 0, total: 0, max: 0, first: [] }; return t; }
function addTally(t, f, n) {
  for (const [k] of FEATURES) {
    const v = f[k];
    if (!v) continue;
    const e = t[k];
    e.frames++; e.total += v; if (v > e.max) e.max = v;
    if (e.first.length < 6) e.first.push(n);
  }
}

// ---- main -------------------------------------------------------------------------------------------------------------
if (OUT) mkdirSync(OUT, { recursive: true });
let totalShots = 0, totalExact = 0, failures = 0;
const coverageLines = [], perfLines = [];
for (const dir of scenarioDirs()) {
  const d = new Dump(dir);
  const name = `${d.set}/${dir.split(/[\\/]/).pop()}`;
  let v;
  try { v = videoOf(d.set); } catch (e) { console.log(`${name}: SKIPPED (${e.message})`); failures++; d.close(); continue; }
  let exact = 0;
  const bad = [];
  const align = { prev: 0, same: 0, next: 0, moving: 0, movingSameOnly: 0 };
  for (const n of d.pngs) {
    if (n >= d.records) { bad.push(`png ${n} has no record`); continue; }
    const ref = d.png(n);
    if (ref.w !== VIDEO_W || ref.h !== VIDEO_H) { bad.push(`png ${n} is ${ref.w}x${ref.h}`); continue; }
    v.render(d.ram(n, ram), d.flip(n), frame);
    const res = diffAgainst(ref);
    if (res.count === 0) exact++;
    else {
      bad.push(`record ${n}${d.flip(n) ? ' (flipped)' : ''}: ${res.count} pixels differ, box x ${res.box[0]}-${res.box[2]} y ${res.box[1]}-${res.box[3]}`);
      if (OUT) writeDiffImage(join(OUT, `${d.set}-${dir.split(/[\\/]/).pop()}-${String(n).padStart(6, '0')}.png`), ref);
    }
    if (flag('--align')) {
      const m = [];
      for (const k of [n - 1, n + 1]) {
        if (k < 0 || k >= d.records) { m.push(null); continue; }
        v.render(d.ram(k, ram), d.flip(k), frame);
        m.push(diffAgainst(ref).count === 0);
      }
      if (m[0]) align.prev++;
      if (res.count === 0) align.same++;
      if (m[1]) align.next++;
      // a frame "moves" when neither neighbour gives the same picture; there only one record can be the right one
      if (m[0] === false && m[1] === false) { align.moving++; if (res.count === 0) align.movingSameOnly++; }
    }
  }
  totalShots += d.pngs.length; totalExact += exact;
  if (bad.length) failures++;
  console.log(`${name}: ${d.pngs.length} screenshots, ${exact} exact${bad.length ? ', MISMATCH' : ''}`);
  for (const b of bad.slice(0, 20)) console.log(`    ${b}`);
  if (bad.length > 20) console.log(`    ... ${bad.length - 20} more`);
  if (flag('--align')) {
    console.log(`    align: record n matches ${align.same}/${d.pngs.length}, n-1 matches ${align.prev}, n+1 matches ${align.next}; `
      + `on ${align.moving} screenshots where both neighbours differ, record n matches ${align.movingSameOnly}`);
  }
  if (flag('--coverage')) {
    const shots = newTally(), all = newTally();
    const shotSet = new Set(d.pngs);
    const big = Buffer.alloc(d.mainBytes * 256), flips = Buffer.alloc(d.miscBytes * 256);
    for (let n0 = 0; n0 < d.records; n0 += 256) {
      const cnt = Math.min(256, d.records - n0);
      readSync(d.fdMain, big, 0, cnt * d.mainBytes, n0 * d.mainBytes);
      readSync(d.fdMisc, flips, 0, cnt * d.miscBytes, n0 * d.miscBytes);
      for (let k = 0; k < cnt; k++) {
        const n = n0 + k;
        const rb = new Uint8Array(big.buffer, big.byteOffset + k * d.mainBytes, 0x2000);
        const f = coverageOf(v, rb, flips[k * d.miscBytes + 3] !== 0);
        addTally(all, f, n);
        if (shotSet.has(n)) addTally(shots, f, n);
      }
    }
    coverageLines.push(`${name} (${d.pngs.length} screenshots, ${d.records} records)`);
    for (const [k, label] of FEATURES) {
      const s = shots[k], a = all[k];
      coverageLines.push(`    ${k.padEnd(13)} screenshots: ${String(s.frames).padStart(4)} frames (max ${s.max})`
        + `   all records: ${String(a.frames).padStart(5)} frames (max ${a.max}) first ${a.first.join(',')}   ${label}`);
    }
  }
  if (flag('--perf')) {
    const recs = d.pngs.length ? d.pngs : [0];
    const rams = recs.map((n) => d.ram(n, new Uint8Array(0x2000))), flipsP = recs.map((n) => d.flip(n));
    const time = (fresh) => {
      const t0 = performance.now();
      let k = 0;
      for (let i = 0; i < 3000; i++) {
        if (fresh) v.invalidate();
        v.render(rams[k], flipsP[k], frame);
        if (i % 30 === 29) k = (k + 1) % rams.length;   // a new picture every 30 frames, as in play
      }
      return (performance.now() - t0) / 3000;
    };
    time(false);
    perfLines.push(`${name}: ${time(false).toFixed(3)} ms/frame with the tile cache, ${time(true).toFixed(3)} ms/frame redrawing every tile`);
  }
  d.close();
}
if (coverageLines.length) { console.log('\ncoverage'); for (const l of coverageLines) console.log(l); }
if (perfLines.length) { console.log('\nperformance (Node, this machine)'); for (const l of perfLines) console.log('  ' + l); }
console.log(`\n${totalExact}/${totalShots} screenshots exact`);
if (totalShots === 0) console.log('no screenshots found: check --dumps, --set and --scenario');
if (failures || totalShots === 0 || totalExact !== totalShots) { console.log('VIDEO REFCHECK FAILED'); process.exit(1); }
console.log('VIDEO REFCHECK OK');
