// Sending a lesson's file to a student's chat with the bot, with buttons under
// it so they can study without hunting for the Mini App again:
//
//   right after sending:   [✅ I finished the lesson]   (callback "d:<lesson>")
//                          [↩️ Back to the lesson]      (opens the Mini App)
//   after "finished":      [▶️ Next lesson]             (callback "n:<next>" or a
//                                                        Mini App link, see below)
//                          [↩️ Back to the lesson]
//
// "Next lesson" sends the next file right here when the next lesson is in the
// same module and has a file. Otherwise (a new module, which may be locked
// behind a quiz; a lesson without a file; the end of the course) it opens the
// Mini App, which applies every rule (quiz gating, certificate, ...).
//
// Used by lesson-media (the "send" action) and telegram-webhook (the buttons).
// `client` must read as the student (a JWT for them), so RLS decides access.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.57.4";
import { miniAppLink } from "./telegram.ts";

export type FileKind = "photo" | "video" | "video_note" | "animation" | "document" | "audio" | "voice";

/** Bot API method and its file parameter for each kind of file_id. */
export const SEND_METHOD: Record<FileKind, [method: string, field: string]> = {
  photo: ["sendPhoto", "photo"],
  video: ["sendVideo", "video"],
  video_note: ["sendVideoNote", "video_note"],
  animation: ["sendAnimation", "animation"],
  document: ["sendDocument", "document"],
  audio: ["sendAudio", "audio"],
  voice: ["sendVoice", "voice"],
};

/** callback_data of the buttons: "d:<lesson id>" (finished) and "n:<lesson id>" (send this next lesson). */
export const LESSON_CALLBACK = /^([dn]):([0-9a-fA-F-]{36})$/;

export type BotLang = "ar" | "en" | "ru" | "es" | "pt" | "fr";

/** Same rule as the Mini App: Telegram's language when the app has it, else Arabic for no language, else English. */
export function botLang(languageCode: string | null | undefined): BotLang {
  const code = languageCode?.toLowerCase() ?? "";
  if (!code || code.startsWith("ar")) return "ar";
  for (const l of ["ru", "es", "pt", "fr"] as const) if (code.startsWith(l)) return l;
  return "en";
}

export const LESSON_TEXT = {
  done: {
    ar: "✅ أنهيت الدرس", en: "✅ I finished the lesson", ru: "✅ Я прошёл урок",
    es: "✅ Terminé la lección", pt: "✅ Terminei a aula", fr: "✅ J'ai terminé la leçon",
  },
  back: {
    ar: "↩️ العودة للدرس", en: "↩️ Back to the lesson", ru: "↩️ Вернуться к уроку",
    es: "↩️ Volver a la lección", pt: "↩️ Voltar para a aula", fr: "↩️ Retour à la leçon",
  },
  next: {
    ar: "▶️ الدرس التالي", en: "▶️ Next lesson", ru: "▶️ Следующий урок",
    es: "▶️ Siguiente lección", pt: "▶️ Próxima aula", fr: "▶️ Leçon suivante",
  },
  continueInApp: {
    ar: "▶️ أكمل في التطبيق", en: "▶️ Continue in the app", ru: "▶️ Продолжить в приложении",
    es: "▶️ Continuar en la app", pt: "▶️ Continuar no app", fr: "▶️ Continuer dans l'app",
  },
  marked: {
    ar: "✅ سُجّل الدرس كمكتمل", en: "✅ Lesson marked as finished", ru: "✅ Урок отмечен как пройденный",
    es: "✅ Lección marcada como terminada", pt: "✅ Aula marcada como concluída", fr: "✅ Leçon marquée comme terminée",
  },
  courseDone: {
    ar: "🎉 أنهيت كل دروس الدورة! افتح التطبيق لإكمال ما تبقّى.",
    en: "🎉 You finished every lesson! Open the app for what's left.",
    ru: "🎉 Все уроки пройдены! Откройте приложение, чтобы завершить курс.",
    es: "🎉 ¡Terminaste todas las lecciones! Abre la app para lo que falta.",
    pt: "🎉 Você terminou todas as aulas! Abra o app para o que falta.",
    fr: "🎉 Vous avez terminé toutes les leçons ! Ouvrez l'app pour la suite.",
  },
  unavailable: {
    ar: "هذا الدرس لم يعد متاحاً لك.", en: "This lesson isn't available to you anymore.",
    ru: "Этот урок вам больше недоступен.", es: "Esta lección ya no está disponible para ti.",
    pt: "Esta aula não está mais disponível para você.", fr: "Cette leçon ne vous est plus accessible.",
  },
  notRegistered: {
    ar: "افتح التطبيق مرة واحدة على الأقل لتسجيل حسابك.", en: "Open the app at least once to register.",
    ru: "Откройте приложение хотя бы раз, чтобы зарегистрироваться.", es: "Abre la app al menos una vez para registrarte.",
    pt: "Abra o app pelo menos uma vez para se registrar.", fr: "Ouvrez l'app au moins une fois pour vous inscrire.",
  },
  failed: {
    ar: "تعذّر ذلك الآن، حاول مرة أخرى.", en: "That didn't work, please try again.",
    ru: "Не получилось, попробуйте ещё раз.", es: "No funcionó, inténtalo de nuevo.",
    pt: "Não deu certo, tente novamente.", fr: "Cela n'a pas fonctionné, réessayez.",
  },
} satisfies Record<string, Record<BotLang, string>>;

export async function botApi(botToken: string, method: string, params: Record<string, unknown>) {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: data?.ok === true, result: data?.result, description: data?.description as string | undefined };
}

/** Opens the lesson in the Mini App (handled by the app's `l_<id>` deep link). */
export function lessonAppLink(botUsername: string, lessonId: string): string {
  return miniAppLink(botUsername, `l_${lessonId}`);
}

interface InlineButton {
  text: string;
  url?: string;
  callback_data?: string;
}
type Keyboard = { inline_keyboard: InlineButton[][] };

function backRow(lang: BotLang, botUsername: string | null, lessonId: string): InlineButton[][] {
  return botUsername ? [[{ text: LESSON_TEXT.back[lang], url: lessonAppLink(botUsername, lessonId) }]] : [];
}

/** Buttons under a lesson file that was just sent. */
export function studyKeyboard(lang: BotLang, botUsername: string | null, lessonId: string): Keyboard {
  return {
    inline_keyboard: [
      [{ text: LESSON_TEXT.done[lang], callback_data: `d:${lessonId}` }],
      ...backRow(lang, botUsername, lessonId),
    ],
  };
}

/** Buttons after the student said they finished: the way forward. */
export function afterDoneKeyboard(
  lang: BotLang,
  botUsername: string | null,
  lessonId: string,
  next: NextStep,
): Keyboard {
  const rows: InlineButton[][] = [];
  if (next.kind === "send") {
    rows.push([{ text: LESSON_TEXT.next[lang], callback_data: `n:${next.lessonId}` }]);
  } else if (botUsername) {
    if (next.kind === "end") {
      // End of the course: the lesson page shows what's left (quiz, certificate).
      // This button already opens the lesson, so no separate "back" button.
      return { inline_keyboard: [[{ text: LESSON_TEXT.continueInApp[lang], url: lessonAppLink(botUsername, lessonId) }]] };
    }
    rows.push([{ text: LESSON_TEXT.next[lang], url: lessonAppLink(botUsername, next.lessonId) }]);
  }
  return { inline_keyboard: [...rows, ...backRow(lang, botUsername, lessonId)] };
}

/** Keeps only the "back to the lesson" button of a message's keyboard (once the student moved on). */
export function backOnly(markup: unknown): Keyboard {
  const backLabels = new Set<string>(Object.values(LESSON_TEXT.back));
  const rows = (markup as Keyboard | undefined)?.inline_keyboard ?? [];
  return {
    inline_keyboard: rows
      .map((row) => row.filter((b) => typeof b.url === "string" && backLabels.has(b.text)))
      .filter((row) => row.length > 0),
  };
}

export interface LessonRow {
  id: string;
  title: string;
  module_id: string;
  media_kind: FileKind | null;
  media_file_id: string | null;
}

export type NextStep =
  /** Same module, has a file: the bot can send it right away. */
  | { kind: "send"; lessonId: string }
  /** A new module or a lesson without a file: open it in the app. */
  | { kind: "open"; lessonId: string }
  /** Last lesson of the course. */
  | { kind: "end" };

/**
 * The lesson's course and the step after it, read as the student.
 * Null when the student can't see the lesson.
 */
export async function lessonContext(client: SupabaseClient, lessonId: string): Promise<
  { lesson: LessonRow; courseId: string; ordered: LessonRow[]; next: NextStep } | null
> {
  const { data: lesson } = await client
    .from("lessons")
    .select("id, title, module_id, media_kind, media_file_id")
    .eq("id", lessonId)
    .maybeSingle<LessonRow>();
  if (!lesson) return null;
  const { data: mod } = await client.from("modules").select("course_id").eq("id", lesson.module_id).maybeSingle();
  if (!mod?.course_id) return null;

  const { data: modules } = await client
    .from("modules")
    .select("id")
    .eq("course_id", mod.course_id)
    .order("position", { ascending: true });
  const moduleIds = (modules ?? []).map((m: { id: string }) => m.id);
  const { data: lessons } = await client
    .from("lessons")
    .select("id, title, module_id, media_kind, media_file_id")
    .in("module_id", moduleIds)
    .order("position", { ascending: true });
  // Module order first, then lesson order (as the app lists them).
  const ordered = moduleIds.flatMap((id) => ((lessons ?? []) as LessonRow[]).filter((l) => l.module_id === id));

  const idx = ordered.findIndex((l) => l.id === lessonId);
  const following = idx >= 0 ? ordered[idx + 1] : undefined;
  const next: NextStep = !following
    ? { kind: "end" }
    : following.module_id === lesson.module_id && following.media_file_id && following.media_kind
    ? { kind: "send", lessonId: following.id }
    : { kind: "open", lessonId: following.id };
  return { lesson, courseId: mod.course_id, ordered, next };
}

/**
 * Whether the lesson's course protects its files. Read with the caller's own
 * permissions. Fails closed: if the setting can't be read, the file is protected.
 */
export async function courseProtectsContent(client: SupabaseClient, moduleId: string): Promise<boolean> {
  const { data: mod } = await client.from("modules").select("course_id").eq("id", moduleId).maybeSingle();
  if (!mod?.course_id) return true;
  const { data: course } = await client
    .from("courses")
    .select("protect_content")
    .eq("id", mod.course_id)
    .maybeSingle();
  return course?.protect_content !== false;
}

export type SendOutcome = "sent" | "chat_unavailable" | "failed";

/** Sends a lesson's file to the chat, captioned with its title, with the study buttons under it. */
export async function sendLessonFile(
  botToken: string,
  client: SupabaseClient,
  chatId: number,
  lesson: { id: string; title: string; module_id: string; media_kind: FileKind; media_file_id: string },
  lang: BotLang,
  botUsername: string | null,
): Promise<SendOutcome> {
  const [method, field] = SEND_METHOD[lesson.media_kind];
  const params: Record<string, unknown> = {
    chat_id: chatId,
    [field]: lesson.media_file_id,
    // Like a channel with "Restrict Saving Content": no forwarding or saving.
    protect_content: await courseProtectsContent(client, lesson.module_id),
    reply_markup: studyKeyboard(lang, botUsername, lesson.id),
  };
  // Video notes cannot have captions; everything else gets the lesson title.
  if (lesson.media_kind !== "video_note") params.caption = lesson.title.slice(0, 1024);

  const sent = await botApi(botToken, method, params);
  if (sent.ok) return "sent";
  // 403: the user never started the bot or blocked it.
  if (sent.status === 403) return "chat_unavailable";
  console.error("lesson send failed:", sent.status, sent.description);
  return "failed";
}
