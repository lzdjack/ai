// From the delivery read model (core-protocol DeliveryView) to the release tab's view model (01 §12.2,
// §12.3, §12.5). Pure: what is shown is computed from the flow's node runs, MRs, release tasks and test
// records on every read; nothing here decides what the caller may do — `can` does.
import {
  approvalStage,
  DELIVERY_STEPS,
  deliveryStepKey,
  type DeliveryNodeView,
  type DeliveryView,
  type PersonalAccountRow,
  type ReleaseStage,
  type ReleaseStepView,
  type ReleaseTaskView,
  type TicketDetail,
  pluginUnsure,
  reasonText,
} from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';
import { parsePatch } from '../../diff-map.ts';
import { policyText } from '../../policy-text.ts';
import { shortTime } from '../../ticket-map.ts';

export type StepTone = 'ok' | 'run' | 'err' | 'wait' | 'you';
export type TagTone = 'blue' | 'green' | 'orange' | 'red' | 'teal' | 'gray';

export type WaitBannerVM =
  | { kind: 'no_release_runner'; title: string; body: string; action: string }
  /** a plugin's step waits, or stopped: `retry` is its key when the caller may run it again */
  | {
      kind: 'plugin';
      title: string;
      body: string;
      retry: string | null;
      unsure: boolean;
      asks?: true;
    };

export interface TrunkStepVM {
  name: string;
  tone: StepTone;
  sub: string;
  tag?: { tone: TagTone; text: string };
}

export interface TrunkVM {
  title: string;
  /** what this flow leaves out, said before anything ran */
  subtitle: string | null;
  pill: { tone: TagTone; text: string };
  steps: TrunkStepVM[];
  mr: { pair: string; url: string | null; openLabel: string } | null;
  /** several repositories are merged one after another: each one's own reviewers and state */
  repos:
    | {
        name: string;
        sub: string;
        tag: { tone: TagTone; text: string };
        url: string | null;
      }[]
    | null;
  startBtn: { kind: 'start' | 'main'; label: string } | null;
  beforeFoot: string | null;
  rail: {
    title: string;
    reviewed: boolean;
    merged: boolean;
    canComplete: boolean;
    releasing: boolean;
    platformConfirmed?: boolean;
    hint: string;
  };
}

export interface ReleaseVM {
  stage: 'test' | 'production';
  title: string;
  meta: string;
  history: number;
  pill: { tone: TagTone; text: string };
  /** shown whenever an active delivery step is waiting for an online release executor */
  waitBanner: WaitBannerVM | null;
  /** non-null when the project workflow is single-trunk (no test / production env stages) */
  trunk: TrunkVM | null;
  envs: {
    name: string;
    on: boolean;
    tag: { tone: TagTone; text: string };
    from: string;
    /** the version this ticket released, taken off by an emergency rollback */
    fromStruck?: boolean;
    /** the new version, or a hint like 打包后读出 */
    to?: { text: string; mono: boolean; struck?: boolean };
    note: string;
  }[];
  steps: { name: string; tone: StepTone; sub: string }[];
  /** production was rolled back past this ticket's release: what is live instead, and why */
  rollback: { id: string; title: string; sub: string } | null;
  pkg:
    | {
        kind: 'rows';
        title: string;
        ref: string;
        /** change: the row links to the ticket's change */
        rows: { tone: 'ok' | 'blue'; title: string; sub: string; change?: boolean }[];
      }
    | { kind: 'failure'; title: string; lines: { text: string; err?: boolean }[]; copy: string }
    | {
        /** the merge ran into its target branch (06 §6.5, PC-发布-测试分支冲突, PC-合回主分支-主分支冲突) */
        kind: 'conflict';
        title: string;
        ref: string;
        rows: { tone: 'red' | 'warn' | 'ok' | 'blue'; mark?: string; title: string; sub: string }[];
        /** into a test branch: the port/ branch it was resolved on and what resolving changed */
        port?: { branch: string; files: ResolutionFile[] };
      };
  side:
    | {
        kind: 'tester';
        hint?: string;
        tester: { id: string | null; name: string; sub: string };
        /** before the release starts the tester can be changed */
        pick?: { options: { id: string; name: string }[] };
        start?: {
          label: string;
          account?: string;
          who: string;
          enabled: boolean;
          /** what the project still has to set up before it can start; null: nothing */
          missing: string | null;
        };
        entry?: { url: string };
        note?: string;
      }
    | {
        kind: 'review';
        waiting: string;
        /** who: the avatar's name */
        reviewer: { name: string; who: string; sub: string };
        actions?: { account?: string };
        note: string;
        /** the note goes above the buttons: a conflict resolved on a port branch is read before deciding */
        noteFirst: boolean;
        head: string;
      }
    | {
        /** a step of the template waits for a person in charge (人工确认, PC-发布-负责人审批) */
        kind: 'approval';
        /** the template's own name of the step */
        title: string;
        waiting: string;
        approver: { name: string; who: string; sub: string };
        desc: string;
        canAct: boolean;
        note: string;
      }
    | { kind: 'retry'; tester: { name: string; sub: string }; label: string; note: string }
    | { kind: 'notify'; names: string; who: string; note: string }
    | {
        /** the merge back ran into main: the next round resolves it */
        kind: 'next_round';
        title: string;
        tag: { tone: TagTone; text: string } | null;
        what: string;
        sub: string;
        note: string;
        open: string;
      };
  table: {
    note: string;
    rows: {
      stage: string;
      what: string;
      time: string;
      result: { tone: TagTone; text: string };
      /** a red result that is not a failure of this step (an emergency rollback) */
      calm?: boolean;
    }[];
  };
  rail: {
    /** 测试记录, or while an approval step waits 审批记录 */
    title: string;
    /** shown under the records */
    hint?: string;
    records: {
      tone: TagTone;
      tag: string;
      version: string;
      who: string;
      comment?: string;
      /** the caller is this version's tester and it waits on them */
      decide?: string;
    }[];
    highlightRecords: boolean;
    /** you: waits on a person now; main: the merge back, with its button */
    gates: { label: string; ok: boolean; you?: boolean; main?: boolean }[];
    mainRequest?: { label: string; note: string };
    showProd: boolean;
    prod: { enabled: boolean; account?: string; who: string };
    highlightProd: boolean;
    log: { ts: string; text: string }[];
    /** what stands in the log's place while it has no line */
    logEmpty: string;
  };
  /** a cross-repo bundle in this environment (06 §7.4 item 3): its units in dependency order */
  bundle: BundleVM | null;
  /** node key to retry from */
  retryKey: string | null;
  /** the MR the caller reviews (its head is what they approve) */
  reviewHead: string | null;
  /** whose side a removed line of a resolution was on, when it was not this ticket's */
  conflictTheirs: string;
}

/** One file of a conflict's resolution: what resolving changed against git's own merge. */
export interface ResolutionFile {
  path: string;
  add: number;
  del: number;
  /** side: whose line a removed one was in the conflict (this ticket's, or the target branch's) */
  lines: { kind: 'add' | 'del' | 'ctx'; text: string; side?: 'ours' | 'theirs' }[];
}

/**
 * A remerge diff (`git show --remerge-diff`) as the release tab draws it: the conflict markers are
 * left out, the lines between them say which side they came from.
 */
export function resolutionFiles(diff: string): ResolutionFile[] {
  return diff
    .split(/^diff --git /m)
    .slice(1)
    .map((chunk) => {
      const path = /^\+\+\+ b\/(.+)$/m.exec(chunk)?.[1] ?? /^a\/(\S+)/.exec(chunk)?.[1] ?? '';
      const at = chunk.search(/^@@ /m);
      const lines: ResolutionFile['lines'] = [];
      let side: 'ours' | 'theirs' | 'base' | undefined;
      for (const h of at < 0 ? [] : parsePatch(chunk.slice(at)))
        for (const l of h.lines) {
          const mark = /^(<{7}|\|{7}|={7}|>{7})( |$)/.exec(l.text)?.[1]?.[0];
          if (l.kind === 'del' && mark) {
            side =
              mark === '<' ? 'ours' : mark === '|' ? 'base' : mark === '=' ? 'theirs' : undefined;
            continue;
          }
          if (l.kind === 'del' && side === 'base') continue;
          lines.push({
            kind: l.kind,
            text: l.text,
            ...(l.kind === 'del' && (side === 'ours' || side === 'theirs') ? { side } : {}),
          });
        }
      return {
        path,
        add: lines.filter((l) => l.kind === 'add').length,
        del: lines.filter((l) => l.kind === 'del').length,
        lines,
      };
    })
    .filter((f) => f.path);
}

export interface BundleUnitVM {
  id: string;
  /** the repo's short name (path without the group) */
  name: string;
  repo: string;
  kind: string;
  /** library: the branch it merges to; others: live → new version */
  ver: { from: string; to: string; strong: boolean; pre?: string } | { text: string };
  tag: { tone: TagTone; text: string };
  tone: 'ok' | 'err' | 'wait' | 'run';
  lines: { tone: 'ok' | 'err' | 'run' | 'off'; text: string }[];
  /** dependency depth (0: links to nothing in the bundle) and place in that column */
  col: number;
  row: number;
  /** ids of the units it links to */
  after: string[];
}
export interface BundleVM {
  no: string;
  meta: string;
  pill: { tone: TagTone; text: string };
  units: BundleUnitVM[];
  /** the unit that failed and the step, for the failure title and the retry button */
  failed: { title: string; retry: string; note: string } | null;
  /** a unit held until someone who may release it carries it on (rule ④); no design image yet */
  relay: { title: string; action: string; note: string } | null;
  notify: { sent: boolean; text: string; versions: string };
  open: {
    name: string;
    repo: string;
    from: string;
    to: string;
    tag: { tone: TagTone; text: string };
  }[];
}

const hm = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const hms = (iso: string) => {
  const d = new Date(iso);
  return `${hm(iso)}:${String(d.getSeconds()).padStart(2, '0')}`;
};
const sha7 = (s: string | null | undefined) => (s ? s.slice(0, 7) : '');
/** 21:04 today, 昨天 21:04, or 12-20 21:04 */
const when = (iso: string | null | undefined, t: Translate) => {
  if (!iso) return '';
  const short = shortTime(iso, t);
  return short.includes(hm(iso)) ? short : `${short} ${hm(iso)}`;
};
/** 21:04–21:06, the day in front when it is not today's; the end's too when it is another day */
const span = (from: string, to: string, t: Translate) => {
  const [a, b] = [when(from, t), when(to, t)];
  if (a === b) return a;
  const sameDay = new Date(from).toDateString() === new Date(to).toDateString();
  return `${a}–${sameDay ? hm(to) : b}`;
};
/** 「林某通过 · 21:04」: a line and when (or how long), the second left out when unknown */
const withAt = (line: string, at: string) => (at ? `${line} · ${at}` : line);

/** 「tita release --app x --env TEST」 → 「tita release」; 「test · pnpm build」 → 「pnpm build」 */
const shortCmd = (c: string | null | undefined) =>
  c ? c.split(' · ').pop()!.split(' ').slice(0, 2).join(' ') : '';

function took(t: Translate, a: string | null, b: string | null) {
  if (!a || !b) return '';
  const s = Math.max(1, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000));
  return s < 60 ? t('rel.took_s', { s }) : t('rel.took_ms', { m: Math.floor(s / 60), s: s % 60 });
}

const NODE_ORDER: DeliveryNodeView['status'][] = [
  'failed',
  'waiting_human',
  'running',
  'pending',
  'cancelled',
  'done',
  'skipped',
];

function groupTone(nodes: DeliveryNodeView[]): StepTone {
  if (nodes.some((n) => n.status === 'failed')) return 'err';
  if (nodes.some((n) => n.status === 'waiting_human')) return 'you';
  if (nodes.length && nodes.every((n) => n.status === 'done')) return 'ok';
  if (nodes.some((n) => n.status === 'running' || n.status === 'done')) return 'run';
  return 'wait';
}

/** The first line of a step error that a person can act on (engine errors can be long). */
const errLine = (s: string | null) => {
  const l = (s ?? '').split('\n')[0]!.trim();
  return l.length > 60 ? `${l.slice(0, 60)}…` : l;
};

/** The plugin's step this release stands at. */
const pluginStop = (d: DeliveryView) =>
  d.flow?.status === 'running'
    ? d.nodes.find((x) => x.node_kind === 'plugin_step' && x.error !== null)
    : undefined;

/** The plugin's step that waits for somebody to answer its card. */
const pluginAsks = (d: DeliveryView) =>
  d.flow?.status === 'running' ? d.nodes.find((x) => x.asks) : undefined;

/** What that step waits for, or why it stopped (docs/10 §13.6). */
function pluginBanner(
  d: DeliveryView,
  t: Translate,
  name: (id: string) => string,
): WaitBannerVM | null {
  const asks = pluginAsks(d)?.asks;
  if (asks)
    return {
      kind: 'plugin',
      title: t('release.plugin.asks', { who: asks.user_ids.map(name).join(t('ob.list_sep')) }),
      body: t('release.plugin.asks_sub', { plugin: asks.plugin, title: asks.title }),
      retry: null,
      unsure: false,
      asks: true,
    };
  const n = pluginStop(d);
  if (!n) return null;
  const failed = n.status === 'failed';
  return {
    kind: 'plugin',
    title: t(failed ? 'release.plugin.stopped' : 'release.plugin.waits', { step: n.title ?? '' }),
    body: [reasonText(n.error!, t), failed && !d.can.retry ? t('rel.retry.no_right') : '']
      .filter(Boolean)
      .join(t('rel.sentence_sep')),
    retry: failed && d.can.retry === n.key ? n.key : null,
    unsure: pluginUnsure(n.error),
  };
}

export function releaseVM(
  view: DeliveryView,
  o: {
    ticket: TicketDetail;
    me: string;
    accounts: PersonalAccountRow[];
    /** optional workspace connectors so MR links name the actual code platform (never hardcoded) */
    connectors?: { id: string; name: string }[];
    members: { id: string; name: string }[];
    tester: string | null;
    /** the stage to show (the Dock list opens one environment); otherwise the one under way */
    stage?: ReleaseStage;
    t: Translate;
  },
): ReleaseVM {
  const { t } = o;
  // a merge refused for a conflict is no failure to retry (06 §6.5): into a test branch the trial
  // merge runs again, into main the next round resolves it
  const d: DeliveryView = {
    ...view,
    nodes: view.nodes.map((n) =>
      n.status === 'failed' && n.conflict ? { ...n, status: 'cancelled', error: null } : n,
    ),
  };
  const name = (id: string | null | undefined) =>
    id ? (id === o.me ? t('rel.you') : (d.people[id] ?? t('rel.someone'))) : t('rel.someone');
  const plain = (id: string | null | undefined) => (id ? (d.people[id] ?? '') : '');
  // a bundle runs each step once per unit (`test_build@<repo>`): a step stands where its least
  // finished unit stands
  const byStep = (k: string) => d.nodes.filter((n) => deliveryStepKey(n.key) === k);
  const node = (k: string) =>
    byStep(k).sort((a, b) => NODE_ORDER.indexOf(a.status) - NODE_ORDER.indexOf(b.status))[0];
  const nodesOf = (ks: string[]) => ks.flatMap(byStep);
  const testEnv = d.environments.find((e) => e.tier === 'test_gate');
  const prodEnv = d.environments.find((e) => e.tier === 'production');
  const cfg = d.config;
  // a project without a release configuration: say so where the name would stand, never leave a gap
  const testBranch = cfg?.test_branch || t('rel.branch.test_unset');
  const mainBranch = cfg?.main_branch || t('rel.branch.main_unset');
  const unset = t('rel.env.tag.not_set');
  const stageBranch = (st: string) => (st === 'test' ? testBranch : mainBranch);
  const people = d.people;
  const account = (connectorId: string | null | undefined) => {
    const a = o.accounts.find((x) => x.connector_id === connectorId);
    return a?.account
      ? t('rel.account_line', {
          connector: a.connector_name,
          who: a.account.identity ?? a.account.hint,
        })
      : undefined;
  };
  const round = d.flow?.round_no ?? o.ticket.current_round;
  const rd = o.ticket.rounds.find((r) => r.round_no === round);
  const fix = rd?.delivery?.repos[0];
  const files = rd?.delivery?.repos.reduce((n, r) => n + r.files.length, 0) ?? 0;

  const flowTasks: ReleaseTaskView[] = d.flow
    ? d.release_tasks.filter((x) => x.flow_id === d.flow!.id)
    : [];
  const taskOf = (envId: string | undefined) =>
    [...flowTasks].reverse().find((x) => x.environment.id === envId) ?? null;
  const testTask = d.flow ? taskOf(testEnv?.id) : null;
  const prodTask = d.flow ? taskOf(prodEnv?.id) : null;
  // an emergency rollback took this ticket's change off production
  const rolled =
    prodTask?.status === 'effective' && prodEnv?.rolled_back?.covers_ticket
      ? prodEnv.rolled_back
      : null;
  const readback = rolled ? t(`rel.rb.readback.${rolled.readback}`) : '';
  const rolledNote = rolled
    ? `${plain(rolled.operator_id)} · ${shortTime(rolled.finished_at, t)}`
    : '';
  const rolledCard = (nm: string): ReleaseVM['envs'][number] => ({
    name: nm,
    on: true,
    tag: { tone: 'red', text: t('rel.env.tag.rolled_back') },
    from: prodTask?.version ?? '',
    fromStruck: true,
    to: { text: rolled?.to_version ?? t('rel.env.none'), mono: true },
    note: rolledNote,
  });
  // the rollback's own lines at the end of the log: who started it, the provider went back, read back
  const rollbackLog = (r: NonNullable<typeof rolled>) => {
    const provider = o.accounts.find(
      (x) => x.connector_id === cfg?.provider_connector_id,
    )?.connector_name;
    return [
      {
        ts: hms(r.started_at),
        text: t('rel.log.rb_start', {
          who: plain(r.operator_id),
          env: prodEnv?.env_code ?? prodEnv?.name ?? '',
          version: r.to_version ?? '',
        }),
      },
      {
        ts: hms(r.finished_at),
        text: provider ? t('rel.log.rb_done', { provider }) : t('rel.log.rb_done_plain'),
      },
      {
        ts: hms(r.finished_at),
        text: `${t(`rel.rb.readback.${r.readback}`)}${r.readback === 'matched' ? ' ✓' : ''}`,
      },
    ];
  };
  const toEnvMr = d.merge_requests.filter((m) => m.direction === 'to_env').at(-1);
  const toMainMr = d.merge_requests.filter((m) => m.direction === 'to_main').at(-1);

  // the template may leave stages out (06 §5.1a, §17.1 item 5): the server says which ones it runs
  const inPlan = (k: string) => node(k) !== undefined && node(k)!.status !== 'skipped';
  const hasTest = d.stages.test;
  const hasProd = d.stages.production;
  const trunkOnly = !hasTest && !hasProd;
  const codePlatformName =
    o.connectors?.find((c) => c.id === cfg?.code_connector_id)?.name ??
    o.accounts.find((a) => a.connector_id === cfg?.code_connector_id)?.connector_name ??
    t('rel.mr.platform_default');
  const waitingRunnerNode =
    d.flow?.status === 'running'
      ? d.nodes.find(
          (n) =>
            (n.status === 'running' || n.status === 'waiting_human') &&
            n.wait_reason === 'no_release_runner',
        )
      : undefined;
  let waitBanner: WaitBannerVM | null = waitingRunnerNode
    ? {
        kind: 'no_release_runner',
        title: t('release.wait.no_release_runner.title'),
        body: t('release.wait.no_release_runner.body'),
        action: t('release.wait.go_executors'),
      }
    : pluginBanner(d, t, name);
  // one click releases to production and merges to main with it (06 §16.20.1 U9)
  const prodAsk = node('prod_request');
  const once = !inPlan('main_request') && inPlan('prod_request') && hasTest;
  const mainStarted = (once ? prodAsk : node('main_request'))?.status === 'done';
  // an approval step (人工确认) waiting on its approvers, and the environment it holds up
  const keys = d.nodes.map((n) => n.key);
  const waitingGate =
    d.flow?.status === 'running'
      ? d.nodes.find((n) => n.stage === 'approval' && n.status === 'waiting_human')
      : undefined;
  const gateStage = waitingGate ? approvalStage(keys, waitingGate.key) : null;
  const stage: ReleaseVM['stage'] =
    o.stage ?? gateStage ?? (mainStarted || !hasTest ? 'production' : 'test');
  const gate = gateStage === stage ? waitingGate : undefined;
  const gateName = (n: DeliveryNodeView) =>
    n.step === 'upgrade_review' ? t('rel.approval.upgrade') : (n.title ?? t('rel.approval.step'));
  const groups = DELIVERY_STEPS[stage].map((g) => [...g]);
  // retest passed and the merge back not asked for yet: the production release waits on that
  const awaitingMain =
    stage === 'production' &&
    d.flow?.status === 'running' &&
    inPlan('main_request') &&
    !mainStarted;
  // the click that releases merges it back too: nobody is asked to review it before that
  const withProd = stage === 'production' && once && !mainStarted;
  const awaitingProd = withProd && d.flow?.status === 'running';
  const cancelled = d.flow?.status === 'cancelled';
  const mrPrefix = stage === 'test' ? 'test' : 'main';
  const conflictNode = nodesOf([`${mrPrefix}_mr_trial`, `${mrPrefix}_mr_merge`]).find(
    (n) => n.conflict,
  );
  const conflict = conflictNode?.conflict ?? null;
  // into a test branch: resolved on a port/ branch, the MR goes from there
  const port = stage === 'test' && conflict?.port_branch ? conflict : null;
  // into main: this release ended, the next round merges main into fix/ and resolves it
  const mainConflict = stage === 'production' && cancelled && !!conflict;
  const nextNo = round + 1;
  const nextRound = mainConflict ? o.ticket.rounds.find((r) => r.round_no === nextNo) : undefined;
  const task = stage === 'test' ? testTask : prodTask;
  const mr = stage === 'test' ? toEnvMr : toMainMr;
  const env = stage === 'test' ? testEnv : prodEnv;
  const other = stage === 'test' ? prodEnv : testEnv;
  // only this stage's failure: the other environment's card is not where it is retried
  const failed = d.nodes.find(
    (n) =>
      n.status === 'failed' &&
      d.flow?.status === 'running' &&
      groups.flat().includes(deliveryStepKey(n.key)),
  );
  const stepOf = (slot: ReleaseStepView['slot']) =>
    task?.steps.filter((s) => s.slot === slot).at(-1) ?? null;
  const retest = node('retest');
  const passedRec = d.test_records.find(
    (r) => r.result === 'passed' && r.release_task_id === testTask?.id,
  );

  // —— stepper ——
  const reviewersOf = (prefix: 'test' | 'main') =>
    // the MR's own repository decides (06 §7.1); before anything started, the main repository's
    node(`${prefix}_mr_review`)?.approvers ??
    (prefix === 'test' ? cfg?.test_reviewers : cfg?.main_reviewers);
  const reviewers = reviewersOf(stage === 'test' ? 'test' : 'main');
  const groupNodes = groups.map(nodesOf);
  const stepNames =
    stage === 'test'
      ? [
          'rel.step.merge_test',
          'rel.step.build',
          'rel.step.release_test',
          'rel.step.verify',
          'rel.step.notify_tester',
        ]
      : [
          'rel.step.merge_main',
          'rel.step.build',
          'rel.step.release_prod',
          'rel.step.verify',
          'rel.step.notify',
        ];
  const steps = groupNodes.map((ns, i) => {
    const tone: StepTone = d.flow ? groupTone(ns) : 'wait';
    const err = ns.find((n) => n.status === 'failed');
    let sub: string;
    if (err) sub = errLine(err.error);
    else if (i === 0)
      sub =
        tone === 'ok'
          ? t('rel.sub.reviewed', { who: plain(mr?.reviewer_id) })
          : tone === 'you'
            ? t(port ? 'rel.sub.port_review_branch' : 'rel.sub.waiting_review_branch', {
                who: d.can.review_mr ? t('rel.you') : policyText(reviewers, people, t),
              })
            : ns.some((n) => n.key.includes('_mr_trial') && n.status === 'running')
              ? t('rel.sub.trial', {
                  branch: stageBranch(stage),
                })
              : withProd
                ? t('rel.sub.with_prod')
                : reviewers
                  ? t('rel.sub.mr_by', { who: policyText(reviewers, people, t) })
                  : 'MR';
    else if (i === 1) {
      const b = stepOf('build');
      sub =
        tone === 'ok'
          ? [
              shortCmd(b?.command) || t('rel.sub.build'),
              took(t, ns[0]?.started_at ?? null, ns.at(-1)?.finished_at ?? null),
            ]
              .filter(Boolean)
              .join(' · ')
          : tone === 'run'
            ? t('rel.sub.building')
            : t('rel.sub.build');
    } else if (i === 2) {
      const r = stepOf('release');
      sub =
        tone === 'ok'
          ? [
              shortCmd(r?.command) || t('rel.sub.release'),
              took(t, ns[0]?.started_at ?? null, ns[0]?.finished_at ?? null),
            ]
              .filter(Boolean)
              .join(' · ')
          : t('rel.sub.release');
    } else if (i === 3)
      sub =
        tone === 'ok'
          ? t('rel.sub.verified')
          : tone === 'run'
            ? t('rel.sub.verifying')
            : t('rel.sub.verify');
    else
      sub =
        tone === 'ok'
          ? stage === 'test'
            ? t('rel.sub.notified', { who: plain(d.tester_id), at: when(ns[0]?.finished_at, t) })
            : t('rel.sub.notified_all')
          : failed
            ? t('rel.sub.not_sent')
            : t('rel.sub.notify');
    if (!err && failed && tone === 'wait' && i !== 4) sub = t('rel.sub.not_run');
    if (gate && i === 0 && tone === 'wait') sub = t('rel.sub.after_approval');
    if (mainConflict && tone !== 'ok') {
      // the merge back ran into main: the steps after it wait for the next round
      if (i === 0)
        return {
          name: t(stepNames[i]!),
          tone: 'err' as StepTone,
          sub: t('rel.sub.main_conflict', { n: nextNo }),
        };
      return { name: t(stepNames[i]!), tone: 'wait' as StepTone, sub };
    }
    if (cancelled && tone !== 'ok') {
      // a flow sent back: the MR step shows who sent it back, the rest never ran
      if (i === 0 && mr?.state === 'rejected')
        return {
          name: t(stepNames[i]!),
          tone: 'err' as StepTone,
          sub: t('rel.sub.mr_rejected', { who: plain(mr.reviewer_id) }),
        };
      return {
        name: t(stepNames[i]!),
        tone: 'wait' as StepTone,
        sub: t(i === 4 ? 'rel.sub.not_sent' : 'rel.sub.not_run'),
      };
    }
    return { name: t(stepNames[i]!), tone, sub };
  });

  // —— status pill, title, meta ——
  const envName = env?.name ?? t(stage === 'test' ? 'rel.env.test' : 'rel.env.prod');
  const done = steps.filter((s) => s.tone === 'ok').length;
  const failedStep = steps.find((s) => s.tone === 'err');
  // nobody here may start it again: it says whom to ask, instead of a button that does nothing
  if (failed && !waitBanner && !d.can.retry)
    waitBanner = {
      kind: 'plugin',
      title: t('rel.retry.failed', { step: failedStep?.name ?? '' }),
      body: t('rel.retry.no_right'),
      retry: null,
      unsure: false,
    };
  let pill: ReleaseVM['pill'];
  const rejectedTest =
    testTask?.status === 'retest_rejected' ||
    d.test_records.some((r) => r.result === 'rejected' && r.release_task_id === testTask?.id);
  if (!d.flow) pill = { tone: 'gray', text: t('rel.pill.before') };
  else if (stage === 'test' && retest?.status === 'done')
    pill = { tone: 'green', text: t('rel.pill.retest_passed') };
  else if (mainConflict) pill = { tone: 'red', text: t('rel.pill.main_conflict') };
  else if (cancelled)
    pill =
      mr?.state === 'rejected' || (stage === 'test' && rejectedTest)
        ? { tone: 'red', text: t('rel.pill.rejected') }
        : { tone: 'gray', text: t('rel.pill.cancelled') };
  else if (gate)
    pill = {
      tone: 'orange',
      text: d.can.approve ? t('rel.pill.approval_you') : t('rel.pill.approval_wait'),
    };
  else if (awaitingMain) pill = { tone: 'orange', text: t('rel.pill.main_request') };
  else if (awaitingProd)
    pill = {
      tone: 'orange',
      text: d.can.release_prod ? t('rel.pill.release_you') : t('rel.pill.release_wait'),
    };
  else if (failedStep)
    pill = { tone: 'red', text: t('rel.pill.failed', { step: failedStep.name }) };
  else if (pluginStop(d)?.status === 'failed')
    pill = { tone: 'red', text: t('rel.pill.failed', { step: pluginStop(d)!.title ?? '' }) };
  else if (pluginAsks(d)) pill = { tone: 'orange', text: t('release.plugin.asks_pill') };
  else if (stage === 'test' && retest?.status === 'waiting_human')
    pill = { tone: 'green', text: t('rel.pill.pending_retest') };
  else if (steps[0]!.tone === 'you')
    pill = {
      tone: 'orange',
      text: d.can.review_mr ? t('rel.pill.review_you') : t('rel.pill.review_wait'),
    };
  else if (stage === 'production' && node('prod_request')?.status === 'waiting_human')
    pill = {
      tone: 'orange',
      text: d.can.release_prod ? t('rel.pill.release_you') : t('rel.pill.release_wait'),
    };
  else if (rolled && stage === 'production')
    pill = { tone: 'red', text: t('rel.pill.rolled_back') };
  else if (waitingRunnerNode)
    pill = { tone: 'orange', text: t('release.wait.no_release_runner_pill') };
  else if (d.flow.status === 'done') pill = { tone: 'green', text: t('rel.pill.effective') };
  else pill = { tone: 'teal', text: t('rel.pill.running', { n: Math.min(done + 1, 5) }) };

  const approved = rd?.review;
  const title = t('rel.title', { round, env: envName });
  const meta = gate
    ? [
        passedRec
          ? t('rel.meta.retested', { who: plain(passedRec.tester_id), at: when(passedRec.at, t) })
          : '',
        t(stage === 'production' ? 'rel.meta.approval_prod' : 'rel.meta.approval', {
          step: gateName(gate),
        }),
      ]
        .filter(Boolean)
        .join(' · ')
    : awaitingMain || awaitingProd
      ? t('rel.meta.main_request', {
          who: plain(passedRec?.tester_id) || t('rel.someone'),
          at: when(passedRec?.at, t),
        })
      : task
        ? t('rel.meta.task', {
            no: task.no,
            who: name(task.triggered_by),
            at: when(task.created_at, t),
          })
        : approved?.result === 'approved'
          ? t('rel.meta.before', {
              who: name(approved.reviewer_id),
              at: when(approved.at, t),
              sha: sha7(fix?.head_sha),
            })
          : t('rel.meta.not_approved');

  // —— environment cards ——
  const liveOf = (e: typeof env) => e?.live_version ?? t('rel.env.none');
  const card = (e: typeof env, primary: boolean): ReleaseVM['envs'][number] => {
    // by the stage it stands for: with neither environment set, both are undefined
    const isProd = (stage === 'production') === primary;
    const nm = e?.name ?? t(isProd ? 'rel.env.prod' : 'rel.env.test');
    const tk = isProd ? prodTask : testTask;
    if (isProd && rolled) return rolledCard(nm);
    if (!primary) {
      // the other environment: what has to happen before it moves
      if (isProd && prodTask?.status === 'effective')
        return {
          name: nm,
          on: true,
          tag: { tone: 'green', text: t('rel.env.tag.effective') },
          from: prodTask.version ?? liveOf(e),
          note: shortTime(prodTask.created_at, t),
        };
      if (isProd)
        return {
          name: nm,
          on: false,
          tag: { tone: 'gray', text: t('rel.env.tag.not_released') },
          from: liveOf(e),
          note: t('rel.env.prod_path'),
        };
      const rec = passedRec;
      return {
        name: nm,
        on: true,
        tag: { tone: 'green', text: t('rel.env.tag.retest_passed') },
        from: testTask?.version ?? liveOf(e),
        note: rec ? `${plain(rec.tester_id)} · ${shortTime(rec.at, t)}` : '',
      };
    }
    const effective = tk && (tk.status === 'effective' || tk.status === 'effective_pending_retest');
    if (mainConflict && !tk)
      return {
        name: nm,
        on: true,
        tag: { tone: 'gray', text: t('rel.env.tag.not_released') },
        from: liveOf(e),
        note: t(hasTest ? 'rel.env.after_round_test' : 'rel.env.after_round', { n: nextNo }),
      };
    if (gate && !effective)
      return {
        name: nm,
        on: true,
        tag: { tone: 'gray', text: t('rel.env.tag.not_released') },
        from: liveOf(e),
        to: {
          text: t(stage === 'production' ? 'rel.env.rebuild' : 'rel.env.after_build'),
          mono: false,
        },
        note: t('rel.env.after_approval'),
      };
    if (!e && !tk && !cancelled)
      return {
        name: nm,
        on: true,
        tag: { tone: 'orange', text: t('rel.env.tag.not_set') },
        from: liveOf(e),
        note: t(isProd ? 'rel.env.not_set_prod' : 'rel.env.not_set'),
      };
    if (!d.flow || !tk)
      return {
        name: nm,
        on: true,
        tag: {
          tone: cancelled ? 'gray' : 'orange',
          text: t(
            cancelled
              ? 'rel.env.tag.unchanged'
              : awaitingMain || (d.flow && stage === 'test')
                ? 'rel.env.tag.wait_merge'
                : stage === 'production'
                  ? 'rel.env.tag.wait_release'
                  : 'rel.env.tag.wait_start',
          ),
        },
        from: liveOf(e),
        to: { text: t('rel.env.after_build'), mono: false },
        note: stage === 'production' ? t('rel.env.on_main', { branch: mainBranch }) : '',
      };
    if (failedStep)
      return {
        name: nm,
        on: true,
        tag: { tone: 'gray', text: t('rel.env.tag.unchanged') },
        from: liveOf(e),
        ...(tk.version ? { to: { text: tk.version, mono: true, struck: true } } : {}),
        note: t('rel.env.no_effect'),
      };
    if (effective && stage === 'test' && retest?.status === 'done')
      return {
        name: nm,
        on: true,
        tag: { tone: 'green', text: t('rel.env.tag.retest_passed') },
        from: tk.version ?? '',
        note: passedRec ? `${plain(passedRec.tester_id)} · ${shortTime(passedRec.at, t)}` : '',
      };
    if (effective && e?.live_version && e.live_version !== tk.version)
      return {
        name: nm,
        on: true,
        tag: { tone: 'gray', text: t('rel.env.tag.effective') },
        from: tk.version ?? '',
        note: t('rel.env.now_live', { version: e.live_version }),
      };
    if (effective)
      return {
        name: nm,
        on: true,
        tag: { tone: 'green', text: t('rel.env.tag.effective') },
        from:
          e?.live_version === tk.version ? (e?.previous_version ?? t('rel.env.none')) : liveOf(e),
        to: { text: tk.version ?? '', mono: true },
        note: t('rel.env.verified'),
      };
    if (tk.status === 'waiting_human' && steps[0]!.tone === 'ok')
      return {
        name: nm,
        on: true,
        tag: { tone: 'orange', text: t('rel.env.tag.wait_release') },
        from: liveOf(e),
        to: { text: t('rel.env.after_build'), mono: false },
        note: t('rel.env.on_main', { branch: mainBranch }),
      };
    const verifying = steps[3]!.tone === 'run';
    const merging = steps[0]!.tone !== 'ok';
    return {
      name: nm,
      on: true,
      tag: merging
        ? { tone: 'orange', text: t('rel.env.tag.wait_merge') }
        : {
            tone: verifying ? 'teal' : 'blue',
            text: t(verifying ? 'rel.env.tag.verifying' : 'rel.env.tag.releasing'),
          },
      from: liveOf(e),
      to: tk.version
        ? { text: tk.version, mono: true }
        : { text: t('rel.env.after_build'), mono: false },
      note: verifying ? t('rel.env.verifying') : '',
    };
  };
  const envs: ReleaseVM['envs'] = [];
  if (!trunkOnly) {
    const primaryShown = stage === 'test' ? hasTest : hasProd;
    const otherShown = stage === 'test' ? hasProd : hasTest;
    if (primaryShown) envs.push(card(env, true));
    if (otherShown) envs.push(card(other, false));
  }

  // —— left card ——
  let pkg: ReleaseVM['pkg'];
  const failedTask = failed
    ? (flowTasks.filter((x) => x.environment.id === env?.id && x.repo === failed.repo).at(-1) ??
      task)
    : null;
  const failedRunStep =
    failed && failedTask ? failedTask.steps.find((s) => s.status === 'failed') : null;
  const sides = (files: string[]) => files.join(' · ');
  if (mainConflict) {
    pkg = {
      kind: 'conflict',
      title: t('rel.conflict.main_title'),
      ref: [
        `${toMainMr?.source_branch ?? fix?.branch ?? ''} → ${mainBranch}`,
        conflict!.files.length ? t('rel.conflict.files', { n: conflict!.files.length }) : '',
      ]
        .filter(Boolean)
        .join(' · '),
      rows: [
        {
          tone: 'red',
          mark: '!',
          title: t('rel.conflict.same_place', { branch: mainBranch }),
          sub: conflict!.files.length ? sides(conflict!.files) : t('rel.conflict.at_merge'),
        },
        {
          tone: 'ok',
          title: t('rel.conflict.no_mr', { n: nextNo }),
          sub: t('rel.conflict.next_sub', { branch: mainBranch }),
        },
        {
          tone: 'blue',
          mark: '3',
          title: t('rel.conflict.again'),
          sub: t(hasTest ? 'rel.conflict.again_sub_test' : 'rel.conflict.again_sub'),
        },
      ],
    };
  } else if (port && toEnvMr?.state !== 'merged' && !failed) {
    pkg = {
      kind: 'conflict',
      title: t('rel.conflict.test_title'),
      ref: `${toEnvMr?.source_branch ?? port.port_branch ?? ''} → ${testBranch}`,
      rows: [
        {
          tone: 'warn',
          mark: '!',
          title: t('rel.conflict.same_place', { branch: testBranch }),
          sub: sides(port.files),
        },
      ],
      port: { branch: port.port_branch!, files: resolutionFiles(port.resolution ?? '') },
    };
  } else if (failed) {
    const lines = [
      ...(failedRunStep?.command ? [{ text: `$ ${failedRunStep.command}` }] : []),
      ...(failedRunStep?.log_tail ?? '')
        .split('\n')
        .filter(Boolean)
        .slice(-6)
        .map((text) => ({ text })),
      ...(failed.error ?? '')
        .split('\n')
        .filter(Boolean)
        .slice(0, 4)
        .map((text) => ({ text, err: true })),
    ];
    const stepName = steps.find((s) => s.tone === 'err')?.name ?? '';
    pkg = {
      kind: 'failure',
      title: t('rel.fail.title', { step: stepName }),
      lines,
      copy: lines.map((l) => l.text).join('\n'),
    };
  } else if (stage === 'production' && gate && prodTask?.status !== 'effective') {
    pkg = {
      kind: 'rows',
      title: t('rel.pkg.to_prod'),
      ref: passedRec?.version ? t('rel.pkg.tested_version', { version: passedRec.version }) : '',
      rows: [
        ...(passedRec
          ? [
              {
                tone: 'ok' as const,
                title: t('rel.gate.retest'),
                sub: [
                  plain(passedRec.tester_id),
                  when(passedRec.at, t),
                  passedRec.comment ? t('rel.pkg.quote', { text: passedRec.comment }) : '',
                ]
                  .filter(Boolean)
                  .join(' · '),
              },
            ]
          : []),
        {
          tone: 'ok',
          title: t('rel.pkg.change'),
          sub: [
            t('rel.pkg.files', { n: files }),
            rd?.review?.result === 'approved'
              ? t('rel.pkg.reviewed', { who: plain(rd.review.reviewer_id) })
              : '',
          ]
            .filter(Boolean)
            .join(' · '),
          change: true,
        },
      ],
    };
  } else if (stage === 'production') {
    pkg = {
      kind: 'rows',
      title: t('rel.pkg.vs_test'),
      ref: prodTask?.build_commit
        ? `${mainBranch}@${sha7(prodTask.build_commit)}`
        : toMainMr
          ? `${toMainMr.source_branch} → ${toMainMr.target_branch}`
          : '',
      rows: [
        {
          tone: 'ok',
          title: t('rel.pkg.same_as_test'),
          sub: toMainMr
            ? t('rel.pkg.same_sub_branch', {
                src: toMainMr.source_branch,
                target: toMainMr.target_branch,
                n: files,
                sha: sha7(fix?.head_sha),
              })
            : t('rel.pkg.same_sub', { n: files, sha: sha7(fix?.head_sha) }),
        },
      ],
    };
  } else {
    const merged = toEnvMr?.state === 'merged' || steps[0]!.tone === 'ok';
    pkg = {
      kind: 'rows',
      title: t(merged ? 'rel.pkg.sent' : 'rel.pkg.will_send'),
      ref: testTask?.build_commit ? `${testBranch}@${sha7(testTask.build_commit)}` : testBranch,
      rows: [
        merged
          ? {
              tone: 'ok',
              title: t('rel.pkg.in'),
              sub: t('rel.pkg.in_sub_branch', {
                src: toEnvMr?.source_branch ?? fix?.branch ?? '',
                branch: toEnvMr?.target_branch ?? testBranch,
                n: files,
                sha: sha7(fix?.head_sha),
              }),
            }
          : {
              tone: 'blue',
              title: t('rel.pkg.will_mr', { branch: testBranch }),
              sub: t('rel.pkg.will_mr_sub', {
                sha: sha7(fix?.head_sha),
                n: files,
                who: policyText(reviewersOf('test'), people, t) || unset,
              }),
            },
      ],
    };
  }

  // —— right card ——
  const testerId = d.flow ? d.tester_id : (o.tester ?? d.tester_id);
  // 「另一位测试复测」: nobody comes up by themselves, or only a configured tester
  const barred = d.flow ? null : d.barred_testers;
  const testerName =
    plain(testerId) ||
    o.members.find((m) => m.id === testerId)?.name ||
    t(barred ? 'rel.tester.pick' : 'rel.someone');
  /** who may decide an approval step: the people it names, or everyone with the permission */
  const approversText = (n: DeliveryNodeView) =>
    n.approvers?.type === 'anyone' || !n.approvers
      ? t(n.step === 'upgrade_review' ? 'rel.approval.reviewers' : 'rel.approval.releasers')
      : policyText(n.approvers, people, t);
  const approvalRule = (n: DeliveryNodeView) =>
    t(n.approvers && n.approvers.type !== 'anyone' ? 'rel.approval.wait' : 'rel.approval.who', {
      who: approversText(n),
    });
  const assigneeName =
    o.ticket.assignees.map((a) => a.display_name).join(t('ob.list_sep')) ||
    t('rel.policy.assignee');
  let side: ReleaseVM['side'];
  if (mainConflict) {
    side = {
      kind: 'next_round',
      title: t('rel.next.title', { n: nextNo }),
      tag: o.ticket.status === 'fixing' ? { tone: 'teal', text: t('rel.next.fixing') } : null,
      what: t('rel.next.what'),
      sub: nextRound ? t('rel.next.since', { at: when(nextRound.started_at, t) }) : '',
      note: t(hasTest ? 'rel.next.note_test' : 'rel.next.note', { round, n: nextNo }),
      open: t('rel.next.open', { n: nextNo }),
    };
  } else if (failed) {
    const label = steps.find((s) => s.tone === 'err')?.name ?? '';
    side = {
      kind: 'retry',
      tester: { name: testerName, sub: t('rel.retry.not_notified') },
      label: t('rel.retry.label', { step: label }),
      note: t(
        failed.key.endsWith('_merge') || failed.key.endsWith('_open')
          ? 'rel.retry.note_mr'
          : 'rel.retry.note',
      ),
    };
  } else if (gate) {
    const upgrade = gate.step === 'upgrade_review';
    const named = gate.approvers?.type === 'users';
    const next = keys.slice(keys.indexOf(gate.key) + 1);
    const nextStep = deliveryStepKey(
      next.find((k) => node(deliveryStepKey(k))?.status !== 'skipped') ?? '',
    );
    const people_ = approversText(gate);
    side = {
      kind: 'approval',
      title: gateName(gate),
      waiting: d.can.approve ? t('rel.review.you') : t('rel.res.approval'),
      approver: {
        name: d.can.approve ? `${t('rel.you')} · ${plain(o.me)}` : people_,
        who: d.can.approve ? plain(o.me) : people_,
        sub: named ? t('rel.approval.named') : approvalRule(gate),
      },
      desc: upgrade ? t('rel.approval.upgrade_desc') : (gate.description ?? ''),
      canAct: d.can.approve,
      note: [
        nextStep === 'main_request'
          ? t('rel.approval.then_main', { who: assigneeName })
          : nextStep === 'prod_request'
            ? t('rel.approval.then_prod')
            : t('rel.approval.then'),
        t('rel.approval.reject_note'),
      ].join(''),
    };
  } else if (steps[0]!.tone === 'you' && mr) {
    side = {
      kind: 'review',
      waiting: d.can.review_mr ? t('rel.review.you') : t('rel.review.wait'),
      reviewer: {
        name: d.can.review_mr
          ? `${t('rel.you')} · ${plain(o.me)}`
          : policyText(reviewers, people, t),
        who: d.can.review_mr ? plain(o.me) : policyText(reviewers, people, t),
        sub: t(stage === 'test' ? 'rel.review.sub_test' : 'rel.review.sub_main'),
      },
      ...(d.can.review_mr ? { actions: { account: account(cfg?.code_connector_id) } } : {}),
      note: t(port ? 'rel.review.port_note' : 'rel.review.note'),
      noteFirst: !!port,
      head: mr.head_sha ?? '',
    };
  } else if (stage === 'production') {
    side = {
      kind: 'notify',
      names: t('rel.notify.names', { tester: testerName }),
      who: testerName,
      note: t('rel.notify.note', { env: envName }),
    };
  } else {
    // a release that ended is shown as it ended: nothing to pick or start there
    const before = !d.flow;
    const notified = steps[4]!.tone === 'ok';
    side = {
      kind: 'tester',
      tester: {
        id: testerId,
        name: testerName,
        sub: before
          ? t(barred ? 'rel.tester.other' : 'rel.tester.default')
          : notified
            ? retest?.status === 'done'
              ? t('rel.tester.passed', { at: when(passedRec?.at, t) })
              : t('rel.tester.notified', { at: when(node('test_notify')?.finished_at, t) })
            : cancelled
              ? t('rel.tester.not_notified')
              : t('rel.tester.keep'),
      },
      ...(before
        ? {
            hint: t(barred ? 'rel.tester.hint_other' : 'rel.tester.hint'),
            pick: {
              options: o.members.length
                ? o.members.filter((m) => !barred?.includes(m.id))
                : testerId
                  ? [{ id: testerId, name: testerName }]
                  : [],
            },
            start: {
              label: t('rel.start', { env: testEnv?.name ?? t('rel.env.test') }),
              account: account(cfg?.provider_connector_id),
              who: t('rel.start_who', { who: policyText(cfg?.test_deployers, people, t) || unset }),
              enabled: d.can.start_test && (!barred || !!testerId),
              missing: d.setup_gaps.length
                ? t('rel.setup.missing', {
                    list: d.setup_gaps.map((x) => t(`rel.setup.${x}`)).join(t('rel.setup.sep')),
                  })
                : null,
            },
          }
        : notified && testEnv
          ? { entry: { url: testEnv.entry_url } }
          : cancelled
            ? {}
            : { note: t('rel.tester.note', { who: testerName }) }),
    };
  }

  // —— stage table ——
  const rowOf = (key: string, label: string, what: string, slot?: ReleaseStepView['slot']) => {
    const n = node(key);
    const st = n?.status ?? 'pending';
    const result: ReleaseVM['table']['rows'][number]['result'] =
      st === 'done'
        ? { tone: 'green', text: t('rel.res.ok') }
        : st === 'failed'
          ? { tone: 'red', text: t('rel.res.failed') }
          : st === 'running'
            ? { tone: 'teal', text: t(slot === 'verify' ? 'rel.res.verifying' : 'rel.res.running') }
            : st === 'waiting_human'
              ? { tone: 'orange', text: t('rel.res.review') }
              : failed
                ? { tone: 'gray', text: t('rel.res.not_run') }
                : { tone: 'gray', text: t('rel.res.wait') };
    const time =
      n?.started_at && n.finished_at
        ? span(n.started_at, n.finished_at, t)
        : n?.finished_at
          ? when(n.finished_at, t)
          : n?.started_at
            ? t('rel.res.since', { at: when(n.started_at, t) })
            : '–';
    return { stage: label, what, time, result };
  };
  const mrNode = (prefix: string) =>
    ['merge', 'review', 'open', 'trial']
      .map((x) => node(`${prefix}_mr_${x}`))
      .find((n) => n && n.status !== 'pending');
  const mrRow = (prefix: 'test' | 'main') => {
    const m = prefix === 'test' ? toEnvMr : toMainMr;
    const n = mrNode(prefix);
    const label = t(prefix === 'test' ? 'rel.step.merge_test' : 'rel.step.merge_main');
    const branch = stageBranch(prefix);
    const what = m
      ? m.state === 'merged' || node(`${prefix}_mr_merge`)?.status === 'done'
        ? t('rel.what.mr_merged_branch', {
            src: m.source_branch,
            branch: m.target_branch || branch,
            who: plain(m.reviewer_id),
            sha: sha7(m.merge_sha ?? m.head_sha),
          })
        : t('rel.what.mr_open_branch', {
            src: m.source_branch,
            branch: m.target_branch || branch,
            who: policyText(reviewersOf(prefix), people, t),
          })
      : prefix === 'main' && withProd
        ? t('rel.what.mr_with_prod', { sha: sha7(fix?.head_sha), branch })
        : reviewersOf(prefix)
          ? t('rel.what.mr_will', {
              sha: sha7(fix?.head_sha),
              branch,
              who: policyText(reviewersOf(prefix), people, t),
            })
          : `MR ${sha7(fix?.head_sha)} → ${branch}`;
    if (mainConflict) {
      const row = rowOf(conflictNode!.key, label, '');
      row.what = t('rel.what.main_conflict_branch', { branch, n: nextNo });
      row.result = { tone: 'red', text: t('rel.res.conflict') };
      return row;
    }
    const base = rowOf(
      n?.key ?? `${prefix}_mr_open`,
      label,
      port && m && m.state === 'open'
        ? t('rel.what.mr_open_branch', {
            src: m.source_branch,
            branch: m.target_branch || branch,
            who: policyText(reviewersOf('test'), people, t),
          })
        : what,
    );
    if (n?.status === 'waiting_human') base.result = { tone: 'orange', text: t('rel.res.review') };
    return base;
  };
  const p = stage === 'test' ? 'test' : 'prod';
  const build = stepOf('build');
  const pub = stepOf('publish');
  const rel = stepOf('release');
  const buildNode = node(`${p}_build`);
  const publishNode = node(`${p}_publish`);
  const buildRow = rowOf(
    publishNode?.status === 'pending' || !publishNode ? `${p}_build` : `${p}_publish`,
    t('rel.step.build'),
    build?.status === 'succeeded' && pub?.status === 'succeeded'
      ? t('rel.what.built', { cmd: build.command ?? '', version: task?.version ?? '' })
      : build?.status === 'failed'
        ? t('rel.what.build_failed', { cmd: build.command ?? '', code: build.exit_code ?? '' })
        : t('rel.what.build', {
            branch: stageBranch(stage),
          }),
    'build',
  );
  if (buildNode?.status === 'failed') {
    buildRow.result = { tone: 'red', text: t('rel.res.failed') };
  }
  if (buildNode?.started_at && publishNode?.finished_at)
    buildRow.time = span(buildNode.started_at, publishNode.finished_at, t);
  const verifyWhat = t(
    node(`${p}_verify`)?.status === 'done' ? 'rel.what.verified' : 'rel.what.verify',
    { env: envName, sha: sha7(task?.build_commit) || t('rel.what.this_build') },
  );
  const table: ReleaseVM['table'] = {
    note: d.flow ? t('rel.table.note') : t('rel.table.note_before'),
    rows: [
      mrRow(stage === 'test' ? 'test' : 'main'),
      buildRow,
      rowOf(
        `${p}_release`,
        t(stage === 'test' ? 'rel.step.release_test' : 'rel.step.release_prod'),
        rel?.command ?? t('rel.what.release', { env: envName }),
        'release',
      ),
      rowOf(`${p}_verify`, t('rel.step.verify'), verifyWhat, 'verify'),
    ],
  };
  // approval steps of this stage (人工确认), above the steps they hold up
  const approvals = d.nodes.filter((n) => n.stage === 'approval' && n.status !== 'skipped');
  const decided = (n: DeliveryNodeView) =>
    d.approval_records.find((r) => r.flow_id === d.flow?.id && r.node_key === n.key);
  table.rows.unshift(
    ...approvals
      .filter((n) => approvalStage(keys, n.key) === stage)
      .map((n) => {
        const rec = n.status === 'done' ? decided(n) : undefined;
        const row = rowOf(
          n.key,
          n.repo ? `${gateName(n)} · ${n.repo.split('/').pop()}` : gateName(n),
          rec
            ? t('rel.what.approved', { who: plain(rec.user_id) })
            : [
                n.step === 'upgrade_review' ? t('rel.approval.upgrade_desc') : n.description,
                approvalRule(n),
              ]
                .filter(Boolean)
                .join(' · '),
        );
        if (n.status === 'waiting_human')
          row.result = { tone: 'orange', text: t('rel.res.approval') };
        return row;
      }),
  );
  if (mainConflict)
    for (const r of table.rows.slice(1))
      r.result = { tone: 'gray', text: t('rel.res.next_round', { n: nextNo }) };
  if (rolled && stage === 'production') {
    table.note = t('rel.table.note_rollback');
    table.rows.push({
      stage: t('rel.rb.stage'),
      what: t('rel.rb.what', {
        who: plain(rolled.operator_id),
        version: rolled.to_version ?? '',
        readback,
      }),
      time: shortTime(rolled.finished_at, t),
      result: { tone: 'red', text: t('rel.env.tag.rolled_back') },
      calm: true,
    });
  }
  const rollback =
    rolled && stage === 'production'
      ? {
          id: rolled.id,
          title: t('rel.rb.title', {
            env: prodEnv?.name ?? t('rel.env.prod'),
            version: rolled.to_version ?? '',
          }),
          sub: [
            t('rel.rb.by', {
              who: plain(rolled.operator_id),
              at: shortTime(rolled.finished_at, t),
            }),
            rolled.reason ? `“${rolled.reason}”` : '',
            readback,
          ]
            .filter(Boolean)
            .join(' · '),
        }
      : null;

  // —— rail ——
  // an approval step waiting: what was tested waits on it, and what earlier rounds' approvers said
  const testedVersion = (flowId: string) =>
    d.release_tasks.filter((x) => x.flow_id === flowId && x.environment.tier === 'test_gate').at(-1)
      ?.version ?? '';
  const approvalRecords: ReleaseVM['rail']['records'] = gate
    ? [
        {
          tone: 'orange',
          tag: t('rel.res.approval'),
          version: testedVersion(d.flow!.id),
          who: `${d.can.approve ? t('rel.you') : approversText(gate)} · ${t('rel.rec.now')}`,
        },
        ...d.approval_records.map((r): ReleaseVM['rail']['records'][number] => ({
          tone: r.result === 'approved' ? 'green' : 'red',
          tag: t(r.result === 'approved' ? 'rel.rec.passed' : 'rel.rec.rejected'),
          version: testedVersion(r.flow_id),
          who: `${name(r.user_id)} · ${shortTime(r.at, t)}`,
          ...(r.comment ? { comment: `“${r.comment}”` } : {}),
        })),
      ]
    : [];
  const testRecords: ReleaseVM['rail']['records'] = d.test_records.map((r) => ({
    tone: r.result === 'passed' ? 'green' : r.result === 'rejected' ? 'red' : 'blue',
    tag: t(`rel.rec.${r.result}`),
    version: r.version ?? '',
    who:
      r.result === 'pending'
        ? `${name(r.tester_id)} · ${t('rel.rec.now')}`
        : `${name(r.tester_id)} · ${shortTime(r.at, t)}`,
    ...(r.comment
      ? { comment: `“${r.comment}”` }
      : mainConflict && r.result === 'passed'
        ? { comment: t('rel.rec.again', { round, n: nextNo }) }
        : {}),
    ...(r.result === 'pending' && d.can.retest ? { decide: r.release_task_id } : {}),
  }));
  if (d.flow && testTask && !testRecords.length && stage === 'test' && steps[4]!.tone !== 'ok')
    testRecords.unshift({
      tone: 'gray',
      tag: t('rel.rec.todo'),
      version: testTask.version ?? '',
      who: t('rel.rec.until_live'),
    });
  const records = gate ? approvalRecords : testRecords;
  // the template's own approval steps stand among the gates where the plan has them
  const mainAt = keys.findIndex((k) => /^main_/.test(k));
  const approvalGates = (before: boolean): ReleaseVM['rail']['gates'] =>
    approvals
      .filter(
        (n) => n.step === 'approve' && (mainAt < 0 || keys.indexOf(n.key) < mainAt) === before,
      )
      .map((n) => ({
        label:
          n.status === 'waiting_human' && n === gate
            ? `${gateName(n)} · ${t(d.can.approve ? 'rel.review.you' : 'rel.res.approval')}`
            : gateName(n),
        ok: !mainConflict && n.status === 'done',
        ...(n.status === 'waiting_human' ? { you: true } : {}),
      }));
  // into main ran into a conflict: the next round passes review and retest again (06 §6.5)
  const gates: ReleaseVM['rail']['gates'] = [
    {
      label: t('rel.gate.code_review'),
      ok:
        !mainConflict &&
        (d.prod_gates.code_review || o.ticket.status === 'approved' || o.ticket.status === 'done'),
    },
    { label: t('rel.gate.retest'), ok: !mainConflict && d.prod_gates.retest },
    ...approvalGates(true),
    {
      label: d.prod_gates.main_merged
        ? t('rel.gate.main_merged')
        : node('main_mr_review')?.status === 'waiting_human'
          ? t('rel.gate.main_waiting')
          : t(
              once && prodAsk?.status !== 'done'
                ? 'rel.gate.main_with_prod'
                : d.can.request_main
                  ? 'rel.gate.main'
                  : 'rel.gate.main_merged',
            ),
      ok: !mainConflict && d.prod_gates.main_merged,
      main: true,
    },
    ...approvalGates(false),
  ];
  const logSteps = [...(testTask?.steps ?? []), ...(prodTask?.steps ?? [])].sort((a, b) =>
    a.started_at.localeCompare(b.started_at),
  );
  // the trial merge's own lines: what it found, and how it went on (06 §6.5)
  const trialLog = conflictNode?.started_at
    ? [
        {
          at: conflictNode.started_at,
          text: conflict!.files.length
            ? t('rel.log.trial', {
                branch: stageBranch(stage),
                n: conflict!.files.length,
              })
            : t('rel.log.merge_conflict', { branch: stageBranch(stage) }),
        },
        ...(port
          ? [
              {
                at: conflictNode.finished_at ?? conflictNode.started_at,
                text: t('rel.log.port', { branch: port.port_branch! }),
              },
            ]
          : mainConflict
            ? [
                {
                  at: conflictNode.finished_at ?? conflictNode.started_at,
                  text: t('rel.log.next_round', { n: nextNo }),
                },
              ]
            : []),
      ]
    : [];
  // an approval step waiting: what led to it
  const approvalLog = gate
    ? [
        ...(passedRec
          ? [{ at: passedRec.at, text: t('rel.log.retested', { who: plain(passedRec.tester_id) }) }]
          : []),
        ...(gate.started_at
          ? [{ at: gate.started_at, text: t('rel.log.approval', { step: gateName(gate) }) }]
          : []),
      ]
    : [];
  const log = logSteps
    .flatMap((s) => {
      const lines = (s.log_tail ?? '').split('\n').filter(Boolean);
      const at = s.finished_at ?? s.started_at;
      return [
        ...(s.command ? [{ at: s.started_at, text: s.command }] : []),
        ...lines.slice(-2).map((text) => ({ at, text })),
        ...(s.status === 'failed' && s.error ? [{ at, text: errLine(s.error) }] : []),
      ];
    })
    .concat(trialLog)
    .concat(approvalLog)
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((x) => ({ ts: hms(x.at), text: x.text }))
    .concat(rolled ? rollbackLog(rolled) : [])
    .slice(-3);
  // no line to show: not started, under way, or over without a command that printed anything
  const ended =
    (trunkOnly && d.prod_gates.main_merged) ||
    Boolean(o.ticket.completion?.delivered) ||
    d.flow?.status === 'done';
  const logEmpty = ended
    ? 'rel.log.empty_done'
    : !d.flow
      ? 'rel.log.empty'
      : failed || cancelled
        ? 'rel.log.empty_ended'
        : 'rel.log.empty_running';
  const rail: ReleaseVM['rail'] = {
    title: t(gate ? 'rel.rec.approval_title' : 'rel.rec.title'),
    ...(gate && !d.approval_records.length ? { hint: t('rel.rec.approval_none') } : {}),
    records,
    highlightRecords: records.some((r) => r.decide),
    gates,
    ...(d.can.request_main
      ? {
          mainRequest: {
            label: t('rel.main_request'),
            note: t('rel.main_request_note', { who: policyText(reviewersOf('main'), people, t) }),
          },
        }
      : {}),
    showProd: hasProd,
    prod: {
      enabled: d.can.release_prod,
      ...(d.can.release_prod ? { account: account(cfg?.provider_connector_id) } : {}),
      who: t('rel.prod_who', { who: policyText(cfg?.prod_deployers, people, t) || unset }),
    },
    highlightProd: d.can.request_main || (hasProd && d.can.release_prod),
    log,
    logEmpty: t(logEmpty),
  };

  // —— single-trunk view (no test env, no prod env; 01 §10.18, 06 §17.1 #5/#6) ——
  const trunkBranch = cfg?.main_branch || toMainMr?.target_branch || 'main';
  const trunk: TrunkVM | null = trunkOnly
    ? (() => {
        // several repositories go in one after another: the steps are those of the one it stands at
        const repos = [...new Set(d.nodes.flatMap((n) => (n.repo ? [n.repo] : [])))];
        const over = (n: DeliveryNodeView) => n.status === 'done' || n.status === 'skipped';
        const at = d.nodes.find((n) => n.repo && !over(n))?.repo ?? repos.at(-1);
        const nodeAt = (k: string) => byStep(k).find((n) => !n.repo || n.repo === at);
        const mrAt = (repo: string | undefined) =>
          d.merge_requests.filter((m) => m.direction === 'to_main' && m.repo === repo).at(-1);
        const mainMr = at ? mrAt(at) : toMainMr;
        const trial = nodeAt('main_mr_trial');
        const open = nodeAt('main_mr_open');
        const rev = nodeAt('main_mr_review');
        const merge = nodeAt('main_mr_merge');
        // same facts on the phone (apps/mobile/lib/core/release.dart): the server's delivered
        // (completion) folds in to_main merged for a trunk-only flow, 06 §17.1 #4
        const mainMerged =
          (repos.length < 2 && (mainMr?.state === 'merged' || merge?.status === 'done')) ||
          d.prod_gates.main_merged ||
          d.flow?.status === 'done' ||
          Boolean(o.ticket.completion?.delivered);
        const waitSub = (n: DeliveryNodeView | undefined) => {
          if (n?.wait_reason === 'no_release_runner') {
            const mins = n.started_at
              ? Math.max(0, Math.round((Date.now() - new Date(n.started_at).getTime()) / 60_000))
              : 0;
            return mins >= 1
              ? t('release.wait.no_release_runner.sub_min', { min: mins })
              : t('release.wait.no_release_runner.sub');
          }
          if (n?.wait_reason === 'queue') return t('release.wait.queue_sub');
          return null;
        };
        const waitTag = (n: DeliveryNodeView | undefined): TrunkStepVM['tag'] =>
          n?.wait_reason === 'no_release_runner'
            ? { tone: 'orange', text: t('release.wait.no_release_runner_tag') }
            : n?.wait_reason === 'queue'
              ? { tone: 'gray', text: t('release.wait.queue_tag') }
              : undefined;
        const stepTone = (n: DeliveryNodeView | undefined): StepTone => {
          if (!d.flow || !n) return 'wait';
          if (n.status === 'failed') return 'err';
          if (n.wait_reason === 'no_release_runner') return 'you';
          if (n.status === 'waiting_human') return 'you';
          if (n.status === 'done') return 'ok';
          if (n.status === 'running') return 'run';
          return 'wait';
        };
        const pair = mainMr
          ? `${mainMr.source_branch} → ${mainMr.target_branch}`
          : fix?.branch
            ? `${fix.branch} → ${trunkBranch}`
            : `→ ${trunkBranch}`;
        const trunkSteps: TrunkStepVM[] = [
          {
            name: t('rel.trunk.step_trial'),
            tone: mainConflict ? 'err' : stepTone(trial),
            sub: mainConflict
              ? t('rel.sub.main_conflict', { n: nextNo })
              : trial?.status === 'failed'
                ? errLine(trial.error)
                : (waitSub(trial) ??
                  (trial?.status === 'done'
                    ? withAt(
                        t('rel.trunk.step_trial_ok'),
                        took(t, trial.started_at, trial.finished_at),
                      )
                    : t('rel.trunk.step_trial_idle'))),
            ...(waitTag(trial) ? { tag: waitTag(trial) } : {}),
          },
          {
            name: t('rel.trunk.step_open'),
            tone: stepTone(open),
            sub: open?.status === 'failed' ? errLine(open.error) : (waitSub(open) ?? pair),
            ...(waitTag(open) ? { tag: waitTag(open) } : {}),
          },
          {
            name: t('rel.trunk.step_review'),
            tone: mainMr?.state === 'rejected' ? 'err' : stepTone(rev),
            sub:
              mainMr?.state === 'rejected'
                ? t('rel.sub.mr_rejected', { who: plain(mainMr.reviewer_id) })
                : rev?.status === 'done'
                  ? withAt(
                      t('rel.trunk.step_review_ok', {
                        who: plain(mainMr?.reviewer_id) || t('rel.someone'),
                      }),
                      when(rev.finished_at, t),
                    )
                  : rev?.status === 'waiting_human'
                    ? t('rel.sub.waiting_review_branch', {
                        who: d.can.review_mr
                          ? t('rel.you')
                          : policyText(reviewersOf('main'), people, t),
                      })
                    : t('rel.trunk.step_review_idle'),
            ...(rev?.status === 'waiting_human'
              ? {
                  tag: {
                    tone: 'orange' as const,
                    text: d.can.review_mr ? t('rel.review.you') : t('rel.review.wait'),
                  },
                }
              : {}),
          },
          {
            name: t('rel.trunk.step_merge', { branch: trunkBranch }),
            tone: mainMerged || mainMr?.state === 'merged' ? 'ok' : stepTone(merge),
            sub:
              merge?.status === 'failed'
                ? errLine(merge.error)
                : (waitSub(merge) ??
                  (mainMerged || mainMr?.state === 'merged'
                    ? withAt(
                        t('rel.trunk.step_merge_ok', {
                          sha: sha7(mainMr?.merge_sha ?? mainMr?.head_sha ?? fix?.head_sha),
                        }),
                        when(merge?.finished_at, t),
                      )
                    : t('rel.trunk.step_merge_idle'))),
            ...(waitTag(merge) ? { tag: waitTag(merge) } : {}),
          },
        ];
        // the right-hand status of a finished or failed step (design PC-真实走查修复 tiles 4, 5)
        for (const [i, s] of trunkSteps.entries()) {
          if (s.tag) continue;
          if (s.tone === 'ok')
            s.tag = {
              tone: 'green',
              text: t(i === 2 ? 'rel.trunk.step_approved' : 'rel.trunk.step_ok'),
            };
          else if (s.tone === 'err') s.tag = { tone: 'red', text: t('rel.trunk.step_failed') };
        }
        const trunkPill: TrunkVM['pill'] = mainConflict
          ? { tone: 'red', text: t('rel.pill.main_conflict') }
          : failed || pluginStop(d)?.status === 'failed'
            ? {
                tone: 'red',
                text: t('rel.pill.failed', {
                  step: failedStep?.name ?? pluginStop(d)?.title ?? '',
                }),
              }
            : pluginAsks(d)
              ? { tone: 'orange', text: t('release.plugin.asks_pill') }
              : waitingRunnerNode
                ? { tone: 'orange', text: t('release.wait.no_release_runner_pill') }
                : rev?.status === 'waiting_human'
                  ? {
                      tone: 'orange',
                      text: d.can.review_mr ? t('rel.pill.review_you') : t('rel.pill.review_wait'),
                    }
                  : mainMerged
                    ? { tone: 'green', text: t('rel.trunk.pill_merged') }
                    : !d.flow
                      ? approved?.result === 'approved' || o.ticket.status === 'approved'
                        ? { tone: 'orange', text: t('rel.trunk.pill_before') }
                        : { tone: 'gray', text: t('rel.trunk.pill_not_approved') }
                      : cancelled
                        ? {
                            tone: mainMr?.state === 'rejected' ? 'red' : 'gray',
                            text: t(
                              mainMr?.state === 'rejected'
                                ? 'rel.pill.rejected'
                                : 'rel.pill.cancelled',
                            ),
                          }
                        : { tone: 'teal', text: t('rel.trunk.pill_running') };
        const repoRow = (repo: string): NonNullable<TrunkVM['repos']>[number] => {
          const ns = d.nodes.filter((n) => n.repo === repo);
          const m = mrAt(repo);
          const review = ns.find((n) => deliveryStepKey(n.key) === 'main_mr_review');
          const waits = review?.status === 'waiting_human';
          const yours = waits && d.can.review_mr;
          const tag: { tone: TagTone; text: string } = ns.every(over)
            ? { tone: 'green', text: t('rel.trunk.pill_merged') }
            : ns.some((n) => n.status === 'failed')
              ? { tone: 'red', text: t('bundle.tag.failed') }
              : m?.state === 'rejected'
                ? { tone: 'red', text: t('rel.pill.rejected') }
                : ns.some((n) => n.status === 'cancelled')
                  ? { tone: 'gray', text: t('bundle.tag.cancelled') }
                  : waits
                    ? { tone: 'orange', text: t(yours ? 'rel.review.you' : 'rel.review.wait') }
                    : ns.some((n) => n.status === 'running' || over(n))
                      ? { tone: 'blue', text: t('bundle.tag.running') }
                      : { tone: 'gray', text: t('bundle.tag.pending') };
          return {
            name: repo.split('/').pop() ?? repo,
            sub: m?.reviewer_id
              ? t(m.state === 'rejected' ? 'rel.sub.mr_rejected' : 'rel.trunk.step_review_ok', {
                  who: plain(m.reviewer_id),
                })
              : t('rel.trunk.repo_reviewers', {
                  who: policyText(review?.approvers ?? undefined, people, t),
                }),
            tag,
            url: m?.web_url ?? null,
          };
        };
        const startBtn: TrunkVM['startBtn'] =
          !d.flow && d.can.start_test
            ? { kind: 'start', label: t('rel.trunk.start_btn') }
            : d.can.request_main
              ? { kind: 'main', label: t('rel.trunk.start_btn') }
              : null;
        return {
          title: t('rel.trunk.title', { round, branch: trunkBranch }),
          subtitle: d.flow ? null : t('rel.trunk.subtitle'),
          pill: trunkPill,
          steps: trunkSteps,
          repos: repos.length > 1 ? repos.map(repoRow) : null,
          mr: mainMr
            ? {
                pair: `${mainMr.source_branch} → ${mainMr.target_branch}`,
                url: mainMr.web_url,
                openLabel: t('rel.mr.open_in', { platform: codePlatformName }),
              }
            : null,
          startBtn,
          beforeFoot: startBtn ? t('rel.trunk.before_foot') : null,
          rail: {
            title: t('rel.trunk.rail_title'),
            reviewed:
              !mainConflict &&
              (approved?.result === 'approved' ||
                d.prod_gates.code_review ||
                o.ticket.status === 'approved' ||
                o.ticket.status === 'done'),
            merged: !mainConflict && mainMerged,
            canComplete: Boolean(o.ticket.completion?.can),
            releasing: Boolean(o.ticket.completion?.releasing),
            ...(o.ticket.completion?.platform_confirmed !== null &&
            o.ticket.completion?.platform_confirmed !== undefined
              ? { platformConfirmed: o.ticket.completion.platform_confirmed }
              : {}),
            hint: t('rel.trunk.rail_hint'),
          },
        };
      })()
    : null;

  const bundle = bundleVM(d, {
    t,
    stage,
    env,
    envName,
    branch: stageBranch(stage),
    tasks: flowTasks,
    ticketNo: o.ticket.no,
    round,
    who: name,
    tester: plain(d.tester_id),
  });

  return {
    stage,
    title: trunk ? trunk.title : title,
    meta:
      trunk && d.flow
        ? approved?.result === 'approved'
          ? [
              t('rel.pkg.reviewed', { who: name(approved.reviewer_id) }),
              when(approved.at, t),
              sha7(fix?.head_sha),
            ]
              .filter(Boolean)
              .join(' · ')
          : ''
        : meta,
    history: new Set(d.release_tasks.map((x) => x.id)).size,
    pill: trunk ? trunk.pill : pill,
    waitBanner,
    trunk,
    envs,
    steps,
    rollback,
    pkg,
    side,
    table,
    rail,
    bundle,
    retryKey: failed ? d.can.retry : null,
    reviewHead: d.can.review_mr ? (mr?.head_sha ?? null) : null,
    conflictTheirs: stageBranch(stage),
  };
}

/** The bundle of the shown environment (06 §7.4 item 3); null when this delivery is a single repo. */
function bundleVM(
  d: DeliveryView,
  o: {
    t: Translate;
    stage: 'test' | 'production';
    env: DeliveryView['environments'][number] | undefined;
    envName: string;
    branch: string;
    tasks: ReleaseTaskView[];
    ticketNo: string;
    round: number;
    who: (id: string | null | undefined) => string;
    tester: string;
  },
): BundleVM | null {
  const { t } = o;
  const b = [...d.bundles].reverse().find((x) => x.environment_id === o.env?.id);
  if (!b) return null;
  const mrp = o.stage === 'test' ? 'test' : 'main';
  const p = o.stage === 'test' ? 'test' : 'prod';
  const short = (repo: string) => repo.split('/').pop() ?? repo;
  const unitNodes = (id: string, steps: string[]) =>
    steps.flatMap((s) => d.nodes.filter((n) => n.key === `${s}@${id}`));
  const lineTone = (ns: DeliveryNodeView[]): BundleUnitVM['lines'][number]['tone'] => {
    const g = groupTone(ns);
    return g === 'ok' ? 'ok' : g === 'err' ? 'err' : g === 'run' || g === 'you' ? 'run' : 'off';
  };
  const lineText = (tone: string, key: string, v: Record<string, string> = {}) =>
    t(`bundle.line.${key}.${tone}`, v);

  // depth: the longest chain of units it links to
  const depth = new Map<string, number>();
  const depthOf = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    depth.set(id, 0);
    const u = b.units.find((x) => x.repo_id === id);
    const n = Math.max(-1, ...(u?.after ?? []).map(depthOf)) + 1;
    depth.set(id, n);
    return n;
  };
  const rows = new Map<number, number>();
  const tagOf = (u: (typeof b.units)[number]): BundleUnitVM['tag'] =>
    u.needs_relay
      ? { tone: 'orange', text: t('bundle.tag.relay') }
      : u.live_stale && u.status !== 'done' && u.status !== 'failed'
        ? { tone: 'orange', text: t('bundle.tag.stale') }
        : tagOfRun(u);
  const tagOfRun = (u: (typeof b.units)[number]): BundleUnitVM['tag'] =>
    u.status === 'done'
      ? { tone: 'green', text: t('bundle.tag.done') }
      : u.status === 'failed'
        ? { tone: 'red', text: t('bundle.tag.failed') }
        : u.status === 'waiting_human'
          ? { tone: 'orange', text: t('bundle.tag.waiting_human') }
          : u.status === 'running'
            ? { tone: 'blue', text: t('bundle.tag.running') }
            : u.status === 'cancelled'
              ? { tone: 'gray', text: t('bundle.tag.cancelled') }
              : u.waiting_for
                ? {
                    tone: 'gray',
                    text: t('bundle.tag.waiting_for', { name: short(u.waiting_for) }),
                  }
                : { tone: 'gray', text: t('bundle.tag.pending') };
  const verOf = (u: (typeof b.units)[number]): BundleUnitVM['ver'] =>
    u.role === 'library'
      ? { text: t('bundle.ver.merge_to', { branch: o.branch }) }
      : u.role === 'package'
        ? {
            from: u.published?.from ?? '—',
            to: u.published?.to ?? t('rel.env.after_build'),
            strong: !!u.published,
          }
        : {
            from: u.live_version ?? t('rel.env.none'),
            to: u.version ?? t('rel.env.after_build'),
            strong: !!u.version,
            ...(u.upgrades.length
              ? {
                  pre: u.upgrades.map((x) => `${short(x.repo)} ${x.to}`).join(t('bundle.sep')),
                }
              : {}),
          };

  const units: BundleUnitVM[] = b.units.map((u) => {
    const col = depthOf(u.repo_id);
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    const lines: BundleUnitVM['lines'] = [];
    if (u.role === 'upgrade' || u.upgrades.length) {
      const ns = unitNodes(u.repo_id, [`${mrp}_dep_upgrade`, `gate_${mrp}_upgrade`]);
      const tone = lineTone(ns);
      lines.push({ tone, text: lineText(tone, 'upgrade') });
    }
    if (u.role === 'package') {
      // a package merges only to main; in the test stage it is published from its fix/ head
      if (o.stage !== 'test') {
        const ns = unitNodes(u.repo_id, ['main_mr_open', 'main_mr_review', 'main_mr_merge']);
        const tone = lineTone(ns);
        lines.push({ tone, text: lineText(tone, 'merge', { branch: o.branch }) });
      }
      const ns = unitNodes(u.repo_id, [`${mrp}_pkg_publish`]);
      const tone = lineTone(ns);
      lines.push({ tone, text: lineText(tone, 'pkg', { version: u.published?.to ?? '' }) });
      const users = b.units
        .filter((x) => x.upgrades.some((y) => y.repo === u.repo) || x.role === 'upgrade')
        .map((x) => short(x.repo));
      if (users.length)
        lines.push({
          tone: u.published ? 'ok' : 'off',
          text: t('bundle.line.reach', { names: users.join(t('bundle.sep')) }),
        });
    } else if (u.role !== 'rebuild') {
      const ns = unitNodes(u.repo_id, [`${mrp}_mr_open`, `${mrp}_mr_review`, `${mrp}_mr_merge`]);
      const tone = lineTone(ns);
      lines.push({ tone, text: lineText(tone, 'merge', { branch: o.branch }) });
    }
    if (u.role === 'library') {
      const users = b.units.filter((x) => x.after.includes(u.repo_id)).map((x) => short(x.repo));
      lines.push({
        tone: u.status === 'done' ? 'ok' : 'off',
        text: t('bundle.line.into', { names: users.join(t('bundle.sep')) }),
      });
    } else {
      const build = unitNodes(u.repo_id, [`${p}_build`, `${p}_publish`]);
      const bt = lineTone(build);
      lines.push({ tone: bt, text: lineText(bt, 'build', { version: u.version ?? '' }) });
      const rel = unitNodes(u.repo_id, [`${p}_release`, `${p}_verify`]);
      const rt = lineTone(rel);
      lines.push({ tone: rt, text: lineText(rt, 'release') });
    }
    return {
      id: u.repo_id,
      name: short(u.repo),
      repo: u.repo,
      kind: t(`bundle.role.${u.role}`),
      ver: verOf(u),
      tag: tagOf(u),
      tone:
        u.status === 'done'
          ? 'ok'
          : u.status === 'failed'
            ? 'err'
            : u.status === 'pending' || u.status === 'cancelled'
              ? 'wait'
              : 'run',
      lines,
      col,
      row,
      after: u.after,
    };
  });

  const bad = b.units.find((u) => u.status === 'failed');
  const failedNode = bad
    ? d.nodes.find((n) => n.status === 'failed' && n.key.endsWith(`@${bad.repo_id}`))
    : undefined;
  const stepName = failedNode ? t(`bundle.step.${failedNode.step}`) : '';
  const held = b.units.find((u) => u.needs_relay);
  const relay = held
    ? {
        title: t('bundle.relay_title', { name: short(held.repo) }),
        action: t('bundle.relay', { name: short(held.repo) }),
        note: t('bundle.relay_note', { name: short(held.repo) }),
      }
    : null;
  const failed = bad
    ? {
        title: t('bundle.failed', { name: short(bad.repo), step: stepName }),
        retry: t('bundle.retry', { name: short(bad.repo), step: stepName }),
        note: t('bundle.retry_note', { name: short(bad.repo) }),
      }
    : null;
  const pill: BundleVM['pill'] = bad
    ? {
        tone: 'red',
        text: b.units.some((u) => u.status === 'done')
          ? t('bundle.pill.partial', { name: short(bad.repo), step: stepName })
          : t('bundle.pill.failed', { name: short(bad.repo), step: stepName }),
      }
    : b.notify_sent_at
      ? { tone: 'green', text: t('bundle.pill.done') }
      : {
          tone: 'teal',
          text: t('bundle.pill.running', {
            n: b.units.filter((u) => u.status === 'done').length,
            total: b.units.length,
          }),
        };

  const versions = b.units
    .filter((u) => u.role !== 'library')
    .map((u) => `${short(u.repo)} ${u.version ?? '—'}`)
    .join(' · ');
  const first = o.tasks.find((x) => b.units.some((u) => u.release_task_id === x.id));
  return {
    no: b.no,
    meta: [
      b.no,
      t('bundle.meta.from', { no: o.ticketNo, round: o.round }),
      o.envName,
      ...(first
        ? [t('bundle.meta.by', { who: o.who(first.triggered_by), at: when(first.created_at, t) })]
        : []),
      t('bundle.meta.by_links'),
    ].join(' · '),
    pill,
    units,
    failed,
    relay,
    notify: b.notify_sent_at
      ? {
          sent: true,
          text: t(o.stage === 'test' ? 'bundle.notify.sent_tester' : 'bundle.notify.sent', {
            who: o.tester,
            at: when(b.notify_sent_at, t),
          }),
          versions: t('bundle.notify.versions_sent', { list: versions }),
        }
      : {
          sent: false,
          text: t('bundle.notify.wait'),
          versions: t('bundle.notify.versions', { list: versions }),
        },
    open: units
      .filter((u) => u.tone !== 'ok')
      .map((u) => ({
        name: u.name,
        repo: u.repo,
        from: 'from' in u.ver ? u.ver.from : '—',
        to: 'from' in u.ver ? u.ver.to : t('bundle.ver.merge_only'),
        tag: u.tag,
      })),
  };
}
