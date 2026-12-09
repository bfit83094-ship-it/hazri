import { supabase } from '../lib/supabase';
import { getTodayISO } from '../lib/date';
import { offlineStore } from './offlineStore';

const PAGE_SIZE = 1000;

async function fetchAll(table: 'attendance' | 'lesson_records', columns: string, userId: string) {
  if (!supabase) return [];
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase.from(table).select(columns).eq('user_id', userId).order('created_at', { ascending: true }).range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as unknown as Record<string, unknown>[]));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

/**
 * Cache each data group independently. A missing optional/history table must
 * never prevent the core classes and student lists from being stored offline.
 */
export async function warmOfflineData(userId: string): Promise<void> {
  if (!supabase || !navigator.onLine || !userId) return;
  // Never warm a user's cache from an unverified/stale auth state. Supabase can
  // return an empty RLS result when the local session has not been restored yet.
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || authData.user?.id !== userId) {
    console.warn('Hazri offline cache warm skipped: authenticated user could not be verified.');
    return;
  }
  const saveNonDestructive = async (key: string, rows: Record<string, unknown>[]) => {
    const existing = await offlineStore.readSnapshot<Record<string, unknown>[]>(key);
    if (rows.length === 0 && existing && existing.length > 0) {
      console.warn('Hazri offline cache kept previous non-empty snapshot:', key);
      return;
    }
    await offlineStore.saveVerifiedSnapshot(key, rows);
  };
  const today = getTodayISO();
  const results = await Promise.allSettled([
    (async () => {
      const { data, error } = await supabase.from('classes')
        .select('id, user_id, name, sort_order, created_at').eq('user_id', userId)
        .order('sort_order', { ascending: true }).order('created_at', { ascending: true });
      if (error) throw error;
      await saveNonDestructive(JSON.stringify(['classes', userId]), (data ?? []) as unknown as Record<string, unknown>[]);
      return 'classes';
    })(),
    (async () => {
      const { data, error } = await supabase.from('students')
        .select('id, user_id, class_id, name, father_name, roll_no, phone, is_active, created_at, updated_at')
        .eq('user_id', userId).eq('is_active', true).order('name', { ascending: true });
      if (error) throw error;
      await saveNonDestructive(JSON.stringify(['students', userId, { includeArchived: false }]), (data ?? []) as unknown as Record<string, unknown>[]);
      return 'active students';
    })(),
    (async () => {
      const { data, error } = await supabase.from('students')
        .select('id, user_id, class_id, name, father_name, roll_no, phone, is_active, created_at, updated_at')
        .eq('user_id', userId).order('name', { ascending: true });
      if (error) throw error;
      await saveNonDestructive(JSON.stringify(['students', userId, { includeArchived: true }]), (data ?? []) as unknown as Record<string, unknown>[]);
      return 'all students';
    })(),
    (async () => {
      const rows = await fetchAll('attendance', 'id, user_id, student_id, attendance_date, status, created_at, updated_at', userId);
      await saveNonDestructive(JSON.stringify(['attendance', 'all', userId]), rows);
      await saveNonDestructive(JSON.stringify(['attendance', 'byDate', userId, today]), rows.filter((r) => r.attendance_date === today));
      return 'attendance history';
    })(),
    (async () => {
      const rows = await fetchAll('lesson_records', 'id, user_id, student_id, record_date, lesson_type, heard, lines_count, mistakes_count, grade, note, created_at, updated_at', userId);
      await saveNonDestructive(JSON.stringify(['lesson_records', 'all', userId]), rows);
      await saveNonDestructive(JSON.stringify(['lesson_records', 'byDate', userId, today]), rows.filter((r) => r.record_date === today));
      return 'lesson history';
    })(),
  ]);
  const failures = results.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
  const successes = results.filter((result) => result.status === 'fulfilled').map((result) => (result as PromiseFulfilledResult<string>).value);
  if (successes.length) console.info('Hazri offline cache refreshed:', successes.join(', '));
  if (failures.length) console.error('Some Hazri offline data could not be cached:', failures.map((item) => item.reason));
}
