import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type { Student, StudentInput } from '../types/db';
import { previewStore } from './previewStore';
import { offlineStore, isNetworkFailure } from './offlineStore';

export interface StudentFilters { classId?: string; includeArchived?: boolean; search?: string; }
const studentKey = (userId: string, archived: boolean) => JSON.stringify(['students', userId, { includeArchived: archived }]);
const localId = () => crypto.randomUUID();
const columns = 'id, user_id, class_id, name, father_name, roll_no, phone, is_active, created_at, updated_at';

async function saveStudentSnapshot(student: Student, remove = false) {
  const keys = await offlineStore.pending();
  const userId = student.user_id || keys.find((w) => w.table === 'students' && w.payload.id === student.id)?.payload.user_id as string | undefined;
  if (!userId) return;
  for (const archived of [false, true]) {
    const key = studentKey(userId, archived);
    const rows = await offlineStore.readSnapshot<Student[]>(key) ?? [];
    const filtered = rows.filter((row) => row.id !== student.id);
    if (!remove && (archived || student.is_active)) filtered.push(student);
    await offlineStore.saveSnapshot(key, filtered.sort((a, b) => a.name.localeCompare(b.name)));
  }
}

async function updateStudentOffline(id: string, payload: Record<string, unknown>): Promise<Student> {
  const snapshots = await offlineStore.readAllSnapshots();
  let student: Student | undefined;
  for (const item of snapshots) {
    if (typeof item.key === 'string' && item.key.startsWith('["students",')) {
      student = (item.value as Student[]).find((row) => row.id === id);
      if (student) break;
    }
  }
  if (!student) throw new Error('STUDENT_NOT_FOUND');
  const next = { ...student, ...payload, updated_at: new Date().toISOString() } as Student;
  const pending = await offlineStore.pending();
  const queued = pending.find((w) => w.table === 'students' && w.operation === 'insert' && w.payload.id === id);
  if (queued) {
    await offlineStore.cancelQueued(id, 'students');
    await offlineStore.enqueue({ table: 'students', operation: 'insert', payload: { ...next } });
  } else {
    await offlineStore.enqueue({ table: 'students', operation: 'update', payload: { id, user_id: student.user_id, ...payload } });
  }
  await saveStudentSnapshot(next);
  return next;
}

async function deleteStudentOffline(id: string): Promise<void> {
  const pending = await offlineStore.pending();
  const queued = pending.find((write) => write.table === 'students' && write.payload.id === id);
  let userId = queued?.payload.user_id as string | undefined;
  if (!userId) {
    const snapshots = await offlineStore.readAllSnapshots();
    for (const item of snapshots) {
      if (typeof item.key === 'string' && item.key.startsWith('["students",')) {
        const found = (item.value as Student[]).find((student) => student.id === id);
        if (found) { userId = found.user_id; break; }
      }
    }
  }
  if (!userId) throw new Error('STUDENT_NOT_FOUND');
  if (queued?.operation === 'insert') await offlineStore.cancelQueued(id, 'students');
  else await offlineStore.enqueue({ table: 'students', operation: 'delete', payload: { id, user_id: userId } });
  await saveStudentSnapshot({ id, user_id: userId } as Student, true);
}

export const studentsService = {
  async listStudents(filters: StudentFilters = {}, userId?: string): Promise<Student[]> {
    if (!isSupabaseConfigured || !supabase) return previewStore.listStudents(filters);
    let query = supabase.from('students').select(columns).order('name', { ascending: true });
    if (userId) query = query.eq('user_id', userId);
    if (!filters.includeArchived) query = query.eq('is_active', true);
    if (filters.classId && filters.classId !== 'all') query = query.eq('class_id', filters.classId);
    if (filters.search?.trim()) {
      const q = filters.search.trim();
      query = query.or(`name.ilike.%${q}%,father_name.ilike.%${q}%,roll_no.ilike.%${q}%`);
    }
    const { data, error } = await query;
    if (error) throw error;
    return data ?? [];
  },

  async getStudentById(id: string, userId?: string): Promise<Student | null> {
    if (!isSupabaseConfigured || !supabase) return previewStore.getStudentById(id);
    let query = supabase.from('students').select(columns).eq('id', id);
    if (userId) query = query.eq('user_id', userId);
    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    return data;
  },

  async createStudent(userId: string, input: StudentInput): Promise<Student> {
    if (!isSupabaseConfigured || !supabase) return previewStore.createStudent(input);
    const payload: Student = {
      id: localId(), user_id: userId, class_id: input.class_id, name: input.name.trim(),
      father_name: input.father_name?.trim() || null, roll_no: input.roll_no?.trim() || null,
      phone: input.phone?.trim() || null, is_active: true,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    };
    if (!navigator.onLine) {
      await offlineStore.enqueue({ table: 'students', operation: 'insert', payload: { ...payload } });
      await saveStudentSnapshot(payload);
      return payload;
    }
    try {
      const { data, error } = await supabase.from('students').insert(payload).select(columns).single();
      if (error) throw error;
      await saveStudentSnapshot(data);
      return data;
    } catch (error) {
      if (!isNetworkFailure(error)) throw error;
      await offlineStore.enqueue({ table: 'students', operation: 'insert', payload: { ...payload } });
      await saveStudentSnapshot(payload);
      return payload;
    }
  },

  async updateStudent(id: string, input: Partial<StudentInput> & { is_active?: boolean }): Promise<Student> {
    if (!isSupabaseConfigured || !supabase) return previewStore.updateStudent(id, input);
    const payload: Record<string, unknown> = {};
    if (input.class_id !== undefined) payload.class_id = input.class_id;
    if (input.name !== undefined) payload.name = input.name.trim();
    if (input.father_name !== undefined) payload.father_name = input.father_name?.trim() || null;
    if (input.roll_no !== undefined) payload.roll_no = input.roll_no?.trim() || null;
    if (input.phone !== undefined) payload.phone = input.phone?.trim() || null;
    if (input.is_active !== undefined) payload.is_active = input.is_active;
    payload.updated_at = new Date().toISOString();

    if (!navigator.onLine) return updateStudentOffline(id, payload);
    try {
      const { data, error } = await supabase.from('students').update(payload).eq('id', id).select(columns).single();
      if (error) throw error;
      await saveStudentSnapshot(data);
      return data;
    } catch (error) {
      if (!isNetworkFailure(error)) throw error;
      return updateStudentOffline(id, payload);
    }
  },

  async setStudentActive(id: string, isActive: boolean): Promise<Student> {
    return studentsService.updateStudent(id, { is_active: isActive });
  },

  async deleteStudent(id: string): Promise<void> {
    if (!isSupabaseConfigured || !supabase) { previewStore.deleteStudent(id); return; }
    if (!navigator.onLine) return deleteStudentOffline(id);
    try {
      const { data: existing, error: readError } = await supabase.from('students').select(columns).eq('id', id).maybeSingle();
      if (readError) throw readError;
      const { error } = await supabase.from('students').delete().eq('id', id);
      if (error) throw error;
      if (existing) await saveStudentSnapshot(existing, true);
    } catch (error) {
      if (!isNetworkFailure(error)) throw error;
      await deleteStudentOffline(id);
    }
  },
};
