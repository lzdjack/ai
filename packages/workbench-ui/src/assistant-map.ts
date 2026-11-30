// The global assistant's page (01 §4; docs/06 §11.3): what its lists, greeting and ready-made questions
// are made of. Pure functions: the app passes what it already reads (tickets, releases, sources).
import type {
  AssistantMessage,
  AssistantTicketRow,
  GlobalAiSession,
  TicketStatus,
  TicketSummary,
} from '@cloudcraft/core-protocol';
import { helpReasonText } from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';
import { TONE, type SourceNames } from './ticket-map.ts';
import type { StatusTone } from './types.ts';

export type SessionGroupKey = 'today' | 'yesterday' | 'week' | 'earlier';

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** The conversations by when they were last used; `q` keeps those whose first question has it. */
export function groupSessions(items: GlobalAiSession[], q: string, now = new Date()) {
  const today = dayStart(now);
  // the week starts on Monday
  const monday = today - ((now.getDay() + 6) % 7) * 86_400_000;
  const groupOf = (iso: string): SessionGroupKey => {
    const d = dayStart(new Date(iso));
    if (d >= today) return 'today';
    if (Math.round((today - d) / 86_400_000) === 1) return 'yesterday';
    return d >= monday ? 'week' : 'earlier';
  };
  const needle = q.trim().toLowerCase();
  const shown = needle ? items.filter((x) => x.title.toLowerCase().includes(needle)) : items;
  return (['today', 'yesterday', 'week', 'earlier'] as const)
    .map((key) => ({ key, items: shown.filter((x) => groupOf(x.updated_at) === key) }))
    .filter((g) => g.items.length);
}

/** morning | noon | afternoon | evening, for the greeting */
export function dayPart(now = new Date()) {
  const h = now.getHours();
  if (h < 5 || h >= 18) return 'evening';
  return h < 11 ? 'morning' : h < 13 ? 'noon' : 'afternoon';
}

export interface AssistantOverview {
  /** reviews, retests, merges and stuck tickets that wait for the caller */
  waiting: number;
  /** the Bot asks the caller something */
  asking: number;
  /** the caller's tickets being fixed now */
  fixing: number;
}

const askingMe = (x: TicketSummary) =>
  x.is_assignee && x.question_open && x.status === 'needs_help';

export function overviewOf(items: TicketSummary[]): AssistantOverview {
  return {
    waiting: items.filter(
      (x) =>
        !askingMe(x) &&
        ((x.is_assignee && (x.status === 'in_review' || x.status === 'needs_help')) ||
          !!x.waiting_on_me),
    ).length,
    asking: items.filter(askingMe).length,
    fixing: items.filter((x) => x.is_assignee && x.status === 'fixing').length,
  };
}

export function overviewText(o: AssistantOverview, t: Translate): string {
  const parts = [
    o.waiting ? t('ast.ov.waiting', { n: o.waiting }) : '',
    o.asking ? t('ast.ov.asking', { n: o.asking }) : '',
  ].filter(Boolean);
  if (!parts.length && o.fixing) return t('ast.ov.fixing', { n: o.fixing });
  return parts.length ? t('ast.ov.today', { what: parts.join(t('ast.ov.sep')) }) : t('ast.ov.none');
}

/** A ready-made question. `ask` goes out as it is; `fill` waits in the input for the rest of it. */
export interface AssistantExample {
  kind: 'look' | 'do' | 'why';
  label: string;
  ask?: string;
  fill?: string;
}

const nameOf = (x: { no: string; external_key: string | null }) => x.external_key ?? x.no;

/**
 * The four examples of the first visit (PC-空状态-2): made of the caller's own tickets and sources, and
 * only of what the assistant can do now. Sending back is its one change, so without a ticket to
 * send back there is no such example.
 */
export function examplesOf(
  items: TicketSummary[],
  sources: string[],
  t: Translate,
): AssistantExample[] {
  const named = items.map((x) => ({
    x,
    no: nameOf({ ...x, external_key: x.source?.external_key ?? null }),
  }));
  const review = named.find(({ x }) => x.is_assignee && x.status === 'in_review');
  const stuck = named.find(({ x }) => x.status === 'needs_help');
  const any = named.find(({ x }) => x.current_round > 0);
  const look = (key: string, v?: Record<string, string>): AssistantExample => ({
    kind: 'look',
    label: t(key, v),
    ask: t(key, v),
  });
  return [
    look('ast.ex.review'),
    review
      ? {
          kind: 'do',
          label: t('ast.ex.reject', { no: review.no }),
          fill: t('ast.ex.reject_fill', { no: review.no }),
        }
      : look('ast.ex.releases'),
    sources.length === 1 ? look('ast.ex.intake_of', { name: sources[0]! }) : look('ast.ex.intake'),
    stuck
      ? {
          kind: 'why',
          label: t('ast.ex.why', { no: stuck.no }),
          ask: t('ast.ex.why', { no: stuck.no }),
        }
      : any
        ? {
            kind: 'why',
            label: t('ast.ex.what', { no: any.no }),
            ask: t('ast.ex.what', { no: any.no }),
          }
        : look('ast.ex.fixing'),
  ];
}

/** The capsules under the greeting and over the input. */
export const suggestionsOf = (t: Translate) =>
  ['ast.ex.review', 'ast.ex.retest', 'ast.ex.releases', 'ast.ex.intake'].map((k) => t(k));

export type AnswerRowAction = 'review' | 'handle' | 'retest' | 'merge' | 'open';

export interface AnswerRowVM {
  id: string;
  title: string;
  reporter: string;
  source?: { name: string; outline: boolean };
  tone: StatusTone;
  /** the small status tag */
  tag: string;
  note: string;
  action: AnswerRowAction;
}

/**
 * A ticket row of an answer: the status is the ticket's of now (`live`, when the list has it), so a row
 * of an older answer never offers what is already done; what the answer said stays as it was said.
 */
export function answerRow(
  row: AssistantTicketRow,
  live: TicketSummary | undefined,
  t: Translate,
  sources: SourceNames = {},
): AnswerRowVM {
  const status: TicketStatus = live?.status ?? row.status;
  const round = live?.current_round ?? row.current_round;
  const mine = live?.is_assignee ?? row.is_assignee;
  const wait = live ? (live.waiting_on_me ?? null) : row.waiting_on_me;
  const src = live?.source ? sources[live.source.connector_id] : undefined;
  const no = nameOf(row);
  const human = status === 'fixing' && live?.executor === 'human';
  const tag =
    live?.question_open && status === 'needs_help'
      ? t('ast.row.asking')
      : t(
          status === 'in_review' && !mine
            ? 'ast.row.in_review_other'
            : human
              ? 'ast.row.human'
              : `ast.row.${status}`,
        );
  return {
    id: row.id,
    title: live?.title ?? row.title,
    reporter: live?.reporter_name ?? src?.name ?? no,
    ...(src ? { source: src } : {}),
    tone: wait ? 'orange' : TONE[status],
    tag: wait ? t(`wb.waiting.${wait}`) : tag,
    note: [
      no,
      row.project_name,
      round ? t('ast.row.round', { n: round }) : null,
      status === 'needs_help' && live?.help_reason && !live.question_open
        ? helpReasonText(live.help_reason, t)
        : null,
    ]
      .filter(Boolean)
      .join(' · '),
    action: wait
      ? wait === 'retest'
        ? 'retest'
        : 'merge'
      : mine && status === 'in_review'
        ? 'review'
        : mine && status === 'needs_help'
          ? 'handle'
          : 'open',
  };
}

export interface DoneItem {
  key: string;
  title: string;
  note: string;
  tone: 'green' | 'teal' | 'orange' | 'red' | 'gray';
}

/** 本段对话已执行: the lookups of each answer and what became of each confirm card, oldest first. */
export function doneInThread(
  items: AssistantMessage[],
  t: Translate,
  time: (iso: string) => string,
): DoneItem[] {
  const out: DoneItem[] = [];
  const cards = new Set<string>();
  for (const m of items)
    for (const b of m.blocks) {
      if (b.block_type === 'action_progress') {
        const failed = b.steps.some((s) => s.status === 'failed');
        const running = m.status === 'pending';
        const labels = [...new Set(b.steps.map((s) => s.label))];
        out.push({
          key: `${m.id}:${b.id}`,
          title: labels.join(t('ast.ov.sep')),
          note: t(
            running ? 'ast.done.running' : failed ? 'ast.done.look_failed' : 'ast.done.look',
            {
              at: time(m.created_at),
            },
          ),
          tone: running ? 'teal' : failed ? 'orange' : 'green',
        });
      } else if (b.block_type === 'confirm_card' && b.action && !cards.has(b.action.id)) {
        cards.add(b.action.id);
        const a = b.action;
        const done = a.items.filter((i) => i.result === 'done').length;
        const n = a.items.filter((i) => i.included).length;
        out.push({
          key: a.id,
          title: a.plugin
            ? t('ast.done.plugin', { name: a.plugin.module_name, title: a.plugin.title })
            : t('ast.done.reject', { n }),
          note: t(`ast.done.${a.plugin ? 'plugin_card' : 'card'}.${a.status}`, { done, n }),
          tone: {
            pending: 'teal',
            executed: 'green',
            partial_failed: 'orange',
            expired: 'gray',
            cancelled: 'gray',
          }[a.status] as DoneItem['tone'],
        });
      }
    }
  return out;
}

/** Why an answer failed, in the reader's words. */
const ERRORS = ['no_model', 'proxy_offline', 'model_failed', 'lost', 'too_long', 'failed'];
export function answerError(code: string | null, t: Translate): string {
  const key = (code ?? '').split('.').pop()!;
  return t(`wb.ai.error.${ERRORS.includes(key) ? key : 'failed'}`);
}

/** An item's reason on a confirm card: the server's error words, or a plain sentence. */
export function itemError(code: string | null, t: Translate): string {
  if (!code) return '';
  const key = `error.${code}`;
  const text = t(key);
  return text === key ? t('error.assistant_action.item_failed') : text;
}
