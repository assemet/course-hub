import { useEffect, useState } from 'react';
import { Archive, ArchiveRestore, Trash2, AlertTriangle } from 'lucide-react';
import { Card } from '@/components/Card';
import { useI18n } from '@/lib/i18n';
import { errorMessage } from '@/lib/errors';
import { hapticFeedback } from '@/lib/telegram';
import { describeError, refreshPlanUsage } from '@/lib/planService';
import {
  CourseHasStudentsError, countEnrollmentsForCourse, deleteCourse, setCourseArchived,
} from '@/lib/courseService';
import type { Course } from '@/lib/types';

/**
 * Course editor: archive / restore and delete. A course with students can
 * only be archived, so nobody loses a course, certificate or purchase.
 */
export function CourseManageCard({
  course,
  onArchivedChange,
  onDeleted,
}: {
  course: Course;
  onArchivedChange: (archivedAt: string | null) => void;
  onDeleted: () => void;
}) {
  const { t, formatDate } = useI18n();
  const [students, setStudents] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    countEnrollmentsForCourse(course.id)
      .then(setStudents)
      .catch(() => setStudents(null));
  }, [course.id]);

  const archived = !!course.archived_at;
  const hasStudents = (students ?? 0) > 0;
  const titleMatches = typed.trim() === course.title.trim();

  const toggleArchive = async () => {
    if (!archived && !confirm(t('manage.archiveConfirm'))) return;
    try {
      setBusy(true);
      setError(null);
      onArchivedChange(await setCourseArchived(course.id, !archived));
      refreshPlanUsage();
      hapticFeedback('success');
    } catch (err) {
      setError(describeError(err, t, t('manage.err.archive')));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    try {
      setBusy(true);
      setError(null);
      await deleteCourse(course.id);
      refreshPlanUsage();
      hapticFeedback('success');
      onDeleted();
    } catch (err) {
      if (err instanceof CourseHasStudentsError) {
        setStudents(err.students);
        setConfirming(false);
      } else {
        setError(errorMessage(err, t('manage.err.delete')));
      }
      setBusy(false);
    }
  };

  return (
    <Card className="p-4 space-y-4">
      <p className="text-sm font-semibold text-slate-900">{t('manage.title')}</p>

      {/* Archive */}
      {archived ? (
        <div className="rounded-xl bg-amber-50 p-3">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-900">
            <Archive className="h-4 w-4" /> {t('manage.archivedOn', { date: formatDate(course.archived_at!) })}
          </p>
          <p className="text-xs text-amber-800/80 mt-1">{t('manage.archivedDesc')}</p>
          <button
            onClick={toggleArchive}
            disabled={busy}
            className="mt-3 flex items-center gap-1.5 px-3 py-2 rounded-lg bg-surface text-sm font-semibold text-amber-900 ring-1 ring-amber-200 disabled:opacity-50"
          >
            <ArchiveRestore className="h-4 w-4" /> {t('manage.restore')}
          </button>
        </div>
      ) : (
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-slate-100 flex items-center justify-center flex-shrink-0">
            <Archive className="h-5 w-5 text-slate-500" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-slate-800">{t('manage.archive')}</p>
            <p className="text-xs text-slate-500 mt-0.5">{t('manage.archiveDesc')}</p>
          </div>
          <button
            onClick={toggleArchive}
            disabled={busy}
            className="px-3 py-2 rounded-lg bg-slate-100 text-sm font-semibold text-slate-700 flex-shrink-0 disabled:opacity-50"
          >
            {t('manage.archiveBtn')}
          </button>
        </div>
      )}

      <div className="border-t border-slate-100" />

      {/* Delete */}
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-xl bg-red-50 flex items-center justify-center flex-shrink-0">
          <Trash2 className="h-5 w-5 text-red-500" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-slate-800">{t('manage.delete')}</p>
          <p className="text-xs text-slate-500 mt-0.5">
            {hasStudents ? t('manage.deleteBlocked', { n: students ?? 0 }) : t('manage.deleteDesc')}
          </p>
        </div>
        {!confirming && (
          <button
            onClick={() => {
              setTyped('');
              setConfirming(true);
            }}
            disabled={busy || hasStudents || students === null}
            className="px-3 py-2 rounded-lg bg-red-50 text-sm font-semibold text-red-600 flex-shrink-0 disabled:opacity-40"
          >
            {t('manage.deleteBtn')}
          </button>
        )}
      </div>

      {hasStudents && !archived && (
        <p className="flex items-start gap-1.5 text-xs text-slate-500">
          <AlertTriangle className="h-3.5 w-3.5 text-amber-500 flex-shrink-0 mt-px" /> {t('manage.archiveInstead')}
        </p>
      )}

      {confirming && !hasStudents && (
        <div className="rounded-xl border border-red-200 bg-red-50/50 p-3 space-y-2.5">
          <p className="text-sm text-red-800">{t('manage.deleteWarn')}</p>
          <label htmlFor="delete-course-title" className="block text-xs font-medium text-slate-600">
            {t('manage.typeTitle')} <bdi className="font-bold text-slate-900">{course.title}</bdi>
          </label>
          <input
            id="delete-course-title"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            dir="auto"
            autoComplete="off"
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-surface text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-red-400"
          />
          <div className="flex gap-2">
            <button
              onClick={remove}
              disabled={!titleMatches || busy}
              className="flex-1 py-2.5 rounded-xl bg-red-600 text-white text-sm font-semibold disabled:opacity-40"
            >
              {busy ? t('manage.deleting') : t('manage.deleteForever')}
            </button>
            <button
              onClick={() => setConfirming(false)}
              disabled={busy}
              className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-600 text-sm font-medium"
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </Card>
  );
}
