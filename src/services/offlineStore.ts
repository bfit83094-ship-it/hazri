import { supabase } from '../lib/supabase';

const DB_NAME = 'hazri-offline-v1';
const DB_VERSION = 2;
const SNAPSHOTS = 'snapshots';
const OUTBOX = 'outbox';
const META = 'meta';
const MAX_RETRY_MS = 5 * 60 * 1000;

export interface OfflineCacheDiagnostics {
  database: 'ready' | 'unavailable';
  students: number;
  classes: number;
  attendance: number;
  lessonRecords: number;
  error: string | null;
}

export interface OfflineSyncStatus {
  pending: number;
  pendingUploads: number;
  pendingUpdates: number;
  pendingDeletions: number;
  failedOperations: number;
  lastSuccessfulSync: string | null;
  lastError: string | null;
}

export interface PendingWrite {
  id: string;
  ownerId?: string;
  table: 'attendance' | 'lesson_records' | 'classes' | 'students' | 'profiles';
  operation: 'upsert' | 'insert' | 'update' | 'delete';
  payload: Record<string, unknown>;
  conflict?: string;
  createdAt: string;
  attempts?: number;
  nextAttemptAt?: string;
  lastError?: string;
}

let syncInProgress = false;
let lastCreatedAt = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('OFFLINE_STORAGE_UNAVAILABLE'));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SNAPSHOTS)) db.createObjectStore(SNAPSHOTS);
      if (!db.objectStoreNames.contains(OUTBOX)) db.createObjectStore(OUTBOX, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('OFFLINE_DB_OPEN_FAILED'));
  });
}

/** Resolve only after the IndexedDB transaction commits, not merely when its request succeeds. */
async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest
): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const request = action(tx.objectStore(storeName));
    let result: T;
    request.onsuccess = () => { result = request.result as T; };
    request.onerror = () => {
      db.close();
      reject(request.error ?? new Error('OFFLINE_DB_REQUEST_FAILED'));
    };
    tx.oncomplete = () => {
      db.close();
      resolve(result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('OFFLINE_DB_TRANSACTION_FAILED'));
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? new Error('OFFLINE_DB_TRANSACTION_ABORTED'));
    };
  });
}

const snapshotKey = (key: readonly unknown[]) => JSON.stringify(key);
const ownerFor = (write: Pick<PendingWrite, 'table' | 'payload'>) => {
  const owner = write.payload.user_id ?? (write.table === 'profiles' ? write.payload.id : undefined);
  return typeof owner === 'string' ? owner : undefined;
};

async function inferLegacyOwner(write: PendingWrite): Promise<string | undefined> {
  const snapshots = await offlineStore.readAllSnapshots();
  const owners = new Set<string>();
  for (const item of snapshots) {
    if (typeof item.key !== 'string') continue;
    try {
      const key = JSON.parse(item.key) as unknown[];
      if ((key[0] === 'students' || key[0] === 'classes' || key[0] === 'attendance' || key[0] === 'lesson_records') && typeof key[1] === 'string') {
        owners.add(key[1]);
      }
    } catch {
      // Ignore snapshots with non-JSON keys from older versions.
    }
    if (write.table === 'students' && item.key.startsWith('["students",')) {
      const found = (Array.isArray(item.value) ? item.value : []) as Array<{ id?: string; user_id?: string }>;
      const match = found.find((row) => row.id === write.payload.id);
      if (match?.user_id) return match.user_id;
    }
    if (write.table === 'classes' && item.key.startsWith('["classes",')) {
      const rows = (Array.isArray(item.value) ? item.value : []) as Array<{ id?: string; user_id?: string }>;
      const match = rows.find((row) => row.id === write.payload.id);
      if (match?.user_id) return match.user_id;
    }
  }
  // For legacy deletes the row may already have been removed locally. Infer only
  // when this browser has snapshots for exactly one account; otherwise fail closed.
  return owners.size === 1 ? [...owners][0] : undefined;
}

function scheduleRetry(delay: number) {
  if (typeof window === 'undefined') return;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void offlineStore.sync();
  }, delay);
}

export async function withOfflineTimeout<T>(task: Promise<T>, label = 'SUPABASE_REQUEST_TIMEOUT', timeoutMs = 8000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(label)), timeoutMs); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function isNetworkFailure(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  const candidate = error as { name?: unknown; message?: unknown };
  const name = typeof candidate?.name === 'string' ? candidate.name : '';
  const message = typeof candidate?.message === 'string' ? candidate.message : String(error ?? '');
  const status = typeof (error as { status?: unknown })?.status === 'number' ? (error as { status: number }).status : 0;
  return status >= 500 || name === 'TypeError' || name === 'AbortError' || /failed to fetch|fetch failed|network error|network request failed|load failed|connection (?:lost|closed|refused|reset)|timed? ?out|offline|supabase_server_unavailable|server unavailable/i.test(`${name} ${message}`);
}

function dispatchSyncError(message: string) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('hazri:offline-sync-error', { detail: { message } }));
  }
}

export const offlineStore = {
  async saveSnapshot<T>(key: string, value: T): Promise<void> {
    await withStore(SNAPSHOTS, 'readwrite', (store) => store.put(value, key));
  },

  async saveVerifiedSnapshot<T>(key: string, value: T): Promise<void> {
    await offlineStore.saveSnapshot(key, value);
    await withStore(META, 'readwrite', (store) => store.put(new Date().toISOString(), `verified:${key}`));
  },

  async isSnapshotVerified(key: string): Promise<boolean> {
    const verifiedAt = await withStore<string | undefined>(META, 'readonly', (store) => store.get(`verified:${key}`));
    return Boolean(verifiedAt);
  },

  async readSnapshot<T>(key: string): Promise<T | undefined> {
    return withStore<T | undefined>(SNAPSHOTS, 'readonly', (store) => store.get(key));
  },

  async getOrFetch<T>(key: readonly unknown[], fetcher: () => Promise<T>): Promise<T> {
    const id = snapshotKey(key);
    const cached = await offlineStore.readSnapshot<T>(id);
    if (cached !== undefined) {
      const isEmptyArray = Array.isArray(cached) && cached.length === 0;
      if (isEmptyArray && typeof navigator !== 'undefined' && !navigator.onLine && !(await offlineStore.isSnapshotVerified(id))) {
        throw new Error('OFFLINE_CACHE_EMPTY_UNVERIFIED');
      }
      if (isEmptyArray && typeof navigator !== 'undefined' && navigator.onLine) {
        // Older builds could persist an empty result when auth/RLS was not ready.
        // Revalidate empty snapshots synchronously so the screen cannot trust a
        // stale false-empty result forever.
        const value = await withOfflineTimeout(fetcher());
        await offlineStore.saveVerifiedSnapshot(id, value);
        return value;
      }
      // Return durable local data immediately. Refresh in the background so a slow
      // or unreachable Supabase request cannot hold the screen in a loading state.
      if (typeof navigator !== 'undefined' && navigator.onLine && typeof window !== 'undefined') {
        void withOfflineTimeout(fetcher()).then(async (value) => {
          await offlineStore.saveVerifiedSnapshot(id, value);
          window.dispatchEvent(new CustomEvent('hazri:offline-cache-updated', {
            detail: { key: [...key], value },
          }));
        }).catch(() => {
          // Keep the last known good local dataset when the network refresh fails.
        });
      }
      return cached;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) throw new Error('OFFLINE_CACHE_MISS');
    const value = await withOfflineTimeout(fetcher());
    await offlineStore.saveVerifiedSnapshot(id, value);
    return value;
  },

  async enqueue(write: Omit<PendingWrite, 'id' | 'createdAt' | 'ownerId' | 'attempts' | 'nextAttemptAt' | 'lastError'>): Promise<void> {
    lastCreatedAt = Math.max(Date.now(), lastCreatedAt + 1);
    const item: PendingWrite = {
      ...write,
      ownerId: ownerFor(write),
      id: typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      createdAt: new Date(lastCreatedAt).toISOString(),
      attempts: 0,
    };
    if (!item.ownerId) throw new Error('OFFLINE_WRITE_OWNER_MISSING');
    await withStore(OUTBOX, 'readwrite', (store) => store.put(item));
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('hazri:offline-queue-changed'));
  },

  async pending(): Promise<PendingWrite[]> {
    const rows = await withStore<PendingWrite[]>(OUTBOX, 'readonly', (store) => store.getAll());
    return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  async getCacheDiagnostics(): Promise<OfflineCacheDiagnostics> {
    try {
      const { data } = supabase ? await supabase.auth.getSession() : { data: { session: null } };
      const userId = data.session?.user.id;
      if (!userId) return { database: 'ready', students: 0, classes: 0, attendance: 0, lessonRecords: 0, error: null };
      const [students, classes, attendance, lessonRecords] = await Promise.all([
        offlineStore.readSnapshot<unknown[]>(JSON.stringify(['students', userId, { includeArchived: true }])),
        offlineStore.readSnapshot<unknown[]>(JSON.stringify(['classes', userId])),
        offlineStore.readSnapshot<unknown[]>(JSON.stringify(['attendance', 'all', userId])),
        offlineStore.readSnapshot<unknown[]>(JSON.stringify(['lesson_records', 'all', userId])),
      ]);
      return {
        database: 'ready',
        students: students?.length ?? 0,
        classes: classes?.length ?? 0,
        attendance: attendance?.length ?? 0,
        lessonRecords: lessonRecords?.length ?? 0,
        error: null,
      };
    } catch (error) {
      return { database: 'unavailable', students: 0, classes: 0, attendance: 0, lessonRecords: 0, error: error instanceof Error ? error.message : 'INDEXEDDB_READ_FAILED' };
    }
  },

  async getSyncStatus(): Promise<OfflineSyncStatus> {
    const { data: sessionData } = supabase ? await supabase.auth.getSession() : { data: { session: null } };
    const currentUserId = sessionData.session?.user.id;
    const rows = currentUserId
      ? (await Promise.all((await offlineStore.pending()).map(async (row) => ({
          row,
          ownerId: row.ownerId ?? ownerFor(row) ?? await inferLegacyOwner(row),
        })))).filter((item) => item.ownerId === currentUserId).map((item) => item.row)
      : [];
    const meta = currentUserId
      ? await withStore<{ lastSuccessfulSync?: string } | undefined>(META, 'readonly', (store) => store.get(`sync:${currentUserId}`))
      : undefined;
    const failed = rows.filter((row) => (row.attempts ?? 0) > 0);
    return {
      pending: rows.length,
      pendingUploads: rows.filter((row) => row.operation === 'insert' || row.operation === 'upsert').length,
      pendingUpdates: rows.filter((row) => row.operation === 'update').length,
      pendingDeletions: rows.filter((row) => row.operation === 'delete').length,
      failedOperations: failed.length,
      lastSuccessfulSync: meta?.lastSuccessfulSync ?? null,
      lastError: failed.at(-1)?.lastError ?? null,
    };
  },

  async cancelQueued(recordId: string, table: PendingWrite['table']): Promise<void> {
    const rows = await offlineStore.pending();
    await Promise.all(rows
      .filter((row) => row.table === table && row.payload.id === recordId)
      .map((row) => withStore(OUTBOX, 'readwrite', (store) => store.delete(row.id))));
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('hazri:offline-queue-changed'));
  },

  async readAllSnapshots(): Promise<Array<{ key: IDBValidKey; value: unknown }>> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(SNAPSHOTS, 'readonly');
      const store = tx.objectStore(SNAPSHOTS);
      const keys = store.getAllKeys();
      const values = store.getAll();
      tx.oncomplete = () => {
        db.close();
        resolve(keys.result.map((key, index) => ({ key, value: values.result[index] })));
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('OFFLINE_DB_READ_FAILED'));
      };
    });
  },

  async sync(): Promise<number> {
    if (syncInProgress || typeof navigator === 'undefined' || !navigator.onLine || !supabase) return 0;
    syncInProgress = true;
    let synced = 0;
    try {
      // getUser() verifies the cached session with Supabase before sending queued writes.
      const { data: authData, error: authError } = await supabase.auth.getUser();
      const currentUserId = authData.user?.id;
      if (authError || !currentUserId) {
        const status = authError ? (authError as { status?: number }).status : undefined;
        const message = authError?.message ?? 'SUPABASE_SESSION_NOT_VERIFIED';
        const invalidSession = status === 401 || status === 403 || /invalid jwt|session not found|refresh token.*not found|user not found|token.*expired/i.test(message);
        dispatchSyncError(invalidSession ? 'SESSION_EXPIRED_OR_REVOKED' : message);
        if (invalidSession) {
          // Stop exposing protected cached screens after the server rejects this session.
          await supabase.auth.signOut({ scope: 'local' });
          if (typeof window !== 'undefined') window.dispatchEvent(new Event('hazri:auth-invalid'));
        } else {
          if (typeof window !== 'undefined') window.dispatchEvent(new Event('hazri:supabase-unavailable'));
          scheduleRetry(15000);
        }
        return 0;
      }
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hazri:supabase-connected'));
      let syncFailed = false;

      const writes = await offlineStore.pending();
      for (const write of writes) {
        const ownerId = write.ownerId ?? ownerFor(write) ?? await inferLegacyOwner(write);
        // Keep another account's queued data isolated until that same account signs in again.
        if (!ownerId || ownerId !== currentUserId) continue;

        const nextAttempt = write.nextAttemptAt ? Date.parse(write.nextAttemptAt) : 0;
        if (nextAttempt > Date.now()) {
          scheduleRetry(nextAttempt - Date.now());
          continue;
        }

        try {
          const table = supabase.from(write.table) as any;
          let error: { message: string } | null = null;

          if (write.operation === 'upsert') {
            ({ error } = await table.upsert(
              write.payload,
              write.conflict ? { onConflict: write.conflict } : undefined
            ));
          } else if (write.operation === 'insert') {
            // All offline-created entities have stable UUIDs. Upsert makes replay after
            // a lost acknowledgement safe instead of creating a duplicate or blocking forever.
            if (typeof write.payload.id !== 'string') throw new Error('OFFLINE_INSERT_ID_MISSING');
            ({ error } = await table.upsert(write.payload, { onConflict: 'id' }));
          } else if (write.operation === 'update') {
            const { id, ...patch } = write.payload;
            let query = table.update(patch).eq('id', id);
            if (write.table === 'profiles') query = query.eq('id', currentUserId);
            else query = query.eq('user_id', currentUserId);
            const result = await query.select('id').maybeSingle();
            error = result.error;
            if (!error && !result.data) error = { message: 'SYNC_UPDATE_NOT_APPLIED_OR_NOT_AUTHORIZED' };
          } else {
            let query = table.delete().eq('id', write.payload.id);
            if (write.table !== 'profiles') query = query.eq('user_id', currentUserId);
            ({ error } = await query);
          }

          if (error) throw new Error(error.message);
          await withStore(OUTBOX, 'readwrite', (store) => store.delete(write.id));
          synced += 1;
          if (typeof window !== 'undefined') window.dispatchEvent(new Event('hazri:offline-queue-changed'));
        } catch (error) {
          syncFailed = true;
          const attempts = (write.attempts ?? 0) + 1;
          const delay = Math.min(1000 * (2 ** Math.min(attempts, 8)), MAX_RETRY_MS);
          const message = error instanceof Error ? error.message : 'SYNC_FAILED';
          const updated: PendingWrite = {
            ...write,
            ownerId,
            attempts,
            lastError: message,
            nextAttemptAt: new Date(Date.now() + delay).toISOString(),
          };
          await withStore(OUTBOX, 'readwrite', (store) => store.put(updated));
          dispatchSyncError(message);
          scheduleRetry(delay);
          break;
        }
      }

      if (!syncFailed) {
        await withStore(META, 'readwrite', (store) => store.put({ lastSuccessfulSync: new Date().toISOString() }, `sync:${currentUserId}`));
      }
      if (synced > 0 && typeof window !== 'undefined') {
        window.dispatchEvent(new Event('hazri:offline-synced'));
      }
      return synced;
    } finally {
      syncInProgress = false;
    }
  },
};

if (typeof window !== 'undefined') {
  const syncWhenReady = () => { void offlineStore.sync(); };
  window.addEventListener('online', syncWhenReady);
  if (navigator.onLine) syncWhenReady();
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncWhenReady();
  });
  window.addEventListener('focus', syncWhenReady);
}
