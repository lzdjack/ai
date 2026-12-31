// 改设置时要用到主密钥、要连外面平台的那几步，凭据宿主替操作清单做（actions/ 的 prepare）：封存人自己填的密钥、拿存着的
// 密钥去试连接。都是只读或者只算不存，拿回来的结果由操作在自己的事务里写；密钥的原文不出这里。
import type {
  AddMarketRequest,
  CheckLogSourceRequest,
  ImportSkillLinkRequest,
  PreviewTriggerRequest,
  SetCodeSourceRequest,
  UpdateConnectorRequest,
  VerifyConnectorRequest,
} from '@cloudcraft/core-protocol';
import type { Db } from '../db/client.ts';
import { askMcp } from './custom-plugin-service.ts';
import { envToKeep, type EnvAsk } from './module-service.ts';
import { readMarket, readNewMarket } from './plugin-market-service.ts';
import { inWorkspace } from './iam-service.ts';
import type { Locale } from './i18n.ts';
import { checkLogSource, logPlace } from './log-source-service.ts';
import { readSkillLink } from './skill-assist-service.ts';
import { secretColumns, type SecretColumns } from './secrets.ts';
import { previewTrigger } from './intake-service.ts';
import { checkPersonalAccount, tryPersonalAccount } from './personal-accounts.ts';
import { askFields } from './source-field-service.ts';
import { checkCodeSource, codePlace } from './code-source-service.ts';
import {
  askRepos,
  newConnector,
  readSetup,
  testStored,
  triedChange,
  type SourceSettings,
} from './source-service.ts';

export interface SettingWho {
  userId: string;
  ws: string;
}
interface At {
  db: Db;
  sources: SourceSettings;
}

export const SETTING_JOBS = {
  /** 人在页面上填的密钥，封好再存 */
  seal: ({ db, sources }: At, who: SettingWho, values: Record<string, Record<string, unknown>>) =>
    inWorkspace(db, who.userId, who.ws, async (tx) => {
      const out: Record<string, SecretColumns> = {};
      for (const [k, v] of Object.entries(values))
        out[k] = await secretColumns(tx, sources.masterKey, v);
      return out;
    }),
  /** 用存着的地址和密钥连一次 */
  test: ({ db, sources }: At, who: SettingWho, id: string) => testStored(db, sources, who, id),
  /** 照改完的样子连一次，连得上才给回要存的 */
  change: (
    { db, sources }: At,
    who: SettingWho,
    { id, ...req }: { id: string } & Pick<UpdateConnectorRequest, 'config' | 'credential'>,
  ) => triedChange(db, sources, who, id, req).then((x) => x.change),
  /** 接一个新平台：先连一次，连得上才给回要存的 */
  connect: ({ db, sources }: At, who: SettingWho, req: VerifyConnectorRequest) =>
    newConnector(db, sources, who, req),
  /** 用本人存着的账号登录一次 */
  personal_check: ({ db, sources }: At, who: SettingWho, id: string) =>
    checkPersonalAccount(db, sources, who, id),
  /** 存本人的账号之前：先登录一次，登得上才给回要存的 */
  personal_save: (
    { db, sources }: At,
    who: SettingWho,
    ask: Parameters<typeof tryPersonalAccount>[3],
  ) => tryPersonalAccount(db, sources, who, ask),
  /** 平台现在有哪些字段 */
  fields: ({ db, sources }: At, { userId, ws }: SettingWho, id: string) =>
    askFields(db, sources, userId, ws, id),
  /** 试采：只看能收到哪些，不建单 */
  preview: (
    { db, sources }: At,
    { userId, ws }: SettingWho,
    { connector, ...req }: { connector: string } & PreviewTriggerRequest,
  ) => previewTrigger(db, sources, userId, ws, connector, req),
  /** 平台上有没有这几个仓库 */
  repos: ({ db, sources }: At, who: SettingWho, ask: Parameters<typeof askRepos>[3]) =>
    askRepos(db, sources, who, ask),
  /** 读仓库，猜它怎么装、怎么构建 */
  setup: ({ db, sources }: At, who: SettingWho, ask: Parameters<typeof readSetup>[3]) =>
    readSetup(db, sources, who, ask),
  /** 这个仓库的代码现在读不读得到 */
  code: ({ db, sources }: At, who: SettingWho, id: string) => checkCodeSource(db, sources, who, id),
  /** 换一个地方读代码：先连一次，连得上才给回要存的 */
  code_place: (
    { db, sources }: At,
    who: SettingWho,
    ask: { id: string; to: SetCodeSourceRequest },
  ) => codePlace(db, sources, who, ask),
  /** 这个位置的日志现在读不读得到 */
  log: (
    { db, sources }: At,
    { userId, ws }: SettingWho,
    { project_id, locale, ...req }: CheckLogSourceRequest & { project_id: string; locale: Locale },
  ) => checkLogSource(db, sources, userId, ws, project_id, req, locale),
  /** 存一个日志的位置之前：页面上试过的认那一次，没试过就现在试 */
  log_place: ({ db, sources }: At, who: SettingWho, ask: Parameters<typeof logPlace>[3]) =>
    logPlace(db, sources, who, ask),
  /** 执行器带着哪些环境变量启动插件的服务：照插件的说明核对，封好再存 */
  plugin_env: ({ db, sources }: At, who: SettingWho, ask: EnvAsk) =>
    envToKeep(db, sources, who, ask),
  /** 连一次插件的服务，看它说自己是什么；填了令牌的，封好再存 */
  plugin_service: ({ db, sources }: At, who: SettingWho, ask: Parameters<typeof askMcp>[3]) =>
    askMcp(db, sources, who, ask),
  /** 读一次还没加进来的外部市场；填了令牌的，封好再存 */
  market_new: ({ db, sources }: At, who: SettingWho, req: AddMarketRequest) =>
    readNewMarket(db, sources, who, req),
  /** 读一个链接里的技能文件：用空间接好的代码平台 */
  skill_link: ({ db, sources }: At, who: SettingWho, req: ImportSkillLinkRequest) =>
    readSkillLink(db, sources, who, req),
  /** 用存着的令牌读一次外部市场 */
  market: ({ db, sources }: At, who: SettingWho, id: string) => readMarket(db, sources, who, id),
};
export type SettingJobs = typeof SETTING_JOBS;
export type SettingJob = keyof SettingJobs;
export type SettingAsk<K extends SettingJob> = Parameters<SettingJobs[K]>[2];
export type SettingAnswer<K extends SettingJob> = ReturnType<SettingJobs[K]>;

export const isSettingJob = (x: unknown): x is SettingJob =>
  typeof x === 'string' && Object.hasOwn(SETTING_JOBS, x);
