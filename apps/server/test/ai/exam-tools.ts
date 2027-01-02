// 考试用的整套工具，和正式环境是同一套：真模型看到多少个工具，考的时候也看到多少个。
import path from 'node:path';
import { loadConfig, type Config } from '@cloudcraft/config';
import { aiToolSet, type ToolSetDeps } from '../../src/ai/tool-set.ts';
import type { AiTool } from '../../src/ai/tools.ts';
import {
  aiWorkerSettings,
  computerSettings,
  codeLookSettings,
  findCodeSettings,
  logLookupSettings,
  triageSettings,
} from '../../src/service/settings.ts';

export function examTools(
  work: ToolSetDeps['work'],
  more: Partial<ToolSetDeps['findCode']> = {},
  c: Config = loadConfig(),
): AiTool[] {
  const leaseSettings = aiWorkerSettings(c);
  return aiToolSet({
    work: { ...work, askMax: c.CC_AI_TASK_ASK_MAX },
    layout: { timeoutMs: c.CC_LAYOUT_QUERY_TIMEOUT_MS, viewTimeoutMs: c.CC_LAYOUT_VIEW_TIMEOUT_MS },
    taskRecallMax: c.CC_AI_TASK_RECALL_MAX,
    logs: logLookupSettings(c),
    computer: computerSettings(c).tools,
    vault: work.vault,
    codeLook: codeLookSettings(c),
    findCode: {
      db: work.db,
      vault: work.vault,
      evidenceDir: work.evidenceDir,
      find: findCodeSettings(c),
      leaseSettings,
      ...more,
    } as ToolSetDeps['findCode'],
    triage: { db: work.db, triage: triageSettings(c), leaseSettings },
  });
}

/** 起服务必须填的几个密码；这里不连库，也不签发登录，随便填 */
const NO_SECRETS = Object.fromEntries(
  [
    'CC_PG_SUPERUSER_PASSWORD',
    'CC_PG_MIGRATOR_PASSWORD',
    'CC_PG_APP_PASSWORD',
    'CC_PG_CHECKER_PASSWORD',
    'CC_AUTH_SECRET',
    'CC_OTP_PEPPER',
  ].map((k) => [k, 'x'.repeat(64)]),
);
/** 只读说明，不会去跑：没有库、没有凭据；不看这台机器的 .env，哪台机器上读到的都一样 */
export const shownOnly = () =>
  examTools(
    { db: null, vault: null, plugins: undefined, evidenceDir: '' } as never,
    {},
    loadConfig({ CC_DATA_DIR: path.join(import.meta.dirname, 'no-env'), ...NO_SECRETS }),
  );
