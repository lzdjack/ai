import {
  grants,
  type AiRef,
  LAYOUT_BUTTON_TOOLS,
  LAYOUT_QUERIES,
  UI_SLOTS,
  type LayoutCatalog,
  type LayoutDraft,
  type LayoutPreview,
  type LayoutRevert,
  type LayoutSave,
  type LayoutView,
  type LayoutVersions,
  type UiSpec,
} from '@cloudcraft/core-protocol';
import type { Static } from 'typebox';
import { hasText, tr } from './i18n.ts';
import { bindArgs, type UiAction, checkLayout, LAYOUT_PARTS, plain } from '@cloudcraft/ui-spec';
import type { ActorCtx, Tx } from '../db/client.ts';
import { uiLayouts } from '../db/schema/index.ts';
import { recordEvent, restore } from '../db/write.ts';
import * as repo from '../repo/layout-repo.ts';
import { inRead } from './assistant-tools.ts';
import { ApiFailure } from './errors.ts';
import { permissionsOf, inWorkspace } from './iam-service.ts';
import { namedIn } from './named.ts';
import { resolveLayout, type LayoutContext as C } from './layout-resolve.ts';

import { pluginQueries, pluginSlot } from './layout-plugins.ts';
const MANAGE = 'core:layouts:manage';
async function known(tx: Tx, c: Pick<C, 'userId'>, slot: string) {
  if (!UI_SLOTS.some((x) => x === slot)) await pluginSlot(tx, c, slot);
}
async function manage(tx: Tx, c: C, slot: string) {
  if (!grants(await permissionsOf(tx, c.userId), MANAGE))
    throw new ApiFailure(403, 'layout.forbidden');
  await known(tx, c, slot);
}
async function catalog(tx: Tx, c: Who): Promise<LayoutCatalog> {
  return {
    queries: [
      ...LAYOUT_QUERIES.map((q) => ({ ...q, parameters: { ...q.parameters } })),
      ...(await pluginQueries(tx, c)),
    ],
    tools: [...LAYOUT_BUTTON_TOOLS],
    parts: Object.keys(LAYOUT_PARTS),
    projects: await repo.projectNames(tx),
  };
}
export function layoutCatalog(c: C, slot: string) {
  return inRead(c, async (tx) => {
    await manage(tx, c, slot);
    return catalog(tx, c);
  });
}
async function checked(tx: Tx, c: Who, slot: string, raw: unknown) {
  const result = checkLayout(raw, { slot, catalog: await catalog(tx, c) });
  if (!result.ok) throw new ApiFailure(422, 'layout.check_failed', { problems: result.problems });
  return result.spec;
}
const info = (r: NonNullable<Awaited<ReturnType<typeof repo.version>>>) => ({
  version_no: r.v.versionNo,
  saved_by: r.by,
  saved_at: r.v.createdAt.toISOString(),
});
async function view(
  tx: Tx,
  c: C,
  slot: string,
  ticket?: string,
  preview?: { spec: UiSpec; within?: string[] },
): Promise<LayoutView> {
  await known(tx, c, slot);
  const t =
    slot === 'ticket_side'
      ? await repo.layoutTicket(tx, preview ? ticket : (ticket ?? ''), preview?.within)
      : undefined;
  if (slot === 'ticket_side' && !t && !preview) throw new ApiFailure(404, 'ticket.not_found');
  if (slot === 'ticket_side' && !t && ticket) throw new ApiFailure(404, 'ticket.not_found');
  const permissions = await permissionsOf(tx, c.userId);
  if (!t && !grants(permissions, 'core:tickets:view'))
    throw new ApiFailure(403, 'layout.forbidden');
  const current = await repo.version(tx, slot);
  const spec = preview?.spec ?? current?.v.spec;
  return {
    layout: current ? info(current) : null,
    can_edit: grants(permissions, MANAGE),
    resolved_at: new Date().toISOString(),
    spec: spec ? await resolveLayout(tx, c, spec, t, preview?.within) : null,
  };
}
export function layoutView(c: C, slot: string, ticket?: string) {
  return inRead(c, (tx) => view(tx, c, slot, ticket));
}
export async function layoutPreview(c: C, slot: string, p: LayoutPreview) {
  if (!p.as_user)
    return inRead(c, async (tx) => {
      await manage(tx, c, slot);
      return view(tx, c, slot, p.ticket, { spec: await checked(tx, c, slot, p.spec) });
    });
  const userId = p.as_user;
  await inWorkspace(c.db, c.userId, c.ws, async (tx, ctx) => {
    await manage(tx, c, slot);
    await recordEvent(tx, ctx, {
      category: 'security_audit',
      action: 'create',
      entityType: 'layout.preview_as',
      entityId: userId,
      after: { slot, as_user: userId },
    });
  });
  const preview = await inRead(c, async (tx) => {
    await manage(tx, c, slot);
    if (!(await repo.active(tx, userId))) throw new ApiFailure(404, 'layout.not_found');
    const spec = await checked(tx, c, slot, p.spec);
    const max = c.maxTickets ?? 5000;
    const within = await repo.visibleIds(tx, max);
    if (within.length > max) throw new ApiFailure(422, 'layout.preview_too_wide');
    return { spec, within };
  });
  const other = { ...c, userId, intersectWith: c.userId };
  return inRead(other, (tx) => view(tx, other, slot, p.ticket, preview));
}
export function source(c: C, slot: string, no?: number) {
  return inRead(c, async (tx) => {
    await manage(tx, c, slot);
    const r = await repo.version(tx, slot, no);
    if (no && !r) throw new ApiFailure(404, 'layout.version_not_found');
    return { layout: r ? { version_no: r.v.versionNo, spec: r.v.spec } : null };
  });
}
export function versions(c: C, slot: string, cursor?: string): Promise<LayoutVersions> {
  return inRead(c, async (tx) => {
    await manage(tx, c, slot);
    const rows = await repo.history(tx, slot, cursor);
    return {
      items: rows.slice(0, 20).map(({ v, current, by }) => ({
        version_no: v.versionNo,
        note: v.note,
        origin: v.origin,
        reverted_from: v.revertedFrom,
        created_by: by,
        created_at: v.createdAt.toISOString(),
        is_current: current === v.versionNo,
      })),
      has_more: rows.length > 20,
      next_cursor: rows.length > 20 ? String(rows[19]!.v.versionNo) : null,
    };
  });
}
export async function createDraft(
  c: C,
  slot: string,
  raw: unknown,
  note: string,
  skill: { skillId: string; skillVersionNo: number },
) {
  const { spec, preview } = await inRead(c, async (tx) => {
    await known(tx, c, slot);
    const spec = await checked(tx, c, slot, raw);
    return { spec, preview: await view(tx, c, slot, undefined, { spec }) };
  });
  const clean = plain(note);
  const id = await inWorkspace(c.db, c.userId, c.ws, (tx) =>
    repo.storeDraft(
      tx,
      c.ws,
      c.userId,
      slot,
      spec,
      clean,
      preview.layout?.version_no ?? null,
      skill,
    ),
  );
  return {
    draft_id: id,
    note: clean,
    slot,
    view: preview,
    can_save: preview.can_edit,
    saved_no: null,
  };
}

export function previewDraft(c: C, id: string) {
  return inRead(c, async (tx) => {
    const d = await draftOf(tx, c, id);
    const v = await view(tx, c, d.slot, undefined, { spec: d.spec });
    const saved = await repo.savedDraft(tx, id);
    return {
      draft_id: id,
      note: d.note,
      slot: d.slot,
      view: v,
      can_save: v.can_edit,
      saved_no: saved?.version_no ?? null,
    };
  });
}
async function draftOf(tx: Tx, c: Pick<C, 'userId'>, id: string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))
    throw new ApiFailure(404, 'layout.draft_not_found');
  const d = await repo.ownDraft(tx, id, c.userId);
  if (!d) throw new ApiFailure(404, 'layout.draft_not_found');
  return d;
}
export function draft(c: C, id: string): Promise<LayoutDraft> {
  return inRead(c, async (tx) => {
    const d = await draftOf(tx, c, id);
    return { spec: d.spec, note: d.note, slot: d.slot, base_version_no: d.baseVersionNo };
  });
}
async function base(tx: Tx, slot: string, no: number | null) {
  const current = await repo.version(tx, slot);
  if ((current?.v.versionNo ?? null) !== no)
    throw new ApiFailure(409, 'layout.stale', current ? info(current) : undefined);
  return current;
}
/** 说的是哪一处：页面给的是编号，人说的是名字 */
export async function slotNamed(tx: Tx, userId: string, said: string): Promise<string> {
  if (said.startsWith('ext:')) {
    await pluginSlot(tx, { userId }, said);
    return said;
  }
  return namedIn(
    UI_SLOTS.map((id) => ({ id, name: slotName(id) })),
    said,
    'layout.slot',
  ).id;
}
export const slotName = (slot: string) => (hasText('ly.' + slot) ? tr('ly.' + slot) : slot);

/** 谁在哪个空间改，能查哪些插件 */
type Who = Pick<C, 'userId' | 'ws' | 'plugins'>;
/** 存了哪一处的第几版，之前是第几版（没搭过的是空的） */
export interface LayoutSavedAs {
  slot: string;
  version_no: number;
  was: number | null;
}
type SaveOf = Partial<LayoutSave> & { slot?: string };

/** 要存的是哪一处、存成第几版；草稿起草以后有人存过新的，先去看看 */
export async function toSave(tx: Tx, userId: string, p: SaveOf) {
  const d = p.draft_id ? await draftOf(tx, { userId }, p.draft_id) : undefined;
  if (d && p.slot && d.slot !== p.slot) throw new ApiFailure(404, 'layout.draft_not_found');
  const slot = d?.slot ?? p.slot;
  const spec = p.spec ?? d?.spec;
  if (!slot || !spec) throw new ApiFailure(404, 'layout.draft_not_found');
  if (d && (await repo.savedDraft(tx, d.id))) throw new ApiFailure(409, 'layout.draft_saved');
  await known(tx, { userId }, slot);
  const current = await base(tx, slot, p.base_version_no ?? d?.baseVersionNo ?? null);
  return { slot, spec, current, d, no: (current?.v.versionNo ?? 0) + 1 };
}
export async function saveIn(tx: Tx, ctx: ActorCtx, c: Who, p: SaveOf): Promise<LayoutSavedAs> {
  const { slot } = await toSave(tx, c.userId, p);
  await repo.lockSlot(tx, c.ws, slot);
  const { spec, current, d } = await toSave(tx, c.userId, p);
  const { version_no } = await repo.append(
    tx,
    ctx,
    slot,
    current,
    await checked(tx, c, slot, spec),
    plain(p.note ?? d?.note ?? ''),
    undefined,
    d,
  );
  return { slot, version_no, was: current?.v.versionNo ?? null };
}

export async function toRemove(tx: Tx, slot: string) {
  const current = await repo.version(tx, slot);
  if (!current) throw new ApiFailure(404, 'layout.not_found');
  return current;
}
/** 回到第几版；没说的是前一版 */
export async function toRevert(tx: Tx, slot: string, p: Partial<Static<typeof LayoutRevert>>) {
  const current = await toRemove(tx, slot);
  if (p.base_version_no !== undefined) await base(tx, slot, p.base_version_no);
  const no = p.version_no ?? current.v.versionNo - 1;
  const old = no > 0 && (await repo.version(tx, slot, no));
  if (!old) throw new ApiFailure(404, 'layout.version_not_found');
  return { current, old };
}
export async function revertIn(
  tx: Tx,
  ctx: ActorCtx,
  c: Who,
  slot: string,
  p: Partial<Static<typeof LayoutRevert>>,
): Promise<LayoutSavedAs> {
  await repo.lockSlot(tx, c.ws, slot);
  const { current, old } = await toRevert(tx, slot, p);
  const spec = await checked(tx, c, slot, old.v.spec);
  const { version_no } = await repo.append(
    tx,
    ctx,
    slot,
    current,
    spec,
    old.v.note,
    old.v.versionNo,
  );
  return { slot, version_no, was: current.v.versionNo };
}
export async function removeIn(tx: Tx, ctx: ActorCtx, slot: string) {
  await repo.lockSlot(tx, ctx.workspaceId, slot);
  const current = await toRemove(tx, slot);
  await repo.remove(tx, ctx, current);
  return { slot, layout_id: current.layout.id };
}

/** 撤回存的这一版：照之前那版再存一版，之前没搭过的就去掉；后来又存过的不动 */
export async function undoSave(tx: Tx, ctx: ActorCtx, done: LayoutSavedAs) {
  await repo.lockSlot(tx, ctx.workspaceId, done.slot);
  const current = await repo.version(tx, done.slot);
  if (current?.v.versionNo !== done.version_no) throw changed(done.slot);
  if (done.was === null) return repo.remove(tx, ctx, current);
  const old = (await repo.version(tx, done.slot, done.was))!;
  await repo.append(tx, ctx, done.slot, current, old.v.spec, old.v.note, done.was);
}
export async function undoRemove(tx: Tx, ctx: ActorCtx, done: { slot: string; layout_id: string }) {
  await repo.lockSlot(tx, ctx.workspaceId, done.slot);
  if (await repo.version(tx, done.slot)) throw changed(done.slot);
  await restore(tx, ctx, uiLayouts, done.layout_id);
}
const changed = (slot: string) =>
  new ApiFailure(409, 'action.changed_since', { name: slotName(slot) });

// 卡片只提交位置。工具、参数及列表项全部由服务端在点击者的快照中重建。
export function layoutAction(c: C, r: AiRef): Promise<AiRef> {
  return inRead(c, async (tx): Promise<AiRef> => {
    if (r.draft_id) {
      const d = await draftOf(tx, c, r.draft_id);
      await manage(tx, c, d.slot);
      return {
        kind: 'card_action',
        draft_id: d.id,
        tool: 'save_layout',
        args: { draft_id: d.id },
        title: tr('ly.save'),
      };
    }
    const a = r.layout!;
    if (a.slot === 'ticket_side' && !a.ticket) throw new ApiFailure(404, 'ticket.not_found');
    const stale = () => new ApiFailure(409, 'layout.stale');
    const current = await repo.version(tx, a.slot);
    if (!current || current.v.versionNo !== a.version_no) throw stale();
    const el = current.v.spec.elements[a.element];
    if (!el || !['button', 'list'].includes(el.type)) throw stale();
    const button = (el.type === 'button' ? el.props : el.props.button) as UiAction | undefined;
    if (!button || !LAYOUT_BUTTON_TOOLS.some((t) => t === button.tool)) throw stale();
    const card = Object.values(current.v.spec.elements).find(
      (e) => e.type === 'card' && e.children?.includes(a.element),
    );
    if (!card) throw stale();
    const v = await view(tx, c, a.slot, a.ticket, {
      spec: {
        root: 'card',
        elements: { card: { type: 'card', props: {}, children: ['target'] }, target: el },
      },
    });
    if (!v.spec || v.spec.elements.card!.props.state !== 'ok') throw stale();
    let item: Record<string, unknown> = {};
    if (el.type === 'list') {
      const rows = v.spec.elements.target!.props.items as Record<string, unknown>[];
      const row = rows.find((x) => x.ref === a.item_ref);
      if (!a.item_ref || !row) throw stale();
      item = row;
    } else if (a.item_ref !== undefined) throw stale();
    return {
      kind: 'card_action',
      layout: a,
      title: button.label,
      tool: button.tool,
      args: bindArgs(button.args, item),
    };
  });
}
