// 「任务信息」最下面那一排（docs/10 §17.16 第 34 条）：不在上面哪一块里的操作。做不了的不显示；是这件事现在的情况拦住的，写出为什么。
import type { TicketDetail } from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';
import type { InfoAct } from './work-info.tsx';

export interface ActRuns {
  takeOver: () => void;
  giveBack: () => void;
  /** 从头再来一轮：写一句哪里不对，这一轮作废 */
  again: () => void;
  move: () => void;
  /** 分诊过的才换得了项目；没分诊过的不写为什么换不了 */
  triaged: boolean;
  /** 不修了：原单撤回的、缺修复人的才有这一步 */
  drop?: (() => void) | undefined;
  /** 改这个页面 */
  edit?: (() => void) | undefined;
}

export function infoActs(d: TicketDetail, run: ActRuns, t: Translate): InfoAct[] {
  const act = (id: string, label: string, go: () => void): InfoAct[] => {
    const a = d.actions.find((x) => x.id === id);
    if (!a) return [];
    return a.can ? [{ key: id, label, run: go }] : a.why ? [{ key: id, label, why: a.why }] : [];
  };
  const can = (xs: InfoAct[]) => xs.filter((x) => x.run);
  const move = act('item.move_project', t('pj.act.move'), run.move);
  return [
    ...can(act('item.take_over', t('wb.takeover.btn'), run.takeOver)),
    ...can(act('item.give_back', t('wb.takeover.give_back'), run.giveBack)),
    ...can(act('item.send_back', t('pj.act.again'), run.again)),
    // 不是本人修的，说为什么换不了也没用
    ...(d.is_assignee && run.triaged ? move : can(move)),
    ...(run.drop ? [{ key: 'drop', label: t('pj.act.drop'), run: run.drop, quiet: true }] : []),
    ...(run.edit ? [{ key: 'edit', label: t('ip.edit'), run: run.edit, quiet: true }] : []),
  ];
}
