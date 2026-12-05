// Pixel check of the Pac-Man board renderer (src/board/render.ts, gfx.ts, spritepos.ts and the decoders in
// romset.ts) against MAME 0.289's own screenshots, on a real browser canvas in headless Chrome.
//
//   node test/refcheck/pac-video.mjs --roms <dir> --dumps <dir> [--out <dir>] [--set <set>] [--scenario <name>]
//                                    [--match <regex>] [--align] [--coverage] [--paused] [--mame-palette <dir>]
//                                    [--chrome <exe>]
//
// --roms     folder holding pacman.zip, mspacman.zip and pacplus.zip (MAME sets). Only those three file names are
//            read; nothing else in the folder is opened.
// --dumps    folder of MAME dumps <set>/<scenario>/ with ram.bin (4 KB per record: RAM 0x4000-0x4FFF, 0x4800-0x4BFF
//            zero), io.bin (64 bytes per record: sprite coordinates 0x5060-0x506F at 32-47, the 74LS259 latch byte
//            at 48, m_flipscreen at 53, the ports latched for the next frame at 56-59) and png/<record>.png, as
//            the reference rig's pacdump.lua writes them (the layout test/lockstep/pac.ts reads). Every scenario
//            folder two levels down that has a png folder is checked.
// --set, --scenario  only that set, only that scenario folder; --match: only scenario folders whose name matches.
// --out      write MAME | ours | difference (magenta) side by side for each screenshot that differs.
// --align    also render records n-1 and n+1 for each screenshot n and count which of the three match.
// --coverage count the special cases the screenshots exercise, with an independent model of MAME's drawing
//            (pac-video-model.mjs): what each screenshot shows, and how many screenshots would show an error in
//            each drawing rule (the model re-draws the screenshot with that one rule changed).
// --paused   also render every screenshot with PAUSED on and report where it differs from MAME (on purpose).
// --mame-palette  folder with MAME's palette per set, <set>.txt with lines "pen <n> indirect <i> color <aarrggbb>"
//            (MAME's Lua palette API: pen_indirect, pen_color): compare the app's colours of all 128 pens with MAME's.
// --chrome   Chrome to use (default: CHROME_PATH or the usual install path).
//
// How the page gets the renderer: this tool bundles pac-video-page.mjs with the app's own Vite (vite.build, target
// es2022, minified, as the release build) and serves it with the ROM zips on 127.0.0.1. The page imports the ROM
// zips with importRomBuffers, builds the game with buildGamePack, sets its graphics with setGfxPack and
// resetRenderCache as PacMachine does, makes a real Board with createBoard and, for each record, copies the record's
// RAM into board.mem, its sprite coordinates into board.spriteXY and its latch byte into board.latch, then calls
// renderBoard(ctx, board, false) on a 224 x 288 canvas made as src/app/crt.ts makes its frame canvas. The tile cache
// in render.ts and gfx.ts stays live between renders, as in the app. Not covered: the scaling onto #screen and the
// CRT shader, which have no counterpart in MAME's 1:1 screenshot.
//
// Screenshot png/<n>.png is MAME's picture saved in the frame notifier of record n; it is compared with the picture
// rendered from record n. A picture matches when the SHA-256 of its RGB bytes equals that of MAME's PNG; the first
// screenshot of each scenario, and every one that differs, is also compared byte by byte.
//
// Examples, from the repository:
//   node test/refcheck/pac-video.mjs --roms <roms> --dumps <dumps> --align --coverage --paused
//   node test/refcheck/pac-video.mjs --roms <roms> --dumps <dumps> --set pacman --scenario pacman-play --out <dir>
//
// It prints one line per scenario and ends with PAC VIDEO REFCHECK OK (exit 0) when every screenshot matches
// exactly, or PAC VIDEO REFCHECK FAILED (exit 1). Wrong arguments exit 2. It writes nothing except into --out.
import { readFileSync, readdirSync, existsSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import http from 'node:http';
import { unzip, crc32 } from '../../src/board/zip.ts';
import { launchChrome, DEFAULT_CHROME } from '../e2e/lib.mjs';
import { readPng } from '../e2e/png.mjs';
import * as M from './pac-video-model.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');

// ---- arguments ----------------------------------------------------------------------------------------------------
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const flag = (name) => args.includes(name);
const ROMS = opt('--roms'), DUMPS = opt('--dumps'), OUT = opt('--out'), PALDIR = opt('--mame-palette');
const ONLY_SET = opt('--set'), ONLY_SCEN = opt('--scenario'), MATCH = opt('--match') ? new RegExp(opt('--match')) : null;
const ALIGN = flag('--align'), COVERAGE = flag('--coverage'), PAUSED = flag('--paused');
if (!ROMS || !DUMPS || !existsSync(ROMS) || !existsSync(DUMPS)) {
  console.error('usage: node test/refcheck/pac-video.mjs --roms <dir> --dumps <dir> [--out <dir>] [--set s] '
    + '[--scenario n] [--match re] [--align] [--coverage] [--paused] [--mame-palette <dir>] [--chrome <exe>]');
  process.exit(2);
}

// ---- the three sets: the app's game kind, and the chips the model reads (MAME ROM_LOAD names and CRCs) -----------
const SETS = {
  pacman: { kind: 'pacman', chips: { c5e: 0x0c944964, c5f: 0x958fedf9, p7f: 0x2fc650bd, p4a: 0x3eb3a8e4 } },
  mspacman: { kind: 'mspac', chips: { c5e: 0x5c281d01, c5f: 0x615af909, p7f: 0x2fc650bd, p4a: 0x3eb3a8e4 } },
  pacplus: { kind: 'pacplus', chips: { c5e: 0x022c35da, c5f: 0x4de65cdd, p7f: 0x063dd53a, p4a: 0xe271a166 } },
};
const W = M.UW, H = M.UH;

const modelFor = new Map();
async function modelOf(set) {
  if (modelFor.has(set)) return modelFor.get(set);
  const entries = await unzip(readFileSync(join(ROMS, `${set}.zip`)));
  const byCrc = new Map(entries.filter((e) => crc32(e.data) === e.crc).map((e) => [e.crc >>> 0, e.data]));
  const c = {};
  for (const [k, crc] of Object.entries(SETS[set].chips)) {
    c[k] = byCrc.get(crc >>> 0);
    if (!c[k]) throw new Error(`${set}.zip: no chip with CRC ${crc.toString(16)}`);
  }
  const m = { gfx: M.decodeGfx(c.c5e, c.c5f), pal: M.decodePalette(c.p7f, c.p4a) };
  modelFor.set(set, m);
  return m;
}

// ---- PNG out --------------------------------------------------------------------------------------------------------
function writePng(file, w, h, rgb) {
  const raw = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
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

function mameRgb(file) {
  const p = readPng(readFileSync(file));
  const rgb = new Uint8Array(p.width * p.height * 3);
  for (let i = 0; i < p.width * p.height; i++) {
    rgb[3 * i] = p.rgba[4 * i]; rgb[3 * i + 1] = p.rgba[4 * i + 1]; rgb[3 * i + 2] = p.rgba[4 * i + 2];
  }
  return { w: p.width, h: p.height, rgb };
}
const sha = (u8) => createHash('sha256').update(u8).digest('hex');

function diff(a, b, w = W, h = H) {
  let count = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < w * h; i++) {
    if (a[3 * i] !== b[3 * i] || a[3 * i + 1] !== b[3 * i + 1] || a[3 * i + 2] !== b[3 * i + 2]) {
      count++;
      const x = i % w, y = Math.floor(i / w);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  return { count, box: count ? [x0, y0, x1, y1] : null };
}
const boxText = (b) => `x ${b[0]}-${b[2]} y ${b[1]}-${b[3]}`;

function writeDiffImage(file, mame, ours) {
  const W3 = W * 3, rgb = new Uint8Array(W3 * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const r = 3 * (y * W + x);
      const same = mame[r] === ours[r] && mame[r + 1] === ours[r + 1] && mame[r + 2] === ours[r + 2];
      const put = (col, c0, c1, c2) => { const d = 3 * (y * W3 + col * W + x); rgb[d] = c0; rgb[d + 1] = c1; rgb[d + 2] = c2; };
      put(0, mame[r], mame[r + 1], mame[r + 2]);
      put(1, ours[r], ours[r + 1], ours[r + 2]);
      if (same) put(2, mame[r] >> 2, mame[r + 1] >> 2, mame[r + 2] >> 2); else put(2, 255, 0, 255);
    }
  }
  writePng(file, W3, H, rgb);
}

// orientation probe: our picture turned or mirrored, against MAME's
function transformed(rgb, kind) {
  const o = new Uint8Array(rgb.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = kind === 'rot180' || kind === 'mirrorX' ? W - 1 - x : x;
    const sy = kind === 'rot180' || kind === 'mirrorY' ? H - 1 - y : y;
    const s = 3 * (sy * W + sx), d = 3 * (y * W + x);
    o[d] = rgb[s]; o[d + 1] = rgb[s + 1]; o[d + 2] = rgb[s + 2];
  }
  return o;
}

// ---- dumps ------------------------------------------------------------------------------------------------------------
class Dump {
  constructor(dir) {
    this.dir = dir;
    this.ramAll = readFileSync(join(dir, 'ram.bin'));
    this.ioAll = readFileSync(join(dir, 'io.bin'));
    this.records = this.ramAll.length / 4096;
    if (this.ioAll.length / 64 !== this.records) throw new Error(`${dir}: ram.bin has ${this.records} records, io.bin ${this.ioAll.length / 64}`);
    this.pngs = readdirSync(join(dir, 'png')).filter((f) => /^\d+\.png$/.test(f)).map((f) => Number(f.slice(0, -4)))
      .sort((a, b) => a - b);
  }
  ram(n) { return this.ramAll.subarray(n * 4096, (n + 1) * 4096); }
  io(n) { return this.ioAll.subarray(n * 64, (n + 1) * 64); }
  png(n) { return join(this.dir, 'png', String(n).padStart(6, '0') + '.png'); }
}

function scenarioDirs() {
  const out = [];
  for (const set of readdirSync(DUMPS).sort()) {
    const sd = join(DUMPS, set);
    if (!statSync(sd).isDirectory() || (ONLY_SET && set !== ONLY_SET)) continue;
    if (!SETS[set]) { console.log(`${set}: not a Pac-Man board set, skipped`); continue; }
    for (const scen of readdirSync(sd).sort()) {
      const d = join(sd, scen);
      if ((ONLY_SCEN && scen !== ONLY_SCEN) || (MATCH && !MATCH.test(scen))) continue;
      if (existsSync(join(d, 'ram.bin')) && existsSync(join(d, 'io.bin')) && existsSync(join(d, 'png'))) out.push({ set, scen, dir: d });
    }
  }
  return out;
}

// ---- the page: bundle, serve, Chrome --------------------------------------------------------------------------------
async function bundlePage() {
  const { build } = await import('vite');
  const res = await build({
    configFile: false, root: REPO, logLevel: 'warn', mode: 'production', publicDir: false,
    build: { write: false, target: 'es2022', minify: true, copyPublicDir: false, reportCompressedSize: false,
      lib: { entry: join(HERE, 'pac-video-page.mjs'), formats: ['es'], fileName: () => 'page.js' } },
  });
  const outs = (Array.isArray(res) ? res : [res]).flatMap((r) => r.output);
  const entry = outs.find((c) => c.type === 'chunk' && c.isEntry);
  if (!entry || outs.filter((c) => c.type === 'chunk').length !== 1) throw new Error('the page bundle is not one chunk');
  return entry.code;
}

function servePage(code) {
  const zips = new Set(Object.keys(SETS).map((s) => `${s}.zip`));
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>pac-video</title><script type="module" src="page.js"></script>');
    } else if (u.pathname === '/page.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      res.end(code);
    } else if (u.pathname.startsWith('/rom/') && zips.has(u.pathname.slice(5))) {
      res.writeHead(200, { 'content-type': 'application/zip' });
      res.end(readFileSync(join(ROMS, u.pathname.slice(5))));
    } else { res.writeHead(404); res.end(); }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${server.address().port}/`, server })));
}

class Tab {
  static async open(chrome, url) {
    const { cdp } = chrome;
    const { targetId } = await cdp.send('Target.createTarget', { url });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const t = new Tab(cdp, sessionId);
    for (let k = 0; k < 400; k++) {
      try { if (await t.eval('window.__pvReady === true')) return t; } catch { /* loading */ }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('the check page did not load');
  }
  constructor(cdp, sessionId) { this.cdp = cdp; this.sessionId = sessionId; }
  async eval(expr) {
    const r = await this.cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, this.sessionId);
    if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  }
}

// ---- coverage --------------------------------------------------------------------------------------------------------
const FEATURES = [
  ['flipped', 'flip latch set (cocktail, player 2)'],
  ['flippedSprites', 'flipped, with sprite pixels on screen'],
  ['sprites', 'any sprite pixel on screen'],
  ['cutTop', 'a sprite (its second copy) cut by the clip at upright row 16'],
  ['cutBottom', 'a sprite cut by the clip at upright row 271'],
  ['cutLeft', 'a sprite cut by the left edge'],
  ['cutRight', 'a sprite cut by the right edge'],
  ['wrapCopy', 'the second copy (256 up) of a sprite shows pixels'],
  ['slot012', 'sprite 0, 1 or 2 shows pixels (one-pixel offset)'],
  ['flipBit0', 'a sprite on screen with flip bit 0 (upright flip Y)'],
  ['flipBit1', 'a sprite on screen with flip bit 1 (upright flip X)'],
  ['overlap', 'two sprites\' opaque pixels meet'],
  ['overlapColour', 'two sprites meet in different colours (order decides)'],
  ['maskedPens', 'a sprite on screen has non-zero pens made transparent by lookup 0'],
  ['colorHigh', 'colour RAM bytes with bits 5-7 set in cells on screen'],
  ['spriteColorHigh', 'a sprite on screen with colour byte bits 5-7 set'],
  ['intermission', 'intermission (0x4E00 = 3, 0x4E04 = 0x20-0x22)'],
  ['service', 'service switch on (test screens)'],
  ['grid', 'the crosshatch test grid'],
  ['selftest', 'start-up self-test running (IM2 vector byte 0xFA, service switch off)'],
  ['garbage', 'start-up RAM test patterns on screen (self-test, more than one tile code)'],
  ['flippedCut', 'flipped, with a sprite cut by the left or right edge'],
  ['flippedOverlap', 'flipped, with two sprites meeting in different colours'],
  ['flippedIntermission', 'flipped intermission (player 2)'],
];

function newCov() {
  const c = { shots: 0, pictures: new Set(), f: {}, abl: {}, palette: new Array(32).fill(0),
    tileRows: new Array(32).fill(0), spriteRows: new Array(32).fill(0), slots: new Array(8).fill(0),
    tileCodes: new Set(), spriteCodes: new Set(), modelExact: 0, modelBad: [] };
  for (const [k] of FEATURES) c.f[k] = { n: 0, pics: new Set(), first: [] };
  for (const k of Object.keys(M.ABLATIONS)) c.abl[k] = { n: 0, pics: new Set(), first: [] };
  return c;
}
const note = (e, where, pic) => { e.n++; e.pics.add(pic); if (e.first.length < 4) e.first.push(where); };

/** Count what screenshot n of dump d shows. `pic` is the SHA-256 of MAME's picture (distinct pictures are counted
 *  apart: every scenario of a set boots the same way, and attract and speedup repeat parts of other scenarios). */
function coverage(cov, model, d, n, where, mame, pic) {
  const { gfx, pal } = model;
  const ram = d.ram(n), io = d.io(n);
  const base = M.drawNative(gfx, pal, ram, io);
  const up = M.upright(base.layer);
  cov.shots++;
  cov.pictures.add(pic);
  if (diff(M.toRgb(pal, up.idx), mame).count === 0) cov.modelExact++; else if (cov.modelBad.length < 10) cov.modelBad.push(where);
  // what is on screen
  const pals = new Set(), trow = new Set(), srow = new Set();
  for (let i = 0; i < up.idx.length; i++) {
    pals.add(up.idx[i]);
    if (up.src[i] === 8) trow.add(up.row[i]); else srow.add(up.row[i]);
  }
  for (const p of pals) cov.palette[p]++;
  for (const r of trow) cov.tileRows[r]++;
  for (const r of srow) cov.spriteRows[r]++;
  for (const o of M.VISIBLE_OFFSETS) cov.tileCodes.add(ram[o]);
  const f = {};
  const vis = base.sprites.filter((s) => s.opaque + s.wrapVisible > 0);
  for (const s of vis) { cov.spriteCodes.add(s.code); cov.slots[s.slot]++; }
  f.flipped = ((io[48] >> 3) & 1) === 1;
  f.sprites = vis.length > 0;
  f.flippedSprites = f.flipped && f.sprites;
  f.cutTop = vis.some((s) => s.cut.top || (s.wrapVisible && s.cut.wrapTop)); f.cutBottom = vis.some((s) => s.cut.bottom);
  f.cutLeft = vis.some((s) => s.cut.left); f.cutRight = vis.some((s) => s.cut.right);
  f.wrapCopy = vis.some((s) => s.wrapVisible);
  f.slot012 = vis.some((s) => s.slot <= 2);
  f.flipBit0 = vis.some((s) => s.fx); f.flipBit1 = vis.some((s) => s.fy);
  const ov = M.overlaps(gfx, pal, ram, io);
  f.overlap = ov.meet > 0; f.overlapColour = ov.differ > 0;
  f.maskedPens = vis.some((s) => s.maskedPens);
  let high = false;
  for (const o of M.VISIBLE_OFFSETS) if (ram[0x400 + o] & 0xe0) { high = true; break; }
  f.colorHigh = high;
  f.spriteColorHigh = vis.some((s) => s.colorByte & 0xe0);
  f.intermission = ram[0xe00] === 3 && ram[0xe04] >= 0x20 && ram[0xe04] <= 0x22;
  const in1 = n > 0 ? d.io(n - 1)[57] : 0xff;   // the ports latched at record n-1 are frame n's
  f.service = (in1 & 0x10) === 0;
  let gridCells = 0;
  const codes = new Set();
  for (let o = 0; o < 0x400; o++) { if (ram[o] >= 0x3c && ram[o] <= 0x3f) gridCells++; codes.add(ram[o]); }
  f.grid = gridCells >= 1000;
  f.selftest = io[50] === 0xfa && !f.service;
  f.garbage = io[50] === 0xfa && codes.size > 1 && !f.grid && ram[0xe00] !== 1;
  f.flippedCut = f.flipped && (f.cutLeft || f.cutRight);
  f.flippedOverlap = f.flipped && f.overlapColour;
  f.flippedIntermission = f.flipped && f.intermission;
  for (const [k] of FEATURES) if (f[k]) note(cov.f[k], where, pic);
  // ablations: the screenshots where changing one rule changes the picture
  for (const k of Object.keys(M.ABLATIONS)) {
    if (k === 'tileFlip' && !f.flipped) continue;                   // no flip: the rule cannot act
    if (k === 'colorMask' && !high && !base.sprites.some((s) => s.colorByte & 0xe0)) continue;
    const alt = M.drawNative(gfx, pal, ram, io, { [k]: true }, base.tiles);
    if (!M.sameColours(pal, alt.layer, base.layer)) note(cov.abl[k], where, pic);
  }
}

function printCoverage(name, cov) {
  console.log(`\ncoverage ${name}: ${cov.shots} screenshots, ${cov.pictures.size} distinct pictures; the model matches MAME in `
    + `${cov.modelExact}` + (cov.modelBad.length ? ` (first that differ: ${cov.modelBad.join(', ')})` : ''));
  console.log('  feature               shots distinct');
  const line = (k, e, label) => console.log(`    ${k.padEnd(19)} ${String(e.n).padStart(6)} ${String(e.pics.size).padStart(8)}  ${label}`
    + `${e.first.length ? `   first ${e.first.join(', ')}` : ''}`);
  for (const [k, label] of FEATURES) line(k, cov.f[k], label);
  console.log('  screenshots that would show an error in each rule (the model with that rule changed):');
  for (const [k, label] of Object.entries(M.ABLATIONS)) line(k, cov.abl[k], label);
  console.log(`  sprite slots with pixels on screen (screenshots per slot 0-7): ${cov.slots.join(' ')}`);
  console.log(`  palette entries on screen (screenshots per entry 0-15; 16-31 cannot be reached, the lookup is 4 bits): `
    + `${cov.palette.slice(0, 16).join(' ')}` + (cov.palette.slice(16).some((v) => v) ? ` ERROR: 16-31 ${cov.palette.slice(16).join(' ')}` : ''));
  console.log(`  tile lookup rows on screen (per row 0-31): ${cov.tileRows.join(' ')}`);
  console.log(`  sprite lookup rows on screen (per row 0-31): ${cov.spriteRows.join(' ')}`);
  console.log(`  distinct tile codes on screen: ${cov.tileCodes.size} of 256; distinct sprite codes on screen: ${cov.spriteCodes.size} of 64`);
}

// ---- main -------------------------------------------------------------------------------------------------------------
const scenarios = scenarioDirs();
if (OUT) mkdirSync(OUT, { recursive: true });
let totalShots = 0, totalExact = 0, failures = 0;
const alignTotal = { shots: 0, prev: 0, same: 0, next: 0, moving: 0, movingSame: 0 };
const pausedTotal = [false, true].map((flipped) => ({ flipped, shots: 0, differ: 0, min: Infinity, max: 0, box: null }));
const covBySet = new Map(), covAll = newCov();
const probedSets = new Set();
let batchId = 0;
let chrome = null, server = null;
const t0 = Date.now();
try {
  const code = await bundlePage();
  const srv = await servePage(code);
  server = srv.server;
  chrome = await launchChrome(opt('--chrome') || DEFAULT_CHROME);
  const tab = await Tab.open(chrome, srv.url);
  let current = null;
  for (const { set, scen, dir } of scenarios) {
    const name = `${set}/${scen}`;
    if (current !== set) {
      const info = await tab.eval(`__pv.init(${JSON.stringify(SETS[set].kind)}, ['rom/${set}.zip'])`);
      if (info.errors.length) throw new Error(`${set}.zip: ${info.errors.join('; ')}`);
      console.log(`${set}: the app imported ${info.added.length} chips from ${set}.zip; picture ${info.w} x ${info.h}`);
      if (PALDIR) {
        const file = join(PALDIR, `${set}.txt`);
        if (!existsSync(file)) console.log(`    palette: no ${file}`);
        else {
          const mame = new Map();
          for (const l of readFileSync(file, 'utf8').split(/\r?\n/)) {
            const m = /^pen (\d+) indirect (\d+) color ([0-9a-f]{8})$/.exec(l);
            if (m) mame.set(Number(m[1]), { ind: Number(m[2]), rgb: m[3].slice(2).toUpperCase() });
          }
          const app = await tab.eval('__pv.palette()');
          const model = await modelOf(set);
          let same = 0, look = 0, modelSame = 0;
          const bad = [];
          for (let pen = 0; pen < 128; pen++) {
            const c = pen >> 2, k = pen & 3, mm = mame.get(pen);
            if (app.palette[c][k] === `#${mm.rgb}`) same++; else if (bad.length < 8) bad.push(`pen ${pen}: app ${app.palette[c][k]}, MAME #${mm.rgb}`);
            if (app.lookup[c][k] === mm.ind) look++;
            const [r, g, b] = model.pal.rgb[model.pal.lookup[pen]];
            if (((r << 16) | (g << 8) | b) === parseInt(mm.rgb, 16)) modelSame++;
          }
          console.log(`    palette: app colours equal MAME's for ${same} of 128 pens (colour codes 0-31), lookup entries for ${look} of 128; `
            + `the model's for ${modelSame} of 128${bad.length ? `; ${bad.join('; ')}` : ''}`);
          if (same !== 128 || look !== 128) failures++;
        }
      }
      current = set;
    }
    const d = new Dump(dir);
    const model = COVERAGE ? await modelOf(set) : null;
    if (COVERAGE && !covBySet.has(set)) covBySet.set(set, newCov());
    let latchFlipMismatch = 0;
    for (let n = 0; n < d.records; n++) { const io = d.io(n); if (((io[48] >> 3) & 1) !== (io[53] & 1)) latchFlipMismatch++; }
    let exact = 0, firstChecked = false;
    const notes = [];
    const bad = [];
    const align = { prev: 0, same: 0, next: 0, moving: 0, movingSame: 0 };
    // chunks of screenshots; Chrome renders chunk i + 1 while this side checks chunk i
    const CHUNK = 16, chunks = [];
    for (let c0 = 0; c0 < d.pngs.length; c0 += CHUNK) {
      const shots = d.pngs.slice(c0, c0 + CHUNK).filter((n) => {
        if (n < d.records) return true;
        bad.push(`png ${n} has no record`);
        return false;
      });
      const recs = [];
      for (const n of shots) for (const k of ALIGN ? [n - 1, n, n + 1] : [n]) if (k >= 0 && k < d.records && !recs.includes(k)) recs.push(k);
      chunks.push({ id: ++batchId, shots, recs });
    }
    const start = (c) => {
      const b64 = (k) => [Buffer.from(d.ram(k)).toString('base64'), Buffer.from(d.io(k)).toString('base64')];
      const list = c.recs.map((k) => [...b64(k), false, null]);
      if (PAUSED) for (const n of c.shots) list.push([...b64(n), true, c.recs.indexOf(n)]);
      return tab.eval(`__pv.render(${c.id}, ${JSON.stringify(list)})`);
    };
    let pending = chunks.length ? start(chunks[0]) : null;
    for (let ci = 0; ci < chunks.length; ci++) {
      const { id, shots, recs } = chunks[ci];
      const res = await pending;
      if (ci + 1 < chunks.length) pending = start(chunks[ci + 1]);
      const hashOf = new Map(recs.map((k, i) => [k, res[i][0]]));
      for (const [, notOpaque] of res) if (notOpaque) bad.push(`a render had ${notOpaque} pixels that are not opaque`);
      for (let si = 0; si < shots.length; si++) {
        const n = shots[si];
        const ref = mameRgb(d.png(n));
        if (ref.w !== W || ref.h !== H) { bad.push(`png ${n} is ${ref.w} x ${ref.h}, the app draws ${W} x ${H}`); continue; }
        const refHash = sha(ref.rgb);
        const ok = hashOf.get(n) === refHash;
        const where = `${scen}:${n}`;
        if (!firstChecked || !ok || !probedSets.has(set)) {
          const ours = Buffer.from(await tab.eval(`__pv.pixels(${id}, ${recs.indexOf(n)})`), 'base64');
          const r = diff(ours, ref.rgb);
          if ((r.count === 0) !== ok) bad.push(`record ${n}: the hash and the bytes disagree`);
          firstChecked = true;
          if (r.count) {
            bad.push(`record ${n}${(d.io(n)[48] >> 3) & 1 ? ' (flipped)' : ''}: ${r.count} pixels differ, box ${boxText(r.box)}`);
            if (OUT) writeDiffImage(join(OUT, `${set}-${scen}-${String(n).padStart(6, '0')}.png`), ref.rgb, ours);
          }
          // orientation probe on the first screenshot that matches and is not left-right or top-bottom symmetric
          if (!probedSets.has(set) && r.count === 0) {
            const t = ['rot180', 'mirrorX', 'mirrorY'].map((k) => [k, diff(transformed(ours, k), ref.rgb).count]);
            if (t.every(([, c]) => c > 0)) {
              probedSets.add(set);
              notes.push(`orientation, record ${n}: 0 pixels differ as drawn; ${t.map(([k, c]) => `${c} if ${k}`).join(', ')}`);
            }
          }
        }
        if (ok) exact++;
        if (ALIGN) {
          const m = [n - 1, n + 1].map((k) => (k < 0 || k >= d.records ? null : hashOf.get(k) === refHash));
          if (m[0]) align.prev++;
          if (ok) align.same++;
          if (m[1]) align.next++;
          if (m[0] === false && m[1] === false) { align.moving++; if (ok) align.movingSame++; }
        }
        if (PAUSED) {
          // where PAUSED changes our picture; that is where it differs from MAME's when ours is exact
          const pk = recs.length + si, p = res[pk][2];
          const r = ok ? { count: p[0], box: p[0] ? p.slice(1) : null }
            : diff(Buffer.from(await tab.eval(`__pv.pixels(${id}, ${pk})`), 'base64'), ref.rgb);
          const pt = pausedTotal[(d.io(n)[48] >> 3) & 1];
          pt.shots++;
          if (r.count) {
            pt.differ++;
            pt.min = Math.min(pt.min, r.count); pt.max = Math.max(pt.max, r.count);
            const b = pt.box;
            pt.box = b ? [Math.min(b[0], r.box[0]), Math.min(b[1], r.box[1]), Math.max(b[2], r.box[2]), Math.max(b[3], r.box[3])] : r.box;
          }
        }
        if (COVERAGE) {
          coverage(covBySet.get(set), model, d, n, where, ref.rgb, refHash);
          coverage(covAll, model, d, n, `${set}/${where}`, ref.rgb, refHash);
        }
      }
      await tab.eval(`__pv.free(${id})`);
    }
    totalShots += d.pngs.length; totalExact += exact;
    if (bad.length || latchFlipMismatch) failures++;
    console.log(`${name}: ${d.pngs.length} screenshots, ${exact} exact${bad.length ? ', MISMATCH' : ''}`
      + (latchFlipMismatch ? `; latch bit 3 and MAME's m_flipscreen disagree in ${latchFlipMismatch} records` : ''));
    for (const b of notes) console.log(`    ${b}`);
    for (const b of bad.slice(0, 20)) console.log(`    ${b}`);
    if (bad.length > 20) console.log(`    ... ${bad.length - 20} more`);
    if (ALIGN) {
      console.log(`    align: record n matches ${align.same}/${d.pngs.length}, n-1 matches ${align.prev}, n+1 matches ${align.next}; `
        + `on ${align.moving} screenshots where both neighbours differ, record n matches ${align.movingSame}`);
      for (const k of Object.keys(align)) alignTotal[k] += align[k];
      alignTotal.shots += d.pngs.length;
    }
  }
} finally {
  if (chrome) await chrome.close();
  if (server) server.close();
}
if (ALIGN) {
  console.log(`\nalign, all: record n matches ${alignTotal.same}/${alignTotal.shots}, n-1 matches ${alignTotal.prev}, `
    + `n+1 matches ${alignTotal.next}; on ${alignTotal.moving} screenshots where both neighbours differ, record n matches ${alignTotal.movingSame}`);
}
if (PAUSED) {
  console.log('');
  for (const pt of pausedTotal) {
    console.log(`PAUSED on, ${pt.flipped ? 'flipped' : 'not flipped'}: ${pt.differ} of ${pt.shots} screenshots differ from MAME`
      + (pt.differ ? `, ${pt.min} to ${pt.max} pixels, all inside ${boxText(pt.box)}` : ''));
  }
}
if (COVERAGE) {
  for (const [set, cov] of covBySet) printCoverage(set, cov);
  if (covBySet.size > 1) printCoverage('all sets', covAll);
}
console.log(`\n${totalExact}/${totalShots} screenshots exact (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
if (totalShots === 0) console.log('no screenshots found: check --dumps, --set and --scenario');
if (failures || totalShots === 0 || totalExact !== totalShots) { console.log('PAC VIDEO REFCHECK FAILED'); process.exit(1); }
console.log('PAC VIDEO REFCHECK OK');
