// The Super Pac-Man board's games from the imported chips (src/board/romset.ts matches them): which version of Super
// Pac-Man runs, the program image the two CPUs see, the video chips, the sound PROM, and the CRC that ties a saved
// game to that program. Pure functions; the board's machine (src/mappy/machine.ts) uses them.
import type { GameKind } from '../machine.ts';
import type { Settings } from '../settings.ts';
import { GAME_SETS, type ChipId, type ChipPool } from '../board/romset.ts';
import { crc32 } from '../board/zip.ts';
import type { MappyGame, MappyRoms } from './board.ts';
import type { MappyFont, MappyVideoRoms } from './video.ts';

/** The games on the Super Pac-Man board. */
export type MappyKind = Extract<GameKind, 'superpac' | 'pacnpal'>;
/** A program version: Super Pac-Man's Namco original (superpac.zip) or its Midway release (superpacm.zip). Pac & Pal
 *  has the Namco one only. */
export type MappyVersion = 'namco' | 'midway';

/** Where each chip goes: the main CPU's program chips by their offset from 0xA000, the sub CPU's program (0xF000),
 *  and the video and sound chips. MAME's ROM_LOAD offsets (SPEC section 2). */
interface Layout {
  main: readonly (readonly [ChipId, number])[];
  sub: ChipId;
  chars: ChipId;
  sprites: ChipId;
  palette: ChipId;
  charLookup: ChipId;
  spriteLookup: ChipId;
  waves: ChipId;
}
const SUPERPAC_VIDEO = { sprites: 'sp3f', palette: 'sp4c', charLookup: 'sp4e', spriteLookup: 'sp3l', waves: 'sp3m' } as const;
const LAYOUTS: Record<MappyKind, Partial<Record<MappyVersion, Layout>>> = {
  superpac: {
    namco: { main: [['sp1c', 0x2000], ['sp1b', 0x4000]], sub: 'sp1k', chars: 'sp3c', ...SUPERPAC_VIDEO },
    midway: { main: [['spm1c', 0x2000], ['spm1b', 0x4000]], sub: 'sp1k', chars: 'spm3c', ...SUPERPAC_VIDEO },
  },
  pacnpal: {
    namco: {
      main: [['pp1d', 0x0000], ['pp1c', 0x2000], ['pp1b', 0x4000]], sub: 'pp1k', chars: 'pp3c', sprites: 'pp3f',
      palette: 'pp4c', charLookup: 'pp4e', spriteLookup: 'pp3l', waves: 'pp3m',
    },
  },
};
/** CRC-32 of each Super Pac-Man version's program image (MappyPack.romCrc). Every chip is checked by its CRC at
 *  import, so each version's image, and its CRC, is the same on every install. Saved games are kept per version by
 *  it (src/app/saves.ts); test/lockstep/machine.ts checks it against the real chips. */
export const SUPERPAC_PROGRAM_CRC: Readonly<Record<MappyVersion, number>> = { namco: 0x480b8210, midway: 0xfdf9d3ee };

/** Each version's complete chip set in src/board/romset.ts's GAME_SETS, by its place there. */
const SET_INDEX: Record<MappyVersion, number> = { namco: 0, midway: 1 };

/** Everything a Super Pac-Man board machine is built from. */
export interface MappyPack {
  kind: MappyKind;
  /** The board variant (src/mappy/board.ts). */
  game: MappyGame;
  version: MappyVersion;
  /** Both of Super Pac-Man's versions are complete, so the VERSION setting picks between them. */
  versions: boolean;
  roms: MappyRoms;
  video: MappyVideoRoms;
  /** The 15XX's waveform PROM. */
  waves: Uint8Array;
  /** The lettering the PAUSED text is drawn in. */
  font: MappyFont;
  /** CRC-32 of the program image: the main CPU's A000-FFFF followed by the sub CPU's F000-FFFF. */
  romCrc: number;
}

const complete = (kind: MappyKind, version: MappyVersion, pool: ChipPool): boolean =>
  !!LAYOUTS[kind][version] && (GAME_SETS[kind][SET_INDEX[version]] ?? []).every((id) => !!pool[id]);

/** The version `kind` runs from these chips: the one VERSION picks when both are complete, else the complete one
 *  (Namco first); null when none is. */
export function mappyVersion(kind: MappyKind, settings: Pick<Settings, 'spVersion'>, pool: ChipPool): MappyVersion | null {
  if (kind === 'superpac' && settings.spVersion === 'midway' && complete(kind, 'midway', pool)) return 'midway';
  if (complete(kind, 'namco', pool)) return 'namco';
  if (complete(kind, 'midway', pool)) return 'midway';
  return null;
}

/** The two CPUs' program image of a version, and its CRC. */
function program(layout: Layout, pool: ChipPool): { roms: MappyRoms; romCrc: number } {
  const main = new Uint8Array(0x6000);
  for (const [id, at] of layout.main) main.set(pool[id]!, at);
  const sub = pool[layout.sub]!;
  const image = new Uint8Array(main.length + sub.length);
  image.set(main);
  image.set(sub, main.length);
  return { roms: { main, sub }, romCrc: crc32(image) };
}

/** Assemble `kind`'s pack from a pool in which a version is complete (isGameReady). Throws when none is. */
export function buildMappyPack(kind: MappyKind, settings: Pick<Settings, 'spVersion'>, pool: ChipPool): MappyPack {
  const version = mappyVersion(kind, settings, pool);
  if (!version) throw new Error(`Missing ROMs for ${kind}`);
  const layout = LAYOUTS[kind][version]!;
  const { roms, romCrc } = program(layout, pool);
  return {
    kind,
    game: kind === 'pacnpal' ? 'pacnpal' : 'superpac',
    version,
    versions: complete(kind, 'namco', pool) && complete(kind, 'midway', pool),
    roms,
    video: {
      chars: pool[layout.chars]!, sprites: pool[layout.sprites]!, palette: pool[layout.palette]!,
      charLookup: pool[layout.charLookup]!, spriteLookup: pool[layout.spriteLookup]!,
    },
    waves: pool[layout.waves]!,
    font: kind === 'pacnpal' ? 'pacnpal' : 'superpac',
    romCrc,
  };
}

interface CrcCacheEntry { chips: Uint8Array[]; crc: number }
const crcCache = new Map<string, CrcCacheEntry>();

function chipsMatch(cached: readonly Uint8Array[], layout: Layout, pool: ChipPool): boolean {
  const n = layout.main.length;
  if (cached.length !== n + 1 || cached[n] !== pool[layout.sub]) return false;
  for (let i = 0; i < n; i++) if (cached[i] !== pool[layout.main[i][0]]) return false;
  return true;
}

/** CRC-32 of the program image `kind` would run from these chips and settings, or 0 when no version is complete. */
export function mappyRomCrc(kind: MappyKind, settings: Pick<Settings, 'spVersion'>, pool: ChipPool): number {
  const version = mappyVersion(kind, settings, pool);
  if (!version) return 0;
  const key = kind === 'pacnpal' ? 'pacnpal' : version;
  const layout = LAYOUTS[kind][version]!;
  // Keyed by the exact program chip buffers so repeated picker redraws skip the 52 KB copy + 28 KB CRC while changed
  // or synthetic chip pools recompute a fresh value.
  const hit = crcCache.get(key);
  if (hit && chipsMatch(hit.chips, layout, pool)) return hit.crc;
  const crc = program(layout, pool).romCrc;
  const chips = layout.main.map(([id]) => pool[id]!);
  chips.push(pool[layout.sub]!);
  crcCache.set(key, { chips, crc });
  return crc;
}
