// From a round's record (core-protocol round-record.ts) to what the evidence and log tabs say about
// it. Pure functions.
import type {
  BrowserLocator,
  BrowserStep,
  RoundImage,
  RoundLogAttempt,
  RoundLogStep,
  RoundRecord,
  StepLogLine,
  StepLogSection,
} from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';

/** base-group-list → group-list */
export function imageLabel(x: Pick<RoundImage, 'name'>, t: Translate) {
  const name = x.name.replace(/^(?:base|head)-/, '');
  // where the replay stopped: on the failing step before the fix, at the end of the steps after it
  return name === 'failed' || name === 'final' ? t('rv.shot.end') : name;
}

/** The error of an attempt that stopped to ask people (the server's orchestrator, 06 §5.6). */
export const ASKED_ERROR = 'asked';

const STOPS = new Set([
  'no_delivery',
  'model_unreachable',
  'timeout',
  'max_turns',
  'tool_errors',
  'engine_crashed',
  'aborted',
]);

/** Reasons the server and the executor write in a fixed form (06 §3.1, §5.7), in words; null if not one. */
function knownReason(error: string, t: Translate): string | null {
  if (error === 'facts.no_changes' || error.startsWith('delivered without changing any file'))
    return t('wb.reason.no_changes');
  const head = /^facts\.head_mismatch:(.+)$/.exec(error);
  if (head) return t('wb.reason.head_mismatch', { repo: head[1]! });
  if (error === 'human.no_changes') return t('wb.reason.human_no_changes');
  const moved = /^human\.head_moved:(.+)$/.exec(error);
  if (moved) return t('wb.reason.human_head_moved', { repo: moved[1]! });
  if (error === 'gate.touched_existing_tests') return t('wb.reason.touched_tests');
  if (error === 'executor_lost') return t('wb.reason.executor_lost');
  if (error.startsWith('workspace_lost')) return t('wb.reason.workspace_lost');
  if (error.startsWith('replay failed: container error')) return t('wb.reason.container');
  if (error === 'interrupted') return t('wb.reason.interrupted');
  const stop = /^stopped: ([a-z_]+)/.exec(error);
  if (stop && STOPS.has(stop[1]!)) return t(`wb.reason.stop.${stop[1]}`);
  if (error.startsWith('model proxy not reachable')) return t('wb.reason.no_model');
  if (error.startsWith('diagnosis contradicted')) return t('wb.reason.diagnosis_contradicted');
  if (error.startsWith('diagnosis with code changes')) return t('wb.reason.diagnosis_with_changes');
  const build = /^build failed: ([^\n]+)/.exec(error);
  if (build) return t('wb.reason.build_failed', { repo: build[1]! });
  return null;
}

/**
 * Why a round needs help, for the ticket list and the conversation: what is known in words, anything
 * else points to the 执行日志 tab, where the executor's own text is.
 */
export function helpReasonText(reason: string, t: Translate): string {
  const again = /^after (\d+) auto retries: ([\s\S]*)/.exec(reason);
  if (again)
    return t('wb.reason.auto_retried', { n: again[1]!, reason: helpReasonText(again[2]!, t) });
  const known = knownReason(reason, t);
  if (known) return known;
  const text = reasonText(reason, t);
  return text === reason ? t('wb.reason.other') : text;
}

/** What a failed step reports, in words: the replay lists the checks that did not hold. */
export function reasonText(error: string, t: Translate): string {
  if (error === ASKED_ERROR) return t('rv.log.asked');
  const known = knownReason(error, t);
  if (known) return known;
  const files = /^stopped for people: (\d+) files changed, at most (\d+)/.exec(error);
  if (files) return t('rv.log.too_many_files', { n: files[1]!, max: files[2]! });
  const people = /^stopped for people: ([\s\S]+)/.exec(error);
  if (people) return t('rv.log.asked_people', { reason: people[1]! });
  const m = /^replay failed: ([^\n]+)/.exec(error);
  if (!m) return error;
  const names = m[1]!.split(', ').map((k) => {
    const phase = /^((?:base|head)-(?:build|repro|typecheck|tests))-(.+)$/.exec(k);
    if (phase) return `${t(`rv.log.section.${phase[1]}`)} · ${phase[2]}`;
    return k === 'container error' ? t('rv.log.section.container') : t(`wb.check.${k}`);
  });
  return t('rv.log.not_passed', { names: names.join(t('rv.log.sep')) });
}

const locator = (l: BrowserLocator, t: Translate) =>
  t('rv.step.target', { name: l.name || l.text || l.label || l.css || l.role || '' }) +
  (l.nth ? ` #${l.nth + 1}` : '');

/** A browser repro step in words. */
export function stepText(s: BrowserStep, t: Translate): string {
  if ('goto' in s) return t('rv.step.goto', { path: s.goto });
  if ('click' in s) return t('rv.step.click', { target: locator(s.click, t) });
  if ('fill' in s) return t('rv.step.fill', { target: locator(s.fill, t), value: s.value });
  if ('select' in s) return t('rv.step.select', { target: locator(s.select, t), value: s.value });
  if ('screenshot' in s) return t('rv.step.screenshot', { name: s.screenshot });
  return t(`rv.step.expect_${s.mode ?? 'contains'}`, {
    target: s.in ? locator(s.in, t) : t('rv.step.page'),
    text: s.expect_text,
  });
}

export type Verdict = 'pass' | 'fail' | 'untested';

export interface VerifyRow {
  key: string;
  plan: string;
  actual: string;
  verdict: Verdict;
  /** what to look at: a screenshot of the round, or the log */
  evidence: { kind: 'image'; name: string; label: string } | { kind: 'log' } | null;
}

/** The checks that the test and browser rows already tell one by one. */
const COVERED = /^(?:repro|browser)_/;

/** The verification table: each step of the browser repro, each repro test, then the other checks. */
export function verifyRows(r: RoundRecord, t: Translate): VerifyRow[] {
  const rows: VerifyRow[] = [];
  const side = (
    x: { ok: boolean; error: string | null; actual: string | null } | null,
    assert: boolean,
  ) =>
    !x
      ? t('rv.ev.not_run')
      : x.ok
        ? t(assert ? 'rv.ev.holds' : 'rv.ev.ok')
        : x.actual !== null
          ? t('rv.ev.actual', { text: x.actual.slice(0, 80) })
          : (x.error ?? t('rv.ev.failed')).split('\n')[0]!.slice(0, 120);
  r.browser?.steps.forEach((s, i) => {
    const shot = 'screenshot' in s.plan ? s.plan.screenshot : null;
    rows.push({
      key: `step-${i}`,
      plan: stepText(s.plan, t),
      actual: t('rv.ev.both', {
        before: side(s.before, 'expect_text' in s.plan),
        after: side(s.after, 'expect_text' in s.plan),
      }),
      verdict: !s.after ? 'untested' : s.after.ok ? 'pass' : 'fail',
      evidence: shot ? { kind: 'image', name: `head-${shot}`, label: shot } : null,
    });
  });
  // the tests of a conclusion without a change run once, on the current code: the check row says it
  const concluded = r.checks.some((c) => c.key === 'diagnosis_tests');
  for (const x of concluded ? [] : r.tests)
    rows.push({
      key: `test-${x.path}`,
      plan: x.path,
      actual: t('rv.ev.both', {
        before: x.before === null ? t('rv.ev.not_run') : t('rv.ev.exit', { code: x.before }),
        after: x.after === null ? t('rv.ev.not_run') : t('rv.ev.exit', { code: x.after }),
      }),
      // a repro that passes before the fix proves nothing
      verdict:
        x.before === null || x.after === null
          ? 'untested'
          : x.before !== 0 && x.after === 0
            ? 'pass'
            : 'fail',
      evidence: { kind: 'log' },
    });
  for (const c of r.checks.filter((x) => !COVERED.test(x.key)))
    rows.push({
      key: `check-${c.key}`,
      plan: t(`wb.check.${c.key}`),
      actual: t('rv.ev.check_ran'),
      verdict: c.ok ? 'pass' : 'fail',
      evidence: { kind: 'log' },
    });
  return rows;
}

export interface ImagePair {
  label: string;
  before: RoundImage | null;
  after: RoundImage | null;
}

/** The same shot before and after the fix, next to each other. */
export function imagePairs(images: RoundImage[], t: Translate): ImagePair[] {
  const out: ImagePair[] = [];
  for (const x of images) {
    const label = imageLabel(x, t);
    let pair = out.find((p) => p.label === label && !p[x.side]);
    if (!pair) out.push((pair = { label, before: null, after: null }));
    pair[x.side] = x;
  }
  return out;
}

export type LogTone = 'ok' | 'err' | 'run' | 'wait';

export const logTone = (status: string): LogTone =>
  status === 'done' || status === 'skipped' || status === 'skipped_inherited'
    ? 'ok'
    : status === 'failed'
      ? 'err'
      : status === 'running'
        ? 'run'
        : 'wait';

/** Which step the log tab opens on: what failed, else what runs, else the last one that ended. */
export function openingStep(steps: RoundLogStep[]): string | null {
  const by = (tone: LogTone) => steps.filter((s) => logTone(s.status) === tone);
  return (by('err')[0] ?? by('run')[0] ?? by('ok').at(-1) ?? steps[0])?.key ?? null;
}

/** The round whose result an attempt kept instead of running again. */
export const inheritedRound = (a: RoundLogAttempt): number | null => {
  const m = /^round:(\d+)$/.exec(a.skip_reason ?? '');
  return m ? Number(m[1]) : null;
};

export interface LogRow {
  no: number;
  section: string;
  line: StepLogLine;
  /** first line of its section */
  first: boolean;
}

export const logRows = (sections: StepLogSection[]): LogRow[] => {
  let no = 0;
  return sections.flatMap((s) =>
    s.lines.map((line, i) => ({ no: ++no, section: s.kind, line, first: i === 0 })),
  );
};

/** A long log's part that says what went wrong, as many lines as the dark block shows. */
export function keyLines(
  sections: StepLogSection[],
  max = 40,
): { section: StepLogSection; lines: StepLogLine[]; hidden: number }[] {
  const bad = sections.filter((s) => s.ok === false);
  // nothing judged wrong: the end of the last section that says anything
  const shown = bad.length ? bad : sections.filter((s) => s.lines.length).slice(-1);
  const each = Math.max(8, Math.floor(max / Math.max(1, shown.length)));
  return shown.map((section) => {
    const n = section.lines.length;
    const firstBad = section.lines.findIndex((l) => l.level === 'error');
    // around the first error when there is one, else the end
    const from =
      firstBad >= 0 ? Math.max(0, Math.min(firstBad - 3, n - each)) : Math.max(0, n - each);
    return {
      section,
      lines: section.lines.slice(from, from + each),
      hidden: Math.max(0, n - each),
    };
  });
}
