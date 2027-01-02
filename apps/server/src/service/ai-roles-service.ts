// 「给 AI 的说明」（docs/06 §16.26）：每个 AI 岗位照哪份做法、有哪些固定规则、能用哪些工具。固定规则和工具说明就是发给
// 模型的那一份，不另写一遍。改代码和写验收测试的说明在流程画布的节点上，不在这里。
import type { AiRoleGroup, AiRoleList, AiRoleView } from '@cloudcraft/core-protocol';
import {
  AHEAD_RULE,
  FOUND_RULE,
  COLLEAGUE_RULES,
  FIND_CODE_RULES,
  GLOBAL_RULES,
  KEY_RULES,
  LAYOUT_RULE,
  LEARNING_RULES,
  PERSONAL_RULE,
  PROACTIVE_RULE,
  PROJECT_RULES,
  REVIEWER_RULES,
  ROUTINE_RULES,
  SAME_RULES,
  SECOND_REVIEW_RULES,
  TEAM_RULE,
  TRIAGE_RULES,
  type FixedRule,
} from '../ai/role-rules.ts';
import { forTriage, type AiTool } from '../ai/tools.ts';
import type { Db } from '../db/client.ts';
import { tr, type Locale } from './i18n.ts';
import { inWorkspace } from './iam-service.ts';
import { stageTexts, type SkillStageKey } from './skill-stages.ts';

type Tools = readonly AiTool[];
interface Group {
  key: string;
  rules: readonly FixedRule[];
  tools: Tools;
}
const group = (key: string, rules: readonly FixedRule[], tools: Tools = []): Group => ({
  key,
  rules,
  tools,
});
const groupView = (g: Group, many: boolean, l: Locale): AiRoleGroup => ({
  key: g.key,
  title: many ? tr(`air.group.${g.key}`, undefined, l) : null,
  rules: g.rules.map((r) => ({
    key: r.key,
    label: tr(`air.rule.${g.key}.${r.key}`, undefined, l),
    text: r.text,
    enforced: !!r.enforced,
  })),
  tools: g.tools.map((t) => ({
    name: t.name,
    label: tr(`air.tool.${t.name}`, undefined, l),
    text: t.description,
  })),
});

const ROLES: {
  role: string;
  stage: SkillStageKey | null;
  groups: (all: Tools) => Group[];
}[] = [
  {
    role: 'colleague',
    stage: 'colleague',
    groups: (all) => [
      group(
        'colleague',
        [...COLLEAGUE_RULES, AHEAD_RULE, FOUND_RULE, PERSONAL_RULE, TEAM_RULE],
        all.filter((t) => !t.triageOnly && !t.routineOnly),
      ),
      group('global', GLOBAL_RULES),
      group('project', PROJECT_RULES),
      group('key', Object.values(KEY_RULES)),
    ],
  },
  {
    role: 'routine',
    stage: 'routine',
    groups: (all) => [
      group(
        'routine',
        [...ROUTINE_RULES, PROACTIVE_RULE, TEAM_RULE],
        all.filter((t) => t.routineOnly),
      ),
    ],
  },
  {
    role: 'triage',
    stage: 'triage',
    groups: (all) => [
      group(
        'triage',
        TRIAGE_RULES,
        all.filter((t) => forTriage(t, { aboutKind: null, comparing: false })),
      ),
      group(
        'find_code',
        FIND_CODE_RULES,
        all.filter((t) => forTriage(t, { aboutKind: 'request', comparing: false })),
      ),
    ],
  },
  {
    role: 'same',
    stage: 'same',
    groups: (all) => [
      group(
        'same',
        SAME_RULES,
        all.filter((t) => forTriage(t, { aboutKind: 'request', comparing: true })),
      ),
    ],
  },
  { role: 'layout', stage: 'layout', groups: () => [group('layout', [LAYOUT_RULE])] },
  {
    role: 'second_review',
    stage: 'second_review',
    groups: () => [group('second_review', [...SECOND_REVIEW_RULES, TEAM_RULE])],
  },
  {
    role: 'learning',
    stage: 'learning',
    groups: () => [group('learning', [...LEARNING_RULES, TEAM_RULE])],
  },
  { role: 'reviewer', stage: null, groups: () => [group('reviewer', REVIEWER_RULES)] },
];

export function listAiRoles(
  db: Db,
  tools: Tools,
  userId: string,
  ws: string,
  locale: Locale = 'zh-CN',
): Promise<AiRoleList> {
  return inWorkspace(db, userId, ws, async (tx, ctx) => {
    const texts = await stageTexts(tx, ctx, userId);
    const items = ROLES.map((r): AiRoleView => {
      const at = r.stage ? texts.get(r.stage)! : null;
      return {
        role: r.role,
        name: tr(`air.role.${r.role}`, undefined, locale),
        description: tr(`air.role.${r.role}.d`, undefined, locale),
        skill: at?.view ?? null,
        body: at?.body ?? null,
        can_write: at?.canWrite ?? false,
        groups: r.groups(tools).map((g, _, all) => groupView(g, all.length > 1, locale)),
      };
    });
    return { items, next_cursor: null, has_more: false };
  });
}
