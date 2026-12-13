// View models of the workbench panels. P4 maps the API's ticket DTOs (core-protocol) onto these; U1
// feeds them sample data shaped like the approved design.

import type { AiApprovalCard, AssistantActionView } from '@cloudcraft/core-protocol';

/** Status colours of 01 §3.3: review blue, blocked / asking orange, fixing teal, passed green, action red. */
export type StatusTone = 'blue' | 'orange' | 'teal' | 'green' | 'red' | 'gray';

/** Groups of the ticket list, by "what is waiting on you" (01 §3.3). */
export type TicketGroupKey =
  | 'need_action'
  | 'waiting_you'
  | 'bot_asking'
  | 'bot_fixing'
  | 'queued'
  | 'releasing'
  | 'platform_confirm'
  | 'done';

export interface TicketRowVM {
  id: string;
  title: string;
  /** tone: fixed avatar colour (0–5), otherwise picked from the name */
  reporter: { name: string; label: string; system?: boolean; tone?: number };
  status: StatusTone;
  /** connector name of the source, e.g. Tita / Jira; manual tickets have none */
  source?: string;
  /** the source pill is drawn outlined (a second connector style) */
  sourceOutline?: boolean;
  note: string;
  noteTone?: 'orange' | 'red';
  time?: string;
  unread?: 'blue' | 'orange';
  /** 0–100 while the Bot is fixing */
  progress?: number;
}

export interface TicketGroupVM {
  key: TicketGroupKey;
  items: TicketRowVM[];
}

export interface EvidenceShotVM {
  image: string;
  /** e.g. 0:18 */
  duration: string;
  seen: boolean;
}

/** A doubt of the second review (M2g): a place in the change when it names one. */
export interface DoubtVM {
  id: string;
  /** 1, 2, … as listed */
  no: number;
  text: string;
  /** e.g. GroupPicker.tsx:48 · 依据：… */
  where: string;
  /** "<repo>/<path>" of the change, and the line in the new file */
  file: string | null;
  line: number | null;
  /** what a fixer did with it: 不是问题 (faded) or 附到打回 */
  mark: { kind: 'dismissed' | 'attached'; by: string } | null;
}

/** 独立复核 of a delivery (M2g, PC-独立复核-四种状态): only shown, never decides. */
export interface SecondReviewVM {
  round: number;
  /** pending: still looking; clean: nothing doubted; failed: could not be run; found: doubts */
  state: 'pending' | 'clean' | 'failed' | 'found';
  /** pending: minutes so far; otherwise how long it took */
  minutes: number;
  /** clean: what was looked at */
  files: number;
  evidence: number;
  /** failed: why, in words */
  reason: string;
  doubts: DoubtVM[];
  /** doubts nobody marked yet */
  open: number;
  /** the caller reviews this round: the doubts may be marked, a failed look run again */
  canAct: boolean;
}

/** A check that did not hold where the template only reminds (06 §5.7). */
export interface FailedCheckVM {
  label: string;
  /** 仓库 expense-web */
  repo: string | null;
  /** the first error of its log */
  line: string | null;
}

export interface DeliveryVM {
  round: number;
  by: string;
  at: string;
  rootCause: string;
  /** the Bot's account of what it changed; a person's hand-over says it in notes */
  change?: string;
  /** answer to last round's rejection */
  response?: string;
  responseHandled?: boolean;
  /** the last round has a change to compare with */
  diffFromLast?: boolean;
  /** only a round replayed in the browser has them */
  before?: EvidenceShotVM;
  after?: EvidenceShotVM;
  /** verified by tests alone: the repro test files, run before and after the fix */
  reproTests?: string[];
  /** a person's hand-over: what they changed and how they tried it */
  notes?: { label: string; text: string }[];
  /** where the Bot verified, e.g. test environment · version · role */
  verifiedOn: string;
  /** the checks that held */
  checks: { label: string }[];
  /** the ones that did not, let through for the reviewer to decide */
  failed?: FailedCheckVM[];
  files: { count: number; add: number; del: number };
  mr: string;
  skills: string[];
  /** 独立复核 of this delivery, when one was queued */
  second?: SecondReviewVM;
  /** the Bot's conclusion that no code has to change, in place of a change */
  diagnosis?: {
    /** 数据问题, 配置问题, … */
    category: string;
    why: string;
    attempts: string[];
    nextStep: string | null;
    /** tests of the conclusion passed on the current code, run by the host */
    verified: boolean;
  };
}

/** A source of the ticket AI's answer; `to` is the tab it opens, none for what is on this page. */
export interface CitationVM {
  label: string;
  to: 'code' | 'log' | 'evidence' | null;
  round: number | null;
}

/** a step on a round's bar: done, at it now, stopped here (the Bot asked), waiting to start, not reached */
export type StepState = 'done' | 'now' | 'warn' | 'wait' | 'todo';

export type FlowItemVM =
  | { kind: 'divider'; text: string; tone?: 'orange' }
  | {
      kind: 'user';
      text: string;
      note: string;
      /** still waiting for the AI to read it: it may be taken back */
      withdraw?: string;
      /** pictures sent back with the comment (M3d-3, from the phone) */
      shots?: { id: string; label: string; image?: string }[];
    }
  /** a note sent to the Bot while it works, and what became of it (PC-工单-修复中) */
  | {
      kind: 'supplement';
      text: string;
      by: string;
      state: { tone: 'g' | 'o' | 'b' | 'n'; text: string };
      reply: string;
    }
  | {
      kind: 'bot';
      round: number;
      steps: string[];
      /** e.g. 42 */
      minutes: number;
      delivery?: DeliveryVM;
      /** sha null: no code change to approve, the ticket is closed (确认结单) */
      review?: { sha: string | null };
      /** per step: see StepState; all done when left out */
      stepStates?: StepState[];
      /** in place of the time taken, e.g. 已暂停 · 等你回复 */
      note?: string;
      /** 独立复核 as the last step: its state, and how many doubts */
      second?: { state: SecondReviewVM['state']; count: number };
    }
  /** the Bot's question (01 §3.4 PC-Bot提问回复); quick answers only while it is open */
  | {
      kind: 'question';
      id: string;
      title: string;
      why: string;
      tried: string | null;
      /** screenshots it refers to; no image: not read yet or cleared */
      shots: { id: string; label: string; image?: string; round: number; gone: boolean }[];
      /** the answer was kept as a draft rule */
      ruleSaved: boolean;
      options: string[];
      by: string;
      at: string;
      open: boolean;
      /** an assignee may answer */
      canAnswer: boolean;
      /** … or take the round over */
      canTake: boolean;
    }
  /** the ticket AI's answer; pending while it is on its way */
  | {
      kind: 'ai';
      state: 'committed' | 'pending' | 'failed';
      text: string;
      sources: CitationVM[];
      at: string;
      /** what it would tell the Bot, waiting for the caller */
      card?: AssistantActionView;
    }
  /** what the ticket's AI would do, waiting for the caller (06 §16.9 确认卡) */
  | { kind: 'ai_card'; card: AiApprovalCard }
  /** a collected report whose assignee matches no member (06 §4.4): the three ways out */
  | { kind: 'nofixer'; body: string; hasOwner: boolean }
  /** 「我来接手」: the person's round (06 §3.1), until it is delivered or given back */
  | {
      kind: 'takeover';
      round: number;
      by: string;
      byMe: boolean;
      at: string;
      branch: string;
      checking: boolean;
      /** why the checks stopped it last time, in words */
      reason: string | null;
      /** a fixer may give it back to the Bot */
      canGiveBack: boolean;
    }
  /** 等执行器 (PC-工单-修复中-等执行器): the engine the round's route picked has no online executor */
  | {
      kind: 'waiting';
      engine: string;
      /** which rule picked it, e.g. 第 1 条 */
      rule: string;
      /** an online executor on another engine; null: none is online */
      online: string | null;
      /** e.g. 最后一台跑 Pi 的执行器 Bot-01，今天 13:40 离线 */
      last: string;
      /** e.g. 今天 14:05 */
      since: string;
    }
  /** 还差一件事：回原平台确认 (05 step 13); once confirmed it is a divider line instead */
  | { kind: 'platform'; platform: string; url: string | null; canConfirm: boolean };

/** 原单撤回提醒 (M2k-1, PC-工单-原单已撤回): only while nobody decided yet. */
export interface SourceRecallVM {
  kind: 'recalled' | 'closed';
  platform: string;
  /** e.g. 今天 14:38 */
  at: string;
  url: string | null;
  /** a fixer may keep fixing or cancel the ticket */
  canDecide: boolean;
}

export interface TicketDetailVM {
  id: string;
  /** the report was withdrawn or closed on its platform and nobody decided yet */
  recall?: SourceRecallVM;
  /** a collected ticket: its connector, plugin icon and the report on the platform */
  source?: { code: string; name: string; platform: string; icon?: string; url?: string };
  /** collected without a fixer found: the meta line says 修复人 待指定 */
  fixerPending?: boolean;
  title: string;
  /** meta line before the priority, the priority, and after it */
  priority: string;
  metaAfter: string;
  state: { tone: StatusTone; text: string };
  counts: { code: number; evidence: number };
  /** extension tabs enabled for the project (e.g. release) */
  extraTabs: { key: string; label: string }[];
  flow: FlowItemVM[];
  /** the bottom bar: answers the Bot's open question when the caller may, otherwise asks the AI */
  composer: {
    answering: string | null;
    /** the ticket's AI is answering: what is sent now is read at its next step */
    running: boolean;
    /** the answer may be kept as a rule of this project, about this question */
    rule?: { project: string; question: string };
  };
  rail: {
    /** approved and the caller may close it: 「修复完成 · 由你点」 (05 step 14) */
    completion?: {
      prodLive: boolean;
      releasing: boolean;
      /** left out: the ticket needs no confirmation on its source */
      platformConfirmed?: boolean;
    };
    /** collected tickets: who handles it (fixer, the report's owner on the platform) */
    who?: { fixer: string | null; owner?: string };
    /** no fixer yet: the hint card on matching members takes the place of environments / progress */
    fixerTip?: boolean;
    timeline: { tone: StatusTone; title: string; sub: string; current?: boolean }[];
    env: { test: string; testNote?: string; prod: string; tester: string };
    progress: {
      codeReviewWaiting: boolean;
      /** when not waiting: e.g. 已通过 */
      codeReview?: string;
      release: string;
      /** the release waits for a decision on the withdrawn report (lock, orange) */
      releaseLocked?: boolean;
      /** 独立复核 of the last delivery: e.g. 2 个疑点 (orange) */
      second?: { text: string; tone: 'orange' | 'green' | 'muted' };
      platform: string;
      /** waiting for 我已在原单确认: purple, with the buttons when the caller is a fixer */
      platformPending?: boolean;
      /** the fixer may confirm here: the source link to open */
      confirm?: { url: string | null };
    };
    /** 本轮采用: what the round works with */
    used?: {
      material: string;
      mine: { text: string; tone: 'ok' | 'muted' };
      rules: string | null;
    };
    /** 接下来: the round is on its way or stuck, and the caller may take it over */
    /** 接下来: what happens next; engine: the one a waiting round needs */
    next?: {
      round: number;
      now: 'fixing' | 'stuck' | 'asking' | 'waiting' | 'stopped';
      engine?: string;
    };
    /** 两种选择: the report was withdrawn or closed and a fixer decides */
    recallTip?: boolean;
    /** 疑点怎么用: the caller reviews a delivery with open doubts */
    doubtTip?: boolean;
    /** 确认之后: what confirming does, for a ticket with a 待原平台确认 (its platform) */
    afterConfirm?: string;
  };
}
