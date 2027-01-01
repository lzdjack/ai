// 事项的种类：演示空间里先有的几种，页面上的按钮怎么点。
import type { ItemKind, ItemKindList } from '@cloudcraft/core-protocol';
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
});
/** 撤回也存成新的一版，所以只比内容，不比第几版 */
const now = `select k.kind as t, jsonb_build_object('spec', v.spec, 'off', k.off) as row from item_kinds k
  left join item_kind_versions v on v.item_kind_id = k.id and v.version_no = k.current_version_no
  where k.workspace_id = $1 and k.deleted_at is null order by k.kind`;

export const KIND_STAGES: Record<string, Stage> = {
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
