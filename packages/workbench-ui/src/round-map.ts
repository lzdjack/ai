// From a round's record (core-protocol round-record.ts) to what the evidence and log tabs say about
// it. Pure functions.
import type {
  NoPage,
  RoundBrowserStep,
  BrowserLocator,
  BrowserStep,
  RoundImage,
  RoundLogAttempt,
  RoundLogStep,
  RoundRecord,
  StepLogLine,
  StepLogSection,
  RoundVideo,
} from '@cloudcraft/core-protocol';
import { evidenceName, RECORDING_NAMES } from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';

/** base-group-list → group-list */
export function imageLabel(x: Pick<RoundImage, 'name'>, t: Translate) {
  const name = x.name.replace(/^(?:base|head)-/, '');
  // where the replay stopped: on the failing step before the fix, at the end of the steps after it
  return name === 'failed' || name === 'final' ? t('rv.shot.end') : name;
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

/** later: done after the review, in the test environment; waiting: sent there, not retested yet */
/** `unproven`: the page repro ran or tried to, and says nothing about the fix (06 §16.21). */
export type Verdict = 'pass' | 'fail' | 'untested' | 'unproven' | 'later' | 'waiting';

/** Why the page shows nothing about the fix, in the reviewer's words. */
export const noPageText = (x: NoPage, t: Translate) =>
  t(`wb.no_page.${x.code}`, { note: x.note ?? '' });

/** The same as one line among the checks of a delivery. */
export const noPageLine = (x: NoPage, t: Translate) =>
  x.code === 'ai_skipped' ? noPageText(x, t) : t('wb.no_page.line', { why: noPageText(x, t) });

/** Sending the round back can bring a page repro: the rest is the machine's or the environment's. */
export const canAskPage = (x: NoPage | null) =>
  !!x && ['ai_skipped', 'not_before', 'before_broke', 'after_broke'].includes(x.code);

/** The page showed the bug before the fix, and what became of it after. */
export const shownOnPage = (r: Pick<RoundRecord, 'browser' | 'no_page'>) =>
  !!r.browser && !r.no_page;

/** Repro tests or the ticket's acceptance check ran against the fix. */
export const provenByTests = (r: { checks: { key: string }[] }, tests: unknown[]) =>
  tests.length > 0 || r.checks.some((c) => c.key.startsWith('acceptance_'));

/** What a side's recording shows until it plays: the last screenshot of that side. */
export const posterOf = (images: RoundImage[], side: 'before' | 'after') =>
  images.findLast((x) => x.side === side && x.evidence_id && !x.purged)?.evidence_id ?? null;

export interface VerifyRow {
  key: string;
  plan: string;
  actual: string;
  verdict: Verdict;
  /** what to look at: a screenshot of the round, a stretch of a recording, or the log */
  evidence:
    | { kind: 'image'; name: string; label: string }
    | { kind: 'video'; side: 'before' | 'after'; from: number; to: number }
    | { kind: 'log' }
    | { kind: 'release' }
    | null;
}

/** The evidence name of a side's recording, as marks and the preview know it. */
export const videoName = (side: 'before' | 'after') =>
  evidenceName(side === 'before' ? 'base' : 'head', RECORDING_NAMES.video);

/** 18 400 ms → 0:18 (a recording's clock) */
export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The checks that the test and browser rows already tell one by one. */
const COVERED = /^(?:repro|browser)_/;

/** The code a check ran on: most run on the fixed code, some before the fix or with it taken out. */
const ranOn = (key: string) =>
  key.endsWith('_fails_before')
    ? 'rv.ev.check_ran_before'
    : key.endsWith('_fails_reversed')
      ? 'rv.ev.check_ran_reversed'
      : key === 'replacement_invariants'
        ? 'rv.ev.check_ran_both'
        : key === 'diagnosis_tests'
          ? 'rv.ev.check_ran_current'
          : 'rv.ev.check_ran';

/**
 * The verification table: each step of the browser repro, each repro test, the other checks, then
 * the retest in the test environment. `latest`: the round is the ticket's last one, so a round
 * not shown on a page still has that retest ahead of it, when its workflow has one.
 */
export function verifyRows(r: RoundRecord, t: Translate, latest = false): VerifyRow[] {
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
  const recorded = new Set(r.videos.filter((v) => v.video_id && !v.purged).map((v) => v.side));
  // where the step shows on a recording: after the fix when it ran there, else before it
  const stretch = (s: RoundBrowserStep) => {
    for (const side of ['after', 'before'] as const) {
      const x = s[side];
      if (x && x.start_ms !== null && x.end_ms !== null && recorded.has(side))
        return { kind: 'video' as const, side, from: x.start_ms, to: x.end_ms };
    }
    return null;
  };
  // a browser that never opened has nothing to say step by step: the row under them says why
  const steps = r.browser?.steps ?? [];
  const opened = !r.no_page || steps.some((s) => s.before || s.after);
  (opened ? steps : []).forEach((s, i) => {
    const shot = 'screenshot' in s.plan ? s.plan.screenshot : null;
    rows.push({
      key: `step-${i}`,
      plan: stepText(s.plan, t),
      actual: t('rv.ev.both', {
        before: side(s.before, 'expect_text' in s.plan),
        after: side(s.after, 'expect_text' in s.plan),
      }),
      verdict: !s.after ? 'untested' : s.after.ok ? 'pass' : 'fail',
      evidence: shot ? { kind: 'image', name: `head-${shot}`, label: shot } : stretch(s),
    });
  });
  if (r.no_page && r.no_page.code !== 'ai_skipped')
    rows.push({
      key: 'page',
      plan: t('wb.no_page.plan'),
      actual: noPageText(r.no_page, t),
      verdict: 'unproven',
      evidence: null,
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
      actual: t(ranOn(c.key)),
      verdict: c.ok ? 'pass' : 'fail',
      evidence: { kind: 'log' },
    });
  const x = r.retest;
  if (x)
    rows.push({
      key: 'retest',
      plan: t('rv.ev.retest.plan'),
      actual:
        x.outcome === 'pending'
          ? x.version
            ? t(x.mine ? 'rv.ev.retest.sent_mine' : 'rv.ev.retest.sent', {
                v: x.version,
                who: x.tester,
              })
            : t(x.mine ? 'rv.ev.retest.wait_mine' : 'rv.ev.retest.wait', { who: x.tester })
          : x.outcome === 'passed'
            ? (x.comment ?? t('rv.ev.retest.passed_by', { who: x.tester }))
            : t('rv.ev.retest.rejected', { text: x.comment ?? '' }),
      verdict: x.outcome === 'pending' ? 'waiting' : x.outcome === 'passed' ? 'pass' : 'fail',
      evidence: { kind: 'release' },
    });
  else if (latest && r.retest_planned && !shownOnPage(r) && r.repos.length)
    rows.push({
      key: 'retest',
      plan: t('rv.ev.retest.plan'),
      actual: t('rv.ev.retest.later'),
      verdict: 'later',
      evidence: null,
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

/** where the recordings of a round stand among its pairs: one entry, played side by side */
export const VIDEOS = -1;

/**
 * The before / after under a whole file (design PC-完整文件与证据预览): the recordings when both
 * sides play, else the last complete pair of screenshots, where the fix shows. `pair`: what it opens.
 */
export function relatedEvidence(pairs: ImagePair[], videos: RoundVideo[], t: Translate) {
  const clips = videos.filter((v) => v.video_id && !v.purged);
  if (clips.length === 2 || !pairs.length)
    return clips.map((v) => ({
      side: v.side,
      pair: VIDEOS,
      label: `${t('rv.ev.video')}${t('rt.dot')}${clock(v.duration_ms)}`,
    }));
  const pair = Math.max(
    0,
    pairs.findLastIndex((x) => x.before && x.after),
  );
  return (['before', 'after'] as const)
    .filter((side) => pairs[pair]![side])
    .map((side) => ({ side, pair, label: pairs[pair]!.label }));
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
