// AI 会话工作进程的各种上限（docs/06 §16.4「默认上限」）。正式环境从 CC_AI_* 来（service/settings.ts）。
import type { AiQueue } from '@cloudcraft/core-protocol';
import { AI_LEASE_DEFAULTS, type AiLeaseSettings } from './sessions.ts';

export interface AiWorkerSettings extends AiLeaseSettings {
  /** 一个进程同时带几个会话，两队各有各的位子（docs/10 §12.8） */
  slots: Record<AiQueue, number>;
  /** 没收到通知时，多久看一次有没有活；通知丢了最多晚这么久 */
  pollMs: number;
  /** 单回合时长，不算等人确认的时间；任务会话、团队同事分诊、找代码的回合各另有一个 */
  turnMs: number;
  taskTurnMs: number;
  triageTurnMs: number;
  findTurnMs: number;
  sameTurnMs: number;
  /** 单回合最多几步（一步 = 模型要求调用一批工具）；团队同事分诊、找代码的回合各另有一个 */
  maxTurns: number;
  triageMaxModelCalls: number;
  findMaxModelCalls: number;
  /** 只看有没有人提过的回合（§16.22 第 11 条） */
  sameMaxModelCalls: number;
  /** 同一个调用（工具和参数都一样）连续失败几次就停 */
  sameCallFailures: number;
  modelCallMs: number;
  toolCallMs: number;
  /** 自动审查一次最多等多久，超时转给人 */
  reviewMs: number;
  /** 确认卡多久过期：有人在看的会话、后台会话 */
  approvalMs: { foreground: number; background: number };
  /** 模型一次读得下多少、写得下多少（token）；决定什么时候整理旧对话 */
  contextWindow: number;
  maxOutputTokens: number;
  /**
   * 整理旧对话（§16.2 D12）：只影响模型读到的，原文都在。最近这么多 token 的原文不整理；离读满还差
   * compactAheadTokens 时就在后台先整理，不让用户等（0 = 读满了才整理）
   */
  keepRecentTokens: number;
  compactAheadTokens: number;
  /** 模型请求失败（断线、限流、服务端错误）重试几次，第一次隔多久，之后翻倍 */
  modelRetries: number;
  modelRetryMs: number;
  /** 同一步连着几次被进程意外退出打断就不再试 */
  restartLimit: number;
  /** 会话因为意外错误停下后，隔多久再试 */
  failureBackoffMs: number;
  /**
   * 修单断了自己接着做（§16.20.1 U11）：最多接几次、各隔多久；电脑离线、额度用完不算次数，隔 taskWaitMs 看一次、
   * 隔 taskQuotaMs 再试
   */
  taskResumeMax: number;
  taskResumeMs: readonly number[];
  taskWaitMs: number;
  taskQuotaMs: number;
  /** 背景资料里最多带几条只有本人的、几条全队的、几个任务 */
  memoryItems: number;
  lessonItems: number;
  activeTasks: number;
  /** 话里写了单号的、话题挂着的那张，最多先查好几张 */
  askedTickets: number;
  /** 照那句话先找好几个操作 */
  askedActions: number;
}

const MINUTE = 60_000;
export const AI_WORKER_DEFAULTS: AiWorkerSettings = {
  ...AI_LEASE_DEFAULTS,
  slots: { talk: 20, work: 20 },
  pollMs: 1_000,
  turnMs: 30 * MINUTE,
  taskTurnMs: 360 * MINUTE,
  triageTurnMs: 2 * MINUTE,
  findTurnMs: 2 * MINUTE,
  sameTurnMs: MINUTE,
  maxTurns: 200,
  triageMaxModelCalls: 12,
  findMaxModelCalls: 24,
  sameMaxModelCalls: 6,
  sameCallFailures: 3,
  modelCallMs: 5 * MINUTE,
  toolCallMs: 10 * MINUTE,
  reviewMs: MINUTE,
  approvalMs: { foreground: 1440 * MINUTE, background: 30 * MINUTE },
  contextWindow: 128_000,
  maxOutputTokens: 16_384,
  keepRecentTokens: 20_000,
  compactAheadTokens: 32_768,
  modelRetries: 3,
  modelRetryMs: 2_000,
  restartLimit: 5,
  failureBackoffMs: 5_000,
  taskResumeMax: 3,
  taskResumeMs: [MINUTE, 5 * MINUTE, 15 * MINUTE],
  taskWaitMs: MINUTE,
  taskQuotaMs: 15 * MINUTE,
  memoryItems: 30,
  lessonItems: 30,
  activeTasks: 20,
  askedTickets: 3,
  askedActions: 5,
};
