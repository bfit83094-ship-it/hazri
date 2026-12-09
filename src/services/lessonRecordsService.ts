import { normalizeLessonPayload } from '../lib/grades';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type { LessonRecord, LessonUpsertInput } from '../types/db';
import { previewStore } from './previewStore';
import { offlineStore, isNetworkFailure } from './offlineStore';

const columns = 'id, user_id, student_id, record_date, lesson_type, heard, lines_count, mistakes_count, grade, note, created_at, updated_at';

async function cacheLessonRecord(record: LessonRecord): Promise<void> {
  const masterKey = JSON.stringify(['lesson_records', 'all', record.user_id]);
  const dateKey = JSON.stringify(['lesson_records', 'byDate', record.user_id, record.record_date]);
  const studentDateKey = JSON.stringify(['lesson_records', 'byStudentDate', record.user_id, record.student_id, record.record_date]);
  const master = await offlineStore.readSnapshot<LessonRecord[]>(masterKey) ?? [];
  const dateRows = await offlineStore.readSnapshot<LessonRecord[]>(dateKey) ?? [];
  const studentDateRows = await offlineStore.readSnapshot<LessonRecord[]>(studentDateKey) ?? [];
  const merge = (rows: LessonRecord[]) => [
    ...rows.filter((row) => !(row.student_id === record.student_id && row.record_date === record.record_date && row.lesson_type === record.lesson_type)),
    record,
  ];
  await offlineStore.saveSnapshot(masterKey, merge(master));
  await offlineStore.saveSnapshot(dateKey, merge(dateRows));
  await offlineStore.saveSnapshot(studentDateKey, merge(studentDateRows));
}

function localLessonRecord(payload: Omit<LessonRecord, 'id' | 'created_at' | 'updated_at'>): LessonRecord {
  const now = new Date().toISOString();
  return {
    id: `offline-${payload.student_id}-${payload.record_date}-${payload.lesson_type}`,
    ...payload,
    created_at: now,
    updated_at: now,
  };
}

export const lessonRecordsService = {
  async listByDate(date: string): Promise<LessonRecord[]> {
    if (!isSupabaseConfigured || !supabase) return previewStore.listLessonsByDate(date);
    const { data, error } = await supabase.from('lesson_records').select(columns).eq('record_date', date);
    if (error) throw error;
    return data ?? [];
  },

  async getByStudentAndDate(studentId: string, date: string): Promise<LessonRecord[]> {
    if (!isSupabaseConfigured || !supabase) return previewStore.getLessonsByStudentAndDate(studentId, date);
    const { data, error } = await supabase.from('lesson_records').select(columns).eq('student_id', studentId).eq('record_date', date);
    if (error) throw error;
    return data ?? [];
  },

  async upsertLessonRecord(userId: string, input: LessonUpsertInput): Promise<LessonRecord> {
    const normalized = normalizeLessonPayload(input);
    if (!isSupabaseConfigured || !supabase) return previewStore.upsertLessonRecord(normalized);
    const payload = {
      user_id: userId, student_id: normalized.student_id, record_date: normalized.record_date,
      lesson_type: normalized.lesson_type, heard: normalized.heard, lines_count: normalized.lines_count,
      mistakes_count: normalized.mistakes_count, grade: normalized.grade, note: normalized.note,
    };
    if (!navigator.onLine) {
      await offlineStore.enqueue({ table: 'lesson_records', operation: 'upsert', payload, conflict: 'student_id,record_date,lesson_type' });
      const record = localLessonRecord(payload);
      await cacheLessonRecord(record);
      return record;
    }
    try {
      const { data, error } = await supabase.from('lesson_records').upsert(payload, { onConflict: 'student_id,record_date,lesson_type' }).select(columns).single();
      if (error) throw error;
      await cacheLessonRecord(data);
      return data;
    } catch (error) {
      if (!isNetworkFailure(error)) throw error;
      await offlineStore.enqueue({ table: 'lesson_records', operation: 'upsert', payload, conflict: 'student_id,record_date,lesson_type' });
      const record = localLessonRecord(payload);
      await cacheLessonRecord(record);
      return record;
    }
  },

  async listByStudent(studentId: string, startDate?: string | null, endDate?: string | null): Promise<LessonRecord[]> {
    if (!isSupabaseConfigured || !supabase) {
      return previewStore.listLessonsByStudent(studentId).filter((record) => (!startDate || record.record_date >= startDate) && (!endDate || record.record_date <= endDate));
    }
    let query = supabase.from('lesson_records').select(columns).eq('student_id', studentId).order('record_date', { ascending: false });
    if (startDate) query = query.gte('record_date', startDate);
    if (endDate) query = query.lte('record_date', endDate);
    const { data, error } = await query;
    if (error) throw error;
    return data ?? [];
  },
};
