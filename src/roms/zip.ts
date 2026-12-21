// Minimal zero-dependency ZIP reader for MAME ROM archives (STORED method 0 + DEFLATE method 8 via
// DecompressionStream). Parses the Central Directory from the End-of-Central-Directory record, so entries with a data
// descriptor (flag bit 3) work.

export interface ZipEntry {
  name: string;
  data: Uint8Array;
  crc: number;
}

export interface UnzipResult {
  entries: ZipEntry[];
  encryptedCount: number;
  corruptCount: number;
  unsupportedCount: number;
  nestedCount: number;
}

const MAX_ENTRIES = 4096;               // merged MAME parent sets (e.g. puckman.zip) can exceed 512 entries
const MAX_ENTRY_BYTES = 1024 * 1024;    // cap individual entry output at 1 MB
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;   // cap total extracted output per ZIP at 16 MB
const INFLATE_PIECE = 4096;             // compressed bytes handed to the inflater at a time

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function inflateRaw(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Compressed ZIP requires Android System WebView 103+');
  }
  let ds: DecompressionStream;
  try {
    ds = new DecompressionStream('deflate-raw');
  } catch {
    throw new Error('Compressed ZIP requires Android System WebView 103+');
  }
  const writer = ds.writable.getWriter();
  // The input goes in a piece at a time, each only once the reader below has taken what the last one inflated to.
  // Handed over whole, a small entry made of a long run (300 KB that inflate to 300 MB) is inflated in full before
  // the size check sees any of it; a piece can come to 4 MB at most (deflate's limit is about 1032 to 1).
  const writeDone = (async () => {
    for (let o = 0; o < compressed.byteLength; o += INFLATE_PIECE) {
      await writer.ready;
      await writer.write(compressed.slice(o, o + INFLATE_PIECE));
    }
    await writer.close();
  })();
  // Attach rejection handler immediately so canceling/failing the reader never produces an unhandled rejection.
  writeDone.catch(() => undefined);

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('ZIP entry exceeds maximum ROM size');
      }
      chunks.push(value);
    }
    await writeDone;
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    throw err;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const ch of chunks) {
    out.set(ch, off);
    off += ch.byteLength;
  }
  return out;
}

/** Extract file entries from a ZIP buffer, skipping bad/encrypted entries individually so one bad file never breaks a
 *  set. When `allowedSizes` is supplied, only entries whose uncompressed size is in the set are decompressed. */
export async function unzipDetailed(
  buf: ArrayBuffer | Uint8Array,
  allowedSizes?: ReadonlySet<number>,
): Promise<UnzipResult> {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = bytes.byteLength;
  if (len < 22) throw new Error('Not a valid ZIP file');

  // Locate End of Central Directory (0x06054b50) with exact comment-length match within the last 64 KB + 22 B
  let eocd = -1;
  const minPos = Math.max(0, len - 65557);
  for (let i = len - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === len) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a valid ZIP file (missing directory)');

  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOff = view.getUint32(eocd + 16, true);
  if (count > MAX_ENTRIES || cdOff + cdSize > len) throw new Error('Damaged or oversized ZIP directory');

  const dec = new TextDecoder('utf-8');
  const entries: ZipEntry[] = [];
  let encryptedCount = 0, corruptCount = 0, totalExtracted = 0;
  let unsupportedCount = 0, nestedCount = 0;
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (p + 46 > len || view.getUint32(p, true) !== 0x02014b50) throw new Error('Damaged ZIP entry');
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const uncompSize = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOff = view.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/') || uncompSize === 0) continue;
    // Nested archives usually do not have chip-sized lengths. Detect them before filtering.
    if (/\.(zip|rar|7z)$/i.test(name)) nestedCount++;
    if (uncompSize > MAX_ENTRY_BYTES) continue;
    if (allowedSizes && !allowedSizes.has(uncompSize)) continue;
    if (method !== 0 && method !== 8) { unsupportedCount++; continue; }
    if (flags & 1) { encryptedCount++; continue; }
    if (localOff + 30 > len || view.getUint32(localOff, true) !== 0x04034b50) { corruptCount++; continue; }
    const lNameLen = view.getUint16(localOff + 26, true);
    const lExtraLen = view.getUint16(localOff + 28, true);
    const dataOff = localOff + 30 + lNameLen + lExtraLen;
    if (dataOff + compSize > len) { corruptCount++; continue; }
    if (totalExtracted + uncompSize > MAX_TOTAL_BYTES) { corruptCount++; continue; }

    const raw = bytes.subarray(dataOff, dataOff + compSize);
    let data: Uint8Array;
    if (method === 0) {
      if (compSize !== uncompSize) { corruptCount++; continue; }
      data = raw.slice();
    } else {
      // deflate cannot make an entry much larger than it was (an eighth at worst, with fixed codes): one whose
      // compressed size is well over its stated size states a false size
      if (compSize > uncompSize + (uncompSize >> 3) + 1024) { corruptCount++; continue; }
      try {
        data = await inflateRaw(raw, Math.min(MAX_ENTRY_BYTES, MAX_TOTAL_BYTES - totalExtracted));
      } catch (err) {
        if (err instanceof Error && err.message.includes('WebView 103')) throw err;
        corruptCount++;
        continue;
      }
    }
    totalExtracted += data.byteLength;
    entries.push({ name, data, crc: crc32(data) });
  }
  return { entries, encryptedCount, corruptCount, unsupportedCount, nestedCount };
}

/** Extract all file entries from a ZIP buffer. */
export async function unzip(buf: ArrayBuffer | Uint8Array, allowedSizes?: ReadonlySet<number>): Promise<ZipEntry[]> {
  return (await unzipDetailed(buf, allowedSizes)).entries;
}
