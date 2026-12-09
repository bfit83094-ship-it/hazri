import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../contexts/AuthContext';
import { lessonRecordsService } from '../services/lessonRecordsService';
import { offlineStore } from '../services/offlineStore';
import type { LessonRecord, LessonUpsertInput } from '../types/db';

export const LESSONS_KEY = ['lesson_records'] as const;

export function useLessonsByDate(date: string) {
  const { userId } = useAuth();

  return useQuery<LessonRecord[]>({
    queryKey: [...LESSONS_KEY, 'byDate', userId, date],
    queryFn: async () => {
      const queryKey = [...LESSONS_KEY, 'byDate', userId, date];
      const masterKey = JSON.stringify([...LESSONS_KEY, 'all', userId]);
      if (!navigator.onLine) {
        const cached = await offlineStore.readSnapshot<LessonRecord[]>(masterKey);
        if (cached !== undefined) {
          if (cached.length === 0 && !(await offlineStore.isSnapshotVerified(masterKey))) throw new Error('OFFLINE_CACHE_EMPTY_UNVERIFIED');
          return cached.filter((record) => record.record_date === date);
        }
        const exact = await offlineStore.readSnapshot<LessonRecord[]>(JSON.stringify(queryKey));
        if (exact !== undefined) return exact;
        throw new Error('OFFLINE_CACHE_MISS');
      }
      const fetchAndCache = async () => {
        const rows = await lessonRecordsService.listByDate(date);
        const master = await offlineStore.readSnapshot<LessonRecord[]>(masterKey) ?? [];
        await offlineStore.saveSnapshot(masterKey, [...master.filter((record) => record.record_date !== date), ...rows]);
        return rows;
      };
      try {
        return await offlineStore.getOrFetch(queryKey, fetchAndCache);
      } catch (error) {
        const cached = await offlineStore.readSnapshot<LessonRecord[]>(masterKey);
        if (cached !== undefined) return cached.filter((record) => record.record_date === date);
        throw error;
      }
    },
    enabled: Boolean(userId && date),
  });
}

export function useStudentLessonsByDate(studentId: string | undefined, date: string) {
  const { userId } = useAuth();

  return useQuery<LessonRecord[]>({
    queryKey: [...LESSONS_KEY, 'byStudentDate', userId, studentId, date],
    queryFn: async () => {
      const queryKey = [...LESSONS_KEY, 'byStudentDate', userId, studentId, date];
      const masterKey = JSON.stringify([...LESSONS_KEY, 'all', userId]);
      const filterRows = (rows: LessonRecord[]) => rows.filter((record) => record.student_id === studentId && record.record_date === date);
      if (!navigator.onLine) {
        const cached = await offlineStore.readSnapshot<LessonRecord[]>(masterKey);
        if (cached !== undefined) {
          if (cached.length === 0 && !(await offlineStore.isSnapshotVerified(masterKey))) throw new Error('OFFLINE_CACHE_EMPTY_UNVERIFIED');
          return filterRows(cached);
        }
        const exact = await offlineStore.readSnapshot<LessonRecord[]>(JSON.stringify(queryKey));
        if (exact !== undefined) return exact;
        throw new Error('OFFLINE_CACHE_MISS');
      }
      const fetchAndCache = async () => {
        const rows = studentId ? await lessonRecordsService.getByStudentAndDate(studentId, date) : [];
        const master = await offlineStore.readSnapshot<LessonRecord[]>(masterKey) ?? [];
        await offlineStore.saveSnapshot(masterKey, [...master.filter((record) => !(record.student_id === studentId && record.record_date === date)), ...rows]);
        return rows;
      };
      try {
        return await offlineStore.getOrFetch(queryKey, fetchAndCache);
      } catch (error) {
        const cached = await offlineStore.readSnapshot<LessonRecord[]>(masterKey);
        if (cached !== undefined) return filterRows(cached);
        throw error;
      }
    },
    enabled: Boolean(userId && studentId && date),
  });
}

export function useStudentLessons(
  studentId: string | undefined,
  startDate?: string | null,
  endDate?: string | null
) {
  const { userId } = useAuth();

  return useQuery<LessonRecord[]>({
    queryKey: [...LESSONS_KEY, 'byStudent', userId, studentId, startDate ?? null, endDate ?? null],
    queryFn: async () => {
      const queryKey = [...LESSONS_KEY, 'byStudent', userId, studentId, startDate ?? null, endDate ?? null];
      const masterKey = JSON.stringify([...LESSONS_KEY, 'all', userId]);
      const filterRows = (rows: LessonRecord[]) => rows
        .filter((record) => record.student_id === studentId && (!startDate || record.record_date >= startDate) && (!endDate || record.record_date <= endDate))
        .sort((a, b) => b.record_date.localeCompare(a.record_date));
      if (!navigator.onLine) {
        const cached = await offlineStore.readSnapshot<LessonRecord[]>(masterKey);
        if (cached !== undefined) return filterRows(cached);
        const exact = await offlineStore.readSnapshot<LessonRecord[]>(JSON.stringify(queryKey));
        if (exact !== undefined) return exact;
        throw new Error('OFFLINE_CACHE_MISS');
      }
      const fetchAndCache = async () => {
        const rows = studentId ? await lessonRecordsService.listByStudent(studentId, startDate, endDate) : [];
        const master = await offlineStore.readSnapshot<LessonRecord[]>(masterKey) ?? [];
        const merged = master.filter((record) => !(record.student_id === studentId && (!startDate || record.record_date >= startDate) && (!endDate || record.record_date <= endDate)));
        await offlineStore.saveSnapshot(masterKey, [...merged, ...rows]);
        return rows;
      };
      try {
        return await offlineStore.getOrFetch(queryKey, fetchAndCache);
      } catch (error) {
        const cached = await offlineStore.readSnapshot<LessonRecord[]>(masterKey);
        if (cached !== undefined) return filterRows(cached);
        throw error;
      }
    },
    enabled: Boolean(userId && studentId),
  });
}

export function useUpsertLessonRecord() {
  const { userId } = useAuth();
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (input: LessonUpsertInput) => {
      if (!userId) throw new Error('NOT_AUTHENTICATED');
      return lessonRecordsService.upsertLessonRecord(userId, input);
    },
    onSuccess: async (record, input) => {
      if (!navigator.onLine) {
        const key = [...LESSONS_KEY, 'byStudentDate', userId, input.student_id, input.record_date];
        const current = qc.getQueryData<LessonRecord[]>(key) ?? [];
        const next = [...current.filter((item) => item.lesson_type !== input.lesson_type), record];
        qc.setQueryData(key, next);
        await offlineStore.saveSnapshot(JSON.stringify(key), next);
        const masterKey = JSON.stringify([...LESSONS_KEY, 'all', userId]);
        const master = await offlineStore.readSnapshot<LessonRecord[]>(masterKey) ?? [];
        const merged = [...master.filter((item) => !(item.student_id === input.student_id && item.record_date === input.record_date && item.lesson_type === input.lesson_type)), record];
        await offlineStore.saveSnapshot(masterKey, merged);
      } else {
        qc.invalidateQueries({ queryKey: LESSONS_KEY });
      }
    },
  });
}
