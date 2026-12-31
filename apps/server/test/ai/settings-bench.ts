// 演示空间里「设置 · 项目」这一块（action-bench.ts 用）：例子里说到的环境账号、日志、技能、流程版本都先备好；页面上每个
// 按钮送的是什么也写在这里，页面给的都是编号和整张表，不是人说的名字。
import {
  KERNEL_COMMAND,
  KERNEL_GIT,
  type AiAccessGroup,
  type AiEgressView,
  type ConnectorList,
  type TriggerRow,
  type RunnerConnectInfo,
  type AiGuard,
  type AiGuardView,
  type AiSettingsView,
  type EngineRouteList,
  type TeamAgentView,
  type EnvAccountList,
  type EvidenceRetentionView,
  type LogSourceList,
  type ReleaseSettingsView,
  type RepoList,
  type RunnerList,
  type ProjectList,
  type ProjectNoOwnerPolicyView,
  type WorkflowGraph,
  type WorkflowTemplateView,
} from '@cloudcraft/core-protocol';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { ACTIONS } from '../../src/actions/index.ts';
import { titleOf } from '../../src/actions/run.ts';
import { withWorkspaceTx, type Db } from '../../src/db/client.ts';
import {
  connectors,
  environments,
  logSources,
  projects,
  repoTargets,
  repos,
  runners,
  secretItems,
  triggers,
} from '../../src/db/schema/index.ts';
import { insertRow, updateRow } from '../../src/db/write.ts';
import type { ModelProxy } from '../../src/service/model-proxy.ts';
import { createEnvAccount } from '../../src/service/env-account-service.ts';
import { inWorkspace } from '../../src/service/iam-service.ts';
import { secretColumns } from '../../src/service/secrets.ts';
import type { SourceSettings } from '../../src/service/source-service.ts';
import {
  editedGraph,
  publishWorkflow,
  saveWorkflowDraft,
  withStepEdits,
  type StepEdit,
} from '../../src/service/workflow-service.ts';
import type { Space } from '../fixtures.ts';
import { createSkill } from '../skills.ts';
import { logAt } from './demo-logs.ts';
import { DEMO_FIELDS } from './demo-platforms.ts';
import type { Args, PageAt, Press, Stage } from './action-stages.ts';

/** 环境账号存着的密码：给 AI 看的、留下的记录里都不能有它 */
export const SECRET = 'pa55-买家-不能给AI看';

/** 备好例子里说到的东西；`picked`：名字 → 编号 */
export async function settledProject(
  db: Db,
  su: pg.Pool,
  sources: SourceSettings,
  s: Space,
  picked: Map<string, string>,
) {
  await withWorkspaceTx(db, s, async (tx, ctx) => {
    if (!picked.has('测试')) {
      const e = await insertRow(tx, ctx, environments, {
        projectId: s.projectId,
        envCode: 'test',
        name: '测试环境',
        envTier: 'test_gate',
        entryUrl: 'http://test.test/',
      });
      picked.set('测试', e.id);
    }
    const admin = await insertRow(tx, ctx, repos, {
      sourceType: 'local',
      path: 'demo/admin',
      cloneUrl: 'file:///nowhere/admin.git',
      defaultBranch: 'main',
    });
    picked.set('demo/admin', admin.id);
    await updateRow(tx, ctx, repos, picked.get('demo/web')!, { accessMode: 'read_write' });
    for (const [name, enabled] of [
      ['网关日志', true],
      ['订单日志', false],
    ] as const) {
      const l = await insertRow(tx, ctx, logSources, {
        projectId: s.projectId,
        environmentId: picked.get('测试')!,
        name,
        kind: 'service',
        moduleId: 'demo-logs',
        remoteSource: name,
        enabled,
      });
      picked.set(name, l.id);
    }
    await updateRow(tx, ctx, projects, s.projectId, {
      logSettings: { raw_viewers: 'managers', mask_fields: ['traceId'] },
      noOwnerPolicy: 'fallback',
      fallbackOwnerUserId: s.userId,
    });
    for (const [name, drainMode] of [
      ['一号机', false],
      ['二号机', true],
    ] as const) {
      const x = await insertRow(tx, ctx, runners, { name, drainMode, status: 'online' });
      picked.set(name, x.id);
    }
    const connect = async (name: string, more: Partial<typeof connectors.$inferInsert>) => {
      const secret = await insertRow(tx, ctx, secretItems, {
        credentialClass: 'shared_readonly',
        ...(await secretColumns(tx, sources.masterKey, { token: SECRET })),
      });
      return insertRow(tx, ctx, connectors, {
        name,
        pluginId: 'demo-tickets',
        category: 'ticket_source',
        config: { base_url: 'http://old.test' },
        secretId: secret.id,
        ...more,
      });
    };
    const release = await insertRow(tx, ctx, connectors, {
      name: '自动发布',
      pluginId: KERNEL_COMMAND,
      category: 'release',
    });
    picked.set('自动发布', release.id);
    const codeSource = await connect('示例代码库', {
      pluginId: 'demo-code',
      category: 'code_source',
      aiAccess: { mode: 'groups', groups: [{ path: 'shop', level: 'look' }] },
    });
    picked.set('示例代码库', codeSource.id);
    const ownGit = await connect('demo/shop', {
      pluginId: KERNEL_GIT,
      category: 'code_source',
      config: { url: 'https://git.old.test/demo/shop.git' },
    });
    // 两个从平台上读代码的仓库：一个有自己的 Git 地址和令牌，一个和别的仓库共用连接器
    const members = await insertRow(tx, ctx, projects, { name: '会员', slug: 'members' });
    picked.set('会员', members.id);
    for (const [path, connectorId] of [
      ['demo/shop', ownGit.id],
      ['demo/lib', codeSource.id],
    ] as const) {
      const r = await insertRow(tx, ctx, repos, {
        connectorId,
        remoteRepoId: path,
        path,
        cloneUrl: `https://git.old.test/${path}.git`,
        defaultBranch: 'main',
        accessMode: 'read_write',
      });
      await insertRow(tx, ctx, repoTargets, { projectId: members.id, repoId: r.id });
      picked.set(path, r.id);
    }
    for (const name of ['示例工单源', '备用工单源']) {
      const c = await connect(name, {
        ticketFields: DEMO_FIELDS.slice(1).map((f) => ({ ...f, missing: false })),
      });
      picked.set(name, c.id);
      if (name === '备用工单源') continue;
      for (const [rule, projectId] of [
        ['商城', s.projectId],
        ['不分项目', null],
      ] as const) {
        const t = await insertRow(tx, ctx, triggers, {
          projectId,
          connectorId: c.id,
          condition: {},
        });
        picked.set(rule, t.id).set(`${rule} · ${name}`, t.id);
      }
    }
    // 用过三版流程，还有没启用的改动
    for (const max_attempts of [2, 4, 1]) {
      const g = withStepEdits(await editedGraph(tx, s.projectId), [
        { step: 'AI 修复', max_attempts },
      ]);
      await saveWorkflowDraft(tx, ctx, s.projectId, g);
      if (max_attempts > 1) await publishWorkflow(tx, ctx, s.projectId);
    }
  });
  for (const [role_name, account_name] of [
    ['买家', 'buyer01'],
    ['客服', 'kefu01'],
  ] as const) {
    const account = await inWorkspace(db, s.userId, s.workspaceId, async (tx, ctx) =>
      createEnvAccount(
        tx,
        ctx,
        s.projectId,
        picked.get('测试')!,
        {
          role_name,
          account_name,
          credential_type: 'password',
          secret: SECRET,
          data_permission: 'read_only',
        },
        await secretColumns(tx, sources.masterKey, { secret: SECRET }),
      ),
    );
    picked.set(role_name, account.id).set(account_name, account.id);
  }
  await su.query(
    "update workspaces set runner_server_url = 'https://old.example.com' where id = $1",
    [s.workspaceId],
  );
  // 存的时候试过登录了
  await su.query(
    "update flow_instances set status = 'succeeded' where workspace_id = $1 and kind = 'env_login'",
    [s.workspaceId],
  );
  for (const name of ['前端规范', '接口约定']) {
    const x = await createSkill(db, s.userId, s.workspaceId, {
      name,
      description: `${name}的用途`,
      body: `${name} 第一版`,
      load_mode: 'on_demand',
      draft: false,
    });
    picked.set(name, x.id);
  }
  await aiInUse(su, s, picked);
  const { rows } = await su.query<{ id: string; no: number }>(
    'select id, version_no as no from workflow_template_versions where workspace_id = $1',
    [s.workspaceId],
  );
  for (const v of rows) picked.set(`第 ${v.no} 版`, v.id);
}

/** 全局 AI：两个模型都有最近的跑分，已经有两条模型分配、两条放行规则；团队同事开过页面 */
async function aiInUse(su: pg.Pool, s: Space, picked: Map<string, string>) {
  const c = await su.connect();
  try {
    await c.query('begin');
    // 跑分要挂在真的单子和轮次上，这里只要分数
    await c.query('set local session_replication_role = replica');
    const one = async (q: string, v: unknown[]) =>
      (await c.query<{ id: string }>(q, v)).rows[0]!.id;
    const at = [s.workspaceId, s.projectId];
    const caseId = await one(
      `insert into eval_cases (workspace_id, project_id, ticket_id, round_id, round_no, label,
         ticket_snapshot, repos, repro)
       values ($1, $2, gen_random_uuid(), gen_random_uuid(), 1, 'approved', '{}', '[]', '{}')
       returning id`,
      at,
    );
    let last = '';
    for (const model of ['model-a', 'model-b']) {
      last = await one(
        `insert into eval_runs (workspace_id, name, config, status, finished_at)
         values ($1, $2, jsonb_build_object('model', $2::text, 'lessons', 'on'), 'done', now())
         returning id`,
        [s.workspaceId, model],
      );
      await c.query(
        `insert into eval_results (workspace_id, project_id, run_id, case_id, stage, ms)
         values ($1, $2, $3, $4, 'done', 1000)`,
        [...at, last, caseId],
      );
    }
    const route = await one(
      `insert into engine_routes (workspace_id, project_id, cause, model, thinking, position, basis_run_id)
       values ($1, $2, 'new', 'model-a', 'default', 1, $3) returning id`,
      [...at, last],
    );
    picked.set(
      'model-b',
      await one(
        `insert into engine_routes (workspace_id, project_id, cause, model, thinking, position, basis_run_id)
         values ($1, $2, 'any', 'model-b', 'default', 2, $3) returning id`,
        [...at, last],
      ),
    );
    for (const name of ['商城 · 全部仓库 · 首次修', '首次修 · model-a', 'model-a'])
      picked.set(name, route);
    for (const action of ['推送修复分支', '给王敏发通知'])
      picked.set(
        action,
        await one(
          `insert into ai_allow_rules (workspace_id, owner_user_id, tool_name, action_digest, action, approval_id)
           values ($1, $2, 'demo', $3, $3, gen_random_uuid()) returning id`,
          [s.workspaceId, s.userId, action],
        ),
      );
    for (const action of ['清理旧分支', '给客户群发通知'])
      picked.set(
        action,
        await one(
          `insert into ai_blocked_actions (workspace_id, session_id, call_key, owner_user_id, kind,
             tool_name, tier, action_digest, action, detail, reason)
           values ($1, gen_random_uuid(), $3, $2, 'rule', 'demo', 'external_write', $3, $3, '', '空间的规则拦下的')
           returning id`,
          [s.workspaceId, s.userId, action],
        ),
      );
    const site = randomUUID();
    picked.set('api.example.com', site);
    await c.query(
      `insert into ai_settings (workspace_id, egress, vision_models) values ($1, $2, $3)`,
      [
        s.workspaceId,
        JSON.stringify({
          upload_limit_mb: 20,
          rules: [
            {
              id: site,
              host: 'api.example.com',
              path_prefix: '/',
              write: false,
              kinds: ['task'],
              secret_env: null,
              secret_id: null,
              secret_set_by: null,
              secret_set_at: null,
              note: '',
            },
          ],
        }),
        JSON.stringify([{ api: 'openai-completions', address: 'server:demo', model: 'model-b' }]),
      ],
    );
    await c.query('commit');
  } finally {
    c.release();
  }
}

const proxyPair = generateKeyPairSync('x25519');
/** 填的模型密钥加密用的公钥 */
export const proxyKey = {
  public_key: proxyPair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  fingerprint: 'demo',
};
/** 演示用的模型服务：问什么都通 */
export const demoProxy = {
  info: async () => ({
    api: 'openai-completions',
    model: 'model-a',
    address: 'demo',
    port: 1,
    key: proxyKey,
  }),
  try: async () => ({ ok: true, ms: 5, error: null }),
} as unknown as ModelProxy;

/** 抽屉里那条规则改完的样子：没改的原样送回去 */
async function ruleOnPage({ args, s, id, get }: PageAt) {
  const { items } = await get<{ items: TriggerRow[] }>(
    `/connectors/${id(args.connector)}/triggers`,
  );
  const project = args.project === '不分项目' ? null : s.projectId;
  const now = items.find((t) => t.project_id === project)!;
  const { default: other, values } = (args.priority ?? {}) as Partial<
    TriggerRow['priority_mapping']
  >;
  return {
    project_id: project,
    mode: now.mode,
    poll_interval_sec: args.poll_interval_sec ?? now.poll_interval_sec,
    retry_count: now.retry_count,
    stale_after_sec: now.stale_after_sec,
    condition: { ...now.condition, ...(args.condition as object) },
    priority_mapping: {
      default: other ?? now.priority_mapping.default,
      values: { ...now.priority_mapping.values, ...values },
    },
    env_field_mapping: now.env_field_mapping,
    field_conditions: now.field_conditions,
    rev: now.rev,
  };
}

const BUTTONS: Record<string, (x: PageAt) => Press | Promise<Press>> = {
  'settings.recheck': () => ({
    url: '/onboarding/health-check',
    body: {},
  }),
  'settings.check_accounts': async ({ s, args, id, get }) => {
    const { items } = await get<EnvAccountList>(`/projects/${s.projectId}/env-accounts`);
    return {
      url: `/projects/${s.projectId}/env-accounts/check`,
      body: { ids: args.account ? [id(args.account)] : items.map((x) => x.id) },
    };
  },
  'settings.trial_build': ({ s }) => ({
    url: `/projects/${s.projectId}/trial-build`,
    body: {},
  }),
  'settings.add_environment': ({ s, args }) => addEnvironment(s, args, args.env_tier),
  'settings.add_production': ({ s, args }) => addEnvironment(s, args, 'production'),
  // 表单里 AI 没填的，和要人自己填的，都由人补上
  'settings.add_account': ({ s, args, id }) => ({
    url: `/projects/${s.projectId}/environments/${id(String(args.environment ?? '测试').replace('环境', ''))}/accounts`,
    body: {
      role_name: args.role_name,
      credential_type: args.credential_type ?? 'password',
      ...(args.credential_type === 'cookie' ? {} : { account_name: args.account_name ?? 'admin' }),
      secret: args.credential_type === 'cookie' ? `sid=${SECRET}` : SECRET,
      data_permission: args.data_permission ?? 'read_only',
    },
  }),
  'settings.account_password': ({ s, args: { account, ...change }, id }) => ({
    method: 'PATCH',
    url: `/projects/${s.projectId}/env-accounts/${id(account)}`,
    body: { ...change, secret: change.credential_type === 'cookie' ? `sid=${SECRET}` : SECRET },
  }),
  'settings.edit_account': ({ s, args: { account, ...change }, id }) => ({
    method: 'PATCH',
    url: `/projects/${s.projectId}/env-accounts/${id(account)}`,
    body: change,
  }),
  'settings.delete_account': ({ s, args, id }) => ({
    method: 'DELETE',
    url: `/projects/${s.projectId}/env-accounts/${id(args.account)}`,
  }),
  'settings.logs': logs,
  'settings.open_logs': logs,
  'settings.check_log': async ({ s, args, picked, id, get }) => {
    const { items } = await get<LogSourceList>(`/projects/${s.projectId}/log-sources`);
    const at = args.log ? items.find((x) => x.id === id(args.log))! : null;
    return {
      url: `/projects/${s.projectId}/log-sources/check`,
      body: {
        location: at?.location ?? logAt(picked.get('日志平台')!, String(args.service_log)),
        timezone: at?.timezone ?? null,
      },
    };
  },
  'settings.add_log': ({ s, args, picked, id }) => ({
    url: `/projects/${s.projectId}/log-sources`,
    body: {
      name: args.name,
      environment_id: id(args.environment),
      timezone: null,
      ...triedLog(picked, args),
    },
  }),
  'settings.edit_log': ({ s, args: { log, ...change }, id, get }) =>
    editLog(s, id(log), get, change),
  'settings.move_log': ({ s, args, picked, id, get }) =>
    editLog(s, id(args.log), get, triedLog(picked, args)),
  'settings.delete_log': async ({ s, args, id, get }) => {
    const { items } = await get<LogSourceList>(`/projects/${s.projectId}/log-sources`);
    const { rev } = items.find((x) => x.id === id(args.log))!;
    return {
      method: 'DELETE',
      url: `/projects/${s.projectId}/log-sources/${id(args.log)}?rev=${rev}`,
    };
  },
  'settings.no_owner': async ({ s, args, id, get }) => {
    const url = `/projects/${s.projectId}/no-owner-policy`;
    const { rev } = await get<ProjectNoOwnerPolicyView>(url);
    return {
      method: 'PUT',
      url,
      body: {
        policy: args.policy,
        fallback_owner_user_id: args.owner ? id(args.owner) : null,
        rev,
      },
    };
  },
  'settings.toggle_skill': ({ s, args, id }) => ({
    method: 'PUT',
    url: `/projects/${s.projectId}/skills/${id(args.skill)}`,
    body: { enabled: args.on },
  }),
  'settings.keep_evidence': async ({ s, args, get }) => {
    const url = `/projects/${s.projectId}/evidence-retention`;
    const now = await get<EvidenceRetentionView>(url);
    return {
      method: 'PUT',
      url,
      body: {
        purge: args.purge ?? true,
        keep_days: args.keep_days ?? now.keep_days,
        keep_from: args.keep_from ?? now.keep_from,
        purge_hour: args.purge_hour ?? now.purge_hour,
        rev: now.rev,
      },
    };
  },
  'settings.check_code': ({ args, id }) => ({
    url: `/repos/${id(args.repo)}/code-source/check`,
  }),
  'settings.read_repo': ({ args, id }) => ({ url: `/repos/${id(args.repo)}/probe` }),
  'settings.add_repos': ({ args, id }) => ({
    url: '/repos/batch-attach',
    body: { connector_id: id(args.connector), remote_ids: args.repos },
  }),
  'settings.repo_settings': ({ args: { repo, reset, ...settings }, id }) => ({
    method: 'PATCH',
    url: `/repos/${id(repo)}`,
    body: { settings, ...(reset ? { reset_overrides: reset } : {}) },
  }),
  'settings.repo_access': async ({ s, args: { repo, access_mode, project }, id, get }) => ({
    method: 'PATCH',
    url: `/repos/${id(repo)}`,
    body: {
      rev: (await get<RepoList>('/repos')).items.find((x) => x.id === id(repo))!.rev,
      ...(access_mode ? { access_mode } : {}),
      ...(project ? { project_id: s.projectId } : {}),
    },
  }),
  'settings.release': async ({ s, args, id, get }) => {
    const { repo, connector, target, test_branch, ...rest } = args;
    const who = Object.entries(rest as Record<string, { users?: string[] }>).filter(
      ([f]) => f !== 'project',
    );
    const url = `/projects/${s.projectId}/release-config`;
    const { items } = await get<ReleaseSettingsView>(url);
    const now = items.find((x) => !repo || x.repo_id === id(repo))!;
    return {
      method: 'PUT',
      url,
      body: {
        repo_id: now.repo_id,
        test_branch: test_branch ?? now.test_branch,
        ...(connector ? { provider_connector_id: id(connector), target_ref: target } : {}),
        ...now.policies,
        ...Object.fromEntries(
          who.map(([f, p]) => [f, p.users ? { ...p, users: p.users.map(id) } : p]),
        ),
      },
    };
  },
  'settings.code_source': ({ args, id }) => ({
    method: 'PUT',
    url: `/repos/${id(args.repo)}/code-source`,
    body: { kind: 'git', url: args.url },
  }),
  'settings.remove_repo': ({ args, id }) => ({
    method: 'DELETE',
    url: `/repos/${id(args.repo)}`,
  }),
  'settings.delete_project': async ({ s, get }) => {
    const { items } = await get<ProjectList>('/projects');
    const { rev } = items.find((x) => x.id === s.projectId)!;
    return {
      method: 'DELETE',
      url: `/projects/${s.projectId}?rev=${rev}`,
    };
  },
  'settings.edit_flow': ({ s, args, get }) =>
    flow(
      s,
      get,
      'PUT',
      () => 'draft',
      (v) => ({
        graph: withStepEdits((v.draft ?? v.graph) as WorkflowGraph, args.edits as StepEdit[]),
      }),
    ),
  'settings.flow_preset': ({ s, args, get }) =>
    flow(
      s,
      get,
      'POST',
      () => 'preset',
      () => ({ preset_key: args.preset }),
    ),
  'settings.publish_flow': ({ s, get }) =>
    flow(
      s,
      get,
      'POST',
      () => 'publish',
      () => ({}),
    ),
  'settings.add_runner': ({ args }) => ({
    url: '/runners',
    body: { name: args.name ?? '新执行器', role: args.role ?? 'bot' },
  }),
  'settings.rename_runner': (x) => runner(x, '', { name: x.args.name }, 'PATCH'),
  'settings.drain_runner': ({ args, id }) => ({
    url: `/runners/${id(args.runner)}/drain`,
    body: { drain_mode: args.pause },
  }),
  'settings.runner_computers': (x) => runner(x, '/computers', without(x.args, 'runner'), 'PUT'),
  'settings.revoke_runner': (x) => runner(x, '/revoke', {}, 'POST'),
  'settings.runner_address': ({ args }) => ({
    method: 'PUT',
    url: '/runners/connect',
    body: { url: args.url },
  }),
  'settings.check_runner_address': async ({ args, get }) => ({
    url: '/runners/connect/check',
    body: { url: args.url ?? (await get<RunnerConnectInfo>('/runners/connect')).url },
  }),
  'settings.ai_sites': async ({ args, id, get }) => {
    const v = await get<AiEgressView>('/ai-egress');
    const gone = ((args.remove ?? []) as string[]).map(id);
    const changed = new Map(
      ((args.change ?? []) as Args[]).map(({ site, ...c }) => [id(site), c] as const),
    );
    return {
      method: 'PUT',
      url: '/ai-egress',
      body: {
        rev: v.rev,
        upload_limit_mb: args.upload_limit_mb ?? v.upload_limit_mb,
        rules: [
          ...v.rules
            .filter((r) => !gone.includes(r.id))
            .map(({ secret, id: at, host, path_prefix, write, kinds, note }) => ({
              id: at,
              host,
              path_prefix,
              write,
              kinds,
              note,
              secret_env: secret?.env ?? null,
              ...changed.get(at),
            })),
          ...((args.add ?? []) as Args[]).map((r) => ({
            path_prefix: '/',
            write: false,
            kinds: ['task'],
            secret_env: null,
            note: '',
            ...r,
          })),
        ],
      },
    };
  },
  'settings.release_ai_action': ({ args, id }) => ({
    url: `/ai-guard/blocked/${id(args.blocked)}/release`,
    body: {},
  }),
  'settings.ai_vision': ({ args }) => ({
    method: 'PUT',
    url: '/ai-settings/vision',
    body: { model: args.model, on: args.on },
  }),
  'settings.try_ai': () => ({ url: '/ai-settings/try' }),
  'settings.collect_now': ({ args, id }) => ({
    url: `/connectors/${id(args.connector)}/collect`,
  }),
  'settings.trial_collect': async (x) => {
    const { condition, field_conditions, project_id } = await ruleOnPage(x);
    return {
      url: `/connectors/${x.id(x.args.connector)}/triggers/preview`,
      body: { condition, field_conditions, project_id },
    };
  },
  'settings.collect_rule': async (x) => ({
    method: 'PUT',
    url: `/connectors/${x.id(x.args.connector)}/triggers`,
    body: await ruleOnPage(x),
  }),
  'settings.ticket_fields': async ({ args, id, get }) => {
    const { items } = await get<ConnectorList>('/connectors');
    const c = items.find((x) => x.id === id(args.connector))!;
    const key = (name: string) => DEMO_FIELDS.find((f) => f.name === name)!.key;
    const gone = ((args.remove ?? []) as string[]).map(key);
    return {
      method: 'PUT',
      url: `/connectors/${c.id}/ticket-fields`,
      body: {
        keys: [
          ...(c.ticket_fields ?? []).map((f) => f.key).filter((k) => !gone.includes(k)),
          ...((args.add ?? []) as string[]).map(key),
        ],
        field_unmatched: args.field_unmatched ?? c.field_unmatched,
      },
    };
  },
  'settings.connect': ({ args }) => ({
    url: '/connectors',
    body: {
      plugin_id: String(args.platform).toLowerCase().replace(' ', '-'),
      name: args.name ?? args.platform,
      config: { base_url: 'http://filled.test', ...(args.config as object) },
      credential: { token: SECRET },
    },
  }),
  'settings.test_connector': ({ args, id }) => ({
    url: `/connectors/${id(args.connector)}/verify`,
  }),
  'settings.edit_connector': async ({ args: { connector, ...change }, id, get }) => {
    const { items } = await get<ConnectorList>('/connectors');
    const c = items.find((x) => x.id === id(connector))!;
    return { method: 'PATCH', url: `/connectors/${c.id}`, body: { ...change, rev: c.rev } };
  },
  'settings.ai_code': async ({ args, id, get }) => {
    const { items } = await get<ConnectorList>('/connectors');
    const c = items.find((x) => x.id === id(args.connector))!;
    const gone = (args.remove ?? []) as string[];
    const groups =
      args.mode === 'attached'
        ? []
        : [
            ...(c.ai_access?.groups ?? []).filter((g) => !gone.includes(g.path)),
            ...((args.add ?? []) as AiAccessGroup[]),
          ];
    return {
      method: 'PUT',
      url: `/connectors/${c.id}/ai-access`,
      body: { ai_access: { mode: groups.length ? 'groups' : 'attached', groups }, rev: c.rev },
    };
  },
  'settings.delete_trigger': ({ args, id }) => ({
    method: 'DELETE',
    url: `/triggers/${id(args.rule)}`,
  }),
  'settings.delete_connector': ({ args, id }) => ({
    method: 'DELETE',
    url: `/connectors/${id(args.connector)}${args.purge_secret ? '?purge_secret=true' : ''}`,
  }),
  'settings.model_service': async ({ args, get }) => ({
    method: 'PUT',
    url: '/ai-settings/gateway',
    body: {
      rev: (await get<AiSettingsView>('/ai-settings')).rev,
      gateway: {
        api: 'openai-completions',
        base_url: 'https://filled.example.com/v1',
        model: 'model-a',
        ...args,
        api_key: SECRET,
      },
    },
  }),
  'settings.server_model': async ({ get }) => ({
    method: 'PUT',
    url: '/ai-settings/gateway',
    body: { rev: (await get<AiSettingsView>('/ai-settings')).rev, gateway: null },
  }),
  'settings.ai_backup': async ({ args, get }) => ({
    method: 'PUT',
    url: '/ai-settings/backup',
    body: {
      rev: (await get<AiSettingsView>('/ai-settings')).rev,
      backup: { model: 'model-b', ...args, ...(args.base_url ? { api_key: SECRET } : {}) },
    },
  }),
  'settings.no_ai_backup': async ({ get }) => ({
    method: 'PUT',
    url: '/ai-settings/backup',
    body: { rev: (await get<AiSettingsView>('/ai-settings')).rev, backup: null },
  }),
  'settings.ai_settings': async ({ args, get }) => {
    const now = await get<AiSettingsView>('/ai-settings');
    return {
      method: 'PATCH',
      url: '/ai-settings',
      body: {
        ...args,
        rev: now.rev,
        ...(args.limits ? { limits: { ...now.limits, ...args.limits } } : {}),
      },
    };
  },
  'settings.ai_guard': async ({ args, get }) => {
    const { rev, guard } = await get<AiGuardView>('/ai-guard');
    const a = args as Partial<AiGuard>;
    return {
      method: 'PUT',
      url: '/ai-guard',
      body: {
        rev,
        guard: {
          ...guard,
          ...a,
          capabilities: { ...guard.capabilities, ...a.capabilities },
          tiers: { ...guard.tiers, ...a.tiers },
        },
      },
    };
  },
  'settings.ai_action': ({ args }) => ({
    method: 'PUT',
    url: `/actions/${ACTIONS.find((a) => [a.id, titleOf(a.id, 'zh-CN')].includes(String(args.action)))!.id}/ai`,
    body: { on: args.on },
  }),
  'settings.revoke_ai_rule': ({ args, id }) => ({
    method: 'DELETE',
    url: `/ai-guard/rules/${id(args.rule)}`,
  }),
  'settings.add_ai_route': ({ s, args, id }) => ({
    url: '/engine-routes',
    body: {
      rev: 0,
      project_id: s.projectId,
      repo_id: args.repo ? id(args.repo) : null,
      cause: args.cause ?? 'any',
      model: args.model,
      thinking: args.thinking ?? 'default',
    },
  }),
  'settings.edit_ai_route': async ({ args, id, get }) => {
    const r = await modelRoute(id(args.route), get);
    return {
      method: 'PUT',
      url: `/engine-routes/${r.id}`,
      body: {
        rev: r.rev,
        project_id: r.project.id,
        repo_id: r.repo?.id ?? null,
        cause: r.cause,
        model: r.model,
        thinking: r.thinking,
        ...without(args, 'route'),
      },
    };
  },
  'settings.delete_ai_route': async ({ args, id, get }) => {
    const r = await modelRoute(id(args.route), get);
    return {
      method: 'DELETE',
      url: `/engine-routes/${r.id}?rev=${r.rev}`,
    };
  },
  'settings.team_agent': async ({ args, get }) => ({
    method: 'PATCH',
    url: '/team-agent',
    body: { ...args, rev: (await get<TeamAgentView>('/team-agent')).rev },
  }),
  'settings.old_flow': ({ s, args, id, get }) =>
    flow(
      s,
      get,
      'POST',
      () => `versions/${id(`第 ${String(args.version)} 版`)}/activate`,
      () => ({}),
    ),
};

const MORE: Record<string, Partial<Stage>> = {
  'settings.try_ai': { unlogged: true },
  'settings.add_runner': { once: 'runner.already_added' },
  'settings.server_model': {
    ready: ({ press }) =>
      press('settings.model_service', {
        base_url: 'https://own.example.com/v1',
        model: 'model-own',
      }),
  },
  'settings.no_ai_backup': {
    ready: ({ press }) => press('settings.ai_backup', { model: 'model-own' }),
  },
  'settings.test_connector': { asks: true },
  // 又让它做的那个，先是关着的
  'settings.ai_action': {
    ready: ({ press }) => press('settings.ai_action', { action: 'release.to_test', on: false }),
  },
  'settings.check_code': { asks: true },
  'settings.check_log': { asks: true, log_service: true },
  'settings.add_log': { log_service: true },
  'settings.move_log': { log_service: true },
  'settings.trial_collect': { asks: true },
  'settings.ticket_fields': {
    now: `select id, ticket_fields, field_unmatched from connectors where workspace_id = $1 order by id`,
  },
  'settings.release_ai_action': { held: true },
  'settings.check_runner_address': {
    asks: true,
    ready: async ({ s, su }) => {
      await su.query('update workspaces set runner_server_url = $2 where id = $1', [
        s.workspaceId,
        'http://127.0.0.1:9',
      ]);
    },
  },
};
export const SETTINGS_STAGES: Record<string, Stage> = Object.fromEntries(
  Object.entries(BUTTONS).map(([id, press]) => [id, { press: async (x) => press(x), ...MORE[id] }]),
);

const modelRoute = async (id: string, get: PageAt['get']) =>
  (await get<EngineRouteList>('/engine-routes')).items.find((x) => x.id === id)!;

const without = (args: Args, ...keys: string[]) =>
  Object.fromEntries(Object.entries(args).filter(([k]) => !keys.includes(k)));

/** 执行器那一行上的按钮都带着页面看到的是哪一版 */
async function runner(
  { args, id, get }: PageAt,
  to: string,
  body: object,
  method: Press['method'],
): Promise<Press> {
  const { items } = await get<RunnerList>('/runners');
  const at = id(args.runner);
  const { rev } = items.find((x) => x.id === at)!;
  return { method, url: `/runners/${at}${to}`, body: { ...body, rev } };
}

const addEnvironment = (s: Space, args: Args, env_tier: unknown = 'test_gate'): Press => ({
  url: `/projects/${s.projectId}/environments`,
  body: {
    name: args.name,
    entry_url: args.entry_url,
    env_code: new URL(String(args.entry_url)).hostname.split('.')[0],
    env_tier,
  },
});

const triedLog = (picked: Map<string, string>, { service_log }: Args) => ({
  location: logAt(picked.get('日志平台')!, String(service_log)),
  checked: picked.get(`试过 ${String(service_log)}`),
});

async function editLog(s: Space, id: string, get: PageAt['get'], change: object): Promise<Press> {
  const url = `/projects/${s.projectId}/log-sources`;
  const { rev } = (await get<LogSourceList>(url)).items.find((x) => x.id === id)!;
  return { method: 'PATCH', url: `${url}/${id}`, body: { rev, ...change } };
}

/** 日志那一栏一次送整张表 */
async function logs({ s, args, id, get }: PageAt): Promise<Press> {
  const now = await get<LogSourceList>(`/projects/${s.projectId}/log-sources`);
  const enabled = Object.fromEntries(now.items.map((x) => [x.id, x.enabled]));
  for (const x of (args.on ?? []) as string[]) enabled[id(x)] = true;
  for (const x of (args.off ?? []) as string[]) enabled[id(x)] = false;
  const less = (args.mask_less ?? []) as string[];
  return {
    method: 'PUT',
    url: `/projects/${s.projectId}/log-settings`,
    body: {
      rev: now.rev,
      raw_viewers: args.raw_viewers ?? now.settings.raw_viewers,
      mask_fields: [...now.settings.mask_fields, ...((args.mask_more ?? []) as string[])].filter(
        (f) => !less.includes(f),
      ),
      enabled,
    },
  };
}

async function flow(
  s: Space,
  get: PageAt['get'],
  method: 'POST' | 'PUT',
  to: () => string,
  body: (v: WorkflowTemplateView) => object,
): Promise<Press> {
  const v = await get<WorkflowTemplateView>(`/projects/${s.projectId}/workflow`);
  return {
    method,
    url: `/projects/${s.projectId}/workflow/${to()}`,
    body: { ...body(v), rev: v.rev },
  };
}
