// View models of the workbench panels. P4 maps the API's ticket DTOs (core-protocol) onto these; U1
// feeds them sample data shaped like the approved design.

import type {
  ItemGroup,
  AcceptanceCheckView,
  AiApprovalCard,
  DeliveryDecision,
  LaterAction,
  LogLookup,
} from '@cloudcraft/core-protocol';

/** Status colours of 01 §3.3: review blue, blocked / asking orange, fixing teal, passed green, action red. */
export type StatusTone = 'blue' | 'orange' | 'teal' | 'green' | 'red' | 'gray';

/** Groups of the ticket list, by "what is waiting on you" (01 §3.3). */
export type TicketGroupKey = ItemGroup;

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
  /** the caller looked at all of this side; left out: their marks are not read, or another round's */
  seen?: boolean;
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
  /** it could have been shown on a page and was not: why, as one more line under them */
  noPage?: string;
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

/** a step on a round's bar: done, at it now, stopped here (the Bot asked), waiting to start, not reached */
export type StepState = 'done' | 'now' | 'warn' | 'wait' | 'todo';

export type FlowItemVM =
  | { kind: 'divider'; text: string; tone?: 'orange' }
  | {
      kind: 'user';
      text: string;
      note: string;
      /** what a ticket made by hand was made with: the triage comes after it */
      opening?: true;
      /** still waiting for the AI to read it: it may be taken back */
      withdraw?: string;
      /** what came with it: pictures of a send-back (M3d-3), files the ticket was made with */
      shots?: { id: string; label: string; image?: string; video?: boolean }[];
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
      /** per step: see StepState; all done when left out */
      stepStates?: StepState[];
      /** in place of the time taken, e.g. 已暂停 · 等你回复 */
      note?: string;
      /** 独立复核 as the last step: its state, and how many doubts */
      second?: { state: SecondReviewVM['state']; count: number };
    }
  /** the AI looked into a server log (06 §16.23.1) */
  | {
      kind: 'log';
      x: LogLookup;
      /** the last one the reader may not open: says so once */ shut?: true;
    }
  /** the ticket AI's answer; pending while it is on its way */
  | {
      kind: 'ai';
      state: 'committed' | 'pending' | 'failed';
      text: string;
      at: string;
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
  /** 还差一件事：回原平台确认 (05 step 13); once confirmed it is a divider line instead */
  | { kind: 'platform'; platform: string; items: PlatformItemVM[] }
  /** 停下了，缺 ××× (01 §10.22): the one thing only a person has */
  | ({ kind: 'halted' } & HaltedVM)
  /** 说过先看计划：在写，或者写好了等他点头；给他去看的那段对话 (10 §17.15) */
  | { kind: 'plan'; waiting: boolean; sessionId: string | null };

/** one source report to be marked solved where it came from */
export interface PlatformItemVM {
  id: string;
  key: string;
  platform: string;
  url: string | null;
  /** who handles it there */
  handler: string | null;
  /** withdrawn meanwhile; others still wait for the fix */
  recalled: boolean;
  /** 我已在原单确认: the caller fixes it or handles that report */
  can: boolean;
  /** 已点: by whom, when */
  done: string | null;
}

export interface HaltedVM {
  /** what is missing, as the AI named it */
  missing: string;
  why: string | null;
  /** answers it offers */
  options: string[];
  /** the steps behind it */
  done: string[];
  /** an account or a permission: the project's settings are where it is added */
  access: boolean;
  /** the task still listens: an answer goes to it; otherwise the round is started again with it */
  listening: boolean;
  /** the caller may answer */
  canAct: boolean;
}

/** 一次看完结果 (01 §10.22, PC-工单-一次看完结果): what a round that waits for its reviewer came to. */
export interface ResultVM {
  round: number;
  title: string;
  /** 02:47 开始 · 03:09 做完 */
  span: string;
  /** the round itself: files, pictures, checks, or the conclusion that no code has to change */
  delivery: DeliveryVM;
  /** what was wrong, what it does now */
  what: string[];
  checks: string[];
  decisions: DeliveryDecision[];
  /** what was not done or not tested, as it said itself */
  notDone: string[];
  later: LaterAction[];
  /** what passing it leads to, beside the buttons */
  after: string;
  /** passing it merges into the main branch at once: the button says so */
  toMain: boolean;
  /** the caller reviews it */
  canAct: boolean;
  /** how many people said it, when several did */
  people?: number;
  /** 没看到服务器日志：Windows 笔记本没连上: it wanted to look into the logs and never could */
  noLogs?: string;
  /** 做完以后又有人提: what this result does not answer */
  late: { name: string; text: string }[];
}

/** one line of the result's side: 昨晚自己走完的, 接下来 */
export interface ResultStepVM {
  tone: StatusTone;
  title: string;
  sub: string;
}

/** 原单撤回提醒 (M2k-1, PC-工单-原单已撤回): only while nobody decided yet. */
export interface SourceRecallVM {
  kind: 'recalled' | 'closed';
  platform: string;
  /** e.g. 今天 14:38 */
  at: string;
  url: string | null;
  /** a fixer may keep fixing or cancel the ticket */
  canDecide: boolean;
  /** 李娜、王芳: the others who said it, told when it is cancelled */
  waiting: string;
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
  /** 分诊或手动打上的标签（01 §10.17 直接展示在标题元信息里） */
  labels?: string[];
  metaAfter: string;
  /** 不是从平台收来的：图标是铅笔，元信息最后写「手动建单」 */
  manual?: boolean;
  state: { tone: StatusTone; text: string };
  counts: { code: number; evidence: number };
  /** it ended without a change: there is nothing to release */
  noCode?: boolean;
  /** waits for a review: shown above the conversation */
  result?: ResultVM;
  flow: FlowItemVM[];
  /** the bottom bar: asks the ticket's AI */
  composer: {
    /** the ticket's AI is answering: what is sent now is read at its next step */
    running: boolean;
  };
  rail: {
    /** the server logs the AI looked into; left out: it never did (01 §10.25) */
    logs?: {
      /** what this round came to, and the place in the code it names */
      cause: string | null;
      code: string | null;
      /** 测试环境日志 · 今天 14:01; null: nothing was found in any */
      from: string | null;
      words: { query: string; result: string }[];
    };
    /** 这一轮的验收检查：只看。待审核时内容在结果卡里，不再出这张 */
    acceptance?: AcceptanceCheckView;
    /** in review: how it got here and what comes next, in place of the timeline and the progress */
    result?: { title: string; steps: ResultStepVM[]; next: ResultStepVM[] };
    /** approved and the caller may close it: 「修复完成 · 由你点」 (05 step 14) */
    completion?: {
      prodLive: boolean;
      delivered: boolean;
      /** the workflow releases to production; without it, merging into main is the last step */
      hasProd: boolean;
      releasing: boolean;
      /** left out: the ticket needs no confirmation on its source */
      platformConfirmed?: boolean;
    };
    /** collected tickets: who handles it (fixer, the report's owner on the platform) */
    who?: { fixer: string | null; owner?: string; suggested?: string };
    /** the fields brought from the report (06 §4.8); value null: 没填 */
    sourceFields?: { from: string; items: { name: string; value: string | null }[]; note: string };
    /** what plugins put on it (docs/10 §7.5); long: under its name, not beside it */
    pluginData?: { key: string; name: string; value: string; long: boolean; note: string }[];
    /** no fixer yet: the hint card on matching members takes the place of environments / progress */
    fixerTip?: boolean;
    /** 分得不对时: tip card shown when team agent has triaged this ticket */
    triageTip?: boolean;
    timeline: { tone: StatusTone; title: string; sub: string; current?: boolean }[];
    env: { test: string; testNote?: string; prod: string; tester: string };
    progress: {
      codeReviewWaiting: boolean;
      /** the flow ends at the merge into main: the release line is about that merge */
      trunk?: boolean;
      /** when not waiting: e.g. 已通过 */
      codeReview?: string;
      release: string;
      /** the release waits for a decision on the withdrawn report (lock, orange) */
      releaseLocked?: boolean;
      /** its next step (retest, merge, approval, release) waits for the caller: the row opens 发布 */
      releaseMine?: boolean;
      /** 独立复核 of the last delivery: e.g. 2 个疑点 (orange) */
      second?: { text: string; tone: 'orange' | 'green' | 'muted' };
      platform: string;
      /** waiting for 我已在原单确认: purple, with the buttons when the caller is a fixer */
      platformPending?: boolean;
      /** the fixer may confirm here: the source link to open */
      confirm?: { id: string; url: string | null };
    };
    /** 本轮采用: what the round works with */
    used?: {
      material: string;
      /** where it reproduces the problem; a warning when the one asked for is gone */
      env: { text: string; warn: string | null };
      mine: { text: string; tone: 'ok' | 'muted' };
      rules: string | null;
    };
    /** 重新开一轮: approved, delivery not started; outdated: the project's workflow changed since */
    reopen?: { outdated: boolean };
    /** 接下来: the round is on its way or stuck, and the caller may take it over */
    /** 接下来: what happens next */
    next?: {
      round: number;
      now: 'fixing' | 'stuck' | 'stopped';
    };
    /** 两种选择: the report was withdrawn or closed and a fixer decides */
    recallTip?: boolean;
    /** 疑点怎么用: the caller reviews a delivery with open doubts */
    doubtTip?: boolean;
    /** 确认之后: what confirming does, for a ticket with a 待原平台确认 (its platform) */
    afterConfirm?: string;
  };
}
