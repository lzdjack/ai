// 拿登录钥匙说的话能做什么（docs/10 §6.7）：三种用途各一套，接在五层判断（guard.ts）前面，只会比本人自己用时更严。
//   me      本人的程序，和本人自己说一样；可以收窄能改的东西
//   my_ai   本人在用的别的 AI，它说的不算本人说的：改东西每次出卡给本人，挑出来的几件除外；默认不用本人的记忆
//   others  外面的人：只有勾上的几件，别的连工具都没有；要人点头的不做，记下来等本人看
import { READ_TICKETS, type AccessKeyUse, type AiShow } from '@cloudcraft/core-protocol';
import { ASK_PERSON_TOOL } from './task-brief.ts';
import { DO_ACTION, FIND_ACTION, MEMORY_ACTIONS } from './action-names.ts';
import { BLOCKED, type ActionClass } from './guard.ts';
import { KEY_RULES } from './role-rules.ts';
import type { AiTool } from './tools.ts';

export interface SessionKey {
  id: string;
  name: string;
  tail: string;
  use: AccessKeyUse;
  allowed: string[] | null;
  noAsk: string[];
  useMemory: boolean;
}

/** 「查工单」勾上以后有的工具 */
const TICKET_READS = ['find_tickets', 'read_ticket'];
/** 读写本人记忆的工具：my_ai 没打开「让它用我的记忆」就没有；要去找的那些看 MEMORY_ACTIONS */
const MEMORY_TOOLS = ['search_history', 'recall', 'remember'];

/** 能不能带上本人的记忆和规矩：本人自己的程序能，别的 AI 要打开过，外面的人不能 */
export const mayRemember = (k: SessionKey) => k.use === 'me' || (k.use === 'my_ai' && k.useMemory);

/** 这次调用算哪件事：一个工具管很多件的自己说，别的就是工具名 */
const thingOf = (t: Pick<AiTool, 'name' | 'does'>, args: object) => t.does?.(args) ?? t.name;

/** 这把钥匙的会话里看得到这个工具 */
export function offers(k: SessionKey, t: Pick<AiTool, 'name' | 'does'>): boolean {
  if (k.use === 'my_ai') return mayRemember(k) || !MEMORY_TOOLS.includes(t.name);
  if (k.use === 'me') return true;
  if (t.name === ASK_PERSON_TOOL) return true;
  const may = k.allowed ?? [];
  if (TICKET_READS.includes(t.name)) return may.includes(READ_TICKETS);
  // 勾了操作清单里的，才要「找操作」「做操作」
  if (t.name === FIND_ACTION || t.name === DO_ACTION) return may.some((id) => id !== READ_TICKETS);
  return may.includes(thingOf(t, {}));
}

export const KEY_BLOCK = `${BLOCKED} the key this person speaks with may not do this. Do not try another way; say that it cannot be done here.`;

/** 外面的人只碰得到勾上的几件，连看都不行；先看这个，再去问工具做不做得成，免得从原因里漏出东西 */
export const opens = (k: SessionKey, t: AiTool, args: object): boolean =>
  offers(k, t) && (t.name !== DO_ACTION || mayFind(k, thingOf(t, args)));

/** 找操作时列不列这一个 */
export function mayFind(k: SessionKey | null | undefined, id: string): boolean {
  if (!k) return true;
  if (k.use === 'others') return !!k.allowed?.includes(id);
  return mayRemember(k) || !MEMORY_ACTIONS.includes(id);
}

/** 这次调用能不能做、要不要问；空是不能做 */
export function underKey(
  k: SessionKey,
  t: AiTool,
  args: object,
  cls: ActionClass,
): ActionClass | null {
  const thing = thingOf(t, args);
  if (cls.tier === 'read') return cls;
  if (k.allowed && !k.allowed.includes(thing)) return null;
  switch (k.use) {
    case 'me':
      return cls;
    case 'my_ai':
      return k.noAsk.includes(thing) && !cls.ask
        ? { ...cls, asked: undefined }
        : { ...cls, ask: true, asked: undefined };
    case 'others':
      return { ...cls, asked: undefined };
  }
}

/** 每次请求模型前说明是谁在说、那边能显示什么 */
export const keyBackground = (k: SessionKey, show: string | null) =>
  [KEY_RULES[k.use], KEY_RULES[(show as AiShow | null) ?? 'text'], KEY_RULES.ask, KEY_RULES.secrets]
    .map((r) => r.text)
    .join('\n\n');
