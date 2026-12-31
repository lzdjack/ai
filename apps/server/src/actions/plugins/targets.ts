// 「插件市场」里操作的对象：市场上看得到的插件、装上的插件、自己空间做的插件、外部市场。页面给编号，人和 AI 说的是名字；
// 重名的在后面写上从哪来、哪一版。
import {
  configFields,
  type InstallPolicy,
  type PluginManifest,
  type PluginSettingField,
} from '@cloudcraft/core-protocol';
import { asc, eq, inArray, isNull } from 'drizzle-orm';
import type { ActorCtx, Tx } from '../../db/client.ts';
import { orgUnits, pluginMarkets, roles, users } from '../../db/schema/index.ts';
import { ApiFailure } from '../../service/errors.ts';
import { gate, permissionsOf } from '../../service/iam-service.ts';
import { tr } from '../../service/i18n.ts';
import { lockModules } from '../../service/module-keys.ts';
import { pluginsSeen, type ModuleSettings, type PluginSeen } from '../../service/module-service.ts';
import { namedIn } from '../../service/named.ts';
import type { ActionHost, TargetKind } from '../define.ts';
import { roleName } from '../members/targets.ts';
import { ACTING_USER, ID, idOf, list, said } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { rehearse } from '../undo.ts';

export const PluginRef = said('哪个插件，用人说的名字；人没说就先问');

export type Plugin = PluginSeen & { projectId: null };

const acting = async (tx: Tx) => (await tx.execute<{ id: string }>(ACTING_USER)).rows[0]!.id;

const from = (p: PluginSeen) =>
  tr(`mk.group.${p.origin}`, p.origin === 'market' ? { name: p.market ?? '' } : undefined);
export const versionOf = (p: PluginSeen) =>
  tr('ai.card.plugin.version', { v: p.shown.version, from: from(p) });

/** 重名的后面写上从哪来、哪一版，问人的时候分得清 */
const candidates = (all: PluginSeen[]) =>
  all.map((p) => ({
    id: p.moduleId,
    name: all.filter((x) => x.name === p.name).length > 1 ? `${p.name}（${versionOf(p)}）` : p.name,
  }));

/** `first`：同样的名字先在这些里找，没有再看别的——别的做不了，由做事的代码说原因 */
const plugin = (first: (p: PluginSeen) => boolean): TargetKind<Plugin> => ({
  type: 'plugin',
  async find(tx, ref, lock) {
    // 装、停、升级、保存都排在同一把锁后面，看到的就是要改的
    if (lock) await lockModules(tx, { workspaceId: (await SPACE.find(tx, '', false)).id });
    const me = await acting(tx);
    const [given] = await pluginsSeen(tx, me, ref);
    if (given) return { ...given, projectId: null };
    const all = await pluginsSeen(tx, me);
    const some = all.filter(first);
    const want = ref.trim().toLowerCase();
    const pool = some.some((p) => p.name.toLowerCase().includes(want)) ? some : all;
    const { id } = namedIn(candidates(pool), ref, 'plugin.named');
    return { ...pool.find((p) => p.moduleId === id)!, projectId: null };
  },
});

export const installed = (p: PluginSeen) => p.state === 'enabled' || p.state === 'disabled';
export const OFFERED = plugin((p) => !installed(p));
export const INSTALLED = plugin(installed);
export const OWN = plugin((p) => !!p.custom);

export const notInstalled = (p: PluginSeen) =>
  installed(p) ? null : { status: 409, code: 'module.not_installed' };

type Market = typeof pluginMarkets.$inferSelect & { projectId: null };
const IMPORT = 'core:plugins:import';
export const MARKET: TargetKind<Market> = {
  type: 'plugin_market',
  async find(tx, ref, lock) {
    // 管不了外部市场的人，不告诉他有哪些
    if (!gate(await permissionsOf(tx, await acting(tx)), IMPORT).allowed)
      throw new ApiFailure(403, 'auth.forbidden', { permission: IMPORT });
    const all = await tx
      .select()
      .from(pluginMarkets)
      .where(isNull(pluginMarkets.deletedAt))
      .orderBy(asc(pluginMarkets.name));
    const id = await idOf(ref, 'market', async () => {
      const at = all.filter((m) => m.url === ref.trim());
      return (at.length ? at : all).map((m) => ({
        id: m.id,
        name: at.length ? ref : m.name,
      }));
    });
    const m = all.find((x) => x.id === id);
    if (!m) throw new ApiFailure(404, 'market.not_found');
    if (lock)
      await tx
        .select({ id: pluginMarkets.id })
        .from(pluginMarkets)
        .where(eq(pluginMarkets.id, id))
        .for('update');
    return { ...m, projectId: null };
  },
};

/** 插件服务的几个上限；不传用推荐默认值 */
export const settingsOf = (host: ActionHost): ModuleSettings => host.modules ?? {};

/**
 * AI 送来的，出卡前先照着做一遍再退回去：做不成的现在就说原因，不拿去问人；能做成的，`fn` 看做完是什么样，写到卡上。写在
 * `card` 里，人自己在页面上点的不用多做一遍。
 */
export async function tryOut<T>(
  tx: Tx,
  userId: string,
  fn: (tx: Tx, ctx: ActorCtx) => Promise<T>,
): Promise<T> {
  const { id } = await SPACE.find(tx, '', false);
  const ctx: ActorCtx = { workspaceId: id, actorUserId: userId, clientSource: 'ai' };
  return rehearse(tx, (sp) => fn(sp, ctx));
}

/** 插件的设置有哪几项 */
export const fieldsOf = (m: PluginManifest) => configFields(m.contributes?.configuration);

/** 说的是设置项的名字，换成插件自己的键；认不出的照原样，由保存的代码说没有这一项 */
export const byKey = <T>(
  all: readonly { key: string; title: string }[],
  given: Record<string, T>,
): Record<string, T> =>
  Object.fromEntries(
    Object.entries(given).map(([k, v]) => [
      all.some((f) => f.key === k) ? k : (all.find((f) => f.title === k)?.key ?? k),
      v,
    ]),
  );

/** 密钥只能由人自己填、自己清，AI 说的不收 */
export function assertPlain(fields: PluginSettingField[], values: Record<string, unknown>) {
  const secret = fields.filter(
    (f) => f.secret && ![undefined, ''].includes(values[f.key] as string),
  );
  if (secret.length)
    throw new ApiFailure(409, 'plugin_settings.secret_by_person', {
      names: list(secret.map((f) => f.title)),
    });
}

/** 谁能用上，写成一句话；点名的部门、角色后来删掉的不写 */
export async function policySaid(tx: Tx, p: InstallPolicy): Promise<string> {
  const named = p.role_ids.length
    ? await tx
        .select({ key: roles.key, name: roles.name })
        .from(roles)
        .where(inArray(roles.id, p.role_ids))
        .orderBy(asc(roles.key))
    : [];
  const names = [...named.map(roleName), ...(await unitNames(tx, p.department_ids))];
  return names.length
    ? tr(`mk.policy.${p.mode}_some`, { names: list(names) })
    : tr(`mk.policy.${p.mode}_all`);
}

export const unitNames = async (tx: Tx, ids: string[]) =>
  ids.length
    ? (
        await tx
          .select({ name: orgUnits.name })
          .from(orgUnits)
          .where(inArray(orgUnits.id, ids))
          .orderBy(asc(orgUnits.name))
      ).map((x) => x.name)
    : [];
export const userNames = async (tx: Tx, ids: string[]) =>
  ids.length
    ? (
        await tx
          .select({ name: users.displayName })
          .from(users)
          .where(inArray(users.id, ids))
          .orderBy(asc(users.displayName))
      ).map((x) => x.name)
    : [];

/** 编号直接用，名字去找 */
export async function idsOf(
  tx: Tx,
  kind: { find(tx: Tx, ref: string, lock: boolean): Promise<{ id: string }> },
  refs: readonly string[],
): Promise<string[]> {
  const out = new Set<string>();
  for (const ref of refs) out.add(ID.test(ref) ? ref : (await kind.find(tx, ref, false)).id);
  return [...out];
}
