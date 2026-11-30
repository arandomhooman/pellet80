// The app's localStorage entries, all under one prefix. Storage can be missing or full (private mode, quota): a read
// then gives null and a write is dropped, and the app carries on without remembering.
const PREFIX = 'pellet80.';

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
