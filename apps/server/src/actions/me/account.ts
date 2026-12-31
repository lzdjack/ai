// 我的账号（docs/10 §6.2）：界面语言和主题、AI 替自己做事的范围、登录密码。都是本人自己的，不看权限。
import {
  AI_CAPABILITIES,
  ChangePasswordRequest,
  UpdatePreferencesRequest,
  type AiCapability,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { guardOf } from '../../ai/guard.ts';
import type { Tx } from '../../db/client.ts';
import { keeping } from '../../repo/own-repo.ts';
import {
  preferencesOf,
  provePassword,
  setPassword,
  setPreferences,
} from '../../service/account-service.ts';
import { myReach, setMyReach, type MyReach } from '../../service/ai-guard-service.ts';
import { ApiFailure } from '../../service/errors.ts';
import { tr } from '../../service/i18n.ts';
import { namedIn } from '../../service/named.ts';
import { themesFor } from '../../service/plugin-view-service.ts';
import { defineAction, joiningOf, refusalFrom } from '../define.ts';
import { changedNames, changes, onOff, row, said, type Change } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { undoOwn } from '../undo.ts';

const closed = { additionalProperties: false };
const mine = { page: 'account', permission: null, on: SPACE, ref: null } as const;
const P = UpdatePreferencesRequest.properties;

const THEME_ID = new RegExp('^[a-z0-9-]{1,64}/[a-z0-9-]{1,64}$');
const themes = async (tx: Tx, userId: string) =>
  (await themesFor(tx, userId)).map((x) => ({ id: `${x.module_id}/${x.id}`, name: x.name }));

/** 人说的是主题的名字，页面给的是编号；默认的那个没有编号 */
async function themeSaid(
  tx: Tx,
  userId: string,
  theme: string | null | undefined,
): Promise<string | null | undefined> {
  if (!theme || THEME_ID.test(theme)) return theme;
  const standard = { id: '', name: tr('ac.skin.default') };
  return namedIn([standard, ...(await themes(tx, userId))], theme, 'account.theme').id || null;
}

async function preferences(tx: Tx, userId: string, a: UpdatePreferencesRequest) {
  const now = await preferencesOf(tx, userId);
  const theme = await themeSaid(tx, userId, a.theme_id);
  const known = await themes(tx, userId);
  const skin = (id: string | null) =>
    id === null ? tr('ac.skin.default') : (known.find((x) => x.id === id)?.name ?? id);
  const edits: Change[] = [];
  if (a.locale && a.locale !== now.locale)
    edits.push([tr('ai.card.f.language'), tr(`ac.lang.${now.locale}`), tr(`ac.lang.${a.locale}`)]);
  if (theme !== undefined && theme !== now.themeId)
    edits.push([tr('ac.skin'), skin(now.themeId), skin(theme)]);
  // 只说改了，不说写的是什么
  if (a.ai_instructions !== undefined) edits.push([tr('ac.persona'), '', '']);
  return { edits, to: theme === undefined ? a : { ...a, theme_id: theme } };
}

export const changePreferences = defineAction({
  ...mine,
  id: 'me.preferences',
  description: '改自己看到的界面语言和主题，电脑、手机一起变。只影响本人；只改人说到的那几项。',
  use_when: '人说界面换成英文、跟着系统走，或者换一个主题。',
  not_for: '改 AI 用什么语言回答、怎么说话；换亮色暗色（只记在那台设备上）；改团队页面的布局。',
  examples: [
    { say: '界面换成英文', args: { locale: 'en-US' } },
    { say: '换成「高对比度」那个主题', args: { theme_id: '高对比度' } },
    { say: '语言跟着系统走，主题换回默认的', args: { locale: 'system', theme_id: null } },
  ],
  input: Type.Object(
    {
      locale: Type.Optional({
        ...P.locale,
        description: 'system 跟随系统，zh-CN 简体中文，en-US 英文',
      }),
      theme_id: Type.Optional(
        Type.Union([said('主题的名字，照人说的写；换回默认的写 null'), Type.Null()]),
      ),
      ai_instructions: P.ai_instructions,
    },
    { ...closed, minProperties: 1 },
  ),
  page_only: ['ai_instructions'],
  level: 'undoable',
  no_rev: 'own',
  check: (tx, userId, _w, a) => refusalFrom(async () => a && themeSaid(tx, userId, a.theme_id)),
  async run(tx, ctx, userId, _w, a) {
    const { edits, to } = await preferences(tx, userId, a);
    await keeping(tx, ctx, userId, 'users', () => setPreferences(tx, ctx, userId, to));
    return { what: changedNames(edits) };
  },
  undo: undoOwn,
  card: async (tx, userId, _w, a) => ({
    text: tr('ai.card.preferences'),
    fields: changes((await preferences(tx, userId, a)).edits),
  }),
});

type Reach = Partial<Record<AiCapability | 'code_host_write', boolean>>;
const onOffOf = (r: MyReach, k: keyof Reach) =>
  k === 'code_host_write' ? r.codeHostWrite : !r.off.includes(k);
async function reach(tx: Tx, userId: string, a: Reach) {
  const now = await myReach(tx, userId);
  const to: MyReach = {
    off: AI_CAPABILITIES.filter((c) => !(a[c] ?? !now.off.includes(c))),
    codeHostWrite: a.code_host_write ?? now.codeHostWrite,
  };
  const space: Record<string, unknown> = (await guardOf(tx)).capabilities;
  const edits = ([...AI_CAPABILITIES, 'code_host_write'] as const)
    .filter((k) => onOffOf(now, k) !== onOffOf(to, k))
    .map((k): Change => {
      const on = onOffOf(to, k);
      // 空间没开的，自己打开了也用不了
      const note = on && space[k] === false ? ` · ${tr('ac.ai.space_off')}` : '';
      return [tr(`ac.ai.${k}`), onOff(onOffOf(now, k)), onOff(on) + note];
    });
  return { to, edits };
}
const sw = (description: string) => Type.Optional(Type.Boolean({ description }));

export const aiReach = defineAction({
  ...mine,
  id: 'me.ai_reach',
  fix: 'change_back',
  description:
    '改 AI 同事能替本人做哪些事：打开或关掉其中几项。只对本人有效，空间没开的，自己打开了也用不了。关掉的直接不做，下一轮生效。',
  use_when: '人说不许你用他的账号发消息、别动他的代码目录，或者又允许了。',
  not_for: '改整个空间里 AI 能做什么；收回「以后都允许」的一条；改 AI 能去哪些网站。',
  examples: [
    { say: '以后别用我的账号往外发消息', args: { external_messages: false } },
    {
      say: '可以在我的代码目录里直接改着试，但别再在我电脑上跑别的',
      args: { local_direct: true, local_run: false },
    },
    { say: '你可以用我电脑上的登录去代码仓库网站写评论', args: { code_host_write: true } },
  ],
  input: Type.Object(
    {
      computer: sw('用执行器上的电脑：开浏览器复现、跑测试、看页面'),
      external_messages: sw('用本人的账号往外发消息：工单评论、群通知、邮件'),
      local_run: sw('在本人的电脑上跑，只在隔离的工作区里'),
      local_direct: sw('在本人的代码目录里直接改着试，不经过隔离工作区'),
      code_host_write: sw(
        '在本人的电脑上，用本人的登录往代码仓库网站写：发评论、改合并请求、在网页上改代码',
      ),
    },
    { ...closed, minProperties: 1 },
  ),
  level: 'confirm',
  no_rev: 'own',
  check: async () => null,
  async run(tx, ctx, userId, _w, a) {
    const { to, edits } = await reach(tx, userId, a);
    await setMyReach(tx, ctx, userId, to);
    return { what: changedNames(edits) };
  },
  async card(tx, userId, _w, a) {
    const { edits } = await reach(tx, userId, a);
    return {
      text: tr('ai.card.ai_reach'),
      fields: [
        ...changes(edits),
        ...(a.code_host_write ? [row('note', tr('ai.card.ai_reach.write'))] : []),
      ],
    };
  },
});

const W = ChangePasswordRequest.properties;
export const changeMyPassword = defineAction({
  ...mine,
  id: 'me.password',
  fix: 'again',
  description:
    '改本人登录云匠的密码。你什么都不用填，现在的密码和新密码由人在打开的表单里自己填；改完以后别的设备要重新登录。',
  use_when: '人说要改自己登录云匠的密码。',
  not_for: '改环境账号的密码；换自己在代码平台上的令牌；帮同事重设密码。',
  examples: [
    { say: '我要改登录密码', args: {} },
    { say: '我的云匠密码太简单了，帮我换一个', args: {} },
  ],
  input: Type.Object(
    {
      current_password: Type.Optional(W.current_password),
      password: Type.Optional(W.password),
    },
    closed,
  ),
  by_person: ['current_password', 'password'],
  level: 'person',
  check: async () => null,
  repeat: 'safe',
  async prepare(host, who, _w, { current_password, password }) {
    if (!current_password || !password) throw new ApiFailure(400, 'account.password_required');
    return provePassword(host.db, joiningOf(host), who.userId, { current_password, password });
  },
  async run(tx, _ctx, userId, _w, _a, { prepared }) {
    await setPassword(tx, userId, prepared);
    return {};
  },
  form: async () => ({}),
  card: async () => ({
    text: tr('ai.card.password'),
    fields: [row('note', tr('ai.card.password.others'))],
  }),
});
