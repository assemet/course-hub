import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, PenLine, NotebookPen, ChevronDown } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { Card } from '@/components/Card';
import { LoadingScreen } from '@/components/Spinner';
import { ErrorState, EmptyState } from '@/components/StateViews';
import { AttachmentView } from '@/components/AttachmentView';
import { useI18n } from '@/lib/i18n';
import { errorMessage } from '@/lib/errors';
import { hapticFeedback } from '@/lib/telegram';
import { FEEDBACK_MAX, fetchReviewQueue, reviewSubmission, type ReviewItem } from '@/lib/assignmentService';

/** One answer with the teacher's review form. */
function ReviewCard({ item, onReviewed }: { item: ReviewItem; onReviewed: (id: string, status: ReviewItem['status'], feedback: string) => void }) {
  const { t, formatRelative } = useI18n();
  const [feedback, setFeedback] = useState(item.status === 'submitted' ? '' : item.feedback ?? '');
  const [busy, setBusy] = useState<'accepted' | 'needs_revision' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showInstructions, setShowInstructions] = useState(false);
  const waiting = item.status === 'submitted';

  const review = async (status: 'accepted' | 'needs_revision') => {
    if (status === 'needs_revision' && !feedback.trim()) return setError(t('review.err.feedback'));
    try {
      setBusy(status);
      setError(null);
      await reviewSubmission(item.id, status, feedback);
      hapticFeedback('success');
      onReviewed(item.id, status, feedback.trim());
    } catch (err) {
      setError(errorMessage(err, t('review.err.failed')));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="p-4 space-y-3">
      <div className="flex items-start gap-3">
        <div className="h-9 w-9 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center text-sm font-bold flex-shrink-0">
          {Array.from(item.student_name || '?')[0]}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-slate-900 truncate">
            {item.student_name}
            {item.attempts > 1 && (
              <span className="ms-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-700">
                {t('review.attempt', { n: item.attempts })}
              </span>
            )}
          </p>
          <p dir="auto" className="text-xs text-slate-500 truncate text-start">
            {item.course_title} · {item.module_title}
          </p>
        </div>
        <span className="text-[11px] text-slate-400 flex-shrink-0">{formatRelative(item.submitted_at)}</span>
      </div>

      <button
        type="button"
        onClick={() => setShowInstructions((s) => !s)}
        className="flex items-center gap-1 text-xs font-semibold text-slate-500"
        aria-expanded={showInstructions}
      >
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showInstructions ? 'rotate-180' : ''}`} />
        {t('review.instructions')}
      </button>
      {showInstructions && (
        <p dir="auto" className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 whitespace-pre-wrap text-start">
          {item.instructions}
        </p>
      )}

      {item.body && <p dir="auto" className="text-sm text-slate-800 whitespace-pre-wrap text-start">{item.body}</p>}
      {item.media_type && <AttachmentView source={{ submissionId: item.id }} file={item} version={item.submitted_at} />}

      {waiting ? (
        <>
          <textarea
            value={feedback}
            onChange={(e) => {
              setFeedback(e.target.value.slice(0, FEEDBACK_MAX));
              setError(null);
            }}
            placeholder={t('review.feedbackPh')}
            aria-label={t('review.feedbackPh')}
            dir="auto"
            rows={2}
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none"
          />
          {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => review('needs_revision')}
              disabled={busy !== null}
              className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-amber-50 text-amber-800 text-sm font-semibold disabled:opacity-50"
            >
              <PenLine className="h-4 w-4" /> {t('review.needsRevision')}
            </button>
            <button
              onClick={() => review('accepted')}
              disabled={busy !== null}
              className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" /> {t('review.accept')}
            </button>
          </div>
        </>
      ) : (
        <div
          className={`rounded-xl px-3 py-2.5 text-sm ${
            item.status === 'accepted' ? 'bg-green-50 text-green-800' : 'bg-amber-50 text-amber-800'
          }`}
        >
          <p className="font-semibold">{item.status === 'accepted' ? t('review.wasAccepted') : t('review.wasRevision')}</p>
          {item.feedback && <p dir="auto" className="mt-1 text-start whitespace-pre-wrap">{item.feedback}</p>}
        </div>
      )}
    </Card>
  );
}

/** Creator: answers waiting for review across all courses, and past reviews. */
export function SubmissionsInbox({ onBack }: { onBack: () => void }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'submitted' | 'all'>('submitted');
  const [items, setItems] = useState<ReviewItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      setItems(null);
      setItems(await fetchReviewQueue(tab));
    } catch (err) {
      setError(errorMessage(err, t('review.loadFailed')));
    }
  }, [tab, t]);

  useEffect(() => {
    load();
  }, [load]);

  const handleReviewed = (id: string, status: ReviewItem['status'], feedback: string) => {
    setItems((list) =>
      tab === 'submitted'
        ? (list ?? []).filter((i) => i.id !== id)
        : (list ?? []).map((i) => (i.id === id ? { ...i, status, feedback: feedback || null } : i))
    );
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <AppHeader title={t('review.title')} onBack={onBack} />
      <div className="px-4 pt-4">
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1" role="tablist">
          {(['submitted', 'all'] as const).map((k) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={`py-2 rounded-lg text-xs font-semibold transition-colors ${tab === k ? 'bg-surface text-slate-900 shadow-sm' : 'text-slate-500'}`}
            >
              {k === 'submitted' ? t('review.tab.waiting') : t('review.tab.all')}
            </button>
          ))}
        </div>
      </div>
      <div className="px-4 py-4 space-y-3 pb-24">
        {error ? (
          <ErrorState message={error} onRetry={load} />
        ) : items === null ? (
          <LoadingScreen />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<NotebookPen className="h-8 w-8 text-emerald-500" />}
            title={tab === 'submitted' ? t('review.empty.title') : t('review.emptyAll.title')}
            description={t('review.empty.desc')}
          />
        ) : (
          items.map((item) => <ReviewCard key={item.id} item={item} onReviewed={handleReviewed} />)
        )}
      </div>
    </div>
  );
}
