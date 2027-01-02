// 一次看完结果 (01 §10.22, PC-工单-一次看完结果): the card above the conversation of a ticket that waits
// for its reviewer — what changed, what was checked, what was settled for them, what waits for a nod —
// with one 「通过」 under it; and the card of a round that really stopped (停下了，缺 ×××).
import {
  BranchIcon,
  Button,
  CheckBoldIcon,
  CheckIcon,
  UndoIcon,
  UsersIcon,
  useT,
  WarnIcon,
} from '@cloudcraft/ui-kit';
import type { DeliveryDecision, LaterAction } from '@cloudcraft/core-protocol';
import { useContext, useState, type ReactNode } from 'react';
import { AiVerifyMe } from './ai-cards.tsx';
import { FailedChecks, ReviewToast } from './review-parts.tsx';
import { SameLine } from './same-view.tsx';
import { DoubtBox, type SecondReviewCalls } from './second-review.tsx';
import type { HaltedVM, ResultVM } from './types.ts';

/** What the reviewer changed of what was settled for them: its place in the list → what it should be. */
export type Changes = Record<number, string>;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="wb-res-sec">
      <div className="f12 t3 w6 wb-res-h">{title}</div>
      {children}
    </section>
  );
}

/** One thing settled for them: 改 opens the other choices and a line to write in, right here. */
function Decision({
  d,
  to,
  onChange,
}: {
  d: DeliveryDecision;
  to: string | undefined;
  /** null takes the change back; left out: only to read */
  onChange?: ((to: string | null) => void) | undefined;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const pick = (v: string) => {
    if (!v.trim()) return;
    onChange?.(v.trim());
    setOpen(false);
    setText('');
  };
  return (
    <div className="wb-res-line">
      <div className="row g10">
        <div className="col grow wb-res-text">
          <span className="f13 w6">{d.chose}</span>
          <span className="f12 t3">{d.why ?? d.question}</span>
          {to ? (
            <span className="f12 w6 wb-res-to">{t('wb.result.changed_to', { to })}</span>
          ) : null}
        </div>
        {onChange && !open ? (
          <Button size="sm" onClick={() => (to ? onChange(null) : setOpen(true))}>
            {t(to ? 'wb.result.undo' : 'wb.result.change')}
          </Button>
        ) : null}
      </div>
      {open ? (
        <div className="col g8 wb-res-edit">
          {d.why ? <span className="f12 t3">{d.question}</span> : null}
          {d.options.some((o) => o !== d.chose) ? (
            <div className="row g8 wrap">
              {d.options
                .filter((o) => o !== d.chose)
                .map((o) => (
                  <Button key={o} size="sm" onClick={() => pick(o)}>
                    {o}
                  </Button>
                ))}
            </div>
          ) : null}
          <div className="row g8">
            <span className="cc-input cc-input-sm grow">
              <input
                value={text}
                maxLength={300}
                autoFocus
                placeholder={t('wb.result.change_ph')}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setOpen(false);
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) pick(text);
                }}
              />
            </span>
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              {t('ob.cancel')}
            </Button>
            <Button size="sm" variant="pri" disabled={!text.trim()} onClick={() => pick(text)}>
              {t('wb.result.change_ok')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** One action it left alone while nobody was there: 做 lets that one through, once. */
function Later({
  a,
  onDo,
}: {
  a: LaterAction;
  onDo?: ((id: string, strongAuth: boolean) => Promise<void>) | undefined;
}) {
  const t = useT();
  const verifyMe = useContext(AiVerifyMe);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const go = async () => {
    if (!onDo) return;
    setBusy(true);
    setNote(null);
    try {
      if (a.strong_auth) {
        const v = verifyMe
          ? await verifyMe(t('aic.card.verify_reason', { what: a.action }))
          : 'unavailable';
        if (v !== 'ok')
          return setNote(
            t(v === 'unavailable' ? 'aic.card.verify_none' : 'aic.card.verify_failed'),
          );
      }
      await onDo(a.id, a.strong_auth);
    } catch (e) {
      setNote(e instanceof Error && e.message ? e.message : t('wb.result.later_wrong'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="row g10 wb-res-line">
      <div className="col grow wb-res-text">
        <span className="f13 w6">{a.action}</span>
        <span className="f12 t3 ell" title={a.detail}>
          {a.detail || t('wb.result.later_why')}
        </span>
        {note ? <span className="f12 wb-res-bad">{note}</span> : null}
      </div>
      {a.state === 'todo' ? (
        onDo ? (
          <Button size="sm" disabled={busy} onClick={() => void go()}>
            {t('wb.result.do')}
          </Button>
        ) : null
      ) : (
        <span className={`f12 w6 wb-res-state is-${a.state}`}>
          {t(`wb.result.later.${a.state}`)}
        </span>
      )}
    </div>
  );
}

/** What was settled for the reviewer, and what waits for their nod; nothing of it: nothing shown. */
function Asides({
  r,
  changes,
  onChange,
  onLater,
}: {
  r: ResultVM;
  changes: Changes;
  onChange: (i: number, to: string | null) => void;
  onLater?: ((id: string, strongAuth: boolean) => Promise<void>) | undefined;
}) {
  const t = useT();
  return (
    <>
      {r.decisions.length ? (
        <Section title={t('wb.result.decided', { n: r.decisions.length })}>
          {r.decisions.map((d, i) => (
            <Decision
              key={i}
              d={d}
              to={changes[i]}
              onChange={r.canAct ? (to) => onChange(i, to) : undefined}
            />
          ))}
        </Section>
      ) : null}
      {r.notDone.length ? (
        <Section title={t('wb.result.not_done', { n: r.notDone.length })}>
          {r.notDone.map((x, i) => (
            <div key={i} className="f13 t2 wb-res-nd">
              {x}
            </div>
          ))}
        </Section>
      ) : null}
      {r.later.length ? (
        <Section title={t('wb.result.later', { n: r.later.length })}>
          {r.later.map((a) => (
            <Later key={a.id} a={a} onDo={onLater} />
          ))}
        </Section>
      ) : null}
    </>
  );
}

export function ResultCard({
  r,
  changes,
  onChange,
  onLater,
  onLate,
  onOpen,
  second,
  shots,
  diagnosis,
}: {
  r: ResultVM;
  changes: Changes;
  onChange: (i: number, to: string | null) => void;
  onLater?: ((id: string, strongAuth: boolean) => Promise<void>) | undefined;
  /** 按这句再做一遍: what was said after it was done, as the reason to send it back */
  onLate?: ((text: string) => void) | undefined;
  onOpen?: ((round: number, what: 'code' | 'prev' | 'log') => void) | undefined;
  second?: SecondReviewCalls | undefined;
  /** the pictures before and after, when the browser left any */
  shots?: ReactNode;
  /** no code has to change: the conclusion's own card takes the place of the change and the checks */
  diagnosis?: ReactNode;
}) {
  const t = useT();
  const d = r.delivery;
  const asides = <Asides r={r} changes={changes} onChange={onChange} onLater={onLater} />;
  const late = r.late.map((x, i) => (
    <SameLine
      key={i}
      tone="orange"
      icon={UsersIcon}
      title={t('same.late', { name: x.name })}
      sub={t('same.late.sub', { text: x.text })}
    >
      {onLate ? (
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec"
          onClick={() => onLate(t('same.late.reason', { name: x.name, text: x.text }))}
        >
          {t('same.late.redo')}
        </button>
      ) : null}
    </SameLine>
  ));
  if (diagnosis)
    return (
      <>
        {late}
        {diagnosis}
        {r.noLogs ? <div className="f12 t3">{r.noLogs}</div> : null}
        {r.decisions.length || r.notDone.length || r.later.length ? (
          <div className="card wb-res is-asides">{asides}</div>
        ) : null}
      </>
    );
  const doubts = d.second && d.second.state !== 'clean' ? d.second : null;
  return (
    <div className="card wb-res">
      <div className="row g8 wb-res-top">
        <span className="f15 w7 grow">{r.title}</span>
        <span className="f12 t3">
          {[r.people ? t('same.row.people', { n: r.people }) : null, r.span]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      {late.length ? <div className="col g8 sm-late">{late}</div> : null}
      <Section title={t('wb.result.what')}>
        {r.what.map((x, i) => (
          <div key={i} className="f13 wb-res-what">
            {x}
          </div>
        ))}
        <div className="row g8 f12 t3 wb-res-files">
          <BranchIcon width={13} height={13} />
          <span>
            {t('wb.delivery.files', { n: d.files.count })}{' '}
            <span className="wb-add">+{d.files.add}</span>{' '}
            <span className="wb-del">−{d.files.del}</span>
          </span>
          {onOpen ? (
            <button
              type="button"
              className="wb-link w6 rv-plain"
              onClick={() => onOpen(r.round, 'code')}
            >
              {t('wb.result.see_code')}
            </button>
          ) : null}
          {onOpen && d.diffFromLast ? (
            <button
              type="button"
              className="wb-link w6 rv-plain"
              onClick={() => onOpen(r.round, 'prev')}
            >
              {t('wb.delivery.diff_from_last')}
            </button>
          ) : null}
        </div>
      </Section>
      <Section title={t('wb.result.checked')}>
        <div className="wb-res-checks">
          {r.checks.map((c) => (
            <span key={c} className="row g6 f12">
              <span className="ck">
                <CheckIcon />
              </span>
              <span>{c}</span>
            </span>
          ))}
          {d.noPage ? (
            <span className="row g6 f12 wb-no-page">
              <span className="ck">–</span>
              <span>{d.noPage}</span>
            </span>
          ) : null}
        </div>
        {shots}
        {d.failed ? (
          <FailedChecks failed={d.failed} onLog={onOpen ? () => onOpen(r.round, 'log') : undefined}>
            <div className="f12 t3 wb-unheld-in" style={{ paddingTop: 6 }}>
              {t('wb.check_failed.why')}
            </div>
          </FailedChecks>
        ) : null}
        {r.noLogs ? <div className="f12 t3 wb-res-nolog">{r.noLogs}</div> : null}
        {doubts ? <DoubtBox s={doubts} calls={second} /> : null}
      </Section>
      {asides}
    </div>
  );
}

/** Under the result: what passing it leads to, 打回, 通过 — or 按改的再做一遍 once something is changed. */
export function ResultBar({
  r,
  changes,
  busy,
  error,
  onApprove,
  onReject,
  onRedo,
}: {
  r: ResultVM;
  changes: Changes;
  busy?: boolean | undefined;
  error?: string | null | undefined;
  onApprove?: (() => void) | undefined;
  onReject?: (() => void) | undefined;
  /** the changes as one opinion: one new round for all of them */
  onRedo?: ((text: string) => void) | undefined;
}) {
  const t = useT();
  const changed = Object.keys(changes).map(Number);
  const noCode = !!r.delivery.diagnosis;
  const redo = () =>
    onRedo?.(
      [
        t('wb.result.redo_head'),
        ...changed.map((i) =>
          t('wb.result.redo_line', {
            question: r.decisions[i]!.question,
            from: r.decisions[i]!.chose,
            to: changes[i]!,
          }),
        ),
      ].join('\n'),
    );
  return (
    <div className="col g8 wb-res-bar">
      <div className="row g10">
        <span className="f12 t2 grow">
          {changed.length ? t('wb.result.after_redo', { n: changed.length }) : r.after}
        </span>
        <Button variant={noCode ? 'sec' : 'red'} onClick={onReject} disabled={busy}>
          <UndoIcon />
          {t(noCode ? 'wb.diagnosis.recheck' : 'wb.result.reject')}
        </Button>
        <Button
          variant="pri"
          style={{ padding: '0 26px' }}
          onClick={changed.length ? redo : onApprove}
          disabled={busy}
        >
          {changed.length ? null : <CheckBoldIcon />}
          {t(
            changed.length
              ? 'wb.result.redo'
              : noCode
                ? 'wb.diagnosis.close'
                : r.toMain
                  ? 'wb.result.approve_main'
                  : 'wb.result.approve',
          )}
        </Button>
      </div>
      {error ? <ReviewToast text={error} /> : null}
    </div>
  );
}

/** 停下了，缺 ×××: what is done, the one thing that is missing and where to add it (01 §10.22). */
export function HaltedCard({
  h,
  onAnswer,
  onAddAccount,
}: {
  h: HaltedVM;
  /** says it to the one who waits, or starts the round again with it */
  onAnswer?: ((text: string) => Promise<void>) | undefined;
  onAddAccount?: (() => void) | undefined;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const say = (text: string) => {
    if (!onAnswer || busy) return;
    setBusy(true);
    setFailed(null);
    onAnswer(text)
      .catch((e: unknown) =>
        setFailed(e instanceof Error && e.message ? e.message : t('aic.refused.other')),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="card wb-halt">
      <div className="row g8 f15 w7 wb-halt-h">
        <WarnIcon width={16} height={16} strokeWidth={2.2} />
        <span className="grow">{t('wb.halt.title', { what: h.missing })}</span>
      </div>
      {h.done.length ? (
        <div className="wb-res-checks">
          {h.done.map((x) => (
            <span key={x} className="row g6 f12">
              <span className="ck">
                <CheckIcon />
              </span>
              <span>{x}</span>
            </span>
          ))}
        </div>
      ) : null}
      {h.why ? <div className="f13 t2 wb-res-what">{h.why}</div> : null}
      {h.canAct && onAnswer ? (
        <div className="row g8 wrap">
          {h.access && onAddAccount ? (
            <Button variant="pri" onClick={onAddAccount}>
              {t('wb.halt.add_account')}
            </Button>
          ) : null}
          {h.options.map((o) => (
            <Button key={o} disabled={busy} onClick={() => say(o)}>
              {o}
            </Button>
          ))}
          {h.listening ? null : (
            <Button disabled={busy} onClick={() => say(t('wb.halt.go_on_say'))}>
              {t('wb.halt.go_on')}
            </Button>
          )}
          {h.options.includes(t('wb.halt.skip')) ? null : (
            <Button disabled={busy} onClick={() => say(t('wb.halt.skip_say'))}>
              {t('wb.halt.skip')}
            </Button>
          )}
        </div>
      ) : null}
      {failed ? <div className="f12 wb-res-bad">{failed}</div> : null}
      <div className="f12 t3">{t('wb.halt.others')}</div>
    </div>
  );
}
