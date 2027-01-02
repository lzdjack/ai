// 操作清单的自动检查和 `pnpm ai:try` 共用的演示空间（docs/10 §14.2、§14.3）：登记时写的例子里说到的单子都在里面，
// 同一个操作可以从页面按钮、卡上的按钮、和 AI 说话、别的程序用 SDK 说话各做一遍，再看各改了哪些数据。服务和 AI 工作进程是正式代码，
// 跑在临时库上；模型是假的，照剧本调工具。
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {
  ACTION_KEY_HEADER,
  OVER_REV_HEADER,
  KERNEL_COMMAND,
  LAYOUT_BUTTON_TOOLS,
  type AiSessionDetail,
  type ApiError,
  type CardPressResult,
  type CreateAccessKeyRequest,
  type CreatedAccessKey,
  type DeliveryCard,
  type UiSpec,
} from '@cloudcraft/core-protocol';
import { connect, type SayOptions, type TurnEvent } from '@cloudcraft/sdk';
import pg from 'pg';
import type { Action, ActionCard } from '../../src/actions/define.ts';
import { ACTIONS, undoAll } from '../../src/actions/index.ts';
import { cardOf, runAction } from '../../src/actions/run.ts';
import type { DriveDeps } from '../../src/ai/drive.ts';
import { globalMay } from '../../src/ai/global-rules.ts';
import type { AiReviewer } from '../../src/ai/guard.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker } from '../../src/ai/wake.ts';
import { startAiWorker } from '../../src/ai/worker.ts';
import { DO_ACTION } from '../../src/ai/action-names.ts';
import type { AiTool, CallSource } from '../../src/ai/tools.ts';
import { taskTools } from '../../src/ai/task-tools.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../../src/db/client.ts';
import type { LoginClient } from '../../src/db/events.ts';
import {
  connectors,
  environments,
  releaseConfigs,
  repos,
  repoTargets,
  reviews,
  roundRepoSlices,
} from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { notifications } from '../../src/realtime/notifications.ts';
import {
  createAiTopic,
  decideAiCard,
  ensureMain,
  listAiSessions,
  openProjectSession,
  readAiSession,
} from '../../src/service/ai-colleague-service.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import { ensureBuiltinSkills } from '../../src/service/skill-service.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb } from '../db.ts';
import { demoPlatforms } from './demo-platforms.ts';
import { SKINS } from './me-bench.ts';
import { STAGES, type Press } from './action-stages.ts';
import { actionsOf, endpointOf } from './endpoint-actions.ts';
import type { TestPlugin } from '../../../../fixtures/plugin-service/index.ts';
import { seedSpace, serveTestPlugins, testAccounts, testSources, type Space } from '../fixtures.ts';
import { newTicket } from '../new-ticket.ts';
import { asked, scriptedModel, type Script } from './model.ts';
import { demoLogs, withLogs } from './demo-logs.ts';
import { TOGETHER, pluginServices } from './plugins-bench.ts';
import { demoProxy, settledProject } from './settings-bench.ts';

type Args = Record<string, unknown>;
export type Example = Action['examples'][number];

export interface DemoSpace extends Space {
  slug: string;
  /** 看得见单子，什么都不能改的人 */
  viewer: string;
  /** 在这个空间里，但看不见这个项目的人 */
  outsider: string;
  /** 例子里的单号 → 编号 */
  items: Map<string, string>;
  /** 例子里说到的环境、人的名字 → 编号：页面上是从下拉框里选的 */
  picked: Map<string, string>;
  /** 准备的时候已经做过几件事 */
  hadRuns: number;
}

/** 做完的样子：改了哪些数据，或者为什么没做 */
export interface Outcome {
  refused: string | null;
  changes: Changes;
}
/** 表 → 少了哪些行、多了哪些行；改过的行两边各一条 */
export type Changes = Record<string, { before: string[]; after: string[] }>;

/** 说话这件事自己留下的记录，和做了什么操作无关；用钥匙说话会记下它最近一次用的时间，连推送要一张一次性的票，用了多少也记一笔 */
const TALK =
  /^(access_keys|ai_(approvals|durable_sessions|inbox|outlet_claims|record_\w+|session_views|sessions|usage)|user_changes|ws_tickets)$/;
/** 只说明「从哪来」的几项（单独核对），和每次都不同的编号 */
const WHERE_FROM: Record<string, string[]> = {
  audit_probe: ['txid'],
  ai_blocked_actions: ['released_via'],
  // 同一个密钥每次封出来的都不一样
  secret_items: ['ciphertext', 'wrapped_dek'],
  events: ['client_source', 'seq', 'txid'],
  // 是不是 AI 改的：说话和点按钮本来就不一样（同 client_source）
  change_stream: ['by_ai'],
  ticket_requests: ['origin'],
  memory_items: ['source_session_id'],
  constraints: ['source_session_id', 'source_entry_id'],
  // 页面上写的，还是对话里教的
  shared_lessons: ['source'],
  action_runs: [
    'client_source',
    'said_via',
    'access_key',
    'session_id',
    'entry_id',
    'confirmed_by',
    'confirmed_via',
    'run_key',
    'args_digest',
    'took_ms',
  ],
};
export const waysToTalk = (a: Action): Talk[] => [
  ...(a.at_hand ? ['at_hand' as const] : []),
  'found',
];
/** 说的是单子，或者单子上提的那个问题 */
export const onItem = (a: Action) => a.on.type === 'ticket' || a.on.type === 'request';
const onCards = (a: Action) => LAYOUT_BUTTON_TOOLS.some((x) => x === a.at_hand);
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;

/** 演示空间里的一张单；不写状态就是修好了、等人审核 */
export interface DemoItem {
  title: string;
  body: string;
  state?: 'in_review' | 'approved' | 'fixing' | 'new';
}
export type DemoItems = Record<string, DemoItem>;

/** 考试时换成真的模型、整套工具；不写就是照剧本答的假模型 */
export interface BenchOptions {
  ai?: {
    tools(deps: Parameters<typeof workTools>[0]): AiTool[];
    reviewer: AiReviewer;
    streams(db: Db): DriveDeps['streams'];
  };
  app?: Partial<Parameters<typeof buildApp>[0]>;
  /** 除了自带的，市场里还有这几个插件 */
  plugins?: TestPlugin[];
}

/** 演示空间里每张单交付的内容 */
const delivery = (branch: string): DeliveryCard => ({
  round_no: 1,
  delivered_at: '2026-12-01T02:00:00.000Z',
  root_cause: '按钮没绑点击事件',
  summary: '给按钮绑上点击事件',
  verification: '点了按钮，表单提交了',
  repos: [
    {
      repo: 'demo-web',
      branch,
      base_sha: 'b'.repeat(40),
      head_sha: 'a'.repeat(40),
      files: ['M src/form.ts'],
      added: 3,
      deleted: 1,
    },
  ],
  checks: [],
  repro: { tests: [], browser: false, no_page: null },
  screenshots: [],
  videos: [],
  touched_tests: [],
  risk_level: 'L1',
  risk_reasons: [],
  delivery_digest: 'digest-1',
  claims: [],
  decisions: [],
  not_done: [],
  model: null,
});

/** 装插件时要从清单里看的几项 */
export interface Pluggable {
  id: string;
  permissions?: { action: string }[];
  contributes: { capabilities: { name: string; read_only?: boolean }[] };
}
/** 演示空间里可以装的插件：查的直接用，改的先确认 */
export const VISITS = 'visits';
const visitsTool = (
  name: string,
  title: string,
  description: string,
  use_when: string,
  not_for: string,
  say: string,
  more: object = {},
) => ({
  name,
  kind: 'tool',
  title,
  description,
  use_when,
  not_for,
  examples: [{ say, args: { customer: '张工' } }],
  input_schema: { type: 'object', properties: { customer: { type: 'string', title: '客户' } } },
  ...more,
});
const visits = {
  manifest: {
    id: VISITS,
    name: '客户回访',
    version: '1.0.0',
    about: { does: '给客户安排回访，记下约在哪天。', not_for: '不给客户发消息。' },
    permissions: [{ action: 'visits:edit', name: '改回访' }],
    host_scopes: ['projects:read', 'tickets:read'],
    contributes: {
      configuration: {
        type: 'object',
        properties: {
          every: { type: 'number', title: '回访间隔', scope: 'workspace' },
          key: {
            type: 'string',
            format: 'secret',
            title: '回访密钥',
            purpose: '读客户名单',
            scope: 'workspace',
          },
        },
      },
      capabilities: [
        visitsTool(
          'list',
          '查回访',
          '看有哪些回访、约在什么时候。',
          '人问约了哪些回访、哪天去回访。',
          '约新的回访，用 plan。',
          '张工的回访约在哪天',
          { read_only: true },
        ),
        visitsTool(
          'plan',
          '约回访',
          '给一个客户新约一次回访。',
          '人要约客户回访。',
          '已经约好、只改时间的，用 move。',
          '帮我约张工回访一次',
          { required_permission: 'visits:edit' },
        ),
        visitsTool(
          'move',
          '改回访时间',
          '把约好的回访挪到别的时间。',
          '人要改已经约好的回访时间。',
          '还没约过的，用 plan。',
          '张工的回访往后推一推',
          { required_permission: 'visits:edit' },
        ),
      ],
    },
  },
  deploy: { run: 'demo/visits:1', port: 8080, env: [] },
  onCall: (call: { tool?: string }) => ({
    content: [{ type: 'text', text: `客户回访 ${call.tool}：好了` }],
  }),
};

export const VISITS_MANIFEST = visits.manifest;

/** 说一件事有两种说法：直接叫手边的那个工具，或者找到以后用「做操作」 */
export type Talk = 'at_hand' | 'found';

/** 做完能撤回的操作改的是这几张表 */
const SETTINGS = [
  'projects',
  'environments',
  'log_sources',
  'repos',
  'repo_targets',
  'release_configs',
  'project_skills',
  'workflow_templates',
  'runners',
  'org_units',
  'module_configs',
];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function actionBench(o: BenchOptions = {}) {
  const t = await createTestDb();
  const db = createDb(t.appUrl, { max: 8 });
  const workerDb = createDb(`${t.appUrl}?application_name=worker`, { max: 10 });
  const su = new pg.Pool({ connectionString: t.superUrl, max: 2 });
  // 都从本机来：考一遍题库就要登录上千次
  const { settings: accounts } = testAccounts({ ipRateLimitPerHour: 1_000_000 });
  const sources = testSources(demoPlatforms());
  const evidenceDir = path.join(os.tmpdir(), t.name);
  let logs: Awaited<ReturnType<typeof demoLogs>> | null = null;
  let services: Awaited<ReturnType<typeof pluginServices>> | null = null;
  const stopPlugins = await serveTestPlugins(db, sources, [
    visits,
    ...TOGETHER,
    SKINS,
    ...(o.plugins ?? []),
  ]);
  const plugins = {
    hostUrl: 'http://127.0.0.1:9/v1/host',
    timeoutMs: 2000,
    attempts: 1,
    retrySeconds: 1,
    concurrency: 4,
    stepTimeoutMs: 4000,
    stepAttempts: 1,
  };
  const app = buildApp({
    db,
    evidenceDir,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts,
    sources,
    plugins,
    modelProxy: demoProxy,
    ...o.app,
  });
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const notes = notifications(workerDb);
  const waker = aiWaker(db);
  const errors: unknown[] = [];
  const deps = {
    db: workerDb,
    vault: localVault(workerDb, sources, plugins),
    plugins,
    evidenceDir,
    proxy: demoProxy,
    connectors: sources.connectors,
    joining: accounts,
  };
  const tools = o.ai?.tools(deps) ?? [...workTools(deps), ...taskTools(deps)];
  /** 审查的 AI 认不认这是人自己说的 */
  let saidSo = true;
  const worker = await startAiWorker({
    db: workerDb,
    settings: { ...AI_WORKER_DEFAULTS, pollMs: 50 },
    name: 'action-bench',
    notifications: notes,
    tools,
    reviewer:
      o.ai?.reviewer ??
      (async () => ({ allow: saidSo, reason: saidSo ? 'asked for' : 'not asked for' })),
    streams: o.ai?.streams(workerDb) ?? (() => scriptedModel),
    onError: (e) => errors.push(e),
  });

  const headersOf = (userId: string, o: { key?: string; client?: LoginClient; over?: number }) => ({
    authorization: `Bearer ${signAccessToken(accounts, userId, Date.now(), o.client)}`,
    ...(o.key ? { [ACTION_KEY_HEADER]: o.key } : {}),
    // 看过第几版以后，仍然要「改成我写的」
    ...(o.over === undefined ? {} : { [OVER_REV_HEADER]: String(o.over) }),
  });
  async function call(
    s: Space,
    userId: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    o: { body?: object; key?: string; client?: LoginClient; over?: number } = {},
  ) {
    const res = await app.inject({
      method,
      url: url.startsWith('/v1/') ? url : `/v1/workspaces/${s.workspaceId}${url}`,
      payload: o.body,
      headers: headersOf(userId, o),
    });
    return { status: res.statusCode, body: res.body ? (res.json() as unknown) : null };
  }

  async function until<T>(what: string, get: () => Promise<T | undefined | false | null>) {
    for (const end = Date.now() + 20_000; ; await wait(20)) {
      const x = await get();
      if (x) return x;
      if (Date.now() > end)
        throw new Error(`${what}: timed out; errors: ${errors.map(String).join()}`);
    }
  }

  // ---------- 演示空间 ----------

  let spaces = 0;
  /**
   * `ready`：东西都到了这个操作能做的那一步；不写就是单子都在等审核。`own`：不用例子里的单子，用这几张；其中 `at` 那几张
   * 到了 `at.of` 能做的那一步
   */
  async function demoSpace(
    ready?: Action,
    own?: DemoItems,
    at?: { of: string; items: readonly string[] },
  ): Promise<DemoSpace> {
    const slug = `demospace${++spaces}x`;
    const base = await seedSpace(db, slug);
    await su.query("update projects set name = '商城' where id = $1", [base.projectId]);
    const settings = !!ready && !onItem(ready);
    const { repoId, targetId } = await withWorkspaceTx(db, base, async (tx, ctx) => {
      const r = await insertRow(tx, ctx, repos, {
        sourceType: 'local',
        path: 'demo/web',
        cloneUrl: 'file:///nowhere/web.git',
        defaultBranch: 'main',
      });
      const target = await insertRow(tx, ctx, repoTargets, {
        projectId: base.projectId,
        repoId: r.id,
        testBranch: 'test',
        probeState: 'done',
        autoDetectedMeta: {
          default_branch: 'main',
          package_manager: 'pnpm',
          build_command: 'pnpm build',
          test_command: 'pnpm vitest run',
          typecheck_command: null,
          dist_dir: 'dist',
          verify_strategy: 'browser_dist_replace',
          asset_url_patterns: [],
        },
      });
      return { repoId: r.id, targetId: target.id };
    });
    const items = new Map<string, string>();
    const stage = STAGES[ready?.id ?? at?.of ?? ''];
    accounts.smtpEnabled = !stage?.no_mail;
    // 发布的操作从审核通过了的单子开始
    const from = stage?.from ?? (own && at?.of.startsWith('release.') ? 'approved' : undefined);
    const stateOf = (no: string) => (own && !at?.items.includes(no) ? own[no]!.state : from);
    // 新单子的编号从 1 往上排，先建编号大的才不会撞上
    const nos = (own ? Object.keys(own) : itemsSaid(ready)).sort(
      (a, b) => Number(b.slice(2)) - Number(a.slice(2)),
    );
    for (const no of nos) items.set(no, await deliveredItem(base, no, own?.[no], stateOf(no)));
    // 说话时新建的从 100 往上排，和这几张不会撞上
    await su.query('update workspace_counters set next_val = 100 where workspace_id = $1', [
      base.workspaceId,
    ]);
    const [viewer, outsider] = [
      await member(base.workspaceId, `${slug}-viewer`, base.projectId),
      await member(base.workspaceId, `${slug}-outsider`, null),
    ];
    const picked = new Map<string, string>([['demo/web', repoId]]);
    const approved = own ? new Map([...items].filter(([no]) => stateOf(no) === 'approved')) : items;
    if (own || settings || ready?.id.startsWith('release.'))
      await readyToTest(base, { repoId, targetId, items: approved, picked });
    if (own || settings) await settledProject(db, su, sources, base, picked);
    if (stage?.log_service) {
      logs ??= await demoLogs();
      await withLogs(db, su, sources, base, picked, logs.url);
    }
    if (stage?.plugin_services) {
      services ??= await pluginServices();
      picked.set('服务地址', services.service).set('市场地址', services.market);
    }
    if (stage?.ready)
      await stage.ready({
        s: base,
        slug,
        db,
        su,
        items: at ? new Map([...items].filter(([no]) => at.items.includes(no))) : items,
        picked,
        person: async (name) => picked.get(name) ?? named(base, name),
        async press(id, args) {
          const s = { ...base, slug, viewer, outsider, items, picked, hadRuns: 0 };
          const r = await page(
            s,
            s.userId,
            ACTIONS.find((x) => x.id === id)!,
            args,
          );
          if (r.status >= 300) throw new Error(`${id}: ${JSON.stringify(r.body)}`);
          pages.clear();
        },
        async send<T>(method: Parameters<typeof call>[2], url: string, body?: object, as?: string) {
          const r = await call(base, as ?? base.userId, method, url, { ...(body && { body }) });
          if (r.status >= 300) throw new Error(`${url}: ${JSON.stringify(r.body)}`);
          return r.body as T;
        },
      });
    await putButtons(base);
    // 自带的技能第一次用到才放进空间，先放好，不算在操作改的数据里
    await withWorkspaceTx(db, base, ensureBuiltinSkills);
    // 主对话第一次打开才建，先都建好，不算在操作改的数据里
    for (const userId of [base.userId, viewer, outsider])
      await ensureMain(db, { userId, workspaceId: base.workspaceId });
    const { rowCount } = await su.query('select 1 from action_runs where workspace_id = $1', [
      base.workspaceId,
    ]);
    return { ...base, slug, viewer, outsider, items, picked, hadRuns: rowCount ?? 0 };
  }

  /** 能看单子、例子里叫得出名字的人 */
  async function named(s: Space, name: string) {
    const { rows } = await su.query<{ id: string }>(
      'insert into users (email, display_name) values ($1, $2) returning id',
      [`tester-${s.workspaceId}@test.local`, name],
    );
    const id = rows[0]!.id;
    await su.query('insert into workspace_members (workspace_id, user_id) values ($1, $2)', [
      s.workspaceId,
      id,
    ]);
    await su.query(
      `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
       values ($1, $2, 'core:tickets:view', 'project', $3)`,
      [s.workspaceId, id, s.projectId],
    );
    return id;
  }

  /** 单子都审核通过了，还没发；有两个测试环境、能发布的设置和一位测试 */
  async function readyToTest(
    s: Space,
    o: {
      repoId: string;
      targetId: string;
      items: Map<string, string>;
      picked: Map<string, string>;
    },
  ) {
    o.picked.set('王敏', await named(s, '王敏'));
    await withWorkspaceTx(db, s, async (tx, ctx) => {
      for (const [i, [envCode, name, envTier]] of (
        [
          ['test', '测试环境', 'test_gate'],
          ['pre', '预发环境', 'test_gate'],
          ['prod', '正式环境', 'production'],
        ] as const
      ).entries()) {
        const e = await insertRow(tx, ctx, environments, {
          projectId: s.projectId,
          envCode,
          name,
          envTier,
          entryUrl: `http://${envCode}.test/`,
          sortOrder: i,
        });
        o.picked.set(name.replace('环境', ''), e.id);
      }
      const c = await insertRow(tx, ctx, connectors, {
        name: '命令发布',
        pluginId: KERNEL_COMMAND,
        category: 'release',
      });
      await insertRow(tx, ctx, releaseConfigs, {
        projectId: s.projectId,
        repoTargetId: o.targetId,
        providerConnectorId: c.id,
        targetRef: {},
      });
    });
    for (const [no, id] of o.items) {
      const roundId = await pushed(s, id, no, o.repoId);
      await su.query("update tickets set status = 'approved' where id = $1", [id]);
      await withWorkspaceTx(db, s, (tx, ctx) =>
        insertRow(tx, ctx, reviews, {
          projectId: s.projectId,
          roundId,
          deliveryDigest: 'digest-1',
          reviewRev: 0,
          result: 'approved',
          reviewerId: s.userId,
        }),
      );
    }
  }

  /** 装上一个插件，它的功能都给 AI 用：只看的直接用，会改东西的先问；它的权限空间的主人都有，别人没有 */
  async function installPlugin(s: DemoSpace, { id, permissions, contributes }: Pluggable) {
    const tools = Object.fromEntries(
      contributes.capabilities.map((c) => [c.name, c.read_only ? 'direct' : 'ask']),
    );
    for (const [method, url, body] of [
      ['POST', 'install', { host_scopes: [] }],
      ['PUT', 'ai-tools', { tools }],
    ] as const) {
      const r = await call(s, s.userId, method, `/modules/${id}/${url}`, { body });
      if (r.status >= 300) throw new Error(`${id} ${url}: ${JSON.stringify(r.body)}`);
    }
    for (const { action } of permissions ?? [])
      for (const [type, at] of [
        ['workspace', null],
        ['project', s.projectId],
      ])
        await su.query(
          `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
           values ($1, $2, $3, $4, $5)`,
          [s.workspaceId, s.userId, `ext:${id}:${action}`, type, at],
        );
  }
  const installVisits = (s: DemoSpace) => installPlugin(s, VISITS_MANIFEST);

  /** 团队界面上给每个例子摆一个按钮 */
  const buttonOf = (a: Action, args: Args) =>
    `${a.id}:${a.examples.findIndex((e) => e.args === args)}`;
  async function putButtons(s: Space) {
    const buttons = Object.fromEntries(
      ACTIONS.filter(onCards).flatMap((a) =>
        a.examples.map((e) => [
          buttonOf(a, e.args),
          { type: 'button', props: { label: a.id, tool: a.at_hand, args: e.args } },
        ]),
      ),
    );
    const spec: UiSpec = {
      root: 'p',
      elements: {
        p: { type: 'page', props: {}, children: ['c'] },
        c: { type: 'card', props: {}, children: Object.keys(buttons) },
        ...buttons,
      },
    };
    await su.query(
      `with l as (insert into ui_layouts (workspace_id, slot, current_version_no)
                  values ($1, 'board', 1) returning id)
       insert into ui_layout_versions (workspace_id, layout_id, version_no, spec, spec_format, origin, created_by)
       select $1, id, 1, $3, 1, 'editor', $2 from l`,
      [s.workspaceId, s.userId, spec],
    );
  }

  /** 例子说到的单子；不写操作就是每个操作的 */
  const itemsSaid = (a?: Action) => [
    ...new Set(
      (a ? [a] : ACTIONS).flatMap((x) =>
        [...JSON.stringify(x.examples.map((e) => e.args)).matchAll(/"(M-\d+)"/g)].map((m) => m[1]!),
      ),
    ),
  ];

  /** 只能看的人：给了项目的看得见它的单子，没给的只看得见空间 */
  async function member(ws: string, slug: string, projectId: string | null) {
    const { rows } = await su.query<{ id: string }>(
      'insert into users (email, display_name) values ($1, $2) returning id',
      [`${slug}@test.local`, slug],
    );
    const id = rows[0]!.id;
    await su.query('insert into workspace_members (workspace_id, user_id) values ($1, $2)', [
      ws,
      id,
    ]);
    for (const at of [null, projectId].filter((x, i) => !i || x))
      await su.query(
        `insert into role_bindings (workspace_id, user_id, permission_key, scope_type, scope_id)
         values ($1, $2, 'core:tickets:view', $3, $4)`,
        [ws, id, at ? 'project' : 'workspace', at],
      );
    return id;
  }

  /** AI 修完、等人审核的一张单，空间的主人是修复人 */
  async function deliveredItem(
    s: Space,
    no: string,
    own?: DemoItem,
    state: DemoItem['state'] = 'in_review',
  ) {
    const { title, body } = own ?? { title: `示例 ${no}`, body: '点了没反应' };
    const { id } = await newTicket(db, s, { title, body });
    await su.query('update tickets set seq_no = $2 where id = $1', [
      id,
      Number(no.replace(/\D/g, '')),
    ]);
    if (state !== 'new') await delivered(id, no);
    await su.query(
      `insert into ticket_assignees (workspace_id, project_id, ticket_id, user_id)
       values ($1, $2, $3, $4) on conflict do nothing`,
      [s.workspaceId, s.projectId, id, s.userId],
    );
    if (state === 'fixing')
      await su.query(
        `with t as (update tickets set status = 'fixing' where id = $1)
         update rounds set status = 'fixing', delivery_digest = null, delivery_payload = null
          where ticket_id = $1`,
        [id],
      );
    return id;
  }

  /** AI 修好交上来了，等人审核 */
  const delivered = (id: string, no: string) =>
    su.query(
      `with t as (update tickets set status = 'in_review' where id = $1)
       update rounds set status = 'delivered', queue_reason = null, delivery_digest = 'digest-1',
              delivery_payload = $2 where ticket_id = $1`,
      [id, delivery(`fix/main/${no}`)],
    );
  /** 这一轮改的代码推上去了 */
  const pushed = async (s: Space, id: string, no: string, repoId: string) => {
    const { rows } = await su.query<{ id: string }>('select id from rounds where ticket_id = $1', [
      id,
    ]);
    const roundId = rows[0]!.id;
    await withWorkspaceTx(db, s, (tx, ctx) =>
      insertRow(tx, ctx, roundRepoSlices, {
        projectId: s.projectId,
        roundId,
        repoId,
        branch: `fix/main/${no}`,
        startSha: 'b'.repeat(40),
        headSha: 'a'.repeat(40),
      }),
    );
    return roundId;
  };

  // ---------- 改了哪些数据 ----------

  const { rows: tables } = await su.query<{ name: string }>(
    `select c.relname as name from pg_class c
       join pg_attribute a on a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition
      order by 1`,
  );
  const watched = tables.map((x) => x.name).filter((x) => !TALK.test(x));

  type Rows = Map<string, Set<string>>;
  /** 这个空间，和它的主人后来加入、新建的；准备时说好的那一个从一开始就看着 */
  const spacesOf = async (s: DemoSpace) =>
    (
      await su.query<{ id: string }>(
        `select workspace_id as id from workspace_members where user_id = $1
         union select id from workspaces where id = any($2)`,
        [s.userId, [s.workspaceId, s.picked.get('别的空间') ?? null]],
      )
    ).rows.map((x) => x.id);
  async function rowsOf(s: DemoSpace): Promise<Rows> {
    const { rows } = await su.query<{ t: string; r: Record<string, unknown> }>(
      watched
        .map(
          (x) => `select '${x}' as t, to_jsonb(x) as r from "${x}" x where workspace_id = any($1)`,
        )
        .concat(`select 'users', to_jsonb(x) - 'last_login_at' from users x where id = $2`)
        .join(' union all '),
      [await spacesOf(s), s.userId],
    );
    const out: Rows = new Map([...watched, 'users'].map((x) => [x, new Set()]));
    for (const { t: table, r } of rows) out.get(table)!.add(JSON.stringify(r));
    return out;
  }

  /** 换掉每个空间、每次都不一样的值，两个空间才比得起来 */
  function plain(s: DemoSpace, table: string, row: string): string {
    const r = JSON.parse(row) as Record<string, unknown>;
    for (const k of WHERE_FROM[table] ?? []) delete r[k];
    // 记下整行的操作记录里，同样只说明从哪来的几项
    if (table === 'events')
      for (const row of [r.before_snapshot, r.after_snapshot] as (Record<string, unknown> | null)[])
        for (const k of WHERE_FROM[String(r.entity_type)] ?? []) delete row?.[k];
    const known = new Map<string, string>([
      [s.workspaceId, '<空间>'],
      [s.projectId, '<项目>'],
      [s.userId, '<本人>'],
      ...[...s.items, ...s.picked].map(([no, id]) => [id, `<${no}>`] as [string, string]),
    ]);
    return (
      JSON.stringify(r)
        .replace(UUID, (id) => known.get(id.toLowerCase()) ?? '<编号>')
        .replaceAll(s.slug, '<空间>')
        .replace(/\bown-[0-9a-f]{8}\b/g, '<插件>')
        // 任务分支用任务编号的前 8 位起名
        .replace(/\bfix\/ai-[0-9a-f]{8}\b/g, '<任务分支>')
        .replace(/"custom_[0-9a-f]{8}"/g, '"<角色>"')
        .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d[^"\\]*/g, '<时间>')
        // 操作记录的名字只写到分钟，两次做可能跨过一分钟
        .replace(/· \d{4}-\d\d-\d\d \d\d:\d\d/g, '· <时间>')
        .replace(/\b[0-9a-f]{64}\b/g, '<摘要>')
        .replace(/"password_hash":"[^"]+"/g, '"password_hash":"<密码>"')
    );
  }

  /** 做一件事，看它改了哪些数据 */
  async function watching(s: DemoSpace, act: () => Promise<string | null>): Promise<Outcome> {
    const before = await rowsOf(s);
    const refused = await act();
    const after = await rowsOf(s);
    const changes: Changes = {};
    for (const x of [...watched, 'users']) {
      const only = (a: Set<string>, b: Set<string>) =>
        [...a]
          .filter((r) => !b.has(r))
          .map((r) => plain(s, x, r))
          .sort();
      const [gone, came] = [before.get(x)!, after.get(x)!];
      const d = { before: only(gone, came), after: only(came, gone) };
      if (d.before.length || d.after.length) changes[x] = d;
    }
    return { refused, changes };
  }

  // ---------- 三处各怎么做 ----------

  const refusal = (r: { status: number; body: unknown }) =>
    r.status < 300 ? null : (r.body as ApiError).code;

  /** 工单页、设置页这些页面自己的按钮 */
  const pages = new Map<string, Promise<Press | null>>();
  function buttonOn(s: DemoSpace, a: Action, args: Args): Promise<Press | null> {
    const which = [s.workspaceId, a.id, JSON.stringify(args)].join();
    // 页面是空间的主人打开的；点几次都是同一个页面，看到的是同一份
    if (!pages.has(which))
      pages.set(
        which,
        STAGES[a.id]!.press({
          s,
          args,
          picked: s.picked,
          id: (name) => (s.items.get(String(name)) ?? s.picked.get(String(name)))!,
          async get<T>(url: string) {
            const seen = await call(s, s.userId, 'GET', url);
            if (seen.status !== 200)
              throw new Error(`no page to press on: ${JSON.stringify(seen.body)}`);
            return seen.body as T;
          },
        }),
      );
    return pages.get(which)!;
  }
  async function page(
    s: DemoSpace,
    userId: string,
    a: Action,
    args: Args,
    o: { key?: string; client?: LoginClient } = {},
  ) {
    const b = await buttonOn(s, a, args);
    if (!b) throw new Error(`${a.id}: no button for ${JSON.stringify(args)}`);
    // 接口和操作的对照表（endpoint-actions.ts）写得对不对，每按一次核对一次
    const endpoint = endpointOf(b.method ?? 'POST', b.url);
    if (!endpoint || !actionsOf(endpoint)?.includes(a.id))
      throw new Error(`${a.id}: endpoint-actions.ts says otherwise for ${endpoint ?? b.url}`);
    if (b.file) {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/workspaces/${s.workspaceId}${b.url}`,
        query: { name: b.file.name },
        payload: b.file.bytes,
        headers: { ...headersOf(userId, o), 'content-type': 'image/png' },
      });
      return { status: res.statusCode, body: res.json() as unknown };
    }
    return call(s, userId, b.method ?? 'POST', b.url, {
      key: crypto.randomUUID(),
      ...o,
      body: b.body,
    });
  }

  /** 摆在团队界面上的按钮：点的时候只说点的是哪一个 */
  async function card(
    s: DemoSpace,
    userId: string,
    a: Action,
    args: Args,
    o: { key?: string; client?: LoginClient } = {},
  ) {
    const layout = { slot: 'board', version_no: 1, element: buttonOf(a, args) };
    const r = await call(s, userId, 'POST', '/card-press', {
      ...o,
      body: { ref: { kind: 'card_action', layout } },
    });
    if (r.status < 300 && (r.body as CardPressResult).outcome !== 'done')
      throw new Error(`${a.id}: the button was not pressed: ${JSON.stringify(r.body)}`);
    return r;
  }

  const toolCall = (a: Action, args: Args, as: Talk = waysToTalk(a)[0]!) =>
    as === 'at_hand'
      ? { name: a.at_hand!, args: args as never }
      : { name: DO_ACTION, args: { action: a.id, arguments: args } as never };

  /** 这件事在哪段对话里说：全局 AI 做不了的去项目里说；看不到那个项目的人自己开一个话题说 */
  async function talkIn(s: Space, userId: string, a?: Action, inProject = false): Promise<string> {
    const who = { userId, workspaceId: s.workspaceId };
    const all = (await listAiSessions(db, who)).items;
    if (!inProject && (!a || globalMay(a))) return all.find((x) => x.kind === 'main')!.id;
    return openProjectSession(db, who, s.projectId).then(
      (x) => x.id,
      async () =>
        (all.find((x) => x.kind === 'topic' && !x.by_key) ?? (await createAiTopic(db, who, {}))).id,
    );
  }

  /**
   * 和 AI 同事说一句：假模型照剧本调工具。先确认的操作都出确认卡，点同意才做。`unasked`：审查认为人没说过要做，
   * 不用先确认的也一样先出卡。`inProject`：全局 AI 能做的也去项目里说，几件事就在同一段对话里
   */
  let said = 0;
  async function talk(
    s: DemoSpace,
    userId: string,
    a: Action,
    args: Args,
    o: {
      client?: LoginClient;
      as?: Talk;
      inProject?: boolean;
      unasked?: { card(said: ActionCard): Promise<unknown>; by: LoginClient };
    } = {},
  ) {
    const who = { userId, workspaceId: s.workspaceId };
    const main = { id: await talkIn(s, userId, a, o.inProject) };
    const script: Script = { calls: [[toolCall(a, args, o.as)]] };
    const text = JSON.stringify(script);
    saidSo = !o.unasked;
    const had = (await readAiSession(db, who, main.id, {})).items.at(-1)?.id ?? 0;
    const heard = asked.length;
    const sent = await call(s, userId, 'POST', '/ai/commands', {
      client: o.client,
      body: {
        type: 'send',
        mode: 'auto',
        session_id: main.id,
        text,
        client_msg_id: `say-${++said}`,
      },
    });
    if (sent.status >= 300) throw new Error(`the words were not taken: ${JSON.stringify(sent)}`);
    const answered = (d: AiSessionDetail) =>
      !d.turn && d.items.some((x) => x.id > had && x.kind === 'assistant' && x.text);
    const first = await until(`${a.id} by talking`, async () => {
      const d = await readAiSession(db, who, main.id, {});
      return d.turn?.state === 'waiting'
        ? { card: d.approvals[0]! }
        : answered(d) && { card: null };
    });
    const asks = a.level === 'confirm' || (!!o.unasked && !a.unsaid && !a.looks);
    if (first.card && !asks) throw new Error('asked though the person said it');
    if (first.card) {
      const c = first.card;
      await o.unasked?.card({ text: c.description, fields: c.fields });
      const yes = () =>
        decideAiCard(db, who, c.id, { decision: 'approved' }, o.unasked?.by ?? 'pc', waker);
      // 连点两下
      await Promise.all([yes(), yes()]);
      await until('the turn', async () => answered(await readAiSession(db, who, main.id, {})));
    }
    return refusedBy(a, heard, !!first.card, asks);
  }

  /** 从告诉模型的结果里看做成了没有，没做成是为什么；`heard`：说话之前模型被问过几次 */
  function refusedBy(a: Action, heard: number, carded: boolean, asks = a.level === 'confirm') {
    const told = asked
      .slice(heard)
      .at(-1)
      ?.messages.findLast((m) => m.startsWith('toolResult: '));
    if (!told) throw new Error(`${a.id}: the tool was not called`);
    // 出卡前就拒绝的，外面多一层「没执行」
    const no = /^toolResult: (?:<harness>\n.*blocked: )?Not done: ([a-z0-9_.]+)\./.exec(told)?.[1];
    if (told.includes('set the AI to look only')) return 'ai.read_only';
    if (told.includes('turned this one action off')) return 'ai.action_off';
    const did = `${a.level === 'person' ? 'Form ready' : 'Done'}: ${a.id} `;
    if (!no && !told.includes(did)) throw new Error(`${a.id}: ${told}`);
    if (!no && asks && !carded) throw new Error('did not ask first');
    return no ?? null;
  }

  /** 新建一把登录钥匙；不写就是「我自己用」、能点确认、什么都能做 */
  async function newKey(
    s: DemoSpace,
    userId: string,
    more: Partial<CreateAccessKeyRequest> = {},
  ): Promise<CreatedAccessKey> {
    const body: CreateAccessKeyRequest = {
      name: '示例程序',
      use: 'me',
      allowed: null,
      can_confirm: !more.use || more.use === 'me',
      expires_in_days: 30,
      per_minute: 60,
      per_day: 5000,
      ...more,
    };
    const r = await call(s, userId, 'POST', '/access-keys', { body });
    if (r.status !== 201) throw new Error(`no key: ${JSON.stringify(r.body)}`);
    return r.body as CreatedAccessKey;
  }

  const wordsOf = (a: Action, args: Args, as?: Talk) =>
    JSON.stringify({ calls: [[toolCall(a, args, as)]] } satisfies Script);

  /** 拿钥匙说的做不了这件（docs/10 §17.16 第 9 条）时，手边也没有那个工具：照「找到了再做」说 */
  const sdkWay = (a: Action): Talk | undefined => (globalMay(a) ? undefined : 'found');

  /** 别的程序拿着钥匙，经 SDK 说同一句话；要确认的由它点同意（连点两下） */
  async function sdk(key: string, a: Action, args: Args, o: { as?: Talk } & SayOptions = {}) {
    saidSo = true;
    const heard = asked.length;
    const cc = connect({ url, key });
    const events: TurnEvent[] = [];
    for await (const e of await cc.say(wordsOf(a, args, o.as ?? sdkWay(a)), o)) {
      events.push(e);
      if (e.type === 'confirm') await Promise.all([e.approve(), e.approve()]);
    }
    const carded = events.some((e) => e.type === 'confirm');
    return { refused: refusedBy(a, heard, carded), events };
  }

  /** 不经过模型，以这个人的身份在他说这件事的对话里跑一个工具 */
  const runTool = async (
    s: Space,
    userId: string,
    name: string,
    args: object,
    key: string,
    source: CallSource = {},
    said?: string,
    a?: Action,
  ) =>
    tools
      .find((x) => x.name === name)!
      .run(args, {
        sessionId: await talkIn(s, userId, a),
        userId,
        workspaceId: s.workspaceId,
        idempotencyKey: key,
        outlet: { durableSessionId: crypto.randomUUID(), token: 1, callKey: '1' },
        signal: new AbortController().signal,
        source,
        ...(said === undefined ? {} : { said }),
      });

  /** 对话里「差一步，你来填」的卡，按先后排 */
  async function forms(s: DemoSpace, userId = s.userId) {
    const who = { userId, workspaceId: s.workspaceId };
    const talks = (await listAiSessions(db, who)).items.filter(
      (x) => x.kind !== 'task' && !x.by_key,
    );
    const read = await Promise.all(talks.map((x) => readAiSession(db, who, x.id, {})));
    return read.flatMap((d) => d.items.flatMap((x) => x.form ?? []));
  }

  /** 不管 AI 那边的工具，直接以 AI 的身份去做；`from` 写 pc_ui 就是人自己在页面上点的 */
  const asAi = (s: DemoSpace, a: Action, args: Args, from: 'ai' | 'pc_ui' = 'ai') =>
    runAction(deps, { userId: s.userId, ws: s.workspaceId }, a, args, {
      key: crypto.randomUUID(),
      clientSource: from,
    }).then(
      () => null,
      (e: { code?: string }) => e.code ?? String(e),
    );

  /** 确认卡上写的 */
  const cardFor = (s: Space, a: Action, args: Args) =>
    cardOf(deps, { userId: s.userId, ws: s.workspaceId }, a, args);

  /** 工作进程崩了重跑同一次调用：编号不变。`card`：人点过同意的那张卡 */
  function rerun(
    s: DemoSpace,
    a: Action,
    args: Args,
    key: string,
    as: Talk,
    card: ActionCard | null,
  ) {
    const c = toolCall(a, args, as);
    return runTool(
      s,
      s.userId,
      c.name,
      c.args,
      key,
      {
        said: { at: null, entryId: 1, via: 'pc' },
        ...(card ? { confirmed: { by: s.userId, via: 'pc', card } } : {}),
      },
      wordsOf(a, args, as),
      a,
    );
  }

  /** 「AI 只能看、不能改」开着还是关着；直接改库，不算做过一次操作 */
  async function lookOnly(s: DemoSpace, on: boolean) {
    const guard = JSON.stringify({ read_only: on });
    const { rowCount } = await su.query(
      `update ai_settings set guard = coalesce(guard, '{}') || $2::jsonb where workspace_id = $1`,
      [s.workspaceId, guard],
    );
    if (!rowCount)
      await su.query('insert into ai_settings (workspace_id, guard) values ($1, $2)', [
        s.workspaceId,
        guard,
      ]);
  }

  /** 拿一句话去找，找到的按先后排 */
  async function find(s: Space, userId: string, text: string): Promise<string[]> {
    const r = await runTool(s, userId, 'find_action', { text }, crypto.randomUUID());
    return [...r.text.matchAll(/"action":"([^"]+)"/g)].map((m) => m[1]!);
  }

  /** 撤回做过的一次；没撤成的给出原因 */
  const undo = (s: Space, userId: string, runId: string, from: 'pc_ui' | 'ai' = 'pc_ui') =>
    runAction(
      deps,
      { userId, ws: s.workspaceId },
      undoAll,
      { runs: [runId] },
      {
        key: crypto.randomUUID(),
        clientSource: from,
        ...(from === 'ai'
          ? { confirmed: { by: userId, via: 'pc', card: { text: '', fields: [] } } }
          : {}),
      },
    ).then(
      ({ result }) => (result.left as { code: string }[])[0]?.code ?? null,
      (e: { code?: string }) => {
        if (!e.code) throw e;
        return e.code;
      },
    );

  /** 这个操作改的东西现在是什么样，撤回以后要和做之前一样；不另外写就是各项设置：没删掉的，不看改过几次、什么时候改的 */
  async function nowOf(s: Space, a: Action) {
    const { rows } = await su.query<{ row: object }>(
      STAGES[a.id]!.now ??
        SETTINGS.map(
          (x) =>
            `select '${x}' as t, to_jsonb(x) - '{rev,updated_at}'::text[] as row from ${x} x
            where workspace_id = $1 and deleted_at is null`,
        ).join(' union all ') + ' order by t, row',
      [s.workspaceId],
    );
    return rows;
  }

  /** 这个空间里做过的操作，连同它留下的操作记录写的是从哪来 */
  const runs = async (s: DemoSpace) =>
    (
      await su.query<{
        id: string;
        action: string;
        client_source: string;
        said_via: string | null;
        words: boolean;
        confirmed: boolean;
        confirmed_via: string | null;
        key_name: string | null;
        logged: string[] | null;
        took_ms: number;
      }>(
        `select r.id, r.action, r.client_source, r.said_via, r.entry_id is not null as words,
                r.confirmed_by is not null as confirmed, r.confirmed_via, r.took_ms,
                r.access_key ->> 'name' as key_name,
                (select array_agg(distinct e.client_source) from events e where e.request_id = r.id::text) as logged
           from action_runs r where r.workspace_id = $1 order by r.created_at`,
        [s.workspaceId],
      )
    ).rows.slice(s.hadRuns);

  return {
    db,
    /** 顶替修单的 AI：改好、推上去、交上来 */
    async fixed(s: DemoSpace, id: string, no: string) {
      await pushed(s, id, no, s.picked.get('demo/web')!);
      await delivered(id, no);
    },
    waker,
    su,
    errors,
    url,
    newKey,
    wordsOf,
    sdk,
    until,
    demoSpace,
    watching,
    page,
    card,
    talk,
    talkIn,
    rerun,
    cardFor,
    forms,
    asAi,
    lookOnly,
    undo,
    nowOf,
    find,
    installPlugin,
    installVisits,
    waysToTalk,
    refusal,
    call,
    runs,
    /** 说这个例子的时候给的参数：写不死的几项现在补上 */
    argsOf(s: DemoSpace, a: Action, e: Example): Args {
      const more = STAGES[a.id]!.more?.(s.picked);
      // 没有要补的给原来那一份：卡上的按钮是照它认的
      return more ? { ...(e.args as Args), ...more } : (e.args as Args);
    },
    /** 看得见单子的人就能做，还是要有权限 */
    anyone: (a: Action) => !!STAGES[a.id]!.anyone,
    own: (a: Action) => !!STAGES[a.id]!.own,
    unlogged: (a: Action) => !!STAGES[a.id]!.unlogged || !!STAGES[a.id]!.asks,
    asks: (a: Action) => !!STAGES[a.id]!.asks,
    held: (a: Action) => !!STAGES[a.id]!.held,
    once: (a: Action) => STAGES[a.id]!.once,
    /** 这个操作在页面上有哪几种按钮 */
    waysToPress: (a: Action) =>
      [
        ...(STAGES[a.id]!.no_button ? [] : [{ name: '页面上的按钮', press: page }]),
        ...(onCards(a) ? [{ name: '卡上的按钮', press: card }] : []),
      ] as const,
    /** 页面上有没有和这个例子对应的按钮 */
    anywhere: async (s: DemoSpace, a: Action, args: Args) =>
      !!(await buttonOn(s, a, args))?.url.startsWith('/v1/'),
    onPage: async (s: DemoSpace, a: Action, args: Args) => !!(await buttonOn(s, a, args)),
    async stop() {
      await worker.stop(1000);
      await stopPlugins();
      await logs?.close();
      await services?.close();
      await notes.close();
      await app.close();
      await workerDb.close();
      await db.close();
      await su.end();
      await t.drop();
    },
  };
}
export type ActionBench = Awaited<ReturnType<typeof actionBench>>;

/** 在对话里做的只多出：出过确认卡的「等你确认」那条通知；记下是哪段对话提的，好回来说（10 §17.13 第 7 条） */
export const besidesCard = (more: string[]) =>
  more.filter((x) => !/^- .*("ai_card"|"table_name":"notifications")|^- ai_opened_items /.test(x));

/** 两次改的数据哪里不一样；一样就是空的 */
export function differences(a: Changes, b: Changes): string[] {
  const out: string[] = [];
  const only = (x: string[], y: string[]) => {
    const rest = [...y];
    return x.filter((r) => {
      const at = rest.indexOf(r);
      if (at >= 0) rest.splice(at, 1);
      return at < 0;
    });
  };
  for (const table of new Set([...Object.keys(a), ...Object.keys(b)]))
    for (const side of ['before', 'after'] as const) {
      const [x, y] = [a[table]?.[side] ?? [], b[table]?.[side] ?? []];
      out.push(
        ...only(x, y).map((r) => `- ${table} ${side} ${r}`),
        ...only(y, x).map((r) => `+ ${table} ${side} ${r}`),
      );
    }
  return out;
}
