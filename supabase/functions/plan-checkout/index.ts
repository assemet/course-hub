// plan-checkout: creators pay for a plan with a monthly Telegram Stars subscription.
//
// Request: { init_data, action: "checkout", plan }  -> { url }   (opened with WebApp.openInvoice)
//          { init_data, action: "cancel" | "resume" } -> { auto_renew }
//
// checkout: start_plan_checkout() runs as the caller and decides (creator,
// known plan, not already on it); the invoice renews every 30 days and its
// payload is "plan:<checkout id>". telegram-webhook records each payment.
// cancel / resume: stop or restart renewing the subscription in force
// (editUserStarSubscription); the plan runs to the end of the paid period.
//
// Required secrets: TELEGRAM_BOT_TOKEN, APP_JWT_SECRET.
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { corsHeaders, json, signJwt, verifyInitData } from "../_shared/telegram.ts";

/** Telegram's only subscription period: 30 days. */
const MONTH_SECONDS = 2_592_000;

const NAMES: Record<string, { ar: string; en: string }> = {
  pro500: { ar: "Pro 500", en: "Pro 500" },
  pro2000: { ar: "Pro 2,000", en: "Pro 2,000" },
  unlimited: { ar: "Pro بلا حدود", en: "Pro Unlimited" },
};

const DESCRIPTIONS: Record<string, { ar: string; en: string }> = {
  pro500: { ar: "حتى 500 طالب نشط، دورات بلا حد، دورات مدفوعة وتصدير Excel. يتجدد شهرياً.", en: "Up to 500 active students, unlimited courses, paid courses and Excel export. Renews monthly." },
  pro2000: { ar: "حتى 2,000 طالب نشط، دورات بلا حد، دورات مدفوعة وتصدير Excel. يتجدد شهرياً.", en: "Up to 2,000 active students, unlimited courses, paid courses and Excel export. Renews monthly." },
  unlimited: { ar: "طلاب ودورات بلا حد، دورات مدفوعة وتصدير Excel. يتجدد شهرياً.", en: "Unlimited students and courses, paid courses and Excel export. Renews monthly." },
};

async function telegram(botToken: string, method: string, body: unknown) {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; description?: string };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const jwtSecret = Deno.env.get("APP_JWT_SECRET");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!botToken || !jwtSecret || !supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("plan-checkout: missing required environment variables");
    return json({ error: "Server is not configured" }, 500);
  }

  try {
    const body = await req.json().catch(() => null);
    const action = body?.action;
    const tgUser = await verifyInitData(typeof body?.init_data === "string" ? body.init_data : "", botToken);
    if (!tgUser) return json({ error: "Invalid Telegram session" }, 401);
    const lang = tgUser.language_code?.toLowerCase().startsWith("ar") || !tgUser.language_code ? "ar" : "en";

    const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: user } = await admin.from("users").select("id").eq("telegram_id", tgUser.id).maybeSingle();
    if (!user) return json({ error: "User not found" }, 401);

    if (action === "checkout") {
      const plan = typeof body?.plan === "string" ? body.plan : "";
      const { token } = await signJwt(
        { aud: "authenticated", role: "authenticated", sub: user.id, telegram_id: tgUser.id },
        jwtSecret,
        60,
      );
      const asUser = createClient(supabaseUrl, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
      const { data, error } = await asUser.rpc("start_plan_checkout", { p_plan: plan });
      if (error) {
        if (error.message === "already_subscribed") return json({ error: "already_subscribed" }, 409);
        if (error.message === "bad_plan") return json({ error: "bad_plan" }, 400);
        if (error.code === "42501") return json({ error: "not_creator" }, 403);
        throw error;
      }
      const checkout = data as { checkout_id: string; plan: string; price_stars: number };
      const name = NAMES[checkout.plan]?.[lang] ?? checkout.plan;
      const link = await telegram(botToken, "createInvoiceLink", {
        title: name,
        description: DESCRIPTIONS[checkout.plan]?.[lang] ?? name,
        payload: `plan:${checkout.checkout_id}`,
        currency: "XTR",
        prices: [{ label: name, amount: checkout.price_stars }],
        subscription_period: MONTH_SECONDS,
      });
      if (!link.ok || typeof link.result !== "string") {
        console.error("plan-checkout: createInvoiceLink failed", link.description);
        return json({ error: "Telegram API returned an error" }, 502);
      }
      return json({ url: link.result, price_stars: checkout.price_stars });
    }

    if (action === "cancel" || action === "resume") {
      const { data: row } = await admin
        .from("creator_plans")
        .select("checkout_id, checkout:plan_checkouts!checkout_id(subscription_charge_id)")
        .eq("creator_id", user.id)
        .maybeSingle();
      const chargeId = (row?.checkout as unknown as { subscription_charge_id: string | null } | null)?.subscription_charge_id;
      if (!chargeId) return json({ error: "no_subscription" }, 404);
      const canceled = action === "cancel";
      const res = await telegram(botToken, "editUserStarSubscription", {
        user_id: tgUser.id,
        telegram_payment_charge_id: chargeId,
        is_canceled: canceled,
      });
      if (!res.ok) {
        console.error("plan-checkout: editUserStarSubscription failed", res.description);
        return json({ error: "Telegram API returned an error" }, 502);
      }
      const { error } = await admin.from("creator_plans").update({ auto_renew: !canceled, updated_at: new Date().toISOString() })
        .eq("creator_id", user.id);
      if (error) throw error;
      return json({ auto_renew: !canceled });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (err) {
    console.error("plan-checkout error:", err);
    return json({ error: "Failed" }, 500);
  }
});
