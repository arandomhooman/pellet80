// Puts a Super Pac-Man board picture (src/mappy/video.ts) on the app's canvas: the board's Machine.render(ctx, paused)
// calls MappyScreen.draw. The context's transform is already set for a 224 x 288 picture (src/app/frame.ts), so the
// frame goes through a 224 x 288 canvas of its own and is drawn at (0, 0) under that transform.
import { VIDEO_W, VIDEO_H, PAUSE_TEXT, type MappyFont, type MappyVideo } from './video.ts';

/** Opaque black as one pixel of the frame buffer (ImageData byte order R, G, B, A, read little-endian). */
const OPAQUE_BLACK = 0xff000000;

export class MappyScreen {
  /** The frame buffer, VIDEO_W * VIDEO_H pixels in ImageData byte order; it shares its memory with `image`. */
  readonly pixels: Uint32Array;
  private readonly image: ImageData;
  private readonly canvas: HTMLCanvasElement;
  private readonly cctx: CanvasRenderingContext2D;

  constructor() {
    const bytes = new Uint8ClampedArray(VIDEO_W * VIDEO_H * 4);
    this.pixels = new Uint32Array(bytes.buffer);
    this.image = new ImageData(bytes, VIDEO_W, VIDEO_H);
    this.canvas = document.createElement('canvas');
    this.canvas.width = VIDEO_W;
    this.canvas.height = VIDEO_H;
    this.cctx = this.canvas.getContext('2d')!;
  }

  /** Draw the picture of the board as it stands: `ram` is the main CPU's 0x0000-0x1FFF, `flip` the flip-screen latch.
   *  `paused` writes PAUSED in the game's own lettering where the game writes READY!, turned with the screen, over
   *  everything else, on a black strip of that row with one blank cell before and after the word, as the game spaces
   *  its own words: no sprite and none of the game's text in that row (GAME OVER) runs into it, and the rows above
   *  and below stay whole. */
  draw(ctx: CanvasRenderingContext2D, video: MappyVideo, font: MappyFont, ram: Uint8Array, flip: boolean,
    paused: boolean) {
    video.render(ram, flip, this.pixels);
    if (paused) {
      const at = PAUSE_TEXT[font], word = 'PAUSED';
      this.blackBox((at.col - 1) * 8, at.row * 8, (word.length + 2) * 8, 8, flip);
      video.drawText(this.pixels, font, word, at.row, at.col, at.color, flip);
    }
    this.cctx.putImageData(this.image, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.canvas, 0, 0);
    ctx.restore();
  }

  /** Fill a box of the upright picture with black; `flip` puts it where the turned picture has it. */
  private blackBox(x: number, y: number, w: number, h: number, flip: boolean) {
    if (flip) {
      x = VIDEO_W - x - w;
      y = VIDEO_H - y - h;
    }
    for (let row = Math.max(0, y); row < Math.min(VIDEO_H, y + h); row++) {
      this.pixels.fill(OPAQUE_BLACK, row * VIDEO_W + Math.max(0, x), row * VIDEO_W + Math.min(VIDEO_W, x + w));
    }
  }
}
