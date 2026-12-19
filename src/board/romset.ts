// Pure MAME ROM matcher (zero copyrighted ROM bytes): the chip table of every game, matched strictly by (size, CRC32)
// across any number of split or merged MAME ZIP archives, which chips each game needs, and the chip pool queries the
// picker and MANAGE ROMS use. Then the Pac-Man / Ms. Pac-Man board's decoders:
//   - Program views (Pac-Man 64 KB mirror; Ms. Pac-Man aux bit-swap decryption + 40 hardware patches)
//   - Character tiles (5e, 4 KB -> 256 8x8 pen strings) and hardware sprites (5f, 4 KB -> 64 16x16 pen strings)
//   - Color PROMs (82s123.7f 32 B RGB resistor weights + 82s126.4a 256 B lookup)
//   - Sound waveform PROM (82s126.1m 256 B -> 8x32 4-bit waveforms)
// The Super Pac-Man board's games assemble their chips in src/mappy/romset.ts.
import { ALL_GAMES, type GameKind } from '../machine.ts';
import { crc32, unzipDetailed } from './zip.ts';

export type ChipId =
  | 'jr8d' | 'jr8e' | 'jr8h' | 'jr8j' | 'jr8k' | 'jr2c' | 'jr2e' | 'jr9e' | 'jr9f' | 'jr9p'
  | '6e' | '6f' | '6h' | '6j'
  | 'pac5e' | 'pac5f'
  | 'prom7f' | 'prom4a' | 'prom1m'
  | 'u5' | 'u6' | 'u7'
  | 'ms5e' | 'ms5f'
  | 'p6e' | 'p6f' | 'p6h' | 'p6j'
  | 'p5e' | 'p5f' | 'p7f' | 'p4a'
  | 'sp1c' | 'sp1b' | 'sp1k' | 'sp3c' | 'sp3f' | 'sp4c' | 'sp4e' | 'sp3l' | 'sp3m'
  | 'spm1c' | 'spm1b' | 'spm3c'
  | 'pp1d' | 'pp1c' | 'pp1b' | 'pp1k' | 'pp3c' | 'pp3f' | 'pp4c' | 'pp4e' | 'pp3l' | 'pp3m';

/** The games on the Pac-Man board. */
export type PacGameKind = Extract<GameKind, 'pacman' | 'mspac' | 'pacplus' | 'jrpacman'>;

export interface ChipSpec {
  readonly id: ChipId;
  readonly label: string;
  readonly size: number;
  readonly crc: number;
}

/** Standard MAME chip table of the seven sets the app imports (pacman.zip, mspacman.zip, pacplus.zip, jrpacman.zip, superpac.zip,
 *  superpacm.zip, pacnpal.zip). Matched by size + CRC32 regardless of filename. */
export const CHIP_SPECS: readonly ChipSpec[] = [
  { id: '6e', label: 'pacman.6e', size: 4096, crc: 0xc1e6ab10 },
  { id: '6f', label: 'pacman.6f', size: 4096, crc: 0x1a6fb2d4 },
  { id: '6h', label: 'pacman.6h', size: 4096, crc: 0xbcdd1beb },
  { id: '6j', label: 'pacman.6j', size: 4096, crc: 0x817d94e3 },
  { id: 'pac5e', label: 'pacman.5e', size: 4096, crc: 0x0c944964 },
  { id: 'pac5f', label: 'pacman.5f', size: 4096, crc: 0x958fedf9 },
  { id: 'prom7f', label: '82s123.7f', size: 32, crc: 0x2fc650bd },
  { id: 'prom4a', label: '82s126.4a', size: 256, crc: 0x3eb3a8e4 },
  { id: 'prom1m', label: '82s126.1m', size: 256, crc: 0xa9cc86bf },
  { id: 'u5', label: 'u5', size: 2048, crc: 0xf45fbbcd },
  { id: 'u6', label: 'u6', size: 4096, crc: 0xa90e7000 },
  { id: 'u7', label: 'u7', size: 4096, crc: 0xc82cd714 },
  { id: 'ms5e', label: '5e (Ms.)', size: 4096, crc: 0x5c281d01 },
  { id: 'ms5f', label: '5f (Ms.)', size: 4096, crc: 0x615af909 },
  { id: 'p6e', label: 'pacplus.6e', size: 4096, crc: 0xd611ef68 },
  { id: 'p6f', label: 'pacplus.6f', size: 4096, crc: 0xc7207556 },
  { id: 'p6h', label: 'pacplus.6h', size: 4096, crc: 0xae379430 },
  { id: 'p6j', label: 'pacplus.6j', size: 4096, crc: 0x5a6dff7b },
  { id: 'p5e', label: 'pacplus.5e', size: 4096, crc: 0x022c35da },
  { id: 'p5f', label: 'pacplus.5f', size: 4096, crc: 0x4de65cdd },
  { id: 'p7f', label: 'pacplus.7f', size: 32, crc: 0x063dd53a },
  { id: 'p4a', label: 'pacplus.4a', size: 256, crc: 0xe271a166 },
  // Jr. Pac-Man (11/9/83). Sound PROM 7P is identical to 1M. Timing PROM 5S isn't sampled.
  { id: 'jr8d', label: 'jr.pac-man_8d_11-9-83.8d', size: 8192, crc: 0xe3fa972e },
  { id: 'jr8e', label: 'jr.pac-man_8e_11-9-83.8e', size: 8192, crc: 0xec889e94 },
  { id: 'jr8h', label: 'jr.pac-man_8h_11-9-83.8h', size: 8192, crc: 0x35f1fc6e },
  { id: 'jr8j', label: 'jr.pac-man_8j_11-9-83.8j', size: 8192, crc: 0x9737099e },
  { id: 'jr8k', label: 'jr.pac-man_8k_11-9-83.8k', size: 8192, crc: 0x5252dd97 },
  { id: 'jr2c', label: 'jr.pac-man_2c_11-9-83.2c', size: 8192, crc: 0x0527ff9b },
  { id: 'jr2e', label: 'jr.pac-man_2e_11-9-83.2e', size: 8192, crc: 0x73477193 },
  { id: 'jr9e', label: 'a290-27axv-bxhd.9e', size: 256, crc: 0x029d35c4 },
  { id: 'jr9f', label: 'a290-27axv-cxhd.9f', size: 256, crc: 0xeee34a79 },
  { id: 'jr9p', label: 'a290-27axv-axhd.9p', size: 256, crc: 0x9f6ea9d8 },
  // The Super Pac-Man board (MAME -listxml superpac, superpacm, pacnpal): superpac.zip, superpacm.zip (a split clone
  // holds only its first three chips here; it takes the rest from superpac.zip) and pacnpal.zip.
  { id: 'sp1c', label: 'sp1-2.1c', size: 8192, crc: 0x4bb33d9c },
  { id: 'sp1b', label: 'sp1-1.1b', size: 8192, crc: 0x846fbb4a },
  { id: 'sp1k', label: 'spc-3.1k', size: 4096, crc: 0x04445ddb },
  { id: 'sp3c', label: 'sp1-6.3c', size: 4096, crc: 0x91c5935c },
  { id: 'sp3f', label: 'spv-2.3f', size: 8192, crc: 0x670a42f2 },
  { id: 'sp4c', label: 'superpac.4c', size: 32, crc: 0x9ce22c46 },
  { id: 'sp4e', label: 'superpac.4e', size: 256, crc: 0x1253c5c1 },
  { id: 'sp3l', label: 'superpac.3l', size: 256, crc: 0xd4d7026f },
  { id: 'sp3m', label: 'superpac.3m', size: 256, crc: 0xad43688f },
  { id: 'spm1c', label: 'spc-2.1c', size: 8192, crc: 0x1a38c30e },
  { id: 'spm1b', label: 'spc-1.1b', size: 8192, crc: 0x730e95a9 },
  { id: 'spm3c', label: 'spv-1.3c', size: 4096, crc: 0x78337e74 },
  { id: 'pp1d', label: 'pap1-3b.1d', size: 8192, crc: 0xed64a565 },
  { id: 'pp1c', label: 'pap1-2b.1c', size: 8192, crc: 0x15308bcf },
  { id: 'pp1b', label: 'pap3-1.1b', size: 8192, crc: 0x3cac401c },
  { id: 'pp1k', label: 'pap1-4.1k', size: 4096, crc: 0x330e20de },
  { id: 'pp3c', label: 'pap1-6.3c', size: 4096, crc: 0xa36b96cb },
  { id: 'pp3f', label: 'pap1-5.3f', size: 8192, crc: 0xfb6f56e3 },
  { id: 'pp4c', label: 'pap1-6.4c', size: 32, crc: 0x52634b41 },
  { id: 'pp4e', label: 'pap1-5.4e', size: 256, crc: 0xac46203c },
  { id: 'pp3l', label: 'pap1-4.3l', size: 256, crc: 0x686bde84 },
  { id: 'pp3m', label: 'pap1-3.3m', size: 256, crc: 0x94782db5 },
];

/** Chips of MAME sets the app does not run (Pac & Pal's clones pacnpal2 and pacnchmp: nobody could test them), by the
 *  set's zip name. Only their own chips: the ones they share with pacnpal are pacnpal's. A zip holding one of these is
 *  that version's, whatever else it holds, unless it also holds the whole pacnpal set (a merged pacnpal.zip carries
 *  its clones' chips): the import takes none of its chips and says which set to use instead. A loose file that is
 *  one of these is named the same way. */
export const UNSUPPORTED_CHIPS: readonly { set: string; size: number; crc: number }[] = [
  { set: 'pacnpal2.zip', size: 8192, crc: 0xd7ec2719 },
  { set: 'pacnpal2.zip', size: 8192, crc: 0x0245396e },
  { set: 'pacnpal2.zip', size: 8192, crc: 0x7f046b58 },
  { set: 'pacnchmp.zip', size: 8192, crc: 0x20a07d3d },
  { set: 'pacnchmp.zip', size: 8192, crc: 0x505bae56 },
  { set: 'pacnchmp.zip', size: 4096, crc: 0x93d15c30 },
  { set: 'pacnchmp.zip', size: 8192, crc: 0x39f44aa4 },
  { set: 'pacnchmp.zip', size: 32, crc: 0x18c3db79 },
  { set: 'pacnchmp.zip', size: 256, crc: 0x875b49bb },
  { set: 'pacnchmp.zip', size: 256, crc: 0x23701566 },
];

export const BASE_CHIPS: readonly ChipId[] = ['6e', '6f', '6h', '6j', 'prom7f', 'prom4a', 'prom1m'];
export const PROM_CHIPS: readonly ChipId[] = ['prom7f', 'prom4a', 'prom1m'];
export const CHIP_SIZES: ReadonlySet<number> = new Set(CHIP_SPECS.map((s) => s.size));
export const EXPECTED_VIEW_CRC: Record<PacGameKind, number> = {
  pacman: 0x6e8347cf, mspac: 0x6f06848b, pacplus: 0, jrpacman: 0x6a54e326,
};
const JR_CHIPS: readonly ChipId[] = ['jr8d', 'jr8e', 'jr8h', 'jr8j', 'jr8k', 'jr2c', 'jr2e', 'jr9e', 'jr9f', 'jr9p'];

/** Super Pac-Man's chips shared by its Namco and Midway versions (superpac.zip's; superpacm.zip lacks them). */
export const SUPERPAC_SHARED: readonly ChipId[] = ['sp1k', 'sp3f', 'sp4c', 'sp4e', 'sp3l', 'sp3m'];
/** Super Pac-Man's Namco program and characters, and the Midway ones (superpacm.zip's own chips). */
export const SUPERPAC_NAMCO: readonly ChipId[] = ['sp1c', 'sp1b', 'sp3c'];
export const SUPERPAC_MIDWAY: readonly ChipId[] = ['spm1c', 'spm1b', 'spm3c'];

/** The complete chip sets each game runs from, in order of preference: the game is ready when one of them is
 *  complete. Super Pac-Man runs either its Namco set or its Midway one; every other game has one set. */
export const GAME_SETS: Record<GameKind, readonly (readonly ChipId[])[]> = {
  jrpacman: [[...JR_CHIPS, 'prom1m']],
  pacman: [[...BASE_CHIPS, 'pac5e', 'pac5f']],
  mspac: [[...BASE_CHIPS, 'u5', 'u6', 'u7', 'ms5e', 'ms5f']],
  pacplus: [['p6e', 'p6f', 'p6h', 'p6j', 'p5e', 'p5f', 'p7f', 'p4a', 'prom1m']],
  superpac: [[...SUPERPAC_NAMCO, ...SUPERPAC_SHARED], [...SUPERPAC_MIDWAY, ...SUPERPAC_SHARED]],
  pacnpal: [['pp1d', 'pp1c', 'pp1b', 'pp1k', 'pp3c', 'pp3f', 'pp4c', 'pp4e', 'pp3l', 'pp3m']],
};
/** Every chip a game can use, in any of its sets (REMOVE drops these, apart from those another game needs). */
const allChips = (kind: GameKind): readonly ChipId[] => [...new Set(GAME_SETS[kind].flat())];
export const GAME_CHIPS: Record<GameKind, readonly ChipId[]> = {
  jrpacman: allChips('jrpacman'),
  pacman: allChips('pacman'),
  mspac: allChips('mspac'),
  pacplus: allChips('pacplus'),
  superpac: allChips('superpac'),
  pacnpal: allChips('pacnpal'),
};
export const EXCLUSIVE_CHIPS: Record<GameKind, readonly ChipId[]> = {
  jrpacman: JR_CHIPS,
  pacman: ['pac5e', 'pac5f'],
  mspac: ['u5', 'u6', 'u7', 'ms5e', 'ms5f'],
  pacplus: ['p6e', 'p6f', 'p6h', 'p6j', 'p5e', 'p5f', 'p7f', 'p4a'],
  superpac: GAME_CHIPS.superpac,
  pacnpal: GAME_CHIPS.pacnpal,
};

export type ChipPool = Partial<Record<ChipId, Uint8Array>>;

export interface GfxPack {
  tiles: Record<string, string[]>;
  sprites: Record<string, string[]>;
  palette: Record<string, string[]>;
  lookup: Record<string, number[]>;
}

export interface RomViews {
  pac: Uint8Array;
  ms: Uint8Array;
}

export interface GamePack {
  kind: GameKind;
  views: RomViews;
  romCrc: number;
  gfx: GfxPack;
  waves: number[][];
}

// ---- Ms. Pac-Man auxiliary board hardware decryption & patch table (MAME init_mspacman / mspacman_install_patches)
const D_BITS = [0, 4, 5, 7, 6, 3, 2, 1];
const A_U7 = [11, 3, 7, 9, 10, 8, 6, 5, 4, 2, 1, 0];
const A_U5 = [8, 7, 5, 9, 10, 6, 3, 4, 2, 1, 0];
const A_U6 = [3, 7, 9, 10, 8, 6, 5, 4, 2, 1, 0];
const MS_PATCHES: readonly [number, number][] = [
  [0x0410, 0x8008], [0x08e0, 0x81d8], [0x0a30, 0x8118], [0x0bd0, 0x80d8], [0x0c20, 0x8120],
  [0x0e58, 0x8168], [0x0ea8, 0x8198], [0x1000, 0x8020], [0x1008, 0x8010], [0x1288, 0x8098],
  [0x1348, 0x8048], [0x1688, 0x8088], [0x16b0, 0x8188], [0x16d8, 0x80c8], [0x16f8, 0x81c8],
  [0x19a8, 0x80a8], [0x19b8, 0x81a8], [0x2060, 0x8148], [0x2108, 0x8018], [0x21a0, 0x81a0],
  [0x2298, 0x80a0], [0x23e0, 0x80e8], [0x2418, 0x8000], [0x2448, 0x8058], [0x2470, 0x8140],
  [0x2488, 0x8080], [0x24b0, 0x8180], [0x24d8, 0x80c0], [0x24f8, 0x81c0], [0x2748, 0x8050],
  [0x2780, 0x8090], [0x27b8, 0x8190], [0x2800, 0x8028], [0x2b20, 0x8100], [0x2b30, 0x8110],
  [0x2bf0, 0x81d0], [0x2cc0, 0x80d0], [0x2cd8, 0x80e0], [0x2cf0, 0x81e0], [0x2d60, 0x8160],
];

function bitswap(v: number, bits: readonly number[]): number {
  let r = 0;
  for (let k = 0; k < bits.length; k++) r |= ((v >> bits[k]) & 1) << (bits.length - 1 - k);
  return r;
}

function decryptBlock(src: Uint8Array, abits: readonly number[]): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = bitswap(src[bitswap(i, abits)], D_BITS);
  return out;
}

/** Build the 64 KB Pac-Man CPU view (latch clear: 16 KB mirrored at 0x8000). */
export function buildPacView(r6e: Uint8Array, r6f: Uint8Array, r6h: Uint8Array, r6j: Uint8Array): Uint8Array {
  const v = new Uint8Array(0x10000);
  v.set(r6e, 0x0000);
  v.set(r6f, 0x1000);
  v.set(r6h, 0x2000);
  v.set(r6j, 0x3000);
  v.set(v.subarray(0, 0x4000), 0x8000);
  return v;
}

/** Build the 64 KB Ms. Pac-Man latch-set CPU view from Pac-Man's 16 KB base + encrypted Midway u5/u6/u7. */
export function buildMsView(pacView: Uint8Array, u5: Uint8Array, u6: Uint8Array, u7: Uint8Array): Uint8Array {
  const u5d = decryptBlock(u5, A_U5);
  const u6lo = decryptBlock(u6.subarray(0, 0x800), A_U6);
  const u6hi = decryptBlock(u6.subarray(0x800, 0x1000), A_U6);
  const u7d = decryptBlock(u7, A_U7);
  const m = new Uint8Array(0x10000);
  m.set(pacView.subarray(0x0000, 0x3000), 0x0000);
  m.set(u7d, 0x3000);
  m.set(u5d, 0x8000);
  m.set(u6hi, 0x8800);
  m.set(u6lo, 0x9000);
  m.set(pacView.subarray(0x1800, 0x2000), 0x9800);
  m.set(pacView.subarray(0x2000, 0x4000), 0xa000);
  for (const [t, s] of MS_PATCHES) m.set(m.subarray(s, s + 8), t);
  return m;
}

// ---- Pac-Man Plus ROM decryption (MAME pacman.cpp init_pacplus / pacplus_decrypt)
const PACPLUS_SWAP_XOR = [
  [7, 6, 5, 4, 3, 2, 1, 0, 0x00],
  [7, 6, 5, 4, 3, 2, 1, 0, 0x28],
  [6, 1, 3, 2, 5, 7, 0, 4, 0x96],
  [6, 1, 5, 2, 3, 7, 0, 4, 0xbe],
  [0, 3, 7, 6, 4, 2, 1, 5, 0xd5],
  [0, 3, 4, 6, 7, 2, 1, 5, 0xdd],
] as const;
const PACPLUS_PICK = [
  0, 2, 4, 2, 4, 0, 4, 2, 2, 0, 2, 2, 4, 0, 4, 2,
  2, 2, 4, 0, 4, 2, 4, 0, 0, 4, 0, 4, 4, 2, 4, 2,
] as const;
const PACPLUS_ADDR_BITS = [9, 7, 5, 2, 0] as const;

export function decryptPacPlus(raw: Uint8Array): Uint8Array {
  const out = new Uint8Array(raw.length);
  for (let addr = 0; addr < raw.length; addr++) {
    let method = PACPLUS_PICK[bitswap(addr, PACPLUS_ADDR_BITS)];
    method ^= (addr >> 11) & 1;
    const tbl = PACPLUS_SWAP_XOR[method];
    let v = 0;
    const e = raw[addr];
    for (let k = 0; k < 8; k++) v |= ((e >> tbl[k]) & 1) << (7 - k);
    out[addr] = (v ^ tbl[8]) & 0xff;
  }
  return out;
}

/** Build the 64 KB Pac-Man Plus CPU view (16 KB decrypted ROM mirrored at 0x8000). */
export function buildPacPlusView(p6e: Uint8Array, p6f: Uint8Array, p6h: Uint8Array, p6j: Uint8Array): Uint8Array {
  const enc = new Uint8Array(0x4000);
  enc.set(p6e, 0x0000);
  enc.set(p6f, 0x1000);
  enc.set(p6h, 0x2000);
  enc.set(p6j, 0x3000);
  const dec = decryptPacPlus(enc);
  const v = new Uint8Array(0x10000);
  v.set(dec, 0x0000);
  v.set(dec, 0x8000);
  return v;
}

const SPEEDUP_SIGS: readonly [base: number, jpLo: number][] = [
  [0x1806, 0x11], // Pac-Man & Ms. Pac-Man (CP (HL) at 0x180B, JP Z,0x1811)
  [0x1828, 0x33], // Pac-Man Plus (+0x22 shift: CP (HL) at 0x182D, JP Z,0x1833)
];

function matchSpeedupSig(view: Uint8Array, base: number, jpLo: number): boolean {
  return (
    view[base] === 0x21 && view[base + 1] === 0x9d && view[base + 2] === 0x4d &&
    view[base + 3] === 0x3e && view[base + 4] === 0xff &&
    (view[base + 5] === 0xbe || view[base + 5] === 0x01) &&
    view[base + 6] === 0xca && view[base + 7] === jpLo && view[base + 8] === 0x18
  );
}

/** Apply or revert the authentic 1980s `pacfast.6f` (CRC 0x720dc3ee) speedup chip patch in-place.
 *  Supports both Pac-Man / Ms. Pac-Man (0x1806 / 0x180B) and Pac-Man Plus (0x1828 / 0x182D) move-step signatures,
 *  keeping the 8-bit 6F ROM self-test checksum exact via 0x1FFD (`origFfd` <-> `(origFfd + 0xBD) & 0xFF`). */
export function applySpeedupPatch(view: Uint8Array, fast: boolean, origFfd = 0x00): boolean {
  if (view.length < 0x2000) return false;
  const hit = SPEEDUP_SIGS.find(([base, jpLo]) => matchSpeedupSig(view, base, jpLo));
  if (!hit) return false;
  const [base, jpLo] = hit;
  const b = fast ? 0x01 : 0xbe;
  const c = fast ? (origFfd + 0xbd) & 0xff : origFfd & 0xff;
  view[base + 5] = b;
  view[0x1ffd] = c;
  if (view.length >= 0xa000 && matchSpeedupSig(view, base + 0x8000, jpLo)) {
    view[base + 0x8005] = b;
    view[0x9ffd] = c;
  }
  return true;
}

// Jr. Pac-Man PAL corrections, expressed as [address, byte count, XOR].
// Adapted from David Caldwell's table in MAME jrpacman.cpp (see THIRD_PARTY_NOTICES.md).
const JR_PAL = [
  [0x00c1, 2, 128], [0x00c7, 6, 128], [0x00d0, 2, 128], [0x00db, 4, 128], [0x9a47, 1, 128],
  [0x9a4a, 1, 128], [0x9a54, 2, 128], [0x9a5f, 1, 128], [0x9b0f, 14, 4], [0x9b1f, 4, 4],
  [0x9b41, 1, 128], [0x9b44, 1, 128], [0x9b47, 2, 128], [0x9b52, 2, 128], [0x9b5d, 2, 128],
  [0x9be2, 1, 4], [0x9be3, 1, 1], [0x9be5, 2, 5], [0x9be8, 3, 4], [0x9beb, 3, 1],
  [0x9bf0, 1, 4], [0x9bf1, 3, 1], [0x9bf7, 3, 4], [0x9bfa, 1, 1], [0x9c29, 120, 1],
  [0x9ca1, 1, 4], [0x9ca2, 1, 5], [0x9ca4, 1, 1], [0x9ca5, 1, 4], [0x9ca8, 1, 1],
  [0x9ca9, 1, 4], [0x9cac, 1, 1], [0x9cad, 1, 4], [0x9cb0, 1, 1], [0x9cb1, 1, 4],
  [0x9cb2, 1, 5], [0x9cb4, 1, 1], [0x9cb5, 1, 4], [0x9cb8, 1, 1], [0x9cb9, 1, 4],
  [0x9cbc, 1, 1], [0x9cbd, 1, 4], [0x9cbe, 1, 5], [0x9cc0, 432, 1], [0x9e71, 2, 1],
  [0x9f20, 49, 1], [0x9fad, 5, 1],
] as const;

export function buildJrView(pool: ChipPool): Uint8Array {
  const view = new Uint8Array(0x10000);
  view.set(pool.jr8d!, 0);
  view.set(pool.jr8e!, 0x2000);
  view.set(pool.jr8h!, 0x8000);
  view.set(pool.jr8j!, 0xa000);
  view.set(pool.jr8k!, 0xc000);
  for (const [start, size, mask] of JR_PAL) {
    for (let i = start; i < start + size; i++) view[i] ^= mask;
  }
  return view;
}

// ---- Color PROMs (82s123.7f + 82s126.4a) -> RGB palettes and lookup indices
const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
export function decodePromPalette(
  prom7f: Uint8Array,
  prom4a: Uint8Array,
  banks = 1,
): { palette: Record<string, string[]>; lookup: Record<string, number[]> } {
  const colors: string[] = [];
  for (let i = 0; i < 32; i++) {
    const b = prom7f[i] ?? 0;
    const r = 0x21 * (b & 1) + 0x47 * ((b >> 1) & 1) + 0x97 * ((b >> 2) & 1);
    const g = 0x21 * ((b >> 3) & 1) + 0x47 * ((b >> 4) & 1) + 0x97 * ((b >> 5) & 1);
    const bl = 0x51 * ((b >> 6) & 1) + 0xae * ((b >> 7) & 1);
    colors.push(`#${hex2(r)}${hex2(g)}${hex2(bl)}`);
  }
  const palette: Record<string, string[]> = {};
  const lookup: Record<string, number[]> = {};
  for (let code = 0; code < 32 * banks; code++) {
    const idx = [0, 1, 2, 3].map((p) => (prom4a[(code & 63) * 4 + p] ?? 0) & 0x0f);
    lookup[String(code)] = idx;
    palette[String(code)] = idx.map((i) => colors[i | ((code & 64) >> 2)]);
  }
  return { palette, lookup };
}

// ---- Character ROM 5e & Sprite ROM 5f (MAME tilelayout / spritelayout, t_fx portrait orientation)
const TX = [64, 65, 66, 67, 0, 1, 2, 3];
const TY = [0, 8, 16, 24, 32, 40, 48, 56];
const SX = [64, 65, 66, 67, 128, 129, 130, 131, 192, 193, 194, 195, 0, 1, 2, 3];
const SY = [0, 8, 16, 24, 32, 40, 48, 56, 256, 264, 272, 280, 288, 296, 304, 312];
const bitAt = (data: Uint8Array, n: number) => (data[n >> 3] & (0x80 >> (n & 7))) ? 1 : 0;

function decodeGfxGrid(
  data: Uint8Array,
  baseBytes: number,
  w: number,
  h: number,
  xo: readonly number[],
  yo: readonly number[],
): string[] {
  // Decode native layout then apply t_fx (transpose + horizontal flip) to match portrait screen orientation.
  const rows: string[] = [];
  for (let y = 0; y < w; y++) {
    let line = '';
    for (let x = 0; x < h; x++) {
      const nx = y;
      const ny = h - 1 - x;
      const b0 = bitAt(data, baseBytes * 8 + 0 + xo[nx] + yo[ny]);
      const b1 = bitAt(data, baseBytes * 8 + 4 + xo[nx] + yo[ny]);
      const p = (b0 << 1) | b1;
      line += p === 0 ? '.' : String(p);
    }
    rows.push(line);
  }
  return rows;
}

export function decodeTiles5e(rom5e: Uint8Array): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (let n = 0; n < rom5e.length / 16; n++) out[String(n)] = decodeGfxGrid(rom5e, 16 * n, 8, 8, TX, TY);
  return out;
}

export function decodeSprites5f(rom5f: Uint8Array): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (let n = 0; n < rom5f.length / 64; n++) out[String(n)] = decodeGfxGrid(rom5f, 64 * n, 16, 16, SX, SY);
  return out;
}

/** Sound PROM 82s126.1m (256 B) -> 8 waveforms x 32 four-bit samples. The Super Pac-Man board's 15XX has its
 *  waveforms in the same layout (src/mappy/sound.ts: n15xxSetup). */
export function decodeWaves1m(prom1m: ArrayLike<number>): number[][] {
  const waves: number[][] = [];
  for (let w = 0; w < 8; w++) {
    const row: number[] = [];
    for (let i = 0; i < 32; i++) row.push((prom1m[w * 32 + i] ?? 0) & 0x0f);
    waves.push(row);
  }
  return waves;
}

// ---- Chip pool queries & assembly
/** The set of `kind` that is closest to complete in `pool`: the first complete one, else the one with the fewest
 *  chips missing (the first of equals). Its chips are what the game still needs, and what MANAGE ROMS counts. */
export function neededChips(kind: GameKind, pool: ChipPool): readonly ChipId[] {
  let best = GAME_SETS[kind][0], bestMissing = Infinity;
  for (const set of GAME_SETS[kind]) {
    const missing = set.filter((id) => !pool[id]).length;
    if (missing < bestMissing) {
      best = set;
      bestMissing = missing;
    }
  }
  return best;
}

export function missingChips(kind: GameKind, pool: ChipPool): ChipSpec[] {
  return neededChips(kind, pool).filter((id) => !pool[id]).map((id) => CHIP_SPECS.find((s) => s.id === id)!);
}

export function isGameReady(kind: GameKind, pool: ChipPool): boolean {
  return GAME_SETS[kind].some((set) => set.every((id) => !!pool[id]));
}

export function hasAnyGameChips(kind: GameKind, pool: ChipPool): boolean {
  return EXCLUSIVE_CHIPS[kind].some((id) => !!pool[id]);
}

/** Assemble a runnable GamePack of a Pac-Man board game from a complete ChipPool. Throws if any required chip is
 *  missing. */
export function buildGamePack(kind: PacGameKind, pool: ChipPool): GamePack {
  const miss = missingChips(kind, pool);
  if (miss.length) throw new Error(`Missing ROMs for ${kind}: ${miss.map((m) => m.label).join(', ')}`);
  const waves = decodeWaves1m(pool.prom1m!);
  if (kind === 'jrpacman') {
    const pac = buildJrView(pool);
    const rgb = Uint8Array.from({ length: 32 }, (_, i) => (pool.jr9e![i] & 15) | (pool.jr9f![i] << 4));
    return {
      kind, views: { pac, ms: pac }, romCrc: crc32(pac), waves,
      gfx: {
        tiles: decodeTiles5e(pool.jr2c!), sprites: decodeSprites5f(pool.jr2e!),
        ...decodePromPalette(rgb, pool.jr9p!, 4),
      },
    };
  }
  if (kind === 'pacplus') {
    const pac = buildPacPlusView(pool.p6e!, pool.p6f!, pool.p6h!, pool.p6j!);
    const { palette, lookup } = decodePromPalette(pool.p7f!, pool.p4a!);
    return {
      kind,
      views: { pac, ms: pac },
      romCrc: crc32(pac),
      gfx: { tiles: decodeTiles5e(pool.p5e!), sprites: decodeSprites5f(pool.p5f!), palette, lookup },
      waves,
    };
  }
  const pac = buildPacView(pool['6e']!, pool['6f']!, pool['6h']!, pool['6j']!);
  const ms = kind === 'mspac' ? buildMsView(pac, pool.u5!, pool.u6!, pool.u7!) : pac;
  const { palette, lookup } = decodePromPalette(pool.prom7f!, pool.prom4a!);
  const tiles = decodeTiles5e(kind === 'mspac' ? pool.ms5e! : pool.pac5e!);
  const sprites = decodeSprites5f(kind === 'mspac' ? pool.ms5f! : pool.pac5f!);
  return {
    kind,
    views: { pac, ms },
    romCrc: crc32(kind === 'mspac' ? ms : pac),
    gfx: { tiles, sprites, palette, lookup },
    waves,
  };
}

export interface ImportReport {
  addedChips: ChipId[];
  matchedChips: ChipId[];
  readyAfter: GameKind[];
  unmatchedFiles: string[];
  errors: string[];
}

/** Match raw files or ZIP archives against CHIP_SPECS by (size, CRC32) and merge newly discovered chips into `pool`. */
export async function importRomBuffers(
  pool: ChipPool,
  files: readonly { name: string; data: ArrayBuffer | Uint8Array }[],
): Promise<ImportReport> {
  const added = new Set<ChipId>();
  const matched = new Set<ChipId>();
  const unmatchedFiles: string[] = [];
  const errors: string[] = [];

  const specOf = (size: number, crc: number) => CHIP_SPECS.find((s) => s.size === size && s.crc === crc);
  const unsupported = (size: number, crc: number) => UNSUPPORTED_CHIPS.some((u) => u.size === size && u.crc === crc);
  const notSupported = (name: string) => `${name}: this Pac & Pal version is not supported, use pacnpal.zip`;
  const matchOne = (data: Uint8Array, crc: number): boolean => {
    const spec = specOf(data.byteLength, crc);
    if (!spec) return false;
    matched.add(spec.id);
    if (!pool[spec.id]) {
      pool[spec.id] = data;
      added.add(spec.id);
    }
    return true;
  };

  for (const f of files) {
    const bytes = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data);
    // Support both .zip archives (PK\x03\x04) and loose ROM files
    const isZip = bytes.byteLength >= 4 &&
      bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    if (isZip) {
      try {
        const res = await unzipDetailed(bytes, CHIP_SIZES);
        if (res.entries.some((e) => unsupported(e.data.byteLength, e.crc))) {
          const ids = new Set(res.entries.map((e) => specOf(e.data.byteLength, e.crc)?.id));
          if (!GAME_SETS.pacnpal.some((set) => set.every((id) => ids.has(id)))) {
            errors.push(notSupported(f.name));
            continue;
          }
        }
        let hits = 0;
        for (const e of res.entries) if (matchOne(e.data, e.crc)) hits++;
        if (hits === 0) {
          if (res.encryptedCount > 0) errors.push(`${f.name}: encrypted ZIP not supported`);
          else if (res.nestedCount) errors.push(`${f.name}: nested archive. Import the game ZIP inside it`);
          else if (res.unsupportedCount) errors.push(`${f.name}: unsupported compression. Repack as ZIP with Deflate or Store`);
          else if (res.corruptCount > 0) errors.push(`${f.name}: corrupt ZIP entry`);
          else unmatchedFiles.push(f.name);
        } else if (res.unsupportedCount) {
          errors.push(`${f.name}: some entries use unsupported compression. Repack as ZIP with Deflate or Store`);
        }
      } catch (err) {
        errors.push(`${f.name}: ${err instanceof Error ? err.message : 'could not read ZIP'}`);
      }
    } else {
      const crc = crc32(bytes);
      if (matchOne(bytes, crc)) continue;
      const starts = (...signature: number[]) => signature.every((v, i) => bytes[i] === v);
      if (starts(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c) || starts(0x52, 0x61, 0x72, 0x21, 0x1a, 0x07)) {
        errors.push(`${f.name}: extract the 7Z or RAR archive and zip the chip files as a normal ZIP`);
      } else if (unsupported(bytes.byteLength, crc)) errors.push(notSupported(f.name));
      else unmatchedFiles.push(f.name);
    }
  }

  const readyAfter: GameKind[] = ALL_GAMES.filter((k) => isGameReady(k, pool));
  return { addedChips: [...added], matchedChips: [...matched], readyAfter, unmatchedFiles, errors };
}
