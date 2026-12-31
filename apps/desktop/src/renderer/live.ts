// Keeps the screens in step with the server (docs/06 §3.7): the workspace's change stream (the hook
// itself is ui-kit's useLiveStream) and which changes each screen reads again for.
import type { ChangeData } from '@cloudcraft/core-protocol';
import { useLiveStream, type Live as LiveOf } from '@cloudcraft/ui-kit';
import { streamUrl } from './api.ts';

export type Live = LiveOf<ChangeData>;

/** any ticket of the workspace: the list and its counts */
export const aboutTickets = (c: ChangeData) => c.entity === 'ticket' || c.entity === 'node_run';
/** a report before its ticket is made: said, collected, answered or dropped */
export const aboutRequests = (c: ChangeData) => c.entity === 'ticket_request';
/** members, roles, departments, and the plugins whose permissions roles carry: 设置 → 成员与身份 */
export const aboutOrg = (c: ChangeData) =>
  c.entity === 'member' || c.entity === 'role' || c.entity === 'org_unit' || c.entity === 'module';
/** the caller's notices (the stream only carries one's own): the bell's list and unread mark */
export const aboutNotices = (c: ChangeData) => c.entity === 'notification';
/** 团队搭的页面存了新的一版 */
export const aboutLayouts = (c: ChangeData) => c.entity === 'ui_layouts';
/** 事项的种类加了、改了 */
export const aboutKinds = (c: ChangeData) => c.entity === 'item_kinds';
/** a plugin installed, switched on or off, or set up again: its slots read again */
export const aboutModules = (c: ChangeData) => c.entity === 'module';
/** the plugins' entries: also when the caller's own permissions changed (a role edited, given or taken) */
export const aboutPluginSlots = (userId: string) => (c: ChangeData) =>
  aboutModules(c) || (c.entity === 'member' && c.entity_id === userId);
/** 数据加密 switched on or off, or its key replaced: whether secrets are sealed here */
export const aboutEncryption = (c: ChangeData) => c.entity === 'encryption';
/** one ticket: its own row, or a step of one of its flows */
export const aboutTicket = (id: string) => (c: ChangeData) =>
  (c.entity === 'ticket' && c.entity_id === id) ||
  (c.entity === 'node_run' && c.row?.ticket_id === id);

export const useLive = (workspaceId: string): Live =>
  useLiveStream<ChangeData>(() => streamUrl(workspaceId), workspaceId);
