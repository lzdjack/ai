// 给工单加图片。页面先把文件存好再来这里登记；人在对话里发的图已经存着，给它的编号就行。做事的代码在 service/evidence-service.ts。
import { ATTACHMENTS_PER_REQUEST } from '@cloudcraft/core-protocol';
import { Type, type Static } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { ApiFailure } from '../../service/errors.ts';
import { attachIn, detachIn, picturesNamed, ticketRound } from '../../service/evidence-service.ts';
import { tr } from '../../service/i18n.ts';
import { ticketNo } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field, itemCard, ItemRef, TICKET } from './ticket.ts';

const Input = Type.Object(
  {
    item: ItemRef,
    files: Type.Optional(
      Type.Array(Type.String({ format: 'uuid' }), {
        minItems: 1,
        maxItems: ATTACHMENTS_PER_REQUEST,
        description: '人在对话里发的图片的编号（file_ids）',
      }),
    ),
    /** 页面刚存好的那一个 */
    stored: Type.Optional(
      Type.Object({
        name: Type.String(),
        sha256: Type.String(),
        contentType: Type.String(),
        sizeBytes: Type.Integer(),
      }),
    ),
  },
  { additionalProperties: false },
);
async function filesOf(tx: Tx, userId: string, a: Static<typeof Input>) {
  if (a.stored) return [a.stored];
  if (!a.files) throw new ApiFailure(400, 'attachment.none_given');
  return picturesNamed(tx, userId, a.files);
}

export const addAttachment = defineAction({
  id: 'item.add_attachment',
  edits_item: true,
  page: 'tickets',
  description: '把人在对话里发的图片加到一张工单上，只收 JPEG 和 PNG。',
  use_when: '人发了截图，说加到哪张单上。',
  not_for: '提一个新问题时带的图；录屏和别的文件。',
  examples: [
    { say: '把这张截图加到 M-8', args: { item: 'M-8' } },
    { say: 'M-12 补一张图', args: { item: 'M-12' } },
  ],
  input: Input,
  page_only: ['stored'],
  level: 'undoable',
  no_rev: 'new',
  permission: null,
  on: TICKET,
  ref: 'item',
  check: (tx, userId, t, a) =>
    refusalFrom(async () => {
      await ticketRound(tx, t.id);
      if (a) await filesOf(tx, userId, a);
    }),
  async run(tx, ctx, userId, t, a) {
    const files = await attachIn(tx, ctx, userId, t.id, await filesOf(tx, userId, a));
    return { item: ticketNo(t), files, count: files.length };
  },
  undo: (tx, ctx, run) =>
    detachIn(
      tx,
      ctx,
      ctx.actorUserId!,
      (run.result.files as { id: string }[]).map((f) => f.id),
    ),
  async card(tx, userId, t, a) {
    const files = await filesOf(tx, userId, a);
    return itemCard('item.add_attachment', t, [
      field('files', files.map((f) => f.name).join(tr('ob.list_sep'))),
    ]);
  },
});
