// 会话里的一次模型回答用了多少（docs/10 §12.5），记到说话的人、那把登录钥匙和要做的操作上。
import type { AiUsageSource } from '@cloudcraft/core-protocol';
import type { AssistantMessage } from '@cloudcraft/durable-session';
import type { Orm } from '../db/client.ts';
import { countUsage } from '../service/ai-usage-service.ts';
import { DO_ACTION } from './action-names.ts';
import type { AiToolSession } from './tools.ts';

const sourceOf = (s: AiToolSession): AiUsageSource =>
  s.kind === 'task'
    ? 'task'
    : s.kind === 'routine_run'
      ? 'routine'
      : s.kind !== 'triage'
        ? 'talk'
        : s.aboutKind === 'request'
          ? 'find'
          : 'triage';

export function countAnswer(
  tx: Orm,
  workspaceId: string,
  s: AiToolSession,
  answer: AssistantMessage,
): Promise<void> {
  const { usage } = answer;
  const actions = answer.content.flatMap((b) =>
    b.type !== 'toolCall'
      ? []
      : [
          b.name === DO_ACTION
            ? String((b.arguments as { action?: unknown }).action ?? b.name)
            : b.name,
        ],
  );
  return countUsage(tx, workspaceId, {
    userId: s.ownerUserId,
    accessKeyId: s.key?.id ?? null,
    source: sourceOf(s),
    actions: [...new Set(actions)],
    model: answer.model,
    input: usage.input + usage.cacheWrite,
    cacheRead: usage.cacheRead,
    output: usage.output,
  });
}
