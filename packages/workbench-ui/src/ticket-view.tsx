// Ticket conversation (01 §3.4): header, tabs, the rounds as a conversation with the Bot's steps and
// delivery card, the review row, and the ticket AI composer at the bottom, which asks this ticket's AI.
import {
  WarnIcon,
  ArrowUpIcon,
  BotIcon,
  BranchIcon,
  Button,
  CheckIcon,
  ClockIcon,
  LinkIcon,
  LoaderIcon,
  PaperclipIcon,
  PencilIcon,
  Pill,
  PlayIcon,
  ScrollArea,
  SparkleIcon,
  SparkleOutlineIcon,
  Tabs,
  UsersIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { AiCard, decidedNote } from './ai-cards.tsx';
import { AiText } from './ai-text.tsx';
import { DoubtBox, SecondStep, type SecondReviewCalls } from './second-review.tsx';
import { FailedChecks } from './review-parts.tsx';
import { LogLookupCard } from './log-lookups.tsx';
import { HaltedCard, ResultBar, ResultCard, type Changes } from './ticket-result.tsx';
import type { OpenFile } from './ticket-files.tsx';
import { TakeoverCard, type TakeoverCalls } from './takeover-card.tsx';
import type { FixerWay } from './fixer-dialog.tsx';
import {
  type AiRef,
  placedEntries,
  type AiApprovalOutcome,
  type ItemPage,
  type ItemTab,
} from '@cloudcraft/core-protocol';
import { MoreTabs } from './plugin-slots.tsx';
import { tabBar, type TabCard } from './tabs/index.ts';
import type { AiDecision } from './ai-data.ts';
import { RefChips } from './ai-refs.tsx';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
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

/** One more line under the checks: why nothing was shown on a page (06 §16.21 第 21 条). */
function NoPageLine({ text }: { text: string }) {
  return (
    <div className="wb-step wb-no-page">
      <span className="ck">–</span>
      <span>{text}</span>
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
        {t(p.after ? 'wb.delivery.after_caption' : 'wb.delivery.before_caption')}
        {p.shot.seen === undefined ? null : ' · '}
        {p.shot.seen ? t('wb.delivery.seen') : null}
        {p.shot.seen === false ? (
          <button type="button" className="wb-link rv-plain" onClick={p.onOpen}>
            {t('wb.delivery.unseen')}
          </button>
        ) : null}
      </span>
    </div>
  );
}

function Shots({ d, onOpen }: { d: DeliveryVM; onOpen: (() => void) | undefined }) {
  return (
    <>
      {d.before ? <Shot shot={d.before} after={false} {...(onOpen ? { onOpen } : {})} /> : null}
      {d.after ? <Shot shot={d.after} after {...(onOpen ? { onOpen } : {})} /> : null}
    </>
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
              {d.noPage ? <NoPageLine text={d.noPage} /> : null}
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
          <Shots d={d} onOpen={open('evidence')} />
          <div className="col g6 grow" style={{ minWidth: 0 }}>
            <span className="f11 t3 ell">{d.verifiedOn}</span>
            {d.checks.map((c) => (
              <Check key={c.label} c={c} />
            ))}
            {d.noPage ? <NoPageLine text={d.noPage} /> : null}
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
  /** 按改的再做一遍: what was changed of 替你定的, as one opinion */
  onRedo?: ((text: string) => void) | undefined;
  /** 做: lets one action through that the AI left for a person */
  onLater?: ((id: string, strongAuth: boolean) => Promise<void>) | undefined;
  /** 停下了: answers what is missing; 去加账号 */
  onAnswer?: ((text: string) => Promise<void>) | undefined;
  onAddAccount?: (() => void) | undefined;
  /** 去看 AI 先写的计划 */
  onOpenPlan?: ((sessionId: string) => void) | undefined;
  busy?: boolean;
  /** error returned when the review failed (shown as .cc-toast, never swallowed) */
  reviewError?: string | null;
  /** 缺修复人: open the dialog at one of its ways */
  onFixer?: (way: FixerWay) => void;
  /** from a delivery card to the round's change or screenshots */
  onOpenRound?: (round: number, what: 'code' | 'prev' | 'evidence' | 'log') => void;
  /** asks this ticket's AI (its work-item topic); while it answers, what is sent is read at its next step */
  onAsk?: (text: string, refs?: AiRef[]) => Promise<void>;
  /** answers a confirm card of the ticket's AI */
  onDecide?: ((cardId: string, decision: AiDecision) => Promise<AiApprovalOutcome>) | undefined;
  /** opens a picture or a recording of a message large */
  onOpenFile?: ((f: OpenFile) => void) | undefined;
  /** takes back what the ticket's AI has not read yet */
  onWithdraw?: ((clientMsgId: string) => Promise<void>) | undefined;
  /** 我已在原单确认 (05 step 13) */
  onPlatformConfirm?: ((externalId: string) => Promise<void>) | undefined;
  /** 按这句再做一遍: opens 打回 with the words filled in */
  onSendBack?: ((text: string) => void) | undefined;
  /** 我来接手 (asks first), and what its card does */
  onTakeover?: (() => void) | undefined;
  takeover?: TakeoverCalls | undefined;
  /** 独立复核: mark a doubt, run a failed look again (M2g) */
  second?: SecondReviewCalls | undefined;
  /** 原单撤回提醒: 仍然继续修 / 取消这张单 (M2k-1) */
  onRecall?: ((decision: 'keep' | 'cancel') => Promise<void>) | undefined;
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
  const confirm = async (id: string) => {
    if (!onConfirm) return;
    setBusy(true);
    setFailed(null);
    try {
      await onConfirm(id);
    } catch (e) {
      setFailed(e instanceof Error && e.message ? e.message : t('wb.platform.failed'));
    } finally {
      setBusy(false);
    }
  };
  const { platform, items } = item;
  const one = items.length === 1 ? items[0]! : null;
  const gone = items.filter((x) => x.recalled).map((x) => x.key);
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
          <span className="f15 w7 grow">
            {one ? t('wb.platform.title', { platform }) : t('same.platform.title')}
          </span>
          <span className="f12 t3">
            {one ? t('wb.platform.when') : t('same.platform.count', { n: items.length })}
          </span>
        </div>
        {one ? (
          <>
            <div className="col g8" style={{ marginTop: 12 }}>
              {[1, 2, 3].map((n) => (
                <div key={n} className="row g10 f13">
                  <span className="wb-platform-no">{n}</span>
                  {t(`wb.platform.step${n}`, { platform })}
                </div>
              ))}
            </div>
            {one.can ? (
              <div className="row g8" style={{ marginTop: 14 }}>
                {one.url ? (
                  <a className="cc-btn cc-btn-sec" href={one.url} target="_blank" rel="noreferrer">
                    {t('wb.open_source', { source: platform })}
                  </a>
                ) : null}
                <Button variant="pri" disabled={busy} onClick={() => void confirm(one.id)}>
                  <CheckIcon width={14} height={14} strokeWidth={2.6} />
                  {t('wb.rail.confirmed_on_source')}
                </Button>
                <span className="grow" />
                <span className="f12 t3">{t('wb.platform.link_not_enough')}</span>
              </div>
            ) : null}
          </>
        ) : (
          // 几张原单：每张各点各的
          <div className="col" style={{ marginTop: 6 }}>
            {items.map((x) => (
              <div key={x.id} className="row g8 sm-orig">
                <Pill tone="blue">{x.platform}</Pill>
                {x.url ? (
                  <a className="mono f12 wb-link" href={x.url} target="_blank" rel="noreferrer">
                    {x.key}
                  </a>
                ) : (
                  <span className="mono f12">{x.key}</span>
                )}
                <span className="f12 t3 grow ell">{x.handler}</span>
                <span
                  className={`f12 ${x.done === null ? 'is-open' : 'is-done'}`}
                  title={x.done ?? ''}
                >
                  {t(x.done === null ? 'same.platform.open' : 'same.platform.clicked')}
                </span>
                {x.can ? (
                  <Button
                    size="sm"
                    variant="sec"
                    disabled={busy}
                    onClick={() => void confirm(x.id)}
                  >
                    {t('same.platform.mine')}
                  </Button>
                ) : null}
              </div>
            ))}
            {gone.length ? (
              <span className="f12 t3" style={{ paddingTop: 8 }}>
                {t('same.platform.recalled', { keys: gone.join(t('ob.list_sep')) })}
              </span>
            ) : null}
          </div>
        )}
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
};

function AiAnswer({ item }: { item: Extract<FlowItemVM, { kind: 'ai' }> }) {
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
              <AiText text={item.text} />
            </div>
          )}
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
  if (item.kind === 'log')
    return (
      <div style={{ marginLeft: 40 }}>
        <LogLookupCard x={item.x} />
        {item.shut ? <div className="lg-small lg-shut">{t('logs.raw.not_you')}</div> : null}
      </div>
    );
  if (item.kind === 'ai') return <AiAnswer item={item} />;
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
  if (item.kind === 'halted')
    return (
      <div style={{ marginLeft: 40 }}>
        <HaltedCard h={item} onAnswer={actions.onAnswer} onAddAccount={actions.onAddAccount} />
      </div>
    );
  if (item.kind === 'plan')
    return (
      <div className="card row g10 wb-plan" style={{ marginLeft: 40 }}>
        <span className="f13 w6 grow">
          {t(item.waiting ? 'wb.plan.waiting' : 'aic.task.plan.writing')}
        </span>
        {item.waiting && item.sessionId && actions.onOpenPlan ? (
          <Button variant="pri" onClick={() => actions.onOpenPlan!(item.sessionId!)}>
            {t('wb.plan.open')}
          </Button>
        ) : null}
      </div>
    );
  if (item.kind === 'takeover')
    return <TakeoverCard item={item} calls={actions.takeover} onFailedLog={actions.onOpenRound} />;
  if (item.kind === 'platform')
    return <PlatformConfirm item={item} onConfirm={actions.onPlatformConfirm} />;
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
        {item.text ? <div className="wb-me">{item.text}</div> : null}
        {item.shots?.length ? (
          <div className="row g8 wrap wb-me-shots">
            {item.shots.map((s) => (
              <button
                key={s.id}
                type="button"
                className="shot wb-shot wb-me-shot rv-plain"
                title={s.label}
                aria-label={t('rv.ev.open_file', { name: s.label })}
                onClick={() => actions.onOpenFile?.({ id: s.id, name: s.label, video: !!s.video })}
              >
                {s.image ? <img src={s.image} alt={s.label} /> : null}
                {s.video ? (
                  <span className="wb-shot-play">
                    <PlayIcon width={12} height={12} />
                  </span>
                ) : null}
              </button>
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
      </div>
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
        {sure && r.waiting ? (
          <span className="f12 w6">{t('same.cancel.waiting', { names: r.waiting })}</span>
        ) : null}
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

/** 自带的标签，或者插件的（页面配置里的编号） */
export type TicketTab = ItemTab | (string & {});
/** 插件的一样东西，和它在页面配置里的编号 */
export interface Placed {
  id: string;
  node: ReactNode;
}

export function TicketView(
  p: {
    ticket: TicketDetailVM;
    /** 标题左边的返回 */
    left?: ReactNode;
    /** 事项的页面配置：标签和按钮放哪些、怎么排 */
    page: ItemPage;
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
    /** plugins' tabs (ticket.tabs) */
    pluginTabs?: TabCard[];
    /** plugins' buttons on the ticket (ticket.actions), right of the tabs */
    tools?: Placed[];
    /** plugins' cards in the conversation (ticket.timeline.cards and what they posted) */
    timeline?: ReactNode;
    /** 团队同事分诊卡与补充信息请求（AC9d，排在收单分隔线下面） */
    triage?: ReactNode;
    /** where the AI found its code (06 §16.20.1 第 37 条), under what was said */
    found?: ReactNode;
    /** what became of what several people said (06 §16.22), under the tabs */
    same?: ReactNode;
    /** 编辑页面；没有「搭团队界面」权限的人没有这个入口 */
    onEditPage?: () => void;
    /** counts up each time the AI colleague changes this ticket while it is open */
    aiEdits?: number;
  } & ReviewActions,
) {
  const t = useT();
  const k = p.ticket;
  const bar = tabBar(p.page, k, t, p.pluginTabs, p.tab);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  // 指着正在看的标签问（docs/10 §4.2）：只带编号，跟着下一句话交出去
  const [about, setAbout] = useState<AiRef[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const [toInput, setToInput] = useState(0);
  useEffect(() => {
    if (toInput) input.current?.focus();
  }, [toInput]);
  const pointHere = () => {
    const at = [...bar.row, ...bar.more].find((x) => x.key === p.tab);
    const tab = at && at.key !== 'chat' ? at : null;
    setAbout([
      {
        kind: 'page',
        ticket_no: k.id,
        ...(tab ? { tab: tab.key } : {}),
        title: [k.id, tab?.label].filter(Boolean).join(' · '),
      },
    ]);
    p.onTab('chat');
    setToInput((n) => n + 1);
  };
  // a draft belongs to its ticket
  useEffect(() => {
    setText('');
    setAbout([]);
  }, [k.id]);
  const send = (run: () => Promise<void>) => {
    if (sending) return;
    setSending(true);
    run()
      .then(() => {
        setText('');
        setAbout([]);
      })
      .catch(() => {})
      .finally(() => setSending(false));
  };
  const blocked = sending;
  const submit = () => {
    const v = text.trim();
    if (!v || blocked) return;
    if (r) asked.current = `${k.id}:${r.round}`;
    send(() => p.onAsk?.(v, about.length ? about : undefined) ?? Promise.resolve());
  };
  // the triage follows what came in: the maker's words, or the first round's line
  const opening = k.flow.findIndex((f) => f.kind === 'user' && f.opening);
  const triageAfter = opening >= 0 ? opening : k.flow[0]?.kind === 'divider' ? 0 : -1;
  // what the reviewer changed of what was settled for them, until it is handed back
  const r = k.result;
  const [changes, setChanges] = useState<Changes>({});
  useEffect(() => setChanges({}), [k.id, r?.round]);
  // the AI changed this ticket while something was being written here: said once, what is written stays
  const writing = !!text.trim() || Object.keys(changes).length > 0;
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (p.aiEdits && writing) setTouched(true);
    // only a new edit counts, not starting to write after one
  }, [p.aiEdits]);
  useEffect(() => {
    if (!writing) setTouched(false);
  }, [writing]);
  // the newest round is at the bottom: open each ticket there; an answer grows when it comes in. A
  // result waiting for its review is on top: stay there while the conversation loads, until something
  // is asked here: then its answer comes into view
  const end = useRef<HTMLDivElement>(null);
  const newest = k.flow.at(-1);
  const tail = newest?.kind === 'ai' ? `${newest.state}:${newest.text.length}` : '';
  const top = useRef<HTMLDivElement>(null);
  const asked = useRef('');
  useEffect(() => {
    // braces: scrollIntoView returns a promise in newer browsers, never hand it to React
    if (r && asked.current !== `${k.id}:${r.round}`)
      void top.current?.scrollIntoView({ block: 'start' });
    else void end.current?.scrollIntoView({ block: 'end' });
  }, [k.id, r?.round, k.flow.length, tail]);
  return (
    <main className="glass panel col grow wb-main">
      <header className="wb-head">
        <div className="row g12">
          {p.left}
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
          ) : k.manual ? (
            <span className="appic ic-man">
              <PencilIcon width={18} height={18} strokeWidth={2.2} />
            </span>
          ) : null}
          <div className="col grow" style={{ minWidth: 0 }}>
            <h1 className="ell">{k.title}</h1>
            <div className="f12 t3" style={{ marginTop: 2 }}>
              {k.id} ·{' '}
              <span style={{ color: 'var(--ink-red)', fontWeight: 700 }}>{k.priority}</span>
              {k.labels?.length ? ` · ${k.labels.join(t('triage.sep'))}` : ''} · {k.metaAfter}
              {k.fixerPending ? (
                <>
                  {' · '}
                  {t('wb.rail.fixer')}{' '}
                  <span style={{ color: 'var(--ink-red)', fontWeight: 700 }}>
                    {t('wb.rail.pending')}
                  </span>
                </>
              ) : null}
              {k.manual ? ` · ${t('wb.meta.manual')}` : null}
            </div>
          </div>
          {p.badges}
          <Pill tone={k.state.tone}>{k.state.text}</Pill>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <Tabs value={p.tab} onChange={p.onTab} onHover={bar.prepare} items={bar.row} />
          <MoreTabs items={bar.more} active={p.tab} onPick={p.onTab} />
          <span className="grow" />
          {placedEntries(
            p.page.actions,
            [],
            (p.tools ?? []).map((x) => x.id),
          ).map((e) => (
            <Fragment key={e.id}>
              {e.id !== 'open_source' ? (
                p.tools?.find((x) => x.id === e.id)?.node
              ) : k.source?.url ? (
                <a className="f12 wb-link" href={k.source.url} target="_blank" rel="noreferrer">
                  {e.name ?? t('wb.open_source', { source: k.source.platform })}
                </a>
              ) : null}
            </Fragment>
          ))}
          {p.onAsk ? (
            <button
              type="button"
              className="cc-uis-link row g4 f12"
              style={{ flex: 'none', marginLeft: 12, alignSelf: 'center' }}
              title={t('ip.point_hint')}
              onClick={pointHere}
            >
              <SparkleOutlineIcon width={12} height={12} />
              {t('ip.point')}
            </button>
          ) : null}
          {p.onEditPage ? (
            <button
              type="button"
              className="cc-ip-x"
              style={{ marginLeft: 8 }}
              title={t('ip.edit')}
              aria-label={t('ip.edit')}
              onClick={p.onEditPage}
            >
              <PencilIcon width={13} height={13} />
            </button>
          ) : null}
        </div>
        {p.banner}
      </header>
      {k.recall ? <RecallBanner r={k.recall} onRecall={p.onRecall} /> : null}
      {p.same}
      {p.panel ? (
        p.panel
      ) : (
        <>
          <ScrollArea className="grow wb-flow-scroll" style={{ minHeight: 0 }}>
            <div
              className={`col g10 wb-flow${r ? ' has-result' : ''}`}
              style={{ minHeight: '100%' }}
            >
              {r ? (
                <div ref={top} className="col g10 wb-res-wrap">
                  <ResultCard
                    r={r}
                    changes={changes}
                    onChange={(i, to) =>
                      setChanges((all) => {
                        const next = { ...all };
                        if (to === null) delete next[i];
                        else next[i] = to;
                        return next;
                      })
                    }
                    onLater={r.canAct ? p.onLater : undefined}
                    onLate={r.canAct ? p.onSendBack : undefined}
                    onOpen={p.onOpenRound}
                    second={p.second}
                    shots={
                      r.delivery.before || r.delivery.after ? (
                        <div className="row g14 wb-res-shots">
                          <Shots
                            d={r.delivery}
                            onOpen={
                              p.onOpenRound ? () => p.onOpenRound!(r.round, 'evidence') : undefined
                            }
                          />
                        </div>
                      ) : undefined
                    }
                    diagnosis={
                      r.delivery.diagnosis ? (
                        <Diagnosis
                          d={r.delivery}
                          x={r.delivery.diagnosis}
                          onLog={p.onOpenRound ? () => p.onOpenRound!(r.round, 'log') : undefined}
                        />
                      ) : undefined
                    }
                  />
                </div>
              ) : null}
              {k.flow.map((f, i) => (
                <Fragment key={i}>
                  <Flow
                    item={f}
                    actions={{
                      onAnswer: p.onAnswer,
                      onAddAccount: p.onAddAccount,
                      onOpenPlan: p.onOpenPlan,
                      onFixer: p.onFixer,
                      onOpenRound: p.onOpenRound,
                      onDecide: p.onDecide,
                      onWithdraw: p.onWithdraw,
                      onOpenFile: p.onOpenFile,
                      onPlatformConfirm: p.onPlatformConfirm,
                      onTakeover: p.onTakeover,
                      takeover: p.takeover,
                      second: p.second,
                      sending,
                      send,
                    }}
                  />
                  {i === triageAfter ? (
                    <>
                      {p.found}
                      {p.triage}
                    </>
                  ) : null}
                </Fragment>
              ))}
              {triageAfter < 0 ? (
                <>
                  {p.found}
                  {p.triage}
                </>
              ) : null}
              {p.timeline}
              <div ref={end} />
            </div>
          </ScrollArea>
          {r?.canAct ? (
            <ResultBar
              r={r}
              changes={changes}
              busy={p.busy}
              error={p.reviewError}
              onApprove={p.onApprove}
              onReject={p.onReject}
              onRedo={p.onRedo}
            />
          ) : null}
          {touched ? (
            <div className="row g6 f12 t3 wb-touched" role="status">
              <SparkleIcon width={12} height={12} />
              <span>{t('wb.ai.touched')}</span>
            </div>
          ) : null}
          <div className="wb-composer">
            <RefChips refs={about} onDrop={() => setAbout([])} />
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
                  k.composer.running
                    ? 'wb.ai.placeholder_steer'
                    : r?.canAct
                      ? 'wb.ai.placeholder_result'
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
                aria-label={t('wb.ai.send')}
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
