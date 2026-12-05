import { getTelegramStartParam } from './telegram';
import { getSessionBotUsername } from './session';

/**
 * The bot's username for t.me links. The backend reports it at sign-in (from
 * the bot token), so links always point at the right bot. VITE_BOT_USERNAME is
 * only a fallback for the moment before sign-in.
 */
function botUsername(): string {
  return getSessionBotUsername() || (import.meta.env.VITE_BOT_USERNAME as string | undefined)?.replace(/^@/, '') || '';
}

/** Direct chat with the bot, where creators forward posts to import them. */
export function buildBotChatLink(): string {
  return `https://t.me/${botUsername()}`;
}

/**
 * Opens Telegram's "add this bot as an admin of a channel" picker. The bot
 * only needs to be an admin to see new posts; it never posts there.
 */
export function buildAddToChannelLink(): string {
  return `https://t.me/${botUsername()}?startchannel&admin=post_messages`;
}

/** The bot's @username, for instructions. */
export function botHandle(): string {
  const name = botUsername();
  return name ? `@${name}` : '';
}

/**
 * The Mini App's short name in @BotFather (t.me/<bot>/<name>).
 * VITE_MINI_APP_SHORT_NAME overrides it; keep it the same as the
 * MINI_APP_SHORT_NAME secret of the Edge Functions.
 */
const MINI_APP_SHORT_NAME = (import.meta.env.VITE_MINI_APP_SHORT_NAME as string | undefined) || 'course';

function miniAppLink(startParam: string): string {
  return `https://t.me/${botUsername()}/${MINI_APP_SHORT_NAME}?startapp=${startParam}`;
}

export function buildCourseDeepLink(courseId: string): string {
  return miniAppLink(`course_${courseId}`);
}

export function buildCertificateVerifyLink(code: string): string {
  return miniAppLink(`cert_${code}`);
}

export type DeepLinkTarget =
  | { courseId: string }
  | { certificateCode: string }
  | { questionLessonId: string }
  /** l_<lesson id>: from the buttons under a lesson file the bot sent; opens the lesson. */
  | { lessonId: string }
  /** "asg": from a bot message about a new assignment answer; opens the review inbox. */
  | { submissionsInbox: true };

export function parseStartAppParam(startApp: string | null): DeepLinkTarget | null {
  if (!startApp) return null;
  const course = startApp.match(/^course_(.+)$/);
  if (course) return { courseId: course[1] };
  // Certificate codes are 10 characters from [A-Z2-9].
  const cert = startApp.match(/^cert_([A-Za-z0-9]{6,20})$/);
  if (cert) return { certificateCode: cert[1].toUpperCase() };
  // q_<lesson id>: from a bot message about a question; opens the lesson's questions.
  const question = startApp.match(/^q_([0-9a-fA-F-]{36})$/);
  if (question) return { questionLessonId: question[1].toLowerCase() };
  const lesson = startApp.match(/^l_([0-9a-fA-F-]{36})$/);
  if (lesson) return { lessonId: lesson[1].toLowerCase() };
  if (startApp === 'asg') return { submissionsInbox: true };
  return null;
}

/** What the Mini App was opened for (a course, a lesson's questions, a certificate to verify), if anything. */
export function getDeepLinkTarget(): DeepLinkTarget | null {
  // Preferred: the SDK exposes the `startapp` value as start_param.
  const sdkParam = parseStartAppParam(getTelegramStartParam());
  if (sdkParam) return sdkParam;

  // Fallbacks for clients that only pass it through the launch URL (query or hash).
  const fromQuery = new URLSearchParams(window.location.search).get('tgWebAppStartParam');
  const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('tgWebAppStartParam');
  return parseStartAppParam(fromQuery) ?? parseStartAppParam(fromHash);
}

export function getDeepLinkCourseId(): string | null {
  const target = getDeepLinkTarget();
  return target && 'courseId' in target ? target.courseId : null;
}
