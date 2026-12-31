// 点了结果卡或团队界面上的按钮（docs/10 §4.3、docs/06 §16.19）：客户端只说点的是哪一个，调什么、参数是什么从存着的
// 卡里取。登记进操作清单的直接做，不经过 AI；还缺要人填的几项，或者要先确认的，就打开那张单；清单里没有的照旧交给 AI。
import type { AiRef, CardPressResult } from '@cloudcraft/core-protocol';
import { ACTIONS } from '../actions/index.ts';
import { saidOf, type ActionHost } from '../actions/define.ts';
import { missingOf, runAction, type ActionVia } from '../actions/run.ts';
import { inRead } from '../service/assistant-tools.ts';
import { tr, type Locale } from '../service/i18n.ts';
import type { LayoutContext } from '../service/layout-resolve.ts';
import { layoutAction } from '../service/layout-service.ts';
import { DO_ACTION } from './action-names.ts';
import { cardAction } from './refs.ts';

export async function pressCard(
  c: LayoutContext & ActionHost,
  ref: AiRef,
  via: ActionVia,
  locale: Locale,
): Promise<CardPressResult> {
  const pressed =
    ref.layout || ref.draft_id
      ? await layoutAction(c, ref)
      : await inRead(c, (tx) => cardAction(tx, ref));
  // 按钮上写的是放在手边的那个工具，或者「做操作」：编号和它要的几项写在同一层，卡上的参数不能套对象
  const { action, ...given } = pressed.args ?? {};
  const found = pressed.tool === DO_ACTION;
  const a = ACTIONS.find((x) => (found ? x.id === action : x.at_hand === pressed.tool));
  if (!a) return { outcome: 'ask', action: null, text: null, ticket_id: null };
  const args = Object.fromEntries(
    Object.entries(found ? given : (pressed.args ?? {})).filter(([k]) => !a.page_only?.includes(k)),
  );
  const missing = missingOf(a, args);
  const more = missing.length > 0 || a.level === 'confirm';
  // 不是哪张单的（设置），没有单子可打开：和 AI 说，由它出确认卡
  if (more && a.on.type !== 'ticket')
    return { outcome: 'ask', action: null, text: null, ticket_id: null };
  // 要先确认的，到那张单上点：发到哪、谁复测都写在按钮边上
  if (more && !missing.includes(a.ref!)) {
    const target = await inRead(c, (tx) => a.on.find(tx, saidOf(a, args), false));
    return { outcome: 'fill', action: a.id, text: null, ticket_id: target.id };
  }
  const { result } = await runAction(c, c, a, args, via);
  return {
    outcome: 'done',
    action: a.id,
    text: tr(`action.${a.id}.done`, result as Record<string, string | number>, locale),
    ticket_id: null,
  };
}
