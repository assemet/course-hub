/*
  # Deleting and archiving courses

  ## Archive (`courses.archived_at`)
  For a course that has students. An archived course:
  - is hidden from the catalog and listed apart on the creator's dashboard;
  - takes no new students: it cannot be joined or bought (checkouts opened
    before archiving are refused at payment too);
  - stays fully open to the students already in it, with their progress and
    certificates; for a free course, people not enrolled lose access to the
    lessons.
  The creator archives and restores it from the course editor (plain update
  of `archived_at`, allowed by the existing courses_update policy).

  ## Delete (`delete_course`)
  Deletes a course for good, with everything in it. Refused (`has_students`)
  while anyone other than the creator is enrolled or has paid for it, so no
  student loses a course, certificate or purchase record; archive those
  instead.

  Safe to run more than once.
*/

ALTER TABLE courses ADD COLUMN IF NOT EXISTS archived_at timestamptz;

-- Content: an archived free course is no longer open to everyone.
CREATE OR REPLACE FUNCTION public.can_read_course_content(p_course_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM courses c
    WHERE c.id = p_course_id
      AND (
        c.creator_id = auth.uid()
        OR (c.status = 'published' AND (
              (c.price_stars = 0 AND c.archived_at IS NULL)
              OR EXISTS (SELECT 1 FROM enrollments e WHERE e.course_id = c.id AND e.user_id = auth.uid())
            ))
      )
  );
$$;

-- Joining: no new students in an archived course. Students who bought it
-- before may still re-join. (Restrictive: applies on top of enrollments_insert.)
DROP POLICY IF EXISTS enrollments_not_archived ON enrollments;
CREATE POLICY enrollments_not_archived ON enrollments AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM courses c
      WHERE c.id = enrollments.course_id
        AND (
          c.archived_at IS NULL
          OR c.creator_id = (SELECT auth.uid())
          OR EXISTS (SELECT 1 FROM course_purchases p
                     WHERE p.course_id = c.id AND p.buyer_id = (SELECT auth.uid()) AND p.status = 'paid')
        ))
  );

-- Buying: no new checkout for an archived course.
CREATE OR REPLACE FUNCTION public.course_purchases_not_archived()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'pending' AND EXISTS (
       SELECT 1 FROM courses WHERE id = NEW.course_id AND archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'archived' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS course_purchases_not_archived ON course_purchases;
CREATE TRIGGER course_purchases_not_archived BEFORE INSERT OR UPDATE ON course_purchases
  FOR EACH ROW EXECUTE FUNCTION public.course_purchases_not_archived();

-- Paying: a checkout opened before archiving is refused too.
CREATE OR REPLACE FUNCTION public.purchase_precheck(p_purchase_id uuid, p_telegram_id bigint, p_amount integer)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_p course_purchases%ROWTYPE;
  v_course courses%ROWTYPE;
  v_buyer_tg bigint;
BEGIN
  SELECT * INTO v_p FROM course_purchases WHERE id = p_purchase_id;
  IF NOT FOUND OR v_p.status <> 'pending' THEN RETURN 'not_found'; END IF;

  SELECT telegram_id INTO v_buyer_tg FROM users WHERE id = v_p.buyer_id;
  IF v_buyer_tg IS DISTINCT FROM p_telegram_id THEN RETURN 'wrong_user'; END IF;

  SELECT * INTO v_course FROM courses WHERE id = v_p.course_id;
  IF NOT FOUND OR v_course.status <> 'published' OR v_course.price_stars = 0
     OR v_course.archived_at IS NOT NULL THEN
    RETURN 'unavailable';
  END IF;
  IF v_course.price_stars <> v_p.price_stars OR p_amount <> v_p.price_stars THEN RETURN 'price_changed'; END IF;

  IF EXISTS (SELECT 1 FROM enrollments WHERE course_id = v_p.course_id AND user_id = v_p.buyer_id) THEN
    RETURN 'already_owned';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.purchase_precheck(uuid, bigint, integer) FROM PUBLIC, anon, authenticated;

/**
 * Deletes one of the caller's courses with everything in it.
 * Errors: 42501 not the creator / not found; has_students (with the count
 * in the detail) when someone else is enrolled or has paid for it.
 */
CREATE OR REPLACE FUNCTION public.delete_course(p_course_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_students integer;
BEGIN
  PERFORM 1 FROM courses WHERE id = p_course_id AND creator_id = v_uid FOR UPDATE;
  IF v_uid IS NULL OR NOT FOUND THEN
    RAISE EXCEPTION 'Not your course' USING ERRCODE = '42501';
  END IF;

  SELECT count(DISTINCT u) INTO v_students FROM (
    SELECT user_id AS u FROM enrollments WHERE course_id = p_course_id AND user_id <> v_uid
    UNION
    SELECT buyer_id FROM course_purchases WHERE course_id = p_course_id AND status IN ('paid', 'refunded')
  ) s;
  IF v_students > 0 THEN
    RAISE EXCEPTION 'has_students' USING ERRCODE = '23503', DETAIL = v_students::text;
  END IF;

  -- Open checkouts no longer matter.
  DELETE FROM course_purchases WHERE course_id = p_course_id AND status = 'pending';
  DELETE FROM courses WHERE id = p_course_id;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_course(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_course(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
