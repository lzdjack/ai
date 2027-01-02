// 一段对话在页面上的样子（docs/10 §17.16 第 28、29 条）：全局 AI、项目、单独打开的任务和话题都用它。对话本身是 `AiConversation`，这里
// 把它要的东西备齐：答过的卡、教过的、任务做到哪了、我的电脑。
import {
  checksOf,
  UI_SLOTS,
  type AiConstraint,
  type AiItem,
  type AiOpen,
  type AiRef,
  type AiReportItem,
  type AiRoutineResultItem,
  type AiSessionGuard,
  type AiSessionSummary,
  type TicketSummary,
  type UiSlot,
  type WorkRef,
  type WorkRow,
} from '@cloudcraft/core-protocol';
import { ScrollArea, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AiGuardToday, AiSettledCards } from './ai-cards.tsx';
import {
  AiConversation,
  AiRules,
  RefsUsed,
  TopicDecisions,
  WorkItemCard,
  type AiConversationProps,
  type Seek,
} from './ai-colleague.tsx';
import { ticketNo } from './ai-colleague-map.ts';
import { ComputerViewDialog } from './ai-computer.tsx';
import {
  newestRead,
  useAiSession,
  useAiSessions,
  useMoved,
  type AiCalls,
  type AiLive,
  type AiSessionModel,
} from './ai-data.ts';
import type { FormWorld } from './ai-form.tsx';
import { useRemembered, type RememberedBook } from './ai-memory.tsx';
import type { OfferWorld } from './ai-offers.tsx';
import { refsUsed } from './ai-refs.tsx';
import { TaskResultCard } from './ai-result.tsx';
import type { AiCardHandlers } from './ai-routine.tsx';
import { TaskPlanCard, TaskRail, TaskStepList, useAiTask } from './ai-task.tsx';
import { AiWaits } from './ai-waits.tsx';
import { pressCard, type Fill } from './card-press.ts';
import type { RequestWorld } from './request-view.tsx';
import type { UploadFile } from './ticket-files.tsx';
import { Waiting, workKey, workText } from './work-list.tsx';

/** 对话要用到的接口和去处；两个页面共用一份 */
export interface ChatWorld {
  calls: AiCalls;
  live: AiLive;
  myId: string;
  tickets: TicketSummary[];
  requests: RequestWorld;
  forms?: FormWorld;
  onUpload: UploadFile;
  /** 到这张单上写打回的意见 */
  onFill: Fill;
  /** 答了卡、撤回了：列表重读 */
  onChanged: () => void;
  /** 打开一个页面。`from`：AI 答完自己打开的，是在哪段对话里要的 */
  onOpen: (at: AiOpen, from?: string) => void;
  onDraft?: (slot: UiSlot, id: string) => void;
  /** 全部任务 */
  onTickets?: () => void;
  onReleases?: () => void;
  onOpenSettings?: (section: 'notify' | 'executors' | 'sources') => void;
  /** 「看被拦记录 ›」 */
  onBlocked?: () => void;
  onRemembered: () => void;
  /** 去那个项目；带上哪一件就打开它 */
  onProject: (projectId: string, ref: WorkRef | null) => void;
  /** 打开一段对话：任务的在它的项目里打开 */
  onSession: (id: string) => void;
  onTicket: (id: string, at?: 'release') => void;
}

/** 回报、交接里的一件是列表里的哪一行 */
export const workOf = (x: AiReportItem): WorkRef | null => {
  if (x.ticket_id) return { type: 'ticket', id: x.ticket_id };
  const { type, id } = x.ref;
  return type === 'ticket' || type === 'task' || type === 'request' ? { type, id } : null;
};

/** 结果卡上点了什么：单号打开那张单，站内地址跳到对应的页面，外面的地址用浏览器开；按钮登记过的直接做，别的用 ask 发给 AI */
export const cardHandlers = (
  w: ChatWorld,
  ask?: (text: string, ref: AiRef) => Promise<void>,
): AiCardHandlers => ({
  onDraft: (slot, id) => {
    const key = UI_SLOTS.find((x) => x === slot);
    if (key) w.onDraft?.(key, id);
  },
  onRef: (ref) => {
    const at = ref.indexOf(':');
    if (ref.slice(0, at) !== 'ticket') return;
    const no = ref.slice(at + 1).toLowerCase();
    const hit = w.tickets.find((x) => x.no.toLowerCase() === no);
    if (hit) w.onTicket(hit.id);
    else w.onTickets?.();
  },
  onLink: (href) => {
    if (/^https?:\/\//.test(href)) window.open(href, '_blank', 'noopener');
    else if (href.startsWith('/tickets')) w.onTickets?.();
    else if (href.startsWith('/releases')) w.onReleases?.();
    else if (href.startsWith('/settings/runners')) w.onOpenSettings?.('executors');
    else if (href.startsWith('/settings/sources')) w.onOpenSettings?.('sources');
    else if (href.startsWith('/settings/notify')) w.onOpenSettings?.('notify');
  },
  ...(ask
    ? {
        onPress: (text, ref) =>
          pressCard(w.calls, ref, { fill: w.onFill, ask: () => ask(text, ref) }).then((done) => {
            if (done) w.onChanged();
            return done;
          }),
      }
    : {}),
});

/** 一行进度要的：任务会话的标题和做到哪了 */
const lineOf = (s: AiSessionSummary | undefined) =>
  s?.task ? { id: s.id, title: s.title ?? '', task: s.task } : null;

export function SessionChat(p: {
  w: ChatWorld;
  /** 还没读到是哪段的时候是空的 */
  id: string | null;
  /** 全局 AI 和项目：对话头写什么；任务和话题照会话自己的写 */
  head?: Extract<AiConversationProps['head'], { kind: 'main' | 'project' }>;
  sessions: { items: AiSessionSummary[] | null; reload: () => unknown };
  book: RememberedBook;
  /** 列表里的行，交过去的那几件照它写到哪了 */
  rows: WorkRow[] | null;
  /** 任务和话题：右边列它的来源、改动、要求 */
  rail?: boolean;
  left?: ReactNode;
  right?: ReactNode;
  empty?: (send: (text: string) => void) => ReactNode;
  seek?: Seek | null;
  resume?: boolean;
  results?: AiRoutineResultItem[];
  offers?: OfferWorld;
  initialText?: string;
  initialRefs?: AiRef[];
  /** 放在任务页里：`model` 是任务页底部说话用的那一份，`kids` 是拆出来的几件，`stamp` 变了就重读任务 */
  inside?: { model: AiSessionModel; kids: ReactNode; stamp: string };
}) {
  const t = useT();
  const { w, id, sessions } = p;
  const { calls } = w;
  const reload = useCallback(() => void sessions.reload(), [sessions.reload]);
  const own = useAiSession(calls, w.live, p.inside ? null : id, reload, (at) =>
    w.onOpen(at, id ?? undefined),
  );
  const model = p.inside?.model ?? own;
  const d = model.detail;
  const here = d?.session.id === id;
  const summary = sessions.items?.find((s) => s.id === id) ?? d?.session ?? null;

  const [rules, setRules] = useState<AiConstraint[]>([]);
  const wantRules = !!p.rail;
  const loadRules = useCallback(() => {
    if (!id || !wantRules) return;
    calls.constraints(id).then(
      (r) => setRules(r.items),
      () => {},
    );
  }, [calls, id, wantRules]);
  useEffect(() => {
    setRules([]);
    loadRules();
  }, [loadRules]);

  // 答过的卡：换会话、卡变了、回合变了时重读
  const [guard, setGuard] = useState<AiSessionGuard | null>(null);
  const guardKey =
    here && d
      ? `${id}:${d.approvals.map((c) => c.id).join()}:${d.turn?.state}:${d.items.length}`
      : null;
  const now = useRef(id);
  now.current = id;
  const readGuard = useMemo(
    () =>
      newestRead(
        async () => {
          if (!id) return null;
          const midnight = new Date();
          midnight.setHours(0, 0, 0, 0);
          return calls.guard(id, midnight.toISOString()).catch(() => null);
        },
        (g: AiSessionGuard | null) => {
          if (now.current === id) setGuard(g);
        },
      ),
    [calls, id],
  );
  useEffect(() => void readGuard(), [readGuard]);
  useMoved(readGuard, guardKey);
  // 说一句也能加要求、撤回要求
  useMoved(loadRules, guardKey);

  // 任务的状态和步骤随回合变：每回一条、回合起停都重读一次
  const [agreed, setAgreed] = useState(0);
  const task = useAiTask(
    calls,
    summary?.kind === 'task' ? id : null,
    here && d ? `${d.items.length}:${d.turn?.state}:${agreed}:${p.inside?.stamp}` : null,
  );
  const taskNow = task?.task ?? summary?.task ?? null;
  const ticket = summary?.work_item_id
    ? w.tickets.find((x) => x.id === summary.work_item_id)
    : undefined;
  const head: AiConversationProps['head'] =
    p.head ??
    (summary?.kind === 'task' && taskNow
      ? { kind: 'task', title: summary.title ?? t('aic.topic.untitled'), task: taskNow }
      : {
          kind: 'topic',
          title: summary?.title ?? t('aic.topic.untitled'),
          workItem: ticket ? ticketNo(ticket) : null,
          about: !summary?.about || summary.about.kind === 'request' ? null : summary.about.kind,
          byKey: summary?.by_key ?? false,
        });
  const used = d && head.kind === 'topic' ? refsUsed(d.items) : [];
  const [viewing, setViewing] = useState(false);
  const rowAt = useMemo(() => new Map(p.rows?.map((r) => [workKey(r.ref), r])), [p.rows]);

  return (
    <>
      <AiConversation
        key={id ?? ''}
        model={model}
        head={head}
        bare={
          p.inside && {
            below: (
              <>
                {taskNow ? <TaskStepList task={taskNow} /> : null}
                {p.inside.kids}
              </>
            ),
          }
        }
        left={p.left}
        right={p.right}
        empty={p.empty?.((text) => void model.send(text).catch(() => {}))}
        onOpenWorkItem={head.kind === 'topic' && ticket ? () => w.onTicket(ticket.id) : undefined}
        onViewTask={task?.computer ? () => setViewing(true) : undefined}
        waits={
          id && head.kind !== 'task' ? (
            <AiWaits calls={calls} sessionId={id} turn={d?.turn?.id} />
          ) : undefined
        }
        did={calls}
        onOpen={w.onOpen}
        onUndone={() => {
          reload();
          loadRules();
          w.onChanged();
        }}
        onOpenSession={w.onSession}
        taskOf={(sid) => lineOf(sessions.items?.find((s) => s.id === sid))}
        lineOf={(x) => {
          const ref = workOf(x);
          const r = ref && rowAt.get(workKey(ref));
          return r ? workText(r.line, t) : null;
        }}
        onProject={(project, x) => w.onProject(project, x ? workOf(x) : null)}
        onRemember={async (entryId) => {
          if (!id) return;
          await calls.remember({ session_id: id, entry_id: entryId, scope: 'session' });
          loadRules();
        }}
        onDecided={() => {
          reload();
          w.onChanged();
        }}
        settled={guard?.settled}
        results={p.results}
        offers={p.offers}
        initialText={p.initialText}
        initialRefs={p.initialRefs}
        cardHandlers={cardHandlers(w, (text, ref) => model.send(text, [ref]))}
        forms={w.forms}
        seek={p.seek}
        resume={p.resume}
        result={
          head.kind === 'task' && task?.result ? (
            <TaskResultCard
              result={task.result}
              bug={!!task.brief?.work_item && checksOf(task.brief.work_item.kind) === 'repro'}
              onOpenTicket={w.onTicket}
            />
          ) : undefined
        }
        plan={
          id && task?.plan
            ? {
                latest: task.plan,
                onAgree: async () => {
                  await calls.agreePlan(id, task.plan!.version);
                  setAgreed((n) => n + 1);
                  reload();
                  w.onChanged();
                },
              }
            : undefined
        }
        taskResult={task?.result ?? null}
        requests={{
          ...w.requests,
          taskOf: (ticketId) =>
            lineOf(
              sessions.items?.find(
                (s) => s.task?.work_item_id === ticketId && s.task.steps.length > 0,
              ),
            ),
          onOpenTask: w.onSession,
        }}
        teach={{
          calls,
          onRemembered: w.onRemembered,
          onChanged: async () => {
            w.onChanged();
            await p.book.reload();
          },
        }}
        onUpload={p.head ? w.onUpload : undefined}
      />
      {p.rail ? (
        <aside className="glass panel col wb-rail aic-rail" style={{ padding: 0 }}>
          <ScrollArea style={{ flex: 1, minHeight: 0 }}>
            <div className="col g12" style={{ padding: '16px 14px' }}>
              {head.kind === 'task' ? (
                task ? (
                  <TaskRail
                    detail={task}
                    ticket={ticket}
                    onOpenTicket={w.onTicket}
                    onOpenSession={w.onSession}
                  />
                ) : null
              ) : (
                <>
                  {d?.approvals.length ? <TopicDecisions cards={d.approvals} /> : null}
                  {ticket ? (
                    <WorkItemCard ticket={ticket} onOpen={() => w.onTicket(ticket.id)} />
                  ) : null}
                  {guard && Object.values(guard.today).some((n) => n > 0) ? (
                    <AiGuardToday guard={guard} onBlocked={w.onBlocked} />
                  ) : null}
                  {guard?.settled.length ? <AiSettledCards items={guard.settled} /> : null}
                  <AiRules rules={rules} calls={calls} onChanged={loadRules} />
                  {used.length ? <RefsUsed refs={used} /> : null}
                </>
              )}
            </div>
          </ScrollArea>
        </aside>
      ) : null}
      {viewing && task?.computer ? (
        <ComputerViewDialog
          calls={calls}
          pc={task.computer}
          takeOver={false}
          items={d?.items ?? []}
          running={!!d?.turn}
          onSay={(text) => model.send(text)}
          onStop={() => model.stop()}
          onClose={() => setViewing(false)}
        />
      ) : null}
    </>
  );
}

/** 没有单号的任务在任务页里的「结果」：它自己的那段对话，底部的按钮和输入框是任务页的 */
export function TaskTalk(p: {
  w: ChatWorld;
  id: string;
  model: AiSessionModel;
  kids: ReactNode;
  stamp: string;
}) {
  const { w, id, ...inside } = p;
  const sessions = useAiSessions(w.calls);
  const book = useRemembered(w.calls);
  return <SessionChat w={w} id={id} sessions={sessions} book={book} rows={null} inside={inside} />;
}

/** 先写的计划，给有单号的任务：还没点头的那一版（没有单号的在它自己的对话里） */
export function TaskPlan(p: { calls: AiCalls; id: string; stamp: string }) {
  const task = useAiTask(p.calls, p.id, p.stamp);
  return task?.plan && task.task.plan === 'waiting' ? <TaskPlanCard plan={task.plan} /> : null;
}

/** 没有单号的任务的「任务信息」：计划、验收检查、改动、子任务、它的电脑 */
export function TaskInfo(p: { w: ChatWorld; id: string; model: AiSessionModel }) {
  const { w, id } = p;
  const d = p.model.detail;
  const task = useAiTask(w.calls, id, d ? `${d.items.length}:${d.turn?.state}` : null);
  if (!task) return <Waiting rows={3} />;
  const ticket = task.brief?.work_item;
  return (
    <TaskRail
      detail={task}
      noSteps
      ticket={ticket ? w.tickets.find((x) => x.id === ticket.id) : undefined}
      onOpenTicket={w.onTicket}
      onOpenSession={w.onSession}
    />
  );
}

/** 一段对话里说起这一件的是哪几句：开它的那一步、说过它的话、回报里有它的 */
export const mentions = (x: {
  ref: WorkRef;
  session: string | null;
  said: number[];
  requests: string[];
}) => {
  return (i: AiItem): boolean =>
    x.said.includes(i.id) ||
    (!!x.session && i.task_session_id === x.session) ||
    (!!i.request_id && x.requests.includes(i.request_id)) ||
    [...(i.report?.items ?? []), ...(i.handoff?.items ?? [])].some((y) => {
      const ref = workOf(y);
      return !!ref && workKey(ref) === workKey(x.ref);
    });
};
