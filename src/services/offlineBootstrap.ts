import { supabase } from '../lib/supabase';
import { getTodayISO } from '../lib/date';
import { offlineStore } from './offlineStore';

const PAGE_SIZE = 1000;

async function fetchAll(table: 'attendance' | 'lesson_records', columns: string) {
  if (!supabase) return [];
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase.from(table).select(columns).range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

/**
 * Warm the device's local database while the authenticated session is online.
 * The same query keys are used by React Query hooks, so their data can render
 * immediately when the network is unavailable.
 */
export async function warmOfflineData(userId: string): Promise<void> {
  if (!supabase || !navigator.onLine) return;

  const [classesResult, activeStudentsResult, allStudentsResult, attendanceRows, lessonRows] = await Promise.all([
    supabase.from('classes').select('id, user_id, name, sort_order, created_at').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
    supabase.from('students').select('id, user_id, class_id, name, father_name, roll_no, phone, is_active, created_at, updated_at').eq('is_active', true).order('name', { ascending: true }),
    supabase.from('students').select('id, user_id, class_id, name, father_name, roll_no, phone, is_active, created_at, updated_at').order('name', { ascending: true }),
    fetchAll('attendance', 'id, user_id, student_id, attendance_date, status, created_at, updated_at'),
    fetchAll('lesson_records', 'id, user_id, student_id, record_date, lesson_type, heard, lines_count, mistakes_count, grade, note, created_at, updated_at'),
  ]);

  if (classesResult.error) throw classesResult.error;
  if (activeStudentsResult.error) throw activeStudentsResult.error;
  if (allStudentsResult.error) throw allStudentsResult.error;

  const classes = classesResult.data ?? [];
  const activeStudents = activeStudentsResult.data ?? [];
  const allStudents = allStudentsResult.data ?? [];
  const today = getTodayISO();

  await Promise.all([
    offlineStore.saveSnapshot(JSON.stringify(['classes', userId]), classes),
    offlineStore.saveSnapshot(JSON.stringify(['students', userId, { includeArchived: false }]), activeStudents),
    offlineStore.saveSnapshot(JSON.stringify(['students', userId, { includeArchived: true }]), allStudents),
    offlineStore.saveSnapshot(JSON.stringify(['attendance', 'all', userId]), attendanceRows),
    offlineStore.saveSnapshot(JSON.stringify(['lesson_records', 'all', userId]), lessonRows),
    offlineStore.saveSnapshot(JSON.stringify(['attendance', 'byDate', userId, today]), attendanceRows.filter((r: any) => r.attendance_date === today)),
    offlineStore.saveSnapshot(JSON.stringify(['lesson_records', 'byDate', userId, today]), lessonRows.filter((r: any) => r.record_date === today)),
  ]);
}
