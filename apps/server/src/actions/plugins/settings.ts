// 插件自己的设置：普通的能直接改、能撤回；密钥由 AI 打开表单，人自己填。做事的代码在 service/plugin-settings-service.ts。
import { SavePluginSettingsRequest, type PluginSettingScope } from '@cloudcraft/core-protocol';
import { onTopOf } from '../../db/write.ts';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import {
  assertMaySet,
  saveSettingsIn,
  settingsAt,
  toSeal,
} from '../../service/plugin-settings-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { changes, list, PROJECT, row, said, undoOf, type Change } from '../settings/targets.ts';
import {
  assertPlain,
  byKey,
  fieldsOf,
  INSTALLED,
  notInstalled,
  PluginRef,
  type Plugin,
} from './targets.ts';

const S = SavePluginSettingsRequest.properties;
const where = {
  scope: Type.Optional({
    ...S.scope,
    description:
      'workspace 整个空间，project 某个项目，user 说话的人自己；人没说就不写，按这一项本来填在哪',
  }),
  project: Type.Optional(said('哪个项目的，用人说的名字；填在项目上的设置才要')),
};
const closed = { additionalProperties: false };
const same = { page: 'plugins', permission: null, on: INSTALLED, ref: 'plugin' } as const;

/** 停用着的改不了，和保存的代码一样 */
const notRunning = (p: Plugin) =>
  notInstalled(p) ?? (p.state === 'enabled' ? null : { status: 403, code: 'module.disabled' });

/** 填在哪：没说的，看要改的这几项本来填在哪 */
async function levelOf(
  tx: Tx,
  a: { scope?: PluginSettingScope; project?: string },
  fields: { scope: PluginSettingScope }[],
) {
  const scopes = new Set(fields.map((f) => f.scope));
  const scope = a.scope ?? (scopes.size === 1 ? [...scopes][0]! : 'workspace');
  const project = a.project ? await PROJECT.find(tx, a.project, false) : null;
  if ((scope === 'project') !== !!project)
    throw new ApiFailure(400, 'plugin_settings.level_invalid');
  return { scope, project, ...(project ? { project_id: project.id } : {}) };
}
const placeSaid = (x: Awaited<ReturnType<typeof levelOf>>) =>
  x.project?.name ?? tr(`ai.card.plugin.at_${x.scope}`);

const plain = async (
  tx: Tx,
  p: Plugin,
  a: { scope?: PluginSettingScope; project?: string; values: Record<string, unknown> },
) => {
  const fields = fieldsOf(p.shown);
  const values = byKey(fields, a.values) as SavePluginSettingsRequest['values'];
  assertPlain(fields, values);
  const touched = fields.filter((f) => f.key in values);
  return { values, touched, level: await levelOf(tx, a, touched) };
};

export const settings = defineAction({
  ...same,
  id: 'plugins.settings',
  description:
    '改一个插件自己的设置：整个空间的、某个项目的，或者说话的人自己的。密钥和密码改不了，那要人自己填。',
  use_when: '人说把某个插件的某项设置改成什么、清空某项设置。',
  not_for: '填插件的密钥、令牌；改谁能用上；改由谁运行；改云匠自己的设置。',
  examples: [
    {
      say: '客户回访的「回访间隔」改成 3',
      args: { plugin: '客户回访', values: { 回访间隔: 3 } },
    },
    {
      say: '把客户回访的「回访间隔」清掉，用默认的',
      args: { plugin: '客户回访', values: { 回访间隔: null } },
    },
    {
      say: '客户回访里「回访间隔」设成 7 天',
      args: { plugin: '客户回访', values: { 回访间隔: 7 } },
    },
  ],
  input: Type.Object(
    {
      plugin: PluginRef,
      ...where,
      values: { ...S.values, description: '{ 设置项的名字: 新的值 }；null 是清掉' },
      was: S.was,
    },
    closed,
  ),
  page_only: ['was'],
  level: 'undoable',
  check: async (tx, userId, p, a) =>
    notRunning(p) ??
    (a &&
      (await refusalFrom(async () => {
        await assertMaySet(tx, userId, (await plain(tx, p, a)).level);
      }))),
  async run(tx, ctx, userId, p, a) {
    const { values: said, touched, level } = await plain(tx, p, a);
    const { scope, project_id } = level;
    const values = a.was
      ? await onTopOf(
          tx,
          ctx,
          {
            type: 'plugins',
            id: p.id,
            names: Object.fromEntries(fieldsOf(p.shown).map((f) => [f.key, f.title])),
          },
          a.was,
          await settingsAt(tx, userId, p.moduleId, level),
          said,
        )
      : said;
    await saveSettingsIn(tx, ctx, {}, userId, p.moduleId, { scope, project_id, values });
    return { name: p.name, module_id: p.moduleId, fields: list(touched.map((f) => f.title)) };
  },
  undo: undoOf('module_configs'),
  async card(tx, userId, p, a) {
    const { values, touched, level } = await plain(tx, p, a);
    const now = await settingsAt(tx, userId, p.moduleId, level);
    const text = (v: unknown) =>
      v === undefined || v === null || v === ''
        ? tr('ai.card.none')
        : typeof v === 'boolean'
          ? tr(v ? 'ai.card.on' : 'ai.card.off')
          : String(v);
    return {
      text: tr('ai.card.plugin.settings', { name: p.name }),
      fields: [
        row('scope', placeSaid(level)),
        ...changes(
          touched
            .map((f): Change => [f.title, text(now[f.key]), text(values[f.key])])
            .filter(([, was, is]) => was !== is),
        ),
      ],
    };
  },
});

export const fillSecret = defineAction({
  ...same,
  id: 'plugins.fill_secret',
  fix: 'again',
  description:
    '给一个装着的插件填密钥、令牌这类设置。你只找到是哪个插件，打开它的设置表单，内容由人自己填。',
  use_when: '人说要填、要换某个插件的密钥或令牌；或者插件装好了，还差密钥没填。',
  not_for: '改插件不是密钥的设置；填连接器的令牌；填环境账号的密码。',
  examples: [
    { say: '客户回访的密钥我来填', args: { plugin: '客户回访' } },
    { say: '客户回访的令牌过期了，换一个', args: { plugin: '客户回访' } },
    { say: '客户回访还差一个密钥没填，打开给我', args: { plugin: '客户回访' } },
  ],
  input: Type.Object({ plugin: PluginRef, ...where, values: Type.Optional(S.values) }, closed),
  by_person: ['values'],
  level: 'person',
  check: async (tx, userId, p, a) =>
    notRunning(p) ??
    (await refusalFrom(async () => {
      const secret = fieldsOf(p.shown).filter((f) => f.secret);
      if (!secret.length) throw new ApiFailure(409, 'plugin_settings.no_secret', { name: p.name });
      if (a) await assertMaySet(tx, userId, await secretLevel(tx, p, a));
    })),
  repeat: 'safe',
  prepare: async (host, who, p, a) =>
    host.vault.setting(who, 'seal', toSeal(fieldsOf(p.shown), a.values)),
  async run(tx, ctx, userId, p, a, { prepared }) {
    const { scope, project_id } = await secretLevel(tx, p, a);
    const values = a.values ?? {};
    await saveSettingsIn(tx, ctx, prepared, userId, p.moduleId, { scope, project_id, values });
    return { name: p.name, module_id: p.moduleId };
  },
  async form(tx, _userId, p, a) {
    const { scope, project_id } = await secretLevel(tx, p, a);
    return { module_id: p.moduleId, name: p.name, scope, project_id };
  },
  async card(tx, _userId, p, a) {
    const level = await secretLevel(tx, p, a);
    const secret = fieldsOf(p.shown).filter((f) => f.secret && f.scope === level.scope);
    return {
      text: tr('ai.card.plugin.fill_secret', { name: p.name }),
      fields: [
        row('scope', placeSaid(level)),
        row('plugin_secrets', list(secret.map((f) => f.title))),
      ],
    };
  },
});
/** 没说填在哪的，先看必填的密钥填在哪 */
const secretLevel = (tx: Tx, p: Plugin, a: { scope?: PluginSettingScope; project?: string }) => {
  const secret = fieldsOf(p.shown).filter((f) => f.secret);
  const first = secret.find((f) => f.required) ?? secret[0];
  return levelOf(tx, a, first ? [first] : []);
};
