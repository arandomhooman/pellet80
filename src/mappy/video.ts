// The Super Pac-Man board's picture (Super Pac-Man, Pac & Pal): a 36 x 28 character tilemap and 64 sprites of
// 16 x 16 pixels (double width and height), coloured through a 32-colour palette PROM and two 256-entry colour lookup
// PROMs, drawn as the upright 224 x 288 picture the player sees. DOM-free: it fills a caller's 32-bit pixel buffer.
//
// Provenance: the behaviour follows MAME 0.289's Super Pac-Man video, read from these files (all BSD-3-Clause):
//   src/mame/namco/mappy_v.cpp (superpac_palette, superpac_tilemap_scan, superpac_get_tile_info, mappy_draw_sprites,
//     screen_update_superpac) and src/mame/namco/mappy.cpp (charlayout, spritelayout_2bpp, gfx_superpac, the
//     memory map and screen config): copyright Nicola Salmoria;
//   src/emu/video/resnet.cpp and resnet.h (compute_resistor_weights, combine_weights): copyright Couriersud;
//   src/emu/drawgfx.cpp (code and colour wrap, clipping): copyright Nicola Salmoria, Aaron Giles;
//   src/emu/dipalette.cpp (transpen_mask) and src/emu/tilemap.cpp (configure_groups, priority draw): copyright
//     Aaron Giles.
// Written for this project from those sources; no MAME code is copied.
//
// Coordinates. MAME draws a native 288 x 224 bitmap (x to the right, y down) and turns it by ROT90 for the upright
// cabinet: upright pixel (u, v), u = 0..223 left to right and v = 0..287 top to bottom, shows native pixel
// (x = v, y = 223 - u). This module works in upright coordinates throughout and turns the native graphics once, when
// it decodes them. Pixel (u, v) of the picture is element v * 224 + u of the output buffer.
//
// One frame (MAME's screen_update_superpac), per pixel:
//   1. the tile pixel, opaque;
//   2. where a sprite pixel is (the last sprite drawn there wins), the sprite pixel;
//   3. where the tile has priority (attribute bit 6) and its pixel is not background (colour 31), the tile pixel again;
//   4. where the topmost sprite pixel has lookup value 0 or 1, the sprite pixel over everything (Pac & Pal's ghost
//      eyes run over the priority tiles this way).
// The result depends only on the tile pixel and the topmost sprite pixel, so each sprite pixel is written straight
// into the output as that rule picks it, reading the tile pixel from the tile layer kept beside it.
//
// Super Pac-Man, Super Pac-Man (Midway) and Pac & Pal use the same video hardware and the same MAME code path; only
// the ROM and PROM contents differ.

/** The upright picture: 224 pixels wide, 288 high. */
export const VIDEO_W = 224, VIDEO_H = 288;
const COLS = 28, ROWS = 36;

/** Main CPU addresses of the three sprite register banks (64 slots of 2 bytes each, inside work RAM):
 *  A: code, colour. B: Y, X bits 0-7. C: flip X (b0), flip Y (b1), double width (b2), double height (b3); X bit 8 (b0),
 *  slot off (b1). */
export const SPRITE_A = 0x0f80, SPRITE_B = 0x1780, SPRITE_C = 0x1f80;
/** Main CPU address of the tile attribute bytes: the code at offset o has its attribute at o + 0x400. Attribute bits
 *  0-5 colour, bit 6 priority over sprites, bit 7 unused. */
export const ATTR_BASE = 0x400;

/** The five graphics chips of a set, as raw bytes (MAME region names in brackets). */
export interface MappyVideoRoms {
  /** Character ROM [tiles], 0x1000 bytes, 256 characters of 8 x 8: superpac sp1-6.3c, superpacm spv-1.3c,
   *  pacnpal pap1-6.3c. */
  readonly chars: Uint8Array;
  /** Sprite ROM [sprites], 0x2000 bytes, 128 sprites of 16 x 16: superpac and superpacm spv-2.3f, pacnpal
   *  pap1-5.3f. */
  readonly sprites: Uint8Array;
  /** Palette PROM [proms 0x000], 32 bytes: superpac.4c, pacnpal pap1-6.4c. */
  readonly palette: Uint8Array;
  /** Character colour lookup PROM [proms 0x020], 256 bytes (low 4 bits used): superpac.4e, pacnpal pap1-5.4e. */
  readonly charLookup: Uint8Array;
  /** Sprite colour lookup PROM [proms 0x120], 256 bytes (low 4 bits used): superpac.3l, pacnpal pap1-4.3l. */
  readonly spriteLookup: Uint8Array;
}

/** The chips decoded into the tables the renderer draws from. Made once per ROM set; never changed. */
export interface MappyGfx {
  /** 256 characters x 64 pixel values 0-3, upright: pixel (du, dv) of character k at k * 64 + dv * 8 + du. */
  readonly chars: Uint8Array;
  /** The same characters turned 180 degrees, for the flipped screen. */
  readonly charsFlipped: Uint8Array;
  /** 128 sprites x 256 pixel values 0-3, native (unturned): pixel (x, y) of sprite k at k * 256 + y * 16 + x. */
  readonly sprites: Uint8Array;
  /** The 32 colours as red, green, blue bytes (96 bytes), exactly as MAME computes them. */
  readonly rgb: Uint8Array;
  /** The 32 colours as 32-bit pixels in canvas ImageData byte order (R, G, B, A in memory, A = 255). */
  readonly colors: Uint32Array;
  /** Character pen (4 * colour + pixel value, 0-255) to colour index 16-31. Colour 31 is the background that a
   *  priority tile does not draw over sprites. */
  readonly charColor: Uint8Array;
  /** Sprite pen (4 * colour + pixel value, 0-255) to lookup value 0-15, which is also the colour index 0-15. 15 is
   *  transparent; 0 and 1 draw over priority tiles. */
  readonly spriteColor: Uint8Array;
}

// ---- palette -----------------------------------------------------------------------------------------------------

/** MAME's compute_resistor_weights(0, 255, -1, ...) for networks with no pull-up or pull-down resistor: the output of
 *  each resistor on its own is the voltage divider it forms with the others of its network (plus a 1e-12 conductance
 *  to each rail), and all networks are scaled by one factor so that the largest network sums to 255. */
export function resistorWeights(nets: readonly (readonly number[])[]): number[][] {
  const w = nets.map((res) => res.map((_, n) => {
    let g0 = 1 / 1e12, g1 = 1 / 1e12;
    for (let j = 0; j < res.length; j++) {
      if (res[j] === 0) continue;
      if (j === n) g1 += 1 / res[j];
      else g0 += 1 / res[j];
    }
    const r0 = 1 / g0, r1 = 1 / g1;
    const v = 255 * r0 / (r1 + r0);
    return Math.min(Math.max(v, 0), 255);
  }));
  let max = 0, best = 0;
  w.forEach((ws, i) => {
    let sum = 0;
    for (const x of ws) sum += x;
    if (max < sum) { max = sum; best = i; }
  });
  let bestSum = 0;
  for (const x of w[best]) bestSum += x;
  const scale = 255 / bestSum;
  return w.map((ws) => ws.map((x) => x * scale));
}

/** MAME's combine_weights: the sum of the weights of the bits that are set (summed from the last bit back, as MAME
 *  does), rounded by adding 0.5 and truncating. */
function combine(weights: readonly number[], bits: readonly number[]): number {
  let sum = 0;
  for (let i = weights.length - 1; i >= 0; i--) sum = weights[i] * bits[i] + sum;
  return Math.trunc(sum + 0.5);
}

/** The 32 colours of the palette PROM, as MAME's superpac_palette computes them: bits 0-2 red through 1 kOhm,
 *  470 Ohm, 220 Ohm; bits 3-5 green through the same; bits 6-7 blue through 470 Ohm, 220 Ohm. 96 bytes R, G, B. */
export function decodePalette(prom: Uint8Array): Uint8Array {
  const [rw, gw, bw] = resistorWeights([[1000, 470, 220], [1000, 470, 220], [470, 220]]);
  const out = new Uint8Array(96);
  const bit = (v: number, n: number) => (v >> n) & 1;
  for (let i = 0; i < 32; i++) {
    const p = prom[i];
    out[3 * i] = combine(rw, [bit(p, 0), bit(p, 1), bit(p, 2)]);
    out[3 * i + 1] = combine(gw, [bit(p, 3), bit(p, 4), bit(p, 5)]);
    out[3 * i + 2] = combine(bw, [bit(p, 6), bit(p, 7)]);
  }
  return out;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** One colour as a 32-bit pixel whose bytes in memory are R, G, B, 255 (canvas ImageData order). */
export function packRgba(r: number, g: number, b: number): number {
  return LITTLE_ENDIAN
    ? ((0xff << 24) | (b << 16) | (g << 8) | r) >>> 0
    : ((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0;
}

// ---- graphics decoding -----------------------------------------------------------------------------------------

/** Both graphics layouts keep a pixel's two bit planes in one byte: bits 7-4 hold the high bit of four pixels and
 *  bits 3-0 the low bit of the same four, leftmost pixel in bit 7 / bit 3. Pixel j (0-3) of byte b: */
const pixelOf = (b: number, j: number): number => (((b >> (7 - j)) & 1) << 1) | ((b >> (3 - j)) & 1);

/** Native pixel (x, y) of character `code`: 16 bytes per character, x 0-3 in bytes 8-15 and x 4-7 in bytes 0-7,
 *  one byte per row (MAME charlayout). */
export function charPixel(rom: Uint8Array, code: number, x: number, y: number): number {
  return pixelOf(rom[16 * code + (x < 4 ? 8 : 0) + y], x & 3);
}

/** Native pixel (x, y) of sprite `code`: 64 bytes per sprite, four 8-byte columns of 4 pixels for rows 0-7, then the
 *  same for rows 8-15 (MAME spritelayout_2bpp). */
export function spritePixel(rom: Uint8Array, code: number, x: number, y: number): number {
  return pixelOf(rom[64 * code + 8 * (x >> 2) + (y & 7) + 32 * (y >> 3)], x & 3);
}

/** Decode a set's graphics chips. Throws if a chip has the wrong size. */
export function decodeMappyGfx(roms: MappyVideoRoms): MappyGfx {
  const need = (name: string, b: Uint8Array, size: number) => {
    if (b.length !== size) throw new Error(`${name}: ${b.length} bytes, expected ${size}`);
  };
  need('character ROM', roms.chars, 0x1000);
  need('sprite ROM', roms.sprites, 0x2000);
  need('palette PROM', roms.palette, 32);
  need('character lookup PROM', roms.charLookup, 256);
  need('sprite lookup PROM', roms.spriteLookup, 256);

  // Upright pixel (du, dv) of a character cell shows native pixel (x = dv, y = 7 - du).
  const chars = new Uint8Array(256 * 64), charsFlipped = new Uint8Array(256 * 64);
  for (let k = 0; k < 256; k++) {
    for (let dv = 0; dv < 8; dv++) {
      for (let du = 0; du < 8; du++) {
        const p = charPixel(roms.chars, k, dv, 7 - du);
        chars[k * 64 + dv * 8 + du] = p;
        charsFlipped[k * 64 + (7 - dv) * 8 + (7 - du)] = p;
      }
    }
  }
  const sprites = new Uint8Array(128 * 256);
  for (let k = 0; k < 128; k++) {
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) sprites[k * 256 + y * 16 + x] = spritePixel(roms.sprites, k, x, y);
    }
  }
  const rgb = decodePalette(roms.palette);
  const colors = new Uint32Array(32);
  for (let i = 0; i < 32; i++) colors[i] = packRgba(rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]);
  // Characters use the upper 16 colours, through the inverted lookup value; sprites the lower 16, directly.
  const charColor = new Uint8Array(256), spriteColor = new Uint8Array(256);
  for (let pen = 0; pen < 256; pen++) {
    charColor[pen] = ((roms.charLookup[pen] & 0x0f) ^ 15) + 16;
    spriteColor[pen] = roms.spriteLookup[pen] & 0x0f;
  }
  return { chars, charsFlipped, sprites, rgb, colors, charColor, spriteColor };
}

// ---- tilemap ---------------------------------------------------------------------------------------------------

/** Video RAM offset (0x000-0x3FF; the attribute is at + 0x400) of the character shown in upright cell (row, col),
 *  row 0-35 top to bottom, col 0-27 left to right (MAME superpac_tilemap_scan, turned upright). Rows 0-1 and 34-35
 *  are the score and status lines. */
export function videoRamOffset(row: number, col: number): number {
  if (row >= 2 && row <= 33) return 0x40 + 32 * (27 - col) + (row - 2);
  const k = row <= 1 ? 30 + row : row - 34;
  return (k << 5) + (29 - col);
}

const CELL_OFFSET = Int16Array.from({ length: ROWS * COLS }, (_, i) => videoRamOffset(Math.floor(i / COLS), i % COLS));

// ---- the renderer ----------------------------------------------------------------------------------------------

/** Draws frames of one ROM set. Keeps the tile layer between frames and redraws only the character cells whose code,
 *  attribute or the flip changed; the output is the same as a full redraw (`invalidate()` forces one). */
export class MappyVideo {
  readonly gfx: MappyGfx;
  /** Character pen to pixel, and whether the pen is not background (draws over sprites in a priority tile). */
  private readonly charRgba = new Uint32Array(256);
  private readonly charOpaque = new Uint8Array(256);
  /** Sprite pen to pixel. */
  private readonly spriteRgba = new Uint32Array(256);
  /** The tile layer: its pixels, and 1 where a priority tile's non-background pixel covers sprites. */
  private readonly tilePixels = new Uint32Array(VIDEO_W * VIDEO_H);
  private readonly tilePriority = new Uint8Array(VIDEO_W * VIDEO_H);
  /** Per screen cell: code | attribute << 8 | flip << 15 as last drawn, or -1. */
  private readonly drawn = new Int32Array(ROWS * COLS).fill(-1);

  constructor(gfx: MappyGfx) {
    this.gfx = gfx;
    for (let pen = 0; pen < 256; pen++) {
      this.charRgba[pen] = gfx.colors[gfx.charColor[pen]];
      this.charOpaque[pen] = gfx.charColor[pen] !== 31 ? 1 : 0;
      this.spriteRgba[pen] = gfx.colors[gfx.spriteColor[pen]];
    }
  }

  /** Forget the tile layer: the next frame redraws every cell. */
  invalidate() { this.drawn.fill(-1); }

  /** Draw one frame into `out` (VIDEO_W * VIDEO_H pixels, row by row from the top; pixel format as MappyGfx.colors).
   *  `ram` is the main CPU's view of 0x0000-0x1FFF, indexed by address (video RAM 0x0000-0x07FF, sprite registers at
   *  0x0F80, 0x1780, 0x1F80); `flip` is the flip-screen latch (address 0x2000). Allocates nothing. */
  render(ram: Uint8Array, flip: boolean, out: Uint32Array) {
    this.updateTiles(ram, flip);
    out.set(this.tilePixels);
    this.drawSprites(ram, flip, out);
  }

  private updateTiles(ram: Uint8Array, flip: boolean) {
    const fkey = flip ? 0x8000 : 0;
    const glyphs = flip ? this.gfx.charsFlipped : this.gfx.chars;
    for (let i = 0; i < ROWS * COLS; i++) {
      // The flipped tilemap is the whole picture turned 180 degrees: screen cell i shows cell (last - i), turned.
      const o = CELL_OFFSET[flip ? ROWS * COLS - 1 - i : i];
      const code = ram[o], attr = ram[ATTR_BASE + o] & 0x7f;
      const key = code | (attr << 8) | fkey;
      if (this.drawn[i] === key) continue;
      this.drawn[i] = key;
      const pens = (attr & 0x3f) << 2, prio = attr & 0x40 ? 1 : 0, g = code << 6;
      let p = Math.floor(i / COLS) * 8 * VIDEO_W + (i % COLS) * 8;
      for (let dv = 0; dv < 8; dv++, p += VIDEO_W) {
        for (let du = 0; du < 8; du++) {
          const pen = pens | glyphs[g + dv * 8 + du];
          this.tilePixels[p + du] = this.charRgba[pen];
          this.tilePriority[p + du] = prio & this.charOpaque[pen];
        }
      }
    }
  }

  /** The 64 sprite slots in order (a later slot covers an earlier one). MAME mappy_draw_sprites: X = B1 + 256 * C1.b0
   *  - 40 and Y = ((257 - B0 - 16 * double height) & 0xFF) - 32 are the native left and top edges; a double-size
   *  sprite is four (or two) 16 x 16 cells from the code with its low bit(s) cleared; the flipped screen inverts the
   *  flip bits only (the game mirrors the positions itself); pixels off the 288 x 224 native bitmap are dropped. */
  private drawSprites(ram: Uint8Array, flip: boolean, out: Uint32Array) {
    for (let i = 0; i < 64; i++) {
      const c0 = ram[SPRITE_C + 2 * i], c1 = ram[SPRITE_C + 2 * i + 1];
      if (c1 & 2) continue;
      const sizex = (c0 >> 2) & 1, sizey = (c0 >> 3) & 1;
      const sx = ram[SPRITE_B + 2 * i + 1] + ((c1 & 1) << 8) - 40;
      const sy = ((257 - ram[SPRITE_B + 2 * i] - 16 * sizey) & 0xff) - 32;
      // The sprite's cells span [sx, sx + (16 << sizex)) x [sy, sy + (16 << sizey)); skip when wholly off the 288x224 native screen.
      if (sx >= 288 || sx + (16 << sizex) <= 0 || sy >= 224 || sy + (16 << sizey) <= 0) continue;
      let fx = c0 & 1, fy = (c0 >> 1) & 1;
      if (flip) { fx ^= 1; fy ^= 1; }
      const base = ram[SPRITE_A + 2 * i] & ~sizex & ~(sizey << 1);
      const pens = (ram[SPRITE_A + 2 * i + 1] & 0x3f) << 2;
      for (let y = 0; y <= sizey; y++) {
        for (let x = 0; x <= sizex; x++) {
          // Quarter (x, y) of the cell grid holds code base + 2y + x; flipping a double sprite swaps its quarters.
          const code = (base + 2 * (y ^ (sizey & fy)) + (x ^ (sizex & fx))) & 0x7f;
          this.drawCell(code, pens, fx, fy, sx + 16 * x, sy + 16 * y, out);
        }
      }
    }
  }

  /** One 16 x 16 sprite cell with its native top-left corner at (nx, ny). Native (X, Y) is output pixel
   *  X * 224 + 223 - Y, so a native column runs backwards through one stretch of the buffer. */
  private drawCell(code: number, pens: number, fx: number, fy: number, nx: number, ny: number, out: Uint32Array) {
    const x0 = Math.max(0, -nx), x1 = Math.min(16, 288 - nx);
    const y0 = Math.max(0, -ny), y1 = Math.min(16, 224 - ny);
    if (x0 >= x1 || y0 >= y1) return;
    const spr = this.gfx.sprites, lookup = this.gfx.spriteColor, src = code << 8;
    const tiles = this.tilePixels, prio = this.tilePriority, rgba = this.spriteRgba;
    // Exact index step: ((fy ? 15 - y : y) << 4) advances by -16 or +16 per y step.
    const row0 = src + ((fy ? 15 - y0 : y0) << 4), rowStep = fy ? -16 : 16;
    for (let x = x0; x < x1; x++) {
      let r = row0 + (fx ? 15 - x : x);
      let p = (nx + x) * VIDEO_W + 223 - (ny + y0);
      for (let y = y0; y < y1; y++, p--, r += rowStep) {
        const pen = pens | spr[r];
        const l = lookup[pen];
        if (l === 15) continue;
        out[p] = l > 1 && prio[p] ? tiles[p] : rgba[pen];
      }
    }
  }

  /** Write `text` in the game's own characters over the picture, as opaque character cells from upright cell
   *  (row, col) to the right, in character colour `color` (0-63), turned with the tilemap when `flip` is set.
   *  Characters the font lacks show as its blank. */
  drawText(out: Uint32Array, font: MappyFont, text: string, row: number, col: number, color: number, flip: boolean) {
    const glyphs = flip ? this.gfx.charsFlipped : this.gfx.chars;
    const pens = (color & 0x3f) << 2;
    for (let k = 0; k < text.length; k++) {
      const c = col + k;
      if (c < 0 || c >= COLS || row < 0 || row >= ROWS) continue;
      const i = flip ? ROWS * COLS - 1 - (row * COLS + c) : row * COLS + c;
      const g = textCode(font, text[k]) << 6;
      let p = Math.floor(i / COLS) * 8 * VIDEO_W + (i % COLS) * 8;
      for (let dv = 0; dv < 8; dv++, p += VIDEO_W) {
        for (let du = 0; du < 8; du++) out[p + du] = this.charRgba[pens | glyphs[g + dv * 8 + du]];
      }
    }
  }
}

// ---- the games' own lettering ----------------------------------------------------------------------------------

/** Which character set a game's tile ROM holds. Super Pac-Man (both sets) is ASCII-like; Pac & Pal starts with
 *  the digits. */
export type MappyFont = 'superpac' | 'pacnpal';

/** The character code for `ch` in `font`: digits, A-Z, space and the punctuation each font has (both have '!'
 *  and '.'; Super Pac-Man also '-' and '/'). Anything else maps to the blank. */
export function textCode(font: MappyFont, ch: string): number {
  const c = ch.charCodeAt(0);
  if (font === 'superpac') {
    if ((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a)) return c;
    switch (ch) {
      case '!': return 0x5b;
      case '.': return 0x40;
      case '-': return 0x3a;
      case '/': return 0x3b;
      default: return 0x20;
    }
  }
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x5a) return c - 0x41 + 0x0a;
  switch (ch) {
    case '!': return 0x30;
    case '.': return 0x25;
    default: return 0x24;
  }
}

/** Where each game writes its own READY! line (measured in MAME): the place and colour for a PAUSED notice. */
export const PAUSE_TEXT: Readonly<Record<MappyFont, { row: number; col: number; color: number }>> = {
  superpac: { row: 17, col: 11, color: 0x04 },
  pacnpal: { row: 13, col: 11, color: 0x10 },
};
