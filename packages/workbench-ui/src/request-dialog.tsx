// 说一句就行 (06 §16.20.1 第 29～32 条; 01 §10.21; design PC-新建工单-说一句, -各种状态 1, 2, 10～12): one box
// for what is wrong, what a person may fill in themselves, and a report that waits to be told where
// its code is.
import {
  ATTACHMENTS_PER_REQUEST,
  REQUEST_TEXT_MAX,
  TICKET_FILE_TYPES,
  isRecording,
  type CreateRequest,
  type ProjectFixer,
  type RequestFields,
  type RequestView,
  type TicketFile,
} from '@cloudcraft/core-protocol';
import {
  ArrowUpIcon,
  ChevronDownIcon,
  CloseIcon,
  ImageIcon,
  PaperclipIcon,
  Pick,
  ScrollArea,
  VideoIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AiOrb } from './ai-colleague.tsx';
import { sizeLabel } from './evidence-retention.tsx';
import {
  AskBlock,
  Finding,
  useRequest,
  useRun,
  type RequestWorld,
  type Unread,
} from './request-view.tsx';
import { RequestFileRow, useRequestFiles, type UploadFile } from './ticket-files.tsx';
import { shortTime } from './ticket-map.ts';

const errText = (e: unknown) => (e as { message?: string }).message ?? String(e);

/** Somewhere a ticket can be made. */
export interface CodePlace {
  id: string;
  name: string;
  /** has a writable repository, so a bot can work on it */
  ready: boolean;
  /** every environment registered for it, in its own order */
  envs: { code: string; name: string; url: string; tier: string }[];
  /** its Bot runs on a model that may see pictures; read when a picture is added */
  seesPictures: () => Promise<boolean>;
}

const PRIORITIES = ['P1', 'P2', 'P3'] as const;
/** left to the AI, or to the default */
const AUTO = '';
/** reproduced by tests only */
const NO_ENV = '-';

export function NewRequestDialog(p: {
  places: CodePlace[];
  me: string;
  meId: string;
  loadFixers: (projectId: string) => Promise<ProjectFixer[]>;
  onUpload: UploadFile;
  onSubmit: (v: CreateRequest) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  // sent again after a lost answer, it is still the same report
  const [id] = useState(() => crypto.randomUUID());
  const files = useRequestFiles(p.onUpload);
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [more, setMore] = useState(false);
  const [placeId, setPlaceId] = useState(AUTO);
  const [priority, setPriority] = useState<string>(AUTO);
  const [fixers, setFixers] = useState<ProjectFixer[]>([]);
  const [fixerId, setFixerId] = useState(AUTO);
  const [env, setEnv] = useState(AUTO);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = p.places.filter((x) => x.ready);
  const place = ready.find((x) => x.id === placeId);
  // who can fix and where it can be reproduced belong to the place
  const { loadFixers } = p;
  useEffect(() => {
    setFixers([]);
    setFixerId(AUTO);
    setEnv(AUTO);
    if (!placeId) return;
    let live = true;
    loadFixers(placeId).then(
      (xs) => live && setFixers(xs),
      () => {},
    );
    return () => void (live = false);
  }, [placeId, loadFixers]);

  const only = place ?? (ready.length === 1 ? ready[0] : undefined);
  const picture = files.files.some((x) => !isRecording(x.file.type));
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    setSeen(false);
    if (!only || !picture) return;
    let live = true;
    only.seesPictures().then(
      (v) => live && setSeen(v),
      () => {},
    );
    return () => void (live = false);
  }, [only?.id, picture]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const fields: RequestFields = {
      ...(place ? { project_id: place.id } : {}),
      ...(priority ? { priority: priority as (typeof PRIORITIES)[number] } : {}),
      ...(fixerId ? { assignee_user_id: fixerId } : {}),
      ...(env ? { repro_env_code: env === NO_ENV ? null : env } : {}),
    };
    try {
      await p.onSubmit({
        id,
        text: text.trim(),
        file_ids: files.files.map((x) => x.id),
        ...(Object.keys(fields).length ? { fields } : {}),
      });
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  const { onClose } = p;
  useEffect(() => {
    // an Escape that only ends typing Chinese stays with the input method
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !e.isComposing && !busy && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [busy, onClose]);

  // the one who says it looks at the result, unless they may not fix there
  const mine = !fixers.length || fixers.some((x) => x.user_id === p.meId);
  const envs = place?.envs ?? [];
  const firstEnv = envs.find((x) => x.tier === 'test_gate');
  const field = <K extends string>(
    label: string,
    value: K,
    options: readonly (readonly [K, string])[],
    onChange: (v: K) => void,
    // still AI's to find out, not a value that already stands
    left: boolean,
    disabled = false,
  ) => (
    <div className="row g8">
      <span className="f13 t2 wb-req-k">{label}</span>
      <Pick
        className={`cc-select-sm${left ? ' is-auto' : ''}`}
        style={{ flex: 1, minWidth: 0 }}
        value={value}
        label={label}
        options={options}
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  );
  // pictures that are all there show as pictures; a recording, or one still going or refused, says so
  const plain = files.files.every((x) => x.preview && x.failed === undefined);
  const full = files.files.length >= ATTACHMENTS_PER_REQUEST;
  return createPortal(
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div
        className="cc-dialog wb-dlg wb-req"
        role="dialog"
        aria-modal="true"
        aria-label={t('request.title')}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (!busy) files.add(e.dataTransfer.files);
        }}
      >
        <div className="row g10">
          <AiOrb size={32} />
          <span className="f18 w7 grow">{t('request.title')}</span>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon width={15} height={15} />
          </button>
        </div>
        <div className="wb-req-box">
          <textarea
            autoFocus
            rows={3}
            maxLength={REQUEST_TEXT_MAX}
            aria-label={t('request.title')}
            placeholder={t('request.placeholder')}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              if (busy || !e.clipboardData.files.length) return;
              e.preventDefault();
              files.add(e.clipboardData.files);
            }}
          />
          {files.files.length && !plain ? (
            <ScrollArea viewportClassName="wb-req-files">
              {files.files.map((x) => (
                <RequestFileRow
                  key={x.id}
                  file={x}
                  seen={seen}
                  busy={busy}
                  onRetry={() => files.retry(x.id)}
                  onRemove={() => files.remove(x.id)}
                />
              ))}
            </ScrollArea>
          ) : null}
          <div className="row g10 wb-req-tools">
            {plain && files.files.length ? (
              <div className="row g8 wrap">
                {files.files.map((x) => (
                  <span key={x.id} className="wb-req-shot" title={x.file.name}>
                    <img src={x.preview} alt={x.file.name} />
                    {x.share !== undefined ? (
                      <span className="cc-progress">
                        <i style={{ width: `${Math.round(x.share * 100)}%` }} />
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="cc-close"
                      aria-label={t('request.files.remove', { name: x.file.name })}
                      disabled={busy}
                      onClick={() => files.remove(x.id)}
                    >
                      <CloseIcon width={10} height={10} />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <span className={`f12 grow ${files.refused ? 'wb-file-refused' : 't3'}`}>
              {files.refused ?? t('request.files.hint')}
            </span>
            <input
              ref={input}
              type="file"
              hidden
              multiple
              accept={TICKET_FILE_TYPES.join(',')}
              onChange={(e) => {
                files.add(e.target.files ?? []);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="wb-req-clip"
              title={t('request.files.add')}
              aria-label={t('request.files.add')}
              disabled={busy || full}
              onClick={() => input.current?.click()}
            >
              <PaperclipIcon width={17} height={17} />
            </button>
          </div>
        </div>
        {more ? (
          <div className="col g8 wb-req-more">
            {field(
              t('request.f.place'),
              placeId,
              [[AUTO, t('request.f.place.auto')], ...ready.map((x) => [x.id, x.name] as const)],
              setPlaceId,
              !placeId,
            )}
            {field(
              t('request.f.priority'),
              priority,
              [
                [AUTO, t('request.f.priority.auto')],
                ...PRIORITIES.map((x) => [x, t(`request.f.priority.${x}`)] as const),
              ],
              setPriority,
              !priority,
            )}
            {field(
              t('request.f.reviewer'),
              fixerId,
              [
                [AUTO, t(mine ? 'request.me' : 'request.f.reviewer.auto', { name: p.me })],
                ...fixers
                  .filter((x) => x.user_id !== p.meId)
                  .map((x) => [x.user_id, x.name] as const),
              ],
              setFixerId,
              !fixerId && !mine,
              !fixers.length,
            )}
            {field(
              t('request.f.env'),
              env,
              [
                [AUTO, firstEnv?.name ?? t('request.f.env.auto')],
                ...envs.filter((x) => x !== firstEnv).map((x) => [x.code, x.name] as const),
                ...(envs.length ? [[NO_ENV, t('request.f.env.none')] as const] : []),
              ],
              setEnv,
              false,
              !envs.length,
            )}
            <div className="f12 t3">{t('request.f.note')}</div>
          </div>
        ) : null}
        {error ? <div className="wb-err">{error}</div> : null}
        <div className="row g10" style={{ marginTop: 16 }}>
          <button
            type="button"
            className="row g4 f13 t3 rv-plain"
            aria-expanded={more}
            onClick={() => setMore(!more)}
          >
            {t('request.more')}
            <ChevronDownIcon
              width={13}
              height={13}
              style={more ? { transform: 'rotate(180deg)' } : undefined}
            />
          </button>
          <span className="f12 grow wb-file-refused" style={{ textAlign: 'right' }}>
            {files.failed ? t('request.files.bad') : null}
          </span>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            style={{ padding: '0 22px' }}
            disabled={
              busy || files.busy || files.failed > 0 || !(text.trim() || files.files.length)
            }
            onClick={() => void submit()}
          >
            <ArrowUpIcon width={14} height={14} strokeWidth={2.4} />
            {t('request.submit')}
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}

const FileRow = ({ file }: { file: TicketFile }) => (
  <div className="wb-file">
    <span className="wb-file-ic">
      {isRecording(file.content_type) ? (
        <VideoIcon width={15} height={15} />
      ) : (
        <ImageIcon width={15} height={15} />
      )}
    </span>
    <div className="col grow" style={{ minWidth: 0 }}>
      <span className="f13 w6 ell">{file.name}</span>
      <span className="f12 wb-file-sub">{sizeLabel(file.size_bytes)}</span>
    </div>
  </div>
);

/** Instead of a report that cannot be shown; whether it was deleted or is not theirs to see is one sentence. */
export function RequestUnread(p: { unread: Unread; onRetry: () => void }) {
  const t = useT();
  const { unread } = p;
  return (
    <div className="cc-empty wb-req-unread" role="status">
      <span>{unread.gone ? t('request.gone') : unread.why}</span>
      {unread.gone ? null : (
        <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onRetry}>
          {t('request.retry')}
        </button>
      )}
    </div>
  );
}

/** What was said, what is being looked for, and what it asks. */
function RequestBody(p: {
  r: RequestView;
  onNext: (r: RequestView) => void;
  world: RequestWorld;
  sourceName: (connectorId: string) => string;
  onDrop: (r: RequestView) => Promise<void>;
}) {
  const t = useT();
  const { r, world: w } = p;
  const { busy, error, run } = useRun();
  const by = r.created_by ? w.nameOf(r.created_by) : p.sourceName(r.source?.connector_id ?? '');
  return (
    <>
      <div className="col g6" style={{ alignItems: 'flex-end' }}>
        {r.text ? <div className="wb-me">{r.text}</div> : null}
        {r.files.length ? (
          <div className="col g6 wb-req-got">
            {r.files.map((f) => (
              <FileRow key={f.id} file={f} />
            ))}
          </div>
        ) : null}
        <span className="f12 t3">
          {by} · {shortTime(r.created_at, t)}
        </span>
      </div>
      {r.masked ? <span className="f12 t3">{t('request.masked')}</span> : null}
      {r.status === 'finding' ? <Finding r={r} /> : <AskBlock r={r} world={w} onNext={p.onNext} />}
      {r.can.answer ? (
        <button
          type="button"
          className="f12 t3 rv-plain"
          style={{ alignSelf: 'flex-end' }}
          disabled={busy}
          onClick={() => void run(() => p.onDrop(r))}
        >
          {t('request.drop')}
        </button>
      ) : null}
      {error ? <div className="wb-err">{error}</div> : null}
    </>
  );
}

/** The same inside a task's page, whose head and foot are the page's own (docs/10 §17.16 第 33 条). */
export function RequestInside(p: {
  id: string;
  world: RequestWorld;
  sourceName: (connectorId: string) => string;
  /** it became a ticket */
  onTicket: (r: RequestView) => void;
  onDrop: (r: RequestView) => Promise<void>;
}) {
  const [r, setR, { unread, read }] = useRequest(p.world, p.id);
  const made = r?.ticket ? r : null;
  const tell = useRef(p.onTicket);
  tell.current = p.onTicket;
  useEffect(() => {
    if (made) tell.current(made);
  }, [made]);
  if (!r) return unread ? <RequestUnread unread={unread} onRetry={read} /> : null;
  return <RequestBody r={r} onNext={setR} {...p} />;
}

/** A report before its ticket is made (or, for whoever asked another to look, instead of it). */
export function RequestPane(p: {
  id: string;
  world: RequestWorld;
  /** the source it was collected from */
  sourceName: (connectorId: string) => string;
  /** it became a ticket */
  onTicket: (r: RequestView) => void;
  onDrop: (r: RequestView) => Promise<void>;
  /** 回到来的地方 */
  back?: React.ReactNode;
}) {
  const t = useT();
  const { world: w, onTicket } = p;
  const [r, setR, { unread, read }] = useRequest(w, p.id);
  const made = r?.ticket ? r : null;
  const tell = useRef(onTicket);
  tell.current = onTicket;
  useEffect(() => {
    if (made) tell.current(made);
  }, [made]);
  if (!r)
    return (
      <main className="glass panel col grow wb-main">
        {p.back ? <header className="wb-head row">{p.back}</header> : null}
        {unread ? <RequestUnread unread={unread} onRetry={read} /> : null}
      </main>
    );
  const state = r.progress
    ? null
    : t(
        r.status !== 'finding'
          ? 'request.wait.sub'
          : r.looking?.for === 'same'
            ? 'same.finding'
            : 'request.finding',
      );
  return (
    <main className="glass panel col grow wb-main">
      <header className="wb-head">
        <div className="row g8">
          {p.back}
          <h1 className="ell">{r.title}</h1>
        </div>
        <div className="f12 t3" style={{ marginTop: 2 }}>
          {[r.source?.key, state].filter(Boolean).join(' · ')}
        </div>
      </header>
      <ScrollArea style={{ flex: 1, minHeight: 0 }}>
        <div className="col g14 wb-req-pane">
          <RequestBody r={r} onNext={setR} {...p} />
        </div>
      </ScrollArea>
    </main>
  );
}
