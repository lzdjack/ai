// AI 同事的接口（docs/06 §16.9）：会话列表、会话记录、上行命令和回执，以及 WebSocket 上的会话事件、逐字增量、快照。
// 会话事件的 seq 是写入单位的提交序号（commit_seq）：同一个会话里只增不减，但不连续（别的对话、文档也占号），
// 所以缺口由服务端按「上次给到第几号」补，客户端只记最后收到的号。
import { LayoutAction, LayoutView } from './api-layouts.ts';
import { UiSpec } from '@cloudcraft/ui-spec';

/** 结果卡的界面 JSON（§16.19）：从这里导出，接口描述和手机端客户端里才有名字 */
export { UiElement, UiSpec } from '@cloudcraft/ui-spec';
import { Type, type Static } from 'typebox';
import {
  AI_ABOUT_KINDS,
  AI_ACTION_TIERS,
  AI_APPROVAL_VIA,
  AI_CALL_OUTCOMES,
  AI_CONSTRAINT_SCOPES,
  AI_FEED_KINDS,
  AI_FEED_TONES,
  AI_MERGE_LEFT,
  AI_OPENED_STATES,
  AI_WAITED_KINDS,
  AI_WAIT_RESULTS,
  AI_WAIT_UNTIL,
  AI_PROACTIVE_CHECKS,
  AI_PROACTIVE_INTERVALS,
  AI_PROACTIVE_PAUSE_REASONS,
  AI_REF_KINDS,
  AI_REJECT_REASONS,
  AI_ROUTINE_DELIVERIES,
  AI_ROUTINE_KINDS,
  AI_ROUTINE_OUTCOMES,
  AI_ROUTINE_PAUSE_REASONS,
  AI_ROUTINE_TOOLS,
  AI_SCHEDULE_STATUSES,
  AI_SESSION_KINDS,
  AI_TAINT_SOURCES,
  AI_SETUP_STEPS,
  AI_TURN_END_REASONS,
} from './ai-colleague.ts';
import { AI_SHOWS, AiDone } from './api-access-keys.ts';
import { ATTACHMENTS_PER_REQUEST } from './api-attachments.ts';
import {
  AiCommandRun,
  AiFileChange,
  AiMergedInto,
  AiQuestion,
  AiTaskBrief,
  AiTaskStep,
  AiTaskSummary,
} from './api-ai-task.ts';
import { LogLookup } from './api-logs.ts';
import { AiTaught } from './api-remembered.ts';
import { ReviewLocation } from './api-tickets.ts';
import { AiOpen } from './open-at.ts';
import { Nullable, Page } from './schema-kit.ts';

const uuid = Type.String({ format: 'uuid' });
const Text = Type.String({ minLength: 1, maxLength: 100_000 });
const ClientMsgId = Type.String({ minLength: 1, maxLength: 100 });

/** 回合停下时，一个有副作用的调用怎么样了（单独命名：手机端生成的类型不和复测的结果重名） */
export const AiCallOutcome = Type.Enum([...AI_CALL_OUTCOMES]);
export type AiCallOutcome = Static<typeof AiCallOutcome>;

/** 回合为什么没答完就结束了 */
export const AiTurnEndReason = Type.Enum([...AI_TURN_END_REASONS]);
export type AiTurnEndReason = Static<typeof AiTurnEndReason>;

/** 还没结束的回合：在跑，或停下等人确认卡（单独命名：手机端生成的类型不和界面库的 State 重名） */
export const AiOpenTurnState = Type.Enum(['running', 'waiting']);

export const AiTurnState = Type.Enum(['idle', 'running', 'waiting']);
export type AiTurnState = Static<typeof AiTurnState>;

export const AiSessionSummary = Type.Object({
  id: uuid,
  kind: Type.Enum([...AI_SESSION_KINDS]),
  /** 主对话为空；话题是用户起的名字或第一句话 */
  title: Nullable(Type.String()),
  parent_session_id: Nullable(uuid),
  work_item_id: Nullable(uuid),
  /** 项目对话：哪个项目；名字总是现在的 */
  project: Type.Optional(Type.Object({ id: uuid, name: Type.String() })),
  /** 关于一份 Skill 或开工向导的话题；一人一个，从原来的地方再问就回到它 */
  about: Nullable(Type.Object({ kind: Type.Enum([...AI_ABOUT_KINDS]), skill_id: Nullable(uuid) })),
  /** 拿登录钥匙说的话在这个会话里（10 §9.3） */
  by_key: Type.Optional(Type.Boolean()),
  turn_state: AiTurnState,
  /** 等你确认的卡几张 */
  pending_cards: Type.Integer(),
  /** 任务会话：任务卡上的状态和步骤（§16.2 D6）；别的会话为空 */
  task: Nullable(AiTaskSummary),
  created_at: Type.String(),
  updated_at: Type.String(),
});
export type AiSessionSummary = Static<typeof AiSessionSummary>;
export const AiSessionList = Page(AiSessionSummary);
export type AiSessionList = Static<typeof AiSessionList>;

/** 最多写一样：关于哪张单、哪份 Skill，或这个空间的开工向导 */
export const CreateAiTopicRequest = Type.Object({
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  work_item_id: Type.Optional(uuid),
  skill_id: Type.Optional(uuid),
  setup: Type.Optional(Type.Boolean()),
  /** 只有拿钥匙说话的程序写：它能显示什么（10 §9.4） */
  show: Type.Optional(Type.Enum([...AI_SHOWS])),
});
export type CreateAiTopicRequest = Static<typeof CreateAiTopicRequest>;
/** 打开本人在一个项目里的对话，没有就建（docs/10 §17.16 第 2 条） */
export const AiProjectSession = Type.Object({ id: uuid });
export type AiProjectSession = Static<typeof AiProjectSession>;

/**
 * 引用（§16.1）：问的时候指着什么。只带编号和版本，内容由 AI 用工具现查，所以看到的总是它现在的样子、也不越过本人的
 * 权限。发送时按 kind 填对应的几项，名字由服务端核对后补上。
 */
export const AiRef = Type.Object({
  kind: Type.Enum([...AI_REF_KINDS]),
  /** code、log：哪张单的第几轮 */
  work_item_id: Type.Optional(uuid),
  round_no: Type.Optional(Type.Integer({ minimum: 1 })),
  /** code：哪个文件的哪几行；text 只给人看 */
  location: Type.Optional(ReviewLocation),
  /** log：哪一步的第几次 */
  step_key: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  attempt_no: Type.Optional(Type.Integer({ minimum: 1 })),
  /** skill：哪份，问的时候草稿是第几版 */
  skill_id: Type.Optional(uuid),
  rev: Type.Optional(Type.Integer({ minimum: 0 })),
  /** task：本人的哪个任务 */
  task_id: Type.Optional(uuid),
  /** ticket：单号（M-8），或外面那边的编号 */
  ticket_no: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  /**
   * page：在看哪一页（§4.2）。只带编号：哪张单（work_item_id）的第几轮、停在哪个标签；在列表里选了几张就写单号
   */
  tab: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  items: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { minItems: 1, maxItems: 20 }),
  ),
  /** file：POST …/request-files 传上来、还没用掉的那一份 */
  file_id: Type.Optional(uuid),
  /** setup：向导的哪一步 */
  setup_step: Type.Optional(Type.Enum([...AI_SETUP_STEPS])),
  /**
   * card_action：点了哪张结果卡（这一次跑）的哪一块、列表里第几条（06 §16.19「按钮」）。调什么、参数是什么由
   * 服务端从存着的卡里取（tool、args），请求里带的不算
   */
  result_id: Type.Optional(uuid),
  layout: Type.Optional(LayoutAction),
  draft_id: Type.Optional(uuid),
  block: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
  item: Type.Optional(Type.Integer({ minimum: 0, maximum: 7 })),
  tool: Type.Optional(Type.String({ maxLength: 80 })),
  args: Type.Optional(
    Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()])),
  ),
  /** 服务端写的：单号、Skill 的名字、按钮上的字或附件名 */
  title: Type.Optional(Type.String({ maxLength: 200 })),
  /** 服务端写的：log 那一步自己起的名字 */
  step_title: Type.Optional(Type.String({ maxLength: 200 })),
});
export type AiRef = Static<typeof AiRef>;
const Refs = Type.Optional(Type.Array(AiRef, { minItems: 1, maxItems: ATTACHMENTS_PER_REQUEST }));

/** 建议稿（§16.1 Skills）：AI 写好的整篇，人点「用这一版」才进草稿 */
export const AiSuggestion = Type.Object({
  skill_id: uuid,
  /** 照着草稿的第几版写的 */
  rev: Type.Integer(),
  name: Nullable(Type.String()),
  description: Nullable(Type.String()),
  body: Type.String(),
  /** 写进去了的「记住的」（§16.20.1 第 27 条）：这一版启用以后，它们不再单独用 */
  lesson_ids: Type.Array(uuid),
});
export type AiSuggestion = Static<typeof AiSuggestion>;

/** 对一步失败的解读（§16.1 AI 解读）：是 AI 的推断，界面上和报错原文分开、标着「待核实」 */
export const AiExplanation = Type.Object({
  work_item_id: uuid,
  round_no: Type.Integer(),
  step_key: Type.String(),
  attempt_no: Type.Integer(),
  /** 日志里看得到的 */
  confirmed: Type.Array(Type.String()),
  /** 还说不准的 */
  unconfirmed: Type.Array(Type.String()),
  next_step: Type.String(),
  /** 依据：日志的第几行到第几行，和页面上的行号一致 */
  lines: Type.Array(Type.Object({ from: Type.Integer(), to: Type.Integer() })),
});
export type AiExplanation = Static<typeof AiExplanation>;

/** 一个回答有几个版本、现在看的是第几个（从 1 数） */
export const AiVersions = Type.Object({ at: Type.Integer(), of: Type.Integer() });

/**
 * segment：主对话里换了话题，text 是段名；compaction：从这里起模型只读较早内容的摘要；brief：任务会话开头的任务单
 */
export const AiItemKind = Type.Enum([
  'brief',
  'material',
  'report',
  'user',
  'assistant',
  'tool',
  'turn_end',
  'compaction',
  'segment',
]);
export type AiItemKind = Static<typeof AiItemKind>;

/** 会话记录里的一条，按显示需要整理过；模型看的原文不外露 */
export const LayoutDraftCard = Type.Object({
  draft_id: uuid,
  slot: Type.String(),
  note: Type.String(),
  view: LayoutView,
  can_save: Type.Boolean(),
  /** 改的是事项页：一句一样，改了什么 */
  changes: Type.Optional(Type.Array(Type.String())),
  /** 已经存成第几版；还没存的是空的 */
  saved_no: Nullable(Type.Integer()),
});
export type LayoutDraftCard = Static<typeof LayoutDraftCard>;

/** 「差一步，你来填」（docs/10 §6.6）：AI 准备好的内容，打开页面上现成的表单，剩下的由本人填 */
export const AiFormCard = Type.Object({
  /** 点保存时的操作编号：填好以后这张卡就算做完，再点也只做一次 */
  id: Type.String(),
  /** 哪个操作，也就是打开哪个表单 */
  action: Type.String(),
  /** 要做什么，一句话 */
  text: Type.String(),
  /** 已经准备好的，一行一项 */
  fields: Type.Array(Type.Object({ label: Type.String(), value: Type.String() })),
  /** 还要本人做的那一步 */
  left: Type.String(),
  /** 先填进表单里的，对象都是编号；没有密码和密钥 */
  values: Type.Record(Type.String(), Type.Unknown()),
  /** 已经填好、保存了；每次读对话时看 */
  done: Type.Boolean(),
});
export type AiFormCard = Static<typeof AiFormCard>;
/** 从这段对话开的事到哪了（docs/10 §17.13）：给人看的卡和给 AI 看的话都照它写 */
export const AiOpenedKindT = Type.Enum([...AI_WAITED_KINDS]);
export const AiOpenedStateT = Type.Enum([...AI_OPENED_STATES]);
export const AiOpenedRef = Type.Object({ type: AiOpenedKindT, id: uuid });
export type AiOpenedRef = Static<typeof AiOpenedRef>;
export const AiReportItem = Type.Object({
  ref: AiOpenedRef,
  /** 单号；还没有单的为空 */
  no: Nullable(Type.String()),
  title: Type.String(),
  state: AiOpenedStateT,
  /** 点了打开哪张单、哪个任务 */
  ticket_id: Nullable(uuid),
  session_id: Nullable(uuid),
  /** dropped：不是不做了，是并到了这一件里 */
  merged: Type.Optional(AiMergedInto),
  /** 并过去时可能有没推上去的改动，留在哪台电脑上 */
  left: Type.Optional(Type.Enum([...AI_MERGE_LEFT])),
  /** 没合成，它接着做：为什么（错误码） */
  not_merged: Type.Optional(Type.String()),
  /** 做完了的：它替人定了哪几处、什么没做没测（docs/10 §17.15 第 7 条）；没有就不写 */
  decided: Type.Optional(
    Type.Array(Type.Object({ question: Type.String(), chose: Type.String() })),
  ),
  not_done: Type.Optional(Type.Array(Type.String())),
  /** asking：计划写好了，等人点头；是第几版 */
  plan: Type.Optional(Type.Integer({ minimum: 1 })),
  /** asking、stuck：停下的是它拆出来的这一件（docs/10 §17.16 第 22 条） */
  child: Type.Optional(Type.Object({ title: Type.String(), session_id: uuid })),
});
export type AiReportItem = Static<typeof AiReportItem>;
export const AiWaitResultT = Type.Enum([...AI_WAIT_RESULTS]);
export const AiWaitUntilT = Type.Enum([...AI_WAIT_UNTIL]);
/** 登记的一条等待结束了：等到以后要做的那句话，和为什么结束 */
export const AiReportWait = Type.Object({
  id: uuid,
  next: Type.String(),
  result: AiWaitResultT,
});
export type AiReportWait = Static<typeof AiReportWait>;
export const AiReport = Type.Object({
  items: Type.Array(AiReportItem),
  wait: Nullable(AiReportWait),
  /** 交给别的项目做的事到哪了：系统写的一行，AI 不接着回答；细的在那个项目的对话里（§17.16 第 14 条） */
  brief: Type.Optional(Type.Literal(true)),
  /** brief：哪个项目、那段对话；不是交过去的事没有 */
  project: Type.Optional(Type.Object({ id: uuid, name: Type.String(), session_id: uuid })),
});
export type AiReport = Static<typeof AiReport>;
/** 这句话是从别处交过来的（§17.16 第 13 条）：从全局 AI、别的程序，还是另一个项目 */
export const AiHandedFrom = Type.Object({
  kind: Type.Enum(['main', 'outside', 'project']),
  /** project：那个项目的名字 */
  name: Nullable(Type.String()),
  session_id: uuid,
  /** AI 加的一句：说的是其中哪一件；不是人说的 */
  about: Nullable(Type.String()),
});
export type AiHandedFrom = Static<typeof AiHandedFrom>;
/** 交给了哪个项目、那边因为这句话开了哪几件；每次读时现算（§17.16 第 12 条） */
export const AiHandoff = Type.Object({
  id: uuid,
  project: Type.Object({ id: uuid, name: Type.String() }),
  /** 本人在那个项目里的对话 */
  session_id: uuid,
  about: Nullable(Type.String()),
  /** 空的就是还在那边说着 */
  items: Type.Array(AiReportItem),
});
export type AiHandoff = Static<typeof AiHandoff>;
/** 这段对话还在等的一条，显示在输入框上面 */
export const AiWait = Type.Object({
  id: uuid,
  /** 几件事等到什么算到了；等一个时间的为空 */
  until: Nullable(AiWaitUntilT),
  /** 一共几件 */
  count: Type.Integer({ minimum: 0 }),
  next: Type.String(),
  /** 等一个时间的，就是那个时间；等几件事的，最晚等到什么时候 */
  due_at: Type.String({ format: 'date-time' }),
});
export type AiWait = Static<typeof AiWait>;
export const AiWaitList = Type.Object({ items: Type.Array(AiWait) });
export type AiWaitList = Static<typeof AiWaitList>;
export const AiItem = Type.Object({
  /** 条目编号；重答、换版本都指着用户那一条 */
  id: Type.Integer(),
  seq: Type.Integer(),
  kind: AiItemKind,
  text: Type.String(),
  /** 什么时候说的（用户、AI 的话和工具结果）；其余为空 */
  at: Nullable(Type.String()),
  /** user：带着的引用 */
  refs: Type.Optional(Type.Array(AiRef)),
  /** user：从别处交过来的 */
  handed_from: Type.Optional(AiHandedFrom),
  /** user：只留了记录，没有叫 AI 回答 */
  recorded: Type.Optional(Type.Literal(true)),
  /** user：话里有一段像密码，存下来之前遮住了 */
  masked: Type.Optional(Type.Boolean()),
  /** user：这一轮只用过只读工具，能重答；动过东西的不能 */
  read_only: Type.Optional(Type.Boolean()),
  /** user：这句话之后的回答有几个版本 */
  versions: Type.Optional(Nullable(AiVersions)),
  /** tool：哪个工具、四种结果里的哪一种；about 是看的哪一个（附件名）；did 是改了什么，一句话 */
  tool: Type.Optional(
    Type.Object({
      name: Type.String(),
      outcome: AiCallOutcome,
      about: Type.Optional(Type.String()),
      did: Type.Optional(Type.String()),
      /** 点了确认才发现内容和卡上写的不一样，没有做 */
      changed: Type.Optional(Type.Boolean()),
    }),
  ),
  /** tool：它交出来给人看的卡 */
  layout_draft: Type.Optional(LayoutDraftCard),
  form: Type.Optional(AiFormCard),
  suggestion: Type.Optional(AiSuggestion),
  explanation: Type.Optional(AiExplanation),
  /** brief：任务单 */
  brief: Type.Optional(AiTaskBrief),
  /** material：工作流节点投给任务的材料（第几轮） */
  material: Type.Optional(
    Type.Object({
      round_no: Type.Integer({ minimum: 1 }),
      /** 不是工作流的：另一件停掉、并到这里来做，交过来的东西 */
      merged: Type.Optional(Type.Literal(true)),
    }),
  ),
  /** report：从这段对话开的事到哪了 */
  report: Type.Optional(AiReport),
  /** tool：交给了哪个项目；看不到那个项目了就没有 */
  handoff: Type.Optional(AiHandoff),
  /** tool：在电脑上改了一个文件，前后差几行 */
  change: Type.Optional(AiFileChange),
  /** tool：在电脑上跑了一条命令 */
  command: Type.Optional(AiCommandRun),
  /** tool：做完能撤回的，是哪一次、撤过没有 */
  undo: Type.Optional(Type.Object({ run: uuid, done: Type.Boolean() })),
  /** tool：撤回了前面哪几件 */
  undid: Type.Optional(Type.Array(uuid)),
  /** tool：打开了工作台的哪里（docs/10 §3.6） */
  open: Type.Optional(AiOpen),
  /** tool：AI 停下来问人 */
  question: Type.Optional(AiQuestion),
  /** tool：AI 列的步骤，和现在做到哪了 */
  steps: Type.Optional(Type.Array(AiTaskStep)),
  /** tool：开出来的任务（主对话里显示成任务卡） */
  task_session_id: Type.Optional(uuid),
  /** tool：主对话里说一句报的问题（§16.20.1 第 43 条），卡跟着它走到哪一步变 */
  request_id: Type.Optional(uuid),
  /** tool：教一次的结果（§16.20.1 第 21 条），每次读按本人此刻的权限补 */
  taught: Type.Optional(AiTaught),
  /** tool：在服务器日志里搜了一次（§16.23.1 第 23 条）：搜了什么、几条，每次读按本人此刻的权限补；没有原文 */
  log_lookup: Type.Optional(LogLookup),
  /** turn_end：回合没答完就结束了，为什么、每个会改东西的调用怎么样了 */
  end: Type.Optional(
    Type.Object({
      reason: AiTurnEndReason,
      calls: Type.Array(
        Type.Object({
          tool: Type.String(),
          outcome: AiCallOutcome,
        }),
      ),
      /** 用量到了上限：找谁加 */
      admins: Type.Optional(Type.Array(Type.String())),
    }),
  ),
  /** assistant：生成到一半被打断留下的部分 */
  aborted: Type.Optional(Type.Boolean()),
  /** 前面答到一半出错的那几条，这条是重新答的；那几条不再显示 */
  replaces: Type.Optional(Type.Array(Type.Integer())),
  /** assistant：主力模型没有回答，这句是备用模型答的 */
  backup: Type.Optional(Type.Boolean()),
  /** compaction：模型从这里起只读摘要，之前这么多条整理掉了（原文都在，往前翻得到） */
  covered: Type.Optional(Type.Integer()),
});
export type AiItem = Static<typeof AiItem>;

export const AiQueued = Type.Object({
  /** 客户端发的编号；还没被 AI 读到的可以撤回 */
  client_msg_id: Nullable(Type.String()),
  text: Type.String(),
  refs: Type.Optional(Type.Array(AiRef)),
  /** 话里有一段像密码，存下来之前遮住了 */
  masked: Type.Optional(Type.Boolean()),
});

/** 等人确认的卡（§16.10）：要做什么由系统按工具和参数写，不是 AI 的原话 */
/** 卡上的一行：发到、内容、第几轮……由系统按工具和参数写 */
export const AiCardField = Type.Object({ label: Type.String(), value: Type.String() });
export type AiCardField = Static<typeof AiCardField>;

/** 一张卡上的一件事；答复时能单独去掉（`AiApprovalDecision.skip`） */
export const AiCardItem = Type.Object({
  id: uuid,
  description: Type.String(),
  tier: Type.Enum(AI_ACTION_TIERS),
  fields: Type.Array(AiCardField),
  strong_auth: Type.Boolean(),
});
export type AiCardItem = Static<typeof AiCardItem>;

export const AiApprovalCard = Type.Object({
  id: uuid,
  /** 要做什么：系统按工具和参数写，不用 AI 的话 */
  description: Type.String(),
  tool_name: Type.String(),
  tier: Type.Enum(AI_ACTION_TIERS),
  fields: Type.Array(AiCardField),
  /** AI 说明：AI 调这个工具时自己说的话，单独标出来；没说为空 */
  rationale: Nullable(Type.String()),
  created_at: Type.String(),
  risk_level: Type.String(),
  expires_at: Type.String(),
  /** 手机上能不能答；不能时手机端写「到电脑上确认」（§16.10 第 1 条） */
  mobile_allowed: Type.Boolean(),
  /** 不能撤回的动作：在本机验证本人（面容、指纹）以后再批 */
  strong_auth: Type.Boolean(),
  /** 这一轮读过的外部内容；不空时必须人点，自动审查不能放行（§16.11） */
  taint_sources: Type.Array(Type.Enum(AI_TAINT_SOURCES)),
  /** 能点「以后都允许」：正式、不能撤回、读过外部内容的不能 */
  can_remember: Type.Boolean(),
  /** 自动审查没给出结论，转给人 */
  review_failed: Type.Boolean(),
  /** 好几件事合成的一张：里面每一件，照做的顺序；只有一件时为空 */
  items: Type.Array(AiCardItem),
  /** 一次要改很多处才问的：这一次回答一共要改几处；别的原因问的为空 */
  total: Nullable(Type.Integer()),
  /** 备用模型要做的、它又没考过，所以问人（docs/10 §13.5） */
  unexamined: Type.Boolean(),
});
export type AiApprovalCard = Static<typeof AiApprovalCard>;

/** 答过、过期、作废的卡：对话里收成一行，右栏「处理过的卡」 */
export const AiSettledCard = Type.Object({
  id: uuid,
  description: Type.String(),
  tool_name: Type.String(),
  tier: Type.Enum(AI_ACTION_TIERS),
  status: Type.Enum(['approved', 'denied', 'expired', 'voided']),
  /** 谁、在哪答的；rule、auto_review 是没问人就放行的 */
  decided_via: Nullable(Type.Enum([...AI_APPROVAL_VIA])),
  decided_by_name: Nullable(Type.String()),
  /** 答复、过期或作废的时间 */
  at: Type.String(),
  void_reason: Nullable(Type.String()),
  /** 批了以后做成没有；working 正在做；还没做或没批为空 */
  outcome: Nullable(Type.Enum(['succeeded', 'failed', 'in_doubt', 'working'])),
});
export type AiSettledCard = Static<typeof AiSettledCard>;

/** 话题右栏：这个话题今天直接做了、自动审查放行、你批的、被拦下几次，和处理过的卡 */
export const AiSessionGuard = Type.Object({
  today: Type.Object({
    direct: Type.Integer(),
    auto_review: Type.Integer(),
    people: Type.Integer(),
    blocked: Type.Integer(),
  }),
  /** 最近 24 小时答过的卡（问过人的），新的在前 */
  settled: Type.Array(AiSettledCard),
});
export type AiSessionGuard = Static<typeof AiSessionGuard>;

/** 还没轮到的话前面有几个、大约多少秒（docs/10 §12.8）；轮到了是空，估不出时间 `seconds` 是空 */
export const AiSessionLine = Type.Object({
  line: Nullable(Type.Object({ ahead: Type.Integer(), seconds: Nullable(Type.Integer()) })),
});
export type AiSessionLine = Static<typeof AiSessionLine>;

export const AiSessionDetail = Type.Object({
  session: AiSessionSummary,
  /** 正在进行的回合：编号是它第一条输入的提交编号，插话和停止带上它 */
  turn: Nullable(
    Type.Object({
      id: Type.Integer(),
      state: AiOpenTurnState,
      /** 正在等模型说话：没有工具在做，也不是停下等人；很久没有第一个字时说「模型有点慢」 */
      asking: Type.Boolean(),
    }),
  ),
  last_end: Nullable(Type.Object({ reason: AiTurnEndReason })),
  queued: Type.Array(AiQueued),
  approvals: Type.Array(AiApprovalCard),
  items: Type.Array(AiItem),
  /** 更早的还有没有；带 `before=<最早一条的 id>` 再取 */
  has_more: Type.Boolean(),
  /** 读到第几号为止；订阅时从这里接着收 */
  head_seq: Type.Integer(),
  /** 用钥匙说话的会话才有：上一次答完时系统给的清单 */
  done: Type.Optional(Type.Array(AiDone)),
});
export type AiSessionDetail = Static<typeof AiSessionDetail>;

export const AiSessionQuery = Type.Object({
  before: Type.Optional(Type.Integer({ minimum: 1 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
});

const cmd = <T extends string, P extends Parameters<typeof Type.Object>[0]>(type: T, props: P) =>
  Type.Object({ type: Type.Literal(type), client_msg_id: ClientMsgId, ...props });

/**
 * 上行命令（§16.9）。send 的 mode：auto 有回合在跑就当插话、否则开新回合；steer 必须是插话（回合号对不上会被退回或
 * 转成新消息）；new_turn 排队等这一轮答完。
 */
export const AiCommand = Type.Union([
  cmd('send', {
    session_id: uuid,
    mode: Type.Enum(['auto', 'steer', 'new_turn']),
    expected_turn_id: Type.Optional(Nullable(Type.Integer())),
    text: Text,
    refs: Refs,
  }),
  cmd('withdraw', { session_id: uuid, target_client_msg_id: ClientMsgId }),
  cmd('stop', { session_id: uuid, turn_id: Type.Integer() }),
  cmd('stop_and_send', {
    session_id: uuid,
    turn_id: Type.Integer(),
    text: Text,
    refs: Refs,
  }),
  /** 我的所有会话里正在跑的回合都停下 */
  cmd('stop_all', {}),
  cmd('regenerate', { session_id: uuid, entry_id: Type.Integer() }),
  cmd('select_attempt', {
    session_id: uuid,
    entry_id: Type.Integer(),
    attempt: Type.Integer({ minimum: 1 }),
  }),
  /** 从这一条（含）往前的内容开一个新话题；new_session_id 由客户端起，收到 session_created 就能打开 */
]);
export type AiCommand = Static<typeof AiCommand>;

export const AiReceiptStatus = Type.Enum(['accepted', 'duplicate', 'rejected', 'converted']);
export const AiReceipt = Type.Object({
  client_msg_id: Type.String(),
  /** accepted 已登记、等 AI 处理；处理完再查会变成 converted / rejected */
  status: AiReceiptStatus,
  /** withdrawn：AI 还没读到就收回了 */
  reason: Nullable(Type.Enum([...AI_REJECT_REASONS, 'withdrawn'])),
});
export type AiReceipt = Static<typeof AiReceipt>;

/**
 * 记住的要求（§16.2 D12 约束清单）：只收用户自己说过的原话，用户点「记住」就算确认。每次回答都带上，不参与整理。
 * session = 只这个话题，user = 所有对话；到期后不再带上。
 */
export const AiConstraint = Type.Object({
  id: uuid,
  scope: Type.Enum([...AI_CONSTRAINT_SCOPES]),
  session_id: Nullable(uuid),
  text: Type.String(),
  source_session_id: uuid,
  source_entry_id: Type.Integer(),
  expires_at: Nullable(Type.String({ format: 'date-time' })),
  created_at: Type.String({ format: 'date-time' }),
  /** 「只在这个话题」的那个话题的标题；全列（记忆与规则页）时才带 */
  session_title: Type.Optional(Nullable(Type.String())),
});
export type AiConstraint = Static<typeof AiConstraint>;
export const AiConstraintList = Page(AiConstraint);
export type AiConstraintList = Static<typeof AiConstraintList>;
/** 带 session_id 列这个话题回答时会带上的；不带列我所有没过期的（记忆与规则页） */
export const AiConstraintQuery = Type.Object({ session_id: Type.Optional(uuid) });

export const CreateAiConstraintRequest = Type.Object({
  session_id: uuid,
  /** 用户说的那句话 */
  entry_id: Type.Integer({ minimum: 1 }),
  /** 只记其中一段时传：必须原样出自那句话；不传记整句 */
  text: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
  scope: Type.Enum([...AI_CONSTRAINT_SCOPES]),
  expires_at: Type.Optional(Nullable(Type.String({ format: 'date-time' }))),
});
export type CreateAiConstraintRequest = Static<typeof CreateAiConstraintRequest>;

/** 可改作用范围和有效期，原话不能改 */
/** 改范围和有效期：两项都照改后的样子发（手机端生成的客户端不发可选的空值，「一直有效」要能发 null） */
export const UpdateAiConstraintRequest = Type.Object({
  scope: Type.Enum([...AI_CONSTRAINT_SCOPES]),
  expires_at: Nullable(Type.String({ format: 'date-time' })),
});
export type UpdateAiConstraintRequest = Static<typeof UpdateAiConstraintRequest>;

/**
 * 只有本人的记忆（06 §16.20 第 9 条）：本人写的、AI 记下的。pending_confirm：AI 在读过外部内容的那一轮记下的，
 * 等本人确认。列表在 `/remembered`，和全队共用的一起。
 */
export const AiMemory = Type.Object({
  id: uuid,
  text: Type.String(),
  status: Type.Enum(['active', 'pending_confirm']),
  updated_at: Type.String({ format: 'date-time' }),
});
export type AiMemory = Static<typeof AiMemory>;
export const SaveAiMemoryRequest = Type.Object({
  text: Type.String({ minLength: 1, maxLength: 500 }),
});
export type SaveAiMemoryRequest = Static<typeof SaveAiMemoryRequest>;

/**
 * 定时的规则（AC7a，06 §16.2 D13）：time 是当地的「时:分」，weekly 带星期几（0 = 星期日），hourly 带隔几小时
 * （从 time 起算），once 只看 at。timezone 是建的时候这个人的时区，之后改个人时区不影响已建的定时。
 */
export const AiRoutineRule = Type.Object({
  kind: Type.Enum([...AI_ROUTINE_KINDS]),
  time: Type.Optional(Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' })),
  weekday: Type.Optional(Type.Integer({ minimum: 0, maximum: 6 })),
  every_hours: Type.Optional(Type.Integer({ minimum: 1, maximum: 12 })),
  at: Type.Optional(Type.String({ format: 'date-time' })),
  timezone: Type.String({ minLength: 1, maxLength: 64 }),
});
export type AiRoutineRule = Static<typeof AiRoutineRule>;

/** 一次跑的结果：跑完、没跑成、没跑（主人离开）；还在跑的为空 */
export const AiRoutineRunOutcome = Nullable(Type.Enum([...AI_ROUTINE_OUTCOMES]));
/**
 * 一次跑交的结果（AC7b，06 §16.19）：AI 用交卡工具交的一张卡（过了通用校验），或者没交卡、交不过时它最后说的那句。
 * 卡照哪份 Skill 的哪一版做的记在上面。
 */
export const AiRoutineResult = Type.Union([
  Type.Object({
    kind: Type.Literal('card'),
    spec: UiSpec,
    skill: Nullable(Type.Object({ name: Type.String(), version: Type.Integer() })),
  }),
  Type.Object({ kind: Type.Literal('text'), text: Type.String() }),
]);
export type AiRoutineResult = Static<typeof AiRoutineResult>;

/** 一次跑：计划的时间和结果 */
export const AiRoutineRun = Type.Object({
  /** 卡上的按钮靠它找到这张卡（AiRef card_action 的 result_id） */
  id: uuid,
  planned_at: Type.String({ format: 'date-time' }),
  outcome: AiRoutineRunOutcome,
  /** 没跑成、没跑的原因（回合结束的原因或 owner_left）；列表里的最近一次不带 */
  reason: Type.Optional(Nullable(Type.String())),
  /** 交的卡或最后那句；还在跑、没跑成的为空。列表里的最近一次不带 */
  result: Type.Optional(Nullable(AiRoutineResult)),
});
export type AiRoutineRun = Static<typeof AiRoutineRun>;

/** 一个定时：每次做什么、能用的工具都在建的时候定下，要换得重新建 */
export const AiRoutine = Type.Object({
  id: uuid,
  title: Type.String(),
  prompt: Type.String(),
  rule: AiRoutineRule,
  tools: Type.Array(Type.Enum([...AI_ROUTINE_TOOLS])),
  status: Type.Enum([...AI_SCHEDULE_STATUSES]),
  pause_reason: Nullable(Type.Enum([...AI_ROUTINE_PAUSE_REASONS])),
  /** 下一次什么时候跑；停着、只一次且跑过了的为空 */
  next_at: Nullable(Type.String({ format: 'date-time' })),
  /** 跑完了还没打开看的次数，到了上限自动暂停 */
  unseen_runs: Type.Integer(),
  /** 每次跑的结果在这个会话里 */
  session_id: uuid,
  /** 结果发到哪：main 的同时按时间插进主对话 */
  deliver: Type.Enum([...AI_ROUTINE_DELIVERIES]),
  /** 照哪份 Skill 做（引用时记下的版本）；没有的为空 */
  skill: Nullable(Type.Object({ id: uuid, name: Type.String(), version: Type.Integer() })),
  created_at: Type.String({ format: 'date-time' }),
  last_run: Nullable(AiRoutineRun),
});
export type AiRoutine = Static<typeof AiRoutine>;
export const AiRoutineList = Page(AiRoutine);
export type AiRoutineList = Static<typeof AiRoutineList>;

/** 定时详情：再加每次跑的时间和结果，新的在后；跑的内容读 session_id 的会话 */
export const AiRoutineDetail = Type.Object({
  ...AiRoutine.properties,
  runs: Type.Array(AiRoutineRun),
});
export type AiRoutineDetail = Static<typeof AiRoutineDetail>;

/** 主对话里按时间插的结果卡（deliver = main 的定时，最近 7 天）：只给人看，不进主对话的模型上下文 */
export const AiRoutineResultItem = Type.Object({
  /** 这一次跑 */
  id: uuid,
  routine_id: uuid,
  title: Type.String(),
  planned_at: Type.String({ format: 'date-time' }),
  finished_at: Type.String({ format: 'date-time' }),
  /** 定时上记的时区：卡上的「今天 09:00」按它写，和定时详情一致 */
  timezone: Type.String(),
  outcome: Type.Enum([...AI_ROUTINE_OUTCOMES]),
  /** 没跑成的原因；跑完的为空 */
  reason: Nullable(Type.String()),
  result: Nullable(AiRoutineResult),
});
export type AiRoutineResultItem = Static<typeof AiRoutineResultItem>;
export const AiRoutineResultList = Type.Object({ items: Type.Array(AiRoutineResultItem) });
export type AiRoutineResultList = Static<typeof AiRoutineResultList>;

/** 暂停、继续；改几点跑、做什么回主对话说（重新建） */
export const UpdateAiRoutineRequest = Type.Object({ status: Type.Enum([...AI_SCHEDULE_STATUSES]) });
export type UpdateAiRoutineRequest = Static<typeof UpdateAiRoutineRequest>;

/** 主动检查上次执行摘要（AC7d，06 §16.2 D13） */
export const AiProactiveLastSummary = Type.Object({
  ok: Type.Boolean(),
  findings: Type.Integer(),
  checked_at: Type.String({ format: 'date-time' }),
});
export type AiProactiveLastSummary = Static<typeof AiProactiveLastSummary>;

/** 个人主动检查配置（默认关，按 workspace + user 隔离） */
export const AiProactiveConfig = Type.Object({
  enabled: Type.Boolean(),
  checks: Type.Array(Type.Enum([...AI_PROACTIVE_CHECKS])),
  /** 当前用户能否配置并运行「采集与执行器异常」检查 */
  can_ops_health: Type.Boolean(),
  interval_kind: Type.Enum([...AI_PROACTIVE_INTERVALS]),
  /** interval_kind = daily 时生效，按个人时区 HH:MM，默认 10:00 */
  daily_time: Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }),
  /** 超时判定小时数（4 / 12 / 24 / 48，默认 24） */
  stale_hours: Type.Integer({ minimum: 4, maximum: 48 }),
  pause_reason: Nullable(Type.Enum([...AI_PROACTIVE_PAUSE_REASONS])),
  unseen_count: Type.Integer(),
  unseen_pause_limit: Type.Integer(),
  /** 名下任务几小时没动静算卡住（部署配置） */
  stuck_idle_hours: Type.Integer(),
  next_check_at: Nullable(Type.String({ format: 'date-time' })),
  last_checked_at: Nullable(Type.String({ format: 'date-time' })),
  last_summary: Nullable(AiProactiveLastSummary),
  /** 当前用户的免打扰状态，供动态右栏与手机设置页展示联动 */
  dnd: Type.Object({
    enabled: Type.Boolean(),
    start: Type.String(),
    end: Type.String(),
    timezone: Type.String(),
  }),
});
export type AiProactiveConfig = Static<typeof AiProactiveConfig>;

export const UpdateAiProactiveConfigRequest = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
  checks: Type.Optional(Type.Array(Type.Enum([...AI_PROACTIVE_CHECKS]))),
  interval_kind: Type.Optional(Type.Enum([...AI_PROACTIVE_INTERVALS])),
  daily_time: Type.Optional(Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' })),
  stale_hours: Type.Optional(Type.Integer({ minimum: 4, maximum: 48 })),
});
export type UpdateAiProactiveConfigRequest = Static<typeof UpdateAiProactiveConfigRequest>;

/** 动态收件箱的一条记录（AC7d）：主动检查发现或定时结果，不进主对话上下文 */
export const AiFeedItem = Type.Object({
  id: uuid,
  kind: Type.Enum([...AI_FEED_KINDS]),
  source_key: Type.String(),
  schedule_id: Nullable(uuid),
  schedule_fire_id: Nullable(uuid),
  title: Type.String(),
  summary: Type.String(),
  tone: Type.Enum([...AI_FEED_TONES]),
  card: Nullable(UiSpec),
  skill: Nullable(Type.Object({ name: Type.String(), version: Type.Integer() })),
  read_at: Nullable(Type.String({ format: 'date-time' })),
  dismissed_until: Nullable(Type.String({ format: 'date-time' })),
  created_at: Type.String({ format: 'date-time' }),
});
export type AiFeedItem = Static<typeof AiFeedItem>;

export const AiFeedList = Type.Object({
  items: Type.Array(AiFeedItem),
  unread_count: Type.Integer(),
  proactive: AiProactiveConfig,
});
export type AiFeedList = Static<typeof AiFeedList>;

export const AiFeedQuery = Type.Object({
  filter: Type.Optional(Type.Enum(['all', 'unread', 'proactive', 'routine'])),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});
export type AiFeedQuery = Static<typeof AiFeedQuery>;

export const RunAiProactiveResponse = Type.Object({
  checked_at: Type.String({ format: 'date-time' }),
  findings: Type.Integer(),
  created: Type.Integer(),
  config: AiProactiveConfig,
});
export type RunAiProactiveResponse = Static<typeof RunAiProactiveResponse>;

/** 答复一张确认卡：谁答、从哪个端答都取自登录会话，不取自请求体 */
export const AiApprovalDecision = Type.Object({
  decision: Type.Enum(['approved', 'denied']),
  /** 以后都允许：只在卡上 can_remember 时有用，生成一条只放一模一样动作的规则 */
  remember: Type.Optional(Type.Boolean()),
  /** 客户端已在本机验证过本人；要验证本人的卡没有它批不下来 */
  strong_auth: Type.Optional(Type.Boolean()),
  /** 好几件事的卡批准时去掉哪几件（AiCardItem.id） */
  skip: Type.Optional(Type.Array(uuid, { maxItems: 200, uniqueItems: true })),
});
export type AiApprovalDecision = Static<typeof AiApprovalDecision>;
/** done：这次答复算数；其余是没算数的原因（已有结论、过期、作废，或你不能批） */
export const AiApprovalOutcome = Type.Object({
  status: Type.Enum(['done', 'approved', 'denied', 'expired', 'voided', 'not_allowed']),
  /** 已经有结论时是谁给的 */
  decided_by_name: Nullable(Type.String()),
  /** 作废的为什么（interjected、stopped……），手机端「这张卡已作废」浮层里写 */
  void_reason: Nullable(Type.String()),
});
export type AiApprovalOutcome = Static<typeof AiApprovalOutcome>;

export const AiReceiptQuery = Type.Object({ session_id: uuid });

/** WebSocket 上行：打开或重连时告诉服务端在看哪些会话、各收到第几号、正在生成的段落收到哪里 */
export interface AiWatch {
  op: 'ai.watch';
  /** 会话列表的事件收到第几号；不带就从现在起 */
  user_seq?: number;
  /** 刚打开页面时用，不知道收到第几号：最近这么多毫秒里的会话列表事件补发一遍 */
  recent_ms?: number;
  sessions: {
    session_id: string;
    last_seq: number;
    turn_id?: number;
    attempt?: number;
    run_epoch?: number;
    offset?: number;
  }[];
}

/** WebSocket 下行（加在现有的 change / hello / resync_required 之外） */
export type AiWsEvent =
  /** 会话里新增的条目，以及回合、排队、待确认卡的现状 */
  | {
      op: 'ai.ev';
      data: {
        session_id: string;
        items: AiItem[];
        head_seq: number;
        turn: AiSessionDetail['turn'];
        last_end: AiSessionDetail['last_end'];
        queued: AiSessionDetail['queued'];
        approvals: AiSessionDetail['approvals'];
        done?: AiSessionDetail['done'];
      };
    }
  /** 逐字增量：offset 是这段文字在本次生成里的起点（UTF-16 码元） */
  | {
      op: 'ai.delta';
      data: {
        session_id: string;
        turn_id: number;
        attempt: number;
        run_epoch: number;
        offset: number;
        text: string;
      };
    }
  /** 正在生成的段落到目前为止的全文；authoritative 为 false 表示可能已经中断、正在重试 */
  | {
      op: 'ai.snapshot';
      data: {
        session_id: string;
        turn_id: number;
        attempt: number;
        run_epoch: number;
        text: string;
        authoritative: boolean;
      };
    }
  /** 落后太多或换了版本：重新读整个会话 */
  | { op: 'ai.resync'; data: { session_id: string } }
  /** 会话列表变了：新建、删除、状态变化 */
  | { op: 'ai.user'; data: { user_seq: number; kind: string; ref_id: string | null } };

/** POST …/card-press：点了结果卡或团队界面上的哪个按钮，只说位置，调什么由服务端从存着的卡里取 */
export const CardPressRequest = Type.Object({ ref: AiRef }, { additionalProperties: false });
export type CardPressRequest = Static<typeof CardPressRequest>;

export const CardPressResult = Type.Object({
  /**
   * done：做完了；fill：还有要人填的（打回的意见）、要先确认的（发测试），到那张单上办；ask：这个按钮要 AI 来办，照旧在对话里发出去
   */
  outcome: Type.Enum(['done', 'fill', 'ask']),
  action: Nullable(Type.String()),
  /** done：做了什么，一句话 */
  text: Nullable(Type.String()),
  /** fill：在哪张单上办 */
  ticket_id: Nullable(Type.String()),
});
export type CardPressResult = Static<typeof CardPressResult>;
