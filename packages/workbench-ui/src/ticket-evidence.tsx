// The ticket's 证据 tab (design PC-证据): what was reported, the screenshots before and after the fix,
// and what the verification really ran. What has been looked at is the caller's own note.
import type { RoundImage, RoundRecord, TicketDetail } from '@cloudcraft/core-protocol';
import {
  CheckBoldIcon,
  ImageIcon,
  LayersIcon,
  ScrollArea,
  Seg,
  ServerIcon,
  useT,
  WarnIcon,
} from '@cloudcraft/ui-kit';
import { useState, type ReactNode } from 'react';
import { imageLabel, verifyRows, type Verdict } from './round-map.ts';
import { Nothing, useFiles, type ReviewCalls } from './review-parts.tsx';

type Filter = 'all' | 'source' | 'before' | 'after';

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export function TicketEvidence(p: {
  detail: TicketDetail;
  record: RoundRecord;
  calls: ReviewCalls;
  roundPick: ReactNode;
  onMark: (name: string, seen: boolean) => void;
  onZoom: (name: string) => void;
  onLog: () => void;
}) {
  const t = useT();
  const r = p.record;
  const [filter, setFilter] = useState<Filter>('all');
  const urls = useFiles(
    r.images.map((x) => (x.purged ? null : x.evidence_id)),
    p.calls.image,
  );
  const of = (s: RoundImage['side']) => r.images.filter((x) => x.side === s);
  const seen = new Set(r.seen);
  const rows = verifyRows(r, t);
  const count = (v: Verdict) => rows.filter((x) => x.verdict === v).length;
  if (!r.delivered_at) return <Nothing title={t('rv.ev.none')} hint={t('rv.ev.none_hint')} />;
  const shown = r.images.filter((x) => filter === 'all' || filter === x.side);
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
          {r.repos.length ? (
            <span className="rv-chip">
              <LayersIcon width={13} height={13} />
              {t(
                r.browser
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
              { key: 'all', label: t('rv.ev.all', { n: r.images.length + 1 }) },
              { key: 'source', label: t('rv.ev.source', { n: 1 }) },
              { key: 'before', label: t('rv.ev.before', { n: of('before').length }) },
              { key: 'after', label: t('rv.ev.after', { n: of('after').length }) },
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
          {!r.browser && r.repos.length && filter !== 'source' ? (
            <div className="col g8 rv-card">
              <div className="col rv-shot rv-untested">
                <WarnIcon width={22} height={22} />
                <span className="f13 w6">{t('rv.ev.no_browser')}</span>
                <span className="f12 t2">{t('rv.ev.no_browser_hint')}</span>
              </div>
              <div className="row g6">
                <span className="wb-tag is-orange">{t('rv.ev.tag_confirm')}</span>
                <span className="f12 grow t2 ell">{t('rv.ev.confirm_self')}</span>
              </div>
            </div>
          ) : null}
        </div>
        <div className="card rv-verify">
          <div className="row g8" style={{ marginBottom: 8 }}>
            <span className="f15 w7 grow">{t('rv.ev.record')}</span>
            <span className="f12 t3">
              {t('rv.ev.summary', {
                n: rows.length,
                run: rows.length - count('untested'),
                ok: count('pass'),
                bad: count('fail') + count('untested'),
              })}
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
                        {x.verdict === 'pass' ? <CheckBoldIcon width={11} height={11} /> : '!'}
                      </span>
                      <span className="w6 rv-break">{x.plan}</span>
                    </div>
                  </td>
                  <td className="t2 rv-break">{x.actual}</td>
                  <td>
                    <span
                      className={`wb-tag is-${x.verdict === 'pass' ? 'green' : x.verdict === 'fail' ? 'red' : 'orange'}`}
                    >
                      {t(`rv.ev.verdict.${x.verdict}`)}
                    </span>
                  </td>
                  <td>
                    {!x.evidence ? (
                      <span className="t3">—</span>
                    ) : x.evidence.kind === 'log' ? (
                      <button type="button" className="wb-link rv-plain" onClick={p.onLog}>
                        {t('rv.ev.see_log')}
                      </button>
                    ) : r.images.some((i) => i.name === (x.evidence as { name: string }).name) ? (
                      <button
                        type="button"
                        className="wb-link rv-plain ell"
                        onClick={() => p.onZoom((x.evidence as { name: string }).name)}
                      >
                        {t('rv.ev.see_shot', { name: x.evidence.label })}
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
    </ScrollArea>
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
