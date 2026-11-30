/*
  # Assignments reviewed by the teacher

  A module can have one assignment (instructions written by the creator).
  Students answer with text, a file they sent to the bot (voice note, photo,
  document, video), or both. The teacher accepts it or asks for changes with
  feedback; the student can resubmit until it is accepted.

  1. module_assignments: one per module. Readable like the rest of the course
     content (can_read_course_content); written by the course's creator.
  2. student_uploads: media a student (not in creator mode) sends to the bot,
     stored by the telegram-webhook function. Each student sees their own.
  3. assignment_submissions: one per student and assignment. Clients only read
     (the student their own, the creator their course's); writes go through
     submit_assignment() and review_submission().
  4. creator_submissions(): the creator's review queue across all courses.
  5. issue_certificate(): required assignments must be accepted too.

  Safe to run more than once.
*/

-- ---------------------------------------------------------------------------
-- Assignments
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS module_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module_id uuid NOT NULL UNIQUE REFERENCES modules(id) ON DELETE CASCADE,
  instructions text NOT NULL CHECK (char_length(btrim(instructions)) BETWEEN 1 AND 4000),
  -- Needed for the certificate (and, with quiz gating on, to open the next module).
  required boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE module_assignments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS module_assignments_select ON module_assignments;
CREATE POLICY module_assignments_select ON module_assignments FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM modules m
                 WHERE m.id = module_assignments.module_id AND public.can_read_course_content(m.course_id)));

DROP POLICY IF EXISTS module_assignments_write ON module_assignments;
CREATE POLICY module_assignments_write ON module_assignments FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM modules m JOIN courses c ON c.id = m.course_id
                 WHERE m.id = module_assignments.module_id AND c.creator_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM modules m JOIN courses c ON c.id = m.course_id
                      WHERE m.id = module_assignments.module_id AND c.creator_id = (SELECT auth.uid())));

-- ---------------------------------------------------------------------------
-- What students send to the bot
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS student_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  telegram_message_id bigint NOT NULL,
  media_type text NOT NULL,
  file_kind text NOT NULL,
  file_id text NOT NULL,
  file_name text,
  file_mime_type text,
  file_size bigint,
  duration integer,
  thumb_file_id text,
  caption text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, telegram_message_id)
);
CREATE INDEX IF NOT EXISTS student_uploads_user_idx ON student_uploads (user_id, created_at DESC);

ALTER TABLE student_uploads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON student_uploads FROM anon, authenticated;
GRANT SELECT, DELETE ON student_uploads TO authenticated;

DROP POLICY IF EXISTS student_uploads_own ON student_uploads;
CREATE POLICY student_uploads_own ON student_uploads FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS student_uploads_delete_own ON student_uploads;
CREATE POLICY student_uploads_delete_own ON student_uploads FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- ---------------------------------------------------------------------------
-- Submissions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS assignment_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES module_assignments(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 4000),
  -- Copied from the chosen upload, so deleting the upload keeps the answer.
  media_type text,
  file_kind text,
  file_id text,
  file_name text,
  file_mime_type text,
  file_size bigint,
  duration integer,
  thumb_file_id text,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'accepted', 'needs_revision')),
  feedback text CHECK (feedback IS NULL OR char_length(feedback) BETWEEN 1 AND 2000),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  attempts integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  teacher_notified_at timestamptz,
  student_notified_at timestamptz,
  UNIQUE (assignment_id, user_id),
  CHECK (body IS NOT NULL OR file_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS assignment_submissions_course_idx ON assignment_submissions (course_id, status, submitted_at);

ALTER TABLE assignment_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON assignment_submissions FROM anon, authenticated;
GRANT SELECT (id, assignment_id, course_id, user_id, body, media_type, file_kind, file_id, file_name, file_mime_type,
              file_size, duration, thumb_file_id, status, feedback, submitted_at, reviewed_at, attempts, created_at)
  ON assignment_submissions TO authenticated;

DROP POLICY IF EXISTS assignment_submissions_select ON assignment_submissions;
CREATE POLICY assignment_submissions_select ON assignment_submissions FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR EXISTS (SELECT 1 FROM courses c WHERE c.id = assignment_submissions.course_id AND c.creator_id = (SELECT auth.uid()))
  );

-- ---------------------------------------------------------------------------
-- Student: submit or resubmit
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.submit_assignment(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.submit_assignment(uuid, text, uuid, boolean);
/**
 * p_upload_id: a file the student sent to the bot (optional).
 * p_keep_file: when resubmitting without a new file, keep the previous one.
 */
CREATE FUNCTION public.submit_assignment(p_assignment_id uuid, p_body text, p_upload_id uuid, p_keep_file boolean DEFAULT false)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_course_id uuid;
  v_body text := NULLIF(btrim(COALESCE(p_body, '')), '');
  v_upload student_uploads%ROWTYPE;
  v_existing assignment_submissions%ROWTYPE;
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;

  SELECT m.course_id INTO v_course_id
  FROM module_assignments a JOIN modules m ON m.id = a.module_id
  WHERE a.id = p_assignment_id;
  IF v_course_id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM enrollments WHERE course_id = v_course_id AND user_id = v_uid) THEN
    RAISE EXCEPTION 'not_enrolled' USING ERRCODE = '42501';
  END IF;

  IF v_body IS NOT NULL AND char_length(v_body) > 4000 THEN
    RAISE EXCEPTION 'too_long' USING ERRCODE = '22001';
  END IF;
  IF p_upload_id IS NOT NULL THEN
    SELECT * INTO v_upload FROM student_uploads WHERE id = p_upload_id AND user_id = v_uid;
    IF NOT FOUND THEN RAISE EXCEPTION 'upload_not_found' USING ERRCODE = '22023'; END IF;
  END IF;

  SELECT * INTO v_existing FROM assignment_submissions
   WHERE assignment_id = p_assignment_id AND user_id = v_uid FOR UPDATE;

  IF p_upload_id IS NULL AND p_keep_file AND v_existing.file_id IS NOT NULL THEN
    v_upload.media_type := v_existing.media_type;
    v_upload.file_kind := v_existing.file_kind;
    v_upload.file_id := v_existing.file_id;
    v_upload.file_name := v_existing.file_name;
    v_upload.file_mime_type := v_existing.file_mime_type;
    v_upload.file_size := v_existing.file_size;
    v_upload.duration := v_existing.duration;
    v_upload.thumb_file_id := v_existing.thumb_file_id;
  END IF;

  IF v_body IS NULL AND v_upload.file_id IS NULL THEN
    RAISE EXCEPTION 'empty' USING ERRCODE = '22023';
  END IF;

  IF FOUND THEN
    IF v_existing.status = 'accepted' THEN
      RAISE EXCEPTION 'already_accepted' USING ERRCODE = '22023';
    END IF;
    IF v_existing.attempts >= 20 THEN
      RAISE EXCEPTION 'too_many' USING ERRCODE = '54000';
    END IF;
    -- The previous feedback stays visible until the next review.
    UPDATE assignment_submissions SET
      body = v_body,
      media_type = v_upload.media_type, file_kind = v_upload.file_kind, file_id = v_upload.file_id,
      file_name = v_upload.file_name, file_mime_type = v_upload.file_mime_type, file_size = v_upload.file_size,
      duration = v_upload.duration, thumb_file_id = v_upload.thumb_file_id,
      status = 'submitted', submitted_at = now(),
      attempts = v_existing.attempts + CASE WHEN v_existing.status = 'needs_revision' THEN 1 ELSE 0 END,
      teacher_notified_at = NULL
    WHERE id = v_existing.id
    RETURNING id INTO v_id;
  ELSE
    INSERT INTO assignment_submissions (assignment_id, course_id, user_id, body,
      media_type, file_kind, file_id, file_name, file_mime_type, file_size, duration, thumb_file_id)
    VALUES (p_assignment_id, v_course_id, v_uid, v_body,
      v_upload.media_type, v_upload.file_kind, v_upload.file_id, v_upload.file_name, v_upload.file_mime_type,
      v_upload.file_size, v_upload.duration, v_upload.thumb_file_id)
    RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_assignment(uuid, text, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_assignment(uuid, text, uuid, boolean) TO authenticated;

-- ---------------------------------------------------------------------------
-- Creator: review
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.review_submission(uuid, text, text);
CREATE FUNCTION public.review_submission(p_submission_id uuid, p_status text, p_feedback text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_feedback text := NULLIF(btrim(COALESCE(p_feedback, '')), '');
BEGIN
  IF p_status NOT IN ('accepted', 'needs_revision') THEN
    RAISE EXCEPTION 'bad_status' USING ERRCODE = '22023';
  END IF;
  IF v_feedback IS NOT NULL AND char_length(v_feedback) > 2000 THEN
    RAISE EXCEPTION 'too_long' USING ERRCODE = '22001';
  END IF;
  IF p_status = 'needs_revision' AND v_feedback IS NULL THEN
    RAISE EXCEPTION 'feedback_required' USING ERRCODE = '22023';
  END IF;

  UPDATE assignment_submissions s SET
    status = p_status, feedback = v_feedback, reviewed_at = now(), student_notified_at = NULL
  WHERE s.id = p_submission_id
    AND EXISTS (SELECT 1 FROM courses c WHERE c.id = s.course_id AND c.creator_id = auth.uid());
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You can only review submissions to your own courses' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.review_submission(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_submission(uuid, text, text) TO authenticated;

/** The caller's review queue: submissions to their courses, oldest waiting first. */
DROP FUNCTION IF EXISTS public.creator_submissions(text);
CREATE FUNCTION public.creator_submissions(p_status text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(row ORDER BY
           CASE WHEN p_status = 'submitted' THEN extract(epoch FROM (row->>'submitted_at')::timestamptz)
                ELSE -extract(epoch FROM COALESCE(row->>'reviewed_at', row->>'submitted_at')::timestamptz) END), '[]'::jsonb)
  FROM (
    SELECT jsonb_build_object(
      'id', s.id, 'assignment_id', s.assignment_id, 'course_id', s.course_id, 'user_id', s.user_id,
      'body', s.body, 'media_type', s.media_type, 'file_kind', s.file_kind, 'file_name', s.file_name,
      'file_mime_type', s.file_mime_type, 'file_size', s.file_size, 'duration', s.duration,
      'has_thumb', s.thumb_file_id IS NOT NULL,
      'status', s.status, 'feedback', s.feedback, 'submitted_at', s.submitted_at, 'reviewed_at', s.reviewed_at,
      'attempts', s.attempts,
      'student_name', u.first_name, 'student_username', u.username,
      'course_title', c.title, 'module_title', m.title, 'instructions', a.instructions
    ) AS row
    FROM assignment_submissions s
    JOIN courses c ON c.id = s.course_id
    JOIN module_assignments a ON a.id = s.assignment_id
    JOIN modules m ON m.id = a.module_id
    JOIN users u ON u.id = s.user_id
    WHERE c.creator_id = auth.uid()
      AND (p_status = 'all' OR s.status = p_status)
    ORDER BY CASE WHEN p_status = 'submitted' THEN s.submitted_at END ASC,
             COALESCE(s.reviewed_at, s.submitted_at) DESC
    LIMIT 200
  ) x;
$$;
REVOKE ALL ON FUNCTION public.creator_submissions(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.creator_submissions(text) TO authenticated;

-- ---------------------------------------------------------------------------
-- Certificates: required assignments must be accepted
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_certificate(p_course_id uuid, p_name text)
RETURNS certificates
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cert certificates%ROWTYPE;
  v_name text := btrim(regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g'));
  v_lessons integer;
  v_done integer;
  v_title text;
  v_creator text;
  v_code text;
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;

  -- Already issued: return it unchanged (the name is fixed at issue time).
  SELECT * INTO v_cert FROM certificates WHERE user_id = v_uid AND course_id = p_course_id;
  IF FOUND THEN RETURN v_cert; END IF;

  IF NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.user_id = v_uid AND e.course_id = p_course_id) THEN
    RAISE EXCEPTION 'You are not enrolled in this course' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_name) NOT BETWEEN 2 AND 80 THEN
    RAISE EXCEPTION 'The name must be 2 to 80 characters' USING ERRCODE = '22023';
  END IF;

  SELECT count(*)::int INTO v_lessons
  FROM lessons l JOIN modules m ON m.id = l.module_id WHERE m.course_id = p_course_id;
  SELECT count(*)::int INTO v_done
  FROM lesson_progress lp JOIN lessons l ON l.id = lp.lesson_id JOIN modules m ON m.id = l.module_id
  WHERE m.course_id = p_course_id AND lp.user_id = v_uid AND lp.completed;
  IF v_lessons = 0 OR v_done < v_lessons THEN
    RAISE EXCEPTION 'Complete every lesson to get the certificate' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM quizzes q JOIN modules m ON m.id = q.module_id
    WHERE m.course_id = p_course_id
      AND EXISTS (SELECT 1 FROM quiz_questions qq WHERE qq.quiz_id = q.id)
      AND NOT EXISTS (SELECT 1 FROM quiz_attempts a WHERE a.quiz_id = q.id AND a.user_id = v_uid AND a.passed)
  ) THEN
    RAISE EXCEPTION 'Pass every module quiz to get the certificate' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM module_assignments a JOIN modules m ON m.id = a.module_id
    WHERE m.course_id = p_course_id AND a.required
      AND NOT EXISTS (SELECT 1 FROM assignment_submissions s
                      WHERE s.assignment_id = a.id AND s.user_id = v_uid AND s.status = 'accepted')
  ) THEN
    RAISE EXCEPTION 'Get every required assignment accepted to get the certificate' USING ERRCODE = 'P0001';
  END IF;

  SELECT c.title, u.first_name INTO v_title, v_creator
  FROM courses c JOIN users u ON u.id = c.creator_id WHERE c.id = p_course_id;

  -- 10 random characters from an unambiguous alphabet (~10^15 combinations).
  -- Built-ins only (gen_random_uuid + md5): pgcrypto lives in another schema on Supabase.
  LOOP
    SELECT string_agg(substr(v_alphabet, 1 + (get_byte(b, i) % 32), 1), '' ORDER BY i)
      INTO v_code
    FROM (SELECT decode(md5(gen_random_uuid()::text || clock_timestamp()::text), 'hex') AS b) x,
         generate_series(0, 9) i;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM certificates WHERE code = v_code);
  END LOOP;

  INSERT INTO certificates (code, user_id, course_id, student_name, course_title, creator_name, lesson_count)
  VALUES (v_code, v_uid, p_course_id, v_name, v_title, COALESCE(v_creator, ''), v_lessons)
  RETURNING * INTO v_cert;
  RETURN v_cert;
END;
$$;

NOTIFY pgrst, 'reload schema';
