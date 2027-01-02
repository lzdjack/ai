// 一件有单号的任务的「结果」（docs/10 §17.16 第 33、35 条；图 PC-项目-看Bug结果、PC-项目-进行中、PC-项目-停下了缺账号）：第一条是谁说了什么，
// 接着这一轮做到哪了、结果卡；前面几轮收成一行。结果卡、交付卡、缺东西、接手这些都是原来工单页的。
import {
  Avatar,
  BranchIcon,
  Button,
  CheckIcon,
  ChevronRightIcon,
  LinkIcon,
  Pill,
  PlayIcon,
  UsersIcon,
  useT,
  WarnIcon,
} from '@cloudcraft/ui-kit';
import { DoubtBox, SecondStep, type SecondReviewCalls } from './second-review.tsx';
import { FailedChecks } from './review-parts.tsx';
import { LogLookupCard } from './log-lookups.tsx';
import { HaltedCard, ResultCard, type Changes } from './ticket-result.tsx';
import type { OpenFile } from './ticket-files.tsx';
import { TakeoverCard, type TakeoverCalls } from './takeover-card.tsx';
import type { FixerWay } from './fixer-dialog.tsx';
import { StepRows, StepsDone, type StepRow } from './work-steps.tsx';
import { useState, type ReactNode } from 'react';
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
  onOpen: FlowActions['onOpenRound'];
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

/** 「结果」里能点的 */
export interface FlowActions {
  /** 做: lets one action through that the AI left for a person */
  onLater?: ((id: string, strongAuth: boolean) => Promise<void>) | undefined;
  /** 停下了: answers what is missing; 去加账号 */
  onAnswer?: ((text: string) => Promise<void>) | undefined;
  onAddAccount?: (() => void) | undefined;
  /** 缺修复人: open the dialog at one of its ways */
  onFixer?: ((way: FixerWay) => void) | undefined;
  /** from a delivery card to the round's change or screenshots */
  onOpenRound?: (round: number, what: 'code' | 'prev' | 'evidence' | 'log') => void;
  /** opens a picture or a recording of a message large */
  onOpenFile?: ((f: OpenFile) => void) | undefined;
  /** 我已在原单确认 (05 step 13) */
  onPlatformConfirm?: ((externalId: string) => Promise<void>) | undefined;
  /** 按这句再做一遍: opens the send-back with the words filled in */
  onSendBack?: ((text: string) => void) | undefined;
  takeover?: TakeoverCalls | undefined;
  /** 独立复核: mark a doubt, run a failed look again (M2g) */
  second?: SecondReviewCalls | undefined;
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
  onConfirm: FlowActions['onPlatformConfirm'];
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
    <div className="card wb-platform">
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
                <Button size="sm" variant="sec" disabled={busy} onClick={() => void confirm(x.id)}>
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
  );
}

/** 第一条：自己说的是蓝色气泡，别人提的是头像加灰底，写明从哪来（01 §10.28） */
function Said({ item, onOpenFile }: { item: Extract<FlowItemVM, { kind: 'user' }> } & FlowActions) {
  const t = useT();
  const [all, setAll] = useState(false);
  const shots = item.shots?.length ? (
    <div className="row g8 wrap wb-me-shots">
      {item.shots.map((s) => (
        <button
          key={s.id}
          type="button"
          className="shot wb-shot wb-me-shot rv-plain"
          title={s.label}
          aria-label={t('rv.ev.open_file', { name: s.label })}
          onClick={() => onOpenFile?.({ id: s.id, name: s.label, video: !!s.video })}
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
  ) : null;
  if (item.from) {
    const { name, source } = item.from;
    const long = item.text.length > LONG_TEXT;
    return (
      <div className="wp-quo">
        <Avatar name={name || '?'} label={name.slice(0, 2)} size={30} />
        <div className="col g4 grow" style={{ minWidth: 0 }}>
          <span className="f12 t3">{[name, source, item.note].filter(Boolean).join(' · ')}</span>
          <p className={long && !all ? 'is-cut' : undefined}>{item.text}</p>
          {long ? (
            <button
              type="button"
              className="f12 w6 wb-link rv-plain"
              style={{ alignSelf: 'flex-start' }}
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {t(all ? 'pj.fold' : 'pj.unfold')}
            </button>
          ) : null}
          {shots}
        </div>
      </div>
    );
  }
  return (
    <div className="col g8" style={{ alignItems: 'flex-end' }}>
      {shots}
      {item.text ? <div className="wp-me">{item.text}</div> : null}
      <span className="f12 t3">{item.note}</span>
    </div>
  );
}
/** 原单里的话超过这么多字，先收起来 */
const LONG_TEXT = 240;

function Flow({ item, actions }: { item: FlowItemVM; actions: FlowActions }) {
  const t = useT();
  if (item.kind === 'divider')
    return (
      <div className={`wb-divider${item.tone === 'orange' ? ' is-orange' : ''}`}>{item.text}</div>
    );
  if (item.kind === 'log')
    return (
      <>
        <LogLookupCard x={item.x} />
        {item.shut ? <div className="lg-small lg-shut">{t('logs.raw.not_you')}</div> : null}
      </>
    );
  if (item.kind === 'halted')
    return <HaltedCard h={item} onAnswer={actions.onAnswer} onAddAccount={actions.onAddAccount} />;
  // 计划自己写在下面；这里只在看不到它的人那里说一句
  if (item.kind === 'plan')
    return (
      <div className="f13 t2 wp-note">
        {t(item.waiting ? 'wb.plan.waiting' : 'aic.task.plan.writing')}
      </div>
    );
  if (item.kind === 'takeover')
    return <TakeoverCard item={item} calls={actions.takeover} onFailedLog={actions.onOpenRound} />;
  if (item.kind === 'platform')
    return <PlatformConfirm item={item} onConfirm={actions.onPlatformConfirm} />;
  if (item.kind === 'nofixer')
    return (
      <div className="card wb-nofixer">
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
    );
  if (item.kind === 'user') return <Said item={item} {...actions} />;
  if (item.kind === 'supplement')
    return (
      <>
        <div className="col g4" style={{ alignItems: 'flex-end' }}>
          <span className="f12 t3">{item.by}</span>
          <div className="wp-me">{item.text}</div>
        </div>
        <div className="row g8 wb-ack">
          <span className={`cc-tag cc-tag-${item.state.tone}`}>{item.state.text}</span>
          <span className="f13">{item.reply}</span>
        </div>
      </>
    );
  const rows = item.steps.map((name, i): StepRow => {
    const st = item.stepStates?.[i] ?? 'done';
    return {
      name,
      look: st === 'now' ? 'run' : st === 'warn' ? 'ask' : st === 'done' ? 'ok' : 'todo',
    };
  });
  const over = rows.every((x) => x.look === 'ok');
  const log = actions.onOpenRound ? (
    <button
      type="button"
      className="f12 w6 wb-link rv-plain"
      onClick={() => actions.onOpenRound?.(item.round, 'log')}
    >
      {t('pj.see_log')}
    </button>
  ) : null;
  const side = (
    <>
      <span className="f12 t3">
        {item.note ?? (item.minutes ? t('wb.flow.took', { min: item.minutes }) : null)}
      </span>
      {log}
    </>
  );
  return (
    <>
      {over ? <StepsDone rows={rows} side={side} /> : <StepRows rows={rows} side={side} />}
      {item.second ? (
        <div className="row">
          <SecondStep s={item.second} />
        </div>
      ) : null}
      {item.delivery ? (
        <Delivery d={item.delivery} onOpen={actions.onOpenRound} second={actions.second} />
      ) : null}
    </>
  );
}

/**
 * 原单撤回提醒 (M2k-1, design PC-工单-原单已撤回): the Bot goes on, releases wait for a fixer.
 * 取消这张单 asks once more on the same button before it closes the ticket.
 */
export function RecallBanner({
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

/** 前面几轮、这一轮，和轮次以外的：第一条、缺修复人 */
function byRound(flow: FlowItemVM[]) {
  const at = flow.flatMap((x, i) => (x.kind === 'divider' && x.round ? [i] : []));
  const last = at.at(-1);
  if (last === undefined) return { before: flow, earlier: [], rounds: 0, now: [] };
  return {
    before: flow.slice(0, at[0]),
    earlier: flow.slice(at[0], last),
    rounds: at.length - 1,
    // 只有一轮时不用写第几轮
    now: flow.slice(at.length > 1 ? last : last + 1),
  };
}

/** 一件有单号的任务做到哪了、做成了什么 */
export function TicketResult(
  p: {
    ticket: TicketDetailVM;
    /** 改了「我替你定的」哪几处，还没交出去 */
    changes: Changes;
    onChange: (i: number, to: string | null) => void;
    /** where the AI found its code (06 §16.20.1 第 37 条), and the triage, under what was said */
    found?: ReactNode;
    triage?: ReactNode;
    /** 结果上面：拆出来的几件；先写的计划 */
    above?: ReactNode;
    /** plugins' cards (ticket.timeline.cards and what they posted) */
    timeline?: ReactNode;
  } & FlowActions,
) {
  const t = useT();
  const { ticket: k, onOpenRound } = p;
  const r = k.result;
  const { before, earlier, rounds, now } = byRound(k.flow);
  const list = (xs: FlowItemVM[]) => xs.map((f, i) => <Flow key={i} item={f} actions={p} />);
  return (
    <>
      {list(before)}
      {p.found}
      {p.triage}
      {earlier.length ? (
        <details className="wp-past">
          <summary>
            <ChevronRightIcon width={14} height={14} />
            {t('pj.rounds_before', { n: rounds })}
          </summary>
          <div className="col g14">{list(earlier)}</div>
        </details>
      ) : null}
      {list(now)}
      {p.above}
      {r ? (
        <ResultCard
          r={r}
          changes={p.changes}
          onChange={p.onChange}
          onLater={r.canAct ? p.onLater : undefined}
          onLate={r.canAct ? p.onSendBack : undefined}
          onOpen={onOpenRound}
          second={p.second}
          shots={
            r.delivery.before || r.delivery.after ? (
              <div className="row g14 wb-res-shots">
                <Shots
                  d={r.delivery}
                  onOpen={onOpenRound ? () => onOpenRound(r.round, 'evidence') : undefined}
                />
              </div>
            ) : undefined
          }
          diagnosis={
            r.delivery.diagnosis ? (
              <Diagnosis
                d={r.delivery}
                x={r.delivery.diagnosis}
                onLog={onOpenRound ? () => onOpenRound(r.round, 'log') : undefined}
              />
            ) : undefined
          }
        />
      ) : null}
      {p.timeline}
    </>
  );
}
