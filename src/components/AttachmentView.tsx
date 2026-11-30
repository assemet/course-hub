import { useEffect, useRef, useState } from 'react';
import { FileText, Film, Mic, Send, Loader2, CheckCircle2 } from 'lucide-react';
import { useI18n, type TKey } from '@/lib/i18n';
import {
  formatDuration, formatFileSize, loadAssignmentFile, sendSubmissionToChat, type SendResult,
} from '@/lib/mediaService';
import type { AttachedFile } from '@/lib/assignmentService';

type Source = { uploadId: string } | { submissionId: string };

/** Reviewers listen to many answers in a row: keep their speed for the session. */
const SPEEDS = [1, 1.5, 2];
let preferredRate = 1;

const KIND_LABEL: Record<string, TKey> = {
  audio: 'attach.kind.audio',
  video: 'attach.kind.video',
  image: 'attach.kind.image',
};

/**
 * A file attached to an assignment answer (or one of the student's uploads):
 * photos and audio inline, other files as a row. For answers, the file can
 * also be sent to the viewer's chat (voice notes play everywhere there, and
 * videos/documents open in Telegram).
 */
export function AttachmentView({
  source,
  file,
  version = '',
  speedControl = false,
}: {
  source: Source;
  file: AttachedFile;
  /** Changes when the answer is replaced, so a new file is fetched. */
  version?: string;
  /** Show 1x / 1.5x / 2x buttons for audio (reviewing). */
  speedControl?: boolean;
}) {
  const { t } = useI18n();
  const inline = file.media_type === 'image' || file.media_type === 'audio';
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [send, setSend] = useState<'idle' | 'sending' | SendResult>('idle');
  const audio = useRef<HTMLAudioElement>(null);
  const [rate, setRate] = useState(preferredRate);
  const changeRate = (r: number) => {
    preferredRate = r;
    setRate(r);
    if (audio.current) audio.current.playbackRate = r;
  };
  const canSend = 'submissionId' in source;
  const sourceKey = 'submissionId' in source ? source.submissionId : source.uploadId;

  useEffect(() => {
    if (!inline) return;
    let cancelled = false;
    setUrl(null);
    setFailed(false);
    loadAssignmentFile(source, version)
      .then((u) => !cancelled && setUrl(u))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- source is identified by sourceKey
  }, [sourceKey, version, inline]);

  const handleSend = async () => {
    if (!canSend) return;
    setSend('sending');
    setSend(await sendSubmissionToChat(source.submissionId));
  };

  const meta = [formatDuration(file.duration), formatFileSize(file.file_size)].filter(Boolean).join(' · ');
  const Icon = file.media_type === 'audio' ? Mic : file.media_type === 'video' ? Film : FileText;

  return (
    <div className="space-y-2">
      {file.media_type === 'image' && !failed && (
        url ? (
          <img src={url} alt="" className="w-full max-h-80 object-contain rounded-xl bg-slate-100" />
        ) : (
          <div className="h-44 rounded-xl bg-slate-100 animate-pulse" aria-hidden="true" />
        )
      )}

      {file.media_type === 'audio' && !failed && (
        <div className="rounded-xl bg-slate-50 p-2.5">
          {url ? (
            <audio
              ref={audio}
              controls
              preload="metadata"
              src={url}
              className="w-full h-10"
              onLoadedMetadata={(e) => {
                e.currentTarget.playbackRate = rate;
              }}
            />
          ) : (
            <div className="h-10 rounded-lg bg-slate-100 animate-pulse" aria-hidden="true" />
          )}
          {speedControl && (
            <div className="mt-2 flex items-center gap-1.5" role="radiogroup" aria-label={t('attach.speed')}>
              <span className="text-[11px] text-slate-500 me-1">{t('attach.speed')}</span>
              {SPEEDS.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={rate === r}
                  onClick={() => changeRate(r)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-bold tabular-nums transition-colors ${
                    rate === r ? 'bg-slate-800 text-white' : 'bg-surface text-slate-600'
                  }`}
                >
                  <span dir="ltr">{r}×</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {(!inline || failed) && (
        <div className="flex items-center gap-3 rounded-xl bg-slate-50 px-3 py-2.5">
          <div className="h-9 w-9 rounded-lg bg-surface flex items-center justify-center flex-shrink-0">
            <Icon className="h-4 w-4 text-slate-500" />
          </div>
          <div className="flex-1 min-w-0">
            <p dir="auto" className="text-sm font-medium text-slate-800 truncate text-start">
              {file.file_name || t(KIND_LABEL[file.media_type ?? ''] ?? 'attach.kind.file')}
            </p>
            {meta && <p className="text-xs text-slate-500">{meta}</p>}
          </div>
        </div>
      )}

      {canSend && (file.media_type !== 'image' || failed) && (
        <button
          type="button"
          onClick={handleSend}
          disabled={send === 'sending' || send === 'sent'}
          className="flex items-center gap-1.5 text-xs font-semibold text-blue-600 disabled:text-slate-400"
        >
          {send === 'sending' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : send === 'sent' ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-green-600" />
          ) : (
            <Send className="h-3.5 w-3.5 rtl:-scale-x-100" />
          )}
          {send === 'sent'
            ? t('attach.sent')
            : send === 'chat_unavailable'
              ? t('lessonMedia.needsAccess')
              : send === 'failed'
                ? t('attach.sendFailed')
                : t('attach.sendToChat')}
        </button>
      )}
    </div>
  );
}
