// course-invoice: opens a Telegram Stars checkout for a paid course.
//
// Request: { init_data, course_id, accept_terms: true }
// Response: { url } — the Mini App opens it with Telegram.WebApp.openInvoice().
//
// start_course_purchase() runs with the caller's own permissions and decides
// whether they may buy (published, paid, not their own, not owned yet, terms
// accepted). The invoice payload is the purchase id; the telegram-webhook
// function checks it again before Telegram takes the Stars and enrolls the
// student once paid.
//
// Required secrets: TELEGRAM_BOT_TOKEN, APP_JWT_SECRET.
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { corsHeaders, json, signJwt, verifyInitData } from "../_shared/telegram.ts";

const KNOWN_ERRORS = new Set(["terms_not_accepted", "not_for_sale", "own_course", "already_owned"]);

/** Telegram limits: title 1-32 characters, description 1-255. */
function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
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
    console.error("course-invoice: missing required environment variables");
    return json({ error: "Server is not configured" }, 500);
  }

  try {
    const body = await req.json().catch(() => null);
    const courseId = typeof body?.course_id === "string" ? body.course_id : "";
    if (!courseId) return json({ error: "course_id is required" }, 400);

    const tgUser = await verifyInitData(typeof body?.init_data === "string" ? body.init_data : "", botToken);
    if (!tgUser) return json({ error: "Invalid Telegram session" }, 401);

    const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: user } = await admin.from("users").select("id").eq("telegram_id", tgUser.id).maybeSingle();
    if (!user) return json({ error: "User not found" }, 401);

    const { token } = await signJwt(
      { aud: "authenticated", role: "authenticated", sub: user.id, telegram_id: tgUser.id },
      jwtSecret,
      60,
    );
    const asUser = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data, error } = await asUser.rpc("start_course_purchase", {
      p_course_id: courseId,
      p_accept_terms: body?.accept_terms === true,
    });
    if (error) {
      if (KNOWN_ERRORS.has(error.message)) return json({ error: error.message }, error.message === "already_owned" ? 409 : 400);
      throw error;
    }

    const checkout = data as { purchase_id: string; price_stars: number; title: string; description: string | null; cover_url: string | null };
    const invoice: Record<string, unknown> = {
      title: clip(checkout.title, 32),
      description: clip(checkout.description || checkout.title, 255),
      payload: checkout.purchase_id,
      currency: "XTR",
      prices: [{ label: clip(checkout.title, 32), amount: checkout.price_stars }],
    };
    if (checkout.cover_url?.startsWith("https://")) invoice.photo_url = checkout.cover_url;

    const res = await fetch(`https://api.telegram.org/bot${botToken}/createInvoiceLink`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(invoice),
    });
    const result = await res.json().catch(() => ({}));
    if (!result?.ok || typeof result.result !== "string") {
      console.error("course-invoice: createInvoiceLink failed", res.status, result?.description);
      return json({ error: "Telegram API returned an error" }, 502);
    }
    return json({ url: result.result, price_stars: checkout.price_stars });
  } catch (err) {
    console.error("course-invoice error:", err);
    return json({ error: "Failed to create the invoice" }, 500);
  }
});
