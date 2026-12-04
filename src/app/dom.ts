// The page's elements (index.html), looked up once, and two small DOM helpers.
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => byId<HTMLButtonElement>(id);

export const canvas = byId<HTMLCanvasElement>('screen');
export const ctx = canvas.getContext('2d', { alpha: false })!;
/** The canvas's box: the CRT shader's canvas (src/app/crt.ts) and the scanline overlay lie over it. */
export const stageEl = byId('stage');

// ---- the bar and the D-pad
export const barEl = byId('bar');
export const gameBtn = button('gameBtn');
export const testBtn = button('testBtn');
export const rackBtn = button('rackBtn');
export const quitBtn = button('quitBtn');
export const coinBtn = button('coinBtn');
export const p1Btn = button('p1Btn');
export const p2Btn = button('p2Btn');
export const contBtn = button('contBtn');
export const setBtn = button('setBtn');
export const muteBtn = button('muteBtn');
export const pauseBtn = button('pauseBtn');
export const padEl = byId('pad');
export const dpadEl = padEl.querySelector<HTMLElement>('.dpad');
/** The game's button, beside the D-pad (shown for a machine with features.button). */
export const fireEl = byId('fire');
export const toastEl = byId('toast');

// ---- the screens that cover the game
export const settingsEl = byId('dip');
export const romsEl = byId('roms');
export const pickerEl = byId('picker');
export const importBtn = button('importBtn');
export const byoHelpBtn = button('byoHelpBtn');
export const manageBtn = button('manageBtn');
export const byoStatusEl = byId('byoStatus');
export const byoHelpEl = byId('byoHelp');
export const romInput = byId<HTMLInputElement>('romInput');

/** SETTINGS, MANAGE ROMS or the game picker covers the game: input meant for the cabinet is ignored. */
export const overlayOpen = (): boolean => !settingsEl.hidden || !pickerEl.hidden || !romsEl.hidden;

/** A new element with a class and a text. */
export function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.textContent = text;
  return el;
}
