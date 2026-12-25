// AI 同事页用到的整理（01 §4，定稿图 PC-AI同事、PC-AI同事-话题、PC-空状态-2）：会话列表的副标题、记录里每条怎么显示、
// 等你决定的事、第一次打开的例句。
import type {
  AiItem,
  AiSessionSummary,
  ReleaseList,
  RequestView,
  TicketSummary,
} from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';
import { waitingText } from './release-list.tsx';
import { shortTime } from './ticket-map.ts';

/** 工单在界面上的名字：采集来的用原平台编号 */
export const ticketNo = (x: Pick<TicketSummary, 'no' | 'source'>) => x.source?.external_key ?? x.no;

/** 列表里一行的副标题 */
export function sessionSub(
  s: AiSessionSummary,
  t: Translate,
  workItem: string | null,
  now = new Date(),
): string {
  if (workItem) return t('aic.list.work_item', { no: workItem });
  const at = shortTime(s.updated_at, t, now);
  if (s.pending_cards) return t('aic.list.cards', { at, n: s.pending_cards });
  if (s.turn_state !== 'idle') return t('aic.list.running', { at });
  return at;
}

/** 回答下面那行小操作：属于哪一条用户的话（重答、版本），只在一次回答的最后一段下面出现 */
export interface AnswerEnd {
  /** 这次回答前面那句用户的话 */
  user: AiItem | null;
  /** 从这里分叉的条目 */
  forkAt: number;
}

/** 每条 AI 的话是不是这次回答的最后一段，是的话它属于哪句用户的话 */
export function answerEnds(items: AiItem[]): Map<number, AnswerEnd> {
  const out = new Map<number, AnswerEnd>();
  let user: AiItem | null = null;
  let last: AiItem | null = null;
  const close = () => {
    if (last) out.set(last.id, { user, forkAt: last.id });
    last = null;
  };
  for (const x of items) {
    if (x.kind === 'user') {
      close();
      user = x;
    } else if (x.kind === 'assistant') last = x;
    else if (x.kind === 'segment') {
      close();
      user = null;
    }
  }
  close();
  return out;
}

/** 等你决定的一件事 */
export interface DecisionVM {
  key: string;
  kind: 'card' | 'review' | 'release' | 'asking' | 'place' | 'attach';
  title: string;
  sub: string;
  /** 卡：在哪个会话；其余：哪张单 */
  target: string;
}

export function decisionsOf(
  sessions: AiSessionSummary[],
  tickets: TicketSummary[],
  t: Translate,
  /** 我说的、还没找到代码的 */
  reports: RequestView[] = [],
  /** 发布列表：审核之后轮到我的（复测、合并、审批、发正式），是不是轮到我由后端算 */
  releases: ReleaseList | null = null,
): DecisionVM[] {
  const cards = sessions
    .filter((s) => s.pending_cards > 0)
    .map<DecisionVM>((s) => ({
      key: `card:${s.id}`,
      kind: 'card',
      title: t('aic.decide.cards', { n: s.pending_cards }),
      sub: s.kind === 'main' ? t('aic.main') : (s.title ?? t('aic.topic.untitled')),
      target: s.id,
    }));
  const reviews = tickets
    .filter((x) => x.is_assignee && x.status === 'in_review')
    .map<DecisionVM>((x) => ({
      key: `review:${x.id}`,
      kind: 'review',
      title: t('aic.decide.review', { no: ticketNo(x) }),
      sub: t('aic.decide.round', { n: x.current_round, title: x.title }),
      target: x.id,
    }));
  const delivery = (releases?.items ?? [])
    .filter((x) => x.group === 'waiting')
    .map<DecisionVM>((x) => ({
      key: `release:${x.key}`,
      kind: 'release',
      title: `${x.ticket_no} · ${waitingText(x, t)}`,
      sub: x.ticket_title,
      target: x.ticket_id,
    }));
  const asking = tickets
    .filter((x) => x.is_assignee && x.question_open && x.status === 'fixing')
    .map<DecisionVM>((x) => ({
      key: `asking:${x.id}`,
      kind: 'asking',
      title: t('aic.decide.asking', { no: ticketNo(x) }),
      sub: x.title,
      target: x.id,
    }));
  const places = reports.map<DecisionVM>((x) => ({
    key: `place:${x.id}`,
    kind: x.attach ? 'attach' : 'place',
    title: t(
      x.can.attach
        ? 'aic.decide.attach'
        : x.attach?.state === 'no_build'
          ? 'aic.decide.no_build'
          : 'aic.decide.place',
    ),
    sub: x.title,
    target: x.id,
  }));
  return [...cards, ...reviews, ...delivery, ...asking, ...places];
}

/** 一句现成的话：`ask` 直接发出去，`fill` 放进输入框等补完 */
export interface AiExample {
  kind: 'look' | 'do' | 'why';
  label: string;
  ask?: string;
  fill?: string;
}

/**
 * 第一次打开的四句（PC-空状态-2）：用这个人自己的单子拼，只放 AI 现在做得到的。没有能打回的单就不放打回。
 */
/** `sources`: names of the places tickets are collected from */
export function examplesOf(items: TicketSummary[], sources: string[], t: Translate): AiExample[] {
  const named = items.map((x) => ({ x, no: ticketNo(x) }));
  const review = named.find(({ x }) => x.is_assignee && x.status === 'in_review');
  const stuck = named.find(({ x }) => x.status === 'needs_help');
  const any = named.find(({ x }) => x.current_round > 0);
  const look = (key: string, v?: Record<string, string>): AiExample => ({
    kind: 'look',
    label: t(key, v),
    ask: t(key, v),
  });
  const why = (key: string, no: string): AiExample => ({
    kind: 'why',
    label: t(key, { no }),
    ask: t(key, { no }),
  });
  return [
    look('ast.ex.review'),
    review
      ? {
          kind: 'do',
          label: t('ast.ex.reject', { no: review.no }),
          fill: t('ast.ex.reject_fill', { no: review.no }),
        }
      : // 没有等你审核的单时教一句建定时（AC7b 早报）；发布已经在输入框上面的三句里
        { kind: 'do', label: t('ast.ex.briefing'), ask: t('ast.ex.briefing') },
    sources.length === 1 ? look('ast.ex.intake_of', { name: sources[0]! }) : look('ast.ex.intake'),
    stuck ? why('ast.ex.why', stuck.no) : any ? why('ast.ex.what', any.no) : look('ast.ex.fixing'),
  ];
}

/** 输入框上面的三句（定稿图三个） */
export const suggestionsOf = (t: Translate) =>
  ['ast.ex.intake', 'ast.ex.review', 'ast.ex.releases'].map((k) => t(k));
