// Emergency rollback in the release executor (docs/06 §7.4 item 4): the release history, what going
// back to one version would change, and going back — each with the acting person's own account. The
// values of passwords and keys never leave here: only whether they change does.
import {
  isReleaseProvider,
  type ConfigSnapshot,
  type ReleaseContext,
  type ReleaseRollback,
  type RollbackDiffRow,
  type RollbackFailure,
  type StepAssignment,
} from '@cloudcraft/core-protocol';
import type { StepHandler, StepResult } from '../runner/loop.ts';
import { failed, releaseCtx, secretsOf, type ReleaseStepDeps } from './steps.ts';

const HISTORY = 50;
const ROWS = 200;
const VALUE = 400;

const SECRET_KEY =
  /pass(word|wd)?|secret|token|api[-_.]?key|access[-_.]?key|credential|private[-_.]?key/i;
const HIDDEN = '••••••';
/** secrets inside a value: JSON or query style fields, and the password of a URL */
const INNER =
  /(["']?[\w.-]*(?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?key|credential)[\w.-]*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&}]+)/gi;
const USERINFO = /(\/\/[^/@\s:]+:)[^/@\s]+@/g;

export function shown(key: string, value: string | undefined) {
  if (value === undefined) return null;
  if (SECRET_KEY.test(key)) return HIDDEN;
  return value.replace(USERINFO, `$1${HIDDEN}@`).replace(INNER, `$1${HIDDEN}`).slice(0, VALUE);
}

const ORDER = { own: 0, with_it: 1, same: 2 };
export function diffRows(live: ConfigSnapshot, target: ConfigSnapshot): RollbackDiffRow[] {
  const own = new Set(target.own_keys);
  return [...new Set([...Object.keys(live.items), ...Object.keys(target.items)])]
    .map((key) => {
      const same = live.items[key] === target.items[key];
      return {
        key,
        kind: same ? ('same' as const) : own.has(key) ? ('own' as const) : ('with_it' as const),
        now: shown(key, live.items[key]),
        target: shown(key, target.items[key]),
      };
    })
    .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.key.localeCompare(b.key));
}

const head = (s: ConfigSnapshot) => ({
  revision: s.revision,
  version: s.version,
  commit: s.commit,
});

const refused = (why: RollbackFailure, error: string): StepResult =>
  failed(error, { failure: why });

interface Work {
  ctx: ReleaseContext;
  rb: ReleaseRollback;
  env: string;
}

const step =
  (d: ReleaseStepDeps, fn: (w: Work, s: StepAssignment) => Promise<StepResult>): StepHandler =>
  async (s) => {
    const { s: secrets, plugin } = await secretsOf(d, s);
    if (!isReleaseProvider(plugin) || !plugin.rollback)
      return failed(`${secrets.plugin_id} can not roll an environment back`);
    return fn(
      { ctx: releaseCtx(secrets, s), rb: plugin.rollback, env: String(s.config.provider_env) },
      s,
    );
  };

const changedKeys = (live: ConfigSnapshot, target: ConfigSnapshot) =>
  diffRows(live, target)
    .filter((r) => r.kind !== 'same')
    .map((r) => r.key);

async function preview(w: Work, s: StepAssignment): Promise<StepResult> {
  const live = await w.rb.snapshot(w.ctx, w.env, null);
  const target = await w.rb.snapshot(w.ctx, w.env, String(s.config.target_revision));
  if (!live || !target) return refused('target_gone', 'this version is no longer on the provider');
  const rows = diffRows(live, target);
  return {
    outcome: 'done',
    output: {
      live: head(live),
      target: head(target),
      rows: rows.slice(0, ROWS),
      more: Math.max(0, rows.length - ROWS),
      unpublished: live.unpublished,
      changed_keys: changedKeys(live, target),
    },
  };
}

/** Rolls back only what the person saw, then reads back whether the whole configuration is the target's. */
async function rollBack(w: Work, s: StepAssignment): Promise<StepResult> {
  const c = s.config as {
    target_revision: string;
    live_revision: string;
    title: string;
    reason: string;
  };
  const live = await w.rb.snapshot(w.ctx, w.env, null);
  if (live?.revision !== c.live_revision)
    return refused(
      'live_changed',
      `${w.env} runs ${live?.version ?? live?.revision ?? 'nothing'} now, not what was confirmed`,
    );
  const target = await w.rb.snapshot(w.ctx, w.env, c.target_revision);
  if (!target) return refused('target_gone', 'this version is no longer on the provider');
  let done: { method: string | null; command: string | null };
  let problem: Error | null = null;
  try {
    done = await w.rb.rollback(w.ctx, {
      env: w.env,
      to_revision: c.target_revision,
      title: c.title,
      reason: c.reason,
    });
  } catch (e) {
    // the answer may be what was lost: what the environment runs decides
    problem = e as Error;
    done = { method: null, command: null };
  }
  let now: ConfigSnapshot | null;
  try {
    now = await w.rb.snapshot(w.ctx, w.env, null);
  } catch (e) {
    if (problem) return refused('other', problem.message);
    return {
      outcome: 'done',
      output: { ...done, readback: 'unknown', readback_error: (e as Error).message.slice(0, 500) },
    };
  }
  const off = now ? changedKeys(now, target) : Object.keys(target.items);
  if (problem && off.length) return refused('other', problem.message);
  return {
    outcome: 'done',
    output: {
      ...done,
      readback: off.length ? 'mismatch' : 'matched',
      readback_keys: off.slice(0, ROWS),
    },
  };
}

export function rollbackHandlers(d: ReleaseStepDeps): Record<string, StepHandler> {
  return {
    rollback_history: step(d, async (w) => ({
      outcome: 'done',
      output: { items: await w.rb.history(w.ctx, w.env, HISTORY) },
    })),
    rollback_preview: step(d, preview),
    rollback_run: step(d, rollBack),
  };
}
