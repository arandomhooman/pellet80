// What the app says about the chips it holds: the status line after an import (the games, or the versions of a game,
// it made ready; else what the chip set it added to still lacks), and which versions of a game are complete.
// DOM-free (test/romset.ts checks it).
import {
  CHIP_SPECS, EXCLUSIVE_CHIPS, BASE_CHIPS, GAME_SETS, PROM_CHIPS, SUPERPAC_SHARED,
  type ChipId, type ChipPool,
} from './board/romset.ts';
import { ALL_GAMES, GAME_NAMES, type GameKind } from './machine.ts';
import { LABELS, OPTIONS } from './settings.ts';

/** The names of the chip sets of a game that has more than one, in GAME_SETS order: Super Pac-Man's Namco and Midway
 *  sets, named as VERSION in SETTINGS names them (its options are in the same order). */
const VERSION_NAMES: Partial<Record<GameKind, readonly string[]>> = {
  superpac: OPTIONS.spVersion.map((v) => LABELS.spVersion[v]),
};

const complete = (set: readonly ChipId[], pool: ChipPool): boolean => set.every((id) => !!pool[id]);
const label = (id: ChipId): string => CHIP_SPECS.find((s) => s.id === id)!.label;

/** The versions of `kind` whose chips are all in `pool`, by name; empty for a game with one version. */
export function versionsReady(kind: GameKind, pool: ChipPool): string[] {
  const names = VERSION_NAMES[kind];
  return names ? GAME_SETS[kind].flatMap((set, i) => (complete(set, pool) ? [names[i]] : [])) : [];
}

/** What an import did, for its status line. */
export interface ImportResult {
  /** The chip pool before the import, and after it. */
  before: ChipPool;
  after: ChipPool;
  /** The chips the import put in the pool. */
  added: ReadonlySet<ChipId>;
  /** How many chips the files held that the app knows, new or already in the pool. */
  matched: number;
  errors: readonly string[];
  unmatchedFiles: readonly string[];
  /** Why the new chips could not be saved to the device; null when they were. */
  saveError: string | null;
}

export type Tone = '' | 'ok' | 'warn' | 'err';

/** The status line after an import: LOADED and the games or versions it completed, else SAVED and what the chip set
 *  it added to still lacks, else why nothing was added. */
export function importStatus(r: ImportResult): { text: string; tone: Tone } {
  const issueNote = r.errors.length ? ` · ${r.errors[0].toUpperCase()}`
    : r.unmatchedFiles.length ? ` · IGNORED ${r.unmatchedFiles[0]}`
    : '';
  const saveWarn = r.saveError === null ? '' : ` · COULD NOT SAVE TO DEVICE (${r.saveError})`;
  const loaded = loadedText(r);
  if (loaded) return { text: `${loaded}${issueNote}${saveWarn}`, tone: saveWarn ? 'warn' : 'ok' };
  if (r.added.size) {
    const hint = missingHint(r);
    const action = saveWarn ? 'LOADED' : 'SAVED';
    return { text: `${action} ${r.added.size} CHIPS${hint ? ` · ${hint}` : ''}${issueNote}${saveWarn}`, tone: 'warn' };
  }
  if (r.matched && saveWarn) return { text: `ROMS IN MEMORY ONLY${issueNote}${saveWarn}`, tone: 'warn' };
  if (r.matched) return { text: `ROMS ALREADY LOADED${issueNote}`, tone: issueNote ? 'warn' : 'ok' };
  if (r.errors.length) return { text: r.errors[0].toUpperCase(), tone: 'err' };
  if (r.unmatchedFiles.length) return { text: `NO MATCHING MAME ROMS IN ${r.unmatchedFiles[0]}`, tone: 'err' };
  return { text: 'NO FILES IMPORTED', tone: 'err' };
}

/** LOADED and what the import completed, or null when it completed no chip set. A game none of whose sets was
 *  complete before is named alone (BOTH VERSIONS when it now has two); a version added to a game that already ran is
 *  named in brackets. Sets that only stored ROMs arriving meanwhile completed are not the import's doing. */
function loadedText(r: ImportResult): string | null {
  const names: string[] = [];
  let newGame = false, twoVersions = false;
  for (const kind of ALL_GAMES) {
    const sets = GAME_SETS[kind], versions = VERSION_NAMES[kind];
    const was = sets.map((s) => complete(s, r.before)), now = sets.map((s) => complete(s, r.after));
    const fresh = sets.flatMap((s, i) => (now[i] && !was[i] && s.some((id) => r.added.has(id)) ? [i] : []));
    if (!fresh.length) continue;
    if (versions && now.filter(Boolean).length > 1) twoVersions = true;
    if (!was.some(Boolean)) {
      newGame = true;
      names.push(versions && now.every(Boolean) ? `${GAME_NAMES[kind]} (BOTH VERSIONS)` : GAME_NAMES[kind]);
    } else {
      names.push(versions ? `${GAME_NAMES[kind]} (${fresh.map((i) => versions[i]).join(' AND ')})` : GAME_NAMES[kind]);
    }
  }
  if (!names.length) return null;
  // commas and a last AND: one name has an & of its own (PAC & PAL)
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} AND ${names.at(-1)}` : names[0];
  const next = [newGame ? 'TAP TO PLAY' : '', twoVersions ? 'PICK THE VERSION IN SETTINGS' : ''].filter(Boolean);
  return `LOADED ${list}!${next.length ? ' ' + next.join(' · ') : ''}`;
}

/** What to import next when chips were added but completed nothing: about the chip set closest to complete among
 *  those the import added chips to (the first of equals), naming the zip it lacks where that is plain, else its
 *  game (and version, when the game already runs another) and the first four chips it lacks. Null when no set the
 *  import added to is incomplete. */
function missingHint(r: ImportResult): string | null {
  let best: { kind: GameKind; index: number; missing: ChipId[] } | null = null;
  for (const kind of ALL_GAMES) {
    for (const [index, set] of GAME_SETS[kind].entries()) {
      if (!set.some((id) => r.added.has(id))) continue;
      const missing = set.filter((id) => !r.after[id]);
      if (missing.length && (!best || missing.length < best.missing.length)) best = { kind, index, missing };
    }
  }
  if (!best) return null;
  const { kind, index, missing } = best;
  const labels = missing.map(label);
  if (missing.every((id) => PROM_CHIPS.includes(id))) {
    if (kind === 'jrpacman') return 'NEED SOUND PROM 7P FROM jrpacman.zip';
    return kind === 'pacplus'
      ? `NEED SOUND PROM FROM pacman.zip / puckman.zip (${labels.join(', ')})`
      : `NEED PROMS FROM puckman.zip (${labels.join(', ')})`;
  }
  const msOwn = EXCLUSIVE_CHIPS.mspac.every((id) => !!r.after[id]);
  // "also import the base zip", unless this import brought base chips itself: then that zip was the base one, with
  // chips missing, and the line below names them
  const brought = (ids: readonly ChipId[]) => ids.some((id) => r.added.has(id));
  if (kind === 'mspac' && msOwn && missing.every((id) => BASE_CHIPS.includes(id)) && !brought(BASE_CHIPS)) {
    return 'ALSO IMPORT pacman.zip FOR BASE ROMS';
  }
  if (kind === 'superpac' && missing.every((id) => SUPERPAC_SHARED.includes(id)) && !brought(SUPERPAC_SHARED)) {
    return 'ALSO IMPORT superpac.zip FOR BASE ROMS';
  }
  const versions = VERSION_NAMES[kind];
  const name = versions && GAME_SETS[kind].some((s) => complete(s, r.after))
    ? `${GAME_NAMES[kind]} (${versions[index]})`
    : GAME_NAMES[kind];
  return `${name} MISSING: ${labels.slice(0, 4).join(', ')}${labels.length > 4 ? ', ...' : ''}`;
}
