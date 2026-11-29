// BYO-ROM build stub (aliased over src/mspac/bundled.ts when BYO=1): contains zero bundled ROM/GFX/PROM data.
import type { GameKind, GamePack, RomViews } from './romset.ts';

export const IS_BYO = true;

export function bundledRomViews(): RomViews {
  throw new Error('No bundled ROMs in BYO-ROM build; load ROM ZIPs first');
}

export function bundledGamePack(_kind: GameKind): GamePack | null {
  return null;
}
