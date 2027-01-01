// 一件事是哪一种：固定三种，AI 自己标、人能改，只用来查找和统计，走的是同一条路（docs/10 §17.7）。
// 名字和给 AI 的说明在词条 `item_kind.<kind>.name/hint`。
import { Type, type Static } from 'typebox';

export const TICKET_KINDS = ['bug', 'requirement', 'other'] as const;
export const TicketKind = Type.Enum([...TICKET_KINDS]);
export type TicketKind = Static<typeof TicketKind>;

/** 照什么验收：Bug 先复现再修，别的按验收标准 */
export const checksOf = (kind: string): 'acceptance' | 'repro' =>
  kind === 'bug' ? 'repro' : 'acceptance';
