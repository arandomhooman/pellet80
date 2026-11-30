// Persistent IndexedDB store for user-imported MAME ROM chips (BYO-ROM mode).
// Stores the matched raw chips (about 67 KB for all three games) permanently on device.
import {
  ALL_GAMES, CHIP_SPECS, EXCLUSIVE_CHIPS, GAME_CHIPS, isGameReady,
  type ChipId, type ChipPool, type GameKind,
} from './romset.ts';
import { crc32 } from './zip.ts';

const DB_NAME = 'pellet80-roms';
const STORE = 'chips';

/** How long opening the store may take. A storage layer that never answers fails the operation instead of leaving
 *  it (and, at launch, the game picker) waiting forever; nothing has been read or written at that point. */
const OPEN_TIMEOUT_MS = 10_000;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    let gaveUp = false;
    const timer = setTimeout(() => {
      gaveUp = true;
      reject(new Error('Storage not responding'));
    }, OPEN_TIMEOUT_MS);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      clearTimeout(timer);
      if (gaveUp) req.result.close();   // too late: the caller has moved on
      else resolve(req.result);
    };
    req.onerror = () => {
      clearTimeout(timer);
      reject(req.error ?? new Error('IndexedDB unavailable'));
    };
  });
}

function awaitTx(tx: IDBTransaction, fallback: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error(fallback));
    tx.onabort = () => reject(tx.error ?? new Error(fallback));
  });
}

/** Load verified ROM chips from IndexedDB, silently discarding any truncated or CRC-mismatched entries. */
export async function loadChipPool(): Promise<ChipPool> {
  if (typeof indexedDB === 'undefined') return {};
  const db = await openDb();
  try {
    return await new Promise<ChipPool>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const st = tx.objectStore(STORE);
      const pool: ChipPool = {};
      const req = st.openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) { resolve(pool); return; }
        const id = String(cur.key) as ChipId;
        const spec = CHIP_SPECS.find((s) => s.id === id);
        if (spec) {
          const raw = cur.value instanceof Uint8Array ? cur.value
            : cur.value instanceof ArrayBuffer ? new Uint8Array(cur.value) : null;
          if (raw && raw.byteLength === spec.size && crc32(raw) === spec.crc) {
            pool[id] = raw;
          }
        }
        cur.continue();
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to read ROM store'));
      tx.onabort = () => reject(tx.error ?? new Error('Failed to read ROM store'));
    });
  } finally {
    db.close();
  }
}

export async function saveChipPool(pool: ChipPool): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readwrite');
    const st = tx.objectStore(STORE);
    for (const spec of CHIP_SPECS) {
      const data = pool[spec.id];
      if (data) st.put(data, spec.id);
    }
    await awaitTx(tx, 'Failed to save ROMs (storage full or unavailable)');
  } finally {
    db.close();
  }
}

/** Remove a game's ROMs from `pool` and IndexedDB without deleting shared chips still needed by other loaded games. */
export async function removeGameRoms(kind: GameKind, pool: ChipPool): Promise<void> {
  const keep = new Set<ChipId>();
  for (const other of ALL_GAMES) {
    if (other === kind) continue;
    if (isGameReady(other, pool) || EXCLUSIVE_CHIPS[other].some((id) => !!pool[id])) {
      for (const id of GAME_CHIPS[other]) keep.add(id);
    }
  }
  const drop: ChipId[] = GAME_CHIPS[kind].filter((id) => !keep.has(id));
  if (typeof indexedDB !== 'undefined') {
    const db = await openDb();
    try {
      const tx = db.transaction(STORE, 'readwrite');
      const st = tx.objectStore(STORE);
      for (const id of drop) st.delete(id);
      await awaitTx(tx, 'Failed to remove ROMs');
    } finally {
      db.close();
    }
  }
  for (const id of drop) delete pool[id];
}

export async function clearAllRoms(pool: ChipPool): Promise<void> {
  if (typeof indexedDB !== 'undefined') {
    const db = await openDb();
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      await awaitTx(tx, 'Failed to clear ROMs');
    } finally {
      db.close();
    }
  }
  for (const spec of CHIP_SPECS) delete pool[spec.id];
}
