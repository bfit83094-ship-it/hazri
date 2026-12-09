import { supabase } from '../lib/supabase';
import { getTodayISO } from '../lib/date';
import { offlineStore } from './offlineStore';

const PAGE_SIZE = 1000;
const STUDENT_COLUMNS = 'id, user_id, class_id, name, father_name, roll_no, phone, is_active, created_at, updated_at';
const ATTENDANCE_COLUMNS = 'id, user_id, student_id, attendance_date, status, created_at, updated_at';
const LESSON_COLUMNS = 'id, user_id, student_id, record_date, lesson_type, heard, lines_count, mistakes_count, grade, note, created_at, updated_at';
type OfflineRow = Record<string, unknown>;

async function fetchAll(table: 'students' | 'classes' | 'attendance' | 'lesson_records', columns: string, userId: string): Promise<OfflineRow[]> {
  if (!supabase) throw new Error('SUPABASE_NOT_CONFIGURED');
  const rows: OfflineRow[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let query = supabase.from(table).select(columns).eq('user_id', userId);
    if (table === 'students') query = query.order('name', { ascending: true });
    else if (table === 'classes') query = query.order('sort_order', { ascending: true }).order('created_at', { ascending: true });
    else query = query.order('created_at', { ascending: true });
    const { data, error } = await query.range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as unknown as OfflineRow[]));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

async function verifyAccount(userId: string): Promise<void> {
  if (!supabase) throw new Error('SUPABASE_NOT_CONFIGURED');
  if (!navigator.onLine) throw new Error('OFFLINE_DOWNLOAD_REQUIRES_INTERNET');
  const { data, error } = await supabase.auth.getUser();
  if (error || data.user?.id !== userId) throw new Error('OFFLINE_DOWNLOAD_AUTH_REQUIRED');
}

/** Explicit full download; every snapshot is marked verified only after a successful server fetch. */
export async function downloadAllOfflineData(userId: string, onProgress?: (message: string) => void): Promise<{ classes: number; students: number; attendance: number; lessonRecords: number }> {
  await verifyAccount(userId);
  onProgress?.('کلاسیں، طلبہ اور تمام ہسٹری ڈاؤن لوڈ ہو رہی ہے…');
  const [classes, students, attendance, lessonRecords] = await Promise.all([
    fetchAll('classes', 'id, user_id, name, sort_order, created_at', userId),
    fetchAll('students', STUDENT_COLUMNS, userId),
    fetchAll('attendance', ATTENDANCE_COLUMNS, userId),
    fetchAll('lesson_records', LESSON_COLUMNS, userId),
  ]);
  await verifyAccount(userId);
  onProgress?.('ڈیٹا فون میں محفوظ کیا جا رہا ہے…');
  const today = getTodayISO();
  const snapshots: Array<[string, OfflineRow[]]> = [
    [JSON.stringify(['classes', userId]), classes],
    [JSON.stringify(['students', userId, { includeArchived: false }]), students.filter(row => row.is_active === true)],
    [JSON.stringify(['students', userId, { includeArchived: true }]), students],
    [JSON.stringify(['attendance', 'all', userId]), attendance],
    [JSON.stringify(['attendance', 'byDate', userId, today]), attendance.filter(row => row.attendance_date === today)],
    [JSON.stringify(['lesson_records', 'all', userId]), lessonRecords],
    [JSON.stringify(['lesson_records', 'byDate', userId, today]), lessonRecords.filter(row => row.record_date === today)],
  ];
  for (const [key, rows] of snapshots) await offlineStore.saveVerifiedSnapshot(key, rows);
  if (typeof window !== 'undefined') {
    for (const [key, value] of snapshots) window.dispatchEvent(new CustomEvent('hazri:offline-cache-updated', { detail: { key: JSON.parse(key), value } }));
    window.dispatchEvent(new Event('hazri:offline-download-complete'));
  }
  return { classes: classes.length, students: students.filter(row => row.is_active === true).length, attendance: attendance.length, lessonRecords: lessonRecords.length };
}

/** Best-effort background cache warming; manual download reports failures in the UI. */
export async function warmOfflineData(userId: string): Promise<void> {
  if (!supabase || !navigator.onLine || !userId) return;
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error || data.user?.id !== userId) return;
    const [classes, students, attendance, lessons] = await Promise.all([
      fetchAll('classes', 'id, user_id, name, sort_order, created_at', userId),
      fetchAll('students', STUDENT_COLUMNS, userId),
      fetchAll('attendance', ATTENDANCE_COLUMNS, userId),
      fetchAll('lesson_records', LESSON_COLUMNS, userId),
    ]);
    const save = async (key: string, rows: OfflineRow[]) => {
      const old = await offlineStore.readSnapshot<OfflineRow[]>(key);
      if (rows.length === 0 && old?.length) return;
      await offlineStore.saveVerifiedSnapshot(key, rows);
    };
    await save(JSON.stringify(['classes', userId]), classes);
    await save(JSON.stringify(['students', userId, { includeArchived: false }]), students.filter(row => row.is_active === true));
    await save(JSON.stringify(['students', userId, { includeArchived: true }]), students);
    await save(JSON.stringify(['attendance', 'all', userId]), attendance);
    await save(JSON.stringify(['attendance', 'byDate', userId, getTodayISO()]), attendance.filter(row => row.attendance_date === getTodayISO()));
    await save(JSON.stringify(['lesson_records', 'all', userId]), lessons);
    await save(JSON.stringify(['lesson_records', 'byDate', userId, getTodayISO()]), lessons.filter(row => row.record_date === getTodayISO()));
  } catch (error) {
    console.warn('Hazri offline cache warm skipped:', error);
  }
}
