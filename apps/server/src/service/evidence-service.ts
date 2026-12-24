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
  grants,
  isRecording,
  RECORDING_LIMIT,
  TICKET_FILE_TYPES,
  type EvidenceKind,
  type TicketAttachment,
  type TicketFile,
  type TicketFileType,
  type UploadEvidenceRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { LeaseLostError, withRunnerTx, type Db, type Tx } from '../db/client.ts';
import { evidences, projects, rounds, tickets } from '../db/schema/index.ts';
import { insertRow } from '../db/write.ts';
import { getNodeRunWithFlow, lockHeldLease } from '../repo/runner-repo.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';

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
export async function uploadAttachment(
  db: Db,
  dir: string,
  userId: string,
  ws: string,
  ticketId: string,
  u: Upload,
): Promise<TicketAttachment> {
  const at = (tx: Tx) => ticketRound(tx, ticketId);
  // who may, before the file is read
  await inWorkspace(db, userId, ws, at);
  const file = await receive(dir, ws, ATTACHMENT_TYPES, u);
  try {
    return await inWorkspace(db, userId, ws, async (tx, ctx) => {
      const { projectId, roundId } = await at(tx);
      const row = await insertRow(tx, ctx, evidences, {
        ...file.row,
        projectId,
        roundId,
        uploadedBy: userId,
      });
      file.keep();
      return { id: row.id, name: row.name };
    });
  } finally {
    file.drop();
  }
}

async function ticketRound(tx: Tx, ticketId: string) {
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
 * A screenshot or recording for a ticket its uploader is about to make (06 §17.1 第 17 条): without a
 * round until `takeFiles` hands it to the ticket; what no ticket took is purged a day later.
 */
export async function uploadTicketFile(
  db: Db,
  dir: string,
  userId: string,
  ws: string,
  projectId: string,
  u: Upload,
  /** made by the caller: the same file sent again is kept once */
  id?: string,
): Promise<TicketAttachment> {
  const may = async (tx: Tx) => {
    if (!grants(await permissionsOf(tx, userId, projectId), 'core:tickets:create'))
      throw new ApiFailure(403, 'auth.forbidden', { permission: 'core:tickets:create' });
    const [p] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)));
    if (!p) throw new ApiFailure(404, 'project.not_found');
    return id ? uploadedBefore(tx, id, projectId, userId) : null;
  };
  const before = await inWorkspace(db, userId, ws, may);
  if (before) return before;
  const file = await receive(dir, ws, TICKET_FILE_TYPES, u);
  try {
    return await inWorkspace(db, userId, ws, async (tx, ctx) => {
      const meanwhile = await may(tx);
      if (meanwhile) return meanwhile;
      const row = await insertRow(tx, ctx, evidences, {
        ...file.row,
        ...(id ? { id } : {}),
        projectId,
        roundId: null,
        uploadedBy: userId,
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
  projectId: string,
  userId: string,
): Promise<TicketAttachment | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:upload'), hashtext(${id}))`);
  const [e] = await tx
    .select()
    .from(evidences)
    .where(
      and(
        eq(evidences.id, id),
        eq(evidences.projectId, projectId),
        eq(evidences.uploadedBy, userId),
      ),
    );
  if (!e) return null;
  if (e.deletedAt || e.storageState !== 'active') throw new ApiFailure(400, 'attachment.not_found');
  return { id: e.id, name: e.name };
}

/**
 * The files a new ticket takes, in the order given: the caller's own uploads to the project no other
 * ticket has. 400 for anything else. Held until the transaction ends, so the purge leaves them.
 */
export async function takeFiles(
  tx: Tx,
  projectId: string,
  userId: string,
  ids: readonly string[] | undefined,
): Promise<TicketFile[]> {
  const want = [...new Set(ids ?? [])];
  if (!want.length) return [];
  const rows = await tx
    .select()
    .from(evidences)
    .where(
      and(
        inArray(evidences.id, want),
        eq(evidences.projectId, projectId),
        eq(evidences.kind, 'attachment'),
        eq(evidences.uploadedBy, userId),
        isNull(evidences.roundId),
        isNull(evidences.deletedAt),
        eq(evidences.storageState, 'active'),
      ),
    )
    .for('update');
  return want.map((id) => {
    const e = rows.find((r) => r.id === id);
    if (!e) throw new ApiFailure(400, 'attachment.not_found');
    return { id, name: e.name, content_type: e.contentType, size_bytes: e.sizeBytes };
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

/** files uploaded for a ticket that was never made are kept this long */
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
  await drain('select * from sys_purge_unused_attachments($1, $2)', [UNUSED_HOURS]);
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
