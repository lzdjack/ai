// 统一执行（docs/10 §2.6、§13.2）：找到对象、查权限、看现在能不能做、去做、留记录，全在一个事务里。按钮、AI 都走这里。
import crypto from 'node:crypto';
import { canonicalJson, grants, type ActionState } from '@cloudcraft/core-protocol';
import { and, eq, sql } from 'drizzle-orm';
import { Value } from 'typebox/value';
import { guardOf, taintOf } from '../ai/guard.ts';
import type { Db, Tx } from '../db/client.ts';
import type { ClientSource, LoginClient, SpokenVia } from '../db/events.ts';
import { actionRuns } from '../db/schema/index.ts';
import { ApiFailure } from '../service/errors.ts';
import { sha256 } from '../service/auth-crypto.ts';
import { tr, type Locale } from '../service/i18n.ts';
import { spokenVia } from '../service/request-source.ts';
import { inWorkspace, permissionsOf } from '../service/iam-service.ts';
import { ACTIONS } from './index.ts';
import { takeBack, UNDO } from './undo.ts';
import {
  saidOf,
  type Action,
  type ActionCard,
  type ActionHost,
  type Refusal,
  type SpokenTurn,
  type TargetRow,
} from './define.ts';

export interface ActionWho {
  userId: string;
  ws: string;
}

/** 这次操作是怎么来的；都由服务端自己认，不听对方说 */
export interface ActionVia {
  /** 这次操作的编号：同一个编号再来一次，得到上次的结果 */
  key: string;
  clientSource: ClientSource;
  /** AI 照哪句话做的 */
  said?: { sessionId: string; entryId: number; via: SpokenVia | null };
  /** AI 做的：在哪个会话、第几回合，这一回合人说了什么，认没认定是他要做的 */
  turn?: { sessionId: string; no: number | undefined; said: string; sure: boolean };
  /** 拿哪把登录钥匙说的 */
  accessKey?: { id: string; name: string; tail: string };
  /** 出了确认卡的，谁点的，点的时候卡上写着什么 */
  confirmed?: { by: string; via: SpokenVia; card: ActionCard };
}

export interface ActionDone {
  /** 做的是哪个对象 */
  targetId: string;
  result: Record<string, unknown>;
  /** 早就做过了，这是上次的结果 */
  again: boolean;
  /** 这次 prepare 读回来的：只给按钮的接口用，不进记录、不给 AI；没读成的没有 */
  prepared?: unknown;
}

const mayDo = async (tx: Tx, userId: string, a: Action, projectId: string | null) =>
  !a.permission ||
  grants(await permissionsOf(tx, userId, (!a.whole_space && projectId) || undefined), a.permission);

/** 现在能不能做：权限和 check，页面变灰和执行前问的是同一个 */
async function refusalOf(
  tx: Tx,
  userId: string,
  a: Action,
  target: TargetRow,
  args: Record<string, unknown> | null,
): Promise<Refusal | null> {
  if (!(await mayDo(tx, userId, a, target.projectId)))
    return { status: 403, code: 'auth.forbidden' };
  return a.check(tx, userId, target, args);
}

const badArgs = (a: Action, args: Record<string, unknown>) =>
  Value.Check(a.input, args)
    ? null
    : new ApiFailure(400, 'action.bad_args', {
        problems: Value.Errors(a.input, args).map((e) => `${e.instancePath} ${e.message}`.trim()),
      });

/** 卡上写的话；`check` 时现在做不成的直接抛出原因，不拿它去问人 */
export async function cardOf(
  host: ActionHost,
  who: ActionWho,
  a: Action,
  args: Record<string, unknown>,
  check = false,
): Promise<ActionCard> {
  const bad = badArgs(a, args);
  if (bad) throw bad;
  return inWorkspace(host.db, who.userId, who.ws, async (tx) => {
    const target = await a.on.find(tx, saidOf(a, args), false);
    const no = check && (await refusalOf(tx, who.userId, a, target, args));
    if (no) throw new ApiFailure(no.status, no.code, no.data);
    return a.card(tx, who.userId, target, args, host);
  });
}

/** 要人自己填最后一步的：现在能不能做、先填好哪些；做不成的直接抛出原因 */
export async function formOf(
  host: ActionHost,
  who: ActionWho,
  a: Action,
  args: Record<string, unknown>,
) {
  const bad = badArgs(a, args);
  if (bad) throw bad;
  return inWorkspace(host.db, who.userId, who.ws, async (tx) => {
    const target = await a.on.find(tx, saidOf(a, args), false);
    const no = await refusalOf(tx, who.userId, a, target, args);
    if (no) throw new ApiFailure(no.status, no.code, no.data);
    return {
      action: a.id,
      ...(await a.card(tx, who.userId, target, args, host)),
      left: leftOf(a.id),
      values: await a.form!(tx, who.userId, target, args, host),
    };
  });
}

/** 事务外先读回来的；读不成的原因先留着，做过了的照样给上次的结果 */
async function preparedFor(
  host: ActionHost,
  who: ActionWho,
  a: Action,
  args: Record<string, unknown>,
): Promise<{ ok: unknown } | { no: unknown }> {
  if (!a.prepare) return { ok: undefined };
  try {
    const target = await inWorkspace(host.db, who.userId, who.ws, async (tx) => {
      const it = await a.on.find(tx, saidOf(a, args), false);
      const no = await refusalOf(tx, who.userId, a, it, args);
      if (no) throw new ApiFailure(no.status, no.code, no.data);
      return it;
    });
    return { ok: await a.prepare(host, who, target, args) };
  } catch (no) {
    return { no };
  }
}

/** 要人自己填的只留「填了」，内容不进记录 */
const withoutSecrets = (a: Action, args: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(args).map(([k, v]) => [k, a.by_person?.includes(k) ? true : v]),
  );

async function spokenIn(tx: Tx, { turn, said }: ActionVia): Promise<SpokenTurn | null> {
  if (!turn) return null;
  return {
    sessionId: turn.sessionId,
    entryId: said?.entryId ?? null,
    said: turn.said,
    sure: turn.sure,
    outside: (await taintOf(tx, turn.sessionId, turn.no)).length > 0,
  };
}

/** 人在哪里点的头：确认卡上点的，不然就是说这句话、点这个按钮的地方 */
const clientOf = (via: ActionVia): LoginClient =>
  (via.confirmed?.via ?? via.said?.via ?? spokenVia()) === 'mobile' ? 'mobile' : 'pc';

export async function runAction(
  host: ActionHost,
  who: ActionWho,
  a: Action,
  args: Record<string, unknown>,
  via: ActionVia,
): Promise<ActionDone> {
  const started = performance.now();
  const bad = badArgs(a, args);
  if (bad) throw bad;
  if (a.level === 'person' && via.clientSource === 'ai')
    throw new ApiFailure(409, 'action.by_person');
  // 先确认的，AI 送来时要有人点过的卡；人自己点按钮就是确认
  if (a.level === 'confirm' && via.clientSource === 'ai' && !via.confirmed)
    throw new ApiFailure(409, 'action.not_confirmed');
  const id = crypto.randomUUID();
  const digest = sha256(canonicalJson(withoutSecrets(a, args)));
  const before = await preparedFor(host, who, a, args);
  const prepared = 'ok' in before ? before.ok : undefined;
  return inWorkspace(
    host.db,
    who.userId,
    who.ws,
    async (tx, ctx) => {
      // 同一个编号同时到两次：后一次等前一次做完，再看有没有做过
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('cc:action'), hashtext(${`${who.ws}:${who.userId}:${via.key}`}))`,
      );
      const [done] = await tx
        .select()
        .from(actionRuns)
        .where(and(eq(actionRuns.userId, who.userId), eq(actionRuns.runKey, via.key)));
      if (done) {
        if (done.action !== a.id || done.argsDigest !== digest)
          throw new ApiFailure(409, 'action.key_reused');
        return { targetId: done.targetId, result: done.result, again: true, prepared };
      }
      if (via.clientSource === 'ai' && (await guardOf(tx)).read_only)
        throw new ApiFailure(403, 'ai.read_only');
      const target = await a.on.find(tx, saidOf(a, args), true);
      const no = await refusalOf(tx, who.userId, a, target, args);
      if (no) throw new ApiFailure(no.status, no.code, no.data);
      // 点的是卡上写的那些内容；出卡以后变了（换了环境、换了复测人）就不做，重新问
      if (
        via.confirmed &&
        canonicalJson(await a.card(tx, who.userId, target, args, host)) !==
          canonicalJson(via.confirmed.card)
      )
        throw new ApiFailure(409, 'action.card_changed');
      if ('no' in before) throw before.no;
      const result = await a.run(tx, ctx, who.userId, target, args, {
        host,
        prepared,
        client: clientOf(via),
        confirmedVia: via.confirmed?.via ?? null,
        spoken: await spokenIn(tx, via),
      });
      await tx.insert(actionRuns).values({
        id,
        workspaceId: who.ws,
        action: a.id,
        runKey: via.key,
        argsDigest: digest,
        userId: who.userId,
        projectId: target.projectId,
        targetType: a.on.type,
        targetId: target.id,
        clientSource: via.clientSource,
        saidVia: via.said?.via,
        accessKey: via.accessKey && {
          id: via.accessKey.id,
          name: via.accessKey.name,
          tail: via.accessKey.tail,
        },
        confirmedBy: via.confirmed?.by,
        confirmedVia: via.confirmed?.via,
        sessionId: via.said?.sessionId,
        entryId: via.said?.entryId,
        result,
        tookMs: Math.round(performance.now() - started),
      });
      return { targetId: target.id, result, again: false, prepared };
    },
    undefined,
    { clientSource: via.clientSource, requestId: id },
  );
}

/** 一个按钮按填的内容分成两个操作的；网络不好重送时，情况已经变了，还是上次那个 */
export async function runOneOf(
  host: ActionHost,
  who: ActionWho,
  pick: () => Promise<Action>,
  args: Record<string, unknown>,
  via: ActionVia,
): Promise<ActionDone> {
  const done = await inWorkspace(host.db, who.userId, who.ws, async (tx) =>
    tx
      .select({ action: actionRuns.action })
      .from(actionRuns)
      .where(and(eq(actionRuns.userId, who.userId), eq(actionRuns.runKey, via.key))),
  );
  const a = ACTIONS.find((x) => x.id === done[0]?.action) ?? (await pick());
  return runAction(host, who, a, args, via);
}

/** 撤回自己做过的一次；后来又被改过的不动，整次都不撤（docs/10 §6.8） */
export async function undoAction(
  db: Db,
  who: ActionWho,
  runId: string,
  clientSource: ClientSource,
): Promise<void> {
  const started = performance.now();
  const id = crypto.randomUUID();
  await inWorkspace(
    db,
    who.userId,
    who.ws,
    async (tx, ctx) => {
      if (clientSource === 'ai' && (await guardOf(tx)).read_only)
        throw new ApiFailure(403, 'ai.read_only');
      const [run] = await tx
        .select()
        .from(actionRuns)
        .where(and(eq(actionRuns.id, runId), eq(actionRuns.userId, who.userId)));
      if (!run) throw new ApiFailure(404, 'action.run_not_found');
      const a = ACTIONS.find((x) => x.id === run.action);
      if (!a?.undo) throw new ApiFailure(409, 'action.cannot_undo');
      if (!(await mayDo(tx, who.userId, a, run.projectId)))
        throw new ApiFailure(403, 'auth.forbidden');
      await takeBack(tx, ctx, a, run);
      await tx.insert(actionRuns).values({
        id,
        workspaceId: who.ws,
        action: UNDO,
        runKey: id,
        argsDigest: sha256(run.id),
        userId: who.userId,
        projectId: run.projectId,
        targetType: run.targetType,
        targetId: run.targetId,
        clientSource,
        result: { undoes: run.id },
        tookMs: Math.round(performance.now() - started),
      });
    },
    undefined,
    { clientSource, requestId: id },
  );
}

/** 那句话里要填的几项 */
const textOf = (data: unknown) => data as Record<string, string | number> | undefined;

/** 这个对象上登记过的操作，他现在能不能做；页面按它把按钮变灰 */
export function actionsOn(
  db: Db,
  who: ActionWho,
  type: string,
  id: string,
  locale: Locale,
): Promise<ActionState[]> {
  return inWorkspace(db, who.userId, who.ws, async (tx) => {
    const out: ActionState[] = [];
    for (const a of ACTIONS) {
      if (a.on.type !== type) continue;
      const no = await refusalOf(tx, who.userId, a, await a.on.find(tx, id, false), null);
      out.push({ id: a.id, can: !no, why: no && tr(`error.${no.code}`, textOf(no.data), locale) });
    }
    return out;
  });
}

/** 还要人填的几项（卡上的按钮没带打回的意见） */
export const missingOf = (a: Action, args: Record<string, unknown>): string[] =>
  ((a.input.required ?? []) as string[]).filter((k) => args[k] === undefined || args[k] === '');

/** 还差哪一步要人自己做 */
export const leftOf = (id: string, locale?: Locale) => tr(`action.${id}.left`, undefined, locale);

export const titleOf = (id: string, locale?: Locale) => tr(`action.${id}.title`, undefined, locale);
