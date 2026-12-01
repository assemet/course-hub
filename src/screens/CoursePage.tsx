import { useEffect, useState, useCallback } from 'react';
import { ChevronDown, Check, BookOpen, FileText, Share2, Check as CheckIcon, Play, Trophy, Lock, ClipboardList, Award, Layers, NotebookPen, LogIn, LogOut } from 'lucide-react';
import { CourseCover } from '@/components/CourseCover';
import { LatestAnnouncement } from '@/components/LatestAnnouncement';
import { CoursePurchase } from '@/components/CoursePurchase';
import { STARS_SALES_ON, fetchCourseOutline, hasPaidFor, isPaid } from '@/lib/purchaseService';
import {
  blockingAssignmentModules, fetchCourseAssignments, fetchMySubmissions, type Assignment, type Submission,
} from '@/lib/assignmentService';
import { hapticFeedback, isRunningInTelegram, openTelegramLink } from '@/lib/telegram';
import { describeError } from '@/lib/planService';
import { Card } from '@/components/Card';
import { ProgressBar } from '@/components/ProgressBar';
import { LoadingScreen } from '@/components/Spinner';
import { ErrorState } from '@/components/StateViews';
import { AppHeader } from '@/components/AppHeader';
import { useUser } from '@/hooks/useUser';
import {
  fetchCourseById,
  fetchModulesWithLessons,
  fetchLessonProgress,
  fetchEnrollment,
  createEnrollment,
  leaveCourse,
  calculateProgress,
  updateLastLesson,
  fetchCreatorName,
  getLessonState,
  getAllLessonsOrdered,
  pickNextLesson,
} from '@/lib/courseService';
import type { Course, ModuleWithLessons, LessonProgress, Enrollment, Lesson } from '@/lib/types';
import { buildCourseDeepLink } from '@/lib/deepLink';
import { useI18n, type TKey } from '@/lib/i18n';
import { LessonThumb } from '@/components/LessonThumb';
import { fetchCourseQuizStatus, hasQuiz, lockedModuleIds, type QuizStatus } from '@/lib/quizService';
import { fetchFlashcardStats, type ModuleFlashcardStats } from '@/lib/flashcardService';
import { formatDuration } from '@/lib/mediaService';
import type { LessonMediaType } from '@/lib/types';

const mediaLabelKeys: Record<LessonMediaType, TKey> = {
  video: 'media.video',
  pdf: 'media.pdf',
  audio: 'media.audio',
  image: 'media.image',
  file: 'media.file',
};
import { errorMessage } from '@/lib/errors';

export function CoursePage({
  courseId,
  onBack,
  onOpenLesson,
  onOpenQuiz,
  onOpenCertificate,
  onOpenFlashcards,
  onOpenTerms,
  onOpenAssignment,
}: {
  courseId: string;
  onBack: () => void;
  onOpenLesson: (courseId: string, lessonId: string) => void;
  onOpenQuiz: (courseId: string, moduleId: string) => void;
  onOpenCertificate: (courseId: string) => void;
  /** moduleId null = review every unlocked module */
  onOpenFlashcards: (courseId: string, moduleId: string | null) => void;
  onOpenTerms: () => void;
  onOpenAssignment: (courseId: string, moduleId: string) => void;
}) {
  const { user } = useUser();
  const { t } = useI18n();
  const [course, setCourse] = useState<Course | null>(null);
  const [modules, setModules] = useState<ModuleWithLessons[]>([]);
  const [progressList, setProgressList] = useState<LessonProgress[]>([]);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [creatorName, setCreatorName] = useState<string>('');
  const [expandedModules, setExpandedModules] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [quizStatus, setQuizStatus] = useState<Map<string, QuizStatus>>(new Map());
  const [cardStats, setCardStats] = useState<Map<string, ModuleFlashcardStats>>(new Map());
  // Paid course the student hasn't bought: outline only, with the Buy box.
  const [needsPurchase, setNeedsPurchase] = useState(false);
  // Archived course the student isn't in: outline only, no way to join.
  const [closed, setClosed] = useState(false);
  // Free course (or one bought before) the student isn't in: outline with a Join button.
  const [canJoin, setCanJoin] = useState(false);
  const [boughtBefore, setBoughtBefore] = useState(false);
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [justBought, setJustBought] = useState(false);
  const [assignments, setAssignments] = useState<Map<string, Assignment>>(new Map());
  const [mySubmissions, setMySubmissions] = useState<Map<string, Submission>>(new Map());

  const load = useCallback(async () => {
    if (!user) return;
    try {
      setLoading(true);
      setError(null);

      const c = await fetchCourseById(courseId);
      if (!c) {
        setError(t('common.courseNotFound'));
        setLoading(false);
        return;
      }
      setCourse(c);

      const existingEnrollment = await fetchEnrollment(user.id, courseId);
      const outsider = !existingEnrollment && c.creator_id !== user.id;
      // Bought before and left: re-joining is free, even once archived.
      const bought = outsider && isPaid(c) ? await hasPaidFor(courseId, user.id).catch(() => false) : false;
      const isClosed = outsider && !!c.archived_at && !bought;
      const mustBuy = isPaid(c) && outsider && !bought && !isClosed;
      setNeedsPurchase(mustBuy);
      setClosed(isClosed);
      setCanJoin(outsider && !isClosed && !mustBuy);
      setBoughtBefore(bought);
      // Not in the course: titles of what's inside, no content.
      const outlineOnly = outsider;

      const [mods, lp, quizzes, cards, asg, subs] = await Promise.all([
        outlineOnly ? fetchCourseOutline(courseId) : fetchModulesWithLessons(courseId),
        outlineOnly ? Promise.resolve([] as LessonProgress[]) : fetchLessonProgress(user.id, courseId),
        // Optional: the course still works if quizzes can't be loaded.
        outlineOnly
          ? new Map<string, QuizStatus>()
          : fetchCourseQuizStatus(courseId).catch(() => new Map<string, QuizStatus>()),
        outlineOnly
          ? new Map<string, ModuleFlashcardStats>()
          : fetchFlashcardStats(courseId).catch(() => new Map<string, ModuleFlashcardStats>()),
        outlineOnly ? new Map<string, Assignment>() : fetchCourseAssignments(courseId).catch(() => new Map<string, Assignment>()),
        outlineOnly ? new Map<string, Submission>() : fetchMySubmissions(courseId, user.id).catch(() => new Map<string, Submission>()),
      ]);
      setQuizStatus(quizzes);
      setCardStats(cards);
      setAssignments(asg);
      setMySubmissions(subs);

      // Students join with the Join button (or by paying); opening a course doesn't enroll.
      setEnrollment(existingEnrollment);

      setModules(mods);
      setProgressList(lp);
      setCreatorName(await fetchCreatorName(c.creator_id));

      // Auto-expand first module
      if (mods.length > 0) {
        setExpandedModules(new Set([mods[0].id]));
      }
    } catch (err) {
      setError(errorMessage(err, t('course.loadFailed')));
    } finally {
      setLoading(false);
    }
  }, [user, courseId, t]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleModule = (moduleId: string) => {
    setExpandedModules((prev) => {
      const next = new Set(prev);
      if (next.has(moduleId)) {
        next.delete(moduleId);
      } else {
        next.add(moduleId);
      }
      return next;
    });
  };

  const handleJoin = async () => {
    if (!user) return;
    try {
      setJoining(true);
      setJoinError(null);
      await createEnrollment(user.id, courseId);
      hapticFeedback('success');
      await load();
    } catch (err) {
      setJoinError(describeError(err, t, t('course.err.join')));
    } finally {
      setJoining(false);
    }
  };

  const handleLeave = async () => {
    if (!user || !course) return;
    const warning = course.archived_at && !isPaid(course)
      ? t('course.leaveConfirmArchived')
      : isPaid(course)
        ? t('course.leaveConfirmPaid')
        : t('course.leaveConfirm');
    if (!confirm(warning)) return;
    try {
      setJoinError(null);
      await leaveCourse(user.id, courseId);
      await load();
    } catch (err) {
      setJoinError(errorMessage(err, t('course.err.leave')));
    }
  };

  const handleLessonClick = async (lessonId: string) => {
    if (!user) return;
    try {
      await updateLastLesson(user.id, courseId, lessonId);
    } catch {
      // Tracking the last lesson is best-effort; never block opening it.
    }
    onOpenLesson(courseId, lessonId);
  };

  const handleShare = () => {
    if (!course) return;
    const link = buildCourseDeepLink(course.id);
    // Inside Telegram: the native "share to chat" picker.
    if (isRunningInTelegram()) {
      openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(course.title)}`);
      return;
    }
    navigator.clipboard
      ?.writeText(link)
      .then(() => {
        setLinkCopied(true);
        setTimeout(() => setLinkCopied(false), 2000);
      })
      .catch(() => {
        // Clipboard can be unavailable inside some Telegram webviews.
        window.prompt(t('course.copyPrompt'), link);
      });
  };

  if (loading) return (
    <>
      <AppHeader title={t('course.title')} onBack={onBack} />
      <LoadingScreen message={t('course.loading')} />
    </>
  );

  if (error) return (
    <>
      <AppHeader title={t('course.title')} onBack={onBack} />
      <ErrorState message={error} onRetry={load} />
    </>
  );

  if (!course) return null;

  const completedSet = new Set(progressList.filter((p) => p.completed).map((p) => p.lesson_id));
  const progress = calculateProgress(modules, progressList);
  const totalModules = modules.length;

  const lastLessonId = enrollment?.last_lesson_id ?? null;

  const allLessonsOrdered = getAllLessonsOrdered(modules);
  const assignmentBlockers = blockingAssignmentModules(assignments, mySubmissions);
  const locked = lockedModuleIds(modules, quizStatus, course.quiz_gating, assignmentBlockers);
  // First module whose quiz isn't passed (only quizzes with questions count)
  // or whose required assignment isn't accepted yet.
  const pendingModule = modules.find((m) => {
    const st = quizStatus.get(m.id);
    return (hasQuiz(st) && !st.passed) || assignmentBlockers.has(m.id);
  }) ?? null;
  const pendingStep = (m: ModuleWithLessons): NextStep => {
    const st = quizStatus.get(m.id);
    return hasQuiz(st) && !st.passed ? { kind: 'quiz', module: m } : { kind: 'assignment', module: m };
  };
  const allLessonsDone = progress.total_lessons > 0 && progress.completed_lessons >= progress.total_lessons;

  type NextStep =
    | { kind: 'lesson'; lesson: Lesson; start: boolean }
    | { kind: 'quiz'; module: ModuleWithLessons }
    | { kind: 'assignment'; module: ModuleWithLessons }
    | { kind: 'finished' };
  const nextStep: NextStep | null = (() => {
    if (progress.total_lessons === 0) return null;
    if (allLessonsDone) {
      return pendingModule ? pendingStep(pendingModule) : { kind: 'finished' };
    }
    const next = pickNextLesson(modules, completedSet, lastLessonId);
    if (!next) return null;
    const nextModule = modules.find((m) => m.lessons.some((l) => l.id === next.id));
    // The next lesson is behind a quiz or an assignment: do that first.
    if (nextModule && locked.has(nextModule.id) && pendingModule) {
      return pendingStep(pendingModule);
    }
    return { kind: 'lesson', lesson: next, start: progress.completed_lessons === 0 && !lastLessonId };
  })();

  return (
    <div className="min-h-screen bg-slate-50">
      <AppHeader
        title={course.title}
        onBack={onBack}
        rightAction={
          <button
            onClick={handleShare}
            className="flex items-center justify-center h-9 w-9 rounded-xl hover:bg-slate-100 active:scale-90 transition-all"
            aria-label={t('course.share')}
          >
            {linkCopied ? (
              <CheckIcon className="h-5 w-5 text-green-500" />
            ) : (
              <Share2 className="h-5 w-5 text-slate-600" />
            )}
          </button>
        }
      />

      <div className="px-4 py-5 space-y-5">
        {/* Cover with the title on it */}
        <CourseCover course={course} heroTitle className="h-44 rounded-3xl" />

        <LatestAnnouncement courseId={course.id} />

        <Card className="p-5">
          {course.description && (
            <p dir="auto" className="text-[15px] leading-relaxed text-slate-600 text-start">{course.description}</p>
          )}
          {creatorName && (
            <div className={`${course.description ? 'mt-3' : ''} flex items-center gap-2.5 text-sm`}>
              <div className="h-8 w-8 rounded-full bg-amber-100 flex items-center justify-center text-sm font-bold text-amber-800">
                {Array.from(creatorName)[0]?.toUpperCase()}
              </div>
              <span dir="auto" className="font-semibold text-slate-800">{creatorName}</span>
            </div>
          )}
          <div className="mt-4 flex items-center gap-4 text-sm">
            <div className="flex items-center gap-1.5 text-slate-500">
              <BookOpen className="h-4 w-4" />
              <span>{t('common.modulesCount', { n: totalModules })}</span>
            </div>
            <div className="flex items-center gap-1.5 text-slate-500">
              <FileText className="h-4 w-4" />
              <span>{t('common.lessonsCount', { n: progress.total_lessons })}</span>
            </div>
          </div>
          {justBought && (
            <p role="status" className="mt-4 rounded-xl bg-green-50 px-3 py-2.5 text-sm font-semibold text-green-700">
              {t('buy.success')}
            </p>
          )}
          {course.archived_at && enrollment && (
            <p className="mt-4 rounded-xl bg-slate-100 px-3 py-2.5 text-xs text-slate-600">{t('course.archivedNote')}</p>
          )}
          {closed ? (
            <p role="status" className="mt-4 rounded-xl bg-amber-50 px-3 py-3 text-sm font-semibold text-amber-900">
              {t('course.archivedClosed')}
            </p>
          ) : canJoin ? (
            <div className="mt-4 space-y-2">
              {boughtBefore && <p className="text-xs text-slate-500">{t('course.boughtBefore')}</p>}
              <button
                onClick={handleJoin}
                disabled={joining}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-blue-500 text-white text-sm font-semibold active:scale-[0.98] transition-all disabled:opacity-60"
              >
                <LogIn className="h-4 w-4 rtl:rotate-180" />
                {joining ? t('course.joining') : t('course.join')}
              </button>
              {joinError && <p role="alert" className="text-xs text-red-600">{joinError}</p>}
            </div>
          ) : needsPurchase && !STARS_SALES_ON ? (
            <p role="status" className="mt-4 rounded-xl bg-amber-50 px-3 py-3 text-sm font-semibold text-amber-900">
              {t('course.notForSale')}
            </p>
          ) : needsPurchase && user ? (
            <CoursePurchase
              courseId={course.id}
              userId={user.id}
              price={course.price_stars}
              lessonCount={progress.total_lessons}
              onPurchased={() => {
                setJustBought(true);
                load();
              }}
              onOpenTerms={onOpenTerms}
            />
          ) : (
            <>
            <div className="mt-4">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-sm font-medium text-slate-700">{t('course.overall')}</span>
                <span className="text-sm font-bold text-blue-500">{progress.progress_percent}%</span>
              </div>
              <ProgressBar percent={progress.progress_percent} />
            </div>

            {/* The one obvious next step: a lesson, a quiz, or the certificate. */}
            {nextStep?.kind === 'finished' && (
              <div className="mt-4 rounded-xl bg-green-50 border border-green-200 p-3">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-full bg-green-500 flex items-center justify-center flex-shrink-0">
                    <Trophy className="h-5 w-5 text-white" />
                  </div>
                  <p className="flex-1 text-sm font-semibold text-green-700">{t('course.finished')}</p>
                </div>
                {enrollment && (
                  <button
                    onClick={() => onOpenCertificate(courseId)}
                    className="mt-3 w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-amber-500 text-[#0B2463] text-sm font-semibold active:scale-[0.98] transition-all"
                  >
                    <Award className="h-4 w-4" />
                    {t('course.certificate')}
                  </button>
                )}
                <button
                  onClick={() => handleLessonClick(allLessonsOrdered[0].id)}
                  className="mt-2 w-full text-xs font-semibold text-green-700 underline-offset-2 hover:underline"
                >
                  {t('course.reviewFromStart')}
                </button>
              </div>
            )}
            {nextStep?.kind === 'quiz' && (
              <button
                onClick={() => onOpenQuiz(courseId, nextStep.module.id)}
                className="mt-4 w-full flex items-center justify-center gap-2 py-3.5 rounded-xl bg-amber-500 text-[#0B2463] text-sm font-semibold active:scale-[0.98] shadow-sm transition-all min-w-0"
              >
                <ClipboardList className="h-4 w-4 flex-shrink-0" />
                <span className="truncate">
                  {t('course.takeQuiz')} <bdi>{nextStep.module.title}</bdi>
                </span>
              </button>
            )}
            {nextStep?.kind === 'assignment' && (() => {
              const a = assignments.get(nextStep.module.id);
              const waiting = a && mySubmissions.get(a.id)?.status === 'submitted';
              return (
                <button
                  onClick={() => onOpenAssignment(courseId, nextStep.module.id)}
                  className={`mt-4 w-full flex items-center justify-center gap-2 py-3.5 rounded-xl text-sm font-semibold active:scale-[0.98] shadow-sm transition-all min-w-0 ${
                    waiting ? 'bg-blue-50 text-blue-700' : 'bg-emerald-600 text-white'
                  }`}
                >
                  <NotebookPen className="h-4 w-4 flex-shrink-0" />
                  <span className="truncate">
                    {waiting ? t('course.assignmentWaiting') : t('course.doAssignment')} <bdi>{nextStep.module.title}</bdi>
                  </span>
                </button>
              );
            })()}
            {/* Flashcards across the course (only unlocked modules count). */}
            {(() => {
              const open = [...cardStats.values()].filter((s) => !locked.has(s.module_id));
              const total = open.reduce((n, s) => n + s.total, 0);
              const due = open.reduce((n, s) => n + s.due, 0);
              if (total === 0) return null;
              return (
                <button
                  onClick={() => onOpenFlashcards(courseId, null)}
                  className="mt-2 w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-purple-100 text-purple-700 text-sm font-semibold active:scale-[0.98] transition-all"
                >
                  <Layers className="h-4 w-4" />
                  {due > 0 ? t('cards.reviewDue', { n: due }) : t('cards.reviewAll')}
                </button>
              );
            })()}
            {nextStep?.kind === 'lesson' && (
              <button
                onClick={() => handleLessonClick(nextStep.lesson.id)}
                className="mt-4 w-full flex items-center justify-center gap-2 py-3.5 rounded-xl bg-blue-500 text-white text-sm font-semibold hover:bg-blue-600 active:scale-[0.98] shadow-sm transition-all min-w-0"
              >
                <Play className="h-4 w-4 fill-white flex-shrink-0" />
                {nextStep.start ? (
                  t('course.start')
                ) : (
                  <span className="truncate">
                    {t('course.continue')} <bdi>{nextStep.lesson.title}</bdi>
                  </span>
                )}
              </button>
            )}
            </>
          )}
        </Card>

        {/* Modules */}
        <div className="space-y-3">
          {modules.map((module, index) => {
            const expanded = expandedModules.has(module.id);
            const moduleCompleted = module.lessons.filter((l) => completedSet.has(l.id)).length;
            const moduleTotal = module.lessons.length;
            const isLocked = needsPurchase || closed || canJoin || locked.has(module.id);
            const quiz = quizStatus.get(module.id);

            return (
              <Card key={module.id} className="overflow-hidden">
                <button
                  onClick={() => toggleModule(module.id)}
                  className="w-full flex items-center gap-3 p-4 text-start"
                >
                  <div className={`h-10 w-10 rounded-xl flex items-center justify-center flex-shrink-0 ${isLocked ? 'bg-slate-100' : 'bg-blue-50'}`}>
                    {isLocked ? (
                      <Lock className="h-4 w-4 text-slate-400" />
                    ) : (
                      <span className="text-sm font-bold text-blue-500">{index + 1}</span>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 dir="auto" className={`font-semibold truncate text-left rtl:text-right ${isLocked ? 'text-slate-500' : 'text-slate-900'}`}>{module.title}</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {closed || canJoin
                        ? t('common.lessonsCount', { n: moduleTotal })
                        : needsPurchase
                        ? `${t('common.lessonsCount', { n: moduleTotal })} · ${t('buy.forBuyers')}`
                        : isLocked
                          ? t('course.moduleLocked')
                          : t('course.moduleProgress', { done: moduleCompleted, total: moduleTotal })}
                    </p>
                  </div>
                  <ChevronDown
                    className={`h-5 w-5 text-slate-400 transition-transform duration-200 ${
                      expanded ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {expanded && (
                  <div className="border-t border-slate-100">
                    {module.lessons.length === 0 ? (
                      <p className="px-4 py-3 text-sm text-slate-400">{t('course.noLessons')}</p>
                    ) : (
                      <div className="divide-y divide-slate-100">
                        {module.lessons.map((lesson, lIdx) => {
                          const state = getLessonState(lesson.id, completedSet, lastLessonId);
                          return (
                            <button
                              key={lesson.id}
                              onClick={() => handleLessonClick(lesson.id)}
                              disabled={isLocked}
                              className={`w-full flex items-center gap-3 px-4 py-3 text-start disabled:opacity-50 transition-colors ${
                                state === 'in_progress' && !isLocked
                                  ? 'bg-blue-50'
                                  : 'enabled:hover:bg-slate-50 enabled:active:bg-slate-100'
                              }`}
                            >
                              <div className="flex-shrink-0">
                                {isLocked ? (
                                  <div className="h-7 w-7 rounded-full bg-slate-100 flex items-center justify-center">
                                    <Lock className="h-3.5 w-3.5 text-slate-400" />
                                  </div>
                                ) : state === 'completed' ? (
                                  <div className="h-7 w-7 rounded-full bg-green-500 flex items-center justify-center">
                                    <Check className="h-4 w-4 text-white" strokeWidth={3} />
                                  </div>
                                ) : state === 'in_progress' ? (
                                  <div className="h-7 w-7 rounded-full border-2 border-blue-500 bg-blue-50 flex items-center justify-center">
                                    <div className="h-2.5 w-2.5 rounded-full bg-blue-500" />
                                  </div>
                                ) : (
                                  <div className="h-7 w-7 rounded-full border-2 border-slate-300 flex items-center justify-center">
                                    <span className="text-xs font-medium text-slate-400">{lIdx + 1}</span>
                                  </div>
                                )}
                              </div>
                              <div className="flex-1 min-w-0">
                                <p
                                  dir="auto"
                                  className={`text-sm font-medium truncate text-left rtl:text-right ${
                                    state === 'completed' ? 'text-slate-500' : state === 'in_progress' ? 'text-slate-900 font-semibold' : 'text-slate-800'
                                  }`}
                                >
                                  {lesson.title}
                                </p>
                                {lesson.media_type ? (
                                  <p className="flex items-center gap-1.5 text-xs text-slate-400 mt-0.5">
                                    <span>{t(mediaLabelKeys[lesson.media_type])}</span>
                                    {formatDuration(lesson.media_duration) && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <bdi>{formatDuration(lesson.media_duration)}</bdi>
                                      </>
                                    )}
                                  </p>
                                ) : lesson.description ? (
                                  <p dir="auto" className="text-xs text-slate-400 truncate mt-0.5 text-start">
                                    {lesson.description}
                                  </p>
                                ) : null}
                              </div>
                              <LessonThumb lesson={lesson} courseId={courseId} />
                              {state === 'in_progress' && !isLocked ? (
                                <span className="flex-shrink-0 text-xs font-semibold text-blue-600">{t('course.youAreHere')}</span>
                              ) : (
                                <ChevronDown className="h-4 w-4 text-slate-300 -rotate-90 rtl:rotate-90" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Module flashcards */}
                    {(cardStats.get(module.id)?.total ?? 0) > 0 && (
                      <button
                        onClick={() => onOpenFlashcards(courseId, module.id)}
                        disabled={isLocked}
                        className="w-full flex items-center gap-3 px-4 py-3 border-t border-slate-100 text-start bg-purple-50/40 enabled:hover:bg-purple-50 disabled:opacity-50 transition-colors"
                      >
                        <div className="h-7 w-7 rounded-full bg-purple-100 flex items-center justify-center flex-shrink-0">
                          <Layers className="h-3.5 w-3.5 text-purple-600" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-purple-700">{t('cards.title')}</p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {t('cards.moduleInfo', {
                              total: cardStats.get(module.id)!.total,
                              due: cardStats.get(module.id)!.due,
                              learned: cardStats.get(module.id)!.learned,
                            })}
                          </p>
                        </div>
                        {cardStats.get(module.id)!.due > 0 && !isLocked && (
                          <span className="min-w-[22px] h-[22px] px-1.5 rounded-full bg-purple-500 text-white text-[11px] font-bold flex items-center justify-center tabular-nums">
                            {cardStats.get(module.id)!.due}
                          </span>
                        )}
                      </button>
                    )}

                    {/* Module assignment */}
                    {(() => {
                      const a = assignments.get(module.id);
                      if (!a) return null;
                      const sub = mySubmissions.get(a.id);
                      return (
                        <button
                          onClick={() => onOpenAssignment(courseId, module.id)}
                          disabled={isLocked}
                          className="w-full flex items-center gap-3 px-4 py-3 border-t border-slate-100 text-start bg-emerald-50/60 enabled:hover:bg-emerald-50 disabled:opacity-50 transition-colors"
                        >
                          <div
                            className={`h-7 w-7 rounded-full flex items-center justify-center flex-shrink-0 ${
                              sub?.status === 'accepted' ? 'bg-green-500' : 'bg-emerald-100'
                            }`}
                          >
                            {sub?.status === 'accepted' ? (
                              <Check className="h-4 w-4 text-white" strokeWidth={3} />
                            ) : (
                              <NotebookPen className="h-3.5 w-3.5 text-emerald-700" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold text-emerald-800">{t('assign.title')}</p>
                            <p className="text-xs text-slate-500 mt-0.5">
                              {sub?.status === 'accepted'
                                ? t('assign.status.accepted')
                                : sub?.status === 'needs_revision'
                                  ? t('assign.status.revision')
                                  : sub?.status === 'submitted'
                                    ? t('assign.status.waiting')
                                    : a.required
                                      ? t('assign.row.required')
                                      : t('assign.row.optional')}
                            </p>
                          </div>
                          {sub?.status === 'needs_revision' && <span className="h-2.5 w-2.5 rounded-full bg-amber-500 flex-shrink-0" aria-hidden="true" />}
                          <ChevronDown className="h-4 w-4 text-slate-300 -rotate-90 rtl:rotate-90" />
                        </button>
                      );
                    })()}

                    {/* Module quiz */}
                    {hasQuiz(quiz) && (
                      <button
                        onClick={() => onOpenQuiz(courseId, module.id)}
                        disabled={isLocked}
                        className="w-full flex items-center gap-3 px-4 py-3 border-t border-slate-100 text-start bg-amber-50 enabled:hover:bg-amber-100 disabled:opacity-50 transition-colors"
                      >
                        <div className={`h-7 w-7 rounded-full flex items-center justify-center flex-shrink-0 ${quiz.passed ? 'bg-green-500' : 'bg-amber-100'}`}>
                          {quiz.passed ? (
                            <Check className="h-4 w-4 text-white" strokeWidth={3} />
                          ) : (
                            <ClipboardList className="h-3.5 w-3.5 text-amber-700" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-amber-800">{t('quiz.title')}</p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {quiz.passed
                              ? t('course.quizPassed', { score: quiz.best_score ?? 0, total: quiz.best_total ?? 0 })
                              : quiz.attempts > 0
                                ? t('course.quizRetry', { score: quiz.best_score ?? 0, total: quiz.best_total ?? 0 })
                                : t('course.quizInfo', { n: quiz.question_count, pass: quiz.pass_percent })}
                          </p>
                        </div>
                        <ChevronDown className="h-4 w-4 text-slate-300 -rotate-90 rtl:rotate-90" />
                      </button>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>

        {enrollment && (
          <div className="pt-2 text-center">
            <button
              onClick={handleLeave}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium text-red-500 hover:bg-red-50"
            >
              <LogOut className="h-4 w-4 rtl:rotate-180" /> {t('course.leave')}
            </button>
            {joinError && <p role="alert" className="mt-1 text-xs text-red-600">{joinError}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
