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
    if (typeof indexedDB === 'undefined') {
      reject(new Error('OFFLINE_STORAGE_UNAVAILABLE'));
      return;
    }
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

export const offlineStore = {
  async saveSnapshot<T>(key: string, value: T): Promise<void> {
    await withStore(SNAPSHOTS, 'readwrite', (store) => store.put(value, key));
  },
  async readSnapshot<T>(key: string): Promise<T | undefined> {
    return withStore<T | undefined>(SNAPSHOTS, 'readonly', (store) => store.get(key));
  },
  async enqueue(write: Omit<PendingWrite, 'id' | 'createdAt'>): Promise<void> {
    const item: PendingWrite = {
      ...write,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    await withStore(OUTBOX, 'readwrite', (store) => store.put(item));
  },
  async pending(): Promise<PendingWrite[]> {
    return withStore<PendingWrite[]>(OUTBOX, 'readonly', (store) => store.getAll());
  },
  async sync(): Promise<number> {
    if (!navigator.onLine || !supabase) return 0;
    const writes = await offlineStore.pending();
    let synced = 0;
    for (const write of writes) {
      let error: { message: string } | null = null;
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
      if (error) {
        // Keep failed writes queued; a later retry can recover from temporary connectivity.
        break;
      }
      await withStore(OUTBOX, 'readwrite', (store) => store.delete(write.id));
      synced += 1;
    }
    return synced;
  },
};

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    void offlineStore.sync();
  });
}
