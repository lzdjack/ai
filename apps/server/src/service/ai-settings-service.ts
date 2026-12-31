// 设置 → 全局 AI (docs/06 §2.4 ai_settings, §2.10 llm_gateway, §5.4): which model the Bot uses, what it
// may do by itself, how long one fix may run and the prompt every fix carries (when to stop for people, too). One row per workspace,
// written on the first change; without it everything runs with the recommended defaults.
import crypto from 'node:crypto';
import {
  AI_LIMIT_DEFAULTS,
  grants,
  type AiLimits,
  type AiSettingsView,
  type AiTryResult,
  type CredentialEnvelope,
  type SetAiBackupRequest,
  type SetAiGatewayRequest,
  type SetAiVisionRequest,
  type UpdateAiSettingsRequest,
} from '@cloudcraft/core-protocol';
import { sealToRunner } from '@cloudcraft/core-protocol/envelope';
import { and, desc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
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

const backupSecret = alias(secretItems, 'backup_secret');
async function rowOf(tx: Tx | Orm) {
  const [r] = await tx
    .select({ s: aiSettings, secret: secretItems, backupSecret })
    .from(aiSettings)
    .leftJoin(secretItems, eq(secretItems.id, aiSettings.secretId))
    .leftJoin(backupSecret, eq(backupSecret.id, aiSettings.backupSecretId));
  return r ?? null;
}
type Row = Awaited<ReturnType<typeof rowOf>>;

/** The row to change; the first change of a workspace makes it, and then always moves it to rev 1+. */
export async function rowToChange(tx: Tx, ctx: ActorCtx) {
  const r = await rowOf(tx);
  if (r) return r;
  return { s: await insertRow(tx, ctx, aiSettings, {}), secret: null, backupSecret: null };
}

const own = (r: Row): ModelGateway | null =>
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

/**
 * What a round's AI steps carry from these settings; frozen when the round starts. The task doing the
 * step is stopped and the step handed to people once one of the limits is reached (ai-node-service.ts).
 */
export async function aiStepConfig(tx: Tx): Promise<Record<string, unknown>> {
  const r = await rowOf(tx);
  // not auto_retry: the server retries (autoRetryLimit)
  const { timeout_minutes, max_requests } = { ...AI_LIMIT_DEFAULTS, ...r?.s.limits };
  const prompt = r?.s.prompt.trim();
  return {
    limits: { timeout_minutes, max_requests },
    ...(prompt ? { shared_prompt: prompt } : {}),
    ...(!r || r.s.browserRepro ? {} : { browser_repro: false }),
  };
}

/** 从打回里自己学开着没有（06 §16.20.1 第 26 条）；没改过设置的空间是开着的 */
export const learnsFromFeedback = async (tx: Tx): Promise<boolean> =>
  (await rowOf(tx))?.s.learnFromFeedback ?? true;

/** 同一个问题合到一起修（06 §16.22 第 34 条）；关了只是不再自动合，已经合的不动，人仍然能手动合 */
export const joinsSame = async (tx: Tx): Promise<boolean> => (await rowOf(tx))?.s.joinSame ?? true;

/** Where the models in use are: protocol and address; null: no model at all. */
function placeOf(r: Row, info: ModelProxyInfo | null) {
  if (own(r)) return { api: r!.s.api ?? '', address: r!.s.baseUrl ?? '' };
  return info?.model ? { api: info.api ?? '', address: `server:${info.address ?? ''}` } : null;
}
type Place = ReturnType<typeof placeOf>;
const samePlace = (a: Place, b: Place) => a?.api === b?.api && a?.address === b?.address;

const seeing = (r: Row, place: Place) =>
  (r?.s.visionModels ?? []).filter((v) => samePlace(v, place)).map((v) => v.model);
/** Models that passed the picture test where the models in use are now (06 §17.1 第 17 条). */
export async function visionModels(tx: Tx | Orm, info: ModelProxyInfo | null): Promise<string[]> {
  const r = await rowOf(tx);
  return seeing(r, placeOf(r, info));
}

/** 问哪个模型、怎么问到它 */
export interface ModelPick {
  /** 空间自己的网关；空的是服务器自带的那家 */
  gateway: ModelGateway | null;
  model: string | null;
  images: boolean;
  backup: boolean;
  /** 在哪一家：接口格式和地址 */
  place: string;
}
export interface ModelChoice {
  /** 按顺序用：前一个一直不行才用后一个；主力模型现在没有回答的，备用的在前 */
  picks: ModelPick[];
  /** 整理旧对话用的，不用先考；空的是没设 */
  fast: ModelPick | null;
}

/** 备用模型在哪家：另填了地址的是那一家，没填的和主力模型同一家 */
const backupPlace = (r: Row, info: ModelProxyInfo | null): Place =>
  r?.s.backupBaseUrl ? { api: r.s.backupApi ?? '', address: r.s.backupBaseUrl } : placeOf(r, info);

const placeText = (p: Place) => (p ? `${p.api} ${p.address}` : '');

function backupPick(r: Row, info: ModelProxyInfo | null): ModelPick | null {
  const model = r?.s.backupModel;
  if (!model) return null;
  const sealed = r.backupSecret?.ciphertext;
  if (r.s.backupBaseUrl && !sealed) return null;
  const main = own(r);
  return {
    gateway: r.s.backupBaseUrl
      ? { envelope: JSON.parse(sealed!) as CredentialEnvelope, model }
      : main && { ...main, model },
    model,
    images: seeing(r, backupPlace(r, info)).includes(model),
    backup: true,
    place: placeText(backupPlace(r, info)),
  };
}

/** 这一句话用哪些模型（docs/10 §13.5）；`model` 是工作流按单子选的那个，在主力模型那家 */
export async function modelChoice(
  tx: Tx | Orm,
  info: ModelProxyInfo | null,
  model?: string | null,
): Promise<ModelChoice> {
  const r = await rowOf(tx);
  const gateway = own(r);
  const sees = seeing(r, placeOf(r, info));
  const at = (name: string | null): ModelPick => ({
    gateway: gateway && name ? { ...gateway, model: name } : gateway,
    model: name,
    images: !!name && sees.includes(name),
    backup: false,
    place: placeText(placeOf(r, info)),
  });
  const main = at(model ?? gateway?.model ?? info?.model ?? null);
  const backup = backupPick(r, info);
  const same = backup?.model === main.model && !r?.s.backupBaseUrl;
  const down = r?.s.downModels?.some((d) => d.model === main.model);
  return {
    picks: !backup || same ? [main] : down ? [backup, main] : [main, backup],
    fast: r?.s.fastModel ? at(r.s.fastModel) : null,
  };
}

/** 这个模型考过、及格了没有（docs/10 §11.6）；考的时候记下协议、地址和名字，三样都对上才算 */
const examined = (r: Row, model: string, place: Place): boolean =>
  !!r?.s.examinedModels?.some(
    (x) => x.model === model && (place ? samePlace(x, place) : x.address.startsWith('server:')),
  );
const backupExamined = (r: Row): boolean =>
  !!r?.s.backupModel && examined(r, r.s.backupModel, backupPlace(r, null));
/** 设了备用模型、又没考过：它要改东西都先问人 */
export async function backupUnexamined(tx: Tx | Orm): Promise<boolean> {
  const r = await rowOf(tx);
  return !!r?.s.backupModel && !backupExamined(r);
}

/** 自动审查用的快的模型；空的是没设，或者没考过：审查决定一件事要不要先问人，没考过的不用 */
export async function fastReviewer(tx: Tx | Orm): Promise<string | null> {
  const r = await rowOf(tx);
  const model = r?.s.fastModel;
  return model && examined(r, model, placeOf(r, null)) ? model : null;
}

/** 主力模型一直没有回答：记下来，以后的话先用备用的，每分钟试一次它（model-health-service.ts） */
export async function modelWentDown(tx: Tx | Orm, model: string): Promise<boolean> {
  const [r] = await tx
    .select({ id: aiSettings.id, down: aiSettings.downModels })
    .from(aiSettings)
    .for('update');
  if (!r || r.down?.some((d) => d.model === model)) return false;
  const now = new Date().toISOString();
  await tx
    .update(aiSettings)
    .set({ downModels: [...(r.down ?? []), { model, since: now, tried_at: now }] })
    .where(eq(aiSettings.id, r.id));
  return true;
}

/** 现在没有回答的模型，和怎么试它们 */
export async function downModels(tx: Tx | Orm) {
  const r = await rowOf(tx);
  const gateway = own(r);
  return (r?.s.downModels ?? []).map(({ model }) => ({
    model,
    route: gateway ? { gateway: { ...gateway, model } } : { model },
  }));
}

/** 试过一遍：好了的拿掉。返回还有没有没好的 */
export async function modelsTried(tx: Tx | Orm, back: ReadonlySet<string>): Promise<boolean> {
  const [r] = await tx
    .select({ id: aiSettings.id, down: aiSettings.downModels })
    .from(aiSettings)
    .for('update');
  const at = new Date().toISOString();
  const left = (r?.down ?? [])
    .filter((d) => !back.has(d.model))
    .map((d) => ({ ...d, tried_at: at }));
  if (r)
    await tx
      .update(aiSettings)
      .set({ downModels: left.length ? left : null })
      .where(eq(aiSettings.id, r.id));
  return left.length > 0;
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

export const infoOf = (proxy: ModelProxy | undefined): Promise<ModelProxyInfo | null> =>
  proxy ? proxy.info().catch(() => null) : Promise.resolve(null);

function gatewayView(r: Row, info: ModelProxyInfo | null): AiSettingsView['gateway'] {
  if (own(r))
    return {
      source: 'own',
      api: r!.s.api,
      model: r!.s.model,
      base_url: r!.s.baseUrl,
      key_hint: keyHint(r!.secret),
    };
  return {
    source: info?.model ? 'server' : 'none',
    api: info?.api ?? null,
    model: info?.model ?? null,
    base_url: null,
    key_hint: null,
  };
}

const keyHint = (s: { hint: string | null } | null) => (s?.hint ? `•••• ${s.hint}` : '••••');

function backupView(r: Row): AiSettingsView['backup'] {
  if (!r?.s.backupModel) return null;
  const elsewhere = !!r.s.backupBaseUrl;
  return {
    model: r.s.backupModel,
    api: r.s.backupApi,
    base_url: r.s.backupBaseUrl,
    key_hint: elsewhere ? keyHint(r.backupSecret) : null,
    examined: backupExamined(r),
  };
}

/** 主力模型没有回答、正在用备用的：从什么时候起 */
function mainDownSince(r: Row, info: ModelProxyInfo | null): string | null {
  const main = own(r)?.model ?? info?.model;
  return (r?.s.backupModel && r.s.downModels?.find((d) => d.model === main)?.since) || null;
}

async function view(tx: Tx, userId: string, info: ModelProxyInfo | null): Promise<AiSettingsView> {
  const r = await rowOf(tx);
  const [me] = await tx.select({ tz: users.timezone }).from(users).where(eq(users.id, userId));
  const online = (await listRunnerRows(tx)).filter(
    (x) => x.online && x.status === 'online' && x.runner_roles.includes('bot'),
  );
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
    vision_models: seeing(r, placeOf(r, info)),
    fast_model: r?.s.fastModel ?? null,
    backup: backupView(r),
    main_down_since: mainDownSince(r, info),
    prompt: r?.s.prompt ?? '',
    browser_repro: r?.s.browserRepro ?? true,
    learn_from_feedback: r?.s.learnFromFeedback ?? true,
    join_same: r?.s.joinSame ?? true,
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

/** 现在用的说明、开关和上限；没改过的空间是默认的 */
export async function aiSettingsNow(tx: Tx) {
  const s = (await rowOf(tx))?.s;
  return {
    prompt: s?.prompt ?? '',
    browser_repro: s?.browserRepro ?? true,
    learn_from_feedback: s?.learnFromFeedback ?? true,
    join_same: s?.joinSame ?? true,
    fast_model: s?.fastModel ?? '',
    limits: { ...AI_LIMIT_DEFAULTS, ...s?.limits },
  };
}

/** 只改给了的几项 */
export type AiSettingsChange = Omit<UpdateAiSettingsRequest, 'rev' | 'limits'> & {
  rev?: number;
  limits?: Partial<AiLimits>;
};

export async function updateAiSettings(
  tx: Tx,
  ctx: ActorCtx,
  req: AiSettingsChange,
): Promise<void> {
  const { s } = await rowToChange(tx, ctx);
  await updateRow(
    tx,
    ctx,
    aiSettings,
    s.id,
    {
      ...(req.prompt !== undefined ? { prompt: req.prompt.trim() } : {}),
      ...(req.browser_repro !== undefined ? { browserRepro: req.browser_repro } : {}),
      ...(req.join_same !== undefined ? { joinSame: req.join_same } : {}),
      ...(req.learn_from_feedback !== undefined
        ? { learnFromFeedback: req.learn_from_feedback }
        : {}),
      ...(req.fast_model !== undefined ? { fastModel: req.fast_model.trim() || null } : {}),
      ...(req.limits ? { limits: { ...AI_LIMIT_DEFAULTS, ...s.limits, ...req.limits } } : {}),
    },
    { expectedRev: req.rev, merge: true },
  );
}

type Gateway = NonNullable<SetAiGatewayRequest['gateway']>;
// at another address or in another protocol every model is tested again before it sees screenshots; the fast
// model and a backup of the same address were names over there
const moved = (s: { backupBaseUrl: string | null }) => ({
  visionModels: null,
  fastModel: null,
  ...(s.backupBaseUrl ? {} : { backupModel: null }),
});

/** What the settings held is destroyed, and what the last try said goes with the model it was about. */
async function forgetGateway(
  tx: Tx,
  ctx: ActorCtx,
  { s, secret }: Awaited<ReturnType<typeof rowToChange>>,
  replaced: boolean,
) {
  await tx
    .update(aiSettings)
    .set({ lastTry: null, downModels: null })
    .where(eq(aiSettings.id, s.id));
  if (secret && replaced) await purge(tx, ctx, secret.id);
}
const purge = (tx: Tx, ctx: ActorCtx, secretId: string) =>
  updateRow(
    tx,
    ctx,
    secretItems,
    secretId,
    { ciphertext: null, wrappedDek: null, rotationState: 'revoked_purged' } as never,
    { revertMode: 'non_revertible' },
  );

/** Address, protocol and API key sealed together to the proxy's key. */
async function sealKey(
  tx: Tx,
  ctx: ActorCtx,
  info: ModelProxyInfo | null,
  { api, baseUrl, key }: { api: string; baseUrl: string; key: string },
): Promise<string> {
  if (!info) throw new ApiFailure(503, 'ai.proxy_offline');
  const id = crypto.randomUUID();
  const envelope = sealToRunner(info.key.public_key, info.key.fingerprint, id, {
    api,
    base_url: baseUrl,
    api_key: key,
  });
  await insertRow(tx, ctx, secretItems, {
    id,
    credentialClass: 'llm_gateway',
    ciphertext: JSON.stringify(envelope),
    hint: key.length >= 8 ? key.slice(-4) : '',
  });
  return id;
}
const plainUrl = (url: string) => url.trim().replace(/\/+$/, '');

type Backup = NonNullable<SetAiBackupRequest['backup']>;

/** 备用模型：同一家的只记名字；另一家的地址、协议和密钥封在一起，换了其中一样都要重新填密钥 */
export async function setAiBackup(
  tx: Tx,
  ctx: ActorCtx,
  info: ModelProxyInfo | null,
  b: Backup | null,
  rev?: number,
): Promise<void> {
  const { s, backupSecret: old } = await rowToChange(tx, ctx);
  const model = b?.model.trim() || null;
  if (b && !model) throw new ApiFailure(400, 'ai.model_required');
  const baseUrl = b?.base_url ? plainUrl(b.base_url) : null;
  const api = b?.api ?? null;
  if (!baseUrl !== !api) throw new ApiFailure(400, 'ai.service_incomplete');
  const key = b?.api_key?.trim();
  const kept =
    !!baseUrl && !key && !!old?.ciphertext && s.backupBaseUrl === baseUrl && s.backupApi === api;
  if (baseUrl && !key && !kept) throw new ApiFailure(400, 'ai.key_required');
  const secretId = !baseUrl
    ? null
    : kept
      ? old!.id
      : await sealKey(tx, ctx, info, { api: api!, baseUrl, key: key! });
  await updateRow(
    tx,
    ctx,
    aiSettings,
    s.id,
    { backupModel: model, backupApi: api, backupBaseUrl: baseUrl, backupSecretId: secretId },
    { expectedRev: rev },
  );
  if (old?.ciphertext && old.id !== secretId) await purge(tx, ctx, old.id);
}

/** 现在的备用模型；空的是没有 */
export async function backupNow(tx: Tx) {
  const s = (await rowOf(tx))?.s;
  return s?.backupModel
    ? { model: s.backupModel, api: s.backupApi, base_url: s.backupBaseUrl }
    : null;
}

/** Back to the model this server was set up with. */
export async function useServerModel(
  tx: Tx,
  ctx: ActorCtx,
  info: ModelProxyInfo | null,
  rev?: number,
) {
  if (!info?.model) throw new ApiFailure(409, 'ai.no_server_model');
  const now = await rowToChange(tx, ctx);
  await updateRow(
    tx,
    ctx,
    aiSettings,
    now.s.id,
    { api: null, baseUrl: null, model: null, secretId: null, ...(now.secret && moved(now.s)) },
    { expectedRev: rev },
  );
  await forgetGateway(tx, ctx, now, true);
}

/**
 * The workspace's own model. Address, protocol and API key are sealed together to the proxy's key, so
 * the key cannot be pointed at another address by someone who does not know it: changing either needs
 * the key again; the model's name alone does not.
 */
export async function setAiGateway(
  tx: Tx,
  ctx: ActorCtx,
  info: ModelProxyInfo | null,
  g: Gateway,
  rev?: number,
): Promise<void> {
  const now = await rowToChange(tx, ctx);
  const { s, secret } = now;
  const baseUrl = plainUrl(g.base_url);
  const model = g.model.trim();
  if (!model) throw new ApiFailure(400, 'ai.model_required');
  const key = g.api_key?.trim();
  if (!key) {
    if (!secret?.ciphertext || s.baseUrl !== baseUrl || s.api !== g.api)
      throw new ApiFailure(400, 'ai.key_required');
    await updateRow(tx, ctx, aiSettings, s.id, { model }, { expectedRev: rev });
    return forgetGateway(tx, ctx, now, false);
  }
  const secretId = await sealKey(tx, ctx, info, { api: g.api, baseUrl, key });
  await updateRow(
    tx,
    ctx,
    aiSettings,
    s.id,
    {
      api: g.api,
      baseUrl,
      model,
      secretId,
      ...((s.api !== g.api || s.baseUrl !== baseUrl) && moved(s)),
    },
    { expectedRev: rev },
  );
  await forgetGateway(tx, ctx, now, true);
}

/** Which model service is in use; null: the server's own. */
export async function gatewayNow(tx: Tx) {
  const r = await rowOf(tx);
  return own(r) ? { api: r!.s.api!, base_url: r!.s.baseUrl!, model: r!.s.model! } : null;
}

type Who = { userId: string; ws: string };

/** 现在用的模型的名字；用服务器默认的是 null */
export const modelNow = async (tx: Tx) => (await gatewayOf(tx))?.model ?? null;

/** 再试一下: one short request to the model in use. */
export async function triedModel(
  db: Db,
  proxy: ModelProxy | undefined,
  { userId, ws }: Who,
): Promise<AiTryResult> {
  const gateway = await inWorkspace(db, userId, ws, gatewayOf);
  if (!proxy) throw new ApiFailure(503, 'ai.proxy_offline');
  const r = await proxy.try(gateway ? { gateway } : {}).catch(() => {
    throw new ApiFailure(503, 'ai.proxy_offline');
  });
  return { ...r, at: new Date().toISOString() };
}

/** The answer is kept for everyone to see: a check, not a change of the settings — no revision, no record. */
export async function keepTry(tx: Tx, ctx: ActorCtx, lastTry: AiTryResult) {
  const { s } = await rowToChange(tx, ctx);
  await tx.update(aiSettings).set({ lastTry }).where(eq(aiSettings.id, s.id));
}

/** 能看截图的模型，照现在用的这个服务算 */
export async function visionNow(tx: Tx): Promise<string[]> {
  const r = await rowOf(tx);
  const place = placeOf(r, null);
  return (r?.s.visionModels ?? [])
    .filter((v) => (place ? samePlace(v, place) : v.address.startsWith('server:')))
    .map((v) => v.model);
}

/** 看截图: turned on only once the model read a small picture right; asked outside any transaction. */
export async function triedVision(
  db: Db,
  proxy: ModelProxy | undefined,
  { userId, ws }: Who,
  { model: said, on }: SetAiVisionRequest,
) {
  const model = said.trim();
  if (!model) throw new ApiFailure(400, 'ai.model_required');
  const info = await infoOf(proxy);
  if (!proxy || !info) throw new ApiFailure(503, 'ai.proxy_offline');
  const { gateway, place } = await inWorkspace(db, userId, ws, async (tx) => {
    const r = await rowOf(tx);
    return { gateway: own(r), place: placeOf(r, info) };
  });
  if (!place) throw new ApiFailure(409, 'ai.no_server_model');
  const tried = on
    ? await proxy
        .try({ ...(gateway ? { gateway: { ...gateway, model } } : { model }), look: true })
        .catch(() => {
          throw new ApiFailure(503, 'ai.proxy_offline');
        })
    : null;
  return { info, place, tried };
}

/**
 * Whether tickets' pictures go to this model. Kept for its protocol and address, so with another of
 * either it is off and tested again.
 */
export async function saveVision(
  tx: Tx,
  ctx: ActorCtx,
  { model: said, on }: SetAiVisionRequest,
  { info, place, tried }: Awaited<ReturnType<typeof triedVision>>,
) {
  const model = said.trim();
  const r = await rowToChange(tx, ctx);
  const { s } = r;
  // the connection was changed while the model looked at the picture
  if (!samePlace(placeOf(r, info), place)) throw new ApiFailure(409, 'ai.connection_changed');
  if (tried && !tried.ok) return;
  const others = (s.visionModels ?? []).filter((v) => !(samePlace(v, place) && v.model === model));
  await updateRow(tx, ctx, aiSettings, s.id, {
    visionModels: on ? [...others, { ...place, model }] : others,
  });
}
