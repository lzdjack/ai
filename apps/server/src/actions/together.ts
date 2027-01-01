// 两件合成一件做的确认卡（docs/10 §17.13 第 27 条）：单子和单子、没有单号的任务，写的是同样几行。
import type { AiCardField } from '@cloudcraft/core-protocol';
import type { Tx } from '../db/client.ts';
import { tr } from '../service/i18n.ts';
import { codeOf, pieceName, pieceReady, pieceShort, type Pair } from '../service/merge-service.ts';
import { field } from './item/ticket.ts';

export async function togetherFields(tx: Tx, { gone, kept }: Pair): Promise<AiCardField[]> {
  const pushed = await codeOf(tx, gone);
  return [
    field('keep', pieceName(kept)),
    field('stop', pieceName(gone)),
    field(
      'stop_code',
      pushed.length
        ? tr('ai.card.together.pushed', {
            at: pushed.map((x) => `${x.repo} ${x.branch}`).join(tr('ob.list_sep')),
          })
        : tr('ai.card.together.not_pushed'),
    ),
    field(
      'after',
      tr('ai.card.together.after', { gone: pieceShort(gone), kept: pieceShort(kept) }),
    ),
    ...(pieceReady(kept)
      ? [field('note', tr(`ai.card.together.ready_${kept.type}`, { kept: pieceShort(kept) }))]
      : []),
  ];
}
