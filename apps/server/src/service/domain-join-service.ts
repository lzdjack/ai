// 同域同事自动加入 (docs/06 §10.1, M3o; 01 PC-企业管理后台-域名自动加入, PC-同域自动加入): a workspace
// that verified a mail domain may let people who sign up with a proven address at it join — at once,
// or as a request an admin agrees to. Only an address proven by the mailed code counts, so without a
// mail service nobody joins this way. The definer functions do the crossing (the person is not a
// member yet); this file records what they wrote, tells the admins and the person, and keeps the
// admin settings. A request waits CC_DOMAIN_JOIN_REQUEST_DAYS; a refusal keeps the person from asking
// the same workspace for CC_DOMAIN_JOIN_RETRY_DAYS. Every admin decision goes to the security audit.
import {
  type ApprovedAll,
  type DomainJoin,
  type DomainJoinList,
  type DomainJoinQuery,
  type MyDomainJoin,
  type UpdateDomainJoinRequest,
  type WorkspaceDomain,
} from '@cloudcraft/core-protocol';
import { and, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  orgUnitMembers,
  orgUnits,
  roleBindings,
  roles,
  users,
  workspaceDomainJoins,
  workspaceDomains,
  workspaceMembers,
} from '../db/schema/index.ts';
import { recordEvent, recordWritten, updateRow } from '../db/write.ts';
import {
  decideDomainJoin,
  domainJoin,
  myDomainJoin,
  myWorkspaces,
  withdrawDomainJoin,
  type MyDomainJoinRow,
} from '../repo/account-repo.ts';
import type { AccountSettings } from './account-service.ts';
import { asAdmin } from './admin-service.ts';
import { publish } from './changes.ts';
import { domainRow, domainToWire } from './domain-service.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, membersWith } from './iam-service.ts';
import { notify } from './notify-service.ts';

const DAY_MS = 86_400_000;
const ADMIN = 'core:workspace:manage';

function days(s: AccountSettings) {
  return s.domainJoin ?? { requestDays: 7, retryDays: 7 };
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
const plus = (d: Date | string, n: number) =>
  new Date(new Date(d).getTime() + n * DAY_MS).toISOString();

function toWire(s: AccountSettings, r: MyDomainJoinRow): DomainJoin {
  const status = r.status as DomainJoin['status'];
  return {
    id: r.id,
    workspace_id: r.workspace_id,
    workspace_name: r.workspace_name,
    domain: r.domain,
    status,
    member_count: r.member_count,
    admin_name: r.admin_name,
    admin_count: r.admin_count,
    role_key: r.role_key,
    role_name: r.role_name,
    org_unit_name: r.org_unit_name,
    created_at: new Date(r.created_at).toISOString(),
    decided_at: iso(r.decided_at),
    expires_at: status === 'pending' ? plus(r.created_at, days(s).requestDays) : null,
    retry_after:
      status === 'rejected' && r.decided_at ? plus(r.decided_at, days(s).retryDays) : null,
  };
}

/** Records what app_domain_join / app_admit_member wrote in this transaction (all written at now()). */
async function recordJoinWrites(tx: Tx, ctx: ActorCtx, userId: string, joined: boolean) {
  for (const j of await tx
    .select()
    .from(workspaceDomainJoins)
    .where(
      and(eq(workspaceDomainJoins.userId, userId), sql`${workspaceDomainJoins.updatedAt} = now()`),
    ))
    await recordWritten(tx, ctx, workspaceDomainJoins, j, j.rev === 0 ? 'create' : 'update');
  if (!joined) return;
  const [member] = await tx
    .select()
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, userId));
  await recordWritten(tx, ctx, workspaceMembers, member!);
  for (const b of await tx
    .select()
    .from(roleBindings)
    .where(and(eq(roleBindings.userId, userId), sql`${roleBindings.createdAt} = now()`)))
    await recordWritten(tx, ctx, roleBindings, b);
  for (const m of await tx
    .select()
    .from(orgUnitMembers)
    .where(and(eq(orgUnitMembers.userId, userId), sql`${orgUnitMembers.createdAt} = now()`)))
    await recordWritten(tx, ctx, orgUnitMembers, m);
  const [me] = await tx.select().from(users).where(eq(users.id, userId));
  await publish(tx, ctx, {
    entity: 'member',
    entityId: userId,
    op: 'upsert',
    rev: member!.rev,
    row: { user_id: userId, display_name: me!.displayName },
  });
}

/**
 * Joins (or asks to join) the workspace that lets the domain of the person's proven address in.
 * At sign-up, and when the person asks again after a request lapsed. Null: no workspace takes them,
 * or they are in it already.
 */
export async function joinByDomain(
  db: Db,
  s: AccountSettings,
  userId: string,
): Promise<DomainJoin | null> {
  if (!s.smtpEnabled) return null;
  const d = days(s);
  return db.orm.transaction(async (tx) => {
    const j = await domainJoin(tx, userId, d.requestDays, d.retryDays);
    if (!j) return null;
    const ctx: ActorCtx = { workspaceId: j.workspaceId, actorUserId: userId, clientSource: 'api' };
    const [row] = await tx
      .select()
      .from(workspaceDomainJoins)
      .where(eq(workspaceDomainJoins.id, j.id));
    const fresh = row!.updatedAt.getTime() === (await now(tx)).getTime();
    if (fresh) {
      await recordJoinWrites(tx, ctx, userId, j.status === 'joined');
      // /admin follows it: the waiting count and list
      await publish(tx, ctx, {
        entity: 'domain_join',
        entityId: j.id,
        op: 'upsert',
        rev: row!.rev,
        row: { status: j.status },
      });
      const [me] = await tx.select().from(users).where(eq(users.id, userId));
      const name = me!.displayName;
      const domain = me!.email.split('@')[1] ?? '';
      for (const admin of (await membersWith(tx, ADMIN)).filter((u) => u !== userId))
        await notify(
          tx,
          ctx,
          admin,
          j.status === 'joined'
            ? {
                eventType: 'domain_member_joined',
                dedupeKey: `domain_member_joined:${j.id}`,
                refType: 'user',
                refId: userId,
                title: tr('notify.domain_member_joined.title', { name }),
                body: tr('notify.domain_member_joined.body', { name, domain }),
              }
            : {
                eventType: 'domain_join_requested',
                dedupeKey: `domain_join_requested:${j.id}`,
                refType: 'domain_join',
                refId: j.id,
                title: tr('notify.domain_join_requested.title', { name }),
                body: tr('notify.domain_join_requested.body', { name, domain }),
              },
        );
    }
    const mine = await myDomainJoin(tx, userId, d.requestDays, j.id);
    return mine ? toWire(s, mine) : null;
  });
}

async function now(tx: Tx): Promise<Date> {
  const r = await tx.execute<{ t: Date | string }>(sql`select now() as t`);
  return new Date(r.rows[0]!.t);
}

/** 「我的」: the latest same-domain join of the person (or the one named, from a notice) */
export async function myJoin(
  db: Db,
  s: AccountSettings,
  userId: string,
  joinId?: string,
): Promise<MyDomainJoin> {
  const r = await myDomainJoin(db.orm, userId, days(s).requestDays, joinId ?? null);
  return { join: r ? toWire(s, r) : null };
}

/** asks again after a request lapsed or was withdrawn; a refusal still holding says until when */
export async function askAgain(db: Db, s: AccountSettings, userId: string): Promise<DomainJoin> {
  const j = await joinByDomain(db, s, userId);
  if (!j) throw new ApiFailure(404, 'domain_join.none');
  if (j.status === 'rejected')
    throw new ApiFailure(409, 'domain_join.refused', { retry_after: j.retry_after });
  return j;
}

/** 撤回申请 */
export async function withdraw(db: Db, s: AccountSettings, userId: string): Promise<DomainJoin> {
  try {
    const id = await db.orm.transaction(async (tx) => {
      const id = await withdrawDomainJoin(tx, userId);
      const [row] = await tx
        .select()
        .from(workspaceDomainJoins)
        .where(eq(workspaceDomainJoins.id, id));
      const ctx: ActorCtx = {
        workspaceId: row!.workspaceId,
        actorUserId: userId,
        clientSource: 'api',
      };
      await recordWritten(tx, ctx, workspaceDomainJoins, row!, 'update');
      return id;
    });
    const r = await myDomainJoin(db.orm, userId, days(s).requestDays, id);
    return toWire(s, r!);
  } catch (e) {
    if (pgCode(e) === 'P0002') throw new ApiFailure(404, 'domain_join.none');
    throw e;
  }
}

// ── /admin ──

const auditedSettings = (r: typeof workspaceDomains.$inferSelect) => ({
  domain: r.domain,
  auto_join: r.autoJoin,
  join_mode: r.joinMode,
  join_role_id: r.joinRoleId,
  join_org_unit_id: r.joinOrgUnitId,
});

/** the auto-join settings of a verified domain */
export function updateDomainJoin(
  db: Db,
  s: AccountSettings,
  actorId: string,
  wsId: string,
  id: string,
  req: UpdateDomainJoinRequest,
): Promise<WorkspaceDomain> {
  return asAdmin(db, actorId, wsId, async (tx, ctx) => {
    const before = await domainRow(tx, id, true);
    if (req.auto_join && !s.smtpEnabled) throw new ApiFailure(400, 'domain.auto_join_needs_mail');
    if (req.auto_join && before.status !== 'verified')
      throw new ApiFailure(400, 'domain.not_verified');
    if (req.join_role_id) {
      const [r] = await tx
        .select({ isOwner: roles.isOwner })
        .from(roles)
        .where(and(eq(roles.id, req.join_role_id), isNull(roles.deletedAt)));
      // nobody becomes an owner by their mail address
      if (!r || r.isOwner) throw new ApiFailure(400, 'domain.join_role_invalid');
    }
    if (req.join_org_unit_id) {
      const [u] = await tx
        .select({ id: orgUnits.id })
        .from(orgUnits)
        .where(and(eq(orgUnits.id, req.join_org_unit_id), isNull(orgUnits.deletedAt)));
      if (!u) throw new ApiFailure(400, 'domain.join_org_unit_invalid');
    }
    const patch: Partial<typeof workspaceDomains.$inferInsert> = {};
    if (req.auto_join !== undefined) patch.autoJoin = req.auto_join;
    if (req.join_mode !== undefined) patch.joinMode = req.join_mode;
    if (req.join_role_id !== undefined) patch.joinRoleId = req.join_role_id;
    if (req.join_org_unit_id !== undefined) patch.joinOrgUnitId = req.join_org_unit_id;
    const r = await updateRow(tx, ctx, workspaceDomains, id, patch as never, {
      expectedRev: req.rev,
      revertMode: 'non_revertible',
    });
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'update',
      entityType: 'workspace_domains',
      entityId: id,
      before: auditedSettings(before),
      after: auditedSettings(r),
    });
    return (await domainToWire(tx, [r]))[0]!;
  });
}

/** people who joined through a domain, or ask to; newest first */
export function listDomainJoins(
  db: Db,
  s: AccountSettings,
  actorId: string,
  wsId: string,
  domainId: string,
  q: DomainJoinQuery,
): Promise<DomainJoinList> {
  const size = q.limit ?? 20;
  const [at, after] = q.cursor ? q.cursor.split('_') : [];
  return asAdmin(db, actorId, wsId, async (tx) => {
    await domainRow(tx, domainId);
    const rows = await tx
      .select({
        id: workspaceDomainJoins.id,
        userId: workspaceDomainJoins.userId,
        displayName: users.displayName,
        email: users.email,
        createdAt: workspaceDomainJoins.createdAt,
        decidedAt: workspaceDomainJoins.decidedAt,
      })
      .from(workspaceDomainJoins)
      .innerJoin(users, eq(users.id, workspaceDomainJoins.userId))
      .where(
        and(
          eq(workspaceDomainJoins.domainId, domainId),
          eq(workspaceDomainJoins.status, q.status),
          isNull(workspaceDomainJoins.deletedAt),
          q.status === 'pending'
            ? sql`${workspaceDomainJoins.createdAt} > now() - make_interval(days => ${days(s).requestDays}::int)`
            : undefined,
          at && after
            ? or(
                lt(workspaceDomainJoins.createdAt, new Date(at)),
                and(
                  eq(workspaceDomainJoins.createdAt, new Date(at)),
                  lt(workspaceDomainJoins.id, after),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(desc(workspaceDomainJoins.createdAt), desc(workspaceDomainJoins.id))
      .limit(size + 1);
    const more = rows.length > size;
    const shown = rows.slice(0, size);
    const last = shown.at(-1);
    return {
      items: shown.map((r) => ({
        id: r.id,
        user_id: r.userId,
        display_name: r.displayName,
        email: r.email,
        status: q.status,
        created_at: r.createdAt.toISOString(),
        decided_at: iso(r.decidedAt),
      })),
      next_cursor: more && last ? `${last.createdAt.toISOString()}_${last.id}` : null,
      has_more: more,
    };
  });
}

/** agrees to or refuses one request; the person hears either way */
async function decideOne(
  tx: Tx,
  ctx: ActorCtx,
  s: AccountSettings,
  actorId: string,
  joinId: string,
  approve: boolean,
): Promise<{ userId: string; workspaceName: string }> {
  const userId = await decideDomainJoin(tx, joinId, actorId, approve, days(s).requestDays);
  await recordJoinWrites(tx, ctx, userId, approve);
  const [row] = await tx
    .select()
    .from(workspaceDomainJoins)
    .where(eq(workspaceDomainJoins.id, joinId));
  const [who] = await tx.select().from(users).where(eq(users.id, userId));
  await recordEvent(tx, ctx, {
    category: 'security_audit',
    action: 'update',
    entityType: 'workspace_domain_joins',
    entityId: joinId,
    before: { status: 'pending', email: who!.email },
    after: { status: row!.status, email: who!.email },
  });
  const ws = await tx.execute<{ name: string }>(
    sql`select name from workspaces where id = ${ctx.workspaceId}::uuid`,
  );
  const workspaceName = ws.rows[0]!.name;
  // agreed: the person is a member now and hears in this workspace
  if (approve)
    await notify(tx, ctx, userId, {
      eventType: 'domain_join_approved',
      dedupeKey: `domain_join_approved:${joinId}`,
      refType: 'domain_join',
      refId: joinId,
      title: tr('notify.domain_join_approved.title', { workspace: workspaceName }),
      body: tr('notify.domain_join_approved.body', { workspace: workspaceName }),
    });
  return { userId, workspaceName };
}

/** refused: the person is not in this workspace, so they hear in their personal one */
async function tellRefused(db: Db, userId: string, joinId: string, workspaceName: string) {
  const own = (await myWorkspaces(db.orm, userId)).find((w) => w.kind === 'personal');
  if (!own) return;
  await inWorkspace(db, userId, own.id, (tx, ctx) =>
    notify(tx, ctx, userId, {
      eventType: 'domain_join_rejected',
      dedupeKey: `domain_join_rejected:${joinId}`,
      refType: 'domain_join',
      refId: joinId,
      title: tr('notify.domain_join_rejected.title', { workspace: workspaceName }),
      body: tr('notify.domain_join_rejected.body', { workspace: workspaceName }),
    }),
  );
}

export async function decideJoin(
  db: Db,
  s: AccountSettings,
  actorId: string,
  wsId: string,
  joinId: string,
  approve: boolean,
): Promise<void> {
  try {
    const r = await asAdmin(db, actorId, wsId, (tx, ctx) =>
      decideOne(tx, ctx, s, actorId, joinId, approve),
    );
    if (!approve) await tellRefused(db, r.userId, joinId, r.workspaceName);
  } catch (e) {
    if (pgCode(e) === 'P0002') throw new ApiFailure(404, 'domain_join.not_found');
    throw e;
  }
}

/** 全部同意: every request of the domain still waiting */
export function approveAll(
  db: Db,
  s: AccountSettings,
  actorId: string,
  wsId: string,
  domainId: string,
): Promise<ApprovedAll> {
  return asAdmin(db, actorId, wsId, async (tx, ctx) => {
    await domainRow(tx, domainId);
    const waiting = await tx
      .select({ id: workspaceDomainJoins.id })
      .from(workspaceDomainJoins)
      .where(
        and(
          eq(workspaceDomainJoins.domainId, domainId),
          eq(workspaceDomainJoins.status, 'pending'),
          isNull(workspaceDomainJoins.deletedAt),
          sql`${workspaceDomainJoins.createdAt} > now() - make_interval(days => ${days(s).requestDays}::int)`,
        ),
      );
    for (const w of waiting) await decideOne(tx, ctx, s, actorId, w.id, true);
    return { approved: waiting.length };
  });
}
