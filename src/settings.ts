// Settings: the arcade's DIP and cabinet switches plus the app's own options, persisted in localStorage. The rows of
// the SETTINGS screen (labels, sections, help texts) are data here; src/app/settings-screen.ts builds the screen from
// them. DOM-free apart from loadSettings / saveSettings (test/ui.ts checks the rest).
import type { GameKind } from './board/romset.ts';

export type Coinage = 'free' | '1c1c' | '1c2c' | '2c1c';
export type PadMode = 'center' | 'left' | 'right' | 'hidden';
export type HapticLevel = 'off' | 'light' | 'normal' | 'strong';
export interface Settings {
  coinage: Coinage;               // coins needed per credit (free play = no coins)
  lives: 1 | 2 | 3 | 5;           // lives per game
  bonus: 10000 | 15000 | 20000 | 0; // extra life at this score (0 = none)
  hard: boolean;                  // difficulty: normal / hard
  speedupPac: boolean;            // SPEEDUP MOD for Pac-Man (ORIGINAL / FAST)
  speedupMs: boolean;             // SPEEDUP MOD for Ms. Pac-Man (ORIGINAL / FAST)
  speedupPlus: boolean;           // SPEEDUP MOD for Pac-Man Plus (ORIGINAL / FAST)
  altNames: boolean;              // DSW1 bit 7 "ghost names": the alternate attract-mode strings
  cocktail: boolean;              // IN1 bit 7 "cabinet" (2P ORIENTATION): cocktail table, the screen flips for player 2
  rackTest: boolean;              // IN0 bit 4 "rack test": the skip-level cheat switch is fitted
  saveHigh: boolean;              // SAVE HIGH SCORE: kept across app starts and resets (the board's RAM forgets it)
  resume: boolean;                // RESUME LEVEL: save the game in progress when the app is paused or closed
  showTest: boolean;              // TEST BUTTONS: the bar's TEST (service switch) button on start screens and paused
  volume: 25 | 50 | 75 | 100;     // VOLUME, percent of full
  haptics: HapticLevel;           // HAPTICS: how hard the buzzes on game events are (src/haptics.ts), or OFF
  crt: boolean;                   // CRT SCANLINES: subtle horizontal arcade monitor scanlines over the screen
  pad: PadMode;                   // PAD: on-screen arrow buttons alignment (CENTER / LEFT / RIGHT / HIDDEN)
  swipe: 20 | 14 | 10 | 7;        // SWIPE SENSITIVITY: how far (CSS px) a finger moves before it counts as a swipe
}
export type SpeedupKey = 'speedupPac' | 'speedupMs' | 'speedupPlus';
export const speedupKeyOf = (kind: GameKind): SpeedupKey =>
  kind === 'mspac' ? 'speedupMs' : kind === 'pacplus' ? 'speedupPlus' : 'speedupPac';

export const DEFAULT_SETTINGS: Settings = {
  coinage: '1c1c', lives: 3, bonus: 10000, hard: false, speedupPac: false, speedupMs: false, speedupPlus: false,
  altNames: false, cocktail: false, rackTest: false,
  saveHigh: true, resume: true,   // app options, ON by default (the user's choice; a board keeps neither)
  showTest: false, volume: 100, haptics: 'light', crt: false, pad: 'center', swipe: 14,
};

/** Every value of each setting, in the order a tap on its value button steps through them (wrapping round). */
export const OPTIONS = {
  coinage: ['free', '1c1c', '1c2c', '2c1c'] as Coinage[],
  lives: [1, 2, 3, 5] as Settings['lives'][],
  bonus: [10000, 15000, 20000, 0] as Settings['bonus'][],
  hard: [false, true],
  speedupPac: [false, true],
  speedupMs: [false, true],
  speedupPlus: [false, true],
  altNames: [false, true],
  cocktail: [false, true],
  rackTest: [false, true],
  saveHigh: [true, false],
  resume: [true, false],
  showTest: [false, true],
  volume: [100, 75, 50, 25] as Settings['volume'][],
  haptics: ['off', 'light', 'normal', 'strong'] as HapticLevel[],
  crt: [false, true],
  pad: ['center', 'left', 'right', 'hidden'] as PadMode[],
  swipe: [20, 14, 10, 7] as Settings['swipe'][],
} satisfies { [K in keyof Settings]: Settings[K][] };
export const LABELS = {
  coinage: { free: 'FREE PLAY', '1c1c': '1 COIN 1 CREDIT', '1c2c': '1 COIN 2 CREDITS', '2c1c': '2 COINS 1 CREDIT' },
  bonus: { 10000: '10000', 15000: '15000', 20000: '20000', 0: 'NONE' },
  pad: { center: 'CENTER', left: 'LEFT', right: 'RIGHT', hidden: 'HIDDEN' },
  haptics: { off: 'OFF', light: 'LIGHT', normal: 'NORMAL', strong: 'STRONG' },
  swipe: { 20: 'LOW', 14: 'NORMAL', 10: 'HIGH', 7: 'VERY HIGH' },
} as const;

/** Read by the ROM once, in task 0x14 (0x26D0) of the start-up after a reset: DSW1 (coinage, lives, bonus, difficulty,
 *  ghost names) and the cabinet bit IN1 bit 7. A change reaches the game only through a reset (the app's next launch,
 *  or a TEST / QUIT reset); the test screen (0x3174) reads them live. The rack-test switch is read every frame
 *  (0x08CD); the rest are app options. */
export const LATCHED = [
  'coinage', 'lives', 'bonus', 'hard', 'altNames', 'cocktail',
] as const satisfies readonly (keyof Settings)[];
/** Settings that take effect at once, without a reset. */
export const LIVE = [
  'speedupPac', 'speedupMs', 'speedupPlus', 'rackTest', 'saveHigh', 'resume', 'showTest', 'volume', 'haptics', 'crt',
  'pad', 'swipe',
] as const satisfies readonly (keyof Settings)[];
export const isLatched = (k: keyof Settings): boolean => (LATCHED as readonly string[]).includes(k);
/** True when the switches differ from what the running game latched at its last reset. */
export const needsReset = (latched: Settings, switches: Settings): boolean =>
  LATCHED.some((k) => latched[k] !== switches[k]);
/** The latched switches that differ (changed on the SETTINGS screen, waiting for the next reset). */
export const pendingKeys = (latched: Settings, switches: Settings): (keyof Settings)[] =>
  LATCHED.filter((k) => latched[k] !== switches[k]);
/** What task 0x14 latches from the switches; the live settings come along unchanged. */
export const latch = (switches: Settings): Settings => ({ ...switches });

// ---------------------------------------------------------------- the SETTINGS screen
export type Section = 'main' | 'advanced' | 'app';
/** Sections in screen order, with their headings (the main block sits under the screen's own heading). */
export const SECTIONS: readonly { id: Section; title: string | null }[] = [
  { id: 'main', title: null }, { id: 'advanced', title: 'ADVANCED SETTINGS' }, { id: 'app', title: 'APP' },
];
export interface Row {
  key: keyof Settings;
  label: string;
  section: Section;
  help: string;
  /** Shown only while this game's board is the one picked. */
  game?: GameKind;
  /** Shown only while one of these games' boards is the one picked. */
  games?: readonly GameKind[];
}
export const ROWS: readonly Row[] = [
  {
    key: 'coinage', label: 'COINAGE', section: 'main',
    help: 'This is what one coin buys. 2 COINS 1 CREDIT means you tap COIN twice for each game. ' +
      'FREE PLAY needs no coins.',
  },
  {
    key: 'lives', label: 'LIVES', section: 'main',
    help: 'How many lives you start a game with. Choose 1, 2, 3 or 5.',
  },
  {
    key: 'bonus', label: 'BONUS LIFE', section: 'main',
    help: 'The score that earns you one extra life. You only get it once per game, and NONE turns it off.',
  },
  {
    key: 'hard', label: 'DIFFICULTY', section: 'main',
    help: 'HARD makes each level play like a later one. Level 1 uses the speeds and ghost timers of normal level 2, ' +
      'and so on. Fruit and scoring stay the same.',
  },
  {
    key: 'speedupPac', label: 'SPEEDUP (PAC-MAN)', section: 'main', game: 'pacman',
    help: 'Saved separately for each game. FAST enables the classic 1980s arcade speedup chip (pacfast.6f) so ' +
      'Pac-Man moves about twice as fast while ghosts and music stay normal speed. ' +
      'ORIGINAL keeps stock arcade timing.',
  },
  {
    key: 'speedupMs', label: 'SPEEDUP (MS. PAC-MAN)', section: 'main', game: 'mspac',
    help: 'Saved separately for each game. FAST enables the classic 1980s arcade speedup chip (pacfast.6f) so ' +
      'Ms. Pac-Man moves about twice as fast while ghosts and music stay normal speed. ' +
      'ORIGINAL keeps stock arcade timing.',
  },
  {
    key: 'speedupPlus', label: 'SPEEDUP (PAC-MAN PLUS)', section: 'main', game: 'pacplus',
    help: 'Saved separately for each game. FAST enables the classic 1980s arcade speedup patch so ' +
      'Pac-Man moves about twice as fast while ghosts and music stay normal speed. ' +
      'ORIGINAL keeps stock arcade timing.',
  },
  {
    key: 'cocktail', label: '2P ORIENTATION', section: 'main',
    help: 'NORMAL keeps the screen upright for both players. FLIPPED turns it 180° on player 2\'s turn, ' +
      'for a cocktail table where the players sit on opposite sides.',
  },
  {
    key: 'saveHigh', label: 'SAVE HIGH SCORE', section: 'main',
    help: 'ON keeps the high score between app launches and resets. ' +
      'OFF clears it each time, as the real machine did when you switched it off.',
  },
  {
    key: 'resume', label: 'RESUME LEVEL', section: 'main',
    help: 'ON saves your game when you pause or close the app. ' +
      'Tap CONT on the title screen to pick up paused from the exact moment you left.',
  },
  {
    key: 'altNames', label: 'GHOST NAMES', section: 'advanced', games: ['pacman', 'pacplus'],
    help: 'ALTERNATE swaps the ghost names on the attract screen for placeholder lines the ROM never used, ' +
      'such as -AAAAAAAA- and BBBBBBB. It changes nothing in play.',
  },
  {
    key: 'rackTest', label: 'RACK TEST', section: 'advanced',
    help: 'FITTED adds a SKIP button that clears the level\'s dots and jumps to the end of the level. ' +
      'It\'s a service cheat from the real board.',
  },
  {
    key: 'showTest', label: 'TEST BUTTONS', section: 'advanced',
    help: 'ON shows a TEST button on the start screen and when paused. It opens the board\'s service screen with ' +
      'a memory check, a switch readout, and input and sound tests. Press it again to leave.',
  },
  {
    key: 'crt', label: 'CRT SCANLINES', section: 'advanced',
    help: 'ON overlays subtle horizontal arcade-monitor scanlines and a soft CRT vignette over the screen. ' +
      'OFF shows raw razor-sharp pixels.',
  },
  {
    key: 'volume', label: 'VOLUME', section: 'app',
    help: 'How loud the game plays. The SOUND button on the bar still mutes it completely.',
  },
  {
    key: 'haptics', label: 'HAPTICS', section: 'app',
    help: 'How hard the phone buzzes when you eat a power pellet, ghost, or fruit, win an extra life, or get ' +
      'caught by a ghost. OFF turns it off, and each tap gives a sample buzz. It buzzes even while the sound is ' +
      'muted. If it stays still, check that Media vibration is on in the phone\'s vibration settings.',
  },
  {
    key: 'pad', label: 'PAD', section: 'app',
    help: 'CENTER, LEFT, or RIGHT places four arrow buttons under (or beside) the maze for two-handed or ' +
      'one-handed play. You can always steer by swiping anywhere on the screen, so HIDDEN removes the buttons. ' +
      'Gamepad: D-pad or stick steers, Select/X inserts coin, Start plays/pauses, Y starts 2P, ' +
      'A continues/resumes, B goes back.',
  },
  {
    key: 'swipe', label: 'SWIPE SENSITIVITY', section: 'app',
    help: 'How far your finger has to slide before a swipe turns Pac-Man. HIGH and VERY HIGH react to shorter ' +
      'swipes, and LOW ignores small slips of the finger.',
  },
];
/** The note under the rows (the * marks the latched switches). */
export const NOTE = '* Takes effect after restart. Restart to apply';

/** The text on a setting's value button. */
export function valueLabel<K extends keyof Settings>(key: K, v: Settings[K]): string {
  switch (key) {
    case 'coinage': return LABELS.coinage[v as Coinage];
    case 'bonus': return LABELS.bonus[v as Settings['bonus']];
    case 'swipe': return LABELS.swipe[v as Settings['swipe']];
    case 'lives': return String(v);
    case 'volume': return `${v}%`;
    case 'hard': return v ? 'HARD' : 'NORMAL';
    case 'speedupPac':
    case 'speedupMs':
    case 'speedupPlus': return v ? 'FAST' : 'ORIGINAL';
    case 'altNames': return v ? 'ALTERNATE' : 'NORMAL';
    case 'cocktail': return v ? 'FLIPPED' : 'NORMAL';
    case 'rackTest': return v ? 'FITTED' : 'NONE';
    case 'pad': return LABELS.pad[v as PadMode];
    case 'haptics': return LABELS.haptics[v as HapticLevel];
    default: return v ? 'ON' : 'OFF';
  }
}
/** The value after `v` (a tap on the value button). */
export function nextValue<K extends keyof Settings>(key: K, v: Settings[K]): Settings[K] {
  const opts = OPTIONS[key] as Settings[K][];
  return opts[(opts.indexOf(v) + 1) % opts.length];
}

// ---------------------------------------------------------------- storage
const KEY = 'pellet80.settings';
let padExplicit = false;
/** Mark PAD as explicitly chosen by the user so viewport-based defaults stop overriding it. */
export function markPadExplicit() { padExplicit = true; }
/** Default PAD alignment by screen size: RIGHT on tablets (shortest side >= 600 CSS px / sw600dp), CENTER on phones. */
export const defaultPadForViewport = (w: number, h: number): PadMode => (Math.min(w, h) >= 600 ? 'right' : 'center');
/** Settings from their stored JSON: each value is kept only if it is one of the options, else the default. Settings
 *  stored in older shapes still load: PAD as a boolean, one `speedup` flag for every game, and HAPTICS as a boolean
 *  (ON becomes the default strength). */
export function parseSettings(raw: unknown, fallbackPad: PadMode = DEFAULT_SETTINGS.pad): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const s: Settings = { ...DEFAULT_SETTINGS, pad: fallbackPad };
  if (r.pad === true) s.pad = 'center';
  else if (r.pad === false) s.pad = 'hidden';
  if (r.haptics === false) s.haptics = 'off';
  if (r.speedup === true) {
    s.speedupPac = true;
    s.speedupMs = true;
    s.speedupPlus = true;
  }
  for (const k of Object.keys(OPTIONS) as (keyof Settings)[]) {
    if (k === 'pad' && r.padExplicit === false) continue;
    if ((OPTIONS[k] as unknown[]).includes(r[k])) (s as unknown as Record<string, unknown>)[k] = r[k];
  }
  return s;
}
export function loadSettings(): Settings {
  const fb = typeof window !== 'undefined'
    ? defaultPadForViewport(window.innerWidth || screen.width, window.innerHeight || screen.height)
    : DEFAULT_SETTINGS.pad;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    padExplicit = raw.padExplicit === true
      || (raw.padExplicit === undefined
        && ((OPTIONS.pad as unknown[]).includes(raw.pad) || typeof raw.pad === 'boolean'));
    return parseSettings(raw, fb);
  } catch {
    padExplicit = false;
    return { ...DEFAULT_SETTINGS, pad: fb };
  }
}
export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...s, padExplicit })); } catch { /* ignore */ }
}
