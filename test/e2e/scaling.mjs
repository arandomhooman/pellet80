// SCALING WHOLE NUMBER, measured: each game pixel is an exact k x k block of device pixels on a screenshot.
//
//   node test/e2e/scaling.mjs --roms <dir> --b <dist> [--out <dir>]
//
// CDP's emulated device scale factor (Emulation.setDeviceMetricsOverride, which run.mjs uses) lays pages out in CSS
// pixels, where no box can be exactly 896 device pixels wide at 2.625: it can't show this. So each viewport gets its
// own Chrome with a real --force-device-scale-factor, which lays out in device pixels, as Android's WebView does.
// For Pac-Man (and Super Pac-Man in two viewports) on its title screen with SCREEN EFFECT OFF:
// - the canvas's backing store is 224k x 288k for k as src/scaling.ts computes it from FIT's box, every k x k block
//   of it one colour, and the canvas's box starts on a device pixel and is 224k x 288k device pixels (also as a
//   ResizeObserver's device-pixel-content-box gives it);
// - on the screenshot, every block at the picture's corner + k(i, j) is one colour, the colour of game pixel (i, j),
//   and along rows 2, 60, 140, 230, 286 and columns 3, 60, 111, 170, 220 every run of one colour starts on the k grid
//   and is a multiple of k long;
// - with SCREEN EFFECT CRT, the shader's canvas has the same box and backing size.
// Writes <out>/scaling.json and the screenshots (they show ROM graphics: keep --out out of the repo).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchChrome, serve, Page } from './lib.mjs';
import { helpers } from './walk.mjs';
import { readPng } from './png.mjs';
import { blockCheck, runLengths } from './pixels.mjs';
import { wholeScale } from '../../src/scaling.ts';

const args = process.argv.slice(2);
const opt = (name, dflt = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const romDir = opt('roms', process.env.PELLET80_ROMS), dist = opt('b');
if (!romDir || !dist) {
  console.error('usage: node test/e2e/scaling.mjs --roms <dir> --b <dist> [--out <dir>]');
  process.exit(2);
}
const out = path.resolve(opt('out') || mkdtempSync(path.join(tmpdir(), 'pellet80-scaling-')));
mkdirSync(out, { recursive: true });
const roms = { pacman: path.join(romDir, 'pacman.zip'), superpac: path.join(romDir, 'superpac.zip') };

/** CSS size and real device scale factor. The odd ones are an odd number of device pixels across (411 x 2.625 is
 *  1078.875, a 1079 px window), so the centred picture's corner falls on half a device pixel until it is moved.
 *  `tall275` puts k at 7 at 2.75 (test/scaling.ts: the case LAYOUT_SLACK is a margin for). In `back255` and
 *  `back2625` the corner lies just under half a device pixel, so it is moved left, by a negative length. */
const CASES = [
  { name: 'phone', width: 412, height: 915, dpr: 2.625, games: ['pacman', 'superpac'] },
  { name: 'phoneLand', width: 915, height: 412, dpr: 2.625, games: ['pacman', 'superpac'] },
  { name: 'oddPhone', width: 411, height: 915, dpr: 2.625, games: ['pacman'] },
  { name: 'oddLand', width: 915, height: 411, dpr: 2.625, games: ['pacman'] },
  { name: 'phone275', width: 400, height: 889, dpr: 2.75, games: ['pacman'] },
  { name: 'tall275', width: 600, height: 1150, dpr: 2.75, games: ['pacman'] },
  { name: 'tablet', width: 1280, height: 800, dpr: 1.5, games: ['pacman'] },
  { name: 'small', width: 360, height: 640, dpr: 2, games: ['pacman'] },
  { name: 'back255', width: 412, height: 915, dpr: 2.55, games: ['pacman'] },
  { name: 'back2625', width: 408, height: 915, dpr: 2.625, games: ['pacman'] },
];
const ROWS = [2, 60, 140, 230, 286], COLS = [3, 60, 111, 170, 220];

/** In the page: element `sel`'s box in device pixels, its backing store, and its device-pixel-content-box. */
const BOX = (sel) => `(async () => {
  const e = document.querySelector(${JSON.stringify(sel)}), r = e.getBoundingClientRect(), d = devicePixelRatio;
  const dpcb = await new Promise((res) => {
    const ro = new ResizeObserver((en) => { ro.disconnect(); const b = en[0].devicePixelContentBoxSize?.[0]; res(b ? [b.inlineSize, b.blockSize] : null); });
    ro.observe(e, { box: 'device-pixel-content-box' });
  });
  return { dpr: d, x: r.left * d, y: r.top * d, w: r.width * d, h: r.height * d, backing: [e.width, e.height], dpcb };
})()`;
/** In the page: the game frame #screen holds (each k x k block's top left pixel), and how many blocks are not one
 *  colour in the backing store itself. */
const TRUTH = `(() => {
  const c = document.getElementById('screen'), k = c.width / 224, g = c.getContext('2d');
  const d = g.getImageData(0, 0, c.width, c.height).data, t = new Uint8Array(224 * 288 * 4);
  let nonUniform = 0;
  for (let j = 0; j < 288; j++) for (let i = 0; i < 224; i++) {
    const o = ((j * k) * c.width + i * k) * 4;
    t.set(d.subarray(o, o + 4), (j * 224 + i) * 4);
    let same = true;
    for (let y = 0; y < k && same; y++) for (let x = 0; x < k; x++) {
      const q = (((j * k + y) * c.width) + i * k + x) * 4;
      if (d[q] !== d[o] || d[q + 1] !== d[o + 1] || d[q + 2] !== d[o + 2]) { same = false; break; }
    }
    if (!same) nonUniform++;
  }
  let s = '';
  for (let i = 0; i < t.length; i += 8192) s += String.fromCharCode(...t.subarray(i, i + 8192));
  return { k, nonUniform, truth: btoa(s) };
})()`;

const results = [];
let failures = 0;
const server = await serve(dist);
try {
  for (const c of CASES) {
    const chrome = await launchChrome(undefined, [`--force-device-scale-factor=${c.dpr}`, `--window-size=${c.width},${c.height}`]);
    try {
      for (const game of c.games) {
        const p = await Page.open(chrome, server.url, { viewport: { width: c.width, height: c.height, dpr: 0, mobile: true } });
        const h = helpers(p, { roms, record() {}, expect() {}, shots: null, tag: 'scaling', section: 'scaling' });
        await p.load();
        const dpr = await p.eval('devicePixelRatio');
        await h.importRoms(game);
        await h.pick(game);
        await p.pump(30);
        await p.tap('#screen');
        await p.pumpUntil(`() => document.body.dataset.bar === 'attract'`, 200);
        await p.pump(game === 'pacman' ? 200 : 60);   // Pac-Man: its title fills in (CHARACTER / NICKNAME)
        const fit = await p.eval(BOX('#screen'));
        await h.openSettings();
        await h.setSetting('SCALING', 'WHOLE NUMBER');
        await h.settingsDone();
        await p.pump(1);
        const box = await p.eval(BOX('#screen'));
        const t = await p.eval(TRUTH);
        const file = path.join(out, `${c.name}-${game}-whole.png`);
        await p.screenshot(file);
        const { readFileSync } = await import('node:fs');
        const img = readPng(readFileSync(file));
        const k = t.k, x0 = Math.round(box.x), y0 = Math.round(box.y);
        const blocks = blockCheck(img, x0, y0, k, new Uint8Array(Buffer.from(t.truth, 'base64')));
        const runs = runLengths(img, x0, y0, k, ROWS, COLS);
        await h.openSettings();
        await h.setSetting('SCREEN EFFECT', 'CRT');
        await h.settingsDone();
        await p.pump(1);
        const gl = await p.eval(BOX('#crtgl'));
        await p.screenshot(path.join(out, `${c.name}-${game}-whole-crt.png`));
        const onPixel = (v) => Math.abs(v - Math.round(v)) < 0.01;
        const r = {
          case: c.name, game, dpr, k, fitCss: [fit.w / dpr, fit.h / dpr], backing: box.backing,
          corner: [box.x, box.y], size: [box.w, box.h], dpcb: box.dpcb, backingNonUniform: t.nonUniform,
          blocks: { total: blocks.blocks, nonUniform: blocks.nonUniform, notTheFrame: blocks.mismatched, first: blocks.first },
          runs: { sampled: runs.runs, offGrid: runs.offGrid, rows: Object.fromEntries(Object.entries(runs.rows).map(([j, rr]) => [j, rr.map(([s, len]) => len)])),
            cols: Object.fromEntries(Object.entries(runs.cols).map(([i, rr]) => [i, rr.map(([s, len]) => len)])) },
          crt: { corner: [gl.x, gl.y], size: [gl.w, gl.h], backing: gl.backing, dpcb: gl.dpcb },
        };
        const problems = [];
        const wantK = wholeScale(fit.w / dpr, fit.h / dpr, dpr);
        if (k !== wantK) problems.push(`k ${k}, but FIT's box ${fit.w} x ${fit.h} device px holds ${wantK}`);
        if (box.backing[0] !== 224 * k || box.backing[1] !== 288 * k) problems.push(`backing ${box.backing}`);
        if (!onPixel(box.x) || !onPixel(box.y)) problems.push(`corner off a device pixel ${box.x}, ${box.y}`);
        if (Math.abs(box.w - 224 * k) > 0.01 || Math.abs(box.h - 288 * k) > 0.01) problems.push(`size ${box.w} x ${box.h}`);
        if (box.dpcb && (box.dpcb[0] !== 224 * k || box.dpcb[1] !== 288 * k)) problems.push(`device-pixel-content-box ${box.dpcb}`);
        if (t.nonUniform) problems.push(`${t.nonUniform} backing blocks not one colour`);
        if (blocks.nonUniform || blocks.mismatched) problems.push(`screenshot: ${blocks.nonUniform} blocks not one colour, ${blocks.mismatched} not the frame's colour`);
        if (runs.offGrid) problems.push(`${runs.offGrid} of ${runs.runs} runs off the k grid`);
        if (gl.backing[0] !== 224 * k || gl.backing[1] !== 288 * k || !onPixel(gl.x) || !onPixel(gl.y) ||
          Math.abs(gl.w - 224 * k) > 0.01 || Math.abs(gl.h - 288 * k) > 0.01 || (gl.dpcb && (gl.dpcb[0] !== 224 * k || gl.dpcb[1] !== 288 * k))) problems.push(`CRT canvas ${JSON.stringify(r.crt)}`);
        if (p.exceptions.length || p.console.length) problems.push(`page errors ${[...p.exceptions, ...p.console]}`);
        r.problems = problems;
        failures += problems.length;
        results.push(r);
        console.log(`${c.name} ${game} at ${dpr}: k ${k}, picture at (${box.x.toFixed(3)}, ${box.y.toFixed(3)}) ${box.w.toFixed(3)} x ${box.h.toFixed(3)} device px, ` +
          `device-pixel-content-box ${box.dpcb}; ${blocks.blocks} blocks: ${blocks.nonUniform} not one colour, ${blocks.mismatched} not the frame's; ` +
          `${runs.runs} runs, ${runs.offGrid} off grid; CRT ${gl.backing} at (${gl.x.toFixed(3)}, ${gl.y.toFixed(3)}) ` +
          `${problems.length ? `PROBLEMS: ${problems.join('; ')}` : 'EXACT'}`);
        await p.close();
      }
    } finally {
      await chrome.close();
    }
  }
} finally {
  await server.close();
}
writeFileSync(path.join(out, 'scaling.json'), JSON.stringify(results, null, 1));
console.log(failures ? `${failures} problems` : 'SCALING EXACT');
console.log(`results: ${path.join(out, 'scaling.json')}`);
process.exitCode = failures ? 1 : 0;
