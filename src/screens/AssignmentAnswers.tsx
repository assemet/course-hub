import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Search, ChevronDown, ChevronLeft, ChevronRight, X, Mic, Image as ImageIcon, FileText, Film, PenLine, CheckCircle2,
} from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { Card } from '@/components/Card';
import { Spinner } from '@/components/Spinner';
import { ErrorState } from '@/components/StateViews';
import { AttachmentView } from '@/components/AttachmentView';
import { useI18n, type TKey } from '@/lib/i18n';
import { errorMessage } from '@/lib/errors';
import { hapticFeedback } from '@/lib/telegram';
import {
  ANSWERS_PAGE, FEEDBACK_MAX, fetchAssignmentAnswers, reviewSubmission,
  type AnswerFilter, type AnswerRow, type AssignmentOverview, type MissingAnswer,
} from '@/lib/assignmentService';

const TABS: Array<{ key: AnswerFilter; label: TKey; count: keyof AssignmentOverview }> = [
  { key: 'submitted', label: 'review.c.waiting', count: 'waiting' },
  { key: 'needs_revision', label: 'review.c.revision', count: 'needs_revision' },
  { key: 'accepted', label: 'review.c.accepted', count: 'accepted' },
  { key: 'not_submitted', label: 'review.c.missing', count: 'not_submitted' },
];

type Counts = Pick<AssignmentOverview, 'waiting' | 'needs_revision' | 'accepted' | 'not_submitted'>;
const COUNT_OF: Record<AnswerRow['status'], keyof Counts> = {
  submitted: 'waiting',
  needs_revision: 'needs_revision',
  accepted: 'accepted',
};

function KindIcon({ row }: { row: AnswerRow }) {
  const Icon = !row.media_type ? PenLine : row.media_type === 'audio' ? Mic : row.media_type === 'image' ? ImageIcon : row.media_type === 'video' ? Film : FileText;
  return <Icon className="h-3.5 w-3.5 text-slate-400 flex-shrink-0" aria-hidden="true" />;
}

/** Full-screen review of one answer, with previous/next through the current list. */
function AnswerReviewer({
  rows,
  total,
  hasMore,
  index,
  onIndex,
  onClose,
  onReviewed,
}: {
  rows: AnswerRow[];
  /** Answers in this list on the server, including pages not loaded yet. */
  total: number;
  hasMore: boolean;
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  onReviewed: (row: AnswerRow, status: 'accepted' | 'needs_revision', feedback: string) => void;
}) {
  const { t, formatRelative } = useI18n();
  const row = rows[index];
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);

  // New answer on screen: fresh form, scrolled to the top.
  useEffect(() => {
    setFeedback(row && row.status !== 'submitted' ? row.feedback ?? '' : '');
    setError(null);
    top.current?.scrollTo({ top: 0 });
  }, [row]);

  if (!row) return null;

  const review = async (status: 'accepted' | 'needs_revision') => {
    if (status === 'needs_revision' && !feedback.trim()) return setError(t('review.err.feedback'));
    try {
      setBusy(true);
      setError(null);
      await reviewSubmission(row.id, status, feedback);
      hapticFeedback('success');
      onReviewed(row, status, feedback.trim());
    } catch (err) {
      setError(errorMessage(err, t('review.err.failed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={top} className="fixed inset-0 z-50 bg-slate-50 overflow-y-auto" role="dialog" aria-modal="true" aria-label={t('review.title')}>
      <div className="max-w-lg mx-auto">
        <header className="sticky top-0 z-10 bg-surface/90 backdrop-blur-md border-b border-slate-200/60 flex items-center gap-2 px-3 h-14">
          <button onClick={onClose} aria-label={t('common.close')} className="h-9 w-9 rounded-xl flex items-center justify-center hover:bg-slate-100">
            <X className="h-5 w-5 text-slate-600" />
          </button>
          <p className="flex-1 text-center text-sm font-semibold text-slate-700 tabular-nums">
            {t('review.position', { i: index + 1, n: Math.max(total, rows.length) })}
          </p>
          <button
            onClick={() => onIndex(index - 1)}
            disabled={index === 0}
            aria-label={t('review.prev')}
            className="h-9 w-9 rounded-xl flex items-center justify-center hover:bg-slate-100 disabled:opacity-30"
          >
            <ChevronRight className="h-5 w-5 text-slate-600 ltr:rotate-180" />
          </button>
          <button
            onClick={() => onIndex(index + 1)}
            disabled={index >= rows.length - 1 && !hasMore}
            aria-label={t('review.next')}
            className="h-9 w-9 rounded-xl flex items-center justify-center hover:bg-slate-100 disabled:opacity-30"
          >
            <ChevronLeft className="h-5 w-5 text-slate-600 ltr:rotate-180" />
          </button>
        </header>

        <div className="px-4 py-5 space-y-4 pb-24">
          <Card className="p-4 space-y-3">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center text-sm font-bold flex-shrink-0">
                {Array.from(row.student_name || '?')[0]}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-slate-900 truncate">{row.student_name}</p>
                <p className="text-xs text-slate-500">
                  {formatRelative(row.submitted_at)}
                  {row.attempts > 1 && <> · {t('review.attempt', { n: row.attempts })}</>}
                </p>
              </div>
            </div>
            {row.body && <p dir="auto" className="text-[15px] leading-relaxed text-slate-800 whitespace-pre-wrap text-start">{row.body}</p>}
            {row.media_type && (
              <AttachmentView source={{ submissionId: row.id }} file={row} version={row.submitted_at} speedControl />
            )}
          </Card>

          {row.status !== 'submitted' && (
            <div className={`rounded-xl px-3 py-2.5 text-sm ${row.status === 'accepted' ? 'bg-green-50 text-green-800' : 'bg-amber-50 text-amber-800'}`}>
              <p className="font-semibold">{row.status === 'accepted' ? t('review.wasAccepted') : t('review.wasRevision')}</p>
              <p className="text-xs mt-0.5 opacity-80">{t('review.changeHint')}</p>
            </div>
          )}

          <Card className="p-4 space-y-3">
            <textarea
              value={feedback}
              onChange={(e) => {
                setFeedback(e.target.value.slice(0, FEEDBACK_MAX));
                setError(null);
              }}
              placeholder={t('review.feedbackPh')}
              aria-label={t('review.feedbackPh')}
              dir="auto"
              rows={3}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-surface text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none"
            />
            {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => review('needs_revision')}
                disabled={busy}
                className="flex items-center justify-center gap-1.5 py-3 rounded-xl bg-amber-50 text-amber-800 text-sm font-semibold disabled:opacity-50"
              >
                <PenLine className="h-4 w-4" /> {t('review.needsRevision')}
              </button>
              <button
                onClick={() => review('accepted')}
                disabled={busy}
                className="flex items-center justify-center gap-1.5 py-3 rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" /> {t('review.accept')}
              </button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Creator: one assignment's answers by status, with search and paging. */
export function AssignmentAnswers({ assignment, onBack }: { assignment: AssignmentOverview; onBack: () => void }) {
  const { t, formatRelative } = useI18n();
  const [filter, setFilter] = useState<AnswerFilter>(assignment.waiting > 0 ? 'submitted' : 'needs_revision');
  const [counts, setCounts] = useState<Counts>({
    waiting: assignment.waiting,
    needs_revision: assignment.needs_revision,
    accepted: assignment.accepted,
    not_submitted: assignment.not_submitted,
  });
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<Array<AnswerRow | MissingAnswer> | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showInstructions, setShowInstructions] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  // Search as the creator types, without a request per key.
  useEffect(() => {
    const id = setTimeout(() => setQuery(search), 300);
    return () => clearTimeout(id);
  }, [search]);

  const load = useCallback(async () => {
    try {
      setError(null);
      setRows(null);
      const page = await fetchAssignmentAnswers(assignment.assignment_id, filter, query, 0);
      setRows(page);
      setHasMore(page.length === ANSWERS_PAGE);
    } catch (err) {
      setError(errorMessage(err, t('review.loadFailed')));
    }
  }, [assignment.assignment_id, filter, query, t]);

  useEffect(() => {
    load();
  }, [load]);

  const loadMore = async (from = rows): Promise<number> => {
    if (!from || loadingMore) return 0;
    try {
      setLoadingMore(true);
      const page = await fetchAssignmentAnswers(assignment.assignment_id, filter, query, from.length);
      setRows([...from, ...page]);
      setHasMore(page.length === ANSWERS_PAGE);
      return page.length;
    } catch (err) {
      setError(errorMessage(err, t('review.loadFailed')));
      return 0;
    } finally {
      setLoadingMore(false);
    }
  };

  const answers = filter === 'not_submitted' ? [] : ((rows ?? []) as AnswerRow[]);
  const tabCount = counts[TABS.find((tab) => tab.key === filter)!.count as keyof Counts];
  // With a search the server count covers everyone, so count what was found instead.
  const total = query ? answers.length : tabCount;

  /** Move through the list, fetching the next page when the end of the loaded part is reached. */
  const goTo = async (i: number, list: AnswerRow[] = answers, clamp = false) => {
    if (i < 0) return;
    if (i < list.length) return setOpen(i);
    if (hasMore && (await loadMore(list)) > 0) return setOpen(i);
    // Past the end: stay on the last answer left, or close when none is.
    setOpen(clamp && list.length ? list.length - 1 : null);
  };

  const handleReviewed = (row: AnswerRow, status: 'accepted' | 'needs_revision', feedback: string) => {
    if (status !== row.status) {
      setCounts((c) => ({ ...c, [COUNT_OF[row.status]]: c[COUNT_OF[row.status]] - 1, [COUNT_OF[status]]: c[COUNT_OF[status]] + 1 }));
    }
    if (status === filter) {
      // Stays in this list: update it and move on.
      const updated = answers.map((r) => (r.id === row.id ? { ...r, status, feedback: feedback || null } : r));
      setRows(updated);
      if (open !== null) goTo(open + 1, updated);
    } else {
      // Leaves this list: the next answer slides into the same position.
      const remaining = answers.filter((r) => r.id !== row.id);
      setRows(remaining);
      if (open !== null) goTo(open, remaining, true);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <AppHeader title={assignment.module_title} onBack={onBack} />
      <div className="px-4 pt-4 space-y-3">
        <p dir="auto" className="text-xs text-slate-500 truncate text-start">{assignment.course_title}</p>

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
          <p dir="auto" className="rounded-xl bg-surface px-3 py-2.5 text-sm text-slate-700 whitespace-pre-wrap text-start ring-1 ring-slate-200/70">
            {assignment.instructions}
          </p>
        )}

        <div className="grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1" role="tablist">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              role="tab"
              aria-selected={filter === tab.key}
              onClick={() => {
                if (tab.key === filter) return;
                setRows(null);
                setFilter(tab.key);
              }}
              className={`py-1.5 rounded-lg text-[11px] font-semibold leading-tight transition-colors ${
                filter === tab.key ? 'bg-surface text-slate-900 shadow-sm' : 'text-slate-500'
              }`}
            >
              <span className="block text-sm font-bold tabular-nums">{counts[tab.count as keyof Counts]}</span>
              {t(tab.label)}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('review.searchPh')}
            aria-label={t('review.searchPh')}
            dir="auto"
            className="w-full ps-9 pe-3 py-2.5 rounded-xl border border-slate-200 bg-surface text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      <div className="px-4 py-3 pb-24">
        {error ? (
          <ErrorState message={error} onRetry={load} />
        ) : rows === null ? (
          <div className="py-10 flex justify-center">
            <Spinner />
          </div>
        ) : rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-500">
            {query ? t('review.noMatch') : filter === 'submitted' ? t('review.empty.title') : t('review.emptyTab')}
          </p>
        ) : (
          <Card className="divide-y divide-slate-100 overflow-hidden">
            {filter === 'not_submitted'
              ? (rows as MissingAnswer[]).map((m) => (
                  <div key={m.user_id} className="flex items-center gap-3 px-4 py-3">
                    <div className="h-8 w-8 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center text-xs font-bold flex-shrink-0">
                      {Array.from(m.student_name || '?')[0]}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-800 truncate">{m.student_name}</p>
                      <p className="text-xs text-slate-400">
                        {m.last_activity_at ? t('review.lastActive', { time: formatRelative(m.last_activity_at) }) : t('review.neverActive')}
                      </p>
                    </div>
                  </div>
                ))
              : answers.map((r, i) => (
                  <button
                    key={r.id}
                    onClick={() => setOpen(i)}
                    className="w-full flex items-center gap-3 px-4 py-3 text-start hover:bg-slate-50 active:bg-slate-100"
                  >
                    <div className="h-8 w-8 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center text-xs font-bold flex-shrink-0">
                      {Array.from(r.student_name || '?')[0]}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                        <span className="truncate">{r.student_name}</span>
                        {r.attempts > 1 && (
                          <span className="rounded-full bg-amber-100 px-1.5 text-[10px] font-bold text-amber-700 flex-shrink-0">
                            {t('review.attempt', { n: r.attempts })}
                          </span>
                        )}
                      </p>
                      <p className="flex items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                        <KindIcon row={r} />
                        <span dir="auto" className="truncate">
                          {r.body || t(r.media_type === 'audio' ? 'attach.kind.audio' : r.media_type === 'image' ? 'attach.kind.image' : r.media_type === 'video' ? 'attach.kind.video' : 'attach.kind.file')}
                        </span>
                      </p>
                    </div>
                    <span className="text-[11px] text-slate-400 flex-shrink-0">{formatRelative(r.reviewed_at && filter !== 'submitted' ? r.reviewed_at : r.submitted_at)}</span>
                  </button>
                ))}
          </Card>
        )}

        {rows && hasMore && (
          <button
            onClick={() => loadMore()}
            disabled={loadingMore}
            className="mt-3 w-full py-2.5 rounded-xl bg-surface text-sm font-semibold text-blue-600 ring-1 ring-slate-200 disabled:opacity-50"
          >
            {loadingMore ? t('common.loading') : t('review.loadMore')}
          </button>
        )}
      </div>

      {open !== null && answers[open] && (
        <AnswerReviewer
          rows={answers}
          total={total}
          hasMore={hasMore}
          index={open}
          onIndex={(i) => goTo(i)}
          onClose={() => setOpen(null)}
          onReviewed={handleReviewed}
        />
      )}
    </div>
  );
}
