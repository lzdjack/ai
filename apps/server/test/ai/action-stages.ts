// 每个操作在演示空间里的两件事：东西怎么到能做这件事的那一步，页面上的按钮怎么点（docs/10 §14.2）。
// 新登记一个操作，在这里加一行。
import type { TicketDetail } from '@cloudcraft/core-protocol';
import type pg from 'pg';
import type { Db } from '../../src/db/client.ts';
import type { Space } from '../fixtures.ts';
import { SETTINGS_STAGES } from './settings-bench.ts';

export type Args = Record<string, unknown>;

/** 演示空间准备好了，单子也建好了，还没到这个操作能做的那一步 */
export interface Ready {
  s: Space;
  db: Db;
  su: pg.Pool;
  /** 例子里的单号 → 编号 */
  items: Map<string, string>;
  /** 例子里说到的名字 → 编号；页面上点的是哪一条，也记在这里 */
  picked: Map<string, string>;
  /** 加一位能看单子的人 */
  person(name: string): Promise<string>;
  /** 空间的主人先在页面上做一件别的事 */
  press(action: string, args: Args): Promise<void>;
}
/** 页面打开着，准备点按钮 */
export interface PageAt {
  s: Space;
  args: Args;
  picked: Map<string, string>;
  /** 单号、下拉框里选的那一项 → 编号 */
  id(name: unknown): string;
  /** 页面打开时读到的 */
  get<T>(url: string): Promise<T>;
}
export interface Press {
  method?: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  body?: object;
  file?: { name: string; bytes: Buffer };
}
export interface Stage {
  /** 单子从哪一步开始准备：修好了等审核（不写就是它）、正在修、刚建好还没开始 */
  from?: 'in_review' | 'fixing' | 'new';
  ready?(x: Ready): Promise<void>;
  /** 例子里写不死的参数，说话的时候一起给 */
  more?(picked: Map<string, string>): Args;
  /** 页面上的按钮；这个例子页面上没有对应的按钮就是 null */
  press(x: PageAt): Promise<Press | null>;
  /** 看得见单子的人都能做：只有看不见的人做不了 */
  anyone?: true;
  /** 只改本人的标记或者排队的活，没有要记进操作记录的数据 */
  unlogged?: true;
  /** 要有一个答得上话的日志服务 */
  log_service?: true;
  /** 只问一下，除了记一笔什么都不改 */
  asks?: true;
  /** 做成的回答只给一次的：同一个编号再来，说的是哪个原因 */
  once?: string;
  /** 「AI 只能看」打开时，页面上的按钮也做不了 */
  held?: true;
  /** 做完能撤回的：查它改的东西现在是什么样，$1 是空间；不写就看各项设置 */
  now?: string;
}

/** 工单页上的按钮：先看到这张单 */
export const onTicket =
  (press: (t: TicketDetail, x: PageAt) => Press | null): Stage['press'] =>
  async (x) =>
    press(await x.get<TicketDetail>(`/tickets/${x.id(x.args.item)}`), x);

/** 审核时页面上看到的是哪一份 */
export const reviewed = (t: TicketDetail) => {
  const r = t.rounds.at(-1)!;
  return {
    round_no: r.round_no,
    delivery_digest: r.delivery!.delivery_digest,
    review_rev: r.review_rev,
  };
};

export const STAGES: Record<string, Stage> = {
  ...SETTINGS_STAGES,
  'item.send_back': {
    press: onTicket((t, { args }) => ({
      url: `/tickets/${t.id}/review`,
      body: { decision: 'reject', comment: args.comment, ...reviewed(t) },
    })),
  },
  'release.to_test': {
    press: onTicket((t, { args, id }) => ({
      url: `/tickets/${t.id}/delivery/test`,
      body: {
        round_no: t.rounds.at(-1)!.round_no,
        ...(args.environment ? { environment_id: id(args.environment) } : {}),
        ...(args.tester ? { tester_id: id(args.tester) } : {}),
      },
    })),
  },
};
