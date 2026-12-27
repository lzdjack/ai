// 点了结果卡或团队界面上的按钮（docs/10 §4.3）：登记过的操作直接做，不经过 AI；还差人写的（打回的意见）、要人先看清再点的（发测试），到那张单上办；
// 别的照旧交给 AI。
import type { AiRef } from '@cloudcraft/core-protocol';
import type { AiCalls } from './ai-data.ts';

/** 到那张单上接着办：填打回的意见、看好发到哪再点「发测试」；`action` 是登记的那个操作 */
export type Fill = (ticketId: string, action: string) => void;

/** 没拿到结果的那次再点还是同一个编号，不会做两遍 */
const unsettled = new Map<string, string>();

/** 做完了给一句话，到别处接着办的给 null */
export async function pressCard(
  calls: Pick<AiCalls, 'press'>,
  ref: AiRef,
  next: { fill: Fill; ask: () => Promise<unknown> },
): Promise<string | null> {
  const which = JSON.stringify(ref);
  const key = unsettled.get(which) ?? crypto.randomUUID();
  unsettled.set(which, key);
  const r = await calls.press(ref, key);
  unsettled.delete(which);
  if (r.outcome === 'fill') next.fill(r.ticket_id!, r.action!);
  if (r.outcome === 'ask') await next.ask();
  return r.text;
}
