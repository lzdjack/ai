// The screenshots and recordings of a ticket (06 §16.20.1 第 31 条; design PC-新建工单-说一句-各种状态, 1):
// choosing and uploading them before it is made, and opening one from the conversation or 证据.
import {
  ATTACHMENTS_PER_REQUEST,
  ATTACHMENT_LIMIT,
  isRecording,
  RECORDING_LIMIT,
  TICKET_FILE_TYPES,
  type TicketAttachment,
} from '@cloudcraft/core-protocol';
import { CloseIcon, ImageIcon, useT, VideoIcon, type Translate } from '@cloudcraft/ui-kit';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { sizeLabel } from './evidence-retention.tsx';
import { useFiles } from './review-parts.tsx';

/** Keeps a file under the id made here: one sent again after a lost answer is kept once. */
export type UploadFile = (
  id: string,
  file: File,
  onProgress: (share: number) => void,
) => Promise<TicketAttachment>;

export interface PickedFile {
  id: string;
  file: File;
  /** the picture itself, for a picture */
  preview?: string;
  /** 0–1 while it uploads */
  share?: number;
  failed?: string;
}

const whyNot = (f: File, t: Translate): string | null => {
  if (!(TICKET_FILE_TYPES as readonly string[]).includes(f.type))
    return t('error.attachment.bad_file');
  if (isRecording(f.type))
    return f.size > RECORDING_LIMIT ? t('error.attachment.recording_too_large') : null;
  return f.size > ATTACHMENT_LIMIT ? t('error.attachment.too_large') : null;
};

/** The files of a report about to be sent: uploaded as they are picked, a failed one again by itself. */
export function useRequestFiles(upload: UploadFile) {
  const t = useT();
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [refused, setRefused] = useState<string | null>(null);
  const patch = (id: string, v: Partial<PickedFile>) =>
    setFiles((all) => all.map((x) => (x.id === id ? { ...x, ...v } : x)));
  const send = async (id: string, file: File) => {
    patch(id, { share: 0, failed: undefined });
    try {
      await upload(id, file, (share) => patch(id, { share }));
      patch(id, { share: undefined });
    } catch (e) {
      const { status, message } = e as { status?: number; message?: string };
      patch(id, {
        share: undefined,
        failed: status ? (message ?? '') : t('request.files.offline'),
      });
    }
  };
  // the pictures are let go when the dialog closes
  const previews = useRef<string[]>([]);
  useEffect(() => () => previews.current.forEach((x) => URL.revokeObjectURL(x)), []);
  return {
    files,
    refused,
    failed: files.filter((x) => x.failed !== undefined).length,
    busy: files.some((x) => x.share !== undefined),
    add: (list: Iterable<File>) => {
      const got = [...list];
      if (!got.length) return;
      const bad = got.map((f) => whyNot(f, t)).find((x) => x);
      const good = got.filter((f) => !whyNot(f, t));
      const room = ATTACHMENTS_PER_REQUEST - files.length;
      setRefused(
        bad ??
          (good.length > room ? t('request.files.full', { n: ATTACHMENTS_PER_REQUEST }) : null),
      );
      const picked = good.slice(0, Math.max(0, room)).map((file): PickedFile => {
        const preview = isRecording(file.type) ? undefined : URL.createObjectURL(file);
        if (preview) previews.current.push(preview);
        return { id: crypto.randomUUID(), file, preview, share: 0 };
      });
      setFiles([...files, ...picked]);
      for (const x of picked) void send(x.id, x.file);
    },
    remove: (id: string) => {
      setRefused(null);
      setFiles((all) => all.filter((x) => x.id !== id));
    },
    clear: () => {
      setRefused(null);
      setFiles([]);
    },
    retry: (id: string) => {
      const x = files.find((f) => f.id === id);
      if (x) void send(id, x.file);
    },
  };
}

/** One picked file in a line: how far it is, or why it did not make it. */
export function RequestFileRow(p: {
  file: PickedFile;
  /** the model that will work on it can see pictures */
  seen: boolean;
  busy: boolean;
  onRetry: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const x = p.file;
  const video = isRecording(x.file.type);
  return (
    <div className={`wb-file${x.failed !== undefined ? ' is-bad' : ''}`}>
      <span className="wb-file-ic">
        {video ? <VideoIcon width={15} height={15} /> : <ImageIcon width={15} height={15} />}
      </span>
      <div className="col grow" style={{ minWidth: 0 }}>
        <span className="f13 w6 ell">{x.file.name}</span>
        <span className="f12 ell wb-file-sub">
          {x.share !== undefined
            ? t('request.files.sending')
            : x.failed !== undefined
              ? t('request.files.failed', { why: x.failed })
              : t(p.seen && !video ? 'request.files.seen' : 'request.files.kept', {
                  size: sizeLabel(x.file.size),
                })}
        </span>
      </div>
      {x.share !== undefined ? (
        <span className="f12 t3">{Math.round(x.share * 100)}%</span>
      ) : x.failed !== undefined ? (
        <button
          type="button"
          className="f12 w6 wb-link rv-plain"
          disabled={p.busy}
          onClick={p.onRetry}
        >
          {t('request.files.retry')}
        </button>
      ) : null}
      <button
        type="button"
        className="rv-plain t3"
        style={{ display: 'flex' }}
        aria-label={t('request.files.remove', { name: x.file.name })}
        disabled={p.busy}
        onClick={p.onRemove}
      >
        <CloseIcon width={13} height={13} />
      </button>
    </div>
  );
}

export interface OpenFile {
  id: string;
  name: string;
  video: boolean;
}

/** One attachment large: a picture, or a recording that plays; what cannot be played is downloaded. */
export function FileViewer(p: {
  file: OpenFile;
  image: (id: string) => Promise<string>;
  onClose: () => void;
}) {
  const t = useT();
  const { file, onClose } = p;
  const url = useFiles([file.id], p.image)[file.id];
  const [unplayable, setUnplayable] = useState(false);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  const ready = url && url !== 'loading' && url !== 'failed' ? url : null;
  return createPortal(
    <>
      <div className="cc-scrim" onClick={onClose} />
      <div className="cc-dialog wb-dlg wb-viewer" role="dialog" aria-modal="true">
        <div className="row g10">
          <span className="f15 w7 grow ell">{file.name}</span>
          {ready ? (
            <a className="cc-btn cc-btn-sm cc-btn-sec" href={ready} download={file.name}>
              {t('rv.ev.save_file')}
            </a>
          ) : null}
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={onClose}>
            <CloseIcon width={15} height={15} />
          </button>
        </div>
        <div className="wb-viewer-body">
          {!ready ? (
            <span className="f13 t3">{t(url === 'failed' ? 'rv.ev.file_gone' : 'rv.loading')}</span>
          ) : !file.video ? (
            <img src={ready} alt={file.name} />
          ) : unplayable ? (
            <span className="f13 t3">{t('rv.ev.cannot_play')}</span>
          ) : (
            <video src={ready} controls autoPlay onError={() => setUnplayable(true)} />
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}
