// 配置下发与锁定 in /admin (docs/06 §2.3 scoped_configs, 01 §10.7): non-secret settings the workspace
// hands down to its projects.
//
// A release key is one policy column of every repository of a project (repo_targets, released or not),
// read in many places, so the workspace value is written through to the rows rather than resolved when
// read; a repository joining a project starts with the workspace values. A row follows the
// workspace while it holds the workspace value (the default while none is set): changing the value
// moves the rows that held the old one. Locking first keeps each row's own value in `saved`, then sets
// the workspace value; the release settings refuse to change a locked field. Unlocking writes the kept
// values back. A uniform key (the review levels) is set only here and read where it applies.
// Writes need core:projects:manage on top of the /admin permission and go to the security audit.
import {
  ActorPolicy as ActorPolicySchema,
  RELEASE_CONFIG_FIELDS,
  SCOPED_CONFIG_DEFAULTS,
  SCOPED_CONFIG_KEYS,
  isReleaseConfigKey,
  type ReleaseConfigKey,
  type ReleasePolicyField,
  type RiskLimit,
  type RiskRules,
  type ScopedConfig,
  type ScopedConfigKey,
  type ScopedConfigProject,
  type ScopedConfigRequest,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  projects,
  repoTargets,
  repos,
  scopedConfigs,
  type ActorPolicy,
} from '../db/schema/index.ts';
import { whoChanged } from '../db/same-spot.ts';
import { RevConflictError, insertRow, recordEvent, updateRow } from '../db/write.ts';
import { asAdmin } from './admin-service.ts';
import { ApiFailure } from './errors.ts';
import { checkPolicy } from './release-config-service.ts';
import { actorPerms } from './role-service.ts';

type Row = typeof scopedConfigs.$inferSelect;
type Target = typeof repoTargets.$inferSelect;

const MANAGE = 'core:projects:manage';
const UNIFORM: ReadonlySet<string> = new Set([
  'risk.l0',
  'risk.l1',
  'risk.high_risk_paths',
  'risk.ci_paths',
]);
/** written through by /admin: not something a project member rewinds from the operation log */
const SYNC = { revertMode: 'non_revertible' } as const;

/** Each policy of a repository by its ReleaseConfigRequest name, as its column of repo_targets. */
export const POLICY_COLUMN = {
  test_reviewers: 'testReviewers',
  main_reviewers: 'mainReviewers',
  test_deployers: 'testDeployers',
  prod_deployers: 'prodDeployers',
  retest_policy: 'retestPolicy',
} as const satisfies Record<ReleasePolicyField, keyof Target>;
export const POLICY_FIELDS = Object.keys(POLICY_COLUMN) as ReleasePolicyField[];
const RELEASE_KEYS = Object.keys(RELEASE_CONFIG_FIELDS) as ReleaseConfigKey[];
const columnOf = (k: ReleaseConfigKey) => POLICY_COLUMN[RELEASE_CONFIG_FIELDS[k]];

/** Policies by field name → the columns to write. */
export const policyPatch = (p: Partial<Record<ReleasePolicyField, ActorPolicy>>) =>
  Object.fromEntries(
    POLICY_FIELDS.flatMap((f) => (p[f] ? [[POLICY_COLUMN[f], p[f]] as const] : [])),
  ) as Partial<Target>;

/** A repository's policies by field name. */
export const policiesOf = (t: Target) =>
  Object.fromEntries(POLICY_FIELDS.map((f) => [f, t[POLICY_COLUMN[f]]])) as Record<
    ReleasePolicyField,
    ActorPolicy
  >;

/** The same people: order and repeats do not count. */
export function samePolicy(a: ActorPolicy, b: ActorPolicy) {
  if (a.type !== b.type) return false;
  if (a.type !== 'users') return true;
  const x = [...new Set(a.users ?? [])].sort();
  const y = [...new Set(b.users ?? [])].sort();
  return x.length === y.length && x.every((u, i) => u === y[i]);
}

const tidy = (p: ActorPolicy): ActorPolicy =>
  p.type === 'users' ? { type: 'users', users: [...new Set(p.users ?? [])] } : { type: p.type };

async function workspaceRow(tx: Tx): Promise<Row | null> {
  const [r] = await tx
    .select()
    .from(scopedConfigs)
    .where(and(eq(scopedConfigs.scopeType, 'workspace'), isNull(scopedConfigs.deletedAt)));
  return r ?? null;
}

/** 0 before anything is set; the row's first version is 1 */
const revOf = (row: Row | null) => (row ? row.rev + 1 : 0);
const valueOf = (row: Row | null, key: ScopedConfigKey): unknown =>
  row?.values[key] ?? SCOPED_CONFIG_DEFAULTS[key];
const lockedIn = (row: Row | null, key: string) => !!row?.lockedKeys.includes(key);

/** What a repository joining a project starts with, and what the project may not change. */
export async function releaseDefaults(tx: Tx) {
  const row = await workspaceRow(tx);
  const defaults = {} as Record<ReleasePolicyField, ActorPolicy>;
  const locked: ReleasePolicyField[] = [];
  for (const k of RELEASE_KEYS) {
    const f = RELEASE_CONFIG_FIELDS[k];
    defaults[f] = valueOf(row, k) as ActorPolicy;
    if (lockedIn(row, k)) locked.push(f);
  }
  return { defaults, locked };
}

/** The locked fields as the workspace sets them: what a repository brought back takes. */
export async function lockedPolicies(tx: Tx): Promise<Partial<Target>> {
  const { defaults, locked } = await releaseDefaults(tx);
  return policyPatch(Object.fromEntries(locked.map((f) => [f, defaults[f]])));
}

/** A restore from the operation log may not take a locked field away from the workspace value. */
export async function assertLockedKept(tx: Tx, before: Target, after: Target) {
  const row = await workspaceRow(tx);
  for (const k of RELEASE_KEYS)
    if (lockedIn(row, k) && !samePolicy(before[columnOf(k)], after[columnOf(k)]))
      throw new ApiFailure(409, 'release_config.locked', { field: RELEASE_CONFIG_FIELDS[k] });
}

/** The review levels as the workspace sets them, over what a project has of its own. */
export async function workspaceRiskRules(tx: Tx): Promise<RiskRules> {
  const row = await workspaceRow(tx);
  const out: RiskRules = {};
  const l0 = row?.values['risk.l0'] as RiskLimit | undefined;
  const l1 = row?.values['risk.l1'] as RiskLimit | undefined;
  const paths = row?.values['risk.high_risk_paths'] as string[] | undefined;
  if (l0) Object.assign(out, { l0_max_lines: l0.lines, l0_max_files: l0.files });
  if (l1) Object.assign(out, { l1_max_lines: l1.lines, l1_max_files: l1.files });
  if (paths) out.high_risk_paths = paths;
  const ci = row?.values['risk.ci_paths'] as string[] | undefined;
  if (ci) out.ci_paths = ci;
  return out;
}

/** A member handing over: the workspace values and the kept project values name the successor. */
export async function handOverConfigs(tx: Tx, ctx: ActorCtx, from: string, to: string) {
  const row = await workspaceRow(tx);
  if (!row) return;
  const swap = (v: unknown): unknown => {
    const p = v as ActorPolicy | undefined;
    if (p?.type !== 'users' || !(p.users ?? []).includes(from)) return v;
    return tidy({ type: 'users', users: p.users!.map((u) => (u === from ? to : u)) });
  };
  const values = Object.fromEntries(Object.entries(row.values).map(([k, v]) => [k, swap(v)]));
  const saved = Object.fromEntries(
    Object.entries(row.saved).map(([k, m]) => [
      k,
      Object.fromEntries(Object.entries(m).map(([id, v]) => [id, swap(v)])),
    ]),
  );
  if (
    JSON.stringify({ values, saved }) === JSON.stringify({ values: row.values, saved: row.saved })
  )
    return;
  await updateRow(tx, ctx, scopedConfigs, row.id, { values, saved } as never, {
    action: 'bind_change',
    revertMode: 'non_revertible',
  });
}

/** Every repository of a project, read-only ones too: one made writable later keeps the lock. */
async function targetRows(tx: Tx) {
  return tx
    .select({ c: repoTargets, project: projects.name, repo: repos.path, access: repos.accessMode })
    .from(repoTargets)
    .innerJoin(projects, eq(projects.id, repoTargets.projectId))
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .where(and(isNull(projects.deletedAt), isNull(repoTargets.deletedAt), isNull(repos.deletedAt)))
    .orderBy(asc(projects.name), asc(repos.path));
}

/** Those whose policies matter: the repositories the project may change. */
const writableRows = async (tx: Tx) =>
  (await targetRows(tx)).filter((x) => x.access === 'read_write');

function toWire(row: Row | null, key: ScopedConfigKey, rows: { c: Target }[]): ScopedConfig {
  const value = valueOf(row, key);
  return {
    key,
    value: row?.values[key] ?? null,
    default: SCOPED_CONFIG_DEFAULTS[key],
    locked: lockedIn(row, key),
    uniform: UNIFORM.has(key),
    changed: isReleaseConfigKey(key)
      ? rows.filter(({ c }) => !samePolicy(c[columnOf(key)], value as ActorPolicy)).length
      : 0,
    rev: revOf(row),
  };
}

export function listConfigs(db: Db, actorId: string, wsId: string): Promise<ScopedConfig[]> {
  return asAdmin(db, actorId, wsId, async (tx) => {
    const row = await workspaceRow(tx);
    const rows = await writableRows(tx);
    return SCOPED_CONFIG_KEYS.map((k) => toWire(row, k, rows));
  });
}

function keyOf(key: string): ScopedConfigKey {
  if (!(SCOPED_CONFIG_KEYS as readonly string[]).includes(key))
    throw new ApiFailure(404, 'config.not_found');
  return key as ScopedConfigKey;
}

/** A release key, repository by repository: following, its own value, or locked (and what it had). */
export function listConfigProjects(
  db: Db,
  actorId: string,
  wsId: string,
  key: string,
): Promise<ScopedConfigProject[]> {
  return asAdmin(db, actorId, wsId, async (tx) => {
    const k = keyOf(key);
    if (!isReleaseConfigKey(k)) return [];
    const row = await workspaceRow(tx);
    const value = valueOf(row, k) as ActorPolicy;
    const locked = lockedIn(row, k);
    return (await writableRows(tx)).map(({ c, project, repo }) => ({
      project_id: c.projectId,
      project_name: project,
      repo_path: repo,
      value: c[columnOf(k)],
      source: locked ? 'locked' : samePolicy(c[columnOf(k)], value) ? 'follow' : 'own',
      saved: locked ? (row?.saved[k]?.[c.id] ?? null) : null,
    }));
  });
}

const Limit = Type.Object(
  {
    lines: Type.Integer({ minimum: 1, maximum: 100000 }),
    files: Type.Integer({ minimum: 1, maximum: 10000 }),
  },
  { additionalProperties: false },
);
const Paths = Type.Array(Type.String({ minLength: 1, maxLength: 100, pattern: '\\S' }), {
  minItems: 1,
  maxItems: 50,
});

/** The value as it is kept, or the reason it cannot be. */
async function checkValue(tx: Tx, row: Row | null, key: ScopedConfigKey, v: unknown) {
  if (v === null) return null;
  const bad = () => new ApiFailure(400, 'config.invalid', { key });
  if (isReleaseConfigKey(key)) {
    if (!Value.Check(ActorPolicySchema, v)) throw bad();
    const p = tidy(v as ActorPolicy);
    await checkPolicy(tx, RELEASE_CONFIG_FIELDS[key], p);
    return p;
  }
  if (key === 'risk.high_risk_paths' || key === 'risk.ci_paths') {
    if (!Value.Check(Paths, v)) throw bad();
    return [...new Set((v as string[]).map((s) => s.trim()))];
  }
  if (!Value.Check(Limit, v)) throw bad();
  // the small-change limit stays within the medium one
  const l0 = (key === 'risk.l0' ? v : valueOf(row, 'risk.l0')) as RiskLimit;
  const l1 = (key === 'risk.l1' ? v : valueOf(row, 'risk.l1')) as RiskLimit;
  if (l0.lines > l1.lines || l0.files > l1.files)
    throw new ApiFailure(400, 'config.risk_order', { key });
  return { lines: (v as RiskLimit).lines, files: (v as RiskLimit).files };
}

/**
 * Sets a key's workspace value and lock. Repositories that followed the old value take the new one;
 * locking keeps the others' own values and sets the workspace value, unlocking writes them back.
 */
export function updateConfig(
  db: Db,
  actorId: string,
  wsId: string,
  key: string,
  req: ScopedConfigRequest,
): Promise<ScopedConfig> {
  return asAdmin(db, actorId, wsId, async (tx, ctx) => {
    await actorPerms(tx, actorId, MANAGE);
    const k = keyOf(key);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('cc:scoped_configs'), hashtext(${ctx.workspaceId}))`,
    );
    const row = await workspaceRow(tx);
    if (revOf(row) !== req.rev)
      throw new RevConflictError(
        revOf(row),
        row ? await whoChanged(tx, 'scoped_configs', row.id) : undefined,
      );
    if (req.locked && UNIFORM.has(k)) throw new ApiFailure(400, 'config.invalid', { key: k });
    const value = await checkValue(tx, row, k, req.value);
    const wasLocked = lockedIn(row, k);
    const before = { key: k, value: row?.values[k] ?? null, locked: wasLocked };

    const saved = { ...(row?.saved ?? {}) };
    let moved = 0;
    if (isReleaseConfigKey(k)) {
      const col = columnOf(k);
      const old = valueOf(row, k) as ActorPolicy;
      const next = (value ?? SCOPED_CONFIG_DEFAULTS[k]) as ActorPolicy;
      const kept = { ...(saved[k] ?? {}) } as Record<string, ActorPolicy>;
      for (const { c } of await targetRows(tx)) {
        const own = c[col];
        let to: ActorPolicy = own;
        if (wasLocked && !req.locked) to = kept[c.id] ?? next;
        else if (wasLocked || samePolicy(own, old)) to = next;
        else if (req.locked) {
          kept[c.id] = own;
          to = next;
        }
        if (samePolicy(to, own)) continue;
        await updateRow(tx, ctx, repoTargets, c.id, { [col]: to } as never, SYNC);
        moved++;
      }
      if (req.locked) saved[k] = kept;
      else delete saved[k];
    }

    const values = { ...(row?.values ?? {}) };
    if (value === null) delete values[k];
    else values[k] = value;
    const lockedKeys = (row?.lockedKeys ?? []).filter((x) => x !== k);
    if (req.locked) lockedKeys.push(k);
    const cols = { values, lockedKeys, saved };
    const r = row
      ? await updateRow(tx, ctx, scopedConfigs, row.id, cols as never, SYNC)
      : await insertRow(tx, ctx, scopedConfigs, { scopeType: 'workspace', ...cols });
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'update',
      entityType: 'scoped_configs',
      entityId: r.id,
      before,
      after: { key: k, value: r.values[k] ?? null, locked: req.locked, settings_changed: moved },
    });
    return toWire(r, k, await writableRows(tx));
  });
}
