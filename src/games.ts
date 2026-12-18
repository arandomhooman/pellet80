// Which board runs each game, and making a game's machine: the one place a board is tied to its games. A new board
// adds its MachineMaker (src/machine.ts) here, for each of its games.
import { PAC_BOARD } from './board/machine.ts';
import type { ChipPool } from './board/romset.ts';
import type { GameKind, Machine, MachineMaker } from './machine.ts';
import { MAPPY_BOARD } from './mappy/machine.ts';
import type { Settings } from './settings.ts';

const BOARDS: Record<GameKind, MachineMaker> = {
  jrpacman: PAC_BOARD,
  pacman: PAC_BOARD, mspac: PAC_BOARD, pacplus: PAC_BOARD, superpac: MAPPY_BOARD, pacnpal: MAPPY_BOARD,
};

/** Power on `kind`'s machine from the imported ROM chips, all of them present (romset.ts: isGameReady). The machine
 *  reads `settings` live. */
export const createMachine = (kind: GameKind, settings: Settings, pool: ChipPool): Machine =>
  BOARDS[kind].create(kind, settings, pool);

/** `snap` has the shape of a snapshot of `kind`'s machine (its restore() checks it in full). */
export const isSnapshotOf = (kind: GameKind, snap: unknown): boolean => BOARDS[kind].isSnapshotOf(kind, snap);

/** CRC-32 of the program image `kind`'s machine would run from these chips and settings, or 0 when that is not
 *  fixed. */
export const expectedRomCrc = (kind: GameKind, settings: Settings, pool: ChipPool): number =>
  BOARDS[kind].expectedRomCrc(kind, settings, pool);
