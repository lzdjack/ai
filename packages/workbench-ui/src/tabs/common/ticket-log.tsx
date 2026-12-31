// The ticket's 执行日志 tab (design PC-执行日志报错): the round's steps, each attempt's log as the
// executor sent it when the step ended, what went wrong first. Secrets are masked before upload.
import type {
  AiRef,
  RoundLogAttempt,
  RoundLogStep,
  RoundRecord,
  StepLog,
} from '@cloudcraft/core-protocol';
import { pluginUnsure, reasonText } from '@cloudcraft/core-protocol';
import {
  Button,
  CheckBoldIcon,
  CopyIcon,
  ImageIcon,
  SparkleOutlineIcon,
  LoaderIcon,
  RefreshIcon,
  ScrollArea,
  Seg,
  TerminalIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useEffect, useState, type ReactNode } from 'react';
import { askedAbout, ExplanationCard, failedText } from '../../ai-refs.tsx';
import { AiText } from '../../ai-text.tsx';
import { inheritedRound, keyLines, logRows, logTone, openingStep } from '../../round-map.ts';
import { Nothing, useFiles, type ReviewCalls } from '../../review-parts.tsx';
import type { LineAi } from '../code/ticket-code.tsx';
import { shortTime } from '../../ticket-map.ts';

const clock = (iso: string) => {
  const d = new Date(iso);
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
};
const tookOf = (a: RoundLogAttempt) => {
  if (!a.started_at || !a.finished_at) return null;
  const s = Math.max(0, Math.round((+new Date(a.finished_at) - +new Date(a.started_at)) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const sectionName = (kind: string, t: Translate) => t(`rv.log.section.${kind}`);
const titleOf = (s: RoundLogStep, t: Translate) => s.title ?? t(`wb.step.${s.key}`);

export function TicketLog(p: {
  record: RoundRecord;
  calls: ReviewCalls;
  roundPick: ReactNode;
  /** a round with more than one to pick from draws the pick over the steps */
  showPick: boolean;
  /** the round is stuck and the caller may send the Bot back with a note (06 §3.1 重试) */
  onRetry?: ((note: string, done?: boolean) => Promise<void>) | undefined;
  /** … or take it over (asks first) */
  onTakeover?: (() => void) | undefined;
  /** the caller's work-item topic: 「AI 解读」 asks it about a failed attempt (06 §16.1) */
  ai?: LineAi | undefined;
}) {
  const t = useT();
  const steps = p.record.steps;
  const opening = openingStep(steps);
  const [picked, setPicked] = useState<string | null>(null);
  const [no, setNo] = useState<number | null>(null);
  const step = steps.find((s) => s.key === (picked ?? opening)) ?? null;
  if (!step) return <Nothing title={t('rv.log.none')} hint={t('rv.log.none_hint')} />;
  const a = step.attempts.find((x) => x.attempt_no === no) ?? step.attempts.at(-1) ?? null;
  const failed = !!a && logTone(a.status) === 'err' && inheritedRound(a) === null;
  const why =
    p.ai && failed && a ? (
      <ExplainCard ai={p.ai} round={p.record.round_no} step={step.key} attempt={a.attempt_no} />
    ) : null;
  const detail = <StepDetail key={step.key} step={step} calls={p.calls} a={a} onAttempt={setNo} />;
  return (
    <ScrollArea className="grow" style={{ minHeight: 0 }}>
      <div className="col g14 rv-pad">
        {p.showPick ? <div className="row g8">{p.roundPick}</div> : null}
        <div className="card wb-pipe">
          {steps.map((s, i) => {
            const tone = logTone(s.status);
            const last = s.attempts.at(-1);
            return (
              <button
                key={s.key}
                type="button"
                className={`wb-pst rv-plain${tone === 'ok' ? ' is-done' : ''}`}
                aria-current={s.key === step.key}
                onClick={() => {
                  setPicked(s.key);
                  setNo(null);
                }}
              >
                <span className={`wb-pdot is-${tone}`}>
                  {tone === 'ok' ? (
                    <CheckBoldIcon width={14} height={14} />
                  ) : tone === 'run' ? (
                    <LoaderIcon />
                  ) : tone === 'err' ? (
                    '!'
                  ) : (
                    i + 1
                  )}
                </span>
                <span
                  className={`f13 w6 rv-pst-name${tone === 'err' ? ' is-err' : ''}${s.key === step.key ? ' is-on' : ''}`}
                >
                  {titleOf(s, t)}
                </span>
                <span className="f11 t3">
                  {last && inheritedRound(last) !== null
                    ? t('rv.log.kept', { n: inheritedRound(last)! })
                    : s.status === 'skipped'
                      ? t('rv.log.skipped')
                      : tone === 'err'
                        ? t('rv.log.blocked', { n: s.attempts.length })
                        : tone === 'run'
                          ? t('rv.log.running')
                          : tone === 'ok' && last?.finished_at
                            ? shortTime(last.finished_at, t)
                            : t(s.status === 'cancelled' ? 'rv.log.cancelled' : 'rv.log.waiting')}
                </span>
              </button>
            );
          })}
        </div>
        {p.onRetry || why ? (
          <div className="row g14 rv-log-split">
            <div className="col grow" style={{ minWidth: 0 }}>
              {detail}
            </div>
            <div className="col g10 rv-log-side">
              {why}
              {p.onRetry ? (
                <RetryCard
                  onRetry={p.onRetry}
                  onTakeover={p.onTakeover}
                  unsure={steps.some(
                    (s) => s.status === 'failed' && pluginUnsure(s.attempts.at(-1)?.error),
                  )}
                />
              ) : null}
            </div>
          </div>
        ) : (
          detail
        )}
      </div>
    </ScrollArea>
  );
}

/** 「需要你」: a note for the Bot and a retry of the step that stopped (design PC-执行日志报错). */
function RetryCard({
  onRetry,
  onTakeover,
  unsure,
}: {
  /** a plugin's step nobody knows the end of */
  unsure: boolean;
  onRetry: (note: string, done?: boolean) => Promise<void>;
  onTakeover?: (() => void) | undefined;
}) {
  const t = useT();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const go = async (done?: boolean) => {
    setBusy(true);
    setFailed(null);
    try {
      await onRetry(note.trim(), done);
    } catch (e) {
      setFailed(e instanceof Error && e.message ? e.message : t('rv.log.retry_failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card col rv-need">
      <div className="f13 w7">{t('rv.log.need_title')}</div>
      <textarea
        className="wb-field"
        rows={2}
        value={note}
        maxLength={2000}
        onChange={(e) => setNote(e.target.value)}
        placeholder={t('rv.log.need_placeholder')}
        aria-label={t('rv.log.need_title')}
      />
      <div className="row g8" style={{ flexWrap: 'wrap' }}>
        <Button variant="pri" disabled={busy} onClick={() => void go()}>
          <RefreshIcon width={14} height={14} />
          {t('rv.log.retry')}
        </Button>
        {unsure ? (
          <Button disabled={busy} onClick={() => void go(true)}>
            {t('rv.log.already_done')}
          </Button>
        ) : null}
        {onTakeover ? (
          <Button disabled={busy} onClick={onTakeover}>
            {t('rv.log.takeover')}
          </Button>
        ) : null}
      </div>
      {failed ? <div className="f12 rv-red">{failed}</div> : null}
      <div className="f11 t3">{t(unsure ? 'rv.log.already_done_sub' : 'rv.log.retry_hint')}</div>
    </div>
  );
}

/**
 * 「AI 解读」 of a failed attempt (design PC-执行日志报错): asks the caller's work-item topic with the attempt's log as
 * the reference; the explanation comes back as a card, marked as not verified.
 */
function ExplainCard(p: { ai: LineAi; round: number; step: string; attempt: number }) {
  const t = useT();
  const { ai } = p;
  const ref: AiRef = {
    kind: 'log',
    work_item_id: ai.workItemId,
    round_no: p.round,
    step_key: p.step,
    attempt_no: p.attempt,
  };
  const asked = askedAbout(
    ai.topic.detail,
    ai.topic.streaming?.text ?? null,
    (r) =>
      r.kind === 'log' &&
      r.round_no === p.round &&
      r.step_key === p.step &&
      r.attempt_no === p.attempt,
  );
  const last = asked.at(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyTopic = !!ai.topic.detail?.turn;
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await ai.ask(t('ai.why.ask_text'), [ref]);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  if (last?.explanation) return <ExplanationCard e={last.explanation} />;
  return (
    <div className="card col g10 ai-why">
      <div className="row g8">
        <span className="wb-aiav rv-aiav">
          <SparkleOutlineIcon width={12} height={12} />
        </span>
        <span className="f14 w7 grow">{t('ai.why.title')}</span>
      </div>
      {last?.pending ? (
        <span className="row g8 f13 t3">
          <span className="cc-spinner cc-spinner-sm" />
          {t('ai.why.reading')}
        </span>
      ) : (
        <>
          {last?.failed ? (
            <span className="f13 rv-red">{failedText(last.failed, t)}</span>
          ) : last?.answer ? (
            <span className="f13 t2">
              <AiText text={last.answer} />
            </span>
          ) : (
            <span className="f13 t2">{t('ai.why.hint')}</span>
          )}
          <div className="row">
            <Button size="sm" disabled={busy || busyTopic} onClick={() => void go()}>
              <SparkleOutlineIcon width={13} height={13} />
              {t(last ? 'ai.why.again' : 'ai.why.ask')}
            </Button>
          </div>
        </>
      )}
      {error ? <div className="f12 rv-red">{error}</div> : null}
    </div>
  );
}

/** An attempt's label: how it came to be, when nobody started it. */
const attemptKey = (a: { auto_retry: boolean; returned: boolean }) =>
  a.auto_retry ? 'rv.log.attempt_auto' : a.returned ? 'rv.log.attempt_returned' : 'rv.log.attempt';

function StepDetail({
  step,
  calls,
  a,
  onAttempt: setNo,
}: {
  step: RoundLogStep;
  calls: ReviewCalls;
  /** the attempt on screen: the last one unless another was picked */
  a: RoundLogAttempt | null;
  onAttempt: (no: number) => void;
}) {
  const t = useT();
  const list = step.attempts;
  const [all, setAll] = useState(false);
  const [shots, setShots] = useState(false);
  useEffect(() => {
    setAll(false);
    setShots(false);
  }, [a?.attempt_no]);
  const logs = useFiles<StepLog>([a?.log_id ?? null], calls.json);
  const urls = useFiles(shots && a ? a.images.map((x) => x.evidence_id) : [], calls.image);
  if (!a)
    return (
      <div className="card f13 t2 rv-note">
        {t(step.status === 'skipped' ? 'rv.log.skipped' : 'rv.log.not_started')}
      </div>
    );
  const got = a.log_id ? (logs[a.log_id] ?? 'loading') : null;
  const log = got && typeof got !== 'string' ? got : null;
  const failed = logTone(a.status) === 'err';
  const bad = log?.sections.find((s) => s.ok === false);
  const exit = bad?.exit_code;
  const rows = log ? logRows(log.sections) : [];
  const omitted = log?.sections.reduce((n, s) => n + s.omitted, 0) ?? 0;
  const inherited = inheritedRound(a);
  const shown = log ? keyLines(log.sections) : [];
  const took = tookOf(a);
  const copy = () => {
    const parts = shown.map(
      (x) =>
        `[${sectionName(x.section.kind, t)}${x.section.repo ? ` ${x.section.repo}` : ''}]\n${x.lines.map((l) => l.text).join('\n')}`,
    );
    void navigator.clipboard?.writeText(
      [
        ...parts,
        ...(a.output ? [a.output] : []),
        ...(a.error ? [reasonText(a.error, t)] : []),
      ].join('\n\n'),
    );
  };
  return (
    <div className="col g10" style={{ minWidth: 0 }}>
      <div className="row g8 rv-step-hd">
        <span className={`f15 w7 ell${failed ? ' rv-red' : ''}`}>
          {t(
            !failed
              ? 'rv.log.title'
              : pluginUnsure(a.error)
                ? 'rv.log.title_unsure'
                : 'rv.log.title_failed',
            { step: titleOf(step, t) },
          )}
        </span>
        {exit !== undefined && failed ? (
          <span className="wb-tag is-red">{t('rv.log.exit', { code: exit })}</span>
        ) : null}
        {took ? <span className="wb-tag is-gray">{t('rv.log.took', { t: took })}</span> : null}
        <span className="grow" />
        {list.length > 1 ? (
          <Seg
            size="sm"
            value={String(a.attempt_no)}
            onChange={(k) => setNo(Number(k))}
            items={[...list].reverse().map((x) => ({
              key: String(x.attempt_no),
              label: t(attemptKey(x), {
                n: x.attempt_no,
                at: x.started_at ? shortTime(x.started_at, t) : '',
              }),
            }))}
          />
        ) : null}
      </div>
      {a.skip_reason === 'human_takeover' ? (
        <div className="card f13 t2 rv-note">{t('rv.log.skipped_human')}</div>
      ) : null}
      {inherited !== null ? (
        <div className="card f13 t2 rv-note">{t('rv.log.kept_note', { n: inherited })}</div>
      ) : (
        <>
          <div className="rv-err">
            {got === 'loading' ? <div className="d">{t('rv.loading')}</div> : null}
            {got === 'failed' ? <div className="w">{t('rv.log.read_failed')}</div> : null}
            {got === null && a.output ? (
              a.output.split('\n').map((line, k) => <div key={k}>{line || ' '}</div>)
            ) : got === null ? (
              <div className="d">
                {t(a.status === 'running' ? 'rv.log.while_running' : 'rv.log.no_log')}
              </div>
            ) : null}
            {shown.map((x, i) => (
              <div key={i}>
                <div className="d">
                  # {sectionName(x.section.kind, t)}
                  {x.section.repo ? ` · ${x.section.repo}` : ''}
                  {x.section.exit_code !== undefined
                    ? ` · ${t('rv.log.exit', { code: x.section.exit_code })}`
                    : ''}
                </div>
                {x.lines.map((l, k) => (
                  <div
                    key={k}
                    className={l.level === 'error' ? 'h e' : l.level === 'warn' ? 'w' : ''}
                  >
                    {l.at ? <span className="d">[{clock(l.at)}] </span> : null}
                    {l.text || ' '}
                  </div>
                ))}
                {x.hidden ? <div className="d">{t('rv.log.hidden', { n: x.hidden })}</div> : null}
              </div>
            ))}
            {a.error ? (
              <div className={failed ? 'e' : 'w'}>
                {reasonText(a.error, t)}
                {took ? <span className="d"> {t('rv.log.after', { t: took })}</span> : null}
              </div>
            ) : null}
          </div>
          <div className="row g8">
            <Button size="sm" onClick={copy} disabled={!shown.length && !a.error && !a.output}>
              <CopyIcon width={13} height={13} />
              {t(failed ? 'rv.log.copy_error' : 'rv.log.copy')}
            </Button>
            {rows.length ? (
              <Button size="sm" onClick={() => setAll(!all)} aria-expanded={all}>
                <TerminalIcon />
                {t(all ? 'rv.log.fold' : 'rv.log.unfold', { n: rows.length })}
              </Button>
            ) : null}
            {a.images.length ? (
              <Button size="sm" onClick={() => setShots(!shots)} aria-expanded={shots}>
                <ImageIcon />
                {t(failed ? 'rv.log.shots_failed' : 'rv.log.shots', { n: a.images.length })}
              </Button>
            ) : null}
            <span className="grow" />
            <span className="f11 t3">{t('rv.log.masked')}</span>
          </div>
          {shots ? (
            <div className="rv-cards">
              {a.images.map((x) => {
                const u = x.evidence_id ? urls[x.evidence_id] : undefined;
                return (
                  <div key={x.name} className="col g6 rv-card">
                    <div className="shot rv-shot">
                      {u && u !== 'loading' && u !== 'failed' ? <img src={u} alt="" /> : null}
                    </div>
                    <span className="f12 t2 ell">
                      {x.purged || u === 'failed' ? t('rv.ev.gone.purged') : x.name}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}
          {all ? (
            <div className="card rv-ctx">
              <div className="row g8" style={{ marginBottom: 4 }}>
                <span className="f12 w6 t2 grow">{t('rv.log.context', { n: a.attempt_no })}</span>
                <span className="f11 t3">
                  {t('rv.log.lines', { n: rows.length })}
                  {omitted ? ` · ${t('rv.log.omitted', { n: omitted })}` : ''}
                </span>
              </div>
              <ScrollArea style={{ height: 'min(420px, 50vh)' }}>
                <div className="rv-log">
                  {rows.map((x) => (
                    <div key={x.no}>
                      {x.first ? (
                        <div className="rv-log-sec">{sectionName(x.section, t)}</div>
                      ) : null}
                      <div className={`ln${x.line.level ? ` is-${x.line.level}` : ''}`}>
                        <span className="ts">{x.no}</span>
                        {x.line.at ? <span className="ts">{clock(x.line.at)}</span> : null}
                        <span className="lv">
                          {x.line.level === 'error'
                            ? 'ERROR'
                            : x.line.level === 'warn'
                              ? 'WARN'
                              : ''}
                        </span>
                        <span className="tx">{x.line.text}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </ScrollArea>
            </div>
          ) : null}
        </>
      )}
      {list
        .filter((x) => x !== a)
        .reverse()
        .map((x) => (
          <div key={x.attempt_no} className="card flat rv-past">
            <div className="row g8">
              <span className="f12 w6 t2">
                {t(attemptKey(x), {
                  n: x.attempt_no,
                  at: x.started_at ? shortTime(x.started_at, t) : '',
                })}
              </span>
              <span className={`wb-tag is-${logTone(x.status) === 'ok' ? 'green' : 'orange'}`}>
                {t(`rv.log.status.${x.status}`)}
              </span>
              <span className="grow" />
              <span className="f12 t3">{t('rv.log.keep')}</span>
            </div>
            <div className="f12 t2 rv-break" style={{ marginTop: 4 }}>
              {x.error
                ? reasonText(x.error, t).split('\n').slice(0, 3).join(' ')
                : t('rv.log.no_error')}
            </div>
          </div>
        ))}
    </div>
  );
}
