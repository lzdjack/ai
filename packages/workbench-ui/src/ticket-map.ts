// From the ticket API (core-protocol DTOs) to the workbench view models (types.ts). Pure functions:
// the app passes the translator and what it fetched (evidence images as object URLs).
import type {
  DeliveryCard,
  EnvironmentRow,
  IdentityIssueRow,
  LogLookup,
  RequestView,
  TicketDetail,
  TicketStatus,
  TicketSummary,
  TicketTriageView,
} from '@cloudcraft/core-protocol';
import {
  DEFAULT_ITEM_PAGE,
  helpReasonText,
  isMine,
  isRecording,
  missingOf,
  placedGroups,
  ROUND_STOPPED,
} from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';
import { lineText, type AiSessionModel } from './ai-data.ts';
import { failedText } from './ai-refs.tsx';
import { codePlace, lookupRail, noLogs } from './log-map.ts';
import { clock, noPageLine, provenByTests, videoName } from './round-map.ts';
import type {
  DeliveryVM,
  DoubtVM,
  FlowItemVM,
  ResultStepVM,
  ResultVM,
  SecondReviewVM,
  StatusTone,
  StepState,
  TicketDetailVM,
  TicketGroupKey,
  TicketGroupVM,
  TicketRowVM,
} from './types.ts';

/** Which group a ticket falls in, by what is waiting on whom (01 §3.3); each ticket in exactly one. */
const GROUP: Record<TicketStatus, TicketGroupKey> = {
  needs_help: 'need_action',
  in_review: 'waiting_you',
  fixing: 'bot_fixing',
  pending: 'queued',
  rework: 'queued',
  approved: 'releasing',
  done: 'done',
};
export const TONE: Record<TicketStatus, StatusTone> = {
  needs_help: 'red',
  in_review: 'blue',
  fixing: 'teal',
  pending: 'gray',
  rework: 'gray',
  approved: 'green',
  done: 'green',
};

/** 14:05 today, 昨天, or 11-26 */
export function shortTime(iso: string, t: Translate, now = new Date()) {
  const d = new Date(iso);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return hm;
  if (diff === 1) return t('wb.time.yesterday', { hm });
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Connector names for the source pills, and whether a connector's pill is drawn outlined. */
export type SourceNames = Record<string, { name: string; outline: boolean }>;

/** Reports that have no ticket yet, or whose author sees none: rows beside the tickets (01 §10.21). */
export interface WaitingReports {
  items: RequestView[];
  /** the caller */
  me: string;
  nameOf: (userId: string) => string;
}

/** its fix is on its way: 「先按考勤修了」 is worth saying */
const GUESSED: ReadonlySet<TicketStatus> = new Set(['pending', 'fixing']);

function reportNote(x: RequestView, w: WaitingReports, t: Translate) {
  if (x.progress) return t(`request.pg.${x.progress}`, { name: x.handed_to?.name ?? '' });
  if (x.status === 'finding')
    return t(x.looking?.for === 'same' ? 'same.finding' : 'request.row.finding');
  if (x.reason === 'handed_over' && x.created_by)
    return t('request.row.asked', { name: w.nameOf(x.created_by) });
  if (x.can.attach) return t('request.row.attach');
  if (x.attach?.state === 'no_build') return t('request.row.no_build');
  return t(
    x.reason === 'quota' || x.reason === 'used_up' || x.reason === 'no_model'
      ? 'request.row.pick'
      : 'request.row.waiting',
  );
}

export function groupTickets(
  items: TicketSummary[],
  scope: 'mine' | 'all',
  t: Translate,
  sources: SourceNames = {},
  waiting: WaitingReports = { items: [], me: '', nameOf: () => '' },
  /** 组的先后，从事项的页面配置里来 */
  order: readonly TicketGroupKey[] = DEFAULT_ITEM_PAGE.list.groups,
): { groups: TicketGroupVM[]; total: number } {
  const shown = scope === 'all' ? items : items.filter(isMine);
  const by = new Map<TicketGroupKey, TicketRowVM[]>();
  for (const x of shown) {
    const nofixer = x.missing_fixer && x.status !== 'done';
    const waitingReporterMe = !!x.waiting_reporter_me && x.status !== 'done';
    const waitingReporter = !!x.waiting_reporter && x.status !== 'done';
    const suggestedAssignee = x.status !== 'done' ? (x.triage_suggested_assignee ?? null) : null;
    // it really stopped: only a person has what is missing (06 §16.20.1 U10)
    const unpaid = x.no_credit && x.status === 'fixing';
    const halted =
      unpaid ||
      (x.question_open && x.status === 'fixing') ||
      (!!x.missing && x.status === 'needs_help');
    // approved and the source still waits for 我已在原单确认 (05 step 13)
    const confirm = x.status === 'approved' && x.platform_pending;
    const src = x.source ? sources[x.source.connector_id] : undefined;
    // taken over: a person works on it, not the Bot
    const human = x.status === 'fixing' && x.executor === 'human';
    const others = x.status === 'in_review' && !x.is_assignee;
    const key = nofixer
      ? 'need_action'
      : waitingReporterMe || x.waiting_on_me || human
        ? 'waiting_you'
        : halted
          ? 'bot_asking'
          : confirm
            ? 'platform_confirm'
            : others
              ? 'waiting_others'
              : (GROUP[x.status] ?? 'queued');
    // a collected ticket goes by the platform's key and reporter (定稿图), its own number elsewhere
    const no = x.source?.external_key ?? x.no;
    const reporter = x.reporter_name ?? src?.name ?? no;
    const guessed = x.guessed_place && GUESSED.has(x.status) && !halted ? x.guessed_place : null;
    const row: TicketRowVM = {
      id: x.id,
      title: x.title,
      reporter: { name: reporter, label: reporter.slice(0, 2) },
      status: nofixer
        ? 'red'
        : waitingReporterMe || waitingReporter || x.waiting_on_me || halted
          ? 'orange'
          : human
            ? 'blue'
            : guessed
              ? 'teal'
              : others
                ? 'gray'
                : (TONE[x.status] ?? 'gray'),
      ...(src ? { source: src.name, sourceOutline: src.outline } : {}),
      note: waitingReporterMe
        ? `${no} · ${t('wb.list.waiting_reporter_me')}`
        : waitingReporter
          ? `${no} · ${t('wb.list.waiting_reporter')}`
          : nofixer && suggestedAssignee
            ? `${no} · ${t('wb.list.waiting_owner_suggested', { name: suggestedAssignee })}`
            : nofixer
              ? t('wb.list.nofixer')
              : suggestedAssignee && x.status === 'pending'
                ? `${no} · ${t('wb.list.waiting_owner_suggested', { name: suggestedAssignee })}`
                : x.waiting_on_me
                  ? `${no} · ${t(`wb.waiting.${x.waiting_on_me}`)}`
                  : confirm
                    ? t('wb.list.platform_pending', { platform: src?.name ?? '' })
                    : x.status === 'done' && x.close_reason === 'no_code_fix'
                      ? `${no} · ${t('wb.status.done_no_code')}`
                      : halted
                        ? x.missing
                          ? t('wb.list.missing', { what: x.missing })
                          : `${no} · ${t(unpaid ? 'wb.list.no_credit' : 'wb.list.task_asking')}`
                        : x.status === 'needs_help' && x.help_reason
                          ? `${no} · ${helpReasonText(x.help_reason, t)}`
                          : guessed && !human
                            ? `${no} · ${t('request.row.guessed', { place: guessed })}`
                            : x.prod_rolled_back
                              ? `${no} · ${t('wb.list.prod_rolled_back', { status: t(`wb.status.${x.status}`, { round: x.current_round }) })}`
                              : `${no} · ${t(human ? 'wb.status.human' : others ? 'wb.status.in_review_other' : `wb.status.${x.status}`, { round: x.current_round })}`,
      ...(halted || waitingReporterMe || waitingReporter
        ? { noteTone: 'orange' as const }
        : x.status === 'needs_help' || nofixer
          ? { noteTone: 'red' as const }
          : {}),
      time: shortTime(x.updated_at, t),
    };
    if (x.people > 1) row.note = `${row.note} · ${t('same.row.people', { n: x.people })}`;
    by.set(key, [...(by.get(key) ?? []), row]);
  }
  // one that was collected has nobody else to wait on, like a ticket with no fixer
  const asked = waiting.items.filter(
    (x) =>
      scope === 'all' ||
      !x.created_by ||
      x.created_by === waiting.me ||
      x.handed_to?.user_id === waiting.me,
  );
  // nothing for the caller to do: it is looked for, or someone else looks into it
  const going = (x: RequestView) => x.status === 'finding' || !!x.progress;
  for (const key of ['waiting_you', 'bot_fixing'] as const) {
    const rows = asked.filter((x) => going(x) === (key === 'bot_fixing'));
    if (!rows.length) continue;
    by.set(key, [
      ...rows.map((x): TicketRowVM => {
        const src = x.source ? sources[x.source.connector_id] : undefined;
        const by = (x.created_by ? waiting.nameOf(x.created_by) : src?.name) || x.title;
        return {
          id: x.id,
          title: x.title,
          reporter: { name: by, label: by.slice(0, 2) },
          status: going(x) ? 'teal' : 'orange',
          ...(src ? { source: src.name, sourceOutline: src.outline } : {}),
          note: reportNote(x, waiting, t),
          ...(going(x) ? {} : { noteTone: 'orange' as const }),
          time: shortTime(x.created_at, t),
        };
      }),
      ...(by.get(key) ?? []),
    ]);
  }
  return {
    groups: placedGroups(order)
      .filter((k) => by.has(k))
      .map((k) => ({ key: k, items: by.get(k)! })),
    total: shown.length + asked.length,
  };
}

const SECOND_TONE: Record<SecondReviewVM['state'], StatusTone> = {
  pending: 'blue',
  clean: 'green',
  failed: 'orange',
  found: 'orange',
};

const minutesBetween = (a: string, b: string) =>
  Math.max(1, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60_000));

/** how long a round has been at it, e.g. 已用 1 小时 30 分 */
const elapsed = (min: number, t: Translate) =>
  t('wb.flow.elapsed', { h: Math.floor(min / 60), m: min % 60 });

/** 独立复核 of a round's delivery (M2g); none for a conclusion without a change or when not queued. */
export function secondReviewVM(
  r: TicketDetail['rounds'][number],
  canAct: boolean,
  t: Translate,
  now = new Date(),
): SecondReviewVM | undefined {
  const s = r.second_review;
  const c = r.delivery;
  if (!s || !c || c.diagnosis) return undefined;
  const state: SecondReviewVM['state'] =
    s.status === 'pending'
      ? 'pending'
      : s.status === 'failed'
        ? 'failed'
        : s.findings.length
          ? 'found'
          : 'clean';
  const doubts: DoubtVM[] = s.findings.map((f, i) => {
    const at = f.location
      ? `${f.location.path.split('/').at(-1)}${f.location.line ? `:${f.location.line}` : ''}`
      : '';
    return {
      id: f.id,
      no: i + 1,
      text: f.doubt,
      where: [at, f.basis ? t('wb.second.basis', { basis: f.basis }) : '']
        .filter(Boolean)
        .join(' · '),
      file: f.location ? `${f.location.repo}/${f.location.path}` : null,
      line: f.location?.line ?? null,
      mark: f.mark ? { kind: f.mark.kind, by: f.mark.by_name } : null,
    };
  });
  return {
    round: r.round_no,
    state,
    // pending: since it was queued (again); done: from the delivery to the answer
    minutes:
      state === 'pending'
        ? minutesBetween(s.at, now.toISOString())
        : minutesBetween(c.delivered_at, s.at),
    files: c.repos.reduce((n, x) => n + x.files.length, 0),
    evidence: c.screenshots.length,
    reason: state === 'failed' ? t(`wb.second.failed.${s.error ?? 'model_failed'}`) : '',
    doubts,
    open: doubts.filter((d) => !d.mark).length,
    canAct,
  };
}

/** The checks of a delivery: the ones that held, and the ones the template let through (06 §5.7). */
export function checksOf(c: DeliveryCard, t: Translate): Pick<DeliveryVM, 'checks' | 'failed'> {
  return {
    checks: c.checks.filter((k) => k.ok).map((k) => ({ label: t(`wb.check.${k.key}`) })),
    ...(c.failed_checks?.length
      ? {
          failed: c.failed_checks.map((k) => ({
            label: t(`wb.check_failed.${k.key}`),
            repo: k.repo && t('wb.check_failed.repo', { repo: k.repo }),
            line: k.line,
          })),
        }
      : {}),
  };
}

function deliveryVM(
  c: DeliveryCard,
  previous: TicketDetail['rounds'][number] | undefined,
  images: Record<string, string>,
  t: Translate,
  marks?: string[],
  second?: SecondReviewVM,
): DeliveryVM {
  const before = c.screenshots.filter((x) => x.name.startsWith('base-'));
  const after = c.screenshots.filter((x) => x.name.startsWith('head-'));
  const img = (x?: { evidence_id?: string | null }) =>
    (x?.evidence_id && images[x.evidence_id]) || '';
  const human = c.executor === 'human';
  // a side has a frame when the browser replay left a picture or a recording of it
  const frame = (xs: typeof before, side: 'before' | 'after') => {
    const v = c.videos.find((x) => x.side === side);
    if (!xs.length && !v) return undefined;
    const names = [...xs.map((x) => x.name), ...(v ? [videoName(side)] : [])];
    return {
      image: img(xs[xs.length - 1]),
      duration: v ? clock(v.duration_ms) : '',
      ...(marks ? { seen: names.every((n) => marks.includes(`evidence:${n}`)) } : {}),
    };
  };
  const shots = { before: frame(before, 'before'), after: frame(after, 'after') };
  const answers = previous?.review?.result === 'rejected' && !human;
  const files = c.repos.reduce(
    (s, r) => ({ count: s.count + r.files.length, add: s.add + r.added, del: s.del + r.deleted }),
    { count: 0, add: 0, del: 0 },
  );
  return {
    round: c.round_no,
    by: human
      ? t('wb.delivery.by_human', { name: c.by ?? '' })
      : c.model
        ? `Bot · ${c.model}`
        : 'Bot',
    at: shortTime(c.delivered_at, t),
    rootCause: c.root_cause,
    // answering a send-back, its account of the change is the answer
    ...(human || answers || !c.summary ? {} : { change: c.summary }),
    ...(answers
      ? {
          response: c.summary,
          responseHandled: true,
          diffFromLast: !previous.delivery?.diagnosis,
        }
      : {}),
    ...(shots.before ? { before: shots.before } : {}),
    ...(shots.after ? { after: shots.after } : {}),
    ...(!shots.before && !shots.after && c.repro.tests.length ? { reproTests: c.repro.tests } : {}),
    ...(human
      ? {
          notes: [
            { label: t('wb.takeover.summary'), text: c.summary },
            { label: t('wb.takeover.verification'), text: c.verification },
          ],
        }
      : {}),
    verifiedOn: t(
      c.repro.browser
        ? 'wb.delivery.verified_browser'
        : (human || c.repro.no_page) && !provenByTests(c, c.repro.tests)
          ? 'wb.delivery.verified_human'
          : 'wb.delivery.verified_tests',
    ),
    ...checksOf(c, t),
    ...(c.repro.no_page ? { noPage: noPageLine(c.repro.no_page, t) } : {}),
    files,
    mr: c.repos.map((r) => `${r.branch} · ${r.head_sha.slice(0, 7)}`).join(t('ob.list_sep')),
    // the Skills the round's AI steps used (cards delivered before P8d have none), then the risk
    skills: [
      ...(c.skills ?? []).map((k) => t('wb.delivery.skill', { name: k.name, no: k.version_no })),
      t('wb.delivery.risk', { level: c.risk_level }),
    ],
    ...(second ? { second } : {}),
    ...(c.diagnosis
      ? {
          diagnosis: {
            category: t(`wb.diagnosis.category.${c.diagnosis.category}`),
            why: c.summary,
            attempts: c.diagnosis.attempts,
            nextStep: c.diagnosis.next_step,
            verified: c.diagnosis.verified,
          },
        }
      : {}),
  };
}

/**
 * Done overnight: finished between 18:00 the day before and 8:00 of today, and not only begun this
 * morning (after 6:00).
 */
const overnight = (startedAt: string, at: string, now = new Date()) => {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const [from, done] = [new Date(startedAt).getTime(), new Date(at).getTime()];
  const hour = 3_600_000;
  return done >= day - 6 * hour && done < day + 8 * hour && from < day + 6 * hour;
};

/** The acceptance check in the reviewer's words, in place of its two or three runs (01 §10.22). */
const ACCEPTANCE_RUNS = ['acceptance_fails_before', 'acceptance_passes_after'];

/** What passing the round leads to, said before the click (01 §10.22, 06 §16.20.1 U9). */
export function afterApproveText(d: Pick<TicketDetail, 'after_approve' | 'stages'>, t: Translate) {
  const a = d.after_approve;
  if (!a || a.goes === 'click')
    return t(d.stages?.test ? 'wb.result.after_test' : 'wb.result.after_main');
  if (a.goes === 'test')
    return a.tester_name
      ? t('wb.result.auto_test', { who: a.tester_name })
      : t('wb.result.auto_test_only');
  return t(`wb.result.auto_${a.goes}`);
}

/** 一次看完结果 (01 §10.22): what the round that waits for its reviewer came to. */
/** Those who said it, the same person once: by name for a collected one. */
export const reportersOf = (reports: RequestView[]) => [
  ...new Set(reports.map((r) => (r.origin === 'collect' ? r.said_by : r.created_by) ?? r.id)),
];

/** 李娜、王芳: whoever else is told when the ticket is given up */
export const waitingNames = (reports: RequestView[], me: string, t: Translate) =>
  reports.length > 1
    ? [
        ...new Set(
          reports.flatMap((r) =>
            r.created_by === me && r.origin !== 'collect' ? [] : (r.said_by ?? []),
          ),
        ),
      ].join(t('ob.list_sep'))
    : '';

function resultVM(
  d: TicketDetail,
  r: TicketDetail['rounds'][number],
  delivery: DeliveryVM,
  canAct: boolean,
  t: Translate,
  reports: RequestView[],
): ResultVM {
  const people = reportersOf(reports).length;
  const c = r.delivery!;
  const human = c.executor === 'human';
  const failed = delivery.failed?.length ?? 0;
  const proven =
    r.acceptance?.checks.before === 'failed' && r.acceptance.checks.after === 'passed'
      ? r.acceptance.expected
      : null;
  return {
    round: r.round_no,
    title: t(
      failed
        ? 'wb.result.title_failed'
        : !human && r.stops === 0
          ? 'wb.result.title_straight'
          : 'wb.result.title',
      { n: failed },
    ),
    span: t('wb.result.span', {
      from: shortTime(r.started_at, t),
      to: shortTime(c.delivered_at, t),
    }),
    delivery,
    what: human
      ? (delivery.notes ?? []).map((n) => n.text).filter(Boolean)
      : [c.root_cause, c.summary].filter(Boolean),
    checks: [
      ...(proven ? [t('wb.result.proven', { text: proven })] : []),
      ...c.checks
        .filter((k) => k.ok && !(proven && ACCEPTANCE_RUNS.includes(k.key)))
        .map((k) => t(`wb.check.${k.key}`)),
      ...(delivery.second?.state === 'clean' ? [t('wb.second.clean')] : []),
    ],
    decisions: c.decisions,
    notDone: c.not_done,
    later: r.later,
    after: c.diagnosis ? '' : afterApproveText(d, t),
    toMain: !c.diagnosis && d.after_approve?.goes === 'main',
    canAct,
    ...(people > 1 ? { people } : {}),
    late: reports.flatMap((x) =>
      d.late_reports.includes(x.id)
        ? [{ name: x.said_by ?? t('same.someone'), text: x.text || x.title }]
        : [],
    ),
  };
}

/** The result's side (01 §10.22): how the round got here, and what comes after it is passed. */
function resultRail(
  d: TicketDetail,
  r: TicketDetail['rounds'][number],
  o: { projectName: string; source: string | null; owners: string },
  t: Translate,
): NonNullable<TicketDetailVM['rail']['result']> {
  const c = r.delivery!;
  const first = d.rounds[0]!;
  const human = c.executor === 'human';
  const straight = !human && r.stops === 0;
  const failed = c.failed_checks?.length ?? 0;
  const step = (tone: ResultStepVM['tone'], key: string, sub: string): ResultStepVM => ({
    tone,
    title: t(`wb.result.step.${key}`, { who: o.owners, n: failed }),
    sub,
  });
  const min = minutesBetween(r.started_at, c.delivered_at);
  const goes = d.after_approve?.goes ?? 'click';
  const auto = goes !== 'click';
  const later = t(auto ? 'wb.result.step.auto' : 'wb.result.step.in_release');
  const tester = d.after_approve?.tester_name;
  return {
    title: t(
      !straight
        ? 'wb.result.way'
        : overnight(r.started_at, c.delivered_at)
          ? 'wb.result.way_night'
          : 'wb.result.way_straight',
    ),
    steps: [
      step(
        'green',
        'received',
        [shortTime(first.started_at, t), o.source].filter(Boolean).join(' · '),
      ),
      ...(d.owner_likely && d.is_assignee
        ? [step('green', 'yours', t('wb.result.step.yours_sub'))]
        : o.owners
          ? [step('green', 'owner', '')]
          : []),
      step('green', 'code', o.projectName),
      step(
        failed ? 'orange' : 'green',
        human ? 'human' : failed ? 'fixed_failed' : c.diagnosis ? 'no_code' : 'fixed',
        r.stops
          ? t('wb.result.step.stopped', { n: r.stops })
          : r.resumed
            ? t('wb.result.step.resumed', { n: r.resumed })
            : t('wb.result.step.took', { h: Math.floor(min / 60), m: min % 60 }),
      ),
      step('blue', 'waiting', shortTime(c.delivered_at, t)),
    ],
    next: c.diagnosis
      ? [step('blue', 'close', t('wb.result.step.you', { who: o.owners }))]
      : [
          step('blue', 'pass', t('wb.result.step.you', { who: o.owners })),
          ...(d.stages?.test
            ? [
                step(
                  'gray',
                  'to_test',
                  goes === 'test_review' ? t('wb.result.step.main_review') : later,
                ),
                ...(auto && !tester
                  ? []
                  : [
                      step(
                        'gray',
                        'retest',
                        tester
                          ? t('wb.result.step.you', { who: tester })
                          : t('wb.result.step.retest_sub'),
                      ),
                    ]),
              ]
            : goes === 'done'
              ? []
              : [
                  step(
                    'gray',
                    'merge_main',
                    goes === 'main_review' ? t('wb.result.step.main_review') : later,
                  ),
                ]),
          ...(d.stages?.production
            ? [
                step(
                  'gray',
                  'to_prod',
                  !auto
                    ? later
                    : d.after_approve?.releases
                      ? t('wb.result.step.once', { who: o.owners })
                      : t('wb.result.step.once_releaser'),
                ),
              ]
            : []),
        ],
  };
}

/** What the ticket page shows of the caller's work-item topic (06 §16.9): ai-data's model of it */
export type TicketTopic = Pick<AiSessionModel, 'detail' | 'streaming' | 'sent' | 'line'>;

/**
 * The caller's work-item topic as the bottom of the ticket's conversation: what was asked, one answer per
 * question (its steps are the AI 同事 page's to show), the answer on its way, cards and what waits to be read.
 */
function topicFlow(m: TicketTopic, t: Translate): FlowItemVM[] {
  const d = m.detail;
  if (!d) return [];
  const out: FlowItemVM[] = [];
  let answer: Extract<FlowItemVM, { kind: 'ai' }> | null = null;
  const say = (text: string, at: string | null, state: 'committed' | 'failed') => {
    const when = at ? shortTime(at, t) : '';
    if (answer && answer.state === state) {
      answer.text = `${answer.text}\n\n${text}`;
      if (when) answer.at = when;
      return;
    }
    answer = { kind: 'ai', state, text, at: when };
    out.push(answer);
  };
  for (const x of d.items) {
    if (x.kind === 'user') {
      answer = null;
      out.push({
        kind: 'user',
        text: x.text,
        note: t('wb.ai.asked_note', { at: x.at ? shortTime(x.at, t) : '' }),
      });
    } else if (x.kind === 'assistant' && x.text) say(x.text, x.at, 'committed');
    else if (x.kind === 'turn_end' && x.end) say(failedText(x.end, t), x.at, 'failed');
    else if (x.kind === 'tool' && x.log_lookup) {
      answer = null;
      out.push({ kind: 'log', x: x.log_lookup });
    } else if (x.kind === 'segment' || x.kind === 'compaction') answer = null;
  }
  if (d.turn) out.push({ kind: 'ai', state: 'pending', text: m.streaming?.text ?? '', at: '' });
  for (const c of d.approvals) out.push({ kind: 'ai_card', card: c });
  for (const q of d.queued)
    out.push({
      kind: 'user',
      text: q.text,
      note: q.client_msg_id ? (lineText(m.line, t) ?? t('aic.queued')) : t('aic.queued_read'),
      ...(q.client_msg_id ? { withdraw: q.client_msg_id } : {}),
    });
  for (const q of m.sent)
    if (!d.queued.some((x) => x.client_msg_id === q.client_msg_id))
      out.push({ kind: 'user', text: q.text, note: t('aic.sending') });
  return out;
}

const SUPPLEMENT_TONE = { adopted: 'g', declined: 'o', read: 'b', sent: 'n', late: 'o' } as const;

/** The last word on a note to the Bot: one it had not read when the round ended was too late. */
const supplementState = (
  r: TicketDetail['rounds'][number],
  s: TicketDetail['rounds'][number]['supplements'][number],
) => (s.status === 'sent' && r.status !== 'fixing' ? 'late' : s.status);

/** Notes sent while a round ran, each with what the Bot made of it. */
function supplementFlow(r: TicketDetail['rounds'][number], t: Translate): FlowItemVM[] {
  const flow: FlowItemVM[] = [];
  /** 王芳、林某也遇到了: those that came one after another, with the same thing made of them */
  let also = { names: [] as string[], state: '', at: '' };
  const tell = () => {
    const { names, state, at } = also;
    if (names.length)
      flow.push({
        kind: 'divider',
        text: t(`same.flow.${state}`, { names: names.join(t('ob.list_sep')), at }),
      });
    also = { names: [], state: '', at: '' };
  };
  for (const s of r.supplements) {
    const state = supplementState(r, s);
    const at = shortTime(s.at, t);
    if (s.request_id) {
      const word = state === 'sent' || state === 'late' ? state : 'read';
      if (also.state !== word) tell();
      const names = new Set([...also.names, s.by_name || t('same.someone')]);
      also = { names: [...names], state: word, at };
      continue;
    }
    tell();
    flow.push({
      kind: 'supplement',
      text: s.text,
      by: s.by_me
        ? t('wb.supplement.mine', { at })
        : t('wb.supplement.other', { name: s.by_name, at }),
      state: { tone: SUPPLEMENT_TONE[state], text: t(`wb.supplement.${state}`) },
      reply: s.note ?? t(`wb.supplement.${state}.text`),
    });
  }
  tell();
  return flow;
}

/** 本轮采用: the round's material, the caller's and others' notes, the rules it loaded. */
function usedVM(
  d: TicketDetail,
  r: TicketDetail['rounds'][number],
  t: Translate,
): NonNullable<TicketDetailVM['rail']['used']> {
  const notes = r.supplements.filter((s) => !s.request_id);
  const last = notes.at(-1);
  const state = last && supplementState(r, last);
  return {
    material: t(d.source ? 'wb.rail.used.material.source' : 'wb.rail.used.material.manual'),
    env: {
      text: r.repro_env.name ?? t('wb.rail.used.env_off'),
      warn: !r.repro_env.missing
        ? null
        : r.repro_env.name
          ? t('wb.rail.used.env_missing', { name: r.repro_env.missing, now: r.repro_env.name })
          : t('wb.rail.used.env_missing_none', { name: r.repro_env.missing }),
    },
    mine:
      last && state
        ? {
            text: t('wb.rail.used.count', {
              n: notes.length,
              status: t(`wb.supplement.${state}`),
            }),
            tone: state === 'adopted' ? 'ok' : 'muted',
          }
        : { text: t('wb.rail.used.none'), tone: 'muted' },
    rules: r.skills.length
      ? r.skills.length > 1
        ? t('wb.rail.used.rules_more', { name: r.skills[0]!, n: r.skills.length })
        : r.skills[0]!
      : null,
  };
}

/** in order of time: those up to a moment, and those after it; null: all of them */
const splitAt = (xs: LogLookup[], at: string | null): [LogLookup[], LogLookup[]] => {
  const n = at === null ? -1 : xs.findIndex((x) => Date.parse(x.at) > Date.parse(at));
  return n < 0 ? [xs, []] : [xs.slice(0, n), xs.slice(n)];
};

export function ticketVM(
  d: TicketDetail,
  o: {
    projectName: string;
    env: EnvironmentRow | null;
    images: Record<string, string>;
    t: Translate;
    /** what the caller has looked at in this round */
    seen?: { round: number; marks: string[] } | null;
    /** a collected ticket: its connector name, the plugin's platform name and icon */
    source?: { name: string; platform: string; icon?: string };
    /** the open 缺修复人 issue of the ticket, if any */
    issue?: IdentityIssueRow | null;
    /** the caller's work-item topic about this ticket */
    ai?: TicketTopic | null;
    /** where its release stands, as the Dock 「发布」 row says it (ticketRelease) */
    release?: { text: string; mine: boolean; tester?: string; prod?: string } | null;
    /** an emergency rollback took its change off production (the list row's prod_rolled_back) */
    rolledBack?: boolean;
    /** 团队同事分诊状态（AC9d，用于头部胶囊、右栏谁来处理与经过时间线） */
    triage?: TicketTriageView | null;
    /** what everyone said that it answers, the earliest first (06 §16.22) */
    reports?: RequestView[];
    /** the caller */
    me?: string;
    /** the AI's looks into the server logs, whoever's conversation they were made in */
    lookups?: LogLookup[];
  },
): TicketDetailVM {
  const { t } = o;
  // those in the caller's own topic stand there, among what was said
  const inTopic = new Set(o.ai?.detail?.items.map((x) => x.log_lookup?.id));
  const lookups = [...(o.lookups ?? [])].sort((a, b) => a.at.localeCompare(b.at));
  const lines = (xs: LogLookup[]) =>
    xs.filter((x) => !inTopic.has(x.id)).map((x) => ({ kind: 'log' as const, x }));
  const nofixer = d.missing_fixer && d.status !== 'done';
  const owner = o.issue?.external_id
    ? { name: o.issue.external_display ?? o.issue.external_id, id: o.issue.external_id }
    : null;
  const flow: FlowItemVM[] = [];
  const last = d.rounds[d.rounds.length - 1];
  // the round a person works on now, and whether the caller may take the Bot's over
  const taken =
    last?.executor === 'human' && (last.status === 'fixing' || last.status === 'needs_help')
      ? last.takeover
      : null;
  const canTake =
    d.is_assignee &&
    last?.executor === 'bot' &&
    !!last.flow_id &&
    (last.status === 'fixing' || last.status === 'needs_help') &&
    (d.status === 'fixing' || d.status === 'needs_help');
  const human = !!taken && d.status === 'fixing';
  // the task doing the round's AI step asks its owner, in the AI colleague's task (06 §16.2 D6)
  const taskAsking =
    d.round_task?.state === 'asking' && last?.executor === 'bot' && last.status === 'fixing';
  // only a person can pay for the model; the task goes on by itself after that (06 §16.20.1 U11)
  const unpaid = d.no_credit && last?.executor === 'bot' && last.status === 'fixing';
  // the person said to see a plan first: the code stays as it is until the nod (10 §17.15)
  const plan =
    last?.executor === 'bot' && last.status === 'fixing' ? (d.round_task?.plan ?? null) : null;
  // what is missing, while the task still listens or after the round gave up on it (06 §16.20.1 U10)
  const asked = taskAsking ? (d.round_task?.asked ?? null) : null;
  const missing =
    asked?.text ??
    (d.status === 'needs_help' && last?.executor === 'bot' ? missingOf(last.reason ?? '') : null);
  let result: ResultVM | undefined;
  // 「停止本轮」 (06 §3.1): the ticket waits in 需要协助 until 「重新开始」
  const stopped =
    d.status === 'needs_help' && last?.status === 'stopped' && last.reason === ROUND_STOPPED;
  d.rounds.forEach((r, i) => {
    const prev = d.rounds[i - 1];
    flow.push({
      kind: 'divider',
      text: t('wb.flow.round', {
        round: r.round_no,
        at: shortTime(r.started_at, t),
        // started again after 「停止本轮」 or 「重新开一轮」, not after a takeover was given back
        cause:
          r.cause !== 'manual_restart'
            ? r.cause
            : prev?.review?.result === 'approved'
              ? 'reopened_keep'
              : prev?.status === 'stopped' && !prev.takeover
                ? 'stopped_restart'
                : r.cause,
      }),
    });
    // a ticket made by hand opens with what its maker wrote: nothing else shows it before the delivery
    if (i === 0 && !d.source)
      flow.push({
        kind: 'user',
        opening: true,
        text: d.body,
        note: [
          ...(d.created_by_name
            ? [
                t('wb.flow.created_note', {
                  name: d.created_by_name,
                  at: shortTime(r.started_at, t),
                }),
              ]
            : []),
          r.repro_env.name
            ? t('wb.flow.created_in', { env: r.repro_env.name })
            : t('wb.flow.created_off'),
        ].join(' · '),
        ...(d.attachments.length
          ? {
              shots: d.attachments.map((a) => ({
                id: a.id,
                label: a.name,
                video: isRecording(a.content_type),
                ...(o.images[a.id] ? { image: o.images[a.id]! } : {}),
              })),
            }
          : {}),
      });
    if (prev?.review?.result === 'rejected')
      flow.push({
        kind: 'user',
        text: prev.review.comment ?? '',
        note: t('wb.flow.rejected_note', {
          round: prev.round_no,
          at: shortTime(prev.review.at, t),
        }),
        ...(prev.review.attachments.length
          ? {
              shots: prev.review.attachments.map((a) => ({
                id: a.id,
                label: a.name,
                ...(o.images[a.id] ? { image: o.images[a.id]! } : {}),
              })),
            }
          : {}),
      });
    const delivered = !!r.delivery;
    // what it looked for in the logs comes before what the round came to, and what was asked after it below
    const looks = lookups.filter(
      (x) =>
        (i === 0 || Date.parse(x.at) >= Date.parse(r.started_at)) &&
        (!d.rounds[i + 1] || Date.parse(x.at) < Date.parse(d.rounds[i + 1]!.started_at)),
    );
    const [during, after] = splitAt(looks, r.delivery?.delivered_at ?? null);
    flow.push(...lines(during));
    const running = r === last && r.status === 'fixing' && !delivered;
    if (!running) flow.push(...supplementFlow(r, t));
    const halted = r.executor === 'bot' && r.status === 'stopped' && !delivered;
    // it waits for its reviewer: the result card above the conversation says what it came to
    const waits = r === last && d.status === 'in_review' && r.status === 'delivered' && delivered;
    const reviewable = waits && d.is_assignee;
    const second = secondReviewVM(r, reviewable, t);
    // the round's own steps as its workflow version names them; an AI step with milestones shows them
    // in its place (06 §5.1 里程碑). Rounds before templates have none
    const bar = r.steps.flatMap((s) =>
      s.milestones?.length
        ? s.milestones.map((m, k) => ({ label: m, step: s, at: k }))
        : [{ label: s.title ?? t(`wb.step.${s.key}`), step: s, at: -1 }],
    );
    const per = (f: (s: (typeof r.steps)[number]) => StepState) => bar.map((x) => f(x.step));
    const delivery = r.delivery
      ? deliveryVM(
          r.delivery,
          prev,
          o.images,
          t,
          o.seen?.round === r.round_no ? o.seen.marks : undefined,
          second,
        )
      : undefined;
    if (delivery && waits) {
      result = resultVM(d, r, delivery, reviewable, t, o.reports ?? []);
      const blind = noLogs(during, t);
      if (blind) result.noLogs = blind;
    }
    const working = running && r.executor === 'bot' && bar.length > 0;
    // the Bot has not begun, or its steps are not known yet: nothing is done
    const queued = r.executor === 'bot' && r.status === 'queued' && !delivered;
    const starting = running && r.executor === 'bot' && !bar.length;
    const stuck = r.executor === 'bot' && r.status === 'needs_help' && !delivered;
    flow.push({
      kind: 'bot',
      round: r.round_no,
      steps: bar.length
        ? bar.map((x) => x.label)
        : [t('wb.step.prepare'), t('wb.step.fix'), t('wb.step.verify')],
      minutes: r.delivery ? minutesBetween(r.started_at, r.delivery.delivered_at) : 0,
      ...(working
        ? {
            stepStates: bar.map(({ step: s, at }): StepState => {
              if (s.status === 'done' || s.status.startsWith('skipped')) return 'done';
              if (s.status === 'failed') return 'warn';
              if (s.status !== 'running') return 'todo';
              if (at < 0) return 'now';
              // nothing reported yet: the step is at its first milestone
              const now = Math.max(0, s.milestones!.indexOf(s.milestone ?? ''));
              return at < now ? 'done' : at === now ? 'now' : 'todo';
            }),
            note: elapsed(minutesBetween(r.started_at, new Date().toISOString()), t),
          }
        : {}),
      ...(queued
        ? {
            stepStates: (bar.length ? bar : [0, 1, 2]).map(() => 'todo' as const),
            note: t('wb.status.pending'),
          }
        : {}),
      ...(starting
        ? {
            stepStates: ['now' as const, 'todo' as const, 'todo' as const],
            note: elapsed(minutesBetween(r.started_at, new Date().toISOString()), t),
          }
        : {}),
      ...(r.executor === 'human'
        ? {
            stepStates: per((s) =>
              s.status === 'done' || s.status === 'skipped_inherited'
                ? ('done' as const)
                : s.status === 'failed'
                  ? ('warn' as const)
                  : ('todo' as const),
            ),
            ...(delivered
              ? {}
              : {
                  note: t(
                    r !== last || r.status === 'stopped'
                      ? 'wb.takeover.stopped'
                      : r.takeover?.checking
                        ? 'wb.takeover.checking'
                        : 'wb.takeover.by_hand',
                  ),
                }),
          }
        : {}),
      ...((taskAsking || unpaid) && r === last ? { note: t('wb.flow.halted') } : {}),
      ...((halted || stuck || (unpaid && r === last)) && r.steps.length
        ? {
            stepStates: per((s) =>
              s.status === 'done' || s.status.startsWith('skipped')
                ? ('done' as const)
                : s.status === 'failed'
                  ? ('warn' as const)
                  : ('todo' as const),
            ),
            ...(halted ? { note: t('wb.flow.stopped_note') } : {}),
          }
        : {}),
      ...(delivery && !waits ? { delivery } : {}),
      ...(second ? { second: { state: second.state, count: second.doubts.length } } : {}),
    });
    if (running) flow.push(...supplementFlow(r, t));
    flow.push(...lines(after));
    // steps that could not be run and started over, checks that sent the work back (06 §5.7, §5.8)
    for (const a of r.auto_retries)
      flow.push({
        kind: 'divider',
        text: t(a.returned ? 'wb.flow.auto_returned' : 'wb.flow.auto_retried', {
          at: shortTime(a.at, t),
          step: a.title ?? t(`wb.step.${a.key}`),
          reason: helpReasonText(a.error ?? '', t),
        }),
      });
    // open, and waiting for a plugin (docs/10 §13.6)
    for (const s of r.steps)
      if (s.waits)
        flow.push({
          kind: 'divider',
          text: t('wb.flow.step_waits', {
            step: s.title ?? t(`wb.step.${s.key}`),
            reason: helpReasonText(s.waits, t),
          }),
        });
    // taken over, or a stopped round: why, as a line under its steps (the steps row only shows what passed)
    if (taken && r === last)
      flow.push({
        kind: 'takeover',
        round: r.round_no,
        by: taken.by_name,
        byMe: taken.by_me,
        at: shortTime(taken.at, t),
        branch: taken.branch,
        checking: taken.checking,
        reason: r.status === 'needs_help' ? helpReasonText(r.reason ?? '', t) : null,
        canGiveBack: d.is_assignee,
      });
    else if (r.takeover && r.status === 'stopped')
      flow.push({
        kind: 'divider',
        text: t('wb.takeover.given_back', { name: r.takeover.by_name }),
      });
    else if (r.status === 'stopped' && r.reason === ROUND_STOPPED)
      flow.push({ kind: 'divider', text: t('wb.flow.round_stopped', { round: r.round_no }) });
    else if (r === last && missing)
      flow.push({
        kind: 'halted',
        missing,
        why: asked?.why ?? null,
        options: asked?.options ?? [],
        done: bar.filter((x) => x.step.status === 'done').map((x) => x.label),
        access: asked?.blocked === 'access',
        listening: !!asked,
        canAct: d.is_assignee,
      });
    else if (r === last && plan)
      flow.push({
        kind: 'plan',
        waiting: plan === 'waiting',
        sessionId: d.is_assignee ? d.round_task!.session_id : null,
      });
    else if (r === last && unpaid) flow.push({ kind: 'divider', text: t('wb.flow.no_credit') });
    else if (r.status === 'needs_help')
      flow.push({
        kind: 'divider',
        text: t('wb.step.needs_help', { reason: helpReasonText(r.reason ?? '', t) }),
      });
    if (r.review?.result === 'approved')
      flow.push({
        kind: 'divider',
        text: t(r.delivery?.diagnosis ? 'wb.flow.closed_no_code' : 'wb.flow.approved', {
          at: shortTime(r.review.at, t),
        }),
      });
  });
  // 还差一件事：回原平台确认 — under the approved line, alongside the release (05 step 13)
  const confirms = d.platform_confirms;
  const open = confirms.filter((c) => c.status === 'pending');
  const pc = open[0] ?? confirms[0];
  const platforms = [...new Set(confirms.map((c) => c.platform))].join(t('ob.list_sep'));
  if (open.length)
    flow.push({
      kind: 'platform',
      platform: platforms,
      items: confirms.map((c) => ({
        id: c.external_id,
        key: c.key,
        platform: c.platform,
        url: c.url,
        handler: c.handler_name,
        recalled: c.recalled,
        can: c.can,
        done:
          c.status === 'confirmed'
            ? [c.confirmed_by_name, c.confirmed_at && shortTime(c.confirmed_at, t)]
                .filter(Boolean)
                .join(' · ')
            : null,
      })),
    });
  else
    for (const c of confirms)
      flow.push({
        kind: 'divider',
        text: t(confirms.length > 1 ? 'same.platform.done' : 'wb.platform.done', {
          name: c.confirmed_by_name ?? '',
          platform: c.platform,
          key: c.key,
          at: c.confirmed_at ? shortTime(c.confirmed_at, t) : '',
        }),
      });
  // 原单撤回提醒 (M2k-1): when the collection found it, and what the fixer decided
  const sr = d.source_recall;
  const fixerNames = d.assignees.map((a) => a.display_name).join(t('ob.list_sep'));
  const recalled = !!sr && !sr.kept_at && d.status !== 'done';
  if (sr) {
    flow.push({
      kind: 'divider',
      text: t(`wb.recall.flow.${sr.kind}`, {
        at: shortTime(sr.at, t),
        platform: sr.platform,
        names: fixerNames,
      }),
      ...(recalled ? { tone: 'orange' as const } : {}),
    });
    if (sr.kept_at)
      flow.push({
        kind: 'divider',
        text: t('wb.recall.flow.kept', {
          at: shortTime(sr.kept_at, t),
          name: sr.kept_by_name ?? '',
        }),
      });
  }
  // the ticket AI answers below everything else: the newest is at the bottom
  if (o.ai) flow.push(...topicFlow(o.ai, t));
  // 缺修复人 belongs to the moment the report came in: before the rounds (01 §10.16)
  if (nofixer) {
    const platform = o.source?.platform ?? '';
    flow.unshift(
      ...(o.source && o.issue
        ? [
            {
              kind: 'divider' as const,
              text: t('wb.flow.collected', {
                at: shortTime(o.issue.created_at, t),
                source: o.source.name,
              }),
            },
          ]
        : []),
      {
        kind: 'nofixer',
        hasOwner: !!owner,
        body: owner
          ? t('wb.nofixer.body', { platform, name: owner.name, id: owner.id })
          : t('wb.nofixer.body_nobody', { platform }),
      },
    );
  }
  const card = last?.delivery ?? null;
  // nothing to release: the Bot concludes so (and waits for the fixer), or the ticket was closed so
  const noCode =
    d.close_reason === 'no_code_fix' || (d.status === 'in_review' && !!card?.diagnosis);
  // an approved change on its way out: the rail says where its release stands, as the Dock does
  const shipping = !recalled && !noCode && (d.status === 'approved' || d.status === 'done');
  const releaseMine = shipping && d.status === 'approved' && !o.rolledBack && !!o.release?.mine;
  const timeline: TicketDetailVM['rail']['timeline'] = [
    {
      tone: 'green',
      title: o.source ? t('wb.rail.collected', { source: o.source.name }) : t('wb.rail.created'),
      sub: d.rounds[0] ? shortTime(d.rounds[0].started_at, t) : '',
    },
  ];
  const latestTriage = o.triage?.latest ?? null;
  if (latestTriage) {
    const secs =
      latestTriage.started_at && latestTriage.finished_at
        ? Math.max(
            1,
            Math.round(
              (new Date(latestTriage.finished_at).getTime() -
                new Date(latestTriage.started_at).getTime()) /
                1000,
            ),
          )
        : null;
    timeline.push({
      tone:
        latestTriage.status === 'done'
          ? 'green'
          : latestTriage.status === 'failed'
            ? 'red'
            : 'blue',
      title: t(`wb.rail.triage.${latestTriage.status}`),
      sub:
        secs !== null
          ? t('wb.rail.triage.took_sec', {
              at: shortTime(latestTriage.finished_at!, t),
              sec: secs,
            })
          : shortTime(latestTriage.queued_at, t),
      current: latestTriage.status === 'running' || latestTriage.status === 'queued',
    });
  }
  for (const ir of o.triage?.info_requests ?? []) {
    if (ir.status === 'sent' || ir.status === 'pending_confirm' || ir.status === 'answered') {
      timeline.push({
        tone: ir.status === 'answered' ? 'green' : 'orange',
        title: t(
          ir.status === 'answered'
            ? 'wb.rail.info.answered'
            : ir.status === 'pending_confirm'
              ? 'wb.rail.info.pending_confirm'
              : 'wb.rail.info.sent',
        ),
        sub: shortTime(ir.answered_at ?? ir.sent_at ?? ir.created_at, t),
        current: ir.status === 'sent',
      });
    }
  }
  timeline.push(
    ...d.rounds.flatMap((r) => {
      const xs: TicketDetailVM['rail']['timeline'] = [];
      if (r.takeover)
        xs.push({
          tone: 'blue',
          title: t('wb.rail.taken', { round: r.round_no, name: r.takeover.by_name }),
          sub: shortTime(r.takeover.at, t),
        });
      // 独立复核 of the round's delivery (M2g), before what the reviewer made of it
      const sv = secondReviewVM(r, false, t);
      if (sv)
        xs.push({
          tone: SECOND_TONE[sv.state],
          title: t(`wb.rail.second.${sv.state}`, { n: sv.doubts.length }),
          sub:
            sv.state === 'pending'
              ? t('wb.rail.second.pending_sub', { min: sv.minutes })
              : t('wb.rail.second.took', {
                  at: shortTime(r.second_review!.at, t),
                  min: sv.minutes,
                }),
        });
      if (r.review)
        xs.push({
          tone: r.review.result === 'approved' ? 'green' : 'red',
          title: t(
            r.review.result === 'approved' && r.delivery?.diagnosis
              ? 'wb.rail.round_closed'
              : `wb.rail.round_${r.review.result}`,
            { round: r.round_no },
          ),
          sub: r.review.comment ? `“${r.review.comment.slice(0, 40)}”` : shortTime(r.review.at, t),
        });
      return xs;
    }),
  );
  if (last && !last.review)
    timeline.push(
      stopped
        ? {
            tone: 'red',
            title: t('wb.rail.now.stopped', { round: last.round_no }),
            sub: shortTime(last.started_at, t),
            current: !nofixer && !recalled,
          }
        : {
            tone: human ? 'blue' : unpaid ? 'orange' : TONE[d.status],
            title: t(
              human
                ? taken.checking
                  ? 'wb.rail.now.human_checking'
                  : 'wb.rail.now.human'
                : unpaid
                  ? 'wb.rail.now.no_credit'
                  : d.status === 'in_review' && !d.is_assignee
                    ? 'wb.status.in_review_other'
                    : `wb.rail.now.${d.status}`,
              { round: last.round_no },
            ),
            sub: shortTime(card?.delivered_at ?? taken?.at ?? last.started_at, t),
            current: !nofixer && !recalled,
          },
    );
  if (recalled)
    timeline.push({
      tone: 'orange',
      title: t(`wb.rail.recall.${sr.kind}`),
      sub: t('wb.rail.recall.sub', { at: shortTime(sr.at, t) }),
      current: true,
    });
  if (nofixer)
    timeline.push({
      tone: 'red',
      title: t('wb.rail.wait_fixer'),
      sub: t('wb.rail.wait_fixer.sub'),
      current: true,
    });
  const fixers = fixerNames;
  const lastSecond = last
    ? secondReviewVM(
        last,
        d.status === 'in_review' && d.is_assignee && last.status === 'delivered',
        t,
      )
    : undefined;
  const triageSuggested =
    latestTriage?.status === 'done'
      ? latestTriage.suggestions.find(
          (s) => s.key === 'assignee' && (!s.decision || s.decision.action === 'undone'),
        )
      : undefined;
  const triageSuggestedName =
    triageSuggested && typeof triageSuggested.display_value === 'string'
      ? triageSuggested.display_value
      : undefined;
  const waitingReporterMe = (o.triage?.info_requests ?? []).some(
    (ir) => ir.channel === 'in_app' && ir.status === 'sent' && ir.can_answer,
  );
  const shut = flow.findLast((x) => x.kind === 'log' && x.x.found > 0 && !x.x.can_see_raw);
  if (shut?.kind === 'log') shut.shut = true;
  const rail = lookupRail(o.lookups ?? [], t);
  const cause = card?.root_cause || null;
  const r1Queue = d.rounds[0]?.status === 'queued' ? (d.rounds[0].queue_reason ?? null) : null;

  return {
    id: d.source?.external_key ?? d.no,
    ...(d.source && o.source
      ? {
          source: {
            code: (d.source.external_key ?? o.source.platform).slice(0, 4).toUpperCase(),
            name: o.source.name,
            platform: o.source.platform,
            ...(o.source.icon ? { icon: o.source.icon } : {}),
            ...(d.source.url ? { url: d.source.url } : {}),
          },
        }
      : {}),
    ...(nofixer ? { fixerPending: true } : {}),
    ...(recalled
      ? {
          recall: {
            kind: sr.kind,
            platform: sr.platform,
            at: shortTime(sr.at, t),
            url: d.source?.url ?? null,
            canDecide: d.is_assignee,
            waiting: waitingNames(o.reports ?? [], o.me ?? '', t),
          },
        }
      : {}),
    title: d.title,
    priority: d.priority,
    ...(d.labels?.length ? { labels: d.labels } : {}),
    metaAfter: [
      o.projectName,
      t(`item_kind.${d.kind}.name`),
      ...(fixers && !nofixer ? [t('wb.meta.fixers', { fixers })] : []),
      ...(d.owner_likely && d.is_assignee && d.status !== 'done' ? [t('wb.meta.yours')] : []),
    ].join(' · '),
    ...(d.source ? {} : { manual: true }),
    state: waitingReporterMe
      ? { tone: 'orange', text: t('triage.pill.waiting_me') }
      : (r1Queue === 'waiting_owner' || nofixer) && latestTriage?.status === 'done'
        ? { tone: 'orange', text: t('triage.pill.waiting_owner_triaged') }
        : r1Queue === 'waiting_owner'
          ? { tone: 'orange', text: t('triage.pill.waiting_owner') }
          : r1Queue === 'waiting_triage'
            ? { tone: 'blue', text: t('triage.pill.waiting_triage') }
            : nofixer
              ? { tone: 'red', text: t('wb.nofixer.state') }
              : missing
                ? { tone: 'orange', text: t('wb.status.missing', { what: missing }) }
                : taskAsking && plan === 'waiting'
                  ? { tone: 'orange', text: t('wb.status.plan_waiting') }
                  : taskAsking
                    ? { tone: 'orange', text: t('wb.status.task_asking') }
                    : unpaid
                      ? { tone: 'orange', text: t('wb.status.no_credit') }
                      : releaseMine
                        ? { tone: 'orange', text: o.release!.text }
                        : d.status === 'approved' && open.length
                          ? { tone: 'green', text: t('wb.status.approved_platform') }
                          : d.status === 'in_review' && !d.is_assignee && fixers
                            ? { tone: 'gray', text: t('wb.status.in_review_by', { who: fixers }) }
                            : {
                                tone: human ? 'blue' : TONE[d.status],
                                text: t(
                                  human
                                    ? taken.checking
                                      ? 'wb.status.human_checking'
                                      : 'wb.status.human'
                                    : d.status === 'done' && noCode
                                      ? 'wb.status.done_no_code'
                                      : d.status === 'in_review' && noCode
                                        ? 'wb.status.in_review_no_code'
                                        : `wb.status.${d.status}`,
                                  { round: d.current_round },
                                ),
                              },
    counts: {
      code: card ? card.repos.reduce((n, r) => n + r.files.length, 0) : 0,
      evidence: card ? card.screenshots.length + card.videos.length : 0,
    },
    ...(noCode ? { noCode } : {}),
    ...(result ? { result } : {}),
    flow,
    composer: {
      running: !!o.ai?.detail?.turn,
    },
    rail: {
      ...(rail ? { logs: { ...rail, cause, code: cause && codePlace(cause) } } : {}),
      ...(last?.acceptance && !result ? { acceptance: last.acceptance } : {}),
      ...(result && last
        ? {
            result: resultRail(
              d,
              last,
              {
                projectName: o.projectName,
                source: o.source?.name ?? null,
                owners: d.is_assignee ? t('wb.result.you') : fixerNames,
              },
              t,
            ),
          }
        : {}),
      ...(d.completion?.can
        ? {
            completion: {
              prodLive: d.completion.prod_live,
              delivered: d.completion.delivered,
              hasProd: d.completion.stages.production,
              releasing: d.completion.releasing,
              ...(d.completion.platform_confirmed === null
                ? {}
                : { platformConfirmed: d.completion.platform_confirmed }),
            },
          }
        : {}),
      ...(d.source || triageSuggestedName
        ? {
            who: {
              fixer: nofixer ? null : fixers || null,
              ...(nofixer
                ? {
                    owner: owner
                      ? `${owner.name} · ${owner.id} · ${t('wb.rail.unlinked')}`
                      : t('wb.rail.nobody'),
                  }
                : {}),
              ...(triageSuggestedName ? { suggested: triageSuggestedName } : {}),
            },
          }
        : {}),
      ...(d.source_fields && o.source
        ? {
            sourceFields: {
              from: t('wb.rail.source_from', { name: o.source.name }),
              items: d.source_fields.items.map((f) => ({
                name: f.name,
                value: f.values.map((v) => v.text).join(t('ik.sep')) || null,
              })),
              // a finished ticket no longer follows its report
              note: t(d.status === 'done' ? 'wb.rail.source_at_done' : 'wb.rail.source_at', {
                at: shortTime(d.source_fields.updated_at, t),
                platform: o.source.platform,
              }),
            },
          }
        : {}),
      ...(d.plugin_data.length
        ? {
            pluginData: d.plugin_data.map((x) => ({
              key: `${x.module_id}/${x.key}`,
              name: x.title,
              value:
                typeof x.value === 'boolean'
                  ? t(x.value ? 'mk.lk.yes' : 'mk.lk.no')
                  : x.type === 'datetime'
                    ? shortTime(String(x.value), t)
                    : String(x.value),
              long: x.type === 'text',
              note: [
                x.module_name,
                ...(x.live
                  ? [x.by, shortTime(x.updated_at, t)].filter((s) => s !== null)
                  : [t('wb.rail.plugin_data_off')]),
              ].join(' · '),
            })),
          }
        : {}),
      ...(nofixer ? { fixerTip: true } : {}),
      ...(latestTriage?.status === 'done' ? { triageTip: true } : {}),
      timeline,
      env: {
        test: o.env ? o.env.entry_url.replace(/^https?:\/\//, '') : t('wb.rail.none'),
        prod: o.release?.prod ?? t('wb.rail.none'),
        tester: o.release?.tester ?? t('wb.rail.none'),
      },
      progress: {
        codeReviewWaiting: d.status === 'in_review' && d.is_assignee && !noCode,
        ...(d.completion && !d.completion.stages.test && !d.completion.stages.production
          ? { trunk: true }
          : {}),
        ...(noCode || d.status === 'approved' || d.status === 'done'
          ? { codeReview: t(noCode ? 'wb.rail.code_review_none' : 'wb.rail.code_review_passed') }
          : {}),
        release:
          shipping && o.rolledBack
            ? t('wb.rail.release_rolled_back')
            : shipping && o.release
              ? o.release.text
              : t(
                  recalled
                    ? `wb.rail.release_locked.${sr.kind}`
                    : noCode
                      ? 'wb.rail.release_none'
                      : d.status === 'approved'
                        ? 'wb.rail.release_ready'
                        : 'wb.rail.not_started',
                ),
        ...(recalled ? { releaseLocked: true } : {}),
        ...(releaseMine ? { releaseMine } : {}),
        ...(lastSecond
          ? {
              second: {
                text: t(`wb.rail.second.progress.${lastSecond.state}`, {
                  n: lastSecond.doubts.length,
                }),
                tone:
                  lastSecond.state === 'found' || lastSecond.state === 'failed'
                    ? ('orange' as const)
                    : lastSecond.state === 'clean'
                      ? ('green' as const)
                      : ('muted' as const),
              },
            }
          : {}),
        platform: recalled
          ? t('wb.rail.platform_recalled')
          : !d.source && !pc
            ? t('wb.rail.platform_none')
            : open.length
              ? confirms.length > 1
                ? t('same.platform.left', { n: open.length })
                : t('wb.rail.platform_waiting')
              : pc
                ? t('wb.rail.platform_done', {
                    at: pc.confirmed_at ? shortTime(pc.confirmed_at, t) : '',
                  })
                : t(
                    noCode || d.status === 'approved' || d.status === 'done'
                      ? 'wb.rail.platform_not_needed'
                      : 'wb.rail.not_started',
                  ),
        ...(open.length ? { platformPending: true } : {}),
        // several: each has its own button in the conversation
        ...(open.length === 1 && confirms.length === 1 && open[0]!.can
          ? { confirm: { id: open[0]!.external_id, url: open[0]!.url } }
          : {}),
      },
      ...(last?.executor === 'bot' && d.status !== 'done' ? { used: usedVM(d, last, t) } : {}),
      ...(canTake
        ? {
            next: {
              round: last.round_no,
              now: d.status === 'needs_help' ? ('stuck' as const) : ('fixing' as const),
            },
          }
        : stopped && d.is_assignee
          ? { next: { round: last.round_no, now: 'stopped' as const } }
          : {}),
      ...(d.reopen ? { reopen: { outdated: d.reopen.outdated } } : {}),
      ...(recalled && d.is_assignee ? { recallTip: true } : {}),
      ...(lastSecond?.state === 'found' && lastSecond.canAct && lastSecond.open
        ? { doubtTip: true }
        : {}),
      ...(pc ? { afterConfirm: platforms } : {}),
    },
  };
}
