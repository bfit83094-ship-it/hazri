import { normalizeLessonPayload } from '../lib/grades';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type { LessonRecord, LessonUpsertInput } from '../types/db';
import { previewStore } from './previewStore';
import { offlineStore } from './offlineStore';

const columns = 'id, user_id, student_id, record_date, lesson_type, heard, lines_count, mistakes_count, grade, note, created_at, updated_at';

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
      const now = new Date().toISOString();
      return { id: `offline-${normalized.student_id}-${normalized.record_date}-${normalized.lesson_type}`, ...payload, created_at: now, updated_at: now } as LessonRecord;
    }
    const { data, error } = await supabase.from('lesson_records').upsert(payload, { onConflict: 'student_id,record_date,lesson_type' }).select(columns).single();
    if (error) throw error;
    return data;
  },
  async listByStudent(studentId: string, startDate?: string | null, endDate?: string | null): Promise<LessonRecord[]> {
    if (!isSupabaseConfigured || !supabase) {
      return previewStore.listLessonsByStudent(studentId).filter((r) => (!startDate || r.record_date >= startDate) && (!endDate || r.record_date <= endDate));
    }
    let query = supabase.from('lesson_records').select(columns).eq('student_id', studentId).order('record_date', { ascending: false });
    if (startDate) query = query.gte('record_date', startDate);
    if (endDate) query = query.lte('record_date', endDate);
    const { data, error } = await query;
    if (error) throw error;
    return data ?? [];
  },
};
