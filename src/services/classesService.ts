import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type { ClassItem, Student } from '../types/db';
import { previewStore } from './previewStore';
import { offlineStore, isNetworkFailure } from './offlineStore';

const key = (userId: string) => JSON.stringify(['classes', userId]);
const makeId = () => crypto.randomUUID();

async function cachedClassContext(id: string) {
  const snapshots = await offlineStore.readAllSnapshots();
  for (const item of snapshots) {
    if (typeof item.key === 'string' && item.key.startsWith('["classes",')) {
      const rows = item.value as ClassItem[];
      const found = rows?.find((row) => row.id === id);
      if (found) return { userId: found.user_id, rows };
    }
  }
  return null;
}

async function createClassOffline(payload: ClassItem): Promise<ClassItem> {
  await offlineStore.enqueue({ table: 'classes', operation: 'insert', payload: { ...payload } });
  const rows = await offlineStore.readSnapshot<ClassItem[]>(key(payload.user_id)) ?? [];
  await offlineStore.saveSnapshot(key(payload.user_id), [...rows.filter((row) => row.id !== payload.id), payload]);
  return payload;
}

async function updateClassOffline(id: string, patch: { name?: string; sort_order?: number }): Promise<ClassItem> {
  const context = await cachedClassContext(id);
  if (!context) throw new Error('OFFLINE_CACHE_MISS');
  const next = context.rows.map((row) => row.id === id ? { ...row, ...patch, name: patch.name?.trim() ?? row.name } : row);
  const result = next.find((row) => row.id === id)!;
  const pending = await offlineStore.pending();
  if (pending.some((write) => write.table === 'classes' && write.operation === 'insert' && write.payload.id === id)) {
    await offlineStore.cancelQueued(id, 'classes');
    await offlineStore.enqueue({ table: 'classes', operation: 'insert', payload: { ...result } });
  } else {
    await offlineStore.enqueue({ table: 'classes', operation: 'update', payload: { id, user_id: context.userId, ...patch, ...(patch.name ? { name: patch.name.trim() } : {}) } });
  }
  await offlineStore.saveSnapshot(key(context.userId), next);
  return result;
}

async function deleteClassOffline(id: string): Promise<void> {
  const context = await cachedClassContext(id);
  if (!context) throw new Error('OFFLINE_CACHE_MISS');
  const snapshots = await offlineStore.readAllSnapshots();
  const students = snapshots
    .filter((item) => typeof item.key === 'string' && item.key.startsWith('["students",'))
    .flatMap((item) => item.value as Student[]);
  if (students.some((student) => student.class_id === id)) throw new Error('CLASS_HAS_STUDENTS');
  const pending = await offlineStore.pending();
  if (pending.some((write) => write.table === 'classes' && write.operation === 'insert' && write.payload.id === id)) {
    await offlineStore.cancelQueued(id, 'classes');
  } else {
    await offlineStore.enqueue({ table: 'classes', operation: 'delete', payload: { id, user_id: context.userId } });
  }
  await offlineStore.saveSnapshot(key(context.userId), context.rows.filter((row) => row.id !== id));
}

export const classesService = {
  async listClasses(userId?: string): Promise<ClassItem[]> {
    if (!isSupabaseConfigured || !supabase) return previewStore.listClasses();
    let query = supabase.from('classes').select('id, user_id, name, sort_order, created_at');
    if (userId) query = query.eq('user_id', userId);
    const { data, error } = await query
      .order('sort_order', { ascending: true }).order('created_at', { ascending: true });
    if (error) throw error;
    return data ?? [];
  },

  async createClass(userId: string, name: string, sortOrder: number): Promise<ClassItem> {
    if (!isSupabaseConfigured || !supabase) return previewStore.createClass(name);
    const payload: ClassItem = { id: makeId(), user_id: userId, name: name.trim(), sort_order: sortOrder, created_at: new Date().toISOString() };
    if (!navigator.onLine) return createClassOffline(payload);
    try {
      const { data, error } = await supabase.from('classes').insert(payload)
        .select('id, user_id, name, sort_order, created_at').single();
      if (error) {
        if (error.code === '23505') throw new Error('CLASS_DUPLICATE');
        throw error;
      }
      const rows = await offlineStore.readSnapshot<ClassItem[]>(key(userId)) ?? [];
      await offlineStore.saveSnapshot(key(userId), [...rows.filter((row) => row.id !== data.id), data]);
      return data;
    } catch (error) {
      if (!isNetworkFailure(error)) throw error;
      return createClassOffline(payload);
    }
  },

  async updateClass(id: string, patch: { name?: string; sort_order?: number }): Promise<ClassItem> {
    if (!isSupabaseConfigured || !supabase) return previewStore.updateClass(id, patch);
    if (!navigator.onLine) return updateClassOffline(id, patch);
    const updatePayload: { name?: string; sort_order?: number } = {};
    if (patch.name !== undefined) updatePayload.name = patch.name.trim();
    if (patch.sort_order !== undefined) updatePayload.sort_order = patch.sort_order;
    try {
      const { data, error } = await supabase.from('classes').update(updatePayload).eq('id', id)
        .select('id, user_id, name, sort_order, created_at').single();
      if (error) {
        if (error.code === '23505') throw new Error('CLASS_DUPLICATE');
        throw error;
      }
      const context = await cachedClassContext(id);
      if (context) await offlineStore.saveSnapshot(key(context.userId), context.rows.map((row) => row.id === id ? data : row));
      return data;
    } catch (error) {
      if (!isNetworkFailure(error)) throw error;
      return updateClassOffline(id, patch);
    }
  },

  async reorderClasses(items: { id: string; sort_order: number }[]): Promise<void> {
    if (!isSupabaseConfigured || !supabase) {
      previewStore.reorderClasses(items.map((item) => item.id));
      return;
    }
    // Each row update has its own network fallback and is safe to replay.
    for (const item of items) {
      await classesService.updateClass(item.id, { sort_order: item.sort_order });
    }
  },

  async deleteClass(id: string): Promise<void> {
    if (!isSupabaseConfigured || !supabase) { previewStore.deleteClass(id); return; }
    if (!navigator.onLine) return deleteClassOffline(id);
    try {
      const { count, error: countError } = await supabase.from('students').select('id', { count: 'exact', head: true }).eq('class_id', id);
      if (countError) throw countError;
      if ((count ?? 0) > 0) throw new Error('CLASS_HAS_STUDENTS');
      const { error } = await supabase.from('classes').delete().eq('id', id);
      if (error) throw error;
      const context = await cachedClassContext(id);
      if (context) await offlineStore.saveSnapshot(key(context.userId), context.rows.filter((row) => row.id !== id));
    } catch (error) {
      if (!isNetworkFailure(error)) throw error;
      await deleteClassOffline(id);
    }
  },
};
