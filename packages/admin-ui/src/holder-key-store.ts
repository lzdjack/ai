// A holder's own key on this computer (数据加密, docs/06 §2.10): kept in the browser's IndexedDB as a
// CryptoKey that can't be exported, one per workspace and person. Scripts on the page can use it to
// open their copy of the workspace key but can't copy it out; a new computer recovers it with the
// recovery code.

const DB = 'cloudcraft-e2e';
const STORE = 'holder-keys';

export interface HolderKey {
  /** base64 SPKI: matched against the holder's public key on the server */
  publicKey: string;
  key: CryptoKey;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('indexedDB'));
  });
}

async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const q = f(db.transaction(STORE, mode).objectStore(STORE));
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error ?? new Error('indexedDB'));
    });
  } finally {
    db.close();
  }
}

const slot = (workspaceId: string, userId: string) => `${workspaceId}:${userId}`;

export const loadHolderKey = (workspaceId: string, userId: string) =>
  run<HolderKey | undefined>('readonly', (s) => s.get(slot(workspaceId, userId))).then(
    (k) => k ?? null,
  );

export const saveHolderKey = (workspaceId: string, userId: string, k: HolderKey) =>
  run('readwrite', (s) => s.put(k, slot(workspaceId, userId))).then(() => undefined);
