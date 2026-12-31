// The ticket's 证据 tab (design PC-证据): what was reported, the screenshots before and after the fix,
// and what the verification really ran. What has been looked at is the caller's own note.
import {
  isRecording,
  type RoundImage,
  type RoundRecord,
  type RoundVideo,
  type TicketDetail,
  type TicketFile,
} from '@cloudcraft/core-protocol';
import {
  CheckBoldIcon,
  CheckIcon,
  ExternalIcon,
  ClockIcon,
  ImageIcon,
  LayersIcon,
  MonitorIcon,
  PlayIcon,
  ScrollArea,
  Seg,
  ServerIcon,
  useT,
  WarnIcon,
} from '@cloudcraft/ui-kit';
import { useCallback, useState, type ReactNode } from 'react';
import {
  canAskPage,
  clock,
  imageLabel,
  noPageText,
  posterOf,
  provenByTests,
  shownOnPage,
  verifyRows,
  videoName,
  type Verdict,
} from '../../round-map.ts';
import { shortTime } from '../../ticket-map.ts';
import { Nothing, useFiles, type ReviewCalls } from '../../review-parts.tsx';
import { FileViewer, type OpenFile } from '../../ticket-files.tsx';

/** a file's address once it is here */
const ready = (u: string | undefined) => (u === 'loading' || u === 'failed' ? undefined : u);

type Filter = 'all' | 'source' | 'before' | 'after';

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const TONE: Record<Verdict, string> = {
  pass: 'green',
  fail: 'red',
  untested: 'orange',
  unproven: 'gray',
  later: 'blue',
  waiting: 'blue',
};

/** 12-09 15:42 */
const dayTime = (iso: string) => {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/**
 * How the round was checked beyond the screenshots (design PC-证据-没在页面上验过): sent to the test
 * environment and waiting for its retest, or retested; before that, a round not shown on a page
 * says what checked it and why no page did (no warning: a backend change has no page to check) and,
 * when the workflow has one, the retest that follows review.
 */
function RetestCard(p: {
  r: RoundRecord;
  onRelease: () => void;
  onReject?: ((draft: string) => void) | undefined;
}) {
  const t = useT();
  const { r } = p;
  const x = r.retest;
  const version = x?.version ? t('rv.ev.retest.version', { v: x.version }) : null;
  const link = (key: string, on: () => void) => (
    <button type="button" className="f12 wb-link rv-plain" onClick={on}>
      {t(key)}
    </button>
  );
  if (x?.outcome === 'pending')
    return (
      <div className="col g8 rv-card">
        <div className="col rv-shot rv-state is-next">
          <MonitorIcon width={22} height={22} />
          <span className="f13 w6">
            {t(x.mine ? 'rv.ev.retest.wait_mine' : 'rv.ev.retest.wait', { who: x.tester })}
          </span>
          <span className="f12 t2">
            {[version, t('rv.ev.retest.steps')].filter(Boolean).join(' · ')}
          </span>
          <a className="rv-state-go" href={x.entry_url} target="_blank" rel="noreferrer">
            {t('rv.ev.retest.open')}
            <ExternalIcon width={12} height={12} />
          </a>
        </div>
        <div className="row g6">
          <span className="wb-tag is-blue">
            {t(x.mine ? 'rv.ev.retest.tag_mine' : 'rv.ev.retest.tag')}
          </span>
          <span className="f12 grow t2 ell">
            {t(x.mine ? 'rv.ev.retest.notified_mine' : 'rv.ev.retest.notified', {
              at: shortTime(x.sent_at, t),
              who: x.tester,
            })}
          </span>
          {link('rv.ev.retest.go', p.onRelease)}
        </div>
      </div>
    );
  if (x?.outcome === 'passed')
    return (
      <div className="col g8 rv-card">
        <div className="col rv-shot rv-state is-ok">
          <CheckIcon width={22} height={22} />
          <span className="f13 w6">{t('rv.ev.retest.passed')}</span>
          <span className="f12 t2">
            {[x.tester, dayTime(x.decided_at ?? x.sent_at), version].filter(Boolean).join(' · ')}
          </span>
        </div>
        <div className="row g6">
          <span className="wb-tag is-green">{t('rv.ev.retest.tag_passed')}</span>
          <span className="f12 grow t2 ell">{t('rv.ev.retest.by_hand')}</span>
          {link('rv.ev.retest.see', p.onRelease)}
        </div>
      </div>
    );
  if (shownOnPage(r) || !r.repos.length) return null;
  const names = new Set(r.repos.map((x) => x.repo));
  const pageable = !!r.no_page || r.browser_repos.some((n) => names.has(n));
  const tested = !r.no_page || provenByTests(r, r.tests);
  const why = !r.no_page
    ? t(pageable ? 'rv.ev.tested.sub_page' : 'rv.ev.tested.sub')
    : !tested && r.no_page.code === 'ai_skipped'
      ? r.no_page.note // the title says the rest
      : noPageText(r.no_page, t);
  return (
    <div className="col g8 rv-card">
      <div className="col rv-shot rv-state is-info">
        {tested ? (
          <CheckIcon width={22} height={22} />
        ) : (
          <MonitorIcon width={22} height={22} style={{ color: 'var(--text-3)' }} />
        )}
        <span className="f13 w6">{t(tested ? 'rv.ev.tested.title' : 'rv.ev.tested.none')}</span>
        <span className="f12 t2 rv-state-why" title={why ?? undefined}>
          {why}
        </span>
        {!pageable ? (
          <span className="f12 t3">{t('rv.ev.tested.no_page')}</span>
        ) : p.onReject && canAskPage(r.no_page) ? (
          <button
            type="button"
            className="f12 wb-link rv-plain"
            onClick={() => p.onReject!(t('rv.ev.tested.ask_draft'))}
          >
            {t('rv.ev.tested.ask_page')}
          </button>
        ) : null}
      </div>
      {x?.outcome === 'rejected' ? (
        <div className="row g6">
          <span className="wb-tag is-red">{t('rv.ev.retest.tag_rejected')}</span>
          <span className="f12 grow t2 ell">{x.comment}</span>
          {link('rv.ev.retest.see', p.onRelease)}
        </div>
      ) : r.retest_planned ? (
        <div className="row g6">
          <span className="wb-tag is-blue">{t('rv.ev.tag_later')}</span>
          <span className="f12 grow t2 ell">{t('rv.ev.later_hint')}</span>
        </div>
      ) : null}
    </div>
  );
}

export function TicketEvidence(p: {
  detail: TicketDetail;
  record: RoundRecord;
  calls: ReviewCalls;
  roundPick: ReactNode;
  onMark: (name: string, seen: boolean) => void;
  /** opens the large preview on a screenshot, or on a recording at a time (ms) */
  onZoom: (name: string, at?: number) => void;
  onLog: () => void;
  /** the 发布 tab, where the round's retest is done */
  onRelease: () => void;
  /** while the round waits on the caller's review: send it back with this reason filled in */
  onReject?: ((draft: string) => void) | undefined;
}) {
  const t = useT();
  const r = p.record;
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<OpenFile | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const files = p.detail.attachments;
  const urls = useFiles(
    [
      ...r.images.map((x) => (x.purged ? null : x.evidence_id)),
      ...r.videos.map((x) => (x.purged ? null : x.video_id)),
      ...files.map((x) => (isRecording(x.content_type) ? null : x.id)),
    ],
    p.calls.image,
  );
  const of = (s: RoundImage['side']) =>
    r.images.filter((x) => x.side === s).length + r.videos.filter((x) => x.side === s).length;
  const seen = new Set(r.seen);
  const rows = verifyRows(r, t, p.detail.rounds.at(-1)?.round_no === r.round_no);
  const count = (v: Verdict) => rows.filter((x) => x.verdict === v).length;
  if (!r.delivered_at) return <Nothing title={t('rv.ev.none')} hint={t('rv.ev.none_hint')} />;
  const shown = r.images.filter((x) => filter === 'all' || filter === x.side);
  const videos = r.videos.filter((x) => filter === 'all' || filter === x.side);
  return (
    <ScrollArea className="grow" style={{ minHeight: 0 }}>
      <div className="col g16 rv-pad">
        <div className="row g8 wrap">
          {p.roundPick}
          {r.browser ? (
            <span className="rv-chip">
              <ServerIcon width={13} height={13} />
              {t('rv.ev.env')} · <span className="mono">{hostOf(r.browser.env_url)}</span>
            </span>
          ) : null}
          {r.repos.length && (!r.no_page || provenByTests(r, r.tests)) ? (
            <span className="rv-chip">
              <LayersIcon width={13} height={13} />
              {t(
                shownOnPage(r)
                  ? r.tests.length
                    ? 'rv.ev.by_both'
                    : 'rv.ev.by_browser'
                  : 'rv.ev.by_tests',
              )}
            </span>
          ) : null}
          <span className="grow" />
          <Seg
            size="sm"
            value={filter}
            onChange={setFilter}
            items={[
              {
                key: 'all',
                label: t('rv.ev.all', { n: r.images.length + r.videos.length + files.length + 1 }),
              },
              { key: 'source', label: t('rv.ev.source', { n: files.length + 1 }) },
              { key: 'before', label: t('rv.ev.before', { n: of('before') }) },
              { key: 'after', label: t('rv.ev.after', { n: of('after') }) },
            ]}
          />
        </div>
        <div className="rv-cards">
          {filter === 'all' || filter === 'source' ? (
            <div className="col g8 rv-card">
              <div className="shot rv-shot is-text">
                <span className="f13 w7">{p.detail.title}</span>
                <span className="f12 t2 rv-shot-text">{p.detail.body || t('rv.ev.no_body')}</span>
              </div>
              <div className="row g6">
                <span className="wb-tag is-gray">{t('rv.ev.tag_source')}</span>
                <span className="f12 ell grow">{t('rv.ev.source_text')}</span>
                {p.detail.source?.url ? (
                  <a
                    className="f12 wb-link"
                    href={p.detail.source.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t('rv.ev.open_source')}
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}
          {filter === 'all' || filter === 'source'
            ? files.map((x) => (
                <FileCard
                  key={x.id}
                  file={x}
                  url={urls[x.id]}
                  onOpen={() =>
                    setOpen({ id: x.id, name: x.name, video: isRecording(x.content_type) })
                  }
                />
              ))
            : null}
          {videos.map((x) => (
            <VideoCard
              key={`video:${x.side}`}
              video={x}
              url={x.video_id ? urls[x.video_id] : undefined}
              poster={ready(urls[posterOf(r.images, x.side) ?? ''])}
              seen={seen.has(`evidence:${videoName(x.side)}`)}
              onMark={(v) => p.onMark(videoName(x.side), v)}
              onPlay={() => p.onZoom(videoName(x.side), 0)}
            />
          ))}
          {shown.map((x) => (
            <ImageCard
              key={`${x.side}:${x.name}`}
              image={x}
              url={x.evidence_id ? urls[x.evidence_id] : undefined}
              seen={seen.has(`evidence:${x.name}`)}
              onMark={(v) => p.onMark(x.name, v)}
              onZoom={() => p.onZoom(x.name)}
            />
          ))}
          {filter !== 'source' ? (
            <RetestCard r={r} onRelease={p.onRelease} onReject={p.onReject} />
          ) : null}
        </div>
        <div className="card rv-verify">
          <div className="row g8" style={{ marginBottom: 8 }}>
            <span className="f15 w7 grow">{t('rv.ev.record')}</span>
            <span className="f12 t3">
              {[
                t('rv.ev.summary', {
                  n: rows.length,
                  run: rows.filter((x) => x.verdict === 'pass' || x.verdict === 'fail').length,
                  ok: count('pass'),
                }),
                ...(
                  [
                    ['rv.ev.summary_bad', count('fail') + count('untested')],
                    ['rv.ev.summary_unproven', count('unproven')],
                    ['rv.ev.summary_later', count('later')],
                    ['rv.ev.summary_waiting', count('waiting')],
                  ] as const
                )
                  .filter(([, n]) => n)
                  .map(([k, n]) => t(k, { n })),
              ].join(' · ')}
            </span>
          </div>
          <table className="rv-tbl">
            <thead>
              <tr>
                <th style={{ width: '30%' }}>{t('rv.ev.col_plan')}</th>
                <th>{t('rv.ev.col_actual')}</th>
                <th style={{ width: '12%' }}>{t('rv.ev.col_result')}</th>
                <th style={{ width: '13%' }}>{t('rv.ev.col_evidence')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.key}>
                  <td>
                    <div className="row g8">
                      <span className={`rv-ck is-${x.verdict}`}>
                        {x.verdict === 'pass' ? (
                          <CheckBoldIcon width={11} height={11} />
                        ) : x.verdict === 'later' || x.verdict === 'waiting' ? (
                          <ClockIcon width={11} height={11} />
                        ) : x.verdict === 'unproven' ? (
                          '–'
                        ) : (
                          '!'
                        )}
                      </span>
                      <span className="w6 rv-break">{x.plan}</span>
                    </div>
                  </td>
                  <td className="t2 rv-break">{x.actual}</td>
                  <td>
                    <span className={`wb-tag is-${TONE[x.verdict]}`}>
                      {t(`rv.ev.verdict.${x.verdict}`)}
                    </span>
                  </td>
                  <td>
                    {!x.evidence ? (
                      <span className="t3">—</span>
                    ) : x.evidence.kind === 'release' ? (
                      <button type="button" className="wb-link rv-plain" onClick={p.onRelease}>
                        {t('rv.ev.see_release')}
                      </button>
                    ) : x.evidence.kind === 'log' ? (
                      <button type="button" className="wb-link rv-plain" onClick={p.onLog}>
                        {t('rv.ev.see_log')}
                      </button>
                    ) : x.evidence.kind === 'video' ? (
                      <button
                        type="button"
                        className="wb-link rv-plain ell"
                        onClick={() => {
                          const v = x.evidence as { side: 'before' | 'after'; from: number };
                          p.onZoom(videoName(v.side), v.from);
                        }}
                      >
                        {t('rv.ev.see_video', {
                          from: clock(x.evidence.from),
                          to: clock(Math.max(x.evidence.to, x.evidence.from + 1000)),
                        })}
                      </button>
                    ) : r.images.some((i) => i.name === (x.evidence as { name: string }).name) ? (
                      <button
                        type="button"
                        className="wb-link rv-plain ell"
                        onClick={() => p.onZoom((x.evidence as { name: string }).name)}
                      >
                        {t('rv.ev.see_shot', { name: (x.evidence as { label: string }).label })}
                      </button>
                    ) : (
                      <span className="t3">{t('rv.ev.shot_lost')}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row g10 f12 t2" style={{ padding: '0 4px' }}>
          <WarnIcon width={14} height={14} style={{ color: 'var(--text-3)' }} />
          {t('rv.ev.note')}
        </div>
      </div>
      {open ? <FileViewer file={open} image={p.calls.image} onClose={close} /> : null}
    </ScrollArea>
  );
}

function FileCard(p: { file: TicketFile; url: string | undefined; onOpen: () => void }) {
  const t = useT();
  const video = isRecording(p.file.content_type);
  return (
    <div className="col g8 rv-card">
      <button
        type="button"
        className="shot rv-shot rv-plain"
        aria-label={t('rv.ev.open_file', { name: p.file.name })}
        onClick={p.onOpen}
      >
        {p.url && p.url !== 'loading' && p.url !== 'failed' ? <img src={p.url} alt="" /> : null}
        {video ? (
          <span className="wb-shot-play">
            <PlayIcon width={12} height={12} />
          </span>
        ) : null}
      </button>
      <div className="row g6">
        <span className="wb-tag is-gray">{t('rv.ev.tag_source')}</span>
        <span className="f12 ell grow">{p.file.name}</span>
      </div>
    </div>
  );
}

function ImageCard(p: {
  image: RoundImage;
  url: string | undefined;
  seen: boolean;
  onMark: (v: boolean) => void;
  onZoom: () => void;
}) {
  const t = useT();
  const x = p.image;
  const after = x.side === 'after';
  const gone = x.purged ? 'purged' : !x.evidence_id ? 'lost' : p.url === 'failed' ? 'failed' : null;
  return (
    <div className="col g8 rv-card">
      {gone ? (
        <div className="col rv-shot rv-gone">
          <ImageIcon width={22} height={22} />
          <span className="f13 w6">{t(`rv.ev.gone.${gone}`)}</span>
          <span className="f12 t2">{t(`rv.ev.gone.${gone}_hint`)}</span>
        </div>
      ) : (
        <button
          type="button"
          className={`shot rv-shot rv-plain${after ? ' is-after' : ''}`}
          aria-label={t('rv.ev.zoom', { name: imageLabel(x, t) })}
          onClick={p.onZoom}
        >
          {p.url && p.url !== 'loading' ? <img src={p.url} alt="" /> : null}
          <span className={`wb-shot-tag${after ? ' is-ok' : ''}`}>
            {t(after ? 'rv.ev.tag_after' : 'rv.ev.tag_before')}
          </span>
        </button>
      )}
      <div className="row g6">
        <span className={`wb-tag is-${after ? 'green' : 'orange'}`}>
          {t(after ? 'rv.ev.tag_after' : 'rv.ev.tag_before')}
        </span>
        <span className="f12 ell grow">{imageLabel(x, t)}</span>
        {gone ? null : (
          <button
            type="button"
            className={`f12 rv-plain ${p.seen ? 't3' : 'wb-link w6'}`}
            title={t(p.seen ? 'rv.ev.unsee' : 'rv.ev.see')}
            onClick={() => p.onMark(!p.seen)}
          >
            {t(p.seen ? 'wb.delivery.seen' : 'wb.delivery.unseen')}
          </button>
        )}
      </div>
    </div>
  );
}

/** A recorded browser run (design PC-证据): what it came to, how long it is, a play button. */
function VideoCard(p: {
  video: RoundVideo;
  url: string | undefined;
  poster: string | undefined;
  seen: boolean;
  onMark: (v: boolean) => void;
  onPlay: () => void;
}) {
  const t = useT();
  const x = p.video;
  const after = x.side === 'after';
  const side = t(after ? 'rv.ev.tag_after' : 'rv.ev.tag_before');
  const gone = x.purged ? 'purged' : !x.video_id ? 'lost' : p.url === 'failed' ? 'failed' : null;
  const why = gone === 'lost' ? x.no_video : null;
  return (
    <div className="col g8 rv-card">
      {gone ? (
        <div className="col rv-shot rv-gone">
          <PlayIcon width={22} height={22} />
          <span className="f13 w6">
            {t(why ? `rv.pv.no_video.${why}` : `rv.ev.video_gone.${gone}`)}
          </span>
          {why ? null : <span className="f12 t2">{t(`rv.ev.gone.${gone}_hint`)}</span>}
        </div>
      ) : (
        <button
          type="button"
          className={`shot rv-shot rv-plain${after ? ' is-after' : ''}`}
          aria-label={t('rv.ev.play', { name: side })}
          onClick={p.onPlay}
        >
          {ready(p.url) || p.poster ? (
            <video src={ready(p.url)} poster={p.poster} muted playsInline preload="metadata" />
          ) : null}
          <span className={`wb-shot-tag${after ? ' is-ok' : ''}`}>
            {t('rv.ev.video_tag', { side, time: clock(x.duration_ms) })}
          </span>
          <span className="wb-shot-play">
            <PlayIcon width={12} height={12} />
          </span>
        </button>
      )}
      <div className="row g6">
        <span className={`wb-tag is-${after ? 'green' : 'orange'}`}>{side}</span>
        <span className="f12 ell grow">{t('rv.ev.video')}</span>
        {gone ? null : (
          <button
            type="button"
            className={`f12 rv-plain ${p.seen ? 't3' : 'wb-link w6'}`}
            title={t(p.seen ? 'rv.ev.unsee' : 'rv.ev.see')}
            onClick={() => p.onMark(!p.seen)}
          >
            {t(p.seen ? 'wb.delivery.seen' : 'wb.delivery.unseen')}
          </button>
        )}
      </div>
    </div>
  );
}
