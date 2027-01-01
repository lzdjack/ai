// 页面上的动作也是操作（docs/10 §3.6）：打开一页、打开一张事项并停在某个标签、事项列表换一种筛法。都不改东西；做完交出「打开哪里」
// （OpenAt），界面照它真的打开，没有界面的由 AI 那一层换成一个能打开的地址。
import {
  fieldFilterText,
  isMine,
  ITEM_TABS,
  ITEM_PHASES,
  WORKBENCH_PAGES,
  type AiOpen,
  type ItemFilterAt,
  type ItemTab,
} from '@cloudcraft/core-protocol';
import { isNull, sql } from 'drizzle-orm';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { tickets } from '../../db/schema/index.ts';
import { tr } from '../../service/i18n.ts';
import { ApiFailure } from '../../service/errors.ts';
import { fieldsNamed, filtersSaid } from '../../service/item-field-service.ts';
import { kindIn, kindsNow } from '../../service/item-kind-service.ts';
import { namedIn, projectNamed } from '../../service/named.ts';
import { fieldsToFilterBy } from '../../service/source-field-service.ts';
import { ticketNo, ticketRows } from '../../service/ticket-service.ts';
import { defineAction, refusalFrom, type ActionCard } from '../define.ts';
import { itemCard, ItemRef, TICKET_AS_IS } from '../item/ticket.ts';
import { list, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';

const closed = { additionalProperties: false };
const looks = {
  page: 'tickets',
  level: 'direct',
  looks: true,
  fix: 'none',
  permission: null,
} as const;
const cardOf = (what: string): ActionCard => ({ text: tr('ai.card.open', { what }), fields: [] });
const pageName = (page: string) => tr(`action.page.${page}`);

/** 能停在某个项目上的那一页 */
const ofProject = (a: { page: string; project?: string | undefined }) =>
  a.page === 'projects' ? a.project : undefined;
const placeName = (a: { page: string; project?: string | undefined }) => {
  const project = ofProject(a);
  return project ? `${pageName(a.page)} · ${project}` : pageName(a.page);
};

export const openPage = defineAction({
  ...looks,
  id: 'page.open',
  description:
    '在人的屏幕上打开工作台的一页。tickets 是事项列表，releases 发布，skills 技能，plugins 插件市场，colleague AI 同事；设置里的：projects 项目、ai 全局 AI、runners 执行器、connectors 连接器、sources 来源采集、members 成员与身份、account 我的账号、notify 通知。',
  use_when: '人说打开、去、带我到某一页，或者问某个设置在哪里、想自己去看。',
  not_for: '打开某一张单；筛选事项列表；人要的是把事情做掉，那就直接做，不用先打开页面。',
  examples: [
    { say: '打开执行器设置', args: { page: 'runners' } },
    { say: '带我去插件市场看看', args: { page: 'plugins' } },
    { say: '商城的项目设置在哪，帮我打开', args: { page: 'projects', project: '商城' } },
  ],
  input: Type.Object(
    {
      page: Type.Enum([...WORKBENCH_PAGES], { description: '哪一页' }),
      project: Type.Optional(said('只用在 projects：停在哪个项目，用人说的名字')),
    },
    closed,
  ),
  on: SPACE,
  ref: null,
  check: (tx, _userId, _w, a) =>
    refusalFrom(async () => a && ofProject(a) && projectNamed(tx, ofProject(a)!, 'project.named')),
  async run(tx, _ctx, _userId, _w, a) {
    const project = ofProject(a);
    const name = placeName(a);
    return {
      page: name,
      open: {
        page: a.page,
        ...(project ? { project_id: await projectNamed(tx, project, 'project.named') } : {}),
        name,
      } satisfies AiOpen,
    };
  },
  card: async (_tx, _userId, _w, a) => cardOf(placeName(a)),
});

const tabName = (tab: ItemTab) => tr(`page.tab.${tab}`);

export const openItem = defineAction({
  ...looks,
  id: 'page.open_item',
  description:
    '在人的屏幕上打开一张事项，停在某个标签：chat 对话，code 代码改动，evidence 证据，log 执行日志，release 发布。',
  use_when:
    '人说打开某张单、看它的代码改动、证据、日志或发布进度，或者已经打开着、要切到另一个标签。',
  not_for: '人只是问这张单怎么样了，直接回答；把单子发到他的电脑上；打回、审核这些要做的事。',
  examples: [
    { say: '打开 M-8 的代码改动', args: { item: 'M-8', tab: 'code' } },
    { say: '把 M-12 打开给我看看', args: { item: 'M-12' } },
    { say: '切到 M-3 的执行日志', args: { item: 'M-3', tab: 'log' } },
  ],
  input: Type.Object(
    {
      item: ItemRef,
      tab: Type.Optional(
        Type.Enum([...ITEM_TABS], { description: '停在哪个标签；人没说就不写，停在对话' }),
      ),
    },
    closed,
  ),
  on: TICKET_AS_IS,
  ref: 'item',
  check: async () => null,
  async run(_tx, _ctx, _userId, t, a) {
    const tab = a.tab ?? 'chat';
    const no = ticketNo(t);
    return {
      item: no,
      title: t.title,
      status: t.status,
      tab: tabName(tab),
      open: {
        page: 'tickets',
        ticket_id: t.id,
        tab,
        name: `${no} · ${tabName(tab)}`,
      } satisfies AiOpen,
    };
  },
  card: async (_tx, _userId, t) => itemCard('page.open_item', t),
});

interface FilterSaid {
  scope?: 'mine' | 'all' | undefined;
  kind?: string | undefined;
  phase?: ItemFilterAt['phase'] | undefined;
  label?: string | undefined;
  fields?:
    | {
        field: string;
        values?: string[] | undefined;
        from?: string | undefined;
        to?: string | undefined;
      }[]
    | undefined;
}

async function kindOf(tx: Tx, said: string) {
  const k = kindIn(await kindsNow(tx), said, true);
  return { kind: k.kind, kind_name: k.name };
}

type SaidField = NonNullable<FilterSaid['fields']>[number];
/** 说的哪几个是团队自己加的字段（只有一种有的，就连种类一起筛），剩下的是原单带来的 */
async function teamFields(tx: Tx, all: SaidField[], kind: string | undefined) {
  const source: SaidField[] = [];
  const filters: NonNullable<ItemFilterAt['item_fields']> = [];
  let of = kind;
  for (const x of all) {
    const found = await fieldsNamed(tx, x.field, of);
    if (!found.length && !x.from && !x.to) source.push(x);
    else if (found.length !== 1)
      throw new ApiFailure(422, `item_field.${found.length ? 'which_kind' : 'filter_odd'}`, {
        name: x.field,
      });
    else {
      of = found[0]!.kind;
      filters.push(...(await filtersSaid(tx, of, found[0]!.f, x)));
    }
  }
  return { own: { filters, kind: filters.length ? await kindOf(tx, of!) : undefined }, source };
}

/** 人说的名字换成是哪个字段、哪几个值；找不到的说出有哪些 */
async function filterOf(tx: Tx, a: FilterSaid): Promise<ItemFilterAt> {
  const kind = a.kind ? await kindOf(tx, a.kind) : undefined;
  const { own, source } = await teamFields(tx, a.fields ?? [], kind?.kind);
  const labels = a.label
    ? (
        await tx.execute<{ name: string }>(
          sql`select distinct unnest(${tickets.labels}) as name from ${tickets} where ${isNull(tickets.deletedAt)} order by 1`,
        )
      ).rows.map(({ name }) => ({ id: name, name }))
    : [];
  const all = source.length
    ? (await fieldsToFilterBy(tx)).items.map((f) => ({ ...f, id: `${f.connector_id}:${f.key}` }))
    : [];
  return {
    scope: a.scope ?? 'all',
    ...(kind ?? own.kind ?? { kind: null }),
    phase: a.phase ?? null,
    label: a.label ? namedIn(labels, a.label, 'page.label').name : null,
    ...(own.filters.length ? { item_fields: own.filters } : {}),
    fields: source.map(({ field, values = [] }) => {
      const f = namedIn(all, field, 'page.field');
      const options = f.options.map((o) => ({ ...o, name: o.text || tr('page.field_empty') }));
      return {
        connector_id: f.connector_id,
        key: f.key,
        name: f.name,
        values: values.map((v) => {
          const { id, text } = namedIn(options, v, 'page.value');
          return { id, text };
        }),
      };
    }),
  };
}

const filterName = (f: ItemFilterAt) =>
  list([
    tr(`page.scope.${f.scope}`),
    ...(f.kind ? [f.kind_name ?? f.kind] : []),
    ...(f.phase ? [tr(`phase.${f.phase}`)] : []),
    ...(f.label ? [f.label] : []),
    ...(f.item_fields ?? []).map((x) => `${x.name} ${x.text}`),
    ...f.fields.map(
      (x) => `${x.name} ${x.values.map((v) => v.text || tr('page.field_empty')).join('/')}`,
    ),
  ]);

/** 告诉 AI 的前几张 */
const SHOWN = 10;

export const filterItems = defineAction({
  ...looks,
  id: 'page.filter',
  description:
    '把人屏幕上的事项列表换成只看某些：只看我的或全部、种类（Bug、需求和团队自己加的）、状态（没开始、进行中、等人、做完了）、标签、团队自己加的字段（数字和日期能说从几到几）、原单带来的字段。每次都是整个换掉，没写的那几项就不筛；什么都不写就是看全部。',
  use_when: '人说列表里只看某些单、按什么筛一下，或者把筛选去掉。',
  not_for: '人只是问有几张、是哪几张，直接查了回答；打开某一张。',
  examples: [
    { say: '事项列表只看我的 bug', args: { scope: 'mine', kind: 'Bug' } },
    { say: '把筛选去掉，看全部', args: {} },
    { say: '列表里只留需求', args: { kind: '需求' } },
    { say: '只看还没开始的', args: { phase: 'todo' } },
    {
      say: '性能优化里只看现在 5 秒以上的',
      args: { kind: '性能优化', fields: [{ field: '现在几秒', from: '5' }] },
    },
  ],
  input: Type.Object(
    {
      scope: Type.Optional(
        Type.Enum(['mine', 'all'], { description: 'mine 只看我的；不写就是 all 全部' }),
      ),
      kind: Type.Optional(said('哪一种，用人说的名字，例如「Bug」「需求」「性能优化」')),
      phase: Type.Optional(
        Type.Enum([...ITEM_PHASES], {
          description: 'todo 没开始，doing 进行中，waiting 在等人，done 做完了',
        }),
      ),
      label: Type.Optional(said('哪个标签，用人说的名字')),
      fields: Type.Optional(
        Type.Array(
          Type.Object(
            {
              field: said('哪个字段：团队自己加的，例如「现在几秒」，或者原单上的，例如「模块」'),
              values: Type.Optional(
                Type.Array(said('要看的值，几个是「或」；没填的写「没填」'), {
                  minItems: 1,
                  maxItems: 20,
                }),
              ),
              from: Type.Optional(said('团队自己加的数字、日期：从多少，日期写 2026-10-01 这样')),
              to: Type.Optional(said('到多少')),
            },
            closed,
          ),
          { maxItems: 10 },
        ),
      ),
    },
    closed,
  ),
  on: SPACE,
  ref: null,
  check: (tx, _userId, _w, a) => refusalFrom(async () => a && filterOf(tx, a)),
  async run(tx, _ctx, userId, _w, a) {
    const filter = await filterOf(tx, a);
    const { items } = await ticketRows(tx, userId, {
      ...(filter.kind ? { kind: filter.kind } : {}),
      ...(filter.phase ? { phase: filter.phase } : {}),
      ...(filter.label ? { label: filter.label } : {}),
      item_field: (filter.item_fields ?? []).map(fieldFilterText),
      field: filter.fields.flatMap((f) =>
        f.values.map((v) => [f.connector_id, f.key, v.id].map(encodeURIComponent).join(':')),
      ),
    });
    const found = filter.scope === 'mine' ? items.filter(isMine) : items;
    return {
      filter: filterName(filter),
      found: found.length,
      first: found.slice(0, SHOWN).map((t) => ({ item: t.no, title: t.title, status: t.status })),
      open: {
        page: 'tickets',
        filter,
        name: `${pageName('tickets')} · ${filterName(filter)}`,
      } satisfies AiOpen,
    };
  },
  card: async (tx, _userId, _w, a) =>
    cardOf(`${pageName('tickets')} · ${filterName(await filterOf(tx, a))}`),
});
