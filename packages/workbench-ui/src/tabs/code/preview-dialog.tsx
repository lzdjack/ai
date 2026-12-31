// The large preview over the code and evidence tabs (designs PC-完整文件与证据预览, PC-证据大图对照):
// the whole fixed file with its changes in place, and the screenshots before / after side by side.
import type { ReplayFile, RoundImage, RoundRecord, RoundVideo } from '@cloudcraft/core-protocol';
import {
  CheckBoldIcon,
  CheckIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  ExpandIcon,
  FileIcon,
  ImageIcon,
  LockIcon,
  PauseIcon,
  PlayIcon,
  ScrollArea,
  Seg,
  UndoIcon,
  useT,
  WarnIcon,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { fileSymbols, fullLines, type DiffLine } from '../../diff-map.ts';
import {
  clock,
  posterOf,
  imageLabel,
  imagePairs,
  relatedEvidence,
  stepText,
  videoName,
  VIDEOS,
  type ImagePair,
} from '../../round-map.ts';
import {
  CodeText,
  FileMark,
  locationOf,
  Missing,
  useFiles,
  type CodeLocation,
  type ReviewCalls,
} from '../../review-parts.tsx';
import { useTree, type DiffBase } from './ticket-code.tsx';

export interface PreviewStart {
  mode: 'code' | 'image';
  /** file: "<repo>/<path>" */
  file?: string;
  line?: number | null;
  /** screenshot or recording name */
  image?: string;
  /** where to start a recording, ms */
  at?: number;
}

type Side = RoundImage['side'];

export function PreviewDialog(p: {
  ticketNo: string;
  record: RoundRecord;
  vs: DiffBase;
  calls: ReviewCalls;
  start: PreviewStart;
  onMark: (name: string, seen: boolean) => void;
  /** the caller reviews this round */
  onRejectLine?: (l: CodeLocation) => void;
  onRejectImage?: (label: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const r = p.record;
  const tree = useTree(r, p.vs, p.calls);
  const files = tree.flatMap((x) => x.files).filter((f) => f.diff?.full);
  const pairs = imagePairs(r.images, t);
  const [mode, setMode] = useState(p.start.mode);
  const file = files.find((f) => f.key === p.start.file) ?? files[0] ?? null;
  const [line, setLine] = useState<DiffLine | null>(null);
  const videos = r.videos;
  const startVideo = videos.find((v) => videoName(v.side) === p.start.image);
  const startPair = startVideo
    ? VIDEOS
    : pairs.findIndex((x) => [x.before?.name, x.after?.name].includes(p.start.image));
  const [pair, setPair] = useState(
    startVideo ? VIDEOS : pairs.length ? Math.max(0, startPair) : VIDEOS,
  );
  const strip = relatedEvidence(pairs, videos, t);
  const isVideo = pair === VIDEOS && videos.length > 0;
  const cur = isVideo ? null : (pairs[Math.max(0, pair)] ?? null);
  const startSide = startVideo?.side ?? (cur?.before?.name === p.start.image ? 'before' : 'after');
  const [single, setSingle] = useState<RoundImage['side'] | null>(null);
  const [focus, setFocus] = useState<RoundImage['side']>(startSide);
  const urls = useFiles(
    r.images.map((x) => (x.purged ? null : x.evidence_id)),
    p.calls.image,
  );
  const url = (x: RoundImage | null) => {
    const u = x?.evidence_id ? urls[x.evidence_id] : undefined;
    return u && u !== 'loading' && u !== 'failed' ? u : null;
  };
  const focused = cur?.[focus] ?? cur?.after ?? cur?.before ?? null;
  const seen = new Set(r.seen);
  const evidenceN = r.images.length + videos.length;
  const [now, setNow] = useState(p.start.at ?? 0);
  const vid = isVideo ? (videos.find((v) => v.side === focus) ?? videos[0]!) : null;
  // what the header buttons act on: the focused screenshot or recording
  const target = vid
    ? vid.video_id && !vid.purged
      ? {
          name: videoName(vid.side),
          side: vid.side,
          label: `${t('rv.ev.video')} ${clock(now)}`,
        }
      : null
    : focused && url(focused)
      ? { name: focused.name, side: focused.side, label: imageLabel(focused, t) }
      : null;
  const sideTag = (side: Side) => t(side === 'after' ? 'rv.ev.tag_after' : 'rv.ev.tag_before');
  const lines = useMemo(() => (file?.diff ? fullLines(file.diff) : null), [file?.diff]);
  // opened at a line of the tab: pick the same one here
  useEffect(() => {
    if (p.start.line && lines) setLine(lines.find((l) => l.new === p.start.line) ?? null);
  }, [lines, p.start.line]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && p.onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [p.onClose]);
  const fileLines = lines?.filter((l) => l.new !== null).length ?? 0;
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div
        className="cc-dialog rv-pv"
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'code' ? (file?.path ?? '') : t('rv.pv.images')}
      >
        <div className="row g10 rv-pv-hd">
          {mode === 'code' && file ? (
            <>
              <FileMark status={file.status} size={20} />
              <span className="mono f14 w7 ell" title={file.path}>
                {file.path}
              </span>
              <span className="wb-tag is-gray">{t('rv.pv.lines', { n: fileLines })}</span>
              {file.diff!.added ? (
                <span className="f12 num w6 wb-add">+{file.diff!.added}</span>
              ) : null}
              {file.diff!.deleted ? (
                <span className="f12 num w6 wb-del">−{file.diff!.deleted}</span>
              ) : null}
            </>
          ) : (
            <>
              <span
                className="wb-icbox is-blue"
                style={{ width: 24, height: 24, borderRadius: 7, flex: 'none' }}
              >
                <ImageIcon />
              </span>
              <span className="f14 w7 ell">
                {t('rv.pv.image_title', { no: p.ticketNo, n: r.round_no })}
              </span>
              <span className="wb-tag is-gray">{t('rv.pv.count', { n: evidenceN })}</span>
            </>
          )}
          {file && evidenceN ? (
            <Seg
              size="sm"
              value={mode}
              onChange={setMode}
              items={[
                { key: 'code', label: t('rv.pv.code') },
                { key: 'image', label: t('rv.pv.images_n', { n: evidenceN }) },
              ]}
            />
          ) : null}
          <span className="grow" />
          {mode === 'code' && file && line ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-glass"
              onClick={() =>
                void navigator.clipboard?.writeText(
                  `${file.path}${line.new ? `:${line.new}` : ''}\n${line.text}`,
                )
              }
            >
              <CopyIcon width={13} height={13} />
              {line.new !== null ? t('rv.pv.copy', { n: line.new }) : t('rv.code.copy_ref')}
            </button>
          ) : null}
          {mode === 'image' && target ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-glass"
              onClick={() => p.onMark(target.name, !seen.has(`evidence:${target.name}`))}
            >
              <CheckBoldIcon width={13} height={13} />
              {t(seen.has(`evidence:${target.name}`) ? 'rv.pv.unmark' : 'rv.pv.mark', {
                side: sideTag(target.side),
              })}
            </button>
          ) : null}
          {mode === 'code' && file && p.onRejectLine ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-danger-solid"
              disabled={!line}
              title={line ? undefined : t('rv.pv.pick_line')}
              onClick={() =>
                line && p.onRejectLine!(locationOf(file.repo, file.path, file.status, line))
              }
            >
              <UndoIcon width={13} height={13} />
              {t('rv.pv.reject')}
            </button>
          ) : null}
          {mode === 'image' && target && p.onRejectImage ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-danger-solid"
              onClick={() => p.onRejectImage!(`${sideTag(target.side)} · ${target.label}`)}
            >
              <UndoIcon width={13} height={13} />
              {t('rv.pv.reject')}
            </button>
          ) : null}
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon width={15} height={15} />
          </button>
        </div>
        {mode === 'code' ? (
          file && lines ? (
            <CodeMode
              path={file.path}
              lines={lines}
              line={line}
              onLine={setLine}
              at={p.start.line ?? null}
              strip={strip}
              onImages={
                evidenceN
                  ? (side) => {
                      setPair(strip[0]?.pair ?? VIDEOS);
                      if (side) {
                        setFocus(side);
                        if (single) setSingle(side);
                      }
                      setMode('image');
                    }
                  : undefined
              }
            />
          ) : (
            <div className="rv-file-missing grow">
              <Missing title={t('rv.code.missing')} icon={<LockIcon width={13} height={13} />}>
                {t(
                  tree.some((x) => x.state === 'loading')
                    ? 'rv.loading'
                    : 'rv.code.file_missing.snapshot',
                )}
              </Missing>
            </div>
          )
        ) : (
          <div className="row grow rv-pv-bd">
            <div className="col rv-pv-side">
              <div className="f11 t3 w7 rv-pv-side-t">{t('rv.pv.all', { n: evidenceN })}</div>
              <ScrollArea className="grow" style={{ minHeight: 0 }}>
                <div className="col g6">
                  {videos.map((v) => (
                    <button
                      key={`video:${v.side}`}
                      type="button"
                      className={`rv-ez${isVideo ? ' is-on' : ''}`}
                      onClick={() => {
                        setPair(VIDEOS);
                        setFocus(v.side);
                        if (single) setSingle(v.side);
                      }}
                    >
                      <span className={`wb-tag is-${v.side === 'after' ? 'green' : 'orange'}`}>
                        {t(v.side === 'after' ? 'rv.pv.after' : 'rv.pv.before')}
                      </span>
                      <span className="col grow" style={{ minWidth: 0 }}>
                        <span className="f12 w6 ell">
                          {t('rv.ev.video_tag', {
                            side: sideTag(v.side),
                            time: clock(v.duration_ms),
                          })}
                        </span>
                        <span className={`f11 ${isVideo ? 'wb-link' : 't3'}`}>
                          {isVideo
                            ? t(v.side === 'after' ? 'rv.pv.on_right' : 'rv.pv.on_left')
                            : t(
                                seen.has(`evidence:${videoName(v.side)}`)
                                  ? 'wb.delivery.seen'
                                  : 'wb.delivery.unseen',
                              )}
                        </span>
                      </span>
                    </button>
                  ))}
                  {r.images.map((x) => {
                    const i = pairs.findIndex((y) => y.before === x || y.after === x);
                    return (
                      <button
                        key={`${x.side}:${x.name}`}
                        type="button"
                        className={`rv-ez${i === pair ? ' is-on' : ''}`}
                        onClick={() => {
                          setPair(i);
                          setFocus(x.side);
                          if (single) setSingle(x.side);
                        }}
                      >
                        <span className={`wb-tag is-${x.side === 'after' ? 'green' : 'orange'}`}>
                          {t(x.side === 'after' ? 'rv.pv.after' : 'rv.pv.before')}
                        </span>
                        <span className="col grow" style={{ minWidth: 0 }}>
                          <span className="f12 w6 ell">{imageLabel(x, t)}</span>
                          <span className={`f11 ${i === pair ? 'wb-link' : 't3'}`}>
                            {i === pair
                              ? t(x.side === 'after' ? 'rv.pv.on_right' : 'rv.pv.on_left')
                              : t(
                                  seen.has(`evidence:${x.name}`)
                                    ? 'wb.delivery.seen'
                                    : 'wb.delivery.unseen',
                                )}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </ScrollArea>
            </div>
            <div className="col grow" style={{ minWidth: 0 }}>
              <div className="row g10 rv-pv-tools">
                <Seg
                  size="xs"
                  value={single ? 'one' : 'both'}
                  onChange={(k) => setSingle(k === 'one' ? focus : null)}
                  items={[
                    { key: 'both', label: t('rv.pv.both') },
                    { key: 'one', label: t('rv.pv.one') },
                  ]}
                />
                <span className="grow" />
                {vid ? (
                  <Downloads ticketNo={p.ticketNo} video={vid} calls={p.calls} />
                ) : focused && url(focused) ? (
                  <a
                    className="row g6 f12 wb-link"
                    href={url(focused)!}
                    download={`${p.ticketNo}-${focused.name}.png`}
                  >
                    <DownloadIcon />
                    {t('rv.pv.download')}
                  </a>
                ) : null}
              </div>
              {isVideo ? (
                <Player
                  record={r}
                  calls={p.calls}
                  single={single}
                  focus={focus}
                  onFocus={setFocus}
                  seen={seen}
                  now={now}
                  onNow={setNow}
                />
              ) : cur ? (
                <div className={`rv-ez-split${single ? ' is-one' : ''}`}>
                  {(single ? [single] : (['before', 'after'] as const)).map((side) => (
                    <Pane
                      key={side}
                      side={side}
                      pair={cur}
                      url={url(cur[side])}
                      focused={!single && focused?.side === side}
                      seen={!!cur[side] && seen.has(`evidence:${cur[side]!.name}`)}
                      note={paneNote(r, side, t)}
                      onFocus={() => setFocus(side)}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

/** What the browser run says about this side: the assertion that failed, or that all steps passed. */
function paneNote(r: RoundRecord, side: 'before' | 'after', t: Translate) {
  const steps = r.browser?.steps ?? [];
  const bad = steps.find((s) => s[side] && !s[side]!.ok);
  if (bad) {
    const x = bad[side]!;
    return {
      ok: false,
      text: t('rv.pv.step_failed', {
        step: stepText(bad.plan, t),
        why:
          x.actual !== null
            ? t('rv.ev.actual', { text: x.actual.slice(0, 80) })
            : (x.error ?? t('rv.ev.failed')),
      }),
    };
  }
  const ran = steps.filter((s) => s[side]).length;
  return ran ? { ok: side === 'after', text: t('rv.pv.all_ok', { n: ran }) } : null;
}

function Pane(p: {
  side: 'before' | 'after';
  pair: ImagePair;
  url: string | null;
  focused: boolean;
  seen: boolean;
  note: { ok: boolean; text: string } | null;
  onFocus: () => void;
}) {
  const t = useT();
  const after = p.side === 'after';
  const x = p.pair[p.side];
  return (
    <div className="rv-ez-pane" onClick={p.onFocus}>
      <div className="row g6">
        <span className={`wb-tag is-${after ? 'green' : 'orange'}`}>
          {t(after ? 'rv.ev.tag_after' : 'rv.ev.tag_before')}
        </span>
        <span className="f13 w7 ell grow">{p.pair.label}</span>
        {x ? (
          <span className={`f11 ${p.seen ? 't3' : 'w6 wb-link'}`}>
            {t(p.seen ? 'wb.delivery.seen' : 'wb.delivery.unseen')}
          </span>
        ) : null}
      </div>
      <div className={`rv-ez-frame${after ? ' is-ok' : ''}${p.focused ? ' is-focus' : ''}`}>
        {p.url ? (
          <img src={p.url} alt="" />
        ) : (
          <span className="col rv-gone">
            <ImageIcon width={22} height={22} />
            <span className="f13 w6">
              {t(!x ? 'rv.pv.no_side' : x.purged ? 'rv.ev.gone.purged' : 'rv.ev.gone.failed')}
            </span>
          </span>
        )}
      </div>
      {p.note ? (
        <div className={`row g6 f12 t2 rv-ez-note${p.note.ok ? ' is-ok' : ''}`} title={p.note.text}>
          {p.note.ok ? (
            <CheckIcon width={14} height={14} style={{ color: 'var(--ink-green)' }} />
          ) : (
            <WarnIcon width={14} height={14} style={{ color: 'var(--ink-orange)' }} />
          )}
          <span className="ell">{p.note.text}</span>
        </div>
      ) : null}
    </div>
  );
}

const RATES = [1, 1.5, 2, 0.5];

/**
 * The before / after recordings played together on one clock (design PC-证据大图对照): the bar under
 * them plays, seeks and changes speed for both; where a step acted, a ring is drawn over the page
 * from replay.json (06 §5.2).
 */
function Player(p: {
  record: RoundRecord;
  calls: ReviewCalls;
  single: Side | null;
  focus: Side;
  onFocus: (s: Side) => void;
  seen: Set<string>;
  now: number;
  onNow: (ms: number) => void;
}) {
  const t = useT();
  const r = p.record;
  const live = (v: RoundVideo) => !v.purged && v.video_id !== null;
  const urls = useFiles(
    [
      ...r.videos.map((v) => (live(v) ? v.video_id : null)),
      ...r.videos.map((v) => (live(v) ? posterOf(r.images, v.side) : null)),
    ],
    p.calls.image,
  );
  const readReplay = useCallback(
    (id: string) =>
      p.calls
        .image(id)
        .then((u) => fetch(u))
        .then((x) => x.json() as Promise<ReplayFile>),
    [p.calls],
  );
  const replays = useFiles(
    r.videos.map((v) => (live(v) ? v.replay_id : null)),
    readReplay,
  );
  const els = useRef<Partial<Record<Side, HTMLVideoElement | null>>>({});
  const at = useRef(p.now);
  at.current = p.now;
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const total = Math.max(0, ...r.videos.map((v) => v.duration_ms));
  const each = (f: (v: HTMLVideoElement) => void) =>
    Object.values(els.current).forEach((v) => v && f(v));
  const seek = (ms: number) => {
    each((v) => {
      v.currentTime = ms / 1000;
      if (playing && v.paused && v.currentTime < v.duration) void v.play().catch(() => undefined);
    });
    p.onNow(ms);
  };
  const play = () => {
    if (playing) {
      each((v) => v.pause());
      setPlaying(false);
      return;
    }
    if (at.current >= total - 100) seek(0);
    each((v) => {
      v.playbackRate = rate;
      if (v.currentTime < v.duration) void v.play().catch(() => undefined);
    });
    setPlaying(true);
  };
  // the clock follows the recording that runs longest; both stopped is the end
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const tick = () => {
      const vs = Object.values(els.current).filter((v): v is HTMLVideoElement => !!v);
      p.onNow(Math.max(0, ...vs.map((v) => v.currentTime * 1000)));
      if (vs.length && vs.every((v) => v.paused || v.ended)) setPlaying(false);
      else id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing]);
  const sides = p.single ? [p.single] : (['before', 'after'] as const);
  const pct = total ? Math.min(100, (p.now / total) * 100) : 0;
  return (
    <>
      <div className={`rv-ez-split${p.single ? ' is-one' : ''}`}>
        {sides.map((side) => {
          const v = r.videos.find((x) => x.side === side) ?? null;
          const after = side === 'after';
          const u = v ? urls[v.video_id ?? ''] : undefined;
          const src = u && u !== 'loading' && u !== 'failed' ? u : null;
          const cover = urls[posterOf(r.images, side) ?? ''];
          const rp = v?.replay_id ? replays[v.replay_id] : undefined;
          const steps = rp && typeof rp === 'object' ? rp.steps : [];
          const hits = steps.filter((s) => s.box && s.start_ms <= p.now && p.now <= s.end_ms + 800);
          const step = steps.findLast((s) => s.start_ms <= p.now);
          const plan = step ? r.browser?.steps[step.step]?.plan : undefined;
          const name = videoName(side);
          const seen = p.seen.has(`evidence:${name}`);
          const note = paneNote(r, side, t);
          const gone = !v
            ? 'rv.pv.no_video'
            : v.purged
              ? 'rv.ev.video_gone.purged'
              : !v.video_id
                ? v.no_video
                  ? `rv.pv.no_video.${v.no_video}`
                  : 'rv.ev.video_gone.lost'
                : u === 'failed'
                  ? 'rv.ev.video_gone.failed'
                  : null;
          return (
            <div key={side} className="rv-ez-pane" onClick={() => p.onFocus(side)}>
              <div className="row g6">
                <span className={`wb-tag is-${after ? 'green' : 'orange'}`}>
                  {t(after ? 'rv.ev.tag_after' : 'rv.ev.tag_before')}
                </span>
                <span className="f13 w7 ell grow">{t('rv.ev.video')}</span>
                {v && !gone ? (
                  <span className={`f11 ${seen ? 't3' : 'w6 wb-link'}`}>
                    {t(seen ? 'wb.delivery.seen' : 'wb.delivery.unseen')}
                  </span>
                ) : null}
              </div>
              <div
                className={`rv-ez-frame${after ? ' is-ok' : ''}${!p.single && p.focus === side ? ' is-focus' : ''}`}
              >
                {gone ? (
                  <span className="col rv-gone">
                    <PlayIcon width={22} height={22} />
                    <span className="f13 w6">{t(gone)}</span>
                  </span>
                ) : (
                  <div
                    className="rv-vid"
                    style={
                      rp && typeof rp === 'object'
                        ? { aspectRatio: `${rp.viewport.width} / ${rp.viewport.height}` }
                        : undefined
                    }
                  >
                    {src ? (
                      <video
                        ref={(el) => {
                          els.current[side] = el;
                        }}
                        src={src}
                        poster={cover === 'loading' || cover === 'failed' ? undefined : cover}
                        muted
                        playsInline
                        preload="auto"
                        onLoadedMetadata={(e) => {
                          // going to a time takes the cover away: at the start it stays
                          if (at.current) e.currentTarget.currentTime = at.current / 1000;
                        }}
                      />
                    ) : null}
                    {hits.map((s) => (
                      <span
                        key={s.step}
                        className={`rv-hit${s.ok ? '' : ' is-bad'}`}
                        style={{
                          left: `${s.box!.x * 100}%`,
                          top: `${s.box!.y * 100}%`,
                          width: `${s.box!.w * 100}%`,
                          height: `${s.box!.h * 100}%`,
                        }}
                      />
                    ))}
                    <span className={`wb-shot-tag${after ? ' is-ok' : ''}`}>
                      {t('rv.ev.video_tag', {
                        side: t(after ? 'rv.ev.tag_after' : 'rv.ev.tag_before'),
                        time: clock(Math.min(p.now, v!.duration_ms)),
                      })}
                      {plan ? ` · ${stepText(plan, t)}` : ''}
                    </span>
                    <button
                      type="button"
                      className="wb-shot-play rv-plain"
                      aria-label={t(playing ? 'rv.pv.pause' : 'rv.pv.play')}
                      onClick={(e) => {
                        e.stopPropagation();
                        play();
                      }}
                    >
                      {playing ? (
                        <PauseIcon width={12} height={12} />
                      ) : (
                        <PlayIcon width={12} height={12} />
                      )}
                    </button>
                  </div>
                )}
              </div>
              {note ? (
                <div
                  className={`row g6 f12 t2 rv-ez-note${note.ok ? ' is-ok' : ''}`}
                  title={note.text}
                >
                  {note.ok ? (
                    <CheckIcon width={14} height={14} style={{ color: 'var(--ink-green)' }} />
                  ) : (
                    <WarnIcon width={14} height={14} style={{ color: 'var(--ink-orange)' }} />
                  )}
                  <span className="ell">{note.text}</span>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {r.videos.some(live) ? (
        <div className="row g12 rv-player">
          <button
            type="button"
            className="rv-player-btn"
            aria-label={t(playing ? 'rv.pv.pause' : 'rv.pv.play')}
            onClick={play}
          >
            {playing ? <PauseIcon width={14} height={14} /> : <PlayIcon width={14} height={14} />}
          </button>
          <span className="mono f14 w7 num">{clock(p.now)}</span>
          <input
            type="range"
            className="grow rv-seek"
            min={0}
            max={total}
            step={100}
            value={Math.min(p.now, total)}
            aria-label={t('rv.pv.seek')}
            style={{ '--p': `${pct}%` } as CSSProperties}
            onChange={(e) => seek(Number(e.currentTarget.value))}
          />
          <span className="mono f13 t3 num">{clock(total)}</span>
          <button
            type="button"
            className="mono f12 w7 rv-rate"
            aria-label={t('rv.pv.rate')}
            onClick={() => {
              const next = RATES[(RATES.indexOf(rate) + 1) % RATES.length]!;
              setRate(next);
              each((v) => (v.playbackRate = next));
            }}
          >
            {rate.toFixed(1)}x
          </button>
        </div>
      ) : null}
    </>
  );
}

/** The focused side's recording, and its trace when the run was kept for a closer look. */
function Downloads(p: { ticketNo: string; video: RoundVideo; calls: ReviewCalls }) {
  const t = useT();
  const v = p.video;
  const save = (id: string, name: string) =>
    void p.calls.image(id).then((u) => {
      const a = document.createElement('a');
      a.href = u;
      a.download = `${p.ticketNo}-${name}`;
      a.click();
    });
  const side = v.side === 'before' ? 'base' : 'head';
  return (
    <span className="row g12">
      {v.trace_id && !v.trace_purged ? (
        <button
          type="button"
          className="row g6 f12 wb-link rv-plain"
          title={t('rv.pv.trace_hint')}
          onClick={() => save(v.trace_id!, `${side}-trace.zip`)}
        >
          <DownloadIcon />
          {t('rv.pv.download_trace')}
        </button>
      ) : null}
      {v.video_id && !v.purged ? (
        <button
          type="button"
          className="row g6 f12 wb-link rv-plain"
          onClick={() => save(v.video_id!, `${side}-replay.mp4`)}
        >
          <DownloadIcon />
          {t('rv.pv.download_video')}
        </button>
      ) : null}
    </span>
  );
}

const CHUNK = 200;

function CodeMode(p: {
  path: string;
  lines: DiffLine[];
  line: DiffLine | null;
  onLine: (l: DiffLine | null) => void;
  /** the line to open at; without one, the first change */
  at: number | null;
  strip: ReturnType<typeof relatedEvidence>;
  onImages?: (side?: Side) => void;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const symbols = useMemo(() => fileSymbols(p.lines), [p.lines]);
  const [on, setOn] = useState<number | null>(null);
  const indexOf = (no: number) => p.lines.findIndex((l) => l.new !== null && l.new >= no);
  const go = (index: number) => {
    const el = box.current?.querySelector(`[data-i="${index}"]`);
    if (el) void el.scrollIntoView({ block: 'center' });
  };
  useEffect(() => {
    const at = p.at ? indexOf(p.at) : p.lines.findIndex((l) => l.kind !== 'ctx');
    if (at > 0) go(at);
    const no = p.at ?? p.lines[at]?.new ?? p.lines[at + 1]?.new ?? null;
    if (no !== null) setOn(symbols.findIndex((s) => s.from <= no && no <= s.to));
    // once per file
  }, [p.lines]);
  return (
    <div className="row grow rv-pv-bd">
      <div className="col rv-pv-side">
        <div className="f11 t3 w7 rv-pv-side-t">{t('rv.pv.symbols')}</div>
        <ScrollArea className="grow" style={{ minHeight: 0 }}>
          {symbols.map((s, i) => (
            <button
              key={i}
              type="button"
              className={`rv-nav${i === on ? ' is-on' : ''}`}
              onClick={() => {
                setOn(i);
                go(indexOf(s.from));
              }}
            >
              {s.name === null ? <FileIcon width={13} height={13} /> : <CodeIcon />}
              <span className="grow ell">
                {s.name ?? t('rv.pv.top')} ({s.from}–{s.to})
              </span>
              {s.added ? <span className="f11">+{s.added}</span> : null}
            </button>
          ))}
        </ScrollArea>
      </div>
      <div className="col grow" style={{ minWidth: 0 }}>
        <ScrollArea className="grow" style={{ minHeight: 0 }}>
          <div className="rv-lines is-full" ref={box}>
            {Array.from({ length: Math.ceil(p.lines.length / CHUNK) }, (_, c) => (
              <div key={c} className="rv-chunk">
                {p.lines.slice(c * CHUNK, (c + 1) * CHUNK).map((l, k) => (
                  <div
                    key={k}
                    data-i={c * CHUNK + k}
                    className={`rv-cl${l.kind === 'ctx' ? '' : ` is-${l.kind}`}${l === p.line ? ' is-sel' : ''}`}
                    onClick={() => p.onLine(l === p.line ? null : l)}
                  >
                    <span className="n">{l.new ?? l.old}</span>
                    <span className="s">
                      {l === p.line ? '•' : l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}
                    </span>
                    <CodeText path={p.path} text={l.text} />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </ScrollArea>
        {p.onImages ? (
          <div className="row g10 rv-pv-strip">
            <span className="f12 w6 t2" style={{ flex: 'none' }}>
              {t('rv.pv.related')}
            </span>
            {p.strip.map(({ side, label }) => (
              <button
                key={side}
                type="button"
                className="row g8 rv-pv-shot"
                onClick={() => p.onImages!(side)}
              >
                <span className={`wb-tag is-${side === 'after' ? 'green' : 'red'}`}>
                  {t(side === 'after' ? 'rv.ev.tag_after' : 'rv.ev.tag_before')}
                </span>
                <span className="f12 ell">{label}</span>
                <span className="f11 wb-link">{t('rv.pv.zoom')}</span>
              </button>
            ))}
            <span className="grow" />
            <button
              type="button"
              className="row g6 f12 wb-link rv-plain"
              onClick={() => p.onImages!()}
            >
              <ExpandIcon width={12} height={12} />
              {t('rv.pv.to_images')}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
