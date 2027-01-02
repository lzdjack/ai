// 发布配置：发到哪里、测试分支、交付的每一步谁来做。改这些会影响谁能审、谁能发，每次都先确认。
import {
  RELEASE_CONFIG_FIELDS,
  ReleaseConfigRequest,
  type ReleasePolicyField,
} from '@cloudcraft/core-protocol';
import { onTopOf } from '../../db/write.ts';
import { inArray } from 'drizzle-orm';
import { Type, type Static } from 'typebox';
import type { ActorCtx, Tx } from '../../db/client.ts';
import { users, type ActorPolicy } from '../../db/schema/index.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { memberNamed, namedIn } from '../../service/named.ts';
import {
  planRelease,
  releasedRepos,
  saveRelease,
  targetTitles,
  type ReleaseAt,
  type ReleasePlan,
} from '../../service/release-config-service.ts';
import { policiesOf, samePolicy } from '../../service/scoped-config-service.ts';
import { typesIn } from '../../service/workspace-connectors.ts';
import { defineAction, type ActionHost } from '../define.ts';
import {
  CONNECTOR_RELEASE,
  ID,
  PROJECT,
  ProjectRef,
  changedNames,
  changes,
  list,
  row,
  said,
  type Change,
} from './targets.ts';

const closed = { additionalProperties: false };
const FIELDS = Object.values(RELEASE_CONFIG_FIELDS) as ReleasePolicyField[];
const Who = Type.Object(
  {
    type: Type.Enum(['assignee', 'reporter', 'anyone', 'users'], {
      description:
        'assignee 工单的修复人，reporter 提单人，anyone 有发布权限的人（复测不能选），users 指定的人',
    }),
    users: Type.Optional(Type.Array(said('人的名字，照人说的写'), { maxItems: 50 })),
  },
  closed,
);
const step = (description: string) => Type.Optional({ ...Who, description });
const Target = Type.Record(Type.String({ maxLength: 100 }), Type.Unknown());

const Input = Type.Object(
  {
    project: ProjectRef,
    repo: Type.Optional(said('哪个仓库：它的路径；项目里只有一个能改的仓库时不用写')),
    connector: Type.Optional(
      Type.Union([Type.Null(), said('用哪个发布连接器，它的名字')], {
        description: '发布到哪里；null 是不发布、只合代码。人没说要换就不写',
      }),
    ),
    target: Type.Optional({
      ...Target,
      description:
        '发布连接器要填的几项，只写要改的，别的照旧。命令发布：deploy 是 {环境代码: 部署命令}，timeout_minutes 是分钟数；别的发布平台：env_map 是 {环境代码: 平台里的环境}。不知道要填哪几项就先不写，会说缺哪几项',
    }),
    test_branch: Type.Optional(
      Type.Union([Type.Null(), Type.String({ minLength: 1, maxLength: 200 })], {
        description: '测试分支的名字；null 是不要测试分支',
      }),
    ),
    test_reviewers: step('谁能合入测试分支'),
    test_deployers: step('谁能发测试环境'),
    retest_policy: step('谁来复测'),
    main_reviewers: step('谁能合回主分支，也就是谁审核代码'),
    prod_deployers: step('谁能发正式环境'),
    target_ref: Type.Optional(Target),
    was: ReleaseConfigRequest.properties.was,
  },
  closed,
);
type Asked = Static<typeof Input>;

/** 说的话换成要改成什么样；不写库，改不成的在这里说出原因 */
async function planned(tx: Tx, host: ActionHost, projectId: string, a: Asked, ctx?: ActorCtx) {
  if (!Object.entries(a).some(([k, v]) => k !== 'project' && k !== 'repo' && v !== undefined))
    throw new ApiFailure(400, 'action.nothing_said');
  const all = await releasedRepos(tx, projectId);
  const open = all.filter((x) => x.repo.accessMode === 'read_write');
  if (!a.repo && open.length !== 1)
    throw new ApiFailure(
      open.length ? 409 : 404,
      `release_config.repo_${open.length ? 'unclear' : 'none'}`,
      {
        names: list(open.map((x) => x.name)),
      },
    );
  const now = a.repo ? namedIn(all, a.repo, 'repo.named') : open[0]!;
  const connector = a.connector
    ? ID.test(a.connector)
      ? a.connector
      : (await CONNECTOR_RELEASE.find(tx, a.connector, false)).id
    : // 只改要填的几项，还是发到原来的地方
      a.connector === undefined && a.target
      ? now.config?.providerConnectorId
      : (a.connector as null | undefined);
  if (a.target && !connector) throw new ApiFailure(409, 'release_config.no_connector');
  const kept =
    connector && connector === now.config?.providerConnectorId ? now.config.targetRef : {};
  const policies: Partial<Record<ReleasePolicyField, ActorPolicy>> = {};
  for (const f of FIELDS) {
    const p = a[f];
    if (p) policies[f] = await people(tx, projectId, p);
  }
  const target = a.target_ref ?? merged(kept as Record<string, unknown>, a.target ?? {});
  const said = {
    provider_connector_id: connector,
    target_ref: connector ? target : undefined,
    test_branch: a.test_branch,
    ...policies,
  };
  const on =
    a.was && ctx
      ? await onTopOf(
          tx,
          ctx,
          {
            type: 'repo_targets',
            id: now.target.id,
            rev: now.target.rev,
            names: now.connector ? { [now.connector.id]: now.connector.name } : {},
          },
          a.was,
          {
            provider_connector_id: now.config?.providerConnectorId ?? null,
            target_ref: now.config?.targetRef ?? null,
            test_branch: now.target.testBranch,
            ...policiesOf(now.target),
          },
          said,
        )
      : said;
  const { provider_connector_id, target_ref, test_branch, ...rest } = on;
  return planRelease(tx, await typesIn(tx, host.connectors), now, {
    connectorId: provider_connector_id,
    target: target_ref,
    testBranch: test_branch,
    policies: rest,
  });
}

async function people(tx: Tx, projectId: string, p: Static<typeof Who>): Promise<ActorPolicy> {
  if (p.type !== 'users') return { type: p.type };
  const ids: string[] = [];
  for (const u of p.users ?? [])
    ids.push(ID.test(u) ? u : await memberNamed(tx, projectId, u, 'release_config.person'));
  return { type: 'users', users: ids };
}

const isGroup = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
/** 只说了测试环境的命令，正式环境的照旧 */
const merged = (now: Record<string, unknown>, more: Record<string, unknown>) =>
  Object.entries(more).reduce(
    (all, [k, v]) => ({ ...all, [k]: isGroup(v) && isGroup(all[k]) ? { ...all[k], ...v } : v }),
    now,
  );

const none = () => tr('ai.card.none');
const valueText = (x: unknown): string =>
  x === undefined || x === null || x === ''
    ? none()
    : isGroup(x)
      ? list(Object.entries(x).map(([k, v]) => `${k} → ${String(v)}`)) || none()
      : String(x);

async function changesOf(tx: Tx, host: ActionHost, plan: ReleasePlan): Promise<Change[]> {
  const { now } = plan;
  const before: ReleaseAt | null = now.config
    ? {
        connector: now.connector!,
        target: now.config.targetRef as Record<string, unknown>,
      }
    : null;
  const after = plan.release === undefined ? before : plan.release;
  const reg = await typesIn(tx, host.connectors);
  const titles = after && plan.release ? targetTitles(reg, after.connector.pluginId) : {};
  const label = (k: string) =>
    titles[k] ??
    (['deploy', 'timeout_minutes', 'env_map'].includes(k) ? tr(`ai.card.release.${k}`) : k);
  const where = (x: ReleaseAt | null) => x?.connector.name ?? tr('rc.connector.no_release');
  const keys = after
    ? [...new Set([...Object.keys(before?.target ?? {}), ...Object.keys(after.target)])].sort()
    : [];
  const policies = policiesOf(now.target);
  const names = await namesOf(tx, [...Object.values(policies), ...Object.values(plan.policies)]);
  const who = (p: ActorPolicy) =>
    p.type === 'users'
      ? tr('rc.p.users', { names: list((p.users ?? []).map((id) => names.get(id) ?? '?')) })
      : tr(`rc.p.${p.type}`);
  const all: Change[] = [
    [tr('rc.where'), where(before), where(after)],
    ...keys.map((k): Change => [
      label(k),
      valueText(before?.target[k]),
      valueText(after!.target[k]),
    ]),
    [
      tr('ai.card.release.test_branch'),
      valueText(now.target.testBranch),
      valueText(plan.testBranch),
    ],
  ];
  return [
    ...all.filter(([, a, b]) => a !== b),
    ...FIELDS.filter((f) => !samePolicy(policies[f], plan.policies[f])).map((f): Change => [
      tr(`rc.who.${f}`),
      who(policies[f]),
      who(plan.policies[f]),
    ]),
  ];
}

async function namesOf(tx: Tx, all: ActorPolicy[]) {
  const ids = [...new Set(all.flatMap((p) => (p.type === 'users' ? (p.users ?? []) : [])))];
  if (!ids.length) return new Map<string, string>();
  const rows = await tx
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(inArray(users.id, ids));
  return new Map(rows.map((x) => [x.id, x.name]));
}

export const releaseSetup = defineAction({
  id: 'settings.release',
  fix: 'change_back',
  page: 'project_settings',
  description:
    '改一个项目的发布配置：发布到哪里、各环境的部署命令或对应的平台环境、测试分支，以及合入、发布、复测这几步各由谁来做（包括谁审核代码）。',
  use_when: '人说换一个地方发布、改部署命令、换测试分支，或者以后由谁审核、谁发布、谁复测。',
  not_for:
    '现在就发布一张单；换某一张单的复测人；增加或者减少流程的步骤；接一个新的发布平台（要填令牌）。',
  examples: [
    {
      say: '商城以后只让王敏发正式环境',
      args: { project: '商城', prod_deployers: { type: 'users', users: ['王敏'] } },
    },
    {
      say: '商城用自动发布来发，测试环境跑 ./deploy.sh test',
      args: {
        project: '商城',
        connector: '自动发布',
        target: { deploy: { test: './deploy.sh test' } },
      },
    },
    {
      say: '商城的 demo/web 测试分支改成 dev',
      args: { project: '商城', repo: 'demo/web', test_branch: 'dev' },
    },
  ],
  input: Input,
  page_only: ['target_ref', 'was'],
  level: 'confirm',
  permission: 'core:projects:manage',
  on: PROJECT,
  ref: 'project',
  // 改不成的出卡时就说出来：card 里先算一遍要改成什么样
  check: () => Promise.resolve(null),
  async run(tx, ctx, _userId, p, a, { host }) {
    const plan = await planned(tx, host, p.id, a);
    const what = changedNames(await changesOf(tx, host, plan));
    await saveRelease(tx, ctx, plan);
    return { project: p.name, repo: plan.now.name, what };
  },
  async card(tx, _userId, p, a, host) {
    const plan = await planned(tx, host, p.id, a);
    return {
      text: tr('ai.card.release_config', { project: p.name }),
      fields: [row('repo', plan.now.name), ...changes(await changesOf(tx, host, plan))],
    };
  },
});
