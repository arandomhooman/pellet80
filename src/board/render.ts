// Draws the board's picture from its memory: the 28x36 tilemap (0x4000-0x47FF, rotated 180 deg when flip latch
// 0x5003 is set) and the 8 hardware sprites (0x4FF0-0x4FFF + 0x5060-0x506F), through src/board/gfx.ts.
import { clearGfxCache, tileCanvas, spriteCanvas, drawText } from './gfx.ts';
import { screenX, screenY, DRAW_ORDER, WRAP_DY, CLIP_TOP, CLIP_BOTTOM, type HwSprite } from './spritepos.ts';
import type { Board } from './board.ts';

export const W = 224, H = 288;
const COLS = 28, ROWS = 36;

/** Upright-screen cell -> video RAM offset (MAME pacman_scan_rows). Rows 0-1 / 34-35 are the HUD. */
export function screenOffset(row: number, col: number): number {
  if (row >= 2 && row <= 33) return 0x40 + 32 * (27 - col) + (row - 2);
  const k = row <= 1 ? 30 + row : row - 34;
  return (k << 5) + (29 - col);
}

const CELL_OFFSET = Int16Array.from({ length: ROWS * COLS }, (_, i) => screenOffset(Math.floor(i / COLS), i % COLS));

class TileLayer {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly shadow = new Int32Array(ROWS * COLS).fill(-1);
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d')!;
    this.ctx.imageSmoothingEnabled = false;
  }
  update(mem: Uint8Array) {
    for (let i = 0; i < CELL_OFFSET.length; i++) {
      // Index video/colour RAM directly at 0x4000/0x4400 instead of allocating a subarray view each frame.
      const o = CELL_OFFSET[i], tile = mem[0x4000 + o], color = mem[0x4400 + o] & 0x1f, key = (tile << 5) | color;
      if (this.shadow[i] === key) continue;
      this.shadow[i] = key;
      this.ctx.drawImage(tileCanvas(tile, color), (i % COLS) * 8, Math.floor(i / COLS) * 8);
    }
  }
}

/** Jr.'s 54-column playfield scrolls under a fixed two-row HUD at each end. */
export function jrOffset(row: number, col: number): number {
  if (row >= 2 && row < 34) return (55 - col) * 32 + row - 2;
  return 0x700 + ((row + 2) & 3) * 32 + 29 - col;
}

class JrLayer {
  private readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly shadow = new Int32Array(54 * ROWS).fill(-1);
  constructor() {
    this.canvas.width = 54 * 8;
    this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d')!;
  }
  draw(ctx: CanvasRenderingContext2D, mem: Uint8Array, regs: Uint8Array, bank: number) {
    const priority = !!regs[3];
    for (let row = 0; row < ROWS; row++) {
      const hud = row < 2 || row >= 34;
      for (let col = 0; col < (hud ? COLS : 54); col++) {
        const o = jrOffset(row, col);
        const tile = mem[0x4000 + o] | (regs[4] << 8);
        const color = (mem[0x4000 + (hud ? o + 0x80 : o & 31)] & 31) | bank;
        const i = row * 54 + col, key = (tile << 8) | color | (priority ? 128 : 0);
        if (this.shadow[i] === key) continue;
        this.shadow[i] = key;
        if (priority) this.ctx.clearRect(col * 8, row * 8, 8, 8);
        this.ctx.drawImage(tileCanvas(tile, color, priority), col * 8, row * 8);
      }
    }
    ctx.drawImage(this.canvas, 0, 0, W, 16, 0, 0, W, 16);
    ctx.drawImage(this.canvas, 0, H - 16, W, 16, 0, H - 16, W, 16);
    // The hardware scrolls the native Y axis. Portrait rotation makes that leftward in the source.
    const from = (this.canvas.width - W - regs[8] + this.canvas.width) % this.canvas.width;
    const first = Math.min(W, this.canvas.width - from);
    ctx.drawImage(this.canvas, from, 16, first, 256, 0, 16, first, 256);
    if (first < W) ctx.drawImage(this.canvas, 0, 16, W - first, 256, first, 16, W - first, 256);
  }
}

/** PAUSED: where the game writes READY! (row 20, from column 11), in its lettering, over the sprites, on a black strip
 *  of that row with one blank cell before and after the word, as the game spaces its own words: no sprite and none of
 *  the game's text in that row (GAME OVER) runs into it, and the rows above and below stay whole. */
const PAUSE_ROW = 20, PAUSE_COL = 11, PAUSE_TEXT = 'PAUSED';

let layer: TileLayer | null = null;
let jrLayer: JrLayer | null = null;
/** Forget every picture kept: the layers, and the tiles and sprites they are made of. */
export function resetRenderCache() {
  layer = null;
  jrLayer = null;
  clearGfxCache();
}

/** Undo the IRQ's two RLCAs (0x00E4-0x0111): hardware sprite byte back to ROM sprite code. */
export const hwToRomCode = (b: number): number => ((b >> 2) | (b << 6)) & 0xff;
const emuSlots: HwSprite[] = Array.from({ length: 8 }, () => ({ code: 0, color: 0, b0: 0, b1: 0 }));

function background(ctx: CanvasRenderingContext2D, b: Board, bank: number) {
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  if (b.latch[3]) {
    ctx.translate(W, H);
    ctx.scale(-1, -1);
  }
  if (b.jrVideo) {
    (jrLayer ??= new JrLayer()).draw(ctx, b.mem, b.jrVideo, bank);
  } else {
    layer ??= new TileLayer();
    layer.update(b.mem);
    ctx.drawImage(layer.canvas, 0, 0);
  }
  ctx.restore();
}

export function renderBoard(ctx: CanvasRenderingContext2D, b: Board, paused: boolean) {
  const mem = b.mem, jr = b.jrVideo;
  const bank = jr ? (jr[0] << 6) | (jr[1] << 5) : 0;
  if (jr?.[3]) {
    ctx.save();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  } else background(ctx, b, bank);
  for (let n = 0; n < 8; n++) {
    const s = emuSlots[n];
    s.code = hwToRomCode(mem[0x4ff0 + 2 * n]) | (jr ? jr[5] << 8 : 0);
    s.color = (mem[0x4ff1 + 2 * n] & 31) | bank;
    s.b0 = b.spriteXY[2 * n];
    s.b1 = b.spriteXY[2 * n + 1];
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, CLIP_TOP, W, CLIP_BOTTOM - CLIP_TOP);
  ctx.clip();
  for (const n of DRAW_ORDER) {
    const s = emuSlots[n];
    const x = screenX(n, s.b0);
    // 16x16 sprite at integer coords inside clip [0, W) x [CLIP_TOP, CLIP_BOTTOM): skip draws disjoint from the clip.
    if (x <= -16 || x >= W) continue;
    const img = spriteCanvas(s.code, s.color);
    if (!img) continue;
    const y = screenY(s.b1), wy = y + WRAP_DY;
    if (y + 16 > CLIP_TOP && y < CLIP_BOTTOM) ctx.drawImage(img, x, y);
    if (wy + 16 > CLIP_TOP && wy < CLIP_BOTTOM) ctx.drawImage(img, x, wy);
  }
  ctx.restore();
  if (jr?.[3]) background(ctx, b, bank);
  if (paused) {
    ctx.save();
    if (b.latch[3]) {   // turned with the picture, as the game's own text is
      ctx.translate(W, H);
      ctx.scale(-1, -1);
    }
    ctx.fillStyle = '#000';
    ctx.fillRect((PAUSE_COL - 1) * 8, PAUSE_ROW * 8, (PAUSE_TEXT.length + 2) * 8, 8);
    // Jr.'s letters use three shades of the HUD colour.
    drawText(ctx, PAUSE_TEXT, PAUSE_ROW, PAUSE_COL, jr ? 0x08 : 0x09);
    ctx.restore();
  }
}
