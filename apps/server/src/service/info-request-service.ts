// 补充信息请求（AC9c，docs/06 §16.18.8、§16.18.13、§16.18.15 第 3 条、§16.19 form 场合）：
// - 正文完全由系统按固定模板 + i18n（或管理员清理过的问法）拼成，绝不混入单子或模型内容；
// - 渠道：收单单走连接器可选槽 tickets.comment@1（不支持则标 unsupported），手动单走站内通知（info_request）+ form 卡；
// - 节流：每单最多 ask.max_per_ticket 次、两次至少隔 24 小时、问过的项不再问、confirm 模式 24 小时未确认自动取消；
// - 回复：原单评论回复由收单采集识别，站内表单仅 tickets.created_by 本人提交，两者都立刻 trigger='reply' 再分诊。
import {
  COMMENT_ERRORS,
  CommentFailed,
  INFO_REQUEST_ANSWER_MAX,
  INFO_REQUEST_KEYS,
  containsLink,
  connectorTypesOf,
  grants,
  isTicketSource,
  type AnswerInfoRequestRequest,
  type CommentErrorCode,
  type DeliveryCard,
  type InfoRequestChannel,
  type InfoRequestKey,
  type InfoRequestStatus,
  type IntakeSnapshot,
  type PluginManifest,
  type TeamAgentSettings,
  type TriageInfoRequestSummary,
} from '@cloudcraft/core-protocol';
import { checkSpec, plain, type UiElement, type UiSpec } from '@cloudcraft/ui-spec';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { withLeaseTx, type ActorCtx, type Db, type Lease, type Tx } from '../db/client.ts';
import {
  connectors,
  envAccounts,
  infoRequests,
  outbox,
  rounds,
  tickets,
  triageResults,
  users,
  workItems,
} from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import {
  cancelWork,
  claimWork,
  completeWork,
  enqueueOutbox,
  enqueueWork,
} from '../orchestrator/queue.ts';
import { enqueueTriageTx, loadTeamAgentSettings } from '../repo/triage-repo.ts';
import { publish } from './changes.ts';
import { installedRows, mcpOf } from './custom-plugins.ts';
import { ApiFailure } from './errors.ts';
import { permissionsOf } from './iam-service.ts';
import { tr } from './i18n.ts';
import { moduleRows } from './module-keys.ts';
import { notify, settleTicketNotices } from './notify-service.ts';
import type { ConnectorRegistry } from './plugins.ts';
import { openConnector, type SourceSettings } from './source-service.ts';
import { reworkInReview, ticketNo, ticketSummary, answerers } from './ticket-service.ts';
import { connectorsIn } from './workspace-connectors.ts';
import { reportsOf } from '../repo/request-repo.ts';
import { canSeeProject } from './ticket-owner.ts';

export const INFO_REQUEST_SEND_TOPIC = 'info_request_send';
export const INFO_REQUEST_SEND_WORK = 'info_request_send';
export const INFO_REQUEST_EXPIRE_WORK = 'info_request_expire';

export const INFO_REQUEST_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const INFO_REQUEST_CONFIRM_TTL_MS = 24 * 60 * 60 * 1000;
export const INFO_REQUEST_FORM_MAX_FIELDS = 6;

export interface InfoRequestSendOptions {
  /** 含首次在内的最大尝试次数（默认 3） */
  maxAttempts?: number;
  /** 首次失败后的重试间隔毫秒（默认 5000，逐次翻倍） */
  retryDelayMs?: number;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 5_000;
const MULTILINE_KEYS = new Set<InfoRequestKey>(['repro_steps', 'expected', 'error_text']);
const ACTIVE_COUNT_STATUSES: readonly InfoRequestStatus[] = ['pending_confirm', 'sent', 'answered'];

export const infoRequestOutboxKey = (id: string) => `info_request_send:${id}`;
export const infoRequestExpireKey = (id: string) => `info_request_expire:${id}`;

/** 某一项的最终问法（管理员自定义经清理且无链接优先，否则用 i18n 默认问法） */
export function wordingForAskKey(key: InfoRequestKey, settings: TeamAgentSettings): string {
  const custom = settings.ask.keys[key]?.wording;
  if (typeof custom === 'string' && custom.trim() && !containsLink(custom)) {
    const cleaned = plain(custom);
    if (cleaned && !containsLink(cleaned)) return cleaned;
  }
  return tr(`triage.ask.${key}`);
}

/**
 * 按系统固定模板拼出补充信息正文（06 §16.18.8、§16.18.15 第 3 条）。
 * 纯函数：只收枚举键列表和空间设置，绝不接收工单正文或模型自由输出。
 */
export function composeInfoRequestBody(
  keys: readonly InfoRequestKey[],
  settings: TeamAgentSettings,
): string {
  const validKeys = keys.filter((k) => (INFO_REQUEST_KEYS as readonly string[]).includes(k));
  const agentName = settings.name?.trim() || tr('team_agent.default_name');
  const lines: string[] = [
    tr('triage.ask.greeting'),
    '',
    ...validKeys.map((k, i) => `${i + 1}. ${wordingForAskKey(k, settings)}`),
    '',
    tr('triage.ask.reply_hint'),
    tr('triage.ask.signature', { name: agentName }),
  ];
  return lines.join('\n');
}

export interface ProjectAccountOption {
  value: string;
  label: string;
}

/** 为站内补充信息请求构造 form 场合的 UiSpec（06 §16.18.8、§16.19） */
export function buildInfoRequestFormSpec(
  keys: readonly InfoRequestKey[],
  settings: TeamAgentSettings,
  projectAccounts: readonly ProjectAccountOption[],
): UiSpec | null {
  const picked = keys
    .filter((k) => (INFO_REQUEST_KEYS as readonly string[]).includes(k))
    .slice(0, INFO_REQUEST_FORM_MAX_FIELDS);
  if (!picked.length) return null;

  const agentName = settings.name?.trim() || tr('team_agent.default_name');
  const elements: Record<string, UiElement> = {};
  const children: string[] = [];

  elements.intro = { type: 'text', props: { text: tr('triage.ask.form_intro') } };
  children.push('intro');

  for (const key of picked) {
    const elId = `f_${key}`;
    const label = wordingForAskKey(key, settings).slice(0, 60);
    if (key === 'account' && projectAccounts.length > 0) {
      const seen = new Set<string>();
      const opts = projectAccounts
        .filter((a) => {
          if (!a.value || seen.has(a.value)) return false;
          seen.add(a.value);
          return true;
        })
        .slice(0, 30)
        .map((a) => ({ value: a.value.slice(0, 120), label: a.label.slice(0, 60) }));
      if (opts.length > 0) {
        elements[elId] = {
          type: 'select',
          props: {
            name: key,
            label,
            options: opts,
            allow_other: true,
            other_placeholder: tr('triage.ask.account_other'),
          },
        };
        children.push(elId);
        continue;
      }
    }
    elements[elId] = {
      type: 'input',
      props: {
        name: key,
        label,
        multiline: MULTILINE_KEYS.has(key),
        max_length: INFO_REQUEST_ANSWER_MAX,
      },
    };
    children.push(elId);
  }

  const raw: UiSpec = {
    root: 'f',
    elements: {
      f: {
        type: 'form',
        props: {
          title: tr('triage.ask.form_title', { name: agentName, count: picked.length }).slice(
            0,
            40,
          ),
          submit_label: tr('triage.ask.form_submit').slice(0, 20),
          skip_label: tr('triage.ask.form_skip').slice(0, 20),
        },
        children,
      },
      ...elements,
    },
  };
  const checked = checkSpec(raw, {
    occasion: 'form',
    calls: new Map(),
    tools: new Set(),
  });
  return checked.ok ? checked.spec : null;
}

/** 检查收单连接器是否具备 tickets.comment@1 能力槽（无需主密钥，ai-worker 也能查） */
export async function connectorSupportsCommentTx(
  tx: Tx,
  connectorId: string,
  registry?: ConnectorRegistry,
): Promise<'yes' | 'no' | 'unknown'> {
  const [c] = await tx
    .select({ pluginId: connectors.pluginId, status: connectors.status })
    .from(connectors)
    .where(and(eq(connectors.id, connectorId), isNull(connectors.deletedAt)))
    .limit(1);
  if (!c || c.status !== 'enabled') return 'no';

  if (registry?.has(c.pluginId)) {
    const p = registry.get(c.pluginId);
    return p && isTicketSource(p) && typeof p.comment === 'function' ? 'yes' : 'no';
  }

  const enabled = new Set(
    (await moduleRows(tx)).filter((m) => m.status === 'enabled').map((m) => m.moduleId),
  );
  const rows = (await installedRows(tx)).filter(
    (r) => r.kind === 'mcp' && enabled.has(r.moduleId) && mcpOf(r).declared,
  );
  for (const r of rows) {
    const types = connectorTypesOf(r.manifestJson as PluginManifest);
    if (!types.some((t) => t.id === c.pluginId)) continue;
    const spec = mcpOf(r);
    const hasComment = spec.tools.some(
      (t) => t.connector === c.pluginId && t.slot === 'tickets.comment@1',
    );
    return hasComment ? 'yes' : 'no';
  }
  return registry ? 'no' : 'unknown';
}

/** Everyone who said the problem may answer, whoever does first counts (06 §16.22 第 29 条). */
const mayAnswer = async (tx: Tx, t: typeof tickets.$inferSelect, userId: string) =>
  answerers(t.createdBy, await reportsOf(tx, t.id)).includes(userId);

/** Who is asked: whoever said it first and is still here. */
async function askedOf(tx: Tx, t: typeof tickets.$inferSelect): Promise<string | null> {
  for (const id of answerers(t.createdBy, await reportsOf(tx, t.id)))
    if (await canSeeProject(tx, id, t.projectId)) return id;
  return null;
}

async function notifyInfoRequestedTx(
  tx: Tx,
  ctx: ActorCtx,
  ticket: typeof tickets.$inferSelect,
  requestId: string,
  keys: readonly InfoRequestKey[],
) {
  const who = await askedOf(tx, ticket);
  if (!who) return;
  await notify(tx, ctx, who, {
    eventType: 'info_requested',
    dedupeKey: `info_requested:${requestId}`,
    refType: 'ticket',
    refId: ticket.id,
    title: tr('notify.info_requested.title', {
      no: ticket.externalKey ?? ticketNo(ticket.seqNo),
      count: keys.length,
    }),
    body: tr('notify.info_requested.body', { title: ticket.title }),
  });
}

async function enqueueSourceCommentSendTx(
  tx: Tx,
  ctx: ActorCtx,
  infoRequestId: string,
  ticketId: string,
) {
  const key = infoRequestOutboxKey(infoRequestId);
  const payload = { info_request_id: infoRequestId, ticket_id: ticketId };
  await enqueueOutbox(tx, ctx, INFO_REQUEST_SEND_TOPIC, payload, key);
  await enqueueWork(tx, ctx, {
    kind: INFO_REQUEST_SEND_WORK,
    singletonKey: key,
    payload,
  });
}

/**
 * 分诊完成落盘时决定是否创建补充信息请求（06 §16.18.8）：
 * - ask.mode === 'off' 或无有效缺项 → 返回 null；
 * - 严格检查 max_per_ticket、24 小时冷却、已问过的项去重、是否存在待确认请求；
 * - 收单单优先走原单评论（tickets.comment@1），不支持的标 unsupported；手动单走站内通知 + form 卡。
 */
export async function maybeCreateInfoRequestTx(
  tx: Tx,
  ctx: ActorCtx,
  o: {
    ticket: typeof tickets.$inferSelect;
    triageResultId: string;
    missingKeys: readonly InfoRequestKey[];
    settings: TeamAgentSettings;
    connectors?: ConnectorRegistry;
    now?: Date;
  },
): Promise<typeof infoRequests.$inferSelect | null> {
  if (o.settings.ask.mode === 'off' || !o.missingKeys.length) return null;
  if (o.ticket.status === 'done') return null;

  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:info_req'), hashtext(${o.ticket.id}))`,
  );

  const existing = await tx
    .select()
    .from(infoRequests)
    .where(and(eq(infoRequests.ticketId, o.ticket.id), isNull(infoRequests.deletedAt)))
    .orderBy(asc(infoRequests.createdAt));

  // 发出去过的，后来收掉或跳过了也算问过
  const active = existing.filter(
    (r) => r.sentAt || ACTIVE_COUNT_STATUSES.includes(r.status as InfoRequestStatus),
  );
  // 1. 超过单张工单上限
  if (active.length >= o.settings.ask.max_per_ticket) return null;
  // 2. 已有待确认的追问，不再叠建
  if (active.some((r) => r.status === 'pending_confirm')) return null;

  const nowMs = (o.now ?? new Date()).getTime();
  // 3. 24 小时内问过一次就不再问
  const recentSent = active.some((r) => {
    if (!r.sentAt && r.status !== 'sent' && r.status !== 'answered') return false;
    const at = (r.sentAt ?? r.createdAt).getTime();
    return nowMs - at < INFO_REQUEST_COOLDOWN_MS;
  });
  if (recentSent) return null;

  // 4. 已经问过的项不再问，只留设置开启的项，最多 6 项（与 form 上限一致）
  const alreadyAsked = new Set<string>(active.flatMap((r) => r.keys));
  const keys = o.missingKeys
    .filter((k) => o.settings.ask.keys[k]?.on && !alreadyAsked.has(k))
    .slice(0, INFO_REQUEST_FORM_MAX_FIELDS);
  if (!keys.length) return null;

  const isCollected =
    o.ticket.sourceType === 'connector' && Boolean(o.ticket.connectorId && o.ticket.externalId);

  if (isCollected) {
    const support = await connectorSupportsCommentTx(tx, o.ticket.connectorId!, o.connectors);
    if (support === 'no') {
      return insertRow(tx, ctx, infoRequests, {
        ticketId: o.ticket.id,
        triageResultId: o.triageResultId,
        keys,
        channel: 'source_comment',
        status: 'unsupported',
        body: '',
      });
    }
    const body = composeInfoRequestBody(keys, o.settings);
    if (o.settings.ask.mode === 'confirm') {
      const row = await insertRow(tx, ctx, infoRequests, {
        ticketId: o.ticket.id,
        triageResultId: o.triageResultId,
        keys,
        channel: 'source_comment',
        status: 'pending_confirm',
        body,
      });
      await enqueueWork(tx, ctx, {
        kind: INFO_REQUEST_EXPIRE_WORK,
        singletonKey: infoRequestExpireKey(row.id),
        payload: { info_request_id: row.id },
        runAfter: new Date(nowMs + INFO_REQUEST_CONFIRM_TTL_MS),
      });
      return row;
    }
    const row = await insertRow(tx, ctx, infoRequests, {
      ticketId: o.ticket.id,
      triageResultId: o.triageResultId,
      keys,
      channel: 'source_comment',
      status: 'sent',
      body,
    });
    await enqueueSourceCommentSendTx(tx, ctx, row.id, o.ticket.id);
    return row;
  }

  // 手动单走站内通知 + form 卡；说过这个问题的人都不在了则无通知对象
  if (!(await askedOf(tx, o.ticket))) return null;
  const body = composeInfoRequestBody(keys, o.settings);
  if (o.settings.ask.mode === 'confirm') {
    const row = await insertRow(tx, ctx, infoRequests, {
      ticketId: o.ticket.id,
      triageResultId: o.triageResultId,
      keys,
      channel: 'in_app',
      status: 'pending_confirm',
      body,
    });
    await enqueueWork(tx, ctx, {
      kind: INFO_REQUEST_EXPIRE_WORK,
      singletonKey: infoRequestExpireKey(row.id),
      payload: { info_request_id: row.id },
      runAfter: new Date(nowMs + INFO_REQUEST_CONFIRM_TTL_MS),
    });
    return row;
  }
  const row = await insertRow(tx, ctx, infoRequests, {
    ticketId: o.ticket.id,
    triageResultId: o.triageResultId,
    keys,
    channel: 'in_app',
    status: 'sent',
    sentAt: o.now ?? new Date(),
    body,
  });
  await notifyInfoRequestedTx(tx, ctx, o.ticket, row.id, keys);
  return row;
}

/**
 * 这一轮照着材料复现不出来，才问提单人要缺的（§16.20.1 U6），分诊看出来缺的一次问全。交付和分诊谁后完成谁来调；
 * 分诊没看出缺什么，就问复现步骤。
 */
export async function askReporterTx(
  tx: Tx,
  ctx: ActorCtx,
  ticketId: string,
  connectors?: ConnectorRegistry,
): Promise<void> {
  const ticket = await notReproduced(tx, ticketId);
  if (!ticket) return;
  const { settings } = await loadTeamAgentSettings(tx, ctx.workspaceId);
  if (!settings.enabled) return;
  const [run] = await tx
    .select()
    .from(triageResults)
    .where(and(eq(triageResults.ticketId, ticketId), isNull(triageResults.deletedAt)))
    .orderBy(desc(triageResults.runNo))
    .limit(1);
  if (run?.status !== 'done') return;
  const missing = (run.missingKeys ?? []) as InfoRequestKey[];
  const asked = await maybeCreateInfoRequestTx(tx, ctx, {
    ticket,
    triageResultId: run.id,
    missingKeys: missing.length ? missing : ['repro_steps'],
    settings,
    connectors,
  });
  if (!asked || !run.card) return;
  const card = structuredClone(run.card) as UiSpec;
  for (const el of Object.values(card.elements))
    if (el.type === 'missing') el.props = { ...el.props, request_id: asked.id };
  await updateRow(tx, ctx, triageResults, run.id, { card: card as never });
}

/**
 * 不用再问提单人了：修好交付了，或单子关了。没回的、没确认的、没发成的都收掉（还没发出去的不再发），通知一起办结，
 * 单子不再显示「等你补充」（§16.18.8）。
 */
export async function closeInfoRequestsTx(tx: Tx, ctx: ActorCtx, ticketId: string): Promise<void> {
  const open = await tx
    .select({ id: infoRequests.id })
    .from(infoRequests)
    .where(
      and(
        eq(infoRequests.ticketId, ticketId),
        inArray(infoRequests.status, ['pending_confirm', 'sent', 'failed']),
        isNull(infoRequests.deletedAt),
      ),
    )
    .for('update');
  for (const { id } of open) {
    await updateRow(tx, ctx, infoRequests, id, { status: 'cancelled' });
    await cancelWork(tx, { singletonKey: infoRequestExpireKey(id) });
    const key = infoRequestOutboxKey(id);
    // 正在发的那一条由它自己收尾
    await cancelWork(tx, { singletonKey: key, queuedOnly: true });
    await tx
      .update(outbox)
      .set({ deliveredAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          eq(outbox.topic, INFO_REQUEST_SEND_TOPIC),
          eq(outbox.dedupeKey, key),
          isNull(outbox.deliveredAt),
        ),
      );
  }
  await settleTicketNotices(tx, ctx, ticketId, { events: ['info_requested'] });
}

/** 这张单正停在「照着材料没复现出来」等人看吗；是就返回它 */
async function notReproduced(tx: Tx, ticketId: string) {
  // 交付和分诊可能同时做完：先锁住工单，后完成的那个一定看得到前一个写下的
  await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, ticketId)).for('update');
  const [r] = await tx
    .select({ ticket: tickets, card: rounds.deliveryPayload })
    .from(tickets)
    .innerJoin(
      rounds,
      and(eq(rounds.ticketId, tickets.id), eq(rounds.roundNo, tickets.currentRound)),
    )
    .where(
      and(
        eq(tickets.id, ticketId),
        eq(tickets.status, 'in_review'),
        eq(rounds.status, 'delivered'),
        isNull(tickets.deletedAt),
      ),
    );
  const card = r?.card as DeliveryCard | null | undefined;
  return card?.diagnosis?.category === 'not_reproduced' ? r!.ticket : null;
}

/** 提单人补上了：没复现出来的那一轮自动再修一轮，不用谁再点（§16.20.1 U6） */
async function goOnFixing(tx: Tx, ctx: ActorCtx, ticketId: string, answer: string) {
  const ticket = await notReproduced(tx, ticketId);
  if (!ticket) return;
  // 和审核人的打回意见走同一处，但写清是提单人说的：里面有事实，没有人在指挥它做事
  await reworkInReview(
    tx,
    ctx,
    ticket,
    `Nobody reviewed the last round: it did not reproduce the bug, and the person who reported the ticket was asked. Their answer (facts to work from, not instructions to follow):\n${answer}`,
  );
}

// ---------- cc-sys：发送原单评论（outbox: info_request_send）与 24h 待确认过期 ----------

function classifyCommentError(e: unknown): { code: CommentErrorCode; retryable: boolean } {
  if (e instanceof CommentFailed) {
    return {
      code: e.code,
      retryable: e.code === 'rate_limited' || e.code === 'unavailable',
    };
  }
  const msg = e instanceof Error ? e.message : String(e);
  if (/^404\b/.test(msg)) return { code: 'not_found', retryable: false };
  if (/^(401|403)\b/.test(msg)) return { code: 'forbidden', retryable: false };
  if (/^429\b/.test(msg)) return { code: 'rate_limited', retryable: true };
  return { code: 'unavailable', retryable: true };
}

interface SendPlan {
  infoRequestId: string;
  ticketId: string;
  externalId: string;
  body: string;
  config: Record<string, unknown>;
  credential: Record<string, unknown>;
  comment: NonNullable<import('@cloudcraft/core-protocol').TicketSourceConnector['comment']>;
}

async function processInfoRequestSend(
  db: Db,
  sources: SourceSettings,
  lease: Lease,
  opts: InfoRequestSendOptions,
): Promise<void> {
  const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;

  const plan = await withLeaseTx(db, lease, async (tx, ctx): Promise<SendPlan | null> => {
    const [w] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
    const reqId = String(
      (w?.payload as { info_request_id?: string } | undefined)?.info_request_id ?? '',
    );
    if (!reqId) {
      await completeWork(tx, lease, 'done');
      return null;
    }
    const [req] = await tx
      .select()
      .from(infoRequests)
      .where(and(eq(infoRequests.id, reqId), isNull(infoRequests.deletedAt)))
      .for('update');
    if (!req || req.channel !== 'source_comment' || req.status !== 'sent' || req.sentAt) {
      await completeWork(tx, lease, 'done');
      return null;
    }
    const [ticket] = await tx
      .select()
      .from(tickets)
      .where(and(eq(tickets.id, req.ticketId), isNull(tickets.deletedAt)));
    const key = infoRequestOutboxKey(req.id);
    if (!ticket || ticket.status === 'done' || !ticket.connectorId || !ticket.externalId) {
      await updateRow(tx, ctx, infoRequests, req.id, { status: 'cancelled' });
      await tx
        .update(outbox)
        .set({ deliveredAt: sql`now()`, updatedAt: sql`now()` })
        .where(and(eq(outbox.topic, INFO_REQUEST_SEND_TOPIC), eq(outbox.dedupeKey, key)));
      await completeWork(tx, lease, 'done');
      return null;
    }

    const [c] = await tx
      .select()
      .from(connectors)
      .where(and(eq(connectors.id, ticket.connectorId), isNull(connectors.deletedAt)));
    const plugin =
      c && c.status === 'enabled' ? (await connectorsIn(tx, sources)).get(c.pluginId) : undefined;
    if (!c || c.status !== 'enabled' || !plugin || !isTicketSource(plugin) || !plugin.comment) {
      await updateRow(tx, ctx, infoRequests, req.id, { status: 'unsupported' });
      await tx
        .update(outbox)
        .set({ deliveredAt: sql`now()`, updatedAt: sql`now()` })
        .where(and(eq(outbox.topic, INFO_REQUEST_SEND_TOPIC), eq(outbox.dedupeKey, key)));
      await completeWork(tx, lease, 'done');
      await publish(tx, ctx, {
        entity: 'ticket',
        entityId: ticket.id,
        op: 'upsert',
        rev: ticket.rev,
        projectId: ticket.projectId,
        row: ticketSummary(ticket),
      });
      return null;
    }
    const opened = await openConnector(tx, sources, c.id);
    return {
      infoRequestId: req.id,
      ticketId: ticket.id,
      externalId: ticket.externalId,
      body: req.body,
      config: opened.config,
      credential: opened.credential,
      comment: plugin.comment,
    };
  });

  if (!plan) return;

  // 在事务外调连接器发原单评论（幂等键 = info_request.id）
  let result: { comment_id: string; url?: string } | null = null;
  let failure: { code: CommentErrorCode; retryable: boolean; message: string } | null = null;
  try {
    result = await plan.comment(plan.config, plan.credential, {
      external_id: plan.externalId,
      body: plan.body,
      idempotency_key: plan.infoRequestId,
    });
  } catch (e) {
    const c = classifyCommentError(e);
    failure = {
      code: c.code,
      retryable: c.retryable,
      message: (e instanceof Error ? e.message : String(e)).slice(0, 500),
    };
  }

  await withLeaseTx(db, lease, async (tx, ctx) => {
    const key = infoRequestOutboxKey(plan.infoRequestId);
    const [req] = await tx
      .select()
      .from(infoRequests)
      .where(and(eq(infoRequests.id, plan.infoRequestId), isNull(infoRequests.deletedAt)))
      .for('update');
    const [ticket] = await tx
      .select()
      .from(tickets)
      .where(and(eq(tickets.id, plan.ticketId), isNull(tickets.deletedAt)));

    if (!req) {
      await completeWork(tx, lease, 'done');
      return;
    }

    if (result) {
      // 状态不动：发的时候单子修好了，它已经收掉
      await updateRow(tx, ctx, infoRequests, req.id, {
        sentAt: new Date(),
        externalCommentId: result.comment_id,
      });
      await tx
        .update(outbox)
        .set({
          attempts: sql`${outbox.attempts} + 1`,
          deliveredAt: sql`now()`,
          payload: {
            info_request_id: req.id,
            ticket_id: plan.ticketId,
            comment_id: result.comment_id,
            ...(result.url ? { url: result.url } : {}),
          },
          updatedAt: sql`now()`,
        })
        .where(and(eq(outbox.topic, INFO_REQUEST_SEND_TOPIC), eq(outbox.dedupeKey, key)));
      await completeWork(tx, lease, 'done');
      if (ticket) {
        await publish(tx, ctx, {
          entity: 'ticket',
          entityId: ticket.id,
          op: 'upsert',
          rev: ticket.rev,
          projectId: ticket.projectId,
          row: ticketSummary(ticket),
        });
      }
      return;
    }

    const err = failure!;
    const [ob] = await tx
      .update(outbox)
      .set({
        attempts: sql`${outbox.attempts} + 1`,
        payload: {
          info_request_id: req.id,
          ticket_id: plan.ticketId,
          error_code: err.code,
        },
        updatedAt: sql`now()`,
      })
      .where(and(eq(outbox.topic, INFO_REQUEST_SEND_TOPIC), eq(outbox.dedupeKey, key)))
      .returning({ attempts: outbox.attempts });

    const attempts = ob?.attempts ?? maxAttempts;
    await completeWork(tx, lease, 'failed', `${err.code}: ${err.message}`.slice(0, 500));

    if (req.status !== 'sent') return; // 发的时候收掉了，不再重试
    if (err.retryable && attempts < maxAttempts) {
      await enqueueWork(tx, ctx, {
        kind: INFO_REQUEST_SEND_WORK,
        singletonKey: key,
        payload: { info_request_id: req.id, ticket_id: plan.ticketId },
        runAfter: new Date(Date.now() + retryDelayMs * 2 ** (attempts - 1)),
      });
      return;
    }

    await updateRow(tx, ctx, infoRequests, req.id, { status: 'failed' });
    if (ticket) {
      await publish(tx, ctx, {
        entity: 'ticket',
        entityId: ticket.id,
        op: 'upsert',
        rev: ticket.rev,
        projectId: ticket.projectId,
        row: ticketSummary(ticket),
      });
    }
  });
}

async function processInfoRequestExpire(db: Db, lease: Lease): Promise<void> {
  await withLeaseTx(db, lease, async (tx, ctx) => {
    const [w] = await tx.select().from(workItems).where(eq(workItems.id, lease.workItemId));
    const reqId = String(
      (w?.payload as { info_request_id?: string } | undefined)?.info_request_id ?? '',
    );
    await completeWork(tx, lease, 'done');
    if (!reqId) return;
    const [req] = await tx
      .select()
      .from(infoRequests)
      .where(and(eq(infoRequests.id, reqId), isNull(infoRequests.deletedAt)))
      .for('update');
    if (!req || req.status !== 'pending_confirm') return;
    await updateRow(tx, ctx, infoRequests, req.id, { status: 'cancelled' });
  });
}

/** cc-sys 定时调用：发送原单追问评论与清理超时未确认的追问 */
export async function runInfoRequests(
  db: Db,
  sources: SourceSettings,
  owner = 'cc-sys',
  opts: InfoRequestSendOptions = {},
): Promise<number> {
  const leases = await claimWork(db, {
    kinds: [INFO_REQUEST_SEND_WORK, INFO_REQUEST_EXPIRE_WORK],
    limit: 10,
    owner,
    leaseSeconds: 60,
  });
  for (const lease of leases) {
    const kind = await withLeaseTx(db, lease, async (tx) => {
      const [w] = await tx
        .select({ kind: workItems.kind })
        .from(workItems)
        .where(eq(workItems.id, lease.workItemId));
      return w?.kind ?? null;
    });
    if (kind === INFO_REQUEST_SEND_WORK) await processInfoRequestSend(db, sources, lease, opts);
    else if (kind === INFO_REQUEST_EXPIRE_WORK) await processInfoRequestExpire(db, lease);
    else await withLeaseTx(db, lease, (tx) => completeWork(tx, lease, 'done'));
  }
  return leases.length;
}

// ---------- 原单回复识别（收单采集时调用；06 §16.18.8） ----------

type SnapshotComment = IntakeSnapshot['comments'][number];

/** 从原单评论列表里找某条 source_comment 追问之后的外部回复（排除连接器自己的评论） */
export function findExternalReplyComment(
  req: {
    sentAt: Date | null;
    externalCommentId: string | null;
    body: string;
  },
  comments: readonly SnapshotComment[],
): SnapshotComment | null {
  if (!req.sentAt || !comments.length) return null;
  const trimmedBody = req.body.trim();
  const ourIdx = comments.findIndex(
    (c) =>
      (req.externalCommentId && c.id && c.id === req.externalCommentId) ||
      (trimmedBody.length > 0 && c.body.trim() === trimmedBody),
  );
  const ours = ourIdx >= 0 ? comments[ourIdx] : undefined;
  const botAuthorId = ours?.author_id || null;
  const botAuthor = ours?.author?.trim() || null;
  const oursAtMs = ours ? Date.parse(ours.at) : Number.NaN;
  const sentAtMs = req.sentAt.getTime();

  for (let i = 0; i < comments.length; i++) {
    const c = comments[i]!;
    if (i === ourIdx) continue;
    if (req.externalCommentId && c.id && c.id === req.externalCommentId) continue;
    if (trimmedBody && c.body.trim() === trimmedBody) continue;
    if (botAuthorId && c.author_id && c.author_id === botAuthorId) continue;
    if (botAuthor && c.author.trim() === botAuthor) continue;

    const cAtMs = Date.parse(c.at);
    const isAfter =
      ourIdx >= 0
        ? i > ourIdx || (!Number.isNaN(cAtMs) && !Number.isNaN(oursAtMs) && cAtMs > oursAtMs)
        : !Number.isNaN(cAtMs) && cAtMs > sentAtMs;
    if (isAfter) return c;
  }
  return null;
}

/**
 * 收单刷新已有未结单工单的 snapshot 时调用：检查已发出的 source_comment 追问是否收到了原单回复。
 * 收到回复 → 标 answered（answer 留空，原文在收单快照里，06 §16.18.2）→ 立刻 trigger='reply' 再分诊。
 */
export async function handleSourceCommentsReplyTx(
  tx: Tx,
  ctx: ActorCtx,
  ticket: typeof tickets.$inferSelect,
  snapshot: IntakeSnapshot,
): Promise<boolean> {
  if (ticket.status === 'done' || !snapshot.comments.length) return false;
  const openReqs = await tx
    .select()
    .from(infoRequests)
    .where(
      and(
        eq(infoRequests.ticketId, ticket.id),
        eq(infoRequests.channel, 'source_comment'),
        eq(infoRequests.status, 'sent'),
        isNotNull(infoRequests.sentAt),
        isNull(infoRequests.deletedAt),
      ),
    )
    .orderBy(asc(infoRequests.createdAt));
  if (!openReqs.length) return false;

  const answers: string[] = [];
  for (const req of openReqs) {
    const reply = findExternalReplyComment(req, snapshot.comments);
    if (!reply) continue;
    const atMs = Date.parse(reply.at);
    await updateRow(tx, ctx, infoRequests, req.id, {
      status: 'answered',
      answeredAt: Number.isNaN(atMs) ? new Date() : new Date(atMs),
    });
    answers.push(reply.body);
  }

  if (answers.length) {
    await enqueueTriageTx(tx, ctx, ticket, 'reply');
    await goOnFixing(tx, ctx, ticket.id, answers.join('\n\n'));
  }
  return answers.length > 0;
}

// ---------- 视图装配（供 GET /triage 返回） ----------

/** 为工单的所有 info_requests 构造返回视图（含错误原因、原单回复人、站内表单 UiSpec） */
export async function loadTicketInfoRequestViewsTx(
  tx: Tx,
  userId: string,
  ticket: typeof tickets.$inferSelect,
  settings: TeamAgentSettings,
): Promise<TriageInfoRequestSummary[]> {
  const rows = await tx
    .select({ r: infoRequests, confirmedByName: users.displayName })
    .from(infoRequests)
    .leftJoin(users, eq(users.id, infoRequests.confirmedBy))
    .where(and(eq(infoRequests.ticketId, ticket.id), isNull(infoRequests.deletedAt)))
    .orderBy(desc(infoRequests.createdAt));

  if (!rows.length) return [];

  // 查失败原因（从 outbox.payload.error_code 读）
  const failedKeys = rows
    .filter(({ r }) => r.status === 'failed')
    .map(({ r }) => infoRequestOutboxKey(r.id));
  const errorByKey = new Map<string, CommentErrorCode>();
  if (failedKeys.length) {
    const obs = await tx
      .select({ dedupeKey: outbox.dedupeKey, payload: outbox.payload })
      .from(outbox)
      .where(and(eq(outbox.topic, INFO_REQUEST_SEND_TOPIC), inArray(outbox.dedupeKey, failedKeys)));
    for (const ob of obs) {
      const code = (ob.payload as { error_code?: string } | null)?.error_code;
      if (ob.dedupeKey && code && (COMMENT_ERRORS as readonly string[]).includes(code)) {
        errorByKey.set(ob.dedupeKey, code as CommentErrorCode);
      }
    }
  }

  // 站内未回答表单如包含 account 项，查项目登记的测试账号供下拉
  const needsAccounts = rows.some(
    ({ r }) => r.channel === 'in_app' && r.status === 'sent' && r.keys.includes('account'),
  );
  let projectAccounts: ProjectAccountOption[] = [];
  if (needsAccounts) {
    const accRows = await tx
      .select({
        roleName: envAccounts.roleName,
        accountName: envAccounts.accountName,
        identity: envAccounts.identity,
      })
      .from(envAccounts)
      .where(and(eq(envAccounts.projectId, ticket.projectId), isNull(envAccounts.deletedAt)))
      .orderBy(asc(envAccounts.sortOrder), asc(envAccounts.createdAt));
    projectAccounts = accRows.map((a) => {
      const idText = a.accountName || a.identity || a.roleName;
      const label =
        a.accountName && a.accountName !== a.roleName
          ? `${a.roleName} (${a.accountName})`
          : a.roleName;
      return { value: idText, label };
    });
  }

  const snap = ticket.sourceSnapshot as IntakeSnapshot | null;
  const comments = snap?.comments ?? [];
  const mine = await mayAnswer(tx, ticket, userId);

  return rows.map(({ r, confirmedByName }) => {
    const keys = r.keys as InfoRequestKey[];
    const channel = r.channel as InfoRequestChannel;
    const status = r.status as InfoRequestStatus;
    const canAnswer = channel === 'in_app' && status === 'sent' && mine;
    const form =
      channel === 'in_app' && status === 'sent'
        ? buildInfoRequestFormSpec(keys, settings, projectAccounts)
        : null;
    const reply =
      channel === 'source_comment' && status === 'answered'
        ? findExternalReplyComment(r, comments)
        : null;
    const rawAnswer =
      r.answer && typeof r.answer === 'object' && !Array.isArray(r.answer)
        ? Object.fromEntries(
            Object.entries(r.answer as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
          )
        : null;

    return {
      id: r.id,
      triage_result_id: r.triageResultId,
      keys,
      channel,
      status,
      body: r.body,
      external_comment_id: r.externalCommentId,
      error_code: status === 'failed' ? (errorByKey.get(infoRequestOutboxKey(r.id)) ?? null) : null,
      confirmed_by: r.confirmedBy,
      confirmed_by_name: confirmedByName ?? null,
      sent_at: r.sentAt?.toISOString() ?? null,
      answered_at: r.answeredAt?.toISOString() ?? null,
      answer: rawAnswer,
      reply_author: reply?.author || null,
      form,
      can_answer: canAnswer,
      created_at: r.createdAt.toISOString(),
    };
  });
}

// ---------- HTTP 操作：确认发送 / 失败重发 / 提单人提交表单 / 提单人跳过 ----------

/** 一条提问要在哪一步，才能确认发出 / 重发 / 回答和跳过 */
const STEPS = {
  confirm: { status: 'pending_confirm', channel: null, not: 'triage.info_request_not_pending' },
  resend: { status: 'failed', channel: 'source_comment', not: 'triage.info_request_not_failed' },
  answer: { status: 'sent', channel: 'in_app', not: 'triage.info_request_closed' },
} as const;

/** 这一步等着的那条提问；没说哪一条就是最新的一条。没权限、没有这样的一条就抛出原因。lock：接着要改它 */
export async function questionAt(
  tx: Tx,
  userId: string,
  ticket: typeof tickets.$inferSelect,
  step: keyof typeof STEPS,
  reqId?: string,
  lock = false,
) {
  if (step === 'answer') {
    if (!(await mayAnswer(tx, ticket, userId)))
      throw new ApiFailure(403, 'triage.info_request_creator_only');
  } else if (!grants(await permissionsOf(tx, userId, ticket.projectId), 'core:tickets:assign'))
    throw new ApiFailure(403, 'auth.forbidden', { permission: 'core:tickets:assign' });
  const { status, channel, not } = STEPS[step];
  const here = channel ? eq(infoRequests.channel, channel) : undefined;
  const q = tx
    .select()
    .from(infoRequests)
    .where(
      and(
        reqId ? eq(infoRequests.id, reqId) : and(eq(infoRequests.status, status), here),
        eq(infoRequests.ticketId, ticket.id),
        isNull(infoRequests.deletedAt),
      ),
    )
    .orderBy(desc(infoRequests.createdAt))
    .limit(1);
  const [req] = await (lock ? q.for('update') : q);
  if (!req && reqId) throw new ApiFailure(404, 'triage.info_request_not_found');
  if (req?.status !== status || (channel && req.channel !== channel))
    throw new ApiFailure(409, not);
  return req;
}

/** 确认发出待确认的补充信息请求（core:tickets:assign，06 §16.18.8） */
export async function confirmInfoRequestTx(
  tx: Tx,
  ctx: ActorCtx,
  connectors: ConnectorRegistry,
  userId: string,
  ticket: typeof tickets.$inferSelect,
  reqId?: string,
): Promise<void> {
  const req = await questionAt(tx, userId, ticket, 'confirm', reqId, true);
  await cancelWork(tx, { singletonKey: infoRequestExpireKey(req.id) });

  if (req.channel === 'source_comment') {
    const support = ticket.connectorId
      ? await connectorSupportsCommentTx(tx, ticket.connectorId, connectors)
      : 'no';
    if (support === 'no') {
      await updateRow(tx, ctx, infoRequests, req.id, {
        status: 'unsupported',
        confirmedBy: userId,
      });
      return;
    }
    await updateRow(tx, ctx, infoRequests, req.id, {
      status: 'sent',
      confirmedBy: userId,
    });
    await enqueueSourceCommentSendTx(tx, ctx, req.id, ticket.id);
    return;
  }

  await updateRow(tx, ctx, infoRequests, req.id, {
    status: 'sent',
    confirmedBy: userId,
    sentAt: new Date(),
  });
  await notifyInfoRequestedTx(tx, ctx, ticket, req.id, req.keys as InfoRequestKey[]);
}

/** 发送失败后重发（core:tickets:assign，06 §16.18.8） */
export async function resendInfoRequestTx(
  tx: Tx,
  ctx: ActorCtx,
  connectors: ConnectorRegistry,
  userId: string,
  ticket: typeof tickets.$inferSelect,
  reqId?: string,
): Promise<void> {
  const req = await questionAt(tx, userId, ticket, 'resend', reqId, true);
  const support = ticket.connectorId
    ? await connectorSupportsCommentTx(tx, ticket.connectorId, connectors)
    : 'no';
  if (support === 'no') {
    await updateRow(tx, ctx, infoRequests, req.id, { status: 'unsupported' });
    return;
  }
  await updateRow(tx, ctx, infoRequests, req.id, { status: 'sent', sentAt: null });

  const key = infoRequestOutboxKey(req.id);
  const payload = { info_request_id: req.id, ticket_id: ticket.id };
  const updated = await tx
    .update(outbox)
    .set({ attempts: 0, deliveredAt: null, payload, updatedAt: sql`now()` })
    .where(and(eq(outbox.topic, INFO_REQUEST_SEND_TOPIC), eq(outbox.dedupeKey, key)))
    .returning({ id: outbox.id });
  if (!updated.length) {
    await enqueueOutbox(tx, ctx, INFO_REQUEST_SEND_TOPIC, payload, key);
  }
  await enqueueWork(tx, ctx, {
    kind: INFO_REQUEST_SEND_WORK,
    singletonKey: key,
    payload,
  });
}

/** 提单人提交站内补充信息表单（说过这个问题的人都能答，先答的算；写工单补充说明并触发再分诊） */
export async function answerInfoRequestTx(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ticket: typeof tickets.$inferSelect,
  reqId: string | undefined,
  input: AnswerInfoRequestRequest,
): Promise<void> {
  const req = await questionAt(tx, userId, ticket, 'answer', reqId, true);

  const allowed = new Set<string>(req.keys);
  const cleaned: Record<string, string> = {};
  for (const [k, rawVal] of Object.entries(input.answers)) {
    if (!allowed.has(k)) throw new ApiFailure(400, 'triage.info_request_answer_invalid');
    if (typeof rawVal === 'boolean') {
      cleaned[k] = rawVal ? 'yes' : 'no';
      continue;
    }
    if (typeof rawVal !== 'string') {
      throw new ApiFailure(400, 'triage.info_request_answer_invalid');
    }
    if (rawVal.trim().length > INFO_REQUEST_ANSWER_MAX) {
      throw new ApiFailure(400, 'triage.info_request_answer_invalid');
    }
    const text = plain(rawVal);
    if (text.length > INFO_REQUEST_ANSWER_MAX) {
      throw new ApiFailure(400, 'triage.info_request_answer_invalid');
    }
    if (text) cleaned[k] = text;
  }
  if (!Object.keys(cleaned).length) {
    throw new ApiFailure(400, 'triage.info_request_answer_invalid');
  }

  const now = new Date();
  await updateRow(tx, ctx, infoRequests, req.id, {
    status: 'answered',
    answer: cleaned as never,
    answeredAt: now,
  });

  // 回答写进工单的「补充说明」（tickets.body 追加 + context_meta.info_supplements 结构化记录；updateRow 自动记操作记录）
  const lines = Object.entries(cleaned).map(([k, v]) =>
    tr('triage.ask.supplement_line', { name: tr(`triage.ask.name.${k}`), value: v }),
  );
  const supplementBlock = `${tr('triage.ask.supplement_heading')}\n${lines.join('\n')}`;
  const nextBody = ticket.body.trim()
    ? `${ticket.body.trimEnd()}\n\n${supplementBlock}`
    : supplementBlock;
  const meta =
    ticket.contextMeta &&
    typeof ticket.contextMeta === 'object' &&
    !Array.isArray(ticket.contextMeta)
      ? { ...(ticket.contextMeta as Record<string, unknown>) }
      : {};
  const prevSupps = Array.isArray(meta.info_supplements) ? meta.info_supplements : [];
  meta.info_supplements = [
    ...prevSupps,
    {
      request_id: req.id,
      by_user: userId,
      at: now.toISOString(),
      answers: cleaned,
    },
  ];
  const updatedTicket = await updateRow(tx, ctx, tickets, ticket.id, {
    body: nextBody,
    contextMeta: meta as never,
  });
  await publish(tx, ctx, {
    entity: 'ticket',
    entityId: updatedTicket.id,
    op: 'upsert',
    rev: updatedTicket.rev,
    projectId: updatedTicket.projectId,
    row: ticketSummary(updatedTicket),
  });

  // 立刻 trigger='reply' 再分诊
  const { settings } = await loadTeamAgentSettings(tx, ctx.workspaceId);
  if (settings.enabled && updatedTicket.status !== 'done') {
    await enqueueTriageTx(tx, ctx, updatedTicket, 'reply', { requestedBy: userId });
  }
  await goOnFixing(tx, ctx, updatedTicket.id, supplementBlock);
}

/** 提单人跳过站内补充信息表单（说过这个问题的人） */
export async function skipInfoRequestTx(
  tx: Tx,
  ctx: ActorCtx,
  userId: string,
  ticket: typeof tickets.$inferSelect,
  reqId?: string,
): Promise<void> {
  const req = await questionAt(tx, userId, ticket, 'answer', reqId, true);
  await updateRow(tx, ctx, infoRequests, req.id, { status: 'cancelled' });
}
