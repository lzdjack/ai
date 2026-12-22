// The screenshots and recordings of a ticket (06 §17.1 第 17 条; design PC-手动新建工单-环境与附件):
// choosing and uploading them in the new-ticket dialog, and opening one from the conversation or 证据.
import {
  ATTACHMENTS_PER_MESSAGE,
  ATTACHMENT_LIMIT,
  isRecording,
  RECORDING_LIMIT,
  TICKET_FILE_TYPES,
  type TicketAttachment,
} from '@cloudcraft/core-protocol';
import {
  CloseIcon,
  ImageIcon,
  PlusIcon,
  useT,
  VideoIcon,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { sizeLabel } from './evidence-retention.tsx';
import { useFiles } from './review-parts.tsx';

export type UploadFile = (
  projectId: string,
  file: File,
  onProgress: (share: number) => void,
) => Promise<TicketAttachment>;

interface Picked {
  key: number;
  file: File;
  /** the project it was uploaded to: changing the project uploads it again */
  project?: string;
  id?: string;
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

/** The files of a ticket about to be made: uploaded when it is created, a failed one again by itself. */
export function useTicketFiles(upload: UploadFile) {
  const t = useT();
  const [files, setFiles] = useState<Picked[]>([]);
  const [refused, setRefused] = useState<string | null>(null);
  const next = useRef(0);
  const patch = (key: number, v: Partial<Picked>) =>
    setFiles((all) => all.map((x) => (x.key === key ? { ...x, ...v } : x)));
  const send = async (x: Picked, project: string): Promise<string | null> => {
    if (x.id && x.project === project) return x.id;
    patch(x.key, { share: 0, failed: undefined, id: undefined });
    try {
      const { id } = await upload(project, x.file, (share) => patch(x.key, { share }));
      patch(x.key, { share: undefined, id, project });
      return id;
    } catch (e) {
      const { status, message } = e as { status?: number; message?: string };
      patch(x.key, {
        share: undefined,
        failed: status ? (message ?? '') : t('wb.new.files_offline'),
      });
      return null;
    }
  };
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
      const room = ATTACHMENTS_PER_MESSAGE - files.length;
      setRefused(
        bad ?? (good.length > room ? t('wb.new.files_full', { n: ATTACHMENTS_PER_MESSAGE }) : null),
      );
      setFiles([
        ...files,
        ...good.slice(0, Math.max(0, room)).map((file) => ({ key: next.current++, file })),
      ]);
    },
    remove: (key: number) => {
      setRefused(null);
      setFiles((all) => all.filter((x) => x.key !== key));
    },
    retry: (key: number, project: string) => {
      const x = files.find((f) => f.key === key);
      if (x) void send(x, project);
    },
    /** uploads what is not there yet; null when one did not make it */
    sendAll: async (project: string): Promise<string[] | null> => {
      const ids = await Promise.all(files.map((x) => send(x, project)));
      return ids.every((x) => x !== null) ? ids : null;
    },
  };
}

export function TicketFilesField(p: {
  state: ReturnType<typeof useTicketFiles>;
  projectId: string;
  /** 这个项目的 Bot 用的模型能看图 */
  seen: boolean;
  busy: boolean;
}) {
  const t = useT();
  const s = p.state;
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="col g8">
      <div className="row">
        <span className="f12 w6 t2 grow">
          {t('wb.new.files')}{' '}
          <span className="t3" style={{ fontWeight: 400 }}>
            {s.files.length} / {ATTACHMENTS_PER_MESSAGE}
          </span>
        </span>
        <input
          ref={input}
          type="file"
          hidden
          multiple
          accept={TICKET_FILE_TYPES.join(',')}
          onChange={(e) => {
            s.add(e.target.files ?? []);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className="cc-btn cc-btn-xs cc-btn-glass"
          disabled={p.busy || s.files.length >= ATTACHMENTS_PER_MESSAGE}
          onClick={() => input.current?.click()}
        >
          <PlusIcon width={12} height={12} />
          {t('wb.new.files_add')}
        </button>
      </div>
      {s.files.length ? (
        <div className="wb-files">
          {s.files.map((x) => (
            <div key={x.key} className={`wb-file${x.failed !== undefined ? ' is-bad' : ''}`}>
              <span className="wb-file-ic">
                {isRecording(x.file.type) ? (
                  <VideoIcon width={15} height={15} />
                ) : (
                  <ImageIcon width={15} height={15} />
                )}
              </span>
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="f12 w6 ell">{x.file.name}</span>
                {x.share !== undefined ? (
                  <span className="cc-progress" style={{ marginTop: 4, height: 3 }}>
                    <i style={{ width: `${Math.round(x.share * 100)}%` }} />
                  </span>
                ) : (
                  <span className="f11 ell wb-file-sub">
                    {x.failed !== undefined
                      ? t('wb.new.files_failed', { why: x.failed })
                      : t(
                          p.seen && !isRecording(x.file.type)
                            ? 'wb.new.files_seen'
                            : 'wb.new.files_kept',
                          { size: sizeLabel(x.file.size) },
                        )}
                  </span>
                )}
              </div>
              {x.share !== undefined ? (
                <span className="f11 t3">{Math.round(x.share * 100)}%</span>
              ) : (
                <>
                  {x.failed !== undefined ? (
                    <button
                      type="button"
                      className="f12 w6 wb-link rv-plain"
                      disabled={!p.projectId}
                      onClick={() => s.retry(x.key, p.projectId)}
                    >
                      {t('wb.new.files_retry')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="cc-close"
                    style={{ width: 24, height: 24 }}
                    aria-label={t('wb.new.files_remove', { name: x.file.name })}
                    disabled={p.busy}
                    onClick={() => s.remove(x.key)}
                  >
                    <CloseIcon width={12} height={12} />
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      ) : null}
      {s.refused ? <span className="f12 wb-file-refused">{s.refused}</span> : null}
      <span className="f12 t3" style={{ lineHeight: 1.6 }}>
        {t('wb.new.files_hint', { n: ATTACHMENTS_PER_MESSAGE })}
      </span>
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
