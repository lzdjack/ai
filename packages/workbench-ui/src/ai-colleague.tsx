import { DraftCard } from './ai-cards.tsx';
import { FormCard, type FormWorld } from './ai-form.tsx';
import { TICKET_FILE_TYPES } from '@cloudcraft/core-protocol';
// 和 AI 同事的一段对话（docs/10 §17.16 第 28 条；01 §10.28）：全局 AI、项目、任务、话题都用它。会话的读写都在 ai-data.ts，这里只管怎么
// 显示。
import type {
  AiApprovalCard,
  AiRoutineResultItem,
  AiConstraint,
  AiSettledCard,
  AiHandoff,
  AiItem,
  AiReportItem,
  AiOpen,
  AiRef,
  AiTaskResult,
  AiTaskPlan,
  AiTaskSummary,
  DidItem,
  TicketSummary,
  UndoState,
} from '@cloudcraft/core-protocol';
import {
  ArrowUpIcon,
  Button,
  CheckIcon,
  CloseIcon,
  EyeIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  ExternalIcon,
  HistoryIcon,
  LoaderIcon,
  MessageIcon,
  PaperclipIcon,
  RefreshIcon,
  MoreIcon,
  ScrollArea,
  SparkleIcon,
  WarnIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { DidDialog, type DidCalls } from './did-list.tsx';
import { AiText } from './ai-text.tsx';
import { RequestFileRow, useRequestFiles, type UploadFile } from './ticket-files.tsx';
import { RequestCard, type RequestWorld } from './request-view.tsx';
import { AiRefused, changeFate, type AiCalls, type AiSessionModel, lineText } from './ai-data.ts';
import { answerEnds, ticketNo } from './ai-colleague-map.ts';
import {
  AiCard,
  AiSettledRow,
  cardSub,
  decidedNote,
  toolLabel,
  tOr,
  AI_TIER_ICON,
} from './ai-cards.tsx';
import { Waiting } from './work-list.tsx';
import { LogLookupCard } from './log-lookups.tsx';
import { failedText, RefChips, RefIcon, RefQuote, refKey, refPlace } from './ai-refs.tsx';
import {
  TaskActs,
  TaskBrief,
  ReportCard,
  progressOf,
  reportWords,
  TaskMaterial,
  TaskDid,
  TaskHead,
  TaskPlanBar,
  TaskPlanCard,
  TaskQuestion,
  TaskStopped,
  taskSub,
} from './ai-task.tsx';
import { OfferBlock, type OfferWorld } from './ai-offers.tsx';
import { AiRoutineResultBlock, type AiCardHandlers } from './ai-routine.tsx';
import { onlyThisOne, TaughtCard, type TeachWorld } from './ai-teach.tsx';
import { ConstraintRow } from './ai-memory.tsx';

export function AiOrb({ size }: { size: number }) {
  return (
    <span className="aic-orb" style={{ width: size, height: size }}>
      <SparkleIcon width={Math.round(size * 0.46)} height={Math.round(size * 0.46)} />
    </span>
  );
}

export const errorOf = (e: unknown, t: Translate) =>
  e instanceof AiRefused
    ? tOr(t, `aic.refused.${e.reason}`, 'aic.refused.other')
    : t('aic.refused.other');

// ---------- 中间：一条条 ----------

/** AI 这边的一条：左边留着头像的位置，一串里只有第一条有头像和名字 */
export function Said(p: {
  first: boolean;
  sought?: boolean;
  spot?: RefObject<HTMLDivElement | null> | null;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <div
      ref={p.spot ?? undefined}
      className={`aic-aim${p.first ? ' is-first' : ''}${p.sought ? ' is-sought' : ''}`}
    >
      {p.first ? <AiOrb size={28} /> : <span />}
      <div className="col g8 aic-aim-in">
        {p.first ? <span className="aic-by">{t('aic.who')}</span> : null}
        {p.children}
      </div>
    </div>
  );
}

/** 一件任务的那一行：名字和到哪了，点了去看它 */
function WorkLineRow(p: { title: string; now: string | null; onOpen?: (() => void) | undefined }) {
  return (
    <button type="button" className="aic-ln" disabled={!p.onOpen} onClick={p.onOpen}>
      <i />
      <b className="ell">{p.title}</b>
      {p.now ? <em className="ell">{p.now}</em> : null}
    </button>
  );
}

/** 交给别的项目了（docs/10 §17.16 第 12 条）：交给谁，那边因为这句话开了哪几件；还没开出来就写「在那边说着」 */
function HandoffLines(p: {
  to: AiHandoff;
  lineOf?: ((x: AiReportItem) => string | null) | undefined;
  onGo?: ((x?: AiReportItem) => void) | undefined;
}) {
  const t = useT();
  const { to } = p;
  return (
    <div className="col">
      <div className="aic-say">{t('handoff.to', { project: to.project.name })}</div>
      {to.items.map((x) => (
        <WorkLineRow
          key={`${x.ref.type}${x.ref.id}`}
          title={x.title}
          now={p.lineOf?.(x) ?? reportWords(x, t)}
          onOpen={p.onGo && (() => p.onGo!(x))}
        />
      ))}
      {to.items.length ? null : (
        <WorkLineRow
          title={to.project.name}
          now={t('handoff.talking')}
          onOpen={p.onGo && (() => p.onGo!())}
        />
      )}
    </div>
  );
}

/** 交过去的事到了要看、要答的时候：一句话和一个去那边的按钮 */
function BriefReport(p: {
  items: AiReportItem[];
  project: string;
  onGo: (x: AiReportItem) => void;
}) {
  const t = useT();
  return (
    <div className="col g8">
      {p.items.map((x) => {
        const asks = x.state === 'asking' || x.state === 'stuck';
        return (
          <div key={`${x.ref.type}${x.ref.id}`} className="col g4">
            <div className="aic-say">
              {asks || x.state === 'ready'
                ? t(asks ? 'handoff.asking' : 'handoff.ready', { project: p.project })
                : t('gl.report', { project: p.project, title: x.title, now: reportWords(x, t) })}
            </div>
            {asks || x.state === 'ready' ? <div className="f13 t3">{x.title}</div> : null}
            <div>
              <button
                type="button"
                className={`cc-btn cc-btn-sm cc-btn-${asks ? 'pri' : 'sec'}`}
                onClick={() => p.onGo(x)}
              >
                {t('handoff.go', { project: p.project })}
              </button>
            </div>
          </div>
        );
      })}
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

export function Thinking({ asking }: { asking: boolean }) {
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
  /** 全局 AI、一个项目的对话、话题、任务 */
  head:
    | { kind: 'main' }
    | { kind: 'project'; name: string }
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
  /** 对话头最左边（返回）和最右边（动态） */
  left?: ReactNode;
  right?: ReactNode;
  /** 放在任务页里：只要对话本身，头、输入框、按钮都是任务页的（docs/10 §17.16 第 33 条）。步骤和拆出来的几件写在它下面 */
  bare?: { below?: ReactNode } | undefined;
  /** 一句话都还没说过时 */
  empty?: ReactNode;
  /** 输入框上面：这段对话在等什么 */
  waits?: ReactNode;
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
  /** 停在哪一句上；换了一个就再找一次 */
  seek?: Seek | null | undefined;
  /** 回到上次离开时滚到的地方 */
  resume?: boolean;
  /** 交过去的事现在到哪了：列表里的第二行，读不到就照回报写 */
  lineOf?: (x: AiReportItem) => string | null;
  /** 去那个项目；带上哪一件就打开它 */
  onProject?: (projectId: string, x?: AiReportItem) => void;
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

/** id：记录里的这一句（操作记录「去看这句话」）；of：说起这一件的最后一句 */
export type Seek = { id: number } | { of: (x: AiItem) => boolean };
/** 找说起它的那句，最多往前翻几页 */
const SEEK_PAGES = 5;
/** 离开时离最下面多远，按会话记 */
const spots = new Map<string, number>();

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
  const seeking = useRef<{ to: Seek; pages: number } | null>(null);
  const [sought, setSought] = useState<number | null>(null);
  const spot = useRef<HTMLDivElement>(null);
  const resume = useRef(!!p.resume);
  const aim = useRef<Seek | null | undefined>(null);
  useEffect(() => {
    if (p.seek && aim.current !== p.seek) {
      seeking.current = { to: p.seek, pages: SEEK_PAGES };
      resume.current = false;
      setSought(null);
    } else if (aim.current && !p.seek) setSought(null);
    aim.current = p.seek;
    const now = seeking.current;
    if (!now || !d) return;
    const { to } = now;
    const hit = items.findLast((x) => ('id' in to ? x.id === to.id : to.of(x)));
    const older = d.has_more && !!items[0] && ('id' in to ? items[0].id > to.id : now.pages-- > 0);
    if (hit) {
      seeking.current = null;
      setSought(hit.id);
    } else if (older) void m.older().catch(() => {});
    else {
      seeking.current = null;
      end.current?.scrollIntoView({ block: 'end' });
    }
  }, [d, p.seek]);
  // void：新版浏览器里它返回 Promise，React 会当成清理函数去调
  useEffect(() => void spot.current?.scrollIntoView({ block: 'center' }), [sought]);
  const sid = d?.session.id;
  useLayoutEffect(() => {
    if (!sid) return;
    const box = end.current?.closest('.scroll-viewport');
    return () => void (box && spots.set(sid, box.scrollHeight - box.scrollTop));
  }, [sid]);
  useEffect(() => {
    if (!d || seeking.current || sought !== null) return;
    const from = resume.current ? spots.get(d.session.id) : undefined;
    resume.current = false;
    const box = end.current?.closest('.scroll-viewport');
    if (from !== undefined && box) box.scrollTop = box.scrollHeight - from;
    else end.current?.scrollIntoView({ block: 'end' });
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
    setSought(null);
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

  // who：me 是自己说的、对话里的分隔；ai 左边留着头像的位置，一串里只有第一条有头像和名字
  const flow: { who: 'ai' | 'me'; at?: number | undefined; node: ReactNode }[] = [];
  let here: number | undefined;
  const put = (node: ReactNode) => flow.push({ who: 'ai', at: here, node });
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
      node: () => <OfferBlock key={`o${o.id}${o.at}`} o={o} world={p.offers!} who={null} />,
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const settledUntil = (at: string | null) => {
    while (later.length && (at === null || later[0]!.at <= at)) put(later.shift()!.node());
  };
  const task = p.head.kind === 'task' ? p.head.task : null;
  // 任务里连在一起的工具调用收成一块（看了几个文件、改了几个文件、跑了几条命令）；报步骤的不单列，看步骤条
  let tools: AiItem[] = [];
  const flushTools = () => {
    if (!tools.length) return;
    const xs = tools;
    tools = [];
    put(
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
    here = undefined;
    if (x.at) settledUntil(new Date(x.at).toISOString());
    // 搜日志各占一行，不收进去
    if (task && x.kind === 'tool' && !x.question && !x.log_lookup && !x.form) {
      if (!x.steps) tools.push(x);
      continue;
    }
    flushTools();
    here = x.id;
    const draft = x.layout_draft;
    if (draft)
      put(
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
      put(
        <FormCard
          key={x.id}
          card={x.form}
          world={p.forms}
          onDone={() => void m.refresh(x.id).catch(() => {})}
        />,
      );
    else if (x.kind === 'brief') put(<TaskBrief key={x.id} item={x} />);
    else if (x.kind === 'material') put(<TaskMaterial key={x.id} item={x} />);
    else if (x.report?.brief && x.report.project && p.onProject) {
      const { items: of, project } = x.report;
      put(
        <BriefReport
          key={x.id}
          items={of}
          project={project.name}
          onGo={(y) => p.onProject!(project.id, y)}
        />,
      );
    } else if (x.report)
      put(
        <ReportCard
          key={x.id}
          report={x.report}
          onTicket={p.requests?.onOpenTicket}
          onSession={p.onOpenSession}
        />,
      );
    else if (task && x.question) {
      const answered = items.slice(i + 1).some((y) => y.kind === 'user');
      put(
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
      put(<TaskStopped key={x.id} item={x} items={items.slice(0, i)} task={task} />);
    else if (x.kind === 'segment')
      flow.push({
        who: 'me',
        node: (
          <div key={x.id} className="aic-div">
            {x.text}
          </div>
        ),
      });
    else if (x.kind === 'compaction')
      flow.push({
        who: 'me',
        node: (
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
          </button>
        ),
      });
    else if (x.kind === 'user')
      flow.push({
        who: 'me',
        at: x.id,
        node: (
          <div key={x.id} className="col aic-me-wrap">
            {x.handed_from ? (
              <span className="f12 t3">
                {x.handed_from.kind === 'project'
                  ? t('handoff.from_project', { project: x.handed_from.name ?? '' })
                  : t(x.handed_from.kind === 'main' ? 'handoff.from_home' : 'handoff.from_outside')}
              </span>
            ) : null}
            {x.refs?.map((r) => (
              <RefQuote key={refKey(r)} r={r} image={p.requests?.image} />
            ))}
            <div className="aic-me">{x.text}</div>
            {x.masked ? <span className="f12 t3">{t('request.masked')}</span> : null}
            <Remember onRemember={() => p.onRemember(x.id)} />
          </div>
        ),
      });
    else if (x.handoff)
      put(
        <HandoffLines
          key={x.id}
          to={x.handoff}
          lineOf={p.lineOf}
          onGo={p.onProject && ((y) => p.onProject!(x.handoff!.project.id, y))}
        />,
      );
    else if (x.kind === 'tool' && x.request_id && p.requests)
      put(<RequestCard key={x.id} id={x.request_id} world={p.requests} />);
    else if (x.kind === 'tool' && x.taught && teach)
      put(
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
      put(
        <WorkLineRow
          key={x.id}
          title={title}
          now={progressOf(opened, t) ?? taskSub(opened, t)}
          onOpen={p.onOpenSession && (() => p.onOpenSession!(id))}
        />,
      );
    } else if (x.kind === 'tool')
      put(<ToolLine key={x.id} item={x} undo={undoOf(x)} onOpen={p.onOpen} />);
    else if (x.kind === 'turn_end')
      put(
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
      const u = ends.get(x.id) ?? null;
      const v = u?.versions;
      put(
        <div key={x.id} className="col g8">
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
          {ends.has(x.id) ? (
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
              {u && !u.read_only ? (
                <span className="f12 t3">{t('aic.act.no_regenerate')}</span>
              ) : null}
            </div>
          ) : null}
        </div>,
      );
    }
  }

  here = undefined;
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
  const first = !!d && !items.length && !queued.length && !d.turn;

  const into = task?.merged;
  const [intoTicket, intoSession] = [into?.ticket_id, into?.session_id];
  const openTicket = p.requests?.onOpenTicket;
  const goInto =
    intoTicket && openTicket
      ? () => openTicket(intoTicket)
      : intoSession && p.onOpenSession
        ? () => p.onOpenSession!(intoSession)
        : undefined;
  const goOn = () => void run(() => m.send(t('aic.task.go_on_say')));
  const flowNode = (
    <>
      {m.failed && !d ? <div className="f13 t3">{t('aic.failed')}</div> : null}
      {m.failed || d ? null : <Waiting rows={3} />}
      {d?.has_more && items[0]?.kind !== 'compaction' ? (
        <button type="button" className="f12 aic-more" onClick={() => void m.older()}>
          {t('aic.older')}
        </button>
      ) : null}
      {first ? p.empty : null}
      {flow.map((x, i) => {
        const on = x.at !== undefined && x.at === sought;
        if (x.who === 'me')
          return (
            <div
              key={i}
              ref={on ? spot : undefined}
              className={`col aic-mine${on ? ' is-sought' : ''}`}
            >
              {x.node}
            </div>
          );
        return (
          <Said key={i} first={flow[i - 1]?.who !== 'ai'} sought={on} spot={on ? spot : null}>
            {x.node}
          </Said>
        );
      })}
      {p.bare?.below}
      {p.result}
      {running ? (
        <Said first={flow.at(-1)?.who !== 'ai'}>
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
          {s && !s.live ? <span className="f12 aic-warn aic-say">{t('aic.retrying')}</span> : null}
        </Said>
      ) : null}
      {task?.plan === 'waiting' && !ended && p.plan ? <TaskPlanCard plan={p.plan.latest} /> : null}
      {d?.approvals.map((c, i) => (
        <Said key={c.id} first={!i && !running && flow.at(-1)?.who !== 'ai'}>
          {i ? null : (
            <span className="f12 t3">
              {d.approvals.length > 1
                ? t('aic.card.lines', { n: d.approvals.length })
                : t('aic.card.line')}
            </span>
          )}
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
        </Said>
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
          {'masked' in q && q.masked ? <span className="f12 t3">{t('request.masked')}</span> : null}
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
    </>
  );
  if (p.bare)
    return (
      <div className="col g12 wp-talk">
        {task ? (
          <TaskActs task={task} busy={busy} onView={p.onViewTask} onGoOn={goOn} onInto={goInto} />
        ) : null}
        {flowNode}
        {error ? (
          <div className="f12 aic-err" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    );
  return (
    <main className="glass panel col grow wb-main">
      {p.head.kind === 'task' ? (
        <TaskHead
          left={p.left}
          title={p.head.title}
          task={p.head.task}
          busy={busy}
          onView={p.onViewTask}
          onStop={() => void run(() => m.stop())}
          onGoOn={goOn}
          onInto={goInto}
        />
      ) : (
        <div className="row g10 aic-head">
          {p.left}
          {p.head.kind === 'main' || p.head.kind === 'project' ? (
            <div className="col grow aic-head-txt">
              <h1 className="f16 w7 ell">{p.head.kind === 'main' ? t('gl.name') : p.head.name}</h1>
              <span className="f12 t3 ell">{t(p.head.kind === 'main' ? 'gl.sub' : 'pj.sub')}</span>
            </div>
          ) : (
            <>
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
              className="cc-icon-btn"
              title={t('did.title')}
              aria-label={t('did.title')}
              onClick={() => setListing(true)}
            >
              <HistoryIcon width={16} height={16} />
            </button>
          ) : null}
          {p.right}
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
        <div className="col g12 aic-flow">{flowNode}</div>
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
                      : p.head.kind === 'main'
                        ? 'gl.ph'
                        : p.head.kind === 'project'
                          ? 'pj.ph'
                          : 'aic.ph',
              { project: p.head.kind === 'project' ? p.head.name : '' },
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

/** 话题右栏「等你决定」：这个话题等人答的卡 */
export function TopicDecisions({ cards }: { cards: AiApprovalCard[] }) {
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
export function RefsUsed({ refs }: { refs: AiRef[] }) {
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

export function WorkItemCard(p: { ticket: TicketSummary; onOpen: () => void }) {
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
