/*
  # Assignment review: overview and filtered lists

  For creators with many answers: instead of one long list, the app shows
  each assignment with its counts, then the answers of one assignment by
  status (with search and paging), including students who haven't answered.

  - creator_assignment_overview(): one row per assignment of the caller's
    courses with waiting / needs_revision / accepted / not_submitted counts.
  - creator_assignment_answers(assignment, status, search, offset, limit):
    status is 'submitted', 'needs_revision', 'accepted' or 'not_submitted'
    (enrolled students without an answer).

  Both only return the caller's own courses. Safe to run more than once.
*/

DROP FUNCTION IF EXISTS public.creator_assignment_overview();
CREATE FUNCTION public.creator_assignment_overview()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(row ORDER BY course_title, module_position, module_created), '[]'::jsonb)
  FROM (
    SELECT
      c.title AS course_title, m.position AS module_position, m.created_at AS module_created,
      jsonb_build_object(
        'assignment_id', a.id,
        'module_id', m.id,
        'module_title', m.title,
        'course_id', c.id,
        'course_title', c.title,
        'required', a.required,
        'instructions', a.instructions,
        'waiting', (SELECT count(*) FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.status = 'submitted'),
        'needs_revision', (SELECT count(*) FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.status = 'needs_revision'),
        'accepted', (SELECT count(*) FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.status = 'accepted'),
        'not_submitted', (
          SELECT count(*) FROM enrollments e
          WHERE e.course_id = c.id
            AND NOT EXISTS (SELECT 1 FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.user_id = e.user_id)
        ),
        'oldest_waiting_at', (SELECT min(s.submitted_at) FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.status = 'submitted')
      ) AS row
    FROM module_assignments a
    JOIN modules m ON m.id = a.module_id
    JOIN courses c ON c.id = m.course_id
    WHERE c.creator_id = auth.uid()
  ) x;
$$;
REVOKE ALL ON FUNCTION public.creator_assignment_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.creator_assignment_overview() TO authenticated;

DROP FUNCTION IF EXISTS public.creator_assignment_answers(uuid, text, text, integer, integer);
CREATE FUNCTION public.creator_assignment_answers(
  p_assignment_id uuid,
  p_status text,
  p_search text DEFAULT NULL,
  p_offset integer DEFAULT 0,
  p_limit integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_course_id uuid;
  v_search text := NULLIF(lower(btrim(COALESCE(p_search, ''))), '');
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_result jsonb;
BEGIN
  SELECT c.id INTO v_course_id
  FROM module_assignments a JOIN modules m ON m.id = a.module_id JOIN courses c ON c.id = m.course_id
  WHERE a.id = p_assignment_id AND c.creator_id = auth.uid();
  IF v_course_id IS NULL THEN
    RAISE EXCEPTION 'You can only review assignments of your own courses' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('submitted', 'needs_revision', 'accepted', 'not_submitted') THEN
    RAISE EXCEPTION 'bad_status' USING ERRCODE = '22023';
  END IF;

  IF p_status = 'not_submitted' THEN
    SELECT COALESCE(jsonb_agg(r ORDER BY ord), '[]'::jsonb) INTO v_result FROM (
      SELECT row_number() OVER (ORDER BY e.last_activity_at DESC NULLS LAST, e.created_at) AS ord,
        jsonb_build_object(
          'user_id', u.id, 'student_name', u.first_name, 'student_username', u.username,
          'enrolled_at', e.created_at, 'last_activity_at', e.last_activity_at
        ) AS r
      FROM enrollments e JOIN users u ON u.id = e.user_id
      WHERE e.course_id = v_course_id
        AND NOT EXISTS (SELECT 1 FROM assignment_submissions s WHERE s.assignment_id = p_assignment_id AND s.user_id = e.user_id)
        AND (v_search IS NULL
             OR position(v_search IN lower(COALESCE(u.first_name, ''))) > 0
             OR position(v_search IN lower(COALESCE(u.username, ''))) > 0)
      ORDER BY e.last_activity_at DESC NULLS LAST, e.created_at
      OFFSET v_offset LIMIT v_limit
    ) x;
    RETURN v_result;
  END IF;

  SELECT COALESCE(jsonb_agg(r ORDER BY ord), '[]'::jsonb) INTO v_result FROM (
    SELECT row_number() OVER (
             ORDER BY CASE WHEN p_status = 'submitted' THEN s.submitted_at END ASC,
                      COALESCE(s.reviewed_at, s.submitted_at) DESC) AS ord,
      jsonb_build_object(
        'id', s.id, 'assignment_id', s.assignment_id, 'course_id', s.course_id, 'user_id', s.user_id,
        'body', s.body, 'media_type', s.media_type, 'file_kind', s.file_kind, 'file_name', s.file_name,
        'file_mime_type', s.file_mime_type, 'file_size', s.file_size, 'duration', s.duration,
        'has_thumb', s.thumb_file_id IS NOT NULL,
        'status', s.status, 'feedback', s.feedback, 'submitted_at', s.submitted_at, 'reviewed_at', s.reviewed_at,
        'attempts', s.attempts,
        'student_name', u.first_name, 'student_username', u.username
      ) AS r
    FROM assignment_submissions s JOIN users u ON u.id = s.user_id
    WHERE s.assignment_id = p_assignment_id AND s.status = p_status
      AND (v_search IS NULL
           OR position(v_search IN lower(COALESCE(u.first_name, ''))) > 0
           OR position(v_search IN lower(COALESCE(u.username, ''))) > 0)
    ORDER BY CASE WHEN p_status = 'submitted' THEN s.submitted_at END ASC,
             COALESCE(s.reviewed_at, s.submitted_at) DESC
    OFFSET v_offset LIMIT v_limit
  ) x;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.creator_assignment_answers(uuid, text, text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.creator_assignment_answers(uuid, text, text, integer, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
