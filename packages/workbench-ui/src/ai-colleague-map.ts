// 对话页用到的整理：单号怎么写、哪一段回答下面有重答和版本。
import type { AiItem, TicketSummary } from '@cloudcraft/core-protocol';

/** 工单在界面上的名字：采集来的用原平台编号 */
export const ticketNo = (x: Pick<TicketSummary, 'no' | 'source'>) => x.source?.external_key ?? x.no;

/** 回答下面那行小操作（重答、版本）只在一次回答的最后一段下面出现：那一段 → 它回答的是哪句用户的话 */
export function answerEnds(items: AiItem[]): Map<number, AiItem | null> {
  const out = new Map<number, AiItem | null>();
  let user: AiItem | null = null;
  let last: AiItem | null = null;
  const close = () => {
    if (last) out.set(last.id, user);
    last = null;
  };
  for (const x of items) {
    if (x.kind === 'user') {
      close();
      user = x;
    } else if (x.kind === 'assistant') last = x;
    else if (x.kind === 'segment') {
      close();
      user = null;
    }
  }
  close();
  return out;
}
