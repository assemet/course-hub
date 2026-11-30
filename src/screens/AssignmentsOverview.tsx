import { useCallback, useEffect, useMemo, useState } from 'react';
import { NotebookPen, ArrowRight } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { Card } from '@/components/Card';
import { LoadingScreen } from '@/components/Spinner';
import { ErrorState, EmptyState } from '@/components/StateViews';
import { useI18n } from '@/lib/i18n';
import { errorMessage } from '@/lib/errors';
import { fetchAssignmentOverview, type AssignmentOverview } from '@/lib/assignmentService';

/** Small count with a label; dimmed at zero so the eye goes to what needs work. */
function Count({ n, label, tone }: { n: number; label: string; tone: 'blue' | 'amber' | 'green' | 'slate' }) {
  const tones = {
    blue: 'bg-blue-500 text-white',
    amber: 'bg-amber-100 text-amber-800',
    green: 'bg-green-100 text-green-700',
    slate: 'bg-slate-100 text-slate-600',
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
        n > 0 ? tones[tone] : 'bg-slate-50 text-slate-400'
      }`}
    >
      <bdi className="tabular-nums">{n}</bdi> {label}
    </span>
  );
}

/**
 * Creator: every assignment of their courses with its counts. Opening one
 * shows its answers (AssignmentAnswers), so nothing loads until it's needed.
 */
export function AssignmentsOverview({
  onBack,
  onOpenAssignment,
}: {
  onBack: () => void;
  onOpenAssignment: (assignment: AssignmentOverview) => void;
}) {
  const { t, formatRelative } = useI18n();
  const [items, setItems] = useState<AssignmentOverview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyWaiting, setOnlyWaiting] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      const list = await fetchAssignmentOverview();
      setItems(list);
      // Many assignments: start with the ones that need the teacher.
      setOnlyWaiting((current) => current || (list.length > 6 && list.some((a) => a.waiting > 0)));
    } catch (err) {
      setError(errorMessage(err, t('review.loadFailed')));
    }
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  const totalWaiting = (items ?? []).reduce((n, a) => n + a.waiting, 0);
  const groups = useMemo(() => {
    const visible = (items ?? []).filter((a) => !onlyWaiting || a.waiting > 0);
    const byCourse = new Map<string, { title: string; waiting: number; items: AssignmentOverview[] }>();
    for (const a of visible) {
      const g = byCourse.get(a.course_id) ?? { title: a.course_title, waiting: 0, items: [] };
      g.items.push(a);
      g.waiting += a.waiting;
      byCourse.set(a.course_id, g);
    }
    // Courses with the most waiting answers first.
    return [...byCourse.entries()].sort((x, y) => y[1].waiting - x[1].waiting);
  }, [items, onlyWaiting]);

  return (
    <div className="min-h-screen bg-slate-50">
      <AppHeader title={t('review.title')} onBack={onBack} />
      {error ? (
        <ErrorState message={error} onRetry={load} />
      ) : items === null ? (
        <LoadingScreen />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<NotebookPen className="h-8 w-8 text-emerald-500" />}
          title={t('review.noAssignments.title')}
          description={t('review.noAssignments.desc')}
        />
      ) : (
        <div className="px-4 py-4 space-y-4 pb-24">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-slate-600">
              {totalWaiting > 0 ? t('review.count', { n: totalWaiting }) : t('review.none')}
            </p>
            <button
              type="button"
              role="switch"
              aria-checked={onlyWaiting}
              onClick={() => setOnlyWaiting((v) => !v)}
              className={`flex-shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                onlyWaiting ? 'bg-blue-500 text-white' : 'bg-surface text-slate-600 ring-1 ring-slate-200'
              }`}
            >
              {t('review.onlyWaiting')}
            </button>
          </div>

          {groups.length === 0 && (
            <Card className="p-6 text-center text-sm text-slate-500">{t('review.empty.title')}</Card>
          )}

          {groups.map(([courseId, group]) => (
            <section key={courseId} aria-label={group.title}>
              <h2 dir="auto" className="px-1 mb-2 text-xs font-bold text-slate-500 truncate text-start">
                {group.title}
              </h2>
              <div className="space-y-2">
                {group.items.map((a) => (
                  <Card key={a.assignment_id} className="p-3.5" onClick={() => onOpenAssignment(a)}>
                    <div className="flex items-start gap-3">
                      <div className="relative h-10 w-10 rounded-xl bg-emerald-50 flex items-center justify-center flex-shrink-0">
                        <NotebookPen className="h-5 w-5 text-emerald-600" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p dir="auto" className="text-sm font-semibold text-slate-900 truncate text-start">
                          {a.module_title}
                        </p>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          <Count n={a.waiting} label={t('review.c.waiting')} tone="blue" />
                          <Count n={a.needs_revision} label={t('review.c.revision')} tone="amber" />
                          <Count n={a.accepted} label={t('review.c.accepted')} tone="green" />
                          <Count n={a.not_submitted} label={t('review.c.missing')} tone="slate" />
                        </div>
                        {a.oldest_waiting_at && (
                          <p className="mt-1.5 text-[11px] text-slate-400">
                            {t('review.oldest', { time: formatRelative(a.oldest_waiting_at) })}
                          </p>
                        )}
                      </div>
                      <ArrowRight className="h-4 w-4 mt-3 text-slate-300 flex-shrink-0 rtl:rotate-180" />
                    </div>
                  </Card>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
