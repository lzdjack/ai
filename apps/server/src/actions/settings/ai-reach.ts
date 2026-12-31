// 全局 AI：AI 同事的电脑能访问哪些网址、放行被拦下的一次、看截图用哪个模型，都先确认；试一下模型直接做。密钥由人在
// 页面上填，AI 看不到，也不能把带密钥的规则换到别的地址去。
import {
  AiEgressKindSchema,
  UpdateAiEgressRequest,
  type AiEgressKind,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { aiWaker } from '../../ai/wake.ts';
import {
  plannedEgress,
  saveEgress,
  siteName,
  type EgressChange,
  type EgressSite,
} from '../../service/ai-egress-service.ts';
import { assertReleasable, releasable, releaseBlocked } from '../../service/ai-guard-service.ts';
import {
  keepTry,
  modelNow,
  saveVision,
  triedModel,
  triedVision,
  visionNow,
} from '../../service/ai-settings-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { namedIn } from '../../service/named.ts';
import type { SecretColumns } from '../../service/secrets.ts';
import { defineAction, refusalFrom, type TargetKind } from '../define.ts';
import { ACTING_USER, beforeAfter, ID, list, Rev, row, said } from './targets.ts';
import { SPACE } from '../space.ts';

const closed = { additionalProperties: false };
const same = { page: 'ai', permission: 'core:workspace:manage', on: SPACE, ref: null } as const;

// ---------- 能访问的网址 ----------

const Rule = UpdateAiEgressRequest.properties.rules.items.properties;
const RuleRow = Type.Omit(UpdateAiEgressRequest.properties.rules.items, ['secret_value'], closed);
const site = {
  path_prefix: Type.Optional(
    Type.String({
      ...Rule.path_prefix,
      description: '只放这个开头的路径，以 / 开头；没说就不写，整站都放',
    }),
  ),
  write: Type.Optional(
    Type.Boolean({ description: 'true 能提交、修改、删除；人没说能改就不写，只能读' }),
  ),
  kinds: Type.Optional(
    Type.Array(AiEgressKindSchema, {
      minItems: 1,
      uniqueItems: true,
      description:
        '哪种电脑能用：task 修单和跑测试的，scratch 随手试东西的，personal 个人电脑（只有本机和内网地址才要写）。没说就不写，只给 task',
    }),
  ),
  note: Type.Optional(Type.String({ ...Rule.note, description: '人说了拿来做什么才写' })),
};
const Host = (description: string) => Type.String({ ...Rule.host, description });

const kindsText = (kinds: readonly AiEgressKind[]) => list(kinds.map((k) => tr(`aeg.kind.${k}`)));
const siteText = (r: EgressSite) =>
  tr(`ai.card.sites.site${r.secret_env ? '_key' : ''}`, {
    method: tr(r.write ? 'aeg.write' : 'aeg.read'),
    kinds: kindsText(r.kinds),
    env: r.secret_env ?? '',
  });

type Plan = Awaited<ReturnType<typeof plannedEgress>>;
/** 一条一行，没变的不写 */
function siteChanges({ now, next }: Plan) {
  const was = new Map(now.rules.map((r) => [r.id, r]));
  const kept = new Set(next.rules.map((r) => r.id));
  const text = (r: EgressSite) => `${siteName(r)} ${siteText(r)}${r.note && `（${r.note}）`}`;
  return [
    ...next.rules.flatMap((r) => {
      const old = r.id ? was.get(r.id) : undefined;
      if (!old) return [row('added', text(r))];
      return text(old) === text(r)
        ? []
        : [row('changed', tr('ai.card.change', { now: text(old), after: text(r) }))];
    }),
    ...now.rules.filter((r) => !kept.has(r.id)).map((r) => row('removed', text(r))),
    ...(now.upload_limit_mb === next.upload_limit_mb
      ? []
      : [
          row(
            'upload',
            tr('ai.card.change', {
              now: `${now.upload_limit_mb} MB`,
              after: `${next.upload_limit_mb} MB`,
            }),
          ),
        ]),
  ];
}

export const aiSites = defineAction({
  ...same,
  id: 'settings.ai_sites',
  fix: 'change_back',
  description:
    '改 AI 同事的电脑能访问哪些网址：加、改、删一条，或者改一次最多上传多少。没写在这里的地址，修单用的电脑连不上。',
  use_when: '人说让 AI 能访问某个网站、接口，不让它访问某个地址，或者改上传上限。',
  not_for:
    '填、换密钥（要人自己在「全局 AI」里填）；执行器连接云匠的地址；让 AI 做某类事要不要先问；读一个连接器里的仓库。',
  examples: [
    {
      say: '让 AI 修单的时候能访问 registry.npmjs.org',
      args: { add: [{ host: 'registry.npmjs.org' }] },
    },
    {
      say: 'AI 随手试东西时也能连 api.example.com 了，还可以提交',
      args: { change: [{ site: 'api.example.com', kinds: ['task', 'scratch'], write: true }] },
    },
    {
      say: 'api.example.com 不让 AI 访问了，上传上限改成 10 MB',
      args: { remove: ['api.example.com'], upload_limit_mb: 10 },
    },
  ],
  input: Type.Object(
    {
      add: Type.Optional(
        Type.Array(
          Type.Object(
            { host: Host('主机名，可以带端口，不带 https:// 和路径；人没说清楚就先问'), ...site },
            closed,
          ),
          { minItems: 1, maxItems: 20 },
        ),
      ),
      change: Type.Optional(
        Type.Array(
          Type.Object(
            {
              site: said('改哪一条：主机名，同一个主机有几条时连路径一起写'),
              host: Type.Optional(Host('换成哪个主机；没说换地址就不写')),
              ...site,
            },
            closed,
          ),
          { minItems: 1, maxItems: 20 },
        ),
      ),
      remove: Type.Optional(
        Type.Array(said('删哪一条，写法和改的一样'), { minItems: 1, maxItems: 20 }),
      ),
      upload_limit_mb: Type.Optional(
        Type.Integer({
          ...UpdateAiEgressRequest.properties.upload_limit_mb,
          description: '一次请求最多上传多少 MB；没说就不写',
        }),
      ),
      rules: Type.Optional(Type.Array(RuleRow, { maxItems: 200 })),
      secrets: Type.Optional(Type.Record(Type.String(), Rule.secret_value)),
      rev: Rev,
    },
    closed,
  ),
  page_only: ['rules', 'rev'],
  by_person: ['secrets'],
  level: 'confirm',
  check: (tx, _userId, _w, a) =>
    refusalFrom(async () => {
      if (!a) return;
      if (!['add', 'change', 'remove', 'upload_limit_mb', 'rules'].some((k) => k in a))
        throw new ApiFailure(400, 'action.nothing_said');
      await plannedEgress(tx, a as EgressChange);
    }),
  repeat: 'safe',
  prepare: async (host, who, _w, a): Promise<Record<string, SecretColumns>> =>
    a.secrets
      ? host.vault.setting(
          who,
          'seal',
          Object.fromEntries(Object.entries(a.secrets).map(([k, value]) => [k, { value }])),
        )
      : {},
  async run(tx, ctx, userId, _w, a, { prepared }) {
    const plan = await plannedEgress(tx, a as EgressChange);
    await saveEgress(tx, ctx, userId, plan.next, prepared, a.rev);
    const what = siteChanges(plan).map((x) => `${x.label} ${x.value}`);
    return { what: what.length ? what.join('；') : tr('ai.card.same') };
  },
  async card(tx, _userId, _w, a) {
    const rows = siteChanges(await plannedEgress(tx, a as EgressChange));
    return {
      text: tr('ai.card.sites'),
      fields: rows.length ? rows : [row('changes', tr('ai.card.same'))],
    };
  },
});

/** 页面送来的整张表：密钥单独拿出来，不和别的混在一起 */
export function sitesArgs({ rules, ...rest }: UpdateAiEgressRequest) {
  const secrets = Object.fromEntries(
    rules.flatMap((r, i) => (r.secret_value ? [[String(i), r.secret_value]] : [])),
  );
  return {
    ...rest,
    rules: rules.map((r) => {
      const { ...row } = r;
      delete row.secret_value;
      return row;
    }),
    ...(Object.keys(secrets).length ? { secrets } : {}),
  };
}

// ---------- 放行被拦下的一次 ----------

type Blocked = Awaited<ReturnType<typeof releasable>>[number] & { projectId: null };
/** 自己看得到的：能管空间的人是全部 */
const BLOCKED: TargetKind<Blocked> = {
  type: 'ai_blocked_action',
  async find(tx, ref, lock) {
    const { rows } = await tx.execute<{ id: string }>(ACTING_USER);
    const all = await releasable(tx, rows[0]!.id, ID.test(ref) ? ref : null, lock);
    // 同一件事被拦几次，放行哪一次都一样，用最近的
    const each = [...new Map(all.map((b) => [b.name, b] as const).reverse()).values()].reverse();
    return { ...namedIn(each, ref, 'ai.blocked'), projectId: null };
  },
};

export const releaseAiAction = defineAction({
  id: 'settings.release_ai_action',
  fix: 'allowed',
  page: 'ai',
  description:
    '把 AI 被拦下的一件事放行一次：下次做一模一样的才放，用掉就没了。以后要不要先问不变。能力开关和底线拦下的放不了。',
  use_when: '人看了被拦下的记录，说这一次可以做。',
  not_for: '让某类事以后都不用问、改安全规则；点一张正在等的确认卡；收回放行规则。',
  examples: [
    { say: '刚才被拦下的清理旧分支，这次放行', args: { blocked: '清理旧分支' } },
    { say: '给客户群发通知那个可以做，放行一次', args: { blocked: '给客户群发通知' } },
    { say: '清理旧分支被拦了，放它做这一次', args: { blocked: '清理旧分支' } },
  ],
  input: Type.Object(
    {
      blocked: said('哪一件被拦下的事，用被拦记录里写的名字；不止一件就先问'),
      strong_auth: Type.Optional(Type.Boolean()),
    },
    closed,
  ),
  page_only: ['strong_auth'],
  level: 'confirm',
  permission: null,
  on: BLOCKED,
  ref: 'blocked',
  check: (tx, userId, b, a) =>
    refusalFrom(() => assertReleasable(tx, userId, b, a?.strong_auth === true)),
  async run(tx, ctx, userId, b, _a, { client, host }) {
    const wake = await releaseBlocked(tx, ctx, userId, b, client);
    // 通知比提交先到也不要紧：会话那边每秒自己再看一次
    if (wake) aiWaker(host.db).wake(wake);
    return { what: b.action };
  },
  card: async (_tx, _userId, b) => ({
    text: tr('ai.card.release', { what: b.action }),
    fields: [
      ...(b.detail ? [row('arguments', b.detail)] : []),
      ...beforeAfter(tr('ai.card.release.now'), tr('ai.card.release.after')),
    ],
  }),
});

// ---------- 模型 ----------

export const aiVision = defineAction({
  ...same,
  id: 'settings.ai_vision',
  fix: 'change_back',
  description:
    '让一个模型看工单里的截图，或者不让它看。打开前先发一张小图试，看得对才打开；换了模型服务要重新试。',
  use_when: '人说让某个模型看截图、换个能看图的模型，或者别把截图发给模型。',
  not_for: '换模型服务、填密钥；不同的单用哪个模型修；只是试模型通不通。',
  examples: [
    { say: '让 model-a 看截图', args: { model: 'model-a', on: true } },
    { say: '别再把截图发给 model-b 了', args: { model: 'model-b', on: false } },
    { say: '看图的模型加上 model-a', args: { model: 'model-a', on: true } },
  ],
  input: Type.Object(
    {
      model: Type.String({ minLength: 1, maxLength: 200, description: '模型的名字，用人说的原样' }),
      on: Type.Boolean({ description: 'true 让它看，false 不让它看' }),
    },
    closed,
  ),
  level: 'confirm',
  no_rev: 'pick',
  check: async () => null,
  repeat: 'safe',
  prepare: (host, who, _w, a) => triedVision(host.db, host.proxy, who, a),
  async run(tx, ctx, _userId, _w, a, { prepared }) {
    const { tried } = prepared as Awaited<ReturnType<typeof triedVision>>;
    await saveVision(tx, ctx, a, prepared as Awaited<ReturnType<typeof triedVision>>);
    const { error = null, said: read = null } = tried ?? {};
    const state = !a.on ? 'off' : !error ? 'on' : error === 'wrong_digits' ? 'wrong' : 'failed';
    return {
      what: tr(`ai.card.vision.${state}`, { model: a.model.trim(), error: error ?? '' }),
      error,
      said: read,
    };
  },
  async card(tx, _userId, _w, a) {
    const vision = await visionNow(tx);
    const model = a.model.trim();
    return {
      text: tr(a.on ? 'ai.card.vision' : 'ai.card.vision.stop', { model }),
      fields: beforeAfter(
        vision.length ? list(vision) : tr('ai.card.vision.none'),
        tr(a.on ? 'ai.card.vision.after_on' : 'ai.card.vision.after_off', { model }),
      ),
    };
  },
});

export const tryAi = defineAction({
  ...same,
  id: 'settings.try_ai',
  fix: 'none',
  description: '给现在用的模型发一个很短的请求，看通不通、要多久。结果留在「全局 AI」给大家看。',
  use_when: '人问模型通不通、能不能用，或者说再试一下。',
  not_for: '换模型、换密钥；比较哪个模型修得好；测试连接器。',
  examples: [
    { say: '试一下模型通不通', args: {} },
    { say: '现在的模型还能用吗，测一下', args: {} },
    { say: 'AI 的模型再试一次', args: {} },
  ],
  input: Type.Object({}, closed),
  level: 'direct',
  check: async () => null,
  repeat: 'safe',
  prepare: (host, who) => triedModel(host.db, host.proxy, who),
  async run(tx, ctx, _userId, _w, _a, { prepared }) {
    const r = prepared as Awaited<ReturnType<typeof triedModel>>;
    await keepTry(tx, ctx, r);
    const what = r.ok
      ? tr('ai.card.try.ok', { ms: r.ms })
      : tr('ai.card.try.failed', { error: r.error ?? '' });
    return { what, try: r };
  },
  card: async (tx) => ({
    text: tr('ai.card.try'),
    fields: [row('model', (await modelNow(tx)) ?? tr('ai.card.ai.server'))],
  }),
});
