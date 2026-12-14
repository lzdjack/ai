// AI 同事的接口（docs/06 §16.9）：会话列表、会话记录、上行命令和回执，以及 WebSocket 上的会话事件、逐字增量、快照。
// 会话事件的 seq 是写入单位的提交序号（commit_seq）：同一个会话里只增不减，但不连续（别的对话、文档也占号），
// 所以缺口由服务端按「上次给到第几号」补，客户端只记最后收到的号。
import { Type, type Static } from 'typebox';
import {
  AI_CALL_OUTCOMES,
  AI_CONSTRAINT_SCOPES,
  AI_REJECT_REASONS,
  AI_SESSION_KINDS,
  AI_TURN_END_REASONS,
} from './ai-colleague.ts';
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
  turn_state: AiTurnState,
  /** 等你确认的卡几张 */
  pending_cards: Type.Integer(),
  created_at: Type.String(),
  updated_at: Type.String(),
});
export type AiSessionSummary = Static<typeof AiSessionSummary>;
export const AiSessionList = Page(AiSessionSummary);
export type AiSessionList = Static<typeof AiSessionList>;

export const CreateAiTopicRequest = Type.Object({
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  work_item_id: Type.Optional(uuid),
});
export type CreateAiTopicRequest = Static<typeof CreateAiTopicRequest>;

/** 一个回答有几个版本、现在看的是第几个（从 1 数） */
export const AiVersions = Type.Object({ at: Type.Integer(), of: Type.Integer() });

/** segment：主对话里换了话题，text 是段名；compaction：从这里起模型只读较早内容的摘要 */
export const AiItemKind = Type.Enum([
  'user',
  'assistant',
  'tool',
  'turn_end',
  'compaction',
  'segment',
]);
export type AiItemKind = Static<typeof AiItemKind>;

/** 会话记录里的一条，按显示需要整理过；模型看的原文不外露 */
export const AiItem = Type.Object({
  /** 条目编号；重答、分叉、换版本都指着用户那一条 */
  id: Type.Integer(),
  seq: Type.Integer(),
  kind: AiItemKind,
  text: Type.String(),
  /** 什么时候说的（用户、AI 的话和工具结果）；其余为空 */
  at: Nullable(Type.String()),
  /** user：这一轮只用过只读工具，能重答；动过东西的只能分叉 */
  read_only: Type.Optional(Type.Boolean()),
  /** user：这句话之后的回答有几个版本 */
  versions: Type.Optional(Nullable(AiVersions)),
  /** tool：哪个工具、结果是否出错 */
  tool: Type.Optional(Type.Object({ name: Type.String(), failed: Type.Boolean() })),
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
    }),
  ),
  /** assistant：生成到一半被打断留下的部分 */
  aborted: Type.Optional(Type.Boolean()),
  /** compaction：模型从这里起只读摘要，之前这么多条整理掉了（原文都在，往前翻得到） */
  covered: Type.Optional(Type.Integer()),
});
export type AiItem = Static<typeof AiItem>;

export const AiQueued = Type.Object({
  /** 客户端发的编号；还没被 AI 读到的可以撤回 */
  client_msg_id: Nullable(Type.String()),
  text: Type.String(),
});

/** 等人确认的卡（§16.10）：要做什么由系统按工具和参数写，不是 AI 的原话 */
export const AiApprovalCard = Type.Object({
  id: uuid,
  description: Type.String(),
  risk_level: Type.String(),
  expires_at: Type.String(),
  /** 手机上能不能答；不能时手机端写「到电脑上确认」（§16.10 第 1 条） */
  mobile_allowed: Type.Boolean(),
});
export type AiApprovalCard = Static<typeof AiApprovalCard>;

export const AiSessionDetail = Type.Object({
  session: AiSessionSummary,
  /** 正在进行的回合：编号是它第一条输入的提交编号，插话和停止带上它 */
  turn: Nullable(Type.Object({ id: Type.Integer(), state: AiOpenTurnState })),
  last_end: Nullable(Type.Object({ reason: AiTurnEndReason })),
  queued: Type.Array(AiQueued),
  approvals: Type.Array(AiApprovalCard),
  items: Type.Array(AiItem),
  /** 更早的还有没有；带 `before=<最早一条的 id>` 再取 */
  has_more: Type.Boolean(),
  /** 读到第几号为止；订阅时从这里接着收 */
  head_seq: Type.Integer(),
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
  }),
  cmd('withdraw', { session_id: uuid, target_client_msg_id: ClientMsgId }),
  cmd('stop', { session_id: uuid, turn_id: Type.Integer() }),
  cmd('stop_and_send', { session_id: uuid, turn_id: Type.Integer(), text: Text }),
  /** 我的所有会话里正在跑的回合都停下 */
  cmd('stop_all', {}),
  cmd('regenerate', { session_id: uuid, entry_id: Type.Integer() }),
  cmd('select_attempt', {
    session_id: uuid,
    entry_id: Type.Integer(),
    attempt: Type.Integer({ minimum: 1 }),
  }),
  /** 从这一条（含）往前的内容开一个新话题；new_session_id 由客户端起，收到 session_created 就能打开 */
  cmd('fork', { session_id: uuid, entry_id: Type.Integer(), new_session_id: uuid }),
]);
export type AiCommand = Static<typeof AiCommand>;

export const AiReceiptStatus = Type.Enum(['accepted', 'duplicate', 'rejected', 'converted']);
export const AiReceipt = Type.Object({
  client_msg_id: Type.String(),
  /** accepted 已登记、等 AI 处理；处理完再查会变成 converted / rejected */
  status: AiReceiptStatus,
  reason: Nullable(Type.Enum([...AI_REJECT_REASONS])),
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
});
export type AiConstraint = Static<typeof AiConstraint>;
export const AiConstraintList = Page(AiConstraint);
export type AiConstraintList = Static<typeof AiConstraintList>;
export const AiConstraintQuery = Type.Object({ session_id: uuid });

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
export const UpdateAiConstraintRequest = Type.Object({
  scope: Type.Optional(Type.Enum([...AI_CONSTRAINT_SCOPES])),
  expires_at: Type.Optional(Nullable(Type.String({ format: 'date-time' }))),
});
export type UpdateAiConstraintRequest = Static<typeof UpdateAiConstraintRequest>;

/** 答复一张确认卡：谁答、从哪个端答都取自登录会话，不取自请求体 */
export const AiApprovalDecision = Type.Object({ decision: Type.Enum(['approved', 'denied']) });
export type AiApprovalDecision = Static<typeof AiApprovalDecision>;
/** done：这次答复算数；其余是没算数的原因（已有结论、过期、作废，或你不能批） */
export const AiApprovalOutcome = Type.Object({
  status: Type.Enum(['done', 'approved', 'denied', 'expired', 'voided', 'not_allowed']),
  /** 已经有结论时是谁给的 */
  decided_by_name: Nullable(Type.String()),
});
export type AiApprovalOutcome = Static<typeof AiApprovalOutcome>;

export const AiReceiptQuery = Type.Object({ session_id: uuid });

/** WebSocket 上行：打开或重连时告诉服务端在看哪些会话、各收到第几号、正在生成的段落收到哪里 */
export interface AiWatch {
  op: 'ai.watch';
  /** 会话列表的事件收到第几号；不带就从现在起 */
  user_seq?: number;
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
