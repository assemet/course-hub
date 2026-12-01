/*
  # Plans: free plan limits, Pro plans, and no more Stars sales through the platform bot

  ## Plans (plan_limits)
  | plan      | active students | published courses | paid courses | Excel export | announcements/day |
  |-----------|-----------------|-------------------|--------------|--------------|-------------------|
  | free      | 30              | 1                 | no           | no           | 1                 |
  | pro500    | 500             | unlimited         | yes          | yes          | 3                 |
  | pro2000   | 2,000           | unlimited         | yes          | yes          | 3                 |
  | unlimited | unlimited       | unlimited         | yes          | yes          | 5                 |

  An **active student** is someone enrolled in one of the creator's courses
  who joined or opened a lesson in the last 30 days, counted once across all
  of the creator's courses. The creator never counts.

  ## creator_plans
  One row per creator who has a plan or has hit a limit (no row = free).
  - `plan`, `period_end`: paid until `period_end`, then 7 days of grace, then
    free again. NULL `period_end` = no end (granted by hand, e.g. beta testers):
      INSERT INTO creator_plans (creator_id, plan) VALUES ('<user id>', 'pro500')
      ON CONFLICT (creator_id) DO UPDATE SET plan = EXCLUDED.plan, period_end = NULL;
  - `over_limit_since`: when the creator first reached the student limit.
  Written by the database itself (and later by the payment flow); creators
  can only read their own row.

  ## Limits
  - Joining: when a creator is at the student limit, new students may still
    join for 7 days from the first time it was reached; after that, joining
    fails with `plan_limit` until the creator upgrades or students go
    inactive. Enrolled students are never affected, and a student already
    active in another of the creator's courses is not a new one.
  - Publishing: publishing (or restoring from the archive) beyond the plan's
    course count fails with `plan_course_limit`. Courses already published
    stay published.
  - Excel export (creator_students_report) needs a Pro plan.
  - Announcements per day: plan_announcements_per_day(), read by the
    course-announce function.

  ## Stars sales
  stars_sales_enabled() is false: no new checkouts for paid courses through
  the platform bot, and open ones are refused at payment. Students who bought
  before keep access and can re-join. To turn sales back on:
    CREATE OR REPLACE FUNCTION public.stars_sales_enabled() RETURNS boolean
      LANGUAGE sql IMMUTABLE AS $$ SELECT true $$;

  Safe to run more than once.
*/

-- ---------------------------------------------------------------------------
-- Plans
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.plan_limits(p_plan text)
RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE p_plan
    WHEN 'pro500' THEN jsonb_build_object('max_active', 500, 'max_published', NULL, 'paid_courses', true, 'export', true, 'announcements_per_day', 3)
    WHEN 'pro2000' THEN jsonb_build_object('max_active', 2000, 'max_published', NULL, 'paid_courses', true, 'export', true, 'announcements_per_day', 3)
    WHEN 'unlimited' THEN jsonb_build_object('max_active', NULL, 'max_published', NULL, 'paid_courses', true, 'export', true, 'announcements_per_day', 5)
    ELSE jsonb_build_object('max_active', 30, 'max_published', 1, 'paid_courses', false, 'export', false, 'announcements_per_day', 1)
  END;
$$;
GRANT EXECUTE ON FUNCTION public.plan_limits(text) TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS creator_plans (
  creator_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  plan text NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro500', 'pro2000', 'unlimited')),
  period_end timestamptz,
  over_limit_since timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE creator_plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON creator_plans FROM anon;
REVOKE INSERT, UPDATE, DELETE ON creator_plans FROM authenticated;
GRANT SELECT ON creator_plans TO authenticated;
DROP POLICY IF EXISTS creator_plans_select ON creator_plans;
CREATE POLICY creator_plans_select ON creator_plans FOR SELECT TO authenticated
  USING (creator_id = (SELECT auth.uid()));

/** The plan in force: a paid plan until period_end + 7 days of grace, otherwise free. */
CREATE OR REPLACE FUNCTION public.creator_effective_plan(p_creator uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT p.plan FROM creator_plans p
    WHERE p.creator_id = p_creator
      AND p.plan <> 'free'
      AND (p.period_end IS NULL OR p.period_end + interval '7 days' > now())
  ), 'free');
$$;
REVOKE ALL ON FUNCTION public.creator_effective_plan(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.creator_effective_plan(uuid) TO authenticated, service_role;

/** Students who joined or opened a lesson in the creator's courses in the last 30 days. */
CREATE OR REPLACE FUNCTION public.creator_active_students(p_creator uuid)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(DISTINCT e.user_id)::integer
  FROM enrollments e
  JOIN courses c ON c.id = e.course_id
  WHERE c.creator_id = p_creator
    AND e.user_id <> p_creator
    AND GREATEST(e.last_activity_at, e.created_at) > now() - interval '30 days';
$$;
REVOKE ALL ON FUNCTION public.creator_active_students(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.creator_published_courses(p_creator uuid)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*)::integer FROM courses
  WHERE creator_id = p_creator AND status = 'published' AND archived_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.creator_published_courses(uuid) FROM PUBLIC, anon, authenticated;

/** The caller's plan and how much of it is used, for the dashboard. */
CREATE OR REPLACE FUNCTION public.my_plan_usage()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_row creator_plans%ROWTYPE;
  v_plan text;
  v_active integer;
  v_max integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_row FROM creator_plans WHERE creator_id = v_uid;
  v_plan := public.creator_effective_plan(v_uid);
  v_active := public.creator_active_students(v_uid);
  v_max := (public.plan_limits(v_plan) ->> 'max_active')::integer;
  RETURN jsonb_build_object(
    'plan', v_plan,
    'subscribed_plan', COALESCE(v_row.plan, 'free'),
    'period_end', v_row.period_end,
    'limits', public.plan_limits(v_plan),
    'active_students', v_active,
    'published_courses', public.creator_published_courses(v_uid),
    -- Grace only matters while still at the limit.
    'over_limit_since', CASE WHEN v_max IS NOT NULL AND v_active >= v_max THEN v_row.over_limit_since END
  );
END;
$$;
REVOKE ALL ON FUNCTION public.my_plan_usage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_plan_usage() TO authenticated;

CREATE OR REPLACE FUNCTION public.plan_announcements_per_day(p_creator uuid)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (public.plan_limits(public.creator_effective_plan(p_creator)) ->> 'announcements_per_day')::integer;
$$;
REVOKE ALL ON FUNCTION public.plan_announcements_per_day(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.plan_announcements_per_day(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- Student limit on joining
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enrollments_plan_limit()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_creator uuid;
  v_max integer;
  v_since timestamptz;
BEGIN
  -- Server-side enrollments (paid checkout) are not limited.
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;

  SELECT creator_id INTO v_creator FROM courses WHERE id = NEW.course_id;
  IF v_creator IS NULL OR v_creator = NEW.user_id THEN RETURN NEW; END IF;

  v_max := (public.plan_limits(public.creator_effective_plan(v_creator)) ->> 'max_active')::integer;
  IF v_max IS NULL THEN RETURN NEW; END IF;

  -- Already one of the creator's active students: not a new one.
  IF EXISTS (
    SELECT 1 FROM enrollments e JOIN courses c ON c.id = e.course_id
    WHERE c.creator_id = v_creator AND e.user_id = NEW.user_id
      AND GREATEST(e.last_activity_at, e.created_at) > now() - interval '30 days'
  ) THEN
    RETURN NEW;
  END IF;

  IF public.creator_active_students(v_creator) < v_max THEN
    UPDATE creator_plans SET over_limit_since = NULL, updated_at = now()
     WHERE creator_id = v_creator AND over_limit_since IS NOT NULL;
    RETURN NEW;
  END IF;

  -- At the limit: 7 days of grace from the first time.
  INSERT INTO creator_plans (creator_id, over_limit_since) VALUES (v_creator, now())
  ON CONFLICT (creator_id) DO UPDATE
    SET over_limit_since = COALESCE(creator_plans.over_limit_since, now()), updated_at = now()
  RETURNING over_limit_since INTO v_since;
  IF v_since > now() - interval '7 days' THEN RETURN NEW; END IF;

  RAISE EXCEPTION 'plan_limit' USING ERRCODE = 'P0001', HINT = 'The teacher''s plan is full';
END;
$$;
DROP TRIGGER IF EXISTS enrollments_plan_limit ON enrollments;
CREATE TRIGGER enrollments_plan_limit BEFORE INSERT ON enrollments
  FOR EACH ROW EXECUTE FUNCTION public.enrollments_plan_limit();

-- ---------------------------------------------------------------------------
-- Published course limit
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.courses_plan_limit()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max integer;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF NEW.status <> 'published' OR NEW.archived_at IS NOT NULL THEN RETURN NEW; END IF;
  -- Only when a course becomes visible (published, or restored from the archive).
  IF TG_OP = 'UPDATE' AND OLD.status = 'published' AND OLD.archived_at IS NULL THEN RETURN NEW; END IF;

  v_max := (public.plan_limits(public.creator_effective_plan(NEW.creator_id)) ->> 'max_published')::integer;
  IF v_max IS NULL THEN RETURN NEW; END IF;
  IF (SELECT count(*) FROM courses
      WHERE creator_id = NEW.creator_id AND status = 'published' AND archived_at IS NULL AND id <> NEW.id) >= v_max THEN
    RAISE EXCEPTION 'plan_course_limit' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS courses_plan_limit ON courses;
CREATE TRIGGER courses_plan_limit BEFORE INSERT OR UPDATE OF status, archived_at ON courses
  FOR EACH ROW EXECUTE FUNCTION public.courses_plan_limit();

-- ---------------------------------------------------------------------------
-- Excel export: Pro only
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.creator_students_report(p_course_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_title text;
BEGIN
  SELECT c.title INTO v_title FROM courses c WHERE c.id = p_course_id AND c.creator_id = auth.uid();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You can only export students of your own courses' USING ERRCODE = '42501';
  END IF;
  -- Excel export is a Pro feature (the students-export function reports 42501 as "forbidden").
  IF NOT (public.plan_limits(public.creator_effective_plan(auth.uid())) ->> 'export')::boolean THEN
    RAISE EXCEPTION 'plan_feature' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'course_title', v_title,
    'lessons', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', l.id, 'title', l.title, 'module_title', m.title,
        'completed', (
          SELECT count(*) FROM lesson_progress lp
          JOIN enrollments e ON e.user_id = lp.user_id AND e.course_id = p_course_id
          WHERE lp.lesson_id = l.id AND lp.completed
        )
      ) ORDER BY m.position, m.created_at, l.position, l.created_at)
      FROM lessons l JOIN modules m ON m.id = l.module_id
      WHERE m.course_id = p_course_id
    ), '[]'::jsonb),
    'quizzes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', q.id, 'module_title', m.title, 'pass_percent', q.pass_percent,
        'question_count', (SELECT count(*) FROM quiz_questions qq WHERE qq.quiz_id = q.id)
      ) ORDER BY m.position, m.created_at)
      FROM quizzes q JOIN modules m ON m.id = q.module_id
      WHERE m.course_id = p_course_id
        AND EXISTS (SELECT 1 FROM quiz_questions qq WHERE qq.quiz_id = q.id)
    ), '[]'::jsonb),
    'students', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'user_id', u.id,
        'first_name', u.first_name,
        'username', u.username,
        'enrolled_at', e.created_at,
        'last_activity_at', e.last_activity_at,
        'completed_lessons', (
          SELECT count(*) FROM lesson_progress lp
          JOIN lessons l ON l.id = lp.lesson_id
          JOIN modules m ON m.id = l.module_id
          WHERE lp.user_id = e.user_id AND m.course_id = p_course_id AND lp.completed
        ),
        'current_lesson_title', cl.title,
        'certificate_code', cert.code,
        'certificate_issued_at', cert.issued_at,
        'questions_asked', (
          SELECT count(*) FROM lesson_questions lq
          WHERE lq.course_id = p_course_id AND lq.author_id = e.user_id
        )
      ) ORDER BY e.created_at)
      FROM enrollments e
      JOIN users u ON u.id = e.user_id
      LEFT JOIN lessons cl ON cl.id = e.last_lesson_id
      LEFT JOIN certificates cert ON cert.user_id = e.user_id AND cert.course_id = p_course_id
      WHERE e.course_id = p_course_id
    ), '[]'::jsonb),
    'quiz_results', COALESCE((
      SELECT jsonb_agg(r) FROM (
        SELECT DISTINCT ON (a.user_id, a.quiz_id)
          jsonb_build_object(
            'user_id', a.user_id, 'quiz_id', a.quiz_id,
            'best_score', a.score, 'total', a.total,
            'passed', bool_or(a.passed) OVER (PARTITION BY a.user_id, a.quiz_id),
            'attempts', count(*) OVER (PARTITION BY a.user_id, a.quiz_id),
            'last_attempt_at', max(a.created_at) OVER (PARTITION BY a.user_id, a.quiz_id)
          ) AS r
        FROM quiz_attempts a
        JOIN quizzes q ON q.id = a.quiz_id
        JOIN modules m ON m.id = q.module_id
        JOIN enrollments e ON e.user_id = a.user_id AND e.course_id = p_course_id
        WHERE m.course_id = p_course_id
        ORDER BY a.user_id, a.quiz_id,
          (a.score::numeric / NULLIF(a.total, 0)) DESC NULLS LAST, a.created_at DESC
      ) best
    ), '[]'::jsonb)
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- Stars sales through the platform bot: off
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.stars_sales_enabled()
RETURNS boolean
LANGUAGE sql IMMUTABLE
AS $$ SELECT false $$;
GRANT EXECUTE ON FUNCTION public.stars_sales_enabled() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.course_purchases_sales_open()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'pending' AND NOT public.stars_sales_enabled() THEN
    RAISE EXCEPTION 'not_for_sale' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS course_purchases_sales_open ON course_purchases;
CREATE TRIGGER course_purchases_sales_open BEFORE INSERT OR UPDATE ON course_purchases
  FOR EACH ROW EXECUTE FUNCTION public.course_purchases_sales_open();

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
     OR v_course.archived_at IS NOT NULL OR NOT public.stars_sales_enabled() THEN
    RETURN 'unavailable';
  END IF;
  IF v_course.price_stars <> v_p.price_stars OR p_amount <> v_p.price_stars THEN RETURN 'price_changed'; END IF;

  IF EXISTS (SELECT 1 FROM enrollments WHERE course_id = v_p.course_id AND user_id = v_p.buyer_id) THEN
    RETURN 'already_owned';
  END IF;
  RETURN NULL;
END;
$$;

NOTIFY pgrst, 'reload schema';
