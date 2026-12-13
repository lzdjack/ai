// 设置 → 全局 AI (docs/06 §2.4 ai_settings, §2.10 llm_gateway, §5.4): which model the Bot uses, what it
// may do by itself, when it stops for people and the prompt every fix carries. One row per workspace,
// written on the first change; without it everything runs with the recommended defaults.
import crypto from 'node:crypto';
import {
  AI_LIMIT_DEFAULTS,
  AI_STOP_DEFAULTS,
  grants,
  type AiSettingsView,
  type AiTryResult,
  type CredentialEnvelope,
  type RunnerHost,
  type SetAiGatewayRequest,
  type UpdateAiSettingsRequest,
} from '@cloudcraft/core-protocol';
import { sealToRunner } from '@cloudcraft/core-protocol/envelope';
import { and, desc, eq } from 'drizzle-orm';
import type { ActorCtx, Db, Orm, Tx } from '../db/client.ts';
import { events } from '../db/events.ts';
import { aiSettings, secretItems, users } from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import { aiUsageToday } from '../repo/ai-repo.ts';
import { listRunnerRows } from '../repo/runner-repo.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace, permissionsOf } from './iam-service.ts';
import type { ModelGateway, ModelProxy, ModelProxyInfo } from './model-proxy.ts';

const MANAGE = 'core:workspace:manage';
const CHANGES_SHOWN = 5;

export const canEdit = async (tx: Tx, userId: string) =>
  grants(await permissionsOf(tx, userId), MANAGE);

export async function need(tx: Tx, userId: string) {
  if (!(await canEdit(tx, userId)))
    throw new ApiFailure(403, 'auth.forbidden', { permission: MANAGE });
}

async function rowOf(tx: Tx | Orm) {
  const [r] = await tx
    .select({ s: aiSettings, secret: secretItems })
    .from(aiSettings)
    .leftJoin(secretItems, eq(secretItems.id, aiSettings.secretId));
  return r ?? null;
}

/** The row to change; the first change of a workspace makes it, and then always moves it to rev 1+. */
async function rowToChange(tx: Tx, ctx: ActorCtx) {
  const r = await rowOf(tx);
  if (r) return r;
  return { s: await insertRow(tx, ctx, aiSettings, {}), secret: null };
}

const own = (r: Awaited<ReturnType<typeof rowOf>>): ModelGateway | null =>
  r?.s.model && r.secret?.ciphertext
    ? { envelope: JSON.parse(r.secret.ciphertext) as CredentialEnvelope, model: r.s.model }
    : null;

/** The workspace's own model for one AI step, as the executor passes it on; null: the server's. */
export const gatewayOf = async (tx: Tx | Orm): Promise<ModelGateway | null> => own(await rowOf(tx));

/**
 * The workspace's own gateway and the model it names for the second look at deliveries (06 §5.7 item 6;
 * undefined: the server's choice, '': none).
 */
export async function aiModels(tx: Tx): Promise<{ gateway: ModelGateway | null; review?: string }> {
  const r = await rowOf(tx);
  const review = r?.s.limits?.review_model;
  return { gateway: own(r), ...(review === undefined ? {} : { review: review.trim() }) };
}

/** What a round's AI steps carry from these settings; frozen when the round starts. */
export async function aiStepConfig(tx: Tx): Promise<Record<string, unknown>> {
  const r = await rowOf(tx);
  if (!r) return {};
  const { timeout_minutes, max_turns, max_requests, max_tokens } = {
    ...AI_LIMIT_DEFAULTS,
    ...r.s.limits,
  };
  // not auto_retry: the server retries (autoRetryLimit), the engine runs a step once
  const limits = { timeout_minutes, max_turns, max_requests, max_tokens };
  const rules = r.s.stopRules ?? AI_STOP_DEFAULTS;
  const prompt = r.s.prompt.trim();
  const files = rules.find((x) => x.kind === 'files');
  const same = rules.find((x) => x.kind === 'same_error');
  const when = rules.flatMap((x) => (x.kind === 'text' ? [x.text] : []));
  return {
    limits: {
      ...limits,
      // without the rule the engine's own breaker still has to end a stuck run (06 §5.4)
      max_consecutive_tool_errors: same?.count ?? 10,
    },
    ...(prompt ? { shared_prompt: prompt } : {}),
    ...(r.s.browserRepro ? {} : { browser_repro: false }),
    ...(files || when.length
      ? { stop: { ...(files ? { max_files: files.count } : {}), ...(when.length ? { when } : {}) } }
      : {}),
  };
}

/** The main model: the workspace's own, else the server's (what tickets no route matches use). */
export async function mainModel(tx: Tx, info: ModelProxyInfo | null): Promise<string | null> {
  return (await gatewayOf(tx))?.model ?? info?.model ?? null;
}

/** How many days an eval score counts for 按单选模型 and for making a Skill always on. */
export const scoreDays = async (tx: Tx): Promise<number> =>
  (await rowOf(tx))?.s.limits?.score_days ?? AI_LIMIT_DEFAULTS.score_days!;

/** How often a round's steps are run again by themselves; frozen when the round starts. */
export const autoRetryLimit = async (tx: Tx): Promise<number> =>
  (await rowOf(tx))?.s.limits?.auto_retry ?? AI_LIMIT_DEFAULTS.auto_retry;

/** Past how many plugin tools the AI gets a tool search instead of all of them (06 §12.6 item 5). */
export const toolSearchAfter = async (tx: Tx): Promise<number> =>
  (await rowOf(tx))?.s.limits?.tool_search_after ?? AI_LIMIT_DEFAULTS.tool_search_after!;

export const infoOf = (proxy: ModelProxy | undefined): Promise<ModelProxyInfo | null> =>
  proxy ? proxy.info().catch(() => null) : Promise.resolve(null);

function gatewayView(
  r: Awaited<ReturnType<typeof rowOf>>,
  info: ModelProxyInfo | null,
): AiSettingsView['gateway'] {
  if (own(r))
    return {
      source: 'own',
      api: r!.s.api,
      model: r!.s.model,
      base_url: r!.s.baseUrl,
      key_hint: r!.secret!.hint ? `•••• ${r!.secret!.hint}` : '••••',
    };
  return {
    source: info?.model ? 'server' : 'none',
    api: info?.api ?? null,
    model: info?.model ?? null,
    base_url: null,
    key_hint: null,
  };
}

async function view(tx: Tx, userId: string, info: ModelProxyInfo | null): Promise<AiSettingsView> {
  const r = await rowOf(tx);
  const [me] = await tx.select({ tz: users.timezone }).from(users).where(eq(users.id, userId));
  const online = (await listRunnerRows(tx)).filter(
    (x) => x.online && x.status === 'online' && x.runner_roles.includes('bot'),
  );
  const engines = new Map<string, AiSettingsView['engines'][number]>();
  for (const x of online) {
    const e = (x.host as RunnerHost | null)?.engine;
    if (!e) continue;
    const key = `${e.id}@${e.version}`;
    engines.set(key, { ...e, runners: (engines.get(key)?.runners ?? 0) + 1 });
  }
  const u = await aiUsageToday(tx, me?.tz ?? 'Asia/Shanghai');
  const changes = r
    ? await tx
        .select({
          id: events.id,
          at: events.createdAt,
          name: users.displayName,
          f: events.changedFields,
        })
        .from(events)
        .leftJoin(users, eq(users.id, events.actorUserId))
        .where(and(eq(events.entityType, 'ai_settings'), eq(events.entityId, r.s.id)))
        .orderBy(desc(events.createdAt))
        .limit(CHANGES_SHOWN + 1)
    : [];
  return {
    rev: r?.s.rev ?? 0,
    can_edit: await canEdit(tx, userId),
    proxy_online: !!info,
    gateway: gatewayView(r, info),
    server_default: !!info?.model,
    last_try: r?.s.lastTry ?? null,
    engines: [...engines.values()],
    prompt: r?.s.prompt ?? '',
    browser_repro: r?.s.browserRepro ?? true,
    stop_rules: r?.s.stopRules ?? AI_STOP_DEFAULTS,
    limits: { ...AI_LIMIT_DEFAULTS, ...r?.s.limits },
    stats: {
      runners_online: online.length,
      requests: u.requests,
      failed: u.failed,
      avg_ms: u.timed ? Math.round(u.ms / u.timed) : null,
    },
    changes: changes
      .filter((c) => c.f?.length)
      .slice(0, CHANGES_SHOWN)
      .map((c) => ({
        id: c.id,
        actor: c.name,
        at: c.at.toISOString(),
        fields: c.f ?? [],
      })),
  };
}

export async function getAiSettings(
  db: Db,
  proxy: ModelProxy | undefined,
  userId: string,
  ws: string,
): Promise<AiSettingsView> {
  const info = await infoOf(proxy);
  return inWorkspace(db, userId, ws, (tx) => view(tx, userId, info));
}

export async function updateAiSettings(
  db: Db,
  proxy: ModelProxy | undefined,
  userId: string,
  ws: string,
  req: UpdateAiSettingsRequest,
): Promise<AiSettingsView> {
  for (const kind of ['same_error', 'files'] as const)
    if ((req.stop_rules ?? []).filter((x) => x.kind === kind).length > 1)
      throw new ApiFailure(400, 'ai.stop_rule_twice');
  const info = await infoOf(proxy);
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    const { s } = await rowToChange(tx, ctx);
    await updateRow(
      tx,
      ctx,
      aiSettings,
      s.id,
      {
        ...(req.prompt !== undefined ? { prompt: req.prompt.trim() } : {}),
        ...(req.browser_repro !== undefined ? { browserRepro: req.browser_repro } : {}),
        ...(req.stop_rules ? { stopRules: req.stop_rules } : {}),
        ...(req.limits ? { limits: { ...AI_LIMIT_DEFAULTS, ...s.limits, ...req.limits } } : {}),
      },
      { expectedRev: req.rev },
    );
    return view(tx, userId, info);
  });
}

/**
 * The workspace's own model. Address, protocol and API key are sealed together to the proxy's key, so
 * the key cannot be pointed at another address by someone who does not know it: changing either needs
 * the key again; the model's name alone does not.
 */
export async function setAiGateway(
  db: Db,
  proxy: ModelProxy | undefined,
  userId: string,
  ws: string,
  req: SetAiGatewayRequest,
): Promise<AiSettingsView> {
  const info = await infoOf(proxy);
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    const { s, secret } = await rowToChange(tx, ctx);
    const g = req.gateway;
    const drop = () =>
      updateRow(
        tx,
        ctx,
        secretItems,
        secret!.id,
        { ciphertext: null, wrappedDek: null, rotationState: 'revoked_purged' } as never,
        { revertMode: 'non_revertible' },
      );
    if (!g) {
      if (!info?.model) throw new ApiFailure(409, 'ai.no_server_model');
      await updateRow(
        tx,
        ctx,
        aiSettings,
        s.id,
        { api: null, baseUrl: null, model: null, secretId: null },
        { expectedRev: req.rev },
      );
      await tx.update(aiSettings).set({ lastTry: null }).where(eq(aiSettings.id, s.id));
      if (secret) await drop();
      return view(tx, userId, info);
    }
    const baseUrl = g.base_url.trim().replace(/\/+$/, '');
    const model = g.model.trim();
    if (!model) throw new ApiFailure(400, 'ai.model_required');
    const key = g.api_key?.trim();
    if (!key) {
      if (!secret?.ciphertext || s.baseUrl !== baseUrl || s.api !== g.api)
        throw new ApiFailure(400, 'ai.key_required');
      await updateRow(tx, ctx, aiSettings, s.id, { model }, { expectedRev: req.rev });
    } else {
      if (!info) throw new ApiFailure(503, 'ai.proxy_offline');
      const secretId = crypto.randomUUID();
      const envelope = sealToRunner(info.key.public_key, info.key.fingerprint, secretId, {
        api: g.api,
        base_url: baseUrl,
        api_key: key,
      });
      await insertRow(tx, ctx, secretItems, {
        id: secretId,
        credentialClass: 'llm_gateway',
        ciphertext: JSON.stringify(envelope),
        hint: key.length >= 8 ? key.slice(-4) : '',
      });
      await updateRow(
        tx,
        ctx,
        aiSettings,
        s.id,
        { api: g.api, baseUrl, model, secretId },
        { expectedRev: req.rev },
      );
      if (secret) await drop();
    }
    await tx.update(aiSettings).set({ lastTry: null }).where(eq(aiSettings.id, s.id));
    return view(tx, userId, info);
  });
}

/** 再试一下: one short request to the model in use; the answer is kept for everyone to see. */
export async function tryAiGateway(
  db: Db,
  proxy: ModelProxy | undefined,
  userId: string,
  ws: string,
): Promise<AiTryResult> {
  const gateway = await inWorkspace(db, userId, ws, async (tx) => {
    await need(tx, userId);
    return gatewayOf(tx);
  });
  if (!proxy) throw new ApiFailure(503, 'ai.proxy_offline');
  let r;
  try {
    r = await proxy.try(gateway ?? undefined);
  } catch {
    throw new ApiFailure(503, 'ai.proxy_offline');
  }
  const result: AiTryResult = { ...r, at: new Date().toISOString() };
  await inWorkspace(db, userId, ws, async (tx, ctx) => {
    const { s } = await rowToChange(tx, ctx);
    // a check, not a change of the settings: no revision, no record
    await tx.update(aiSettings).set({ lastTry: result }).where(eq(aiSettings.id, s.id));
  });
  return result;
}
