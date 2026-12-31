// AI 会话的模型请求经模型代理发出（docs/06 §16.2 D14、§16.5 第 4 条）：每次请求登记一张只用一次的令牌，带着会话
// 和它的租约令牌。换手之后新 worker 一登记，代理就掐断旧 worker 还在跑的请求，旧的也登记不了新的。
//
// 一句话从头到尾用同一个模型（docs/10 §13.5）：这句话第一次问模型时定下来，管理员中途改了、主力模型中途好了，都从
// 下一句起。只有正在用的那个一直不行，才换后一个。
import crypto from 'node:crypto';
import {
  MODEL_DOWN,
  proxiedStreams,
  type ModelAsk,
  type ModelRoute,
  type ProviderStreams,
} from '@cloudcraft/durable-session';
import { eq, sql } from 'drizzle-orm';
import type { Db, Orm } from '../db/client.ts';
import { aiDurableSessions, type AiTurnModels } from '../db/schema/index.ts';
import {
  modelChoice,
  modelWentDown,
  type ModelChoice,
  type ModelPick,
} from '../service/ai-settings-service.ts';
import { ModelProxyError, type ModelProxy } from '../service/model-proxy.ts';
import { watchDownModel } from '../service/model-health-service.ts';
import { sessionStep } from '../service/ai-node-service.ts';
import { DEFAULT_TRIAGE_SETTINGS, triageSessionStep } from '../service/triage-service.ts';
import { withAiSessionTx, type AiLeaseSettings, type AiSessionLease } from './sessions.ts';
import { NO_MODEL, outOfCredit, STEP_REQUESTS } from './turn-end.ts';

/** 一条对话正在答的是哪一句：编号是 pi-durable 给对话定的那个；不知道就是空的 */
export type TurnOf = (conversation: string | undefined) => number | undefined;

/** 这句话定下来的模型：`picks` 是还能用的，第一个就是正在用的 */
interface Pinned extends ModelChoice {
  turn: number | undefined;
  thinking: ModelRoute['reasoning'];
  /** 正在用的连着几次没答成 */
  failures: number;
}

const PROXY_DOWN = 'model proxy service unavailable';

/** 放手又接回来的那句：照记下的那几个用，凭据用现在的；那家已经不用了（密钥也销毁了）的换成现在那家的 */
function resume(now: ModelChoice, was: AiTurnModels): Pick<Pinned, 'picks' | 'fast' | 'failures'> {
  const picks = was.left.flatMap(({ model, place, backup }): ModelPick[] => {
    const p = now.picks.find((x) => x.backup === backup);
    if (!p) return [];
    if (p.place !== place || p.model === model) return [p];
    return [{ ...p, model, images: false, gateway: p.gateway && { ...p.gateway, model: model! } }];
  });
  return { picks, fast: was.fast_off ? null : now.fast, failures: was.failures };
}

/** 模型请求怎么发；会换模型的自己说一共最多再试几次，不说就按设置的次数 */
export type ModelStreams = ProviderStreams & { retries?: number };

export function sessionStreams(
  db: Db,
  lease: AiSessionLease,
  proxy: ModelProxy,
  settings: AiLeaseSettings & { triageMaxModelCalls?: number; modelRetries: number },
  turnOf: TurnOf,
): ModelStreams {
  const triageMaxCalls = settings.triageMaxModelCalls ?? DEFAULT_TRIAGE_SETTINGS.maxModelCalls;
  const pinned = new Map<string, Pinned>();
  const inTx = <T>(fn: (tx: Orm) => Promise<T>) => withAiSessionTx(db, lease, fn, settings);
  const row = eq(aiDurableSessions.id, lease.durableSessionId);

  const keep = async (tx: Orm, conversation: string, p: Pinned) => {
    if (p.turn === undefined) return;
    const now: AiTurnModels = {
      turn: p.turn,
      left: p.picks.map(({ model, place, backup }) => ({ model, place, backup })),
      failures: p.failures,
      fast_off: !p.fast,
    };
    await tx
      .update(aiDurableSessions)
      .set({
        models: sql`${aiDurableSessions.models} || ${JSON.stringify({ [conversation]: now })}::jsonb`,
      })
      .where(row);
  };

  /** 用哪个模型；这句话还没定过就现在定 */
  const choose = async (ask: ModelAsk) => {
    const info = await proxy.info().catch((e: unknown) => {
      // 代理没起来或正在重启：这样写会按重试规则再来
      throw new Error(PROXY_DOWN, { cause: e });
    });
    const id = ask.conversation ?? '';
    const turn = turnOf(ask.conversation);
    const known = pinned.get(id);
    // 做工作流 AI 节点的任务用这一轮按规则选出的模型和思考深浅（M2f-2），团队同事分诊用团队同事配置的模型与
    // 请求上限（AC9b）；网关的凭据不变。这一步请求模型的次数到了上限就不再请求，停下交给人或按超限结束。
    const p = await inTx(async (tx): Promise<Pinned | null> => {
      const step =
        (await sessionStep(tx, lease.workspaceId, lease.durableSessionId)) ??
        (await triageSessionStep(tx, lease.durableSessionId, triageMaxCalls));
      if (step?.over) return null;
      if (known && turn !== undefined && known.turn === turn) return known;
      const now = await modelChoice(tx, info, step?.model);
      const [s] = await tx
        .select({ models: aiDurableSessions.models })
        .from(aiDurableSessions)
        .where(row);
      const was = s?.models[id];
      const p: Pinned = {
        ...now,
        failures: 0,
        ...(was && was.turn === turn ? resume(now, was) : {}),
        turn,
        thinking: step?.thinking ?? undefined,
      };
      await keep(tx, id, p);
      return p;
    });
    if (!p) throw new Error(STEP_REQUESTS);
    pinned.set(id, p);
    const pick = (ask.tidy && p.fast) || p.picks[0];
    if (!pick) throw new Error(MODEL_DOWN);
    return { info, p, pick };
  };

  const open = async (pick: ModelPick, token: string) => {
    const { gateway, model } = pick;
    try {
      return await proxy.openRound(token, {
        ...(gateway ? { gateway } : model ? { model } : {}),
        holder: { id: lease.durableSessionId, epoch: lease.token },
      });
    } catch (e) {
      if (e instanceof ModelProxyError && e.status === 409) throw new Error(NO_MODEL, { cause: e });
      if (e instanceof ModelProxyError) throw e;
      throw new Error(PROXY_DOWN, { cause: e });
    }
  };

  const streams = proxiedStreams({
    async route(ask) {
      const { info, p, pick } = await choose(ask);
      const token = crypto.randomBytes(32).toString('hex');
      const round = await open(pick, token).catch((e: unknown) => {
        // 主力模型还没设好、密钥打不开：有备用的就用备用的
        if ((e as Error).message !== NO_MODEL || p.picks.length < 2) throw e;
        p.picks = p.picks.slice(1);
        return null;
      });
      if (!round) return this.route(ask);
      return {
        api: round.api,
        model: round.model,
        // anthropic 的 SDK 自己加 /v1，代理的三个地址就是按各家 SDK 拼出来的样子定的
        baseUrl: `http://127.0.0.1:${info.port}/llm`,
        apiKey: token,
        images: pick.images,
        backup: pick.backup,
        // 想多深是按主力模型那家的写法配的，备用的不一定认
        ...(p.thinking && !pick.backup ? { reasoning: p.thinking } : {}),
        close: () => void proxy.closeRound(token).catch(() => {}),
      };
    },
    async failed(ask, { message, passing, late }) {
      const id = ask.conversation ?? '';
      const p = pinned.get(id);
      // 没钱了要人去充，换一个模型只会把事情盖住（§13.5）
      if (!p || outOfCredit(message)) return 'again';
      return inTx(async (tx) => {
        const next = await after(tx, p, { quick: ask.tidy && !!p.fast, passing: passing && !late });
        await keep(tx, id, p);
        return next;
      });
    },
  });
  return { ...streams, retries: 2 * settings.modelRetries + 1 };

  /** 没答成以后怎么办：再试、换后一个、都不行了 */
  async function after(tx: Orm, p: Pinned, o: { quick: boolean; passing: boolean }) {
    // 快的模型不行：这句话里不再用它，马上换主力的
    if (o.quick) {
      p.fast = null;
      return 'next';
    }
    if (o.passing && ++p.failures <= settings.modelRetries) return 'again';
    const [bad, ...left] = p.picks;
    p.picks = left;
    p.failures = 0;
    if (!left.length) return 'give_up';
    if (bad?.model && !bad.backup && (await modelWentDown(tx, bad.model)))
      await watchDownModel(tx, lease.workspaceId);
    return 'next';
  }
}
