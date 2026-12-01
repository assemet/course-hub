import { supabase } from './supabase';
import type {
  Course, Module, Lesson, Resource, Enrollment, LessonProgress,
  ModuleWithLessons, CourseProgress,
} from './types';

export async function fetchPublishedCourses(): Promise<Course[]> {
  const { data, error } = await supabase
    .from('courses')
    .select('*')
    .eq('status', 'published')
    .is('archived_at', null)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as Course[];
}

export async function fetchCoursesByCreator(creatorId: string): Promise<Course[]> {
  const { data, error } = await supabase
    .from('courses')
    .select('*')
    .eq('creator_id', creatorId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data as Course[];
}

export async function fetchCourseById(courseId: string): Promise<Course | null> {
  const { data, error } = await supabase
    .from('courses')
    .select('*')
    .eq('id', courseId)
    .maybeSingle();
  if (error) throw error;
  return data as Course | null;
}

export async function fetchCourseBySlug(slug: string): Promise<Course | null> {
  const { data, error } = await supabase
    .from('courses')
    .select('*')
    .eq('slug', slug)
    .maybeSingle();
  if (error) throw error;
  return data as Course | null;
}

export async function fetchModulesWithLessons(courseId: string): Promise<ModuleWithLessons[]> {
  const { data: modules, error: mErr } = await supabase
    .from('modules')
    .select('*')
    .eq('course_id', courseId)
    .order('position', { ascending: true });
  if (mErr) throw mErr;

  const moduleIds = (modules as Module[]).map((m) => m.id);
  if (moduleIds.length === 0) return [];

  const { data: lessons, error: lErr } = await supabase
    .from('lessons')
    .select('*')
    .in('module_id', moduleIds)
    .order('position', { ascending: true });
  if (lErr) throw lErr;

  return (modules as Module[]).map((m) => ({
    ...m,
    lessons: (lessons as Lesson[]).filter((l) => l.module_id === m.id),
  }));
}

export async function fetchResourcesByLesson(lessonId: string): Promise<Resource[]> {
  const { data, error } = await supabase
    .from('resources')
    .select('*')
    .eq('lesson_id', lessonId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data as Resource[];
}

export async function fetchEnrollments(userId: string): Promise<Enrollment[]> {
  const { data, error } = await supabase
    .from('enrollments')
    .select('*')
    .eq('user_id', userId)
    .order('last_activity_at', { ascending: false });
  if (error) throw error;
  return data as Enrollment[];
}

export async function fetchEnrollment(userId: string, courseId: string): Promise<Enrollment | null> {
  const { data, error } = await supabase
    .from('enrollments')
    .select('*')
    .eq('user_id', userId)
    .eq('course_id', courseId)
    .maybeSingle();
  if (error) throw error;
  return data as Enrollment | null;
}

export async function createEnrollment(userId: string, courseId: string): Promise<Enrollment> {
  const { data, error } = await supabase
    .from('enrollments')
    .insert({ user_id: userId, course_id: courseId })
    .select()
    .single();

  if (error) {
    // 23505 = unique_violation: already enrolled (or a concurrent request won the race).
    if (error.code === '23505') {
      const existing = await fetchEnrollment(userId, courseId);
      if (existing) return existing;
    }
    throw error;
  }
  return data as Enrollment;
}

/** Leaves a course. Progress, quiz results and certificates are kept for a return. */
export async function leaveCourse(userId: string, courseId: string): Promise<void> {
  const { error } = await supabase.from('enrollments').delete().eq('user_id', userId).eq('course_id', courseId);
  if (error) throw error;
}

export async function fetchLessonProgress(userId: string, courseId: string): Promise<LessonProgress[]> {
  const { data, error } = await supabase
    .from('lesson_progress')
    .select('*')
    .eq('user_id', userId)
    .eq('course_id', courseId);
  if (error) throw error;
  return data as LessonProgress[];
}

export function calculateProgress(
  modules: ModuleWithLessons[],
  progress: LessonProgress[]
): CourseProgress {
  const totalLessons = modules.reduce((sum, m) => sum + m.lessons.length, 0);
  const completedSet = new Set(progress.filter((p) => p.completed).map((p) => p.lesson_id));
  const completedLessons = modules.reduce(
    (sum, m) => sum + m.lessons.filter((l) => completedSet.has(l.id)).length,
    0
  );
  const progressPercent = totalLessons === 0 ? 0 : Math.round((completedLessons / totalLessons) * 100);
  return { total_lessons: totalLessons, completed_lessons: completedLessons, progress_percent: progressPercent };
}

export async function markLessonComplete(
  userId: string,
  courseId: string,
  lessonId: string
): Promise<void> {
  const { error } = await supabase.from('lesson_progress').upsert(
    {
      user_id: userId,
      course_id: courseId,
      lesson_id: lessonId,
      completed: true,
      completed_at: new Date().toISOString(),
    },
    { onConflict: 'user_id,lesson_id' }
  );
  if (error) throw error;

  await updateLastLesson(userId, courseId, lessonId);
}

export async function updateLastLesson(
  userId: string,
  courseId: string,
  lessonId: string
): Promise<void> {
  const { error } = await supabase
    .from('enrollments')
    .update({ last_lesson_id: lessonId, last_activity_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('course_id', courseId);
  if (error) throw error;
}

export async function getCourseProgressForUser(
  userId: string,
  courseId: string
): Promise<CourseProgress> {
  const modules = await fetchModulesWithLessons(courseId);
  const progress = await fetchLessonProgress(userId, courseId);
  return calculateProgress(modules, progress);
}

export function getAllLessonsOrdered(modules: ModuleWithLessons[]): Lesson[] {
  return modules.flatMap((m) => m.lessons);
}

export function getLessonState(
  lessonId: string,
  completedSet: Set<string>,
  lastLessonId: string | null
): 'not_started' | 'in_progress' | 'completed' {
  if (completedSet.has(lessonId)) return 'completed';
  if (lastLessonId === lessonId) return 'in_progress';
  return 'not_started';
}

export async function findNextLesson(
  modules: ModuleWithLessons[],
  completedSet: Set<string>,
  lastLessonId: string | null
): Promise<Lesson | null> {
  return pickNextLesson(modules, completedSet, lastLessonId);
}

/** The lesson a student should open next (synchronous; see findNextLesson). */
export function pickNextLesson(
  modules: ModuleWithLessons[],
  completedSet: Set<string>,
  lastLessonId: string | null
): Lesson | null {
  const allLessons = getAllLessonsOrdered(modules);
  if (allLessons.length === 0) return null;

  if (lastLessonId) {
    const idx = allLessons.findIndex((l) => l.id === lastLessonId);
    if (idx >= 0) {
      // Opened but not finished: resume it rather than skipping ahead.
      if (!completedSet.has(lastLessonId)) return allLessons[idx];

      // Finished: continue with the next unfinished lesson after it.
      const following = allLessons.slice(idx + 1).find((l) => !completedSet.has(l.id));
      if (following) return following;
    }
  }

  const firstUncompleted = allLessons.find((l) => !completedSet.has(l.id));
  if (firstUncompleted) return firstUncompleted;

  // All completed — return last lesson
  return allLessons[allLessons.length - 1];
}

export async function fetchEnrolledCoursesWithProgress(userId: string): Promise<
  Array<{
    course: Course;
    progress: CourseProgress;
    enrollment: Enrollment;
  }>
> {
  const enrollments = await fetchEnrollments(userId);
  if (enrollments.length === 0) return [];

  const courseIds = enrollments.map((e) => e.course_id);
  const { data: courses, error } = await supabase
    .from('courses')
    .select('*')
    .in('id', courseIds)
    .eq('status', 'published');
  if (error) throw error;

  const entries = enrollments.flatMap((enrollment) => {
    const course = (courses as Course[]).find((c) => c.id === enrollment.course_id);
    return course ? [{ course, enrollment }] : [];
  });

  // Load every course's progress in parallel instead of one after another.
  const result = await Promise.all(
    entries.map(async ({ course, enrollment }) => ({
      course,
      enrollment,
      progress: await getCourseProgressForUser(userId, course.id),
    }))
  );

  // Sort by last activity descending
  result.sort((a, b) =>
    new Date(b.enrollment.last_activity_at).getTime() - new Date(a.enrollment.last_activity_at).getTime()
  );

  return result;
}

export async function fetchCreatorName(creatorId: string): Promise<string> {
  const { data, error } = await supabase
    .from('users')
    .select('first_name, username')
    .eq('id', creatorId)
    .maybeSingle();
  if (error || !data) return '';
  return (data as { first_name: string; username: string | null }).first_name;
}

/** Thrown by deleteCourse while people other than the creator are enrolled or have paid. */
export class CourseHasStudentsError extends Error {
  constructor(public students: number) {
    super('has_students');
  }
}

/** Deletes one of the creator's courses with everything in it (delete_course, migration 020). */
export async function deleteCourse(courseId: string): Promise<void> {
  const { error } = await supabase.rpc('delete_course', { p_course_id: courseId });
  if (error) {
    if (error.message === 'has_students') throw new CourseHasStudentsError(Number(error.details) || 1);
    throw error;
  }
}

/** Archives or restores a course; returns the new archived_at. */
export async function setCourseArchived(courseId: string, archived: boolean): Promise<string | null> {
  const archived_at = archived ? new Date().toISOString() : null;
  const { error } = await supabase.from('courses').update({ archived_at }).eq('id', courseId);
  if (error) throw error;
  return archived_at;
}

export async function countEnrollmentsForCourse(courseId: string): Promise<number> {
  const { count, error } = await supabase
    .from('enrollments')
    .select('*', { count: 'exact', head: true })
    .eq('course_id', courseId);
  if (error) throw error;
  return count ?? 0;
}

function localDay(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** Consecutive days, counted from a list of activity times (local dates). */
export function countStreak(times: string[], now = new Date()): number {
  const days = new Set(times.map((t) => localDay(new Date(t))));
  const day = new Date(now);
  // Today may not have activity yet; the streak still counts from yesterday.
  if (!days.has(localDay(day))) day.setDate(day.getDate() - 1);
  let streak = 0;
  while (days.has(localDay(day))) {
    streak++;
    day.setDate(day.getDate() - 1);
  }
  return streak;
}

/**
 * Days in a row the student studied: finished a lesson or reviewed flashcards.
 * Best-effort (0 on any error): it only decorates the home screen.
 */
export async function fetchStudyStreak(userId: string): Promise<number> {
  try {
    const [lessons, reviews] = await Promise.all([
      supabase
        .from('lesson_progress')
        .select('completed_at')
        .eq('user_id', userId)
        .eq('completed', true)
        .not('completed_at', 'is', null)
        .order('completed_at', { ascending: false })
        .limit(200),
      supabase
        .from('flashcard_reviews')
        .select('updated_at')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(200),
    ]);
    const times = [
      ...((lessons.data ?? []) as Array<{ completed_at: string }>).map((r) => r.completed_at),
      ...((reviews.data ?? []) as Array<{ updated_at: string }>).map((r) => r.updated_at),
    ];
    return countStreak(times);
  } catch {
    return 0;
  }
}

/** The course a lesson belongs to (for links that name only the lesson). */
export async function fetchLessonCourseId(lessonId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('lessons')
    .select('module:modules(course_id)')
    .eq('id', lessonId)
    .maybeSingle();
  if (error || !data) return null;
  const mod = (data as unknown as { module: { course_id: string } | null }).module;
  return mod?.course_id ?? null;
}
