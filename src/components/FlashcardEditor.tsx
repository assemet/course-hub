import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Plus, Trash2, Pencil, Layers, ClipboardPaste, AlertCircle, ImagePlus, Loader2 } from 'lucide-react';
import { Card } from '@/components/Card';
import { LoadingScreen } from '@/components/Spinner';
import { ErrorState } from '@/components/StateViews';
import { useI18n, type TKey } from '@/lib/i18n';
import { errorMessage } from '@/lib/errors';
import { useBackButton } from '@/hooks/useBackButton';
import { useCardImageLinks } from '@/hooks/useCardImageLinks';
import { hapticFeedback } from '@/lib/telegram';
import { CoverError } from '@/lib/coverService';
import {
  fetchModuleCards, addCards, updateCard, deleteCard, parseBulkCards, prepareCardImage, uploadCardImage,
  removeCardImages, type CardContent, type Flashcard,
} from '@/lib/flashcardService';

const inputCls =
  'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-surface text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent';

const IMAGE_ERRORS: Record<CoverError['code'], TKey> = {
  not_image: 'cover.err.notImage',
  too_large: 'cover.err.tooLarge',
  unreadable: 'cover.err.unreadable',
  upload_failed: 'cover.err.upload',
};

/** A side's picture while editing: the saved one, a new one picked from the phone, or none. */
type SideImage = { path: string | null; blob: Blob | null; preview: string | null };

function SideField({
  id,
  label,
  text,
  onText,
  rows,
  max,
  placeholder,
  image,
  savedLink,
  onImage,
  onError,
}: {
  id: string;
  label: string;
  text: string;
  onText: (v: string) => void;
  rows: number;
  max: number;
  placeholder: string;
  image: SideImage;
  savedLink: string | undefined;
  onImage: (img: SideImage) => void;
  onError: (msg: string | null) => void;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [preparing, setPreparing] = useState(false);
  const shown = image.preview ?? (image.path ? savedLink : undefined);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    onError(null);
    setPreparing(true);
    try {
      const blob = await prepareCardImage(file);
      if (image.preview) URL.revokeObjectURL(image.preview);
      onImage({ path: null, blob, preview: URL.createObjectURL(blob) });
    } catch (err) {
      onError(t(err instanceof CoverError ? IMAGE_ERRORS[err.code] : 'cover.err.unreadable'));
    } finally {
      setPreparing(false);
      if (input.current) input.current.value = '';
    }
  };

  const clear = () => {
    if (image.preview) URL.revokeObjectURL(image.preview);
    onImage({ path: null, blob: null, preview: null });
  };

  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium text-slate-700 block mb-1.5">{label}</label>
      <textarea id={id} value={text} onChange={(e) => onText(e.target.value)} rows={rows} maxLength={max} dir="auto"
        placeholder={placeholder} className={`${inputCls} resize-none`} />
      <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      {image.path || image.blob ? (
        <div className="mt-2 flex items-center gap-3">
          <div className="h-20 w-20 rounded-xl bg-slate-100 overflow-hidden flex-shrink-0 ring-1 ring-slate-200">
            {shown && <img src={shown} alt="" className="h-full w-full object-cover" />}
          </div>
          <div className="flex flex-col items-start gap-1">
            <button type="button" onClick={() => input.current?.click()} disabled={preparing}
              className="text-xs font-semibold text-blue-600 disabled:opacity-50">
              {t('cardEditor.image.change')}
            </button>
            <button type="button" onClick={clear} disabled={preparing} className="text-xs font-semibold text-red-500 disabled:opacity-50">
              {t('cardEditor.image.remove')}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={() => input.current?.click()} disabled={preparing}
          className="mt-2 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-blue-600 bg-blue-50 disabled:opacity-60">
          {preparing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />}
          {t('cardEditor.image.add')}
        </button>
      )}
    </div>
  );
}

function CardForm({
  courseId,
  initial,
  links,
  onSave,
  onCancel,
}: {
  courseId: string;
  initial: Flashcard | null;
  links: Map<string, string>;
  onSave: (content: CardContent) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [front, setFront] = useState(initial?.front ?? '');
  const [back, setBack] = useState(initial?.back ?? '');
  const [frontImage, setFrontImage] = useState<SideImage>({ path: initial?.front_image ?? null, blob: null, preview: null });
  const [backImage, setBackImage] = useState<SideImage>({ path: initial?.back_image ?? null, blob: null, preview: null });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Free the local previews when the form closes.
  const previews = useRef<string[]>([]);
  previews.current = [frontImage.preview, backImage.preview].filter((p): p is string => !!p);
  useEffect(() => () => previews.current.forEach((p) => URL.revokeObjectURL(p)), []);

  const hasFront = !!front.trim() || !!frontImage.path || !!frontImage.blob;
  const hasBack = !!back.trim() || !!backImage.path || !!backImage.blob;

  const save = async () => {
    if (!hasFront || !hasBack) return setFormError(t('cardEditor.err.both'));
    const uploaded: string[] = [];
    try {
      setSaving(true);
      setFormError(null);
      const upload = async (img: SideImage) => {
        if (!img.blob) return img.path;
        const path = await uploadCardImage(courseId, img.blob);
        uploaded.push(path);
        return path;
      };
      const front_image = await upload(frontImage);
      const back_image = await upload(backImage);
      await onSave({ front: front.trim(), back: back.trim(), front_image, back_image });
    } catch (err) {
      await removeCardImages(uploaded);
      setFormError(err instanceof CoverError ? t(IMAGE_ERRORS[err.code]) : errorMessage(err, t('quizEditor.err.save')));
      setSaving(false);
    }
  };

  return (
    <Card className="p-4 space-y-4 border border-blue-300">
      <SideField id="card-front" label={t('cardEditor.front')} text={front} onText={setFront} rows={2} max={500}
        placeholder={t('cardEditor.frontPh')} image={frontImage} onImage={setFrontImage} onError={setFormError}
        savedLink={frontImage.path ? links.get(frontImage.path) : undefined} />
      <SideField id="card-back" label={t('cardEditor.back')} text={back} onText={setBack} rows={3} max={1000}
        placeholder={t('cardEditor.backPh')} image={backImage} onImage={setBackImage} onError={setFormError}
        savedLink={backImage.path ? links.get(backImage.path) : undefined} />
      {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
      <div className="flex gap-2">
        <button onClick={save} disabled={saving}
          className="flex-1 py-2.5 rounded-xl bg-blue-500 text-white text-sm font-semibold disabled:opacity-60 active:scale-[0.98] transition-all">
          {saving ? t('lesson.saving') : t('cardEditor.save')}
        </button>
        <button onClick={onCancel} disabled={saving} className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-600 text-sm font-medium">
          {t('common.cancel')}
        </button>
      </div>
    </Card>
  );
}

/** One side of a card in the list: a small label, the picture and the text. */
function SidePreview({ label, text, image, strong }: { label: string; text: string; image: string | undefined | null; strong?: boolean }) {
  return (
    <div className="flex items-start gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 mb-0.5">{label}</p>
        {text && (
          <p dir="auto" className={`ltr:text-left rtl:text-right whitespace-pre-wrap break-words ${strong ? 'text-[15px] font-semibold text-slate-900' : 'text-sm text-slate-600'}`}>
            {text}
          </p>
        )}
      </div>
      {image !== null && (
        <div className="h-14 w-14 rounded-xl bg-slate-100 overflow-hidden flex-shrink-0 ring-1 ring-slate-200/70">
          {image && <img src={image} alt="" loading="lazy" className="h-full w-full object-cover" />}
        </div>
      )}
    </div>
  );
}

/** Paste many cards at once: one "front | back" per line. */
function BulkForm({ onSave, onCancel }: { onSave: (cards: Array<{ front: string; back: string }>) => Promise<void>; onCancel: () => void }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const parsed = useMemo(() => parseBulkCards(text), [text]);

  const save = async () => {
    if (parsed.cards.length === 0) return;
    try {
      setSaving(true);
      setFormError(null);
      await onSave(parsed.cards);
    } catch (err) {
      setFormError(errorMessage(err, t('quizEditor.err.save')));
      setSaving(false);
    }
  };

  return (
    <Card className="p-4 space-y-3 border border-blue-300">
      <div>
        <label htmlFor="bulk" className="text-sm font-medium text-slate-700 block mb-1">{t('cardEditor.bulkTitle')}</label>
        <p className="text-xs text-slate-500 mb-2">{t('cardEditor.bulkHint')}</p>
        <textarea id="bulk" value={text} onChange={(e) => setText(e.target.value)} rows={8} dir="auto"
          placeholder={'apple | تفاحة\nbook | كتاب\nالخلية | الوحدة الأساسية للحياة'}
          className={`${inputCls} resize-y font-mono text-[13px]`} />
      </div>
      {text.trim() && (
        <p className="text-xs text-slate-600">
          {t('cardEditor.bulkReady', { n: parsed.cards.length })}
          {parsed.badLines.length > 0 && (
            <span className="ms-1 inline-flex items-center gap-1 text-amber-600">
              <AlertCircle className="h-3 w-3" />
              {t('cardEditor.bulkBad', { lines: parsed.badLines.slice(0, 5).join(', ') })}
            </span>
          )}
        </p>
      )}
      {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
      <div className="flex gap-2">
        <button onClick={save} disabled={saving || parsed.cards.length === 0}
          className="flex-1 py-2.5 rounded-xl bg-blue-500 text-white text-sm font-semibold disabled:opacity-50 active:scale-[0.98] transition-all">
          {saving ? t('lesson.saving') : t('cardEditor.bulkSave', { n: parsed.cards.length })}
        </button>
        <button onClick={onCancel} disabled={saving} className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-600 text-sm font-medium">
          {t('common.cancel')}
        </button>
      </div>
    </Card>
  );
}

/** Full-screen editor for one module's flashcards. */
export function FlashcardEditor({
  courseId,
  moduleId,
  moduleTitle,
  onClose,
}: {
  courseId: string;
  moduleId: string;
  moduleTitle: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [cards, setCards] = useState<Flashcard[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // null = closed; 'new' | 'bulk' | card id being edited
  const [editing, setEditing] = useState<string | null>(null);
  const links = useCardImageLinks(useMemo(() => cards.flatMap((c) => [c.front_image, c.back_image]), [cards]));

  useBackButton(onClose);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      setCards(await fetchModuleCards(moduleId));
    } catch (err) {
      setError(errorMessage(err, t('cardEditor.loadFailed')));
    } finally {
      setLoading(false);
    }
  }, [moduleId, t]);

  useEffect(() => {
    load();
  }, [load]);

  const nextPosition = cards.length > 0 ? Math.max(...cards.map((c) => c.position)) + 1 : 0;

  const add = async (list: Array<Partial<CardContent> & { front: string; back: string }>) => {
    await addCards(moduleId, nextPosition, list);
    hapticFeedback('success');
    setEditing(null);
    await load();
  };

  const handleDelete = async (card: Flashcard) => {
    if (!confirm(t('cardEditor.confirmDelete'))) return;
    try {
      setActionError(null);
      await deleteCard(card);
      setCards((list) => list.filter((c) => c.id !== card.id));
    } catch (err) {
      setActionError(errorMessage(err, t('quizEditor.err.delete')));
    }
  };

  /** null = no picture; undefined = picture whose link isn't ready yet. */
  const imageOf = (path: string | null) => (path ? links.get(path) : null);

  return (
    <div className="fixed inset-0 z-50 bg-slate-50 overflow-y-auto" role="dialog" aria-modal="true" aria-labelledby="card-editor-title">
      <div className="max-w-lg mx-auto">
        <header className="sticky top-0 z-10 bg-surface/90 backdrop-blur-md border-b border-slate-200/60 flex items-center gap-3 px-4 h-14">
          <div className="flex-1 min-w-0">
            <h1 id="card-editor-title" className="text-base font-bold text-slate-900 truncate">{t('cardEditor.title')}</h1>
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
          <div className="px-4 py-5 space-y-3 pb-24">
            {actionError && <p role="alert" className="text-sm text-red-600">{actionError}</p>}

            {/* Add actions */}
            {editing === null && (
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => setEditing('new')}
                  className="flex items-center justify-center gap-2 py-3 rounded-xl border-2 border-dashed border-blue-300 text-blue-600 text-sm font-semibold">
                  <Plus className="h-4 w-4" /> {t('cardEditor.add')}
                </button>
                <button onClick={() => setEditing('bulk')}
                  className="flex items-center justify-center gap-2 py-3 rounded-xl border-2 border-dashed border-blue-300 text-blue-600 text-sm font-semibold">
                  <ClipboardPaste className="h-4 w-4" /> {t('cardEditor.bulk')}
                </button>
              </div>
            )}
            {editing === 'new' && (
              <CardForm courseId={courseId} initial={null} links={links} onSave={(c) => add([c])} onCancel={() => setEditing(null)} />
            )}
            {editing === 'bulk' && <BulkForm onSave={add} onCancel={() => setEditing(null)} />}

            {cards.length === 0 && editing === null && (
              <div className="text-center py-8">
                <div className="mx-auto h-14 w-14 rounded-2xl bg-slate-100 flex items-center justify-center mb-3">
                  <Layers className="h-7 w-7 text-slate-400" />
                </div>
                <p className="text-sm font-semibold text-slate-700">{t('cardEditor.empty.title')}</p>
                <p className="text-xs text-slate-500 mt-1">{t('cardEditor.empty.desc')}</p>
              </div>
            )}

            {cards.length > 0 && (
              <p className="text-xs font-semibold text-slate-500 pt-2">{t('cardEditor.count', { n: cards.length })}</p>
            )}
            {cards.map((c, i) =>
              editing === c.id ? (
                <CardForm key={c.id} courseId={courseId} initial={c} links={links}
                  onSave={async (content) => {
                    await updateCard(c, content);
                    setEditing(null);
                    await load();
                  }}
                  onCancel={() => setEditing(null)} />
              ) : (
                <Card key={c.id} className="p-3.5">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 h-6 min-w-6 px-1 rounded-full bg-purple-50 text-purple-600 text-[11px] font-bold tabular-nums flex items-center justify-center flex-shrink-0">
                      {i + 1}
                    </span>
                    <div className="flex-1 min-w-0 space-y-2.5">
                      <SidePreview label={t('cards.front')} text={c.front} image={imageOf(c.front_image)} strong />
                      <div className="border-t border-dashed border-slate-200" />
                      <SidePreview label={t('cards.back')} text={c.back} image={imageOf(c.back_image)} />
                    </div>
                    <div className="flex flex-col gap-1 -me-1 -mt-1 flex-shrink-0">
                      <button onClick={() => setEditing(c.id)} aria-label={t('cardEditor.edit')}
                        className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-slate-600">
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button onClick={() => handleDelete(c)} aria-label={t('common.delete')}
                        className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-red-50 hover:text-red-500">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </Card>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}
