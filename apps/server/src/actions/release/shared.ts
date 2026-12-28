// 发布的几个操作共用的几样。
import { MergeReviewRequest } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { field } from '../item/ticket.ts';
import { tr } from '../../service/i18n.ts';

export const Comment = Type.Optional(
  Type.String({ maxLength: 5000, description: '人说的意见；没说就不写' }),
);
/** 打回时要说原因的两个操作：通过的意见可以不写 */
export const Reason = Type.Optional(
  Type.String({
    maxLength: 5000,
    description: '哪里不对，用人的原话，会原样交给修单的 AI；不通过时必填，人没说就先问',
  }),
);
/** 页面上那个按钮选的：从哪一步开始重做 */
export const RestartFrom = MergeReviewRequest.properties.restart_from;

export const said = (comment: string | undefined) =>
  comment?.trim() ? [field('comment', comment)] : [];
export const names = (list: readonly string[]) => list.join(tr('ob.list_sep'));
