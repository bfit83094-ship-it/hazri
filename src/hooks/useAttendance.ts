import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../contexts/AuthContext';
import { attendanceService } from '../services/attendanceService';
import { offlineStore } from '../services/offlineStore';
import type { AttendanceRecord, AttendanceStatus } from '../types/db';

export const ATTENDANCE_KEY = ['attendance'] as const;

export function useAttendanceByDate(date: string) {
  const { userId } = useAuth();

  return useQuery<AttendanceRecord[]>({
    queryKey: [...ATTENDANCE_KEY, 'byDate', userId, date],
    queryFn: async () => {
      if (!navigator.onLine) {
        const cached = await offlineStore.readSnapshot<AttendanceRecord[]>(JSON.stringify([...ATTENDANCE_KEY, 'all', userId]));
        if (!cached) throw new Error('OFFLINE_CACHE_MISS');
        return cached.filter((record) => record.attendance_date === date);
      }
      try {
        return await offlineStore.getOrFetch([...ATTENDANCE_KEY, 'byDate', userId, date], () => attendanceService.listByDate(date));
      } catch (error) {
        const cached = await offlineStore.readSnapshot<AttendanceRecord[]>(JSON.stringify([...ATTENDANCE_KEY, 'all', userId]));
        if (!cached) throw error;
        return cached.filter((record) => record.attendance_date === date);
      }
    },
    enabled: Boolean(userId && date),
  });
}

export function useStudentAttendance(
  studentId: string | undefined,
  startDate?: string | null,
  endDate?: string | null
) {
  const { userId } = useAuth();

  return useQuery<AttendanceRecord[]>({
    queryKey: [...ATTENDANCE_KEY, 'byStudent', userId, studentId, startDate ?? null, endDate ?? null],
    queryFn: async () => {
      if (!navigator.onLine) {
        const cached = await offlineStore.readSnapshot<AttendanceRecord[]>(JSON.stringify([...ATTENDANCE_KEY, 'all', userId]));
        if (!cached) throw new Error('OFFLINE_CACHE_MISS');
        return cached.filter((record) => record.student_id === studentId && (!startDate || record.attendance_date >= startDate) && (!endDate || record.attendance_date <= endDate)).sort((a, b) => b.attendance_date.localeCompare(a.attendance_date));
      }
      try {
        return await offlineStore.getOrFetch([...ATTENDANCE_KEY, 'byStudent', userId, studentId, startDate ?? null, endDate ?? null], () => studentId ? attendanceService.listByStudent(studentId, startDate, endDate) : Promise.resolve([]));
      } catch (error) {
        const cached = await offlineStore.readSnapshot<AttendanceRecord[]>(JSON.stringify([...ATTENDANCE_KEY, 'all', userId]));
        if (!cached) throw error;
        return cached.filter((record) => record.student_id === studentId && (!startDate || record.attendance_date >= startDate) && (!endDate || record.attendance_date <= endDate)).sort((a, b) => b.attendance_date.localeCompare(a.attendance_date));
      }
    },
    enabled: Boolean(userId && studentId),
  });
}

export function useUpsertAttendance(date: string) {
  const { userId } = useAuth();
  const qc = useQueryClient();
  const queryKey = [...ATTENDANCE_KEY, 'byDate', userId, date];

  return useMutation({
    mutationFn: ({
      studentId,
      status,
      targetDate,
    }: {
      studentId: string;
      status: AttendanceStatus;
      targetDate?: string;
    }) => {
      if (!userId) throw new Error('NOT_AUTHENTICATED');
      return attendanceService.upsertAttendance(
        userId,
        studentId,
        targetDate ?? date,
        status
      );
    },
    onMutate: async ({ studentId, status, targetDate }) => {
      if (targetDate && targetDate !== date) return undefined;
      await qc.cancelQueries({ queryKey });
      const previous = qc.getQueryData<AttendanceRecord[]>(queryKey);
      const now = new Date().toISOString();

      qc.setQueryData<AttendanceRecord[]>(queryKey, (old = []) => {
        const exists = old.some((r) => r.student_id === studentId);
        if (exists) {
          return old.map((r) =>
            r.student_id === studentId ? { ...r, status, updated_at: now } : r
          );
        }
        return [
          ...old,
          {
            id: `optimistic-${studentId}-${date}`,
            user_id: userId ?? '',
            student_id: studentId,
            attendance_date: date,
            status,
            created_at: now,
            updated_at: now,
          },
        ];
      });

      if (!navigator.onLine) {
        const next = qc.getQueryData<AttendanceRecord[]>(queryKey) ?? [];
        await offlineStore.saveSnapshot(JSON.stringify(queryKey), next);
        const masterKey = JSON.stringify([...ATTENDANCE_KEY, 'all', userId]);
        const master = await offlineStore.readSnapshot<AttendanceRecord[]>(masterKey) ?? [];
        const changed = next.find((row) => row.student_id === studentId);
        if (changed) await offlineStore.saveSnapshot(masterKey, [...master.filter((row) => !(row.student_id === studentId && row.attendance_date === date)), changed]);
      }
      return { previous };
    },
    onError: async (_err, _vars, context) => {
      if (context?.previous) {
        qc.setQueryData(queryKey, context.previous);
        if (!navigator.onLine) await offlineStore.saveSnapshot(JSON.stringify(queryKey), context.previous);
      }
    },
    onSettled: () => {
      if (navigator.onLine) qc.invalidateQueries({ queryKey: ATTENDANCE_KEY });
    },
  });
}

export function useMarkAllPresent(date: string) {
  const { userId } = useAuth();
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (studentIds: string[]) => {
      if (!userId) throw new Error('NOT_AUTHENTICATED');
      return attendanceService.markAllPresent(userId, studentIds, date);
    },
    onMutate: async (studentIds) => {
      const key = [...ATTENDANCE_KEY, 'byDate', userId, date];
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<AttendanceRecord[]>(key) ?? [];
      const now = new Date().toISOString();
      const next = [...previous];
      for (const studentId of studentIds) {
        const index = next.findIndex((row) => row.student_id === studentId);
        const row = { id: `offline-${studentId}-${date}`, user_id: userId ?? '', student_id: studentId, attendance_date: date, status: 'present' as const, created_at: now, updated_at: now };
        if (index >= 0) next[index] = { ...next[index], status: 'present', updated_at: now };
        else next.push(row);
      }
      qc.setQueryData(key, next);
      if (!navigator.onLine) {
        await offlineStore.saveSnapshot(JSON.stringify(key), next);
        const masterKey = JSON.stringify([...ATTENDANCE_KEY, 'all', userId]);
        const master = await offlineStore.readSnapshot<AttendanceRecord[]>(masterKey) ?? [];
        const merged = [...master];
        for (const row of next.filter((item) => studentIds.includes(item.student_id))) {
          const index = merged.findIndex((item) => item.student_id === row.student_id && item.attendance_date === date);
          if (index >= 0) merged[index] = row; else merged.push(row);
        }
        await offlineStore.saveSnapshot(masterKey, merged);
      }
      return { previous, key };
    },
    onError: (_error, _ids, context) => {
      if (context) qc.setQueryData(context.key, context.previous);
    },
    onSuccess: () => {
      if (navigator.onLine) qc.invalidateQueries({ queryKey: ATTENDANCE_KEY });
    },
  });
}
