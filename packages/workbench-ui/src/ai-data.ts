// AI 同事的一个会话在客户端的样子（docs/06 §16.9）：先读一次，再在同一条 WebSocket 上订阅它，之后的条目、回合现状、
// 待确认卡由会话事件补上，正在生成的那段由逐字增量拼出来。命令都带客户端编号，回执说没收下时告诉用户为什么。
import type {
  CardPressResult,
  AiTaskDetail,
  AiTaskResult,
  AiTaskSummary,
  AiApprovalDecision,
  AiApprovalOutcome,
  AiCommand,
  AiGuardView,
  AiConstraint,
  AiConstraintList,
  AiFeedItem,
  AiFeedList,
  AiFeedQuery,
  AiItem,
  AiOfferList,
  AiOpen,
  AiProactiveConfig,
  AnsweredAiOffer,
  AnswerAiOfferRequest,
  AiReceipt,
  AiRef,
  AiRoutine,
  AiRoutineDetail,
  AiRoutineResultList,
  AiWaitList,
  AiMemory,
  ApproveLessonRequest,
  ChangeTicketProjectRequest,
  ChangedTicketProject,
  CreatedLesson,
  CreateLessonRequest,
  LessonRow,
  RejectLessonRequest,
  RememberedList,
  RememberedQuery,
  RunAiProactiveResponse,
  SaveAiMemoryRequest,
  SharedMemories,
  ShareMemoriesRequest,
  UpdateLessonRequest,
  UpdateAiProactiveConfigRequest,
  AiRoutineList,
  AiSessionDetail,
  AiSessionLine,
  AiSessionGuard,
  AiSessionList,
  AiSessionSummary,
  AiWsEvent,
  ComputerDeviceCode,
  ComputerList,
  ComputerView,
  CreateAiConstraintRequest,
  CreateAiTopicRequest,
  UpdateAiConstraintRequest,
  ViewInput,
} from '@cloudcraft/core-protocol';
import { maskSecrets } from '@cloudcraft/core-protocol';
import type { Live } from '@cloudcraft/ui-kit';
import type { Translate } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DidCalls } from './did-list.tsx';
import { openWatch } from './opened.tsx';

export interface AiCalls extends DidCalls {
  sessions(cursor?: string): Promise<AiSessionList>;
  create(body: CreateAiTopicRequest): Promise<AiSessionSummary>;
  read(id: string, q?: { before?: number; limit?: number }): Promise<AiSessionDetail>;
  command(c: AiCommand): Promise<AiReceipt>;
  /** 点了结果卡、团队界面上的按钮；key 是这次操作的编号 */
  press(ref: AiRef, key: string): Promise<CardPressResult>;
  decide(id: string, decision: AiDecision): Promise<AiApprovalOutcome>;
  /** 还没轮到的话前面有几个；轮到了是空（docs/10 §12.8） */
  line(sessionId: string): Promise<AiSessionLine['line']>;
  /** 话题右栏：从 since 起这个话题的审批统计，和最近答过的卡 */
  guard(sessionId: string, since: string): Promise<AiSessionGuard>;
  /** 不给话题：我所有记住的要求（记忆与规则页） */
  constraints(sessionId?: string): Promise<AiConstraintList>;
  remember(body: CreateAiConstraintRequest): Promise<AiConstraint>;
  change(id: string, body: UpdateAiConstraintRequest): Promise<AiConstraint>;
  forget(id: string): Promise<unknown>;
  /** 我的电脑（AC5-4）：看画面（比 after 新的一帧才回）、接手（再调一次是续上）、接手时的操作、交还 */
  computers(): Promise<ComputerList>;
  computerView(id: string, after?: number): Promise<ComputerView>;
  takeOver(id: string): Promise<ComputerView>;
  computerInput(id: string, input: ViewInput): Promise<unknown>;
  handBack(id: string): Promise<unknown>;
  /** 登记本机（AC5-4b）：一次性登记码、在服务端移除这台电脑、空间允不允许「直接用这台电脑」 */
  deviceCode(key?: string): Promise<ComputerDeviceCode>;
  removeComputer(id: string): Promise<unknown>;
  aiGuard(): Promise<AiGuardView>;
  /** 任务详情右栏（§16.2 D6）：来源、代码改动、验收检查、这个任务的电脑、子任务 */
  task(sessionId: string): Promise<AiTaskDetail>;
  /** 「就按这个做」：点的是看到的那一版，刚改过的会被拒（10 §17.15） */
  agreePlan(sessionId: string, version: number): Promise<AiTaskDetail>;
  /** 定时（AC7a）：列表、详情、暂停继续、删除、打开看过了 */
  routines(): Promise<AiRoutineList>;
  routine(id: string): Promise<AiRoutineDetail>;
  setRoutine(id: string, status: AiRoutine['status']): Promise<AiRoutine>;
  deleteRoutine(id: string): Promise<unknown>;
  routineSeen(id: string): Promise<unknown>;
  /** 主对话里按时间插的定时结果（结果放主对话的，最近 7 天） */
  routineResults(): Promise<AiRoutineResultList>;
  /** 登记的等待：一段对话在等什么、取消一条 */
  waits(sessionId: string): Promise<AiWaitList>;
  cancelWait(id: string): Promise<unknown>;
  /** AI 记住的（SE5a）：一个列表；全队共用的教一句、改、点头、删；只有本人的改、确认、删 */
  remembered(q?: RememberedQuery): Promise<RememberedList>;
  teach(body: CreateLessonRequest): Promise<CreatedLesson>;
  editLesson(id: string, body: UpdateLessonRequest): Promise<LessonRow>;
  approveLesson(id: string, body: ApproveLessonRequest): Promise<LessonRow>;
  rejectLesson(id: string, body: RejectLessonRequest): Promise<LessonRow>;
  /** undo：刚教的那一句不要了，它换掉的那条放回来 */
  deleteLesson(id: string, rev: number, undo?: boolean): Promise<unknown>;
  /** 教一次的结果卡上撤销「改到哪」：换回原来的地方 */
  moveTicket(id: string, body: ChangeTicketProjectRequest): Promise<ChangedTicketProject>;
  editMemory(id: string, body: SaveAiMemoryRequest): Promise<AiMemory>;
  confirmMemory(id: string): Promise<AiMemory>;
  deleteMemory(id: string): Promise<unknown>;
  /** 主对话里 AI 主动问的一句（SE9b）；告诉全队的「好」走 shareMemories */
  offers(): Promise<AiOfferList>;
  answerOffer(body: AnswerAiOfferRequest): Promise<AnsweredAiOffer>;
  shareMemories(body: ShareMemoriesRequest): Promise<SharedMemories>;
  /** 「动态」收件箱与主动检查（AC7d） */
  feed(q?: AiFeedQuery): Promise<AiFeedList>;
  readFeedItem(id: string): Promise<AiFeedItem>;
  readAllFeed(): Promise<unknown>;
  dismissFeedItem(id: string): Promise<AiFeedItem>;
  proactive(): Promise<AiProactiveConfig>;
  updateProactive(body: UpdateAiProactiveConfigRequest): Promise<AiProactiveConfig>;
  runProactiveNow(): Promise<RunAiProactiveResponse>;
}
export type AiLive = Pick<Live<unknown>, 'attach'>;
/** 答复一张卡：remember 是「以后都允许」，strong_auth 是在这台电脑上验证过本人 */
export type AiDecision = AiApprovalDecision;

/** 正在生成的那段；live 为 false 时可能已经中断、正在重试 */
export interface AiStreaming {
  turn: number;
  attempt: number;
  epoch: number;
  text: string;
  live: boolean;
}

/** 刚发出去、还没出现在会话里的话 */
export interface AiSent {
  client_msg_id: string;
  text: string;
  refs?: AiRef[];
  /** 发出时会话里有几条用户的话：多了就说明它到了 */
  users: number;
}

/** 命令没收下：回执里的原因，或者请求本身失败了 */
export class AiRefused extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

const newId = () => crypto.randomUUID();
const users = (d: AiSessionDetail | null) => d?.items.filter((x) => x.kind === 'user').length ?? 0;

/** 新来的条目：同号的换掉，其余接在后面，重新答的顶掉上次那半句；比已经读到的还早的不接（往前翻时会读到） */
function merged(items: AiItem[], more: AiItem[]): AiItem[] {
  if (!more.length) return items;
  const at = new Map(items.map((x, i) => [x.id, i]));
  const out = [...items];
  for (const x of more) {
    const i = at.get(x.id);
    if (i !== undefined) out[i] = x;
    else if (!items[0] || x.id > items[0].id) out.push(x);
  }
  const gone = new Set(more.flatMap((x) => x.replaces ?? []));
  return out.filter((x) => !gone.has(x.id));
}

type Ev = Extract<AiWsEvent, { op: 'ai.ev' }>['data'];
function withEvent(d: AiSessionDetail, e: Ev): AiSessionDetail {
  return {
    ...d,
    items: merged(d.items, e.items),
    head_seq: Math.max(d.head_seq, e.head_seq),
    turn: e.turn,
    last_end: e.last_end,
    queued: e.queued,
    approvals: e.approvals,
    session: {
      ...d.session,
      turn_state: e.turn ? e.turn.state : 'idle',
      pending_cards: e.approvals.length,
    },
  };
}

type Delta = Extract<AiWsEvent, { op: 'ai.delta' }>['data'];
function withDelta(s: AiStreaming | null, d: Delta): AiStreaming | null {
  const same = s && s.turn === d.turn_id && s.attempt === d.attempt && s.epoch === d.run_epoch;
  const base = same ? s.text : '';
  // 中间缺了一段：等会话事件给全文
  if (d.offset > base.length) return s;
  return {
    turn: d.turn_id,
    attempt: d.attempt,
    epoch: d.run_epoch,
    text: base.slice(0, d.offset) + d.text,
    live: true,
  };
}

/** 一个会话从哪接着收：最后一号，正在生成的那段收到了哪 */
function position(d: AiSessionDetail, s: AiStreaming | null) {
  return {
    session_id: d.session.id,
    last_seq: d.head_seq,
    ...(s
      ? { turn_id: s.turn, attempt: s.attempt, run_epoch: s.epoch, offset: s.text.length }
      : {}),
  };
}

interface Watcher {
  /** 还没读到时为空 */
  at(): ReturnType<typeof position> | null;
}

/** 一条连接上在看的会话：每次变动都把全部发一遍 */
interface Watching {
  send: ((m: unknown) => void) | null;
  /** 刚连上：会话列表要补最近多少毫秒的事件，说过一次就清掉 */
  recent: number | null;
  watchers: Set<Watcher>;
  /** 同一刻叫几次只发一遍 */
  push(): void;
}
const byLive = new WeakMap<AiLive, Watching>();
function watching(live: AiLive): Watching {
  let w = byLive.get(live);
  if (!w) {
    let due = false;
    const made: Watching = {
      send: null,
      recent: null,
      watchers: new Set(),
      push() {
        if (due) return;
        due = true;
        queueMicrotask(() => {
          due = false;
          if (!made.send) return;
          const recent = made.recent;
          made.recent = null;
          made.send({
            op: 'ai.watch',
            ...(recent ? { recent_ms: recent } : {}),
            sessions: [...made.watchers].map((x) => x.at()).filter((x) => x !== null),
          });
        });
      },
    };
    w = made;
    byLive.set(live, w);
  }
  return w;
}

/** 隔多久问一次前面还有几个 */
const LINE_MS = 5000;

/** 「前面还有 3 个，大约 1 分钟」；估不出时间只说几个，没在等或马上轮到是空 */
export const lineText = (line: AiSessionLine['line'], t: Translate) =>
  !line?.ahead
    ? null
    : line.seconds === null
      ? t('aic.line', { n: line.ahead })
      : t('aic.line.about', { n: line.ahead, m: Math.max(1, Math.round(line.seconds / 60)) });

export interface AiSessionModel {
  detail: AiSessionDetail | null;
  /** 读不到这个会话 */
  failed: boolean;
  streaming: AiStreaming | null;
  sent: AiSent[];
  /** 还没轮到：前面有几个、大约多少秒 */
  line: AiSessionLine['line'];
  /** 不经 `send` 发进会话 `to` 的话，也是这台电脑上说的 */
  mine(to: string, text: string): void;
  /** 重读这一条：卡上点过什么以后 */
  refresh(entryId: number): Promise<void>;
  /** 往前再读一页 */
  older(): Promise<void>;
  /** refs：问的时候指着的东西（代码几行、一步日志、Skill 草稿），最多 5 条 */
  send(text: string, refs?: AiRef[]): Promise<void>;
  stop(): Promise<void>;
  stopAndSend(text: string, refs?: AiRef[]): Promise<void>;
  withdraw(clientMsgId: string): Promise<void>;
  regenerate(entryId: number): Promise<void>;
  selectAttempt(entryId: number, attempt: number): Promise<void>;
  /** 新话题的编号 */
  fork(entryId: number): Promise<string>;
  decide(cardId: string, decision: AiDecision): Promise<AiApprovalOutcome>;
}

/**
 * 一个会话：读、订阅、发命令。`id` 为空时什么都不读。`onUser` 在会话列表可能变了时叫（新建、删除、状态变化，
 * 以及断线重连以后）。
 */
export function useAiSession(
  calls: AiCalls,
  live: AiLive,
  id: string | null,
  onUser?: () => void,
  /** AI 打开了一个页面，是这台电脑上要的：答完那一刻叫一次（opened.tsx） */
  onOpen?: (at: AiOpen) => void,
): AiSessionModel {
  const [detail, setDetail] = useState<AiSessionDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [streaming, setStreaming] = useState<AiStreaming | null>(null);
  const [sent, setSent] = useState<AiSent[]>([]);
  const [line, setLine] = useState<AiSessionLine['line']>(null);
  const now = useRef({ id, detail, streaming, failed });
  now.current = { id, detail, streaming, failed };
  const user = useRef(onUser);
  user.current = onUser;
  const opened = useRef(onOpen);
  opened.current = onOpen;
  const [watch] = useState(openWatch);

  const load = useCallback(async () => {
    const want = now.current.id;
    if (!want) return null;
    try {
      const d = await calls.read(want);
      if (now.current.id !== want) return null;
      setDetail(d);
      setFailed(false);
      if (!d.turn) setStreaming(null);
      const at = watch.heard(want, d.items, !!d.turn);
      if (at) opened.current?.(at);
      return d;
    } catch {
      if (now.current.id === want) setFailed(true);
      return null;
    }
  }, [calls, watch]);

  useEffect(() => {
    setDetail(null);
    setFailed(false);
    setStreaming(null);
    setSent([]);
  }, [id]);

  // 订阅：打开时读一次，连上后说从哪一号接着收；断线重连的先重读再说。同一条连接上可能同时看着几个会话（AI 同事页和工单页的
  // 工作项话题），服务端每次 ai.watch 都整个替换，所以每次都说全部在看的（watching）
  useEffect(() => {
    const all = watching(live);
    let seen: AiSessionDetail | null = null;
    const me: Watcher = {
      at() {
        const d = now.current.detail?.session.id === id ? now.current.detail : seen;
        return d ? position(d, now.current.streaming) : null;
      },
    };
    all.watchers.add(me);
    const follow = (d: AiSessionDetail | null) => {
      if (d) seen = d;
      all.push();
    };
    const ch = live.attach({
      hello(fn, recent) {
        all.send = fn;
        if (recent !== null) {
          // 下面那次读的还作数，之后的由服务端补；读完时会再说一遍收到哪了
          all.recent = recent;
          if (now.current.failed) void load().then((d) => d && follow(d));
          return all.push();
        }
        user.current?.();
        void load().then((d) => follow(d));
      },
      message(m) {
        const e = m as AiWsEvent;
        const mine = id && 'session_id' in e.data && e.data.session_id === id;
        if (e.op === 'ai.user') return void user.current?.();
        if (!mine) return;
        if (e.op === 'ai.ev') {
          const d = e.data;
          setDetail((x) => (x ? withEvent(x, d) : x));
          const at = watch.heard(id, d.items, !!d.turn);
          if (at) opened.current?.(at);
          // 答完的那段已经在条目里了
          if (!d.turn || d.items.some((x) => x.kind === 'assistant')) setStreaming(null);
        } else if (e.op === 'ai.delta') {
          const d = e.data;
          setStreaming((s) => withDelta(s, d));
        } else if (e.op === 'ai.snapshot') {
          const d = e.data;
          setStreaming({
            turn: d.turn_id,
            attempt: d.attempt,
            epoch: d.run_epoch,
            text: d.text,
            live: d.authoritative,
          });
        } else if (e.op === 'ai.resync') {
          setStreaming(null);
          void load().then((d) => d && follow(d));
        }
      },
    });
    if (id) void load().then((d) => d && follow(d));
    return () => {
      // 不再看这个会话：其余在看的照旧
      all.watchers.delete(me);
      all.push();
      ch.detach();
    };
  }, [live, id, load, watch]);

  // 有话在排队、任务还没做完，就隔几秒问一次前面还有几个；轮到了服务端回空
  const task = detail?.session.task?.state;
  const inLine =
    !!detail && !streaming && (detail.queued.length > 0 || task === 'queued' || task === 'running');
  useEffect(() => {
    setLine(null);
    if (!id || !inLine) return;
    let live = true;
    const ask = () =>
      calls.line(id).then(
        (x) => live && setLine(x),
        () => live && setLine(null),
      );
    void ask();
    const timer = setInterval(() => void ask(), LINE_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [calls, id, inLine]);

  // 发出去的话出现在排队里或会话里，就不再单独显示
  useEffect(() => {
    if (!detail) return;
    setSent((xs) => {
      const queued = new Set(detail.queued.map((q) => q.client_msg_id));
      const left = xs.filter((x) => !queued.has(x.client_msg_id) && users(detail) <= x.users);
      return left.length === xs.length ? xs : left;
    });
  }, [detail]);

  return useMemo(() => {
    const mine = (to: string, text: string) => watch.said(to, maskSecrets(text).text);
    const command = async (c: AiCommand) => {
      const r = await calls.command(c);
      if (r.status === 'rejected') throw new AiRefused(r.reason ?? 'rejected');
      return r;
    };
    const sid = () => {
      if (!id) throw new AiRefused('not_found');
      return id;
    };
    const say = async (
      text: string,
      refs: AiRef[] | undefined,
      how: (cid: string) => AiCommand,
    ) => {
      const cid = newId();
      // 存下来的是遮过的，发的时候就先这样显示
      const kept = maskSecrets(text).text;
      watch.said(sid(), kept);
      setSent((xs) => [
        ...xs,
        {
          client_msg_id: cid,
          text: kept,
          refs,
          users: users(now.current.detail),
        },
      ]);
      try {
        await command(how(cid));
      } catch (e) {
        setSent((xs) => xs.filter((x) => x.client_msg_id !== cid));
        watch.unsaid(sid(), kept);
        throw e;
      }
    };
    const send = (text: string, refs?: AiRef[]) =>
      say(text, refs, (cid) => ({
        type: 'send',
        client_msg_id: cid,
        session_id: sid(),
        mode: 'auto',
        text,
        ...(refs?.length ? { refs } : {}),
      }));
    return {
      detail,
      failed,
      streaming,
      sent,
      line,
      mine,
      async refresh(entryId) {
        const d = await calls.read(sid(), { before: entryId + 1, limit: 1 });
        setDetail((x) =>
          x && x.session.id === d.session.id
            ? { ...x, items: x.items.map((y) => d.items.find((z) => z.id === y.id) ?? y) }
            : x,
        );
      },
      async older() {
        const d = now.current.detail;
        const first = d?.items[0];
        if (!d || !first || !d.has_more) return;
        const more = await calls.read(d.session.id, { before: first.id });
        setDetail((x) =>
          x && x.session.id === d.session.id
            ? {
                ...x,
                items: [
                  ...more.items.filter((y) => !x.items.some((z) => z.id === y.id)),
                  ...x.items,
                ],
                has_more: more.has_more,
              }
            : x,
        );
      },
      send,
      async stop() {
        const turn = now.current.detail?.turn;
        if (turn)
          await command({
            type: 'stop',
            client_msg_id: newId(),
            session_id: sid(),
            turn_id: turn.id,
          });
      },
      async stopAndSend(text, refs) {
        const turn = now.current.detail?.turn;
        if (!turn) return send(text, refs);
        await say(text, refs, (cid) => ({
          type: 'stop_and_send',
          client_msg_id: cid,
          session_id: sid(),
          turn_id: turn.id,
          text,
          ...(refs?.length ? { refs } : {}),
        }));
      },
      async withdraw(target) {
        await command({
          type: 'withdraw',
          client_msg_id: newId(),
          session_id: sid(),
          target_client_msg_id: target,
        });
      },
      async regenerate(entryId) {
        watch.again(sid());
        await command({
          type: 'regenerate',
          client_msg_id: newId(),
          session_id: sid(),
          entry_id: entryId,
        });
      },
      async selectAttempt(entryId, attempt) {
        await command({
          type: 'select_attempt',
          client_msg_id: newId(),
          session_id: sid(),
          entry_id: entryId,
          attempt,
        });
      },
      async fork(entryId) {
        const next = newId();
        await command({
          type: 'fork',
          client_msg_id: newId(),
          session_id: sid(),
          entry_id: entryId,
          new_session_id: next,
        });
        return next;
      },
      async decide(cardId, decision) {
        const out = await calls.decide(cardId, decision);
        // 算数或已有结论，这张卡都不用再答
        if (out.status !== 'not_allowed')
          setDetail((x) =>
            x ? { ...x, approvals: x.approvals.filter((c) => c.id !== cardId) } : x,
          );
        return out;
      },
    };
  }, [calls, id, detail, failed, streaming, sent, line, watch]);
}

/**
 * 每次叫都读一遍，结果比已显示的那次发得晚才用。回合开始和结束可能挨着到，先发的后回来不会盖掉新的；某一次一直没有
 * 回应，也不耽误后面的。不能只认最后一次：叫的人等完，自己那次或更新的结果要已经显示了。
 */
export function newestRead<T>(read: () => Promise<T>, show: (result: T) => void) {
  let sent = 0;
  let shown = 0;
  return async () => {
    const me = ++sent;
    const result = await read();
    if (me <= shown) return;
    shown = me;
    show(result);
  };
}

/**
 * 变过没有：和上次比，有一样换了就算。上次还空着的不算：那是第一次读到，跟着它读的东西打开时已经读过了；
 * 变回空也不算，等它再读到。
 */
export const moved = (before: readonly unknown[], now: readonly unknown[]) =>
  now.some((x, i) => x !== before[i] && x != null && before[i] != null);

/** `keys` 里有一样变了（moved）就叫一次；打开时那次由用的地方自己读 */
export function useMoved(fn: () => unknown, ...keys: unknown[]) {
  const last = useRef(keys);
  useEffect(() => {
    const before = last.current;
    last.current = keys;
    if (moved(before, keys)) void fn();
  }, keys);
}

const RETRY_MS = 5000;
/** 会话列表：主对话在最前；`reload` 在列表可能变了时叫 */
export function useAiSessions(calls: AiCalls) {
  const [items, setItems] = useState<AiSessionSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const reload = useMemo(
    () =>
      newestRead(
        // 一次读完：话题不多，列表要能搜
        () => allSessions(calls).catch(() => null),
        (all) => {
          if (all) setItems(all);
          setFailed(!all);
        },
      ),
    [calls],
  );
  useEffect(() => void reload(), [reload]);
  // 没读成就隔几秒再读，直到读成：连上时不会替它重读
  useEffect(() => {
    if (!failed) return;
    const timer = setInterval(() => void reload(), RETRY_MS);
    return () => clearInterval(timer);
  }, [failed, reload]);
  return { items, failed, reload };
}

/** 读完会话列表（最多 10 页） */
async function allSessions(calls: AiCalls): Promise<AiSessionSummary[]> {
  const all: AiSessionSummary[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 10; i++) {
    const page = await calls.sessions(cursor);
    all.push(...page.items);
    if (!page.has_more || !page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return all;
}

/** 话题关于什么：一张单、一份 Skill，或这个空间的开工向导 */
export type AiAbout = { work_item_id: string } | { skill_id: string } | { setup: true };

const aboutKey = (a: AiAbout | null) =>
  !a
    ? ''
    : 'work_item_id' in a
      ? `w:${a.work_item_id}`
      : 'skill_id' in a
        ? `s:${a.skill_id}`
        : 'setup';
const isAbout = (s: AiSessionSummary, a: AiAbout) =>
  !s.parent_session_id &&
  ('work_item_id' in a
    ? s.work_item_id === a.work_item_id
    : 'skill_id' in a
      ? s.about?.kind === 'skill' && s.about.skill_id === a.skill_id
      : s.about?.kind === 'setup');

/**
 * 关于一样东西的话题（06 §16.1、§16.9）：一人一样东西一个话题。打开时找已有的，没问过就不建；第一次提问时才建
 * （服务端遇到已有的会回到原来那个），建好直接把这句发进去。
 */
export function useAboutTopic(
  calls: AiCalls,
  live: AiLive,
  about: AiAbout | null,
  onOpen?: (at: AiOpen) => void,
) {
  const key = aboutKey(about);
  const [id, setId] = useState<string | null>(null);
  const want = useRef(key);
  want.current = key;
  const of = useRef(about);
  of.current = about;
  useEffect(() => {
    setId(null);
    const a = of.current;
    if (!a) return;
    allSessions(calls).then(
      (all) => {
        const hit = all.find((s) => isAbout(s, a));
        if (hit && want.current === key) setId(hit.id);
      },
      () => {},
    );
  }, [calls, key]);
  const model = useAiSession(calls, live, id, undefined, onOpen);
  const ask = useCallback(
    // to: what a topic is about when it was only just made (a new Skill kept as a draft to ask about)
    async (text: string, refs?: AiRef[], to?: AiAbout) => {
      if (id && !to) return model.send(text, refs);
      const a = to ?? of.current;
      if (!a) return;
      const s = await calls.create(a);
      model.mine(s.id, text);
      const r = await calls.command({
        type: 'send',
        client_msg_id: newId(),
        session_id: s.id,
        mode: 'auto',
        text,
        ...(refs?.length ? { refs } : {}),
      });
      if (want.current === aboutKey(a)) setId(s.id);
      if (r.status === 'rejected') throw new AiRefused(r.reason ?? 'rejected');
    },
    [calls, id, model, key],
  );
  return { id, model, ask };
}

/**
 * When the task's work was over, for how long it ran: stopped, ended or waiting for review; null while the AI still
 * has it. What is not stopped by hand keeps its last activity.
 */
export function taskOverAt(x: AiTaskSummary): string | null {
  const over = ['stopped', 'failed', 'cancelled', 'done', 'review'].includes(x.state);
  return over ? (x.stopped_at ?? x.last_activity_at) : null;
}

export type ChangeFate = 'open' | 'submitted' | 'rejected' | 'approved';

/**
 * What became of the lines a task changed up to `at`: the last checked round carries what was changed before its
 * check, what came after it is not submitted yet. null: ended without a round to tell by.
 */
export function changeFate(
  x: AiTaskSummary,
  result: AiTaskResult | null,
  at: string | null,
): ChangeFate | null {
  if (result && (!at || new Date(at) <= new Date(result.checked_at)))
    return result.stage === 'review'
      ? 'submitted'
      : result.stage === 'rejected'
        ? 'rejected'
        : 'approved';
  if (x.state === 'review') return 'submitted';
  return x.state === 'done' ? null : 'open';
}
