// 域名验证 in /admin (docs/06 §10.1 workspace_domains, 01 PC-企业管理后台-域名验证): the workspace
// claims a mail domain and proves it with a DNS TXT record `_cloudcraft-challenge.<domain>` holding
// `cloudcraft-verification=<token>`. The token is random per claim: deleting the domain and adding it
// again asks for a new record. A check that finds the record verifies the domain; one that finds no
// record (or other values only) marks it failed; a lookup that itself failed (timeout, no server)
// leaves the status as it was. Only one workspace may hold a domain verified (a unique index across
// workspaces): the second one is told the domain is taken, not by whom. The lookup runs outside the
// transaction (no network calls while writing). Every change goes to the security audit.
// Joining by domain (M3) reads `status = 'verified'`.
import crypto from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import {
  DOMAIN_RECORD_HOST,
  DOMAIN_RECORD_PREFIX,
  normalizeDomain,
  type AddDomainRequest,
  type WorkspaceDomain,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { workspaceDomains } from '../db/schema/index.ts';
import { insertRow, recordEvent, softDelete, updateRow } from '../db/write.ts';
import { asAdmin } from './admin-service.ts';
import { ApiFailure, pgCode } from './errors.ts';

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

function toWire(r: Row): WorkspaceDomain {
  return {
    id: r.id,
    domain: r.domain,
    status: r.status as WorkspaceDomain['status'],
    record_host: DOMAIN_RECORD_HOST,
    record_value: `${DOMAIN_RECORD_PREFIX}${r.token}`,
    verified_at: iso(r.verifiedAt),
    checked_at: iso(r.checkedAt),
    last_error: r.lastError as CheckError | null,
    rev: r.rev,
  };
}

const audited = (r: Row) => ({ domain: r.domain, status: r.status, last_error: r.lastError });

async function domainOf(tx: Tx, id: string, lock = false): Promise<Row> {
  const q = tx
    .select()
    .from(workspaceDomains)
    .where(and(eq(workspaceDomains.id, id), isNull(workspaceDomains.deletedAt)));
  const [r] = lock ? await q.for('update') : await q;
  if (!r) throw new ApiFailure(404, 'domain.not_found');
  return r;
}

export function listDomains(db: Db, actorId: string, wsId: string): Promise<WorkspaceDomain[]> {
  return asAdmin(db, actorId, wsId, async (tx) => {
    const rows = await tx
      .select()
      .from(workspaceDomains)
      .where(isNull(workspaceDomains.deletedAt))
      .orderBy(asc(workspaceDomains.createdAt));
    return rows.map(toWire);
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
async function lookupTxt(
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
  const claim = await asAdmin(db, actorId, wsId, (tx) => domainOf(tx, id));
  const found = await lookupTxt(dnsServers, `${DOMAIN_RECORD_HOST}.${claim.domain}`);
  const expected = `${DOMAIN_RECORD_PREFIX}${claim.token}`;
  const error: CheckError | null =
    typeof found === 'string' ? found : found.includes(expected) ? null : 'mismatch';
  try {
    return await asAdmin(db, actorId, wsId, async (tx, ctx) => {
      const before = await domainOf(tx, id, true);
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
      return toWire(r);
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
    const before = await domainOf(tx, id);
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
