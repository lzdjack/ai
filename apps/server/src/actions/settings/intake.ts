// 来源采集：试采直接做；改自动采集规则先确认；改显示哪些字段做完能撤回。AI 只说要改的几项，没说的照旧；页面送来整条。
import {
  FIELD_UNMATCHED,
  PreviewTriggerRequest,
  SaveTicketFieldsRequest,
  SaveTriggerRequest,
  type FieldCondition,
  type SourceFieldDef,
  type TicketField,
  type TriggerPreview,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { Type, type Static } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { environments, projects } from '../../db/schema/index.ts';
import { ApiFailure } from '../../service/errors.ts';
import { inWorkspace } from '../../service/iam-service.ts';
import { tr } from '../../service/i18n.ts';
import {
  checkedCondition,
  collectable,
  conditionKeys,
  ruleAsSaved,
  rulesOf,
  savedRule,
  saveTrigger,
} from '../../service/intake-service.ts';
import { namedIn } from '../../service/named.ts';
import { ticketSourceOf } from '../../service/plugins.ts';
import {
  needsDefs,
  plannedFields,
  saveTicketFields,
  type FieldsChange,
} from '../../service/source-field-service.ts';
import { typesIn } from '../../service/workspace-connectors.ts';
import { defineAction, refusalFrom, type ActionHost } from '../define.ts';
import {
  changedNames,
  changes,
  list,
  row,
  said,
  TICKET_SOURCE,
  undoOf,
  type Change,
} from './targets.ts';

const closed = { additionalProperties: false };
type Source = Awaited<ReturnType<typeof TICKET_SOURCE.find>>;

const Which = said('哪个收单的连接器，用人说的名字；不止一个就先问');
/** 说话时怎么指一条规则、怎么改它收哪些单；试采和改规则用同一套说法 */
const Asked = {
  project: Type.Optional(
    said('哪个项目的规则；没指定项目的那条写「不分项目」。这个连接器只有一条规则时可以不写'),
  ),
  condition: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), {
      description:
        '收哪些单，只写要改的几项，没写的照旧；键是这种平台的条件名，写错了会告诉你有哪几项',
    }),
  ),
  fields: Type.Optional(
    Type.Array(
      Type.Object(
        {
          field: said('字段的名字，要先带过来的才能用'),
          values: Type.Array(Type.String({ maxLength: 500 }), {
            maxItems: 50,
            description:
              '是其中之一就收，写选项的名字；「没填」也算一个。空的就是去掉这个字段的条件',
          }),
        },
        closed,
      ),
      { minItems: 1, maxItems: 20, description: '按平台上的字段挑单；没说的字段照旧' },
    ),
  ),
};
type Asked = Static<ReturnType<typeof Type.Object<typeof Asked>>>;

/** 说的是哪条规则：编号、「不分项目」、项目的名字；都没说就要只有一条 */
async function ruleProject(tx: Tx, c: Source, wanted: string | undefined) {
  const any = { id: '', name: tr('ai.card.any_project') };
  const all = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(isNull(projects.deletedAt))
    .orderBy(asc(projects.name));
  if (wanted) return namedIn([any, ...all], wanted, 'project.named');
  const has = (await rulesOf(tx, c.id)).map(
    (t) => [any, ...all].find((p) => p.id === (t.projectId ?? '')) ?? any,
  );
  if (has.length === 1) return has[0]!;
  throw new ApiFailure(409, 'trigger.project_needed', {
    names: list((has.length ? has : [any, ...all]).map((p) => p.name)),
  });
}

/** 字段条件换成平台上的编号；说到的字段整个换掉，没说到的不动 */
function fieldConditions(
  now: FieldCondition[],
  asked: Asked['fields'],
  picked: TicketField[],
): FieldCondition[] {
  const next = new Map(now.map((f) => [f.key, f]));
  for (const { field, values } of asked ?? []) {
    const { id: key } = namedIn(
      picked.map((f) => ({ id: f.key, name: f.name })),
      field,
      'connector.field',
    );
    const blank = { id: '', name: tr('sf.not_filled') };
    const options = picked.find((f) => f.key === key)!.options ?? [];
    const all = [blank, ...options.map((o) => ({ id: o.id, name: o.text }))];
    if (!values.length) next.delete(key);
    else
      next.set(key, {
        key,
        values: values.map((v) => {
          const x = namedIn(all, v, 'connector.option');
          return { id: x.id, text: x.id && x.name };
        }),
      });
  }
  return [...next.values()];
}

/** 改完是什么样；条件的每一项先对一遍，没填完整的说得出缺哪几项 */
async function plannedRule(
  tx: Tx,
  host: ActionHost,
  c: Source,
  a: Asked & { rule?: PreviewTriggerRequest | SaveTriggerRequest },
) {
  const plugin = ticketSourceOf(await typesIn(tx, host.connectors), c.pluginId);
  if (a.rule) {
    const projectId = a.rule.project_id ?? null;
    const saved = await savedRule(tx, c.id, projectId);
    return {
      name: '',
      was: saved && ruleAsSaved(saved),
      rule: { ...a.rule, project_id: projectId },
      condition: checkedCondition(plugin, a.rule.condition),
    };
  }
  const p = await ruleProject(tx, c, a.project);
  const saved = await savedRule(tx, c.id, p.id || null);
  const was = saved && ruleAsSaved(saved);
  const known = conditionKeys(plugin);
  const odd = Object.keys(a.condition ?? {}).filter((k) => !known.includes(k));
  if (odd.length)
    throw new ApiFailure(400, 'trigger.condition_unknown', {
      said: list(odd),
      names: known.length ? list(known) : tr('ai.card.empty'),
    });
  const condition = checkedCondition(plugin, { ...was?.condition, ...a.condition });
  return {
    name: p.name,
    was,
    condition,
    rule: {
      ...was,
      project_id: p.id || null,
      condition,
      field_conditions: fieldConditions(was?.field_conditions ?? [], a.fields, c.ticketFields),
    } as SaveTriggerRequest,
  };
}
type Planned = Awaited<ReturnType<typeof plannedRule>>;

export const trialCollect = defineAction({
  id: 'settings.trial_collect',
  fix: 'none',
  page: 'sources',
  description:
    '照一条采集规则去平台上查一次，看能收到几张、是哪些。只看，不建单也不改规则；可以带上想试的新条件。',
  use_when: '人问这个条件能收到哪些单、试采一次，或者改规则之前想先看看。',
  not_for: '真的去收单；保存采集条件；看已经收进来的单。',
  examples: [
    { say: '商城那条规则试采一次', args: { connector: '示例工单源', project: '商城' } },
    {
      say: '示例工单源不分项目那条，要是只收 tag 是 bug 的，能收到哪些',
      args: { connector: '示例工单源', project: '不分项目', condition: { tag: 'bug' } },
    },
    { say: '看看商城从示例工单源能收到几张单', args: { connector: '示例工单源', project: '商城' } },
  ],
  input: Type.Object(
    { connector: Which, ...Asked, rule: Type.Optional(PreviewTriggerRequest) },
    closed,
  ),
  page_only: ['rule'],
  level: 'direct',
  permission: 'core:projects:manage',
  whole_space: true,
  on: TICKET_SOURCE,
  ref: 'connector',
  check: (_tx, _userId, c) => refusalFrom(async () => collectable(c)),
  repeat: 'safe',
  async prepare(host, who, c, a): Promise<TriggerPreview> {
    const { rule } = await inWorkspace(host.db, who.userId, who.ws, (tx) =>
      plannedRule(tx, host, c, a as Asked),
    );
    const { condition, field_conditions, project_id } = a.rule ?? rule;
    return host.vault.setting(who, 'preview', {
      connector: c.id,
      condition,
      field_conditions,
      project_id,
    });
  },
  async run(_tx, _ctx, _userId, c, _a, { prepared }) {
    const preview = prepared as TriggerPreview;
    return {
      connector: c.name,
      what: preview.total
        ? tr('ai.card.trial.found', { count: preview.total })
        : tr('ai.card.trial.none'),
      preview,
    };
  },
  card: async (_tx, _userId, c, a) => ({
    text: tr('ai.card.trial', { name: c.name }),
    fields: [row('project', a.project ?? tr('ai.card.trial.only'))],
  }),
});

const Rule = SaveTriggerRequest.properties;
/** 一条规则每一项写成人看的话 */
function ruleRows({ was, rule, condition }: Planned, picked: TicketField[]): Change[] {
  const save = rule as SaveTriggerRequest;
  const none = tr('ai.card.empty');
  const text = (v: unknown) =>
    v === undefined || v === null || v === ''
      ? none
      : typeof v === 'string'
        ? v
        : Array.isArray(v) && v.every((x) => typeof x === 'string')
          ? v.length
            ? list(v)
            : none
          : JSON.stringify(v);
  const fields = (fs: FieldCondition[] = []) =>
    fs.length
      ? fs
          .map(
            (f) =>
              `${picked.find((p) => p.key === f.key)?.name ?? f.key} = ${list(
                f.values.map((v) => (v.id ? v.text : tr('sf.not_filled'))),
              )}`,
          )
          .join('；')
      : none;
  const map = (m?: { default: string | null; values: Record<string, string> }) =>
    m
      ? [
          ...Object.entries(m.values).map(([k, v]) => `${k} → ${v}`),
          tr('ai.card.rule.else', { value: m.default ?? none }),
        ].join('；')
      : none;
  const every = (r?: SaveTriggerRequest | null) =>
    r?.poll_interval_sec ? tr('ai.card.rule.seconds', { n: r.poll_interval_sec }) : none;
  const old = (was?.condition ?? {}) as Record<string, unknown>;
  const all: Change[] = [
    ...[...new Set([...Object.keys(old), ...Object.keys(condition)])].map((k): Change => [
      k,
      text(old[k]),
      text(condition[k]),
    ]),
    [tr('ai.card.f.fields'), fields(was?.field_conditions), fields(save.field_conditions)],
    [tr('ai.card.f.every'), every(was), every(save)],
    [tr('ai.card.f.priority'), map(was?.priority_mapping), map(save.priority_mapping)],
    [tr('ai.card.f.env'), map(was?.env_field_mapping), map(save.env_field_mapping)],
  ];
  return all.filter(([, a, b]) => a !== b);
}

const Mapping = Type.Object(
  {
    default: Type.Optional(Type.Enum(['P0', 'P1', 'P2', 'P3'], { description: '对不上时按哪个' })),
    values: Type.Optional(
      Type.Record(Type.String(), Type.Enum(['P0', 'P1', 'P2', 'P3']), {
        description: '平台上写的 → 这里的优先级；没说的照旧',
      }),
    ),
  },
  closed,
);

interface RuleAsked extends Asked {
  poll_interval_sec?: number;
  priority?: Static<typeof Mapping>;
  default_env?: string;
  rule?: SaveTriggerRequest;
}

/** 收哪些单之外的几项：隔多久、优先级、默认环境 */
async function ruleOf(tx: Tx, host: ActionHost, c: Source, a: RuleAsked): Promise<Planned> {
  const plan = await plannedRule(tx, host, c, a);
  if (a.rule) return plan;
  const rule = { ...(plan.rule as SaveTriggerRequest) };
  if (a.poll_interval_sec) rule.poll_interval_sec = a.poll_interval_sec;
  if (a.priority)
    rule.priority_mapping = {
      default: a.priority.default ?? rule.priority_mapping?.default ?? 'P2',
      values: { ...rule.priority_mapping?.values, ...a.priority.values },
    };
  if (a.default_env) {
    const envs = await tx
      .select({ id: environments.envCode, name: environments.name })
      .from(environments)
      .where(
        and(
          isNull(environments.deletedAt),
          rule.project_id ? eq(environments.projectId, rule.project_id) : undefined,
        ),
      )
      .orderBy(asc(environments.sortOrder));
    const each = [...new Map(envs.map((e) => [e.id, e])).values()];
    rule.env_field_mapping = {
      default: namedIn(each, a.default_env, 'environment.named').id,
      values: rule.env_field_mapping?.values ?? {},
    };
  }
  return { ...plan, rule };
}

export const saveRule = defineAction({
  id: 'settings.collect_rule',
  fix: 'change_back',
  page: 'sources',
  description:
    '改一个项目从某个平台自动收哪些单：条件、按字段挑、隔多久收一次、优先级怎么对、默认在哪个环境复现。没有这条规则就新建一条。只收保存以后才进到这个状态的单，存完马上收一次。',
  use_when: '人说某个项目只收、多收某类单，改收单的间隔，或者让一个项目开始从某个平台收单。',
  not_for: '只想看看能收到哪些；马上收一次；不再收单；让工单上多显示一个平台的字段；连一个新平台。',
  examples: [
    {
      say: '商城从示例工单源只收 tag 是 bug 的单',
      args: { connector: '示例工单源', project: '商城', condition: { tag: 'bug' } },
    },
    {
      say: '示例工单源不分项目的那条改成 5 分钟收一次',
      args: { connector: '示例工单源', project: '不分项目', poll_interval_sec: 300 },
    },
    {
      say: '商城收进来的单，平台上写「紧急」的按 P0',
      args: { connector: '示例工单源', project: '商城', priority: { values: { 紧急: 'P0' } } },
    },
  ],
  input: Type.Object(
    {
      connector: Which,
      ...Asked,
      poll_interval_sec: Type.Optional({
        ...Rule.poll_interval_sec,
        description: '隔多少秒收一次，30 到 3600',
      }),
      priority: Type.Optional(Mapping),
      default_env: Type.Optional(said('单子里没写环境时，默认在哪个环境复现')),
      rule: Type.Optional(SaveTriggerRequest),
    },
    closed,
  ),
  page_only: ['rule'],
  level: 'confirm',
  no_rev: 'checked',
  permission: 'core:projects:manage',
  whole_space: true,
  on: TICKET_SOURCE,
  ref: 'connector',
  check: (_tx, _userId, c, a) =>
    refusalFrom(async () => {
      collectable(c);
      if (a && Object.keys(a).every((k) => k === 'connector' || k === 'project'))
        throw new ApiFailure(400, 'action.nothing_said');
    }),
  async run(tx, ctx, _userId, c, a, { host }) {
    const plan = await ruleOf(tx, host, c, a as RuleAsked);
    const what = changedNames(ruleRows(plan, c.ticketFields));
    const id = await saveTrigger(tx, ctx, c, plan.rule as SaveTriggerRequest, plan.condition);
    return { connector: c.name, what, id };
  },
  async card(tx, _userId, c, a, host) {
    const plan = await ruleOf(tx, host, c, a as RuleAsked);
    return {
      text: tr(plan.was ? 'ai.card.rule' : 'ai.card.rule.new', {
        project: plan.name,
        name: c.name,
      }),
      fields: changes(ruleRows(plan, c.ticketFields)),
    };
  },
});

// ---------- 显示哪些字段 ----------

export const ticketFields = defineAction({
  id: 'settings.ticket_fields',
  page: 'sources',
  description:
    '改收单时从平台上多带哪些字段过来，带来的在工单、筛选和采集规则里都能用；也能改字段条件都对不上的单怎么办。',
  use_when: '人说工单上要显示、不要显示平台的某个字段，或者说对不上规则的单先放着、不收。',
  not_for: '用字段挑哪些单进来（那是改采集规则）；改平台上的字段；改工单页的布局。',
  examples: [
    {
      say: '示例工单源把「所属模块」也带过来',
      args: { connector: '示例工单源', add: ['所属模块'] },
    },
    {
      say: '示例工单源的「客户等级」不用显示了',
      args: { connector: '示例工单源', remove: ['客户等级'] },
    },
    {
      say: '示例工单源里对不上规则的单就不要收了',
      args: { connector: '示例工单源', field_unmatched: 'skip' },
    },
  ],
  input: Type.Object(
    {
      connector: Which,
      add: Type.Optional(
        Type.Array(said('加哪个字段，用平台上的名字'), { minItems: 1, maxItems: 20 }),
      ),
      remove: Type.Optional(Type.Array(said('去掉哪个字段'), { minItems: 1, maxItems: 20 })),
      field_unmatched: Type.Optional(
        Type.Enum(FIELD_UNMATCHED, {
          description: '字段条件都对不上的单：queue 放进「需处理」等人说，skip 不收；没说就不写',
        }),
      ),
      keys: Type.Optional(SaveTicketFieldsRequest.properties.keys),
      was: SaveTicketFieldsRequest.properties.was,
    },
    closed,
  ),
  page_only: ['keys', 'was'],
  level: 'undoable',
  permission: 'core:connectors:manage',
  on: TICKET_SOURCE,
  ref: 'connector',
  check: (_tx, _userId, c, a) =>
    refusalFrom(async () => {
      if (!a) return;
      if (!a.add && !a.remove && !a.field_unmatched && !a.keys)
        throw new ApiFailure(400, 'action.nothing_said');
      if (a.remove) plannedFields(c, { remove: a.remove }, []);
    }),
  repeat: 'safe',
  prepare: async (host, who, c, a): Promise<SourceFieldDef[]> =>
    needsDefs(c, a as FieldsChange) ? host.vault.setting(who, 'fields', c.id) : [],
  async run(tx, ctx, _userId, c, a, { prepared }) {
    const defs = prepared as SourceFieldDef[];
    const saved = await saveTicketFields(
      tx,
      ctx,
      c,
      { ...plannedFields(c, a as FieldsChange, defs), was: a.was },
      defs,
    );
    return { connector: c.name, what: shownFields(saved.ticket_fields), saved };
  },
  undo: undoOf('connectors'),
  card: async (_tx, _userId, c, a) => ({
    text: tr('ai.card.ticket_fields', { name: c.name }),
    fields: [
      row('now', shownFields(c.ticketFields)),
      ...(a.add ? [row('added', list(a.add))] : []),
      ...(a.remove ? [row('removed', list(a.remove))] : []),
      ...(a.field_unmatched ? [row('unmatched', tr(`sf.unmatched.${a.field_unmatched}`))] : []),
    ],
  }),
});

const shownFields = (fs: TicketField[]) =>
  fs.length ? list(fs.map((f) => f.name)) : tr('ai.card.empty');
