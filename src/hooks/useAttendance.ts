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
      const queryKey = [...ATTENDANCE_KEY, 'byDate', userId, date];
      const masterKey = JSON.stringify([...ATTENDANCE_KEY, 'all', userId]);
      const dayKey = JSON.stringify(queryKey);
      if (!navigator.onLine) {
        const cached = await offlineStore.readSnapshot<AttendanceRecord[]>(masterKey);
        if (cached !== undefined) {
          if (cached.length === 0 && !(await offlineStore.isSnapshotVerified(masterKey))) throw new Error('OFFLINE_CACHE_EMPTY_UNVERIFIED');
          return cached.filter((record) => record.attendance_date === date);
        }
        const dayCache = await offlineStore.readSnapshot<AttendanceRecord[]>(dayKey);
        if (dayCache !== undefined) return dayCache;
        throw new Error('OFFLINE_CACHE_MISS');
      }
      const fetchAndCache = async () => {
        const rows = await attendanceService.listByDate(date);
        const master = await offlineStore.readSnapshot<AttendanceRecord[]>(masterKey) ?? [];
        const merged = [...master.filter((record) => record.attendance_date !== date), ...rows];
        await offlineStore.saveSnapshot(masterKey, merged);
        return rows;
      };
      try {
        return await offlineStore.getOrFetch(queryKey, fetchAndCache);
      } catch (error) {
        const cached = await offlineStore.readSnapshot<AttendanceRecord[]>(masterKey);
        if (cached !== undefined) return cached.filter((record) => record.attendance_date === date);
        throw error;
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
      const queryKey = [...ATTENDANCE_KEY, 'byStudent', userId, studentId, startDate ?? null, endDate ?? null];
      const masterKey = JSON.stringify([...ATTENDANCE_KEY, 'all', userId]);
      const dayFilter = (rows: AttendanceRecord[]) => rows
        .filter((record) => record.student_id === studentId && (!startDate || record.attendance_date >= startDate) && (!endDate || record.attendance_date <= endDate))
        .sort((a, b) => b.attendance_date.localeCompare(a.attendance_date));
      if (!navigator.onLine) {
        const cached = await offlineStore.readSnapshot<AttendanceRecord[]>(masterKey);
        if (cached !== undefined) {
          if (cached.length === 0 && !(await offlineStore.isSnapshotVerified(masterKey))) throw new Error('OFFLINE_CACHE_EMPTY_UNVERIFIED');
          return dayFilter(cached);
        }
        const exact = await offlineStore.readSnapshot<AttendanceRecord[]>(JSON.stringify(queryKey));
        if (exact !== undefined) return exact;
        throw new Error('OFFLINE_CACHE_MISS');
      }
      const fetchAndCache = async () => {
        const rows = studentId ? await attendanceService.listByStudent(studentId, startDate, endDate) : [];
        const master = await offlineStore.readSnapshot<AttendanceRecord[]>(masterKey) ?? [];
        const merged = master.filter((record) => !(record.student_id === studentId && (!startDate || record.attendance_date >= startDate) && (!endDate || record.attendance_date <= endDate)));
        await offlineStore.saveSnapshot(masterKey, [...merged, ...rows]);
        return rows;
      };
      try {
        return await offlineStore.getOrFetch(queryKey, fetchAndCache);
      } catch (error) {
        const cached = await offlineStore.readSnapshot<AttendanceRecord[]>(masterKey);
        if (cached !== undefined) return dayFilter(cached);
        throw error;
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
