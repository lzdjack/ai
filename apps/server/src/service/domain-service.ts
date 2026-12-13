// 域名验证 in /admin (docs/06 §10.1 workspace_domains, 01 PC-企业管理后台-域名验证): the workspace
// claims a mail domain and proves it with a DNS TXT record `_cloudcraft-challenge.<domain>` holding
// `cloudcraft-verification=<token>`. The token is random per claim: deleting the domain and adding it
// again asks for a new record. A check that finds the record verifies the domain; one that finds no
// record (or other values only) marks it failed; a lookup that itself failed (timeout, no server)
// leaves the status as it was. Only one workspace may hold a domain verified (a unique index across
// workspaces): the second one is told the domain is taken, not by whom. The lookup runs outside the
// transaction (no network calls while writing). Every change goes to the security audit.
// Joining by domain (M3o, domain-join-service.ts) reads `status = 'verified'`; a verified domain is
// checked again every CC_DOMAIN_RECHECK_HOURS, and one whose record is gone fails (auto-join pauses
// until it is verified again) and the admins hear of it.
import crypto from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import {
  DOMAIN_RECORD_HOST,
  DOMAIN_RECORD_PREFIX,
  normalizeDomain,
  ADMIN_PERMISSION,
  type AddDomainRequest,
  type DomainList,
  type WorkspaceDomain,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { withLeaseTx, type ActorCtx, type Db, type Lease, type Tx } from '../db/client.ts';
import { workspaceDomainJoins, workspaceDomains } from '../db/schema/index.ts';
import { insertRow, recordEvent, softDelete, updateRow } from '../db/write.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import type { AccountSettings } from './account-service.ts';
import { asAdmin } from './admin-service.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { tr } from './i18n.ts';
import { membersWith } from './iam-service.ts';
import { notify } from './notify-service.ts';

type Row = typeof workspaceDomains.$inferSelect;
type CheckError = 'not_found' | 'mismatch' | 'dns_error';

/** a workspace claims a handful of domains, not a list to fill */
const MAX_DOMAINS = 50;
const LOOKUP = { timeout: 3000, tries: 2 };
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** 24 base32 characters (120 bits) */
function newToken(): string {
  return [...crypto.randomBytes(24)].map((b) => ALPHABET[b & 31]).join('');
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function toWire(r: Row, joined = 0, pending = 0): WorkspaceDomain {
  return {
    id: r.id,
    domain: r.domain,
    status: r.status as WorkspaceDomain['status'],
    record_host: DOMAIN_RECORD_HOST,
    record_value: `${DOMAIN_RECORD_PREFIX}${r.token}`,
    verified_at: iso(r.verifiedAt),
    checked_at: iso(r.checkedAt),
    last_error: r.lastError as CheckError | null,
    auto_join: r.autoJoin,
    auto_join_paused: r.autoJoin && r.status !== 'verified',
    join_mode: r.joinMode as WorkspaceDomain['join_mode'],
    join_role_id: r.joinRoleId,
    join_org_unit_id: r.joinOrgUnitId,
    joined_count: joined,
    pending_count: pending,
    rev: r.rev,
  };
}

/** the domains with how many joined through each and how many requests wait (CC_DOMAIN_JOIN_REQUEST_DAYS) */
export async function domainToWire(
  tx: Tx,
  rows: Row[],
  requestDays = 7,
): Promise<WorkspaceDomain[]> {
  if (!rows.length) return [];
  const counts = await tx
    .select({
      domainId: workspaceDomainJoins.domainId,
      joined: sql<number>`count(*) filter (where ${workspaceDomainJoins.status} = 'joined')::int`,
      pending: sql<number>`count(*) filter (where ${workspaceDomainJoins.status} = 'pending'
        and ${workspaceDomainJoins.createdAt} > now() - make_interval(days => ${requestDays}::int))::int`,
    })
    .from(workspaceDomainJoins)
    .where(
      and(
        inArray(
          workspaceDomainJoins.domainId,
          rows.map((r) => r.id),
        ),
        isNull(workspaceDomainJoins.deletedAt),
      ),
    )
    .groupBy(workspaceDomainJoins.domainId);
  const by = new Map(counts.map((c) => [c.domainId, c]));
  return rows.map((r) => toWire(r, by.get(r.id)?.joined ?? 0, by.get(r.id)?.pending ?? 0));
}

const audited = (r: Row) => ({ domain: r.domain, status: r.status, last_error: r.lastError });

export async function domainRow(tx: Tx, id: string, lock = false): Promise<Row> {
  const q = tx
    .select()
    .from(workspaceDomains)
    .where(and(eq(workspaceDomains.id, id), isNull(workspaceDomains.deletedAt)));
  const [r] = lock ? await q.for('update') : await q;
  if (!r) throw new ApiFailure(404, 'domain.not_found');
  return r;
}

export function listDomains(
  db: Db,
  s: AccountSettings,
  actorId: string,
  wsId: string,
): Promise<DomainList> {
  return asAdmin(db, actorId, wsId, async (tx) => {
    const rows = await tx
      .select()
      .from(workspaceDomains)
      .where(isNull(workspaceDomains.deletedAt))
      .orderBy(asc(workspaceDomains.createdAt));
    return {
      items: await domainToWire(tx, rows, s.domainJoin?.requestDays),
      auto_join_available: s.smtpEnabled,
    };
  });
}

export function addDomain(
  db: Db,
  actorId: string,
  wsId: string,
  req: AddDomainRequest,
): Promise<WorkspaceDomain> {
  const n = normalizeDomain(req.domain);
  if ('error' in n) throw new ApiFailure(400, `domain.${n.error}`);
  return asAdmin(db, actorId, wsId, async (tx, ctx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('cc:workspace_domains'), hashtext(${ctx.workspaceId}))`,
    );
    const rows = await tx
      .select({ domain: workspaceDomains.domain })
      .from(workspaceDomains)
      .where(isNull(workspaceDomains.deletedAt));
    if (rows.some((r) => r.domain === n.domain)) throw new ApiFailure(409, 'domain.exists');
    if (rows.length >= MAX_DOMAINS)
      throw new ApiFailure(400, 'domain.too_many', { max: MAX_DOMAINS });
    const r = await insertRow(tx, ctx, workspaceDomains, { domain: n.domain, token: newToken() });
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'create',
      entityType: 'workspace_domains',
      entityId: r.id,
      after: audited(r),
    });
    return toWire(r);
  });
}

/** The TXT values at `name`, or why there are none (no such name / no TXT vs. the lookup failed). */
export async function lookupTxt(
  servers: string[] | undefined,
  name: string,
): Promise<string[] | 'not_found' | 'dns_error'> {
  const r = new Resolver(LOOKUP);
  if (servers?.length) r.setServers(servers);
  try {
    return (await r.resolveTxt(name)).map((chunks) => chunks.join(''));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOTFOUND' || code === 'ENODATA' ? 'not_found' : 'dns_error';
  }
}

export async function verifyDomain(
  db: Db,
  dnsServers: string[] | undefined,
  actorId: string,
  wsId: string,
  id: string,
): Promise<WorkspaceDomain> {
  const claim = await asAdmin(db, actorId, wsId, (tx) => domainRow(tx, id));
  const found = await lookupTxt(dnsServers, `${DOMAIN_RECORD_HOST}.${claim.domain}`);
  const expected = `${DOMAIN_RECORD_PREFIX}${claim.token}`;
  const error: CheckError | null =
    typeof found === 'string' ? found : found.includes(expected) ? null : 'mismatch';
  try {
    return await asAdmin(db, actorId, wsId, async (tx, ctx) => {
      const before = await domainRow(tx, id, true);
      // deleted and added again meanwhile: that claim has another token, check it again
      if (before.token !== claim.token) throw new ApiFailure(404, 'domain.not_found');
      const cols: Partial<Row> = { checkedAt: new Date(), lastError: error };
      if (!error) {
        cols.status = 'verified';
        cols.verifiedAt = before.status === 'verified' ? before.verifiedAt : new Date();
      } else if (error !== 'dns_error') cols.status = 'failed';
      const r = await updateRow(tx, ctx, workspaceDomains, id, cols as never, {
        revertMode: 'non_revertible',
      });
      await recordEvent(tx, ctx, {
        category: 'security_audit',
        action: 'update',
        entityType: 'workspace_domains',
        entityId: id,
        before: audited(before),
        after: audited(r),
      });
      return (await domainToWire(tx, [r]))[0]!;
    });
  } catch (e) {
    if (pgCode(e) === '23505') throw new ApiFailure(409, 'domain.taken', { domain: claim.domain });
    throw e;
  }
}

export function deleteDomain(
  db: Db,
  actorId: string,
  wsId: string,
  id: string,
  rev: number,
): Promise<void> {
  return asAdmin(db, actorId, wsId, async (tx, ctx) => {
    const before = await domainRow(tx, id);
    await softDelete(tx, ctx, workspaceDomains, id, { expectedRev: rev });
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'soft_delete',
      entityType: 'workspace_domains',
      entityId: id,
      before: audited(before),
    });
  });
}

// ── daily recheck (M3o) ──

export const DOMAIN_RECHECK = 'domain_recheck';

/** One recheck item per workspace that has none queued. */
export async function ensureDomainRechecks(db: Db) {
  await db.pool.query('select sys_ensure_workspace_item($1)', [DOMAIN_RECHECK]);
}

export async function runDomainRechecks(
  db: Db,
  o: { dnsServers?: string[]; everyHours: number },
  owner: string,
) {
  const leases = await claimWork(db, {
    kinds: [DOMAIN_RECHECK],
    limit: 20,
    owner,
    leaseSeconds: 120,
  });
  for (const lease of leases) await recheckWorkspace(db, o, lease);
}

/**
 * Looks up every verified domain of the workspace outside the transaction, then writes what it
 * found: the record still there keeps it verified; gone (or other values only) fails it and tells
 * the admins; a lookup that itself failed leaves it verified for the next round.
 */
async function recheckWorkspace(
  db: Db,
  o: { dnsServers?: string[]; everyHours: number },
  lease: Lease,
) {
  const verified = await withLeaseTx(db, lease, (tx) =>
    tx
      .select()
      .from(workspaceDomains)
      .where(and(eq(workspaceDomains.status, 'verified'), isNull(workspaceDomains.deletedAt))),
  );
  const found = new Map<string, CheckError | null>();
  for (const d of verified) {
    const txt = await lookupTxt(o.dnsServers, `${DOMAIN_RECORD_HOST}.${d.domain}`);
    found.set(
      d.id,
      typeof txt === 'string'
        ? txt
        : txt.includes(`${DOMAIN_RECORD_PREFIX}${d.token}`)
          ? null
          : 'mismatch',
    );
  }
  await withLeaseTx(db, lease, async (tx, ctx) => {
    for (const [id, error] of found) await recheckOne(tx, ctx, id, error);
    await completeWork(tx, lease, 'done');
    await enqueueWork(tx, ctx, {
      kind: DOMAIN_RECHECK,
      singletonKey: DOMAIN_RECHECK,
      runAfter: new Date(Date.now() + o.everyHours * 3_600_000),
    });
  });
}

async function recheckOne(tx: Tx, ctx: ActorCtx, id: string, error: CheckError | null) {
  const [before] = await tx
    .select()
    .from(workspaceDomains)
    .where(and(eq(workspaceDomains.id, id), isNull(workspaceDomains.deletedAt)))
    .for('update');
  // deleted, or checked by hand meanwhile: that answer stands
  if (!before || before.status !== 'verified') return;
  const gone = error === 'not_found' || error === 'mismatch';
  const r = await updateRow(
    tx,
    ctx,
    workspaceDomains,
    id,
    { checkedAt: new Date(), lastError: error, ...(gone ? { status: 'failed' } : {}) } as never,
    { revertMode: 'non_revertible' },
  );
  if (!gone) return;
  await recordEvent(tx, ctx, {
    category: 'security_audit',
    action: 'update',
    entityType: 'workspace_domains',
    entityId: id,
    before: audited(before),
    after: audited(r),
  });
  for (const admin of await membersWith(tx, ADMIN_PERMISSION))
    await notify(tx, ctx, admin, {
      eventType: 'domain_recheck_failed',
      dedupeKey: `domain_recheck_failed:${id}:${r.rev}`,
      refType: 'workspace_domain',
      refId: id,
      title: tr('notify.domain_recheck_failed.title', { domain: r.domain }),
      body: tr(
        r.autoJoin
          ? 'notify.domain_recheck_failed.body_paused'
          : 'notify.domain_recheck_failed.body',
        { domain: r.domain },
      ),
    });
}
