/*
  # Paid courses (Telegram Stars)

  A creator can put a price in Stars on a course. Students pay inside Telegram;
  the platform keeps a fee (platform_fee_percent(), 7% for now) and records
  the creator's share for payouts.

  1. courses.price_stars: 0 = free, otherwise 1..10000 Stars.
  2. Content of a paid course (lessons, quizzes, flashcards, and through them
     resources, quiz questions and progress) is readable only by its creator
     and enrolled students. Students who enrolled while the course was free
     keep their access. Anyone can still see the outline (module and lesson
     titles) through course_outline().
  3. Students can't enroll themselves in a paid course; the payment webhook
     does it (or a past purchase allows re-joining). An enrollment can't be
     moved to another course.
  4. course_purchases: one row per checkout. start_course_purchase() (student)
     opens a pending row; purchase_precheck() / purchase_complete() /
     purchase_refunded() are for the payment webhook (service role only).

  Safe to run more than once.
*/

-- ---------------------------------------------------------------------------
-- Price
-- ---------------------------------------------------------------------------
ALTER TABLE courses ADD COLUMN IF NOT EXISTS price_stars integer NOT NULL DEFAULT 0;
ALTER TABLE courses DROP CONSTRAINT IF EXISTS courses_price_stars_check;
ALTER TABLE courses ADD CONSTRAINT courses_price_stars_check CHECK (price_stars BETWEEN 0 AND 10000);

/** Platform fee in percent for a creator's sales. One place to change when plans arrive. */
CREATE OR REPLACE FUNCTION public.platform_fee_percent(p_creator_id uuid)
RETURNS numeric
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT 7.0::numeric;
$$;

-- ---------------------------------------------------------------------------
-- Who may read a course's content
-- ---------------------------------------------------------------------------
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
              c.price_stars = 0
              OR EXISTS (SELECT 1 FROM enrollments e WHERE e.course_id = c.id AND e.user_id = auth.uid())
            ))
      )
  );
$$;
REVOKE ALL ON FUNCTION public.can_read_course_content(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_course_content(uuid) TO authenticated;

DROP POLICY IF EXISTS lessons_select ON lessons;
CREATE POLICY lessons_select ON lessons FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM modules m
    WHERE m.id = lessons.module_id AND public.can_read_course_content(m.course_id)));

DROP POLICY IF EXISTS quizzes_select ON quizzes;
CREATE POLICY quizzes_select ON quizzes FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM modules m
    WHERE m.id = quizzes.module_id AND public.can_read_course_content(m.course_id)));

DROP POLICY IF EXISTS flashcards_select ON flashcards;
CREATE POLICY flashcards_select ON flashcards FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM modules m
    WHERE m.id = flashcards.module_id AND public.can_read_course_content(m.course_id)));
-- resources, quiz_questions and lesson_progress check lessons/quizzes, so the
-- rules above apply to them too.

-- ---------------------------------------------------------------------------
-- Purchases
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS course_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Kept when a course or account is deleted: sales stay on record for payouts.
  course_id uuid REFERENCES courses(id) ON DELETE SET NULL,
  course_title text NOT NULL,
  buyer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  creator_id uuid REFERENCES users(id) ON DELETE SET NULL,
  price_stars integer NOT NULL CHECK (price_stars BETWEEN 1 AND 10000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'refunded')),
  terms_accepted_at timestamptz NOT NULL,
  -- Filled when paid.
  fee_percent numeric(5,2),
  fee_stars integer,
  creator_stars integer,
  telegram_payment_charge_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  refunded_at timestamptz
);

CREATE INDEX IF NOT EXISTS course_purchases_course_idx ON course_purchases (course_id, status);
CREATE INDEX IF NOT EXISTS course_purchases_creator_idx ON course_purchases (creator_id, status);
-- At most one open checkout per student and course (it is reused).
CREATE UNIQUE INDEX IF NOT EXISTS course_purchases_one_pending
  ON course_purchases (buyer_id, course_id) WHERE status = 'pending';

ALTER TABLE course_purchases ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS course_purchases_select ON course_purchases;
CREATE POLICY course_purchases_select ON course_purchases FOR SELECT TO authenticated
  USING (buyer_id = (SELECT auth.uid()) OR creator_id = (SELECT auth.uid()));
-- No direct writes: only the functions below change purchases.
REVOKE INSERT, UPDATE, DELETE ON course_purchases FROM authenticated, anon;

-- ---------------------------------------------------------------------------
-- Enrollment rules
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS enrollments_insert ON enrollments;
CREATE POLICY enrollments_insert ON enrollments FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1 FROM courses c
      WHERE c.id = enrollments.course_id
        AND (
          c.price_stars = 0
          OR c.creator_id = (SELECT auth.uid())
          -- Re-joining a course bought before.
          OR EXISTS (SELECT 1 FROM course_purchases p
                     WHERE p.course_id = c.id AND p.buyer_id = (SELECT auth.uid()) AND p.status = 'paid')
        ))
  );

-- Students update their own enrollment (last lesson, activity) but must not
-- move it to another course: that would skip paying.
CREATE OR REPLACE FUNCTION public.enrollments_keep_keys()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.course_id IS DISTINCT FROM OLD.course_id OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'An enrollment cannot be moved to another course or user' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS enrollments_keep_keys ON enrollments;
CREATE TRIGGER enrollments_keep_keys BEFORE UPDATE ON enrollments
  FOR EACH ROW EXECUTE FUNCTION public.enrollments_keep_keys();

-- ---------------------------------------------------------------------------
-- Outline of a published course (titles only), for the course page of a
-- paid course before buying.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.course_outline(uuid);
CREATE FUNCTION public.course_outline(p_course_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', m.id, 'course_id', m.course_id, 'title', m.title, 'description', m.description,
    'position', m.position, 'created_at', m.created_at,
    'lessons', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', l.id, 'module_id', l.module_id, 'title', l.title, 'position', l.position,
        'media_type', l.media_type, 'media_duration', l.media_duration
      ) ORDER BY l.position, l.created_at)
      FROM lessons l WHERE l.module_id = m.id
    ), '[]'::jsonb)
  ) ORDER BY m.position, m.created_at), '[]'::jsonb)
  FROM modules m
  JOIN courses c ON c.id = m.course_id
  WHERE m.course_id = p_course_id
    AND (c.status = 'published' OR c.creator_id = auth.uid());
$$;
REVOKE ALL ON FUNCTION public.course_outline(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.course_outline(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- Checkout (student): open or reuse a pending purchase
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.start_course_purchase(uuid, boolean);
CREATE FUNCTION public.start_course_purchase(p_course_id uuid, p_accept_terms boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_course courses%ROWTYPE;
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501';
  END IF;
  IF p_accept_terms IS NOT TRUE THEN
    RAISE EXCEPTION 'terms_not_accepted' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_course FROM courses WHERE id = p_course_id AND status = 'published';
  IF NOT FOUND OR v_course.price_stars = 0 THEN
    RAISE EXCEPTION 'not_for_sale' USING ERRCODE = '22023';
  END IF;
  IF v_course.creator_id = v_uid THEN
    RAISE EXCEPTION 'own_course' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM enrollments WHERE course_id = p_course_id AND user_id = v_uid)
     OR EXISTS (SELECT 1 FROM course_purchases WHERE course_id = p_course_id AND buyer_id = v_uid AND status = 'paid') THEN
    RAISE EXCEPTION 'already_owned' USING ERRCODE = '23505';
  END IF;

  -- Reuse the open checkout, refreshed with the current price and title.
  UPDATE course_purchases
     SET price_stars = v_course.price_stars, course_title = v_course.title,
         creator_id = v_course.creator_id, terms_accepted_at = now()
   WHERE buyer_id = v_uid AND course_id = p_course_id AND status = 'pending'
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    INSERT INTO course_purchases (course_id, course_title, buyer_id, creator_id, price_stars, terms_accepted_at)
    VALUES (p_course_id, v_course.title, v_uid, v_course.creator_id, v_course.price_stars, now())
    RETURNING id INTO v_id;
  END IF;

  RETURN jsonb_build_object(
    'purchase_id', v_id,
    'price_stars', v_course.price_stars,
    'title', v_course.title,
    'description', v_course.description,
    'cover_url', v_course.cover_url
  );
END;
$$;
REVOKE ALL ON FUNCTION public.start_course_purchase(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_course_purchase(uuid, boolean) TO authenticated;

-- ---------------------------------------------------------------------------
-- Payment webhook (service role only)
-- ---------------------------------------------------------------------------

/** NULL when the checkout may be paid, otherwise a reason code. */
DROP FUNCTION IF EXISTS public.purchase_precheck(uuid, bigint, integer);
CREATE FUNCTION public.purchase_precheck(p_purchase_id uuid, p_telegram_id bigint, p_amount integer)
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
  IF NOT FOUND OR v_course.status <> 'published' OR v_course.price_stars = 0 THEN RETURN 'unavailable'; END IF;
  IF v_course.price_stars <> v_p.price_stars OR p_amount <> v_p.price_stars THEN RETURN 'price_changed'; END IF;

  IF EXISTS (SELECT 1 FROM enrollments WHERE course_id = v_p.course_id AND user_id = v_p.buyer_id) THEN
    RETURN 'already_owned';
  END IF;
  RETURN NULL;
END;
$$;

/**
 * Records a successful payment and enrolls the payer. Idempotent per charge id
 * (Telegram may deliver the update twice). Telegram has already taken the
 * Stars, so this never refuses: it records what was paid and grants access.
 */
DROP FUNCTION IF EXISTS public.purchase_complete(uuid, bigint, integer, text);
CREATE FUNCTION public.purchase_complete(p_purchase_id uuid, p_telegram_id bigint, p_amount integer, p_charge_id text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_p course_purchases%ROWTYPE;
  v_payer uuid;
  v_pct numeric;
  v_fee integer;
BEGIN
  -- Already recorded?
  SELECT * INTO v_p FROM course_purchases WHERE telegram_payment_charge_id = p_charge_id;
  IF FOUND THEN
    RETURN jsonb_build_object('purchase_id', v_p.id, 'course_id', v_p.course_id, 'course_title', v_p.course_title, 'duplicate', true);
  END IF;

  SELECT * INTO v_p FROM course_purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'purchase % not found for charge %', p_purchase_id, p_charge_id;
  END IF;
  SELECT id INTO v_payer FROM users WHERE telegram_id = p_telegram_id;
  v_payer := COALESCE(v_payer, v_p.buyer_id);

  v_pct := public.platform_fee_percent(v_p.creator_id);
  v_fee := round(p_amount * v_pct / 100.0)::integer;

  IF v_p.status = 'pending' THEN
    UPDATE course_purchases
       SET status = 'paid', buyer_id = v_payer, price_stars = p_amount,
           fee_percent = v_pct, fee_stars = v_fee, creator_stars = p_amount - v_fee,
           telegram_payment_charge_id = p_charge_id, paid_at = now()
     WHERE id = v_p.id;
  ELSE
    -- The same checkout was paid twice: keep the second payment on record too.
    INSERT INTO course_purchases (course_id, course_title, buyer_id, creator_id, price_stars, status, terms_accepted_at,
                                  fee_percent, fee_stars, creator_stars, telegram_payment_charge_id, paid_at)
    VALUES (v_p.course_id, v_p.course_title, v_payer, v_p.creator_id, p_amount, 'paid', v_p.terms_accepted_at,
            v_pct, v_fee, p_amount - v_fee, p_charge_id, now());
  END IF;

  IF v_p.course_id IS NOT NULL AND v_payer IS NOT NULL THEN
    INSERT INTO enrollments (user_id, course_id) VALUES (v_payer, v_p.course_id)
    ON CONFLICT (user_id, course_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('purchase_id', v_p.id, 'course_id', v_p.course_id, 'course_title', v_p.course_title, 'duplicate', false);
END;
$$;

/** A payment was refunded: mark it and remove access unless another paid purchase remains. */
DROP FUNCTION IF EXISTS public.purchase_refunded(text);
CREATE FUNCTION public.purchase_refunded(p_charge_id text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_p course_purchases%ROWTYPE;
BEGIN
  UPDATE course_purchases SET status = 'refunded', refunded_at = now()
   WHERE telegram_payment_charge_id = p_charge_id AND status = 'paid'
  RETURNING * INTO v_p;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF NOT EXISTS (SELECT 1 FROM course_purchases
                 WHERE course_id = v_p.course_id AND buyer_id = v_p.buyer_id AND status = 'paid') THEN
    DELETE FROM enrollments WHERE course_id = v_p.course_id AND user_id = v_p.buyer_id;
  END IF;
  RETURN jsonb_build_object('purchase_id', v_p.id, 'course_id', v_p.course_id, 'course_title', v_p.course_title);
END;
$$;

REVOKE ALL ON FUNCTION public.purchase_precheck(uuid, bigint, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_complete(uuid, bigint, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_refunded(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_precheck(uuid, bigint, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.purchase_complete(uuid, bigint, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.purchase_refunded(text) TO service_role;

NOTIFY pgrst, 'reload schema';
