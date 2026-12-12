// 设置 → 项目 → 截图和录像保留 (docs/06 §2.10; 01 PC-设置-项目-截图和录像保留): a project may delete
// the Bot's screenshots, videos and browser replays after a while. Off by default; the hourly cleanup
// in sys.ts deletes them during the project's purge hour (sys_purge_project_evidence).
import {
  grants,
  type EvidenceRetentionPreview,
  type EvidenceRetentionPreviewQuery,
  type EvidenceRetentionView,
  type EvidenceUsage,
  type SaveEvidenceRetentionRequest,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import type { Tx, Db } from '../db/client.ts';
import { projects } from '../db/schema/index.ts';
import { updateRow } from '../db/write.ts';
import { evidenceUsage } from '../repo/evidence-repo.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';

const MANAGE = 'core:projects:manage';
async function projectOf(tx: Tx, projectId: string) {
  const [p] = await tx.select().from(projects).where(eq(projects.id, projectId));
  if (!p || p.deletedAt) throw new ApiFailure(404, 'project.not_found');
  return p;
}

export function evidenceRetention(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
): Promise<EvidenceRetentionView> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const p = await projectOf(tx, projectId);
    const u = await evidenceUsage(tx, projectId);
    const usage: EvidenceUsage = {
      screenshots: u.screenshots,
      videos: u.videos,
      bytes: u.bytes,
      oldest_at: u.oldest_at ? new Date(u.oldest_at).toISOString() : null,
    };
    return {
      rev: p.rev,
      purge: p.evidencePurge,
      keep_days: p.evidenceKeepDays,
      keep_from: p.evidenceKeepFrom as EvidenceRetentionView['keep_from'],
      purge_hour: p.evidencePurgeHour,
      usage,
      can_manage: grants(await permissionsOf(tx, userId, projectId), MANAGE),
    };
  });
}

/** What the cleanup would delete right now with these settings (the drawer's 「下次清理会删掉…」). */
export function previewEvidenceRetention(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  q: EvidenceRetentionPreviewQuery,
): Promise<EvidenceRetentionPreview> {
  return inWorkspace(db, userId, ws, async (tx) => {
    await projectOf(tx, projectId);
    const u = await evidenceUsage(tx, projectId, q);
    return { tickets: u.tickets, screenshots: u.screenshots, videos: u.videos, bytes: u.bytes };
  });
}

export function saveEvidenceRetention(
  db: Db,
  userId: string,
  ws: string,
  projectId: string,
  req: SaveEvidenceRetentionRequest,
) {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    if (!grants(await permissionsOf(tx, userId, projectId), MANAGE))
      throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
    await projectOf(tx, projectId);
    await updateRow(
      tx,
      ctx,
      projects,
      projectId,
      {
        evidencePurge: req.purge,
        evidenceKeepDays: req.keep_days,
        evidenceKeepFrom: req.keep_from,
        evidencePurgeHour: req.purge_hour,
      } as never,
      { expectedRev: req.rev },
    );
  }).then(() => evidenceRetention(db, userId, ws, projectId));
}
