// 团队同事（收单后自动分诊的那个）的设置：开关、分诊结果怎么用、等多久、问提单人什么。
import {
  INFO_REQUEST_KEYS,
  TRIAGE_FIELD_KEYS,
  UpdateTeamAgentRequest,
  type TeamAgentSettings,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { tr } from '../../service/i18n.ts';
import {
  changedTeamAgent,
  teamAgentNow,
  updateTeamAgent,
} from '../../service/team-agent-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { changedNames, changes, list, onOff, Rev, type Change } from './targets.ts';
import { SPACE } from '../space.ts';

function teamChanges(now: TeamAgentSettings, after: TeamAgentSettings): Change[] {
  const none = tr('ai.card.none');
  const rows = (s: TeamAgentSettings): [string, string][] => [
    [tr('ta.enabled'), onOff(s.enabled)],
    [tr('ta.profile.name'), s.name ?? none],
    [tr('ta.profile.avatar'), s.avatar ?? none],
    ...TRIAGE_FIELD_KEYS.map((k): [string, string] => [
      tr(`triage.field.${k}`),
      tr(`ta.apply.${s.apply[k]}`),
    ]),
    [tr('ta.wait.title'), tr('ta.wait.min', { n: s.wait_before_fix_min })],
    [tr('ta.quota.hourly'), tr('ta.quota.hourly_val', { n: s.hourly_limit })],
    [tr('ta.quota.model'), s.model ?? tr('ta.quota.model_default')],
    [tr('ai.card.team.labels'), list(s.labels) || none],
    [tr('ta.ask.mode_label'), tr(`ta.ask.mode.${s.ask.mode}`)],
    [tr('ta.ask.max_label'), tr('ta.ask.max_val', { n: s.ask.max_per_ticket })],
    ...INFO_REQUEST_KEYS.flatMap((k): [string, string][] => {
      const item = tr(`triage.ask.name.${k}`);
      return [
        [tr('ai.card.team.ask', { item }), onOff(s.ask.keys[k].on)],
        [tr('ta.ask.edit_wording_title', { item }), s.ask.keys[k].wording ?? tr(`triage.ask.${k}`)],
      ];
    }),
  ];
  const next = rows(after);
  return rows(now)
    .map(([name, was], i): Change => [name, was, next[i]![1]])
    .filter(([, was, is]) => was !== is);
}

export const changeTeamAgent = defineAction({
  id: 'settings.team_agent',
  fix: 'change_back',
  page: 'ai',
  description:
    '改团队同事的设置：开关它，分诊结果直接生效还是只出建议，开修前最多等几分钟，每小时最多分几张，用什么模型，有哪些标签，缺信息时怎么问提单人。只改人说到的那几项；标签是整张表换掉，要加一个就把原来的一起写上。',
  use_when: '人要开关团队同事，或者改它怎么分诊、怎么问提单人。',
  not_for: '改自己的 AI 同事；重新分诊某一张单；AI 能做哪些事的安全规则；换它照的那份技能。',
  examples: [
    { say: '先把团队同事关了', args: { enabled: false } },
    {
      say: '分诊的严重程度直接写进工单，项目只出建议',
      args: { apply: { severity: 'auto', project: 'suggest' } },
    },
    {
      say: '缺信息先给人看再问，每小时最多分 30 张',
      args: { ask: { mode: 'confirm' }, hourly_limit: 30 },
    },
  ],
  input: Type.Object(
    { ...UpdateTeamAgentRequest.properties, rev: Rev },
    { additionalProperties: false, minProperties: 1 },
  ),
  page_only: ['rev'],
  level: 'confirm',
  permission: 'core:team_agent:manage',
  on: SPACE,
  ref: null,
  check: (tx, _userId, _w, a) =>
    refusalFrom(async () => a && changedTeamAgent(await teamAgentNow(tx), a)),
  async run(tx, ctx, _userId, _w, a) {
    const now = await teamAgentNow(tx);
    await updateTeamAgent(tx, ctx, a);
    return { what: changedNames(teamChanges(now, await teamAgentNow(tx))) };
  },
  async card(tx, _userId, _w, a) {
    const now = await teamAgentNow(tx);
    return {
      text: tr('ai.card.team.settings'),
      fields: changes(teamChanges(now, changedTeamAgent(now, a))),
    };
  },
});
