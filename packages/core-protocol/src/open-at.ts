// 打开工作台的哪里（docs/10 §3.6）：AI 的「打开页面、打开事项、筛选」做完带着它，界面照它真的打开；没有界面的拿到一个能打开的地址。
import { Type, type Static } from 'typebox';
import { TicketKind } from './ticket-kinds.ts';
import { ITEM_PHASES } from './api-tickets.ts';
import { Nullable } from './schema-kit.ts';
import { WorkRef } from './work.ts';

const uuid = Type.String({ format: 'uuid' });

/** home 是全局 AI，project 是一个项目（它的对话和任务），work 是全部任务；别的是左边的几个模块和「设置」里的每一页 */
export const WORKBENCH_PAGES = [
  'home',
  'project',
  'work',
  'releases',
  'skills',
  'plugins',
  'project_settings',
  'ai',
  'runners',
  'connectors',
  'sources',
  'members',
  'account',
  'notify',
] as const;
export type WorkbenchPage = (typeof WORKBENCH_PAGES)[number];

/** 打开一件任务以后停在哪个标签 */
export const ITEM_TABS = ['chat', 'code', 'evidence', 'log', 'release'] as const;
export type ItemTab = (typeof ITEM_TABS)[number];

/** 全部任务里只看哪些；都空着就是不筛 */
export const ItemFilterAt = Type.Object({
  scope: Type.Enum(['mine', 'all']),
  kind: Nullable(TicketKind),
  /** 没开始、进行中、等人、做完了，哪种事项都这么分（§8.5） */
  phase: Nullable(Type.Enum([...ITEM_PHASES])),
  label: Nullable(Type.String({ maxLength: 40 })),
  /** 原单带来的字段：同一字段的几个值是「或」，不同字段是「且」；值的编号为空是「没填」 */
  fields: Type.Array(
    Type.Object({
      connector_id: uuid,
      key: Type.String(),
      name: Type.String(),
      values: Type.Array(Type.Object({ id: Type.String(), text: Type.String() })),
    }),
  ),
});
export type ItemFilterAt = Static<typeof ItemFilterAt>;

export const OpenAt = Type.Object({
  page: Type.Enum([...WORKBENCH_PAGES]),
  /** project 是哪个项目；「设置 · 项目」里停在哪个项目 */
  project_id: Type.Optional(uuid),
  /** 打开哪一件任务、停在哪个标签 */
  work: Type.Optional(WorkRef),
  tab: Type.Optional(Type.Enum([...ITEM_TABS])),
  /** 全部任务换成这样筛 */
  filter: Type.Optional(ItemFilterAt),
});
export type OpenAt = Static<typeof OpenAt>;

/** 对话里的一行：打开的是哪里 */
export const AiOpen = Type.Object({ ...OpenAt.properties, name: Type.String() });
export type AiOpen = Static<typeof AiOpen>;
