// 「设置 · 项目」里操作的对象：项目、整个空间、仓库、环境账号、日志来源。页面给编号，人和 AI 说的是名字；看不见的
// 项目由数据库的行级权限挡着，这里查不到。
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import {
  connectors,
  envAccounts,
  environments,
  logSources,
  projects,
  repos,
  runners,
  triggers,
  workspaces,
} from '../../db/schema/index.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { namedIn } from '../../service/named.ts';
import { undoWrites } from '../../service/oplog-service.ts';
import type { ActionRun, TargetKind } from '../define.ts';
import type { ActorCtx } from '../../db/client.ts';

/** 页面给的是编号 */
export const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const said = (description: string) =>
  Type.String({ minLength: 1, maxLength: 200, description });
export const ProjectRef = said('哪个项目，用人说的名字；人没说、又不止一个项目就先问');
/** 页面打开时看到的是哪一版，别人改过就不覆盖 */
export const Rev = Type.Optional(Type.Integer({ minimum: 0 }));

/** 说的是编号就用它，说的是名字就在这些里找 */
async function idOf(
  ref: string,
  code: string,
  all: () => Promise<{ id: string; name: string }[]>,
): Promise<string> {
  return ID.test(ref) ? ref : namedIn(await all(), ref, `${code}.named`).id;
}

export const PROJECT: TargetKind<typeof projects.$inferSelect & { projectId: string }> = {
  type: 'project',
  async find(tx, ref, lock) {
    const id = await idOf(ref, 'project', () =>
      tx
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(isNull(projects.deletedAt))
        .orderBy(asc(projects.name)),
    );
    const q = tx
      .select()
      .from(projects)
      .where(and(eq(projects.id, id), isNull(projects.deletedAt)));
    const [p] = await (lock ? q.for('update') : q);
    if (!p) throw new ApiFailure(404, 'project.not_found');
    return { ...p, projectId: p.id };
  },
};

export const SPACE: TargetKind<{ id: string; projectId: null }> = {
  type: 'workspace',
  async find(tx) {
    const [w] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, sql`current_setting('app.current_workspace_id')::uuid`));
    if (!w) throw new ApiFailure(404, 'workspace.not_found');
    return { ...w, projectId: null };
  },
};

export const RUNNER: TargetKind<typeof runners.$inferSelect & { projectId: null }> = {
  type: 'runner',
  async find(tx, ref, lock) {
    const id = await idOf(ref, 'runner', () =>
      tx
        .select({ id: runners.id, name: runners.name })
        .from(runners)
        .where(and(isNull(runners.deletedAt), ne(runners.status, 'revoked')))
        .orderBy(asc(runners.name)),
    );
    const q = tx
      .select()
      .from(runners)
      .where(and(eq(runners.id, id), isNull(runners.deletedAt)));
    const [r] = await (lock ? q.for('update') : q);
    if (!r) throw new ApiFailure(404, 'runner.not_found');
    return { ...r, projectId: null };
  },
};

export const REPO: TargetKind<typeof repos.$inferSelect & { projectId: null }> = {
  type: 'repo',
  async find(tx, ref, lock) {
    const id = await idOf(ref, 'repo', () =>
      tx
        .select({ id: repos.id, name: repos.path })
        .from(repos)
        .where(isNull(repos.deletedAt))
        .orderBy(asc(repos.path)),
    );
    const q = tx
      .select()
      .from(repos)
      .where(and(eq(repos.id, id), isNull(repos.deletedAt)));
    const [r] = await (lock ? q.for('update') : q);
    if (!r) throw new ApiFailure(404, 'repo.not_found');
    return { ...r, projectId: null };
  },
};

/** 不同项目、不同环境里会有同名的账号，分不清时说得出是哪一个 */
export const accountName = (x: {
  project: string;
  environment: string;
  role: string;
  account: string | null;
}) => [x.project, x.environment, x.role, x.account].filter(Boolean).join(' · ');

const accounts = (tx: Tx) =>
  tx
    .select({
      a: envAccounts,
      project: projects.name,
      environment: environments.name,
      role: envAccounts.roleName,
      account: envAccounts.accountName,
    })
    .from(envAccounts)
    .innerJoin(environments, eq(environments.id, envAccounts.environmentId))
    .innerJoin(projects, eq(projects.id, envAccounts.projectId))
    .orderBy(asc(projects.name), asc(environments.sortOrder), asc(envAccounts.sortOrder));

export const ENV_ACCOUNT: TargetKind<
  typeof envAccounts.$inferSelect & { project: string; environment: string }
> = {
  type: 'env_account',
  async find(tx, ref, lock) {
    const id = await idOf(ref, 'env_account', async () =>
      (await accounts(tx).where(isNull(envAccounts.deletedAt))).map((x) => ({
        id: x.a.id,
        name: accountName(x),
      })),
    );
    const q = accounts(tx).where(and(eq(envAccounts.id, id), isNull(envAccounts.deletedAt)));
    const [x] = await (lock ? q.for('update', { of: envAccounts }) : q);
    if (!x) throw new ApiFailure(404, 'env_account.not_found');
    return { ...x.a, project: x.project, environment: x.environment };
  },
};

const logs = (tx: Tx) =>
  tx
    .select({ s: logSources, project: projects.name })
    .from(logSources)
    .innerJoin(projects, eq(projects.id, logSources.projectId))
    .orderBy(asc(projects.name), asc(logSources.name));

export const LOG_SOURCE: TargetKind<typeof logSources.$inferSelect & { project: string }> = {
  type: 'log_source',
  async find(tx, ref, lock) {
    const id = await idOf(ref, 'log_source', async () =>
      (await logs(tx).where(isNull(logSources.deletedAt))).map((x) => ({
        id: x.s.id,
        name: `${x.project} · ${x.s.name}`,
      })),
    );
    const q = logs(tx).where(and(eq(logSources.id, id), isNull(logSources.deletedAt)));
    const [x] = await (lock ? q.for('update', { of: logSources }) : q);
    if (!x) throw new ApiFailure(404, 'log_source.not_found');
    return { ...x.s, project: x.project };
  },
};

const connectorKind = (
  category?: string,
): TargetKind<typeof connectors.$inferSelect & { projectId: null }> => ({
  type: 'connector',
  async find(tx, ref, lock) {
    const shared = and(
      eq(connectors.scope, 'workspace'),
      isNull(connectors.deletedAt),
      category ? eq(connectors.category, category) : undefined,
    );
    const id = await idOf(ref, 'connector', () =>
      tx
        .select({ id: connectors.id, name: connectors.name })
        .from(connectors)
        .where(shared)
        .orderBy(asc(connectors.name)),
    );
    const q = tx
      .select()
      .from(connectors)
      .where(and(eq(connectors.id, id), shared));
    const [c] = await (lock ? q.for('update') : q);
    if (!c) throw new ApiFailure(404, 'connector.not_found');
    return { ...c, projectId: null };
  },
});
export const CONNECTOR = connectorKind();
/** 能收单的那些 */
export const TICKET_SOURCE = connectorKind('ticket_source');
/** 能接仓库进来的那些 */
export const CODE_PLATFORM = connectorKind('code_source');
/** 能发布的那些 */
export const CONNECTOR_RELEASE = connectorKind('release');

export const TRIGGER: TargetKind<typeof triggers.$inferSelect & { name: string }> = {
  type: 'trigger',
  async find(tx, ref, lock) {
    const q = tx
      .select({ t: triggers, project: projects.name, connector: connectors.name })
      .from(triggers)
      .innerJoin(connectors, eq(connectors.id, triggers.connectorId))
      .leftJoin(projects, eq(projects.id, triggers.projectId))
      .where(isNull(triggers.deletedAt))
      .orderBy(asc(triggers.createdAt));
    const all = (await (lock ? q.for('update', { of: triggers }) : q)).map((x) => ({
      ...x.t,
      name: `${x.project ?? tr('ai.card.any_project')} · ${x.connector}`,
    }));
    const id = await idOf(ref, 'trigger', async () => all);
    const t = all.find((x) => x.id === id);
    if (!t) throw new ApiFailure(404, 'trigger.not_found');
    return t;
  },
};

/** 确认卡上的一行 */
export const row = (label: string, value: string) => ({ label: tr(`ai.card.f.${label}`), value });
/** 改之前、改之后 */
export const beforeAfter = (now: string, after: string) => [row('now', now), row('after', after)];
export const list = (xs: readonly string[]) => xs.join(tr('ob.list_sep'));

/** 改了的一项：叫什么、改之前、改之后 */
export type Change = [name: string, now: string, after: string];
export const changes = (xs: Change[]) =>
  xs.length
    ? xs.map(([label, now, after]) => ({ label, value: tr('ai.card.change', { now, after }) }))
    : [row('changes', tr('ai.card.same'))];
export const changedNames = (xs: Change[]) =>
  xs.length ? list(xs.map(([name]) => name)) : tr('ai.card.same');
export const onOff = (on: boolean) => tr(on ? 'ai.card.on' : 'ai.card.off');
/** 正在做这件事的人；找对象时只给他看得见的 */
export const ACTING_USER = sql`select current_setting('app.current_user_id') as id`;

/** 撤回：把这次对这几张表的改动写回去 */
export const undoOf =
  (...tables: string[]) =>
  (tx: Tx, ctx: ActorCtx, run: ActionRun) =>
    undoWrites(tx, ctx, run, tables);
