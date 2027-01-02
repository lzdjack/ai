// 代码仓库：检查读不读得到、重新识别、接进来、改构建命令这些设置、允许改代码、换一个地方读代码。问代码平台的都在
// prepare 里做完；允许改代码和换地方每次都先确认。
import {
  RepoSettings,
  UpdateRepoRequest,
  type CodeSourceCheck,
  type SetCodeSourceRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { repoTargets } from '../../db/schema/index.ts';
import { ApiFailure } from '../../service/errors.ts';
import { inWorkspace } from '../../service/iam-service.ts';
import { tr } from '../../service/i18n.ts';
import { namedIn } from '../../service/named.ts';
import {
  codeServices,
  saveCodePlace,
  sourceNow,
  type CodePlace,
} from '../../service/code-source-service.ts';
import {
  effective,
  need,
  projectsUsing,
  repoRows,
  saveRepoAccess,
  saveRepos,
  saveRepoSettings,
  saveSetup,
  type ProbeResult,
  type RemotePick,
  type Repo,
} from '../../service/source-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import {
  CODE_PLATFORM,
  PROJECT,
  REPO,
  Rev,
  beforeAfter,
  changedNames,
  changes,
  list,
  row,
  said,
  undoOf,
  type Change,
} from './targets.ts';

const closed = { additionalProperties: false };
const RepoRef = said('哪个仓库：它的路径，例如 demo/web');
const same = {
  page: 'project_settings',
  permission: 'core:projects:manage' as const,
  whole_space: true as const,
};

export const checkCode = defineAction({
  ...same,
  id: 'settings.check_code',
  fix: 'none',
  description: '去代码平台上试一次，看这个仓库的代码现在读不读得到、有几个分支。什么都不改。',
  use_when: '人问某个仓库的代码还读不读得到，或者说检查一下代码来源。',
  not_for: '试构建；重新识别构建命令；测一个连接器通不通；换代码地址。',
  examples: [
    { say: '看看 demo/shop 的代码还读不读得到', args: { repo: 'demo/shop' } },
    { say: 'demo/lib 的代码来源检查一下', args: { repo: 'demo/lib' } },
    { say: 'demo/shop 现在能拉到代码吗', args: { repo: 'demo/shop' } },
  ],
  input: Type.Object({ repo: RepoRef }, closed),
  level: 'direct',
  on: REPO,
  ref: 'repo',
  check: async (_tx, _userId, r) =>
    r.connectorId ? null : { status: 409, code: 'repo.no_connector' },
  repeat: 'safe',
  prepare: (host, who, r) => host.vault.setting(who, 'code', r.id),
  async run(_tx, _ctx, _userId, r, _a, { prepared }) {
    const c = prepared as CodeSourceCheck;
    return {
      repo: r.path,
      what: c.ok
        ? tr('ai.card.check_code.ok', { n: c.branches ?? 0 })
        : tr('ai.card.check_code.failed', { error: c.error ?? '' }),
      check: c,
    };
  },
  card: async (_tx, _userId, r) => ({
    text: tr('ai.card.check_code', { repo: r.path }),
    fields: [row('repos', r.path)],
  }),
});

export const readRepoSetup = defineAction({
  ...same,
  id: 'settings.read_repo',
  fix: 'none',
  description:
    '重新读一遍仓库，猜它用什么装依赖、怎么构建、怎么测试。人改过的设置不动，只更新猜的那一份。',
  use_when: '仓库换了构建方式、上次没识别出来，或者人说重新识别一下。',
  not_for: '指定一个构建命令；试构建；检查代码读不读得到。',
  examples: [
    { say: 'demo/shop 换了打包工具，重新识别一下', args: { repo: 'demo/shop' } },
    { say: '重新读一遍 demo/lib，看看构建命令是什么', args: { repo: 'demo/lib' } },
    { say: 'demo/shop 的构建命令没识别出来，再试一次', args: { repo: 'demo/shop' } },
  ],
  input: Type.Object({ repo: RepoRef }, closed),
  level: 'direct',
  on: REPO,
  ref: 'repo',
  check: async (tx, _userId, r) =>
    !r.connectorId
      ? { status: 409, code: 'repo.no_connector' }
      : (await placed(tx, r.id))
        ? null
        : { status: 409, code: 'repo.no_project' },
  repeat: 'safe',
  prepare: (host, who, r) => host.vault.setting(who, 'setup', { id: r.id }),
  async run(tx, ctx, _userId, r, _a, { prepared }) {
    const read = prepared as ProbeResult | null;
    await saveSetup(tx, ctx, r.id, read);
    const now = (await repoRows(tx, [r.id]))[0]!.settings;
    return {
      repo: r.path,
      what: read?.ok
        ? tr('ai.card.read_repo.ok', { command: now?.build_command ?? tr('ai.card.empty') })
        : tr('ai.card.read_repo.failed', { error: String(read?.notes[0]?.params?.error ?? '') }),
      settings: now,
    };
  },
  card: async (_tx, _userId, r) => ({
    text: tr('ai.card.read_repo', { repo: r.path }),
    fields: [row('repos', r.path)],
  }),
});

const placed = async (tx: Tx, repoId: string) =>
  (
    await tx
      .select()
      .from(repoTargets)
      .where(and(eq(repoTargets.repoId, repoId), isNull(repoTargets.deletedAt)))
  )[0];

// ---------- 接进来 ----------

export const addRepos = defineAction({
  ...same,
  id: 'settings.add_repos',
  description:
    '从已经连上的代码平台里把仓库接进来。接进来的只能读，AI 不改它的代码；要改得再允许一次。',
  use_when: '人说要加某个仓库，或者问能加哪些：不写 repos 会告诉你平台上有哪些，再让人选。',
  not_for: '连一个新的代码平台（令牌要人自己填）；允许 AI 改代码；让 AI 能看平台上的整个分组。',
  examples: [
    {
      say: '把示例代码库里的 web/pay 加进来',
      args: { connector: '示例代码库', repos: ['web/pay'] },
    },
    {
      say: 'web/order 和 web/user 这两个仓库也接上，在示例代码库里',
      args: { connector: '示例代码库', repos: ['web/order', 'web/user'] },
    },
    {
      say: '从示例代码库添加仓库 web/user',
      args: { connector: '示例代码库', repos: ['web/user'] },
    },
  ],
  input: Type.Object(
    {
      connector: said('从哪个代码平台加，用人说的名字；只有一个可以写它，不止一个就先问'),
      repos: Type.Optional(
        Type.Array(said('仓库在平台上的路径'), {
          minItems: 1,
          maxItems: 20,
          description: '加哪几个；还不知道有哪些时不写',
        }),
      ),
      remote_ids: Type.Optional(
        Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 100 }),
      ),
    },
    closed,
  ),
  page_only: ['remote_ids'],
  level: 'undoable',
  no_rev: 'new',
  on: CODE_PLATFORM,
  ref: 'connector',
  check: async (_tx, _userId, c) =>
    c.status === 'enabled' ? null : { status: 409, code: 'connector.disabled' },
  repeat: 'safe',
  prepare: (host, who, c, a) =>
    host.vault.setting(who, 'repos', {
      connector_id: c.id,
      named: a.repos,
      remote_ids: a.remote_ids,
    }),
  async run(tx, ctx, _userId, c, _a, { prepared }) {
    const ids = await saveRepos(tx, ctx, prepared as RemotePick);
    const rows = await repoRows(tx, ids);
    return { connector: c.name, repos: list(rows.map((r) => r.path)), ids };
  },
  undo: undoOf('repos'),
  card: async (_tx, _userId, c, a) => ({
    text: tr('ai.card.add_repos', { name: c.name }),
    fields: [
      row('repos', a.repos ? list(a.repos) : String(a.remote_ids?.length ?? 0)),
      row('after', tr('ai.card.add_repos.after')),
    ],
  }),
});

// ---------- 构建命令这些设置 ----------

const Commands = RepoSettings.properties;
type Settings = typeof Commands;
const NAMES = Object.keys(Commands) as (keyof Settings)[];
const Command = (description: string) =>
  Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 500 })], { description }));

interface RepoEdit {
  settings?: Partial<Record<keyof Settings, unknown>>;
  reset?: (keyof Settings)[];
}
const shown = (k: keyof Settings, v: unknown) =>
  v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)
    ? tr('ai.card.empty')
    : k === 'verify_strategy'
      ? tr(`ai.card.repo.verify.${String(v)}`)
      : Array.isArray(v)
        ? list(v.map(String))
        : String(v);

/** 要写进去的几项；空着的是「没有这一步」 */
const editOf = (a: Record<string, unknown>): RepoEdit => ({
  settings: Object.fromEntries(
    NAMES.filter((k) => a[k] !== undefined).map((k) => [k, a[k] === '' ? null : a[k]]),
  ),
  reset: a.reset as RepoEdit['reset'],
});

async function settingChanges(tx: Tx, r: Repo, { settings, reset }: RepoEdit): Promise<Change[]> {
  const t = await placed(tx, r.id);
  if (!t) throw new ApiFailure(409, 'repo.no_project');
  const overrides: NonNullable<RepoEdit['settings']> = {
    ...(t.manualOverrides as object),
    ...settings,
  };
  for (const k of reset ?? []) delete overrides[k];
  const [now, next] = [effective(t), effective({ ...t, manualOverrides: overrides })];
  return NAMES.map((k): Change => [
    tr(`ai.card.repo.f.${k}`),
    shown(k, now?.[k]),
    shown(k, next?.[k]),
  ]).filter(([, a, b]) => a !== b);
}

export const repoSettings = defineAction({
  ...same,
  id: 'settings.repo_settings',
  description:
    '改一个仓库怎么装、怎么构建、怎么测试：主干分支、包管理器、构建命令、测试命令、类型检查命令、产物目录、怎么验证。只写要改的；reset 是把改过的还原成自动识别的。',
  use_when: '人说构建命令、测试命令、主干分支这些不对或者要换；仓库没识别出构建命令，要补上。',
  not_for: '让 Bot 自己重新识别；试构建；发布的环境和审核人；允许改代码。',
  examples: [
    {
      say: 'demo/web 的构建命令改成 pnpm build:prod',
      args: { repo: 'demo/web', build_command: 'pnpm build:prod' },
    },
    {
      say: 'demo/web 的主干分支是 master，测试用 pnpm test',
      args: { repo: 'demo/web', default_branch: 'master', test_command: 'pnpm test' },
    },
    { say: 'demo/web 没有测试，别跑了', args: { repo: 'demo/web', test_command: null } },
  ],
  input: Type.Object(
    {
      repo: RepoRef,
      default_branch: Type.Optional(
        Type.String({ minLength: 1, maxLength: 200, description: '主干分支' }),
      ),
      package_manager: Type.Optional(
        Type.Enum(['pnpm', 'npm', 'yarn'], { description: '用什么装依赖' }),
      ),
      build_command: Command('构建命令，照人说的原样；null 是没有'),
      test_command: Command('测试命令；null 是没有测试'),
      typecheck_command: Command('类型检查命令；null 是没有'),
      dist_dir: Command('构建出来的文件在哪个目录'),
      verify_strategy: Type.Optional(
        Type.Enum(['browser_dist_replace', 'test_suite', 'service_api_probe'], {
          description:
            '怎么验证修好了：browser_dist_replace 打开网页换上新构建的看，test_suite 跑测试，service_api_probe 调接口看',
        }),
      ),
      asset_url_patterns: Type.Optional(
        Type.Array(Type.String({ minLength: 1, maxLength: 500 }), {
          maxItems: 20,
          description: '网页上哪些地址是这个仓库的文件；人没说就不写',
        }),
      ),
      reset: Type.Optional(
        Type.Array(Type.Enum(NAMES), {
          minItems: 1,
          description: '还原成自动识别的几项；人说恢复默认、用自动识别的才写',
        }),
      ),
      was: UpdateRepoRequest.properties.was,
    },
    closed,
  ),
  page_only: ['was'],
  level: 'undoable',
  on: REPO,
  ref: 'repo',
  check: (tx, _userId, r, a) =>
    refusalFrom(async () => {
      if (!a) return;
      const e = editOf(a);
      if (!Object.keys(e.settings!).length && !e.reset)
        throw new ApiFailure(400, 'action.nothing_said');
      await settingChanges(tx, r, e);
    }),
  async run(tx, ctx, _userId, r, a) {
    const e = editOf(a);
    const what = changedNames(await settingChanges(tx, r, e));
    await saveRepoSettings(
      tx,
      ctx,
      r.id,
      e as Parameters<typeof saveRepoSettings>[3],
      a.was as Partial<RepoSettings> | undefined,
    );
    return { repo: r.path, what };
  },
  undo: undoOf('repo_targets'),
  card: async (tx, _userId, r, a) => ({
    text: tr('ai.card.repo_settings', { repo: r.path }),
    fields: changes(await settingChanges(tx, r, editOf(a))),
  }),
});

// ---------- 允许改代码 ----------

const modeText = (mode: string) =>
  tr(mode === 'read_write' ? 'ai.card.repo.rw' : 'ai.card.repo.ro');

export const repoAccess = defineAction({
  ...same,
  id: 'settings.repo_access',
  fix: 'change_back',
  description:
    '允许或者不再允许 AI 改一个仓库的代码；也能把仓库换到另一个项目。允许以后，AI 能建修复分支、提交代码，合进主分支还是要人审核。没说放哪个项目，就和它引用的仓库放一起，没有就新建一个同名的项目。',
  use_when: '人说可以让 AI 改某个仓库、只许看不许改，或者把仓库放进另一个项目。',
  not_for: '把仓库从平台上接进来；改谁能审核代码；让 AI 看平台上的分组。',
  examples: [
    {
      say: '允许 AI 改 demo/admin 的代码，放在商城项目',
      args: { repo: 'demo/admin', access_mode: 'read_write', project: '商城' },
    },
    {
      say: 'demo/shop 先别让 AI 改了，只看',
      args: { repo: 'demo/shop', access_mode: 'read_only' },
    },
    { say: 'demo/admin 可以让 Bot 修了', args: { repo: 'demo/admin', access_mode: 'read_write' } },
  ],
  input: Type.Object(
    {
      repo: RepoRef,
      access_mode: Type.Optional(
        Type.Enum(['read_only', 'read_write'], {
          description: 'read_write 可以改代码，read_only 只能看；只是换项目就不写',
        }),
      ),
      project: Type.Optional(said('放进哪个项目，用人说的名字；人没说就不写')),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  level: 'confirm',
  on: REPO,
  ref: 'repo',
  check: (tx, _userId, r, a) =>
    refusalFrom(async () => {
      if (!a) return;
      if (!a.access_mode && !a.project) throw new ApiFailure(400, 'action.nothing_said');
      if (!a.project) return;
      await PROJECT.find(tx, a.project, false);
      if ((a.access_mode ?? r.accessMode) !== 'read_write' && !(await placed(tx, r.id)))
        throw new ApiFailure(409, 'repo.read_only');
    }),
  repeat: 'safe',
  prepare: (host, who, r, a) =>
    (a.access_mode ?? r.accessMode) === 'read_write'
      ? host.vault.setting(who, 'setup', { id: r.id, joining: true })
      : Promise.resolve(null),
  async run(tx, ctx, _userId, r, a, { prepared }) {
    const project = a.project ? await PROJECT.find(tx, a.project, false) : null;
    await saveRepoAccess(
      tx,
      ctx,
      r.id,
      { access_mode: a.access_mode, project_id: project?.id, rev: a.rev },
      prepared as ProbeResult | null,
    );
    return {
      repo: r.path,
      what: modeText(a.access_mode ?? r.accessMode),
      project: list(await projectsUsing(tx, r.id)),
    };
  },
  async card(tx, _userId, r, a) {
    const now = list(await projectsUsing(tx, r.id));
    const to = a.project ? (await PROJECT.find(tx, a.project, false)).name : null;
    const mode = a.access_mode ?? r.accessMode;
    return {
      text: tr('ai.card.repo_access', { repo: r.path }),
      fields: [
        ...beforeAfter(modeText(r.accessMode), modeText(mode)),
        ...(now || to || mode === 'read_write'
          ? [
              row(
                'project',
                now && to && now !== to
                  ? tr('ai.card.change', { now, after: to })
                  : to || now || tr('ai.card.repo_access.new_project'),
              ),
            ]
          : []),
      ],
    };
  },
});

// ---------- 换一个地方读代码 ----------

interface CodeArgs {
  url?: string;
  service?: string;
  service_repo?: string;
  token?: string;
  username?: string;
}
async function placeSaid(tx: Tx, a: CodeArgs) {
  if (!a.url === !a.service) throw new ApiFailure(400, 'repo.source_unclear');
  if (a.url) return { url: a.url, service: null };
  if (!a.service_repo) throw new ApiFailure(400, 'repo.source_unclear');
  return { url: null, service: namedIn(await codeServices(tx), a.service!, 'code_service.named') };
}

export const codeSource = defineAction({
  ...same,
  id: 'settings.code_source',
  fix: 'change_back',
  description:
    '换一个地方读这个仓库的代码：一个 Git 地址，或者团队接好的代码服务。先照新的连一次，读得到才换；项目、设置和以前的记录都留着。',
  use_when: '人说代码搬家了、仓库的 Git 地址换了，或者改成从某个代码服务读。',
  not_for: '加一个新仓库；改整个连接器的地址；填或者换令牌（要人自己在代码来源里填）。',
  examples: [
    {
      say: 'demo/shop 的代码搬到 https://git.new.test/demo/shop.git 了',
      args: { repo: 'demo/shop', url: 'https://git.new.test/demo/shop.git' },
    },
    {
      say: 'demo/lib 的 Git 地址换成 https://git.new.test/demo/lib.git',
      args: { repo: 'demo/lib', url: 'https://git.new.test/demo/lib.git' },
    },
    {
      say: '以后从 https://git.new.test/shop.git 拉 demo/shop 的代码',
      args: { repo: 'demo/shop', url: 'https://git.new.test/shop.git' },
    },
  ],
  input: Type.Object(
    {
      repo: RepoRef,
      url: Type.Optional(
        Type.String({
          pattern: '^https?://[^/@\\s]+(/\\S*)?$',
          maxLength: 500,
          description: 'Git 地址，照人说的原样；地址里不能带用户名和密码',
        }),
      ),
      service: Type.Optional(said('从哪个代码服务读，用人说的名字；和 url 只写一个')),
      service_repo: Type.Optional(
        Type.String({ minLength: 1, maxLength: 300, description: '它在那个代码服务里叫什么' }),
      ),
      token: Type.Optional(Type.String({ maxLength: 2000 })),
      username: Type.Optional(Type.String({ maxLength: 100 })),
    },
    closed,
  ),
  by_person: ['token', 'username'],
  level: 'confirm',
  no_rev: 'checked',
  on: REPO,
  ref: 'repo',
  check: (tx, userId, _r, a) =>
    refusalFrom(async () => {
      await need(tx, userId, 'core:connectors:manage');
      if (a) await placeSaid(tx, a);
    }),
  repeat: 'safe',
  async prepare(host, who, r, a) {
    const { url, service } = await inWorkspace(host.db, who.userId, who.ws, (tx) =>
      placeSaid(tx, a),
    );
    const to: SetCodeSourceRequest = url
      ? { kind: 'git', url, token: a.token, username: a.username }
      : { kind: 'service', module_id: service!.id, repo: a.service_repo! };
    return host.vault.setting(who, 'code_place', { id: r.id, to });
  },
  async run(tx, ctx, _userId, r, _a, { prepared }) {
    const p = prepared as CodePlace;
    await saveCodePlace(tx, ctx, r, p);
    const fixed = (p.change ?? p.made)!.verify.normalized_url;
    return { repo: r.path, where: p.remote.clone_url, ...(fixed ? { normalized_url: fixed } : {}) };
  },
  async card(tx, _userId, r, a) {
    const now = await sourceNow(tx, r);
    const to = await placeSaid(tx, a);
    return {
      text: tr('ai.card.code_source', { repo: r.path }),
      fields: [
        ...beforeAfter(
          now.connector
            ? tr('ai.card.code_source.through', { name: now.connector, url: now.url })
            : now.url,
          to.url ??
            tr('ai.card.code_source.service', { name: to.service!.name, repo: a.service_repo! }),
        ),
        row(
          'secret',
          tr(
            to.service
              ? 'ai.card.code_source.no_secret'
              : now.keepsToken
                ? 'ai.card.edit_connector.secret'
                : 'ai.card.code_source.without',
          ),
        ),
      ],
    };
  },
});
