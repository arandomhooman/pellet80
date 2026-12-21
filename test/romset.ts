// ROM-free unit tests for ZIP unpacker (STORED + DEFLATE + corrupt resilience + merged >512-entry ZIPs),
// CRC32, MAME PROM/tile/sprite hardware decoders, and chip-pool management. Zero copyrighted ROMs.
import { crc32, unzip, unzipDetailed } from '../src/roms/zip.ts';
import {
  applySpeedupPatch, decodePromPalette, decodeSprites5f, decodeTiles5e, decodeWaves1m,
  decryptPacPlus, importRomBuffers, isGameReady, missingChips, neededChips, BASE_CHIPS, CHIP_SPECS, EXCLUSIVE_CHIPS,
  UNSUPPORTED_CHIPS, buildGamePack, EXPECTED_VIEW_CRC,
  GAME_SETS, SUPERPAC_MIDWAY, SUPERPAC_NAMCO, SUPERPAC_SHARED, type ChipId, type ChipPool,
} from '../src/roms/romset.ts';
import { removeGameRoms, clearAllRoms } from '../src/roms/romstore.ts';
import { ALL_GAMES, GAME_NAMES, type GameKind } from '../src/machine.ts';
import { importStatus, type ImportResult } from '../src/roms/romtext.ts';

declare const process: { exit(c: number): void };
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { fails++; console.error('FAIL', msg); } };
const eq = (a: unknown, b: unknown, msg: string) =>
  check(a === b, `${msg}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);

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

/** `size` bytes, zero but for the last four, whose CRC-32 is `crc`: a stand-in for a chip known only by size and CRC.
 *  The CRC is affine in the data bits, so the four bytes solve a 32 x 32 system over GF(2). */
function forgeCrc(size: number, crc: number): Uint8Array {
  const at = (x: number) => {
    const d = new Uint8Array(size);
    new DataView(d.buffer).setUint32(size - 4, x, true);
    return d;
  };
  const base = crc32(at(0));
  const rows = new Map<number, { v: number; x: number }>(); // by the highest bit of v
  for (let i = 0; i < 32; i++) {
    let v = (crc32(at((1 << i) >>> 0)) ^ base) >>> 0, x = (1 << i) >>> 0;
    while (v) {
      const r = rows.get(31 - Math.clz32(v));
      if (!r) { rows.set(31 - Math.clz32(v), { v, x }); break; }
      v = (v ^ r.v) >>> 0; x = (x ^ r.x) >>> 0;
    }
  }
  let t = (crc ^ base) >>> 0, x = 0;
  while (t) {
    const r = rows.get(31 - Math.clz32(t));
    if (!r) throw new Error('no four bytes give this CRC');
    t = (t ^ r.v) >>> 0; x = (x ^ r.x) >>> 0;
  }
  return at(x);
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

  const problem = async (data: Uint8Array) =>
    (await importRomBuffers({}, [{ name: 'game.zip', data }])).errors.join(' ');
  for (const signature of [[0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 1, 0]]) {
    check((await problem(new Uint8Array(signature))).includes('extract'), 'renamed 7z/RAR gives conversion advice');
  }
  check((await problem(await makeZip([{ name: 'set/GAME.ZIP', data: z }]))).includes('nested'),
    'the directory names a nested ZIP even when its length is not a chip size');
  for (const method of [9, 14, 93]) {
    const unsupported = await makeZip([{ name: 'chip', data: b }]);
    const view = new DataView(unsupported.buffer);
    const directory = view.getUint32(unsupported.length - 6, true);
    view.setUint16(8, method, true);
    view.setUint16(directory + 10, method, true);
    check((await problem(unsupported)).includes('unsupported compression'), `ZIP method ${method} gets repack advice`);
    const extra = await unzipDetailed(unsupported, new Set([b.length + 1]));
    eq(extra.unsupportedCount, 0, `method ${method} on a file no chip has the size of is no reason to repack`);
  }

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

  // An entry that inflates to far more than the directory says (a long run of zeros behind a stated 4,096 bytes, or
  // behind a stated megabyte) is dropped, and its sibling still extracted. The stated size is patched in after the
  // zip is made: bytes 24-27 of the entry's central directory header.
  for (const [stated, real] of [[4096, 8 << 20], [1 << 20, 48 << 20]]) {
    const bomb = await makeZip([
      { name: 'bomb.bin', data: new Uint8Array(real), compress: true },
      { name: 'good.bin', data: b, compress: true },
    ]);
    const bv = new DataView(bomb.buffer);
    let cd = -1;
    for (let i = 0; i + 4 <= bomb.length && cd < 0; i++) if (bv.getUint32(i, true) === 0x02014b50) cd = i;
    bv.setUint32(cd + 24, stated, true);
    const r = await unzipDetailed(bomb);
    eq(r.entries.map((e) => e.name).join(), 'good.bin', `an entry of ${real >> 20} MB stated as ${stated} bytes is dropped, its sibling kept`);
    eq(r.corruptCount, 1, `and counted as damaged (stated ${stated})`);
  }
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
  check(ALL_GAMES.every((k) => isGameReady(k, pool)), 'full pool -> all games ready');
  await removeGameRoms('pacman', pool);
  check(!isGameReady('pacman', pool) && isGameReady('mspac', pool) && isGameReady('pacplus', pool),
    'removing pacman keeps mspac & pacplus ready');
  await removeGameRoms('mspac', pool);
  check(!isGameReady('mspac', pool) && isGameReady('pacplus', pool) && !!pool.prom1m && !pool['6e'],
    'removing mspac keeps pacplus & shared 82s126.1m');
  await removeGameRoms('pacplus', pool);
  check(isGameReady('jrpacman', pool) && !!pool.prom1m, 'removing Plus keeps the Jr. waveform PROM');
  await removeGameRoms('jrpacman', pool);
  eq(CHIP_SPECS.filter((s) => !!pool[s.id]).length, 22,
    'removing the last Pac-Man board game clears its shared chips and keeps the Super Pac-Man board\'s 22');
  await removeGameRoms('pacnpal', pool);
  check(!isGameReady('pacnpal', pool) && isGameReady('superpac', pool), 'removing Pac & Pal keeps Super Pac-Man');

  // Super Pac-Man runs from the Namco program and character chips or the Midway ones, each with the shared chips
  const put = (ids: readonly ChipId[]) => {
    for (const id of ids) pool[id] = new Uint8Array(CHIP_SPECS.find((s) => s.id === id)!.size);
  };
  for (const id of ['spm1c', 'spm1b', 'spm3c'] as const) delete pool[id];
  check(isGameReady('superpac', pool) && missingChips('superpac', pool).length === 0, 'the Namco set alone is complete');
  for (const id of ['sp1c', 'sp1b', 'sp3c'] as const) delete pool[id];
  eq(missingChips('superpac', pool).map((s) => s.id).join(), 'sp1c,sp1b,sp3c', 'with neither: the Namco chips are missing');
  put(['spm1c', 'spm1b', 'spm3c']);
  check(isGameReady('superpac', pool) && missingChips('superpac', pool).length === 0, 'the Midway set alone is complete');
  delete pool.sp3m;
  eq(missingChips('superpac', pool).map((s) => s.id).join(), 'sp3m', 'a shared chip missing: the closest set (Midway) needs it');
  put(['sp1c', 'sp1b', 'sp3c', 'sp3m']);
  for (const id of ['sp1k', 'sp3f', 'sp4c', 'sp4e', 'sp3l', 'sp3m'] as const) delete pool[id];
  eq(neededChips('superpac', pool).join(), 'sp1c,sp1b,sp3c,sp1k,sp3f,sp4c,sp4e,sp3l,sp3m',
    'both program sets, no shared chips: the Namco set comes first');
  await removeGameRoms('superpac', pool);
  eq(CHIP_SPECS.filter((s) => !!pool[s.id]).length, 0, 'removing last game clears shared chips');
  await clearAllRoms(pool);

  // Pac & Pal's versions without a chip set here (pacnpal2, pacnchmp; their own chips by size and CRC). A zip holding
  // any of their own chips is that version's, in every shape MAME sets come in: split (only its own chips) or
  // non-merged (with the chips it shares with pacnpal, which are pacnpal's too). It is named, and none of its chips
  // is taken, the shared ones neither: pacnpal.zip holds them all. A loose chip of theirs is named the same way. A
  // merged pacnpal.zip holds its clones' chips besides the whole pacnpal set, and loads Pac & Pal.
  {
    const asFile = (name: string, size: number, crc: number) => ({ name, data: forgeCrc(size, crc) });
    const own = (set: string) => UNSUPPORTED_CHIPS.filter((u) => u.set === set).map((u, i) => asFile(`${set.replace('.zip', '')}-${i}.bin`, u.size, u.crc));
    const pal = (...labels: string[]) => labels.map((l) => CHIP_SPECS.find((s) => s.label === l)!).map((s) => asFile(s.label, s.size, s.crc));
    const PP2_SHARED = pal('pap1-4.1k', 'pap1-6.3c', 'pap1-5.3f', 'pap1-6.4c', 'pap1-5.4e', 'pap1-4.3l', 'pap1-3.3m');
    const CHMP_SHARED = pal('pap3-1.1b', 'pap1-4.1k', 'pap1-3.3m');
    const PACNPAL = GAME_SETS.pacnpal[0].map((id) => CHIP_SPECS.find((s) => s.id === id)!).map((s) => asFile(s.label, s.size, s.crc));
    const zip = async (name: string, entries: { name: string; data: Uint8Array }[]) => ({ name, data: await makeZip(entries) });
    const NOT = (name: string) => `${name}: this Pac & Pal version is not supported, use pacnpal.zip`;
    /** Import `files` onto `p`, and the status line it gives. */
    const imp = async (p: ChipPool, files: { name: string; data: Uint8Array }[]) => {
      const before = { ...p };
      const rep = await importRomBuffers(p, files);
      const line = importStatus({
        before, after: p, added: new Set(rep.addedChips), matched: rep.matchedChips.length, errors: rep.errors,
        unmatchedFiles: rep.unmatchedFiles, saveError: null,
      });
      return { rep, line: `${line.tone}: ${line.text}` };
    };
    const shapes: [string, { name: string; data: Uint8Array }][] = [
      ['split pacnpal2.zip', await zip('pacnpal2.zip', own('pacnpal2.zip'))],
      ['non-merged pacnpal2.zip (7 chips shared with pacnpal)', await zip('pacnpal2.zip', [...PP2_SHARED, ...own('pacnpal2.zip')])],
      ['split pacnchmp.zip', await zip('pacnchmp.zip', own('pacnchmp.zip'))],
      ['non-merged pacnchmp.zip (3 chips shared with pacnpal)', await zip('pacnchmp.zip', [...CHMP_SHARED, ...own('pacnchmp.zip')])],
    ];
    for (const [what, file] of shapes) {
      const p: ChipPool = {};
      const { rep, line } = await imp(p, [file]);
      eq(rep.addedChips.length, 0, `${what}: no chip taken`);
      eq(line, `err: ${NOT(file.name).toUpperCase()}`, `${what}: named`);
      const full: ChipPool = {};
      await importRomBuffers(full, [await zip('pacnpal.zip', PACNPAL)]);
      eq((await imp(full, [file])).line, `err: ${NOT(file.name).toUpperCase()}`, `${what}, Pac & Pal loaded: named, not ROMS ALREADY LOADED`);
    }
    const both = await imp({}, [await zip('pacnpal.zip', PACNPAL), shapes[1][1]]);
    eq(both.line, `ok: LOADED PAC & PAL! TAP TO PLAY · ${NOT('pacnpal2.zip').toUpperCase()}`, 'pacnpal.zip and a non-merged pacnpal2.zip together: Pac & Pal, and the other named');
    const merged = await imp({}, [await zip('pacnpal.zip', [...PACNPAL, ...own('pacnpal2.zip'), ...own('pacnchmp.zip')])]);
    eq(`${merged.rep.addedChips.length} ${merged.rep.errors.join('|')}`, '10 ', 'a merged pacnpal.zip: its 10 pacnpal chips, no complaint');
    check(merged.line.startsWith('ok: LOADED PAC & PAL!'), `a merged pacnpal.zip loads Pac & Pal (${merged.line})`);
    const loose = await imp({}, [own('pacnchmp.zip')[0], ...PP2_SHARED.slice(0, 1)]);
    eq(`${loose.rep.addedChips.length} ${loose.rep.errors.join('|')}`, `1 ${NOT('pacnchmp-0.bin')}`, 'loose files: an unsupported version\'s chip is named, a pacnpal chip taken');
  }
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

// 6. The status line after an import (src/roms/romtext.ts): what the import completed, else what it still lacks
{
  const ids = (...groups: (readonly ChipId[])[]): ChipId[] => [...new Set(groups.flat())];
  const poolOf = (chips: readonly ChipId[]): ChipPool => Object.fromEntries(chips.map((id) => [id, new Uint8Array(1)]));
  /** The status after importing `zip` (its chips) onto a pool holding `held`. */
  const after = (held: readonly ChipId[], zip: readonly ChipId[], more: Partial<ImportResult> = {}) => {
    const before = poolOf(held), now = poolOf(ids(held, zip));
    const added = new Set(zip.filter((id) => !before[id]));
    return importStatus({
      before, after: now, added, matched: zip.length, errors: [], unmatchedFiles: [], saveError: null, ...more,
    });
  };
  const eqLine = (a: { text: string; tone: string }, b: { text: string; tone: string }, msg: string) =>
    eq(`${a.tone}: ${a.text}`, `${b.tone}: ${b.text}`, msg);
  const PROMS = ['prom7f', 'prom4a', 'prom1m'] as const;
  const PACMAN = ids(BASE_CHIPS, ['pac5e', 'pac5f']);
  const MSPAC = ids(BASE_CHIPS, EXCLUSIVE_CHIPS.mspac);
  const PLUS = GAME_SETS.pacplus[0];
  const NAMCO = ids(SUPERPAC_NAMCO, SUPERPAC_SHARED);            // superpac.zip
  const MIDWAY_OWN = SUPERPAC_MIDWAY;                              // superpacm.zip, merged: only its own chips
  const MIDWAY_FULL = ids(SUPERPAC_MIDWAY, SUPERPAC_SHARED);      // a superpacm.zip with the shared chips in it
  const PAL = GAME_SETS.pacnpal[0];

  // the hints the old games' e2e walk reads, unchanged
  eq(after([], PLUS.filter((id) => id !== 'prom1m')).text,
    'SAVED 8 CHIPS · NEED SOUND PROM FROM pacman.zip / puckman.zip (82s126.1m)', 'Pac-Man Plus without its sound PROM');
  eq(after([], PACMAN.filter((id) => !(PROMS as readonly ChipId[]).includes(id))).text,
    'SAVED 6 CHIPS · NEED PROMS FROM puckman.zip (82s123.7f, 82s126.4a, 82s126.1m)', 'Pac-Man without its PROMs');
  eq(after([], EXCLUSIVE_CHIPS.mspac).text, 'SAVED 5 CHIPS · ALSO IMPORT pacman.zip FOR BASE ROMS', 'Ms. Pac-Man\'s own chips');
  eq(after([], ['6e']).text, 'SAVED 1 CHIPS · PAC-MAN MISSING: pacman.6f, pacman.6h, pacman.6j, 82s123.7f, ...',
    'one Pac-Man chip');
  eq(after([], MIDWAY_OWN).text, 'SAVED 3 CHIPS · ALSO IMPORT superpac.zip FOR BASE ROMS', 'superpacm.zip alone');
  // a base zip that lacks a chip is not told to import itself: the line names the chip
  {
    const shared = SUPERPAC_SHARED[SUPERPAC_SHARED.length - 1];
    const t = after([], NAMCO.filter((id) => id !== shared)).text;
    eq(!t.includes('ALSO IMPORT') && t.includes('SUPER PAC-MAN MISSING: '), true, `superpac.zip lacking a shared chip (${t})`);
    const base = BASE_CHIPS[0];
    const u = after(EXCLUSIVE_CHIPS.mspac, PACMAN.filter((id) => id !== base)).text;
    eq(!u.includes('ALSO IMPORT') && u.includes(' MISSING: '), true, `pacman.zip lacking a base chip, Ms. Pac-Man's own held (${u})`);
  }
  eq(after(MSPAC.filter((id) => !BASE_CHIPS.includes(id)), PACMAN).text, 'LOADED PAC-MAN AND MS. PAC-MAN! TAP TO PLAY',
    'pacman.zip completes Pac-Man and Ms. Pac-Man');
  eq(after([], ids(NAMCO, PAL)).text, 'LOADED SUPER PAC-MAN AND PAC & PAL! TAP TO PLAY', 'both new games at once');

  // the second Super Pac-Man version, both orders, with the Pac-Man board's games absent or complete
  for (const [state, held] of [['clean', []], ['Pac-Man complete', PACMAN]] as const) {
    eqLine(after([...held, ...NAMCO], MIDWAY_OWN), { text: 'LOADED SUPER PAC-MAN (MIDWAY)! PICK THE VERSION IN SETTINGS', tone: 'ok' },
      `${state}: superpacm.zip after superpac.zip`);
    eqLine(after([...held, ...MIDWAY_FULL], NAMCO), { text: 'LOADED SUPER PAC-MAN (NAMCO)! PICK THE VERSION IN SETTINGS', tone: 'ok' },
      `${state}: superpac.zip after a whole Midway set`);
    eq(after([...held, ...MIDWAY_OWN], NAMCO).text, 'LOADED SUPER PAC-MAN (BOTH VERSIONS)! TAP TO PLAY · PICK THE VERSION IN SETTINGS',
      `${state}: superpac.zip after superpacm.zip alone`);
    eq(after([...held, ...NAMCO], ['spm1c']).text, 'SAVED 1 CHIPS · SUPER PAC-MAN (MIDWAY) MISSING: spc-1.1b, spv-1.3c',
      `${state}: part of the Midway set after superpac.zip`);
  }
  eq(after([], ids(NAMCO, MIDWAY_OWN, PAL)).text,
    'LOADED SUPER PAC-MAN (BOTH VERSIONS) AND PAC & PAL! TAP TO PLAY · PICK THE VERSION IN SETTINGS', 'all three new zips at once');
  eqLine(after([...NAMCO, ...MIDWAY_OWN], MIDWAY_OWN), { text: 'ROMS ALREADY LOADED', tone: 'ok' }, 'nothing new');
  eqLine(after(NAMCO, NAMCO, { saveError: 'quota' }),
    { text: 'ROMS IN MEMORY ONLY · COULD NOT SAVE TO DEVICE (quota)', tone: 'warn' }, 'retry still failed');
  eqLine(after([...NAMCO], MIDWAY_OWN, { saveError: 'quota' }),
    { text: 'LOADED SUPER PAC-MAN (MIDWAY)! PICK THE VERSION IN SETTINGS · COULD NOT SAVE TO DEVICE (quota)', tone: 'warn' },
    'a version that could not be saved');

  // every pool of whole zips, then each zip and each single chip imported onto it: the line names only games the
  // import added chips to, never an empty chip list, and says LOADED exactly when it completed a chip set
  const ZIPS: (readonly ChipId[])[] = [PACMAN, MSPAC, PLUS, NAMCO, MIDWAY_OWN, MIDWAY_FULL, PAL, [...PROMS], GAME_SETS.jrpacman[0]];
  const NAMES = Object.entries(GAME_NAMES).sort((a, b) => b[1].length - a[1].length);
  const named = (text: string): GameKind[] => {
    const found: GameKind[] = [];
    for (const [k, name] of NAMES) {
      if (text.includes(name)) found.push(k as GameKind);
      text = text.split(name).join('#');
    }
    return found;
  };
  let cases = 0;
  for (let mask = 0; mask < 1 << ZIPS.length; mask++) {
    const held = ids(...ZIPS.filter((_, i) => mask & (1 << i)));
    for (const zip of [...ZIPS, ...CHIP_SPECS.map((s) => [s.id])]) {
      const added = zip.filter((id) => !held.includes(id));
      if (!added.length) continue;
      cases++;
      const { text, tone } = after(held, zip);
      const where = `held [${held}] + [${zip}]: ${text}`;
      check(!/\(\)|MISSING: ($|,| ·)/.test(text), `no empty chip list: ${where}`);
      check(named(text).every((k) => GAME_SETS[k].flat().some((id) => added.includes(id))),
        `names only games the import added chips to: ${where}`);
      const completed = ALL_GAMES.some((k) => GAME_SETS[k].some((s) =>
        s.every((id) => held.includes(id) || zip.includes(id)) && !s.every((id) => held.includes(id))));
      check(text.startsWith('LOADED ') === completed && (tone === 'ok') === completed, `LOADED when a set completed: ${where}`);
      check(completed || /^SAVED \d+ CHIPS · \S/.test(text), `a hint when nothing completed: ${where}`);
    }
  }
  check(cases > 3000, `the sweep covers the pools (${cases} cases)`);
}

{
  const pool: ChipPool = {};
  const entries = GAME_SETS.jrpacman[0].map(id => {
    const { size, crc } = CHIP_SPECS.find(s => s.id === id)!;
    return { name: id + '.bin', data: forgeCrc(size, crc) };
  });
  await importRomBuffers(pool, [{ name: 'jrpacman.zip', data: await makeZip(entries) }]);
  const pack = buildGamePack('jrpacman', pool);
  eq(pack.romCrc, EXPECTED_VIEW_CRC.jrpacman, 'Jr. decoded 64K image CRC');
  eq(pack.views.pac[0x00c1], 128, 'Jr. low program PAL correction');
  eq(pack.views.pac[0x9be5], 5, 'Jr. upper program PAL correction');
  eq(pool.jr8d![0xc1], 0, 'original chips unchanged');
  eq(Object.keys(pack.gfx.tiles).length, 512, 'Jr. character banks');
  eq(Object.keys(pack.gfx.sprites).length, 128, 'Jr. sprite banks');
  eq(Object.keys(pack.gfx.palette).length, 128, 'Jr. palette banks');
}

if (fails) { console.error(`romset: ${fails} failure(s)`); process.exit(1); }
console.log('ROMSET OK');
