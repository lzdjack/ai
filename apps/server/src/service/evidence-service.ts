// Evidence files (docs/06 §2.5 evidences, §6.2): the executor uploads replay screenshots, the diff
// snapshots of the delivery and each step's log while it holds the step's lease; people of the
// workspace read them through the ticket. M1 keeps the files on the server's disk, one directory per
// workspace, named by their sha256 (object storage in Q1).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import {
  ATTACHMENT_LIMIT,
  ATTACHMENT_TYPES,
  EVIDENCE_LIMIT,
  EVIDENCE_TYPES,
  evidenceFileName,
  isRecording,
  RECORDING_LIMIT,
  TICKET_FILE_TYPES,
  type EvidenceKind,
  type TicketAttachment,
  type TicketFileType,
  type UploadEvidenceRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { LeaseLostError, withRunnerTx, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import { evidences, requestFiles, rounds, tickets } from '../db/schema/index.ts';
import { insertRow, softDelete } from '../db/write.ts';
import { getNodeRunWithFlow, lockHeldLease } from '../repo/runner-repo.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';

export const fileOf = (dir: string, ws: string, sha256: string, contentType: string) =>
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

/** whether a file starts the way its type says it does */
const LOOKS_LIKE: Record<TicketFileType, (head: Buffer) => boolean> = {
  'image/jpeg': (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  // both are boxes, the first one named at byte 4
  'video/mp4': (b) => b.toString('latin1', 4, 8) === 'ftyp',
  'video/quicktime': (b) =>
    ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(b.toString('latin1', 4, 8)),
  'video/webm': (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
};

/** a person's file on its way in: the request it is the body of, read as it comes */
export interface Upload {
  name: string;
  contentType: string;
  body: Readable;
}

/** Reads an upload onto the disk; `keep` puts it where its sha256 says, `drop` when nothing takes it. */
async function receive(dir: string, ws: string, types: readonly TicketFileType[], u: Upload) {
  const type = types.find((x) => x === u.contentType.split(';')[0]!.trim().toLowerCase());
  const badType = () =>
    new ApiFailure(400, types.some(isRecording) ? 'attachment.bad_file' : 'attachment.bad_type');
  if (!type) throw badType();
  const limit = isRecording(type) ? RECORDING_LIMIT : ATTACHMENT_LIMIT;
  const tmp = path.join(dir, ws, `${crypto.randomUUID()}.tmp`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  const drop = () => fs.rmSync(tmp, { force: true });
  const hash = crypto.createHash('sha256');
  let size = 0;
  let head = Buffer.alloc(0);
  const out = await fs.promises.open(tmp, 'wx');
  try {
    // refused half-way: the connection stays, so the answer still reaches the caller
    for await (const chunk of u.body.iterator({
      destroyOnReturn: false,
    }) as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > limit)
        throw new ApiFailure(
          413,
          isRecording(type) ? 'attachment.recording_too_large' : 'attachment.too_large',
        );
      if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16)]);
      hash.update(chunk);
      await out.write(chunk);
    }
    if (!LOOKS_LIKE[type](head)) throw badType();
  } catch (e) {
    await out.close();
    drop();
    throw e;
  }
  await out.close();
  const sha256 = hash.digest('hex');
  return {
    drop,
    keep: () => {
      fs.renameSync(tmp, fileOf(dir, ws, sha256, type));
    },
    row: {
      kind: 'attachment',
      nodeRunId: null,
      name: u.name.trim().slice(0, 200) || 'file',
      sha256,
      contentType: type,
      sizeBytes: size,
    },
  };
}

/**
 * A person's picture on a ticket (M3d-3): a photo or screenshot from the phone, kept like evidence
 * (kind `attachment`, no node run) under the round the ticket is in. Anyone who can see the ticket may
 * add one; it shows only where it is taken along (a send-back, a question to the ticket's AI).
 */
export async function receiveAttachment(
  db: Db,
  dir: string,
  userId: string,
  ws: string,
  ticketId: string,
  u: Upload,
) {
  // who may, before the file is read
  await inWorkspace(db, userId, ws, (tx) => ticketRound(tx, ticketId));
  return receive(dir, ws, ATTACHMENT_TYPES, u);
}

/** What an attachment's row says of its file. */
export type AttachmentFile = Pick<
  typeof evidences.$inferSelect,
  'name' | 'sha256' | 'contentType' | 'sizeBytes'
>;

/** Pictures put with the ticket's round of now; their files are kept already. */
export async function attachIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ticketId: string,
  files: readonly AttachmentFile[],
): Promise<TicketAttachment[]> {
  const at = await ticketRound(tx, ticketId);
  const out: TicketAttachment[] = [];
  for (const { name, sha256, contentType, sizeBytes } of files) {
    const row = await insertRow(tx, ctx, evidences, {
      ...at,
      kind: 'attachment',
      nodeRunId: null,
      uploadedBy: userId,
      name,
      sha256,
      contentType,
      sizeBytes,
    });
    out.push({ id: row.id, name: row.name });
  }
  return out;
}

/** The caller's own uploads that no request took, given to a ticket: they can be used again. */
export async function picturesNamed(
  tx: Tx,
  userId: string,
  ids: readonly string[],
): Promise<AttachmentFile[]> {
  const files = await filesForRequest(tx, userId, ids);
  if (files.some((f) => !(ATTACHMENT_TYPES as readonly string[]).includes(f.contentType)))
    throw new ApiFailure(400, 'attachment.bad_type');
  return files;
}

/** Takes the caller's own attachments off again; one already gone stays gone. */
export async function detachIn(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ids: readonly string[],
): Promise<void> {
  const rows = await tx
    .select({ id: evidences.id })
    .from(evidences)
    .where(
      and(
        inArray(evidences.id, [...ids]),
        eq(evidences.uploadedBy, userId),
        eq(evidences.kind, 'attachment'),
        isNull(evidences.deletedAt),
      ),
    );
  for (const r of rows) await softDelete(tx, ctx, evidences, r.id);
}

export async function ticketRound(tx: Tx, ticketId: string) {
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
  return { projectId: t.projectId, roundId: round.id };
}

/**
 * A screenshot or recording for a request its uploader is about to make (06 §16.20.1 第 31 条). `may`
 * says whether they can make one; what no request took is purged a day later.
 */
export async function uploadRequestFile(
  db: Db,
  dir: string,
  userId: string,
  ws: string,
  u: Upload,
  may: (tx: Tx) => Promise<void>,
  /** made by the caller: the same file sent again is kept once */
  id?: string,
): Promise<TicketAttachment> {
  const before = async (tx: Tx) => {
    await may(tx);
    return id ? uploadedBefore(tx, id, userId) : null;
  };
  const had = await inWorkspace(db, userId, ws, before);
  if (had) return had;
  const file = await receive(dir, ws, TICKET_FILE_TYPES, u);
  try {
    return await inWorkspace(db, userId, ws, async (tx, ctx) => {
      const meanwhile = await before(tx);
      if (meanwhile) return meanwhile;
      const { name, sha256, contentType, sizeBytes } = file.row;
      const row = await insertRow(tx, ctx, requestFiles, {
        ...(id ? { id } : {}),
        uploadedBy: userId,
        name,
        sha256,
        contentType,
        sizeBytes,
      });
      file.keep();
      return { id: row.id, name: row.name };
    });
  } finally {
    file.drop();
  }
}

/** The file an earlier try of the same upload left; 400 when it is purged since: the caller sends it anew. */
async function uploadedBefore(
  tx: Tx,
  id: string,
  userId: string,
): Promise<TicketAttachment | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:upload'), hashtext(${id}))`);
  const [f] = await tx.select().from(requestFiles).where(eq(requestFiles.id, id));
  if (!f) return null;
  if (f.deletedAt || f.uploadedBy !== userId) throw new ApiFailure(400, 'attachment.not_found');
  return { id: f.id, name: f.name };
}

/**
 * The files a new request takes, in the order given: the caller's own uploads no other request has. 400
 * for anything else. Held until the transaction ends, so the purge leaves them.
 */
export async function filesForRequest(tx: Tx, userId: string, ids: readonly string[]) {
  if (!ids.length) return [];
  const rows = await tx
    .select()
    .from(requestFiles)
    .where(
      and(
        inArray(requestFiles.id, [...ids]),
        eq(requestFiles.uploadedBy, userId),
        isNull(requestFiles.requestId),
        isNull(requestFiles.deletedAt),
      ),
    )
    .for('update');
  return ids.map((id) => {
    const f = rows.find((r) => r.id === id);
    if (!f) throw new ApiFailure(400, 'attachment.not_found');
    return f;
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

/** files uploaded for a request nobody made are kept this long */
const UNUSED_HOURS = 24;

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
  await drain('select * from sys_purge_unused_request_files($1, $2)', [UNUSED_HOURS]);
  // screenshots, videos and replays of projects that turned on 截图和录像保留, in their purge hour
  await drain('select * from sys_purge_project_evidence($1)', []);
}

/** A stored JSON evidence (a diff snapshot); null when its file is gone. */
export function readEvidenceJson(dir: string, e: typeof evidences.$inferSelect): unknown {
  const file = fileOf(dir, e.workspaceId, e.sha256, e.contentType);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as unknown) : null;
}

/**
 * The file of an evidence the user can see (RLS decides), one they uploaded themselves, or one that came with
 * what somebody said of a ticket they see (docs/06 §16.22 第 23 条); else 404.
 */
export function evidenceFile(db: Db, dir: string, userId: string, ws: string, id: string) {
  return inWorkspace(db, userId, ws, async (tx) => {
    const [e] = await tx
      .select()
      .from(evidences)
      .where(and(eq(evidences.id, id), isNull(evidences.deletedAt)));
    const [own] = e
      ? []
      : await tx
          .select()
          .from(requestFiles)
          .where(
            and(
              eq(requestFiles.id, id),
              or(
                eq(requestFiles.uploadedBy, userId),
                sql`exists (select 1 from ticket_requests r
                  left join ticket_requests f on f.id = r.joined_to
                  join tickets t on t.id = coalesce(r.ticket_id, f.ticket_id) and t.deleted_at is null
                  where r.id = ${requestFiles.requestId} and r.deleted_at is null)`,
              ),
              isNull(requestFiles.deletedAt),
            ),
          );
    const f = e?.storageState === 'active' ? e : own;
    const file = f && fileOf(dir, ws, f.sha256, f.contentType);
    if (!file || !fs.existsSync(file)) throw new ApiFailure(404, 'evidence.not_found');
    return { file, contentType: f.contentType, sha256: f.sha256 };
  });
}
