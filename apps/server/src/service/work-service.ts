// 一件事分到哪一组、第二行写什么（docs/10 §17.16 第 19、22 条）。四个组都按「看的人是谁」现算，一件只在一组；这里只认
// 事实，不查数据库，列表、角标、AI 说的「几件在等你」和单独打开一件时都用这一处。
import {
  WORK_RESULT_DAYS,
  type ReleaseAsk,
  type WorkGroup,
  type WorkLine,
} from '@cloudcraft/core-protocol';

/** 句子里的人先写编号，排出来以前才换成名字 */
export interface Judged {
  group: WorkGroup;
  /** 词条的最后一段：work.line.<line> */
  line: string;
  params?: WorkLine['params'];
  /** 在等谁、说的是谁 */
  who?: string | null;
  warn?: boolean;
}

/** 任务停在人这里：它自己的，或者拆出来的那一件（`child` 是名字） */
export interface Stop {
  needs: 'asking' | 'stuck';
  /** 计划写好了等点头 */
  plan?: boolean;
  /** 问的那一句 */
  asked?: string | null;
  child?: string;
}
/** AI 做到哪了 */
export interface Doing {
  at: { n: number; of: number; title: string } | null;
  /** 列过的步骤都做完了 */
  all?: number;
  planning?: boolean;
  queued?: boolean;
}

const needs = (line: string, more: Partial<Judged> = {}): Judged => ({
  group: 'needs_you',
  line,
  ...more,
});
const going = (line: string, more: Partial<Judged> = {}): Judged => ({
  group: 'going',
  line,
  ...more,
});
/** 等某个人；不知道是谁的换一句 */
const waits = (line: string, who: string | null, more: Partial<Judged> = {}): Judged =>
  who ? going(line, { ...more, who }) : going(`${line}_any`, more);

function stopped(s: Stop): Judged {
  if (s.child !== undefined)
    return needs(`child_${s.needs}`, { params: { child: s.child }, warn: true });
  if (s.needs === 'stuck') return needs('stuck', { warn: true });
  if (s.plan) return needs('plan');
  return s.asked
    ? needs('asked', { params: { what: s.asked }, warn: true })
    : needs('asking', { warn: true });
}

function progress(d: Doing | null): Judged {
  if (d?.queued) return going('queued');
  if (d?.planning) return going('planning');
  if (d?.at) return going('step', { params: { n: d.at.n, total: d.at.of, name: d.at.title } });
  return d?.all ? going('steps_done', { params: { total: d.all } }) : going('doing');
}

// ---------- 有单号的 ----------

/** 发布到哪了：这张单现在这一轮的那一行 */
export interface ReleaseNow {
  /** 轮到看的人做的 */
  ask: ReleaseAsk | null;
  /** 谁复测通过的 */
  tested: string | null;
  /** 没成：看的人能不能再试 */
  failed: { retry: boolean } | null;
  /** 停了，这一轮发不出去了 */
  halted: boolean;
  /** 停在别人那里：等他做什么 */
  waits: { ask: ReleaseAsk; who: string | null } | null;
  /** 该走的都走完了；流程里没有正式环境的也算 */
  over: boolean;
}

export interface TicketNow {
  status: string;
  closeReason: string | null;
  /** 看的人是不是修它的 */
  mine: boolean;
  /** 修它的第一个人；还没人修的是空的 */
  fixer: string | null;
  /** 没人修时，看的人能不能认领 */
  mayClaim: boolean;
  /** 这一轮是谁自己接手改的；交上来正在检查 */
  taken: { by: string; me: boolean; checking: boolean } | null;
  round: { status: string; queue: string | null; stopped: boolean } | null;
  /** 缺的那一样，AI 自己说的 */
  missing: string | null;
  /** 做完时替人定了几处 */
  decided: number;
  /** 模型账号没钱了 */
  unpaid: boolean;
  /** 看的人自己的任务停在他这里 */
  stop: Stop | null;
  doing: Doing | null;
  /** 请提的人补充：问的是看的人，还是别人 */
  reply: 'me' | 'other' | null;
  /** 用得上了 */
  delivered: boolean;
  rolledBack: boolean;
  release: ReleaseNow | null;
  /** 等人回原单确认：看的人能不能点，不能的等谁 */
  confirm: { me: boolean } | null;
  /** 原单撤回了，还没人说要不要接着修 */
  recalled: boolean;
  /** 看的人在对话里给它另开的任务（不跟着单子往下走）怎么样了 */
  aside: TaskFacts | null;
  closedAt: Date | null;
  releasedAt: Date | null;
}

function over(t: TicketNow): Judged {
  const done = (line: string, at: Date | null, warn = false): Judged => ({
    group: 'done',
    line: at ? line : `${line}_sometime`,
    ...(at ? { params: { at: at.toISOString() } } : {}),
    warn,
  });
  if (t.closeReason === 'cancelled') return { group: 'done', line: 'dropped' };
  if (t.rolledBack) return { group: 'done', line: 'rolled_back', warn: true };
  if (t.closeReason === 'no_code_fix') return { group: 'done', line: 'no_code' };
  if (t.releasedAt) return done('released', t.releasedAt);
  return t.delivered || t.status === 'done'
    ? done('finished', t.closedAt)
    : { group: 'done', line: 'tested' };
}

const ASKS: Record<ReleaseAsk, string> = {
  test_request: 'may_test',
  merge_review: 'merge_review',
  retest: 'retest',
  main_request: 'may_merge',
  approval: 'approval',
  prod_request: 'may_release',
};

/** 审核通过以后 */
function releasing(t: TicketNow): Judged {
  const r = t.release;
  if (r?.ask) {
    const tested = ['main_request', 'prod_request'].includes(r.ask) ? r.tested : null;
    return tested ? needs(`${ASKS[r.ask]}_tested`, { who: tested }) : needs(ASKS[r.ask]);
  }
  if (r?.failed)
    return t.mine || r.failed.retry
      ? needs('release_failed', { warn: true })
      : waits('wait_failed', t.fixer, { warn: true });
  // 撤回了的，发布一直停在这，等修的人说要不要接着
  if (t.recalled && t.mine && !t.delivered) return needs('recalled', { warn: true });
  if (r?.halted && !t.delivered)
    return t.mine
      ? needs('release_halted', { warn: true })
      : waits('wait_halted', t.fixer, { warn: true });
  const through = t.delivered || !r || r.over;
  if (t.confirm && through) return t.confirm.me ? needs('confirm') : waits('wait_confirm', t.fixer);
  if (r?.waits) return waits(`wait_${r.waits.ask}`, r.waits.who);
  return through && (t.delivered || r) ? over(t) : going('releasing');
}

function ticketGroup(t: TicketNow, at: Date): Judged {
  if (t.status === 'done') return over(t);
  if (t.reply === 'me') return needs('reply');
  const x = t.status === 'approved' ? releasing(t) : fixing(t);
  // 他自己的任务停在他这里的，不管这张单在等谁，都要他处理
  if (x.group === 'needs_you') return x;
  if (t.stop) return stopped(t.stop);
  // 另开的那个做完了、卡住了，单子自己还没动静，也得有人看
  const aside = t.aside && ['pending', 'fixing'].includes(t.status) ? taskGroup(t.aside, at) : null;
  return aside?.group === 'needs_you' ? aside : x;
}

/** 审核通过以前 */
function fixing(t: TicketNow): Judged {
  const open = !t.fixer && !t.taken;
  const claim = (): Judged => (t.mayClaim ? needs('claim') : going('unclaimed'));
  if (t.status === 'in_review') {
    if (t.mine)
      return t.decided ? needs('review_decided', { params: { n: t.decided } }) : needs('review');
    return open ? claim() : waits('wait_review', t.fixer);
  }
  if (t.taken) {
    if (t.taken.checking) return going('checking');
    return t.taken.me ? needs('taken') : going('taken_by', { who: t.taken.by });
  }
  if (t.round?.stopped)
    return t.mine
      ? { group: 'stopped', line: 'stopped' }
      : { group: 'stopped', line: 'stopped_other' };
  if (t.status === 'needs_help') {
    if (t.mine)
      return t.missing
        ? needs('missing', { params: { what: t.missing }, warn: true })
        : needs('help', { warn: true });
    return open ? claim() : waits('wait_help', t.fixer, { warn: true });
  }
  if (t.unpaid) return t.mine ? needs('no_credit', { warn: true }) : going('wait_credit');
  const queued = !t.round || t.round.status === 'queued';
  const why = queued ? t.round?.queue : null;
  if (why === 'waiting_triage') return going('sorting');
  if (why === 'waiting_onboard') return going('wait_setup');
  if (why === 'waiting_runner') return going('wait_computer');
  if (open && queued) return claim();
  if (t.reply === 'other') return going('wait_reply');
  return queued ? going('queued') : progress(t.doing);
}

// ---------- 没有单号的任务：只有开它的人看得到 ----------

export interface TaskFacts {
  state: 'going' | 'stopped' | 'idle' | 'done' | 'dropped' | 'merged';
  stop: Stop | null;
  doing: Doing | null;
  /** 最近一次有动静 */
  at: Date;
}

function taskGroup(t: TaskFacts, now: Date): Judged {
  if (t.state === 'dropped' || t.state === 'merged') return { group: 'done', line: t.state };
  if (t.state === 'done')
    return { group: 'done', line: 'finished', params: { at: t.at.toISOString() } };
  if (t.stop) return stopped(t.stop);
  if (t.state === 'stopped') return { group: 'stopped', line: 'stopped' };
  if (t.state === 'going') return progress(t.doing);
  // 话说完了、没留问题：没有「看过了」这一步，过几天没人接着说就当看过了
  return now.getTime() - t.at.getTime() > WORK_RESULT_DAYS * 86_400_000
    ? { group: 'done', line: 'finished', params: { at: t.at.toISOString() } }
    : needs('result');
}

// ---------- 还没变成单的问题 ----------

export interface RequestNow {
  status: string;
  reason: string | null;
  /** 放哪已经知道了，在看有没有人说过 */
  placed: boolean;
  /** 本人提的，交给别人去看了 */
  handedTo: string | null;
  /** 问的是谁；没指名的收来的，谁能管项目谁选 */
  asks: 'me' | string | null;
  /** 看的人能不能管项目 */
  manages: boolean;
}

function requestGroup(r: RequestNow): Judged {
  if (r.handedTo) return going('handed_to', { who: r.handedTo });
  if (r.status === 'finding') return going(r.placed ? 'comparing' : 'finding');
  if (r.asks !== 'me') return waits('wait_place', r.asks);
  return r.reason === 'not_connected' && r.manages ? needs('connect') : needs('place');
}

export type WorkFacts =
  | { type: 'ticket'; now: TicketNow }
  | { type: 'task'; now: TaskFacts }
  | { type: 'request'; now: RequestNow }
  /** 项目对话里有一张卡在等看的人答 */
  | { type: 'talk' };

export function workGroup(x: WorkFacts, at = new Date()): Judged {
  switch (x.type) {
    case 'ticket':
      return ticketGroup(x.now, at);
    case 'task':
      return taskGroup(x.now, at);
    case 'request':
      return requestGroup(x.now);
    case 'talk':
      return needs('card');
  }
}
