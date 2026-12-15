// Small persistence layer: settings/meta in localStorage, binary blobs in IndexedDB.
// All user data keys are automatically namespaced per profile: when a user is
// signed in (sw:activeUser), every `sw:*` key resolves to `sw:u:<phone>:*` and
// every IndexedDB blob key is prefixed `u:<phone>:`. System keys (profiles,
// activeUser) are never namespaced.

const DB_NAME = 'songwraper';
const DB_VERSION = 1;
const STORE = 'blobs';

/** System keys that must never be user-namespaced. */
const SYS_KEYS = new Set(['sw:profiles', 'sw:activeUser']);

export function activeUserId(): string | null {
  try {
    const v = localStorage.getItem('sw:activeUser');
    return v && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

export function setActiveUser(phone: string | null) {
  try {
    if (phone) localStorage.setItem('sw:activeUser', phone);
    else localStorage.removeItem('sw:activeUser');
  } catch { /* ignore */ }
}

/** Resolve a `sw:*` key to its per-user storage key (exported for direct localStorage users). */
export function scopedKey(key: string): string {
  return scopedLsKey(key);
}

function scopedLsKey(key: string): string {
  if (!key.startsWith('sw:') || SYS_KEYS.has(key)) return key;
  const uid = activeUserId();
  return uid ? `sw:u:${uid}:${key.slice(3)}` : key;
}

function scopedIdbKey(key: string): string {
  const uid = activeUserId();
  return uid ? `u:${uid}:${key}` : key;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function idbPut(key: string, blob: Blob): Promise<void> {
  const db = await openDb();
  const k = scopedIdbKey(key);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(blob, k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbGet(key: string): Promise<Blob | undefined> {
  const db = await openDb();
  const k = scopedIdbKey(key);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(k);
    req.onsuccess = () => resolve(req.result as Blob | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function idbDelete(key: string): Promise<void> {
  const db = await openDb();
  const k = scopedIdbKey(key);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const ls = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(scopedLsKey(key));
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(scopedLsKey(key), JSON.stringify(value));
    } catch {
      /* quota */
    }
  },
};

export const store = {
  tracks: {
    get: () => ls.get<import('../types').Track[]>('sw:tracks', []),
    set: (v: import('../types').Track[]) => ls.set('sw:tracks', v),
  },
  playlists: {
    get: () => ls.get<import('../types').Playlist[]>('sw:playlists', []),
    set: (v: import('../types').Playlist[]) => ls.set('sw:playlists', v),
  },
  catalogTracks: {
    get: () => ls.get<import('../types').Track[]>('sw:catalogTracks', []),
    set: (v: import('../types').Track[]) => ls.set('sw:catalogTracks', v),
  },
  settings: {
    get: () => ls.get<import('../types').Settings>('sw:settings', {} as import('../types').Settings),
    set: (v: import('../types').Settings) => ls.set('sw:settings', v),
  },
  queue: {
    get: () => ls.get<string[]>('sw:queue', []),
    set: (v: string[]) => ls.set('sw:queue', v),
  },
  queueIndex: {
    get: () => ls.get<number>('sw:queueIndex', 0),
    set: (v: number) => ls.set('sw:queueIndex', v),
  },
  recent: {
    get: () => ls.get<string[]>('sw:recent', []),
    set: (v: string[]) => ls.set('sw:recent', v),
  },
  catalogFavorites: {
    get: () => ls.get<string[]>('sw:catalogFavorites', []),
    set: (v: string[]) => ls.set('sw:catalogFavorites', v),
  },
  presets: {
    get: () => ls.get<import('../types').VisualPreset[]>('sw:presets', []),
    set: (v: import('../types').VisualPreset[]) => ls.set('sw:presets', v),
  },
};
