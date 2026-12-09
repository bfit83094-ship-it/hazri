import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type { AttendanceRecord, AttendanceStatus } from '../types/db';
import { previewStore } from './previewStore';
import { offlineStore, isNetworkFailure } from './offlineStore';

async function cacheAttendanceRecord(record: AttendanceRecord): Promise<void> {
  const masterKey = JSON.stringify(['attendance', 'all', record.user_id]);
  const dateKey = JSON.stringify(['attendance', 'byDate', record.user_id, record.attendance_date]);
  const master = await offlineStore.readSnapshot<AttendanceRecord[]>(masterKey) ?? [];
  const dateRows = await offlineStore.readSnapshot<AttendanceRecord[]>(dateKey) ?? [];
  const merge = (rows: AttendanceRecord[]) => [
    ...rows.filter((row) => !(row.student_id === record.student_id && row.attendance_date === record.attendance_date)),
    record,
  ];
  await offlineStore.saveSnapshot(masterKey, merge(master));
  await offlineStore.saveSnapshot(dateKey, merge(dateRows));
}

function localAttendance(userId: string, studentId: string, date: string, status: AttendanceStatus): AttendanceRecord {
  const now = new Date().toISOString();
  return {
    id: `offline-${studentId}-${date}`, user_id: userId, student_id: studentId,
    attendance_date: date, status, created_at: now, updated_at: now,
  };
}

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
      const record = localAttendance(userId, studentId, date, status);
      await cacheAttendanceRecord(record);
      return record;
    }
    try {
      const { data, error } = await supabase.from('attendance').upsert(payload, { onConflict: 'student_id,attendance_date' })
        .select('id, user_id, student_id, attendance_date, status, created_at, updated_at').single();
      if (error) throw error;
      await cacheAttendanceRecord(data);
      return data;
    } catch (error) {
      if (!isNetworkFailure(error)) throw error;
      await offlineStore.enqueue({ table: 'attendance', operation: 'upsert', payload, conflict: 'student_id,attendance_date' });
      const record = localAttendance(userId, studentId, date, status);
      await cacheAttendanceRecord(record);
      return record;
    }
  },

  async markAllPresent(userId: string, studentIds: string[], date: string): Promise<AttendanceRecord[]> {
    if (!studentIds.length) return [];
    if (!isSupabaseConfigured || !supabase) return previewStore.markAllPresent(studentIds, date);
    const rows = studentIds.map((studentId) => ({ user_id: userId, student_id: studentId, attendance_date: date, status: 'present' as const }));
    if (!navigator.onLine) {
      const records: AttendanceRecord[] = [];
      for (const payload of rows) {
        await offlineStore.enqueue({ table: 'attendance', operation: 'upsert', payload, conflict: 'student_id,attendance_date' });
        const record = localAttendance(userId, payload.student_id, date, 'present');
        await cacheAttendanceRecord(record);
        records.push(record);
      }
      return records;
    }
    try {
      const { data, error } = await supabase.from('attendance').upsert(rows, { onConflict: 'student_id,attendance_date' })
        .select('id, user_id, student_id, attendance_date, status, created_at, updated_at');
      if (error) throw error;
      for (const record of data ?? []) await cacheAttendanceRecord(record);
      return data ?? [];
    } catch (error) {
      if (!isNetworkFailure(error)) throw error;
      const records: AttendanceRecord[] = [];
      for (const payload of rows) {
        await offlineStore.enqueue({ table: 'attendance', operation: 'upsert', payload, conflict: 'student_id,attendance_date' });
        const record = localAttendance(userId, payload.student_id, date, 'present');
        await cacheAttendanceRecord(record);
        records.push(record);
      }
      return records;
    }
  },

  async listByStudent(studentId: string, startDate?: string | null, endDate?: string | null): Promise<AttendanceRecord[]> {
    if (!isSupabaseConfigured || !supabase) {
      return previewStore.listAttendanceByStudent(studentId).filter((record) => (!startDate || record.attendance_date >= startDate) && (!endDate || record.attendance_date <= endDate));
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
