// Telling people about a group (M3q): each notice lands in the person's own workspace of the group
// (or the invited workspace), whose bell they read. app_org_enter checks the actor is linked to the
// group before the transaction switches to that workspace, so notices go last in a transaction.
import type { ActorCtx, Tx } from '../db/client.ts';
import { activeAdmins, enterGroupWorkspace } from '../repo/group-repo.ts';
import { notify, type NotifySpec } from './notify-service.ts';

/** One person, in their workspace `wsId` of the group. */
export async function tellInGroup(
  tx: Tx,
  orgId: string,
  actorId: string,
  wsId: string,
  userId: string,
  spec: NotifySpec,
): Promise<void> {
  await enterGroupWorkspace(tx, orgId, actorId, wsId);
  const ctx: ActorCtx = { workspaceId: wsId, actorUserId: actorId, clientSource: 'api' };
  await notify(tx, ctx, userId, spec);
}

/** Every active group admin but `except` (增减集团管理员会通知其他集团管理员). */
export async function tellGroupAdmins(
  tx: Tx,
  orgId: string,
  actorId: string,
  except: string[],
  spec: NotifySpec,
): Promise<void> {
  for (const a of await activeAdmins(tx, orgId))
    if (!except.includes(a.user_id)) await tellInGroup(tx, orgId, actorId, a.ws, a.user_id, spec);
}
