// Ticket conversation (01 §3.4): header, tabs, the rounds as a conversation with the Bot's steps and
// delivery card, the Bot's questions, the review row, and the ticket AI composer at the bottom — which
// answers the Bot's open question when the caller may, and otherwise asks this ticket's AI.
import {
  WarnIcon,
  ArrowUpIcon,
  BotIcon,
  BranchIcon,
  Button,
  CheckBoldIcon,
  CheckIcon,
  ClockIcon,
  LinkIcon,
  LoaderIcon,
  MessageQuestionIcon,
  PaperclipIcon,
  Pill,
  PlayIcon,
  ScrollArea,
  ServerIcon,
  SparkleOutlineIcon,
  Tabs,
  UndoIcon,
  UsersIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { AiCard, decidedNote } from './ai-colleague.tsx';
import { DoubtBox, SecondStep, type SecondReviewCalls } from './second-review.tsx';
import { Checkbox, FailedChecks } from './review-parts.tsx';
import { TakeoverCard, type TakeoverCalls } from './takeover-card.tsx';
import type { FixerWay } from './fixer-dialog.tsx';
import type { AiApprovalOutcome } from '@cloudcraft/core-protocol';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  CitationVM,
  DeliveryVM,
  EvidenceShotVM,
  FlowItemVM,
  SourceRecallVM,
  TicketDetailVM,
} from './types.ts';

/** A labelled line of the delivery card: 根因, 改法, 验证 (PC-交付卡-根因改法与验证). */
function DeliveryRow(p: { label: string; children: ReactNode }) {
  return (
    <div className="wb-delivery-row">
      <b>{p.label}</b>
      <div className="wb-delivery-text">{p.children}</div>
    </div>
  );
}

function Check({ c }: { c: DeliveryVM['checks'][number] }) {
  return (
    <div className="wb-step is-strong">
      <span className="ck">
        <CheckIcon />
      </span>
      {c.label}
    </div>
  );
}

function Shot(p: { shot: EvidenceShotVM; after: boolean; onOpen?: () => void }) {
  const t = useT();
  return (
    <div className="col g6 wb-shot-col">
      <div
        className={`shot wb-shot${p.after ? ' is-after' : ''}${p.onOpen ? ' is-link' : ''}`}
        onClick={p.onOpen}
      >
        {p.shot.image ? <img src={p.shot.image} alt="" /> : null}
        <span className={`wb-shot-tag${p.after ? ' is-ok' : ''}`}>
          {p.shot.duration
            ? t(p.after ? 'wb.delivery.after_tag' : 'wb.delivery.before_tag', {
                d: p.shot.duration,
              })
            : t(p.after ? 'wb.delivery.after_still' : 'wb.delivery.before_still')}
        </span>
        {p.shot.duration ? (
          <span className="wb-shot-play">
            <PlayIcon />
          </span>
        ) : null}
      </div>
      <span className="f11 t3">
        {t(p.after ? 'wb.delivery.after_caption' : 'wb.delivery.before_caption')} ·{' '}
        {p.shot.seen ? (
          t('wb.delivery.seen')
        ) : (
          <button type="button" className="wb-link rv-plain" onClick={p.onOpen}>
            {t('wb.delivery.unseen')}
          </button>
        )}
      </span>
    </div>
  );
}

/** AI 诊断结论 (design PC-工作台-边界补全, 3): why no code has to change, what was tried, how it was checked. */
function Diagnosis({
  d,
  x,
  onLog,
}: {
  d: DeliveryVM;
  x: NonNullable<DeliveryVM['diagnosis']>;
  onLog: (() => void) | undefined;
}) {
  const t = useT();
  return (
    <div className="card wb-delivery">
      <div className="row g8">
        <span className="cc-tag cc-tag-p">{t('wb.diagnosis.tag')}</span>
        <span className="f13 t2">
          {t('wb.diagnosis.round', { round: d.round })} · {x.category}
        </span>
        <span className="grow" />
        <span className="f12 t3">
          {d.by} · {d.at}
        </span>
      </div>
      <div className="f15 w7 wb-diagnosis-cause">
        {t('wb.diagnosis.root_cause', { text: d.rootCause })}
      </div>
      <div className="f13 t2 wb-delivery-body">{x.why}</div>
      <div className="f12 w6 t3 wb-diagnosis-h">{t('wb.diagnosis.attempts')}</div>
      <ol className="f13 t2 wb-diagnosis-list">
        {x.attempts.map((a, i) => (
          <li key={i}>{a}</li>
        ))}
      </ol>
      {x.nextStep ? (
        <>
          <div className="f12 w6 t3 wb-diagnosis-h">{t('wb.diagnosis.next_step')}</div>
          <div className="f13 t2">{x.nextStep}</div>
        </>
      ) : null}
      <div className="row g10 wb-delivery-foot">
        <div className={`wb-step ${x.verified ? 'is-strong' : 'is-untested'}`}>
          <span className="ck">{x.verified ? <CheckIcon /> : '!'}</span>
          {t(x.verified ? 'wb.diagnosis.verified' : 'wb.diagnosis.unverified')}
        </div>
        {x.verified && onLog ? (
          <button type="button" className="wb-link rv-plain f12" onClick={onLog}>
            {t('wb.diagnosis.see_log')}
          </button>
        ) : null}
        <span className="grow" />
        <span className="f12 t3">{t('wb.diagnosis.no_merge')}</span>
      </div>
    </div>
  );
}

function Delivery({
  d,
  onOpen,
  second,
}: {
  d: DeliveryVM;
  onOpen: ReviewActions['onOpenRound'];
  second?: SecondReviewCalls | undefined;
}) {
  const t = useT();
  const open = (what: 'code' | 'prev' | 'evidence') =>
    onOpen ? () => onOpen(d.round, what) : undefined;
  if (d.diagnosis)
    return (
      <Diagnosis d={d} x={d.diagnosis} onLog={onOpen ? () => onOpen(d.round, 'log') : undefined} />
    );
  return (
    <div className="card wb-delivery">
      <div className="row g8">
        <span className="f15 w7 grow">
          {d.failed
            ? t('wb.delivery.title_unchecked', { round: d.round, n: d.failed.length })
            : t('wb.delivery.title', { round: d.round })}
        </span>
        <span className="f12 t3">
          {d.by} · {d.at}
        </span>
      </div>
      <div className="f13 t2 wb-delivery-body">
        <DeliveryRow label={t('wb.delivery.root_cause')}>{d.rootCause}</DeliveryRow>
        {d.change ? <DeliveryRow label={t('wb.delivery.change')}>{d.change}</DeliveryRow> : null}
        {d.notes?.map((n) => (
          <DeliveryRow key={n.label} label={n.label}>
            {n.text}
          </DeliveryRow>
        ))}
        {d.response ? (
          <DeliveryRow label={t('wb.delivery.response')}>
            {d.response}{' '}
            {d.responseHandled ? <span className="wb-ok">{t('wb.delivery.handled')}</span> : null}
            {d.diffFromLast ? (
              <button type="button" className="wb-link wb-gap rv-plain" onClick={open('prev')}>
                {t('wb.delivery.diff_from_last')}
              </button>
            ) : null}
          </DeliveryRow>
        ) : null}
        {d.before || d.after ? null : (
          <DeliveryRow label={t('wb.delivery.verify')}>
            <span className="f12 t3">{d.verifiedOn}</span>
            <div className="wb-delivery-checks">
              {d.checks.map((c) => (
                <Check key={c.label} c={c} />
              ))}
            </div>
            {d.reproTests?.map((f) => (
              <div key={f} className="row g8 f12 wb-delivery-test">
                <span className="t3">{t('wb.delivery.repro_test')}</span>
                <span className="mono grow ell">{f}</span>
                {onOpen ? (
                  <button type="button" className="wb-link rv-plain" onClick={open('code')}>
                    {t('wb.delivery.open_test')}
                  </button>
                ) : null}
              </div>
            ))}
          </DeliveryRow>
        )}
      </div>
      {d.before || d.after ? (
        <div className="row g14" style={{ marginTop: 12, alignItems: 'stretch' }}>
          {d.before ? <Shot shot={d.before} after={false} onOpen={open('evidence')} /> : null}
          {d.after ? <Shot shot={d.after} after onOpen={open('evidence')} /> : null}
          <div className="col g6 grow" style={{ minWidth: 0 }}>
            <span className="f11 t3 ell">{d.verifiedOn}</span>
            {d.checks.map((c) => (
              <Check key={c.label} c={c} />
            ))}
          </div>
        </div>
      ) : null}
      {d.failed ? (
        <FailedChecks failed={d.failed} onLog={onOpen ? () => onOpen(d.round, 'log') : undefined}>
          <div className="f12 t3 wb-unheld-in" style={{ paddingTop: 6 }}>
            {t('wb.check_failed.why')}
          </div>
        </FailedChecks>
      ) : null}
      {d.second ? <DoubtBox s={d.second} calls={second} /> : null}
      <div className="row g10 wb-delivery-foot">
        <BranchIcon style={{ color: 'var(--text-3)' }} />
        <button type="button" className="f13 rv-plain" onClick={open('code')}>
          {t('wb.delivery.files', { n: d.files.count })}{' '}
          <span className="wb-add">+{d.files.add}</span>{' '}
          <span className="wb-del">−{d.files.del}</span>
        </button>
        <span className="f12 t3">{d.mr}</span>
        <div className="wb-delivery-skills">
          {d.skills.map((s) => (
            <span key={s} className="cc-pill">
              {s}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

interface ReviewActions {
  onApprove?: () => void;
  onReject?: () => void;
  busy?: boolean;
  /** 缺修复人: open the dialog at one of its ways */
  onFixer?: (way: FixerWay) => void;
  /** from a delivery card to the round's change or screenshots */
  onOpenRound?: (round: number, what: 'code' | 'prev' | 'evidence' | 'log') => void;
  /** answers the Bot's open question (a quick answer or what was typed) */
  onAnswer?: (questionId: string, text: string, saveRule: boolean) => Promise<void>;
  /** asks this ticket's AI (its work-item topic); while it answers, what is sent is read at its next step */
  onAsk?: (text: string) => Promise<void>;
  /** answers a confirm card of the ticket's AI */
  onDecide?:
    ((cardId: string, decision: 'approved' | 'denied') => Promise<AiApprovalOutcome>) | undefined;
  /** takes back what the ticket's AI has not read yet */
  onWithdraw?: ((clientMsgId: string) => Promise<void>) | undefined;
  /** 我已在原单确认 (05 step 13) */
  onPlatformConfirm?: (() => Promise<void>) | undefined;
  /** 我来接手 (asks first), and what its card does */
  onTakeover?: (() => void) | undefined;
  takeover?: TakeoverCalls | undefined;
  /** 独立复核: mark a doubt, run a failed look again (M2g) */
  second?: SecondReviewCalls | undefined;
  /** 原单撤回提醒: 仍然继续修 / 取消这张单 (M2k-1) */
  onRecall?: ((decision: 'keep' | 'cancel') => Promise<void>) | undefined;
  /** 等执行器: to the executors page, to 全局 AI's 按单选模型 */
  onRunners?: (() => void) | undefined;
  onRoutes?: (() => void) | undefined;
}

/** What the reviewer does with a round: 审核通过 a change, or 确认结单 when no code has to change. */
function ReviewRow({ sha, actions }: { sha: string | null; actions: ReviewActions }) {
  const t = useT();
  const noCode = sha === null;
  return (
    <div className="row g10">
      {noCode ? (
        <Button onClick={actions.onReject} disabled={actions.busy}>
          <UndoIcon />
          {t('wb.diagnosis.recheck')}
        </Button>
      ) : (
        <span className="f12 t3">
          {t('wb.review.target')}{' '}
          <span className="mono" style={{ color: 'var(--text)' }}>
            {sha}
          </span>
        </span>
      )}
      <span className="grow" />
      {noCode ? null : (
        <Button variant="red" onClick={actions.onReject} disabled={actions.busy}>
          <UndoIcon />
          {t('wb.review.reject')}
        </Button>
      )}
      <Button
        variant="pri"
        style={{ padding: '0 20px' }}
        onClick={actions.onApprove}
        disabled={actions.busy}
      >
        <CheckBoldIcon />
        {noCode ? t('wb.diagnosis.close') : t('wb.review.approve', { sha })}
      </Button>
    </div>
  );
}

/**
 * 还差一件事：回原平台确认 (design PC-工单-待原平台确认): open the source in a new window, confirm there
 * the platform's own way, then click here — opening the link alone is not a confirmation.
 */
function PlatformConfirm({
  item,
  onConfirm,
}: {
  item: Extract<FlowItemVM, { kind: 'platform' }>;
  onConfirm: ReviewActions['onPlatformConfirm'];
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const confirm = async () => {
    if (!onConfirm) return;
    setBusy(true);
    setFailed(null);
    try {
      await onConfirm();
    } catch (e) {
      setFailed(e instanceof Error && e.message ? e.message : t('wb.platform.failed'));
    } finally {
      setBusy(false);
    }
  };
  const platform = item.platform;
  return (
    <div className="row g10" style={{ alignItems: 'flex-start' }}>
      <span className="wb-botav">
        <BotIcon width={16} height={16} />
      </span>
      <div className="card grow wb-platform">
        <div className="row g8">
          <span className="wb-icbox is-purple" style={{ width: 26, height: 26, borderRadius: 8 }}>
            <CheckIcon width={15} height={15} strokeWidth={2.4} />
          </span>
          <span className="f15 w7 grow">{t('wb.platform.title', { platform })}</span>
          <span className="f12 t3">{t('wb.platform.when')}</span>
        </div>
        <div className="col g8" style={{ marginTop: 12 }}>
          {[1, 2, 3].map((n) => (
            <div key={n} className="row g10 f13">
              <span className="wb-platform-no">{n}</span>
              {t(`wb.platform.step${n}`, { platform })}
            </div>
          ))}
        </div>
        {item.canConfirm ? (
          <div className="row g8" style={{ marginTop: 14 }}>
            {item.url ? (
              <a className="cc-btn cc-btn-sec" href={item.url} target="_blank" rel="noreferrer">
                {t('wb.open_source', { source: platform })}
              </a>
            ) : null}
            <Button variant="pri" disabled={busy} onClick={() => void confirm()}>
              <CheckIcon width={14} height={14} strokeWidth={2.6} />
              {t('wb.rail.confirmed_on_source')}
            </Button>
            <span className="grow" />
            <span className="f12 t3">{t('wb.platform.link_not_enough')}</span>
          </div>
        ) : null}
        {failed ? (
          <div className="f12" style={{ marginTop: 8, color: 'var(--ink-red)' }}>
            {failed}
          </div>
        ) : null}
      </div>
    </div>
  );
}

type FlowActions = ReviewActions & {
  sending: boolean;
  send: (run: () => Promise<void>) => void;
  /** 同时保存为项目规则 */
  saveRule: boolean;
  /** starts the caller's answer with these words */
  prefill: (text: string) => void;
};

function Question({
  item,
  actions,
}: {
  item: Extract<FlowItemVM, { kind: 'question' }>;
  actions: FlowActions;
}) {
  const t = useT();
  return (
    <div className={`card wb-question${item.open ? ' is-open' : ''}`}>
      <div className="row g8">
        <span className="wb-icbox is-orange" style={{ width: 26, height: 26, borderRadius: 8 }}>
          <MessageQuestionIcon />
        </span>
        <span className="f15 w7 grow">{item.title}</span>
        <span className="f12 t3">
          {item.by} · {item.at}
        </span>
      </div>
      <div className="f13 t2 wb-question-body">{item.why}</div>
      {item.shots.length ? (
        <div className="row g14 wrap wb-question-shots">
          {item.shots.map((s) => (
            <button
              key={s.id}
              type="button"
              className="shot wb-shot wb-question-shot rv-plain"
              aria-label={s.label}
              disabled={s.gone || !actions.onOpenRound}
              onClick={() => actions.onOpenRound?.(s.round, 'evidence')}
            >
              {s.image ? <img src={s.image} alt="" /> : null}
              <span className="wb-shot-tag">{s.gone ? t('wb.question.shot_gone') : s.label}</span>
            </button>
          ))}
          {item.tried ? (
            <span className="f12 t3 wb-question-tried">
              {t('wb.question.tried', { text: item.tried })}
            </span>
          ) : null}
        </div>
      ) : item.tried ? (
        <div className="f12 t3" style={{ marginTop: 6 }}>
          {t('wb.question.tried', { text: item.tried })}
        </div>
      ) : null}
      {item.ruleSaved ? (
        <div className="f12 t3" style={{ marginTop: 8 }}>
          {t('wb.question.rule_saved')}
        </div>
      ) : null}
      {item.canAnswer ? (
        <>
          <div className="f12 w6 t2" style={{ marginTop: 12 }}>
            {t(item.options.length ? 'wb.question.pick' : 'wb.question.type')}
          </div>
          {item.options.length ? (
            <div className="row g8 wrap" style={{ marginTop: 8 }}>
              {item.options.map((o) => (
                <button
                  key={o}
                  type="button"
                  className="wb-qr"
                  disabled={actions.sending}
                  onClick={() =>
                    actions.send(
                      () => actions.onAnswer?.(item.id, o, actions.saveRule) ?? Promise.resolve(),
                    )
                  }
                >
                  {o}
                </button>
              ))}
            </div>
          ) : null}
          <div className="row g8 wrap wb-question-exits">
            <Button
              size="sm"
              disabled={actions.sending}
              onClick={() => actions.prefill(t('wb.question.reproduced_prefix'))}
            >
              {t('wb.question.reproduced')}
            </Button>
            {item.canTake && actions.onTakeover ? (
              <Button size="sm" disabled={actions.sending} onClick={actions.onTakeover}>
                {t('wb.question.take')}
              </Button>
            ) : null}
          </div>
        </>
      ) : item.open ? (
        <div className="f12 t3" style={{ marginTop: 12 }}>
          {t('wb.question.wait_assignee')}
        </div>
      ) : null}
    </div>
  );
}

function AiAnswer({
  item,
  onCite,
}: {
  item: Extract<FlowItemVM, { kind: 'ai' }>;
  onCite: (c: CitationVM) => void;
}) {
  const t = useT();
  return (
    <div className="row g10" style={{ alignItems: 'flex-start' }}>
      <span className="wb-aiav">
        <SparkleOutlineIcon />
      </span>
      <div className="col g10 grow" style={{ minWidth: 0 }}>
        <div className="card wb-ai">
          {item.state === 'pending' && !item.text ? (
            <span className="f13 t3">{t('wb.ai.thinking')}</span>
          ) : (
            <div className={`f13 wb-ai-text${item.state === 'failed' ? ' is-failed' : ''}`}>
              {item.text}
            </div>
          )}
          {item.sources.length ? (
            <div className="row g6 wrap f12 t3 wb-ai-src">
              <span>{t('wb.ai.sources')}</span>
              {item.sources.map((c, i) =>
                c.to ? (
                  <button
                    key={i}
                    type="button"
                    className="wb-link rv-plain"
                    onClick={() => onCite(c)}
                  >
                    {c.label}
                  </button>
                ) : (
                  <span key={i}>{c.label}</span>
                ),
              )}
            </div>
          ) : null}
          {item.state === 'pending' ? null : (
            <div className="f11 t3" style={{ marginTop: 6 }}>
              {t('wb.ai.answered_note', { at: item.at })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Flow({ item, actions }: { item: FlowItemVM; actions: FlowActions }) {
  const t = useT();
  if (item.kind === 'divider')
    return (
      <div className={`wb-divider${item.tone === 'orange' ? ' is-orange' : ''}`}>{item.text}</div>
    );
  if (item.kind === 'question')
    return (
      <div style={{ marginLeft: 40 }}>
        <Question item={item} actions={actions} />
      </div>
    );
  if (item.kind === 'ai')
    return (
      <AiAnswer
        item={item}
        onCite={(c) => c.to && c.round !== null && actions.onOpenRound?.(c.round, c.to)}
      />
    );
  if (item.kind === 'ai_card')
    return (
      <div style={{ marginLeft: 40 }}>
        <AiCard
          card={item.card}
          onDecide={async (d) =>
            actions.onDecide ? decidedNote(await actions.onDecide(item.card.id, d), t) : null
          }
        />
      </div>
    );
  if (item.kind === 'takeover')
    return <TakeoverCard item={item} calls={actions.takeover} onFailedLog={actions.onOpenRound} />;
  if (item.kind === 'platform')
    return <PlatformConfirm item={item} onConfirm={actions.onPlatformConfirm} />;
  if (item.kind === 'waiting')
    return (
      <div style={{ marginLeft: 40 }}>
        <WaitingCard item={item} actions={actions} />
      </div>
    );
  if (item.kind === 'nofixer')
    return (
      <div className="row g10" style={{ alignItems: 'flex-start' }}>
        <span className="wb-botav">
          <BotIcon width={16} height={16} />
        </span>
        <div className="card grow wb-nofixer">
          <div className="row g8">
            <span className="wb-icbox is-red" style={{ width: 26, height: 26, borderRadius: 8 }}>
              <UsersIcon width={14} height={14} strokeWidth={2.2} />
            </span>
            <span className="f15 w7 grow">{t('wb.nofixer.title')}</span>
            <span className="f12 t3">{t('wb.nofixer.who')}</span>
          </div>
          <div className="f13 t2" style={{ marginTop: 8, lineHeight: 1.65 }}>
            {item.body}
          </div>
          {actions.onFixer ? (
            <div className="row g8" style={{ marginTop: 14 }}>
              {item.hasOwner ? (
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-pri"
                  onClick={() => actions.onFixer!('bind')}
                >
                  <LinkIcon width={13} height={13} />
                  {t('wb.nofixer.bind')}
                </button>
              ) : null}
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-glass"
                onClick={() => actions.onFixer!('temp')}
              >
                {t('wb.nofixer.temp')}
              </button>
              <span className="grow" />
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-ghost"
                style={{ color: 'var(--ink-red)' }}
                onClick={() => actions.onFixer!('cancel')}
              >
                {t('wb.nofixer.cancel')}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    );
  if (item.kind === 'user')
    return (
      <div className="col" style={{ alignItems: 'flex-end', gap: 4 }}>
        <div className="wb-me">{item.text}</div>
        {item.shots?.length ? (
          <div className="row g8 wrap wb-me-shots">
            {item.shots.map((s) => (
              <span key={s.id} className="shot wb-shot wb-me-shot" title={s.label}>
                {s.image ? <img src={s.image} alt={s.label} /> : null}
              </span>
            ))}
          </div>
        ) : null}
        <span className="row g6 f11 t3">
          {item.note}
          {item.withdraw && actions.onWithdraw ? (
            <button
              type="button"
              className="f11 w6 wb-link rv-plain"
              onClick={() => void actions.onWithdraw!(item.withdraw!).catch(() => {})}
            >
              {t('aic.withdraw')}
            </button>
          ) : null}
        </span>
      </div>
    );
  if (item.kind === 'supplement')
    return (
      <>
        <div className="col" style={{ alignItems: 'flex-end', gap: 4 }}>
          <span className="f11 t3">{item.by}</span>
          <div className="wb-me">{item.text}</div>
        </div>
        <div className="row g10" style={{ alignItems: 'flex-start' }}>
          <span className="wb-botav">
            <BotIcon width={16} height={16} />
          </span>
          <div className="row g8 wb-ack">
            <span className={`cc-tag cc-tag-${item.state.tone}`}>{item.state.text}</span>
            <span className="f13">{item.reply}</span>
          </div>
        </div>
      </>
    );
  return (
    <div className="row g10" style={{ alignItems: 'flex-start' }}>
      <span className="wb-botav">
        <BotIcon width={16} height={16} />
      </span>
      <div className="col g10 grow" style={{ minWidth: 0 }}>
        <div className="row g14 wrap wb-steps">
          {item.steps.map((s, i) => {
            const st = item.stepStates?.[i] ?? 'done';
            return (
              <span
                key={i}
                className={`wb-step${st === 'warn' ? ' is-untested' : st === 'wait' ? ' is-wait' : st === 'todo' ? ' is-todo' : st === 'now' ? ' is-now' : ''}`}
              >
                {st === 'wait' ? (
                  <ClockIcon width={14} height={14} />
                ) : st === 'now' ? (
                  <LoaderIcon width={14} height={14} />
                ) : (
                  <span className="ck">
                    {st === 'done' ? <CheckIcon /> : st === 'warn' ? '!' : null}
                  </span>
                )}
                {s}
              </span>
            );
          })}
          {item.second ? <SecondStep s={item.second} /> : null}
          <span className="grow" />
          {item.note ? (
            <span className="f12 t3">{item.note}</span>
          ) : (
            <span className="f12 t3">
              {t('wb.flow.took', { min: item.minutes })}
              {actions.onOpenRound ? (
                <>
                  {' · '}
                  <button
                    type="button"
                    className="rv-plain wb-flow-log"
                    onClick={() => actions.onOpenRound?.(item.round, 'log')}
                  >
                    {t('wb.flow.open_log')}
                  </button>
                </>
              ) : null}
            </span>
          )}
        </div>
        {item.delivery ? (
          <Delivery d={item.delivery} onOpen={actions.onOpenRound} second={actions.second} />
        ) : null}
        {item.review ? <ReviewRow sha={item.review.sha} actions={actions} /> : null}
      </div>
    </div>
  );
}

/** Puts the engine's name in bold where the text names it. */
function withEngine(text: string, engine: string): ReactNode {
  const parts = text.split('\u0001');
  return parts.flatMap((x, i) => (i ? [<b key={i}>{engine}</b>, x] : [x]));
}

/**
 * 等执行器 (design PC-工单-修复中-等执行器): the round's route picked an engine no online executor
 * runs; it starts by itself once one does.
 */
function WaitingCard({
  item,
  actions,
}: {
  item: Extract<FlowItemVM, { kind: 'waiting' }>;
  actions: FlowActions;
}) {
  const t = useT();
  const mark = '\u0001';
  return (
    <div className="card wb-waiting">
      <div className="row g8">
        <span className="wb-icbox is-orange" style={{ width: 26, height: 26, borderRadius: 8 }}>
          <ServerIcon width={15} height={15} strokeWidth={2.2} />
        </span>
        <span className="f15 w7 grow">{t('wb.waiting.title')}</span>
        <span className="f12 t3">{t('wb.waiting.since', { at: item.since })}</span>
      </div>
      <div className="f13 t2" style={{ marginTop: 8, lineHeight: 1.65 }}>
        {withEngine(
          t(item.rule ? 'wb.waiting.body_rule' : 'wb.waiting.body', {
            rule: item.rule,
            engine: mark,
          }),
          item.engine,
        )}
        {item.online ? t('wb.waiting.online', { name: item.online }) : t('wb.waiting.none_online')}
        <br />
        {t('wb.waiting.auto', { engine: item.engine })}
      </div>
      <div className="row g8 f12 t2 wb-waiting-last">
        <MessageQuestionIcon width={13} height={13} style={{ color: 'var(--text-3)' }} />
        <span className="grow">{item.last}</span>
      </div>
      {actions.onRunners || actions.onRoutes ? (
        <div className="row g8" style={{ marginTop: 12 }}>
          {actions.onRunners ? (
            <Button size="sm" onClick={actions.onRunners}>
              {t('wb.waiting.runners')}
            </Button>
          ) : null}
          {actions.onRoutes ? (
            <Button size="sm" onClick={actions.onRoutes}>
              {t('wb.waiting.routes')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 原单撤回提醒 (M2k-1, design PC-工单-原单已撤回): the Bot goes on, releases wait for a fixer.
 * 取消这张单 asks once more on the same button before it closes the ticket.
 */
function RecallBanner({
  r,
  onRecall,
}: {
  r: SourceRecallVM;
  onRecall?: ((decision: 'keep' | 'cancel') => Promise<void>) | undefined;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const decide = (d: 'keep' | 'cancel') => {
    if (!onRecall || busy) return;
    if (d === 'cancel' && !sure) return setSure(true);
    setBusy(true);
    onRecall(d)
      .catch(() => {})
      .finally(() => {
        setBusy(false);
        setSure(false);
      });
  };
  return (
    <div className="row g12 wb-recall">
      <span className="wb-recall-ic">
        <WarnIcon width={16} height={16} strokeWidth={2.2} />
      </span>
      <div className="col grow" style={{ minWidth: 0, gap: 2 }}>
        <span className="f13 w7">
          {t(`wb.recall.title.${r.kind}`, { platform: r.platform, at: r.at })}
        </span>
        <span className="f12 t2">{t('wb.recall.sub')}</span>
      </div>
      {r.url ? (
        <a
          className="f12 w6 wb-link"
          style={{ flex: 'none' }}
          href={r.url}
          target="_blank"
          rel="noreferrer"
        >
          {t('wb.recall.open')}
        </a>
      ) : null}
      {r.canDecide && onRecall ? (
        <>
          <Button size="sm" variant="sec" disabled={busy} onClick={() => decide('keep')}>
            {t('wb.recall.keep')}
          </Button>
          <Button size="sm" variant="red" disabled={busy} onClick={() => decide('cancel')}>
            {t(sure ? 'wb.recall.cancel_sure' : 'wb.recall.cancel')}
          </Button>
        </>
      ) : null}
    </div>
  );
}

export type TicketTab = 'chat' | 'code' | 'evidence' | 'log' | (string & {});

export function TicketView(
  p: {
    ticket: TicketDetailVM;
    tab: TicketTab;
    onTab: (t: TicketTab) => void;
    /** the open tab's content, shown in place of the conversation */
    panel?: ReactNode;
    /**
     * The plugin slot ticket.header.banner (06 §12.2 views, §14.6 item 6): a strip under the tabs that
     * takes no space while nothing fills it.
     */
    banner?: ReactNode;
    /** plugins' badges on this ticket, by its state */
    badges?: ReactNode;
    /** plugin tabs past the second (ticket.tabs), at the end of the tab row */
    moreTabs?: ReactNode;
    /** plugins' buttons on the ticket (ticket.actions), right of the tabs */
    tools?: ReactNode;
    /** plugins' cards in the conversation (ticket.timeline.cards and what they posted) */
    timeline?: ReactNode;
  } & ReviewActions,
) {
  const t = useT();
  const k = p.ticket;
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [saveRule, setSaveRule] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // a draft belongs to its ticket
  useEffect(() => setText(''), [k.id]);
  const send = (run: () => Promise<void>) => {
    if (sending) return;
    setSending(true);
    run()
      .then(() => setText(''))
      .catch(() => {})
      .finally(() => setSending(false));
  };
  const answering = k.composer.answering;
  const rule = k.composer.rule;
  // each question asks again whether its answer is worth keeping
  useEffect(() => setSaveRule(false), [answering]);
  const blocked = sending;
  const submit = () => {
    const v = text.trim();
    if (!v || blocked) return;
    send(() =>
      answering
        ? (p.onAnswer?.(answering, v, saveRule && !!rule) ?? Promise.resolve())
        : (p.onAsk?.(v) ?? Promise.resolve()),
    );
  };
  // the newest round is at the bottom: open each ticket there; an answer grows when it comes in
  const end = useRef<HTMLDivElement>(null);
  const newest = k.flow.at(-1);
  const tail = newest?.kind === 'ai' ? `${newest.state}:${newest.text.length}` : '';
  useEffect(() => {
    // braces: scrollIntoView returns a promise in newer browsers, never hand it to React
    void end.current?.scrollIntoView({ block: 'end' });
  }, [k.id, k.flow.length, tail]);
  return (
    <main className="glass panel col grow wb-main">
      <header className="wb-head">
        <div className="row g12">
          {k.source ? (
            k.source.icon ? (
              <span className="appic ob-mark">
                <img src={`data:image/svg+xml;utf8,${encodeURIComponent(k.source.icon)}`} alt="" />
              </span>
            ) : (
              <span className="appic" style={{ background: 'var(--btn-pri-bg)' }}>
                {k.source.code}
              </span>
            )
          ) : null}
          <div className="col grow" style={{ minWidth: 0 }}>
            <h1 className="ell">{k.title}</h1>
            <div className="f12 t3" style={{ marginTop: 2 }}>
              {k.id} · <span style={{ color: 'var(--ink-red)' }}>{k.priority}</span> · {k.metaAfter}
              {k.fixerPending ? (
                <>
                  {' · '}
                  {t('wb.rail.fixer')}{' '}
                  <span style={{ color: 'var(--ink-red)', fontWeight: 700 }}>
                    {t('wb.rail.pending')}
                  </span>
                </>
              ) : null}
            </div>
          </div>
          {p.badges}
          <Pill tone={k.state.tone}>{k.state.text}</Pill>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <Tabs
            value={p.tab}
            onChange={p.onTab}
            items={[
              { key: 'chat', label: t('wb.tab.chat') },
              { key: 'code', label: t('wb.tab.code', { n: k.counts.code }) },
              { key: 'evidence', label: t('wb.tab.evidence', { n: k.counts.evidence }) },
              { key: 'log', label: t('wb.tab.log') },
              ...k.extraTabs,
            ]}
          />
          {p.moreTabs}
          <span className="grow" />
          {p.tools}
          {k.source?.url ? (
            <a className="f12 wb-link" href={k.source.url} target="_blank" rel="noreferrer">
              {t('wb.open_source', { source: k.source.platform })}
            </a>
          ) : null}
        </div>
        {p.banner}
      </header>
      {k.recall ? <RecallBanner r={k.recall} onRecall={p.onRecall} /> : null}
      {p.panel ? (
        p.panel
      ) : (
        <>
          <ScrollArea className="grow wb-flow-scroll" style={{ minHeight: 0 }}>
            <div className="col g10 wb-flow" style={{ minHeight: '100%' }}>
              {k.flow.map((f, i) => (
                <Flow
                  key={i}
                  item={f}
                  actions={{
                    onApprove: p.onApprove,
                    onReject: p.onReject,
                    busy: p.busy,
                    onFixer: p.onFixer,
                    onOpenRound: p.onOpenRound,
                    onAnswer: p.onAnswer,
                    onDecide: p.onDecide,
                    onWithdraw: p.onWithdraw,
                    saveRule: saveRule && !!rule,
                    onPlatformConfirm: p.onPlatformConfirm,
                    onTakeover: p.onTakeover,
                    onRunners: p.onRunners,
                    onRoutes: p.onRoutes,
                    takeover: p.takeover,
                    second: p.second,
                    sending,
                    send,
                    prefill: (v) => {
                      setText(v);
                      input.current?.focus();
                    },
                  }}
                />
              ))}
              {p.timeline}
              <div ref={end} />
            </div>
          </ScrollArea>
          <div className="wb-composer">
            {answering && rule ? (
              <div className="row g8 wb-keep">
                <Checkbox
                  on={saveRule}
                  onChange={setSaveRule}
                  label={
                    text.trim()
                      ? t('wb.question.save_rule', {
                          project: rule.project,
                          rule: t('question.rule_text', {
                            question: rule.question,
                            answer: text.trim(),
                          }),
                        })
                      : t('wb.question.save_rule_empty', { project: rule.project })
                  }
                />
                <span className="grow" />
                <span className="f12 t3 wb-keep-note">
                  {t(saveRule ? 'wb.question.save_rule_on' : 'wb.question.save_rule_off')}
                </span>
              </div>
            ) : null}
            <div className="row g10 wb-composer-box">
              <span className="row g6 wb-composer-tag">
                <span>
                  <SparkleOutlineIcon />
                </span>
                <span className="f13 w7">{t('wb.ai.label')}</span>
                <span className="f12 t3 mono">{k.id}</span>
              </span>
              <input
                ref={input}
                className="f14 grow wb-composer-input"
                value={text}
                maxLength={2000}
                placeholder={t(
                  answering
                    ? 'wb.ai.placeholder_answer'
                    : k.composer.running
                      ? 'wb.ai.placeholder_steer'
                      : 'wb.ai.placeholder',
                )}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  submit();
                }}
              />
              <PaperclipIcon style={{ color: 'var(--text-3)' }} />
              <button
                type="button"
                className="wb-send"
                aria-label={t(answering ? 'wb.ai.send_answer' : 'wb.ai.send')}
                disabled={blocked || !text.trim()}
                onClick={submit}
              >
                <ArrowUpIcon />
              </button>
            </div>
          </div>
        </>
      )}
    </main>
  );
}
