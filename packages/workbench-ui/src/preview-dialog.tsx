// The large preview over the code and evidence tabs (designs PC-完整文件与证据预览, PC-证据大图对照):
// the whole fixed file with its changes in place, and the screenshots before / after side by side.
import type { RoundImage, RoundRecord } from '@cloudcraft/core-protocol';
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
  ScrollArea,
  Seg,
  UndoIcon,
  useT,
  WarnIcon,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fileSymbols, fullLines, type DiffLine } from './diff-map.ts';
import { imageLabel, imagePairs, stepText, type ImagePair } from './round-map.ts';
import {
  CodeText,
  FileMark,
  locationOf,
  Missing,
  useFiles,
  type CodeLocation,
  type ReviewCalls,
} from './review-parts.tsx';
import { useTree, type DiffBase } from './ticket-code.tsx';

export interface PreviewStart {
  mode: 'code' | 'image';
  /** file: "<repo>/<path>" */
  file?: string;
  line?: number | null;
  /** screenshot name */
  image?: string;
}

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
  // one before/after pair fits under the code: the last complete one, where the fix shows
  const strip = pairs.findLastIndex((x) => x.before && x.after);
  const [mode, setMode] = useState(p.start.mode);
  const file = files.find((f) => f.key === p.start.file) ?? files[0] ?? null;
  const [line, setLine] = useState<DiffLine | null>(null);
  const startPair = pairs.findIndex((x) => [x.before?.name, x.after?.name].includes(p.start.image));
  const [pair, setPair] = useState(Math.max(0, startPair));
  const cur = pairs[pair] ?? null;
  const startSide = cur?.before?.name === p.start.image ? 'before' : 'after';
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
              <span className="wb-tag is-gray">{t('rv.pv.count', { n: r.images.length })}</span>
            </>
          )}
          {file && pairs.length ? (
            <Seg
              size="sm"
              value={mode}
              onChange={setMode}
              items={[
                { key: 'code', label: t('rv.pv.code') },
                { key: 'image', label: t('rv.pv.images_n', { n: r.images.length }) },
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
          {mode === 'image' && focused && url(focused) ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-glass"
              onClick={() => p.onMark(focused.name, !seen.has(`evidence:${focused.name}`))}
            >
              <CheckBoldIcon width={13} height={13} />
              {t(seen.has(`evidence:${focused.name}`) ? 'rv.pv.unmark' : 'rv.pv.mark', {
                side: t(focused.side === 'after' ? 'rv.ev.tag_after' : 'rv.ev.tag_before'),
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
          {mode === 'image' && focused && p.onRejectImage ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-danger-solid"
              onClick={() =>
                p.onRejectImage!(
                  `${t(focused.side === 'after' ? 'rv.ev.tag_after' : 'rv.ev.tag_before')} · ${imageLabel(focused, t)}`,
                )
              }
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
              strip={pairs[strip] ?? pairs[0] ?? null}
              onImages={
                pairs.length ? () => (setPair(Math.max(0, strip)), setMode('image')) : undefined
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
              <div className="f11 t3 w7 rv-pv-side-t">{t('rv.pv.all', { n: r.images.length })}</div>
              <ScrollArea className="grow" style={{ minHeight: 0 }}>
                <div className="col g6">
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
                {focused && url(focused) ? (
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
              {cur ? (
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

const CHUNK = 200;

function CodeMode(p: {
  path: string;
  lines: DiffLine[];
  line: DiffLine | null;
  onLine: (l: DiffLine | null) => void;
  /** the line to open at; without one, the first change */
  at: number | null;
  strip: ImagePair | null;
  onImages?: () => void;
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
            {(['before', 'after'] as const)
              .filter((side) => p.strip?.[side])
              .map((side) => (
                <button
                  key={side}
                  type="button"
                  className="row g8 rv-pv-shot"
                  onClick={() => p.onImages!()}
                >
                  <span className={`wb-tag is-${side === 'after' ? 'green' : 'red'}`}>
                    {t(side === 'after' ? 'rv.ev.tag_after' : 'rv.ev.tag_before')}
                  </span>
                  <span className="f12 ell">{p.strip!.label}</span>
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
