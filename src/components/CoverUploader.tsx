import { useRef, useState } from 'react';
import { ImagePlus, Trash2, Loader2 } from 'lucide-react';
import { CourseCover } from '@/components/CourseCover';
import { useI18n, type TKey } from '@/lib/i18n';
import { CoverError, prepareCover, removeCourseCover, uploadCourseCover } from '@/lib/coverService';
import { hapticFeedback } from '@/lib/telegram';

const ERRORS: Record<CoverError['code'], TKey> = {
  not_image: 'cover.err.notImage',
  too_large: 'cover.err.tooLarge',
  unreadable: 'cover.err.unreadable',
  upload_failed: 'cover.err.upload',
};

/**
 * Course cover: shows the current one (uploaded or automatic) and lets the
 * creator pick a photo from the phone, which is cropped to 16:9 and uploaded.
 */
export function CoverUploader({
  course,
  onChange,
}: {
  course: { id: string; title: string; cover_url: string | null };
  onChange: (url: string | null) => void;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setBusy('upload');
    try {
      const cover = await prepareCover(file);
      const url = await uploadCourseCover(course.id, cover, course.cover_url);
      onChange(url);
      hapticFeedback('success');
    } catch (err) {
      setError(t(err instanceof CoverError ? ERRORS[err.code] : 'cover.err.upload'));
      hapticFeedback('error');
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
    }
  };

  const handleRemove = async () => {
    setError(null);
    setBusy('remove');
    try {
      await removeCourseCover(course.id, course.cover_url);
      onChange(null);
    } catch {
      setError(t('cover.err.remove'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <p className="text-sm font-medium text-slate-700 mb-1.5">{t('cover.title')}</p>
      <div className="relative">
        <CourseCover key={course.cover_url ?? 'auto'} course={course} heroTitle className="aspect-video w-full rounded-2xl" />
        {busy === 'upload' && (
          <div className="absolute inset-0 rounded-2xl bg-black/45 flex flex-col items-center justify-center gap-2 text-white">
            <Loader2 className="h-6 w-6 animate-spin" />
            <span className="text-xs font-semibold">{t('cover.uploading')}</span>
          </div>
        )}
      </div>

      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => handleFile(e.target.files?.[0])}
      />
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={() => input.current?.click()}
          disabled={busy !== null}
          className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-blue-50 text-blue-600 text-sm font-semibold disabled:opacity-50 active:scale-[0.98] transition-all"
        >
          <ImagePlus className="h-4 w-4" />
          {course.cover_url ? t('cover.change') : t('cover.upload')}
        </button>
        {course.cover_url && (
          <button
            type="button"
            onClick={handleRemove}
            disabled={busy !== null}
            aria-label={t('cover.remove')}
            className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-100 text-slate-600 text-sm font-semibold disabled:opacity-50"
          >
            {busy === 'remove' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {t('cover.remove')}
          </button>
        )}
      </div>
      <p className="mt-1.5 text-xs text-slate-400">{course.cover_url ? t('cover.hintCustom') : t('cover.hintAuto')}</p>
      {error && (
        <p role="alert" className="mt-1.5 text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
