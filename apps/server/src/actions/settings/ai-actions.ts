// 设置 → 全局 AI →「能做的操作」里的开关（docs/10 §3.5）：某一个操作不让 AI 做，或者又让它做。人自己点按钮不受影响。
// 插件的功能给不给 AI 用，在插件详情里勾。
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { isActionOff, setActionOff } from '../../service/ai-guard-service.ts';
import { tr } from '../../service/i18n.ts';
import { namedIn } from '../../service/named.ts';
import { defineAction, type TargetKind } from '../define.ts';
import { SPACE } from '../space.ts';
import { beforeAfter, onOff, said } from './targets.ts';

const titleOf = (id: string) => tr(`action.${id}.title`);

/** `ids`：清单里的全部操作 */
const actionOf = (
  ids: () => readonly string[],
): TargetKind<{
  id: string;
  projectId: null;
  action: string;
  name: string;
  off: boolean;
}> => ({
  type: SPACE.type,
  async find(tx: Tx, ref, lock) {
    const { id, name } = namedIn(
      ids().map((id) => ({ id, name: titleOf(id) })),
      ref,
      'ai.action_named',
    );
    return {
      ...(await SPACE.find(tx, '', lock)),
      action: id,
      name,
      off: await isActionOff(tx, id),
    };
  },
});

export const switchOne = (ids: () => readonly string[]) =>
  defineAction({
    page: 'ai',
    permission: 'core:workspace:manage',
    level: 'confirm',
    no_rev: 'pick',
    id: 'settings.ai_action',
    fix: 'change_back',
    description:
      '不让 AI 做某一个操作，或者又让它做。只管这一个，整个空间的人都一样；人自己在页面上点按钮不受影响。已经在等人点的确认卡，关掉以后点了也不做。',
    use_when: '人明确说不让 AI 做某一件事，或者说某一件事又可以让 AI 做了。',
    not_for:
      '让 AI 什么都别改、整类动作怎么问、一次最多改几处；插件的功能给不给 AI 用；AI 能访问哪些网址；收回「以后都允许」。不要为了把手上的事做完自己提出打开。',
    examples: [
      { say: '以后别让 AI 删项目', args: { action: '删除项目', on: false } },
      { say: '「发测试」又可以让 AI 做了', args: { action: 'release.to_test', on: true } },
    ],
    input: Type.Object(
      {
        action: said('哪一个操作：操作的名字，或者 find_action 给的编号'),
        on: Type.Boolean({ description: 'true 让 AI 做，false 不让' }),
      },
      { additionalProperties: false },
    ),
    on: actionOf(ids),
    ref: 'action',
    check: async () => null,
    async run(tx, ctx, _userId, t, a) {
      await setActionOff(tx, ctx, t.action, !a.on);
      return { name: t.name, now: onOff(a.on) };
    },
    card: async (_tx, _userId, t, a) => ({
      text: tr(a.on ? 'ai.card.ai.action_on' : 'ai.card.ai.action_off', { name: t.name }),
      fields: beforeAfter(onOff(!t.off), onOff(a.on)),
    }),
  });
