// Hardware sprite placement formulas for the 224x288 portrait arcade display (pure, DOM-free).
export interface HwSprite { code: number; color: number; b0: number; b1: number }
export const WRAP_DY = -256;
export const CLIP_TOP = 16, CLIP_BOTTOM = 272;
export const DRAW_ORDER = [7, 6, 5, 4, 3, 2, 1, 0] as const;

/** Sprites 0-2 sit one pixel further left than the others on this board (MAME video/pacman.cpp, m_xoffsethack). */
export const xOffsetHack = (n: number): number => (n <= 2 ? 1 : 0);

export const screenX = (n: number, b0: number): number => 239 - b0 - xOffsetHack(n);
export const screenY = (b1: number): number => 272 - b1;

export function screenPos(n: number, b0: number, b1: number): { x: number; y: number } {
  return { x: screenX(n, b0), y: screenY(b1) };
}
