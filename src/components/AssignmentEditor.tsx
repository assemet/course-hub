import { useCallback, useEffect, useState } from 'react';
import { X, Trash2, Mic, Image as ImageIcon, FileText, PenLine } from 'lucide-react';
import { Card } from '@/components/Card';
import { LoadingScreen } from '@/components/Spinner';
import { ErrorState } from '@/components/StateViews';
import { useI18n } from '@/lib/i18n';
import { errorMessage } from '@/lib/errors';
import { hapticFeedback } from '@/lib/telegram';
import {
  INSTRUCTIONS_MAX, deleteAssignment, fetchModuleAssignment, saveAssignment, type Assignment,
} from '@/lib/assignmentService';

/** Creator: the assignment of one module (instructions and whether it's required). */
export function AssignmentEditor({
  moduleId,
  moduleTitle,
  onClose,
}: {
  moduleId: string;
  moduleTitle: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Assignment | null>(null);
  const [instructions, setInstructions] = useState('');
  const [required, setRequired] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const a = await fetchModuleAssignment(moduleId);
      setSaved(a);
      setInstructions(a?.instructions ?? '');
      setRequired(a?.required ?? true);
    } catch (err) {
      setError(errorMessage(err, t('assignEditor.loadFailed')));
    } finally {
      setLoading(false);
    }
  }, [moduleId, t]);

  useEffect(() => {
    load();
  }, [load]);

  const changed = instructions.trim() !== (saved?.instructions ?? '') || required !== (saved?.required ?? true);

  const handleSave = async () => {
    if (!instructions.trim()) return setMessage({ ok: false, text: t('assignEditor.err.empty') });
    try {
      setBusy(true);
      setMessage(null);
      setSaved(await saveAssignment(moduleId, instructions, required));
      hapticFeedback('success');
      setMessage({ ok: true, text: t('assignEditor.saved') });
    } catch (err) {
      setMessage({ ok: false, text: errorMessage(err, t('assignEditor.saveFailed')) });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!saved || !window.confirm(t('assignEditor.confirmDelete'))) return;
    try {
      setBusy(true);
      await deleteAssignment(saved.id);
      onClose();
    } catch (err) {
      setMessage({ ok: false, text: errorMessage(err, t('assignEditor.deleteFailed')) });
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-50 overflow-y-auto" role="dialog" aria-modal="true" aria-labelledby="assign-editor-title">
      <div className="max-w-lg mx-auto">
        <header className="sticky top-0 z-10 bg-surface/90 backdrop-blur-md border-b border-slate-200/60 flex items-center gap-3 px-4 h-14">
          <div className="flex-1 min-w-0">
            <h1 id="assign-editor-title" className="text-base font-bold text-slate-900 truncate">{t('assignEditor.title')}</h1>
            <p dir="auto" className="text-xs text-slate-500 truncate text-start">{moduleTitle}</p>
          </div>
          <button onClick={onClose} aria-label={t('common.close')} className="h-9 w-9 rounded-xl flex items-center justify-center hover:bg-slate-100">
            <X className="h-5 w-5 text-slate-600" />
          </button>
        </header>

        {loading ? (
          <LoadingScreen />
        ) : error ? (
          <ErrorState message={error} onRetry={load} />
        ) : (
          <div className="px-4 py-5 space-y-4 pb-24">
            <Card className="p-4">
              <p className="text-sm text-slate-600 leading-relaxed">{t('assignEditor.intro')}</p>
              <div className="mt-3 grid grid-cols-4 gap-2 text-center">
                {[
                  { icon: PenLine, label: t('assignEditor.type.text') },
                  { icon: Mic, label: t('assignEditor.type.voice') },
                  { icon: ImageIcon, label: t('assignEditor.type.photo') },
                  { icon: FileText, label: t('assignEditor.type.file') },
                ].map(({ icon: Icon, label }) => (
                  <div key={label} className="rounded-xl bg-slate-50 py-2.5">
                    <Icon className="h-4 w-4 mx-auto text-emerald-600" />
                    <p className="mt-1 text-[11px] font-medium text-slate-600">{label}</p>
                  </div>
                ))}
              </div>
            </Card>

            <Card className="p-4 space-y-4">
              <div>
                <label htmlFor="assign-instructions" className="text-sm font-medium text-slate-700 block mb-1.5">
                  {t('assignEditor.instructions')}
                </label>
                <textarea
                  id="assign-instructions"
                  value={instructions}
                  onChange={(e) => {
                    setInstructions(e.target.value.slice(0, INSTRUCTIONS_MAX));
                    setMessage(null);
                  }}
                  placeholder={t('assignEditor.instructionsPh')}
                  dir="auto"
                  rows={6}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none"
                />
                <p className="mt-1 text-[11px] text-slate-400 text-end tabular-nums">
                  {instructions.length}/{INSTRUCTIONS_MAX}
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={required}
                onClick={() => setRequired((r) => !r)}
                className="w-full flex items-start gap-3 text-start"
              >
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium text-slate-800">{t('assignEditor.required')}</span>
                  <span className="block text-xs text-slate-500 mt-0.5">{t('assignEditor.requiredHint')}</span>
                </span>
                <span className={`relative mt-0.5 h-6 w-11 rounded-full flex-shrink-0 transition-colors ${required ? 'bg-emerald-500' : 'bg-slate-300'}`}>
                  <span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all ${required ? 'start-6' : 'start-1'}`} />
                </span>
              </button>
            </Card>

            {message && (
              <p role={message.ok ? 'status' : 'alert'} className={`text-sm ${message.ok ? 'text-green-600' : 'text-red-600'}`}>
                {message.text}
              </p>
            )}

            <button
              onClick={handleSave}
              disabled={busy || !changed}
              className="w-full py-3 rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50 active:scale-[0.98] transition-all"
            >
              {saved ? t('assignEditor.save') : t('assignEditor.create')}
            </button>
            {saved && (
              <button
                onClick={handleDelete}
                disabled={busy}
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-red-600 text-sm font-semibold hover:bg-red-50"
              >
                <Trash2 className="h-4 w-4" /> {t('assignEditor.delete')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
