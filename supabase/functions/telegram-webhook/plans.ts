// Plan subscription payments (migration 023). The invoice payload is
// "plan:<checkout id>" and Telegram repeats it on every monthly renewal.
//
// - pre_checkout_query: plan_precheck() decides, answered in the response.
// - successful_payment: plan_payment_record() (idempotent per charge) moves
//   the plan's end date forward; when a plan was switched, the old
//   subscription's renewal is cancelled with editUserStarSubscription.
// - refunded_payment: plan_payment_refunded(); a refund of the period in
//   force ends the plan and stops its renewal.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.57.4";
import { json } from "../_shared/telegram.ts";
import { pickLang, type Lang, type PaymentInfo, type PreCheckoutQuery } from "./payments.ts";

export const PLAN_PAYLOAD = /^plan:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const NAMES: Record<string, Record<Lang, string>> = {
  pro500: { ar: "Pro 500", en: "Pro 500" },
  pro2000: { ar: "Pro 2,000", en: "Pro 2,000" },
  unlimited: { ar: "Pro بلا حدود", en: "Pro Unlimited" },
};
const planName = (plan: string, lang: Lang) => NAMES[plan]?.[lang] ?? plan;
const day = (iso: string) => iso.slice(0, 10);

const T = {
  precheck: {
    ar: {
      not_found: "انتهت صلاحية طلب الاشتراك. افتح «الخطط» في التطبيق واختر الخطة مرة أخرى.",
      wrong_user: "هذا الطلب لحساب آخر. افتح «الخطط» من حسابك.",
      price_changed: "تغيّر سعر الخطة. افتح «الخطط» من جديد لترى السعر الحالي.",
      error: "تعذّر إتمام الاشتراك الآن. حاول بعد قليل.",
    },
    en: {
      not_found: "This checkout has expired. Open Plans in the app and choose the plan again.",
      wrong_user: "This checkout belongs to another account. Open Plans from your account.",
      price_changed: "The plan's price has changed. Open Plans again to see the current price.",
      error: "The subscription can't be completed right now. Please try again shortly.",
    },
  },
  activated: {
    ar: (name: string, until: string) => `✅ تم تفعيل خطة «${name}». تتجدد تلقائياً كل شهر، والتجديد القادم في ${until}.\nيمكنك إلغاء التجديد في أي وقت من «الخطط» في التطبيق.`,
    en: (name: string, until: string) => `✅ Your "${name}" plan is active. It renews every month; next renewal on ${until}.\nYou can cancel renewal any time from Plans in the app.`,
  },
  renewed: {
    ar: (name: string, until: string) => `🔄 جُدّدت خطة «${name}» حتى ${until}.`,
    en: (name: string, until: string) => `🔄 Your "${name}" plan was renewed until ${until}.`,
  },
  refunded: {
    ar: (name: string, stars: number, ended: boolean) => `↩️ أُعيدت ${stars} نجمة لخطة «${name}».${ended ? "\nعاد حسابك إلى الخطة المجانية." : ""}`,
    en: (name: string, stars: number, ended: boolean) => `↩️ ${stars} Stars for the "${name}" plan were refunded.${ended ? "\nYour account is back on the Free plan." : ""}`,
  },
};

export async function handlePlanPreCheckout(q: PreCheckoutQuery, checkoutId: string, db: SupabaseClient): Promise<Response> {
  const lang = pickLang(q.from?.language_code);
  const answer = (ok: boolean, reason?: keyof typeof T.precheck.ar) =>
    json({
      method: "answerPreCheckoutQuery",
      pre_checkout_query_id: q.id,
      ok,
      ...(ok ? {} : { error_message: T.precheck[lang][reason ?? "error"] }),
    });
  if (q.currency !== "XTR") return answer(false, "not_found");
  const { data, error } = await db.rpc("plan_precheck", {
    p_checkout_id: checkoutId,
    p_telegram_id: q.from.id,
    p_amount: q.total_amount,
  });
  if (error) {
    console.error("telegram-webhook: plan_precheck failed", error);
    return answer(false, "error");
  }
  if (data === null) return answer(true);
  return answer(false, (data in T.precheck.ar ? data : "error") as keyof typeof T.precheck.ar);
}

/** Stops a subscription from renewing. Best effort: logged, never fails the update. */
async function cancelRenewal(telegramId: number, chargeId: string) {
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  if (!botToken) return console.error("telegram-webhook: TELEGRAM_BOT_TOKEN missing, can't cancel", chargeId);
  const res = await fetch(`https://api.telegram.org/bot${botToken}/editUserStarSubscription`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: telegramId, telegram_payment_charge_id: chargeId, is_canceled: true }),
  }).catch((err) => err);
  const ok = res instanceof Response && (await res.json().catch(() => ({})))?.ok;
  if (!ok) console.error("telegram-webhook: editUserStarSubscription failed for", chargeId);
}

export async function handlePlanPayment(
  payment: PaymentInfo,
  checkoutId: string,
  from: { id: number; language_code?: string },
  chatId: number,
  db: SupabaseClient,
): Promise<Response> {
  const periodEnd = typeof payment.subscription_expiration_date === "number"
    ? new Date(payment.subscription_expiration_date * 1000).toISOString()
    : null;
  const { data, error } = await db.rpc("plan_payment_record", {
    p_checkout_id: checkoutId,
    p_telegram_id: from.id,
    p_amount: payment.total_amount,
    p_charge_id: payment.telegram_payment_charge_id,
    p_period_end: periodEnd,
  });
  if (error) {
    // Telegram has taken the Stars: fail loudly so the update is retried.
    console.error("telegram-webhook: plan_payment_record FAILED", payment.telegram_payment_charge_id, error);
    return json({ error: "Failed to record the payment" }, 500);
  }
  const r = data as {
    duplicate: boolean; stale?: boolean; renewal?: boolean; plan?: string; period_end?: string;
    cancel_charge_id?: string | null; telegram_id?: number;
  };
  if (r.duplicate) return json({ ok: true, note: "Payment already recorded" });
  if (r.cancel_charge_id) await cancelRenewal(r.telegram_id ?? from.id, r.cancel_charge_id);
  if (r.stale) return json({ ok: true, note: "Renewal of a replaced subscription; stopped" });

  const lang = pickLang(from.language_code);
  const name = planName(r.plan ?? "", lang);
  const until = day(r.period_end ?? new Date().toISOString());
  return json({
    method: "sendMessage",
    chat_id: chatId,
    text: r.renewal ? T.renewed[lang](name, until) : T.activated[lang](name, until),
  });
}

export async function handlePlanRefund(
  payment: PaymentInfo,
  from: { id: number; language_code?: string },
  chatId: number,
  db: SupabaseClient,
): Promise<Response> {
  const { data, error } = await db.rpc("plan_payment_refunded", { p_charge_id: payment.telegram_payment_charge_id });
  if (error) {
    console.error("telegram-webhook: plan_payment_refunded failed", payment.telegram_payment_charge_id, error);
    return json({ error: "Failed to record the refund" }, 500);
  }
  if (!data) return json({ ok: true, note: "Refund already recorded or unknown charge" });
  const r = data as { plan: string; stars: number; ended: boolean; cancel_charge_id: string | null };
  if (r.cancel_charge_id) await cancelRenewal(from.id, r.cancel_charge_id);
  const lang = pickLang(from.language_code);
  return json({ method: "sendMessage", chat_id: chatId, text: T.refunded[lang](planName(r.plan, lang), r.stars, r.ended) });
}
