import { DraftCard } from './ai-cards.tsx';
import { FormCard, type FormWorld } from './ai-form.tsx';
import { checksOf, TICKET_FILE_TYPES, UI_SLOTS, type UiSlot } from '@cloudcraft/core-protocol';
// AI 同事页（01 §4；定稿图 PC-AI同事、PC-AI同事-话题、PC-空状态-2 第 1 格）：左栏主对话和话题，中间是会话，
// 右栏是等你决定、来源工作项和记住的要求。会话的读写都在 ai-data.ts，这里只管怎么显示。
import type {
  AiApprovalCard,
  AiRoutineResultItem,
  AiConstraint,
  AiSessionGuard,
  AiSettledCard,
  AiItem,
  AiOpen,
  AiRef,
  AiRoutine,
  AiRoutineDetail,
  AiSessionSummary,
  AiTaskResult,
  AiTaskPlan,
  AiTaskSummary,
  DidItem,
  ReleaseList,
  TicketSummary,
  RequestView,
  UndoState,
} from '@cloudcraft/core-protocol';
import {
  ArrowUpIcon,
  BellIcon,
  BookIcon,
  BranchIcon,
  Button,
  CheckIcon,
  CloseIcon,
  EyeIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  ExternalIcon,
  HelpIcon,
  HistoryIcon,
  LoaderIcon,
  MessageIcon,
  PaperclipIcon,
  PlusIcon,
  RefreshIcon,
  MoreIcon,
  ReviewIcon,
  RocketIcon,
  ScrollArea,
  SearchIcon,
  ShieldCheckIcon,
  SparkleIcon,
  WarnIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { pressCard, type Fill } from './card-press.ts';
import { DidDialog, type DidCalls } from './did-list.tsx';
import { AiWaits } from './ai-waits.tsx';
import { AiText } from './ai-text.tsx';
import { RequestFileRow, useRequestFiles, type UploadFile } from './ticket-files.tsx';
import { RequestCard, RequestRail, type RequestWorld } from './request-view.tsx';
import {
  AiRefused,
  changeFate,
  useAiSession,
  newestRead,
  useAiSessions,
  useMoved,
  type AiCalls,
  type AiLive,
  type AiSessionModel,
  lineText,
} from './ai-data.ts';
import {
  answerEnds,
  decisionsOf,
  examplesOf,
  sessionSub,
  suggestionsOf,
  ticketNo,
  type AiExample,
} from './ai-colleague-map.ts';
import {
  AiCard,
  AiGuardToday,
  AiSettledCards,
  AiSettledRow,
  cardSub,
  decidedNote,
  toolLabel,
  tOr,
  AI_TIER_ICON,
} from './ai-cards.tsx';
import {
  ComputerViewDialog,
  MyComputerCard,
  RegisterComputerDialog,
  useMyComputer,
  useThisComputer,
  type ThisComputer,
} from './ai-computer.tsx';
import { LogLookupCard } from './log-lookups.tsx';
import { failedText, RefChips, RefIcon, RefQuote, refKey, refPlace, refsUsed } from './ai-refs.tsx';
import {
  TaskBrief,
  ReportCard,
  TaskMaterial,
  TaskDid,
  TaskDot,
  TaskHead,
  TaskPlanBar,
  TaskPlanCard,
  TaskLine,
  TaskQuestion,
  TaskRail,
  TaskStopped,
  taskSub,
  useAiTask,
} from './ai-task.tsx';
import { TaskResultCard } from './ai-result.tsx';
import { OfferBlock, useAiOffers, type OfferWorld } from './ai-offers.tsx';
import { AiFeedMain, AiFeedRail, useAiFeed, type AiFeedBook } from './ai-feed.tsx';
import {
  AiRoutineMain,
  AiRoutineRail,
  AiRoutineResultBlock,
  routineSub,
  routineWhen,
  useAiRoutineResults,
  useAiRoutines,
  type AiCardHandlers,
} from './ai-routine.tsx';
import { shortTime } from './ticket-map.ts';
import { onlyThisOne, TaughtCard, TeachRail, TeamTaught, type TeachWorld } from './ai-teach.tsx';
import {
  ConstraintRow,
  RememberedMain,
  rememberedSub,
  useRemembered,
  type RememberedBook,
} from './ai-memory.tsx';

const KIND = { look: 'b', do: 'p', why: 't' } as const;

export function AiOrb({ size }: { size: number }) {
  return (
    <span className="aic-orb" style={{ width: size, height: size }}>
      <SparkleIcon width={Math.round(size * 0.46)} height={Math.round(size * 0.46)} />
    </span>
  );
}

const errorOf = (e: unknown, t: Translate) =>
  e instanceof AiRefused
    ? tOr(t, `aic.refused.${e.reason}`, 'aic.refused.other')
    : t('aic.refused.other');

// ---------- 左栏 ----------

function SessionRow(p: {
  on: boolean;
  lead: ReactNode;
  title: string;
  sub: string;
  badge?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`row g10 aic-row${p.on ? ' is-on' : ''}`}
      aria-current={p.on || undefined}
      onClick={p.onClick}
    >
      {p.lead}
      <span className="col grow aic-row-txt">
        <span className="f13 w6 ell">{p.title}</span>
        <span className="f11 t3 ell aic-row-sub">{p.sub}</span>
      </span>
      {p.badge ? <span className="aic-row-badge">{p.badge > 99 ? '99+' : p.badge}</span> : null}
    </button>
  );
}

function feedRowSub(book: AiFeedBook, t: Translate): string {
  const checked = book.proactive?.last_checked_at
    ? shortTime(book.proactive.last_checked_at, t)
    : null;
  if (book.unread > 0) {
    return checked
      ? t('aic.feed.sub_unread_checked', { n: book.unread, at: checked })
      : t('aic.feed.sub_unread', { n: book.unread });
  }
  return checked ? t('aic.feed.sub_checked', { at: checked }) : t('aic.feed.sub_empty');
}

/** 左栏「动态」那一行：不是会话，选中它时中间换成动态收件箱 */
export const FEED = 'feed';
/** 左栏「AI 记住的」那一行：不是会话，选中它时中间换成那个列表 */
export const REMEMBERED = 'remembered';

export function AiSessionsColumn(p: {
  sessions: AiSessionSummary[] | null;
  selected: string | null;
  /** 还什么都没有：只有主对话，下面留出位置 */
  first: boolean;
  workItemOf: (s: AiSessionSummary) => string | null;
  /** 定时（AC7a）：选中的是它的会话 */
  routines?: AiRoutine[];
  /** 「动态」收件箱（AC7d）：主对话正下方；选中时 selected 是 FEED */
  feed?: AiFeedBook;
  /** AI 记住的（SE5a）：最下面一行的数字；选中时 selected 是 REMEMBERED */
  book?: RememberedBook;
  /** 今天在主对话里教了几件（SE6） */
  taughtToday?: number;
  onSelect: (id: string) => void;
  onNew: () => void;
}) {
  const t = useT();
  const [q, setQ] = useState('');
  const all = p.sessions ?? [];
  const main = all.find((s) => s.kind === 'main');
  const hit = (s: AiSessionSummary) =>
    !q.trim() || (s.title ?? '').toLowerCase().includes(q.trim().toLowerCase());
  const topics = all.filter((s) => s.kind === 'topic' && hit(s));
  const tasks = all.filter((s) => s.kind === 'task' && hit(s));
  const routines = (p.routines ?? []).filter(
    (r) => !q.trim() || r.title.toLowerCase().includes(q.trim().toLowerCase()),
  );
  return (
    <section className="glass panel col aic-left">
      <div className="row aic-left-hd">
        <span className="f18 w7 grow">{t('aic.title')}</span>
        {p.first ? null : (
          <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onNew}>
            <PlusIcon width={14} height={14} />
            {t('aic.new_topic')}
          </button>
        )}
      </div>
      {p.first ? null : (
        <label className="row g8 aic-search">
          <SearchIcon width={14} height={14} />
          <input
            className="f12 grow"
            value={q}
            placeholder={t('aic.search')}
            aria-label={t('aic.search')}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
      )}
      <ScrollArea className="grow" style={{ minHeight: 0 }}>
        {main ? (
          <SessionRow
            on={p.selected === main.id}
            lead={<AiOrb size={28} />}
            title={t('aic.main')}
            sub={
              p.first
                ? ''
                : p.taughtToday && !main.pending_cards && main.turn_state === 'idle'
                  ? t('teach.today', { at: sessionSub(main, t, null), n: p.taughtToday })
                  : sessionSub(main, t, null)
            }
            onClick={() => p.onSelect(main.id)}
          />
        ) : null}
        {p.feed ? (
          <SessionRow
            on={p.selected === FEED}
            lead={
              <span className="aic-ic">
                <BellIcon width={14} height={14} />
              </span>
            }
            title={t('aic.feed.title')}
            sub={feedRowSub(p.feed, t)}
            badge={p.feed.unread || undefined}
            onClick={() => p.onSelect(FEED)}
          />
        ) : null}
        {p.first ? (
          <>
            <div className="aic-ph" />
            <div className="aic-ph is-s" />
            <div className="f11 t3 aic-ph-note">{t('aic.first.list')}</div>
          </>
        ) : (
          <>
            {topics.length ? <div className="aic-gh">{t('aic.group.topics')}</div> : null}
            {topics.map((s) => (
              <SessionRow
                key={s.id}
                on={p.selected === s.id}
                lead={
                  <span className="aic-ic">
                    <MessageIcon />
                  </span>
                }
                title={s.title ?? t('aic.topic.untitled')}
                sub={sessionSub(s, t, p.workItemOf(s))}
                onClick={() => p.onSelect(s.id)}
              />
            ))}
            {tasks.length ? (
              <div className="aic-gh">
                {t('aic.group.tasks')}
                <span>{tasks.length}</span>
              </div>
            ) : null}
            {tasks.map((s) => (
              <SessionRow
                key={s.id}
                on={p.selected === s.id}
                lead={
                  s.task ? (
                    <TaskDot task={s.task} />
                  ) : (
                    <span className="aic-dotbox">
                      <i className={`aic-dot${s.turn_state === 'idle' ? '' : ' is-run'}`} />
                    </span>
                  )
                }
                title={s.title ?? t('aic.topic.untitled')}
                sub={s.task ? taskSub(s.task, t) : sessionSub(s, t, null)}
                onClick={() => p.onSelect(s.id)}
              />
            ))}
            {routines.length ? <div className="aic-gh">{t('aic.group.routines')}</div> : null}
            {routines.map((r) => (
              <SessionRow
                key={r.id}
                on={p.selected === r.session_id}
                lead={
                  <span className="aic-ic">
                    <ClockIcon />
                  </span>
                }
                title={r.title}
                sub={`${routineWhen(r, t)} · ${routineSub(r, t)}`}
                onClick={() => p.onSelect(r.session_id)}
              />
            ))}
            {q.trim() && !topics.length && !tasks.length && !routines.length ? (
              <div className="f12 t3 aic-ph-note">{t('aic.search_none', { q: q.trim() })}</div>
            ) : null}
          </>
        )}
      </ScrollArea>
      {p.book ? (
        <div className="aic-left-foot">
          <SessionRow
            on={p.selected === REMEMBERED}
            lead={
              <span className="aic-ic">
                <BookIcon />
              </span>
            }
            title={t('remembered.title')}
            sub={p.book.list ? rememberedSub(p.book.list, t) : t('remembered.sub')}
            onClick={() => p.onSelect(REMEMBERED)}
          />
        </div>
      ) : null}
    </section>
  );
}

// ---------- 中间：一条条 ----------

function AiLine({ children }: { children: ReactNode }) {
  return (
    <div className="row g8">
      <span className="aic-aid">
        <SparkleIcon width={11} height={11} />
      </span>
      <span className="f12 t3">{children}</span>
    </div>
  );
}

function Act(p: { icon: ReactNode; label: string; onClick?: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="row g4 f12 aic-act"
      disabled={p.disabled || !p.onClick}
      onClick={p.onClick}
    >
      {p.icon}
      {p.label}
    </button>
  );
}

/** 做完能撤回的那一行：现在怎么样，点「撤回」做什么 */
interface LineUndo {
  state: UndoState;
  busy: boolean;
  onUndo: () => void;
}

/** 做成了、没做成、没有做、不确定，各一个图标（docs/10 §13.2） */
const OUTCOME_ICON = {
  done: CheckIcon,
  failed: CloseIcon,
  not_run: MoreIcon,
  in_doubt: WarnIcon,
  working: LoaderIcon,
};

function ToolLine({
  item,
  undo,
  onOpen,
}: {
  item: AiItem;
  undo?: LineUndo | undefined;
  onOpen?: ((at: AiOpen) => void) | undefined;
}) {
  const t = useT();
  const to = item.open;
  const outcome = item.tool?.outcome ?? 'done';
  if (to && outcome === 'done')
    return (
      <div className="row g6 f12 aic-tool is-did">
        <EyeIcon width={12} height={12} />
        {t('aic.open.line', { name: to.name })}
        {onOpen ? (
          <>
            <span className="grow" />
            <button
              type="button"
              className="cc-btn cc-btn-xs cc-btn-sec"
              onClick={() => onOpen(to)}
            >
              {t('aic.open.go')}
            </button>
          </>
        ) : null}
      </div>
    );
  if (item.log_lookup)
    return (
      <div className="aic-log">
        <LogLookupCard x={item.log_lookup} />
      </div>
    );
  // 改了东西的一做完就写出来，不等 AI 说完那句话
  const OutcomeIcon = OUTCOME_ICON[outcome];
  const did = outcome === 'done' && !!item.tool?.did;
  return (
    <div
      className={`row g6 f12 aic-tool${outcome === 'done' ? (did && !(undo && undo.state !== 'can') ? ' is-did' : '') : ` is-${outcome}`}`}
    >
      <OutcomeIcon
        width={12}
        height={12}
        className={outcome === 'working' ? 'aic-spin' : undefined}
      />
      {toolLabel(t, item.tool)}
      {outcome !== 'done'
        ? ` · ${t(`aic.tool.${item.tool?.changed ? 'changed' : outcome}`)}`
        : did
          ? ` · ${t(undo?.state === 'undone' ? 'did.undone' : undo?.state === 'changed' ? 'did.changed' : 'aic.tool.done')}`
          : null}
      {undo?.state === 'can' ? (
        <>
          <span className="grow" />
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-sec"
            disabled={undo.busy}
            onClick={undo.onUndo}
          >
            {t('did.undo')}
          </button>
        </>
      ) : null}
    </div>
  );
}

/** 改太多、管理员只让看、用量用完了、模型用不了：说清楚停在哪、怎么接着 */
const HELD = ['model_error', 'too_many_changes', 'read_only', 'month_used_up', 'day_used_up'];

function TurnEnd({ item, onGoOn }: { item: AiItem; onGoOn: (() => void) | null }) {
  const t = useT();
  const e = item.end;
  if (!e) return null;
  const doubt = e.calls.filter((c) => c.outcome === 'in_doubt').length;
  const notRun = e.calls.filter((c) => c.outcome === 'not_run').length;
  const left = `${notRun ? ` · ${t('aic.end.not_run', { n: notRun })}` : ''}${doubt ? ` · ${t('aic.end.in_doubt', { n: doubt })}` : ''}`;
  if (HELD.includes(e.reason))
    return (
      <div className="row g8 f13 aic-held">
        <WarnIcon width={14} height={14} />
        <span className="grow">
          {failedText(e, t)}
          {left}
        </span>
        {onGoOn && e.reason === 'too_many_changes' ? (
          <Button size="sm" onClick={onGoOn}>
            {t('aic.end.go_on')}
          </Button>
        ) : null}
      </div>
    );
  return (
    <div className="row g6 f12 aic-end">
      <WarnIcon width={12} height={12} />
      {failedText(e, t)}
      {left}
    </div>
  );
}

/** 等模型的第一个字，等了这么久就说一声 */
const SLOW_MS = 10_000;

function Thinking({ asking }: { asking: boolean }) {
  const t = useT();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [asking]);
  return (
    <span className="row g6 f12 t3 aic-say">
      <LoaderIcon width={12} height={12} className="aic-spin" />
      {t(slow ? 'aic.slow' : 'aic.thinking')}
    </span>
  );
}

function Remember({ onRemember }: { onRemember: () => Promise<void> }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  return (
    <button
      type="button"
      className="f12 aic-remember"
      disabled={state === 'busy' || state === 'done'}
      onClick={() => {
        setState('busy');
        onRemember().then(
          () => setState('done'),
          () => setState('failed'),
        );
      }}
    >
      {t(`aic.remember.${state}`)}
    </button>
  );
}

// ---------- 中间：会话 ----------

export interface AiConversationProps {
  model: AiSessionModel;
  /** 主对话、话题 */
  head:
    | { kind: 'main'; me: string }
    | {
        kind: 'topic';
        title: string;
        workItem: string | null;
        /** 从 Skills、开工向导问出来的话题 */
        about: 'skill' | 'setup' | null;
        /** 拿登录钥匙说的 */
        byKey: boolean;
      }
    | { kind: 'task'; title: string; task: AiTaskSummary };
  /** 任务：这个任务有电脑时看画面 */
  onViewTask?: () => void;
  /** 工作项话题：回到工单 */
  onOpenWorkItem?: () => void;
  /** 只在主对话：还没说过话时，问候语下面 */
  hello?: ReactNode;
  /** 只在主对话：输入框上面的几句 */
  suggestions?: string[];
  /** 输入框上面：这段对话在等什么 */
  waits?: ReactNode;
  onForked: (id: string) => void;
  /** 「事情到哪了」里点了没有单号的任务 */
  onOpenSession?: (id: string) => void;
  /** 从这段对话开的任务，现在做到哪了；按会话找 */
  taskOf?: (sessionId: string) => { id: string; title: string; task: AiTaskSummary } | null;
  onRemember: (entryId: number) => Promise<void>;
  /** 答卡以后（单子可能变了） */
  onDecided?: () => void;
  /** 答过、过期、作废的卡：按时间插在对话里，收成一行 */
  settled?: AiSettledCard[];
  /** 只在主对话：定时的结果（结果放主对话的），按时间插在对话里 */
  results?: AiRoutineResultItem[];
  /** 只在主对话：AI 主动问的一句，按时间插在对话里 */
  offers?: OfferWorld;
  initialText?: string;
  initialRefs?: AiRef[];
  /** 结果卡上点了什么 */
  cardHandlers?: AiCardHandlers;
  /** 「差一步，你来填」的表单用到的接口 */
  forms?: FormWorld;
  /** 停在这一句上（操作记录「去看这句话」） */
  seek?: number | null | undefined;
  /** 任务：一轮做完的结果卡，放在对话最后（§16.12） */
  result?: ReactNode;
  /** 任务：AI 先写的计划，和「就按这个做」（10 §17.15） */
  plan?: { latest: AiTaskPlan; onAgree: () => Promise<unknown> };
  /** 任务：最近一次判定，改动写「还没提交」还是「已提交」看它 */
  taskResult?: AiTaskResult | null;
  /** 说一句就建的单（06 §16.20.1 第 43 条）：结果卡跟着单子变 */
  requests?: RequestWorld;
  /** 教它一次（SE6）：主对话和话题里的结果卡 */
  teach?: Omit<TeachWorld, 'onChanged'> & { onChanged: () => Promise<unknown> };
  /** 只在主对话：可以贴截图、录屏 */
  onUpload?: UploadFile;
  /** 撤回做过的事 */
  did?: DidCalls;
  /** 撤回了几件以后：旁边列着的记忆、要求、单子跟着重读 */
  onUndone?: () => void;
  /** 「看：…」那一行点「打开」 */
  onOpen?: (at: AiOpen) => void;
}

const noUpload: UploadFile = () => Promise.reject(new Error());

export function AiConversation(p: AiConversationProps) {
  const t = useT();
  const m = p.model;
  const d = m.detail;
  const [text, setText] = useState(p.initialText ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  /** 点晚了的卡：别人先点了。卡收成一行以后还留着这句，说下一句话时去掉 */
  const [late, setLate] = useState<{ turn: number | undefined; note: string } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  // 只在等人确认卡：输入框照常，不算正在回答（PC-AI同事）
  const waiting = d?.turn?.state === 'waiting' && !!d.approvals.length;
  const running = !!d?.turn && !waiting;
  const items = d?.items ?? [];
  const ends = useMemo(() => answerEnds(items), [items]);
  const last = items.at(-1);
  const tail = `${d?.session.id}:${last?.id}:${m.streaming?.text.length ?? 0}:${m.sent.length}:${d?.approvals.length}`;
  // 去看某一句：往前读到它，停在那里标一下；这一版对话里没有它就照常停在最后
  const seeking = useRef(p.seek ?? null);
  const [sought, setSought] = useState<number | null>(null);
  const spot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const at = seeking.current;
    if (at === null || !d) return;
    if (items.some((x) => x.id === at)) {
      seeking.current = null;
      setSought(at);
    } else if (d.has_more && items[0] && items[0].id > at) void m.older().catch(() => {});
    else seeking.current = null;
  }, [d]);
  // void：新版浏览器里它返回 Promise，React 会当成清理函数去调
  useEffect(() => void spot.current?.scrollIntoView({ block: 'center' }), [sought]);
  useEffect(() => {
    if (seeking.current === null && sought === null) end.current?.scrollIntoView({ block: 'end' });
  }, [tail]);
  useEffect(() => setError(null), [d?.session.id]);
  useEffect(() => setLate(null), [d?.session.id]);

  // 贴的截图、录屏先传上去，跟着下一句话交出去
  const files = useRequestFiles(p.onUpload ?? noUpload);
  const pick = useRef<HTMLInputElement>(null);
  // 从事项列表指着问的（docs/10 §4.2），跟着下一句话交出去
  const [about, setAbout] = useState<AiRef[]>(p.initialRefs ?? []);
  const carried = [...about, ...files.files.map((x): AiRef => ({ kind: 'file', file_id: x.id }))];
  const refs = carried.length ? carried : undefined;
  const said = text.trim() || (files.files.length ? t('aic.file_only') : '');
  const ready = !!said && !busy && !files.busy && !files.failed;
  const run = async (fn: () => Promise<unknown>, keep?: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (keep !== undefined) setText('');
      return true;
    } catch (e) {
      setError(errorOf(e, t));
    } finally {
      setBusy(false);
    }
  };
  const sent = () => {
    files.clear();
    setAbout([]);
  };
  const submit = () => {
    if (!ready) return;
    void run(() => m.send(said, refs), said).then((ok) => ok && sent());
  };

  // 在这里点过「撤回」的，不等重读对话就变
  const [taken, setTaken] = useState<ReadonlyMap<string, UndoState>>(new Map());
  const [listing, setListing] = useState(false);
  const keep = (xs: DidItem[]) => {
    setTaken((was) => new Map([...was, ...xs.map((x) => [x.id, x.state] as const)]));
    p.onUndone?.();
  };
  // 说一句「撤回」撤掉的，写在它自己那一条上
  const undid = useMemo(() => new Set(items.flatMap((x) => x.undid ?? [])), [items]);
  const undoOf = (x: AiItem): LineUndo | undefined => {
    const { undo } = x;
    const { did } = p;
    if (!undo || !did) return undefined;
    return {
      state: undo.done || undid.has(undo.run) ? 'undone' : (taken.get(undo.run) ?? 'can'),
      busy,
      onUndo: () => void run(async () => keep((await did.undoRuns([undo.run])).items)),
    };
  };

  const flow: ReactNode[] = [];
  const later: { at: string; node: () => ReactNode }[] = [
    ...(p.settled ?? []).map((c) => ({
      at: c.at,
      node: () => <AiSettledRow key={`s${c.id}`} c={c} />,
    })),
    ...(p.results ?? []).map((x) => ({
      at: x.planned_at,
      node: () => <AiRoutineResultBlock key={`r${x.id}`} x={x} h={p.cardHandlers ?? {}} />,
    })),
    ...(p.offers?.items ?? []).map((o) => ({
      at: o.at,
      node: () => (
        <OfferBlock
          key={`o${o.id}${o.at}`}
          o={o}
          world={p.offers!}
          who={<AiLine>{`${t('aic.who')} · ${shortTime(o.at, t)}`}</AiLine>}
        />
      ),
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const settledUntil = (at: string | null) => {
    while (later.length && (at === null || later[0]!.at <= at)) flow.push(later.shift()!.node());
  };
  const task = p.head.kind === 'task' ? p.head.task : null;
  // 任务里连在一起的工具调用收成一块（看了几个文件、改了几个文件、跑了几条命令）；报步骤的不单列，看步骤条
  let tools: AiItem[] = [];
  const flushTools = () => {
    if (!tools.length) return;
    const xs = tools;
    tools = [];
    flow.push(
      <TaskDid
        key={`d${xs[0]!.id}`}
        items={xs}
        line={(x) => <ToolLine key={x.id} item={x} />}
        fate={task ? changeFate(task, p.taskResult ?? null, xs.at(-1)!.at) : null}
      />,
    );
  };
  const lastEnd = items.findLast((x) => x.kind === 'turn_end');
  const teach: TeachWorld | undefined = p.teach && {
    ...p.teach,
    onChanged: async (x) => {
      await Promise.all([m.refresh(x.id), p.teach!.onChanged()]);
    },
  };
  /** 只改了这一张、AI 又顺口问了原因：答「就这一张」就到此为止 */
  const askedWhy =
    !running &&
    last?.kind === 'assistant' &&
    /[?？]/.test(last.text) &&
    onlyThisOne(
      items.slice(items.findLastIndex((x) => x.kind === 'user') + 1).findLast((x) => x.taught)
        ?.taught,
    )
      ? last
      : null;
  // 按钮在这一轮答完以后才出来，跟着滚到底
  useEffect(() => {
    if (askedWhy) end.current?.scrollIntoView({ block: 'end' });
  }, [askedWhy?.id]);
  for (const [i, x] of items.entries()) {
    if (x.at) settledUntil(new Date(x.at).toISOString());
    // 搜日志各占一行，不收进去
    if (task && x.kind === 'tool' && !x.question && !x.log_lookup && !x.form) {
      if (!x.steps) tools.push(x);
      continue;
    }
    flushTools();
    const draft = x.layout_draft;
    if (draft)
      flow.push(
        <DraftCard
          key={x.id}
          card={draft}
          busy={busy}
          open={() => p.cardHandlers?.onDraft?.(draft.slot, draft.draft_id)}
          save={() =>
            void run(async () => {
              await p.cardHandlers?.onPress?.(t('ly.save'), {
                kind: 'card_action',
                draft_id: draft.draft_id,
              });
              await m.refresh(x.id);
            })
          }
        />,
      );
    else if (x.form)
      flow.push(
        <FormCard
          key={x.id}
          card={x.form}
          world={p.forms}
          onDone={() => void m.refresh(x.id).catch(() => {})}
        />,
      );
    else if (x.kind === 'brief') flow.push(<TaskBrief key={x.id} item={x} />);
    else if (x.kind === 'material') flow.push(<TaskMaterial key={x.id} item={x} />);
    else if (x.report)
      flow.push(
        <ReportCard
          key={x.id}
          report={x.report}
          onTicket={p.requests?.onOpenTicket}
          onSession={p.onOpenSession}
        />,
      );
    else if (task && x.question) {
      const answered = items.slice(i + 1).some((y) => y.kind === 'user');
      flow.push(
        <TaskQuestion
          key={x.id}
          item={x}
          state={
            answered
              ? 'answered'
              : task.state === 'stopped' || task.state === 'failed'
                ? 'voided'
                : task.state === 'asking'
                  ? 'live'
                  : 'answered'
          }
          busy={busy}
          onAnswer={(a) => void run(() => m.send(a))}
        />,
      );
    } else if (task?.state === 'stopped' && x === lastEnd && x.end?.reason === 'stopped')
      flow.push(<TaskStopped key={x.id} item={x} items={items.slice(0, i)} task={task} />);
    else if (x.kind === 'segment')
      flow.push(
        <div key={x.id} className="aic-div">
          {x.text}
        </div>,
      );
    else if (x.kind === 'compaction')
      flow.push(
        <button
          key={x.id}
          type="button"
          className="row g10 f12 t3 aic-compact"
          onClick={() => void m.older()}
          disabled={!d?.has_more}
        >
          <span className="grow aic-hair" />
          <HistoryIcon width={13} height={13} />
          {t('aic.compacted', { n: x.covered ?? 0 })}
          <span className="grow aic-hair" />
        </button>,
      );
    else if (x.kind === 'user')
      flow.push(
        <div
          key={x.id}
          ref={x.id === sought ? spot : undefined}
          className={`col aic-me-wrap${x.id === sought ? ' is-sought' : ''}`}
        >
          {x.refs?.map((r) => (
            <RefQuote key={refKey(r)} r={r} image={p.requests?.image} />
          ))}
          <div className="aic-me">{x.text}</div>
          {x.masked ? <span className="f12 t3">{t('request.masked')}</span> : null}
          <Remember onRemember={() => p.onRemember(x.id)} />
        </div>,
      );
    else if (x.kind === 'tool' && x.request_id && p.requests)
      flow.push(<RequestCard key={x.id} id={x.request_id} world={p.requests} />);
    else if (x.kind === 'tool' && x.taught && teach)
      flow.push(
        <TaughtCard
          key={x.id}
          item={x}
          taught={x.taught}
          world={teach}
          onAlways={
            running || busy || items.slice(i + 1).some((y) => y.kind === 'user')
              ? null
              : () => void run(() => m.send(t('teach.always')))
          }
        />,
      );
    else if (x.kind === 'tool' && x.task_session_id && p.taskOf?.(x.task_session_id)) {
      const { id, title, task: opened } = p.taskOf(x.task_session_id)!;
      flow.push(
        <TaskLine
          key={x.id}
          title={title}
          task={opened}
          onOpen={p.onOpenSession && (() => p.onOpenSession!(id))}
        />,
      );
    } else if (x.kind === 'tool')
      flow.push(<ToolLine key={x.id} item={x} undo={undoOf(x)} onOpen={p.onOpen} />);
    else if (x.kind === 'turn_end')
      flow.push(
        <TurnEnd
          key={x.id}
          item={x}
          onGoOn={
            running || busy || i < items.length - 1
              ? null
              : () => void run(() => m.send(t('aic.end.go_on')))
          }
        />,
      );
    else if (x.kind === 'assistant') {
      // 一个字没说就出错，正在重新答：先不写「没说完」
      if (running && x.aborted && !x.text && i === items.length - 1) continue;
      const e = ends.get(x.id);
      const u = e?.user ?? null;
      const v = u?.versions;
      flow.push(
        <div key={x.id} className="col g8">
          <AiLine>
            {[
              t('aic.who'),
              x.at ? shortTime(x.at, t) : null,
              v ? t('aic.version', { n: v.at }) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </AiLine>
          <div className="f14 aic-say">
            <AiText text={x.text} />
            {x.aborted ? <span className="t3"> {t('aic.aborted')}</span> : null}
          </div>
          {x.backup ? (
            <span className="row g6 f12 t3 aic-say">
              <RefreshIcon width={12} height={12} />
              {t('aic.backup')}
            </span>
          ) : null}
          {x === askedWhy ? (
            <div className="row g8 aic-ask">
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                disabled={busy}
                onClick={() => void run(() => m.send(t('teach.just_this')))}
              >
                {t('teach.just_this')}
              </button>
            </div>
          ) : null}
          {e ? (
            <div className="row g12 aic-acts">
              {v && u ? (
                <span className="row g6 f12 t2">
                  <button
                    type="button"
                    className="aic-act"
                    aria-label={t('aic.act.prev')}
                    disabled={running || v.at <= 1}
                    onClick={() => void run(() => m.selectAttempt(u.id, v.at - 1))}
                  >
                    <ChevronLeftIcon width={13} height={13} />
                  </button>
                  {v.at} / {v.of}
                  <button
                    type="button"
                    className="aic-act"
                    aria-label={t('aic.act.next')}
                    disabled={running || v.at >= v.of}
                    onClick={() => void run(() => m.selectAttempt(u.id, v.at + 1))}
                  >
                    <ChevronRightIcon width={13} height={13} />
                  </button>
                </span>
              ) : null}
              {u?.read_only ? (
                <Act
                  icon={<RefreshIcon width={13} height={13} />}
                  label={t('aic.act.regenerate')}
                  disabled={running}
                  onClick={() => void run(() => m.regenerate(u.id))}
                />
              ) : null}
              {u && !u.read_only ? null : (
                <Act
                  icon={<CopyIcon width={13} height={13} />}
                  label={t(copied === x.id ? 'aic.act.copied' : 'aic.act.copy')}
                  onClick={() =>
                    void navigator.clipboard?.writeText(x.text).then(() => setCopied(x.id))
                  }
                />
              )}
              <Act
                icon={<BranchIcon width={13} height={13} />}
                label={t('aic.act.fork')}
                onClick={() => void run(async () => p.onForked(await m.fork(e.forkAt)))}
              />
              {u && !u.read_only ? (
                <span className="f12 t3">{t('aic.act.no_regenerate')}</span>
              ) : null}
            </div>
          ) : null}
        </div>,
      );
    }
  }

  flushTools();
  settledUntil(null);
  const s = m.streaming;
  const line = lineText(m.line, t);
  const queued = [
    ...(d?.queued ?? []),
    ...m.sent
      .filter((x) => !d?.queued.some((q) => q.client_msg_id === x.client_msg_id))
      .map((x) => ({ client_msg_id: null, text: x.text, sending: true })),
  ];
  const ended = task?.state === 'stopped' || task?.state === 'failed';
  const first = !!d && !items.length && !queued.length && p.head.kind === 'main';

  const into = task?.merged;
  const [intoTicket, intoSession] = [into?.ticket_id, into?.session_id];
  const openTicket = p.requests?.onOpenTicket;
  return (
    <main className="glass panel col grow wb-main">
      {p.head.kind === 'task' ? (
        <TaskHead
          title={p.head.title}
          task={p.head.task}
          busy={busy}
          onView={p.onViewTask}
          onStop={() => void run(() => m.stop())}
          onGoOn={() => void run(() => m.send(t('aic.task.go_on_say')))}
          onInto={
            intoTicket && openTicket
              ? () => openTicket(intoTicket)
              : intoSession && p.onOpenSession
                ? () => p.onOpenSession!(intoSession)
                : undefined
          }
        />
      ) : (
        <div className="row g10 aic-head">
          {p.head.kind === 'main' ? (
            <>
              <AiOrb size={30} />
              <div className="col grow aic-head-txt">
                <span className="f16 w7">{t('aic.main')}</span>
                <span className="f12 t3 ell">
                  {items.findLast((x) => x.taught || x.request_id)?.taught
                    ? t('teach.main_sub')
                    : t('aic.main_sub', { name: p.head.me })}
                </span>
              </div>
            </>
          ) : (
            <>
              <span className="aic-ic is-lg">
                <MessageIcon width={16} height={16} />
              </span>
              <div className="col grow aic-head-txt">
                <span className="row g8">
                  <span className="f16 w7 ell">{p.head.title}</span>
                  {p.head.workItem !== null || p.head.about ? (
                    <span className="cc-tag cc-tag-n aic-tag">
                      {t(`aic.topic.${p.head.about ?? 'work_item'}`)}
                    </span>
                  ) : null}
                </span>
                <span className="f12 t3 ell">
                  {p.head.workItem !== null
                    ? t('aic.topic.work_sub', { no: p.head.workItem })
                    : p.head.about
                      ? t(`aic.topic.${p.head.about}_sub`)
                      : t(p.head.byKey ? 'aic.topic.key_sub' : 'aic.topic.sub')}
                </span>
              </div>
              {p.onOpenWorkItem ? (
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-sec"
                  onClick={p.onOpenWorkItem}
                >
                  <ExternalIcon width={13} height={13} />
                  {t('aic.topic.open_ticket')}
                </button>
              ) : null}
            </>
          )}
          {p.did && d ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              onClick={() => setListing(true)}
            >
              <HistoryIcon width={13} height={13} />
              {t('did.title')}
            </button>
          ) : null}
        </div>
      )}
      {listing && p.did && d ? (
        <DidDialog
          title={t('did.chat')}
          of={{ session_id: d.session.id }}
          calls={p.did}
          onClose={() => setListing(false)}
          onUndone={keep}
        />
      ) : null}
      <ScrollArea className="grow aic-flow-scroll" style={{ minHeight: 0 }}>
        <div className="col g12 aic-flow">
          {m.failed && !d ? <div className="f13 t3">{t('aic.failed')}</div> : null}
          {d?.has_more && items[0]?.kind !== 'compaction' ? (
            <button type="button" className="f12 aic-more" onClick={() => void m.older()}>
              {t('aic.older')}
            </button>
          ) : null}
          {first ? (
            <div className="col aic-hello">
              <AiOrb size={52} />
              <div className="aic-hello-h">{t('aic.hello')}</div>
              <div className="f13 t3">{t('aic.hello_sub')}</div>
              {p.hello}
            </div>
          ) : null}
          {flow}
          {p.result}
          {running ? (
            <div className="col g8">
              <AiLine>{t('aic.answering')}</AiLine>
              {s?.text ? (
                <div className={`f14 aic-say${s.live ? '' : ' is-stale'}`}>
                  <AiText text={s.text} />
                  {s.live ? <i className="aic-caret" /> : null}
                </div>
              ) : d?.turn?.state === 'waiting' ? (
                <span className="row g6 f12 t3 aic-say">
                  <LoaderIcon width={12} height={12} className="aic-spin" />
                  {t('aic.waiting_card')}
                </span>
              ) : (
                <Thinking asking={!!d?.turn?.asking} />
              )}
              {s && !s.live ? (
                <span className="f12 aic-warn aic-say">{t('aic.retrying')}</span>
              ) : null}
            </div>
          ) : null}
          {task?.plan === 'waiting' && !ended && p.plan ? (
            <TaskPlanCard plan={p.plan.latest} />
          ) : null}
          {d?.approvals.length ? (
            <AiLine>
              {d.approvals.length > 1
                ? t('aic.card.lines', { n: d.approvals.length })
                : t('aic.card.line')}
            </AiLine>
          ) : null}
          {d?.approvals.map((c) => (
            <div key={c.id} className="col g8">
              <AiCard
                card={c}
                onDecide={async (dec) => {
                  const out = await m.decide(c.id, dec);
                  const note = decidedNote(out, t);
                  p.onDecided?.();
                  if (!out.decided_by_name) return note;
                  setLate(note ? { turn: d?.turn?.id, note } : null);
                  return null;
                }}
              />
            </div>
          ))}
          {late && (!d?.turn || d.turn.id === late.turn) ? (
            <div className="row g8 f13 aic-held is-blue">
              <CheckIcon width={14} height={14} />
              <span className="grow">{late.note}</span>
            </div>
          ) : null}
          {line && !d?.queued.some((q) => q.client_msg_id) ? (
            <span className="row g6 f12 t3">
              <ClockIcon width={12} height={12} />
              {line}
            </span>
          ) : null}
          {queued.map((q, i) => (
            <div key={q.client_msg_id ?? `s${i}`} className="col g4 aic-queued">
              <div className="aic-me is-queued">{q.text}</div>
              {'masked' in q && q.masked ? (
                <span className="f12 t3">{t('request.masked')}</span>
              ) : null}
              <span className="row g6 f12 t3">
                <ClockIcon width={12} height={12} />
                {'sending' in q
                  ? t('aic.sending')
                  : q.client_msg_id
                    ? (line ?? t('aic.queued'))
                    : t('aic.queued_read')}
                {q.client_msg_id && !('sending' in q) ? (
                  <button
                    type="button"
                    className="f12 w6 wb-link rv-plain"
                    onClick={() => void run(() => m.withdraw(q.client_msg_id!))}
                  >
                    {t('aic.withdraw')}
                  </button>
                ) : null}
              </span>
            </div>
          ))}
          <div ref={end} />
        </div>
      </ScrollArea>
      <div className="aic-foot">
        {p.waits}
        {task?.plan && !ended ? (
          <TaskPlanBar
            waiting={task.plan === 'waiting' && !!p.plan}
            busy={busy}
            onAgree={() => void run(() => p.plan!.onAgree())}
          />
        ) : null}
        {p.suggestions?.length && !first ? (
          <div className="row g8 aic-sugs">
            {p.suggestions.map((x) => (
              <button
                key={x}
                type="button"
                className="aic-sug"
                disabled={busy}
                onClick={() => void run(() => m.send(x))}
              >
                <SparkleIcon width={12} height={12} />
                {x}
              </button>
            ))}
          </div>
        ) : null}
        {files.files.length ? (
          <div className="col g8">
            {files.files.map((x) => (
              <RequestFileRow
                key={x.id}
                file={x}
                seen
                busy={busy}
                onRetry={() => files.retry(x.id)}
                onRemove={() => files.remove(x.id)}
              />
            ))}
          </div>
        ) : null}
        {files.refused ? <div className="f12 aic-err">{files.refused}</div> : null}
        <RefChips refs={about} onDrop={(i) => setAbout((x) => x.filter((_, j) => j !== i))} />
        <div className="row g10 aic-box">
          <input
            className="f14 grow aic-input"
            value={text}
            maxLength={100_000}
            aria-label={t('aic.ph')}
            placeholder={t(
              running
                ? 'aic.ph_steer'
                : task?.plan === 'waiting'
                  ? 'aic.task.ph_plan'
                  : task?.state === 'asking'
                    ? 'aic.task.ph_asking'
                    : task?.state === 'stopped'
                      ? 'aic.task.ph_stopped'
                      : 'aic.ph',
            )}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              if (!p.onUpload || !e.clipboardData.files.length) return;
              e.preventDefault();
              files.add(e.clipboardData.files);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              submit();
            }}
          />
          {p.onUpload ? (
            <>
              <input
                ref={pick}
                type="file"
                hidden
                multiple
                accept={TICKET_FILE_TYPES.join(',')}
                onChange={(e) => {
                  files.add(e.target.files ?? []);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="wb-req-clip"
                title={t('request.files.add')}
                aria-label={t('request.files.add')}
                disabled={busy}
                onClick={() => pick.current?.click()}
              >
                <PaperclipIcon width={17} height={17} />
              </button>
            </>
          ) : null}
          {running ? (
            <>
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                disabled={!ready}
                onClick={() =>
                  void run(() => m.stopAndSend(said, refs), said).then((ok) => ok && sent())
                }
              >
                {t('aic.stop_send')}
              </button>
              <button
                type="button"
                className="aic-send is-stop"
                aria-label={t('aic.stop')}
                disabled={busy}
                onClick={() => void run(() => m.stop())}
              >
                <i />
              </button>
            </>
          ) : (
            <button
              type="button"
              className="aic-send"
              aria-label={t('aic.send')}
              disabled={!ready || !d}
              onClick={submit}
            >
              <ArrowUpIcon width={17} height={17} strokeWidth={2.4} />
            </button>
          )}
        </div>
        {error ? (
          <div className="f12 aic-err" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </main>
  );
}

// ---------- 第一次打开 ----------

function FirstOpen(p: { model: AiSessionModel; examples: AiExample[]; children?: ReactNode }) {
  const t = useT();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const send = (q: string) => {
    if (!q.trim() || busy || !p.model.detail) return;
    setBusy(true);
    setError(null);
    p.model
      .send(q.trim())
      .then(() => setText(''))
      .catch((e: unknown) => setError(errorOf(e, t)))
      .finally(() => setBusy(false));
  };
  return (
    <main className="glass panel col grow wb-main aic-first">
      <div className="col aic-first-in">
        <AiOrb size={52} />
        <div className="aic-hello-h">{t('aic.first.title')}</div>
        <div className="f13 t2 aic-first-sub">{t('aic.first.sub')}</div>
        {p.children}
        <div className="aic-first-ex">
          {p.examples.map((x) => (
            <button
              key={x.label}
              type="button"
              className="aic-ex"
              disabled={busy}
              onClick={() => {
                if (x.ask) return send(x.ask);
                setText(x.fill ?? '');
                input.current?.focus();
              }}
            >
              <span className={`cc-tag cc-tag-${KIND[x.kind]}`}>{t(`ast.kind.${x.kind}`)}</span>
              <span className="grow">{x.label}</span>
            </button>
          ))}
        </div>
        <div className="row g8 aic-first-box">
          <input
            ref={input}
            className="f13 grow aic-input"
            value={text}
            aria-label={t('aic.first.ph')}
            placeholder={t('aic.first.ph')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) send(text);
            }}
          />
          <button
            type="button"
            className="aic-first-send"
            aria-label={t('aic.send')}
            disabled={busy || !text.trim()}
            onClick={() => send(text)}
          >
            <ArrowUpIcon width={14} height={14} strokeWidth={2.4} />
          </button>
        </div>
        {error ? (
          <div className="f12 aic-err" role="alert">
            {error}
          </div>
        ) : null}
        <div className="f12 t3 aic-first-note">{t('aic.first.note')}</div>
      </div>
    </main>
  );
}

// ---------- 右栏 ----------

export function AiRules(p: { rules: AiConstraint[]; calls: AiCalls; onChanged: () => void }) {
  const t = useT();
  return (
    <div className="card aic-mini">
      <div className="wb-mini">{t('aic.rule.title')}</div>
      {p.rules.length ? (
        p.rules.map((c) => (
          <ConstraintRow key={c.id} c={c} calls={p.calls} onChanged={p.onChanged} />
        ))
      ) : (
        <div className="f12 t3">{t('aic.rule.none')}</div>
      )}
      <div className="f12 t3 aic-rule-foot">{t('aic.rule.foot')}</div>
    </div>
  );
}

function Decisions(p: {
  sessions: AiSessionSummary[];
  tickets: TicketSummary[];
  reports: RequestView[];
  releases: ReleaseList | null;
  onReport: (id: string) => void;
  onSession: (id: string) => void;
  onTicket: (id: string, at?: 'release') => void;
}) {
  const t = useT();
  const list = decisionsOf(p.sessions, p.tickets, t, p.reports, p.releases);
  const ICON = {
    card: { c: 'is-blue', i: <ShieldCheckIcon width={15} height={15} /> },
    review: { c: 'is-blue', i: <ReviewIcon width={15} height={15} /> },
    release: { c: 'is-blue', i: <RocketIcon width={15} height={15} /> },
    asking: { c: 'is-orange', i: <HelpIcon width={15} height={15} /> },
    place: { c: 'is-orange', i: <SearchIcon width={15} height={15} /> },
    attach: { c: 'is-orange', i: <BranchIcon width={13} height={13} /> },
  } as const;
  return (
    <div className="card aic-mini">
      <div className="wb-mini row g6">
        {t('aic.decide.title')}
        {list.length ? <span className="cc-tag cc-tag-b aic-count">{list.length}</span> : null}
      </div>
      {list.length ? (
        list.map((x, i) => (
          <div key={x.key} className={`row g10 aic-dec${i ? ' is-sep' : ''}`}>
            <span className={`aic-dec-ic ${ICON[x.kind].c}`}>{ICON[x.kind].i}</span>
            <span className="col grow aic-row-txt">
              <span className="f13 w6 ell">{x.title}</span>
              <span className="f12 t3 ell">{x.sub}</span>
            </span>
            <button
              type="button"
              className={`aic-go${x.kind === 'review' || x.kind === 'release' ? '' : ' is-sec'}`}
              onClick={() =>
                x.kind === 'card'
                  ? p.onSession(x.target)
                  : x.kind === 'place' || x.kind === 'attach'
                    ? p.onReport(x.target)
                    : p.onTicket(x.target, x.kind === 'release' ? 'release' : undefined)
              }
            >
              {t(`aic.decide.go.${x.kind}`)}
            </button>
          </div>
        ))
      ) : (
        <div className="f12 t3">{t('aic.decide.none')}</div>
      )}
    </div>
  );
}

/** 话题右栏「等你决定」：这个话题等人答的卡 */
function TopicDecisions({ cards }: { cards: AiApprovalCard[] }) {
  const t = useT();
  return (
    <div className="card aic-mini">
      <div className="wb-mini row g6">
        {t('aic.decide.title')}
        <span className="cc-tag cc-tag-b aic-count">{cards.length}</span>
      </div>
      {cards.map((c, i) => (
        <div key={c.id} className={`row g10 aic-dec${i ? ' is-sep' : ''}`}>
          <span className={`aic-dec-ic ${AI_TIER_ICON[c.tier].c}`}>{AI_TIER_ICON[c.tier].i}</span>
          <span className="col grow aic-row-txt">
            <span className="f13 w6 ell">{c.description}</span>
            <span className="f12 t3 ell">{cardSub(t, c)}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

/** 右栏「引用过的内容」：这个话题里问的时候带过的东西 */
function RefsUsed({ refs }: { refs: AiRef[] }) {
  const t = useT();
  return (
    <div className="card aic-mini">
      <div className="wb-mini">{t('ai.ref.used')}</div>
      {refs.map((r, i) => (
        <div key={refKey(r)} className={`row g8 f13 aic-used${i ? ' is-sep' : ''}`}>
          <RefIcon r={r} />
          <span className="grow ell">{refPlace(r, t)}</span>
          {r.round_no ? (
            <span className="f12 t3">{t('ai.ref.round', { n: r.round_no })}</span>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function WorkItemCard(p: { ticket: TicketSummary; onOpen: () => void }) {
  const t = useT();
  const x = p.ticket;
  return (
    <div className="card aic-mini">
      <div className="wb-mini row g6">
        <span className="grow">{t('aic.source.title')}</span>
        <button type="button" className="f12 wb-link rv-plain" onClick={p.onOpen}>
          {t('aic.source.open')}
        </button>
      </div>
      <div className="row g10">
        <span className="aic-dec-ic is-teal">
          <MessageIcon width={15} height={15} />
        </span>
        <span className="col grow aic-row-txt">
          <span className="f13 w6 ell">
            {ticketNo(x)} {x.title}
          </span>
          <span className="f12 t3 ell">
            {t(
              x.status === 'in_review' && !x.is_assignee
                ? 'wb.status.in_review_other'
                : `wb.status.${x.status}`,
              { round: x.current_round },
            )}
          </span>
        </span>
      </div>
    </div>
  );
}

// ---------- 整页 ----------

/** 一行进度要的：任务会话的标题和做到哪了 */
const lineOf = (s: AiSessionSummary | undefined) =>
  s?.task ? { id: s.id, title: s.title ?? '', task: s.task } : null;

export function AiColleaguePage(p: {
  onDraft?: (slot: UiSlot, id: string) => void;
  team?: ReactNode;
  initialText?: string;
  initialRefs?: AiRef[];
  calls: AiCalls;
  live: AiLive;
  me: string;
  myId: string;
  tickets: TicketSummary[];
  /** 发布列表，「等你决定」里列审核之后轮到我的 */
  releases: ReleaseList | null;
  /** names of the places tickets are collected from (第一次打开的例句) */
  sources: string[];
  /** 打开这个会话（换工作项话题时从工单页带过来） */
  open?: string | null;
  /** 停在这个会话的这一句上（操作记录「去看这句话」） */
  openAt?: number | null;
  /** at：直接打开「发布」标签，审核之后轮到我的那一步在那里做 */
  onOpenTicket: (id: string, at?: 'release') => void;
  /** 到这张单上写打回的意见 */
  onFill: Fill;
  /** 答了卡：工单列表重读 */
  onChanged: () => void;
  /** 「看被拦记录 ›」：设置 → 全局 AI 的被拦记录 */
  onBlocked?: () => void;
  /** 结果卡上「看工单 ›」这类站内地址：回到工单列表 */
  onTickets?: () => void;
  /** 打开正在整理的那份 Skill */
  onOpenSkill?: (id: string) => void;
  /** 主动检查卡链接「去发布列表」 */
  onReleases?: () => void;
  /** 打开一个页面。`from`：AI 答完自己打开的，是在哪个会话里要的 */
  onOpen: (at: AiOpen, from?: string) => void;
  /** 主动检查右栏与卡链接跳转设置子页（免打扰 / 执行器 / 来源采集） */
  onOpenSettings?: (section: 'notify' | 'executors' | 'sources') => void;
  /** 桌面端：这台电脑，可以登记成本机（AC5-4b）；网页版不传 */
  thisComputer?: ThisComputer;
  requests: RequestWorld;
  forms?: FormWorld;
  onUpload: UploadFile;
  /** 我说的、等我说一句代码在哪的 */
  reports: RequestView[];
  onOpenReport: (id: string) => void;
}) {
  const t = useT();
  const list = useAiSessions(p.calls);
  const [picked, setPicked] = useState<string | null>(p.open ?? null);
  const main = list.items?.find((s) => s.kind === 'main') ?? null;
  const { reload } = list;
  // 定时：会话列表重读时跟着重读（刚在主对话里答了建定时的卡）
  const rt = useAiRoutines(p.calls, list.items);
  const results = useAiRoutineResults(p.calls, rt.read);
  const offers = useAiOffers(p.calls, list.items, picked === REMEMBERED);
  useEffect(() => {
    if (p.open) setPicked(p.open);
  }, [p.open]);
  // 通知点进来带的是定时的编号或 FEED：打开对应视图
  const onRemembered = picked === REMEMBERED;
  const onFeed = picked === FEED;
  const book = useRemembered(p.calls);
  const feed = useAiFeed(p.calls);
  // 会话列表重读（刚答完一轮，或收到 feed_updated / routine_updated）时同步重读
  useMoved(() => {
    void book.reload().catch(() => {});
    void feed.reload().catch(() => {});
  }, list.items);
  const id =
    onRemembered || onFeed
      ? (main?.id ?? null)
      : (rt.items.find((r) => r.id === picked)?.session_id ?? picked ?? main?.id ?? null);
  const model = useAiSession(p.calls, p.live, id, reload, (at) => p.onOpen(at, id ?? undefined));
  const routine =
    onRemembered || onFeed ? null : (rt.items.find((r) => r.session_id === id) ?? null);
  /** 主对话里最近说的那件事 */
  const lastDone = model.detail?.items.findLast((x) => x.request_id || x.taught);
  const lastRequest = lastDone?.request_id;
  const lastTaught = lastDone?.taught;
  const [taughtToday, setTaughtToday] = useState(0);
  useEffect(() => {
    const now = model.detail;
    if (now?.session.kind !== 'main') return;
    const today = new Date().toDateString();
    setTaughtToday(
      now.items.filter(
        (x) =>
          (x.taught?.lesson?.state === 'active' || x.taught?.lesson?.state === 'pending') &&
          x.at &&
          new Date(x.at).toDateString() === today,
      ).length,
    );
  }, [model.detail]);
  const toRemembered = () => {
    setPicked(REMEMBERED);
    void book.reload().catch(() => {});
  };
  /** 结果卡上点了什么：单号打开那张单，站内地址跳到对应模块，外面的地址用浏览器开；按钮登记过的直接做，别的用 ask 发给 AI */
  const cards = (ask?: (text: string, ref: AiRef) => Promise<void>): AiCardHandlers => ({
    onDraft: (slot, id) => {
      const key = UI_SLOTS.find((x) => x === slot);
      if (key) p.onDraft?.(key, id);
    },
    onRef: (ref) => {
      const at = ref.indexOf(':');
      if (ref.slice(0, at) !== 'ticket') return;
      const no = ref.slice(at + 1).toLowerCase();
      const hit = p.tickets.find((x) => x.no.toLowerCase() === no);
      if (hit) p.onOpenTicket(hit.id);
      else p.onTickets?.();
    },
    onLink: (href) => {
      if (/^https?:\/\//.test(href)) window.open(href, '_blank', 'noopener');
      else if (href.startsWith('/tickets')) p.onTickets?.();
      else if (href.startsWith('/releases')) p.onReleases?.();
      else if (href.startsWith('/settings/runners')) p.onOpenSettings?.('executors');
      else if (href.startsWith('/settings/sources')) p.onOpenSettings?.('sources');
      else if (href.startsWith('/settings/notify')) p.onOpenSettings?.('notify');
    },
    ...(ask
      ? {
          onPress: (text, ref) =>
            pressCard(p.calls, ref, { fill: p.onFill, ask: () => ask(text, ref) }).then((done) => {
              if (done) p.onChanged();
              return done;
            }),
        }
      : {}),
  });
  const [routineDetail, setRoutineDetail] = useState<AiRoutineDetail | null>(null);
  const routineKey = `${routine?.id}:${routine?.status}:${routine?.last_run?.outcome}:${model.detail?.items.length}`;
  useEffect(() => {
    if (!routine) return;
    let live = true;
    p.calls.routine(routine.id).then(
      (r) => live && setRoutineDetail(r),
      () => {},
    );
    // 打开看了：没人看的次数清零，并刷新动态未读数
    if (routine.unseen_runs) {
      void p.calls
        .routineSeen(routine.id)
        .then(() => Promise.all([rt.reload(), feed.reload()]))
        .catch(() => {});
    }
    return () => {
      live = false;
    };
  }, [p.calls, routineKey]);
  const summary = list.items?.find((s) => s.id === id) ?? model.detail?.session ?? null;
  const byId = useMemo(() => new Map(p.tickets.map((x) => [x.id, x])), [p.tickets]);
  const workItemOf = useCallback(
    (s: AiSessionSummary) => {
      const x = s.work_item_id ? byId.get(s.work_item_id) : undefined;
      return x ? ticketNo(x) : null;
    },
    [byId],
  );

  const [rules, setRules] = useState<AiConstraint[]>([]);
  const loadRules = useCallback(() => {
    if (!id) return;
    p.calls.constraints(id).then(
      (r) => setRules(r.items),
      () => {},
    );
  }, [p.calls, id]);
  useEffect(() => {
    setRules([]);
    loadRules();
  }, [loadRules]);

  // 右栏「这个话题今天」「处理过的卡」：换话题、卡变了、回合变了时重读
  const [guard, setGuard] = useState<AiSessionGuard | null>(null);
  const d = model.detail;
  const loadedHere = d?.session.id === id;
  const guardKey = loadedHere
    ? `${id}:${d.approvals.map((c) => c.id).join()}:${d.turn?.state}:${d.items.length}`
    : null;
  const guardOf = useRef(id);
  guardOf.current = id;
  const readGuard = useMemo(
    () =>
      newestRead(
        async () => {
          if (!id) return null;
          const midnight = new Date();
          midnight.setHours(0, 0, 0, 0);
          return p.calls.guard(id, midnight.toISOString()).catch(() => null);
        },
        (g: AiSessionGuard | null) => {
          if (guardOf.current === id) setGuard(g);
        },
      ),
    [p.calls, id],
  );
  useEffect(() => void readGuard(), [readGuard]);
  useMoved(readGuard, guardKey);
  // 说一句也能加要求、撤回要求
  useMoved(loadRules, guardKey);
  const g = guard;
  const counted = !!g && Object.values(g.today).some((n) => n > 0);

  const first =
    !p.initialText &&
    !p.initialRefs &&
    !!list.items &&
    list.items.length === 1 &&
    !rt.items.length &&
    !offers.items.length &&
    !!model.detail &&
    model.detail.session.kind === 'main' &&
    !model.detail.items.length &&
    !model.detail.queued.length &&
    !model.detail.turn &&
    !model.sent.length;

  const newTopic = async () => {
    const s = await p.calls.create({});
    await reload();
    setPicked(s.id);
  };
  const workTicket = summary?.work_item_id ? byId.get(summary.work_item_id) : undefined;
  // 任务的状态和步骤随回合变：每回一条、回合起停都重读一次任务详情，页头和右栏用新读到的
  const [agreed, setAgreed] = useState(0);
  const task = useAiTask(
    p.calls,
    summary?.kind === 'task' ? id : null,
    loadedHere ? `${d.items.length}:${d.turn?.state}:${agreed}` : null,
  );
  const taskNow = task?.task ?? summary?.task ?? null;
  useEffect(() => {
    // 左栏的圆点和副标题跟着变
    if (task && summary?.task && task.task.state !== summary.task.state) void reload();
  }, [task, summary?.task, reload]);
  const head: AiConversationProps['head'] =
    !summary || summary.kind === 'main'
      ? { kind: 'main', me: p.me }
      : summary.kind === 'task' && taskNow
        ? { kind: 'task', title: summary.title ?? t('aic.topic.untitled'), task: taskNow }
        : {
            kind: 'topic',
            title: summary.title ?? t('aic.topic.untitled'),
            workItem: summary.work_item_id ? (workItemOf(summary) ?? '') : null,
            about: summary.about?.kind === 'request' ? null : (summary.about?.kind ?? null),
            byKey: summary.by_key ?? false,
          };
  const used = model.detail && head.kind === 'topic' ? refsUsed(model.detail.items) : [];
  const here = useThisComputer(p.thisComputer);
  const pc = useMyComputer(p.calls, here ? `${here.state}:${here.mode}` : null);
  const [registering, setRegistering] = useState(false);
  /** 画面窗开着：一打开就接手的是 true */
  const [viewing, setViewing] = useState<boolean | null>(null);
  const running = !!d?.turn;
  /** 看画面的是哪台：任务看它自己的电脑，别的会话看我的电脑 */
  const shown = head.kind === 'task' ? (task?.computer ?? null) : pc;

  return (
    <>
      <AiSessionsColumn
        sessions={list.items}
        selected={onFeed ? FEED : onRemembered ? REMEMBERED : id}
        first={first}
        workItemOf={workItemOf}
        routines={rt.items}
        feed={feed}
        book={book}
        taughtToday={taughtToday}
        onSelect={(x) => {
          setPicked(x);
          if (x === REMEMBERED) void book.reload().catch(() => {});
          if (x === FEED) void feed.reload().catch(() => {});
        }}
        onNew={() => void newTopic()}
      />
      {onFeed ? (
        <>
          <AiFeedMain
            book={feed}
            calls={p.calls}
            h={cards()}
            onOpenRoutine={(scheduleId) => setPicked(scheduleId)}
            onReadChanged={() => void rt.reload().catch(() => {})}
          />
          <aside className="glass panel col wb-rail aic-rail" style={{ padding: 0 }}>
            <ScrollArea style={{ flex: 1, minHeight: 0 }}>
              <div className="col g12" style={{ padding: '16px 14px' }}>
                <AiFeedRail
                  book={feed}
                  calls={p.calls}
                  onOpenNotify={p.onOpenSettings ? () => p.onOpenSettings!('notify') : undefined}
                />
              </div>
            </ScrollArea>
          </aside>
        </>
      ) : onRemembered ? (
        <RememberedMain book={book} calls={p.calls} me={p.myId} onOpenTicket={p.onOpenTicket} />
      ) : routine ? (
        <>
          <AiRoutineMain
            key={routine.id}
            routine={routine}
            detail={routineDetail?.id === routine.id ? routineDetail : null}
            model={model}
            onStatus={async (status) => {
              await p.calls.setRoutine(routine.id, status);
              await rt.reload();
            }}
            onDelete={async () => {
              await p.calls.deleteRoutine(routine.id);
              setPicked(null);
              await rt.reload();
            }}
            onMain={() => setPicked(null)}
            h={cards(async (text, ref) => {
              if (!main) return;
              // 定时页上点的按钮也发进主对话，按点的人走正常的调工具流程；要确认的卡在主对话里出
              await p.calls.command({
                type: 'send',
                session_id: main.id,
                mode: 'auto',
                text,
                refs: [ref],
                client_msg_id: crypto.randomUUID(),
              });
              setPicked(null);
            })}
          />
          <aside className="glass panel col g12 wb-rail aic-rail">
            <AiRoutineRail routine={routine} />
          </aside>
        </>
      ) : first ? (
        <FirstOpen model={model} examples={examplesOf(p.tickets, p.sources, t)}>
          <TeamTaught n={book.list?.taught} onOpen={toRemembered} />
        </FirstOpen>
      ) : (
        <AiConversation
          key={id ?? ''}
          model={model}
          head={head}
          onOpenWorkItem={workTicket ? () => p.onOpenTicket(workTicket.id) : undefined}
          onViewTask={task?.computer ? () => setViewing(false) : undefined}
          suggestions={head.kind === 'main' ? suggestionsOf(t) : undefined}
          waits={
            id && head.kind !== 'task' ? (
              <AiWaits calls={p.calls} sessionId={id} turn={model.detail?.turn?.id} />
            ) : undefined
          }
          hello={<TeamTaught n={book.list?.taught} onOpen={toRemembered} />}
          did={p.calls}
          onOpen={p.onOpen}
          onUndone={() => {
            void reload();
            loadRules();
            p.onChanged();
          }}
          onForked={(next) => {
            void reload();
            setPicked(next);
          }}
          onOpenSession={setPicked}
          taskOf={(sid) => lineOf((list.items ?? []).find((s) => s.id === sid))}
          onRemember={async (entryId) => {
            if (!id) return;
            await p.calls.remember({ session_id: id, entry_id: entryId, scope: 'session' });
            loadRules();
          }}
          onDecided={() => {
            void reload();
            p.onChanged();
          }}
          settled={g?.settled}
          results={head.kind === 'main' ? results : undefined}
          offers={
            head.kind === 'main'
              ? {
                  calls: p.calls,
                  items: offers.items,
                  onDone: (o) => {
                    offers.keep(o);
                    // 整理成 Skill 开了一个新话题
                    void reload();
                    p.onChanged();
                    void book.reload().catch(() => {});
                  },
                  onGone: () => void offers.reload(),
                  onRemembered: toRemembered,
                  onOpenSkill: p.onOpenSkill,
                }
              : undefined
          }
          initialText={head.kind === 'main' ? p.initialText : undefined}
          initialRefs={head.kind === 'main' ? p.initialRefs : undefined}
          cardHandlers={cards((text, ref) => model.send(text, [ref]))}
          forms={p.forms}
          seek={id === p.open ? p.openAt : null}
          result={
            head.kind === 'task' && task?.result ? (
              <TaskResultCard
                result={task.result}
                bug={!!task.brief?.work_item && checksOf(task.brief.work_item.kind) === 'repro'}
                onOpenTicket={p.onOpenTicket}
              />
            ) : undefined
          }
          plan={
            id && task?.plan
              ? {
                  latest: task.plan,
                  onAgree: async () => {
                    await p.calls.agreePlan(id, task.plan!.version);
                    setAgreed((n) => n + 1);
                    void reload();
                    p.onChanged();
                  },
                }
              : undefined
          }
          taskResult={task?.result ?? null}
          requests={{
            ...p.requests,
            taskOf: (ticketId) =>
              lineOf(
                (list.items ?? []).find(
                  (s) => s.task?.work_item_id === ticketId && s.task.steps.length > 0,
                ),
              ),
            onOpenTask: setPicked,
          }}
          teach={{
            calls: p.calls,
            onRemembered: toRemembered,
            onChanged: async () => {
              p.onChanged();
              await book.reload();
            },
          }}
          onUpload={head.kind === 'main' ? p.onUpload : undefined}
        />
      )}
      {routine || onRemembered || onFeed ? null : (
        <aside className="glass panel col wb-rail aic-rail" style={{ padding: 0 }}>
          <ScrollArea style={{ flex: 1, minHeight: 0 }}>
            <div className="col g12" style={{ padding: '16px 14px' }}>
              {head.kind === 'main' ? p.team : null}
              {head.kind === 'task' ? (
                task ? (
                  <TaskRail
                    detail={task}
                    ticket={workTicket}
                    onOpenTicket={p.onOpenTicket}
                    onOpenSession={setPicked}
                  />
                ) : null
              ) : head.kind === 'main' ? (
                <>
                  {lastRequest ? <RequestRail id={lastRequest} world={p.requests} /> : null}
                  {lastTaught ? (
                    <TeachRail
                      taught={lastTaught}
                      list={book.q ? null : book.list}
                      onRemembered={toRemembered}
                    />
                  ) : null}
                  <Decisions
                    sessions={list.items ?? []}
                    tickets={p.tickets}
                    reports={p.reports}
                    releases={p.releases}
                    onReport={p.onOpenReport}
                    onSession={setPicked}
                    onTicket={p.onOpenTicket}
                  />
                </>
              ) : d?.approvals.length ? (
                <TopicDecisions cards={d.approvals} />
              ) : null}
              {head.kind === 'task' ? null : head.kind === 'topic' && workTicket ? (
                <WorkItemCard ticket={workTicket} onOpen={() => p.onOpenTicket(workTicket.id)} />
              ) : null}
              {head.kind === 'task' ? null : (
                <>
                  {g && counted ? <AiGuardToday guard={g} onBlocked={p.onBlocked} /> : null}
                  {g?.settled.length ? <AiSettledCards items={g.settled} /> : null}
                  <AiRules rules={rules} calls={p.calls} onChanged={loadRules} />
                  {used.length ? <RefsUsed refs={used} /> : null}
                  <MyComputerCard
                    pc={pc}
                    aiUsing={running}
                    onView={setViewing}
                    here={
                      p.thisComputer && here
                        ? {
                            platform: p.thisComputer.platform,
                            status: here,
                            onOpen: () => setRegistering(true),
                          }
                        : undefined
                    }
                  />
                </>
              )}
            </div>
          </ScrollArea>
        </aside>
      )}
      {shown && viewing !== null ? (
        <ComputerViewDialog
          calls={p.calls}
          pc={shown}
          takeOver={viewing}
          items={d?.items ?? []}
          running={running}
          onSay={(text) => model.send(text)}
          onStop={() => model.stop()}
          onClose={() => setViewing(null)}
        />
      ) : null}
      {registering && p.thisComputer && here ? (
        <RegisterComputerDialog
          tc={p.thisComputer}
          calls={p.calls}
          status={here}
          pc={pc}
          onClose={() => setRegistering(false)}
        />
      ) : null}
    </>
  );
}
