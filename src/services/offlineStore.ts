import { supabase } from '../lib/supabase';

const DB_NAME = 'hazri-offline-v1';
const DB_VERSION = 1;
const SNAPSHOTS = 'snapshots';
const OUTBOX = 'outbox';

export interface PendingWrite {
  id: string;
  table: 'attendance' | 'lesson_records' | 'classes' | 'students' | 'profiles';
  operation: 'upsert' | 'insert' | 'update' | 'delete';
  payload: Record<string, unknown>;
  conflict?: string;
  createdAt: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('OFFLINE_STORAGE_UNAVAILABLE'));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SNAPSHOTS)) db.createObjectStore(SNAPSHOTS);
      if (!db.objectStoreNames.contains(OUTBOX)) db.createObjectStore(OUTBOX, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('OFFLINE_DB_OPEN_FAILED'));
  });
}

async function withStore<T>(storeName: string, mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const request = action(tx.objectStore(storeName));
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error ?? new Error('OFFLINE_DB_REQUEST_FAILED'));
    tx.oncomplete = () => db.close();
    tx.onerror = () => reject(tx.error ?? new Error('OFFLINE_DB_TRANSACTION_FAILED'));
  });
}

const snapshotKey = (key: readonly unknown[]) => JSON.stringify(key);

export const offlineStore = {
  async saveSnapshot<T>(key: string, value: T): Promise<void> {
    await withStore(SNAPSHOTS, 'readwrite', (store) => store.put(value, key));
  },
  async readSnapshot<T>(key: string): Promise<T | undefined> {
    return withStore<T | undefined>(SNAPSHOTS, 'readonly', (store) => store.get(key));
  },
  async getOrFetch<T>(key: readonly unknown[], fetcher: () => Promise<T>): Promise<T> {
    const id = snapshotKey(key);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const cached = await offlineStore.readSnapshot<T>(id);
      if (cached === undefined) throw new Error('OFFLINE_CACHE_MISS');
      return cached;
    }
    try {
      const value = await fetcher();
      await offlineStore.saveSnapshot(id, value);
      return value;
    } catch (error) {
      const cached = await offlineStore.readSnapshot<T>(id);
      if (cached !== undefined) return cached;
      throw error;
    }
  },
  async enqueue(write: Omit<PendingWrite, 'id' | 'createdAt'>): Promise<void> {
    const item: PendingWrite = {
      ...write,
      id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      createdAt: new Date().toISOString(),
    };
    await withStore(OUTBOX, 'readwrite', (store) => store.put(item));
  },
  async pending(): Promise<PendingWrite[]> {
    const rows = await withStore<PendingWrite[]>(OUTBOX, 'readonly', (store) => store.getAll());
    return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },
  async cancelQueued(recordId: string, table: PendingWrite['table']): Promise<void> {
    const rows = await offlineStore.pending();
    await Promise.all(rows.filter((row) => row.table === table && row.payload.id === recordId).map((row) => withStore(OUTBOX, 'readwrite', (store) => store.delete(row.id))));
  },
  async readAllSnapshots(): Promise<Array<{ key: IDBValidKey; value: unknown }>> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(SNAPSHOTS, 'readonly');
      const store = tx.objectStore(SNAPSHOTS);
      const keys = store.getAllKeys();
      const values = store.getAll();
      tx.oncomplete = () => { db.close(); resolve(keys.result.map((key, index) => ({ key, value: values.result[index] }))); };
      tx.onerror = () => { db.close(); reject(tx.error ?? new Error('OFFLINE_DB_READ_FAILED')); };
    });
  },
  async sync(): Promise<number> {
    if (typeof navigator === 'undefined' || !navigator.onLine || !supabase) return 0;
    const writes = await offlineStore.pending();
    let synced = 0;
    for (const write of writes) {
      let error: { message: string } | null = null;
      try {
        const table = supabase.from(write.table) as any;
        if (write.operation === 'upsert') {
          ({ error } = await table.upsert(write.payload, write.conflict ? { onConflict: write.conflict } : undefined));
        } else if (write.operation === 'insert') {
          ({ error } = await table.insert(write.payload));
        } else if (write.operation === 'update') {
          const { id, ...patch } = write.payload;
          ({ error } = await table.update(patch).eq('id', id));
        } else {
          ({ error } = await table.delete().eq('id', write.payload.id));
        }
      } catch {
        break;
      }
      if (error) break;
      await withStore(OUTBOX, 'readwrite', (store) => store.delete(write.id));
      synced += 1;
    }
    if (synced > 0 && typeof window !== 'undefined') window.dispatchEvent(new Event('hazri:offline-synced'));
    return synced;
  },
};

if (typeof window !== 'undefined') {
  const syncWhenReady = () => { void offlineStore.sync(); };
  window.addEventListener('online', syncWhenReady);
  if (navigator.onLine) syncWhenReady();
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncWhenReady();
  });
}
