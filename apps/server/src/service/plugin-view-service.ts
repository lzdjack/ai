// What plugins put in the interface (docs/06 §12.2 `views`, §12.3 item 5; design PC-插件运行态规范):
// the slots a person sees, each view drawn now by the plugin's view tool at its MCP service
// and given up after CC_PLUGIN_TIMEOUT_MS (5 s) — only that slot shows 「暂时打不开 · 重试」 — and the
// confirmation cards a plugin leaves in the bell, run as the person who confirms them.
import crypto from 'node:crypto';
import {
  CONFIRM_ENTITY,
  PluginViewContent,
  extKey,
  type ConfirmState,
  type DecideConfirmRequest,
  MCP_APP_MIME,
  type McpToolResult,
  type McpUiResourceContent,
  type PluginAppQuery,
  type PluginAppResource,
  type PluginSlot,
  type PluginViewList,
  type PluginViewRequest,
  type RenderViewResult,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import { Value } from 'typebox/value';
import { LeaseLostError, withLeaseTx, type Db, type Lease, type Tx } from '../db/client.ts';
import { moduleRecords, projects, roleBindings, tickets } from '../db/schema/index.ts';
import { redact } from '../db/write.ts';
import { completeWork } from '../orchestrator/queue.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import { assertOn, onFor } from './install-policy.ts';
import { callsBack, keyGate, manifestOf, moduleRows } from './module-keys.ts';
import { confirmCards, setCardState, type ConfirmData } from './module-records.ts';
import { readNoticesAbout } from './notify-service.ts';
import { customView } from './custom-view.ts';
import { installedRows, isRemote, reachFor, remoteUiOf, targetsOf } from './custom-plugins.ts';
import { McpError, mcpResource } from './mcp-client.ts';
import { PLUGIN_VIEW, leasedItem, needPlugins, prepare, runCall } from './plugin-call-service.ts';
import { settleRequest } from './plugin-links.ts';
import { answerAsked, lockAsked } from './plugin-run-service.ts';
import { tokenOf, type PluginSettings } from './plugin-event-service.ts';
import { runServed, wordsOf } from './served-modules.ts';
import { settingFields, settingsFor } from './plugin-settings-service.ts';
import type { SourceSettings } from './source-service.ts';
import { ticketNo } from './ticket-service.ts';

/** On for this person by the install policy (06 §12.6 第 3 条); a theme has no code, only its manifest */
async function modulesFor(tx: Tx, userId: string) {
  const on = await onFor(tx, userId);
  const installed = new Set((await installedRows(tx)).map((r) => r.moduleId));
  return (await moduleRows(tx))
    .filter((m) => m.status === 'enabled' && on(m) && installed.has(m.moduleId))
    .sort((a, b) => a.moduleId.localeCompare(b.moduleId));
}
const themesOf = (mods: Awaited<ReturnType<typeof modulesFor>>): PluginViewList['themes'] =>
  mods.flatMap((m) =>
    (manifestOf(m).contributes?.themes ?? []).map((th) => ({ module_id: m.moduleId, ...th })),
  );
/** 这个人能选的主题 */
export const themesFor = async (tx: Tx, userId: string) => themesOf(await modulesFor(tx, userId));

/** The views of enabled plugins the caller may see, in the order of the plugins. */
export function listViews(
  db: Db,
  s: SourceSettings,
  a: AppSandboxSettings,
  userId: string,
  ws: string,
): Promise<PluginViewList> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const perms = [await permissionsOf(tx, userId)];
    // given for one project only: there
    const given = await tx
      .selectDistinct({ id: roleBindings.scopeId })
      .from(roleBindings)
      .where(
        and(
          eq(roleBindings.userId, userId),
          eq(roleBindings.scopeType, 'project'),
          isNull(roleBindings.deletedAt),
        ),
      );
    for (const g of given) if (g.id) perms.push(await permissionsOf(tx, userId, g.id));
    const items: PluginViewList['items'] = [];
    const mods = await modulesFor(tx, userId);
    for (const m of mods) {
      const man = manifestOf(m);
      for (const v of man.contributes?.views ?? []) {
        // a view behind a key of the plugin shows to who holds it somewhere (inside a ticket the
        // render checks the ticket's project)
        const key = v.required_permission && extKey(m.moduleId, v.required_permission);
        if (key && !perms.some((x) => keyGate('enabled', m, key, x).allowed)) continue;
        items.push({
          module_id: m.moduleId,
          module_name: man.name,
          module_version: man.version,
          icon: man.icon ?? null,
          view_id: v.id,
          slot: v.slot,
          title: v.title ?? man.name,
          has_settings: settingFields(m).length > 0,
          glyph: v.glyph ?? null,
          ui: v.ui ?? null,
          app_url: v.ui ? appUrlOf(a.url, ctx.workspaceId, m.moduleId) : null,
          mobile: v.mobile !== false,
          host_scopes: man.host_scopes ?? [],
        });
      }
    }
    return { items, themes: themesOf(mods), app_sandbox_url: a.url };
  });
}

/** 事项页上能放的插件内容：编号照页面配置里的写法（「插件.页面」） */
export async function viewsOnItem(tx: Tx, userId: string) {
  return (await modulesFor(tx, userId)).flatMap((m) => {
    const man = manifestOf(m);
    return (man.contributes?.views ?? []).map((v) => ({
      id: `${m.moduleId}.${v.id}`,
      slot: v.slot as string,
      name: v.title ?? man.name,
    }));
  });
}

/** The sandbox page of one plugin: `{id}` is a hash of the workspace and the plugin, a DNS label. */
export const appUrlOf = (template: string, workspaceId: string, moduleId: string) =>
  template.replace(
    '{id}',
    crypto.createHash('sha256').update(`${workspaceId}:${moduleId}`).digest('hex').slice(0, 24),
  );

/** The service answered something that can't be shown: `error` for people, `detail` for who makes the plugin. */
const badAnswer = (detail: string) =>
  new ApiFailure(502, 'view.failed', { error: tr('mcp.err.bad_view'), detail });

/** Draws one view for the caller now; 504 when the plugin did not answer in time, 502 when it failed. */
export async function renderView(
  db: Db,
  s: SourceSettings,
  o: PluginSettings | undefined,
  userId: string,
  ws: string,
  moduleId: string,
  viewId: string,
  req: { ticket_id?: string },
): Promise<RenderViewResult> {
  const job = await inWorkspace(db, userId, ws, async (tx, ctx) => {
    const { m, target, v, t, projectId, projectIds } = await viewFor(
      tx,
      s,
      userId,
      moduleId,
      viewId,
      req,
    );
    // a file, or a service without a view tool: its buttons are what its manifest says
    if (!isRemote(target) || !target.module.view)
      return { own: await customView(tx, m, target, userId, projectId) };
    const plugins = needPlugins(o);
    // the credential is about the ticket's project, or reads the viewer's in the top bar; else none
    const lease = projectIds.length
      ? (
          await leasedItem(
            tx,
            ctx,
            PLUGIN_VIEW,
            {
              module_id: moduleId,
              ...(projectId ? { project_id: projectId } : { project_ids: projectIds }),
              actor_user_id: userId,
            },
            Math.ceil(plugins.timeoutMs / 1000) + 30,
          )
        ).lease
      : null;
    const view: PluginViewRequest = {
      view_id: viewId,
      slot: v.slot as PluginSlot,
      workspace_id: ctx.workspaceId,
      project_id: projectId,
      project_ids: projectIds,
      ticket: t ? { id: t.id, no: ticketNo(t.seqNo) } : null,
      actor: { user_id: userId },
    };
    const settings = await settingsFor(tx, s.masterKey, m, projectId, userId);
    const reach = await reachFor(
      tx,
      s.masterKey,
      ctx.workspaceId,
      moduleId,
      target,
      settings,
      userId,
    );
    // told where to call back only with Host API scopes approved, as for a call (M2t-2)
    const host = callsBack(m);
    return { own: undefined, plugins, module: target.module, reach, lease, view, settings, host };
  });
  if (job.own !== undefined) return { content: job.own };
  const r = await runServed(
    { target: job.reach, timeoutMs: job.plugins.timeoutMs, module: job.module },
    { view: job.view },
    {
      url: job.host ? (job.plugins.hostPublicUrl ?? job.plugins.hostUrl) : '',
      token: job.host && job.lease ? tokenOf(job.lease) : '',
      settings: job.settings,
    },
  );
  if (job.lease) await finish(db, job.lease, r.error);
  if (r.error !== null) {
    if (r.timeout) throw new ApiFailure(504, 'view.timeout');
    throw new ApiFailure(502, 'view.failed', {
      error: (redact(r.error) as string).slice(0, 500),
    });
  }
  const content = r.result ?? null;
  if (content !== null && !Value.Check(PluginViewContent, content)) throw badAnswer('not a card');
  return { content: content as RenderViewResult['content'] };
}

/**
 * A view the caller may see now, or why not, and the projects it reads: inside a ticket the ticket's
 * (the key held there); in the top bar every project the caller sees and holds the key in (none:
 * not shown); elsewhere none (the key held across the workspace).
 */
async function viewFor(
  tx: Tx,
  s: SourceSettings,
  userId: string,
  moduleId: string,
  viewId: string,
  req: { ticket_id?: string },
) {
  const m = (await moduleRows(tx)).find((x) => x.moduleId === moduleId);
  if (!m || m.status === 'uninstalled') throw new ApiFailure(403, 'module.not_installed');
  const target = (await targetsOf(tx))(moduleId);
  if (m.status !== 'enabled' || !target) throw new ApiFailure(403, 'module.disabled');
  await assertOn(tx, userId, m);
  const v = manifestOf(m).contributes?.views?.find((x) => x.id === viewId);
  if (!v) throw new ApiFailure(404, 'view.not_found');
  const [t] = req.ticket_id
    ? await tx
        .select({ id: tickets.id, projectId: tickets.projectId, seqNo: tickets.seqNo })
        .from(tickets)
        .where(and(eq(tickets.id, req.ticket_id), isNull(tickets.deletedAt)))
    : [];
  if (req.ticket_id && !t) throw new ApiFailure(404, 'ticket.not_found');
  const projectId = t?.projectId ?? null;
  const key = v.required_permission && extKey(moduleId, v.required_permission);
  const holds = async (pid?: string) =>
    !key || keyGate('enabled', m, key, await permissionsOf(tx, userId, pid)).allowed;
  let projectIds: string[] = [];
  if (projectId) {
    if (!(await holds(projectId))) throw new ApiFailure(403, 'auth.forbidden', { permission: key });
    projectIds = [projectId];
  } else if (v.slot === 'topbar.widgets') {
    // RLS: the projects the caller sees
    const seen = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(isNull(projects.deletedAt))
      .orderBy(projects.createdAt);
    for (const p of seen) if (await holds(p.id)) projectIds.push(p.id);
    if (key && !projectIds.length) throw new ApiFailure(403, 'auth.forbidden', { permission: key });
  } else if (!(await holds())) throw new ApiFailure(403, 'auth.forbidden', { permission: key });
  return { m, target, v, t, projectId, projectIds };
}

/** Where plugin interfaces are rendered (06 §12.2 「两种渲染」) and how big one may be. */
export interface AppSandboxSettings {
  /** the sandbox page, on an origin of its own; `{id}` in it: one origin for each plugin (M2t-3) */
  url: string;
  maxBytes: number;
}
export const APP_SANDBOX_DEFAULT: AppSandboxSettings = {
  url: 'http://{id}.apps.localhost:4140/',
  maxBytes: 4096 * 1024,
};

/**
 * One view's own interface for the caller (MCP Apps): read from the plugin's MCP service now,
 * without the Host API. Only the `ui://` its manifest declares for the view, of the standard's
 * MIME type and within the size limit; 502 when the plugin answers anything else.
 */
export async function pluginApp(
  db: Db,
  s: SourceSettings,
  o: PluginSettings | undefined,
  a: AppSandboxSettings,
  userId: string,
  ws: string,
  moduleId: string,
  viewId: string,
  req: PluginAppQuery,
): Promise<PluginAppResource> {
  const plugins = needPlugins(o);
  const job = await inWorkspace(db, userId, ws, async (tx, ctx) => {
    const { m, v, target, projectId } = await viewFor(tx, s, userId, moduleId, viewId, req);
    if (!v.ui || !isRemote(target)) throw new ApiFailure(404, 'view.no_app');
    // read now, as the viewer: a registered service's interface is where the admin placed it (M2t-1)
    // a declared service's are where its manifest puts them
    const remote = target.spec && !target.spec.declared ? remoteUiOf(target.spec, viewId) : v.ui;
    if (!remote) throw new ApiFailure(404, 'view.no_app');
    const settings = await settingsFor(tx, s.masterKey, m, projectId, userId);
    const reach = await reachFor(
      tx,
      s.masterKey,
      ctx.workspaceId,
      moduleId,
      target,
      settings,
      userId,
    );
    return { uri: v.ui, remote, reach };
  });
  let c: McpUiResourceContent | null | undefined;
  try {
    const got = await mcpResource(job.reach, plugins.stepTimeoutMs, job.remote);
    // the interface goes out under the name the manifest gives it
    c = got && got.uri === job.remote ? ({ ...got, uri: job.uri } as McpUiResourceContent) : null;
  } catch (e) {
    if (!(e instanceof McpError)) throw e;
    if (e.code === 'timeout') throw new ApiFailure(504, 'view.timeout');
    throw new ApiFailure(502, 'view.failed', { error: wordsOf(e), detail: redact(e.message) });
  }
  if (!c || typeof c !== 'object' || c.uri !== job.uri)
    throw badAnswer('not the declared resource');
  if (c.mimeType !== MCP_APP_MIME) throw badAnswer(`not ${MCP_APP_MIME}`);
  const html =
    typeof c.text === 'string'
      ? c.text
      : typeof c.blob === 'string'
        ? Buffer.from(c.blob, 'base64').toString('utf8')
        : null;
  if (html === null) throw badAnswer('no content');
  if (Buffer.byteLength(html) > a.maxBytes) throw badAnswer('too large');
  return { uri: c.uri, html, prefers_border: c._meta?.ui?.prefersBorder === true };
}

async function finish(db: Db, lease: Lease, error: string | null) {
  await withLeaseTx(db, lease, (tx) =>
    completeWork(tx, lease, error === null ? 'done' : 'failed', error ?? undefined),
  ).catch((e: unknown) => {
    if (!(e instanceof LeaseLostError)) throw e;
  });
}

// ---------- confirmation cards ----------

/**
 * Answers a plugin's confirmation card: declined, or approved and run now as the caller, the
 * plugin's state and the caller's keys checked again (the plugin checks its own data again when it
 * runs). One answer settles it for everyone it was asked of. What the call comes to is written on the
 * card with the call's own end (`settleCard`); after no answer it stays `unsure` until somebody says
 * they looked.
 */
export async function decideConfirm(
  db: Db,
  s: SourceSettings,
  o: PluginSettings | undefined,
  userId: string,
  ws: string,
  id: string,
  { approve, looked }: DecideConfirmRequest,
): Promise<{ state: ConfirmState; result: McpToolResult | null }> {
  const card = and(
    eq(moduleRecords.id, id),
    eq(moduleRecords.entityType, CONFIRM_ENTITY),
    isNull(moduleRecords.deletedAt),
  );
  /** another plugin asked for the call that is being made ready: it is told when it cannot be made */
  let asker: { by: NonNullable<ConfirmData['asked_by']>; ticketId: string | null } | null = null;
  const inOne = inWorkspace(db, userId, ws, async (tx, ctx) => {
    const [seen] = await tx.select().from(moduleRecords).where(card);
    const waits =
      seen && (seen.data as ConfirmData).node_run_id ? (seen.data as ConfirmData) : null;
    if (waits) await lockAsked(tx, waits);
    const [r] = await tx.select().from(moduleRecords).where(card).for('update');
    const d = r?.data as ConfirmData | undefined;
    if (!r || !d?.user_ids.includes(userId)) throw new ApiFailure(404, 'confirm.not_found');
    const unsure = d.state === 'unsure';
    if (d.state !== 'pending' && !(unsure && approve && looked)) {
      const by = (await confirmCards(tx, [r.id])).get(r.id)?.decided_by ?? null;
      throw new ApiFailure(409, unsure ? 'confirm.unsure' : 'confirm.already_decided', { by });
    }
    if (!unsure && looked) throw new ApiFailure(409, 'confirm.not_unsure');
    const row = await setCardState(tx, ctx, r, approve ? 'approved' : 'declined', userId);
    const by = d.asked_by;
    if (waits || !approve || looked === 'done') {
      await readNoticesAbout(tx, ctx, userId, r.id);
      // a flow waits for it: the answer moves the flow, in the same transaction
      if (waits) return { over: await answerAsked(tx, ctx, row, userId, approve) };
      if (by)
        await settleRequest(
          tx,
          ctx,
          by.via,
          approve
            ? { state: 'done', reason: null, result: null }
            : { state: 'declined', reason: tr('need.declined'), result: null },
          { ticketId: r.ticketId, userId },
        );
      return { over: { state: (row.data as ConfirmData).state, result: null } };
    }
    if (by && !unsure) asker = { by, ticketId: r.ticketId };
    const plugins = needPlugins(o);
    const about = r.ticketId ? { ticket_id: r.ticketId } : { project_id: r.projectId! };
    const job = await prepare(
      tx,
      ctx,
      s,
      plugins,
      userId,
      { moduleId: r.moduleId, tool: d.tool },
      'ui',
      { ...about, arguments: d.arguments, confirm_id: r.id, ...by },
    );
    return { plugins, job };
  });
  const got = await inOne.catch(async (e: unknown) => {
    // it never became a call, so the card waits as it did. Another plugin asked: it is told this one is
    // over and may ask anew
    if (asker) await cannot(asker, e);
    throw e;
  });
  if ('over' in got) return got.over!;
  const out = await runCall(db, got.plugins, got.job);
  const state = await inWorkspace(db, userId, ws, async (tx, ctx) => {
    const [r] = await tx.select().from(moduleRecords).where(card);
    const now = (r?.data as ConfirmData | undefined)?.state ?? 'approved';
    if (now === 'approved') await readNoticesAbout(tx, ctx, userId, id);
    return now;
  });
  if (state === 'unsure') return { state, result: null };
  if (out.error !== null) throw new ApiFailure(502, 'capability.failed', { error: out.error });
  return { state, result: out.result };

  function cannot({ by, ticketId }: NonNullable<typeof asker>, e: unknown) {
    const reason =
      e instanceof ApiFailure
        ? tr(`error.${e.code}`, e.data as Record<string, string>)
        : tr('need.broke');
    return inWorkspace(db, userId, ws, async (tx, ctx) => {
      const [r] = await tx.select().from(moduleRecords).where(card).for('update');
      if ((r?.data as ConfirmData | undefined)?.state !== 'pending') return;
      await setCardState(tx, ctx, r!, 'approved', userId);
      await readNoticesAbout(tx, ctx, userId, id);
      await settleRequest(
        tx,
        ctx,
        by.via,
        { state: 'failed', reason, result: null },
        { ticketId, userId },
      );
    });
  }
}
