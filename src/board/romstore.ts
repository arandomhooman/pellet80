// Persistent IndexedDB store for user-imported MAME ROM chips (BYO-ROM mode).
// Stores the matched raw chips (about 160 KB for all five games) permanently on device.
import { ALL_GAMES, type GameKind } from '../machine.ts';
import { CHIP_SPECS, EXCLUSIVE_CHIPS, GAME_CHIPS, isGameReady, type ChipId, type ChipPool } from './romset.ts';
import { crc32 } from './zip.ts';

const DB_NAME = 'pellet80-roms';
const STORE = 'chips';

/** How long a store operation may take. Storage that never answers fails the operation with "Storage not
 *  responding" instead of leaving it waiting forever, and the operation is called off, so it changes nothing. */
export const STORE_TIMEOUT_MS = 10_000;

/** Run one transaction on the store. `work` queues its requests and returns a function that gives the result once
 *  the transaction has completed. After `limitMs` (null: no limit) the promise fails with "Storage not responding":
 *  a transaction already running is aborted, and a connection that opens later is closed unused. `fallback` is the
 *  message when the transaction fails without an error of its own. */
function inStore<T>(
  mode: IDBTransactionMode,
  fallback: string,
  work: (store: IDBObjectStore) => () => T,
  limitMs: number | null = STORE_TIMEOUT_MS,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let db: IDBDatabase | undefined;
    let tx: IDBTransaction | undefined;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish();
      db?.close();
    };
    if (limitMs !== null) {
      timer = setTimeout(() => settle(() => {
        try { tx?.abort(); } catch { /* it has just finished */ }
        reject(new Error('Storage not responding'));
      }), limitMs);
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onerror = () => settle(() => reject(req.error ?? new Error('IndexedDB unavailable')));
    req.onsuccess = () => {
      db = req.result;
      if (settled) {   // too late: the caller has moved on
        db.close();
        return;
      }
      try {
        const t = db.transaction(STORE, mode);
        tx = t;
        const result = work(t.objectStore(STORE));
        t.oncomplete = () => settle(() => resolve(result()));
        t.onabort = () => settle(() => reject(t.error ?? new Error(fallback)));   // a failed request aborts it too
      } catch (err) {
        settle(() => reject(err));
      }
    };
  });
}

/** Load verified ROM chips from IndexedDB, silently discarding any truncated or CRC-mismatched entries. `limitMs`:
 *  how long to wait for the store (null: as long as it takes). */
export async function loadChipPool(limitMs: number | null = STORE_TIMEOUT_MS): Promise<ChipPool> {
  if (typeof indexedDB === 'undefined') return {};
  return inStore('readonly', 'Failed to read ROM store', (store) => {
    const pool: ChipPool = {};
    const req = store.openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return;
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
    return () => pool;
  }, limitMs);
}

export async function saveChipPool(pool: ChipPool): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await inStore('readwrite', 'Failed to save ROMs (storage full or unavailable)', (store) => {
    for (const spec of CHIP_SPECS) {
      const data = pool[spec.id];
      if (data) store.put(data, spec.id);
    }
    return () => undefined;
  });
}

/** The chips of `kind` that no other game needs, among the chips `present`: a game that is complete, or has any of
 *  its own chips, keeps every chip it uses. */
function chipsOnlyFor(kind: GameKind, present: ChipPool): ChipId[] {
  const keep = new Set<ChipId>();
  for (const other of ALL_GAMES) {
    if (other === kind) continue;
    if (isGameReady(other, present) || EXCLUSIVE_CHIPS[other].some((id) => !!present[id])) {
      for (const id of GAME_CHIPS[other]) keep.add(id);
    }
  }
  return GAME_CHIPS[kind].filter((id) => !keep.has(id));
}

/** Stands in for a chip that is in the store but not in memory, when working out which chips are present. */
const STORED = new Uint8Array(0);

/** Remove a game's ROMs from `pool` and IndexedDB without deleting shared chips still needed by other games. Which
 *  games those are is read from the store as well as `pool`, which can lack stored games (a launch read still
 *  waiting on slow storage). */
export async function removeGameRoms(kind: GameKind, pool: ChipPool): Promise<void> {
  let drop = chipsOnlyFor(kind, pool);
  if (typeof indexedDB !== 'undefined') {
    drop = await inStore('readwrite', 'Failed to remove ROMs', (store) => {
      let ids: ChipId[] = [];
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        const present: ChipPool = { ...pool };
        for (const key of keys.result) {
          const id = String(key) as ChipId;
          if (!present[id]) present[id] = STORED;
        }
        ids = chipsOnlyFor(kind, present);
        for (const id of ids) store.delete(id);
      };
      return () => ids;
    });
  }
  for (const id of drop) delete pool[id];
}

/** Remove the chips `ids` from `pool` and IndexedDB, in one transaction. The caller decides they are not needed:
 *  Super Pac-Man's REMOVE MIDWAY drops the Midway version's own chips, which nothing else uses. */
export async function removeChips(ids: readonly ChipId[], pool: ChipPool): Promise<void> {
  if (typeof indexedDB !== 'undefined') {
    await inStore('readwrite', 'Failed to remove ROMs', (store) => {
      for (const id of ids) store.delete(id);
      return () => undefined;
    });
  }
  for (const id of ids) delete pool[id];
}

export async function clearAllRoms(pool: ChipPool): Promise<void> {
  if (typeof indexedDB !== 'undefined') {
    await inStore('readwrite', 'Failed to clear ROMs', (store) => {
      store.clear();
      return () => undefined;
    });
  }
  for (const spec of CHIP_SPECS) delete pool[spec.id];
}
