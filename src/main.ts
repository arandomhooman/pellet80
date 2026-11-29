import './style.css';
import { LiveSound } from './stream-audio.ts';
import wsgWorkletUrl from './wsg-worklet.ts?worker&url';
import { renderBoard, resetRenderCache, W, H } from './mspac/render.ts';
import { setGfxPack } from './mspac/gfx.ts';
import { setupInput, setupGamepad } from './input.ts';
import { loadSettings, saveSettings, markPadExplicit, isLatched, nextValue, valueLabel, ROWS, SECTIONS, NOTE, type Settings } from './settings.ts';
import { parseHigh, mergeHigh, resumeHigh } from './highscore.ts';
import { barButtons, barMode, backAction, keepScreenOn, Confirm, type UiState } from './ui.ts';
import { Machine, type MachineSnapshot } from './mspac/machine.ts';
import { FRAME_T, type Kind } from './mspac/board.ts';
import { IS_BYO, bundledGamePack } from './mspac/bundled.ts';
import {
  ALL_GAMES, buildGamePack, hasAnyGameChips, importRomBuffers, isGameReady, missingChips,
  BASE_CHIPS, CHIP_SPECS, EXCLUSIVE_CHIPS, EXPECTED_VIEW_CRC, GAME_CHIPS, PROM_CHIPS,
  type ChipPool, type GamePack,
} from './mspac/romset.ts';
import { loadChipPool, saveChipPool, removeGameRoms, clearAllRoms } from './mspac/romstore.ts';

// All three games run as their original arcade ROMs on the emulated Z80 board (src/mspac): the ROM handles its own
// power-on self-test, test mode, attract, coin and start logic, and DIP switches. The app wraps the cabinet around it:
// switches, display, WSG audio, saved games, and high scores.

declare global {
  interface Window {
    __pellet80Booted?: boolean;
    /** Android Back (MainActivity calls it): true = handled here; false = nothing to close, the app may exit. */
    __pacBack?: () => boolean;
    /** The window lost focus (notification shade, call heads-up, overlay): MainActivity calls it. */
    __pacBlur?: () => void;
    /** MainActivity's JavascriptInterface (absent in a browser). */
    AndroidApp?: {
      setKeepScreenOn?: (on: boolean) => void;
      setGestureExclusion?: (topCss: number, bottomCss: number) => void;
    };
  }
}

const canvas = document.getElementById('screen') as HTMLCanvasElement;
const ctx = canvas.getContext('2d', { alpha: false })!;
const sound = new LiveSound();   // 96 kHz Namco WSG synthesis runs on the dedicated AudioWorklet thread

const store = {
  get(k: string) { try { return localStorage.getItem('pellet80.' + k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem('pellet80.' + k, v); } catch { /* ignore */ } },
  del(k: string) { try { localStorage.removeItem('pellet80.' + k); } catch { /* ignore */ } },
};
/** The physical switches and the app options: the SETTINGS screen sets them (saved at once). The board reads its
 *  switches live (DSW1, the cabinet bit, rack test); its program takes the DIPs in at each reset. */
const dips: Settings = loadSettings();
type GameId = Kind;
/** The board of the game picked (null until one is). While the picker shows, it is neither run nor drawn. */
let machine: Machine | null = null;
let paused = false, rackT = 0, sndReq = 0, sndReq1 = 0, prevDying = 0, prevFrightOn = 0, prevFrightLeft = 0, streamReset = false, activeRomCrc = 0;
/** Per game: where its high score and its saved game are kept (Pac-Man keeps the high-score key the earlier engine used). */
const KEYS: Record<Kind, { high: string; save: string }> = {
  pacman: { high: 'high', save: 'pac.resume' },
  mspac: { high: 'mspac.high', save: 'mspac.resume' },
  pacplus: { high: 'pacplus.high', save: 'pacplus.resume' },
};
/** User-imported MAME ROM chip pool (populated from IndexedDB in BYO-ROM builds). */
const chipPool: ChipPool = {};
function getGamePack(id: GameId): GamePack | null {
  if (!IS_BYO) return bundledGamePack(id);
  if (!isGameReady(id, chipPool)) return null;
  return buildGamePack(id, chipPool);
}
/** SAVE HIGH SCORE (app option): OFF = like the board, whose RAM forgets the high score at power-off and on a reset;
 *  ON = kept in localStorage per game and put back on the board's first attract frame after each reset. The stored
 *  value only grows (src/highscore.ts). */
const storedHigh = (k: Kind) => parseHigh(store.get(KEYS[k].high));
const saveHigh = () => {
  const m = machine;
  if (m && m.booted && dips.saveHigh) store.set(KEYS[m.board.kind].high, String(mergeHigh(storedHigh(m.board.kind), m.high)));
};
const canStart = (n: 1 | 2) => !!machine && machine.booted && !machine.inGame && (machine.credits === -1 || machine.credits >= n);
/** RESUME LEVEL (app option): the whole machine (CPU, RAM, latches) as a snapshot, saved on pause / hide / QUIT and
 *  every few seconds of play, dropped at GAME OVER, so CONT returns to the exact frame. One per game, tied to that
 *  program image's CRC. */
interface Save { v: 1; rom: number; level: number; snap: MachineSnapshot }
let saveCache: Save | null | undefined;   // the current game's save, read once per pick
const saved = (): Save | null => {
  if (!dips.resume || !machine) return null;
  if (saveCache === undefined) {
    const k = machine.board.kind;
    try {
      const v = JSON.parse(store.get(KEYS[k].save) ?? 'null') as Save | null;
      saveCache = v && v.v === 1 && v.rom === activeRomCrc && v.snap?.board?.kind === k ? v : null;
    } catch { saveCache = null; }
  }
  return saveCache;
};
const savedLevelFor = (k: Kind): number => {
  if (!dips.resume) return 0;
  try {
    const v = JSON.parse(store.get(KEYS[k].save) ?? 'null') as Save | null;
    const exp = EXPECTED_VIEW_CRC[k];
    const crcOk = exp ? v?.rom === exp : typeof v?.rom === 'number' && Number.isInteger(v.rom) && v.rom !== 0;
    return v && v.v === 1 && crcOk && v.snap?.board?.kind === k && Number.isInteger(v.level) && v.level > 0 ? v.level : 0;
  } catch { return 0; }
};
const saveGame = () => {
  const m = machine;
  if (!m || !m.playing || !dips.resume) return;   // play only (the start tune may have no level yet)
  const k = m.board.kind, v: Save = { v: 1, rom: activeRomCrc, level: m.level, snap: m.snapshot() };
  store.set(KEYS[k].save, JSON.stringify(v)); saveCache = v;
};
const dropSave = () => { if (machine) store.del(KEYS[machine.board.kind].save); saveCache = null; };
let lastSave = 0;
if (import.meta.env.DEV) { Object.assign(window, { sound }); Object.defineProperty(window, 'machine', { get: () => machine }); }
let muted = store.get('muted') === '1';
sound.setVolume(dips.volume / 100);
/** Two-step confirms (src/ui.ts): QUIT, 1P / 2P over a saved game, and RESET HIGH SCORE. */
const quitConfirm = new Confirm(3000), startConfirm = new Confirm(3000), highConfirm = new Confirm(3000);
let highConfirmTimer = 0;

// ---- the service (TEST) switch, IN1 bit 4: a toggle on the bar, not saved (a cabinet is powered on with it OFF).
// Turned ON in attract or play, the program resets itself (0x01CC: jp 0), runs its self-test and stays in test mode.
let serviceSwitch = false;
/** The board's program was entered with the service switch (test mode, its exit grid, the hidden picture): TEST stays
 *  on the bar until the game starts again, also while the switch is OFF in between. */
let testSession = false;
/** The self-test and test mode read the raw switches: starts held while pressed, and the joystick pressed and let go
 *  (the hidden picture's joystick test wants each press released completely). */
const rawSwitches = () => !!machine && (serviceSwitch || !machine.booted);
/** The D-pad direction held (-1: none), and frames left of a swipe / key press in test mode. */
let padDir = -1, dirPulse = 0;
const setServiceSwitch = (on: boolean) => {
  serviceSwitch = on;
  if (on) {
    saveHigh();
    startConfirm.disarm(); showToast(null);
    sound.flushStream();
    streamReset = false;
    testSession = true;
    setPaused(false);   // the program must run to see the switch
  }
  syncUi();
  ensureLoop();
};

// ---------------------------------------------------------------- layout
const MIN_PAD_H = 128;   // 3 x 36 px D-pad buttons + 12 px gaps + 8 px margin
let scale = 1, dirty = true, barShrunkForWrap = false;
function updateGestureExclusion() {
  const exclude = pickerEl.hidden && dipEl.hidden && romsEl.hidden;
  if (!exclude) {
    try { window.AndroidApp?.setGestureExclusion?.(0, 0); } catch { /* no bridge */ }
    return;
  }
  let top = Infinity, bottom = 0;
  const include = (r: DOMRect | null) => {
    if (!r || r.width <= 0 || r.height <= 0) return;
    if (r.left < 40 || innerWidth - r.right < 40) {
      top = Math.min(top, r.top);
      bottom = Math.max(bottom, r.bottom);
    }
  };
  include(canvas.getBoundingClientRect());
  if (dips.pad !== 'hidden') {
    include(document.querySelector<HTMLElement>('.dpad')?.getBoundingClientRect() ?? null);
  }
  const hasRect = Number.isFinite(top) && bottom > top;
  try { window.AndroidApp?.setGestureExclusion?.(hasRect ? top : 0, hasRect ? bottom : 0); } catch { /* no bridge */ }
}
function resize() {
  const dpr = window.devicePixelRatio || 1;
  const bs = getComputedStyle(document.body);
  const insetY = (parseFloat(bs.paddingTop) || 0) + (parseFloat(bs.paddingBottom) || 0);
  const insetX = (parseFloat(bs.paddingLeft) || 0) + (parseFloat(bs.paddingRight) || 0);
  const availW = Math.max(160, innerWidth - insetX);
  const room = Math.max(160, innerHeight - insetY);
  const land = availW > room && availW >= 480;
  const shortLand = land && room < 500;
  const padShown = dips.pad !== 'hidden';
  document.body.classList.toggle('land', land);
  document.body.classList.toggle('short', shortLand);

  const barEl = document.getElementById('bar')!;
  let cs: number;
  barShrunkForWrap = false;
  if (land) {
    // Landscape / tablet / handheld: centered maze; LEFT/RIGHT put the D-pad on a side column, CENTER puts it under
    // the maze on tall tablets (and falls back to a side column on short phone landscape so the maze stays full height).
    const padCenter = dips.pad === 'center' && !shortLand;
    const sideMin = padShown && !padCenter
      ? Math.min(250, Math.max(148, availW * 0.24))
      : Math.min(180, Math.max(120, availW * 0.18));
    const padReserve = padCenter ? Math.max(MIN_PAD_H + 16, Math.min(room * 0.34, 240)) : 0;
    cs = Math.max(0.5, Math.min((availW - 2 * sideMin) / W, (room - padReserve - 12) / H));
  } else {
    const bcs = getComputedStyle(barEl);
    const oneRow = muteBtn.offsetHeight + (parseFloat(bcs.paddingTop) || 0) + (parseFloat(bcs.paddingBottom) || 0);
    const fullBar = Math.max(oneRow, barEl.offsetHeight);
    const reserve = padShown ? Math.min(room * 0.3, 330) : 0;   // room for the D-pad
    // With PAD shown, a wrapped second bar row comes out of the D-pad's room unless that would squeeze the D-pad below
    // MIN_PAD_H (short / split screens); with PAD hidden there is no D-pad room, so reserve the bar's full height.
    cs = Math.max(0.5, Math.min(availW / W, (room - (padShown ? oneRow : fullBar) - reserve) / H));
    if (padShown && fullBar > oneRow && room - Math.floor(H * cs) - fullBar < MIN_PAD_H) {
      cs = Math.max(0.5, Math.min(availW / W, (room - fullBar - MIN_PAD_H) / H));
      barShrunkForWrap = true;
    }
  }
  canvas.style.width = `${Math.floor(W * cs)}px`;
  canvas.style.height = `${Math.floor(H * cs)}px`;
  canvas.width = Math.round(Math.floor(W * cs) * dpr);
  canvas.height = Math.round(Math.floor(H * cs) * dpr);
  scale = canvas.width / W;
  barHeight = barEl.offsetHeight;
  fitPad();
  updateGestureExclusion();
  dirty = true;
  ensureLoop();
}
addEventListener('resize', resize);
/** Size the D-pad cleanly inside #pad (both portrait under-bar and landscape side panel). */
function fitPad() {
  const pad = document.getElementById('pad')!, dp = pad.querySelector<HTMLElement>('.dpad');
  if (!dp) return;
  dp.style.removeProperty('--s');
  const pcs = getComputedStyle(pad);
  const padY = (parseFloat(pcs.paddingTop) || 0) + (parseFloat(pcs.paddingBottom) || 0);
  const padX = (parseFloat(pcs.paddingLeft) || 0) + (parseFloat(pcs.paddingRight) || 0);
  const roomH = pad.clientHeight - Math.max(12, padY);
  const roomW = pad.clientWidth - Math.max(24, padX);
  const maxBox = Math.min(roomH, roomW);
  if (document.body.classList.contains('land')) {
    const cell = Math.min(96, Math.max(36, Math.floor((maxBox - 12) / 3)));
    dp.style.setProperty('--s', `${cell}px`);
  } else if (dp.offsetHeight > roomH || dp.offsetWidth > roomW) {
    dp.style.setProperty('--s', `${Math.max(36, Math.floor((maxBox - 12) / 3))}px`);
  }
}
let barHeight = 0;

// ---------------------------------------------------------------- UI
const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
const testBtn = button('testBtn'), rackBtn = button('rackBtn'), quitBtn = button('quitBtn'), coinBtn = button('coinBtn');
const p1Btn = button('p1Btn'), p2Btn = button('p2Btn'), setBtn = button('setBtn'), muteBtn = button('muteBtn');
const pauseBtn = button('pauseBtn'), contBtn = button('contBtn'), gameBtn = button('gameBtn');
const dipEl = document.getElementById('dip')!, toastEl = document.getElementById('toast')!, romsEl = document.getElementById('roms')!;
const uiState = (): UiState => {
  const m = machine;
  return {
    svc: !!m && (serviceSwitch || !m.booted), testSession, serviceSwitch, idle: !m || !m.inGame, paused,
    freePlay: m && m.booted ? m.credits === -1 : dips.coinage === 'free', rackTest: dips.rackTest, showTest: dips.showTest,
  };
};
let toastTimer = 0;
/** A short note over the maze (null hides it). When it times out, an armed QUIT? / new-game confirm is disarmed too. */
function showToast(text: string | null, dur = 3000) {
  clearTimeout(toastTimer);
  toastEl.hidden = !text;
  if (!text) return;
  toastEl.textContent = text;
  toastTimer = window.setTimeout(() => { toastEl.hidden = true; quitConfirm.disarm(); startConfirm.disarm(); syncUi(); }, dur);
}
let keepOn: boolean | null = null;
/** The bar (src/ui.ts rules), CONT, the pad and the screen-on flag, from the current state. */
const syncUi = () => {
  const s = uiState(), b = barButtons(s), mode = barMode(s), now = performance.now();
  document.body.dataset.phase = s.svc ? 'service' : s.idle ? 'attract' : 'play';
  document.body.dataset.bar = mode;
  testBtn.hidden = !b.test; rackBtn.hidden = !b.skip; quitBtn.hidden = !b.quit; coinBtn.hidden = !b.coin;
  p1Btn.hidden = !b.p1; p2Btn.hidden = !b.p2; setBtn.hidden = !b.set; muteBtn.hidden = !b.sound; pauseBtn.hidden = !b.pause;
  p1Btn.disabled = !s.svc && !canStart(1); p2Btn.disabled = !s.svc && !canStart(2);
  testBtn.classList.toggle('on', serviceSwitch);
  testBtn.setAttribute('aria-pressed', String(serviceSwitch));
  muteBtn.textContent = muted ? 'MUTED' : 'SOUND';
  pauseBtn.textContent = paused ? 'RESUME' : 'PAUSE';
  if (!b.quit) quitConfirm.disarm();
  const quitArmed = quitConfirm.armed('quit', now);
  quitBtn.textContent = quitArmed ? 'QUIT?' : 'QUIT';
  quitBtn.classList.toggle('confirm', quitArmed);
  const level = mode === 'attract' ? saved()?.level ?? 0 : 0;
  if (!level) startConfirm.disarm();
  p1Btn.classList.toggle('confirm', startConfirm.armed('1', now));
  p2Btn.classList.toggle('confirm', startConfirm.armed('2', now));
  contBtn.hidden = !level;
  if (level) contBtn.setAttribute('aria-label', `Continue level ${level}`);
  gameBtn.hidden = mode !== 'attract';   // back to the game picker from a start screen
  const padShown = dips.pad !== 'hidden';
  const padChanged = document.body.dataset.pad !== dips.pad;
  document.body.dataset.pad = dips.pad;
  if (document.body.classList.contains('nopad') === padShown || padChanged) {
    document.body.classList.toggle('nopad', !padShown);
    resize();
  }
  document.body.classList.toggle('crt', dips.crt);
  sound.setMuted(muted);
  const on = keepScreenOn(s);   // only while a game is played: not paused, attract or test mode
  if (on !== keepOn) { keepOn = on; try { window.AndroidApp?.setKeepScreenOn?.(on); } catch { /* no bridge */ } }
  // the bar wraps onto a second row when its buttons do not fit: D-pad gives up the height, or the picture when PAD is hidden / short
  const bh = document.getElementById('bar')!.offsetHeight;
  if (bh !== barHeight && !document.body.classList.contains('land')) {
    barHeight = bh;
    if (!padShown || barShrunkForWrap || document.getElementById('pad')!.clientHeight < MIN_PAD_H) resize();
    else fitPad();
  }
};
/** Start-button lamps: latch 0x5004 / 0x5005 as the program writes them. */
const showLamps = () => {
  const l = machine?.board.latch;
  p1Btn.classList.toggle('lamp', l?.[4] === 1); p2Btn.classList.toggle('lamp', l?.[5] === 1);
};
/** Pause holds the board between frames (only in a game, never in test mode); it saves the game and the high score. */
function setPaused(p: boolean) {
  if (!machine || !machine.inGame || serviceSwitch) p = false;
  if (p !== paused) {
    paused = p;
    dirty = true;
    if (p) { sound.suspend(); saveHigh(); saveGame(); } else { sound.resume(); quitConfirm.disarm(); showToast(null); }
  }
  syncUi();
  ensureLoop();
}
pauseBtn.addEventListener('click', () => setPaused(!paused));
muteBtn.addEventListener('click', () => {
  muted = !muted;
  store.set('muted', muted ? '1' : '0');
  if (muted) { sound.flushStream(); streamReset = true; }
  syncUi();
});
/** QUIT (paused only): the first tap arms it (QUIT? for 3 s) and saves the game (RESUME LEVEL); the second powers the
 *  board on again, without the self-test, to its title screen. */
quitBtn.addEventListener('click', () => {
  const m = machine;
  if (!m || barMode(uiState()) !== 'paused') return;
  if (!quitConfirm.press('quit', performance.now())) {
    saveGame();
    showToast(saved() ? 'Tap QUIT? again to go back to the title screen. Your game is saved, and CONT picks it up.'
      : 'Tap QUIT? again to go back to the title screen. This game will be lost.', quitConfirm.ms);
    syncUi();
    return;
  }
  saveHigh(); sound.flushStream(); streamReset = false;
  sound.resume(); paused = false; showToast(null);
  m.powerOn(true); onBoot();
  dirty = true;
  syncUi();
  ensureLoop();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { setPaused(true); saveHigh(); sound.setHidden(true); }   // setPaused saves the game (RESUME LEVEL)
  else { last = performance.now(); acc = 0; sound.setHidden(false); ensureLoop(); }
});
addEventListener('pagehide', () => { saveHigh(); saveGame(); });
addEventListener('blur', () => setPaused(true));   // the window lost focus: pause a running game
window.__pacBlur = () => setPaused(true);
window.__pacBack = () => {
  if (!romsEl.hidden) { closeRoms(); return true; }
  if (!pickerEl.hidden) {
    if (!byoHelpEl.hidden) { setByoHelp(false); return true; }
    return false;   // the picker: the app may close
  }
  // a title screen or power-on self-test (not test mode): back to the game picker
  const mode = barMode(uiState());
  if (dipEl.hidden && (mode === 'attract' || mode === 'boot')) { saveHigh(); showPicker(); return true; }
  switch (backAction(uiState(), !dipEl.hidden)) {
    case 'close': closeSettings(); return true;
    case 'pause': setPaused(true); return true;
    default: saveHigh(); saveGame(); return false;   // paused or test mode: the app may close
  }
};
// Audio may only start after a user activation; for touch that is pointerup/click, not pointerdown (HTML activation rules),
// so the switch buttons below, which act on pointerdown, also get their sound unlocked here.
addEventListener('pointerup', () => { void sound.unlock(); });
addEventListener('click', () => { void sound.unlock(); });
addEventListener('keydown', () => { void sound.unlock(); });

/** 1P / 2P on a start screen. While a saved game is offered, the first press only warns (a new game drops the save) and
 *  a second one within 3 s starts. The start never waits for the audio: the context's resume() can stay pending until
 *  the touch's pointerup (the activation event), and the start tune streams from then on. */
const start = (n: 1 | 2) => {
  sound.setMuted(muted);
  void sound.unlock();
  if (machine && canStart(n)) {
    const sv = saved();
    if (sv && !startConfirm.press(String(n), performance.now())) {
      showToast(`Starting a new game drops your saved level ${sv.level}. Tap ${n}P again to start.`, startConfirm.ms);
    } else { dropSave(); machine.pressStart(n); showToast(null); }
  }
  syncUi();
};
/** CONT: put the saved machine back and stop there, paused, until a tap. */
function continueGame(): boolean {
  const sv = saved();
  if (!machine || !sv) return false;
  const prevHigh = machine.high;
  try { machine.restore(sv.snap); } catch {
    dropSave(); syncUi();
    showToast('Saved game could not be loaded and was cleared.');
    return false;
  }
  const cur = dips.saveHigh ? Math.max(prevHigh, storedHigh(machine.board.kind)) : prevHigh;
  machine.setHigh(resumeHigh(dips.saveHigh, cur, { high: machine.high, scores: machine.scores }));
  sound.flushStream(); streamReset = false;
  sndReq = machine.board.mem[0x4ebc];
  sndReq1 = machine.board.mem[0x4e9c];
  prevDying = machine.board.mem[0x4da5];
  prevFrightOn = machine.board.mem[0x4da6];
  prevFrightLeft = machine.board.mem[0x4dcb] | (machine.board.mem[0x4dcc] << 8);
  paused = false; startConfirm.disarm(); showToast(null);
  setPaused(true);
  dirty = true;
  ensureLoop();
  return true;
}
/** The cabinet's switches (COIN, 1P, 2P, TEST, rack test) act on pointerdown: a synthetic or multi-finger touch never
 *  produces a click, and the hidden-picture sequence needs TEST flipped while both starts are held. In the self-test
 *  and test mode 1P / 2P are the raw switches, held while pressed. */
const onPress = (b: HTMLElement, fn: (e: PointerEvent) => void) =>
  b.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; e.preventDefault(); fn(e); });
type Switch = 'coin' | 'start1' | 'start2';
function pressSwitch(k: Switch, b: HTMLButtonElement) {
  const m = machine;
  if (!m) return;
  void sound.unlock();
  const n = k === 'start2' ? 2 : 1;
  if (k === 'coin') m.coin();
  else if (rawSwitches()) m.holdStart(n, true);
  else if (!b.disabled) start(n);
  syncUi();
}
const releaseSwitch = (k: Switch) => { if (k !== 'coin') machine?.holdStart(k === 'start2' ? 2 : 1, false); };
const SWITCH_BTN: Record<Switch, HTMLButtonElement> = { coin: coinBtn, start1: p1Btn, start2: p2Btn };
for (const k of ['coin', 'start1', 'start2'] as const) {
  const b = SWITCH_BTN[k];
  onPress(b, () => pressSwitch(k, b));
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => releaseSwitch(k));
}
onPress(testBtn, () => { void sound.unlock(); setServiceSwitch(!serviceSwitch); });
onPress(contBtn, () => { void sound.unlock(); continueGame(); });
gameBtn.addEventListener('click', () => {
  if (barMode(uiState()) !== 'attract') return;
  saveHigh();
  showPicker();
});

// ---- SETTINGS screen (rows, sections and help texts: src/settings.ts). Opened by SET from the title screens or test mode.
function openSettings() {
  startConfirm.disarm(); highConfirm.disarm(); clearTimeout(highConfirmTimer); showToast(null);
  sound.suspend();
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
    const e = document.createElement(tag); if (cls) e.className = cls; e.textContent = text; return e;
  };
  dipEl.replaceChildren(make('h1', '', 'SETTINGS'));
  const curKind = machine?.board.kind;
  for (const sec of SECTIONS) {
    if (sec.title) dipEl.append(make('h2', '', sec.title));
    for (const row of ROWS.filter((r) => r.section === sec.id && (!r.game || r.game === curKind) && (!r.games || !curKind || r.games.includes(curKind)))) {
      const line = make('div', 'row'), help = make('p', 'help', row.help);
      const label = make('span', 'label', row.label + (isLatched(row.key) ? ' *' : ''));
      const ask = make('button', 'ask', '?'), val = make('button', 'val');
      help.hidden = true; help.id = `help-${row.key}`;
      ask.setAttribute('aria-expanded', 'false'); ask.setAttribute('aria-controls', help.id);
      ask.setAttribute('aria-label', `About ${row.label}`);
      ask.addEventListener('click', () => {
        help.hidden = !help.hidden;
        ask.setAttribute('aria-expanded', String(!help.hidden)); ask.classList.toggle('open', !help.hidden);
      });
      const draw = () => { val.textContent = valueLabel(row.key, dips[row.key]); };
      val.addEventListener('click', () => { setSetting(row.key, nextValue(row.key, dips[row.key])); draw(); });
      draw();
      line.append(label, ask, val);
      dipEl.append(line, help);
      if (row.key === 'saveHigh' && curKind) {
        const rLine = make('div', 'row');
        const rHelp = make('p', 'help', 'Clears the saved high score for this game without touching imported ROMs. Tap twice to confirm.');
        const rLabel = make('span', 'label', 'HIGH SCORE');
        const rAsk = make('button', 'ask', '?');
        const rVal = make('button', 'val danger');
        rHelp.hidden = true; rHelp.id = 'help-resetHigh';
        rAsk.setAttribute('aria-expanded', 'false'); rAsk.setAttribute('aria-controls', rHelp.id);
        rAsk.setAttribute('aria-label', 'About HIGH SCORE reset');
        rAsk.addEventListener('click', () => {
          rHelp.hidden = !rHelp.hidden;
          rAsk.setAttribute('aria-expanded', String(!rHelp.hidden)); rAsk.classList.toggle('open', !rHelp.hidden);
        });
        const drawReset = () => {
          const best = Math.max(storedHigh(curKind), machine?.high ?? 0);
          const armed = highConfirm.armed('high', performance.now());
          rVal.disabled = best <= 0;
          rVal.classList.toggle('confirm', armed && best > 0);
          rVal.textContent = best <= 0 ? '0' : armed ? 'RESET?' : 'RESET';
        };
        rVal.addEventListener('click', () => {
          clearTimeout(highConfirmTimer);
          if (!highConfirm.press('high', performance.now())) {
            drawReset();
            highConfirmTimer = window.setTimeout(() => { highConfirm.disarm(); drawReset(); }, highConfirm.ms);
            return;
          }
          store.del(KEYS[curKind].high);
          machine?.setHigh(0);
          dirty = true;
          drawReset();
        });
        drawReset();
        rLine.append(rLabel, rAsk, rVal);
        dipEl.append(rLine, rHelp);
      }
    }
  }
  const done = make('button', 'done', 'DONE');
  done.addEventListener('click', closeSettings);
  dipEl.append(
    make('p', 'note', NOTE),
    make('p', 'build', 'made by @arandomhooman'),
    make('p', 'build', `BUILD ${__BUILD__.version} ${__BUILD__.hash} ${__BUILD__.date}`),
    done,
  );
  dipEl.hidden = false; dipEl.scrollTop = 0; updateGestureExclusion();
}
function closeSettings() {
  highConfirm.disarm(); clearTimeout(highConfirmTimer);
  dipEl.hidden = true; acc = 0; last = performance.now(); dirty = true;
  if (!paused && machine && pickerEl.hidden && !document.hidden) sound.resume();
  syncUi(); updateGestureExclusion(); ensureLoop();
}
/** A change on the SETTINGS screen, saved at once. The board's switches change at once too (Machine reads `dips`), but
 *  its program takes the * ones in only at the next reset; the app options act now. */
function setSetting<K extends keyof Settings>(key: K, v: Settings[K]) {
  dips[key] = v;
  if (key === 'pad') markPadExplicit();
  saveSettings(dips);
  if (key === 'saveHigh' && dips.saveHigh) saveHigh();   // never lowers the stored one
  if (key === 'volume') sound.setVolume(dips.volume / 100);
  if (key === 'speedupPac' || key === 'speedupMs' || key === 'speedupPlus') machine?.syncSpeedup();
  syncUi();   // TEST BUTTONS, RACK TEST (SKIP), PAD, RESUME LEVEL (CONT)
}
setBtn.addEventListener('click', openSettings);
// IN0 bit 4 "rack test" (cheat) switch: the SKIP button / R key hold it for a few frames; the board only has it with
// RACK TEST fitted (Machine checks the setting)
const pressRack = () => { rackT = 6; };
onPress(rackBtn, pressRack);
addEventListener('keydown', (e) => { if (e.key === 'r' || e.key === 'R') pressRack(); });
// desktop testing only: Escape is Android Back; 5 is COIN, 1 and 2 are the start buttons (held like them)
const KEY_SWITCH: Record<string, Switch> = { '5': 'coin', '1': 'start1', '2': 'start2' };
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !e.repeat) { window.__pacBack?.(); return; }
  const k = KEY_SWITCH[e.key];
  if (k && !e.repeat && dipEl.hidden && pickerEl.hidden && !SWITCH_BTN[k].hidden) pressSwitch(k, SWITCH_BTN[k]);
});
addEventListener('keyup', (e) => { const k = KEY_SWITCH[e.key]; if (k) releaseSwitch(k); });
setupInput(
  (d) => {
    const m = machine;
    if (!dipEl.hidden || !pickerEl.hidden || !romsEl.hidden || !m) return;
    // test mode: a press, let go after 8 frames (the test program polls every 5.25) unless the D-pad is still held
    if (rawSwitches()) { m.dir = d; dirPulse = 8; return; }
    if (paused) setPaused(false);
    else if (!m.inGame) return;   // start screens: COIN, then 1P / 2P
    m.dir = d;   // held, as a joystick left in that direction; as on screen (Machine mirrors it while flipped)
  },
  () => {
    const m = machine;
    if (!dipEl.hidden || !pickerEl.hidden || !romsEl.hidden || !m) return;
    void sound.unlock();
    if (!m.booted && !serviceSwitch && !testSession) skipBoot();
    else if (paused) setPaused(false);
  },
  () => dips.swipe,
  (d) => { padDir = d; },
);
setupGamepad({
  onDir: (d) => {
    const m = machine;
    if (!dipEl.hidden || !pickerEl.hidden || !romsEl.hidden || !m) return;
    void sound.unlock();
    if (rawSwitches()) { padDir = d; m.dir = d; dirPulse = 8; return; }
    if (paused) setPaused(false);
    else if (!m.inGame) return;
    m.dir = d;
  },
  onDirRelease: () => { padDir = -1; },
  onCoin: () => {
    if (!dipEl.hidden || !pickerEl.hidden || !romsEl.hidden || !machine || coinBtn.hidden) return;
    pressSwitch('coin', coinBtn);
  },
  onStart1: () => {
    const m = machine;
    if (!dipEl.hidden || !pickerEl.hidden || !romsEl.hidden || !m) return;
    void sound.unlock();
    if (!m.booted && !serviceSwitch && !testSession) { skipBoot(); return; }
    if (rawSwitches()) { if (!p1Btn.hidden) pressSwitch('start1', p1Btn); return; }
    if (m.inGame && !serviceSwitch) { setPaused(!paused); return; }
    if (!p1Btn.hidden) start(1);
  },
  onStart1Release: () => { releaseSwitch('start1'); },
  onStart2: () => {
    const m = machine;
    if (!dipEl.hidden || !pickerEl.hidden || !romsEl.hidden || !m) return;
    void sound.unlock();
    if (rawSwitches()) { if (!p2Btn.hidden) pressSwitch('start2', p2Btn); return; }
    if (!m.inGame && !p2Btn.hidden) start(2);
  },
  onStart2Release: () => { releaseSwitch('start2'); },
  onPrimary: () => {
    const m = machine;
    if (!dipEl.hidden || !pickerEl.hidden || !romsEl.hidden || !m) return;
    void sound.unlock();
    if (!m.booted && !serviceSwitch && !testSession) { skipBoot(); return; }
    if (paused) { setPaused(false); return; }
    if (!m.inGame) {
      if (!contBtn.hidden) continueGame();
      else if (!p1Btn.hidden) start(1);
    }
  },
  onBack: () => { window.__pacBack?.(); },
});

// ---------------------------------------------------------------- loop
const vibrate = (pat: number | number[]) => { if (!dips.haptics) return; try { navigator.vibrate?.(pat); } catch { /* unsupported */ } };
const STEP = (1000 * FRAME_T) / 3_072_000;   // one video frame: 50,688 T at 3.072 MHz (60.606 Hz)
let acc = 0, last = performance.now(), lastUi = '', rafId = 0;
const needsFrame = () => !document.hidden && pickerEl.hidden && dipEl.hidden && !!machine && (!paused || dirty);
function ensureLoop() {
  if (!rafId && needsFrame()) {
    last = performance.now();
    rafId = requestAnimationFrame(frame);
  }
}
/** One display frame: run the board for the elapsed video frames, then draw it from its memory if anything changed. */
function frame(now: number) {
  rafId = 0;
  try {
    const dt = Math.min(250, Math.max(0, now - last)); last = now;
    const m = machine;
    if (!pickerEl.hidden || !dipEl.hidden || !m || document.hidden) { acc = 0; return; }
    if (paused) {
      acc = 0;
    } else {
      acc += dt;
      while (acc >= STEP) {
        acc -= STEP;
        m.service = serviceSwitch;
        m.rack = rackT > 0; if (rackT > 0) rackT--;
        if (rawSwitches()) { if (dirPulse > 0) dirPulse--; else m.dir = padDir; }
        const was = m.inGame;
        m.frame();
        dirty = true;
        if (sound.streamActive) {
          if (streamReset) { sound.flushStream(); streamReset = false; }
          sound.pushWsgFrame(m.wsg());
        } else {
          streamReset = true;
        }
        // HAPTICS (maze play only, rising edges):
        //  - 0x4DA5: caught by ghost (instant, before the 1 s freeze & death sound)
        //  - 0x4DA6 / 0x4DCB: power pellet eaten (including back-to-back orbs while already frightened)
        //  - 0x4E9C bit 0: extra life; 0x4EBC bit 3: ghost eaten, bit 2: fruit eaten
        const mem = m.board.mem;
        const req = mem[0x4ebc], up = m.inMaze ? req & ~sndReq : 0;
        sndReq = req;
        const req1 = mem[0x4e9c], up1 = m.inMaze ? req1 & ~sndReq1 : 0;
        sndReq1 = req1;
        const dying = mem[0x4da5];
        const diedNow = m.inMaze && dying !== 0 && prevDying === 0;
        prevDying = dying;
        const fOn = mem[0x4da6];
        const fLeft = mem[0x4dcb] | (mem[0x4dcc] << 8);
        const orbNow = m.inMaze && fOn !== 0 && (prevFrightOn === 0 || fLeft > prevFrightLeft);
        prevFrightOn = fOn;
        prevFrightLeft = fLeft;
        if (diedNow) vibrate(250);
        else if (up1 & 0x01) vibrate([25, 50, 40]);
        else if (orbNow) vibrate([18, 22, 34]);
        else if (up & 0x08) vibrate(30);
        else if (up & 0x04) vibrate(18);
        onBoot();
        if (m.inGame !== was) {
          saveHigh();
          if (was && m.booted) dropSave();   // GAME OVER (a reset mid-game keeps the last save)
          syncUi();
        }
      }
    }
    if (m.playing && !paused && now - lastSave > 4000) { lastSave = now; saveGame(); }
    const uiKey = `${m.board.kind}|${m.booted}|${m.inGame}|${paused}|${m.credits}|${serviceSwitch}`;
    if (uiKey !== lastUi) { lastUi = uiKey; syncUi(); }
    if (dirty) {
      dirty = false;
      showLamps();
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.imageSmoothingEnabled = false;
      renderBoard(ctx, m.board, paused);
    }
  } finally {
    if (needsFrame()) rafId = requestAnimationFrame(frame);
  }
}
/** The first attract frame after a reset: the RAM-derived status is valid from here; put the kept high score back. */
function onBoot() {
  const m = machine;
  if (!m || !m.justBooted) return;
  m.justBooted = false;
  testSession = false;
  if (dips.saveHigh) m.injectHigh(storedHigh(m.board.kind));
  syncUi();
}
/** A tap during the board's own power-on test: run it to its end at full speed (the same state, just sooner). */
function skipBoot() {
  const m = machine;
  if (!m) return;
  for (let k = 0; k < 1200 && !m.booted; k++) { m.service = serviceSwitch; m.frame(); }
  onBoot();
  acc = 0; last = performance.now();
  dirty = true;
  ensureLoop();
}

// ---------------------------------------------------------------- game picker (at start, and Back on a title screen)
const pickerEl = document.getElementById('picker')!;
const pickHeadEl = document.getElementById('pickHead')!;
const byoToolsEl = document.getElementById('byoTools')!;
const importBtn = button('importBtn'), byoHelpBtn = button('byoHelpBtn'), manageBtn = button('manageBtn');
const byoStatusEl = document.getElementById('byoStatus')!, byoHelpEl = document.getElementById('byoHelp')!;
const romInput = document.getElementById('romInput') as HTMLInputElement;
const romConfirm = new Confirm(3000);
let romConfirmTimer = 0;
let byoStatusText: string | null = null, byoStatusTone: '' | 'ok' | 'warn' | 'err' = '';
const MAX_ROM_FILE_BYTES = 32 * 1024 * 1024;
const MAX_ROM_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_ROM_FILES = 64;
const gameLabel = (k: GameId) => k === 'mspac' ? 'MS. PAC-MAN' : k === 'pacplus' ? 'PAC-MAN PLUS' : 'PAC-MAN';
const parseGameId = (raw: string | null | undefined): GameId => raw === 'mspac' ? 'mspac' : raw === 'pacplus' ? 'pacplus' : 'pacman';

function setByoStatus(text: string | null, tone: '' | 'ok' | 'warn' | 'err' = '') {
  byoStatusText = text;
  byoStatusTone = tone;
  byoStatusEl.hidden = !text;
  byoStatusEl.className = tone;
  byoStatusEl.textContent = text ?? '';
}

function setByoHelp(open: boolean) {
  byoHelpEl.hidden = !open;
  byoHelpBtn.setAttribute('aria-expanded', String(open));
  byoHelpBtn.classList.toggle('open', open);
}

/** Describe what a partially imported game still needs (accurate for split pacman.zip / puckman.zip / mspacman.zip / pacplus.zip). */
function partialBadge(id: GameId): string {
  const miss = missingChips(id, chipPool);
  if (miss.every((m) => PROM_CHIPS.includes(m.id))) return id === 'pacplus' ? 'NEED 82s126.1m' : 'NEED puckman.zip';
  if (id === 'mspac' && EXCLUSIVE_CHIPS.mspac.every((c) => !!chipPool[c]) && miss.every((m) => BASE_CHIPS.includes(m.id))) {
    return 'NEED pacman.zip';
  }
  const need = GAME_CHIPS[id], have = need.length - miss.length;
  return `INCOMPLETE (${have}/${need.length})`;
}

function syncPickerUi() {
  const lastGame = parseGameId(store.get('game'));
  pickHeadEl.hidden = !IS_BYO;
  byoToolsEl.hidden = !IS_BYO;
  for (const b of pickerEl.querySelectorAll<HTMLButtonElement>('button[data-game]')) {
    const id = parseGameId(b.dataset.game);
    const tag = b.querySelector<HTMLElement>('.pick-tag');
    if (!IS_BYO) {
      b.hidden = id === 'pacplus';
      b.classList.toggle('last', id === lastGame);
      b.classList.remove('empty');
      if (tag) tag.hidden = true;
      continue;
    }
    b.hidden = false;
    const ready = isGameReady(id, chipPool);
    const haveAny = GAME_CHIPS[id].some((c) => !!chipPool[c]);
    const partial = !ready && (hasAnyGameChips(id, chipPool) || (id === 'pacman' && haveAny));
    const lvl = ready ? savedLevelFor(id) : 0;
    b.classList.toggle('last', ready && id === lastGame);
    b.classList.toggle('empty', !ready);
    if (tag) {
      tag.hidden = false;
      tag.className = 'pick-tag' + (lvl ? ' saved' : ready ? ' ok' : partial ? ' part' : '');
      tag.textContent = lvl ? `READY · LVL ${lvl} SAVED` : ready ? 'READY' : partial ? partialBadge(id) : 'TAP TO IMPORT .ZIP';
    }
  }
  if (IS_BYO) {
    const storedCount = CHIP_SPECS.filter((s) => !!chipPool[s.id]).length;
    manageBtn.hidden = storedCount === 0;
  }
}

function showPicker() {
  sound.stopAll(); sound.flushStream(); sound.suspend();
  quitConfirm.disarm(); startConfirm.disarm(); showToast(null);
  syncPickerUi();
  pickerEl.hidden = false;
  updateGestureExclusion();
}

async function handleRomFiles(files: FileList | null) {
  if (!files || !files.length) return;
  setByoStatus('CHECKING ROMS...', '');
  if (!romsEl.hidden) renderRomsOverlay();
  try {
    const staged: ChipPool = { ...chipPool };
    const readyBefore = ALL_GAMES.filter((k) => isGameReady(k, staged));
    const addedSet = new Set<string>();
    const matchedSet = new Set<string>();
    const unmatchedFiles: string[] = [];
    const errors: string[] = [];
    let totalBytes = 0;
    const list = Array.from(files);
    if (list.length > MAX_ROM_FILES) errors.push(`selected too many files (max ${MAX_ROM_FILES})`);
    for (const f of list.slice(0, MAX_ROM_FILES)) {
      if (f.size > MAX_ROM_FILE_BYTES) { errors.push(`${f.name}: file too large (> 32 MB)`); continue; }
      if (totalBytes + f.size > MAX_ROM_TOTAL_BYTES) { errors.push('import total exceeds 128 MB limit'); break; }
      totalBytes += f.size;
      const data = await f.arrayBuffer();
      const one = await importRomBuffers(staged, [{ name: f.name, data }]);
      for (const c of one.addedChips) addedSet.add(c);
      for (const c of one.matchedChips) matchedSet.add(c);
      unmatchedFiles.push(...one.unmatchedFiles);
      errors.push(...one.errors);
    }
    const rep = {
      addedChips: Array.from(addedSet),
      matchedChips: Array.from(matchedSet),
      readyBefore,
      readyAfter: ALL_GAMES.filter((k) => isGameReady(k, staged)),
      unmatchedFiles,
      errors,
    };
    let saveWarn = '';
    if (rep.addedChips.length) {
      Object.assign(chipPool, staged);
      try {
        await saveChipPool(chipPool);
      } catch (err) {
        saveWarn = ` · COULD NOT SAVE TO DEVICE (${err instanceof Error ? err.message : 'storage error'})`;
      }
    }
    const issueNote = rep.errors.length
      ? ` · ${rep.errors[0].toUpperCase()}`
      : rep.unmatchedFiles.length
        ? ` · IGNORED ${rep.unmatchedFiles[0]}`
        : '';
    const newlyReady = rep.readyAfter.filter((k) => !rep.readyBefore.includes(k));
    if (newlyReady.length) {
      const names = newlyReady.map(gameLabel).join(' & ');
      setByoStatus(`LOADED ${names}! TAP TO PLAY${issueNote}${saveWarn}`, saveWarn ? 'warn' : 'ok');
    } else if (rep.addedChips.length) {
      // Summarize the most actionable missing set from actual missingChips()
      const plusPart = !isGameReady('pacplus', chipPool) && hasAnyGameChips('pacplus', chipPool);
      const msPart = !isGameReady('mspac', chipPool) && hasAnyGameChips('mspac', chipPool);
      const pacPart = !isGameReady('pacman', chipPool) && GAME_CHIPS.pacman.some((c) => !!chipPool[c]);
      const target: GameId = plusPart && !pacPart && !msPart ? 'pacplus' : msPart && !pacPart ? 'mspac' : 'pacman';
      const miss = missingChips(target, chipPool);
      let hint: string;
      if (miss.every((m) => PROM_CHIPS.includes(m.id))) {
        hint = target === 'pacplus'
          ? `NEED SOUND PROM FROM pacman.zip / puckman.zip (${miss.map((m) => m.label).join(', ')})`
          : `NEED PROMS FROM puckman.zip (${miss.map((m) => m.label).join(', ')})`;
      } else if (target === 'mspac' && EXCLUSIVE_CHIPS.mspac.every((c) => !!chipPool[c]) && miss.every((m) => BASE_CHIPS.includes(m.id))) {
        hint = 'ALSO IMPORT pacman.zip FOR BASE ROMS';
      } else {
        const names = miss.map((m) => m.label).slice(0, 4).join(', ') + (miss.length > 4 ? ', ...' : '');
        hint = `${gameLabel(target)} MISSING: ${names}`;
      }
      setByoStatus(`SAVED ${rep.addedChips.length} CHIPS · ${hint}${issueNote}${saveWarn}`, 'warn');
    } else if (rep.matchedChips.length) {
      setByoStatus(`ROMS ALREADY LOADED${issueNote}`, issueNote ? 'warn' : 'ok');
    } else if (rep.errors.length) {
      setByoStatus(rep.errors[0].toUpperCase(), 'err');
    } else if (rep.unmatchedFiles.length) {
      setByoStatus(`NO MATCHING MAME ROMS IN ${rep.unmatchedFiles[0]}`, 'err');
    } else {
      setByoStatus('NO FILES IMPORTED', 'err');
    }
  } catch (err) {
    setByoStatus(err instanceof Error ? err.message.toUpperCase() : 'IMPORT FAILED', 'err');
  } finally {
    romInput.value = '';
    syncPickerUi();
    if (!romsEl.hidden) renderRomsOverlay();
  }
}

function scheduleRomDisarm() {
  clearTimeout(romConfirmTimer);
  romConfirmTimer = window.setTimeout(() => {
    romConfirm.disarm();
    if (!romsEl.hidden) renderRomsOverlay();
  }, romConfirm.ms + 20);
}

function renderRomsOverlay() {
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
    const e = document.createElement(tag); if (cls) e.className = cls; e.textContent = text; return e;
  };
  romsEl.replaceChildren(make('h1', '', 'MANAGE ROMS'));
  if (byoStatusText) {
    romsEl.append(make('p', `rom-status${byoStatusTone ? ' ' + byoStatusTone : ''}`, byoStatusText));
  }
  const now = performance.now();
  for (const id of ALL_GAMES) {
    const card = make('div', 'rom-card'), head = make('div', 'rom-head');
    const need = GAME_CHIPS[id], have = need.filter((c) => !!chipPool[c]).length;
    const ready = have === need.length, part = !ready && have > 0;
    head.append(
      make('span', `rom-title ${id === 'mspac' ? 'ms' : id === 'pacplus' ? 'plus' : 'pac'}`, gameLabel(id)),
      make('span', `rom-state ${ready ? 'ok' : part ? 'part' : ''}`, ready ? `READY (${have}/${need.length})` : `${have}/${need.length}`),
    );
    card.append(head);
    if (!ready) {
      const miss = missingChips(id, chipPool).map((m) => m.label).join(', ');
      card.append(make('p', 'rom-miss', `NEED: ${miss}`));
    }
    if (ready || hasAnyGameChips(id, chipPool)) {
      const acts = make('div', 'rom-actions');
      const armed = romConfirm.armed(id, now);
      const rm = make('button', `danger${armed ? ' confirm' : ''}`, armed ? 'REMOVE?' : 'REMOVE');
      rm.addEventListener('click', async () => {
        if (!romConfirm.press(id, performance.now())) { renderRomsOverlay(); scheduleRomDisarm(); return; }
        clearTimeout(romConfirmTimer);
        try {
          await removeGameRoms(id, chipPool);
          if (machine?.board.kind === id) machine = null;
          setByoStatus(`REMOVED ${gameLabel(id)} ROMS`, '');
        } catch (err) {
          setByoStatus(err instanceof Error ? err.message.toUpperCase() : 'REMOVE FAILED', 'err');
        }
        syncPickerUi(); renderRomsOverlay();
      });
      acts.append(rm);
      card.append(acts);
    }
    romsEl.append(card);
  }
  const imp = make('button', 'act', 'IMPORT ROM (.ZIP)');
  imp.addEventListener('click', () => romInput.click());
  romsEl.append(imp);
  if (CHIP_SPECS.some((s) => !!chipPool[s.id])) {
    const armedAll = romConfirm.armed('all', now);
    const clr = make('button', `act danger${armedAll ? ' confirm' : ''}`, armedAll ? 'CLEAR ALL?' : 'CLEAR ALL ROMS');
    clr.addEventListener('click', async () => {
      if (!romConfirm.press('all', performance.now())) { renderRomsOverlay(); scheduleRomDisarm(); return; }
      clearTimeout(romConfirmTimer);
      try {
        await clearAllRoms(chipPool);
        machine = null;
        setByoStatus(null);
      } catch (err) {
        setByoStatus(err instanceof Error ? err.message.toUpperCase() : 'CLEAR FAILED', 'err');
      }
      syncPickerUi(); renderRomsOverlay();
    });
    romsEl.append(clr);
  }
  const done = make('button', 'done', 'DONE');
  done.addEventListener('click', closeRoms);
  romsEl.append(make('p', 'note', 'ROMs are stored locally on this device. Removing one game keeps shared chips used by the other.'), done);
}

function openRoms() { clearTimeout(romConfirmTimer); romConfirm.disarm(); renderRomsOverlay(); romsEl.hidden = false; romsEl.scrollTop = 0; updateGestureExclusion(); }
function closeRoms() { clearTimeout(romConfirmTimer); romConfirm.disarm(); romsEl.hidden = true; syncPickerUi(); updateGestureExclusion(); }

importBtn.addEventListener('click', () => romInput.click());
romInput.addEventListener('change', () => { void handleRomFiles(romInput.files); });
byoHelpBtn.addEventListener('click', () => setByoHelp(Boolean(byoHelpEl.hidden)));
manageBtn.addEventListener('click', openRoms);

/** Power on the picked game's board, at its title screen (a saved game waits on CONT). */
function choose(id: GameId) {
  const pack = getGamePack(id);
  if (!pack) { romInput.click(); return; }
  store.set('game', id);
  pickerEl.hidden = true;
  sound.resume();
  void sound.unlock();
  saveHigh();   // the last board is switched off
  serviceSwitch = false; testSession = false; paused = false; rackT = 0; sndReq = 0; sndReq1 = 0; prevDying = 0; prevFrightOn = 0; prevFrightLeft = 0; padDir = -1; dirPulse = 0;
  quitConfirm.disarm(); startConfirm.disarm(); showToast(null);
  activeRomCrc = pack.romCrc;
  setGfxPack(pack.gfx);
  resetRenderCache();
  machine = new Machine(dips, id, pack.views);
  saveCache = undefined;
  sound.setWaves(pack.waves);
  sound.openStream(wsgWorkletUrl); sound.flushStream();
  streamReset = false;
  machine.powerOn(false);   // always run the ROM's authentic power-on self-test (tap anytime to skip)
  onBoot();
  lastUi = '';
  acc = 0; last = performance.now(); dirty = true;
  syncUi(); resize(); ensureLoop();
}
for (const b of pickerEl.querySelectorAll<HTMLButtonElement>('button[data-game]')) {
  b.addEventListener('click', () => choose(parseGameId(b.dataset.game)));
}

(async () => {
  window.__pellet80Booted = true;
  document.getElementById('wvFallback')?.remove();
  await document.fonts.load('8px "Press Start 2P"').catch(() => undefined);
  if (IS_BYO) {
    try { Object.assign(chipPool, await loadChipPool()); } catch { /* ignore unavailable IDB */ }
  }
  showPicker();
  syncUi(); resize();
})();
