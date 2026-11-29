// Hardware sprite placement formulas for the 224x288 portrait arcade display (pure, DOM-free).
export interface HwSprite { code: number; color: number; b0: number; b1: number }
export const SCREEN_W = 224, SCREEN_H = 288;
export const WRAP_DY = -256;
export const CLIP_TOP = 16, CLIP_BOTTOM = 272;
export const DRAW_ORDER = [7, 6, 5, 4, 3, 2, 1, 0] as const;

export const hackOf = (n: number): number => (n <= 2 ? 1 : 0);

export function screenPos(n: number, b0: number, b1: number): { x: number; y: number } {
  return { x: 239 - b0 - hackOf(n), y: 272 - b1 };
}

export const decodeCode = (code: number) => ({
  sprite: code & 0x3f,
  mirrorX: (code & 0x80) !== 0,
  mirrorY: (code & 0x40) !== 0,
});
