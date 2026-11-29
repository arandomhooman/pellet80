// ROM-free unit tests for ZIP unpacker (STORED + DEFLATE + corrupt resilience + merged >512-entry ZIPs),
// CRC32, MAME PROM/tile/sprite hardware decoders, and chip-pool management. Zero copyrighted ROMs.
import { crc32, unzip } from '../src/mspac/zip.ts';
import {
  applySpeedupPatch, decodePromPalette, decodeSprites5f, decodeTiles5e, decodeWaves1m,
  decryptPacPlus, hasAnyGameChips, importRomBuffers, isGameReady, missingChips, CHIP_SPECS, type ChipPool,
} from '../src/mspac/romset.ts';
import { removeGameRoms, clearAllRoms } from '../src/mspac/romstore.ts';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
const eq = (a: unknown, b: unknown, msg: string) => check(a === b, `${msg}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);

async function deflateRaw(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate-raw');
  const w = cs.writable.getWriter();
  const copy = new Uint8Array(input.byteLength); copy.set(input);
  const done = w.write(copy).then(() => w.close());
  const r = cs.readable.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done: d, value } = await r.read();
    if (d) break;
    parts.push(value); total += value.byteLength;
  }
  await done;
  const out = new Uint8Array(total);
  let o = 0; for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}

async function makeZip(entries: { name: string; data: Uint8Array; compress?: boolean }[]): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBytes = enc.encode(e.name);
    const method = e.compress ? 8 : 0;
    const comp = e.compress ? await deflateRaw(e.data) : e.data;
    const crc = crc32(e.data);
    const lh = new Uint8Array(30 + nameBytes.length + comp.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, comp.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    lh.set(comp, 30 + nameBytes.length);
    locals.push(lh);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, comp.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    centrals.push(ch);
    offset += lh.length;
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + eocd.length);
  let p = 0;
  for (const b of locals) { out.set(b, p); p += b.length; }
  for (const b of centrals) { out.set(b, p); p += b.length; }
  out.set(eocd, p);
  return out;
}

// 1. CRC32 standard test vector ("123456789" -> 0xCBF43926)
eq(crc32(new TextEncoder().encode('123456789')), 0xcbf43926, 'CRC32 IEEE standard vector');

// 2. ZIP unpacker: STORED + DEFLATE + directory skipping + >512 entries + corrupt sibling isolation
{
  const a = new TextEncoder().encode('hello-stored');
  const b = new Uint8Array(4096);
  for (let i = 0; i < b.length; i++) b[i] = (i * 37) & 0xff;
  const z = await makeZip([
    { name: 'dir/', data: new Uint8Array(0) },
    { name: 'dir/a.bin', data: a, compress: false },
    { name: 'dir/b.bin', data: b, compress: true },
  ]);
  const out = await unzip(z);
  eq(out.length, 2, 'unzip extracts 2 files and skips dir/');
  eq(crc32(out[0].data), crc32(a), 'STORED entry intact');
  eq(crc32(out[1].data), crc32(b), 'DEFLATE entry intact');

  // Corrupt DEFLATE sibling must not reject the whole archive
  const mixed = await makeZip([
    { name: 'corrupt.bin', data: new Uint8Array(2048).fill(0x55), compress: true },
    { name: 'good.bin', data: b, compress: true },
  ]);
  mixed[42] ^= 0xff; mixed[43] ^= 0xff; mixed[44] ^= 0xff;
  const outMixed = await unzip(mixed);
  eq(outMixed.length, 1, 'corrupt DEFLATE entry isolated; sibling still extracted');
  eq(outMixed[0].name, 'good.bin', 'good sibling preserved');
  eq(crc32(outMixed[0].data), crc32(b), 'good sibling bytes exact');

  // >512 entries (merged MAME archive style)
  const many: { name: string; data: Uint8Array; compress?: boolean }[] = [];
  for (let i = 0; i < 600; i++) many.push({ name: `e_${i}.bin`, data: new Uint8Array(32), compress: false });
  many.push({ name: 'target.rom', data: b, compress: true });
  const big = await makeZip(many);
  const filtered = await unzip(big, new Set([4096]));
  eq(filtered.length, 1, 'size-filtered >512-entry ZIP extracts matching entry');
  eq(crc32(filtered[0].data), crc32(b), 'size-filtered entry exact');
}

// 3. Hardware PROM & GFX decoders on synthetic resistor-weighted / bitplane inputs
{
  // Color PROM: entry 0 = black (0x00), entry 1 = full white (0xFF -> R=255, G=255, B=255)
  const p7f = new Uint8Array(32);
  p7f[0] = 0x00; p7f[1] = 0xff; p7f[2] = 0x07; // red only: 0x21 + 0x47 + 0x97 = 0xff
  const p4a = new Uint8Array(256);
  p4a[0] = 0; p4a[1] = 1; p4a[2] = 2; p4a[3] = 1;
  const { palette, lookup } = decodePromPalette(p7f, p4a);
  eq(Object.keys(palette).length, 32, '32 palette sets decoded');
  eq(palette[0][0], '#000000', 'PROM 0x00 -> black');
  eq(palette[0][1], '#FFFFFF', 'PROM 0xFF -> white');
  eq(palette[0][2], '#FF0000', 'PROM 0x07 -> red');
  eq(Object.keys(lookup).length, 32, '32 x 4-color lookup entries');
  eq(lookup[0].join(','), '0,1,2,1', 'lookup row 0 exact');

  // Sound PROM 82s126.1m: 8 waveforms x 32 4-bit samples
  const p1m = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p1m[i] = i & 0x0f;
  const waves = decodeWaves1m(p1m);
  eq(waves.length, 8, '8 waveforms decoded');
  eq(waves[0].length, 32, '32 samples per waveform');
  eq(waves[3][15], 15, '4-bit mask preserved');

  // Tile 5e (256 x 8x8) & Sprite 5f (64 x 16x16) decoders
  const tiles = decodeTiles5e(new Uint8Array(4096));
  eq(Object.keys(tiles).length, 256, '256 tiles decoded');
  eq(tiles['0'].length, 8, 'tile height 8');
  eq(tiles['0'][0], '........', 'zero ROM -> blank tile');

  const sprites = decodeSprites5f(new Uint8Array(4096));
  eq(Object.keys(sprites).length, 64, '64 sprites decoded');
  eq(sprites['0'].length, 16, 'sprite height 16');
  eq(sprites['0'][0], '................', 'zero ROM -> blank sprite');
}

// 4. Chip pool status, removeGameRoms, clearAllRoms, and bad-file error reporting
{
  const pool: ChipPool = {};
  check(!isGameReady('pacman', pool) && !isGameReady('mspac', pool), 'empty pool -> neither ready');
  eq(missingChips('pacman', pool).length, 9, 'pacman requires 9 chips');
  eq(missingChips('mspac', pool).length, 12, 'mspac requires 12 chips');

  // Populate synthetic placeholders directly to test 3-game shared-chip bookkeeping
  for (const spec of CHIP_SPECS) pool[spec.id] = new Uint8Array(spec.size);
  check(isGameReady('pacman', pool) && isGameReady('mspac', pool) && isGameReady('pacplus', pool), 'full pool -> all 3 games ready');
  await removeGameRoms('pacman', pool);
  check(!isGameReady('pacman', pool) && isGameReady('mspac', pool) && isGameReady('pacplus', pool), 'removing pacman keeps mspac & pacplus ready');
  await removeGameRoms('mspac', pool);
  check(!isGameReady('mspac', pool) && isGameReady('pacplus', pool) && !!pool.prom1m && !pool['6e'], 'removing mspac keeps pacplus & shared 82s126.1m');
  await removeGameRoms('pacplus', pool);
  eq(CHIP_SPECS.filter((s) => !!pool[s.id]).length, 0, 'removing last game clears shared chips');
  await clearAllRoms(pool);

  // 5. Synthetic applySpeedupPatch & decryptPacPlus bijectivity
  const synth = new Uint8Array(0xa000);
  synth.set([0x21, 0x9d, 0x4d, 0x3e, 0xff, 0xbe, 0xca, 0x11, 0x18], 0x1806);
  synth.set([0x21, 0x9d, 0x4d, 0x3e, 0xff, 0xbe, 0xca, 0x11, 0x18], 0x9806);
  check(applySpeedupPatch(synth, true), 'applySpeedupPatch enables FAST');
  eq(synth[0x180b], 0x01, 'FAST patches 0x180B to 0x01');
  eq(synth[0x1ffd], 0xbd, 'FAST patches 0x1FFD checksum to 0xBD');
  eq(synth[0x980b], 0x01, 'FAST mirrors 0x980B');
  check(applySpeedupPatch(synth, false), 'applySpeedupPatch reverts to ORIGINAL');
  eq(synth[0x180b], 0xbe, 'ORIGINAL restores 0x180B to 0xBE');
  eq(synth[0x1ffd], 0x00, 'ORIGINAL restores 0x1FFD to 0x00');

  // Pac-Man Plus (+0x22 shifted signature at 0x1828, CP (HL) at 0x182D, origFfd = 0xFF -> 0xBC)
  const synthPlus = new Uint8Array(0xa000);
  synthPlus[0x1ffd] = 0xff;
  synthPlus[0x9ffd] = 0xff;
  synthPlus.set([0x21, 0x9d, 0x4d, 0x3e, 0xff, 0xbe, 0xca, 0x33, 0x18], 0x1828);
  synthPlus.set([0x21, 0x9d, 0x4d, 0x3e, 0xff, 0xbe, 0xca, 0x33, 0x18], 0x9828);
  check(applySpeedupPatch(synthPlus, true, 0xff), 'applySpeedupPatch enables FAST on Pac-Man Plus');
  eq(synthPlus[0x182d], 0x01, 'Pac-Man Plus FAST patches 0x182D to 0x01');
  eq(synthPlus[0x1ffd], 0xbc, 'Pac-Man Plus FAST patches 0x1FFD checksum 0xFF -> 0xBC');
  eq(synthPlus[0x982d], 0x01, 'Pac-Man Plus FAST mirrors 0x982D');
  eq(synthPlus[0x9ffd], 0xbc, 'Pac-Man Plus FAST mirrors 0x9FFD');
  check(applySpeedupPatch(synthPlus, false, 0xff), 'applySpeedupPatch reverts Pac-Man Plus to ORIGINAL');
  eq(synthPlus[0x182d], 0xbe, 'Pac-Man Plus ORIGINAL restores 0x182D to 0xBE');
  eq(synthPlus[0x1ffd], 0xff, 'Pac-Man Plus ORIGINAL restores 0x1FFD to 0xFF');

  for (const addr of [0x0000, 0x0001, 0x0004, 0x0020, 0x0080, 0x0200, 0x0800, 0x0801, 0x1234, 0x3fff]) {
    const seen = new Set<number>();
    for (let v = 0; v < 256; v++) {
      const buf = new Uint8Array(addr + 1);
      buf[addr] = v;
      seen.add(decryptPacPlus(buf)[addr]);
    }
    eq(seen.size, 256, `decryptPacPlus bijective at 0x${addr.toString(16)}`);
  }

  const badRep = await importRomBuffers(pool, [
    { name: 'broken.zip', data: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]) },
    { name: 'not_a_rom.bin', data: new Uint8Array([9, 8, 7, 6]) },
  ]);
  eq(badRep.addedChips.length, 0, 'invalid files add 0 chips');
  eq(badRep.errors.length, 1, 'corrupt zip reported in errors');
  eq(badRep.unmatchedFiles.join(','), 'not_a_rom.bin', 'non-ROM reported in unmatchedFiles');
}

if (fails) { console.error(`romset: ${fails} failure(s)`); process.exit(1); }
console.log('ROMSET OK');
