// pi-durable 的唯一入口（docs/06 §16.2 D3）。它还标着「实验性」，所以锁精确版本，别处要用它的东西都从这里拿，
// 由 ESLint 规则 cc/boundaries 保证；升级只改这个包，升级前先过官方存储验收和故障注入两组测试。
import type { ToolRegistration } from '@earendil-works/pi-durable';

export { PgStorage, type SessionTransaction, type SqlClient, type TxMode } from './pg-storage.ts';
export { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context';
export {
  createRegistry,
  defineExtension,
  defineSignal,
  defineTool,
  GenerationTask,
  Harness,
  hook,
  InboxDoc,
  LiveDoc,
  ProviderDoc,
  ROOT_CONVERSATION_ID,
  section,
  ToolResultEntry,
  ToolTask,
  type Conversation,
  type ConversationId,
  type ConversationView,
  type EntryId,
  type EntryRecord,
  type ToolSlot,
  type Extension,
  type HarnessSettings,
  type HookApi,
  type JsonObject,
  type LiveState,
  type SubmissionId,
  type SubmissionRecord,
  type TaskId,
  type ToolRegistration,
} from '@earendil-works/pi-durable';
export { fitImage, type FittedImage } from './images.ts';
export type { AssistantMessage } from '@earendil-works/pi-ai';
export {
  askOnce,
  byBackup,
  MODEL_DOWN,
  proxiedStreams,
  sessionModels,
  type ModelAsk,
  type ModelRoute,
  type ModelRouter,
  type ProviderStreams,
  type SessionModels,
} from './models.ts';
export {
  arr,
  bool,
  int,
  map,
  num,
  obj,
  oneOf,
  opt,
  str,
  unknown,
  unsafe,
} from '@earendil-works/pi-schema';

/** 工具参数的类型，跟着它的 `parameters` 走 */
export type ToolArgs<P extends object> = Parameters<ToolRegistration<P>['execute']>[0];
