// ROM-free tests of the Super Pac-Man board renderer (src/mappy/video.ts), on synthetic character, sprite and PROM
// data: palette maths, graphics layouts, the tilemap scan, attribute bits, sprite placement, flips, double sizes,
// clipping, Y wrap, priority, flip screen, the tile cache and the text facility. A plain model of the picture
// (native bitmap, separate sprite layer, then turned upright) is the oracle for random frames.
//
// The expected behaviour is MAME 0.289's Super Pac-Man video (src/mame/namco/mappy_v.cpp and mappy.cpp, copyright
// Nicola Salmoria; src/emu/drawgfx.cpp, dipalette.cpp, tilemap.cpp, copyright Aaron Giles and Nicola Salmoria;
// src/emu/video/resnet.cpp, copyright Couriersud; all BSD-3-Clause), as SPEC section 7 describes it. Written for this
// project; no MAME code is copied.
import {
  decodeMappyGfx, decodePalette, resistorWeights, charPixel, spritePixel, videoRamOffset, textCode, MappyVideo,
  VIDEO_W, VIDEO_H, SPRITE_A, SPRITE_B, SPRITE_C, ATTR_BASE, PAUSE_TEXT, type MappyVideoRoms, type MappyGfx,
} from '../src/mappy/video.ts';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; if (fails <= 40) console.error('FAIL', msg); } };
const eq = (a: unknown, b: unknown, msg: string) =>
  check(a === b, `${msg}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);

// seeded random numbers, so a failure repeats
let seed = 0x2b5a1c3d;
const rnd = (n: number) => {
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  return (seed >>> 0) % n;
};
const randomBytes = (n: number) => Uint8Array.from({ length: n }, () => rnd(256));

// ---- palette maths -----------------------------------------------------------------------------------------------
{
  const [rw, gw, bw] = resistorWeights([[1000, 470, 220], [1000, 470, 220], [470, 220]]);
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-5;
  check(near(rw[0], 33.232922) && near(rw[1], 70.708344) && near(rw[2], 151.058735), `red weights ${rw}`);
  check(near(gw[0], 33.232922) && near(gw[1], 70.708344) && near(gw[2], 151.058735), `green weights ${gw}`);
  check(near(bw[0], 81.304348) && near(bw[1], 173.695652), `blue weights ${bw}`);
  // red is bits 0-2, green 3-5, blue 6-7 (MAME superpac_palette)
  const prom = new Uint8Array(32);
  for (let i = 0; i < 8; i++) { prom[i] = i; prom[8 + i] = i << 3; }
  for (let i = 0; i < 4; i++) prom[16 + i] = i << 6;
  prom[20] = 0xff;
  const rgb = decodePalette(prom);
  const levels3 = [0, 33, 71, 104, 151, 184, 222, 255], levels2 = [0, 81, 174, 255];
  for (let i = 0; i < 8; i++) {
    eq([rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]].join(), [levels3[i], 0, 0].join(), `red level ${i}`);
    eq([rgb[24 + 3 * i], rgb[24 + 3 * i + 1], rgb[24 + 3 * i + 2]].join(), [0, levels3[i], 0].join(), `green level ${i}`);
  }
  for (let i = 0; i < 4; i++) {
    eq([rgb[48 + 3 * i], rgb[48 + 3 * i + 1], rgb[48 + 3 * i + 2]].join(), [0, 0, levels2[i]].join(), `blue level ${i}`);
  }
  eq([rgb[60], rgb[61], rgb[62]].join(), '255,255,255', 'all bits set is white');
}

// ---- graphics layouts ----------------------------------------------------------------------------------------------
// MAME's gfx_layout decoding, written out generically: bit k of the ROM is bit (7 - k % 8) of byte k / 8; plane 0
// gives the high bit of the pixel.
function layoutPixel(rom: Uint8Array, inc: number, planes: number[], xo: number[], yo: number[], code: number, x: number,
  y: number): number {
  let v = 0;
  for (let p = 0; p < planes.length; p++) {
    const k = code * inc + planes[p] + xo[x] + yo[y];
    v = (v << 1) | ((rom[k >> 3] >> (7 - (k & 7))) & 1);
  }
  return v;
}
const step = (start: number, n: number, d: number) => Array.from({ length: n }, (_, i) => start + i * d);
const CHAR_X = [...step(64, 4, 1), ...step(0, 4, 1)], CHAR_Y = step(0, 8, 8);
const SPR_X = [...step(0, 4, 1), ...step(64, 4, 1), ...step(128, 4, 1), ...step(192, 4, 1)];
const SPR_Y = [...step(0, 8, 8), ...step(256, 8, 8)];
const charRef = (rom: Uint8Array, k: number, x: number, y: number) => layoutPixel(rom, 128, [0, 4], CHAR_X, CHAR_Y, k, x, y);
const sprRef = (rom: Uint8Array, k: number, x: number, y: number) => layoutPixel(rom, 512, [0, 4], SPR_X, SPR_Y, k, x, y);
{
  const c = new Uint8Array(0x1000);
  c[16 * 5 + 8 + 3] = 0x80;      // char 5, x 0, y 3: high plane
  c[16 * 5 + 6] = 0x01;          // char 5, x 7, y 6: low plane
  eq(charPixel(c, 5, 0, 3), 2, 'char pixel high plane');
  eq(charPixel(c, 5, 7, 6), 1, 'char pixel low plane');
  eq(charPixel(c, 5, 1, 3), 0, 'char pixel neighbour');
  const s = new Uint8Array(0x2000);
  s[64 * 9 + 8 * 2 + 5 + 32] = 0x44;   // sprite 9, x 9 (column 2, j 1), y 13: both planes
  eq(spritePixel(s, 9, 9, 13), 3, 'sprite pixel both planes');
  eq(spritePixel(s, 9, 9, 5), 0, 'sprite pixel upper half is another byte');
  const rc = randomBytes(0x1000), rs = randomBytes(0x2000);
  let bad = 0;
  for (let k = 0; k < 256; k++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (charPixel(rc, k, x, y) !== charRef(rc, k, x, y)) bad++;
  for (let k = 0; k < 128; k++) for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (spritePixel(rs, k, x, y) !== sprRef(rs, k, x, y)) bad++;
  eq(bad, 0, 'char and sprite decoding equal MAME charlayout / spritelayout_2bpp');
}

// ---- tilemap scan --------------------------------------------------------------------------------------------------
// The video RAM layout on the native 36 x 28 grid (MAME's superpac_tilemap_scan, restated): native columns 2-33 are
// the playfield, 32 bytes per column-pair row of RAM, offset (row + 2) * 32 + (col - 2); the two columns at each side
// are the status lines, kept in RAM rows 30, 31 (columns 0, 1) and 0, 1 (columns 34, 35) at index row + 2. The
// upright cell (row, col) is native (col = row, row = 27 - col).
function nativeOffset(col: number, row: number): number {
  if (col >= 2 && col <= 33) return ((row + 2) << 5) + (col - 2);
  const ramRow = col < 2 ? 30 + col : col - 34;
  return (ramRow << 5) + row + 2;
}
{
  const seen = new Set<number>();
  let bad = 0;
  for (let r = 0; r < 36; r++) {
    for (let c = 0; c < 28; c++) {
      const o = videoRamOffset(r, c);
      if (o !== nativeOffset(r, 27 - c)) bad++;
      seen.add(o);
    }
  }
  eq(bad, 0, 'videoRamOffset equals superpac_tilemap_scan turned upright');
  eq(seen.size, 1008, 'every shown cell has its own offset');
  eq(videoRamOffset(0, 0), 0x3dd, 'top-left cell (score line)');
  eq(videoRamOffset(2, 0), 0x3a0, 'first playfield row, left');
  eq(videoRamOffset(2, 27), 0x040, 'first playfield row, right');
  eq(videoRamOffset(35, 27), 0x022, 'bottom-right cell');
  for (const o of [0x000, 0x001, 0x01e, 0x021, 0x03e, 0x03f, 0x3c0, 0x3c1, 0x3de, 0x3e1, 0x3fe, 0x3ff]) {
    check(!seen.has(o), `offset ${o.toString(16)} is never shown`);
  }
}

// ---- synthetic ROMs and a model of the picture -------------------------------------------------------------------
function randomRoms(): MappyVideoRoms {
  const palette = new Uint8Array(32);
  for (let i = 0; i < 32; i++) palette[i] = i | (rnd(8) << 5);     // 32 different colours (red and green bits differ)
  return {
    chars: randomBytes(0x1000), sprites: randomBytes(0x2000), palette,
    charLookup: Uint8Array.from({ length: 256 }, () => rnd(256)),
    // plenty of 15 (transparent) and of 0/1 (over priority tiles); the high 4 bits are noise the hardware ignores
    spriteLookup: Uint8Array.from({ length: 256 }, () => (rnd(3) ? [15, 15, 0, 1][rnd(4)] : rnd(16)) | (rnd(16) << 4)),
  };
}

/** The picture by MAME's recipe (SPEC 7.7): a native 288 x 224 pen bitmap, a separate sprite layer that starts
 *  empty, the five composition steps, then ROT90 and the palette. Slow and plain on purpose, and organised differently
 *  from the renderer: whole sprites are mirrored as one box, and everything is per native pixel. */
function model(roms: MappyVideoRoms, gfx: MappyGfx, ram: Uint8Array, flip: boolean): Uint32Array {
  const W = 288, H = 224, EMPTY = -1;
  const charColour = (pen: number) => ((roms.charLookup[pen] & 15) ^ 15) + 16;     // pens 0-255
  const spriteColour = (pen: number) => roms.spriteLookup[pen] & 15;                // pens 0-255 of the sprite set
  const at = (X: number, Y: number) => (flip ? (H - 1 - Y) * W + (W - 1 - X) : Y * W + X);

  // the tilemap: per native pixel its character pen and whether it is a priority, non-background pixel
  const tilePen = new Int16Array(W * H), tileOver = new Uint8Array(W * H);
  for (let col = 0; col < 36; col++) {
    for (let row = 0; row < 28; row++) {
      const o = nativeOffset(col, row), attr = ram[ATTR_BASE + o];
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const pen = (attr & 0x3f) * 4 + charRef(roms.chars, ram[o], x, y), p = at(col * 8 + x, row * 8 + y);
          tilePen[p] = pen;
          tileOver[p] = attr & 0x40 && charColour(pen) !== 31 ? 1 : 0;
        }
      }
    }
  }

  // the sprite layer: the last slot's opaque pixel wins
  const layer = new Int16Array(W * H).fill(EMPTY);
  for (let slot = 0; slot < 64; slot++) {
    const a = SPRITE_A + 2 * slot, b = SPRITE_B + 2 * slot, c = SPRITE_C + 2 * slot;
    if (ram[c + 1] & 2) continue;                                    // switched off
    const wide = (ram[c] & 4) !== 0, tall = (ram[c] & 8) !== 0, w = wide ? 32 : 16, h = tall ? 32 : 16;
    const left = ram[b + 1] + (ram[c + 1] & 1) * 256 - 40;
    const top = (((257 - ram[b] - (tall ? 16 : 0)) % 256) + 256) % 256 - 32;
    const mirrorX = ((ram[c] & 1) !== 0) !== flip, mirrorY = ((ram[c] & 2) !== 0) !== flip;
    const first = ram[a] & (wide ? 0xfe : 0xff) & (tall ? 0xfd : 0xff), colour = ram[a + 1] % 64;
    // A double sprite is the 2 x 2 (or 2 x 1, 1 x 2) arrangement first, first + 1 / first + 2, first + 3, and a
    // mirror turns the whole box over.
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const X = left + px, Y = top + py;
        if (X < 0 || X >= W || Y < 0 || Y >= H) continue;
        const sx = mirrorX ? w - 1 - px : px, sy = mirrorY ? h - 1 - py : py;
        const code = (first + 2 * (sy >> 4) + (sx >> 4)) % 128;
        const pen = colour * 4 + sprRef(roms.sprites, code, sx & 15, sy & 15);
        if (spriteColour(pen) !== 15) layer[Y * W + X] = pen;
      }
    }
  }

  // composition, then upright and coloured
  const out = new Uint32Array(VIDEO_W * VIDEO_H);
  for (let v = 0; v < VIDEO_H; v++) {
    for (let u = 0; u < VIDEO_W; u++) {
      const p = (223 - u) * W + v, s = layer[p];
      let colour = charColour(tilePen[p]);                          // 1. the tile
      if (s !== EMPTY) colour = spriteColour(s);                     // 2-3. the sprite layer over it
      if (tileOver[p]) colour = charColour(tilePen[p]);              // 4. priority tiles again
      if (s !== EMPTY && spriteColour(s) <= 1) colour = spriteColour(s);   // 5. lookup 0/1 over everything
      out[v * VIDEO_W + u] = gfx.colors[colour];
    }
  }
  return out;
}

function firstDiff(a: Uint32Array, b: Uint32Array): string {
  let n = 0, first = -1;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { n++; if (first < 0) first = i; }
  return n ? `${n} pixels differ, first at u ${first % VIDEO_W} v ${Math.floor(first / VIDEO_W)}` : '';
}

function randomRam(): Uint8Array {
  const ram = randomBytes(0x2000);
  for (let i = 0; i < 64; i++) if (rnd(5) === 0) ram[SPRITE_C + 2 * i + 1] |= 2;
  return ram;
}

// ---- random frames against the model; one renderer kept across frames checks the tile cache -------------------------
{
  const roms = randomRoms(), gfx = decodeMappyGfx(roms), kept = new MappyVideo(gfx);
  const out = new Uint32Array(VIDEO_W * VIDEO_H);
  let ram = randomRam();
  for (let f = 0; f < 24; f++) {
    const flip = f % 6 >= 3;
    if (f % 4 === 0) ram = randomRam();
    else for (let k = 0; k < 40; k++) ram[rnd(0x2000)] = rnd(256);       // a few changes, as between frames
    kept.render(ram, flip, out);
    const d = firstDiff(out, model(roms, gfx, ram, flip));
    check(d === '', `random frame ${f} (flip ${flip}): ${d}`);
  }
  // the same character in every cell: a flip changes no cell's code or attribute, only how it is drawn
  const same = randomRam();
  for (let o = 0; o < 0x400; o++) { same[o] = 0x5a; same[ATTR_BASE + o] = 0x47; }
  for (const flip of [false, true, false]) {
    kept.render(same, flip, out);
    const d = firstDiff(out, model(roms, gfx, same, flip));
    check(d === '', `uniform tilemap, flip ${flip}: ${d}`);
  }
  const fresh = new MappyVideo(gfx), out2 = new Uint32Array(VIDEO_W * VIDEO_H);
  fresh.render(ram, false, out2);
  kept.render(ram, false, out);
  eq(firstDiff(out, out2), '', 'kept renderer equals a fresh one');
  kept.invalidate();
  kept.render(ram, false, out);
  eq(firstDiff(out, out2), '', 'invalidate() then render equals a fresh one');
}

// ---- hand-built frames -------------------------------------------------------------------------------------------
// Characters: code k is solid pixel value k & 3, except code 4 whose native column x has value x & 3. Sprites: code k
// is solid value 1 + (k % 3), except code 100, whose native pixel (x, y) is 3 when x < 8 and y < 8 (top-left quarter),
// 2 when x >= 8 and y < 8, else 1, and code 127, all value 0 (transparent). Palette: colour i has red level i & 7,
// green level i >> 3 (all 32 differ).
function handRoms(): MappyVideoRoms {
  const chars = new Uint8Array(0x1000), sprites = new Uint8Array(0x2000);
  const setChar = (k: number, x: number, y: number, v: number) => {
    const i = 16 * k + (x < 4 ? 8 : 0) + y, j = x & 3;
    chars[i] = (chars[i] & ~((1 << (7 - j)) | (1 << (3 - j)))) | ((v >> 1) << (7 - j)) | ((v & 1) << (3 - j));
  };
  const setSpr = (k: number, x: number, y: number, v: number) => {
    const i = 64 * k + 8 * (x >> 2) + (y & 7) + 32 * (y >> 3), j = x & 3;
    sprites[i] = (sprites[i] & ~((1 << (7 - j)) | (1 << (3 - j)))) | ((v >> 1) << (7 - j)) | ((v & 1) << (3 - j));
  };
  for (let k = 0; k < 256; k++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) setChar(k, x, y, k === 4 ? x & 3 : k & 3);
  for (let k = 0; k < 128; k++) {
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) setSpr(k, x, y, k === 100 ? (y < 8 ? (x < 8 ? 3 : 2) : 1) : k === 127 ? 0 : 1 + (k % 3));
    }
  }
  const palette = Uint8Array.from({ length: 32 }, (_, i) => i);
  // character pen 4c + p: lookup (c + p) & 15, so colour index ((c + p) & 15 ^ 15) + 16; lookup 0 (colour 31) is
  // background. Sprite pen 4c + p: lookup 15 (transparent) for p = 0, else (c + p) % 15 (0..14).
  const charLookup = Uint8Array.from({ length: 256 }, (_, pen) => ((pen >> 2) + (pen & 3)) & 15);
  const spriteLookup = Uint8Array.from({ length: 256 }, (_, pen) => ((pen & 3) === 0 ? 15 : ((pen >> 2) + (pen & 3)) % 15));
  return { chars, sprites, palette, charLookup, spriteLookup };
}
{
  const roms = handRoms(), gfx = decodeMappyGfx(roms), video = new MappyVideo(gfx);
  const out = new Uint32Array(VIDEO_W * VIDEO_H);
  const at = (u: number, v: number) => out[v * VIDEO_W + u];
  const charCol = (color: number, p: number) => gfx.colors[(((color + p) & 15) ^ 15) + 16];
  const sprCol = (color: number, p: number) => gfx.colors[(color + p) % 15];
  const blank = () => {
    const ram = new Uint8Array(0x2000);   // every cell code 0 colour 0; sprites off
    for (let i = 0; i < 64; i++) ram[SPRITE_C + 2 * i + 1] = 2;
    return ram;
  };
  const sprite = (ram: Uint8Array, i: number, code: number, color: number, x: number, ybyte: number, c0 = 0, msb = 0) => {
    ram[SPRITE_A + 2 * i] = code; ram[SPRITE_A + 2 * i + 1] = color;
    ram[SPRITE_B + 2 * i] = ybyte; ram[SPRITE_B + 2 * i + 1] = x;
    ram[SPRITE_C + 2 * i] = c0; ram[SPRITE_C + 2 * i + 1] = msb;
  };
  // native top edge for a Y byte: ((257 - b - 16 * dh) & 0xFF) - 32; native (X, Y) is upright (223 - Y, X)

  // tiles: cell (row 5, col 3) code 2 colour 7: every pixel pen 7*4+2
  let ram = blank();
  const o = videoRamOffset(5, 3);
  ram[o] = 2; ram[ATTR_BASE + o] = 7 | 0x80;     // bit 7 is ignored
  video.render(ram, false, out);
  eq(at(3 * 8 + 4, 5 * 8 + 4), charCol(7, 2), 'tile colour from attribute bits 0-5, pixel value from the character');
  eq(at(3 * 8 + 8, 5 * 8 + 4), charCol(0, 0), 'neighbour cell');
  // character 4 varies along native x, which is upright v: rows of the cell differ, columns do not
  ram[o] = 4; ram[ATTR_BASE + o] = 0;
  video.render(ram, false, out);
  eq(at(24, 40 + 3), charCol(0, 3), 'upright row 3 of a cell is native column 3');
  eq(at(31, 40 + 1), charCol(0, 1), 'upright row 1 of a cell is native column 1');
  // flip screen: the cell moves to (35 - 5, 27 - 3) and turns: its upright row 3 lands on row 4
  video.render(ram, true, out);
  eq(at((27 - 3) * 8 + 2, (35 - 5) * 8 + 4), charCol(0, 3), 'flipped tilemap turns 180 degrees');

  // a sprite: code 1 (solid value 2), colour 5, native left 10, top 20 -> upright u 188..203, v 10..25
  ram = blank();
  sprite(ram, 0, 1, 5, 10 + 40, (257 - 52) & 0xff);
  video.render(ram, false, out);
  eq(at(223 - 20, 10), sprCol(5, 2), 'sprite top-left corner');
  eq(at(223 - 35, 25), sprCol(5, 2), 'sprite bottom-right corner');
  eq(at(223 - 36, 25), charCol(0, 0), 'below the sprite');
  eq(at(223 - 20, 26), charCol(0, 0), 'right of the sprite');
  // colour byte 5 + 64 and code 1 + 128 wrap to the same sprite
  sprite(ram, 0, 1 + 128, 5 + 64, 10 + 40, (257 - 52) & 0xff);
  video.render(ram, false, out);
  eq(at(223 - 20, 10), sprCol(5, 2), 'code wraps at 128 and colour at 64');
  // off bit
  ram[SPRITE_C + 1] = 2;
  video.render(ram, false, out);
  eq(at(223 - 20, 10), charCol(0, 0), 'slot off (C1 bit 1)');
  // X bit 8: B1 = 0 with C1 bit 0 is native X 216
  ram = blank();
  sprite(ram, 0, 1, 5, 0, (257 - 52) & 0xff, 0, 1);
  video.render(ram, false, out);
  eq(at(223 - 20, 216), sprCol(5, 2), 'X bit 8');
  eq(at(223 - 20, 215), charCol(0, 0), 'X bit 8, left of the sprite');
  // clipping, no wrap: native X -8 shows columns 8..15 only; native X 280 shows 280..287 only
  ram = blank();
  sprite(ram, 0, 1, 5, 32, (257 - 52) & 0xff);
  sprite(ram, 1, 1, 6, 320 & 0xff, (257 - 132) & 0xff, 0, 1);
  video.render(ram, false, out);
  eq(at(223 - 20, 0), sprCol(5, 2), 'left clip: column 8 of the sprite at the edge');
  eq(at(223 - 20, 287), charCol(0, 0), 'left clip: nothing wraps to the right edge');
  eq(at(223 - 100, 287), sprCol(6, 2), 'right clip: last column on screen');
  eq(at(223 - 100, 0), charCol(0, 0), 'right clip: nothing wraps to the left edge');
  // Y: byte 0 puts the top at native (257 & 0xFF) - 32 = -31, rows -31..-16: all off the top, nothing wraps
  ram = blank();
  sprite(ram, 0, 1, 5, 40 + 100, 0);
  video.render(ram, false, out);
  eq(at(223 - 0, 100), charCol(0, 0), 'Y byte 0: top at native -31, so native row 0 is past the sprite');
  eq(at(0, 100), charCol(0, 0), 'Y byte 0: nothing at the bottom edge either');
  sprite(ram, 0, 1, 5, 40 + 100, 2);                    // top (255 & 255) - 32 = 223: one row
  video.render(ram, false, out);
  eq(at(0, 100), sprCol(5, 2), 'Y byte 2: the sprite\'s first row on native row 223');
  sprite(ram, 0, 1, 5, 40 + 100, 16);                   // top (241 & 255) - 32 = 209: rows 209..223
  video.render(ram, false, out);
  eq(at(0, 100), sprCol(5, 2), 'Y near the bottom edge: native row 223');
  eq(at(223 - 208, 100), charCol(0, 0), 'Y near the bottom edge: native row 208 empty');
  // double height Y wrap: byte 250 -> (257 - 250 - 16) & 255 = 247, top 215: only 9 rows show, nothing wraps to the top
  sprite(ram, 0, 0, 5, 40 + 100, 250, 8);
  video.render(ram, false, out);
  eq(at(223 - 215, 100), sprCol(5, 1), 'double height Y wrap: rows from 215');
  eq(at(223 - 0, 100), charCol(0, 0), 'double height Y wrap: no wrap to the top');

  // double size: code 101 with both doubles -> base 100: quarters 100 (top-left), 101, 102, 103
  ram = blank();
  sprite(ram, 0, 101, 3, 40 + 50, (257 - 16 - 72) & 0xff, 4 | 8);     // native left 50, top 40
  video.render(ram, false, out);
  const q = (dx: number, dy: number) => at(223 - (40 + dy), 50 + dx);
  eq(q(0, 0), sprCol(3, 3), 'double: top-left quarter is the base code, its top-left pixel');
  eq(q(20, 0), sprCol(3, 1 + (101 % 3)), 'double: top-right quarter is base + 1');
  eq(q(0, 20), sprCol(3, 1 + (102 % 3)), 'double: bottom-left quarter is base + 2');
  eq(q(20, 20), sprCol(3, 1 + (103 % 3)), 'double: bottom-right quarter is base + 3');
  // flip X swaps the quarters left-right and mirrors each: code 100's top-left pixel moves to native (31, 0)
  ram[SPRITE_C] = 4 | 8 | 1;
  video.render(ram, false, out);
  eq(q(31, 0), sprCol(3, 3), 'double flip X: the base quarter mirrored to the right');
  eq(q(20, 0), sprCol(3, 2), 'double flip X: right quarter holds the base, mirrored (its x 11)');
  eq(q(0, 0), sprCol(3, 1 + (101 % 3)), 'double flip X: left quarter holds base + 1');
  eq(q(0, 20), sprCol(3, 1 + (103 % 3)), 'double flip X: bottom-left quarter holds base + 3');
  // flip Y as well
  ram[SPRITE_C] = 4 | 8 | 3;
  video.render(ram, false, out);
  eq(q(31, 31), sprCol(3, 3), 'double flip X+Y: base quarter bottom-right, mirrored');
  // the flip screen inverts the flip bits but keeps the position
  video.render(ram, true, out);
  eq(q(0, 0), sprCol(3, 3), 'flip screen undoes both flip bits; position unchanged');
  // double width only: base clears bit 0 only; without double height the Y byte for top 40 is 257 - 72
  ram[SPRITE_A] = 103; ram[SPRITE_C] = 4; ram[SPRITE_B] = (257 - 72) & 0xff;
  video.render(ram, false, out);
  eq(q(0, 0), sprCol(3, 1 + (102 % 3)), 'double width: base is code & ~1');
  eq(q(20, 0), sprCol(3, 1 + (103 % 3)), 'double width: right half is base + 1');
  eq(q(0, 20), charCol(0, 0), 'double width: 16 rows high');

  // priority: cell with attribute bit 6, character value 1 everywhere (not background unless its lookup is 0)
  ram = blank();
  const po = videoRamOffset(10, 10);
  ram[po] = 1; ram[ATTR_BASE + po] = 0x40 | 2;         // char pen 2*4+1: lookup 3, colour 28: not background
  const pu = 10 * 8 + 3, pv = 10 * 8 + 3;               // a pixel in that cell; native (pv, 223 - pu)
  const nx = pv, ny = 223 - pu;
  // sprite colour 13, code 0 (value 1): lookup (13 + 1) % 15 = 14 (plain); colour 14 value 1: lookup 0 (eyes)
  sprite(ram, 0, 0, 13, nx + 40, (257 - (ny + 32)) & 0xff);
  video.render(ram, false, out);
  eq(at(pu, pv), charCol(2, 1), 'priority tile pixel covers a plain sprite');
  ram[ATTR_BASE + po] = 2;
  video.render(ram, false, out);
  eq(at(pu, pv), sprCol(13, 1), 'without bit 6 the sprite covers the tile');
  ram[ATTR_BASE + po] = 0x40 | 15;                      // char pen 15*4+1: lookup 0 -> colour 31, background
  video.render(ram, false, out);
  eq(at(pu, pv), sprCol(13, 1), 'priority tile background (colour 31) does not cover the sprite');
  ram[ATTR_BASE + po] = 0x40 | 2;
  sprite(ram, 0, 0, 14, nx + 40, (257 - (ny + 32)) & 0xff);
  video.render(ram, false, out);
  eq(at(pu, pv), sprCol(14, 1), 'lookup 0/1 sprite pixel goes over the priority tile');
  // stacking: the topmost sprite pixel decides
  sprite(ram, 0, 0, 14, nx + 40, (257 - (ny + 32)) & 0xff);      // eyes below
  sprite(ram, 1, 0, 13, nx + 40, (257 - (ny + 32)) & 0xff);      // plain on top
  video.render(ram, false, out);
  eq(at(pu, pv), charCol(2, 1), 'plain sprite over eyes sprite: the priority tile wins');
  sprite(ram, 0, 0, 13, nx + 40, (257 - (ny + 32)) & 0xff);      // plain below
  sprite(ram, 1, 0, 14, nx + 40, (257 - (ny + 32)) & 0xff);      // eyes on top
  video.render(ram, false, out);
  eq(at(pu, pv), sprCol(14, 1), 'eyes sprite over plain sprite: the sprite wins');
  // draw order without priority: the later slot covers
  ram[ATTR_BASE + po] = 2;
  sprite(ram, 0, 0, 13, nx + 40, (257 - (ny + 32)) & 0xff);
  sprite(ram, 1, 1, 9, nx + 40, (257 - (ny + 32)) & 0xff);
  video.render(ram, false, out);
  eq(at(pu, pv), sprCol(9, 2), 'a later slot covers an earlier one');
  // transparent pixels (lookup 15) show what is under them, also over a priority tile with an eyes sprite below
  sprite(ram, 1, 127, 9, nx + 40, (257 - (ny + 32)) & 0xff);    // code 127: all value 0, lookup 15
  video.render(ram, false, out);
  eq(at(pu, pv), sprCol(13, 1), 'a transparent sprite on top leaves the one below');
  ram[ATTR_BASE + po] = 0x40 | 2;
  sprite(ram, 0, 0, 14, nx + 40, (257 - (ny + 32)) & 0xff);
  video.render(ram, false, out);
  eq(at(pu, pv), sprCol(14, 1), 'a transparent sprite over an eyes sprite: the eyes still cover the priority tile');

  // text: PAUSED in both fonts, and its place turned with the flip
  eq(textCode('superpac', 'A'), 0x41, 'superpac A'); eq(textCode('superpac', '0'), 0x30, 'superpac 0');
  eq(textCode('superpac', ' '), 0x20, 'superpac space'); eq(textCode('superpac', '!'), 0x5b, 'superpac !');
  eq(textCode('superpac', '#'), 0x20, 'superpac unknown is blank');
  eq(textCode('pacnpal', 'A'), 0x0a, 'pacnpal A'); eq(textCode('pacnpal', 'Z'), 0x23, 'pacnpal Z');
  eq(textCode('pacnpal', '9'), 0x09, 'pacnpal 9'); eq(textCode('pacnpal', ' '), 0x24, 'pacnpal space');
  eq(textCode('pacnpal', '!'), 0x30, 'pacnpal !'); eq(textCode('pacnpal', '#'), 0x24, 'pacnpal unknown is blank');
  ram = blank();
  video.render(ram, false, out);
  const at0 = PAUSE_TEXT.superpac;
  video.drawText(out, 'superpac', 'D', at0.row, at0.col, 6, false);   // D = 0x44: character value 0x44 & 3 = 0
  eq(at(at0.col * 8 + 1, at0.row * 8 + 1), charCol(6, 0), 'text cell drawn with the given colour');
  video.drawText(out, 'superpac', 'E', at0.row, at0.col + 1, 6, true);   // E = 0x45: value 1, flipped place
  eq(at((27 - at0.col - 1) * 8 + 1, (35 - at0.row) * 8 + 1), charCol(6, 1), 'flipped text lands turned 180 degrees');
}

if (fails) { console.error(`mappy-video: ${fails} failure(s)`); process.exit(1); }
console.log('MAPPY VIDEO OK');
