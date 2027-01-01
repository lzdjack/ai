// 事项的种类：演示空间里先有的几种，页面上的按钮怎么点。
import type { ItemKind, ItemKindList, TicketDetail } from '@cloudcraft/core-protocol';
import { withWorkspaceTx } from '../../src/db/client.ts';
import { roles } from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import type { PageAt, Ready, Stage } from './action-stages.ts';

/** 例子里说到的两种，和两个本人没有的角色 */
const PERF = { name: '性能优化', prefix: 'P', hint: '页面或接口慢，要改代码才能变快。' };
const WORDS = { name: '文案调整', prefix: 'W', hint: '只改界面上的字。' };

async function withRoles(x: Ready) {
  await withWorkspaceTx(x.db, x.s, async (tx, ctx) => {
    for (const name of ['项目经理', '客服'])
      x.picked.set(name, (await insertRow(tx, ctx, roles, { key: `demo_${name}`, name })).id);
  });
}
async function withKinds(x: Ready) {
  await withRoles(x);
  await x.press('kind.add', PERF);
  await x.press('kind.add', WORDS);
  // 都改过一次，才有前一版可以回
  for (const kind of ['性能优化', 'Bug', '需求'])
    await x.press('kind.edit', { kind, hint: `${kind}：改过的说明` });
}
/** 例子里说到的字段，哪几种有 */
const FIELDS: Record<string, { kind: string; field: string; type: string; options?: string[] }[]> =
  {
    性能优化: [
      { kind: '性能优化', field: '现在几秒', type: 'number' },
      { kind: '性能优化', field: '目标几秒', type: 'number' },
      { kind: '性能优化', field: '影响的页面', type: 'many', options: ['首页', '列表页'] },
    ],
    Bug: [
      { kind: 'Bug', field: '上线日期', type: 'date' },
      { kind: 'Bug', field: '客户', type: 'text' },
    ],
    需求: [
      { kind: '需求', field: '上线日期', type: 'date' },
      { kind: '需求', field: '客户', type: 'text' },
    ],
  };
export async function withFields(x: Ready, but: string[] = []) {
  await withRoles(x);
  await x.press('kind.add', PERF);
  for (const [name, fields] of Object.entries(FIELDS)) {
    const k = (await x.send<ItemKindList>('GET', '/item-kinds')).items.find(
      (k) => k.name === name,
    )!;
    const { prefix, hint, create_roles, edit_roles, version_no: base_version_no } = k;
    const item_fields = fields
      .filter((f) => !but.includes(f.field))
      .map(({ field, type, options }) => ({
        ...{ name: field, type, required: false },
        ...(options && { options: options.map((text) => ({ text })) }),
      }));
    const body = { name, prefix, hint, create_roles, edit_roles, item_fields, base_version_no };
    await x.send('PUT', `/item-kinds/${k.kind}`, body);
  }
}
const onlyTalk = { no_button: true, press: async () => null } satisfies Stage;

const kindOf = async ({ args, get }: Pick<PageAt, 'args' | 'get'>): Promise<ItemKind> =>
  (await get<ItemKindList>('/item-kinds')).items.find((k) => k.name === args.kind)!;
const pickedRoles = ({ args, id }: PageAt, f: string, was: string[]) =>
  (args[f] as string[] | undefined)?.map(id) ?? was;
const specOf = (x: PageAt, was?: ItemKind) => ({
  name: x.args.name ?? was!.name,
  prefix: x.args.prefix ?? was!.prefix,
  hint: x.args.hint ?? was!.hint,
  create_roles: pickedRoles(x, 'create_roles', was?.create_roles ?? []),
  edit_roles: pickedRoles(x, 'edit_roles', was?.edit_roles ?? []),
  item_fields: (was?.item_fields ?? []).filter((f) => f.name !== x.args.drop),
});
/** 撤回也存成新的一版，所以只比内容，不比第几版 */
const now = `select k.kind as t, jsonb_build_object('spec', v.spec, 'off', k.off) as row from item_kinds k
  left join item_kind_versions v on v.item_kind_id = k.id and v.version_no = k.current_version_no
  where k.workspace_id = $1 and k.deleted_at is null order by k.kind`;

export const KIND_STAGES: Record<string, Stage> = {
  'item.set_field': {
    now: 'select jsonb_build_array(t.seq_no, t.item_fields) as row from tickets t where t.workspace_id = $1 order by t.seq_no',
    async ready(x) {
      await withFields(x);
      const { items } = await x.send<ItemKindList>('GET', '/item-kinds');
      const perf = items.find((k) => k.name === '性能优化')!;
      const due = items[0]!.item_fields.find((f) => f.name === '上线日期')!.key;
      await x.su.query("update tickets set kind = $2, no_prefix = 'P' where id = any($1)", [
        [...x.items].filter(([no]) => no.startsWith('P-')).map(([, id]) => id),
        perf.kind,
      ]);
      await x.su.query(
        'update tickets set item_fields = jsonb_build_object($2::text, $3::text) where id = $1',
        [x.items.get('M-8'), due, '2026-12-31'],
      );
    },
    async press({ args, id, get }) {
      const t = await get<TicketDetail>(`/tickets/${id(args.item)}`);
      const f = t.item_fields.find((f) => f.name === args.field)!;
      return {
        url: `/tickets/${t.id}/item-fields/${f.key}`,
        body: { value: args.value, was: f.value },
      };
    },
  },
  // 撤回加的字段只是收起来（以前填的不丢），所以只比还在用的。页面上改字段是改这一种事项，一次存一整份（kind.edit）
  'kind.set_field': {
    ...onlyTalk,
    now: `select t, jsonb_path_query_array(row, '$.spec.item_fields[*] ? (!exists(@.off))') as row from (${now}) k`,
    async ready(x) {
      await withFields(x, ['现在几秒']);
      await x.press('kind.edit', { kind: '需求', drop: '客户' });
    },
  },
  'kind.drop_field': { ...onlyTalk, now, ready: (x) => withFields(x) },
  'kind.add': {
    ready: withRoles,
    press: async (x) => ({ url: '/item-kinds', body: specOf(x) }),
    now,
  },
  'kind.edit': {
    ready: withKinds,
    async press(x) {
      const k = await kindOf(x);
      const body = { ...specOf(x, k), base_version_no: k.version_no };
      return { method: 'PUT', url: `/item-kinds/${k.kind}`, body };
    },
    now,
  },
  'kind.switch': {
    async ready(x) {
      await withKinds(x);
      await x.press('kind.switch', { kind: '需求', on: false });
    },
    async press(x) {
      const { kind } = await kindOf(x);
      return { method: 'PUT', url: `/item-kinds/${kind}/on`, body: { on: x.args.on } };
    },
    now,
  },
  'kind.delete': {
    ready: withKinds,
    async press(x) {
      return { method: 'DELETE', url: `/item-kinds/${(await kindOf(x)).kind}` };
    },
    now,
  },
  'kind.revert': {
    ready: withKinds,
    async press(x) {
      const k = await kindOf(x);
      const version_no = x.args.version_no ?? k.version_no - 1;
      return { url: `/item-kinds/${k.kind}/revert`, body: { version_no } };
    },
    now,
  },
};
