// 调用配额 (docs/06 §12.6 第 5 条): how many of one plugin's calls run at once in a workspace and how
// many start in a minute, and how long one may take. Counted in this process: a plugin that hangs or is
// slow takes up only its own share, and its calls past it are refused at once instead of waiting in
// line ahead of other plugins' calls.
import { CALL_LIMIT_DEFAULTS, type CallLimits } from '@cloudcraft/core-protocol';
import { tr } from './i18n.ts';

const MINUTE = 60_000;
/** unanswered calls in a row after which a plugin is left alone, and for how long (docs/10 §12.6) */
const SILENT_CALLS = 5;
const LEFT_ALONE_MS = MINUTE;

/** One plugin of one workspace, and the limits its calls run under. */
export interface Quota {
  key: string;
  limits: CallLimits;
}

export const quotaOf = (
  workspaceId: string,
  m: { moduleId: string; callLimits: unknown },
): Quota => ({
  key: `${workspaceId}:${m.moduleId}`,
  limits: (m.callLimits as CallLimits | null) ?? CALL_LIMIT_DEFAULTS,
});

const running = new Map<string, number>();
const started = new Map<string, number[]>();
const silent = new Map<string, { calls: number; until: number }>();

/**
 * Takes a place for one call: the function that gives it back, or why there is none. Every call that
 * got a place gives it back once it ends.
 */
export function takePlace(q: Quota, now = Date.now()): { done: () => void } | { error: string } {
  if ((silent.get(q.key)?.until ?? 0) > now) return { error: tr('call_quota.silent') };
  const at = running.get(q.key) ?? 0;
  if (at >= q.limits.concurrency)
    return { error: tr('call_quota.concurrency', { n: q.limits.concurrency }) };
  const recent = (started.get(q.key) ?? []).filter((t) => t > now - MINUTE);
  if (recent.length >= q.limits.per_minute) {
    started.set(q.key, recent);
    return { error: tr('call_quota.per_minute', { n: q.limits.per_minute }) };
  }
  recent.push(now);
  started.set(q.key, recent);
  running.set(q.key, at + 1);
  let given = false;
  return {
    done: () => {
      if (given) return;
      given = true;
      const left = (running.get(q.key) ?? 1) - 1;
      if (left > 0) running.set(q.key, left);
      else running.delete(q.key);
    },
  };
}

/**
 * Whether a call got any reply. Past SILENT_CALLS without one in a row, takePlace turns calls down for a
 * minute; the first one after it that is not answered either starts another minute.
 */
export function heardFrom(q: Quota, answered: boolean, now = Date.now()) {
  if (answered) return void silent.delete(q.key);
  const calls = (silent.get(q.key)?.calls ?? 0) + 1;
  silent.set(q.key, { calls, until: calls >= SILENT_CALLS ? now + LEFT_ALONE_MS : 0 });
}

/** How long one call may take: the plugin's own limit, never past what the server allows a call. */
export const timeoutOf = (q: Quota, serverMs: number) =>
  Math.min(q.limits.timeout_seconds * 1000, serverMs);
