import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type { ClassItem } from '../types/db';
import { previewStore } from './previewStore';
import { offlineStore } from './offlineStore';

const classesKey = (userId: string) => JSON.stringify(['classes', userId]);
const localId = () => crypto.randomUUID();

export const classesService = {
  async listClasses(): Promise<ClassItem[]> {
    if (!isSupabaseConfigured || !supabase) return previewStore.listClasses();
    const { data, error } = await supabase.from('classes').select('id, user_id, name, sort_order, created_at').order('sort_order', { ascending: true }).order('created_at', { ascending: true });
    if (error) throw error;
    return data ?? [];
  },
  async createClass(userId: string, name: string, sortOrder: number): Promise<ClassItem> {
    if (!isSupabaseConfigured || !supabase) return previewStore.createClass(name);
    const payload = { id: localId(), user_id: userId, name: name.trim(), sort_order: sortOrder, created_at: new Date().toISOString() };
    if (!navigator.onLine) {
      await offlineStore.enqueue({ table: 'classes', operation: 'insert', payload });
      const list = await offlineStore.readSnapshot<ClassItem[]>(classesKey(userId)) ?? [];
      await offlineStore.saveSnapshot(classesKey(userId), [...list, payload]);
      return payload;
    }
    const { data, error } = await supabase.from('classes').insert(payload).select('id, user_id, name, sort_order, created_at').single();
    if (error) { if (error.code === '23505') throw new Error('CLASS_DUPLICATE'); throw error; }
    return data;
  },
  async updateClass(id: string, patch: { name?: string; sort_order?: number }): Promise<ClassItem> {
    if (!isSupabaseConfigured || !supabase) return previewStore.updateClass(id, patch);
    const updatePayload: { name?: string; sort_order?: number } = {};
    if (patch.name !== undefined) updatePayload.name = patch.name.trim();
    if (patch.sort_order !== undefined) updatePayload.sort_order = patch.sort_order;
    if (!navigator.onLine) {
      const list = await offlineStore.pending();
      const queuedInsert = list.some((w) => w.table === 'classes' && w.operation === 'insert' && w.payload.id === id);
      if (!queuedInsert) await offlineStore.enqueue({ table: 'classes', operation: 'update', payload: { id, ...updatePayload } });
      const snapshots = await offlineStore.readSnapshot<Record<string, unknown>[]>(classesKeyFromPending(list, id)) ;
      void snapshots;
      const all = await offlineStore.readAllSnapshots?.();
      void all;
      const userId = list.find((w) => w.table === 'classes' && w.payload.id === id)?.payload.user_id as string | undefined;
      const key = userId ? classesKey(userId) : '';
      if (key) {
        const rows = await offlineStore.readSnapshot<ClassItem[]>(key) ?? [];
        const next = rows.map((row) => row.id === id ? { ...row, ...updatePayload } : row);
        await offlineStore.saveSnapshot(key, next);
        return next.find((row) => row.id === id)!;
      }
      throw new Error('OFFLINE_CACHE_MISS');
    }
    const { data, error } = await supabase.from('classes').update(updatePayload).eq('id', id).select('id, user_id, name, sort_order, created_at').single();
    if (error) { if (error.code === '23505') throw new Error('CLASS_DUPLICATE'); throw error; }
    return data;
  },
  async reorderClasses(items: { id: string; sort_order: number }[]): Promise<void> {
    if (!isSupabaseConfigured || !supabase) { previewStore.reorderClasses(items.map((i) => i.id)); return; }
    if (!navigator.onLine) {
      const pending = await offlineStore.pending();
      for (const item of items) {
        const row = pending.find((w) => w.table === 'classes' && w.operation === 'insert' && w.payload.id === item.id);
        if (!row) await offlineStore.enqueue({ table: 'classes', operation: 'update', payload: { id: item.id, sort_order: item.sort_order } });
      }
      const keyEntry = pending.find((w) => w.table === 'classes');
      const userId = keyEntry?.payload.user_id as string | undefined;
      if (userId) {
        const rows = await offlineStore.readSnapshot<ClassItem[]>(classesKey(userId)) ?? [];
        const order = new Map(items.map((i) => [i.id, i.sort_order]));
        await offlineStore.saveSnapshot(classesKey(userId), rows.map((row) => ({ ...row, sort_order: order.get(row.id) ?? row.sort_order })).sort((a,b)=>a.sort_order-b.sort_order));
      }
      return;
    }
    await Promise.all(items.map(async (item) => { const { error } = await supabase!.from('classes').update({ sort_order: item.sort_order }).eq('id', item.id); if (error) throw error; }));
  },
  async deleteClass(id: string): Promise<void> {
    if (!isSupabaseConfigured || !supabase) { previewStore.deleteClass(id); return; }
    if (!navigator.onLine) {
      const pending = await offlineStore.pending();
      const userId = pending.find((w) => w.table === 'classes' && w.payload.id === id)?.payload.user_id as string | undefined;
      const insert = pending.find((w) => w.table === 'classes' && w.operation === 'insert' && w.payload.id === id);
      if (insert) {
        // A class created and deleted before sync never needs to reach the server.
        await offlineStore.cancelQueued(id, 'classes');
      } else {
        await offlineStore.enqueue({ table: 'classes', operation: 'delete', payload: { id } });
      }
      if (userId) {
        const rows = await offlineStore.readSnapshot<ClassItem[]>(classesKey(userId)) ?? [];
        await offlineStore.saveSnapshot(classesKey(userId), rows.filter((row) => row.id !== id));
      }
      return;
    }
    const { count, error: countError } = await supabase.from('students').select('id', { count: 'exact', head: true }).eq('class_id', id);
    if (countError) throw countError;
    if ((count ?? 0) > 0) throw new Error('CLASS_HAS_STUDENTS');
    const { error } = await supabase.from('classes').delete().eq('id', id);
    if (error) { if (error.code === '23503') throw new Error('CLASS_HAS_STUDENTS'); throw error; }
  },
};
function classesKeyFromPending(_pending: unknown[], _id: string) { return ''; }
