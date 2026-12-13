// pi-durable 的唯一入口（docs/06 §16.2 D3）。它还标着「实验性」，所以锁精确版本，别处要用它的东西都从这里拿，
// 由 ESLint 规则 cc/boundaries 保证；升级只改这个包，升级前先过官方存储验收和故障注入两组测试。
export { PgStorage, type SessionTransaction, type SqlClient, type TxMode } from './pg-storage.ts';
export { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
export {
  createRegistry,
  defineExtension,
  defineSignal,
  defineTool,
  Harness,
  hook,
  ToolTask,
} from '@earendil-works/pi-durable';
