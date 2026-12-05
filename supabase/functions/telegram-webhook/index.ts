// Receives bot updates and stores messages a creator sends/forwards to the bot
// as pending imports. Only users in creator mode can import. Creators can also
// link a channel by adding the bot as its admin: new posts there are imported
// the same way. Media a student
// sends is kept as an upload they can attach to an assignment. Also handles
// payments for paid courses (payments.ts) and plan subscriptions (plans.ts),
// and the buttons under lesson files the bot sent (lessons.ts; these need
// TELEGRAM_BOT_TOKEN and APP_JWT_SECRET, like lesson-media).
//
// Replies are sent by returning a Bot API method in the webhook response body.
// The bot token is only used (if set) to tell creators about new sales.
//
// Security: Telegram must be configured with a secret token
//   setWebhook?url=...&secret_token=<TELEGRAM_WEBHOOK_SECRET>
// and every request is rejected unless it carries the same value in the
// X-Telegram-Bot-Api-Secret-Token header. The function uses the service role
// key, so it must never be callable anonymously.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.57.4";
import { corsHeaders, json } from "../_shared/telegram.ts";
import {
  handleCommand, handlePreCheckout, handleRefundedPayment, handleSuccessfulPayment,
  type PaymentInfo, type PreCheckoutQuery,
} from "./payments.ts";
import { PLAN_PAYLOAD, handlePlanPayment, handlePlanPreCheckout, handlePlanRefund } from "./plans.ts";
import { handleLessonCallback, type CallbackQuery } from "./lessons.ts";
import { LESSON_CALLBACK } from "../_shared/lessonFlow.ts";

type MediaType = "video" | "pdf" | "text" | "link" | "image" | "file" | "audio";
type FileKind = "photo" | "video" | "video_note" | "animation" | "document" | "audio" | "voice";

/** The Telegram file behind a post. `kind` decides which Bot API method can resend it. */
interface TgFileRef {
  kind: FileKind;
  fileId: string;
  fileName: string | null;
  mimeType: string | null;
  fileSize: number | null;
  /** Small JPEG preview (video frame, PDF first page, album art, ...). */
  thumbFileId: string | null;
  /** Seconds, for video and audio. */
  duration: number | null;
}

interface Detected {
  mediaType: MediaType;
  mediaUrl: string | null;
  file: TgFileRef | null;
}

// The subset of the Telegram objects this function reads.
interface TgPhotoSize {
  file_id?: string;
  width?: number;
  height?: number;
}

interface TgFile {
  file_id?: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
  duration?: number;
  width?: number;
  height?: number;
  thumbnail?: TgPhotoSize;
  /** Pre-Bot API 6.6 name of `thumbnail`. */
  thumb?: TgPhotoSize;
}

interface TgMessage {
  message_id?: number;
  text?: string;
  caption?: string;
  chat?: { id?: number; type?: string; title?: string; username?: string };
  from?: { id?: number; first_name?: string; language_code?: string };
  successful_payment?: PaymentInfo;
  refunded_payment?: PaymentInfo;
  video?: TgFile;
  video_note?: TgFile;
  animation?: TgFile;
  document?: TgFile;
  audio?: TgFile & { title?: string };
  voice?: TgFile;
  photo?: TgFile[];
  forward_origin?: {
    type?: string;
    message_id?: number;
    chat?: { username?: string };
  };
}

/** Bot's membership changed in a chat (added as admin of a channel, removed, ...). */
interface TgChatMemberUpdated {
  chat?: { id?: number; type?: string; title?: string; username?: string };
  from?: { id?: number; language_code?: string };
  new_chat_member?: { status?: string };
}

function firstUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s]+/);
  return match ? match[0] : null;
}

function fileRef(kind: FileKind, f: TgFile | undefined, fallbackMime: string | null = null): TgFileRef | null {
  if (!f?.file_id) return null;
  return {
    kind,
    fileId: f.file_id,
    fileName: f.file_name ?? null,
    mimeType: f.mime_type ?? fallbackMime,
    fileSize: typeof f.file_size === "number" ? f.file_size : null,
    thumbFileId: (f.thumbnail ?? f.thumb)?.file_id ?? null,
    duration: typeof f.duration === "number" && f.duration >= 0 ? Math.round(f.duration) : null,
  };
}

/** The smallest photo size that still looks sharp in a list (~320px), else the largest. */
function previewSize(sizes: TgFile[]): TgFile {
  const sharp = sizes.find((s) => Math.min(s.width ?? 0, s.height ?? 0) >= 240);
  return sharp ?? sizes[sizes.length - 1];
}

/** The attachment of a message and the media type it should be shown as. */
function detectAttachment(message: TgMessage): { mediaType: MediaType; file: TgFileRef } | null {
  const attach = (mediaType: MediaType, file: TgFileRef | null) => (file ? { mediaType, file } : null);

  if (message.photo?.length) {
    // Telegram sends several sizes, smallest first; keep the largest, and a
    // mid-size one as the preview.
    const ref = fileRef("photo", message.photo[message.photo.length - 1], "image/jpeg");
    if (ref) ref.thumbFileId = previewSize(message.photo).file_id ?? ref.fileId;
    return attach("image", ref);
  }
  if (message.video) return attach("video", fileRef("video", message.video));
  if (message.video_note) return attach("video", fileRef("video_note", message.video_note, "video/mp4"));
  if (message.animation) return attach("video", fileRef("animation", message.animation));
  if (message.audio) {
    const ref = fileRef("audio", message.audio);
    if (ref && !ref.fileName && message.audio.title) ref.fileName = message.audio.title;
    return attach("audio", ref);
  }
  if (message.voice) return attach("audio", fileRef("voice", message.voice, "audio/ogg"));
  if (message.document) {
    const mime = message.document.mime_type ?? "";
    const mediaType: MediaType =
      mime === "application/pdf" || /\.pdf$/i.test(message.document.file_name ?? "") ? "pdf"
      : mime.startsWith("image/") ? "image"
      : mime.startsWith("video/") ? "video"
      : mime.startsWith("audio/") ? "audio"
      : "file";
    return attach(mediaType, fileRef("document", message.document));
  }
  return null;
}

function detectMediaType(message: TgMessage, text: string): Detected {
  // Native attachments take priority over links in the caption.
  const attachment = detectAttachment(message);
  if (attachment) {
    return { mediaType: attachment.mediaType, mediaUrl: channelPostUrl(message), file: attachment.file };
  }

  const lower = text.toLowerCase();
  if (/(youtube\.com\/(watch|shorts)|youtu\.be\/)/.test(lower)) {
    const match = text.match(/https?:\/\/(?:www\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)[\w-]+/);
    return { mediaType: "video", mediaUrl: match ? match[0] : null, file: null };
  }
  if (/https?:\/\/[^\s]+\.pdf(\?[^\s]*)?/i.test(text)) {
    return { mediaType: "pdf", mediaUrl: text.match(/https?:\/\/[^\s]+\.pdf[^\s]*/i)![0], file: null };
  }
  const url = firstUrl(text);
  if (url) return { mediaType: "link", mediaUrl: url, file: null };

  return { mediaType: "text", mediaUrl: channelPostUrl(message), file: null };
}

/** Public t.me link to the original post, when forwarded from a public channel. */
function channelPostUrl(message: TgMessage): string | null {
  const origin = message.forward_origin;
  if (origin?.type === "channel" && origin.chat?.username && origin.message_id) {
    return `https://t.me/${origin.chat.username}/${origin.message_id}`;
  }
  return null;
}

type Lang = "ar" | "en";

/** Same rule as the Mini App: Arabic unless Telegram says the user uses another language. */
function pickLang(languageCode: string | undefined): Lang {
  const code = languageCode?.toLowerCase();
  return code && !code.startsWith("ar") ? "en" : "ar";
}

const replies = {
  notRegistered: {
    ar: "افتح التطبيق المصغّر مرة واحدة على الأقل لتسجيل حسابك، ثم أعد توجيه الرسالة.",
    en: "Open the Mini App at least once to register, then forward the message again.",
  },
  studentText: {
    ar: "لتسليم واجب: أرسل هنا تسجيلاً صوتياً أو صورة أو ملفاً، ثم افتح الواجب في التطبيق واختره. الإجابات المكتوبة تُكتب داخل التطبيق مباشرة.\n\nلاستيراد الدروس، فعّل وضع صانع المحتوى من صفحة «حسابي» في التطبيق.",
    en: "To hand in an assignment, send a voice note, photo or file here, then open the assignment in the app and choose it. Written answers are typed in the app.\n\nTo import lessons, switch to Creator mode from the Profile tab in the app.",
  },
  studentUpload: {
    ar: (label: string) => `✅ تم الاستلام (${label}).\nافتح الواجب في التطبيق واختره من «ملفاتك المرسلة».`,
    en: (label: string) => `✅ Received (${label}).\nOpen the assignment in the app and choose it from "Files you sent".`,
  },
  channelLinked: {
    ar: (name: string) => `✅ رُبطت قناة «${name}» بصندوق الاستيراد.\nكل ما تنشره فيها من الآن سيظهر في الصندوق تلقائياً.\nلا تحذف من القناة منشورات حوّلتها إلى دروس.`,
    en: (name: string) => `✅ Channel "${name}" is linked to your Import Inbox.\nEverything you post there from now on will appear in the inbox.\nDon't delete posts you turned into lessons.`,
  },
  channelUnlinked: {
    ar: (name: string) => `تم فك ربط قناة «${name}». لن تُستورد منشوراتها بعد الآن.`,
    en: (name: string) => `Channel "${name}" is no longer linked. Its posts won't be imported.`,
  },
  channelNotCreator: {
    ar: "لربط قناة: افتح التطبيق، وفعّل وضع صانع المحتوى من صفحة «حسابي»، ثم أزل البوت من مشرفي القناة وأضفه من جديد.",
    en: "To link a channel: open the app, switch to Creator mode from the Profile tab, then remove the bot from the channel's admins and add it again.",
  },
  imported: {
    ar: (title: string) => `✅ أُضيفت إلى صندوق الاستيراد: «${title}»\nافتح التطبيق لتحويلها إلى درس.`,
    en: (title: string) => `✅ Added to your Import Inbox: "${title}"\nOpen the app to turn it into a lesson.`,
  },
};

/**
 * Answers the update with a Bot API call embedded in the webhook response.
 * No parse_mode: the text can contain user-controlled content.
 */
function reply(chatId: number, text: string): Response {
  return json({ method: "sendMessage", chat_id: chatId, text });
}

const fallbackTitles: Record<Lang, Record<MediaType, string>> = {
  ar: { video: "فيديو", pdf: "ملف PDF", image: "صورة", file: "ملف", audio: "تسجيل صوتي", link: "رابط", text: "بدون عنوان" },
  en: { video: "Video", pdf: "PDF file", image: "Image", file: "File", audio: "Audio", link: "Link", text: "Untitled" },
};

/** File name without its extension, e.g. "Lesson 3.pdf" -> "Lesson 3". */
function baseName(fileName: string | null): string | null {
  const name = fileName?.replace(/\.[^.\s]{1,5}$/, "").trim();
  return name ? name : null;
}

function extractTitle(text: string, fallback: string): string {
  const firstLine = text.trim().split("\n").find((l) => l.trim());
  if (!firstLine) return fallback;
  const line = firstLine.trim();
  return line.length <= 100 ? line : line.substring(0, 100) + "...";
}

/** Bot added to / removed from a channel: link it to, or unlink it from, the creator who did it. */
async function handleMembership(
  update: TgChatMemberUpdated,
  supabase: SupabaseClient,
): Promise<Response> {
  const chat = update.chat;
  const fromId = update.from?.id;
  if (chat?.type !== "channel" || typeof chat.id !== "number" || typeof fromId !== "number") {
    return json({ ok: true, note: "Ignored membership change" });
  }
  const lang = pickLang(update.from?.language_code);
  const name = chat.title ?? chat.username ?? String(chat.id);
  const status = update.new_chat_member?.status;

  if (status === "administrator") {
    const { data: dbUser } = await supabase.from("users").select("id, role").eq("telegram_id", fromId).maybeSingle();
    if (!dbUser || dbUser.role !== "creator") return reply(fromId, replies.channelNotCreator[lang]);
    const { error } = await supabase.from("creator_channels").upsert(
      { chat_id: chat.id, creator_id: dbUser.id, title: chat.title ?? null, username: chat.username ?? null, lang },
      { onConflict: "chat_id" },
    );
    if (error) throw error;
    return reply(fromId, replies.channelLinked[lang](name));
  }

  // No longer an admin (removed, or made a plain member): stop importing.
  const { data: removed, error } = await supabase.from("creator_channels").delete().eq("chat_id", chat.id).select("chat_id");
  if (error) throw error;
  return removed?.length ? reply(fromId, replies.channelUnlinked[lang](name)) : json({ ok: true, note: "Channel was not linked" });
}

/** New or edited post in a linked channel: goes to the creator's Import Inbox (no reply). */
async function handleChannelPost(
  post: TgMessage,
  edited: boolean,
  supabase: SupabaseClient,
): Promise<Response> {
  const chatId = post.chat?.id;
  const messageId = post.message_id;
  if (typeof chatId !== "number" || typeof messageId !== "number") return json({ ok: true, note: "No chat" });

  const { data: link } = await supabase
    .from("creator_channels")
    .select("creator_id, lang")
    .eq("chat_id", chatId)
    .maybeSingle();
  if (!link) return json({ ok: true, note: "Channel not linked" });

  const text = post.text || post.caption || "";
  // Service posts (pinned message, new title, ...) have nothing to import.
  if (!text.trim() && !detectAttachment(post)) return json({ ok: true, note: "Nothing to import" });

  const lang: Lang = link.lang === "en" ? "en" : "ar";
  const detected = detectMediaType(post, text);
  const { mediaType, file } = detected;
  // Public channel: link back to the post itself.
  const mediaUrl = detected.mediaUrl ??
    (post.chat?.username && (file || mediaType === "text") ? `https://t.me/${post.chat.username}/${messageId}` : null);
  const parsedTitle = extractTitle(text, baseName(file?.fileName ?? null) ?? fallbackTitles[lang][mediaType]);
  const fields = {
    raw_content: text || null,
    parsed_title: parsedTitle,
    media_type: mediaType,
    media_url: mediaUrl,
    file_id: file?.fileId ?? null,
    file_kind: file?.kind ?? null,
    file_name: file?.fileName ?? null,
    file_mime_type: file?.mimeType ?? null,
    file_size: file?.fileSize ?? null,
    thumb_file_id: file?.thumbFileId ?? null,
    duration: file?.duration ?? null,
    source_title: post.chat?.title ?? null,
  };

  if (edited) {
    // Follow edits while the post still waits in the inbox; lessons made from it stay as they are.
    const { error } = await supabase
      .from("imported_messages")
      .update(fields)
      .eq("creator_id", link.creator_id)
      .eq("source_chat_id", chatId)
      .eq("telegram_message_id", messageId)
      .eq("status", "pending");
    if (error) throw error;
    return json({ ok: true });
  }

  const { error } = await supabase.from("imported_messages").upsert(
    { ...fields, creator_id: link.creator_id, source_chat_id: chatId, telegram_message_id: messageId, status: "pending" },
    { onConflict: "creator_id,source_chat_id,telegram_message_id", ignoreDuplicates: true },
  );
  if (error) throw error;
  return json({ ok: true });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const expectedSecret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!expectedSecret || !supabaseUrl || !serviceRoleKey) {
    console.error("telegram-webhook: missing required environment variables");
    return json({ error: "Server is not configured" }, 500);
  }

  if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== expectedSecret) {
    return json({ error: "Unauthorized" }, 401);
  }

  const db = () =>
    createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    const body = await req.json().catch(() => null);

    // Paid courses: Telegram asks before taking the Stars (answer within 10 s).
    if (body?.pre_checkout_query) {
      const q = body.pre_checkout_query as PreCheckoutQuery;
      const plan = PLAN_PAYLOAD.exec(q.invoice_payload ?? "");
      if (plan) return await handlePlanPreCheckout(q, plan[1], db());
      return await handlePreCheckout(q, db());
    }

    // Buttons under lesson files ("I finished", "Next lesson").
    if (body?.callback_query) {
      const cq = body.callback_query as CallbackQuery;
      const m = LESSON_CALLBACK.exec(cq.data ?? "");
      const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
      const jwtSecret = Deno.env.get("APP_JWT_SECRET");
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
      if (!m || !botToken || !jwtSecret || !anonKey) {
        if (m) console.error("telegram-webhook: lesson buttons need TELEGRAM_BOT_TOKEN and APP_JWT_SECRET");
        return json({ method: "answerCallbackQuery", callback_query_id: cq.id });
      }
      return await handleLessonCallback(cq, m[1] as "d" | "n", m[2].toLowerCase(), db(), {
        botToken, jwtSecret, supabaseUrl, anonKey,
      });
    }

    // Content channels.
    if (body?.my_chat_member) return await handleMembership(body.my_chat_member as TgChatMemberUpdated, db());
    if (body?.channel_post) return await handleChannelPost(body.channel_post as TgMessage, false, db());
    if (body?.edited_channel_post) return await handleChannelPost(body.edited_channel_post as TgMessage, true, db());

    const message = body?.message as TgMessage | undefined;
    if (!message) return json({ ok: true, note: "No message in body" });

    // Only accept direct messages to the bot.
    if (message.chat?.type !== "private") return json({ ok: true, note: "Ignored non-private chat" });

    const fromUser = message.from;
    if (!fromUser?.id) return json({ ok: true, note: "No from user" });
    const chatId = message.chat?.id;
    if (typeof chatId !== "number") return json({ ok: true, note: "No chat id" });
    const lang = pickLang(fromUser.language_code);

    // Payment results for paid courses.
    // Plan subscriptions (creators) and course purchases (students).
    const planPaid = PLAN_PAYLOAD.exec(message.successful_payment?.invoice_payload ?? "");
    if (message.successful_payment && planPaid) {
      return await handlePlanPayment(message.successful_payment, planPaid[1], { ...fromUser, id: fromUser.id }, chatId, db());
    }
    if (message.refunded_payment && PLAN_PAYLOAD.test(message.refunded_payment.invoice_payload ?? "")) {
      return await handlePlanRefund(message.refunded_payment, { ...fromUser, id: fromUser.id }, chatId, db());
    }
    if (message.successful_payment) {
      return await handleSuccessfulPayment(message.successful_payment, { ...fromUser, id: fromUser.id }, chatId, db());
    }
    if (message.refunded_payment) {
      return await handleRefundedPayment(message.refunded_payment, { ...fromUser, id: fromUser.id }, chatId, db());
    }

    // /terms, /paysupport and /support (required for selling); other commands
    // such as /start are ignored.
    const text = message.text || message.caption || "";
    if (text.startsWith("/")) {
      return handleCommand(text, chatId, fromUser.language_code) ?? json({ ok: true, note: "Command ignored" });
    }

    const telegramMessageId = message.message_id;
    if (typeof telegramMessageId !== "number") return json({ ok: true, note: "No message id" });

    const supabase = db();

    const { data: dbUser } = await supabase
      .from("users")
      .select("id, role")
      .eq("telegram_id", fromUser.id)
      .maybeSingle();
    if (!dbUser) return reply(chatId, replies.notRegistered[lang]);
    if (dbUser.role !== "creator") {
      // Students: keep media so it can be attached to an assignment.
      const attachment = detectAttachment(message);
      if (!attachment) return reply(chatId, replies.studentText[lang]);
      const { error: uploadErr } = await supabase.from("student_uploads").upsert(
        {
          user_id: dbUser.id,
          telegram_message_id: telegramMessageId,
          media_type: attachment.mediaType,
          file_kind: attachment.file.kind,
          file_id: attachment.file.fileId,
          file_name: attachment.file.fileName,
          file_mime_type: attachment.file.mimeType,
          file_size: attachment.file.fileSize,
          duration: attachment.file.duration,
          thumb_file_id: attachment.file.thumbFileId,
          caption: text ? text.slice(0, 1000) : null,
        },
        { onConflict: "user_id,telegram_message_id", ignoreDuplicates: true },
      );
      if (uploadErr) throw uploadErr;
      return reply(chatId, replies.studentUpload[lang](fallbackTitles[lang][attachment.mediaType]));
    }

    const { mediaType, mediaUrl, file } = detectMediaType(message, text);
    const parsedTitle = extractTitle(text, baseName(file?.fileName ?? null) ?? fallbackTitles[lang][mediaType]);

    const { error: insertErr } = await supabase.from("imported_messages").upsert(
      {
        creator_id: dbUser.id,
        source_chat_id: 0,
        telegram_message_id: telegramMessageId,
        raw_content: text || null,
        parsed_title: parsedTitle,
        media_type: mediaType,
        media_url: mediaUrl,
        file_id: file?.fileId ?? null,
        file_kind: file?.kind ?? null,
        file_name: file?.fileName ?? null,
        file_mime_type: file?.mimeType ?? null,
        file_size: file?.fileSize ?? null,
        thumb_file_id: file?.thumbFileId ?? null,
        duration: file?.duration ?? null,
        status: "pending",
      },
      { onConflict: "creator_id,source_chat_id,telegram_message_id", ignoreDuplicates: true },
    );
    if (insertErr) throw insertErr;

    return reply(chatId, replies.imported[lang](parsedTitle));
  } catch (err) {
    console.error("telegram-webhook error:", err);
    return json({ error: "Failed to import message" }, 500);
  }
});
