// 演示空间里的两个平台，都在内存里：一个提单的，一个放代码的。应答写死，两次问到的一样。
import {
  KERNEL_GIT,
  type CodeSourceConnector,
  type RemoteRepo,
  type SourceFieldDef,
  type TicketSourceConnector,
  type VerifyResult,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { kernelConnectors } from '../../src/service/plugins.ts';

/** 每次连平台时用的地址和令牌 */
export const dialed: { address: unknown; token: unknown }[] = [];
const verify = async (
  config: Record<string, unknown>,
  credential: Record<string, unknown>,
): Promise<VerifyResult> => {
  dialed.push({ address: config.base_url, token: credential.token });
  const ok = !String(config.base_url).includes('down');
  return {
    ok,
    latency_ms: 1,
    identity: ok ? '@bot' : null,
    scopes: [],
    has_merge_perm: false,
    visible_repo_count: 1,
    ...(ok ? {} : { error_raw: '503' }),
  };
};
const forms = {
  configSchema: Type.Object({
    base_url: Type.String({ title: '地址' }),
    label: Type.Optional(Type.String({ title: '标签' })),
  }),
  authSchema: Type.Object({ token: Type.String() }),
  personalAuthSchema: Type.Object({ token: Type.String() }),
};

export const DEMO_FIELDS: SourceFieldDef[] = [
  {
    key: 'f-module',
    name: '所属模块',
    type_label: '单选',
    options: [
      { id: 'm1', text: '支付' },
      { id: 'm2', text: '订单' },
    ],
  },
  {
    key: 'f-level',
    name: '客户等级',
    type_label: '单选',
    options: [
      { id: 'l1', text: 'VIP' },
      { id: 'l2', text: '普通' },
    ],
  },
];

const tickets: TicketSourceConnector = {
  manifest: {
    id: 'demo-tickets',
    name: 'Demo tickets',
    category: 'ticket_source',
    ...forms,
    triggerSchema: Type.Object({
      tag: Type.Optional(Type.String()),
      state: Type.Optional(Type.String()),
    }),
  },
  verify,
  listRemoteProjects: async () => [],
  queryText: (c) => `tag = ${String(c.tag ?? '*')}`,
  fields: async () => structuredClone(DEMO_FIELDS),
  collect: async (_config, _credential, q) => {
    const matched = q.conditions.map((c) => c.id);
    const none = q.conditions.every((c) => c.condition.tag === 'nothing');
    return {
      items: none
        ? []
        : [
            {
              external_id: 'x-1',
              key: 'DEMO-1',
              url: 'http://tickets.test/DEMO-1',
              title: '导出的表格是空的',
              delivery_key: 'x-1',
              entered_at: '2026-01-01T00:00:00.000Z',
              still_in_target: true,
              priority_raw: null,
              env_raw: null,
              fixers: [],
              testers: [],
              snapshot: { title: '导出的表格是空的', description: '', steps: null },
              matched,
              fields: [{ key: 'f-level', name: '客户等级', values: [{ id: 'l1', text: 'VIP' }] }],
            },
          ],
      total: none ? 0 : 1,
    } as unknown as Awaited<ReturnType<TicketSourceConnector['collect']>>;
  },
};

const at = (path: string, url: string): RemoteRepo => ({
  remote_id: path,
  path,
  name: path.split('/').pop()!,
  description: null,
  default_branch: 'main',
  clone_url: url,
  web_url: null,
});
const PATHS = ['web/pay', 'web/order', 'web/user'];
/** 平台上的仓库里都是这一份 package.json */
const reads = {
  listBranches: async () => ({
    items: ['main', 'dev'].map((name) => ({ name, default: name === 'main', protected: false })),
    has_more: false,
  }),
  readFile: async (_c: unknown, _k: unknown, _id: string, file: string) =>
    file === 'package.json'
      ? JSON.stringify({
          name: 'demo',
          packageManager: 'pnpm@9.0.0',
          scripts: { build: 'vite build', test: 'vitest run' },
          devDependencies: { vite: '^6.0.0', vitest: '^3.0.0' },
        })
      : null,
};
/** 代码平台上的技能文件 */
const FILES: Record<string, string> = {
  'team/rules.md': '# 团队规范\n1. 先写测试。\n2. 改动里不留多余的文件。\n密码: hunter2\n',
  'team/release.md': '# 发版做法\n先在测试环境走一遍。\n',
  'team/api.md': '# 接口写法\n字段名用下划线。\n',
};
const FILES_AT = 'http://code.test/';
export const skillFile = (url: string) => {
  if (!url.startsWith(FILES_AT)) return null;
  const path = url.slice(FILES_AT.length);
  return { path, text: FILES[path] ?? null };
};

const code = {
  manifest: { id: 'demo-code', name: 'Demo code', category: 'code_source', ...forms },
  listsRepos: true,
  verify,
  listRepos: async (_c: unknown, _k: unknown, q: { search?: string }) => ({
    items: PATHS.filter((x) => x.includes(q.search ?? '')).map((x) =>
      at(x, `http://code.test/${x}.git`),
    ),
    has_more: false,
  }),
  getRepo: async (_c: unknown, _k: unknown, id: string) => at(id, `http://code.test/${id}.git`),
  readLink: async (_c: unknown, _k: unknown, url: string) => skillFile(url),
  ...reads,
} as unknown as CodeSourceConnector;

/** 内置的 Git，不真的联网 */
const git = {
  ...(kernelConnectors().get(KERNEL_GIT) as CodeSourceConnector),
  verify: (c: Record<string, unknown>, k: Record<string, unknown>) =>
    verify({ base_url: c.url }, k),
  getRepo: async (c: Record<string, unknown>) => at(String(c.url), String(c.url)),
  ...reads,
} as unknown as CodeSourceConnector;

export const demoPlatforms = () =>
  new Map([
    ...kernelConnectors(),
    ['demo-tickets', tickets] as const,
    ['demo-code', code] as const,
    [KERNEL_GIT, git] as const,
  ]);
