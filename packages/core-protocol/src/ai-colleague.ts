// AI 同事底座的状态与取值（docs/06 §16.3～§16.6）：表的 CHECK 约束、worker、客户端都只认这里的列表。
import type { AiCallOutcome, AiTurnEndReason } from './api-ai.ts';
import { TICKET_KINDS } from './ticket-kinds.ts';

/** ai_agent_profiles.kind：个人同事一人一个，团队同事每空间一个（§16.18） */
export const AI_AGENT_KINDS = ['personal', 'team'] as const;
export const AI_AGENT_STATUSES = ['active', 'disabled'] as const;

/**
 * 会话种类（docs/10 §17.16 第 1 条）：main 全局 AI，每人每个空间一段；project 一个人在一个项目里的对话；outside 拿登录
 * 钥匙从别的程序说的；about Skill 和开工向导里的，只在那两处看得到；topic 是还没换掉的旧页面开的话题
 */
export const AI_SESSION_KINDS = [
  'main',
  'project',
  'outside',
  'about',
  'topic',
  'task',
  'routine_run',
  'triage',
] as const;
export type AiSessionKind = (typeof AI_SESSION_KINDS)[number];
/** 和人说话的几种：能登记等待、记下从这里开的事、先查好再答；任务、定时、分诊照自己的说明做 */
export const AI_TALK_KINDS = ['main', 'project', 'outside', 'about', 'topic'] as const;
export const isTalk = (kind: string): boolean =>
  (AI_TALK_KINDS as readonly string[]).includes(kind);
/**
 * AI 的活分两队（docs/10 §12.8）：talk 有人在等着看回答，work 没人在等（修单、定时、分配负责人、找代码）。两队各有
 * 各的位子，后一队再忙也不占前一队的
 */
export const AI_QUEUES = ['talk', 'work'] as const;
export type AiQueue = (typeof AI_QUEUES)[number];
export const queueOf = (kind: AiSessionKind): AiQueue => (isTalk(kind) ? 'talk' : 'work');
/** 模型用量是为了什么（docs/10 §12.5）：对话、修单和别的任务、定时、分配负责人、找代码、核对、总结团队经验 */
export const AI_USAGE_SOURCES = [
  'talk',
  'task',
  'routine',
  'triage',
  'find',
  'review',
  'learn',
  'plugin',
] as const;
export type AiUsageSource = (typeof AI_USAGE_SOURCES)[number];
export const AI_SESSION_STATUSES = ['active', 'archived'] as const;

export const AI_TRUST = ['trusted', 'untrusted'] as const;

/** 这条输入从哪来：app 是云匠自己写的，pc、mobile 是人在电脑、手机上说的，sdk 是拿登录钥匙说的（按登录身份认）；二期加 IM、邮件（§16.15） */
export const AI_INBOX_CHANNELS = ['app', 'pc', 'mobile', 'sdk'] as const;
export type AiInboxChannel = (typeof AI_INBOX_CHANNELS)[number];
/**
 * regenerate：从那句话之前分叉出新版本重答；select：换到另一个版本（§16.2 D7）。这两种改的是会话看哪条对话，只有持有
 * 会话的 worker 能做，所以也走收件箱。record：云匠写一条进记录，不叫 AI 回答（docs/10 §17.16 第 14、15 条）。
 */
export const AI_INBOX_KINDS = [
  'message',
  'material',
  'steer',
  'stop',
  'answer',
  'withdraw',
  'regenerate',
  'select',
  'record',
] as const;
export type AiInboxKind = (typeof AI_INBOX_KINDS)[number];
export const AI_INBOX_STATUSES = [
  'queued',
  'consumed',
  'withdrawn',
  'rejected',
  'converted',
] as const;
export type AiInboxStatus = (typeof AI_INBOX_STATUSES)[number];
/**
 * ai_inbox.reject_reason：回合已经不是客户端看到的那个；要撤的那条已经读过了；没有这条；这一轮动过东西，不能重答；
 * 还有回合在跑，不能重答或换版本
 */
export const AI_REJECT_REASONS = [
  'turn_changed',
  'already_read',
  'not_found',
  'not_read_only',
  'busy',
] as const;
export type AiRejectReason = (typeof AI_REJECT_REASONS)[number];

/** §16.6 的四类；「正式动作」不在 AI 工具表里 */
export const AI_EFFECT_CLASSES = ['read', 'idempotent', 'irreversible', 'formal_request'] as const;
export type AiEffectClass = (typeof AI_EFFECT_CLASSES)[number];
/**
 * 出口认领的状态：claimed 已放行、还没回报；in_doubt 放行后会话换了手，是否执行完不确定。
 */
export const AI_OUTLET_CLAIM_STATUSES = ['claimed', 'succeeded', 'failed', 'in_doubt'] as const;
/** 出口认领的答复，claimed 以外都不许执行 */
export const AI_OUTLET_ANSWERS = [
  'claimed',
  'lease_lost',
  'already_claimed',
  'call_changed',
  'approval_invalid',
] as const;
export type AiOutletAnswer = (typeof AI_OUTLET_ANSWERS)[number];

export const AI_APPROVAL_ORIGINS = ['foreground', 'background'] as const;
export const AI_APPROVAL_STATUSES = ['pending', 'approved', 'denied', 'expired', 'voided'] as const;
export type AiApprovalStatus = (typeof AI_APPROVAL_STATUSES)[number];
export const AI_APPROVAL_VIA = ['pc', 'mobile', 'sdk', 'auto_review', 'rule'] as const;
/** ai_approvals.void_reason：用户插了话；回合停了；同一步里前面那件没做成 */
export const AI_VOID_REASONS = ['interjected', 'stopped', 'earlier_failed'] as const;
export type AiVoidReason = (typeof AI_VOID_REASONS)[number];

/** 回合没答完就结束的原因：前几个是人、熔断或设置叫停的，后面是跑不下去了 */
export const AI_TURN_END_REASONS = [
  'stopped',
  'time_limit',
  'step_limit',
  'same_call_failed',
  'too_many_blocks',
  /** 这一次改满了设置里的上限（docs/10 §6.4）：人说接着做，再从头数 */
  'too_many_changes',
  /** 管理员打开了「AI 只能看、不能改」：修单的任务停在原地等，关掉以后自己接着做 */
  'read_only',
  /** 用量到了上限（docs/10 §12.5）：整个空间这个月的、这个人今天的。修单的任务停在原地等，加了以后自己接着做 */
  'month_used_up',
  'day_used_up',
  'model_error',
  'no_model',
  'interrupted',
] as const;

// ---------- 审批（§16.2 D10、§16.11） ----------

/**
 * 动作分几档（D10 第 2 层）：查看、在隔离工作区里改和跑、超出工作区、对外写、不能撤回。档位由工具按参数定，
 * 不让模型判断；合入和发布到正式不是工具，不在这里。
 */
export const AI_ACTION_TIERS = [
  'read',
  'workspace',
  'beyond',
  'external_write',
  'irreversible',
] as const;
export type AiActionTier = (typeof AI_ACTION_TIERS)[number];
/** 每档怎么处理：直接做、先自动审查、每次问发起人、问发起人并验证本人 */
export const AI_TIER_MODES = ['direct', 'auto_review', 'ask', 'ask_strong'] as const;
export type AiTierMode = (typeof AI_TIER_MODES)[number];
/**
 * 能力开关（D10 第 1 层）：用执行器上的电脑、发外部消息、在成员自己的电脑上跑、在成员的代码目录里直接改着试。
 * 空间关掉谁都不能用；每人还能给自己再关掉。
 */
export const AI_CAPABILITIES = [
  'computer',
  'external_messages',
  'local_run',
  'local_direct',
] as const;
export type AiCapability = (typeof AI_CAPABILITIES)[number];
/**
 * 回合读过的外部内容（§16.11）：外部工单、网页、执行器输出、仓库里的文件、插件返回、带不可信标记的记忆、
 * 查以前对话取回的内容、服务器日志
 */
export const AI_TAINT_SOURCES = [
  'ticket',
  'web',
  'executor_output',
  'files',
  'plugin',
  'memory',
  'history',
  'logs',
] as const;
export type AiTaintSource = (typeof AI_TAINT_SOURCES)[number];
/**
 * 没做的原因：能力关了、确定性规则拦的、自动审查拒的、不能放行的硬规则；later 是修单时要人点头的动作，先不做，
 * 看结果时一起问（§16.20.1 U3）
 */
export const AI_BLOCK_KINDS = ['capability', 'rule', 'auto_review', 'hard', 'later'] as const;
export type AiBlockKind = (typeof AI_BLOCK_KINDS)[number];
/** ask_person 真的停下时缺什么：账号、验证码、权限；或者只有这个人能定、能给的 */
export const AI_BLOCKED_ON = ['access', 'only_person'] as const;
export type AiBlockedOn = (typeof AI_BLOCKED_ON)[number];
/** 插件工具给不给 AI 同事用（§16.13）：不给用、要确认、直接用（只有只读的工具能直接用） */
export const AI_PLUGIN_TOOL_MODES = ['off', 'ask', 'direct'] as const;
export type AiPluginToolMode = (typeof AI_PLUGIN_TOOL_MODES)[number];

/** 一个有副作用的调用怎么样了：最后是前四种之一；working 是放到后台、还没有结果（10 §13.2） */
export const AI_CALL_OUTCOMES = ['done', 'failed', 'not_run', 'in_doubt', 'working'] as const;

/** 会话记录里「回合停下了」这条的种类和内容 */
export const AI_TURN_END_ENTRY = 'cc.turn_end';
export interface AiTurnEnd {
  [k: string]: unknown;
  reason: AiTurnEndReason;
  calls: { call_key: string; tool: string; outcome: AiCallOutcome }[];
  /** 用量到了上限：能加的那几个人的名字 */
  admins?: string[];
}

/**
 * ai_session_views.view：列表和重连先读它，不用翻会话记录（§16.3）。回合编号是它第一条输入的提交编号。
 * 排队的消息按会话记录里的顺序；还没被 worker 取走的在 ai_inbox 里。
 */
export interface AiSessionView {
  turn: { id: number; inputs: number[]; state: 'running' | 'waiting'; asking: boolean } | null;
  last_end: { reason: AiTurnEndReason; detail: string | null } | null;
  queued: { turn_input: number; inbox_id: string | null }[];
  approvals: {
    id: string;
    description: string;
    tool_name: string;
    tier: AiActionTier;
    fields: { label: string; value: string }[];
    rationale: string | null;
    created_at: string;
    risk_level: string;
    expires_at: string;
    mobile_allowed: boolean;
    strong_auth: boolean;
    taint_sources: AiTaintSource[];
    can_remember: boolean;
    review_failed: boolean;
    items: {
      id: string;
      description: string;
      tier: AiActionTier;
      fields: { label: string; value: string }[];
      strong_auth: boolean;
    }[];
    total: number | null;
    unexamined: boolean;
  }[];
}

/** 带着引用说的话（§16.1）：data 里是原话和引用；没带引用的就是普通的用户消息 */
export const AI_ASK_ENTRY = 'cc.ask';
/**
 * 话题关于什么（§16.1）：工作项另有 work_item_id；skill 是一份 Skill，setup 是这个空间的开工向导，request 是
 * 替还没建成单的一句话找代码（§16.20.1 第 33 条，不进话题列表）
 */
export const AI_ABOUT_KINDS = ['skill', 'setup', 'request'] as const;
export type AiAboutKind = (typeof AI_ABOUT_KINDS)[number];
/** 引用能指什么：交付里的一处代码、一步的执行日志、一份 Skill、开工向导的一步、点了结果卡上的哪个按钮、贴的截图或录屏、一张单、本人一个没有单号的任务、正在看的那一页或列表里选中的几张 */
export const AI_REF_KINDS = [
  'code',
  'log',
  'skill',
  'setup',
  'card_action',
  'file',
  'ticket',
  'task',
  'page',
] as const;
/** 开工向导的步骤 */
export const AI_SETUP_STEPS = ['connect', 'repos', 'envs', 'check'] as const;

/** 以前「从这里分叉」开出的话题，第一条就是它，写明这条对话属于哪个话题。现在不再写，只为读得对那时留下的记录 */
export const AI_FORK_ENTRY = 'cc.fork';
/** 根对话的第一条，模型看不到：有了它，第一句话也有「前一条」，重答能从它分叉 */
export const AI_START_ENTRY = 'cc.start';

export const AI_ENV_KINDS = ['personal', 'task', 'verify', 'scratch', 'device'] as const;
export const AI_ENV_HOLDER_KINDS = ['session', 'check', 'human_takeover'] as const;

export const AI_WORK_ITEM_KINDS = [...TICKET_KINDS, 'none'] as const;

/** acceptance：工作流 AI 节点改代码之前，看不到改动、只在原代码上写验收检查的盲写任务（§16.12 第 2 步） */
export const AI_TASK_KINDS = ['code', 'research', 'acceptance'] as const;
/** 单一写者只看 active 的任务（§16.3 ai_tasks） */
export const AI_TASK_STATUSES = ['active', 'done', 'failed', 'cancelled'] as const;
/**
 * 任务卡上显示的状态（§16.2 D6）：系统按会话记录和任务表推算，自上而下取第一个符合的，不落库，模型也报不了。
 * stopped 有停止登记、failed 以失败结束、cancelled 取消了、done 做完了、review 系统判定通过等人审核、asking 有没答的
 * 提问或确认卡、no_credit 模型账户没额度了，充值后自己接着做、queued 还没分到电脑或执行名额、stuck 太久没有新活动（只是提醒）、running 以上都不是
 */
export const AI_TASK_STATES = [
  'stopped',
  'failed',
  'cancelled',
  'done',
  'review',
  'asking',
  'no_credit',
  'queued',
  'stuck',
  'running',
] as const;
export type AiTaskState = (typeof AI_TASK_STATES)[number];
/** 任务的步骤是 AI 现列的（docs/10 §17.15 第 1 条）：一步现在怎么样，一共最多几步 */
export const AI_STEP_STATES = ['todo', 'doing', 'done'] as const;
export const AI_STEPS_MAX = 12;
/** 任务单（§16.2 D6）：系统拼装、作为任务会话的第一条输入；data 是结构化的任务单 */
export const AI_TASK_BRIEF_ENTRY = 'cc.task_brief';
/** 工作流材料（06 §17.1 第 8 条）：工作流节点投给任务的材料，模型当输入读、界面不显示成用户消息 */
export const AI_WORKFLOW_MATERIAL_ENTRY = 'cc.workflow_material';

/** 从对话里开的一件事：任务，或者提的一个问题（以后变成一张单）；子任务不算（docs/10 §17.13） */
export const AI_OPENED_KINDS = ['task', 'request'] as const;
/** 等的一件事：还可以直接说一张单，不一定是这段对话开的 */
export const AI_WAITED_KINDS = [...AI_OPENED_KINDS, 'ticket'] as const;
/**
 * 那件事现在怎么样，系统现算：working 在做、asking 停下来问人、stuck 卡住了、ready 做完了等人看、approved 通过了还没
 * 发到正式、done 完了、dropped 不做了
 */
export const AI_OPENED_STATES = [
  'working',
  'asking',
  'stuck',
  'ready',
  'approved',
  'done',
  'dropped',
] as const;
export type AiOpenedState = (typeof AI_OPENED_STATES)[number];
/** 两件合成一件做，停掉的那件并到哪种东西里（docs/10 §17.13 第 29 条） */
export const AI_MERGE_INTO = ['ticket', 'task'] as const;
/** 停掉的那件可能还有没推上去的改动，留在哪台电脑上：人自己登记的，还是给任务开的 */
export const AI_MERGE_LEFT = ['own', 'task'] as const;
export type AiMergeLeft = (typeof AI_MERGE_LEFT)[number];
/** 事情到哪了，系统投进开它的那段对话；data 是 AiReport，不是人说的话 */
export const AI_REPORT_ENTRY = 'cc.report';

export const ACCEPTANCE_CHECK_KINDS = ['repro', 'acceptance'] as const;
export const ACCEPTANCE_CHECK_AUTHORS = ['human', 'blind_session'] as const;
export const GATE_RESULTS = ['pass', 'fail', 'needs_human'] as const;
export const GATE_LEVELS = ['L0', 'L1', 'L2'] as const;
/**
 * AI 说明里一句话靠哪项检查证明（§16.12 第 8 步）：请求检查时证据还没有，AI 引用的是检查项；判定出来后系统把它
 * 对到这次提交的证据上。before / after / reversed 是验收检查（Bug 是复现检查）在改之前、改之后、撤掉改动再跑。
 */
export const AI_CLAIM_CITES = [
  'before',
  'after',
  'reversed',
  'tests',
  'build',
  'typecheck',
] as const;
export type AiClaimCite = (typeof AI_CLAIM_CITES)[number];
/** 每项检查的证据种类（evidence_items.kind）：AI 写的复现测试、盲写的验收检查、浏览器复现都算 */
export const CLAIM_CITE_KINDS: Record<AiClaimCite, readonly string[]> = {
  before: ['base-accept', 'base-repro', 'browser-base'],
  after: ['head-accept', 'head-repro', 'browser-head'],
  reversed: ['reverse-accept', 'reverse-repro'],
  tests: ['head-tests'],
  build: ['head-build'],
  typecheck: ['head-typecheck'],
};
/** 一句说明为什么没核实：没引用、这次提交没有这项检查、引用的检查没过（和检查结果对不上） */
export const AI_CLAIM_UNVERIFIED = ['no_cite', 'not_this_commit', 'conflict'] as const;

/** 用户级变更（06 §16.3 user_changes）；`card_count` 是待答的确认卡多了或少了 */
export const USER_CHANGE_KINDS = [
  'session_created',
  'session_deleted',
  'turn_started',
  'turn_ended',
  'inbox_item',
  'card_count',
  'task_updated',
  'routine_updated',
  'feed_updated',
] as const;
export type UserChangeKind = (typeof USER_CHANGE_KINDS)[number];

export const AI_SCHEDULE_STATUSES = ['active', 'paused'] as const;
/**
 * 定时的种类：本人在对话里建的定时；主动检查（AC7d，每人最多一条，由「动态」页的设置管，不进定时列表）。两种走同一套
 * 到点、会话、冻结工具、交卡、自动暂停。
 */
export const AI_SCHEDULE_KINDS = ['routine', 'proactive'] as const;
export type AiScheduleKind = (typeof AI_SCHEDULE_KINDS)[number];
/**
 * 定时为什么停着（AC7a）：本人点了暂停；连续几次跑完都没人打开看，自动暂停；定时的主人不在这个空间了。
 * 后两种在界面上是橙色「停了」。
 */
export const AI_ROUTINE_PAUSE_REASONS = ['by_user', 'unseen', 'owner_left'] as const;
export type AiRoutinePauseReason = (typeof AI_ROUTINE_PAUSE_REASONS)[number];
/** 多久跑一次：工作日、每天、每周几、每隔几小时、只一次；时间都按建定时的人的时区 */
export const AI_ROUTINE_KINDS = ['weekdays', 'daily', 'weekly', 'hourly', 'once'] as const;
export type AiRoutineKind = (typeof AI_ROUTINE_KINDS)[number];
/**
 * 定时能用的工具（06 §16.2 D13）：后台没人看着，只开查东西的。建的时候从这里挑，挑中的冻结在定时上，之后每次只用这几样。
 */
export const AI_ROUTINE_TOOLS = [
  'find_tickets',
  'read_ticket',
  'list_releases',
  'intake_status',
  'find_attention',
] as const;
export type AiRoutineTool = (typeof AI_ROUTINE_TOOLS)[number];
/** 一次跑得怎样：跑完了；没跑成（额度、模型出错、停下）；没跑（定时停了、主人不在了） */
export const AI_ROUTINE_OUTCOMES = ['done', 'failed', 'skipped'] as const;
export type AiRoutineOutcome = (typeof AI_ROUTINE_OUTCOMES)[number];
/** 每次的结果发到哪：只在定时自己的页面，还是同时按时间插进主对话（AC7b） */
export const AI_ROUTINE_DELIVERIES = ['routine', 'main'] as const;
export type AiRoutineDelivery = (typeof AI_ROUTINE_DELIVERIES)[number];
export const AI_CONSTRAINT_SCOPES = ['session', 'user'] as const;
export const AI_MEMORY_STATUSES = ['active', 'pending_confirm', 'deleted'] as const;
/** 登记的等待（docs/10 §17.13）：等几件事，或者等到一个时间 */
export const AI_COMMITMENT_KINDS = ['items', 'time'] as const;
/** 几件事等到什么算到了：ready 都做完了、approved 都通过了、usable 都能用了 */
export const AI_WAIT_UNTIL = ['ready', 'approved', 'usable'] as const;
export type AiWaitUntil = (typeof AI_WAIT_UNTIL)[number];
/** 为什么结束：met 等到了、broken 有一件不做了或者看不到了、expired 到期了；cancelled 人不要了，不用说 */
export const AI_WAIT_RESULTS = ['met', 'broken', 'expired'] as const;
export type AiWaitResult = (typeof AI_WAIT_RESULTS)[number];
export const AI_COMMITMENT_STATUSES = ['waiting', ...AI_WAIT_RESULTS, 'cancelled'] as const;

/** 动态收件箱条目种类（AC7d，06 §16.2 D13）：主动检查发现、定时跑完的结果 */
export const AI_FEED_KINDS = ['proactive', 'routine'] as const;
export type AiFeedKind = (typeof AI_FEED_KINDS)[number];
export const AI_FEED_TONES = ['normal', 'blue', 'orange', 'red', 'green'] as const;
export type AiFeedTone = (typeof AI_FEED_TONES)[number];
/** 主动检查项（AC7d）：前 3 项默认勾选；ops_health 仅对具备执行器或连接器管理权限的成员显示和生效 */
export const AI_PROACTIVE_CHECKS = [
  'stale_reviews',
  'stuck_tasks',
  'pending_releases',
  'ops_health',
] as const;
export type AiProactiveCheck = (typeof AI_PROACTIVE_CHECKS)[number];
export const AI_PROACTIVE_DEFAULT_CHECKS: readonly AiProactiveCheck[] = [
  'stale_reviews',
  'stuck_tasks',
  'pending_releases',
];
export const AI_PROACTIVE_INTERVALS = ['1h', '2h', '4h', 'daily'] as const;
export type AiProactiveInterval = (typeof AI_PROACTIVE_INTERVALS)[number];
export const AI_PROACTIVE_STALE_HOURS = [4, 12, 24, 48] as const;
export type AiProactiveStaleHours = (typeof AI_PROACTIVE_STALE_HOURS)[number];
export const AI_PROACTIVE_PAUSE_REASONS = ['unseen', 'owner_left'] as const;
export type AiProactivePauseReason = (typeof AI_PROACTIVE_PAUSE_REASONS)[number];
