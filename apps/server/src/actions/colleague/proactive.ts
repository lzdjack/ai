// 主动检查（docs/10 §6.2、06 §16.2 D13）：默认关，每人一份，按本人的权限只查不改。
import {
  AI_PROACTIVE_CHECKS,
  AI_PROACTIVE_INTERVALS,
  AI_PROACTIVE_STALE_HOURS,
  UpdateAiProactiveConfigRequest,
  type AiProactiveConfig,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import {
  mayCheckNow,
  proactiveAllowed,
  readProactiveConfigTx,
  runProactiveNow,
  updateProactive,
} from '../../service/ai-proactive-service.ts';
import { DEFAULT_ROUTINE_SETTINGS } from '../../service/ai-routine-service.ts';
import { DEFAULT_ATTENTION_SETTINGS } from '../../service/attention-settings.ts';
import { tr } from '../../service/i18n.ts';
import type { Tx } from '../../db/client.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { changes, onOff, type Change } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { closed, mine } from './targets.ts';

const space = { ...mine, on: SPACE, ref: null } as const;
const now = (tx: Tx, userId: string) =>
  readProactiveConfigTx(tx, { userId }, DEFAULT_ROUTINE_SETTINGS);

/** 改完是什么样，只写变了的 */
function changed(was: AiProactiveConfig, a: UpdateAiProactiveConfigRequest): Change[] {
  const rows = (c: AiProactiveConfig): [string, string][] => [
    [tr('aic.proactive.title'), onOff(c.enabled)],
    [
      tr('aic.proactive.checks_title'),
      AI_PROACTIVE_CHECKS.filter((x) => c.checks.includes(x))
        .map((x) => tr(`aic.proactive.check.${x}`))
        .join(tr('ai.routine.sep')) || tr('ai.card.none'),
    ],
    [tr('aic.proactive.interval'), tr(`aic.proactive.interval.${c.interval_kind}`)],
    ...(c.interval_kind === 'daily'
      ? [[tr('aic.proactive.daily_time'), c.daily_time] satisfies [string, string]]
      : []),
    [tr('aic.proactive.stale_hours'), tr('aic.proactive.hours_n', { n: c.stale_hours })],
  ];
  const before = new Map(rows(was));
  return rows({ ...was, ...a })
    .map(([name, is]): Change => [name, before.get(name) ?? tr('ai.card.none'), is])
    .filter(([, from, to]) => from !== to);
}

export const proactive = defineAction({
  ...space,
  id: 'colleague.proactive',
  fix: 'again',
  description:
    '开、关自己的主动检查，或者改查哪几项、多久查一次、超过几小时算超时。它按本人的权限只查不改，有新发现才出一张卡进「动态」。只改人说到的那几项；说每天几点查，interval_kind 也要写 daily。',
  use_when: '人说有事主动告诉我、定时帮我看看有没有卡住的单、别再主动检查了。',
  not_for: '建一个自己写内容的定时；现在就查一次；改哪类通知会弹出来。',
  examples: [
    { say: '打开主动检查，每四小时看一次', args: { enabled: true, interval_kind: '4h' } },
    {
      say: '主动检查改成每天早上九点半，超过 48 小时才算超时',
      args: { interval_kind: 'daily', daily_time: '09:30', stale_hours: 48 },
    },
  ],
  input: Type.Object(
    {
      ...UpdateAiProactiveConfigRequest.properties,
      checks: Type.Optional(
        Type.Array(Type.Enum([...AI_PROACTIVE_CHECKS]), {
          description:
            '改完以后要查的全部几项：stale_reviews 超时没审核的，stuck_tasks 修复卡住的，pending_releases 发布停住的，ops_health 采集和执行器出错的（只有管理员能查）',
        }),
      ),
      interval_kind: Type.Optional(
        Type.Enum([...AI_PROACTIVE_INTERVALS], { description: '多久查一次，daily 是每天一次' }),
      ),
      stale_hours: Type.Optional(
        Type.Integer({
          minimum: 4,
          maximum: 48,
          description: `超过几小时算超时，只能是 ${AI_PROACTIVE_STALE_HOURS.join('、')}`,
        }),
      ),
    },
    { ...closed, minProperties: 1 },
  ),
  level: 'confirm',
  check: (tx, userId, _w, a) => refusalFrom(async () => a && proactiveAllowed(tx, userId, a)),
  async run(tx, ctx, userId, _w, a) {
    await updateProactive(tx, ctx, { userId, workspaceId: ctx.workspaceId }, a);
    return {};
  },
  card: async (tx, userId, _w, a) => ({
    text: tr('ai.card.proactive'),
    fields: changes(changed(await now(tx, userId), a)),
  }),
});

export const checkNow = defineAction({
  ...space,
  id: 'colleague.check_now',
  fix: 'none',
  description:
    '马上做一次主动检查，说查到几项、几项是新的。新的会出一张卡进「动态」，24 小时内报过的不再出。没打开主动检查也能查。一分钟只能查一次。',
  use_when: '人说现在检查一次、主动检查马上跑一遍。',
  not_for: '看某一张单怎么样了；打开主动检查；跑一次自己建的定时。',
  examples: [
    { say: '主动检查现在跑一次', args: {} },
    { say: '马上帮我检查一遍有没有卡住的，结果放动态里', args: {} },
  ],
  input: Type.Object({}, closed),
  level: 'direct',
  check: (tx, userId) => refusalFrom(() => mayCheckNow(tx, { userId })),
  async run(tx, ctx, userId, _w, _a, { host }) {
    const { findings, created } = await runProactiveNow(
      tx,
      ctx,
      { userId, workspaceId: ctx.workspaceId },
      host.attention ?? DEFAULT_ATTENTION_SETTINGS,
    );
    return { found: findings, fresh: created };
  },
  card: async () => ({ text: tr('ai.card.check_now'), fields: [] }),
});
