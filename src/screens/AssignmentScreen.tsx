import { useCallback, useEffect, useState } from 'react';
import {
  NotebookPen, CheckCircle2, Clock, PenLine, RefreshCw, MessageCircle, Mic, Image as ImageIcon, FileText, Film, Check,
} from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { Card } from '@/components/Card';
import { LoadingScreen } from '@/components/Spinner';
import { ErrorState } from '@/components/StateViews';
import { AttachmentView } from '@/components/AttachmentView';
import { MediaThumb } from '@/components/MediaThumb';
import { useI18n, type TKey } from '@/lib/i18n';
import { useUser } from '@/hooks/useUser';
import { errorMessage } from '@/lib/errors';
import { supabase } from '@/lib/supabase';
import { hapticFeedback, openTelegramLink } from '@/lib/telegram';
import { buildBotChatLink } from '@/lib/deepLink';
import { formatDuration } from '@/lib/mediaService';
import {
  ANSWER_MAX, fetchCourseAssignments, fetchMySubmissions, fetchMyUploads, submitAssignment,
  type Assignment, type StudentUpload, type Submission, type SubmitError,
} from '@/lib/assignmentService';

const SUBMIT_ERRORS: Record<SubmitError, TKey> = {
  empty: 'assign.err.empty',
  already_accepted: 'assign.err.accepted',
  too_many: 'assign.err.tooMany',
  not_enrolled: 'assign.err.notEnrolled',
  failed: 'assign.err.failed',
};

function UploadIcon({ type }: { type: string | null }) {
  const Icon = type === 'audio' ? Mic : type === 'image' ? ImageIcon : type === 'video' ? Film : FileText;
  return <Icon className="h-5 w-5 text-slate-500" />;
}

/** Student: a module's assignment, its status and feedback, and the answer form. */
export function AssignmentScreen({
  courseId,
  moduleId,
  onBack,
}: {
  courseId: string;
  moduleId: string;
  onBack: () => void;
}) {
  const { t, formatRelative } = useI18n();
  const { user } = useUser();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [moduleTitle, setModuleTitle] = useState('');
  const [assignment, setAssignment] = useState<Assignment | null>(null);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [uploads, setUploads] = useState<StudentUpload[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState('');
  const [uploadId, setUploadId] = useState<string | null>(null);
  // Editing an answer that has a file: keep it unless another one is chosen.
  const [keepFile, setKeepFile] = useState(false);
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadUploads = useCallback(async () => {
    setRefreshing(true);
    try {
      setUploads(await fetchMyUploads());
    } catch {
      setUploads([]);
    } finally {
      setRefreshing(false);
    }
  }, []);

  const load = useCallback(async () => {
    if (!user) return;
    try {
      setLoading(true);
      setError(null);
      const [assignments, mine, mod] = await Promise.all([
        fetchCourseAssignments(courseId),
        fetchMySubmissions(courseId, user.id),
        supabase.from('modules').select('title').eq('id', moduleId).maybeSingle(),
      ]);
      const a = assignments.get(moduleId) ?? null;
      setAssignment(a);
      setModuleTitle((mod.data as { title?: string } | null)?.title ?? '');
      const s = a ? mine.get(a.id) ?? null : null;
      setSubmission(s);
      setEditing(!s);
      setBody(s?.body ?? '');
      setUploadId(null);
      setKeepFile(!!s?.media_type);
    } catch (err) {
      setError(errorMessage(err, t('assign.loadFailed')));
    } finally {
      setLoading(false);
    }
  }, [user, courseId, moduleId, t]);

  useEffect(() => {
    load();
    loadUploads();
  }, [load, loadUploads]);

  const handleSubmit = async () => {
    if (!assignment) return;
    if (!body.trim() && !uploadId && !keepFile) return setFormError(t('assign.err.empty'));
    setSending(true);
    setFormError(null);
    const result = await submitAssignment(assignment.id, body, uploadId, keepFile && !uploadId);
    setSending(false);
    if (!result.ok) {
      hapticFeedback('error');
      return setFormError(t(SUBMIT_ERRORS[result.error]));
    }
    hapticFeedback('success');
    await load();
  };

  if (loading) return <LoadingScreen />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  const status = submission?.status;
  const canEdit = status !== 'accepted';
  const hasOldFile = !!submission?.media_type;

  return (
    <div className="min-h-screen bg-slate-50">
      <AppHeader title={t('assign.title')} onBack={onBack} />
      <div className="px-4 py-5 space-y-4 pb-24">
        {!assignment ? (
          <Card className="p-6 text-center text-sm text-slate-500">{t('assign.none')}</Card>
        ) : (
          <>
            <Card className="p-5">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-emerald-50 flex items-center justify-center flex-shrink-0">
                  <NotebookPen className="h-5 w-5 text-emerald-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <p dir="auto" className="text-sm font-bold text-slate-900 truncate text-start">{moduleTitle}</p>
                  <p className="text-xs text-slate-500">{assignment.required ? t('assign.requiredHint') : t('assign.optionalHint')}</p>
                </div>
              </div>
              <p dir="auto" className="mt-4 text-sm text-slate-800 leading-relaxed whitespace-pre-wrap text-start">
                {assignment.instructions}
              </p>
            </Card>

            {submission && (
              <Card className="p-4 space-y-3">
                <div
                  className={`flex items-center gap-2 rounded-xl px-3 py-2.5 text-sm font-semibold ${
                    status === 'accepted'
                      ? 'bg-green-50 text-green-700'
                      : status === 'needs_revision'
                        ? 'bg-amber-50 text-amber-800'
                        : 'bg-blue-50 text-blue-700'
                  }`}
                >
                  {status === 'accepted' ? (
                    <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
                  ) : status === 'needs_revision' ? (
                    <PenLine className="h-4 w-4 flex-shrink-0" />
                  ) : (
                    <Clock className="h-4 w-4 flex-shrink-0" />
                  )}
                  <span className="flex-1">
                    {status === 'accepted'
                      ? t('assign.status.accepted')
                      : status === 'needs_revision'
                        ? t('assign.status.revision')
                        : t('assign.status.waiting')}
                  </span>
                  <span className="text-[11px] font-normal opacity-75">
                    {formatRelative(submission.reviewed_at && status !== 'submitted' ? submission.reviewed_at : submission.submitted_at)}
                  </span>
                </div>

                {submission.feedback && (
                  <div className="rounded-xl bg-slate-50 px-3 py-2.5">
                    <p className="text-xs font-semibold text-slate-500">
                      {status === 'submitted' ? t('assign.previousFeedback') : t('assign.feedback')}
                    </p>
                    <p dir="auto" className="mt-1 text-sm text-slate-800 whitespace-pre-wrap text-start">{submission.feedback}</p>
                  </div>
                )}

                <div>
                  <p className="text-xs font-semibold text-slate-500 mb-1.5">{t('assign.yourAnswer')}</p>
                  {submission.body && (
                    <p dir="auto" className="text-sm text-slate-800 whitespace-pre-wrap text-start mb-2">{submission.body}</p>
                  )}
                  {submission.media_type && (
                    <AttachmentView source={{ submissionId: submission.id }} file={submission} version={submission.submitted_at} />
                  )}
                </div>

                {canEdit && !editing && (
                  <button
                    onClick={() => {
                      setEditing(true);
                      setBody(submission.body ?? '');
                      setUploadId(null);
                      setKeepFile(hasOldFile);
                    }}
                    className="w-full py-2.5 rounded-xl bg-slate-100 text-slate-700 text-sm font-semibold"
                  >
                    {status === 'needs_revision' ? t('assign.resubmit') : t('assign.edit')}
                  </button>
                )}
              </Card>
            )}

            {canEdit && editing && (
              <Card className="p-4 space-y-4">
                <div>
                  <label htmlFor="assign-body" className="text-sm font-medium text-slate-700 block mb-1.5">
                    {t('assign.textLabel')}
                  </label>
                  <textarea
                    id="assign-body"
                    value={body}
                    onChange={(e) => {
                      setBody(e.target.value.slice(0, ANSWER_MAX));
                      setFormError(null);
                    }}
                    placeholder={t('assign.textPh')}
                    dir="auto"
                    rows={4}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium text-slate-700">{t('assign.fileLabel')}</p>
                    <button
                      type="button"
                      onClick={loadUploads}
                      disabled={refreshing}
                      className="flex items-center gap-1 text-xs font-semibold text-blue-600 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> {t('quizEditor.refresh')}
                    </button>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">{t('assign.fileHint')}</p>

                  {hasOldFile && (
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={keepFile && !uploadId}
                      onClick={() => {
                        setUploadId(null);
                        setKeepFile((k) => !(k && !uploadId));
                      }}
                      className={`mt-2 w-full flex items-center gap-3 rounded-xl p-2.5 text-start text-sm font-medium transition-colors ${
                        keepFile && !uploadId ? 'bg-blue-50 ring-2 ring-blue-500 text-slate-800' : 'bg-slate-50 text-slate-600'
                      }`}
                    >
                      <span className="flex-1">{t('assign.keepFile')}</span>
                      <span
                        className={`h-5 w-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${
                          keepFile && !uploadId ? 'bg-blue-500 border-blue-500' : 'border-slate-300'
                        }`}
                      >
                        {keepFile && !uploadId && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                      </span>
                    </button>
                  )}
                  {uploads && uploads.length > 0 ? (
                    <ul className="mt-2 space-y-1.5" role="radiogroup" aria-label={t('assign.fileLabel')}>
                      {uploads.slice(0, 8).map((u) => {
                        const active = uploadId === u.id;
                        return (
                          <li key={u.id}>
                            <button
                              type="button"
                              role="radio"
                              aria-checked={active}
                              onClick={() => setUploadId(active ? null : u.id)}
                              className={`w-full flex items-center gap-3 rounded-xl p-2 text-start transition-colors ${
                                active ? 'bg-blue-50 ring-2 ring-blue-500' : 'bg-slate-50'
                              }`}
                            >
                              {u.media_type === 'image' || u.thumb_file_id ? (
                                <MediaThumb
                                  source={{ uploadId: u.id }}
                                  mediaType={u.media_type === 'image' ? 'image' : 'video'}
                                  hasThumb={!!u.thumb_file_id}
                                  className="h-11 w-11 rounded-lg"
                                />
                              ) : (
                                <span className="h-11 w-11 rounded-lg bg-surface flex items-center justify-center flex-shrink-0">
                                  <UploadIcon type={u.media_type} />
                                </span>
                              )}
                              <span className="flex-1 min-w-0">
                                <span dir="auto" className="block text-sm font-medium text-slate-800 truncate text-start">
                                  {u.file_name || u.caption || t(u.media_type === 'audio' ? 'attach.kind.audio' : u.media_type === 'image' ? 'attach.kind.image' : u.media_type === 'video' ? 'attach.kind.video' : 'attach.kind.file')}
                                </span>
                                <span className="block text-xs text-slate-500">
                                  {[formatDuration(u.duration), formatRelative(u.created_at)].filter(Boolean).join(' · ')}
                                </span>
                              </span>
                              <span
                                className={`h-5 w-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${
                                  active ? 'bg-blue-500 border-blue-500' : 'border-slate-300'
                                }`}
                              >
                                {active && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="mt-2 rounded-xl bg-slate-50 px-3 py-3 text-xs text-slate-500">{t('assign.noUploads')}</p>
                  )}
                  <button
                    type="button"
                    onClick={() => openTelegramLink(buildBotChatLink())}
                    className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-blue-600"
                  >
                    <MessageCircle className="h-3.5 w-3.5" /> {t('inbox.openBot')}
                  </button>
                </div>

                {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}

                <div className="flex gap-2">
                  {submission && (
                    <button
                      onClick={() => setEditing(false)}
                      disabled={sending}
                      className="px-4 py-3 rounded-xl bg-slate-100 text-slate-700 text-sm font-semibold"
                    >
                      {t('common.cancel')}
                    </button>
                  )}
                  <button
                    onClick={handleSubmit}
                    disabled={sending || (!body.trim() && !uploadId && !(keepFile && hasOldFile))}
                    className="flex-1 py-3 rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50 active:scale-[0.98] transition-all"
                  >
                    {sending ? t('assign.sending') : submission ? t('assign.sendAgain') : t('assign.send')}
                  </button>
                </div>
              </Card>
            )}
          </>
        )}
      </div>
    </div>
  );
}
