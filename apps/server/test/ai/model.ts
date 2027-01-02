// AI 会话测试共用的假模型和工具。用户消息就是剧本：照着一批批调工具，最后说一句话；按对话里已有的批数决定下一步，
// 所以崩溃后重问会得到同样的回答。
import { num, obj, type ProviderStreams } from '@cloudcraft/durable-session';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  getCurrentTools,
} from '@cloudcraft/durable-session/testing';
import type { AiEffectClass } from '@cloudcraft/core-protocol';
import { defineAiTool, type AiTool } from '../../src/ai/tools.ts';
import type { Db } from '../../src/db/client.ts';

type ToolName = 'charge' | 'charge_as_told' | 'lookup' | 'slow' | 'broken' | 'peek';
/** 内置工具（core-tools.ts）要带自己的参数 */
type Call = ToolName | { name: string; args: Parameters<typeof fauxToolCall>[1] };
export interface Script {
  /** 一项是一批同时要求的调用 */
  calls: Call[][];
  say?: string;
  /** 第一批调用前模型自己说的话（确认卡上的「AI 说明」）；写在 calls 后面 */
  why?: string;
  /** 只是让这句话里有点别的内容，模型不看 */
  note?: string;
}
/** 整理旧对话时模型交回的摘要 */
export const SUMMARY = 'Summary of the earlier conversation.';
/** 交替来：单数步扣款（不可逆），双数步查询 */
export const steps = (n: number): Script => ({
  calls: Array.from({ length: n }, (_, i) => [i % 2 === 0 ? 'charge' : 'lookup']),
});

const faux = fauxProvider({ tokensPerSecond: 2000 });
type Step = Extract<Parameters<typeof faux.setResponses>[0][number], (...a: never[]) => unknown>;
type Messages = Parameters<Step>[0]['messages'];
const textOf = (m: Messages[number]) =>
  typeof m.content === 'string'
    ? m.content
    : m.content.map((b) => ('text' in b ? b.text : '')).join('');

/** 定时到点的那条输入里，剧本是「每次做什么」那一行（ai-routine-service.ts runText） */
const JOB = 'Job, as the person confirmed it: ';
/** 结果卡上点了按钮（refs.ts refLine）：照引用调一次那个工具 */
const BUTTON = /<reference card_button="[^"]*" run="([^"]+)" args="([^"]*)"/;
/** 系统说事情到哪了（report.ts reportText）的回合照这段剧本走，测试自己换 */
export const onReport: { script: Script } = { script: { calls: [], say: 'told' } };
/** 系统投进来的别的话（任务单、材料）怎么应，测试自己给；不给就当没有剧本 */
export const onText: { script?: (text: string) => Script | undefined } = {};
/** 消息里的剧本：用户消息本身（引用和文字附件附在后面），点了的按钮，或定时输入里的那一行 */
function scriptOf(text: string): string | undefined {
  if (text.startsWith('{"calls"')) return text.split('\n\n')[0];
  if (text.startsWith('<system_note>\nReport:')) return JSON.stringify(onReport.script);
  const own = onText.script?.(text);
  if (own) return JSON.stringify(own);
  const button = BUTTON.exec(text);
  if (button)
    return JSON.stringify({
      calls: [[{ name: button[1]!, args: JSON.parse(button[2]!.replaceAll("'", '"')) }]],
      say: 'Done.',
    } satisfies Script);
  const line = text.split('\n').find((l) => l.startsWith(`${JOB}{"calls"`));
  return line?.slice(JOB.length);
}

/** 每次请求收到的对话和工具，测试看模型到底读到了什么 */
export const asked: { text: string; system: string; messages: string[]; tools: string[] }[] = [];
const step: Step = (context) => {
  faux.appendResponses([step]);
  const at = context.messages.findLastIndex(
    (m) => m.role === 'user' && scriptOf(textOf(m)) !== undefined,
  );
  // 整理旧对话的请求：对话被转成一段文字交给模型，没有剧本
  if (at < 0) return fauxAssistantMessage([fauxText(SUMMARY)]);
  const script = JSON.parse(scriptOf(textOf(context.messages[at]!))!) as Script;
  asked.push({
    text: textOf(context.messages[at]!),
    system: context.messages
      .flatMap((m) => (m.role === 'system' ? Object.values(m.sections ?? {}) : []))
      .join('\n'),
    messages: context.messages.map((m) => `${m.role}: ${textOf(m)}`),
    tools: getCurrentTools(context.messages).map((x) => x.name),
  });
  const done = context.messages
    .slice(at)
    .filter((m) => m.role === 'assistant' && m.content.some((b) => b.type === 'toolCall')).length;
  const next = script.calls[done];
  if (!next) return fauxAssistantMessage([fauxText(script.say ?? 'ok')]);
  // 参数里的 "$call:N" 换成这段剧本第 N 次调用的编号（模型看到的那个），卡上的数字靠它注明出处
  const ids = context.messages
    .slice(at)
    .flatMap((m) => (m.role === 'assistant' ? m.content : []))
    .flatMap((b) => (b.type === 'toolCall' ? [b.id] : []));
  const cite = (v: unknown): unknown =>
    typeof v === 'string'
      ? v.replace(/^\$call:(\d+)$/, (_, n: string) => ids[Number(n)] ?? v)
      : Array.isArray(v)
        ? v.map(cite)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cite(x)]))
          : v;
  return fauxAssistantMessage(
    [
      ...(script.why && done === 0 ? [fauxText(script.why)] : []),
      ...next.map((c) =>
        typeof c === 'string'
          ? fauxToolCall(c, { step: c === 'broken' ? 0 : done })
          : fauxToolCall(c.name, cite(c.args) as typeof c.args),
      ),
    ],
    { stopReason: 'toolUse' },
  );
};
faux.setResponses([step]);
export const scriptedModel: ProviderStreams = faux.provider;

/** `peek` 现在有几个在跑、最多同时几个 */
export const peeks = { now: 0, most: 0 };

/**
 * 扣款和查询都在「外部世界」记一笔；slow 要跑一阵（给了 `hold` 就一直等到它兑现），收到停止就停；broken 每次都失败
 */
export function testTools(
  db: Db,
  worker: string,
  o: { slowMs?: number; hold?: Promise<unknown> } = {},
): AiTool[] {
  const tool = (
    name: ToolName,
    effect: AiEffectClass,
    run: (signal: AbortSignal) => Promise<void> = async () => {},
    effectOf?: AiTool['effectOf'],
  ) =>
    defineAiTool({
      name,
      version: '1',
      description: name,
      parameters: obj({ step: num() }),
      effect,
      effectOf,
      describe: (a) => `${name} ${a.step}`,
      async run(a, call) {
        await run(call.signal);
        await db.pool.query(
          'insert into test_effects (session_id, call_key, tool, worker) values ($1, $2, $3, $4)',
          [call.sessionId, call.idempotencyKey, name, worker],
        );
        return { text: `${name} ${a.step} done` };
      },
    });
  return [
    tool('charge', 'irreversible'),
    // 像「做操作」那样，按参数才知道不可逆
    tool('charge_as_told', 'irreversible', undefined, () => ({ effect: 'irreversible' })),
    tool('lookup', 'read'),
    // 只查看，要跑一阵
    tool('peek', 'read', async () => {
      peeks.most = Math.max(peeks.most, ++peeks.now);
      await o.hold;
      peeks.now--;
    }),
    tool(
      'slow',
      'idempotent',
      (signal) =>
        new Promise((resolve, reject) => {
          const timer = o.hold ? undefined : setTimeout(resolve, o.slowMs ?? 400);
          void o.hold?.then(() => resolve());
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(signal.reason as Error);
          });
        }),
    ),
    tool('broken', 'idempotent', () => Promise.reject(new Error('nope'))),
  ];
}
