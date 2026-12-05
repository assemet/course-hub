# course-hub

[![Open in Bolt](https://bolt.new/static/open-in-bolt.svg)](https://bolt.new/~/sb1-txdfxcsl)

Telegram Mini App for creating and following courses (React + Vite + Supabase).

## Local setup

```bash
cp .env.example .env      # fill in VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
npm install
npm run dev
npm run typecheck && npm run lint && npm run build
```

The app only works inside Telegram (it needs signed `initData`).

## How authentication works

1. The Mini App sends Telegram's signed `initData` to the `auth-telegram` Edge Function.
2. The function verifies the HMAC with the bot token, upserts the user, and returns a
   1-hour Supabase JWT whose `sub` is `users.id`.
3. The client uses that JWT for every query, and Row Level Security scopes data with
   `auth.uid()` (see `supabase/migrations/*_004_lock_down_rls.sql`).

The anon key alone has **no** access to any table.

## Deploying the backend

Secrets (the CLI refuses names starting with `SUPABASE_`, hence `APP_JWT_SECRET`):

```bash
supabase secrets set \
  TELEGRAM_BOT_TOKEN=<bot token from @BotFather> \
  APP_JWT_SECRET=<Project Settings > API > JWT Secret> \
  TELEGRAM_WEBHOOK_SECRET=<long random string>
```

Deploy in this order so the live app is never left without access:

```bash
supabase functions deploy auth-telegram
supabase functions deploy send-reminder
supabase functions deploy telegram-webhook
# deploy the new frontend, THEN:
supabase db push          # applies the RLS lockdown migration
```

Point the bot webhook at the function with the secret token:

```bash
curl "https://api.telegram.org/bot<TOKEN>/setWebhook" \
  -d "url=https://<project>.supabase.co/functions/v1/telegram-webhook" \
  -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>"
```

> If the bot token was ever deployed in a build that included `VITE_TELEGRAM_BOT_TOKEN`,
> treat it as leaked: revoke it in @BotFather (`/revoke`) and set the new one as a secret.

## Languages (Arabic, English, Russian, Spanish, Portuguese, French)

The UI texts live in `src/locales/`, one file per language: `en.ts` is the
reference (every key is defined there first) and `ar.ts` must have exactly
the same keys, or the build fails. `src/lib/i18n.tsx` only picks the
language, loads its file (English is bundled; other languages are downloaded
when used) and formats texts and dates. To add a language: copy `en.ts`,
translate the values, register it in `src/locales/index.ts`, then run
`npm run i18n:check` to see what is missing or has wrong `{placeholders}`.
The language is picked in this order: the user's choice in the Profile tab
(saved in localStorage), then the Telegram client language (English when the
app doesn't have it), then Arabic if Telegram gives none. Bot messages are
still in Arabic or English only.
Arabic switches the whole layout to RTL (`<html dir="rtl">`).

To add or change text, add the key to **every** language file (`en.ts` first);
TypeScript fails the build if a complete language is missing a key.

## Questions and announcements

- **Lesson questions:** enrolled students ask under a lesson, publicly or
  privately (only the teacher sees private ones); the course's creator answers
  or edits an answer. The bot tells the teacher about each new question and the
  student about the answer, once each, with a button that opens the lesson's
  questions (`startapp=q_<lesson id>`). Creators answer from the lesson or from
  **Students' questions** on the dashboard (all unanswered, oldest first).
  Writes go through `ask_question` / `answer_question` / `delete_question`;
  20 questions a day per student.
- **Announcements:** in the course editor, the creator writes a message the bot
  sends to every enrolled student (with an Open the course button); the latest
  one shows on the course page for 14 days. Published courses only, 3 a day.

Deploy: run `supabase/migrations/20261128100000_011_questions_announcements.sql`,
then `supabase functions deploy question-notify` and
`supabase functions deploy course-announce`.

## First-run guide and file-only lessons

- **Creator guide:** on the dashboard, a four-step checklist (create a course,
  forward posts to the bot, import them, publish and share) that ticks itself
  from the creator's data and hides when done or closed (per device).
- **File-only lessons** (most imports: a video with no text) show how to study
  them (get the file in the chat, watch, come back and mark complete), the next
  lesson, and, for the course's creator, a nudge to add a written summary.
- **Font:** IBM Plex Sans Arabic is served from `public/fonts` (SIL OFL, see
  `public/fonts/OFL.txt`), not Google Fonts; the Arabic weights the first screen
  uses are preloaded in `index.html`.

## Studying from the chat (buttons under lesson files)

When the bot sends a lesson file to a student (`lesson-media`, action `send`),
it puts buttons under it, in the app's language:

1. **✅ I finished the lesson** marks it complete (same as the app's button) and
   is replaced by **▶️ Next lesson**.
2. **▶️ Next lesson** sends the next file right in the chat when it's in the
   same module and has a file. Otherwise (a new module, which may be locked
   behind a quiz; a lesson without a file) it opens that lesson in the app. After
   the last lesson it becomes **Continue in the app** (quiz, certificate).
3. **↩️ Back to the lesson** opens the Mini App on that lesson
   (`startapp=l_<lesson id>`).

The presses arrive at `telegram-webhook` as `callback_query` updates and are
handled as the student (a short-lived JWT, so RLS applies as in the app). The
webhook needs the `TELEGRAM_BOT_TOKEN` and `APP_JWT_SECRET` secrets for this
(already set for `lesson-media`). The lesson page refreshes its progress when the
student comes back to the app.

## Lesson previews

Lesson lists (course page and editor) show each lesson's Telegram preview: a
video frame, a PDF's first page, a photo. Lessons with no file get a tile in the
course cover's colors (`src/components/LessonThumb.tsx`).

Lessons imported before previews were kept have none. The editor's Modules tab
then offers **Get previews**: the `refresh-thumbnails` function re-sends each file
to the creator's own chat (silently, by file_id, so nothing is uploaded), keeps
the preview's file_id from Telegram's reply and deletes the message at once.
Files Telegram has no preview for (Word files, voice messages) are marked with
an empty value so they aren't tried again. Deploy:
`supabase functions deploy refresh-thumbnails`.

## Look and feel

Colors come from the logo: navy text on warm neutrals, brand blue for actions,
gold for progress and nudges, violet for flashcards (`src/index.css`, same
class names in light and dark). Text uses IBM Plex Sans Arabic. Courses without
a cover image get a generated one (`src/components/CourseCover.tsx`): colors and
shapes picked from the course id, plus its initials.

- Student home: continue card with a progress ring, study streak (days in a row
  with a finished lesson or a flashcard review), flashcards due.
- Creator dashboard: students, active this week, share who finished, and a
  nudge when students have been inactive for 3+ days.

## Splash screen

`index.html` shows the logo (`public/logo.webp`) with a short intro animation
on the very first paint, before the JavaScript loads. It follows the saved
theme and language (or Telegram's). The app fades it out once startup has
finished (`src/lib/splash.ts`), after at least 1.2 s of animation so it isn't
cut off; a timer removes it after 10 s if the app never starts. Animations are
off when the device asks for reduced motion.

## Theme (light / dark)

By default the app follows Telegram's theme (and updates live when the user
switches it); Profile → Appearance can force Light or Dark.

Colors are CSS variables: `tailwind.config.js` maps the palette (`slate`,
`blue`, ...) and `surface` (card background) to variables defined in
`src/index.css`, and `.dark` on `<html>` swaps them. Use the normal classes
(`bg-surface` for cards instead of `bg-white`); no `dark:` variants are needed.

## Navigation

Telegram's native back button (and Android's back key) is driven by
`useBackButton()` in `src/hooks/useBackButton.ts`: screens and modals register
a handler, the latest one wins, and the button hides on the main tabs.

## Student experience

- **Course page**: one clear next step: *Start the course*, *Continue: <lesson>*
  (resumes the last opened lesson, or the next unfinished one), or a
  *You finished this course* banner with *Review from the start*.
- **Lesson page**: "Lesson 3 of 12 · module" line and a list button open a
  sheet with every lesson and its status, to jump anywhere. After completing a
  lesson, the bottom bar becomes *Next: <title>*.
- **Finishing a course** shows a celebration (CSS confetti, off when the device
  asks for reduced motion) with *Share your achievement* (Telegram share link).
- **Search** in Browse (shown from 4 courses) matches title and description,
  ignoring Arabic spelling variants: hamza forms (أ/إ/آ → ا, ؤ/ئ → ء),
  ة/ه, ى/ي, diacritics, tatweel and Arabic-Indic digits (`src/lib/search.ts`).

## Quizzes and certificates

**Module quizzes** (Course editor → Modules → *Module quiz*): multiple-choice
questions (2-6 answers), optional explanation, pass mark per quiz (default 70%).

- Correct answers never reach students: column privileges hide
  `quiz_questions.correct_index`/`explanation`; `submit_quiz()` grades in the
  database and returns corrections only after an attempt. Students can't write
  attempts directly. Creators read answers via `creator_quiz()`.
- *Require passing module quizzes* (course setting, off by default): a module
  opens only after the previous modules' quizzes are passed (enforced in the
  app; the course page, lesson list and lesson page show locks).
- After the last lesson of a module, the next step is that module's quiz.

**Certificates**: when every lesson is completed and every quiz passed,
`issue_certificate()` (checked in the database) stores a snapshot with a
10-character verification code; the student confirms the name first (fixed
afterwards). The image is drawn in the app (`renderCertificate`, Arabic or
English) and `certificate-send` has the bot send it to the student with a
*Verify* button. The link `t.me/<bot>/<app>?startapp=cert_<CODE>` opens the
verification screen (`verify_certificate()`). The image is only a picture; the
code is what proves a certificate.

Deploy: `supabase functions deploy certificate-send` (and redeploy
`send-reminder`, which now shares `getBotUsername`).

## Flashcards

**Creators** (Course editor → Modules → *Flashcards*): cards per module, each a
front (question/term, up to 500 characters) and back (answer, up to 1000).
*Paste a list* adds many at once: one card per line as `front | back`; a tab
(two columns copied from a spreadsheet), ` = ` or ` : ` also work. Lines that
can't be read are listed and skipped.

**Students** review with spaced repetition (Leitner boxes 1-5). From the course
page: *Review flashcards* (whole course, due cards only) or a module's
*Flashcards* row. A session holds up to 20 cards: due reviews first, then new
cards in course order. *I knew it* moves a card up a box (next review in 2, 4,
8, 16 days); *I didn't know* sends it back to box 1 and shows it again at the
end of the session. When nothing is due, students can practise all cards
anyway. Modules locked by quiz gating are left out.

- `review_flashcard()` checks the student is enrolled in a published course
  (or owns it) and does the scheduling in the database; students can only read
  their own `flashcard_reviews` and can't write them directly.
- `course_flashcard_stats()` gives totals, due and learned (box 4+) per module.

Deploy: run `supabase/migrations/20261127100000_010_flashcards.sql`. No new
edge functions.

## Creator tools

- **Students and progress** (Dashboard → a course → *Students and progress*):
  each student's completed lessons, last activity and current lesson; filters
  for inactive (3+ days) and finished students; remind one student or all
  inactive ones (at most one reminder per student per 24 h).
- **Lessons tab**: how many students finished each lesson, with the biggest
  drop-off highlighted ("many stop here").
- Data comes from `creator_course_students()` / `creator_lesson_stats()`
  (migration 008). They check the caller owns the course; students' raw
  progress rows stay private.
- **Reminders** are written in the student's Telegram language (stored at
  sign-in), include their progress, and have a *Continue the course* button.
- **Import all**: the Import Inbox imports every pending message into the
  chosen module in the order they were sent.

## Importing from Telegram

Creators forward channel posts to the bot; they land in the **Import Inbox**
(Dashboard → Import Inbox) and become lessons with one tap. Only users in
creator mode can import; the bot replies in the chat to confirm, or to explain
why a message was not imported.

### Attachments (photos, PDFs, videos, audio, files)

The bot stores the Telegram `file_id` of each attachment; the file itself stays
on Telegram (no storage cost, no size limit, works for private channels).
On the lesson page:

- **Images** are shown inline (downloaded through the `lesson-media` function).
- **PDFs, videos, audio and other files**: the student taps *Send to my Telegram
  chat* and the bot sends the file to them, where Telegram's own viewer/player
  opens it. If the student never started the bot, the app asks for permission.

`lesson-media` reads the lesson with the student's own permissions (RLS), so a
student only gets files from lessons they can see. Deploy it with:

```bash
supabase functions deploy lesson-media
```

**Content protection.** Each course has *Prevent saving and forwarding* (on
by default, Course editor → Overview). When on, the bot sends files with
Telegram's `protect_content`, like a channel with "Restrict Saving Content":
videos and photos can't be forwarded or saved. Telegram limitation: on Android,
protected PDFs and audio can still be saved to the device. If the setting
can't be read, files are sent protected.

**Content channel (automatic import).** In the Import Inbox, *Link a channel*
opens Telegram's picker to add the bot as an admin of the creator's channel
(private is fine; the bot never posts there). When the bot becomes an admin,
`telegram-webhook` links the channel to whoever added it, if they are in
creator mode, and tells them in the bot chat. From then on every new post in
the channel lands in the inbox by itself (edits are followed while the post is
still waiting). Removing the bot, or *Unlink* in the app, stops it. Bots can't
read a channel's history, so older posts are still forwarded once. Telegram
doesn't tell bots about deleted channel posts; lessons made from a deleted post
keep using the bot's `file_id`, which normally keeps working, but creators are
told not to delete them to be safe. Needs
migration 021 and a redeploy of `telegram-webhook`.

**Restricted channels.** Posts from a channel with "Restrict Saving Content"
can't be forwarded, even by its owner. Either turn the restriction off for a
moment, forward the posts to the bot, and turn it back on (the bot keeps its
copies), or send the original files to the bot directly.

**Thumbnails and durations.** Telegram sends a small preview with most files
(a video frame, the first page of PDFs uploaded from Telegram apps, album art);
the bot keeps it with the video/audio length. Lists (course page, Import
Inbox) and the lesson page show them through `lesson-media` (`action: "thumb"`).
The app loads previews only when they scroll into view, at most 4 at a time,
and keeps them for the session.

A `file_id` belongs to one bot: if you ever switch to a different bot token,
re-import the posts.

## Plans (creators)

Creators pay a monthly plan; there is no commission (migration 022,
`plan_limits()` in SQL and `PLANS` in `src/lib/planService.ts`, keep them
in step):

| Plan | Stars / month | Active students | Published courses | Paid courses, Excel export | Announcements / day |
|---|---|---|---|---|---|
| Free | 0 | 30 | 1 | no | 1 |
| Pro 500 | 700 | 500 | unlimited | yes | 3 |
| Pro 2,000 | 1,500 | 2,000 | unlimited | yes | 3 |
| Pro Unlimited | 3,000 | unlimited | unlimited | yes | 5 |

*Active* = joined or opened a lesson in the last 30 days, counted once per
creator. At the student limit new students may still join for 7 days; then
joining stops until the creator upgrades (enrolled students are never cut
off). The dashboard shows usage; Dashboard → plan card → Plans lists them.
`course-announce` reads the daily announcement limit from the plan.

**Paying for a plan** (migration 023): *Subscribe* on the Plans screen calls
`plan-checkout`, which opens a Telegram Stars invoice that renews every 30
days (payload `plan:<checkout id>`). `telegram-webhook` (`plans.ts`) records
every payment, first and renewals, and moves the plan's end date forward;
the bot confirms in the chat. *Cancel renewal* / *Renew again* use
`editUserStarSubscription`; a cancelled plan runs to the end of the paid
month, then 7 days of grace, then Free. Switching plans starts a new
subscription and stops the old one renewing. A refund of the latest payment
(`refundStarPayment` with its charge id from `plan_payments`) ends the plan
at once. Plans can still be granted by hand (comment at the top of
migration 022). Deploy: `supabase functions deploy plan-checkout` and
`telegram-webhook`.

## Paid courses (Telegram Stars)

> **Off for now.** Selling through the platform bot is switched off
> (`stars_sales_enabled()` in the database, `VITE_STARS_SALES` in the app);
> creators sell their own way under the plans above. Students who bought
> before keep access.


A creator sets a price in Stars in the course settings. Students see the
outline, agree to the purchase terms and pay in Telegram; the bot enrolls them
once the payment arrives. Lessons, quizzes and flashcards of a paid course are
readable only by its creator and enrolled students (students who joined while
the course was free keep their access).

- `course-invoice` creates the invoice link; `telegram-webhook` answers
  `pre_checkout_query`, records `successful_payment` / `refunded_payment`, and
  replies to `/terms`, `/paysupport` and `/support` (Telegram requires these
  from sellers).
- Every sale is stored in `course_purchases` with the platform fee
  (`platform_fee_percent()`, 7%) and the creator's share for payouts.
- Set the support contact shown by `/paysupport`:
  `supabase secrets set PAYMENT_SUPPORT_CONTACT=@YourSupportUsername`
- The webhook must receive `pre_checkout_query` updates. If you ever set
  `allowed_updates` on the webhook, include `message`, `pre_checkout_query`,
  `callback_query` (buttons under lesson files), `my_chat_member`,
  `channel_post` and `edited_channel_post` (the last three are for content
  channels, below).

Refunds: call the Bot API with the charge id from `course_purchases`
(the webhook then removes the student's access):

```bash
curl "https://api.telegram.org/bot<TOKEN>/refundStarPayment" \
  -d "user_id=<student telegram_id>" \
  -d "telegram_payment_charge_id=<telegram_payment_charge_id>"
```

If the refund message doesn't reach the webhook, run
`select purchase_refunded('<telegram_payment_charge_id>');` in the SQL editor.

## Notes

- `course_tracker_full_schema.sql` is an old all-in-one script with demo data and
  permissive policies. Use the files in `supabase/migrations/` instead.
