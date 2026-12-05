// Browser side of test/refcheck/pac-video.mjs. pac-video.mjs bundles this file with the app's own Vite (same
// bundler, target and minifier as the release build) and loads it in headless Chrome. It uses the app's real code
// path for the Pac-Man board's picture:
//   importRomBuffers -> buildGamePack (src/board/romset.ts: the zip import, decodePromPalette, decodeTiles5e,
//   decodeSprites5f), setGfxPack + resetRenderCache (src/board/gfx.ts, render.ts, as PacMachine's constructor does),
//   createBoard (src/board/board.ts) for the Board object, and renderBoard (src/board/render.ts, with gfx.ts and
//   spritepos.ts) on a 224 x 288 2D canvas made as src/app/crt.ts makes its frame canvas ({ alpha: false }, identity
//   transform, no smoothing). The pixels are read back with getImageData.
import { importRomBuffers, buildGamePack } from '../../src/board/romset.ts';
import { setGfxPack } from '../../src/board/gfx.ts';
import { renderBoard, resetRenderCache, W, H } from '../../src/board/render.ts';
import { createBoard } from '../../src/board/board.ts';

let board = null, ctx = null, pack = null;
const batches = new Map();   // render() call id -> the RGB of each of its renders

const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

window.__pv = {
  /** Import `urls` (ROM zips) as the app's ROM picker does and power up `kind`'s picture path. */
  async init(kind, urls) {
    const files = [];
    for (const u of urls) {
      const r = await fetch(u);
      if (!r.ok) throw new Error(`${u}: ${r.status}`);
      files.push({ name: u.split('/').pop(), data: await r.arrayBuffer() });
    }
    const pool = {};
    const rep = await importRomBuffers(pool, files);
    pack = buildGamePack(kind, pool);
    setGfxPack(pack.gfx);
    resetRenderCache();
    board = createBoard(kind, pack.views);
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    ctx = c.getContext('2d', { alpha: false });
    return { w: W, h: H, added: rep.addedChips, errors: rep.errors, unmatched: rep.unmatchedFiles };
  },
  /** The colours and lookup the app decoded (for the palette check against MAME's own palette). */
  palette() { return { palette: pack.gfx.palette, lookup: pack.gfx.lookup }; },
  /** Render each [ram (4 KB, 0x4000-0x4FFF), io (64-byte dump record), paused, other] given in base64 and keep the
   *  pictures under `id`; return for each the SHA-256 of its RGB bytes, how many pixels were not opaque and, when
   *  `other` (an index into the list) is given, where it differs from that render: [count, x0, y0, x1, y1]. */
  async render(id, list) {
    const batch = [];
    batches.set(id, batch);
    const out = [];
    for (const [ramB64, ioB64, paused, other] of list) {
      const ram = fromB64(ramB64), io = fromB64(ioB64);
      board.mem.set(ram, 0x4000);
      board.spriteXY.set(io.subarray(32, 48));
      for (let k = 0; k < 8; k++) board.latch[k] = (io[48] >> k) & 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      renderBoard(ctx, board, !!paused);
      const px = ctx.getImageData(0, 0, W, H).data;
      const rgb = new Uint8Array(W * H * 3);
      let notOpaque = 0;
      for (let i = 0, j = 0; i < px.length; i += 4, j += 3) {
        rgb[j] = px[i]; rgb[j + 1] = px[i + 1]; rgb[j + 2] = px[i + 2];
        if (px[i + 3] !== 255) notOpaque++;
      }
      batch.push(rgb);
      let d = null;
      if (other !== undefined && other !== null) {
        const o = batch[other];
        let count = 0, x0 = W, y0 = H, x1 = -1, y1 = -1;
        for (let i = 0; i < W * H; i++) {
          if (rgb[3 * i] !== o[3 * i] || rgb[3 * i + 1] !== o[3 * i + 1] || rgb[3 * i + 2] !== o[3 * i + 2]) {
            count++;
            const x = i % W, y = (i - x) / W;
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
        d = [count, x0, y0, x1, y1];
      }
      out.push([hex(await crypto.subtle.digest('SHA-256', rgb)), notOpaque, d]);
    }
    return out;
  },
  /** The RGB bytes of render k of render() call `id`, in base64. */
  pixels(id, k) { return toB64(batches.get(id)[k]); },
  free(id) { batches.delete(id); },
};
window.__pvReady = true;
