// Pure ROM-free tile & sprite canvas renderer driven by a GfxPack (decoded from ROMs 5e, 5f, 7f, 4a).
// Contains zero bundled pixel or palette data; call setGfxPack() before rendering.
import type { GfxPack } from '../roms/romset.ts';

let gfx: GfxPack | null = null;
const tileCache = new Map<number, HTMLCanvasElement>();
const sprCache = new Map<number, HTMLCanvasElement | null>();

export function setGfxPack(pack: GfxPack) {
  if (pack === gfx) return;
  gfx = pack;
  clearGfxCache();
}

/** Draw every tile and sprite again when next needed. */
export function clearGfxCache() {
  tileCache.clear();
  sprCache.clear();
}

/** One 8x8 tile in colour code (colour RAM byte & 0x1F). Pen 0 is black, opaque like the hardware. */
export function tileCanvas(code: number, color: number, transparent = false): HTMLCanvasElement {
  const key = (code << 8) | (color & 0x7f) | (transparent ? 128 : 0);
  let c = tileCache.get(key);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = 8;
  const x = c.getContext('2d')!;
  const rows = gfx?.tiles[String(code)], pens = gfx?.palette[String(color & 0x7f)];
  if (!transparent) {
    x.fillStyle = pens?.[0] ?? '#000';
    x.fillRect(0, 0, 8, 8);
  }
  if (rows && pens) {
    for (let y = 0; y < 8; y++) {
      for (let i = 0; i < 8; i++) {
        const pen = rows[y][i];
        if (pen === '.') continue;
        x.fillStyle = pens[Number(pen)];
        x.fillRect(i, y, 1, 1);
      }
    }
  }
  tileCache.set(key, c);
  return c;
}

/** Hardware sprite `code` (bits 0-5 sprite #, bit 7 flip X, bit 6 flip Y) in colour code `color`, or null if it is
 *  fully transparent. */
export function spriteCanvas(code: number, color: number): HTMLCanvasElement | null {
  const key = (code << 7) | (color & 0x7f);
  if (sprCache.has(key)) return sprCache.get(key)!;
  const rows = gfx?.sprites[String((code & 0x3f) | ((code & 0x100) >> 2))];
  const look = gfx?.lookup[String(color & 0x7f)];
  const pens = gfx?.palette[String(color & 0x7f)];
  if (!rows || !look || !pens) {
    sprCache.set(key, null);
    return null;
  }
  const mx = (code & 0x80) !== 0, my = (code & 0x40) !== 0;
  let c: HTMLCanvasElement | null = document.createElement('canvas');
  c.width = c.height = 16;
  const x = c.getContext('2d')!;
  let any = false;
  for (let y = 0; y < 16; y++) {
    for (let i = 0; i < 16; i++) {
      const p = rows[y][i];
      if (p === '.' || look[Number(p)] === 0) continue;
      x.fillStyle = pens[Number(p)];
      x.fillRect(mx ? 15 - i : i, my ? 15 - y : y, 1, 1);
      any = true;
    }
  }
  if (!any) c = null;
  sprCache.set(key, c);
  return c;
}

function charCode(ch: string): number {
  if (ch >= 'A' && ch <= 'Z') return 0x41 + ch.charCodeAt(0) - 65;
  if (ch >= '0' && ch <= '9') return 0x30 + ch.charCodeAt(0) - 48;
  switch (ch) {
    case '!': return 0x5b;
    case '-': return 0x3b;
    case '.': return 0x25;
    case '"': return 0x26;
    case '/': return 0x3a;
    default: return 0x40;
  }
}

export function drawText(ctx: CanvasRenderingContext2D, s: string, row: number, col: number, color: number) {
  for (let i = 0; i < s.length; i++) ctx.drawImage(tileCanvas(charCode(s[i]), color), (col + i) * 8, row * 8);
}
