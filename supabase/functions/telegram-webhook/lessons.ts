// Buttons under lesson files the bot sent (see _shared/lessonFlow.ts):
//   "d:<lesson>"  the student finished the lesson: record it like the app's
//                 "Mark as complete" and show the way forward.
//   "n:<lesson>"  send this next lesson's file right here.
//
// Everything is read and written as the student (a short-lived JWT for them),
// so the same RLS rules apply as in the app.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.57.4";
import { getBotUsername, json, signJwt } from "../_shared/telegram.ts";
import {
  LESSON_TEXT, afterDoneKeyboard, backOnly, botApi, botLang, lessonContext, sendLessonFile, type BotLang,
} from "../_shared/lessonFlow.ts";

export interface CallbackQuery {
  id: string;
  from: { id: number; language_code?: string };
  data?: string;
  message?: { message_id?: number; chat?: { id?: number }; reply_markup?: unknown };
}

export interface LessonEnv {
  botToken: string;
  jwtSecret: string;
  supabaseUrl: string;
  anonKey: string;
}

/** The webhook's answer: a small notice over the chat (or an alert box). */
function answer(cq: CallbackQuery, text?: string, alert = false): Response {
  return json({ method: "answerCallbackQuery", callback_query_id: cq.id, ...(text ? { text, show_alert: alert } : {}) });
}

/** The language the buttons were written in, so the follow-up matches them. */
function langOfMessage(cq: CallbackQuery): BotLang {
  const texts = new Set(
    ((cq.message?.reply_markup as { inline_keyboard?: { text?: string }[][] } | undefined)?.inline_keyboard ?? [])
      .flat()
      .map((b) => b.text),
  );
  for (const [lang, label] of Object.entries(LESSON_TEXT.back)) if (texts.has(label)) return lang as BotLang;
  for (const [lang, label] of Object.entries(LESSON_TEXT.done)) if (texts.has(label)) return lang as BotLang;
  return botLang(cq.from.language_code);
}

export async function handleLessonCallback(
  cq: CallbackQuery,
  action: "d" | "n",
  lessonId: string,
  admin: SupabaseClient,
  env: LessonEnv,
): Promise<Response> {
  const lang = langOfMessage(cq);
  const chatId = cq.message?.chat?.id;
  const messageId = cq.message?.message_id;
  if (typeof chatId !== "number" || typeof messageId !== "number") return answer(cq);

  const { data: user } = await admin.from("users").select("id").eq("telegram_id", cq.from.id).maybeSingle();
  if (!user) return answer(cq, LESSON_TEXT.notRegistered[lang], true);

  const { token } = await signJwt(
    { aud: "authenticated", role: "authenticated", sub: user.id, telegram_id: cq.from.id },
    env.jwtSecret,
    60,
  );
  const asUser = createClient(env.supabaseUrl, env.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  const ctx = await lessonContext(asUser, lessonId);
  if (!ctx) {
    // Left the course, or the lesson was removed: take the buttons away.
    await botApi(env.botToken, "editMessageReplyMarkup", {
      chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] },
    });
    return answer(cq, LESSON_TEXT.unavailable[lang], true);
  }
  const botUsername = await getBotUsername(env.botToken);
  const now = new Date().toISOString();

  if (action === "d") {
    const { error } = await asUser.from("lesson_progress").upsert(
      { user_id: user.id, course_id: ctx.courseId, lesson_id: lessonId, completed: true, completed_at: now },
      { onConflict: "user_id,lesson_id" },
    );
    if (error) {
      console.error("lesson done failed:", error.message);
      return answer(cq, LESSON_TEXT.failed[lang], true);
    }
    // Same as the app: remember where the student is (no row if not enrolled, e.g. the creator).
    await asUser.from("enrollments")
      .update({ last_lesson_id: lessonId, last_activity_at: now })
      .eq("user_id", user.id)
      .eq("course_id", ctx.courseId);

    await botApi(env.botToken, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: afterDoneKeyboard(lang, botUsername, lessonId, ctx.next),
    });

    if (ctx.next.kind === "end") {
      // Every lesson done? Then say so; quizzes and the certificate are in the app.
      const { data: progress } = await asUser
        .from("lesson_progress")
        .select("lesson_id")
        .eq("user_id", user.id)
        .eq("course_id", ctx.courseId)
        .eq("completed", true);
      const done = new Set((progress ?? []).map((p: { lesson_id: string }) => p.lesson_id));
      if (ctx.ordered.every((l) => done.has(l.id))) return answer(cq, LESSON_TEXT.courseDone[lang], true);
    }
    return answer(cq, LESSON_TEXT.marked[lang]);
  }

  // action === "n": send the next lesson's file here.
  const { lesson } = ctx;
  if (!lesson.media_file_id || !lesson.media_kind) return answer(cq, LESSON_TEXT.failed[lang], true);
  const outcome = await sendLessonFile(
    env.botToken,
    asUser,
    chatId,
    { id: lesson.id, title: lesson.title, module_id: lesson.module_id, media_kind: lesson.media_kind, media_file_id: lesson.media_file_id },
    lang,
    botUsername,
  );
  if (outcome !== "sent") return answer(cq, LESSON_TEXT.failed[lang], true);

  await asUser.from("enrollments")
    .update({ last_lesson_id: lesson.id, last_activity_at: now })
    .eq("user_id", user.id)
    .eq("course_id", ctx.courseId);
  // The previous file keeps only "back to the lesson", so "next" can't be pressed twice.
  await botApi(env.botToken, "editMessageReplyMarkup", {
    chat_id: chatId, message_id: messageId, reply_markup: backOnly(cq.message?.reply_markup),
  });
  return answer(cq);
}
