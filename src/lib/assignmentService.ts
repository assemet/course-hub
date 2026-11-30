import { supabase } from './supabase';
import { getTelegramInitData } from './telegram';

/** Limits shared with the database (migration 017). */
export const INSTRUCTIONS_MAX = 4000;
export const ANSWER_MAX = 4000;
export const FEEDBACK_MAX = 2000;

export type SubmissionStatus = 'submitted' | 'accepted' | 'needs_revision';

export interface Assignment {
  id: string;
  module_id: string;
  instructions: string;
  /** Needed for the certificate (and the next module, with quiz gating on). */
  required: boolean;
}

/** File fields shared by uploads and answers. */
export interface AttachedFile {
  media_type: string | null;
  file_kind: string | null;
  file_name: string | null;
  file_mime_type: string | null;
  file_size: number | null;
  duration: number | null;
}

export interface Submission extends AttachedFile {
  id: string;
  assignment_id: string;
  course_id: string;
  user_id: string;
  body: string | null;
  thumb_file_id: string | null;
  status: SubmissionStatus;
  feedback: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  attempts: number;
}

export interface StudentUpload extends AttachedFile {
  id: string;
  thumb_file_id: string | null;
  caption: string | null;
  created_at: string;
}

/** An answer with the context shown when reviewing it. */
export interface ReviewItem extends AttachedFile {
  id: string;
  assignment_id: string;
  course_id: string;
  user_id: string;
  body: string | null;
  has_thumb: boolean;
  status: SubmissionStatus;
  feedback: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  attempts: number;
  student_name: string;
  student_username: string | null;
  course_title: string;
  module_title: string;
  instructions: string;
}

const SUBMISSION_COLUMNS =
  'id, assignment_id, course_id, user_id, body, media_type, file_kind, file_name, file_mime_type, file_size, duration, thumb_file_id, status, feedback, submitted_at, reviewed_at, attempts';

// ---------------------------------------------------------------------------
// Course content
// ---------------------------------------------------------------------------

/** Assignments of a course, by module id. */
export async function fetchCourseAssignments(courseId: string): Promise<Map<string, Assignment>> {
  const { data, error } = await supabase
    .from('module_assignments')
    .select('id, module_id, instructions, required, modules!inner(course_id)')
    .eq('modules.course_id', courseId);
  if (error) throw error;
  const map = new Map<string, Assignment>();
  for (const row of (data ?? []) as Array<Assignment & { modules: unknown }>) {
    map.set(row.module_id, { id: row.id, module_id: row.module_id, instructions: row.instructions, required: row.required });
  }
  return map;
}

/** The student's answers in a course, by assignment id. */
export async function fetchMySubmissions(courseId: string, userId: string): Promise<Map<string, Submission>> {
  const { data, error } = await supabase
    .from('assignment_submissions')
    .select(SUBMISSION_COLUMNS)
    .eq('course_id', courseId)
    .eq('user_id', userId);
  if (error) throw error;
  return new Map(((data ?? []) as Submission[]).map((s) => [s.assignment_id, s]));
}

/** Files the student sent to the bot, newest first. */
export async function fetchMyUploads(): Promise<StudentUpload[]> {
  const { data, error } = await supabase
    .from('student_uploads')
    .select('id, media_type, file_kind, file_name, file_mime_type, file_size, duration, thumb_file_id, caption, created_at')
    .order('created_at', { ascending: false })
    .limit(24);
  if (error) throw error;
  return (data ?? []) as StudentUpload[];
}

/** Module ids whose required assignment isn't accepted yet (for quiz gating). */
export function blockingAssignmentModules(
  assignments: Map<string, Assignment>,
  submissions: Map<string, Submission>
): Set<string> {
  const blocked = new Set<string>();
  for (const [moduleId, a] of assignments) {
    if (a.required && submissions.get(a.id)?.status !== 'accepted') blocked.add(moduleId);
  }
  return blocked;
}

// ---------------------------------------------------------------------------
// Notifications (best effort: the answer/review is saved either way)
// ---------------------------------------------------------------------------

function notify(submissionId: string, event: 'submitted' | 'reviewed'): void {
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/assignment-notify`, {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ init_data: getTelegramInitData(), submission_id: submissionId, event }),
  }).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Student
// ---------------------------------------------------------------------------

export type SubmitError = 'empty' | 'already_accepted' | 'too_many' | 'not_enrolled' | 'failed';

export async function submitAssignment(
  assignmentId: string,
  body: string,
  uploadId: string | null,
  /** Resubmitting without a new file: keep the one sent before. */
  keepFile = false
): Promise<{ ok: true; id: string } | { ok: false; error: SubmitError }> {
  const { data, error } = await supabase.rpc('submit_assignment', {
    p_assignment_id: assignmentId,
    p_body: body,
    p_upload_id: uploadId,
    p_keep_file: keepFile,
  });
  if (error) {
    const known: SubmitError[] = ['empty', 'already_accepted', 'too_many', 'not_enrolled'];
    return { ok: false, error: known.includes(error.message as SubmitError) ? (error.message as SubmitError) : 'failed' };
  }
  notify(data as string, 'submitted');
  return { ok: true, id: data as string };
}

// ---------------------------------------------------------------------------
// Creator
// ---------------------------------------------------------------------------

export async function fetchModuleAssignment(moduleId: string): Promise<Assignment | null> {
  const { data, error } = await supabase
    .from('module_assignments')
    .select('id, module_id, instructions, required')
    .eq('module_id', moduleId)
    .maybeSingle();
  if (error) throw error;
  return (data as Assignment | null) ?? null;
}

export async function saveAssignment(moduleId: string, instructions: string, required: boolean): Promise<Assignment> {
  const { data, error } = await supabase
    .from('module_assignments')
    .upsert(
      { module_id: moduleId, instructions: instructions.trim(), required, updated_at: new Date().toISOString() },
      { onConflict: 'module_id' }
    )
    .select('id, module_id, instructions, required')
    .single();
  if (error) throw error;
  return data as Assignment;
}

export async function deleteAssignment(id: string): Promise<void> {
  const { error } = await supabase.from('module_assignments').delete().eq('id', id);
  if (error) throw error;
}

/** Module ids of a course that have an assignment (editor badges). */
export async function fetchAssignmentModuleIds(courseId: string): Promise<Set<string>> {
  return new Set((await fetchCourseAssignments(courseId)).keys());
}

/** One assignment of the creator's courses with its answer counts. */
export interface AssignmentOverview {
  assignment_id: string;
  module_id: string;
  module_title: string;
  course_id: string;
  course_title: string;
  required: boolean;
  instructions: string;
  waiting: number;
  needs_revision: number;
  accepted: number;
  not_submitted: number;
  oldest_waiting_at: string | null;
}

export async function fetchAssignmentOverview(): Promise<AssignmentOverview[]> {
  const { data, error } = await supabase.rpc('creator_assignment_overview');
  if (error) throw error;
  return (data ?? []) as AssignmentOverview[];
}

/** Answers waiting for review across all the creator's courses (dashboard badge). */
export async function countWaitingSubmissions(): Promise<number> {
  return (await fetchAssignmentOverview()).reduce((n, a) => n + a.waiting, 0);
}

export type AnswerFilter = 'submitted' | 'needs_revision' | 'accepted' | 'not_submitted';
export const ANSWERS_PAGE = 30;

/** A student who hasn't answered an assignment yet. */
export interface MissingAnswer {
  user_id: string;
  student_name: string;
  student_username: string | null;
  enrolled_at: string;
  last_activity_at: string | null;
}

export type AnswerRow = Omit<ReviewItem, 'course_title' | 'module_title' | 'instructions'>;

/** One page of an assignment's answers with the given status (or students without one). */
export async function fetchAssignmentAnswers(
  assignmentId: string,
  filter: AnswerFilter,
  search: string,
  offset: number
): Promise<AnswerRow[] | MissingAnswer[]> {
  const { data, error } = await supabase.rpc('creator_assignment_answers', {
    p_assignment_id: assignmentId,
    p_status: filter,
    p_search: search.trim() || null,
    p_offset: offset,
    p_limit: ANSWERS_PAGE,
  });
  if (error) throw error;
  return (data ?? []) as AnswerRow[] | MissingAnswer[];
}

export async function reviewSubmission(
  submissionId: string,
  status: 'accepted' | 'needs_revision',
  feedback: string
): Promise<void> {
  const { error } = await supabase.rpc('review_submission', {
    p_submission_id: submissionId,
    p_status: status,
    p_feedback: feedback,
  });
  if (error) throw error;
  notify(submissionId, 'reviewed');
}
