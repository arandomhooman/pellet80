// The Super Pac-Man board with no copyrighted bytes, for tests: the main CPU runs a few hand-written instructions and
// nothing else, so the RAM holds only what a test puts there. The program never starts the I/O chips, so the
// controls do not reach it. test/mappy-machine.ts and test/upgrade.ts use it, and so
// does test/fixtures/make-upgrade-fixture.ts, which writes the saved games test/upgrade.ts loads.
import type { MappyKind, MappyPack, MappyVersion } from '../../src/mappy/romset.ts';

/** The main CPU loops: flip := RAM 0x1F00, then kicks the watchdog unless RAM 0x1F01 is set. The sub CPU waits. */
export const ROMLESS_MAIN = [
  0xb6, 0x1f, 0x00, //       A000 LDA $1F00
  0xb7, 0x20, 0x00, //       A003 STA $2000   flip screen := bit 0
  0xf6, 0x1f, 0x01, //       A006 LDB $1F01
  0x26, 0x03, //             A009 BNE $A00E
  0xb7, 0x80, 0x00, //       A00B STA $8000   watchdog
  0x20, 0xf0, //             A00E BRA $A000
];

/** A pack of `kind` running ROMLESS_MAIN, claiming the program image CRC `romCrc` and the version `version`. */
export function romlessPack(kind: MappyKind, romCrc = 0x1234, version: MappyVersion = 'namco'): MappyPack {
  const main = new Uint8Array(0x6000), sub = new Uint8Array(0x1000);
  main.set(ROMLESS_MAIN);
  main.set([0xa0, 0x00], 0x5ffe);               // reset vector
  sub.set([0x20, 0xfe]);                        // F000 BRA $F000
  sub.set([0xf0, 0x00], 0xffe);
  return {
    kind, game: kind, version, versions: false, roms: { main, sub },
    video: {
      chars: new Uint8Array(0x1000), sprites: new Uint8Array(0x2000), palette: new Uint8Array(32),
      charLookup: new Uint8Array(256), spriteLookup: new Uint8Array(256),
    },
    waves: new Uint8Array(256), font: kind, romCrc,
  };
}
