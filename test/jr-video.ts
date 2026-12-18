// Synthetic video test. Reference CRCs are of MAME 0.289's 224x288 RGB snapshots after six
// frames at each register setting. The CPU halts, so the fixture controls every display write.
import { PacMachine } from '../src/board/machine.ts';
import { buildGamePack, CHIP_SPECS, type ChipPool } from '../src/board/romset.ts';
import { crc32 } from '../src/board/zip.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

// Just the integer blits, clip and 180-degree rotation used by the board renderer.
class Canvas {
  width = 0;
  height = 0;
  pixels!: Int32Array;
  fillStyle = '#000';
  flip = false;
  clipped = false;
  getContext() {
    this.pixels = new Int32Array(this.width * this.height).fill(-1);
    return this;
  }
  save() {}
  restore() { this.clipped = this.flip = false; }
  translate() {}
  scale(x: number) { this.flip = x < 0; }
  beginPath() {}
  rect() {}
  clip() { this.clipped = true; }
  fillRect(x: number, y: number, w: number, h: number, color = parseInt(this.fillStyle.slice(1), 16)) {
    for (let j = y; j < y + h; j++) this.pixels.fill(color, this.width * j + x, this.width * j + x + w);
  }
  clearRect(x: number, y: number, w: number, h: number) { this.fillRect(x, y, w, h, -1); }
  drawImage(src: Canvas, ...args: number[]) {
    const [x, y, w, h, left, top] = args.length === 2 ? [0, 0, src.width, src.height, ...args] : args;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const a = this.flip ? this.width - 1 - left - i : left + i;
      const b = this.flip ? this.height - 1 - top - j : top + j;
      if (a < 0 || a >= this.width || b < 0 || b >= this.height || (this.clipped && (b < 16 || b >= 272))) continue;
      const n = src.pixels[(y + j) * src.width + x + i];
      if (n !== -1) this.pixels[b * this.width + a] = n;
    }
  }
}
Object.assign(globalThis, { document: { createElement: () => new Canvas() } });

const pool: ChipPool = {};
let seed = 1337;
for (const { id, size } of CHIP_SPECS) {
  if (!id.startsWith('jr') && id !== 'prom1m') continue;
  const bytes = pool[id] = new Uint8Array(size);
  if (id === 'jr8d') bytes.set([0xf3, 0x76]);
  if (id === 'jr2c' || id === 'jr2e') {
    for (let i = 0; i < size; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      bytes[i] = seed >>> 24;
    }
  }
  if (id === 'jr9e' || id === 'jr9f') {
    const shift = id === 'jr9e' ? 0 : 4;
    for (let i = 0; i < 32; i++) bytes[i] = i % 16 ? ((i * 73 + 15) >> shift) & 15 : 0;
  }
  if (id === 'jr9p') for (let i = 0; i < 256; i++) bytes[i] = i % 4 ? (i * 7 + (i >> 3)) % 15 + 1 : 0;
}

const m = new PacMachine({ ...DEFAULT_SETTINGS }, buildGamePack('jrpacman', pool));
const b = m.board;
for (let i = 0; i < 2048; i++) b.mem[0x4000 + i] = i * 7 + (i >> 4);
for (let i = 0; i < 8; i++) {
  b.mem[0x4ff0 + i * 2] = i * 15 + 5;
  b.mem[0x4ff1 + i * 2] = i * 3 + 1;
  b.spriteXY[i * 2] = i * 25 + 38;
  b.spriteXY[i * 2 + 1] = 200 - i * 23;
}

for (const [scroll, palette, lookup, priority, tile, sprite, flip, expected] of [
  [0,   0, 0, 0, 0, 0, 0, 0x18207819],
  [117, 1, 0, 1, 1, 1, 0, 0x58c5931b],
  [208, 0, 1, 0, 1, 1, 0, 0x0c04a7a3],
  [255, 1, 1, 1, 0, 0, 0, 0x3a0f43a3],
  [88,  0, 1, 1, 1, 1, 1, 0xd2b57985],
  [0,   0, 0, 0, 0, 0, 1, 0xb7fbb0eb],
]) {
  b.jrVideo!.set([palette, lookup, 0, priority, tile, sprite, 0, 0, scroll]);
  b.latch[3] = flip;
  const canvas = new Canvas();
  canvas.width = 224;
  canvas.height = 288;
  m.render(canvas.getContext() as unknown as CanvasRenderingContext2D, false);
  const rgb = new Uint8Array(canvas.pixels.length * 3);
  let k = 0;
  for (const color of canvas.pixels) {
    rgb[k++] = color >> 16;
    rgb[k++] = color >> 8;
    rgb[k++] = color;
  }
  if (crc32(rgb) !== expected) throw Error(`Jr. video mismatch at scroll ${scroll}, flip ${flip}`);
}
console.log('JR VIDEO OK');
