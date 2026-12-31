// The capability registry and calls into plugins (docs/06 §12.1 ②, §12.2 item 5, §7.1). What enabled
// plugins can do is read from their manifests once, as MCP tools, and used alike by buttons, by the
// `plugin_step` nodes of a flow and by craft slots. A call goes to the MCP service that serves the
// plugin (served-modules.ts) under a work item lease that is also its Host API credential, like an event's
// delivery; writing tools are bound to their `required_permission`, checked for the person the call
// is done for. A flow's step is a work item cc-sys takes: cut off with the service, it is handed over
// again with the same call id (the plugin resumes by it), a limited number of times.
import crypto from 'node:crypto';
import {
  argsFault,
  assistantToolsOf,
  extKey,
  fieldsOfSchema,
  maskSecrets,
  maskSecretsIn,
  McpToolResult,
  secretFieldsOf,
  type ActionGate,
  type ArgsFault,
  type CallCapabilityRequest,
  type CapabilityList,
  type CapabilityQuery,
  type CapabilityRow,
  type CraftMapping,
  type CraftMappingList,
  type CraftPluginSlot,
  type NeedAnswer,
  type PluginCall,
  type PluginManifest,
  type PluginToolKind,
  type RunCraftRequest,
  type SetCraftMappingRequest,
  type WorkflowPluginStep,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { Value } from 'typebox/value';
import {
  LeaseLostError,
  withLeaseTx,
  type ActorCtx,
  type Db,
  type Lease,
  type Tx,
} from '../db/client.ts';
import {
  moduleRecords,
  craftMappings,
  environments,
  flowInstances,
  nodeRuns,
  projects,
  repos,
  tickets,
  workItems,
} from '../db/schema/index.ts';
import { insertRow, recordEvent, redact, updateRow } from '../db/write.ts';
import { heardFrom, quotaOf, takePlace, timeoutOf, type Quota } from './call-quota.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { EXECUTOR_LOST } from '../orchestrator/effects.ts';
import { PLUGIN_STEP, pgOrchestrator } from '../orchestrator/flow.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import { getNodeRunWithFlow } from '../repo/runner-repo.ts';
import {
  fillText,
  isRemote,
  notForFlows,
  reachFor,
  targetsOf,
  type RemoteCode,
  type Target,
} from './custom-plugins.ts';
import { stepFailed } from './delivery-service.ts';
import { sha256 } from './auth-crypto.ts';
import { ApiFailure } from './errors.ts';
import { gate, inWorkspace, permissionsOf } from './iam-service.ts';
import {
  aiToolsOf,
  callsBack,
  flowToolsOf,
  keyGate,
  manifestOf,
  moduleRows,
  type ModuleEntity,
} from './module-keys.ts';
import { assertOn, onFor } from './install-policy.ts';
import { assertFilled, settingsFor } from './plugin-settings-service.ts';
import {
  eventOfLease,
  OUTBOX_DELIVER,
  tokenOf,
  type PluginSettings,
} from './plugin-event-service.ts';
import {
  askBeforeCall,
  runEnd,
  startedText,
  startRun,
  type StepNews,
} from './plugin-run-service.ts';
import { setCardState, type ConfirmData } from './module-records.ts';
import { hopOf } from './plugin-needs.ts';
import { inputNames, settleRequest, type Hop, type Via } from './plugin-links.ts';
import type { McpTarget } from './mcp-client.ts';
import { tellChat, type ChatCall } from './plugin-chat.ts';
import { textOf } from './plugin-answer.ts';
import { parkStep, WAITING } from './plugin-waits.ts';
import { scrub } from './scrub.ts';
import { tr } from './i18n.ts';
import { runServed } from './served-modules.ts';
import type { SourceSettings } from './source-service.ts';
import { roundStepFinished, ticketNo } from './ticket-service.ts';

/** A call from a button or a craft slot, run by the caller's process; after a crash by cc-sys. */
export const PLUGIN_CALL = 'plugin_call';
/** 操作记录's type of a flow's step that ran without a confirm card. */
export const UNASKED_CALL = 'plugin_calls';
/** A view drawn for someone (plugin-view-service); held only for its Host API credential. */
export const PLUGIN_VIEW = 'plugin_view';

export type Cap = NonNullable<NonNullable<PluginManifest['contributes']>['capabilities']>[number];

interface CallPayload {
  module_id: string;
  tool: string;
  arguments: Record<string, unknown>;
  source: 'ui' | 'craft' | 'assistant' | 'plugin';
  project_id: string;
  ticket_id: string | null;
  actor_user_id: string;
  /** the AI's call a chat made it in */
  chat?: ChatCall;
  /** the chat went on without it: what became of it is told there (goesOn) */
  goes_on?: true;
  /** another plugin asked for it: what became of it is written there (docs/10 §7.5) */
  via?: Via;
  /** what plugins did before that led to this call */
  chain?: Hop[];
  /** the confirmation card whose answer runs it: what became of it is written there */
  confirm_id?: string;
  /** it ended and nothing said whether it was done */
  unsure?: true;
}

// ---------- the registry ----------

const isCallable = (c: Cap) => c.kind === 'tool' || c.kind === 'command';

/**
 * Enabled plugins whose code is loaded and that are on for the person (the install policy, 06 §12.6 第
 * 3 条), with the tools and commands they offer.
 */
async function offered(tx: Tx, userId: string | null) {
  const target = await targetsOf(tx);
  // null: for the workspace as a whole (a craft slot's mapping)
  const on = userId ? await onFor(tx, userId) : () => true;
  const out: { m: ModuleEntity; caps: Cap[] }[] = [];
  for (const m of await moduleRows(tx)) {
    if (m.status !== 'enabled' || !target(m.moduleId) || !on(m)) continue;
    const caps = (manifestOf(m).contributes?.capabilities ?? []).filter(isCallable);
    if (caps.length) out.push({ m, caps });
  }
  return out.sort((a, b) => a.m.moduleId.localeCompare(b.m.moduleId));
}

/** Tools of enabled plugins as a workflow can use them; the flow checks the plugin again when it runs. */
export async function pluginSteps(tx: Tx): Promise<WorkflowPluginStep[]> {
  const out: WorkflowPluginStep[] = [];
  const elsewhere = await notForFlows(tx);
  for (const m of await moduleRows(tx)) {
    if (m.status !== 'enabled' || elsewhere.has(m.moduleId)) continue;
    const man = manifestOf(m);
    for (const c of (man.contributes?.capabilities ?? []).filter(
      (x) => isCallable(x) && !x.app_only,
    ))
      out.push({
        plugin_id: m.moduleId,
        step_id: c.name,
        plugin_name: man.name,
        title: c.title ?? c.name,
        description: c.description ?? '',
        fields: fieldsOfSchema(c.input_schema),
      });
  }
  return out;
}

const OPEN: ActionGate = { visible: true, allowed: true, reason_code: null };

/** A reading tool without a key of its own is open to whoever sees the project. */
const capGate = (m: ModuleEntity, c: Cap, perms: ReadonlySet<string>): ActionGate =>
  c.required_permission
    ? keyGate('enabled', m, extKey(m.moduleId, c.required_permission), perms)
    : OPEN;

const toRow = (m: ModuleEntity, c: Cap, g: ActionGate): CapabilityRow => {
  const man = manifestOf(m);
  return {
    id: `${m.moduleId}.${c.name}`,
    module_id: m.moduleId,
    module_name: man.name,
    kind: c.kind as 'tool' | 'command',
    tool: {
      name: c.name,
      ...(c.title ? { title: c.title } : {}),
      ...(c.description ? { description: c.description } : {}),
      inputSchema: c.input_schema ?? { type: 'object' },
      annotations: { readOnlyHint: c.read_only === true },
    },
    craft: c.craft ?? [],
    required_permission: c.required_permission ? extKey(m.moduleId, c.required_permission) : null,
    gate: g,
  };
};

export function listCapabilities(
  db: Db,
  s: SourceSettings,
  userId: string,
  ws: string,
  q: CapabilityQuery,
): Promise<CapabilityList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    if (q.project_id) await projectOf(tx, q.project_id);
    const perms = await permissionsOf(tx, userId, q.project_id);
    const items = (await offered(tx, userId)).flatMap(({ m, caps }) =>
      caps.map((c) => toRow(m, c, capGate(m, c, perms))),
    );
    return { items, next_cursor: null, has_more: false };
  });
}

async function projectOf(tx: Tx, id: string) {
  const [p] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, id), isNull(projects.deletedAt)));
  if (!p) throw new ApiFailure(404, 'project.not_found');
  return p.id;
}

/** The project a call is about: the ticket's, or the one named. */
async function callScope(tx: Tx, r: { ticket_id?: string; project_id?: string }) {
  if (r.ticket_id) {
    const [t] = await tx
      .select({ id: tickets.id, projectId: tickets.projectId, seqNo: tickets.seqNo })
      .from(tickets)
      .where(and(eq(tickets.id, r.ticket_id), isNull(tickets.deletedAt)));
    if (!t) throw new ApiFailure(404, 'ticket.not_found');
    if (r.project_id && r.project_id !== t.projectId)
      throw new ApiFailure(400, 'capability.project_mismatch');
    return { projectId: t.projectId, ticket: { id: t.id, no: ticketNo(t.seqNo) } };
  }
  if (!r.project_id) throw new ApiFailure(400, 'capability.project_required');
  return { projectId: await projectOf(tx, r.project_id), ticket: null };
}

/**
 * The capability as the plugin's state, whom it is on for and the caller's keys in the project allow it;
 * else 403/404. `byPerson` false: what the workspace runs as a whole — a craft slot's mapping called from
 * the core's page, a flow's step — which the install policy does not touch.
 */
export async function usable(
  tx: Tx,
  moduleId: string,
  tool: string,
  userId: string,
  projectId: string,
  byPerson: boolean,
  fromApp = false,
) {
  const m = (await moduleRows(tx)).find((x) => x.moduleId === moduleId);
  if (!m) throw new ApiFailure(403, 'module.not_installed');
  if (m.status !== 'enabled') throw new ApiFailure(403, 'module.disabled');
  if (byPerson) await assertOn(tx, userId, m);
  const c = (manifestOf(m).contributes?.capabilities ?? []).find(
    (x) => isCallable(x) && x.name === tool,
  );
  if (!c) throw new ApiFailure(404, 'capability.not_found');
  // one only for the plugin's own interface is called from nowhere else (MCP Apps visibility)
  if (c.app_only && !fromApp) throw new ApiFailure(403, 'capability.app_only');
  const g = capGate(m, c, await permissionsOf(tx, userId, projectId));
  if (!g.allowed)
    throw new ApiFailure(403, 'auth.forbidden', {
      permission: c.required_permission ? extKey(moduleId, c.required_permission) : null,
    });
  return { m, c };
}

// ---------- running a call ----------

/**
 * What a plugin gave back, or why the call did not succeed. Why is kept, and the AI may read it: a service that
 * repeats the login it was given has it masked here (§16.20.1 第 48 条).
 */
function outcomeOf(r: { error: string | null; result?: unknown }) {
  const why = (s: string) => maskSecrets(redact(s) as string).text.slice(0, 1000);
  if (r.error !== null) return { result: null, error: why(r.error) };
  if (!Value.Check(McpToolResult, r.result))
    return { result: null, error: 'the plugin answered with something that is not a tool result' };
  const result = r.result;
  return {
    result,
    error: result.isError ? why(textOf(result)) || 'the tool reported an error' : null,
  };
}

/** The leased work item a button's or craft slot's call runs under, in the caller's transaction. */
/** A work item this process holds from the start: its lease is the plugin's Host API credential. */
export async function leasedItem(
  tx: Tx,
  ctx: ActorCtx,
  kind: string,
  p: object,
  seconds: number,
  id?: string,
) {
  const leaseToken = crypto.randomUUID();
  const [row] = await tx
    .insert(workItems)
    .values({
      ...(id ? { id } : {}),
      workspaceId: ctx.workspaceId,
      kind,
      payload: p,
      status: 'leased',
      leaseToken,
      leaseOwner: `cc-app:${process.pid}`,
      leaseExpiresAt: sql`now() + make_interval(secs => ${seconds})`,
      attempts: 1,
      fence: 1,
    })
    .returning();
  return {
    lease: { workspaceId: ctx.workspaceId, workItemId: row!.id, leaseToken, fence: 1 } as Lease,
  };
}

const leaseSeconds = (o: PluginSettings) => Math.ceil(o.stepTimeoutMs / 1000) + 30;

/** Where a call runs and what it runs with. */
type Work =
  /**
   * its code at its MCP service, reached as `reach`, with the settings filled for it; host: it has
   * Host API scopes approved, so it is told where to call back (M2t-2); quota: its 调用配额 here
   */
  | {
      kind: 'code';
      code: RemoteCode;
      reach: McpTarget;
      settings: Record<string, unknown>;
      host: boolean;
      quota: Quota;
      /** as its manifest says: it changes nothing, or the same call id is only ever carried out once */
      reads: boolean;
      once: boolean;
    }
  /** done already, in the transaction that prepared it */
  | { kind: 'ready'; result: McpToolResult };

/** What became of a call. */
export interface Outcome {
  result: McpToolResult | null;
  error: string | null;
  /** it changes something, it was handed over and nothing says whether it was done: not a failure */
  unsure?: true;
  /** nothing was done, and only because the plugin could not take it now: worth trying again later */
  later?: true;
}

/** Asking a second time what became of a call; within what a lease has over the call's own limit. */
const ASK_AGAIN_MS = 20_000;

async function runWork(
  o: PluginSettings,
  w: Work,
  call: PluginCall,
  lease: Lease,
  /** no more than this for all of it: somebody waits who has only so long */
  withinMs = Infinity,
): Promise<Outcome> {
  if (w.kind === 'ready') return outcomeOf({ error: null, result: w.result });
  // past its share, or left alone for not answering, the call is refused at once: one slow plugin does
  // not hold up the others
  const place = takePlace(w.quota);
  if ('error' in place) return { ...outcomeOf(place), later: true };
  const until = Date.now() + withinMs;
  try {
    const most = Math.min(timeoutOf(w.quota, o.stepTimeoutMs), withinMs);
    const r = await runIn(o, w, call, lease, most);
    heardFrom(w.quota, !r.silent);
    if (!r.unsure || w.reads) return { ...outcomeOf(r), ...(r.silent ? { later: true } : {}) };
    // the same id is not carried out twice: asked again, the plugin says what became of it (docs/10 §12.6)
    const left = Math.min(most, ASK_AGAIN_MS, until - Date.now());
    const again = w.once && left > 0 ? await runIn(o, w, call, lease, left) : r;
    const known = again.error === null || !(again.unsure || again.silent);
    return known ? outcomeOf(again) : { ...outcomeOf(r), unsure: true };
  } finally {
    place.done();
  }
}

function runIn(
  o: PluginSettings,
  w: Exclude<Work, { kind: 'ready' }>,
  call: PluginCall,
  lease: Lease,
  timeoutMs: number,
) {
  // the lease of this call is the plugin's Host API credential (as far as its approved scopes go); it
  // ends with the call
  return runServed(
    { target: w.reach, timeoutMs, module: w.code.module },
    { call },
    w.host
      ? { url: o.hostPublicUrl ?? o.hostUrl, token: tokenOf(lease), settings: w.settings }
      : { url: '', token: '', settings: w.settings },
  );
}

/** Runs a prepared call now and writes its end down. */
export async function runCall(db: Db, o: PluginSettings, job: Prepared, withinMs?: number) {
  const { lease, call } = job;
  const out = await runWork(o, job.work, call, lease, withinMs);
  await withLeaseTx(db, lease, (tx, ctx) => endCall(tx, ctx, lease, out, job.secrets)).catch(
    (e: unknown) => {
      if (!(e instanceof LeaseLostError)) throw e;
    },
  );
  return out;
}

/**
 * What a confirmed call came to, on its card: no answer keeps it from being run again until somebody looked;
 * surely not done, it waits for an answer again. Another plugin asked for it: that one asks anew instead.
 */
async function settleCard(tx: Tx, ctx: ActorCtx, id: string, out: Outcome, asked: boolean) {
  const state = out.unsure ? 'unsure' : out.error !== null && !asked ? 'pending' : null;
  if (!state) return;
  const [r] = await tx.select().from(moduleRecords).where(eq(moduleRecords.id, id)).for('update');
  const d = r?.data as ConfirmData | undefined;
  if (r && !r.deletedAt && d?.state === 'approved')
    await setCardState(tx, ctx, r, state, state === 'unsure' ? d.decided_by : null);
}

/** A call ended: written down, and told in the chat that went on without it. */
async function endCall(tx: Tx, ctx: ActorCtx, lease: Lease, out: Outcome, secrets: string[]) {
  await completeWork(tx, lease, out.error === null ? 'done' : 'failed', out.error ?? undefined);
  // read after it was completed: goesOn either came first and is seen here, or finds it ended
  const [item] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
  if (item?.kind !== PLUGIN_CALL) return;
  if (out.unsure)
    await tx
      .update(workItems)
      .set({ payload: sql`${workItems.payload} || '{"unsure": true}'::jsonb` })
      .where(eq(workItems.id, item.id));
  const p = item.payload as CallPayload;
  if (p.chat && p.goes_on) await tellChat(tx, p.actor_user_id, p.chat, scrub(out, secrets));
  if (p.confirm_id) await settleCard(tx, ctx, p.confirm_id, out, !!p.via);
  if (p.via)
    await settleRequest(tx, ctx, p.via, answerOf(out, secrets), {
      ticketId: p.ticket_id,
      userId: p.actor_user_id,
    });
}

/** What became of a call, as the plugin that asked for it is told; whose it was is not said. */
export function answerOf(
  out: Outcome,
  secrets: string[],
): NeedAnswer & { state: 'done' | 'failed' | 'unsure' } {
  const { result, error, unsure } = scrub(out, secrets);
  if (unsure) return { state: 'unsure', reason: tr('error.capability.unsure'), result: null };
  // the code a plugin puts in front of what it says is for its own page, not for whoever reads this
  if (error !== null)
    return {
      state: 'failed',
      reason: error.replace(/^[a-z_]+\.[a-z_]+: /, ''),
      result: null,
    };
  return {
    state: 'done',
    reason: null,
    result: { text: textOf(result!), data: result!.structuredContent ?? null },
  };
}

/** The chat does not wait for this call any longer; false when it has just ended. */
export async function goesOn(db: Db, job: Prepared): Promise<boolean> {
  try {
    return await withLeaseTx(db, job.lease, async (tx) => {
      const on = await tx
        .update(workItems)
        .set({ payload: sql`${workItems.payload} || '{"goes_on": true}'::jsonb` })
        .where(and(eq(workItems.id, job.lease.workItemId), eq(workItems.status, 'leased')))
        .returning({ id: workItems.id });
      return on.length > 0;
    });
  } catch (e) {
    if (e instanceof LeaseLostError) return false;
    throw e;
  }
}

/** The same for a caller who waits for the result: 502 when the plugin did not succeed. */
async function runNow(db: Db, o: PluginSettings, job: Prepared): Promise<McpToolResult> {
  const out = await runCall(db, o, job);
  if (out.unsure) throw new ApiFailure(502, 'capability.unsure');
  if (out.error !== null) throw new ApiFailure(502, 'capability.failed', { error: out.error });
  return out.result!;
}

const faultNames = (c: Cap, f: ArgsFault) =>
  inputNames(c, [...f.missing, ...f.wrong]).join(tr('rv.log.sep'));

export interface Prepared {
  moduleId: string;
  lease: Lease;
  call: PluginCall;
  work: Work;
  /** the secret settings and the service's token sent with it: never shown back to a model (06 §16.2 D9) */
  secrets: string[];
}

/** What of a prepared call is a secret: the settings the manifest marks secret, and the bearer token. */
function secretsOf(m: ModuleEntity, w: Work): string[] {
  if (w.kind !== 'code') return [];
  const keys = secretFieldsOf(manifestOf(m)).map((f) => f.key);
  return [...keys.map((k) => w.settings[k]), w.reach.token].filter(
    (v): v is string => typeof v === 'string' && v.length > 0,
  );
}

/** A plugin's own interface knows its tools by the names at its service (MCP Apps), and an MCP service's
 *  made-up names are renamed here (custom-plugins toolNames: `list_items` → `list-items`). */
function appTool(at: Target | null, tool: string): string {
  if (!isRemote(at) || !at.spec || at.spec.tools.some((t) => t.name === tool)) return tool;
  return at.spec.tools.find((t) => t.remote === tool)?.name ?? tool;
}

/**
 * The id a click's call goes by, made from the click's number. The same number again is not a second call
 * (docs/10 §13.2): what became of the first is said instead, 'unsure' while nothing says it.
 */
async function firstTime(tx: Tx, of: string[]): Promise<string> {
  const h = sha256(JSON.stringify(of));
  const id = [
    h.slice(0, 8),
    h.slice(8, 12),
    `4${h.slice(13, 16)}`,
    `8${h.slice(17, 20)}`,
    h.slice(20, 32),
  ].join('-');
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cc:plugin_call'), hashtext(${id}))`);
  const [was] = await tx.select().from(workItems).where(eq(workItems.id, id));
  if (!was) return id;
  if (was.status === 'done') throw new ApiFailure(409, 'capability.done_before');
  if (was.status === 'failed' && !(was.payload as CallPayload).unsure)
    throw new ApiFailure(502, 'capability.failed', { error: was.lastError });
  throw new ApiFailure(502, 'capability.unsure');
}

export async function prepare(
  tx: Tx,
  ctx: ActorCtx,
  s: SourceSettings,
  o: PluginSettings,
  userId: string,
  target: { moduleId: string; tool: string },
  source: CallPayload['source'],
  r: {
    ticket_id?: string;
    project_id?: string;
    arguments?: Record<string, unknown>;
    from_app?: boolean;
    chat?: ChatCall;
    via?: Via;
    chain?: Hop[];
    confirm_id?: string;
    /** the click's number: the same one again is the same call */
    key?: string;
  },
): Promise<Prepared> {
  const { projectId, ticket } = await callScope(tx, r);
  const at = (await targetsOf(tx))(target.moduleId);
  const tool = r.from_app ? appTool(at, target.tool) : target.tool;
  const { m, c } = await usable(
    tx,
    target.moduleId,
    tool,
    userId,
    projectId,
    source !== 'craft',
    r.from_app,
  );
  if (!at) throw new ApiFailure(403, 'module.disabled');
  // the plugin's own page has its own words for a field left empty; the plugin checks that one itself
  const fault = r.from_app ? null : argsFault(c.input_schema, r.arguments ?? {});
  if (fault) throw new ApiFailure(400, 'capability.arguments', { names: faultNames(c, fault) });
  const p: CallPayload = {
    module_id: target.moduleId,
    tool,
    arguments: r.arguments ?? {},
    source,
    project_id: projectId,
    ticket_id: ticket?.id ?? null,
    actor_user_id: userId,
    ...(r.chat ? { chat: r.chat } : {}),
    ...(r.via ? { via: r.via } : {}),
    ...(r.chain ? { chain: r.chain } : {}),
    ...(r.confirm_id ? { confirm_id: r.confirm_id } : {}),
  };
  const id =
    r.key && !c.read_only
      ? await firstTime(tx, [ctx.workspaceId, userId, m.moduleId, tool, r.key])
      : undefined;
  const { lease } = await leasedItem(tx, ctx, PLUGIN_CALL, p, leaseSeconds(o), id);
  const work = await workOf(tx, ctx, s, m, c, at, {
    projectId,
    ticketId: ticket?.id ?? null,
    userId,
    arguments: p.arguments,
  });
  return {
    moduleId: target.moduleId,
    lease,
    call: callOf(lease.workItemId, p, ctx.workspaceId, ticket),
    work,
    secrets: secretsOf(m, work),
  };
}

const codeWork = (
  ctx: ActorCtx,
  m: ModuleEntity,
  c: Cap,
  code: RemoteCode,
  reach: McpTarget,
  settings: Record<string, unknown>,
): Work => ({
  kind: 'code',
  code,
  reach,
  settings,
  host: callsBack(m),
  quota: quotaOf(ctx.workspaceId, m),
  reads: c.read_only === true,
  once: c.idempotent === true,
});

/** A person's call made ready: a file's run starts here and now, in their name. */
async function workOf(
  tx: Tx,
  ctx: ActorCtx,
  s: SourceSettings,
  m: ModuleEntity,
  c: Cap,
  at: Target,
  p: {
    projectId: string;
    ticketId: string | null;
    userId: string;
    arguments: Record<string, unknown>;
  },
): Promise<Work> {
  if (at.kind === 'yaml') {
    await startRun(tx, ctx, { moduleId: m.moduleId, spec: at.spec, actor: p.userId, ...p });
    return { kind: 'ready', result: startedText(at.spec) };
  }
  const settings = await settingsFor(tx, s.masterKey, m, p.projectId, p.userId);
  assertFilled(m, settings);
  const reach = await reachFor(
    tx,
    s.masterKey,
    ctx.workspaceId,
    m.moduleId,
    at,
    settings,
    p.userId,
  );
  return codeWork(ctx, m, c, at, reach, settings);
}

const callOf = (
  id: string,
  p: CallPayload,
  workspaceId: string,
  ticket: PluginCall['ticket'],
): PluginCall => ({
  id,
  tool: p.tool,
  arguments: p.arguments,
  source: p.source,
  workspace_id: workspaceId,
  project_id: p.project_id,
  ticket,
  actor: { user_id: p.actor_user_id },
});

export const needPlugins = (o: PluginSettings | undefined) => {
  if (!o) throw new ApiFailure(503, 'capability.unavailable');
  return o;
};

/** A button: the caller runs one tool of a plugin about a ticket or a project. */
export async function callCapability(
  db: Db,
  s: SourceSettings,
  o: PluginSettings | undefined,
  userId: string,
  ws: string,
  moduleId: string,
  tool: string,
  req: CallCapabilityRequest,
  key?: string,
): Promise<McpToolResult> {
  const plugins = needPlugins(o);
  const job = await inWorkspace(db, userId, ws, (tx, ctx) =>
    prepare(tx, ctx, s, plugins, userId, { moduleId, tool }, 'ui', { ...req, key }),
  );
  return runNow(db, plugins, job);
}

// ---------- the global assistant (06 §11.3) ----------

/** A tool the assistant can be offered, as its person may use it. */
export interface AssistantTool {
  id: string;
  m: ModuleEntity;
  c: Cap;
  /** somebody who manages plugins let it run without a confirm card */
  direct: boolean;
  /** reads, changes something, sends a message, deletes */
  kind: PluginToolKind;
  /** the projects the person may use it in */
  projects: { id: string; name: string }[];
}

/** The tools somebody who manages plugins gave the AI colleague, of the plugins that are on for the person. */
export async function toolsGivenToAi(
  tx: Tx,
  userId: string,
): Promise<Omit<AssistantTool, 'projects'>[]> {
  return (await offered(tx, userId)).flatMap(({ m }) => {
    const given = new Map(aiToolsOf(m).map((t) => [t.name, t]));
    return assistantToolsOf(manifestOf(m)).flatMap((c) => {
      const t = given.get(c.name);
      return t && t.mode !== 'off'
        ? [{ id: `${m.moduleId}.${c.name}`, m, c, direct: t.mode === 'direct', kind: t.kind }]
        : [];
    });
  });
}

/** Read again for every question: a plugin switched off is gone from it at once. */
export async function assistantCatalog(tx: Tx, userId: string): Promise<AssistantTool[]> {
  const all = await toolsGivenToAi(tx, userId);
  if (!all.length) return [];
  const seen = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(isNull(projects.deletedAt))
    .orderBy(asc(projects.createdAt));
  const perms = new Map<string, Set<string>>();
  for (const p of seen) perms.set(p.id, await permissionsOf(tx, userId, p.id));
  return all.flatMap((x) => {
    const where = seen.filter((p) => capGate(x.m, x.c, perms.get(p.id)!).allowed);
    return where.length ? [{ ...x, projects: where }] : [];
  });
}

/**
 * A call the assistant makes for its person, in the caller's transaction: their keys are checked
 * again, and the Host API never takes it for the person's own hand (person-only scopes stay shut).
 */
export function prepareAssistantCall(
  tx: Tx,
  ctx: ActorCtx,
  s: SourceSettings,
  o: PluginSettings,
  userId: string,
  target: { moduleId: string; tool: string },
  r: {
    ticket_id?: string;
    project_id?: string;
    arguments?: Record<string, unknown>;
    chat?: ChatCall;
  },
): Promise<Prepared> {
  return prepare(tx, ctx, s, o, userId, target, 'assistant', r);
}

// ---------- craft slots (06 §7.1) ----------

const MANAGE_PLUGINS = 'core:plugins:manage';
const MANAGE_PROJECT = 'core:projects:manage';

const wireMapping = (r: typeof craftMappings.$inferSelect): CraftMapping => ({
  id: r.id,
  slot: r.slot as CraftPluginSlot,
  project_id: r.projectId,
  repo_id: r.repoId,
  env_id: r.envId,
  module_id: r.moduleId,
  tool: r.tool,
});

export function listCraftMappings(db: Db, userId: string, ws: string): Promise<CraftMappingList> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const rows = await tx
      .select()
      .from(craftMappings)
      .where(isNull(craftMappings.deletedAt))
      .orderBy(asc(craftMappings.createdAt));
    return { items: rows.map(wireMapping), next_cursor: null, has_more: false };
  });
}

/** The level a mapping is at must belong together: a repository's environment of a project. */
type AtLevel = Omit<SetCraftMappingRequest, 'capability'>;

async function levelOf(tx: Tx, r: AtLevel) {
  if ((r.repo_id === undefined) !== (r.env_id === undefined))
    throw new ApiFailure(400, 'craft.level_invalid');
  if (r.repo_id && !r.project_id) throw new ApiFailure(400, 'craft.level_invalid');
  if (r.project_id) await projectOf(tx, r.project_id);
  if (r.repo_id) {
    const [repo] = await tx
      .select({ id: repos.id })
      .from(repos)
      .where(and(eq(repos.id, r.repo_id), isNull(repos.deletedAt)));
    const [env] = await tx
      .select({ id: environments.id })
      .from(environments)
      .where(
        and(
          eq(environments.id, r.env_id!),
          eq(environments.projectId, r.project_id!),
          isNull(environments.deletedAt),
        ),
      );
    if (!repo || !env) throw new ApiFailure(400, 'craft.level_invalid');
  }
  return { projectId: r.project_id ?? null, repoId: r.repo_id ?? null, envId: r.env_id ?? null };
}

const sameLevel = (l: { projectId: string | null; repoId: string | null; envId: string | null }) =>
  and(
    isNull(craftMappings.deletedAt),
    l.projectId ? eq(craftMappings.projectId, l.projectId) : isNull(craftMappings.projectId),
    l.repoId ? eq(craftMappings.repoId, l.repoId) : isNull(craftMappings.repoId),
    l.envId ? eq(craftMappings.envId, l.envId) : isNull(craftMappings.envId),
  );

type CraftLevel = Awaited<ReturnType<typeof levelOf>>;
async function mappedAt(tx: Tx, slot: CraftPluginSlot, level: CraftLevel) {
  const [m] = await tx
    .select()
    .from(craftMappings)
    .where(and(eq(craftMappings.slot, slot), sameLevel(level)));
  return m ?? null;
}

/** Which capability a craft slot runs at exactly this level; null: none is set there. */
export async function craftMappingAt(
  tx: Tx,
  slot: CraftPluginSlot,
  req: AtLevel,
): Promise<{ module_id: string; tool: string } | null> {
  const m = await mappedAt(tx, slot, await levelOf(tx, req));
  return m && { module_id: m.moduleId, tool: m.tool };
}

/** Sets (or with capability null takes away) which capability a craft slot runs at one level. */
export async function setCraftMapping(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  slot: CraftPluginSlot,
  req: SetCraftMappingRequest,
): Promise<CraftMapping | null> {
  const level = await levelOf(tx, req);
  const perms = await permissionsOf(tx, userId, level.projectId ?? undefined);
  const key = level.projectId ? MANAGE_PROJECT : MANAGE_PLUGINS;
  if (!gate(perms, key).allowed) throw new ApiFailure(403, 'auth.forbidden', { permission: key });
  if (req.capability) {
    const cap = (await offered(tx, null))
      .find((x) => x.m.moduleId === req.capability!.module_id)
      ?.caps.find((c) => c.name === req.capability!.tool);
    if (!cap) throw new ApiFailure(404, 'capability.not_found');
    if (!(cap.craft ?? []).includes(slot)) throw new ApiFailure(400, 'craft.slot_not_offered');
  }
  const old = await mappedAt(tx, slot, level);
  if (!req.capability) {
    if (old) await updateRow(tx, ctx, craftMappings, old.id, { deletedAt: sql`now()` } as never);
    return null;
  }
  const values = { moduleId: req.capability.module_id, tool: req.capability.tool };
  const row = old
    ? await updateRow(tx, ctx, craftMappings, old.id, values as never)
    : await insertRow(tx, ctx, craftMappings, { slot, ...level, ...values } as never);
  return wireMapping(row as typeof craftMappings.$inferSelect);
}

/** The closest mapping: the repository in its environment, then the project, then the workspace. */
async function mappingFor(
  tx: Tx,
  slot: CraftPluginSlot,
  at: { projectId: string; repoId?: string; envId?: string },
) {
  const rows = await tx
    .select()
    .from(craftMappings)
    .where(and(eq(craftMappings.slot, slot), isNull(craftMappings.deletedAt)));
  const rank = (r: (typeof rows)[number]) =>
    r.repoId
      ? r.projectId === at.projectId && r.repoId === at.repoId && r.envId === at.envId
        ? 3
        : 0
      : r.projectId
        ? r.projectId === at.projectId
          ? 2
          : 0
        : 1;
  return rows.filter((r) => rank(r) > 0).sort((a, b) => rank(b) - rank(a))[0] ?? null;
}

/** `craft <slot>`: runs the capability mapped to it for the caller. */
export async function runCraft(
  db: Db,
  s: SourceSettings,
  o: PluginSettings | undefined,
  userId: string,
  ws: string,
  slot: CraftPluginSlot,
  req: RunCraftRequest,
): Promise<McpToolResult> {
  const plugins = needPlugins(o);
  const job = await inWorkspace(db, userId, ws, async (tx, ctx) => {
    const { projectId } = await callScope(tx, req);
    const mapped = await mappingFor(tx, slot, {
      projectId,
      repoId: req.repo_id,
      envId: req.env_id,
    });
    if (!mapped) throw new ApiFailure(404, 'craft.not_mapped', { slot });
    return prepare(
      tx,
      ctx,
      s,
      plugins,
      userId,
      { moduleId: mapped.moduleId, tool: mapped.tool },
      'craft',
      { ...req, arguments: { ...req.arguments, slot, repo_id: req.repo_id, env_id: req.env_id } },
    );
  });
  return runNow(db, plugins, job);
}

// ---------- the Host API credential ----------

/**
 * The plugin and projects a held lease (an event's delivery or a call) lets a plugin act in. `project`:
 * the one it is about; null for a top-bar view's, which only reads, across every project its viewer
 * sees (`projectIds`, 06 §12.3). `caller`: the person whose own click or command it is, with what they
 * sent; null for events, views, flows and the assistant. `acting`: whose keys what it asks of other
 * plugins goes by (docs/10 §7.5), null for an event; `began`: whose click it all came from, only to be
 * told; `reads`: it is a call that only reads; `chain`: what
 * plugins did up to and with this; `until`: when the credential ends.
 */
export async function accessOfLease(tx: Tx, workItemId: string) {
  const [item] = await tx.select().from(workItems).where(eq(workItems.id, workItemId));
  if (!item) return null;
  if (item.kind === OUTBOX_DELIVER) {
    const x = await eventOfLease(tx, workItemId);
    if (!x) return null;
    const project = x.event.project_id;
    return {
      module: x.module,
      project,
      projectIds: [project],
      caller: null,
      itemId: item.id,
      ticketId: x.event.ticket_id || null,
      acting: null,
      began: x.event.actor.user_id,
      reads: false,
      chain: x.chain,
      until: item.leaseExpiresAt!,
    };
  }
  let moduleId: string;
  let project: string | null;
  let projectIds: string[];
  let caller: { userId: string; arguments: Record<string, unknown> } | null = null;
  let acting: string | null;
  let ticketId: string | null = null;
  /** null: a view */
  let does: { tool: string; args: unknown } | null = null;
  let before: Hop[] = [];
  if (item.kind === PLUGIN_CALL || item.kind === PLUGIN_VIEW) {
    const p = item.payload as { module_id: string; project_id?: string; project_ids?: string[] };
    moduleId = p.module_id;
    project = p.project_id ?? null;
    projectIds = p.project_ids ?? (project ? [project] : []);
    acting = (item.payload as { actor_user_id: string }).actor_user_id;
    if (item.kind === PLUGIN_CALL) {
      const { actor_user_id, arguments: args, source, ...c } = item.payload as CallPayload;
      caller =
        source === 'assistant' || source === 'plugin'
          ? null
          : { userId: actor_user_id, arguments: args };
      does = { tool: c.tool, args };
      ticketId = c.ticket_id;
      before = c.chain ?? [];
    }
  } else if (item.kind === PLUGIN_STEP) {
    const step = item.payload as StepPayload;
    const { run, flow } = await getNodeRunWithFlow(tx, step.node_run_id);
    const node = (flow.plan as Plan).nodes.find((n) => n.key === run.nodeKey);
    moduleId = String(node?.config?.plugin_id ?? '');
    acting = step.confirmed_by ?? (await actorOf(tx, run));
    does = { tool: String(node?.config?.step_id ?? ''), args: node?.config?.arguments ?? {} };
    ticketId = flow.ticketId;
    project = flow.projectId;
    projectIds = [project];
  } else return null;
  const m = (await moduleRows(tx)).find((x) => x.moduleId === moduleId);
  if (!m) return null;
  return {
    module: m,
    project,
    projectIds,
    caller,
    itemId: item.id,
    ticketId,
    acting,
    began: acting,
    reads: does ? capOf(m, does.tool)?.read_only === true : true,
    chain: does ? [...before, hopOf(moduleId, does.tool, does.args, ticketId)] : [],
    until: item.leaseExpiresAt!,
  };
}

// ---------- flow steps and calls cut off (cc-sys) ----------

/** A flow's step runs for its person's keys; with nobody to act for, only a reading tool runs. */
async function stepAllowed(
  tx: Tx,
  moduleId: string,
  tool: string,
  actor: string | null,
  projectId: string,
) {
  if (actor) return usable(tx, moduleId, tool, actor, projectId, false);
  const m = (await moduleRows(tx)).find((x) => x.moduleId === moduleId);
  if (!m) throw new ApiFailure(403, 'module.not_installed');
  if (m.status !== 'enabled') throw new ApiFailure(403, 'module.disabled');
  const c = (manifestOf(m).contributes?.capabilities ?? []).find(
    (x) => isCallable(x) && x.name === tool,
  );
  if (!c) throw new ApiFailure(404, 'capability.not_found');
  if (c.app_only) throw new ApiFailure(403, 'capability.app_only');
  if (c.required_permission) throw new ApiFailure(403, 'capability.no_actor');
  return { m, c };
}

/** Who a flow's step is done for: who opened it, else whoever last moved the flow. */
async function actorOf(tx: Tx, run: typeof nodeRuns.$inferSelect) {
  if (run.actorUserId) return run.actorUserId;
  const [last] = await tx
    .select({ id: nodeRuns.actorUserId })
    .from(nodeRuns)
    .where(
      and(
        eq(nodeRuns.flowInstanceId, run.flowInstanceId),
        sql`${nodeRuns.actorUserId} is not null`,
      ),
    )
    .orderBy(sql`${nodeRuns.createdAt} desc`)
    .limit(1);
  return last?.id ?? null;
}

type StepJob = { call: PluginCall; work: Work } & (
  | { kind: 'call'; secrets: string[] }
  | { kind: 'step'; flowId: string; runId: string; name: string; news: StepPayload }
);
type StepPayload = { flow_instance_id: string; node_run_id: string } & StepNews;

/** What a claimed item runs; null when it ended here (refused, used up, waiting for people). */
async function stepJob(
  tx: Tx,
  ctx: ActorCtx,
  s: SourceSettings,
  o: PluginSettings,
  lease: Lease,
): Promise<StepJob | null> {
  const [item] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
  // a view is drawn while someone waits for it; after a crash nobody does
  if (item!.kind === PLUGIN_VIEW) {
    await completeWork(tx, lease, 'failed', EXECUTOR_LOST);
    return null;
  }
  if (item!.kind === PLUGIN_CALL) return cutOffCall(tx, ctx, s, o, lease, item!);
  const payload = item!.payload as StepPayload;
  const runId = payload.node_run_id;
  const { run, flow } = await getNodeRunWithFlow(tx, runId);
  const node = (flow.plan as Plan).nodes.find((n) => n.key === run.nodeKey);
  const c = (node?.config ?? {}) as { plugin_id?: string; step_id?: string; arguments?: object };
  const moduleId = String(c.plugin_id ?? '');
  const tool = String(c.step_id ?? '');
  const end = async (result: McpToolResult | null, error: string | null) => {
    await finishStep(tx, ctx, lease, flow.id, runId, result, error);
    return null;
  };
  const row = (await moduleRows(tx)).find((x) => x.moduleId === moduleId);
  const name = row ? manifestOf(row).name : moduleId;
  const lost = (cap: Cap | undefined) =>
    cap && !cap.read_only ? WAITING.unsure(name) : EXECUTOR_LOST;
  if (item!.attempts > o.stepAttempts) return end(null, lost(row && capOf(row, tool)));
  if (payload.settled_by)
    return end(
      { content: [{ type: 'text', text: tr('plugin.step.settled', { plugin: name }) }] },
      null,
    );
  if (payload.ended_run) {
    const r = await runEnd(tx, payload.ended_run);
    return end(r.result, r.error);
  }
  if (payload.declined_by) return end(null, 'plugin_refused:custom.declined');
  const actor = payload.confirmed_by ?? (await actorOf(tx, run));
  const [t] = flow.ticketId
    ? await tx.select().from(tickets).where(eq(tickets.id, flow.ticketId))
    : [];
  const ticket = t ? { id: t.id, no: ticketNo(t.seqNo) } : null;
  let args = (c.arguments as Record<string, unknown> | undefined) ?? {};
  try {
    const at = (await targetsOf(tx))(moduleId);
    if (!at) throw new ApiFailure(403, 'module.disabled');
    const { m, c: cap } = await stepAllowed(tx, moduleId, tool, actor, flow.projectId);
    // on again: it may wait for a person now, no longer for the plugin
    if (run.errorRaw === WAITING.off(name)) await parkStep(tx, ctx, runId, null);
    if (at.kind === 'yaml') {
      await startRun(tx, ctx, {
        moduleId,
        spec: at.spec,
        arguments: args,
        projectId: flow.projectId,
        ticketId: t?.id ?? null,
        actor: actor!,
        parent: {
          nodeRunId: runId,
          repoIds: ((flow.plan as Plan).repos ?? []).map((r) => r.id),
        },
      });
      // the step stays open until its run ends
      await completeWork(tx, lease, 'done');
      return null;
    }
    const settings = await settingsFor(tx, s.masterKey, m, flow.projectId, actor);
    const [project] = await tx
      .select({ name: projects.name })
      .from(projects)
      .where(eq(projects.id, flow.projectId));
    args = fillText(args, {
      ticket: ticket?.no ?? '',
      title: t?.title ?? '',
      project: project?.name ?? '',
    }) as Record<string, unknown>;
    const fault = argsFault(cap.input_schema, args);
    if (fault) return end(null, `plugin_args:${faultNames(cap, fault)}`);
    const reach = await reachFor(tx, s.masterKey, ctx.workspaceId, moduleId, at, settings, actor);
    // every plugin the same (06 §12.7 第 4 条): what changes something is asked about first, unless who
    // manages plugins waived it for this tool
    const waived = flowToolsOf(m, at.spec.declared === true).some(
      (x) => x.name === cap.name && x.no_confirm,
    );
    if (!cap.read_only && !payload.confirmed_by && !payload.no_confirm && !waived) {
      await askBeforeCall(tx, ctx, {
        moduleId,
        pluginName: manifestOf(m).name,
        tool,
        title: cap.title ?? cap.name,
        arguments: args,
        nodeRunId: runId,
        projectId: flow.projectId,
        ticket: t ? { id: t.id, title: t.title } : null,
        actor: actor!,
      });
      await completeWork(tx, lease, 'done');
      return null;
    }
    // what a service did before this process went down is not known: run again only what says so
    if (item!.attempts > 1 && !rerunnable(cap)) return end(null, lost(cap));
    if (!cap.read_only && !payload.confirmed_by && !payload.no_confirm) {
      await tx
        .update(workItems)
        .set({ payload: { ...payload, no_confirm: true } })
        .where(eq(workItems.id, item!.id));
      // nobody pressed anything: on record as done for the step's person, without a confirm
      await recordEvent(
        tx,
        { ...ctx, actorUserId: actor, clientSource: 'api' },
        {
          action: 'create',
          entityType: UNASKED_CALL,
          entityId: runId,
          display: `${manifestOf(m).name} · ${cap.title ?? cap.name}`,
          projectId: flow.projectId,
          after: {
            module_id: moduleId,
            version: m.version,
            tool,
            no_confirm: true,
            step: node?.title ?? null,
            ticket_no: ticket?.no ?? null,
          },
        },
      );
    }
    return {
      kind: 'step',
      work: codeWork(ctx, m, cap, at, reach, settings),
      flowId: flow.id,
      runId,
      name,
      news: { ...payload, ...(cap.read_only || payload.confirmed_by ? {} : { no_confirm: true }) },
      call: {
        id: runId,
        tool,
        arguments: args,
        source: 'flow',
        workspace_id: ctx.workspaceId,
        project_id: flow.projectId,
        ticket,
        actor: { user_id: actor },
      },
    };
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
    // turned off or removed: the flow waits here until it is on again (docs/10 §13.6)
    if (GONE.has(e.code)) {
      await completeWork(tx, lease, 'done');
      await parkStep(tx, ctx, run.id, WAITING.off(name));
      return null;
    }
    return end(null, `plugin_refused:${e.code}`);
  }
}

const GONE = new Set(['module.disabled', 'module.not_installed']);
const capOf = (m: ModuleEntity, tool: string) =>
  manifestOf(m).contributes?.capabilities?.find((c) => c.name === tool);

/** A tool run again by itself after its process went down: one that only reads, or says it may be. */
const rerunnable = (c: Cap | undefined) => !!c && (c.read_only === true || c.idempotent === true);

/**
 * A call whose process went down: run again by its id when its tool says it may be (rerunnable);
 * else, and a run, it ends there.
 */
async function cutOffCall(
  tx: Tx,
  ctx: ActorCtx,
  s: SourceSettings,
  o: PluginSettings,
  lease: Lease,
  item: typeof workItems.$inferSelect,
): Promise<StepJob | null> {
  const p = item.payload as CallPayload;
  const at = (await targetsOf(tx))(p.module_id);
  const m = (await moduleRows(tx)).find((x) => x.moduleId === p.module_id);
  const cap = m && capOf(m, p.tool);
  const gone = async (error: string, unsure = false) => {
    await endCall(tx, ctx, lease, { result: null, error, ...(unsure ? { unsure } : {}) }, []);
    return null;
  };
  if (!isRemote(at) || !m || !cap || item.attempts > o.stepAttempts || !rerunnable(cap))
    return gone(EXECUTOR_LOST, !cap?.read_only);
  const [t] = p.ticket_id ? await tx.select().from(tickets).where(eq(tickets.id, p.ticket_id)) : [];
  const settings = await settingsFor(tx, s.masterKey, m, p.project_id, p.actor_user_id);
  let reach: McpTarget;
  try {
    reach = await reachFor(
      tx,
      s.masterKey,
      ctx.workspaceId,
      m.moduleId,
      at,
      settings,
      p.actor_user_id,
    );
  } catch (e) {
    if (!(e instanceof ApiFailure)) throw e;
    // the first time it may have got through
    return gone(`plugin_refused:${e.code}`, !cap.read_only);
  }
  const work = codeWork(ctx, m, cap, at, reach, settings);
  return {
    kind: 'call',
    secrets: secretsOf(m, work),
    call: callOf(item.id, p, ctx.workspaceId, t ? { id: t.id, no: ticketNo(t.seqNo) } : null),
    work,
  };
}

/**
 * A flow's plugin step ended: what it said goes on its node run, then the flow goes on. The AI reads the run's
 * log, so what looks like a password is masked before it is kept (§16.20.1 第 48 条).
 */
async function finishStep(
  tx: Tx,
  ctx: ActorCtx,
  lease: Lease,
  flowId: string,
  runId: string,
  result: McpToolResult | null,
  error: string | null,
) {
  const outcome = error === null ? 'done' : 'failed';
  await updateRow(tx, ctx, nodeRuns, runId, {
    ...(result
      ? {
          structuredOutput: {
            text: maskSecrets(textOf(result)).text.slice(0, 20_000),
            ...(result.structuredContent
              ? { structured: maskSecretsIn(result.structuredContent) }
              : {}),
          },
        }
      : {}),
    // also takes away what it was waiting for meanwhile
    errorRaw: error,
  } as never);
  await completeWork(tx, lease, outcome, error ?? undefined);
  const commands = await pgOrchestrator.signal(tx, ctx, flowId, {
    type: 'node_finished',
    nodeRunId: runId,
    outcome,
  });
  const [flow] = await tx.select().from(flowInstances).where(eq(flowInstances.id, flowId));
  if (flow?.kind === 'round')
    await roundStepFinished(tx, ctx, flowId, runId, outcome, {
      retried: outcome === 'failed' && commands.some((c) => c.type === 'open_node'),
    });
  else if (outcome === 'failed') await stepFailed(tx, ctx, flowId, runId, error!);
}

async function runOne(db: Db, s: SourceSettings, o: PluginSettings, lease: Lease) {
  const job = await withLeaseTx(db, lease, (tx, ctx) => stepJob(tx, ctx, s, o, lease));
  if (!job) return;
  const out = await runWork(o, job.work, job.call, lease);
  await withLeaseTx(db, lease, async (tx, ctx) => {
    if (job.kind === 'call') return endCall(tx, ctx, lease, out, job.secrets);
    const end = (error: string | null) =>
      finishStep(tx, ctx, lease, job.flowId, job.runId, out.result, error);
    if (out.unsure) return end(WAITING.unsure(job.name));
    if (!out.later) return end(out.error);
    const tries = (job.news.tries ?? 0) + 1;
    if (tries >= o.stepAttempts) return end(WAITING.silent(job.name));
    // it could not take it now: the flow waits here and tries again by itself, later each time (docs/10 §13.3)
    await completeWork(tx, lease, 'done');
    await parkStep(tx, ctx, job.runId, WAITING.busy(job.name));
    await enqueueWork(tx, ctx, {
      kind: PLUGIN_STEP,
      singletonKey: `node_run:${job.runId}`,
      payload: { ...job.news, tries },
      runAfter: new Date(Date.now() + o.retrySeconds * 1000 * 2 ** (tries - 1)),
    });
  });
}

/**
 * Takes up to `free` due plugin steps of flows, and calls whose process went down under them, and
 * starts them; returns them running. A step stopped by a person meanwhile loses its lease and ends.
 */
export async function startPluginSteps(
  db: Db,
  s: SourceSettings,
  o: PluginSettings,
  owner: string,
  free: number,
): Promise<Promise<void>[]> {
  if (free <= 0) return [];
  const leases = await claimWork(db, {
    kinds: [PLUGIN_STEP, PLUGIN_CALL, PLUGIN_VIEW],
    limit: free,
    owner,
    leaseSeconds: leaseSeconds(o),
  });
  return leases.map((l) =>
    runOne(db, s, o, l).catch((e: unknown) => {
      if (!(e instanceof LeaseLostError)) throw e;
    }),
  );
}
