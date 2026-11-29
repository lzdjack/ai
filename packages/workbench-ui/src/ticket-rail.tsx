// Right-hand info rail (01 §3.5): what happened, environment versions, progress of each step.
import { Button, Card, CheckIcon, ExternalIcon, Pill, useT } from '@cloudcraft/ui-kit';
import { useState } from 'react';
import type { TicketDetailVM } from './types.ts';

const BUL: Record<string, string> = {
  blue: 'var(--blue)',
  green: 'var(--green)',
  red: 'var(--red)',
  orange: 'var(--orange)',
  teal: 'var(--teal)',
  gray: 'var(--text-3)',
};

export function TicketRail({
  rail,
  onComplete,
}: {
  rail: TicketDetailVM['rail'];
  /** closes the approved ticket; confirmed: the caller saw that production is not live yet */
  onComplete?: ((confirmed: boolean) => Promise<void>) | undefined;
}) {
  const t = useT();
  return (
    <aside className="glass panel col g12 wb-rail">
      {rail.completion && onComplete ? (
        <CompleteCard facts={rail.completion} onComplete={onComplete} />
      ) : null}
      {rail.who ? (
        <Card style={{ padding: '8px 14px' }}>
          <div className="wb-mini" style={{ margin: '4px 0 2px' }}>
            {t('wb.rail.who')}
          </div>
          <div className="wb-kv">
            <span className="t2">{t('wb.rail.fixer')}</span>
            {rail.who.fixer ? (
              <span className="f12">{rail.who.fixer}</span>
            ) : (
              <span className="f12" style={{ color: 'var(--ink-red)' }}>
                {t('wb.rail.pending')}
              </span>
            )}
          </div>
          {rail.who.owner ? (
            <div className="wb-kv">
              <span className="t2">{t('wb.rail.source_owner')}</span>
              <span className="f12 ell" style={{ marginLeft: 12 }}>
                {rail.who.owner}
              </span>
            </div>
          ) : null}
        </Card>
      ) : null}
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('wb.rail.history')}</div>
        {rail.timeline.map((e, i) => (
          <div key={i} className="wb-tl">
            <div className="wb-tl-rail">
              <span
                className={`wb-tl-bul${e.current ? ' is-current' : ''}`}
                style={{ background: BUL[e.tone] }}
              />
              {i < rail.timeline.length - 1 ? <i /> : null}
            </div>
            <div style={i < rail.timeline.length - 1 ? { paddingBottom: 8 } : undefined}>
              <div
                className="f13 w6"
                style={
                  e.current
                    ? { color: e.tone === 'red' ? 'var(--ink-red)' : 'var(--ink-blue)' }
                    : undefined
                }
              >
                {e.title}
              </div>
              <div className="f12 t3">{e.sub}</div>
            </div>
          </div>
        ))}
      </Card>
      {rail.fixerTip ? (
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('wb.rail.tip')}</div>
          <div className="f12 t2" style={{ lineHeight: 1.65 }}>
            {t('wb.rail.tip.body')}
          </div>
        </Card>
      ) : null}
      {rail.fixerTip ? null : (
        <>
          <Card style={{ padding: '8px 14px' }}>
            <div className="wb-mini" style={{ margin: '4px 0 2px' }}>
              {t('wb.rail.env')}
            </div>
            <div className="wb-kv">
              <span className="t2">{t('wb.rail.env_test')}</span>
              <span className="mono f12">
                {rail.env.test}{' '}
                {rail.env.testNote ? <span className="t3">· {rail.env.testNote}</span> : null}
              </span>
            </div>
            <div className="wb-kv">
              <span className="t2">{t('wb.rail.env_prod')}</span>
              <span className="mono f12">{rail.env.prod}</span>
            </div>
            <div className="wb-kv">
              <span className="t2">{t('wb.rail.tester')}</span>
              <span className="f13">{rail.env.tester}</span>
            </div>
          </Card>
          <Card style={{ padding: '8px 14px' }}>
            <div className="wb-mini" style={{ margin: '4px 0 2px' }}>
              {t('wb.rail.progress')}
            </div>
            <div className="wb-kv">
              <span className="t2">{t('wb.rail.code_review')}</span>
              {rail.progress.codeReviewWaiting ? (
                <Pill tone="blue" style={{ height: 22 }}>
                  {t('wb.rail.waiting_you')}
                </Pill>
              ) : rail.progress.codeReview ? (
                <span className="f12 t3">{rail.progress.codeReview}</span>
              ) : null}
            </div>
            <div className="wb-kv">
              <span className="t2">{t('wb.rail.release')}</span>
              <span className="f12 t3">{rail.progress.release}</span>
            </div>
            <div className="wb-kv">
              <span className="t2">{t('wb.rail.platform')}</span>
              <span className="f12 t3">{rail.progress.platform}</span>
            </div>
            {rail.progress.noSource ? null : (
              <div className="row g8" style={{ padding: '8px 0 4px' }}>
                <Button size="sm" className="grow" style={{ justifyContent: 'center' }}>
                  {t('wb.rail.confirmed_on_source')}
                </Button>
                <Button
                  size="sm"
                  style={{ padding: '0 10px' }}
                  aria-label={t('wb.rail.open_source')}
                >
                  <ExternalIcon />
                </Button>
              </div>
            )}
          </Card>
        </>
      )}
    </aside>
  );
}

/** 「修复完成 · 由你点」 (design PC-工单-待原平台确认, 05 step 14). Not live in production: one reminder. */
function CompleteCard({
  facts,
  onComplete,
}: {
  facts: NonNullable<TicketDetailVM['rail']['completion']>;
  onComplete: (confirmed: boolean) => Promise<void>;
}) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const go = async (confirmed: boolean) => {
    if (!facts.prodLive && !confirmed) return setAsking(true);
    setBusy(true);
    setFailed(null);
    try {
      await onComplete(confirmed);
    } catch (e) {
      setFailed(e instanceof Error && e.message ? e.message : t('wb.rail.complete_failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card style={{ padding: '12px 14px' }}>
      <div className="wb-mini">{t('wb.rail.complete')}</div>
      <div className="row g8 f13" style={{ padding: '6px 0' }}>
        <span className={`wb-ck is-${facts.prodLive ? 'ok' : 'off'}`}>
          {facts.prodLive ? <CheckIcon width={12} height={12} /> : null}
        </span>
        <span className="grow">{t('wb.rail.complete_prod')}</span>
        <span className="f12 t3">
          {t(
            facts.prodLive
              ? 'wb.rail.complete_prod_live'
              : facts.releasing
                ? 'wb.rail.complete_releasing'
                : 'wb.rail.complete_prod_waiting',
          )}
        </span>
      </div>
      {asking ? (
        <>
          <div
            className="f12"
            style={{ marginTop: 8, lineHeight: 1.5, color: 'var(--ink-orange)' }}
          >
            {t('wb.rail.complete_remind')}
          </div>
          <div className="row g8" style={{ marginTop: 8 }}>
            <Button variant="pri" className="grow" disabled={busy} onClick={() => void go(true)}>
              {t('wb.rail.complete_anyway')}
            </Button>
            <Button disabled={busy} onClick={() => setAsking(false)}>
              {t('wb.rail.complete_cancel')}
            </Button>
          </div>
        </>
      ) : (
        <Button
          className="wb-complete"
          disabled={busy || facts.releasing}
          onClick={() => void go(false)}
        >
          <CheckIcon width={14} height={14} />
          {t('wb.rail.complete_btn')}
        </Button>
      )}
      {failed ? (
        <div className="f12" style={{ marginTop: 7, color: 'var(--ink-red)' }}>
          {failed}
        </div>
      ) : null}
      <div className="f12 t3" style={{ marginTop: 7, lineHeight: 1.5 }}>
        {t('wb.rail.complete_hint')}
      </div>
    </Card>
  );
}
