// 找操作（docs/10 §4.3）：拿人说的一句话，在自带的操作和插件给 AI 用的功能里一起找最像的几个。名字、描述、什么时候用、
// 例子都算；「不管什么」不算，那里写的正是别的操作。
import { bestTold } from '../repo/relevance.ts';
import { inRead, type LookupCtx } from '../service/assistant-tools.ts';
import { pluginNameOf, pluginTools } from '../service/assistant-plugins.ts';
import type { AssistantTool } from '../service/plugin-call-service.ts';
import type { Action } from './define.ts';
import { ACTIONS } from './index.ts';
import { titleOf } from './run.ts';

export type Found = { id: string } & ({ own: Action } | { plugin: AssistantTool });

/** 单号每句话都不一样，留着只会和别的例子里的单号碰上 */
const REF = /[a-z][a-z0-9]*-\d+/gi;

const linesOf = (x: Found): string[] =>
  'own' in x
    ? [
        titleOf(x.own.id, 'zh-CN'),
        titleOf(x.own.id, 'en-US'),
        x.own.description,
        x.own.use_when,
        ...x.own.examples.map((e) => e.say),
      ]
    : [
        pluginNameOf(x.plugin),
        x.id,
        x.plugin.c.title ?? '',
        ...(x.plugin.c.description ?? '').split('\n'),
        x.plugin.c.use_when ?? '',
        ...(x.plugin.c.examples ?? []).map((e) => e.say),
      ];

/** `may`：哪几个可以找到；`most`：最多给几个 */
export async function searchActions(
  c: LookupCtx,
  text: string,
  most: number,
  may: (x: Found) => boolean,
): Promise<Found[]> {
  const all: (Found & { lines: string[] })[] = [
    ...ACTIONS.map((a): Found => ({ id: a.id, own: a })),
    ...(await pluginTools(c)).map((p): Found => ({ id: p.id, plugin: p })),
  ]
    .filter(may)
    .map((x) => ({ ...x, lines: linesOf(x).map((l) => l.replace(REF, ' ')) }));
  return inRead(c, (tx) => bestTold(tx, all, text.replace(REF, ' '), most));
}
