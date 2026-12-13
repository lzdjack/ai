// Evidence files (docs/06 §2.5 evidences, §6.2): the executor uploads replay screenshots, the diff
// snapshots of the delivery and each step's log while it holds the step's lease; people of the
// workspace read them through the ticket. M1 keeps the files on the server's disk, one directory per
// workspace, named by their sha256 (object storage in Q1).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ATTACHMENT_LIMIT,
  EVIDENCE_LIMIT,
  EVIDENCE_TYPES,
  evidenceFileName,
  type EvidenceKind,
  type TicketAttachment,
  type UploadAttachmentRequest,
  type UploadEvidenceRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { LeaseLostError, withRunnerTx, type Db, type Tx } from '../db/client.ts';
import { evidences, rounds, tickets } from '../db/schema/index.ts';
import { insertRow } from '../db/write.ts';
import { getNodeRunWithFlow, lockHeldLease } from '../repo/runner-repo.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';

const fileOf = (dir: string, ws: string, sha256: string, contentType: string) =>
  path.join(dir, ws, evidenceFileName(sha256, contentType));

/** Writes a file once (local disk, not a network call), so a row never points at a missing file. */
function keep(dir: string, ws: string, sha256: string, contentType: string, data: Buffer) {
  const file = fileOf(dir, ws, sha256, contentType);
  if (fs.existsSync(file)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

const kindOf = (contentType: string) =>
  (Object.keys(EVIDENCE_TYPES) as EvidenceKind[]).find((k) => EVIDENCE_TYPES[k] === contentType)!;

export function uploadEvidence(
  db: Db,
  dir: string,
  auth: { runnerId: string; secret: string },
  req: UploadEvidenceRequest,
): Promise<{ id: string }> {
  const data = Buffer.from(req.data_base64, 'base64');
  if (data.length > EVIDENCE_LIMIT) throw new ApiFailure(413, 'runner.evidence_too_large');
  if (crypto.createHash('sha256').update(data).digest('hex') !== req.sha256)
    throw new ApiFailure(400, 'runner.evidence_sha_mismatch');
  return withRunnerTx(db, auth, async (tx, ctx) => {
    const item = await lockHeldLease(tx, auth.runnerId, req);
    if (!item) throw new LeaseLostError();
    const { run, flow } = await getNodeRunWithFlow(
      tx,
      (item.payload as { node_run_id: string }).node_run_id,
    );
    const [existing] = await tx
      .select({ id: evidences.id })
      .from(evidences)
      .where(and(eq(evidences.nodeRunId, run.id), eq(evidences.name, req.name)));
    if (existing) return existing;
    keep(dir, ctx.workspaceId, req.sha256, req.content_type, data);
    const [round] = await tx
      .select({ id: rounds.id })
      .from(rounds)
      .where(eq(rounds.flowInstanceId, flow.id));
    const row = await insertRow(tx, ctx, evidences, {
      projectId: flow.projectId!,
      roundId: round?.id ?? null,
      nodeRunId: run.id,
      kind: kindOf(req.content_type),
      name: req.name,
      sha256: req.sha256,
      contentType: req.content_type,
      sizeBytes: data.length,
    });
    return { id: row.id };
  });
}

/** the first bytes of a JPEG and a PNG: the type said must be what the file is */
const MAGIC: Record<UploadAttachmentRequest['content_type'], number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47],
};

/**
 * A person's picture on a ticket (M3d-3): a photo or screenshot from the phone, kept like evidence
 * (kind `attachment`, no node run) under the round the ticket is in. Anyone who can see the ticket may
 * add one; it shows only where it is taken along (a send-back, a question to the ticket's AI).
 */
export function uploadAttachment(
  db: Db,
  dir: string,
  userId: string,
  ws: string,
  ticketId: string,
  req: UploadAttachmentRequest,
): Promise<TicketAttachment> {
  const data = Buffer.from(req.data_base64, 'base64');
  if (data.length > ATTACHMENT_LIMIT) throw new ApiFailure(413, 'attachment.too_large');
  if (!MAGIC[req.content_type].every((b, i) => data[i] === b))
    throw new ApiFailure(400, 'attachment.bad_type');
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const [t] = await tx
      .select()
      .from(tickets)
      .where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt)));
    if (!t) throw new ApiFailure(404, 'ticket.not_found');
    const [round] = await tx
      .select({ id: rounds.id })
      .from(rounds)
      .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
    if (!round) throw new ApiFailure(409, 'attachment.no_round');
    keep(dir, ctx.workspaceId, sha256, req.content_type, data);
    const name = req.name.trim().slice(0, 200) || 'image';
    const row = await insertRow(tx, ctx, evidences, {
      projectId: t.projectId,
      roundId: round.id,
      nodeRunId: null,
      uploadedBy: userId,
      kind: 'attachment',
      name,
      sha256,
      contentType: req.content_type,
      sizeBytes: data.length,
    });
    return { id: row.id, name };
  });
}

/**
 * The pictures a send-back or a question takes along, in the order given: the caller's own attachments
 * of this ticket, or screenshots of its rounds (附到打回 from the large preview). 400 for anything else.
 */
export async function attachmentsFor(
  tx: Tx,
  ticketId: string,
  userId: string,
  ids: readonly string[] | undefined,
): Promise<TicketAttachment[]> {
  const want = [...new Set(ids ?? [])];
  if (!want.length) return [];
  const rows = await tx
    .select({
      id: evidences.id,
      name: evidences.name,
      kind: evidences.kind,
      by: evidences.uploadedBy,
    })
    .from(evidences)
    .innerJoin(rounds, eq(rounds.id, evidences.roundId))
    .where(
      and(
        inArray(evidences.id, want),
        eq(rounds.ticketId, ticketId),
        isNull(evidences.deletedAt),
        eq(evidences.storageState, 'active'),
      ),
    );
  const ok = new Map(
    rows
      .filter((r) => r.kind === 'screenshot' || (r.kind === 'attachment' && r.by === userId))
      .map((r) => [r.id, r.name]),
  );
  if (want.some((id) => !ok.has(id))) throw new ApiFailure(400, 'attachment.not_found');
  return want.map((id) => ({ id, name: ok.get(id)! }));
}

/**
 * Evidence past its keeping time (06 §2.10): the rows become purged_by_ttl in every workspace and
 * files nothing active points at any more are deleted: failure traces after a fixed time, screenshots,
 * videos and replays after the time a project chose (off by default, evidence-retention-service.ts).
 */
export async function purgeExpiredEvidence(db: Db, dir: string, o: { traceDays: number }) {
  const batch = (q: string, args: unknown[]) =>
    db.pool.query<{ workspace_id: string; sha256: string; content_type: string }>(q, args);
  const drain = async (q: string, args: unknown[]) => {
    for (;;) {
      const r = await batch(q, [...args, 200]);
      for (const f of r.rows)
        fs.rmSync(fileOf(dir, f.workspace_id, f.sha256, f.content_type), { force: true });
      // a batch returns only the files nothing else points at; what is left goes on the next run
      if (r.rowCount === 0) return;
    }
  };
  await drain('select * from sys_purge_evidence($1, $2, $3)', ['trace', o.traceDays]);
  // screenshots, videos and replays of projects that turned on 截图和录像保留, in their purge hour
  await drain('select * from sys_purge_project_evidence($1)', []);
}

/** A stored JSON evidence (a diff snapshot); null when its file is gone. */
export function readEvidenceJson(dir: string, e: typeof evidences.$inferSelect): unknown {
  const file = fileOf(dir, e.workspaceId, e.sha256, e.contentType);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as unknown) : null;
}

/** The file of an evidence the user can see (RLS decides), or 404. */
export function evidenceFile(db: Db, dir: string, userId: string, ws: string, id: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    const [e] = await tx
      .select()
      .from(evidences)
      .where(and(eq(evidences.id, id), isNull(evidences.deletedAt)));
    if (!e || e.storageState !== 'active') throw new ApiFailure(404, 'evidence.not_found');
    const file = fileOf(dir, ws, e.sha256, e.contentType);
    if (!fs.existsSync(file)) throw new ApiFailure(404, 'evidence.not_found');
    return { file, contentType: e.contentType, sha256: e.sha256 };
  });
}
