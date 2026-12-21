// Settings: the arcade's DIP and cabinet switches plus the app's own options, persisted in localStorage. The rows of
// the SETTINGS screen (labels, sections, help texts) are data here; src/app/settings-screen.ts builds the screen from
// them. DOM-free apart from loadSettings / saveSettings (test/ui.ts checks the rest).
import { ALL_GAMES, type GameKind, type Machine, type MachineFeatures } from './machine.ts';

export type Coinage = 'free' | '1c1c' | '1c2c' | '2c1c';
export type PadMode = 'center' | 'left' | 'right' | 'hidden';
export type HapticLevel = 'off' | 'light' | 'normal' | 'strong';
/** SCREEN EFFECT: the picture as drawn (OFF), with the scanline overlay (SCANLINES), or through the WebGL CRT shader
 *  (CRT, src/app/crt.ts). */
export type CrtMode = 'off' | 'scanlines' | 'crt';
/** SCALING: as big as fits (FIT), or each game pixel an exact block of whole device pixels (WHOLE NUMBER). */
export type Scaling = 'fit' | 'whole';
/** Coin A on the Super Pac-Man board: what one coin (or two, or three) buys. The board has no free play. */
export type MappyCoinage = '1c1c' | '1c2c' | '1c3c' | '1c6c' | '1c7c' | '2c1c' | '2c3c' | '3c1c';
/** A bonus life DIP setting of the Super Pac-Man board: the switches' value, 0-7. What each one means depends on the
 *  LIVES switches (BONUS_LABELS). */
export type BonusCode = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
/** Super Pac-Man's difficulty rank, 0-15 (RANK 0 to RANK F, as its service screen shows it). */
export type SpRank = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15;
export interface Settings {
  jrCoinage: Coinage;
  jrLives: 1 | 2 | 3 | 5;
  jrBonus: 10000 | 15000 | 20000 | 30000;
  jrHard: boolean;
  coinage: Coinage;               // coins needed per credit (free play = no coins)
  lives: 1 | 2 | 3 | 5;           // lives per game
  bonus: 10000 | 15000 | 20000 | 0; // extra life at this score (0 = none)
  hard: boolean;                  // difficulty: normal / hard
  speedupPac: boolean;            // SPEEDUP MOD for Pac-Man (ORIGINAL / FAST)
  speedupMs: boolean;             // SPEEDUP MOD for Ms. Pac-Man (ORIGINAL / FAST)
  speedupPlus: boolean;           // SPEEDUP MOD for Pac-Man Plus (ORIGINAL / FAST)
  altNames: boolean;              // GHOST NAMES: the alternate attract-mode strings
  cocktail: boolean;              // 2P ORIENTATION (the cabinet switch): cocktail table, the screen flips for player 2
  rackTest: boolean;              // RACK TEST: the skip-level cheat switch is fitted
  spVersion: 'namco' | 'midway';  // Super Pac-Man VERSION: which program runs when both are imported
  spCoinage: MappyCoinage;        // Super Pac-Man COINAGE (coin A)
  spLives: 1 | 2 | 3 | 5;         // Super Pac-Man LIVES
  spBonus: BonusCode;             // Super Pac-Man BONUS LIFE switches
  spRank: SpRank;                 // Super Pac-Man DIFFICULTY rank
  spDemo: boolean;                // Super Pac-Man DEMO SOUNDS
  ppCoinage: MappyCoinage;        // Pac & Pal COINAGE (coin A)
  ppLives: 1 | 2 | 3 | 5;         // Pac & Pal LIVES
  ppBonus: BonusCode;             // Pac & Pal BONUS LIFE switches
  ppRank: 'a' | 'b' | 'c' | 'd';  // Pac & Pal DIFFICULTY rank (RANK A to RANK D)
  saveHigh: boolean;              // SAVE HIGH SCORE: kept across app starts and resets (the board's RAM forgets it)
  resume: boolean;                // RESUME LEVEL: save the game in progress when the app is paused or closed
  skipBoot: boolean;              // Run the power-on self-test at full speed offscreen.
  showTest: boolean;              // TEST BUTTONS: the bar's TEST (service switch) button on start screens and paused
  volume: 25 | 50 | 75 | 100;     // VOLUME, percent of full
  haptics: HapticLevel;           // HAPTICS: how hard the buzzes on game events are (src/haptics.ts), or OFF
  crt: CrtMode;                   // SCREEN EFFECT: OFF, SCANLINES (the overlay) or CRT (the shader); a boolean before
  scaling: Scaling;               // SCALING: FIT, or WHOLE NUMBER (every game pixel k x k device pixels)
  pad: PadMode;                   // PAD: on-screen arrow buttons alignment (CENTER / LEFT / RIGHT / HIDDEN)
  swipe: 20 | 14 | 10 | 7;        // SWIPE SENSITIVITY: how far (CSS px) a finger moves before it counts as a swipe
}

export const DEFAULT_SETTINGS: Settings = {
  jrCoinage: '1c1c', jrLives: 3, jrBonus: 10000, jrHard: false,
  coinage: '1c1c', lives: 3, bonus: 10000, hard: false, speedupPac: false, speedupMs: false, speedupPlus: false,
  altNames: false, cocktail: false, rackTest: false,
  // the Super Pac-Man board's DIP switches as MAME sets them by default
  spVersion: 'namco', spCoinage: '1c1c', spLives: 3, spBonus: 7, spRank: 0, spDemo: true,
  ppCoinage: '1c1c', ppLives: 3, ppBonus: 6, ppRank: 'a',
  saveHigh: true, resume: true, skipBoot: false,
  showTest: false, volume: 100, haptics: 'light', crt: 'off', scaling: 'fit', pad: 'center', swipe: 14,
};

/** Every value of each setting, in the order a tap on its value button steps through them (wrapping round). */
export const OPTIONS = {
  jrCoinage: ['free', '1c1c', '1c2c', '2c1c'] as Coinage[],
  jrLives: [1, 2, 3, 5] as Settings['jrLives'][],
  jrBonus: [10000, 15000, 20000, 30000] as Settings['jrBonus'][],
  jrHard: [false, true],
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
  spVersion: ['namco', 'midway'] as Settings['spVersion'][],
  spCoinage: ['1c1c', '1c2c', '1c3c', '1c6c', '1c7c', '2c1c', '2c3c', '3c1c'] as MappyCoinage[],
  spLives: [1, 2, 3, 5] as Settings['spLives'][],
  spBonus: [0, 1, 2, 3, 4, 5, 6, 7] as BonusCode[],
  spRank: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] as SpRank[],
  spDemo: [true, false],
  ppCoinage: ['1c1c', '1c2c', '1c3c', '1c6c', '1c7c', '2c1c', '2c3c', '3c1c'] as MappyCoinage[],
  ppLives: [1, 2, 3, 5] as Settings['ppLives'][],
  ppBonus: [0, 1, 2, 3, 4, 5, 6, 7] as BonusCode[],
  ppRank: ['a', 'b', 'c', 'd'] as Settings['ppRank'][],
  saveHigh: [true, false],
  resume: [true, false],
  skipBoot: [false, true],
  showTest: [false, true],
  volume: [100, 75, 50, 25] as Settings['volume'][],
  haptics: ['off', 'light', 'normal', 'strong'] as HapticLevel[],
  crt: ['off', 'scanlines', 'crt'] as CrtMode[],
  scaling: ['fit', 'whole'] as Scaling[],
  pad: ['center', 'left', 'right', 'hidden'] as PadMode[],
  swipe: [20, 14, 10, 7] as Settings['swipe'][],
} satisfies { [K in keyof Settings]: Settings[K][] };
export const LABELS = {
  coinage: { free: 'FREE PLAY', '1c1c': '1 COIN 1 CREDIT', '1c2c': '1 COIN 2 CREDITS', '2c1c': '2 COINS 1 CREDIT' },
  bonus: { 10000: '10000', 15000: '15000', 20000: '20000', 0: 'NONE' },
  pad: { center: 'CENTER', left: 'LEFT', right: 'RIGHT', hidden: 'HIDDEN' },
  haptics: { off: 'OFF', light: 'LIGHT', normal: 'NORMAL', strong: 'STRONG' },
  swipe: { 20: 'LOW', 14: 'NORMAL', 10: 'HIGH', 7: 'VERY HIGH' },
  crt: { off: 'OFF', scanlines: 'SCANLINES', crt: 'CRT' },
  scaling: { fit: 'FIT', whole: 'WHOLE NUMBER' },
  mappyCoinage: {
    '1c1c': '1 COIN 1 CREDIT', '1c2c': '1 COIN 2 CREDITS', '1c3c': '1 COIN 3 CREDITS', '1c6c': '1 COIN 6 CREDITS',
    '1c7c': '1 COIN 7 CREDITS', '2c1c': '2 COINS 1 CREDIT', '2c3c': '2 COINS 3 CREDITS', '3c1c': '3 COINS 1 CREDIT',
  },
  spVersion: { namco: 'NAMCO', midway: 'MIDWAY' },
  spRank: [
    'RANK 0 NORMAL', 'RANK 1 EASIEST', 'RANK 2', 'RANK 3', 'RANK 4', 'RANK 5', 'RANK 6 MEDIUM', 'RANK 7',
    'RANK 8 DEFAULT', 'RANK 9', 'RANK A', 'RANK B HARDEST', 'RANK C EASY AUTO', 'RANK D AUTO', 'RANK E AUTO',
    'RANK F HARD AUTO',
  ],
  ppRank: { a: 'RANK A', b: 'RANK B', c: 'RANK C', d: 'RANK D' },
} as const;
/** One group of a list of values: its heading, a line about its values, and the values. */
export interface ChoiceGroup<V> { heading: string; about: string; values: readonly V[] }
/** The settings picked from a list instead of stepped through, for a switch with too many positions to tap through: a
 *  tap on the value opens the list under the row. The groups come in screen order and hold every option once.
 *  Super Pac-Man's ranks are MAME's names for the 16 positions of the board's four difficulty switches. */
export const CHOICES: { readonly [K in keyof Settings]?: readonly ChoiceGroup<Settings[K]>[] } = {
  spRank: [
    { heading: 'SET RANKS', about: 'The game stays at the rank you pick.', values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    { heading: 'AUTO RANKS', about: 'The game changes the difficulty itself as you play.', values: [12, 13, 14, 15] },
  ],
};
/** What each BONUS LIFE switch setting (0-7) gives, by game, with LIVES at 1, 2 or 3 and with LIVES at 5 (the board
 *  reads the same switches differently then; MAME's names). "+100K" is another extra life every 100,000 points after
 *  the last one listed. */
export const BONUS_LABELS = {
  superpac: {
    normal: ['NONE', '30K', '30K, 120K, +120K', '30K, 100K, +100K', '30K, 80K, +80K', '30K & 120K', '30K & 80K',
      '30K & 100K'],
    five: ['NONE', '40K', '30K', '40K, 120K, +120K', '30K, 100K, +100K', '40K & 120K', '30K & 120K', '30K & 100K'],
  },
  pacnpal: {
    normal: ['30K', '30K & 100K', '30K & 80K', '30K & 70K', '20K & 70K', '30K, 80K, +80K', '20K, 70K, +70K', 'NONE'],
    five: ['40K', '30K', '40K & 120K', '30K & 100K', '30K & 80K', '40K, 100K, +100K', '30K, 80K, +80K', 'NONE'],
  },
} as const satisfies Record<'superpac' | 'pacnpal', Record<'normal' | 'five', readonly string[]>>;

/** The games on the Pac-Man board: one set of DIP and cabinet switches serves all three. */
export const PAC_BOARD_GAMES: readonly GameKind[] = ['pacman', 'mspac', 'pacplus'];
/** For each switch some game's program takes in only at a reset, the games that do (the SETTINGS screen marks the
 *  row * for them): a change reaches such a game at its next reset (the app's next launch, a TEST or QUIT reset, or
 *  RESTART TO APPLY). src/board/machine.ts and src/mappy/machine.ts say when each board's program reads its own. The
 *  cabinet switch is read at reset by every game but Pac & Pal, which reads it every frame. VERSION picks the program
 *  when the game is picked or restarted with RESTART TO APPLY. The other settings are read live, or are app
 *  options. */
export const READ_AT_RESET: { readonly [K in keyof Settings]?: readonly GameKind[] } = {
  coinage: PAC_BOARD_GAMES, lives: PAC_BOARD_GAMES, bonus: PAC_BOARD_GAMES, hard: PAC_BOARD_GAMES,
  altNames: PAC_BOARD_GAMES,
  cocktail: [...PAC_BOARD_GAMES, 'superpac', 'jrpacman'],
  jrCoinage: ['jrpacman'], jrLives: ['jrpacman'], jrBonus: ['jrpacman'], jrHard: ['jrpacman'],
  spVersion: ['superpac'], spCoinage: ['superpac'], spLives: ['superpac'], spBonus: ['superpac'],
  spRank: ['superpac'], spDemo: ['superpac'],
  ppCoinage: ['pacnpal'], ppLives: ['pacnpal'], ppBonus: ['pacnpal'], ppRank: ['pacnpal'],
};
/** The switches some game takes in only at a reset. */
export const LATCHED = Object.keys(READ_AT_RESET) as readonly (keyof Settings)[];
/** Settings that take effect at once, without a reset, in every game. */
export const LIVE = [
  'speedupPac', 'speedupMs', 'speedupPlus', 'rackTest', 'saveHigh', 'resume', 'showTest', 'volume', 'haptics', 'crt',
  'scaling', 'pad', 'swipe', 'skipBoot',
] as const satisfies readonly (keyof Settings)[];
/** The settings that can change while a game is in progress (SETTINGS opened from the paused bar): the app's own
 *  options, which neither the board nor its saved game reads. Every other row is shown but locked until the game is
 *  over or QUIT: the board's switches, and the options that decide what is kept of the game (SAVE HIGH SCORE, RESUME
 *  LEVEL) or change the paused bar (TEST BUTTONS). */
export const IN_GAME = [
  'crt', 'scaling', 'volume', 'haptics', 'pad', 'swipe', 'skipBoot',
] as const satisfies readonly (keyof Settings)[];
/** Setting `k`'s row is locked while a game is in progress. */
export const lockedInGame = (k: keyof Settings): boolean => !(IN_GAME as readonly string[]).includes(k);
/** The note at the top of SETTINGS opened over a paused game. */
export const NOTE_IN_GAME = 'A game is paused. The greyed settings can be changed from the title screen.';
/** Game `kind` takes setting `k` in only at a reset (its row carries the *). No game: nothing is latched. */
export const isLatched = (k: keyof Settings, kind: GameKind | null): boolean =>
  !!kind && !!READ_AT_RESET[k]?.includes(kind);
/** The latched switches of game `kind` that differ from what it took in at its last reset (changed on the SETTINGS
 *  screen, waiting for the next reset). */
export const pendingKeys = (latched: Settings, switches: Settings, kind: GameKind): (keyof Settings)[] =>
  LATCHED.filter((k) => isLatched(k, kind) && latched[k] !== switches[k]);
/** True when game `kind` has a latched switch waiting for its next reset. */
export const needsReset = (latched: Settings, switches: Settings, kind: GameKind, versions = true): boolean =>
  pendingKeys(latched, switches, kind).some(k => k !== 'spVersion' || versions);
/** What a program takes in from the switches at a reset; the live settings come along unchanged. */
export const latch = (switches: Settings): Settings => ({ ...switches });

/** Only switches actually read at reset belong to the saved machine. Older saves have no switch history. */
export function savedSwitches(kind: GameKind, applied: Settings | null) {
  if (!applied) return undefined;
  return Object.fromEntries(LATCHED.filter(k => isLatched(k, kind)).map(k => [k, applied[k]]));
}

export function restoredSwitches(kind: GameKind, raw: unknown): Settings | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = parseSettings(raw);
  for (const k of LATCHED) {
    if (isLatched(k, kind) && (raw as Partial<Settings>)[k] !== parsed[k]) return null;
  }
  return parsed;
}

// ---------------------------------------------------------------- the SETTINGS screen
/** The blocks of the SETTINGS screen. `game`: the running game's own rows. `board`: the switches the Pac-Man board's
 *  three games share. `all`: the rows every game has. Then the advanced rows and the app's options. */
export type Section = 'game' | 'board' | 'all' | 'advanced' | 'app';
/** A block's heading: text, or the games it names (each in its picker colour). */
export type Heading = string | readonly GameKind[];
/** The blocks in screen order, with their headings. The `game` block is headed by the running game's name, so the
 *  screen says whose switches these are; `board` names the three games whose one set of switches it holds. */
export const SECTIONS: readonly { id: Section; heading: Heading | 'running game' }[] = [
  { id: 'game', heading: 'running game' },
  { id: 'board', heading: PAC_BOARD_GAMES },
  { id: 'all', heading: 'ALL GAMES' },
  { id: 'advanced', heading: 'ADVANCED SETTINGS' },
  { id: 'app', heading: 'APP' },
];
export interface Row {
  key: keyof Settings;
  label: string;
  section: Section;
  help: string;
  /** The games whose machines read this setting: the row shows only while one of them runs. Unset: an app option,
   *  shown for every game. */
  games?: readonly GameKind[];
  /** A feature the running machine must have for the row to show. */
  needs?: keyof MachineFeatures;
}
export const ROWS: readonly Row[] = [
  {
    key: 'jrCoinage', label: 'COINAGE', section: 'game', games: ['jrpacman'],
    help: 'Set credits per coin or use FREE PLAY to start without a coin.',
  },
  {
    key: 'jrLives', label: 'LIVES', section: 'game', games: ['jrpacman'],
    help: 'Start Jr. Pac-Man with 1, 2, 3 or 5 lives.',
  },
  {
    key: 'jrBonus', label: 'BONUS LIFE', section: 'game', games: ['jrpacman'],
    help: 'Choose the score for an extra life, from 10000 to 30000 points.',
  },
  {
    key: 'jrHard', label: 'DIFFICULTY', section: 'game', games: ['jrpacman'],
    help: 'Choose NORMAL or HARD for Jr. Pac-Man.',
  },
  {
    key: 'coinage', label: 'COINAGE', section: 'board', games: PAC_BOARD_GAMES,
    help: 'This is what one coin buys. 2 COINS 1 CREDIT means you tap COIN twice for each game. ' +
      'FREE PLAY needs no coins.',
  },
  {
    key: 'lives', label: 'LIVES', section: 'board', games: PAC_BOARD_GAMES,
    help: 'How many lives you start a game with. Choose 1, 2, 3 or 5.',
  },
  {
    key: 'bonus', label: 'BONUS LIFE', section: 'board', games: PAC_BOARD_GAMES,
    help: 'The score that earns you one extra life. You only get it once per game, and NONE turns it off.',
  },
  {
    key: 'hard', label: 'DIFFICULTY', section: 'board', games: PAC_BOARD_GAMES,
    help: 'HARD makes each level play like a later one. Level 1 uses the speeds and ghost timers of normal level 2, ' +
      'and so on. Fruit and scoring stay the same.',
  },
  {
    key: 'speedupPac', label: 'SPEEDUP', section: 'game', games: ['pacman'],
    help: 'Saved separately for each game. FAST enables the classic 1980s arcade speedup chip (pacfast.6f) so ' +
      'Pac-Man moves about twice as fast while ghosts and music stay normal speed. ' +
      'ORIGINAL keeps stock arcade timing.',
  },
  {
    key: 'speedupMs', label: 'SPEEDUP', section: 'game', games: ['mspac'],
    help: 'Saved separately for each game. FAST enables the classic 1980s arcade speedup chip (pacfast.6f) so ' +
      'Ms. Pac-Man moves about twice as fast while ghosts and music stay normal speed. ' +
      'ORIGINAL keeps stock arcade timing.',
  },
  {
    key: 'speedupPlus', label: 'SPEEDUP', section: 'game', games: ['pacplus'],
    help: 'Saved separately for each game. FAST enables the classic 1980s arcade speedup patch so ' +
      'Pac-Man moves about twice as fast while ghosts and music stay normal speed. ' +
      'ORIGINAL keeps stock arcade timing.',
  },
  {
    key: 'spVersion', label: 'VERSION', section: 'game', games: ['superpac'], needs: 'versions',
    help: 'NAMCO runs superpac.zip, the original. MIDWAY runs superpacm.zip, the American release with the Bally ' +
      'Midway title screen. It takes effect when you tap RESTART TO APPLY, or the next time you pick the game.',
  },
  {
    key: 'spCoinage', label: 'COINAGE', section: 'game', games: ['superpac'],
    help: 'This is what one coin buys. 2 COINS 1 CREDIT means you tap COIN twice for each game. ' +
      '2 COINS 3 CREDITS gives 3 credits for every 2 coins. This board has no free play.',
  },
  {
    key: 'spLives', label: 'LIVES', section: 'game', games: ['superpac'],
    help: 'How many lives you start a game with. Choose 1, 2, 3 or 5.',
  },
  {
    key: 'spBonus', label: 'BONUS LIFE', section: 'game', games: ['superpac'],
    help: 'The scores that earn you an extra life. +100K means one more every 100,000 points after that. ' +
      'The choices change with 5 LIVES, as on the real board.',
  },
  {
    key: 'spRank', label: 'DIFFICULTY', section: 'game', games: ['superpac'],
    help: 'How hard the game plays. Tap the value to pick a rank from the list. RANK 1 is the easiest and RANK B ' +
      'the hardest, and the ranks between them climb from one to the other. RANK 0 NORMAL is the standard level, ' +
      'where this app starts. RANK 8 DEFAULT is the one the cabinets left the factory with. On the four AUTO ranks ' +
      'the game changes the difficulty itself as you play. RANK C is the easiest of those and RANK F the hardest.',
  },
  {
    key: 'ppCoinage', label: 'COINAGE', section: 'game', games: ['pacnpal'],
    help: 'This is what one coin buys. 2 COINS 1 CREDIT means you tap COIN twice for each game. ' +
      '2 COINS 3 CREDITS gives 3 credits for every 2 coins. This board has no free play.',
  },
  {
    key: 'ppLives', label: 'LIVES', section: 'game', games: ['pacnpal'],
    help: 'How many lives you start a game with. Choose 1, 2, 3 or 5.',
  },
  {
    key: 'ppBonus', label: 'BONUS LIFE', section: 'game', games: ['pacnpal'],
    help: 'The scores that earn you an extra life. +70K means one more every 70,000 points after that. ' +
      'The choices change with 5 LIVES, as on the real board.',
  },
  {
    key: 'ppRank', label: 'DIFFICULTY', section: 'game', games: ['pacnpal'],
    help: 'How hard the game plays. There are four ranks, RANK A to RANK D, and the game stays at the one you ' +
      'pick. RANK A is the factory setting. On Namco\'s boards of this time A is the easiest rank and D the hardest.',
  },
  {
    key: 'cocktail', label: '2P ORIENTATION', section: 'all', games: ALL_GAMES,
    help: 'NORMAL keeps the screen upright for both players. FLIPPED turns it 180° on player 2\'s turn, ' +
      'for a cocktail table where the players sit on opposite sides.',
  },
  {
    key: 'saveHigh', label: 'SAVE HIGH SCORE', section: 'all',
    help: 'ON keeps high scores, initials and your personal best, even below the cabinet record. ' +
      'OFF starts fresh at each reset. Turn it back on to use saved scores again after the next reset.',
  },
  {
    key: 'resume', label: 'RESUME LEVEL', section: 'all',
    help: 'ON saves your game when you pause or close the app. ' +
      'Tap CONT in the game list or on the title screen to pick up paused from the exact moment you left.',
  },
  {
    key: 'altNames', label: 'GHOST NAMES', section: 'advanced', games: ['pacman', 'pacplus'],
    help: 'ALTERNATE swaps the ghost names on the attract screen for placeholder lines the ROM never used, ' +
      'such as -AAAAAAAA- and BBBBBBB. It changes nothing in play.',
  },
  {
    key: 'spDemo', label: 'DEMO SOUNDS', section: 'advanced', games: ['superpac'],
    help: 'ON plays the game\'s sounds in the demo between the title screens. OFF keeps the demo silent.',
  },
  {
    key: 'rackTest', label: 'RACK TEST', section: 'advanced', games: [...PAC_BOARD_GAMES, 'superpac', 'jrpacman'],
    help: 'FITTED adds a SKIP button that clears the level\'s dots and jumps to the end of the level. ' +
      'It\'s a service cheat from the real board. On Super Pac-Man it works the board\'s freeze switch: ' +
      'play stands still while the round ends and the next one is set up, then goes on.',
  },
  {
    key: 'showTest', label: 'TEST BUTTONS', section: 'advanced', needs: 'testMode',
    help: 'ON shows a TEST button on the start screen and when paused. It opens the board\'s service screen, which ' +
      'checks the memory and shows how the switches are set. On Super Pac-Man and Pac & Pal it also has a sound ' +
      'test. Press TEST again to leave.',
  },
  {
    key: 'crt', label: 'SCREEN EFFECT', section: 'advanced',
    help: 'OFF shows the game\'s pixels sharp and plain. SCANLINES lays fine dark lines and a soft dark edge over ' +
      'the picture. CRT draws it the way an arcade monitor shows it: soft glowing pixels, thin dark lines running ' +
      'down the picture (the cabinet\'s monitor sits on its side), a fine red, green and blue pattern, and a ' +
      'gently curved screen with darker corners. If the phone cannot draw CRT, you get SCANLINES instead.',
  },
  {
    key: 'scaling', label: 'SCALING', section: 'advanced',
    help: 'FIT makes the picture as big as the screen allows, so a few rows or columns of game pixels come out a ' +
      'little thicker than the rest. WHOLE NUMBER draws every game pixel as the same square of screen pixels, ' +
      'all exactly alike. On some screens that makes the picture quite a bit smaller.',
  },
  {
    key: 'skipBoot', label: 'SKIP STARTUP TEST', section: 'app',
    help: 'ON runs the startup checks in the background when you pick a game. You can still enter TEST mode.',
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
      'Super Pac-Man and Pac & Pal add a round SPEED or FIRE button on the other side, for your other thumb; ' +
      'with HIDDEN it sits on the right. ' +
      'Gamepad: D-pad or stick steers, Select/X inserts coin, Start plays/pauses, Y starts 2P, ' +
      'A continues/resumes and is the game button in play, B goes back.',
  },
  {
    key: 'swipe', label: 'SWIPE SENSITIVITY', section: 'app',
    help: 'How far your finger has to slide before a swipe turns Pac-Man. HIGH and VERY HIGH react to shorter ' +
      'swipes, and LOW ignores small slips of the finger.',
  },
];
/** A row shows while a machine runs that reads its setting: one of the row's games, with the feature it needs. */
export const rowShown = (r: Row, m: Pick<Machine, 'kind' | 'features'> | null): boolean =>
  (!r.games || (!!m && r.games.includes(m.kind))) && (!r.needs || (!!m && m.features[r.needs]));
/** The note under the rows (the * marks the latched switches): what a restart of the game is. RESTART TO APPLY,
 *  under the note, shows while a changed one waits (src/app/settings-screen.ts). QUIT powers the same program on
 *  again, so VERSION, which picks the program, waits for RESTART TO APPLY or a pick of the game; with its row on the
 *  screen the note says so. */
export const NOTE =
  '* Takes effect when the game restarts: after QUIT, or at once with RESTART TO APPLY, which shows here when you ' +
  'change one.';
export const NOTE_VERSION = `${NOTE} After QUIT the game keeps its VERSION.`;
/** The note under the rows while machine `m` runs. */
export const noteText = (m: Pick<Machine, 'kind' | 'features'> | null): string =>
  screenBlocks(m).some((b) => b.rows.some((r) => r.key === 'spVersion')) ? NOTE_VERSION : NOTE;

/** The line on a game's button in the game picker with the high score kept for it (SAVE HIGH SCORE), written as the
 *  games write theirs. */
export const highScoreText = (score: number): string => `HIGH SCORE ${score}`;

/** A block as the SETTINGS screen shows it: its heading and its rows. */
export interface Block { id: Section; heading: Heading; rows: readonly Row[] }
/** The blocks the SETTINGS screen shows while machine `m` runs, in order, each with the rows shown for it. A block
 *  with no rows is left out (the Super Pac-Man board's games have no `board` block). */
export function screenBlocks(m: Pick<Machine, 'kind' | 'features'> | null): Block[] {
  return SECTIONS.map((s) => ({
    id: s.id,
    heading: s.heading === 'running game' ? (m ? [m.kind] : []) : s.heading,
    rows: ROWS.filter((r) => r.section === s.id && rowShown(r, m)),
  })).filter((b) => b.rows.length > 0);
}
/** The note under the rows: shown when a row on the screen carries the *. */
export const noteShown = (m: Pick<Machine, 'kind' | 'features'> | null): boolean =>
  screenBlocks(m).some((b) => b.rows.some((r) => isLatched(r.key, m?.kind ?? null)));

/** The text on a setting's value button. */
export function valueLabel<K extends keyof Settings>(
  key: K, v: Settings[K], s: Pick<Settings, 'spLives' | 'ppLives'> = DEFAULT_SETTINGS,
): string {
  switch (key) {
    case 'jrCoinage':
    case 'coinage': return LABELS.coinage[v as Coinage];
    case 'spCoinage':
    case 'ppCoinage': return LABELS.mappyCoinage[v as MappyCoinage];
    case 'spVersion': return LABELS.spVersion[v as Settings['spVersion']];
    case 'spRank': return LABELS.spRank[v as SpRank];
    case 'ppRank': return LABELS.ppRank[v as Settings['ppRank']];
    case 'spBonus': return BONUS_LABELS.superpac[s.spLives === 5 ? 'five' : 'normal'][v as BonusCode];
    case 'ppBonus': return BONUS_LABELS.pacnpal[s.ppLives === 5 ? 'five' : 'normal'][v as BonusCode];
    case 'bonus': return LABELS.bonus[v as Settings['bonus']];
    case 'swipe': return LABELS.swipe[v as Settings['swipe']];
    case 'jrLives':
    case 'jrBonus':
    case 'spLives':
    case 'ppLives':
    case 'lives': return String(v);
    case 'volume': return `${v}%`;
    case 'jrHard':
    case 'hard': return v ? 'HARD' : 'NORMAL';
    case 'speedupPac':
    case 'speedupMs':
    case 'speedupPlus': return v ? 'FAST' : 'ORIGINAL';
    case 'altNames': return v ? 'ALTERNATE' : 'NORMAL';
    case 'cocktail': return v ? 'FLIPPED' : 'NORMAL';
    case 'rackTest': return v ? 'FITTED' : 'NONE';
    case 'pad': return LABELS.pad[v as PadMode];
    case 'haptics': return LABELS.haptics[v as HapticLevel];
    case 'crt': return LABELS.crt[v as CrtMode];
    case 'scaling': return LABELS.scaling[v as Scaling];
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
 *  stored in older shapes still load: PAD as a boolean, one `speedup` flag for every game, HAPTICS as a boolean (ON
 *  becomes the default strength), and CRT SCANLINES as a boolean (ON is SCANLINES, whose lines ran across the picture then and
 *  run down it now; OFF is OFF). */
export function parseSettings(raw: unknown, fallbackPad: PadMode = DEFAULT_SETTINGS.pad): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const s: Settings = { ...DEFAULT_SETTINGS, pad: fallbackPad };
  if (r.pad === true) s.pad = 'center';
  else if (r.pad === false) s.pad = 'hidden';
  if (r.haptics === false) s.haptics = 'off';
  if (r.crt === true) s.crt = 'scanlines';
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
/** Apply a stored or successfully imported settings object, including the viewport-dependent PAD default. */
export function applyStoredSettings(raw: Record<string, unknown>): Settings {
  const fb = typeof window === 'undefined' ? DEFAULT_SETTINGS.pad
    : window.AndroidApp?.isTv?.() ? 'hidden'   // nobody can touch the arrows on a TV
    : defaultPadForViewport(window.innerWidth || screen.width, window.innerHeight || screen.height);
  padExplicit = raw.padExplicit === true
    || (raw.padExplicit === undefined
      && ((OPTIONS.pad as unknown[]).includes(raw.pad) || typeof raw.pad === 'boolean'));
  return parseSettings(raw, fb);
}
export function loadSettings(): Settings {
  try {
    return applyStoredSettings(JSON.parse(localStorage.getItem(KEY) ?? '{}'));
  } catch {
    return applyStoredSettings({});
  }
}
export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...s, padExplicit })); } catch { /* ignore */ }
}
