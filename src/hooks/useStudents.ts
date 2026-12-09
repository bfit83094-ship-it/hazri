import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../contexts/AuthContext';
import { studentsService, type StudentFilters } from '../services/studentsService';
import { offlineStore, withOfflineTimeout } from '../services/offlineStore';
import type { Student, StudentInput } from '../types/db';

export const STUDENTS_KEY = ['students'] as const;

function filterStudents(rows: Student[], filters: StudentFilters): Student[] {
  return rows.filter((student) =>
    (!filters.classId || filters.classId === 'all' || student.class_id === filters.classId) &&
    (!filters.search || [student.name, student.father_name, student.roll_no]
      .some((value) => value?.toLowerCase().includes(filters.search!.toLowerCase())))
  );
}

export function useStudents(filters: StudentFilters = {}) {
  const { userId } = useAuth();

  return useQuery<Student[]>({
    queryKey: [...STUDENTS_KEY, userId, filters],
    queryFn: async () => {
      const queryKey = [...STUDENTS_KEY, userId, filters];
      const masterKey = JSON.stringify([...STUDENTS_KEY, userId, { includeArchived: Boolean(filters.includeArchived) }]);
      const cached = await offlineStore.readSnapshot<Student[]>(masterKey);
      const exactCached = await offlineStore.readSnapshot<Student[]>(JSON.stringify(queryKey));

      if (cached !== undefined) {
        if (cached.length === 0 && !navigator.onLine && !(await offlineStore.isSnapshotVerified(masterKey))) {
          throw new Error('OFFLINE_CACHE_EMPTY_UNVERIFIED');
        }
        const localRows = filterStudents(cached, filters);
        if (navigator.onLine && userId && cached.length === 0) {
          // A previous release could have cached an empty RLS response before
          // auth restoration. Revalidate that false-empty cache with a deadline.
          const freshRows = await withOfflineTimeout(studentsService.listStudents({ includeArchived: Boolean(filters.includeArchived) }, userId ?? undefined));
          await offlineStore.saveVerifiedSnapshot(masterKey, freshRows);
          const freshFiltered = filterStudents(freshRows, filters);
          await offlineStore.saveSnapshot(JSON.stringify(queryKey), freshFiltered);
          return freshFiltered;
        }
        if (navigator.onLine && userId) {
          // Refresh the full local dataset in the background, then update this
          // filtered query without making the page wait for Supabase.
          void withOfflineTimeout(studentsService.listStudents({ includeArchived: Boolean(filters.includeArchived) }, userId ?? undefined))
            .then(async (freshRows) => {
              await offlineStore.saveVerifiedSnapshot(masterKey, freshRows);
              const freshFiltered = filterStudents(freshRows, filters);
              await offlineStore.saveSnapshot(JSON.stringify(queryKey), freshFiltered);
              window.dispatchEvent(new CustomEvent('hazri:offline-cache-updated', {
                detail: { key: queryKey, value: freshFiltered },
              }));
            }).catch(() => {
              // Keep the last known good local dataset.
            });
        }
        return localRows;
      }

      if (exactCached !== undefined) {
        if (Array.isArray(exactCached) && exactCached.length === 0 && !navigator.onLine && !(await offlineStore.isSnapshotVerified(JSON.stringify(queryKey)))) {
          throw new Error('OFFLINE_CACHE_EMPTY_UNVERIFIED');
        }
        return exactCached;
      }
      if (!navigator.onLine) throw new Error('OFFLINE_CACHE_MISS');
      const freshRows = await withOfflineTimeout(studentsService.listStudents({ includeArchived: Boolean(filters.includeArchived) }, userId ?? undefined));
      await offlineStore.saveVerifiedSnapshot(masterKey, freshRows);
      const freshFiltered = filterStudents(freshRows, filters);
      await offlineStore.saveSnapshot(JSON.stringify(queryKey), freshFiltered);
      return freshFiltered;
    },
    enabled: Boolean(userId),
  });
}

export function useStudent(studentId: string | undefined) {
  const { userId } = useAuth();

  return useQuery<Student | null>({
    queryKey: [...STUDENTS_KEY, 'detail', userId, studentId],
    queryFn: async () => {
      const detailKey = [...STUDENTS_KEY, 'detail', userId, studentId];
      const masterKey = JSON.stringify([...STUDENTS_KEY, userId, { includeArchived: true }]);
      const cached = await offlineStore.readSnapshot<Student[]>(masterKey);
      const exactCached = await offlineStore.readSnapshot<Student | null>(JSON.stringify(detailKey));
      if (cached !== undefined) {
        if (cached.length === 0 && !navigator.onLine && !(await offlineStore.isSnapshotVerified(masterKey))) {
          if (exactCached !== undefined) return exactCached;
          throw new Error('OFFLINE_CACHE_EMPTY_UNVERIFIED');
        }
        const localStudent = cached.find((student) => student.id === studentId) ?? null;
        if (navigator.onLine && userId && studentId) {
          void withOfflineTimeout(studentsService.getStudentById(studentId, userId ?? undefined)).then(async (freshStudent) => {
            const rows = await offlineStore.readSnapshot<Student[]>(masterKey) ?? [];
            const nextRows = rows.filter((student) => student.id !== studentId);
            if (freshStudent) nextRows.push(freshStudent);
            await offlineStore.saveVerifiedSnapshot(masterKey, nextRows);
            window.dispatchEvent(new CustomEvent('hazri:offline-cache-updated', {
              detail: { key: detailKey, value: freshStudent },
            }));
          }).catch(() => {
            // Keep the last known good student profile.
          });
        }
        return localStudent;
      }
      if (exactCached !== undefined) return exactCached;
      if (!navigator.onLine) throw new Error('OFFLINE_CACHE_MISS');
      const freshStudent = studentId ? await withOfflineTimeout(studentsService.getStudentById(studentId, userId ?? undefined)) : null;
      if (freshStudent) {
        const rows = await offlineStore.readSnapshot<Student[]>(masterKey) ?? [];
        await offlineStore.saveVerifiedSnapshot(masterKey, [...rows.filter((student) => student.id !== freshStudent.id), freshStudent]);
      }
      await offlineStore.saveSnapshot(JSON.stringify(detailKey), freshStudent);
      return freshStudent;
    },
    enabled: Boolean(userId && studentId),
  });
}

export function useCreateStudent() {
  const { userId } = useAuth();
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (input: StudentInput) => {
      if (!userId) throw new Error('NOT_AUTHENTICATED');
      return studentsService.createStudent(userId, input);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: STUDENTS_KEY });
    },
  });
}

export function useUpdateStudent() {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: string;
      input: Partial<StudentInput> & { is_active?: boolean };
    }) => studentsService.updateStudent(id, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: STUDENTS_KEY });
    },
  });
}

export function useDeleteStudent() {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => studentsService.deleteStudent(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: STUDENTS_KEY });
      qc.invalidateQueries({ queryKey: ['attendance'] });
      qc.invalidateQueries({ queryKey: ['lesson_records'] });
    },
  });
}
