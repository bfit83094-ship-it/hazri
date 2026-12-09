import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type { AttendanceRecord, AttendanceStatus } from '../types/db';
import { previewStore } from './previewStore';
import { offlineStore } from './offlineStore';

export const attendanceService = {
  async listByDate(date: string): Promise<AttendanceRecord[]> {
    if (!isSupabaseConfigured || !supabase) return previewStore.listAttendanceByDate(date);
    const { data, error } = await supabase.from('attendance')
      .select('id, user_id, student_id, attendance_date, status, created_at, updated_at')
      .eq('attendance_date', date);
    if (error) throw error;
    return data ?? [];
  },

  async upsertAttendance(userId: string, studentId: string, date: string, status: AttendanceStatus): Promise<AttendanceRecord> {
    if (!isSupabaseConfigured || !supabase) return previewStore.upsertAttendance(studentId, date, status);
    const payload = { user_id: userId, student_id: studentId, attendance_date: date, status };
    if (!navigator.onLine) {
      await offlineStore.enqueue({ table: 'attendance', operation: 'upsert', payload, conflict: 'student_id,attendance_date' });
      const now = new Date().toISOString();
      return { id: `offline-${studentId}-${date}`, ...payload, created_at: now, updated_at: now } as AttendanceRecord;
    }
    const { data, error } = await supabase.from('attendance').upsert(payload, { onConflict: 'student_id,attendance_date' })
      .select('id, user_id, student_id, attendance_date, status, created_at, updated_at').single();
    if (error) throw error;
    return data;
  },

  async markAllPresent(userId: string, studentIds: string[], date: string): Promise<AttendanceRecord[]> {
    if (!studentIds.length) return [];
    if (!isSupabaseConfigured || !supabase) return previewStore.markAllPresent(studentIds, date);
    const rows = studentIds.map((studentId) => ({ user_id: userId, student_id: studentId, attendance_date: date, status: 'present' as const }));
    if (!navigator.onLine) {
      for (const payload of rows) await offlineStore.enqueue({ table: 'attendance', operation: 'upsert', payload, conflict: 'student_id,attendance_date' });
      const now = new Date().toISOString();
      return rows.map((row) => ({ id: `offline-${row.student_id}-${date}`, ...row, created_at: now, updated_at: now } as AttendanceRecord));
    }
    const { data, error } = await supabase.from('attendance').upsert(rows, { onConflict: 'student_id,attendance_date' })
      .select('id, user_id, student_id, attendance_date, status, created_at, updated_at');
    if (error) throw error;
    return data ?? [];
  },

  async listByStudent(studentId: string, startDate?: string | null, endDate?: string | null): Promise<AttendanceRecord[]> {
    if (!isSupabaseConfigured || !supabase) {
      return previewStore.listAttendanceByStudent(studentId).filter((r) => (!startDate || r.attendance_date >= startDate) && (!endDate || r.attendance_date <= endDate));
    }
    let query = supabase.from('attendance').select('id, user_id, student_id, attendance_date, status, created_at, updated_at')
      .eq('student_id', studentId).order('attendance_date', { ascending: false });
    if (startDate) query = query.gte('attendance_date', startDate);
    if (endDate) query = query.lte('attendance_date', endDate);
    const { data, error } = await query;
    if (error) throw error;
    return data ?? [];
  },
};
