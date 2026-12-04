// HAPTICS: which buzz, if any, the frame just run calls for, and how hard. The machine reports the frame's game
// events (src/machine.ts: GameEvent), each once; of several the strongest buzzes. DOM-free (test/haptics.ts checks it).
import type { GameEvent } from './machine.ts';
import type { HapticLevel } from './settings.ts';

/** A navigator.vibrate() pattern: one duration in ms, or alternating on / off durations. */
export type VibrationPattern = number | number[];

/** How each HAPTICS level buzzes: the motor's strength (1 to 255, or -1 for the phone's own) and a factor on how
 *  long each buzz lasts. STRONG lasts longer too, since the phone's own strength may already be its full one. A
 *  phone that cannot vary the strength buzzes LIGHT like NORMAL. */
export const LEVELS = {
  light: { strength: 102, stretch: 1 },
  normal: { strength: -1, stretch: 1 },
  strong: { strength: 255, stretch: 1.5 },
} as const satisfies Record<Exclude<HapticLevel, 'off'>, { strength: number; stretch: number }>;

/** `pattern` at a HAPTICS level: its buzzes (the even positions; the odd ones are pauses) stretched, and the strength
 *  to play them at. Null for OFF. */
export function atLevel(pattern: VibrationPattern, level: HapticLevel): { pattern: VibrationPattern; strength: number } | null {
  if (level === 'off') return null;
  const { strength, stretch } = LEVELS[level];
  const scale = (ms: number, i: number) => (i % 2 === 0 ? Math.round(ms * stretch) : ms);
  return { pattern: typeof pattern === 'number' ? scale(pattern, 0) : pattern.map(scale), strength };
}

/** Each game event's buzz. */
export const BUZZ = {
  death: 250,
  extraLife: [25, 50, 40],
  powerPellet: [18, 22, 34],
  ghostEaten: 30,
  fruitEaten: 18,
} as const satisfies Record<GameEvent, number | readonly number[]>;

/** Of several events in one frame the first of these wins: death (felt at once), extra life, power pellet, ghost
 *  eaten, fruit eaten. */
export const STRONGEST_FIRST: readonly GameEvent[] = ['death', 'extraLife', 'powerPellet', 'ghostEaten', 'fruitEaten'];

/** The buzz for the events of the frame just run, or null when there were none. */
export function buzzFor(events: readonly GameEvent[]): VibrationPattern | null {
  if (events.length === 0) return null;
  for (const event of STRONGEST_FIRST) {
    if (!events.includes(event)) continue;
    const pattern: number | readonly number[] = BUZZ[event];
    return typeof pattern === 'number' ? pattern : [...pattern];
  }
  return null;
}
