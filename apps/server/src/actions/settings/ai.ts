// 全局 AI：AI 说明和开关、安全规则、放行规则、不同的单用什么模型。都会影响以后每一张单，每次都先确认；卡上写清楚
// 改之前和改之后。换模型服务要填密钥，AI 准备好表单，密钥由人自己填。
import {
  AI_CAPABILITIES,
  AI_TIER_MODES,
  AiGuard,
  AiLimits,
  ENGINE_ROUTE_CAUSES,
  ENGINE_THINKING,
  type MODEL_APIS,
  SaveEngineRouteRequest,
  SetAiBackupRequest,
  SetAiGatewayRequest,
  UpdateAiSettingsRequest,
  type AiActionTier,
  type AiTierMode,
  type EngineRouteCause,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { guardOf } from '../../ai/guard.ts';
import type { Tx } from '../../db/client.ts';
import {
  changedGuard,
  revocableRules,
  revokeAiAllowRule,
  updateAiGuard,
} from '../../service/ai-guard-service.ts';
import {
  aiSettingsNow,
  gatewayNow,
  infoOf,
  backupNow,
  setAiBackup,
  setAiGateway,
  updateAiSettings,
  useServerModel,
} from '../../service/ai-settings-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import type { ModelProxyInfo } from '../../service/model-proxy.ts';
import {
  createEngineRoute,
  deleteEngineRoute,
  repoInProject,
  repoPath,
  routeRows,
  routeSavable,
  updateEngineRoute,
  type RouteValues,
} from '../../service/engine-route-service.ts';
import { tr } from '../../service/i18n.ts';
import { namedIn } from '../../service/named.ts';
import { defineAction, refusalFrom, type TargetKind } from '../define.ts';
import {
  ACTING_USER,
  ID,
  beforeAfter,
  changedNames,
  changes,
  onOff,
  PROJECT,
  ProjectRef,
  Rev,
  row,
  said,
  type Change,
} from './targets.ts';
import { SPACE } from '../space.ts';

const closed = { additionalProperties: false };
const same = { page: 'ai', permission: 'core:workspace:manage', level: 'confirm' } as const;

// ---------- 说明、开关、上限 ----------

type Settings = Awaited<ReturnType<typeof aiSettingsNow>>;
const SWITCHES = ['browser_repro', 'learn_from_feedback', 'join_same'] as const;
const LIMITS = Object.keys(AiLimits.properties) as (keyof AiLimits)[];

function settingChanges(
  now: Settings,
  a: Partial<Omit<Settings, 'limits'>> & { limits?: Partial<AiLimits> },
): Change[] {
  const prompt = (x: string) => x.trim() || tr('ai.prompt.none');
  const all: Change[] = [
    [tr('ai.prompt'), prompt(now.prompt), prompt(a.prompt ?? now.prompt)],
    [tr('ai.fast'), fastText(now.fast_model), fastText(a.fast_model ?? now.fast_model)],
    ...SWITCHES.map((k): Change => [tr(`ai.card.ai.${k}`), onOff(now[k]), onOff(a[k] ?? now[k])]),
    ...LIMITS.map((k): Change => [
      tr(`ai.card.ai.${k}`),
      limitText(k, now.limits[k]),
      limitText(k, a.limits?.[k] ?? now.limits[k]),
    ]),
  ];
  return all.filter(([, was, is]) => was !== is);
}
const fastText = (m: string) => m.trim() || tr('ai.fast.none');
const limitText = (k: keyof AiLimits, v: string | number | undefined): string =>
  k === 'month_tokens' || k === 'person_day_tokens'
    ? v
      ? tr('ai.card.ai.tokens', { n: v.toLocaleString('zh-CN') })
      : tr('ai.card.ai.no_limit')
    : k !== 'review_model'
      ? String(v)
      : v === undefined
        ? tr('ai.card.ai.server')
        : String(v) || tr('ai.card.ai.no_review');

export const changeAiSettings = defineAction({
  ...same,
  id: 'settings.ai_settings',
  fix: 'change_back',
  description:
    '改全局 AI 的共用修复提示词、快的模型、几个开关、一次修复的上限、用量上限和同时最多做几件，所有项目一起变，从下一轮开始用。只改人说到的那几项，别的不动。提示词是整段换掉，要加一句就把原来的和新的一起写上。',
  use_when:
    '人要改所有项目共用的提示词、要不要开网页复现、要不要从打回里学、同一个问题要不要合到一起修、一次修复最多多久；要给 AI 每个月、每个人每天能用多少设上限，加一些或取消；要改修 Bug、定时这些同时最多做几件；要给整理旧对话这类小事换一个快的模型。',
  not_for: '换模型服务或密钥；备用模型；某类单换模型；AI 能做哪些事；某一个项目自己的流程步骤。',
  examples: [
    {
      say: '所有项目修 Bug 都先复现再改，写进共用提示词，原来的不要了',
      args: { prompt: '先复现再改' },
    },
    {
      say: '一次修复最长给 90 分钟，失败自动重跑 2 次',
      args: { limits: { timeout_minutes: 90, auto_retry: 2 } },
    },
    {
      say: '这个月的 AI 用量不够了，加到 5000 万',
      args: { limits: { month_tokens: 50_000_000 } },
    },
    { say: '别让 AI 从打回里自己学了', args: { learn_from_feedback: false } },
    { say: '整理旧对话用 model-mini，快一点', args: { fast_model: 'model-mini' } },
  ],
  input: Type.Object(
    {
      prompt: Type.Optional(
        Type.String({
          ...UpdateAiSettingsRequest.properties.prompt,
          description: '共用修复提示词的整段内容；空的就是不要提示词',
        }),
      ),
      browser_repro: Type.Optional(Type.Boolean({ description: '复现问题时能不能打开网页操作' })),
      learn_from_feedback: Type.Optional(Type.Boolean({ description: '从打回的意见里自己学' })),
      join_same: Type.Optional(Type.Boolean({ description: '同一个问题的单合到一起修' })),
      fast_model: Type.Optional(
        Type.String({
          ...UpdateAiSettingsRequest.properties.fast_model,
          description:
            '快的模型的名字，和主力模型在同一家，整理旧对话用它；考过以后，也用它核对「是不是你说的」；空的就是不用',
        }),
      ),
      limits: Type.Optional(
        Type.Partial(AiLimits, {
          ...closed,
          description:
            '一次修复的上限，只写要改的：timeout_minutes 最长几分钟，max_requests 最多请求模型几次，auto_retry 失败自动重跑几次，max_hops 插件之间最多接着做几次，review_model 复查交付用的模型（空的是不复查），score_days 跑分几天内有效，task_stuck_minutes 几分钟没动静就提示可能卡住，month_tokens 整个空间每个月最多用多少 Token，person_day_tokens 每个人每天最多用多少 Token（这两个 0 是不设上限），at_once 修 Bug、定时这些同时最多做几件',
        }),
      ),
      rev: Rev,
    },
    { ...closed, minProperties: 1 },
  ),
  page_only: ['rev'],
  on: SPACE,
  ref: null,
  check: async () => null,
  async run(tx, ctx, _userId, _w, a) {
    const what = settingChanges(await aiSettingsNow(tx), a);
    await updateAiSettings(tx, ctx, a);
    return { what: changedNames(what) };
  },
  card: async (tx, _userId, _w, a) => ({
    text: tr('ai.card.ai.settings'),
    fields: changes(settingChanges(await aiSettingsNow(tx), a)),
  }),
});

// ---------- 安全规则 ----------

const TIERS = Object.keys(AiGuard.properties.tiers.properties) as AiActionTier[];
const mode = (m: AiTierMode) => tr(`aig.mode.${m}`);

function guardChanges(now: AiGuard, after: AiGuard): Change[] {
  const [r, s] = [now.auto_review, after.auto_review];
  const stop = (x: AiGuard['auto_review']) =>
    tr('ai.card.ai.stop_when', { row: x.stop_in_a_row, of: x.stop_window, n: x.stop_in_window });
  const all: Change[] = [
    [tr('ai.look_only'), onOff(now.read_only), onOff(after.read_only)],
    [tr('ai.card.ai.max_changes'), String(now.max_changes), String(after.max_changes)],
    [tr('ai.card.ai.ask_from'), String(now.ask_from), String(after.ask_from)],
    ...AI_CAPABILITIES.map((k): Change => [
      tr(`aig.cap.${k}`),
      onOff(now.capabilities[k]),
      onOff(after.capabilities[k]),
    ]),
    ...TIERS.map((k): Change => [tr(`aig.tier.${k}`), mode(now.tiers[k]), mode(after.tiers[k])]),
    [
      tr('aig.review.model'),
      r.model || tr('aig.review.model.ph'),
      s.model || tr('aig.review.model.ph'),
    ],
    [tr('aig.review.stop'), stop(r), stop(s)],
  ];
  return all.filter(([, was, is]) => was !== is);
}

const flags = <K extends string>(keys: readonly K[]) =>
  Object.fromEntries(keys.map((k) => [k, Type.Optional(Type.Boolean())])) as Record<
    K,
    ReturnType<typeof Type.Optional<ReturnType<typeof Type.Boolean>>>
  >;

export const changeAiGuard = defineAction({
  ...same,
  id: 'settings.ai_guard',
  fix: 'change_back',
  description:
    '改 AI 同事能做什么：哪些事能做、每一类动作是直接做还是先问人、一次最多改几处、改到几处要先问、自动审查怎么停。整个空间的人都受影响。写死的底线（正式发布只能人来、读过外部内容后对外写一律问人）改不了。只改人说到的那几项。',
  use_when: '人明确说要放宽或收紧 AI 能做的事，或者要改成先问人、不用问人。',
  not_for:
    '收回某一条「以后都允许」；只放行一次；改 AI 能访问哪些网址；改自己一个人的限制。「AI 只能看、不能改」打开以后，只有人能在页面上关掉。不要为了把手上的事做完自己提出放宽。',
  examples: [
    {
      say: '以后 AI 往外发东西都要本人验证',
      args: { tiers: { external_write: 'ask_strong' } },
    },
    {
      say: '不让 AI 发外部消息，一次最多改 5 处',
      args: { capabilities: { external_messages: false }, max_changes: 5 },
    },
    { say: '让 AI 只能看，什么都别改', args: { read_only: true } },
  ],
  input: Type.Object(
    {
      read_only: Type.Optional(
        Type.Boolean({ description: 'AI 只能看、不能改；你只能打开，关掉要人自己在页面上点' }),
      ),
      max_changes: Type.Optional(
        Type.Integer({
          ...AiGuard.properties.max_changes,
          description: '一次回答里改满几处就停下来问',
        }),
      ),
      ask_from: Type.Optional(
        Type.Integer({
          ...AiGuard.properties.ask_from,
          description: '一次要改到几处就先出确认卡，不管是哪一类动作',
        }),
      ),
      capabilities: Type.Optional(
        Type.Object(flags(AI_CAPABILITIES), {
          ...closed,
          description:
            '能不能做：computer 用执行器上的电脑，external_messages 发外部消息，local_run 在成员自己的电脑上跑，local_direct 直接改成员手上的代码',
        }),
      ),
      tiers: Type.Optional(
        Type.Partial(AiGuard.properties.tiers, {
          ...closed,
          description: `每一类动作怎么做：read 查看，workspace 在隔离工作区里改和跑，beyond 超出工作区，external_write 对外写，irreversible 不能撤回；取值 ${AI_TIER_MODES.map((m) => `${m} ${mode(m)}`).join('，')}`,
        }),
      ),
      auto_review: Type.Optional(
        Type.Partial(AiGuard.properties.auto_review, {
          ...closed,
          description:
            '自动审查：model 用的模型（空的跟对话一样），stop_in_a_row 连续被拦几次就停，stop_window 和 stop_in_window 最近几次里被拦几次就停',
        }),
      ),
      rev: Rev,
    },
    { ...closed, minProperties: 1 },
  ),
  page_only: ['rev'],
  on: SPACE,
  ref: null,
  check: (tx, _userId, _w, a) => refusalFrom(async () => a && changedGuard(await guardOf(tx), a)),
  async run(tx, ctx, _userId, _w, { rev, ...a }) {
    const now = await guardOf(tx);
    await updateAiGuard(tx, ctx, a, rev);
    return { what: changedNames(guardChanges(now, changedGuard(now, a))) };
  },
  async card(tx, _userId, _w, a) {
    const now = await guardOf(tx);
    return {
      text: tr('ai.card.ai.guard'),
      fields: changes(guardChanges(now, changedGuard(now, a))),
    };
  },
});

// ---------- 「以后都允许」生成的放行规则 ----------

const ALLOW_RULE: TargetKind<{ id: string; projectId: null; action: string }> = {
  type: 'ai_allow_rule',
  async find(tx, ref, lock) {
    // 别人的规则写着他让 AI 做过什么，只在他看得见的里面找
    const { rows } = await tx.execute<{ id: string }>(ACTING_USER);
    const all = await revocableRules(tx, rows[0]!.id, lock);
    const { id, name } = namedIn(
      all.map((r) => ({ id: r.id, name: r.action })),
      ref,
      'ai.rule_named',
    );
    return { id, projectId: null, action: name };
  },
};

export const revokeAiRule = defineAction({
  ...same,
  id: 'settings.revoke_ai_rule',
  fix: 'again',
  description:
    '收回一条「以后都允许」的放行规则，以后 AI 再做这个动作照样先问。自己的谁都能收回，别人的要能管理空间设置。',
  use_when: '人说某个动作以后还是要先问他，或者不想再让 AI 直接做。',
  not_for: '改整类动作怎么问；加一条放行规则（那是人在确认卡上点「以后都允许」）。',
  permission: null,
  examples: [
    { say: '推送修复分支以后还是先问我', args: { rule: '推送修复分支' } },
    { say: '收回给王敏发通知的放行规则', args: { rule: '给王敏发通知' } },
  ],
  input: Type.Object({ rule: said('哪一条放行规则，用规则上写的动作') }, closed),
  on: ALLOW_RULE,
  ref: 'rule',
  check: async () => null,
  async run(tx, ctx, _userId, r) {
    await revokeAiAllowRule(tx, ctx, r.id);
    return { rule: r.action };
  },
  card: async (_tx, _userId, r) => ({
    text: tr('ai.card.ai.revoke_rule', { rule: r.action }),
    fields: beforeAfter(mode('direct'), tr('ai.card.ai.asks_again')),
  }),
});

// ---------- 不同的单用什么模型 ----------

type Route = Awaited<ReturnType<typeof routeRows>>[number];
const who = (project: string, repo: string | null, cause: string) =>
  [project, repo ?? tr('rt.all_repos'), tr(`rt.cause.${cause}`)].join(' · ');
const uses = (model: string, thinking: string) => `${model} · ${tr(`rt.think.${thinking}.long`)}`;
const routeName = ({ r, project, repo }: Route) => who(project, r.repoId ? repo : null, r.cause);

const ROUTE: TargetKind<{ id: string; projectId: string; route: Route }> = {
  type: 'engine_route',
  async find(tx, ref) {
    const all = await routeRows(tx);
    const { id } = namedIn(
      all.map((x) => ({ id: x.r.id, name: `${routeName(x)} · ${x.r.model}` })),
      ref,
      'engine_route.named',
    );
    const route = all.find((x) => x.r.id === id)!;
    return { id, projectId: route.r.projectId, route };
  },
};

const RouteRef = said('哪一条模型分配：项目 · 仓库 · 哪一种单 · 模型，写到分得清为止');
const repoSaid = Type.Union([Type.Null(), Type.String({ minLength: 1, maxLength: 500 })], {
  description: '只管哪个代码仓库；整个项目写 null',
});
const cause = Type.Enum(ENGINE_ROUTE_CAUSES, {
  description: '哪一种单：any 全部，new 首次修，rework 打回后重修',
});
const model = Type.String({
  ...SaveEngineRouteRequest.properties.model,
  description: '模型的名字，用人说的原样；没说就先问，不要猜',
});
const thinking = Type.Enum(ENGINE_THINKING, {
  description: '思考多深：default 默认，low 浅一些，high 深一些',
});

const repoId = async (tx: Tx, projectId: string, repo: string | null) =>
  repo && !ID.test(repo) ? repoInProject(tx, projectId, repo) : repo;

interface RouteSaid {
  repo?: string | null;
  cause?: EngineRouteCause;
  model?: string;
  thinking?: (typeof ENGINE_THINKING)[number];
}
/** 没说的：新加的用默认，改的照旧 */
async function routeOf(
  tx: Tx,
  projectId: string,
  a: RouteSaid,
  now?: Route['r'],
): Promise<RouteValues> {
  return {
    project_id: projectId,
    repo_id: a.repo === undefined ? (now?.repoId ?? null) : await repoId(tx, projectId, a.repo),
    cause: a.cause ?? (now?.cause as EngineRouteCause | undefined) ?? 'any',
    model: a.model ?? now!.model,
    thinking: a.thinking ?? (now?.thinking as RouteSaid['thinking']) ?? 'default',
  };
}
export const addAiRoute = defineAction({
  ...same,
  id: 'settings.add_ai_route',
  fix: 'remove',
  description:
    '加一条模型分配：某个项目（或其中一个仓库）的首次修、重修或全部单用哪个模型，从下一轮开始。这个模型要在这个项目里有最近的跑分，没有就加不了。排在最后，前面对上的先用。',
  use_when: '人要让某个项目、某个仓库或某一种单换一个模型修。',
  not_for: '改已经有的一条；换所有项目的主力模型。',
  examples: [
    {
      say: '商城打回重修的单用 model-b，想深一点',
      args: { project: '商城', cause: 'rework', model: 'model-b', thinking: 'high' },
    },
    {
      say: '商城的 demo/web 仓库都用 model-a 修',
      args: { project: '商城', repo: 'demo/web', model: 'model-a' },
    },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      repo: Type.Optional(repoSaid),
      cause: Type.Optional(cause),
      model,
      thinking: Type.Optional(thinking),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  whole_space: true,
  on: PROJECT,
  ref: 'project',
  check: (tx, _userId, p, a) =>
    refusalFrom(async () => a && routeSavable(tx, await routeOf(tx, p.id, a))),
  async run(tx, ctx, _userId, p, a) {
    const v = await routeOf(tx, p.id, a);
    await createEngineRoute(tx, ctx, v);
    return {
      route: who(p.name, await repoPath(tx, v.repo_id), v.cause),
      model: uses(v.model, v.thinking),
    };
  },
  async card(tx, _userId, p, a) {
    const v = await routeOf(tx, p.id, a);
    return {
      text: tr('ai.card.ai.add_route'),
      fields: [
        row('applies', who(p.name, await repoPath(tx, v.repo_id), v.cause)),
        row('uses', uses(v.model, v.thinking)),
      ],
    };
  },
});

/** 换了项目，原来的仓库就不算数了 */
async function edited(tx: Tx, route: Route, a: RouteSaid & { project?: string }) {
  const p = a.project ? await PROJECT.find(tx, a.project, false) : null;
  const moved = p && p.id !== route.r.projectId;
  const v = await routeOf(
    tx,
    p?.id ?? route.r.projectId,
    moved && a.repo === undefined ? { ...a, repo: null } : a,
    route.r,
  );
  const repo = await repoPath(tx, v.repo_id);
  return { v, name: who(p?.name ?? route.project, repo, v.cause) };
}

export const editAiRoute = defineAction({
  ...same,
  id: 'settings.edit_ai_route',
  fix: 'change_back',
  description:
    '改一条已经有的模型分配：换模型、换思考深浅、换管哪些单，从下一轮开始。换的模型要在这个项目里有最近的跑分。只改人说到的那几项。',
  use_when: '人要把某一条模型分配换个模型或者换个范围。',
  not_for: '加新的一条；换所有项目的主力模型。',
  examples: [
    {
      say: '商城首次修的那条换成 model-b',
      args: { route: '商城 · 全部仓库 · 首次修', model: 'model-b' },
    },
    {
      say: '用 model-a 首次修的那条，思考深一些',
      args: { route: '首次修 · model-a', thinking: 'high' },
    },
  ],
  input: Type.Object(
    {
      route: RouteRef,
      project: Type.Optional(said('换成管哪个项目；没说就不写')),
      repo: Type.Optional(repoSaid),
      cause: Type.Optional(cause),
      model: Type.Optional(model),
      thinking: Type.Optional(thinking),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  whole_space: true,
  on: ROUTE,
  ref: 'route',
  check: (tx, _userId, t, a) =>
    refusalFrom(async () => a && routeSavable(tx, (await edited(tx, t.route, a)).v)),
  async run(tx, ctx, _userId, t, a) {
    const { v, name } = await edited(tx, t.route, a);
    await updateEngineRoute(tx, ctx, t.id, v, a.rev);
    return { route: name, model: uses(v.model, v.thinking) };
  },
  async card(tx, _userId, t, a) {
    const { v, name } = await edited(tx, t.route, a);
    const { r } = t.route;
    return {
      text: tr('ai.card.ai.edit_route'),
      fields: beforeAfter(
        `${routeName(t.route)}: ${uses(r.model, r.thinking)}`,
        `${name}: ${uses(v.model, v.thinking)}`,
      ),
    };
  },
});

export const deleteAiRoute = defineAction({
  ...same,
  id: 'settings.delete_ai_route',
  fix: 'again',
  description:
    '删掉一条模型分配，这些单从下一轮起用后面对得上的那条，都没有就用主力模型。删了不能恢复，要再用得重新加。',
  use_when: '人说某一条模型分配不要了。',
  not_for: '只是换个模型；改主力模型。',
  examples: [
    { say: '商城首次修的那条模型分配删了吧', args: { route: '商城 · 全部仓库 · 首次修' } },
    { say: '不要再单独用 model-b 了，删掉那条', args: { route: 'model-b' } },
  ],
  input: Type.Object({ route: RouteRef, rev: Rev }, closed),
  page_only: ['rev'],
  whole_space: true,
  on: ROUTE,
  ref: 'route',
  check: async () => null,
  async run(tx, ctx, _userId, t, a) {
    await deleteEngineRoute(tx, ctx, t.id, a.rev);
    return { route: routeName(t.route), model: t.route.r.model };
  },
  card: async (_tx, _userId, { route }) => ({
    text: tr('ai.card.ai.delete_route'),
    fields: beforeAfter(
      `${routeName(route)}: ${uses(route.r.model, route.r.thinking)}`,
      tr('ai.card.ai.next_route'),
    ),
  }),
});

// ---------- 用哪家的模型 ----------

const Gateway = SetAiGatewayRequest.properties.gateway.anyOf[1].properties;
type Model = Awaited<ReturnType<typeof gatewayNow>>;
const modelText = (m: Partial<NonNullable<Model>> | null) =>
  m
    ? [m.model, m.base_url, m.api && tr(`ai.api.${m.api}`)].filter(Boolean).join(' · ')
    : tr('ai.card.model.server');

export const modelService = defineAction({
  page: 'ai',
  permission: 'core:workspace:manage',
  id: 'settings.model_service',
  fix: 'change_back',
  description:
    '换成你们自己的模型服务，或者在现在这家换一个主模型。你把接口格式、地址、模型名填好，密钥由人在打开的表单里自己填；存好以后所有单子都用它。',
  use_when: '人要换模型服务、换一家的模型、换主模型，或者要重新填模型的密钥。',
  not_for:
    '不同的单用不同的模型；换看截图的模型；换回服务器自带的模型；备用模型；只是试一下通不通。',
  examples: [
    {
      say: '模型换成我们自己的网关，地址 https://llm.example.com/v1，模型用 model-c',
      args: {
        api: 'openai-completions',
        base_url: 'https://llm.example.com/v1',
        model: 'model-c',
      },
    },
    { say: '主模型换成 model-b', args: { model: 'model-b' } },
    { say: '模型的密钥要换了，我来填', args: {} },
  ],
  input: Type.Object(
    {
      api: Type.Optional({
        ...Gateway.api,
        description: '接口格式；人没说就不写，兼容 OpenAI 的多半是 openai-completions',
      }),
      base_url: Type.Optional({
        ...Gateway.base_url,
        description: '接口地址；人没说就不写，不要编',
      }),
      model: Type.Optional({ ...Gateway.model, description: '模型的名字，用人说的原样' }),
      api_key: Gateway.api_key,
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  by_person: ['api_key'],
  level: 'person',
  on: SPACE,
  ref: null,
  check: async () => null,
  repeat: 'safe',
  prepare: (host) => infoOf(host.proxy),
  async run(tx, ctx, _userId, _w, { rev, ...a }, { prepared }) {
    const now = await gatewayNow(tx);
    const { api = now?.api, base_url = now?.base_url, model = now?.model } = a;
    if (!api || !base_url || !model) throw new ApiFailure(400, 'ai.service_incomplete');
    const next = { ...a, base_url, model, api: api as (typeof MODEL_APIS)[number] };
    await setAiGateway(tx, ctx, prepared as ModelProxyInfo | null, next, rev);
    return { model: model.trim() };
  },
  form: async (_tx, _userId, _w, { api, base_url, model }) => ({ api, base_url, model }),
  card: async (tx, _userId, _w, a) => ({
    text: tr('ai.card.model_service'),
    fields: [
      row('now', modelText(await gatewayNow(tx))),
      ...(a.model ? [row('model', a.model)] : []),
      ...(a.base_url ? [row('address', a.base_url)] : []),
      ...(a.api ? [row('api', tr(`ai.api.${a.api}`))] : []),
    ],
  }),
});

export const serverModel = defineAction({
  ...same,
  id: 'settings.server_model',
  fix: 'change_back',
  description:
    '不用你们自己的模型服务了，换回服务器自带的模型。原来填的密钥会销毁，以后要再用得重新填。',
  use_when: '人说换回默认的模型、用服务器自带的模型。',
  not_for: '换成另一家的模型；不同的单用不同的模型；删掉一条模型分配。',
  examples: [
    { say: '模型换回服务器自带的', args: {} },
    { say: '别用我们自己的网关了，用默认的模型', args: {} },
    { say: '把模型服务恢复成默认', args: {} },
  ],
  input: Type.Object({ rev: Rev }, closed),
  page_only: ['rev'],
  on: SPACE,
  ref: null,
  check: (tx) =>
    refusalFrom(async () => {
      if (!(await gatewayNow(tx))) throw new ApiFailure(409, 'ai.server_model_already');
    }),
  repeat: 'safe',
  prepare: (host) => infoOf(host.proxy),
  async run(tx, ctx, _userId, _w, a, { prepared }) {
    const info = prepared as ModelProxyInfo | null;
    await useServerModel(tx, ctx, info, a.rev);
    return { model: info!.model };
  },
  card: async (tx) => ({
    text: tr('ai.card.server_model'),
    fields: [
      ...beforeAfter(modelText(await gatewayNow(tx)), modelText(null)),
      row('secret', tr('ai.card.server_model.secret')),
    ],
  }),
});

// ---------- 备用模型 ----------

const Backup = SetAiBackupRequest.properties.backup.anyOf[1].properties;
const backupText = (b: Awaited<ReturnType<typeof backupNow>>) =>
  b
    ? [b.model, b.base_url ?? tr('ai.backup.same_place'), b.api && tr(`ai.api.${b.api}`)]
        .filter(Boolean)
        .join(' · ')
    : tr('ai.backup.none');

export const backupModel = defineAction({
  page: 'ai',
  permission: 'core:workspace:manage',
  id: 'settings.ai_backup',
  fix: 'change_back',
  description:
    '设一个备用模型，或者改它：主力模型一直没有回答的时候换成它，主力模型好了自己换回去。和主力模型同一家的只要模型名；另一家的你把接口格式、地址填好，密钥由人在打开的表单里自己填。',
  use_when: '人要设备用模型、换一个备用模型，或者要重新填备用模型的密钥。',
  not_for: '换主力模型；快的模型；不同的单用不同的模型；不要备用模型了。',
  examples: [
    { say: '备用模型用 model-b', args: { model: 'model-b' } },
    {
      say: '主力模型不行的时候换成另一家的 model-d，地址 https://backup.example.com/v1',
      args: {
        model: 'model-d',
        api: 'openai-completions',
        base_url: 'https://backup.example.com/v1',
      },
    },
    { say: '备用模型的密钥换了，我重新填一下', args: {} },
  ],
  input: Type.Object(
    {
      model: Type.Optional({ ...Backup.model, description: '备用模型的名字，用人说的原样' }),
      api: Type.Optional({
        ...Gateway.api,
        description: '另一家的接口格式；和主力模型同一家就不写',
      }),
      base_url: Type.Optional({
        ...Gateway.base_url,
        description: '另一家的接口地址；和主力模型同一家就不写，不要编',
      }),
      api_key: Backup.api_key,
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rev'],
  by_person: ['api_key'],
  level: 'person',
  on: SPACE,
  ref: null,
  check: async () => null,
  repeat: 'safe',
  prepare: (host) => infoOf(host.proxy),
  async run(tx, ctx, _userId, _w, { rev, model, ...a }, { prepared }) {
    if (!model) throw new ApiFailure(400, 'ai.model_required');
    await setAiBackup(
      tx,
      ctx,
      prepared as ModelProxyInfo | null,
      { ...a, model, api: a.api as (typeof MODEL_APIS)[number] | undefined },
      rev,
    );
    return { model: model.trim() };
  },
  form: async (tx, _userId, _w, { api, base_url, model }) => {
    const now = await backupNow(tx);
    // 换了名字、没说在哪家的，照现在填的那家
    const place = base_url || api ? { api, base_url } : now;
    return {
      model: model ?? now?.model,
      api: place?.api ?? undefined,
      base_url: place?.base_url ?? undefined,
    };
  },
  card: async (tx, _userId, _w, a) => ({
    text: tr('ai.card.backup'),
    fields: [
      row('now', backupText(await backupNow(tx))),
      ...(a.model ? [row('model', a.model)] : []),
      ...(a.base_url ? [row('address', a.base_url)] : []),
      ...(a.api ? [row('api', tr(`ai.api.${a.api}`))] : []),
    ],
  }),
});

export const noBackupModel = defineAction({
  ...same,
  id: 'settings.no_ai_backup',
  fix: 'change_back',
  description:
    '不要备用模型了：以后主力模型没有回答，AI 就先停下。另外填过地址的，存着的密钥会销毁，以后要再用得重新填。',
  use_when: '人说不要备用模型了、去掉备用模型。',
  not_for: '换一个备用模型；换主力模型。',
  examples: [
    { say: '备用模型不要了', args: {} },
    { say: '把备用模型去掉，主力的不行就停着', args: {} },
    { say: '以后不用备用模型了', args: {} },
  ],
  input: Type.Object({ rev: Rev }, closed),
  page_only: ['rev'],
  on: SPACE,
  ref: null,
  check: (tx) =>
    refusalFrom(async () => {
      if (!(await backupNow(tx))) throw new ApiFailure(409, 'ai.no_backup_already');
    }),
  async run(tx, ctx, _userId, _w, a) {
    const was = await backupNow(tx);
    await setAiBackup(tx, ctx, null, null, a.rev);
    return { model: was!.model };
  },
  card: async (tx) => ({
    text: tr('ai.card.no_backup'),
    fields: beforeAfter(backupText(await backupNow(tx)), backupText(null)),
  }),
});
