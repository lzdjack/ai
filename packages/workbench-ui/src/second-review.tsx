// 独立复核疑点区 (M2g, 01 §12.7, designs PC-工单-独立复核疑点 / PC-代码改动-独立复核疑点 /
// PC-独立复核-四种状态). Only shown: nothing here waits, and the review buttons never depend on it.
//   chat:  the box under a delivery card — 复核中 / 没找到疑点 / 没跑成 (再跑一次) / the doubts
//   code:  the doubts above the review bar, a click opens the place it names
import { Button, CheckIcon, LoaderIcon, ReviewIcon, useT, WarnIcon } from '@cloudcraft/ui-kit';
import { useState } from 'react';
import type { DoubtVM, SecondReviewVM } from './types.ts';

/** What the page does with a doubt or a look that could not be run. */
export interface SecondReviewCalls {
  onMark: (round: number, id: string, mark: 'dismissed' | 'attached' | null) => Promise<void>;
  onRetry: (round: number) => Promise<void>;
  /** opens the place in the change a doubt names (code tab) */
  onOpen?: (round: number, d: DoubtVM) => void;
}

/** The 独立复核 chip at the end of the steps row: spinning, done, 「!」, or the number of doubts. */
export function SecondStep({ s }: { s: { state: SecondReviewVM['state']; count: number } }) {
  const t = useT();
  return (
    <span className={`wb-step wb-step-second is-${s.state}`}>
      <span className="ck">
        {s.state === 'pending' ? (
          <LoaderIcon width={10} height={10} className="wb-spin" />
        ) : s.state === 'clean' ? (
          <CheckIcon />
        ) : s.state === 'failed' ? (
          '!'
        ) : (
          s.count
        )}
      </span>
      {t('wb.second.step')}
    </span>
  );
}

function Doubt({
  d,
  round,
  calls,
  canAct,
}: {
  d: DoubtVM;
  round: number;
  calls?: SecondReviewCalls | undefined;
  canAct: boolean;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const mark = (m: 'dismissed' | 'attached' | null) => {
    if (!calls || busy) return;
    setBusy(true);
    calls
      .onMark(round, d.id, m)
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  const open = calls?.onOpen && d.file ? () => calls.onOpen!(round, d) : undefined;
  return (
    <div className={`row g10 wb-doubt${d.mark?.kind === 'dismissed' ? ' is-off' : ''}`}>
      <span className="ck">{d.no}</span>
      <div
        className={`col grow wb-doubt-text${open ? ' is-link' : ''}`}
        onClick={open}
        role={open ? 'button' : undefined}
      >
        <span className="f13 ell" title={d.text}>
          {d.text}
        </span>
        {d.where ? (
          <span className="f11 t3 ell" title={d.where}>
            {d.where}
          </span>
        ) : null}
      </div>
      {d.mark ? (
        <button
          type="button"
          className={`f12 rv-plain wb-doubt-mark${d.mark.kind === 'attached' ? ' is-attached' : ''}`}
          disabled={!canAct || busy}
          title={canAct ? t('wb.second.unmark') : undefined}
          onClick={() => mark(null)}
        >
          {d.mark.kind === 'attached'
            ? t('wb.second.attached')
            : t('wb.second.dismissed_by', { name: d.mark.by })}
        </button>
      ) : canAct && calls ? (
        <>
          <button
            type="button"
            className="f12 w6 wb-link rv-plain"
            disabled={busy}
            onClick={() => mark('attached')}
          >
            {t('wb.second.attach')}
          </button>
          <button
            type="button"
            className="f12 w6 t3 rv-plain"
            disabled={busy}
            onClick={() => mark('dismissed')}
          >
            {t('wb.second.dismiss')}
          </button>
        </>
      ) : null}
    </div>
  );
}

/** The box under the delivery card, in its four states. */
export function DoubtBox({
  s,
  calls,
}: {
  s: SecondReviewVM;
  calls?: SecondReviewCalls | undefined;
}) {
  const t = useT();
  const [retrying, setRetrying] = useState(false);
  if (s.state !== 'found') {
    const tone = s.state === 'pending' ? 'blue' : s.state === 'clean' ? 'green' : 'orange';
    return (
      <div className={`row g10 wb-second-line is-${tone}`}>
        <span className="wb-second-ic">
          {s.state === 'pending' ? (
            <LoaderIcon width={15} height={15} className="wb-spin" />
          ) : s.state === 'clean' ? (
            <CheckIcon width={15} height={15} />
          ) : (
            <WarnIcon width={15} height={15} />
          )}
        </span>
        <div className="col grow" style={{ gap: 1, minWidth: 0 }}>
          <span className="f13 w7">{t(`wb.second.${s.state}`, { min: s.minutes })}</span>
          <span className="f12 t3">
            {t(`wb.second.${s.state}_sub`, {
              files: s.files,
              evidence: s.evidence,
              reason: s.reason,
            })}
          </span>
        </div>
        {s.state === 'failed' && s.canAct && calls ? (
          <Button
            size="xs"
            variant="glass"
            disabled={retrying}
            onClick={() => {
              setRetrying(true);
              calls
                .onRetry(s.round)
                .catch(() => {})
                .finally(() => setRetrying(false));
            }}
          >
            {t('wb.second.retry')}
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <div className="wb-doubts">
      <div className="row g8 wb-doubts-hd">
        <span style={{ color: 'var(--ink-orange)' }}>
          <ReviewIcon width={14} height={14} strokeWidth={2.2} />
        </span>
        <span className="f13 w7">{t('wb.second.title', { n: s.doubts.length })}</span>
        <span className="f12 t3 grow ell">
          {s.open ? t('wb.second.who') : t('wb.second.all_handled')}
        </span>
        <span className="f12 t3">{t('wb.second.soft')}</span>
      </div>
      {s.doubts.map((d) => (
        <Doubt key={d.id} d={d} round={s.round} calls={calls} canAct={s.canAct} />
      ))}
    </div>
  );
}

/** The doubts above the review bar of the code tab; a click opens the place it names. */
export function DoubtStrip({
  s,
  calls,
}: {
  s: SecondReviewVM;
  calls?: SecondReviewCalls | undefined;
}) {
  const t = useT();
  return (
    <div className="wb-doubt-strip">
      <div className="row g8">
        <span style={{ color: 'var(--ink-orange)' }}>
          <ReviewIcon width={14} height={14} strokeWidth={2.2} />
        </span>
        <span className="f13 w7">{t('wb.second.title', { n: s.doubts.length })}</span>
        <span className="f12 t3 grow ell">{t('wb.second.strip_hint')}</span>
        <span className="f12 t3">{t('wb.second.soft')}</span>
      </div>
      <div style={{ marginTop: 6 }}>
        {s.doubts.map((d) => (
          <Doubt key={d.id} d={d} round={s.round} calls={calls} canAct={s.canAct} />
        ))}
      </div>
    </div>
  );
}
