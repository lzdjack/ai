// 「给 AI 的说明 → 能做的操作」（docs/10 §3.5）：登记时写的说明原样给人看，不另写一遍。插件给 AI 用的功能排在后面，按插件分。
import type { ActionLevel, ActionList, ActionView } from '@cloudcraft/core-protocol';
import type { Tx } from '../db/client.ts';
import { tr, type Locale } from '../service/i18n.ts';
import { manifestOf } from '../service/module-keys.ts';
import { toolsGivenToAi } from '../service/plugin-call-service.ts';
import { offActionsOf } from '../ai/guard.ts';
import { canEdit } from '../service/ai-settings-service.ts';
import { ACTIONS } from './index.ts';
import { titleOf } from './run.ts';

export async function listActions(tx: Tx, userId: string, l: Locale): Promise<ActionList> {
  const t = (key: string) => tr(key, undefined, l);
  const level = (x: ActionLevel, note = `action.level.${x}.note`) => ({
    level: x,
    level_name: t(`action.level.${x}`),
    level_note: t(note),
  });
  const off = await offActionsOf(tx);
  const admin = await canEdit(tx, userId);
  const own = ACTIONS.map((a): ActionView => ({
    id: a.id,
    title: titleOf(a.id, l),
    page: { key: a.page, title: t(`action.page.${a.page}`) },
    plugin: null,
    description: a.description,
    use_when: a.use_when,
    not_for: a.not_for,
    says: a.examples.map((e) => e.say),
    who: t(`action.${a.id}.who`),
    ...level(a.level),
    off: off.includes(a.id),
    can_switch: admin,
  }));
  const plugins = (await toolsGivenToAi(tx, userId)).map(({ id, m, c, direct }): ActionView => {
    const { name, permissions } = manifestOf(m);
    const key = permissions?.find((p) => p.action === c.required_permission);
    return {
      id,
      title: c.title ?? c.name,
      page: { key: `plugin:${m.moduleId}`, title: name },
      plugin: { id: m.moduleId, name },
      description: c.description ?? '',
      // 普通 MCP 服务没写清单的，没有这几样
      use_when: c.use_when ?? null,
      not_for: c.not_for ?? null,
      says: (c.examples ?? []).map((e) => e.say),
      who: key ? `${name} · ${key.name}` : t('action.plugin.who'),
      ...(direct ? level('direct', 'action.plugin.direct.note') : level('confirm')),
      off: false,
      can_switch: false,
    };
  });
  return { items: [...own, ...plugins], next_cursor: null, has_more: false };
}
