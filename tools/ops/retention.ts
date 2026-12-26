// 旧备份留哪些（docs/06 §13.5）。不引用别的模块：拉备份的那台机器只放这个文件和 pull.ts，用 Node 直接跑。

export interface Retention {
  /** 最近这么多小时的都留 */
  hours: number;
  /** 最近这么多天，每天留最后一份 */
  days: number;
  /** 最近这么多个月，每月留最后一份 */
  months: number;
}

/** 目录名（2026-12-26T12-00-00-000Z）对应的时间；不是备份的名字返回 null */
export function stampTime(name: string): number | null {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/.exec(name);
  if (!m) return null;
  const t = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isNaN(t) ? null : t;
}

const HOUR = 3600_000;

/**
 * 要留的那些。时间从最新一份往回算，不看现在几点：备份停了很久也不会把剩下的清光，
 * 两台机器各自清理，结果也一样。
 */
export function keptBackups(names: string[], keep: Retention): Set<string> {
  const all = names
    .flatMap((name) => {
      const at = stampTime(name);
      return at === null ? [] : [{ name, at }];
    })
    .sort((a, b) => b.at - a.at);
  const newest = all[0];
  const kept = new Set<string>();
  if (!newest) return kept;
  const seen = new Set<string>();
  for (const { name, at } of all) {
    const age = newest.at - at;
    // 从新到旧走，第一次见到的那天、那个月就是当天、当月最后一份
    const day = name.slice(0, 10);
    const month = name.slice(0, 7);
    const lastOfDay = !seen.has(day);
    const lastOfMonth = !seen.has(month);
    seen.add(day).add(month);
    if (
      age <= keep.hours * HOUR ||
      (lastOfDay && age <= keep.days * 24 * HOUR) ||
      (lastOfMonth && age <= keep.months * 31 * 24 * HOUR)
    )
      kept.add(name);
  }
  return kept;
}
