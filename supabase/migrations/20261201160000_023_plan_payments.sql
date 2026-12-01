/*
  # Paying for plans: monthly Telegram Stars subscriptions

  A creator picks a Pro plan; the plan-checkout function opens a Stars
  invoice that renews every 30 days (Telegram's subscription_period). The
  telegram-webhook function records each payment (the first one and every
  renewal) and moves the plan's end date forward.

  ## plan_checkouts
  One per subscription started. The invoice payload is `plan:<id>`, and
  Telegram repeats it on every renewal. `subscription_charge_id` is the first
  charge, which identifies the subscription for editUserStarSubscription
  (cancel / resume renewing).

  ## plan_payments
  Every Stars payment for a plan (first and renewals), unique per Telegram
  charge, so a repeated update is recorded once.

  ## creator_plans
  - `checkout_id`: the subscription in force.
  - `auto_renew`: false after "Cancel renewal" in the app; the plan then
    runs to `period_end` (+7 days of grace, migration 022) and ends.

  Switching plans starts a new subscription at once; the webhook cancels the
  old one's renewal. A refund of the latest payment ends the plan at once.

  Only the service role (webhook, plan-checkout) changes these tables;
  creators can read their own rows.

  Safe to run more than once.
*/

CREATE TABLE IF NOT EXISTS plan_checkouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan text NOT NULL CHECK (plan IN ('pro500', 'pro2000', 'unlimited')),
  price_stars integer NOT NULL CHECK (price_stars > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'ended')),
  subscription_charge_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz
);
CREATE INDEX IF NOT EXISTS plan_checkouts_creator_idx ON plan_checkouts (creator_id);

CREATE TABLE IF NOT EXISTS plan_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checkout_id uuid REFERENCES plan_checkouts(id) ON DELETE SET NULL,
  creator_id uuid REFERENCES users(id) ON DELETE SET NULL,
  plan text NOT NULL,
  stars integer NOT NULL,
  telegram_payment_charge_id text NOT NULL UNIQUE,
  period_end timestamptz NOT NULL,
  is_renewal boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'refunded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  refunded_at timestamptz
);
CREATE INDEX IF NOT EXISTS plan_payments_creator_idx ON plan_payments (creator_id, created_at DESC);

ALTER TABLE creator_plans ADD COLUMN IF NOT EXISTS checkout_id uuid REFERENCES plan_checkouts(id) ON DELETE SET NULL;
ALTER TABLE creator_plans ADD COLUMN IF NOT EXISTS auto_renew boolean NOT NULL DEFAULT true;

ALTER TABLE plan_checkouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plan_checkouts, plan_payments FROM anon;
REVOKE INSERT, UPDATE, DELETE ON plan_checkouts, plan_payments FROM authenticated;
GRANT SELECT ON plan_checkouts, plan_payments TO authenticated;
DROP POLICY IF EXISTS plan_checkouts_select ON plan_checkouts;
CREATE POLICY plan_checkouts_select ON plan_checkouts FOR SELECT TO authenticated
  USING (creator_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS plan_payments_select ON plan_payments;
CREATE POLICY plan_payments_select ON plan_payments FOR SELECT TO authenticated
  USING (creator_id = (SELECT auth.uid()));

/** Monthly price of a paid plan, in Stars (keep in step with PLANS in planService.ts). */
CREATE OR REPLACE FUNCTION public.plan_price(p_plan text)
RETURNS integer
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE p_plan WHEN 'pro500' THEN 700 WHEN 'pro2000' THEN 1500 WHEN 'unlimited' THEN 3000 END;
$$;
GRANT EXECUTE ON FUNCTION public.plan_price(text) TO authenticated, service_role;

/**
 * Called (as the creator) by plan-checkout before it opens the invoice.
 * Errors: 42501 not a creator; bad_plan; already_subscribed (this plan is
 * already in force and renewing).
 */
CREATE OR REPLACE FUNCTION public.start_plan_checkout(p_plan text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_price integer := public.plan_price(p_plan);
  v_row creator_plans%ROWTYPE;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR NOT EXISTS (SELECT 1 FROM users WHERE id = v_uid AND role = 'creator') THEN
    RAISE EXCEPTION 'Only creators can subscribe' USING ERRCODE = '42501';
  END IF;
  IF v_price IS NULL THEN RAISE EXCEPTION 'bad_plan' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_row FROM creator_plans WHERE creator_id = v_uid;
  IF FOUND AND v_row.plan = p_plan AND v_row.auto_renew AND v_row.checkout_id IS NOT NULL
     AND v_row.period_end > now() THEN
    RAISE EXCEPTION 'already_subscribed' USING ERRCODE = '23505';
  END IF;

  -- Reuse an open checkout for the same plan.
  UPDATE plan_checkouts SET price_stars = v_price, created_at = now()
   WHERE creator_id = v_uid AND plan = p_plan AND status = 'pending'
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    INSERT INTO plan_checkouts (creator_id, plan, price_stars) VALUES (v_uid, p_plan, v_price)
    RETURNING id INTO v_id;
  END IF;
  RETURN jsonb_build_object('checkout_id', v_id, 'plan', p_plan, 'price_stars', v_price);
END;
$$;
REVOKE ALL ON FUNCTION public.start_plan_checkout(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_plan_checkout(text) TO authenticated;

/** Webhook, before Telegram takes the Stars: NULL = OK, otherwise a reason code. */
CREATE OR REPLACE FUNCTION public.plan_precheck(p_checkout_id uuid, p_telegram_id bigint, p_amount integer)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c plan_checkouts%ROWTYPE;
BEGIN
  SELECT * INTO v_c FROM plan_checkouts WHERE id = p_checkout_id;
  IF NOT FOUND OR v_c.status = 'ended' THEN RETURN 'not_found'; END IF;
  IF (SELECT telegram_id FROM users WHERE id = v_c.creator_id) IS DISTINCT FROM p_telegram_id THEN
    RETURN 'wrong_user';
  END IF;
  IF p_amount <> v_c.price_stars THEN RETURN 'price_changed'; END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.plan_precheck(uuid, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.plan_precheck(uuid, bigint, integer) TO service_role;

/**
 * Webhook: a plan payment went through (first payment or renewal). Telegram
 * has taken the Stars, so this always records it. Idempotent per charge.
 * Returns what the webhook needs to tell the creator, and `cancel_charge_id`
 * when an older subscription's renewal must be stopped (plan switched, or a
 * renewal of a subscription that was already replaced).
 */
CREATE OR REPLACE FUNCTION public.plan_payment_record(
  p_checkout_id uuid, p_telegram_id bigint, p_amount integer, p_charge_id text, p_period_end timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c plan_checkouts%ROWTYPE;
  v_row creator_plans%ROWTYPE;
  v_end timestamptz := COALESCE(p_period_end, now() + interval '30 days');
  v_renewal boolean;
  v_cancel text;
  v_tg bigint;
  v_lang text;
BEGIN
  IF EXISTS (SELECT 1 FROM plan_payments WHERE telegram_payment_charge_id = p_charge_id) THEN
    RETURN jsonb_build_object('duplicate', true);
  END IF;

  SELECT * INTO v_c FROM plan_checkouts WHERE id = p_checkout_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown plan checkout %', p_checkout_id; END IF;
  SELECT telegram_id, language_code INTO v_tg, v_lang FROM users WHERE id = v_c.creator_id;
  v_renewal := v_c.status <> 'pending';

  INSERT INTO plan_payments (checkout_id, creator_id, plan, stars, telegram_payment_charge_id, period_end, is_renewal)
  VALUES (v_c.id, v_c.creator_id, v_c.plan, p_amount, p_charge_id, v_end, v_renewal);

  -- A renewal of a subscription that was replaced: keep the record, stop it.
  IF v_c.status = 'ended' THEN
    RETURN jsonb_build_object('duplicate', false, 'stale', true, 'cancel_charge_id', v_c.subscription_charge_id,
      'telegram_id', v_tg, 'language_code', v_lang, 'plan', v_c.plan);
  END IF;

  IF NOT v_renewal THEN
    UPDATE plan_checkouts SET status = 'active', subscription_charge_id = p_charge_id, activated_at = now()
     WHERE id = v_c.id;
  END IF;

  SELECT * INTO v_row FROM creator_plans WHERE creator_id = v_c.creator_id FOR UPDATE;
  -- Switching plans: the previous subscription ends and must stop renewing.
  IF FOUND AND v_row.checkout_id IS NOT NULL AND v_row.checkout_id <> v_c.id THEN
    UPDATE plan_checkouts SET status = 'ended' WHERE id = v_row.checkout_id AND status = 'active'
    RETURNING subscription_charge_id INTO v_cancel;
  END IF;

  INSERT INTO creator_plans (creator_id, plan, period_end, checkout_id, auto_renew, over_limit_since, updated_at)
  VALUES (v_c.creator_id, v_c.plan, v_end, v_c.id, true, NULL, now())
  ON CONFLICT (creator_id) DO UPDATE
    SET plan = EXCLUDED.plan, period_end = EXCLUDED.period_end, checkout_id = EXCLUDED.checkout_id,
        auto_renew = true, over_limit_since = NULL, updated_at = now();

  RETURN jsonb_build_object('duplicate', false, 'stale', false, 'renewal', v_renewal, 'plan', v_c.plan,
    'period_end', v_end, 'cancel_charge_id', v_cancel, 'telegram_id', v_tg, 'language_code', v_lang);
END;
$$;
REVOKE ALL ON FUNCTION public.plan_payment_record(uuid, bigint, integer, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.plan_payment_record(uuid, bigint, integer, text, timestamptz) TO service_role;

/**
 * Webhook: a plan payment was refunded. If it paid for the period in force,
 * the plan ends now and its subscription must stop renewing.
 * Returns NULL for an unknown or already refunded charge.
 */
CREATE OR REPLACE FUNCTION public.plan_payment_refunded(p_charge_id text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_p plan_payments%ROWTYPE;
  v_c plan_checkouts%ROWTYPE;
  v_current boolean := false;
BEGIN
  UPDATE plan_payments SET status = 'refunded', refunded_at = now()
   WHERE telegram_payment_charge_id = p_charge_id AND status = 'paid'
  RETURNING * INTO v_p;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT * INTO v_c FROM plan_checkouts WHERE id = v_p.checkout_id;
  -- The latest payment of the subscription in force: end the plan.
  IF v_p.creator_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM creator_plans WHERE creator_id = v_p.creator_id AND checkout_id = v_p.checkout_id)
     AND NOT EXISTS (
       SELECT 1 FROM plan_payments WHERE checkout_id = v_p.checkout_id AND status = 'paid' AND created_at > v_p.created_at) THEN
    v_current := true;
    UPDATE creator_plans
       SET plan = 'free', period_end = NULL, checkout_id = NULL, auto_renew = false, updated_at = now()
     WHERE creator_id = v_p.creator_id;
    UPDATE plan_checkouts SET status = 'ended' WHERE id = v_p.checkout_id;
  END IF;

  RETURN jsonb_build_object('plan', v_p.plan, 'stars', v_p.stars, 'ended', v_current,
    'cancel_charge_id', CASE WHEN v_current THEN v_c.subscription_charge_id END);
END;
$$;
REVOKE ALL ON FUNCTION public.plan_payment_refunded(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.plan_payment_refunded(text) TO service_role;

/** my_plan_usage (migration 022) plus renewal details. */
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
    'auto_renew', COALESCE(v_row.auto_renew, false) AND v_row.checkout_id IS NOT NULL,
    -- Paid in the app (can be cancelled there), as opposed to granted by hand.
    'subscribed_in_app', v_row.checkout_id IS NOT NULL,
    'limits', public.plan_limits(v_plan),
    'active_students', v_active,
    'published_courses', public.creator_published_courses(v_uid),
    'over_limit_since', CASE WHEN v_max IS NOT NULL AND v_active >= v_max THEN v_row.over_limit_since END
  );
END;
$$;

NOTIFY pgrst, 'reload schema';
