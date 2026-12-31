// 演示空间里的「日志平台」：一个答得上话的日志服务，哪份日志都读得到，只有叫 nothing 的没有。
import type pg from 'pg';
import { startGitHttp, startMcpCodeService } from '../../../../fixtures/mcp-code-service/index.ts';
import type { Db } from '../../src/db/client.ts';
import { askMcp, saveMcp } from '../../src/service/custom-plugin-service.ts';
import { checkLogSource } from '../../src/service/log-source-service.ts';
import { inWorkspace } from '../../src/service/iam-service.ts';
import type { SourceSettings } from '../../src/service/source-service.ts';
import type { Space } from '../fixtures.ts';

const TOKEN = 'demo-logs-token';
/** 日志里的一句话：不能到 AI 那里去 */
export const LOG_LINE = 'INFO 订单 7788 支付完成';

export async function demoLogs() {
  const git = await startGitHttp();
  const svc = await startMcpCodeService({
    token: TOKEN,
    git,
    logs: (a) => {
      if (JSON.stringify(a).includes('nothing')) throw new Error('没有这份日志');
      return { items: [{ at: '2026-01-01T00:00:00.000Z', text: LOG_LINE }], truncated: false };
    },
  });
  return {
    url: svc.url,
    async close() {
      await svc.close();
      await git.close();
    },
  };
}

/** 页面上存之前都试过了：`试过 名字` → 那一次的凭据 */
export async function withLogs(
  db: Db,
  su: pg.Pool,
  sources: SourceSettings,
  s: Space,
  picked: Map<string, string>,
  url: string,
) {
  const req = {
    url,
    who: 'shared',
    how: 'token',
    name: '日志平台',
    look: 'service',
    place: 'both',
  } as const;
  const who = { userId: s.userId, ws: s.workspaceId };
  const found = await askMcp(db, sources, who, { id: null, ...req, token: TOKEN });
  const id = await inWorkspace(db, s.userId, s.workspaceId, (tx, ctx) =>
    saveMcp(tx, ctx, sources, s.userId, null, req, found),
  );
  picked.set('日志平台', id);
  await su.query('update log_sources set module_id = $2 where workspace_id = $1', [
    s.workspaceId,
    id,
  ]);
  for (const log of ['pay', 'search-api', 'sms', 'gateway-v2', 'order-new', 'edge']) {
    const c = await checkLogSource(
      db,
      sources,
      s.userId,
      s.workspaceId,
      s.projectId,
      { location: logAt(id, log), timezone: null },
      'zh-CN',
    );
    picked.set(`试过 ${log}`, c.checked!);
  }
}

export const logAt = (module_id: string, remote_source: string) => ({
  kind: 'service' as const,
  runner_id: null,
  paths: null,
  module_id,
  remote_source,
});
