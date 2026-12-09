import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../contexts/AuthContext';
import { studentsService, type StudentFilters } from '../services/studentsService';
import { offlineStore } from '../services/offlineStore';
import type { Student, StudentInput } from '../types/db';

export const STUDENTS_KEY = ['students'] as const;

export function useStudents(filters: StudentFilters = {}) {
  const { userId } = useAuth();

  return useQuery<Student[]>({
    queryKey: [...STUDENTS_KEY, userId, filters],
    queryFn: async () => {
      const key = [...STUDENTS_KEY, userId, filters];
      if (!navigator.onLine) {
        const cached = await offlineStore.readSnapshot<Student[]>(JSON.stringify([...STUDENTS_KEY, userId, { includeArchived: Boolean(filters.includeArchived) }]));
        if (!cached) throw new Error('OFFLINE_CACHE_MISS');
        return cached.filter((student) => (!filters.classId || filters.classId === 'all' || student.class_id === filters.classId) && (!filters.search || [student.name, student.father_name, student.roll_no].some((v) => v?.toLowerCase().includes(filters.search!.toLowerCase()))));
      }
      try {
        return await offlineStore.getOrFetch(key, () => studentsService.listStudents(filters));
      } catch (error) {
        const cached = await offlineStore.readSnapshot<Student[]>(JSON.stringify([...STUDENTS_KEY, userId, { includeArchived: Boolean(filters.includeArchived) }]));
        if (!cached) throw error;
        return cached.filter((student) => (!filters.classId || filters.classId === 'all' || student.class_id === filters.classId) && (!filters.search || [student.name, student.father_name, student.roll_no].some((v) => v?.toLowerCase().includes(filters.search!.toLowerCase()))));
      }
    },
    enabled: Boolean(userId),
  });
}

export function useStudent(studentId: string | undefined) {
  const { userId } = useAuth();

  return useQuery<Student | null>({
    queryKey: [...STUDENTS_KEY, 'detail', userId, studentId],
    queryFn: async () => {
      if (!navigator.onLine) {
        const cached = await offlineStore.readSnapshot<Student[]>(JSON.stringify([...STUDENTS_KEY, userId, { includeArchived: true }]));
        if (!cached) throw new Error('OFFLINE_CACHE_MISS');
        return cached.find((student) => student.id === studentId) ?? null;
      }
      try {
        return await offlineStore.getOrFetch([...STUDENTS_KEY, 'detail', userId, studentId], () => studentId ? studentsService.getStudentById(studentId) : Promise.resolve(null));
      } catch (error) {
        const cached = await offlineStore.readSnapshot<Student[]>(JSON.stringify([...STUDENTS_KEY, userId, { includeArchived: true }]));
        if (!cached) throw error;
        return cached.find((student) => student.id === studentId) ?? null;
      }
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
