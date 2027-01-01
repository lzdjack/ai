// The API description the clients are generated from (docs/07 §3.2, M3a): a valid OpenAPI 3.0.3
// document, in which every endpoint the phone app calls says what it answers. Whether it is up to
// date is verify's (pnpm gen, then no change).
import fs from 'node:fs';
import path from 'node:path';
import SwaggerParser from '@apidevtools/swagger-parser';
import { describe, expect, it } from 'vitest';

const FILE = path.resolve(import.meta.dirname, '../../../openapi.json');
const doc = JSON.parse(fs.readFileSync(FILE, 'utf8')) as {
  openapi: string;
  paths: Record<
    string,
    Record<string, { operationId: string; responses: Record<string, { content?: unknown }> }>
  >;
};

/** what the phone app calls (07 M3b–M3h, M3s), by page */
const MOBILE = [
  // 登录、注册、重设密码、邀请
  'GET /v1/bootstrap',
  'POST /v1/auth/otp',
  'POST /v1/auth/register',
  'POST /v1/auth/login',
  'POST /v1/auth/refresh',
  'POST /v1/auth/logout',
  'POST /v1/auth/sso/start',
  'POST /v1/auth/sso/exchange',
  'POST /v1/auth/cli/exchange',
  'POST /v1/auth/password-reset',
  'POST /v1/auth/initial-password',
  'GET /v1/auth/reset-link',
  'POST /v1/auth/reset-link',
  'GET /v1/invitations/preview',
  'POST /v1/invitations/accept',
  'GET /v1/me',
  // 同域同事自动加入（M3o）
  'GET /v1/me/domain-join',
  'DELETE /v1/me/domain-join',
  'PATCH /v1/me/preferences',
  'POST /v1/me/password',
  'POST /v1/workspaces',
  'GET /v1/workspaces/{ws}',
  'POST /v1/ws-ticket',
  // 首页、工单、审核与排队、代码与审核、证据
  'GET /v1/workspaces/{ws}/projects',
  'GET /v1/workspaces/{ws}/projects/{id}/fixers',
  'GET /v1/workspaces/{ws}/projects/{id}/environments',
  'GET /v1/workspaces/{ws}/projects/{id}/readiness',
  'GET /v1/workspaces/{ws}/requests',
  'POST /v1/workspaces/{ws}/requests',
  'GET /v1/workspaces/{ws}/requests/{id}',
  'DELETE /v1/workspaces/{ws}/requests/{id}',
  'POST /v1/workspaces/{ws}/requests/{id}/answer',
  'POST /v1/workspaces/{ws}/request-files',
  'GET /v1/workspaces/{ws}/tickets',
  'GET /v1/workspaces/{ws}/tickets/{id}',
  'POST /v1/workspaces/{ws}/tickets/{id}/review',
  'POST /v1/workspaces/{ws}/tickets/{id}/attachments',
  'POST /v1/workspaces/{ws}/tickets/{id}/complete',
  'POST /v1/workspaces/{ws}/tickets/{id}/stop',
  'POST /v1/workspaces/{ws}/tickets/{id}/restart',
  'POST /v1/workspaces/{ws}/tickets/{id}/retry',
  'POST /v1/workspaces/{ws}/tickets/{id}/source-recall',
  'GET /v1/workspaces/{ws}/tickets/{id}/rounds/{no}',
  'GET /v1/workspaces/{ws}/evidence/{id}',
  'PUT /v1/workspaces/{ws}/tickets/{id}/rounds/{no}/marks',
  'POST /v1/workspaces/{ws}/tickets/{id}/send-to-pc',
  // 一种事项自己的字段：加、填、按它筛（AL7a-2）
  'GET /v1/workspaces/{ws}/item-kinds',
  'PUT /v1/workspaces/{ws}/item-kinds/{kind}',
  'GET /v1/workspaces/{ws}/item-kinds/{kind}/fields',
  'GET /v1/workspaces/{ws}/item-kinds/{kind}/filters',
  'GET /v1/workspaces/{ws}/tickets/{id}/item-fields/people',
  'POST /v1/workspaces/{ws}/tickets/{id}/item-fields/{key}',
  // 查服务器日志（SE10c）
  'GET /v1/workspaces/{ws}/tickets/{tid}/log-lookups',
  'GET /v1/workspaces/{ws}/log-lookups/{id}/entries',
  'GET /v1/workspaces/{ws}/projects/{id}/log-sources',
  // 本单 AI 与逐行提问（M3c-3）
  // 发布
  'GET /v1/workspaces/{ws}/releases',
  'GET /v1/workspaces/{ws}/tickets/{id}/delivery',
  'POST /v1/workspaces/{ws}/tickets/{id}/delivery/test',
  'POST /v1/workspaces/{ws}/tickets/{id}/delivery/merge-review',
  'POST /v1/workspaces/{ws}/tickets/{id}/delivery/retest',
  'POST /v1/workspaces/{ws}/tickets/{id}/delivery/approval',
  'POST /v1/workspaces/{ws}/tickets/{id}/delivery/main',
  'POST /v1/workspaces/{ws}/tickets/{id}/delivery/production',
  'POST /v1/workspaces/{ws}/tickets/{id}/delivery/retry',
  'GET /v1/workspaces/{ws}/me/capabilities',
  // 通知
  'GET /v1/workspaces/{ws}/notifications',
  'POST /v1/workspaces/{ws}/notifications/{id}/read',
  'POST /v1/workspaces/{ws}/notifications/read-all',
  'GET /v1/workspaces/{ws}/notify-settings',
  'PUT /v1/workspaces/{ws}/notify-settings',
  'PUT /v1/me/devices/{id}',
  'GET /v1/me/devices',
  'POST /v1/workspaces/{ws}/notifications/test',
  // 插件市场与执行器、插件自带界面、紧急回滚
  'GET /v1/workspaces/{ws}/modules',
  'GET /v1/workspaces/{ws}/modules/{id}',
  'GET /v1/workspaces/{ws}/module-executors',
  'PUT /v1/workspaces/{ws}/modules/{id}/runtime',
  'POST /v1/workspaces/{ws}/modules/{id}/install',
  'PUT /v1/workspaces/{ws}/modules/{id}/state',
  'PUT /v1/workspaces/{ws}/modules/{id}/install-policy',
  'POST /v1/workspaces/{ws}/modules/{id}/self-install',
  'DELETE /v1/workspaces/{ws}/modules/{id}/self-install',
  'GET /v1/workspaces/{ws}/modules/{id}/settings',
  'PUT /v1/workspaces/{ws}/modules/{id}/settings',
  'GET /v1/workspaces/{ws}/views',
  'GET /v1/workspaces/{ws}/capabilities',
  'GET /v1/workspaces/{ws}/modules/{id}/views/{view}/app',
  'POST /v1/workspaces/{ws}/modules/{id}/views/{view}/render',
  'POST /v1/workspaces/{ws}/modules/{id}/tools/{tool}/call',
  'POST /v1/workspaces/{ws}/confirmations/{id}/decide',
  // 从打回里自己学（SE8）
  'GET /v1/workspaces/{ws}/ai-settings',
  'PATCH /v1/workspaces/{ws}/ai-settings',
  // AI 同事出网（只看）
  'GET /v1/workspaces/{ws}/ai-egress',
  'GET /v1/workspaces/{ws}/ai-egress/events',
  'GET /v1/workspaces/{ws}/runners',
  'POST /v1/workspaces/{ws}/runners/{id}/revoke',
  'POST /v1/workspaces/{ws}/onboarding/health-check',
  'GET /v1/workspaces/{ws}/flows/{id}',
  // 首次使用第 2～3 步
  'GET /v1/workspaces/{ws}/connectors/{id}/remote-repos',
  'GET /v1/workspaces/{ws}/repos',
  'POST /v1/workspaces/{ws}/repos/batch-attach',
  'PATCH /v1/workspaces/{ws}/repos/{id}',
  'DELETE /v1/workspaces/{ws}/repos/{id}',
  'GET /v1/workspaces/{ws}/repos/{id}/branches',
  'POST /v1/workspaces/{ws}/projects/{id}/environments',
  'GET /v1/workspaces/{ws}/projects/{id}/env-accounts',
  'POST /v1/workspaces/{ws}/projects/{id}/environments/{env}/accounts',
  'POST /v1/workspaces/{ws}/projects/{id}/environments/{env}/accounts/try',
  'PATCH /v1/workspaces/{ws}/projects/{id}/env-accounts/{account}',
  'DELETE /v1/workspaces/{ws}/projects/{id}/env-accounts/{account}',
  // 组织与成员、停用交接
  'GET /v1/workspaces/{ws}/members',
  'GET /v1/workspaces/{ws}/members/{user}/handover',
  'POST /v1/workspaces/{ws}/members/{user}/deactivate',
  'GET /v1/workspaces/{ws}/identity-issues',
  'POST /v1/workspaces/{ws}/identity-issues/{id}/resolve',
  'GET /v1/workspaces/{ws}/roles',
  'GET /v1/workspaces/{ws}/org-units',
  'GET /v1/workspaces/{ws}/invitations',
  'POST /v1/workspaces/{ws}/invitations',
  // 发布：第一次用时填本人的账号；还没有发布时看发布参数填了没有
  'GET /v1/workspaces/{ws}/me/accounts',
  'PUT /v1/workspaces/{ws}/me/accounts/{id}',
  'GET /v1/workspaces/{ws}/projects/{id}/release-config',
  // Skills 与设置
  'GET /v1/workspaces/{ws}/connectors',
  'GET /v1/workspaces/{ws}/intake/sources',
  'GET /v1/workspaces/{ws}/connectors/{id}/triggers',
  'PUT /v1/workspaces/{ws}/skills/{sid}/draft',
  'POST /v1/workspaces/{ws}/skills',
  'POST /v1/workspaces/{ws}/skills/{sid}/copy',
  'POST /v1/workspaces/{ws}/skills/{sid}/rollout',
  'GET /v1/workspaces/{ws}/skills',
  'POST /v1/workspaces/{ws}/skills/read-link',
  'GET /v1/workspaces/{ws}/skills/{sid}',
  'GET /v1/workspaces/{ws}/skill-stages',
  'PUT /v1/workspaces/{ws}/skill-stages/{stage}',
  'PUT /v1/workspaces/{ws}/skill-stages/{stage}/body',
  'GET /v1/workspaces/{ws}/ai-roles',
  'GET /v1/workspaces/{ws}/projects/{id}/skills',
  // AI 同事（AC3d）：主对话、话题、确认卡；工单页的本单 AI 是这张单的工作项话题
  'GET /v1/workspaces/{ws}/ai/sessions',
  'POST /v1/workspaces/{ws}/ai/sessions',
  'GET /v1/workspaces/{ws}/ai/sessions/{id}',
  'POST /v1/workspaces/{ws}/ai/commands',
  'POST /v1/workspaces/{ws}/ai/approvals/{id}/decision',
  // 手机确认卡（AC4c）：答过的卡收成一行、只能看的卡发到电脑
  'GET /v1/workspaces/{ws}/ai/sessions/{id}/guard',
  'GET /v1/workspaces/{ws}/ai/routine-results',
  'GET /v1/workspaces/{ws}/remembered',
  'POST /v1/workspaces/{ws}/lessons',
  'PATCH /v1/workspaces/{ws}/lessons/{id}',
  'DELETE /v1/workspaces/{ws}/lessons/{id}',
  'POST /v1/workspaces/{ws}/lessons/{id}/approve',
  'POST /v1/workspaces/{ws}/lessons/{id}/reject',
  'POST /v1/workspaces/{ws}/ai/memories',
  'PATCH /v1/workspaces/{ws}/ai/memories/{id}',
  'DELETE /v1/workspaces/{ws}/ai/memories/{id}',
  'POST /v1/workspaces/{ws}/ai/memories/{id}/confirm',
  'GET /v1/workspaces/{ws}/ai/routines',
  'GET /v1/workspaces/{ws}/ai/routines/{id}',
  'PATCH /v1/workspaces/{ws}/ai/routines/{id}',
  'DELETE /v1/workspaces/{ws}/ai/routines/{id}',
  'POST /v1/workspaces/{ws}/ai/routines/{id}/seen',
  'GET /v1/workspaces/{ws}/ai/feed',
  'POST /v1/workspaces/{ws}/ai/feed/read-all',
  'POST /v1/workspaces/{ws}/ai/feed/{id}/read',
  'POST /v1/workspaces/{ws}/ai/feed/{id}/dismiss',
  'GET /v1/workspaces/{ws}/ai/proactive',
  'PATCH /v1/workspaces/{ws}/ai/proactive',
  'POST /v1/workspaces/{ws}/ai/proactive/run',
  'POST /v1/workspaces/{ws}/ai/approvals/{id}/send-to-pc',
  // 组织 · 数据加密（M3r）：只能看；装插件时填的密钥在手机上加密
  'GET /v1/workspaces/{ws}/encryption',
  'GET /v1/workspaces/{ws}/encryption/key',
];

describe('openapi.json', () => {
  it('is a valid OpenAPI 3.0.3 document', async () => {
    expect(doc.openapi).toBe('3.0.3');
    // validate() resolves the references in place: it gets a copy
    await expect(SwaggerParser.validate(structuredClone(doc) as never)).resolves.toBeTruthy();
    // the clients' method names: the validator does not look at them
    const ids = Object.values(doc.paths).flatMap((ops) =>
      Object.values(ops).map((o) => o.operationId),
    );
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it('says what every endpoint of the phone app answers', () => {
    const untyped = MOBILE.filter((op) => {
      const [method, p] = op.split(' ') as [string, string];
      const responses = doc.paths[p]?.[method.toLowerCase()]?.responses;
      if (!responses) return true;
      return !Object.entries(responses).some(
        ([code, r]) => /^2\d\d$/.test(code) && (code === '204' || r.content),
      );
    });
    expect(untyped).toEqual([]);
  });
});
