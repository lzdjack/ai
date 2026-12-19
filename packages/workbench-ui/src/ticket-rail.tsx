// Right-hand info rail (01 §3.5): what happened, environment versions, progress of each step.
import {
  Button,
  Card,
  CheckIcon,
  ExternalIcon,
  LockIcon,
  Pill,
  ScrollArea,
  useT,
} from '@cloudcraft/ui-kit';
import { useState, type ReactNode } from 'react';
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
  onPlatformConfirm,
  onTakeover,
  onStop,
  onRestart,
  cards,
}: {
  rail: TicketDetailVM['rail'];
  /** plugins' cards (ticket.sidebar.cards), under the ticket's own */
  cards?: ReactNode;
  /** closes the approved ticket; confirmed: the caller saw what is not done yet and goes on */
  onComplete?: ((confirmed: boolean) => Promise<void>) | undefined;
  /** 我已在原单确认 (05 step 13) */
  onPlatformConfirm?: (() => Promise<void>) | undefined;
  /** 我来接手 (asks first) */
  onTakeover?: (() => void) | undefined;
  /** 停止本轮 (asks once more on the same button), 重新开始 after it (06 §3.1) */
  onStop?: (() => Promise<void>) | undefined;
  onRestart?: (() => Promise<void>) | undefined;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const confirm = () => {
    if (!onPlatformConfirm || confirming) return;
    setConfirming(true);
    onPlatformConfirm()
      .catch(() => {})
      .finally(() => setConfirming(false));
  };
  return (
    <aside className="glass panel col g12 wb-rail">
      <ScrollArea style={{ flex: 1, minHeight: 0 }}>
        <div className="col g12">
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
              {rail.who.suggested ? (
                <div className="wb-kv">
                  <span className="t2">{t('wb.rail.triage_suggested')}</span>
                  <span className="f12 w6" style={{ color: 'var(--ink-blue)' }}>
                    {rail.who.suggested}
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
                        ? {
                            color:
                              e.tone === 'red' || e.tone === 'orange'
                                ? `var(--ink-${e.tone})`
                                : 'var(--ink-blue)',
                          }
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
                {rail.progress.second ? (
                  <div className="wb-kv">
                    <span className="t2">{t('wb.rail.second')}</span>
                    <span
                      className={`f12${rail.progress.second.tone === 'muted' ? ' t3' : ' w6'}`}
                      style={
                        rail.progress.second.tone === 'muted'
                          ? undefined
                          : { color: `var(--ink-${rail.progress.second.tone})` }
                      }
                    >
                      {rail.progress.second.text}
                    </span>
                  </div>
                ) : null}
                <div className="wb-kv">
                  <span className="t2">{t('wb.rail.release')}</span>
                  {rail.progress.releaseLocked ? (
                    <span className="row g4 f12 w6" style={{ color: 'var(--ink-orange)' }}>
                      <LockIcon width={12} height={12} />
                      {rail.progress.release}
                    </span>
                  ) : (
                    <span className="f12 t3">{rail.progress.release}</span>
                  )}
                </div>
                <div className="wb-kv">
                  <span className="t2">{t('wb.rail.platform')}</span>
                  <span
                    className={`f12${rail.progress.platformPending ? '' : ' t3'}`}
                    style={
                      rail.progress.platformPending ? { color: 'var(--ink-purple)' } : undefined
                    }
                  >
                    {rail.progress.platform}
                  </span>
                </div>
                {rail.progress.confirm && onPlatformConfirm ? (
                  <div className="row g8" style={{ padding: '8px 0 4px' }}>
                    <Button
                      size="sm"
                      className="grow"
                      style={{ justifyContent: 'center' }}
                      disabled={confirming}
                      onClick={confirm}
                    >
                      {t('wb.rail.confirmed_on_source')}
                    </Button>
                    {rail.progress.confirm.url ? (
                      <a
                        className="cc-btn cc-btn-sec cc-btn-sm"
                        style={{ padding: '0 10px' }}
                        href={rail.progress.confirm.url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={t('wb.rail.open_source')}
                      >
                        <ExternalIcon />
                      </a>
                    ) : null}
                  </div>
                ) : null}
              </Card>
            </>
          )}
          {rail.used ? (
            <Card style={{ padding: '8px 14px' }}>
              <div className="wb-mini" style={{ margin: '4px 0 2px' }}>
                {t('wb.rail.used')}
              </div>
              <div className="wb-kv">
                <span className="t2">{t('wb.rail.used.material')}</span>
                <span className="f12 t3">{rail.used.material}</span>
              </div>
              <div className="wb-kv">
                <span className="t2">{t('wb.rail.used.mine')}</span>
                <span
                  className={`f12${rail.used.mine.tone === 'ok' ? '' : ' t3'}`}
                  style={rail.used.mine.tone === 'ok' ? { color: 'var(--ink-green)' } : undefined}
                >
                  {rail.used.mine.text}
                </span>
              </div>
              {rail.used.rules ? (
                <div className="wb-kv">
                  <span className="t2">{t('wb.rail.used.rules')}</span>
                  <span className="f12 ell" style={{ marginLeft: 12 }}>
                    {rail.used.rules}
                  </span>
                </div>
              ) : null}
            </Card>
          ) : null}
          {rail.next ? (
            <NextCard
              next={rail.next}
              onTakeover={onTakeover}
              onStop={onStop}
              onRestart={onRestart}
            />
          ) : null}
          {rail.recallTip ? (
            <Card style={{ padding: '12px 14px' }}>
              <div className="wb-mini">{t('wb.rail.recall_tip')}</div>
              <div className="f12 t2" style={{ lineHeight: 1.7 }}>
                <b style={{ color: 'var(--text)' }}>{t('wb.recall.keep')}</b>
                {t('wb.rail.recall_tip.keep')}
                <br />
                <b style={{ color: 'var(--text)' }}>{t('wb.recall.cancel')}</b>
                {t('wb.rail.recall_tip.cancel')}
                <br />
                {t('wb.rail.recall_tip.closed')}
              </div>
            </Card>
          ) : null}
          {rail.doubtTip ? (
            <Card style={{ padding: '12px 14px' }}>
              <div className="wb-mini">{t('wb.rail.doubt_tip')}</div>
              <div className="f12 t2" style={{ lineHeight: 1.7 }}>
                {t('wb.rail.doubt_tip.body')}
              </div>
            </Card>
          ) : null}
          {rail.afterConfirm ? (
            <Card style={{ padding: '12px 14px' }}>
              <div className="wb-mini">{t('wb.rail.after_confirm')}</div>
              <div className="f12 t2" style={{ lineHeight: 1.7, whiteSpace: 'pre-line' }}>
                {t('wb.rail.after_confirm.body', { platform: rail.afterConfirm })}
              </div>
            </Card>
          ) : null}
          {rail.triageTip ? (
            <Card style={{ padding: '12px 14px' }}>
              <div className="wb-mini">{t('wb.rail.triage_tip')}</div>
              <div className="f12 t2" style={{ lineHeight: 1.65 }}>
                {t('wb.rail.triage_tip.body')}
              </div>
            </Card>
          ) : null}
          {cards}
        </div>
      </ScrollArea>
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
  const unconfirmed = facts.platformConfirmed === false;
  const go = async (confirmed: boolean) => {
    if ((!facts.prodLive || unconfirmed) && !confirmed) return setAsking(true);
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
      {facts.platformConfirmed === undefined ? null : (
        <div
          className="row g8 f13"
          style={{ padding: '6px 0', borderTop: '1px solid var(--hair)' }}
        >
          <span className={`wb-ck is-${facts.platformConfirmed ? 'ok' : 'off'}`}>
            {facts.platformConfirmed ? <CheckIcon width={12} height={12} /> : null}
          </span>
          <span className="grow">{t('wb.rail.complete_platform')}</span>
          <span
            className={`f12${facts.platformConfirmed ? ' t3' : ''}`}
            style={facts.platformConfirmed ? undefined : { color: 'var(--ink-purple)' }}
          >
            {t(
              facts.platformConfirmed
                ? 'wb.rail.complete_platform_done'
                : 'wb.rail.complete_platform_waiting',
            )}
          </span>
        </div>
      )}
      {asking ? (
        <>
          <div
            className="f12"
            style={{ marginTop: 8, lineHeight: 1.5, color: 'var(--ink-orange)' }}
          >
            {t(
              !facts.prodLive && unconfirmed
                ? 'wb.rail.complete_remind_both'
                : unconfirmed
                  ? 'wb.rail.complete_remind_platform'
                  : 'wb.rail.complete_remind',
            )}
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

/** 接下来: what happens next, and the ways the fixer has (我来接手 · 停止本轮, or 重新开始). */
function NextCard({
  next,
  onTakeover,
  onStop,
  onRestart,
}: {
  next: NonNullable<TicketDetailVM['rail']['next']>;
  onTakeover?: (() => void) | undefined;
  onStop?: (() => Promise<void>) | undefined;
  onRestart?: (() => Promise<void>) | undefined;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const run = (go: (() => Promise<void>) | undefined) => {
    if (!go || busy) return;
    setBusy(true);
    go()
      .catch(() => {})
      .finally(() => {
        setBusy(false);
        setSure(false);
      });
  };
  const stop = () => (sure ? run(onStop) : setSure(true));
  const stoppedNow = next.now === 'stopped';
  if (stoppedNow ? !onRestart : !onTakeover && !onStop) return null;
  return (
    <Card style={{ padding: '12px 14px' }}>
      <div className="wb-mini">{t('wb.rail.next')}</div>
      <div className="f12 t2" style={{ lineHeight: 1.7, whiteSpace: 'pre-line' }}>
        {t(`wb.rail.next_${next.now}`, { round: next.round })}
      </div>
      {stoppedNow ? (
        <Button className="wb-next-btn" disabled={busy} onClick={() => run(onRestart)}>
          {t('wb.stop.restart')}
        </Button>
      ) : (
        <div className="row g8 wb-next-row">
          {onTakeover ? <Button onClick={onTakeover}>{t('wb.takeover.btn')}</Button> : null}
          {onStop ? (
            <Button
              disabled={busy}
              onClick={stop}
              style={sure ? { color: 'var(--ink-red)' } : undefined}
            >
              {t(sure ? 'wb.stop.sure' : 'wb.stop.btn')}
            </Button>
          ) : null}
        </div>
      )}
    </Card>
  );
}
