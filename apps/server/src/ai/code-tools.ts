// 对话里看代码（docs/10 §17.16 第 16 条）：全局 AI、别的程序、项目对话都能列地方、搜、读几行，用的是找代码的那几样，
// 不用电脑。看得到哪些按本人权限，凭据宿主每次再查一遍；看不到的和不存在的说同一句话。
import { obj, str } from '@cloudcraft/durable-session';
import { LIST_PLACES_TOOL, READ_CODE_TOOL, SEARCH_CODE_TOOL } from '../service/find-code-check.ts';
import type { Vault } from '../service/vault.ts';
import { acting, ownerOf, type WorkToolDeps } from './as-owner.ts';
import {
  HITS_MAX,
  place,
  placesShown,
  placesText,
  READ_MAX,
  readArgs,
  readText,
  searchText,
} from './find-code-tools.ts';
import type { ActionClass } from './guard.ts';
import { defineAiTool, type AiTool, type AiToolCall } from './tools.ts';

/** 每回合最多搜几次、读几次 */
export interface CodeLookSettings {
  maxSearches: number;
  maxReads: number;
}
export const DEFAULT_CODE_LOOK: CodeLookSettings = { maxSearches: 8, maxReads: 12 };

const common = {
  version: '1',
  notInTasks: true,
  effect: 'read',
  // 读到的是仓库里的文件，算外部内容（06 §16.11）
  taints: 'files',
  needsCalls: true,
  classify: (): ActionClass => ({ tier: 'read' }),
} as const;

const usedUp = (call: AiToolCall, tool: string, max: number) =>
  [...(call.calls ?? new Map()).values()].filter((c) => c.tool === tool).length >= max;

export const codeTools = (
  d: WorkToolDeps & { vault: Vault },
  look: CodeLookSettings = DEFAULT_CODE_LOOK,
): AiTool[] => [
  defineAiTool({
    ...common,
    name: LIST_PLACES_TOOL,
    needsSaid: true,
    description:
      'List the code this person may see: place (use it in search_code and read_code), project, repository, folder when it is only a part of the repository, and the titles of its latest tickets. A place with connected: false is a repository the team has not connected yet. Nothing else may be looked at; do not say whether a place that is not listed exists.',
    parameters: obj({}),
    describe: () => LIST_PLACES_TOOL,
    run: async (_a, call) => {
      const { userId } = ownerOf(call);
      const places = await acting(d, call, (tx) => placesShown(tx, { userId }));
      return { text: await placesText(d, call, places, call.said ?? '') };
    },
  }),
  defineAiTool({
    ...common,
    name: SEARCH_CODE_TOOL,
    description: `Search one place's default branch for a piece of text exactly as written (one line, no patterns), to answer a question about the code or to see which project something belongs to. Returns up to ${HITS_MAX} lines with file and line number. looked: false means it could not be searched yet. At most ${look.maxSearches} searches for one message.`,
    parameters: obj({ place, query: str({ minLength: 1, maxLength: 200 }) }),
    describe: (a) => a.query,
    run: async (a, call) =>
      usedUp(call, SEARCH_CODE_TOOL, look.maxSearches)
        ? { text: 'No searches left for this message. Answer with what you have.' }
        : searchText(d, call, a),
  }),
  defineAiTool({
    ...common,
    name: READ_CODE_TOOL,
    description: `Read lines from..to (at most ${READ_MAX}) of one file of a place's default branch. At most ${look.maxReads} times for one message. It only reads; nothing is changed here.`,
    parameters: readArgs,
    describe: (a) => a.path,
    run: async (a, call) =>
      usedUp(call, READ_CODE_TOOL, look.maxReads)
        ? { text: 'No reads left for this message. Answer with what you have.' }
        : readText(d, call, a),
  }),
];
