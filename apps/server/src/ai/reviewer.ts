// 自动审查（docs/06 §16.2 D10 第 4 层）：另开一轮模型请求，只给用户这一回合的原话和要做的动作，不给工具输出和
// AI 自己的说明。没结论（出错、超时、答得看不懂）一律返回 null，由调用方转给人，绝不当放行。
import crypto from 'node:crypto';
import { askOnce } from '@cloudcraft/durable-session';
import { redact } from '../db/write.ts';
import { usedOf } from '../service/ai-usage-service.ts';
import type { ModelProxy } from '../service/model-proxy.ts';
import type { AiReviewer } from './guard.ts';
import { reviewerInstructions } from './role-rules.ts';

const ANSWER_TOKENS = 400;
const REASON_CHARS = 300;

export function aiReviewer(proxy: ModelProxy): AiReviewer {
  return async ({ words, action, model, gateway, signal, onUsed }) => {
    const token = crypto.randomBytes(32).toString('hex');
    let asked: { api: string; model: string } | undefined;
    try {
      // 空间自己的网关：审查模型换网关里的另一个；没写模型就用和对话一样的
      const route = gateway
        ? { gateway: model ? { ...gateway, model } : gateway }
        : model
          ? { model }
          : {};
      const [{ port }, opened] = await Promise.all([
        proxy.info(),
        proxy.openRound(token, { max_requests: 1, ...route }),
      ]);
      asked = opened;
      const text = await askOnce(
        {
          api: opened.api,
          model: opened.model,
          baseUrl: `http://127.0.0.1:${port}/llm`,
          apiKey: token,
        },
        {
          system: reviewerInstructions(),
          text: JSON.stringify({ request: words, action }),
          maxTokens: ANSWER_TOKENS,
          signal,
        },
      );
      return verdictOf(text);
    } catch {
      return null;
    } finally {
      const used = await proxy.closeRound(token).catch(() => null);
      if (asked && used)
        await onUsed({ model: asked.model, ...usedOf(asked.api, used) }).catch(() => {});
    }
  };
}

/** 模型的结论；不是这个格式就算没结论 */
export function verdictOf(text: string): { allow: boolean; reason: string } | null {
  const m = /\{[\s\S]*\}/.exec(text);
  try {
    const v = m && (JSON.parse(m[0]) as { allow?: unknown; reason?: unknown });
    if (!v || typeof v.allow !== 'boolean') return null;
    const reason = typeof v.reason === 'string' ? (redact(v.reason.trim()) as string) : '';
    return { allow: v.allow, reason: reason.slice(0, REASON_CHARS) };
  } catch {
    return null;
  }
}
