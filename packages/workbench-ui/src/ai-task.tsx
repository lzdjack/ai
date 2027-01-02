// AI 同事的任务（docs/06 §16.2 D6；定稿图 PC-AI同事-任务详情、PC-AI同事-任务已停止）：会话头上的状态和步骤、
// 对话里的任务单 / 做过的事 / 提问 / 停之前做到哪了，右栏的来源、代码改动、验收检查、这个任务的电脑。
// 状态和步骤都是服务端按记录推算的（AiTaskSummary），这里只管怎么显示。
import type {
  AiItem,
  AiMergedInto,
  AiOpenedState,
  AiReport,
  AiReportItem,
  AiTaskDetail,
  AiTaskPlan,
  AiTaskState,
  AiTaskStep,
  AiTaskSummary,
  TicketSummary,
} from '@cloudcraft/core-protocol';
import { checksOf, stepNow } from '@cloudcraft/core-protocol';
import {
  CodeIcon,
  EyeIcon,
  FileIcon,
  ChevronRightIcon,
  HelpIcon,
  MessageQuestionIcon,
  MonitorIcon,
  PlayIcon,
  ShieldIcon,
  TerminalIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { newestRead, taskOverAt, useMoved, type AiCalls, type ChangeFate } from './ai-data.ts';
import { tOr } from './ai-cards.tsx';
import { lookOf } from './ai-computer.tsx';
import { ticketNo } from './ai-colleague-map.ts';
import { AcceptanceRail, NextRail } from './ai-result.tsx';
import { shortTime } from './ticket-map.ts';
import { StepMark, StepRows, StepsDone, type StepLook } from './work-steps.tsx';

/** 做到哪了，一行写完（10 §17.15 第 4 条）：第几步、在做什么，或者都做完了；没列步骤的没有 */
export function progressOf(x: Pick<AiTaskSummary, 'steps'>, t: Translate): string | null {
  if (!x.steps.length) return null;
  const now = stepNow(x.steps);
  return now ? t('aic.task.steps.at', now) : t('aic.task.steps.done', { n: x.steps.length });
}

const minutes = (from: string, to: Date) =>
  Math.max(0, Math.round((to.getTime() - new Date(from).getTime()) / 60_000));

const TAG: Record<AiTaskState, string> = {
  stopped: 'r',
  failed: 'r',
  cancelled: 'n',
  done: 'g',
  review: 'o',
  asking: 'o',
  no_credit: 'o',
  queued: 'o',
  stuck: 'o',
  running: 't',
};
const DOT: Record<AiTaskState, string> = {
  stopped: ' is-stop',
  failed: ' is-stop',
  cancelled: ' is-off',
  done: ' is-off',
  review: '',
  asking: ' is-ask',
  no_credit: ' is-ask',
  queued: ' is-ask',
  stuck: ' is-ask',
  running: ' is-run',
};

/** 左栏任务行前面的圆点 */
export function TaskDot({ task }: { task: AiTaskSummary }) {
  return (
    <span className="aic-dotbox">
      <i className={`aic-dot${DOT[task.state]}`} />
    </span>
  );
}

/** 并到的那件：有单号写单号，没有写标题 */
const intoName = (m: AiMergedInto) => m.no ?? m.title;
/** 状态那个词；和别的合成一件做的写并到了哪（10 §17.13 第 32 条），还没停的是在保存代码 */
const stateOf = (x: AiTaskSummary, t: Translate) =>
  x.merged
    ? t(x.state === 'cancelled' ? 'aic.task.merged' : 'aic.task.merging', {
        into: intoName(x.merged),
      })
    : t(`aic.task.state.${x.state}`);

/** 左栏任务行的第二行：在问你 · 停在第 3 / 6 步 */
export function taskSub(x: AiTaskSummary, t: Translate, now = new Date()): string {
  if (x.merged) return stateOf(x, t);
  if (x.state === 'stopped' && x.stopped_at)
    return t('aic.task.list.stopped', { at: shortTime(x.stopped_at, t) });
  if (x.state === 'stuck')
    return t('aic.task.list.stuck', { m: minutes(x.last_activity_at ?? x.started_at, now) });
  if (x.plan === 'waiting' && x.state === 'asking') return t('aic.task.plan.waiting');
  const at = stepNow(x.steps);
  if (at && (x.state === 'asking' || x.state === 'running'))
    return t(`aic.task.list.${x.state}`, { n: at.n, of: at.of });
  return t(`aic.task.state.${x.state}`);
}

// ---------- 会话头 ----------

export function TaskHead(p: {
  left?: ReactNode;
  title: string;
  task: AiTaskSummary;
  busy: boolean;
  /** 这个任务有电脑才能看画面 */
  onView?: () => void;
  onStop: () => void;
  onGoOn: () => void;
  /** 去看并到的那件；看不了的没有 */
  onInto?: (() => void) | undefined;
}) {
  const t = useT();
  const x = p.task;
  const now = new Date();
  const stopped = x.state === 'stopped' || x.state === 'failed';
  // 在并过去的已经停住了，没有什么可停、可接着做的
  const ended = !!x.merged || stopped || x.state === 'done' || x.state === 'cancelled';
  const over = taskOverAt(x);
  const sub = [
    <span key="o" className="t2 w6">
      {t('aic.task.head.owner', { owner: x.owner_name })}
    </span>,
    t('aic.task.head.proxy'),
    ...(stopped && x.stopped_at
      ? [
          t('aic.task.head.stopped_at', { at: shortTime(x.stopped_at, t) }),
          t('aic.task.head.ran_total', { m: minutes(x.started_at, new Date(x.stopped_at)) }),
        ]
      : [
          x.last_activity_at
            ? t('aic.task.head.last', { at: shortTime(x.last_activity_at, t) })
            : null,
          over
            ? t('aic.task.head.ran_total', { m: minutes(x.started_at, new Date(over)) })
            : t('aic.task.head.ran', { m: minutes(x.started_at, now) }),
        ]),
    x.merge_left ? t(`merge.left.${x.merge_left}`) : null,
  ].filter(Boolean);
  return (
    <>
      <div className="row g10 aic-head is-task">
        {p.left}
        <span className={`aic-ic is-lg aic-task-ic is-${x.state}`}>
          {x.state === 'asking' ? (
            <MessageQuestionIcon width={16} height={16} />
          ) : (
            <CodeIcon width={16} height={16} />
          )}
        </span>
        <div className="col grow aic-head-txt">
          <span className="row g8">
            <span className="f16 w7 ell">{p.title}</span>
            <span className={`cc-tag cc-tag-${TAG[x.state]} aic-tag`}>{stateOf(x, t)}</span>
          </span>
          <span className="f12 t3 ell">
            {sub.map((s, i) => (
              <span key={i}>
                {i ? ' · ' : ''}
                {s}
              </span>
            ))}
          </span>
        </div>
        {p.onView ? (
          <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onView}>
            <EyeIcon width={13} height={13} />
            {t('aic.task.view')}
          </button>
        ) : null}
        {x.merged && p.onInto ? (
          <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onInto}>
            {t('aic.task.merged.open', { into: intoName(x.merged) })}
          </button>
        ) : null}
        {stopped && !x.merged ? (
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={p.busy}
            onClick={p.onGoOn}
          >
            <PlayIcon width={13} height={13} />
            {t('aic.task.go_on')}
          </button>
        ) : ended ? null : (
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-red"
            disabled={p.busy}
            onClick={p.onStop}
          >
            {t('aic.task.stop_btn')}
          </button>
        )}
      </div>
      <TaskProgress task={x} />
    </>
  );
}

/** 任务页里的同几个按钮；停下是底部那一个按钮的事（docs/10 §17.16 第 24 条） */
export function TaskActs(p: {
  task: AiTaskSummary;
  busy: boolean;
  onView?: (() => void) | undefined;
  onGoOn: () => void;
  onInto?: (() => void) | undefined;
}) {
  const t = useT();
  const x = p.task;
  const stopped = !x.merged && (x.state === 'stopped' || x.state === 'failed');
  if (!p.onView && !stopped && !(x.merged && p.onInto)) return null;
  return (
    <div className="row g8 wrap">
      {p.onView ? (
        <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onView}>
          <EyeIcon width={13} height={13} />
          {t('aic.task.view')}
        </button>
      ) : null}
      {x.merged && p.onInto ? (
        <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onInto}>
          {t('aic.task.merged.open', { into: intoName(x.merged) })}
        </button>
      ) : null}
      {stopped ? (
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec"
          disabled={p.busy}
          onClick={p.onGoOn}
        >
          <PlayIcon width={13} height={13} />
          {t('aic.task.go_on')}
        </button>
      ) : null}
    </div>
  );
}

/** 在做的那一步：任务停着就停在那，在问人就等人 */
const lookOfStep = (s: AiTaskStep, state: AiTaskState): StepLook =>
  s.state === 'done'
    ? 'ok'
    : s.state === 'todo'
      ? 'todo'
      : state === 'asking' || state === 'review'
        ? 'ask'
        : ['stopped', 'failed', 'no_credit', 'cancelled', 'done'].includes(state)
          ? 'stop'
          : 'run';

/** 会话头下面一行：做到第几步了 */
function TaskProgress({ task }: { task: AiTaskSummary }) {
  const t = useT();
  const text = progressOf(task, t);
  if (!text) return null;
  const now = stepNow(task.steps);
  const look = now ? lookOfStep({ title: '', state: 'doing', ms: null }, task.state) : 'ok';
  return (
    <div className="row g10 aic-steps">
      <span className={`row g6 f12 aic-step is-${look}`}>
        <StepMark look={look} />
        <span className="ell">{text}</span>
      </span>
    </div>
  );
}

const took = (ms: number, t: Translate) =>
  ms < 60_000
    ? t('aic.task.steps.ms_short')
    : t('aic.task.steps.ms', { m: Math.round(ms / 60_000) });

/** AI 现列的步骤，一步一行；都做完了收成一行，点开看每步用了多久 */
export function TaskStepList({ task }: { task: AiTaskSummary }) {
  const t = useT();
  if (!task.steps.length) return null;
  const rows = task.steps.map((s) => ({
    name: s.title,
    look: lookOfStep(s, task.state),
    note: s.ms === null ? undefined : took(s.ms, t),
  }));
  return stepNow(task.steps) ? <StepRows rows={rows} /> : <StepsDone rows={rows} />;
}

/** 主对话里的一行进度：从这段对话开的那件事做到哪了；点了打开它 */
export function TaskLine(p: {
  title: string;
  task: AiTaskSummary;
  onOpen?: (() => void) | undefined;
}) {
  const t = useT();
  const line = (
    <>
      <i className={`aic-dot${DOT[p.task.state]}`} />
      <span className="f13 w6 ell">{p.title}</span>
      <span className="f12 t2 grow ell">{progressOf(p.task, t) ?? taskSub(p.task, t)}</span>
    </>
  );
  return p.onOpen ? (
    <button type="button" className="row g8 rv-plain aic-task-line" onClick={p.onOpen}>
      {line}
    </button>
  ) : (
    <div className="row g8 aic-task-line">{line}</div>
  );
}

// ---------- 对话里 ----------

/** 任务单：会话的第一条，系统按工作项拼的；AI 补充的单独标出 */
export function TaskBrief({ item }: { item: AiItem }) {
  const t = useT();
  const b = item.brief;
  if (!b) return null;
  const at = shortTime(b.at, t);
  return (
    <div className="card flat col aic-brief">
      <div className="row g8">
        <span className="f13 w7 grow">{t('aic.task.brief')}</span>
        <span className="f12 t3">
          {b.work_item
            ? t('aic.task.brief_from', {
                kind: b.work_item.kind_name,
                no: b.work_item.no,
                at,
              })
            : at}
        </span>
      </div>
      <div className="f13 t2 aic-brief-txt">{b.goal}</div>
      {/* 做法是系统写给 AI 的，长：点开才看 */}
      {b.how ? (
        <details className="wp-past">
          <summary>
            <ChevronRightIcon width={14} height={14} />
            {t('pj.brief_how')}
          </summary>
          <div className="f12 t3 aic-brief-txt">{b.how}</div>
        </details>
      ) : null}
      {b.ai_notes ? (
        <div className="f12 t3 aic-brief-txt">{t('aic.task.brief_ai', { text: b.ai_notes })}</div>
      ) : null}
    </div>
  );
}

/** 工作流材料（06 §17.1 第 8 条），和并进来的那件交过来的：AI 同事任务页默认折叠成一行，点开看原文 */
export function TaskMaterial({ item }: { item: AiItem }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const label = item.material?.merged
    ? t('ai.item.merged')
    : t('ai.item.material', { n: item.material?.round_no ?? 1 });
  return (
    <div className="col g6 aic-step">
      <button
        type="button"
        className="row g6 f12 t3 aic-act"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{open ? '▾' : '▸'}</span>
        <span>{label}</span>
      </button>
      {open ? <pre className="f12 t2 aic-brief-txt">{item.text}</pre> : null}
    </div>
  );
}

const REPORT_DOT: Partial<Record<AiOpenedState, string>> = {
  asking: ' is-ask',
  stuck: ' is-ask',
  done: ' is-off',
  dropped: ' is-off',
};

/** 到哪了；和别的合成一件做的说并到了哪，没合成的说为什么，改动留在哪台电脑上也说 */
export const reportWords = (x: AiReportItem, t: Translate): string =>
  [
    x.not_merged
      ? t('ai.report.not_merged', {
          why: tOr(t, `error.${x.not_merged}`, 'error.task.merge_failed'),
        })
      : x.merged
        ? t('ai.report.merged', { into: intoName(x.merged) })
        : x.child
          ? t(`ai.report.child_${x.state}`, { child: x.child.title })
          : t(x.plan ? 'aic.task.plan.waiting' : `ai.report.${x.state}`),
    ...(x.left ? [t(`ai.report.left.${x.left}`)] : []),
  ].join(t('rt.dot'));

/** 从这段对话开的事到哪了（10 §17.13 第 13 条），每件一行，登记的等待结束了先写一句；点了去那张单，没有单号的去那个任务 */
export function ReportCard(p: {
  report: AiReport;
  onTicket?: (id: string) => void;
  onSession?: (id: string) => void;
}) {
  const t = useT();
  const { items, wait } = p.report;
  return (
    <div className="card col g10 rq-card">
      {wait ? (
        <span className="f12 t2">{t(`ai.wait.${wait.result}`, { next: wait.next })}</span>
      ) : null}
      {items.map((x) => {
        // 并走了的那件已经没有了，去留下的那件
        const at = x.merged ?? x;
        const go = at.ticket_id
          ? p.onTicket && (() => p.onTicket!(at.ticket_id!))
          : at.session_id
            ? p.onSession && (() => p.onSession!(at.session_id!))
            : undefined;
        const line = (
          <>
            <i className={`aic-dot${REPORT_DOT[x.state] ?? ''}`} />
            {x.no ? <span className="f12 t3">{x.no}</span> : null}
            <span className="f13 w6 grow ell">{x.title}</span>
            <span className="f12 t2">{reportWords(x, t)}</span>
          </>
        );
        const key = `${x.ref.type}${x.ref.id}`;
        return go ? (
          <button key={key} type="button" className="row g8 rv-plain" onClick={go}>
            {line}
          </button>
        ) : (
          <div key={key} className="row g8">
            {line}
          </div>
        );
      })}
    </div>
  );
}

const READS = new Set(['computer_read_file', 'computer_list_files', 'computer_search']);

/** 一串工具调用里的事实：看了几个文件、改了几个文件几行、跑了几条命令 */
export function didOf(items: AiItem[]) {
  const read = new Set<string>();
  const changed = new Map<string, { added: number; removed: number }>();
  let runs = 0;
  let failedRuns = 0;
  let pending = 0;
  const rest: AiItem[] = [];
  for (const x of items) {
    if (x.change) {
      const c = changed.get(x.change.path) ?? { added: 0, removed: 0 };
      c.added += x.change.added;
      c.removed += x.change.removed;
      changed.set(x.change.path, c);
    } else if (x.command) {
      runs += 1;
      if (x.command.exit_code === null) pending += 1;
      else if (x.command.exit_code !== 0) failedRuns += 1;
    } else if (READS.has(x.tool?.name ?? '') && x.tool?.outcome === 'done') read.add(String(x.id));
    else rest.push(x);
  }
  const lines = [...changed.values()];
  return {
    read: read.size,
    changed: changed.size,
    added: lines.reduce((n, c) => n + c.added, 0),
    removed: lines.reduce((n, c) => n + c.removed, 0),
    runs,
    failedRuns,
    pending,
    rest,
  };
}

function DidRow(p: { icon: ReactNode; what: string; sub?: string }) {
  return (
    <div className="row g8 aic-did-row">
      <span className="aic-did-ic">{p.icon}</span>
      <span className="f13 w6">{p.what}</span>
      {p.sub ? <span className="f12 t3 grow ell">{p.sub}</span> : null}
    </div>
  );
}

/** 连在一起的几次工具调用收成一块：看了几个文件、改了几个文件、跑了几条命令；别的工具照常一行 */
export function TaskDid({
  items,
  line,
  fate,
}: {
  items: AiItem[];
  line: (x: AiItem) => ReactNode;
  /** 这些改动后来怎么样了：还没提交、已提交、被打回、审核通过；说不清就只写行数 */
  fate: ChangeFate | null;
}) {
  const t = useT();
  const d = didOf(items);
  const rows: ReactNode[] = [];
  if (d.read)
    rows.push(
      <DidRow
        key="r"
        icon={<FileIcon width={14} height={14} />}
        what={t('aic.task.did.read', { n: d.read })}
      />,
    );
  if (d.changed)
    rows.push(
      <DidRow
        key="c"
        icon={<CodeIcon width={14} height={14} />}
        what={t('aic.task.did.change', { n: d.changed })}
        sub={[
          t('aic.task.did.lines', { a: d.added, r: d.removed }),
          ...(fate ? [t(`aic.task.did.${fate}`)] : []),
        ].join(t('rt.dot'))}
      />,
    );
  if (d.runs)
    rows.push(
      <DidRow
        key="t"
        icon={<TerminalIcon width={14} height={14} />}
        what={t('aic.task.did.run', { n: d.runs })}
        sub={
          d.pending
            ? t('aic.task.did.run_pending')
            : d.failedRuns
              ? t('aic.task.did.run_failed', { n: d.failedRuns })
              : t('aic.task.did.run_ok')
        }
      />,
    );
  return (
    <>
      {rows.length ? <div className="col aic-did">{rows}</div> : null}
      {d.rest.map(line)}
    </>
  );
}

/** AI 停下来问人：还没答的是一张卡，点个回答就发出去；停了以后作废；答过的收成一行 */
export function TaskQuestion(p: {
  item: AiItem;
  /** live：还在等这个回答；voided：任务停了，不用答了 */
  state: 'live' | 'voided' | 'answered';
  busy: boolean;
  onAnswer: (text: string) => void;
}) {
  const t = useT();
  const q = p.item.question;
  if (!q) return null;
  if (p.state === 'voided')
    return (
      <div className="card flat col aic-q is-voided">
        <div className="row g8">
          <HelpIcon width={15} height={15} />
          <span className="f14 w6 grow aic-q-gone">{q.text}</span>
          <span className="cc-tag cc-tag-n aic-tag">{t('aic.task.q.voided')}</span>
        </div>
        <div className="f12 t3">{t('aic.task.q.voided_sub')}</div>
      </div>
    );
  if (p.state === 'answered')
    return (
      <div className="row g6 f12 t3 aic-tool">
        <HelpIcon width={12} height={12} />
        {t('aic.task.q.asked', { q: q.text })}
      </div>
    );
  return (
    <div className="card col aic-q">
      <div className="row g8">
        <span className="aic-card-ic is-orange">
          <HelpIcon width={15} height={15} />
        </span>
        <span className="f15 w7 grow">{q.text}</span>
        {p.item.at ? <span className="f12 t3">{shortTime(p.item.at, t)}</span> : null}
      </div>
      {q.why ? <div className="f13 t2 aic-brief-txt">{q.why}</div> : null}
      <div className="row g8 aic-q-acts">
        {q.options.map((o) => (
          <button
            key={o}
            type="button"
            className="aic-qr"
            disabled={p.busy}
            onClick={() => p.onAnswer(o)}
          >
            {o}
          </button>
        ))}
        <span className="grow" />
        <span className="f12 t3">{t('aic.task.q.hint')}</span>
      </div>
    </div>
  );
}

/** AI 先写的计划（10 §17.15 第 23 条；定稿图 PC-项目-先看计划）：只显示最新的一版 */
export function TaskPlanCard({ plan }: { plan: AiTaskPlan }) {
  return (
    <div className="card col aic-plan">
      <PlanParts plan={plan} />
    </div>
  );
}

function PlanParts({ plan }: { plan: AiTaskPlan }) {
  const t = useT();
  const part = (key: string, body: ReactNode) => (
    <div className="col g6 aic-plan-part">
      <span className="f12 t3 w6">{t(`aic.task.plan.${key}`)}</span>
      {body}
    </div>
  );
  const lines = (xs: string[]) =>
    xs.map((x, i) => (
      <span key={i} className="f13 t2 aic-brief-txt">
        {x}
      </span>
    ));
  return (
    <>
      {part(
        'steps',
        <ol className="col g6 f14 aic-plan-steps">
          {plan.steps.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ol>,
      )}
      {plan.not_doing.length ? part('not_doing', lines(plan.not_doing)) : null}
      {part('done_when', lines(plan.done_when))}
      {plan.touches.length
        ? part(
            'touches',
            plan.touches.map((x, i) => (
              <span key={i} className="row g8 f13 t2 aic-plan-touch">
                <FileIcon width={14} height={14} />
                <span className="grow aic-brief-txt">
                  {t('aic.task.plan.touch', { where: x.where, what: x.what })}
                </span>
              </span>
            )),
          )
        : null}
    </>
  );
}

/** 右栏：点过头的计划收成一行，点开还能看 */
function AgreedPlan({ plan }: { plan: AiTaskPlan }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="card aic-mini">
      <button
        type="button"
        className="row g8 f13 w6 rv-plain"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="grow aic-step-name">{t('aic.task.plan.agreed')}</span>
        <span className="f12 t3">{open ? '▾' : '▸'}</span>
      </button>
      {open ? <PlanParts plan={plan} /> : null}
    </div>
  );
}

/** 输入框上面那一行：点头以前改不了代码；计划写好了才有按钮 */
export function TaskPlanBar(p: { waiting: boolean; busy: boolean; onAgree: () => void }) {
  const t = useT();
  return (
    <div className="row g10 aic-plan-bar">
      <span className="f13 t2 grow">
        {t(p.waiting ? 'aic.task.plan.locked' : 'aic.task.plan.writing')}
      </span>
      {p.waiting ? (
        <button
          type="button"
          className="cc-btn cc-btn-md cc-btn-pri"
          disabled={p.busy}
          onClick={p.onAgree}
        >
          {t('aic.task.plan.agree')}
        </button>
      ) : null}
    </div>
  );
}

/** 已停止 · 停之前做到哪了：已完成 / 没做 / 不确定，都按记录算，不由 AI 说 */
export function TaskStopped(p: { item: AiItem; items: AiItem[]; task: AiTaskSummary }) {
  const t = useT();
  const e = p.item.end;
  if (!e) return null;
  const d = didOf(p.items.filter((x) => x.kind === 'tool'));
  const tool = (name: string) => tOr(t, `aic.tool.${name}`, 'aic.tool.other');
  const done: ReactNode[] = [];
  if (d.read)
    done.push(
      <DidRow
        key="r"
        icon={<FileIcon width={14} height={14} />}
        what={t('aic.task.did.read', { n: d.read })}
      />,
    );
  if (d.changed)
    done.push(
      <DidRow
        key="c"
        icon={<CodeIcon width={14} height={14} />}
        what={t('aic.task.did.change', { n: d.changed })}
        sub={t('aic.task.stop.uncommitted')}
      />,
    );
  if (d.runs - d.pending)
    done.push(
      <DidRow
        key="t"
        icon={<TerminalIcon width={14} height={14} />}
        what={t('aic.task.did.run', { n: d.runs - d.pending })}
      />,
    );
  // 没做：排着没开始的调用、没做完的步骤，和系统检查
  const notDone: ReactNode[] = [
    ...e.calls
      .filter((c) => c.outcome === 'not_run')
      .map((c, i) => (
        <DidRow
          key={`n${i}`}
          icon={<TerminalIcon width={14} height={14} />}
          what={tool(c.tool)}
          sub={t('aic.task.stop.not_started')}
        />
      )),
    ...p.task.steps
      .filter((s) => s.state !== 'done')
      .map((s) => (
        <DidRow key={`s${s.title}`} icon={<EyeIcon width={14} height={14} />} what={s.title} />
      )),
    <DidRow
      key="check"
      icon={<ShieldIcon width={14} height={14} />}
      what={t('aic.task.step.check')}
    />,
  ];
  const unsure = e.calls.filter((c) => c.outcome === 'in_doubt');
  return (
    <div className="card col aic-stopcard">
      <div className="row g8">
        <span className="aic-card-ic is-red">
          <i className="aic-stop-sq" />
        </span>
        <span className="f15 w7 grow">{t('aic.task.stop.title')}</span>
        {p.item.at ? <span className="f12 t3">{shortTime(p.item.at, t)}</span> : null}
      </div>
      <div className="row g10 aic-stop-cols">
        <div className="col aic-stop-col is-done">
          <span className="f12 w7">{t('aic.task.stop.done')}</span>
          {done.length ? done : <span className="f12 t3">{t('aic.task.stop.nothing')}</span>}
        </div>
        <div className="col aic-stop-col">
          <span className="f12 w7">{t('aic.task.stop.not_done')}</span>
          {notDone.length ? notDone : <span className="f12 t3">{t('aic.task.stop.nothing')}</span>}
        </div>
        {unsure.length ? (
          <div className="col aic-stop-col is-unsure">
            <span className="f12 w7">{t('aic.task.stop.unsure')}</span>
            {unsure.map((c, i) => (
              <DidRow
                key={i}
                icon={<TerminalIcon width={14} height={14} />}
                what={tool(c.tool)}
                sub={t('aic.task.stop.in_flight')}
              />
            ))}
            <span className="f12 t2 aic-brief-txt">{t('aic.task.stop.unsure_sub')}</span>
          </div>
        ) : null}
      </div>
      <div className="f12 t2">{t('aic.task.stop.foot')}</div>
    </div>
  );
}

// ---------- 右栏 ----------

/** 任务详情右栏要的那份：会话、回合、条目数变了就重读；key 在会话读到以前为空 */
export function useAiTask(calls: AiCalls, sessionId: string | null, key: string | null) {
  const [got, setGot] = useState<{ id: string; detail: AiTaskDetail } | null>(null);
  const read = useMemo(
    () =>
      newestRead(
        async () =>
          sessionId
            ? calls.task(sessionId).then(
                (detail) => ({ id: sessionId, detail }),
                () => null,
              )
            : null,
        setGot,
      ),
    [calls, sessionId],
  );
  useEffect(() => void read(), [read]);
  useMoved(read, key);
  // 换到别的任务时，上一个任务的还没换掉：不拿出来
  return got && got.id === sessionId ? got.detail : null;
}

export function TaskRail(p: {
  detail: AiTaskDetail;
  /** 步骤已经写在别处了 */
  noSteps?: boolean;
  ticket: TicketSummary | undefined;
  onOpenTicket: (id: string) => void;
  onOpenSession: (id: string) => void;
}) {
  const t = useT();
  const { task, brief, plan, computer, subtasks, result } = p.detail;
  const w = brief?.work_item ?? null;
  const stopped = task.state === 'stopped' || task.state === 'failed';
  const pc = computer ? lookOf(computer, task.state === 'running', t) : null;
  return (
    <>
      {p.noSteps ? null : <TaskStepList task={task} />}
      {plan && !task.plan ? <AgreedPlan plan={plan} /> : null}
      {w ? (
        <div className="card aic-mini">
          <div className="wb-mini row g6">
            <span className="grow">{t('aic.task.src.title')}</span>
            <button
              type="button"
              className="f12 wb-link rv-plain"
              onClick={() => p.onOpenTicket(w.id)}
            >
              {t(`aic.task.src.open_${w.kind}`)}
            </button>
          </div>
          <div className="row g10">
            <span className="aic-dec-ic is-blue">
              <FileIcon width={15} height={15} />
            </span>
            <span className="col grow aic-row-txt">
              <span className="f13 w6 ell">
                {p.ticket ? ticketNo(p.ticket) : w.no} {w.title}
              </span>
              <span className="f12 t3 ell">{w.kind_name}</span>
            </span>
          </div>
        </div>
      ) : null}
      {result ? (
        <>
          <AcceptanceRail result={result} bug={!!w && checksOf(w.kind) === 'repro'} />
          <NextRail result={result} />
        </>
      ) : (
        <TaskChecks detail={p.detail} stopped={stopped} />
      )}
      {/* 拆出来的几件在「结果」里 */}
      {subtasks.length && !p.noSteps ? (
        <div className="card aic-mini">
          <div className="wb-mini">{t('aic.task.subtasks', { n: subtasks.length })}</div>
          {subtasks.map((s) => (
            <button
              key={s.session_id}
              type="button"
              className="wb-kv aic-pc-kv rv-plain aic-sub-row"
              onClick={() => p.onOpenSession(s.session_id)}
            >
              <span className="t2 ell">{s.title ?? t('aic.topic.untitled')}</span>
              <span className={`cc-tag cc-tag-${TAG[s.state]} aic-tag`}>
                {t(`aic.task.state.${s.state}`)}
              </span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="card aic-mini">
        <div className="wb-mini">{t('aic.task.pc')}</div>
        <div className="row g10">
          <span className={`ic-box aic-pc-ic is-${pc?.tone ?? 'gray'}`}>
            <MonitorIcon width={16} height={16} />
          </span>
          <span className="col grow aic-row-txt">
            <span className="f13 w6">{pc ? pc.title : t('aic.task.pc_none')}</span>
            <span className="f12 t3">{pc ? pc.sub : t('aic.task.pc_none_sub')}</span>
          </span>
        </div>
      </div>
    </>
  );
}

/** 还没判定时的右栏：代码改动和任务单上的验收标准 */
function TaskChecks(p: { detail: AiTaskDetail; stopped: boolean }) {
  const t = useT();
  const { brief, changes } = p.detail;
  const stopped = p.stopped;
  return (
    <>
      <div className="card aic-mini">
        <div className="wb-mini">{t('aic.task.changes')}</div>
        {changes.length ? (
          changes.map((c) => (
            <div key={c.repo} className="wb-kv aic-pc-kv">
              <span className="t2 ell">{c.repo || t('aic.task.changes_root')}</span>
              <span className="f12 t3">
                {t('aic.task.changes_row', { n: c.files, a: c.added, r: c.removed })}
              </span>
            </div>
          ))
        ) : (
          <span className="f12 t3">{t('aic.task.changes_none')}</span>
        )}
      </div>
      <div className="card aic-mini">
        <div className="wb-mini row g6">
          <span className="grow">{t('aic.task.checks')}</span>
          <span className="f12 t3">
            {t(
              p.detail.checks_run
                ? 'aic.task.checks_ran'
                : stopped
                  ? 'aic.task.checks_stopped'
                  : 'aic.task.checks_not_yet',
            )}
          </span>
        </div>
        {stopped ? (
          <span className="f12 t3">{t('aic.task.checks_later')}</span>
        ) : (
          <>
            {brief?.acceptance.length ? (
              brief.acceptance.map((a) => (
                <div key={a} className="row g8 aic-chk">
                  <span className="aic-chk-o" />
                  <span className="f13 t2">{a}</span>
                </div>
              ))
            ) : (
              <span className="f12 t3">{t('aic.task.checks_none')}</span>
            )}
            <div className="f12 t3 aic-chk-foot">{t('aic.task.checks_foot')}</div>
          </>
        )}
      </div>
    </>
  );
}
