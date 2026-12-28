// 改设置时要用到主密钥、要连外面平台的那几步，凭据宿主替操作清单做（actions/ 的 prepare）：封存人自己填的密钥、拿存着的
// 密钥去试连接。都是只读或者只算不存，拿回来的结果由操作在自己的事务里写；密钥的原文不出这里。
import type { Db } from '../db/client.ts';
import { inWorkspace } from './iam-service.ts';
import { secretColumns, type SecretColumns } from './secrets.ts';
import type { SourceSettings } from './source-service.ts';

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
};
export type SettingJobs = typeof SETTING_JOBS;
export type SettingJob = keyof SettingJobs;
export type SettingAsk<K extends SettingJob> = Parameters<SettingJobs[K]>[2];
export type SettingAnswer<K extends SettingJob> = ReturnType<SettingJobs[K]>;

export const isSettingJob = (x: unknown): x is SettingJob =>
  typeof x === 'string' && Object.hasOwn(SETTING_JOBS, x);
