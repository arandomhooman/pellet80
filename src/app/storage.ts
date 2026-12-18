// The app's localStorage entries, all under one prefix. Storage can be missing or full (private mode, quota): a read
// then gives null and a write is dropped, and the app carries on without remembering.
const PREFIX = 'pellet80.';

export interface ScoreStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** Score merges and imports must distinguish missing values from failed reads. Verify each write. */
export function writeBatch(prepare: (db: ScoreStore) => void): 'saved' | 'failed' | 'partial' {
  const before = new Map<string, string | null>();
  const writes = new Map<string, string>();
  const undo: string[] = [];
  function read(key: string) {
    if (!before.has(key)) before.set(key, localStorage.getItem(PREFIX + key));
    return before.get(key) ?? null;
  }
  try {
    prepare({
      get: key => writes.get(key) ?? read(key),
      set(key, value) {
        read(key);
        writes.set(key, value);
      },
    });
    for (const [key, value] of writes) {
      if (before.get(key) === value) continue;
      localStorage.setItem(PREFIX + key, value);
      undo.push(key);
      if (localStorage.getItem(PREFIX + key) !== value) throw new Error('Storage verification failed');
    }
    return 'saved';
  } catch {
    let restored = true;
    for (const key of undo.reverse()) {
      const old = before.get(key) ?? null;
      try {
        if (old === null) localStorage.removeItem(PREFIX + key);
        else localStorage.setItem(PREFIX + key, old);
        if (localStorage.getItem(PREFIX + key) !== old) restored = false;
      } catch { restored = false; }
    }
    return restored ? 'failed' : 'partial';
  }
}

export const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(PREFIX + key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(PREFIX + key, value);
    } catch { /* ignore */ }
  },
  del(key: string) {
    try {
      localStorage.removeItem(PREFIX + key);
    } catch { /* ignore */ }
  },
};
