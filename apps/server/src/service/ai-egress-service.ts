// 服务端电脑的出网规则（docs/06 §16.2 D9、§16.13，AC4d-3）：能管空间的人改，成员只能看。带密钥的规则把真值
// 存进 secret_items（数据加密空间里由客户端封好，出口代理解不开，这条规则的请求就会被拦下）；页面上只看得到末四位。
// 出口代理记下的换值和拦截，能管空间的人看全部，成员只看自己的电脑。
import {
  AI_EGRESS_DEFAULT_UPLOAD_MB,
  AI_EGRESS_RESERVED_ENV,
  type AiEgressEvent,
  type AiEgressRule,
  type AiEgressView,
  type UpdateAiEgressRequest,
} from '@cloudcraft/core-protocol';
import { desc, eq, inArray } from 'drizzle-orm';
import crypto from 'node:crypto';
import type { Db, Tx } from '../db/client.ts';
import {
  aiEgressEvents,
  aiEnvironments,
  aiSettings,
  secretItems,
  type AiEgressStored,
} from '../db/schema/index.ts';
import { insertRow, updateRow } from '../db/write.ts';
import { canEdit, need, rowToChange } from './ai-settings-service.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { secretColumns } from './secrets.ts';

const RECENT = 20;
const RESERVED: ReadonlySet<string> = new Set(AI_EGRESS_RESERVED_ENV);

export async function getAiEgress(db: Db, userId: string, ws: string): Promise<AiEgressView> {
  return inWorkspace(db, userId, ws, (tx) => view(tx, userId));
}

async function view(tx: Tx, userId: string): Promise<AiEgressView> {
  const admin = await canEdit(tx, userId);
  const [row] = await tx
    .select({ rev: aiSettings.rev, egress: aiSettings.egress })
    .from(aiSettings);
  const stored = row?.egress ?? null;
  const ids = (stored?.rules ?? []).flatMap((r) => (r.secret_id ? [r.secret_id] : []));
  const hints = ids.length
    ? await tx
        .select({ id: secretItems.id, hint: secretItems.hint })
        .from(secretItems)
        .where(inArray(secretItems.id, ids))
    : [];
  const events = await tx
    .select({ e: aiEgressEvents })
    .from(aiEgressEvents)
    .innerJoin(aiEnvironments, eq(aiEnvironments.id, aiEgressEvents.envId))
    .where(admin ? undefined : eq(aiEnvironments.ownerUserId, userId))
    .orderBy(desc(aiEgressEvents.createdAt))
    .limit(RECENT);
  return {
    rev: row?.rev ?? 0,
    can_edit: admin,
    upload_limit_mb: stored?.upload_limit_mb ?? AI_EGRESS_DEFAULT_UPLOAD_MB,
    rules: (stored?.rules ?? []).map((r): AiEgressRule => ({
      id: r.id,
      host: r.host,
      path_prefix: r.path_prefix,
      write: r.write,
      kinds: r.kinds,
      secret:
        r.secret_env && r.secret_id
          ? { env: r.secret_env, hint: hints.find((h) => h.id === r.secret_id)?.hint ?? '' }
          : null,
      note: r.note,
    })),
    recent: events.map(({ e }): AiEgressEvent => ({
      id: e.id,
      computer_kind: e.computerKind,
      method: e.method,
      host: e.host,
      path: e.path,
      outcome: e.outcome as AiEgressEvent['outcome'],
      reason: e.reason,
      reason_text: e.reason ? tr(`ai_egress.${e.reason.replace(/^egress\./, '')}`) : null,
      at: e.createdAt.toISOString(),
    })),
  };
}

export async function updateAiEgress(
  db: Db,
  masterKey: Buffer,
  userId: string,
  ws: string,
  req: UpdateAiEgressRequest,
): Promise<AiEgressView> {
  const envs = new Set<string>();
  for (const r of req.rules) {
    if (!r.secret_env) continue;
    if (RESERVED.has(r.secret_env) || r.secret_env.startsWith('CC_'))
      throw new ApiFailure(400, 'ai_egress.env_reserved', { env: r.secret_env });
    if (envs.has(r.secret_env))
      throw new ApiFailure(400, 'ai_egress.env_repeated', { env: r.secret_env });
    envs.add(r.secret_env);
  }
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    await need(tx, userId);
    const { s } = await rowToChange(tx, ctx);
    const before = s.egress?.rules ?? [];
    const kept = new Set<string>();
    const rules: AiEgressStored['rules'] = [];
    for (const r of req.rules) {
      const id = r.id ?? crypto.randomUUID();
      const old = before.find((b) => b.id === id);
      let secretId: string | null = null;
      if (r.secret_env) {
        if (r.secret_value) {
          const cols = await secretColumns(tx, masterKey, { value: r.secret_value });
          secretId = (
            await insertRow(tx, ctx, secretItems, {
              credentialClass: 'workspace_secret',
              ...cols,
            })
          ).id;
        } else if (old?.secret_id) {
          secretId = old.secret_id;
          kept.add(secretId);
        } else throw new ApiFailure(400, 'ai_egress.secret_required', { host: r.host });
      }
      rules.push({
        id,
        host: r.host.toLowerCase(),
        path_prefix: r.path_prefix,
        write: r.write,
        kinds: r.kinds,
        secret_env: r.secret_env,
        secret_id: secretId,
        note: r.note.trim(),
      });
    }
    await updateRow(
      tx,
      ctx,
      aiSettings,
      s.id,
      { egress: { upload_limit_mb: req.upload_limit_mb, rules } },
      { expectedRev: req.rev },
    );
    // values no rule uses any more are wiped
    for (const b of before)
      if (b.secret_id && !kept.has(b.secret_id))
        await updateRow(
          tx,
          ctx,
          secretItems,
          b.secret_id,
          { ciphertext: null, wrappedDek: null, rotationState: 'revoked_purged' } as never,
          { revertMode: 'non_revertible' },
        );
    return view(tx, userId);
  });
}
