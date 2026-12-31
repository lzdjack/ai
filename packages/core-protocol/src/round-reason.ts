// Why a step stopped, in words (06 §3.1, §5.7): the reasons the server and the executor write in a fixed
// form, shared by the workbench and the server's notices. Each side passes its own lookup of
// i18n/zh-CN.json; anything not known points to the 执行日志 tab instead of showing the raw text.

import type { FailedCheck } from './api-tickets.ts';

/** Looks up a text of i18n/zh-CN.json. */
export type ReasonTranslate = (key: string, values?: Record<string, string | number>) => string;

/** The help reason of a round a fixer stopped (「停止本轮」, 06 §3.1): the ticket says 「本轮已停止」. */
export const ROUND_STOPPED = 'round.stopped';

/** How the replay of a delivery says which of its checks did not hold. */
const REPLAY_FAILED = /^replay failed: ([^\n]+)/;

/**
 * The machine check ran and turned the delivery down, so the Bot can do something about it (06 §5.7).
 * Not when the run itself broke, when the code did not build before the change either, or when only
 * swapping the build into the page failed: another attempt would meet the same.
 */
export function deliveryRejected(error: string): boolean {
  const names = REPLAY_FAILED.exec(error)?.[1]!.split(', ') ?? [];
  return (
    names.some((k) => k !== 'container error' && k !== 'replacement_invariants') &&
    !names.some((k) => k.startsWith('base-build-'))
  );
}

/** The checks a delivery was let through with, in words: 类型检查没过（web）、既有测试没过（web）. */
export function failedCheckText(failed: FailedCheck[], t: ReasonTranslate): string {
  return failed
    .map(
      (c) =>
        `${t(`wb.check_failed.${c.key}`)}${c.repo ? t('wb.check_failed.in', { repo: c.repo }) : ''}`,
    )
    .join(t('ob.list_sep'));
}

const STOPS = new Set([
  'no_delivery',
  'model_unreachable',
  'timeout',
  'max_requests',
  'engine_crashed',
  'same_call_failed',
  'too_many_blocks',
  'no_model',
  'aborted',
]);

/**
 * What a round that stopped is missing (`stopped: missing <what>`, 06 §16.20.1 U10), as the AI named it;
 * null when it stopped for another reason.
 */
export const missingOf = (reason: string): string | null =>
  /(?:^|: )stopped: missing (.+)$/s.exec(reason)?.[1] ?? null;

/** Reasons the server and the executor write in a fixed form (06 §3.1, §5.7), in words; null if not one. */
function knownReason(error: string, t: ReasonTranslate): string | null {
  if (error === 'facts.no_changes' || error.startsWith('delivered without changing any file'))
    return t('wb.reason.no_changes');
  const head = /^facts\.head_mismatch:(.+)$/.exec(error);
  if (head) return t('wb.reason.head_mismatch', { repo: head[1]! });
  const bypass = /^facts\.not_via_git_proxy:(.+)$/.exec(error);
  if (bypass) return t('wb.reason.not_via_git_proxy', { repo: bypass[1]! });
  // the Git proxy turned a Bot's push down (06 §16.13): push_refused:<reason>:<repo>[:<paths>]
  const push = /^push_refused:([a-z_]+):([^:]+)(?::(.+))?$/.exec(error);
  if (push) return t(`wb.reason.push_refused.${push[1]}`, { repo: push[2]!, paths: push[3] ?? '' });
  if (error === 'human.no_changes') return t('wb.reason.human_no_changes');
  const moved = /^human\.head_moved:(.+)$/.exec(error);
  if (moved) return t('wb.reason.human_head_moved', { repo: moved[1]! });
  if (error === 'gate.touched_existing_tests') return t('wb.reason.touched_tests');
  const weak = /^gate\.weakened_tests: (.+)$/.exec(error);
  if (weak)
    return t('wb.reason.weakened_tests', {
      files: weak[1]!
        .split(', ')
        .map((x) => {
          const [, by, file] = /^([a-z]+) (.+)$/.exec(x) ?? [];
          return by ? `${file} ${t(`wb.weakened.${by}`)}` : x;
        })
        .join(t('rv.log.sep')),
    });
  if (error === ROUND_STOPPED) return t('wb.reason.round_stopped');
  if (error === 'executor_lost') return t('wb.reason.executor_lost');
  // a plugin step the core did not hand over: the plugin's state, or the person's keys (06 §12.2)
  const refused = /^plugin_refused:([a-z_.]+)$/.exec(error);
  if (refused) return t('wb.reason.plugin_refused', { reason: t(`error.${refused[1]}`) });
  const plugin = PLUGIN_STOP.exec(error);
  if (plugin) return t(`wb.reason.plugin_${plugin[1]}`, { plugin: plugin[2]! });
  if (error.startsWith('workspace_lost')) return t('wb.reason.workspace_lost');
  if (error.startsWith('replay failed: container error')) return t('wb.reason.container');
  if (error === 'interrupted') return t('wb.reason.interrupted');
  const missing = /^stopped: missing /.test(error) && missingOf(error);
  if (missing) return t('wb.reason.stop.missing', { what: missing });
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
export function helpReasonText(reason: string, t: ReasonTranslate): string {
  const again = /^after (\d+) auto retries: ([\s\S]*)/.exec(reason);
  if (again)
    return t('wb.reason.auto_retried', { n: again[1]!, reason: helpReasonText(again[2]!, t) });
  const back = /^after (\d+) auto returns: ([\s\S]*)/.exec(reason);
  if (back)
    return t('wb.reason.auto_returned', { n: back[1]!, reason: helpReasonText(back[2]!, t) });
  const known = knownReason(reason, t);
  if (known) return known;
  const text = reasonText(reason, t);
  return text === reason ? t('wb.reason.other') : text;
}

/** What a failed step reports, in words: the replay lists the checks that did not hold. */
export function reasonText(error: string, t: ReasonTranslate): string {
  const known = knownReason(error, t);
  if (known) return known;
  const files = /^stopped for people: (\d+) files changed, at most (\d+)/.exec(error);
  if (files) return t('rv.log.too_many_files', { n: files[1]!, max: files[2]! });
  const people = /^stopped for people: ([\s\S]+)/.exec(error);
  if (people) return t('rv.log.asked_people', { reason: people[1]! });
  const m = REPLAY_FAILED.exec(error);
  if (!m) return error;
  const names = m[1]!.split(', ').map((k) => {
    const phase = /^((?:base|head)-(?:build|repro|typecheck|tests|ratchet))-(.+)$/.exec(k);
    if (phase) return `${t(`rv.log.section.${phase[1]}`)} · ${phase[2]}`;
    return k === 'container error' ? t('rv.log.section.container') : t(`wb.check.${k}`);
  });
  return t('rv.log.not_passed', { names: names.join(t('rv.log.sep')) });
}

/** A plugin step that waits, or that nobody knows the end of (docs/10 §12.6, §13.6). */
const PLUGIN_STOP = /^plugin_(off|busy|silent|unsure|args):(.+)$/;
/** Nobody knows whether the plugin did it: 「已经做成了」 is offered beside running it again. */
export const pluginUnsure = (error: string | null | undefined) =>
  /(^|: )plugin_unsure:/.test(error ?? '');
