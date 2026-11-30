// assignment-notify: tells the other side about an assignment answer, via the bot.
//
//   event "submitted" -> the course's creator hears about a new or revised answer
//                        (caller: the student who sent it)
//   event "reviewed"  -> the student gets the result and the teacher's feedback
//                        (caller: the course's creator)
//
// The app calls this right after submit_assignment() / review_submission().
// Each message goes out once per submission/review: teacher_notified_at and
// student_notified_at are set here and cleared by the database on the next
// submission/review. Names, titles and texts come from the database, never
// from the request.
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { corsHeaders, getBotUsername, json, verifyInitData } from "../_shared/telegram.ts";

type Lang = "ar" | "en";
type Event = "submitted" | "reviewed";

function pickLang(code: string | null | undefined): Lang {
  const c = code?.toLowerCase();
  return c && !c.startsWith("ar") ? "en" : "ar";
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const ATTACHMENT: Record<Lang, Record<string, string>> = {
  ar: { audio: "تسجيل صوتي", image: "صورة", video: "فيديو", pdf: "ملف PDF", file: "ملف" },
  en: { audio: "voice/audio", image: "photo", video: "video", pdf: "PDF", file: "file" },
};

export function submittedText(
  lang: Lang,
  p: { student: string; module: string; course: string; body: string | null; mediaType: string | null; resubmitted: boolean },
): string {
  const att = p.mediaType ? ATTACHMENT[lang][p.mediaType] ?? ATTACHMENT[lang].file : null;
  if (lang === "ar") {
    return [
      `📝 ${p.resubmitted ? "واجب معدَّل" : "واجب جديد"} من ${p.student}`,
      `وحدة «${p.module}» — ${p.course}`,
      p.body ? `\n${p.body}` : "",
      att ? `\n📎 مرفق: ${att}` : "",
    ].join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  return [
    `📝 ${p.resubmitted ? "Revised assignment" : "New assignment"} from ${p.student}`,
    `Module "${p.module}" — ${p.course}`,
    p.body ? `\n${p.body}` : "",
    att ? `\n📎 Attached: ${att}` : "",
  ].join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function reviewedText(lang: Lang, p: { module: string; course: string; accepted: boolean; feedback: string | null }): string {
  const head = lang === "ar"
    ? (p.accepted ? `✅ قبل المدرّس واجبك في وحدة «${p.module}»` : `✏️ واجبك في وحدة «${p.module}» يحتاج إلى تعديل`)
    : (p.accepted ? `✅ Your teacher accepted your assignment for "${p.module}"` : `✏️ Your assignment for "${p.module}" needs changes`);
  const note = p.feedback ? (lang === "ar" ? `\n\nملاحظة المدرّس: ${p.feedback}` : `\n\nTeacher's note: ${p.feedback}`) : "";
  return `${head}\n${p.course}${note}`;
}

const buttonLabel: Record<Event, Record<Lang, string>> = {
  submitted: { ar: "📝 مراجعة الواجب", en: "📝 Review it" },
  reviewed: { ar: "📖 فتح الدورة", en: "📖 Open the course" },
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!botToken || !supabaseUrl || !serviceRoleKey) {
    console.error("assignment-notify: missing required environment variables");
    return json({ error: "Server is not configured" }, 500);
  }

  try {
    const body = await req.json().catch(() => null);
    const initData = typeof body?.init_data === "string" ? body.init_data : "";
    const submissionId = typeof body?.submission_id === "string" ? body.submission_id : "";
    const event: Event | null = body?.event === "submitted" || body?.event === "reviewed" ? body.event : null;
    if (!submissionId || !event) return json({ error: "submission_id and event are required" }, 400);

    const caller = await verifyInitData(initData, botToken);
    if (!caller) return json({ error: "Invalid Telegram session" }, 401);

    const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: me } = await db.from("users").select("id").eq("telegram_id", caller.id).maybeSingle();
    if (!me) return json({ error: "Unknown user" }, 403);

    const { data: s } = await db
      .from("assignment_submissions")
      .select("id, assignment_id, course_id, user_id, body, media_type, status, feedback, attempts, reviewed_at, teacher_notified_at, student_notified_at")
      .eq("id", submissionId)
      .maybeSingle();
    if (!s) return json({ error: "Submission not found" }, 404);

    const [{ data: course }, { data: assignment }] = await Promise.all([
      db.from("courses").select("title, creator_id").eq("id", s.course_id).maybeSingle(),
      db.from("module_assignments").select("module:modules(title)").eq("id", s.assignment_id).maybeSingle(),
    ]);
    const moduleTitle = (assignment as { module?: { title?: string } } | null)?.module?.title;
    if (!course || !moduleTitle) return json({ error: "Submission not found" }, 404);

    // Who may trigger which message, and whether it is still due.
    if (event === "submitted") {
      if (s.user_id !== me.id) return json({ error: "Not your submission" }, 403);
      if (s.status !== "submitted") return json({ sent: false, reason: "not_waiting" });
      if (s.teacher_notified_at) return json({ sent: false, reason: "already_sent" });
    } else {
      if (course.creator_id !== me.id) return json({ error: "Not your course" }, 403);
      if (s.status === "submitted" || !s.reviewed_at) return json({ error: "Not reviewed yet" }, 409);
      if (s.student_notified_at) return json({ sent: false, reason: "already_sent" });
    }

    const recipientId = event === "submitted" ? course.creator_id : s.user_id;
    const [{ data: recipient }, { data: student }] = await Promise.all([
      db.from("users").select("telegram_id, language_code").eq("id", recipientId).maybeSingle(),
      db.from("users").select("first_name, username").eq("id", s.user_id).maybeSingle(),
    ]);
    if (!recipient?.telegram_id) return json({ sent: false, reason: "no_chat" });

    const lang = pickLang(recipient.language_code);
    const text = event === "submitted"
      ? submittedText(lang, {
          student: clip(String(student?.first_name || student?.username || (lang === "ar" ? "طالب" : "a student")), 60),
          module: clip(String(moduleTitle), 120),
          course: clip(String(course.title), 120),
          body: s.body ? clip(String(s.body), 2500) : null,
          mediaType: s.media_type,
          resubmitted: (s.attempts ?? 1) > 1,
        })
      : reviewedText(lang, {
          module: clip(String(moduleTitle), 120),
          course: clip(String(course.title), 120),
          accepted: s.status === "accepted",
          feedback: s.feedback ? clip(String(s.feedback), 2500) : null,
        });

    const username = await getBotUsername(botToken);
    const startApp = event === "submitted" ? "asg" : `course_${s.course_id}`;
    const replyMarkup = username
      ? { inline_keyboard: [[{ text: buttonLabel[event][lang], url: `https://t.me/${username}/app?startapp=${startApp}` }]] }
      : undefined;

    // No parse_mode: answers, feedback and titles are user-written text.
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: recipient.telegram_id, text, reply_markup: replyMarkup }),
    });
    const tg = await res.json().catch(() => ({}));
    if (!tg.ok) {
      console.error("assignment-notify: sendMessage failed", res.status, tg.description);
      return json({ sent: false, reason: res.status === 403 ? "chat_unavailable" : "telegram_error" });
    }

    await db
      .from("assignment_submissions")
      .update(event === "submitted" ? { teacher_notified_at: new Date().toISOString() } : { student_notified_at: new Date().toISOString() })
      .eq("id", s.id);
    return json({ sent: true });
  } catch (err) {
    console.error("assignment-notify error:", err);
    return json({ error: "Failed to notify" }, 500);
  }
});
