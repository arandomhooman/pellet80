// An independent model of MAME 0.289's Pac-Man board picture (src/mame/pacman/pacman_v.cpp, gfx layouts in
// pacman.cpp, video/resnet.cpp), for test/refcheck/pac-video.mjs. It shares no code with src/: it decodes the ROM
// chips by MAME's gfx_layout tables, builds the palette with MAME's resistor-weight formula, draws in MAME's native
// 288 x 224 frame in MAME's order, and turns the result upright (ROT90) at the end.
//
// pac-video.mjs uses it for two things only: to count which special cases each screenshot exercises (it keeps, for
// every pixel, which tile or sprite drew it), and to re-draw a screenshot with one rule changed ("ablations"), which
// counts the screenshots that would show an error in that rule. The pass or fail verdict comes from the app's own
// renderer in Chrome, never from this model.
export const UW = 224, UH = 288;          // upright picture
const NW = 288, NH = 224;                 // MAME's native bitmap (before ROT90)

// ---- gfx (pacman.cpp tilelayout, spritelayout; planes { 0, 4 }, plane 0 is the high bit) -------------------------
const TILE_X = [64, 65, 66, 67, 0, 1, 2, 3];
const SPR_X = [64, 65, 66, 67, 128, 129, 130, 131, 192, 193, 194, 195, 0, 1, 2, 3];
const SPR_Y = [0, 8, 16, 24, 32, 40, 48, 56, 256, 264, 272, 280, 288, 296, 304, 312];
const bit = (d, n) => (d[n >> 3] >> (7 - (n & 7))) & 1;

/** 5e (characters, 4 KB) and 5f (sprites, 4 KB) to pens in MAME's native orientation: tiles[code*64 + y*8 + x],
 *  sprites[code*256 + y*16 + x]. */
export function decodeGfx(rom5e, rom5f) {
  const tiles = new Uint8Array(256 * 64), sprites = new Uint8Array(64 * 256);
  for (let c = 0; c < 256; c++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const o = c * 128 + TILE_X[x] + 8 * y;
    tiles[c * 64 + y * 8 + x] = (bit(rom5e, o) << 1) | bit(rom5e, o + 4);
  }
  for (let c = 0; c < 64; c++) for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const o = c * 512 + SPR_X[x] + SPR_Y[y];
    sprites[c * 256 + y * 16 + x] = (bit(rom5f, o) << 1) | bit(rom5f, o + 4);
  }
  return { tiles, sprites };
}

// ---- palette (pacman_state::pacman_palette, compute_resistor_weights with no pull-up or pull-down) ----------------
function resistorWeights(nets) {
  const w = nets.map((rs) => rs.map((_, n) => {
    let g0 = 1 / 1e12, g1 = 1 / 1e12;
    rs.forEach((r, j) => { if (j === n) g1 += 1 / r; else g0 += 1 / r; });
    const r0 = 1 / g0, r1 = 1 / g1;
    return Math.min(255, Math.max(0, 255 * r0 / (r1 + r0)));
  }));
  const max = Math.max(...w.map((ws) => ws.reduce((a, b) => a + b, 0)));
  return w.map((ws) => ws.map((v) => v * (255 / max)));
}
const combine = (t, ...b) => {   // MAME's combine_weights: t0*b0 + (t1*b1 + (t2*b2)), + 0.5, truncated
  let s = t[b.length - 1] * b[b.length - 1];
  for (let i = b.length - 2; i >= 0; i--) s = t[i] * b[i] + s;
  return Math.trunc(s + 0.5);
};

/** 7f (32 B) and 4a (256 B) to { rgb: 32 x [r, g, b], key: 32 x 0xRRGGBB, lookup: pens 0-255 to colour 0-15 }. */
export function decodePalette(prom7f, prom4a) {
  const [rw, gw, bw] = resistorWeights([[1000, 470, 220], [1000, 470, 220], [470, 220]]);
  const rgb = [];
  for (let i = 0; i < 32; i++) {
    const b = (k) => (prom7f[i] >> k) & 1;
    rgb.push([combine(rw, b(0), b(1), b(2)), combine(gw, b(3), b(4), b(5)), combine(bw, b(6), b(7))]);
  }
  const lookup = new Uint8Array(256);
  for (let i = 0; i < 256; i++) lookup[i] = prom4a[i] & 0x0f;
  return { rgb, key: rgb.map(([r, g, b]) => (r << 16) | (g << 8) | b), lookup };
}

// ---- drawing (native frame) ----------------------------------------------------------------------------------------
/** pacman_scan_rows: native tile (col 0-35, row 0-27) to video RAM offset. */
function scanRows(col, row) {
  row += 2;
  col -= 2;
  return (col & 0x20) ? row + ((col & 0x1f) << 5) : col + (row << 5);
}

/** The video RAM offsets the 36 x 28 tilemap shows. */
export const VISIBLE_OFFSETS = (() => {
  const v = [];
  for (let r = 0; r < 28; r++) for (let c = 0; c < 36; c++) v.push(scanRows(c, r));
  return v;
})();

/** Rules one ablation changes. No option set is MAME's drawing. */
export const ABLATIONS = {
  tileFlip: 'tilemap not turned 180 degrees while the flip latch is set',
  colorMask: 'colour bytes with bits 5-7 set used whole (drawn black, as a colour the lookup does not have)',
  xOffset: 'sprites 0-2 without the one-pixel offset',
  order: 'sprites drawn 0 to 7 instead of 7 to 0',
  wrap: 'no second copy of each sprite 256 pixels up',
  clip: 'sprites not clipped to upright rows 16-271',
  sprFlipX: 'sprite flip bit 0 ignored (MAME native flip X, upright flip Y)',
  sprFlipY: 'sprite flip bit 1 ignored (MAME native flip Y, upright flip X)',
  penTransparent: 'sprite pen 0 transparent instead of the pens whose lookup entry is 0',
};
export const TILE_ABLATIONS = new Set(['tileFlip', 'colorMask']);

/** The tilemap layer (TILEMAP_DRAW_OPAQUE; flip = TILEMAP_FLIPX | TILEMAP_FLIPY over the whole 288 x 224 map). */
export function drawTiles(gfx, pal, ram, io, abl = {}) {
  const idx = new Uint8Array(NW * NH), src = new Uint8Array(NW * NH), pen = new Uint8Array(NW * NH);
  const row = new Uint8Array(NW * NH);
  const flip = ((io[48] >> 3) & 1) === 1 && !abl.tileFlip;
  for (let ny = 0; ny < NH; ny++) {
    for (let nx = 0; nx < NW; nx++) {
      const tx = flip ? NW - 1 - nx : nx, ty = flip ? NH - 1 - ny : ny;
      const off = scanRows(tx >> 3, ty >> 3);
      const cb = ram[0x400 + off], color = cb & 0x1f, p = gfx.tiles[ram[off] * 64 + (ty & 7) * 8 + (tx & 7)];
      const q = ny * NW + nx;
      idx[q] = abl.colorMask && cb > 0x1f ? 0 : pal.lookup[color * 4 + p]; src[q] = 8; pen[q] = p; row[q] = color;
    }
  }
  return { idx, src, pen, row };
}

const copyLayer = (l) => ({ idx: l.idx.slice(), src: l.src.slice(), pen: l.pen.slice(), row: l.row.slice() });

/** draw_sprites over `layer` (changed in place): slots 7..3, then 2..0 with m_xoffsethack, each at sx and sx - 256,
 *  clipped to native x 16-271. Returns what each slot did. */
export function drawSprites(gfx, pal, ram, io, layer, abl = {}) {
  const out = [];
  for (const s of abl.order ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0]) {
    const offs = 2 * s, a = ram[0xff0 + offs], colorByte = ram[0xff0 + offs + 1], color = colorByte & 0x1f;
    const sx = 272 - io[32 + offs + 1];
    const sy = io[32 + offs] - 31 + (s <= 2 && !abl.xOffset ? 1 : 0);
    const fx = abl.sprFlipX ? 0 : a & 1, fy = abl.sprFlipY ? 0 : (a >> 1) & 1;
    const code = a >> 2;
    const info = { slot: s, code, colorByte, fx: a & 1, fy: (a >> 1) & 1, opaque: 0, wrapVisible: 0,
      cut: { top: 0, bottom: 0, left: 0, right: 0, wrapTop: 0 }, maskedPens: 0 };
    for (const dx of abl.wrap ? [0] : [0, -256]) {
      for (let j = 0; j < 16; j++) {
        for (let i = 0; i < 16; i++) {
          const p = gfx.sprites[code * 256 + (fy ? 15 - j : j) * 16 + (fx ? 15 - i : i)];
          const look = abl.colorMask && colorByte > 0x1f ? (p ? 0xff : 0) : pal.lookup[color * 4 + p];
          if (abl.penTransparent ? p === 0 : look === 0) {
            if (p !== 0 && dx === 0) info.maskedPens++;
            continue;
          }
          const x = sx + dx + i, y = sy + j;
          const inX = abl.clip ? x >= 0 && x < NW : x >= 16 && x <= 271;
          if (!inX || y < 0 || y >= NH) {
            if (dx === 0) {                       // native x is upright y; native y is upright 223 - x
              if (x < 16) info.cut.top++;
              else if (x > 271) info.cut.bottom++;
              else if (y >= NH) info.cut.left++;
              else if (y < 0) info.cut.right++;
            } else if (x < 16) info.cut.wrapTop++;       // the second copy, cut at upright row 16
            continue;
          }
          const q = y * NW + x;
          layer.idx[q] = look === 0xff ? 0 : look; layer.src[q] = s; layer.pen[q] = p; layer.row[q] = color;
          if (dx === 0) info.opaque++; else info.wrapVisible++;
        }
      }
    }
    out.push(info);
  }
  return out;
}

/** MAME's whole picture, native: { layer, tiles (the tile layer alone), sprites }. */
export function drawNative(gfx, pal, ram, io, abl = {}, tiles = null) {
  const t = tiles && !Object.keys(abl).some((k) => abl[k] && TILE_ABLATIONS.has(k)) ? tiles : drawTiles(gfx, pal, ram, io, abl);
  const layer = copyLayer(t);
  const sprites = drawSprites(gfx, pal, ram, io, layer, abl);
  return { layer, tiles: t, sprites };
}

/** True when two native layers give the same colours everywhere. */
export function sameColours(pal, a, b) {
  for (let i = 0; i < a.idx.length; i++) if (a.idx[i] !== b.idx[i] && pal.key[a.idx[i]] !== pal.key[b.idx[i]]) return false;
  return true;
}

/** ROT90: upright (ux, uy) shows native (uy, 223 - ux). Returns upright { idx, src, pen, row }. */
export function upright(layer) {
  const o = { idx: new Uint8Array(UW * UH), src: new Uint8Array(UW * UH), pen: new Uint8Array(UW * UH),
    row: new Uint8Array(UW * UH) };
  for (let uy = 0; uy < UH; uy++) {
    for (let ux = 0; ux < UW; ux++) {
      const p = (NH - 1 - ux) * NW + uy, q = uy * UW + ux;
      o.idx[q] = layer.idx[p]; o.src[q] = layer.src[p]; o.pen[q] = layer.pen[p]; o.row[q] = layer.row[p];
    }
  }
  return o;
}

/** Palette indices to RGB bytes. */
export function toRgb(pal, idx) {
  const out = new Uint8Array(idx.length * 3);
  for (let i = 0; i < idx.length; i++) {
    const c = pal.rgb[idx[i]];
    out[3 * i] = c[0]; out[3 * i + 1] = c[1]; out[3 * i + 2] = c[2];
  }
  return out;
}

/** Pixels on screen where two sprites' opaque pixels meet, and how many of those meet in different colours (there
 *  the draw order decides the picture). */
export function overlaps(gfx, pal, ram, io) {
  const owner = new Int8Array(NW * NH).fill(-1), col = new Uint8Array(NW * NH);
  let meet = 0, differ = 0;
  for (let s = 7; s >= 0; s--) {
    const offs = 2 * s, a = ram[0xff0 + offs], color = ram[0xff0 + offs + 1] & 0x1f;
    const sx = 272 - io[32 + offs + 1], sy = io[32 + offs] - 31 + (s <= 2 ? 1 : 0);
    const fx = a & 1, fy = (a >> 1) & 1, code = a >> 2;
    for (const dx of [0, -256]) {
      for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) {
        const pen = gfx.sprites[code * 256 + (fy ? 15 - j : j) * 16 + (fx ? 15 - i : i)];
        const look = pal.lookup[color * 4 + pen];
        if (look === 0) continue;
        const x = sx + dx + i, y = sy + j;
        if (x < 16 || x > 271 || y < 0 || y >= NH) continue;
        const p = y * NW + x;
        if (owner[p] >= 0 && owner[p] !== s) { meet++; if (pal.key[col[p]] !== pal.key[look]) differ++; }
        owner[p] = s; col[p] = look;
      }
    }
  }
  return { meet, differ };
}
