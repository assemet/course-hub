// Payment updates for paid courses (Telegram Stars), and the /terms,
// /paysupport and /support commands Telegram requires from sellers.
//
// - pre_checkout_query: Telegram asks whether to take the Stars. Answered in
//   the webhook response within Telegram's 10-second limit.
// - successful_payment: record it and enroll the payer (idempotent).
// - refunded_payment: mark it refunded and remove access.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.57.4";
import { getBotUsername, json } from "../_shared/telegram.ts";

export type Lang = "ar" | "en";

export function pickLang(code: string | null | undefined): Lang {
  const c = code?.toLowerCase();
  return c && !c.startsWith("ar") ? "en" : "ar";
}

interface TgUser {
  id: number;
  first_name?: string;
  language_code?: string;
}

export interface PreCheckoutQuery {
  id: string;
  from: TgUser;
  currency: string;
  total_amount: number;
  invoice_payload: string;
}

export interface PaymentInfo {
  currency: string;
  total_amount: number;
  invoice_payload: string;
  telegram_payment_charge_id: string;
  /** Subscriptions (plans): when the paid period ends, Unix time. */
  subscription_expiration_date?: number;
  is_recurring?: boolean;
  is_first_recurring?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Contact shown by /paysupport; set the PAYMENT_SUPPORT_CONTACT secret (e.g. @YourSupport). */
function supportContact(lang: Lang): string {
  const contact = Deno.env.get("PAYMENT_SUPPORT_CONTACT")?.trim();
  if (contact) return contact;
  console.warn("telegram-webhook: PAYMENT_SUPPORT_CONTACT is not set");
  return lang === "ar" ? "مسؤول المنصة" : "the platform team";
}

const T = {
  precheck: {
    ar: {
      not_found: "انتهت صلاحية طلب الشراء. افتح الدورة واضغط «شراء» مرة أخرى.",
      wrong_user: "هذا الطلب لحساب آخر. افتح الدورة من حسابك واضغط «شراء».",
      unavailable: "هذه الدورة لم تعد متاحة للبيع.",
      price_changed: "تغيّر سعر الدورة. افتحها من جديد لترى السعر الحالي.",
      already_owned: "أنت مشترك في هذه الدورة بالفعل.",
      error: "تعذّر إتمام الشراء الآن. حاول بعد قليل.",
    },
    en: {
      not_found: "This checkout has expired. Open the course and tap Buy again.",
      wrong_user: "This checkout belongs to another account. Open the course from your account and tap Buy.",
      unavailable: "This course is no longer for sale.",
      price_changed: "The price has changed. Open the course again to see the current price.",
      already_owned: "You already have this course.",
      error: "The purchase can't be completed right now. Please try again shortly.",
    },
  },
  paid: {
    ar: (title: string) => `✅ تم الدفع بنجاح! أصبحت دورة «${title}» متاحة لك.`,
    en: (title: string) => `✅ Payment received! "${title}" is now yours.`,
  },
  openCourse: { ar: "افتح الدورة", en: "Open the course" },
  refunded: {
    ar: (title: string, stars: number) => `↩️ أُعيدت ${stars} نجمة لشراء دورة «${title}»، وأُلغي وصولك إليها.`,
    en: (title: string, stars: number) => `↩️ ${stars} Stars for "${title}" were refunded and your access was removed.`,
  },
  sale: {
    ar: (title: string, buyer: string, stars: number) => `💰 عملية بيع جديدة لدورة «${title}»\nالمشتري: ${buyer}\nنصيبك: ${stars} نجمة`,
    en: (title: string, buyer: string, stars: number) => `💰 New sale of "${title}"\nBuyer: ${buyer}\nYour share: ${stars} Stars`,
  },
  terms: {
    ar: () =>
      "📄 شروط الشراء\n\n" +
      "• الدورات يقدّمها مدرّسون مستقلون، والمنصة تبيع الوصول إليها نيابةً عنهم مقابل نسبة من السعر.\n" +
      "• الشراء يمنحك وصولاً شخصياً إلى الدورة داخل التطبيق، ولا يجوز مشاركته أو إعادة نشر محتواها.\n" +
      "• يمكنك طلب استرداد النجوم خلال 14 يوماً من الشراء إذا لم تستطع الوصول إلى الدورة أو لم تطابق وصفها، عبر الأمر /paysupport. عند الاسترداد يُلغى الوصول إلى الدورة.\n" +
      "• المدفوعات تتم بنجوم تيليغرام. دعم تيليغرام لا يستطيع المساعدة في المشتريات التي تتم عبر هذا البوت؛ تواصل معنا عبر /paysupport.\n" +
      "• قد تتوقف دورة إذا حذفها مدرّسها؛ في هذه الحالة يمكنك طلب الاسترداد.\n\n" +
      "📄 اشتراك المدرّسين في الخطط\n\n" +
      "• خطط Pro اشتراك شهري بالنجوم يتجدد تلقائياً كل 30 يوماً حتى تلغيه.\n" +
      "• يمكنك إلغاء التجديد في أي وقت من «الخطط» في التطبيق أو من إعدادات تيليغرام؛ تبقى الخطة حتى نهاية الشهر المدفوع.\n" +
      "• تغيير الخطة يبدأ فوراً باشتراك جديد، ويُلغى تجديد الخطة السابقة دون استرداد ما تبقى منها.\n" +
      "• يمكنك طلب استرداد آخر دفعة خلال 7 أيام منها عبر /paysupport؛ عند الاسترداد تعود فوراً إلى الخطة المجانية.\n" +
      "• لا تأخذ المنصة أي عمولة من مبيعاتك لطلابك.",
    en: () =>
      "📄 Purchase terms\n\n" +
      "• Courses are made by independent teachers; the platform sells access on their behalf for a share of the price.\n" +
      "• A purchase gives you personal access to the course in the app. Don't share your access or republish the content.\n" +
      "• You can ask for your Stars back within 14 days of buying if you can't access the course or it doesn't match its description, using /paysupport. A refund removes your access.\n" +
      "• Payments are made in Telegram Stars. Telegram support can't help with purchases made through this bot; contact us with /paysupport.\n" +
      "• A course may stop being available if its teacher deletes it; you can then ask for a refund.\n\n" +
      "📄 Plans for teachers\n\n" +
      "• Pro plans are a monthly Stars subscription that renews every 30 days until you cancel.\n" +
      "• You can cancel renewal any time from Plans in the app or in Telegram's settings; the plan lasts until the end of the paid month.\n" +
      "• Changing plan starts a new subscription at once and cancels the old one's renewal, without refunding what is left of it.\n" +
      "• You can ask for your latest payment back within 7 days of it, using /paysupport; a refund moves you back to the Free plan at once.\n" +
      "• The platform takes no commission on what your students pay you.",
  },
  paysupport: {
    ar: (contact: string) =>
      `💬 دعم المدفوعات\n\nلمشكلة في شراء دورة أو لطلب استرداد، راسل ${contact} واذكر اسم الدورة وتاريخ الشراء. نرد عادةً خلال 48 ساعة.\n\n` +
      "دعم تيليغرام لا يستطيع المساعدة في المشتريات التي تتم عبر هذا البوت.",
    en: (contact: string) =>
      `💬 Payment support\n\nFor a problem with a course purchase or a refund request, message ${contact} with the course name and purchase date. We usually reply within 48 hours.\n\n` +
      "Telegram support can't help with purchases made through this bot.",
  },
  support: {
    ar: (contact: string) => `💬 للمساعدة في التطبيق راسل ${contact}.\nلمشكلات الدفع استخدم /paysupport، ولشروط الشراء /terms.`,
    en: (contact: string) => `💬 For help with the app, message ${contact}.\nFor payment issues use /paysupport; for the purchase terms, /terms.`,
  },
};

/** Answers a pre-checkout query: take the Stars only if the checkout is still valid. */
export async function handlePreCheckout(q: PreCheckoutQuery, db: SupabaseClient): Promise<Response> {
  const lang = pickLang(q.from?.language_code);
  const answer = (ok: boolean, reason?: keyof typeof T.precheck.ar) =>
    json({
      method: "answerPreCheckoutQuery",
      pre_checkout_query_id: q.id,
      ok,
      ...(ok ? {} : { error_message: T.precheck[lang][reason ?? "error"] }),
    });

  if (q.currency !== "XTR" || !UUID.test(q.invoice_payload ?? "")) return answer(false, "not_found");
  const { data, error } = await db.rpc("purchase_precheck", {
    p_purchase_id: q.invoice_payload,
    p_telegram_id: q.from.id,
    p_amount: q.total_amount,
  });
  if (error) {
    console.error("telegram-webhook: purchase_precheck failed", error);
    return answer(false, "error");
  }
  if (data === null) return answer(true);
  return answer(false, (data in T.precheck.ar ? data : "error") as keyof typeof T.precheck.ar);
}

/** Records a successful payment, enrolls the payer and tells the creator. */
export async function handleSuccessfulPayment(
  payment: PaymentInfo,
  from: TgUser,
  chatId: number,
  db: SupabaseClient,
): Promise<Response> {
  const lang = pickLang(from.language_code);
  const { data, error } = await db.rpc("purchase_complete", {
    p_purchase_id: payment.invoice_payload,
    p_telegram_id: from.id,
    p_amount: payment.total_amount,
    p_charge_id: payment.telegram_payment_charge_id,
  });
  if (error) {
    // Telegram has taken the Stars: fail loudly so the update is retried.
    console.error("telegram-webhook: purchase_complete FAILED", payment.telegram_payment_charge_id, error);
    return json({ error: "Failed to record the payment" }, 500);
  }
  const result = data as { purchase_id: string; course_id: string | null; course_title: string; duplicate: boolean };

  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const username = botToken ? await getBotUsername(botToken) : null;
  if (!result.duplicate && botToken) {
    await notifyCreator(db, botToken, result.purchase_id, from.first_name || "—").catch((err) =>
      console.error("telegram-webhook: sale notification failed", err)
    );
  }

  return json({
    method: "sendMessage",
    chat_id: chatId,
    text: T.paid[lang](result.course_title),
    ...(username && result.course_id
      ? { reply_markup: { inline_keyboard: [[{ text: T.openCourse[lang], url: `https://t.me/${username}/app?startapp=course_${result.course_id}` }]] } }
      : {}),
  });
}

async function notifyCreator(db: SupabaseClient, botToken: string, purchaseId: string, buyerName: string) {
  const { data: p } = await db
    .from("course_purchases")
    .select("course_title, creator_stars, creator:users!creator_id(telegram_id, language_code)")
    .eq("id", purchaseId)
    .maybeSingle();
  const creator = (p as { creator?: { telegram_id: number; language_code: string | null } } | null)?.creator;
  if (!p || !creator?.telegram_id) return;
  const lang = pickLang(creator.language_code);
  await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: creator.telegram_id, text: T.sale[lang](p.course_title, buyerName, p.creator_stars ?? 0) }),
  });
}

/** A refund (made with refundStarPayment): mark it and remove access. */
export async function handleRefundedPayment(
  payment: PaymentInfo,
  from: TgUser,
  chatId: number,
  db: SupabaseClient,
): Promise<Response> {
  const { data, error } = await db.rpc("purchase_refunded", { p_charge_id: payment.telegram_payment_charge_id });
  if (error) {
    console.error("telegram-webhook: purchase_refunded failed", payment.telegram_payment_charge_id, error);
    return json({ error: "Failed to record the refund" }, 500);
  }
  if (!data) return json({ ok: true, note: "Refund already recorded or unknown charge" });
  const lang = pickLang(from.language_code);
  return json({ method: "sendMessage", chat_id: chatId, text: T.refunded[lang](data.course_title, payment.total_amount) });
}

/** /terms, /paysupport and /support. Returns null for other commands. */
export function handleCommand(text: string, chatId: number, languageCode: string | undefined): Response | null {
  const command = text.trim().split(/\s+/)[0].split("@")[0].toLowerCase();
  const lang = pickLang(languageCode);
  const reply = (body: string) => json({ method: "sendMessage", chat_id: chatId, text: body });
  if (command === "/terms") return reply(T.terms[lang]());
  if (command === "/paysupport") return reply(T.paysupport[lang](supportContact(lang)));
  if (command === "/support") return reply(T.support[lang](supportContact(lang)));
  return null;
}
