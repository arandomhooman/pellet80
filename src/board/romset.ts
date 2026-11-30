// Pure MAME ROM matcher & hardware decoder for the Pac-Man / Ms. Pac-Man arcade board (zero copyrighted ROM bytes).
// Matches ROM chips strictly by (size, CRC32) across any number of split or merged MAME ZIP archives, then decodes:
//   - Program views (Pac-Man 64 KB mirror; Ms. Pac-Man aux bit-swap decryption + 40 hardware patches)
//   - Character tiles (5e, 4 KB -> 256 8x8 pen strings) and hardware sprites (5f, 4 KB -> 64 16x16 pen strings)
//   - Color PROMs (82s123.7f 32 B RGB resistor weights + 82s126.4a 256 B lookup)
//   - Sound waveform PROM (82s126.1m 256 B -> 8x32 4-bit waveforms)
import { crc32, unzipDetailed } from './zip.ts';

export type GameKind = 'pacman' | 'mspac' | 'pacplus';
export const ALL_GAMES: readonly GameKind[] = ['pacman', 'mspac', 'pacplus'];

export type ChipId =
  | '6e' | '6f' | '6h' | '6j'
  | 'pac5e' | 'pac5f'
  | 'prom7f' | 'prom4a' | 'prom1m'
  | 'u5' | 'u6' | 'u7'
  | 'ms5e' | 'ms5f'
  | 'p6e' | 'p6f' | 'p6h' | 'p6j'
  | 'p5e' | 'p5f' | 'p7f' | 'p4a';

export interface ChipSpec {
  readonly id: ChipId;
  readonly label: string;
  readonly size: number;
  readonly crc: number;
}

/** Standard MAME parent-set chip table (pacman.zip, mspacman.zip, pacplus.zip). Matched by size + CRC32 regardless of
 *  filename. */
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
];

export const BASE_CHIPS: readonly ChipId[] = ['6e', '6f', '6h', '6j', 'prom7f', 'prom4a', 'prom1m'];
export const PROM_CHIPS: readonly ChipId[] = ['prom7f', 'prom4a', 'prom1m'];
export const CHIP_SIZES: ReadonlySet<number> = new Set(CHIP_SPECS.map((s) => s.size));
export const EXPECTED_VIEW_CRC: Record<GameKind, number> = { pacman: 0x6e8347cf, mspac: 0x6f06848b, pacplus: 0 };
export const GAME_CHIPS: Record<GameKind, readonly ChipId[]> = {
  pacman: [...BASE_CHIPS, 'pac5e', 'pac5f'],
  mspac: [...BASE_CHIPS, 'u5', 'u6', 'u7', 'ms5e', 'ms5f'],
  pacplus: ['p6e', 'p6f', 'p6h', 'p6j', 'p5e', 'p5f', 'p7f', 'p4a', 'prom1m'],
};
export const EXCLUSIVE_CHIPS: Record<GameKind, readonly ChipId[]> = {
  pacman: ['pac5e', 'pac5f'],
  mspac: ['u5', 'u6', 'u7', 'ms5e', 'ms5f'],
  pacplus: ['p6e', 'p6f', 'p6h', 'p6j', 'p5e', 'p5f', 'p7f', 'p4a'],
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

// ---- Color PROMs (82s123.7f + 82s126.4a) -> #RRGGBB palettes + 32x4 lookup indices
const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
export function decodePromPalette(
  prom7f: Uint8Array,
  prom4a: Uint8Array,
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
  for (let code = 0; code < 32; code++) {
    const idx = [0, 1, 2, 3].map((p) => (prom4a[code * 4 + p] ?? 0) & 0x0f);
    lookup[String(code)] = idx;
    palette[String(code)] = idx.map((i) => colors[i]);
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
  for (let n = 0; n < 256; n++) out[String(n)] = decodeGfxGrid(rom5e, 16 * n, 8, 8, TX, TY);
  return out;
}

export function decodeSprites5f(rom5f: Uint8Array): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (let n = 0; n < 64; n++) out[String(n)] = decodeGfxGrid(rom5f, 64 * n, 16, 16, SX, SY);
  return out;
}

/** Sound PROM 82s126.1m (256 B) -> 8 waveforms x 32 four-bit samples. */
export function decodeWaves1m(prom1m: Uint8Array): number[][] {
  const waves: number[][] = [];
  for (let w = 0; w < 8; w++) {
    const row: number[] = [];
    for (let i = 0; i < 32; i++) row.push((prom1m[w * 32 + i] ?? 0) & 0x0f);
    waves.push(row);
  }
  return waves;
}

// ---- Chip pool queries & assembly
export function missingChips(kind: GameKind, pool: ChipPool): ChipSpec[] {
  return GAME_CHIPS[kind].filter((id) => !pool[id]).map((id) => CHIP_SPECS.find((s) => s.id === id)!);
}

export function isGameReady(kind: GameKind, pool: ChipPool): boolean {
  return GAME_CHIPS[kind].every((id) => !!pool[id]);
}

export function hasAnyGameChips(kind: GameKind, pool: ChipPool): boolean {
  return EXCLUSIVE_CHIPS[kind].some((id) => !!pool[id]);
}

/** Assemble a runnable GamePack from a complete ChipPool. Throws if any required chip is missing. */
export function buildGamePack(kind: GameKind, pool: ChipPool): GamePack {
  const miss = missingChips(kind, pool);
  if (miss.length) throw new Error(`Missing ROMs for ${kind}: ${miss.map((m) => m.label).join(', ')}`);
  const waves = decodeWaves1m(pool.prom1m!);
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
  readyBefore: GameKind[];
  readyAfter: GameKind[];
  unmatchedFiles: string[];
  errors: string[];
}

/** Match raw files or ZIP archives against CHIP_SPECS by (size, CRC32) and merge newly discovered chips into `pool`. */
export async function importRomBuffers(
  pool: ChipPool,
  files: readonly { name: string; data: ArrayBuffer | Uint8Array }[],
): Promise<ImportReport> {
  const readyBefore: GameKind[] = ALL_GAMES.filter((k) => isGameReady(k, pool));
  const added = new Set<ChipId>();
  const matched = new Set<ChipId>();
  const unmatchedFiles: string[] = [];
  const errors: string[] = [];

  const matchOne = (data: Uint8Array, crc: number): boolean => {
    const spec = CHIP_SPECS.find((s) => s.size === data.byteLength && s.crc === crc);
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
        let hits = 0;
        for (const e of res.entries) if (matchOne(e.data, e.crc)) hits++;
        if (hits === 0) {
          if (res.encryptedCount > 0) errors.push(`${f.name}: encrypted ZIP not supported`);
          else if (res.corruptCount > 0) errors.push(`${f.name}: corrupt ZIP entry`);
          else unmatchedFiles.push(f.name);
        }
      } catch (err) {
        errors.push(`${f.name}: ${err instanceof Error ? err.message : 'could not read ZIP'}`);
      }
    } else if (!matchOne(bytes, crc32(bytes))) {
      unmatchedFiles.push(f.name);
    }
  }

  const readyAfter: GameKind[] = ALL_GAMES.filter((k) => isGameReady(k, pool));
  return { addedChips: [...added], matchedChips: [...matched], readyBefore, readyAfter, unmatchedFiles, errors };
}
