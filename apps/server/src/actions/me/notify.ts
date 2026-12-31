// 通知（docs/10 §6.2）：都是本人自己的，不看权限，谁在这个空间里都能做。
import { UpdateNotifySettings, type NotifySettingsView } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { keeping } from '../../repo/own-repo.ts';
import { tr } from '../../service/i18n.ts';
import {
  ensureNotifySettings,
  kindName,
  noticeNamed,
  plannedNotify,
  readNotices,
  sendTestNotification,
  updateNotifySettings,
} from '../../service/notify-service.ts';
import { kernelConnectors } from '../../service/plugins.ts';
import { defineAction, refusalFrom, type ActionHost } from '../define.ts';
import { changedNames, changes, onOff, said, type Change } from '../settings/targets.ts';
import { SPACE } from '../space.ts';
import { undoOwn } from '../undo.ts';

const closed = { additionalProperties: false };
const regOf = (host?: ActionHost) => host?.connectors ?? kernelConnectors();

export const readNotice = defineAction({
  id: 'me.read_notices',
  fix: 'none',
  page: 'notify',
  description: '把自己的通知标成已读：一条，或者还没读的全部。通知里说的事不会因此办掉。',
  use_when: '人说通知看过了、都标成已读。',
  not_for: '办通知里说的事（审核、复测、回答）；以后不再收哪类通知；把 AI 同事的动态标成已读。',
  examples: [
    { say: '通知我都看过了，全标成已读', args: {} },
    { say: '「商城的单修好了」那条通知标成已读', args: { notice: '商城的单修好了' } },
  ],
  input: Type.Object(
    { notice: Type.Optional(said('哪一条，用通知的标题；不写就是没读的全部')) },
    closed,
  ),
  level: 'direct',
  permission: null,
  on: SPACE,
  ref: null,
  check: (tx, _userId, _w, a) => refusalFrom(async () => a?.notice && noticeNamed(tx, a.notice)),
  async run(tx, ctx, userId, _w, a) {
    const one = a.notice ? await noticeNamed(tx, a.notice) : null;
    await readNotices(tx, ctx, userId, one);
    return { what: one?.title ?? tr('ai.card.notices_all') };
  },
  async card(tx, _userId, _w, a) {
    const what = a.notice ? (await noticeNamed(tx, a.notice)).title : tr('ai.card.notices_all');
    return { text: tr('ai.card.read_notices', { what }), fields: [] };
  },
});

export const testNotice = defineAction({
  id: 'me.test_notice',
  fix: 'none',
  repeat: 'safe',
  page: 'notify',
  description: '给自己发一条测试通知，登录着的设备几秒内会弹出来，免打扰的时候也弹。',
  use_when: '人想试试自己收不收得到通知。',
  not_for: '通知别人；提醒自己以后做某件事；改通知的开关。',
  examples: [
    { say: '给我发一条测试通知', args: {} },
    { say: '帮我试一下桌面提醒弹不弹得出来', args: {} },
  ],
  input: Type.Object({}, closed),
  level: 'direct',
  permission: null,
  on: SPACE,
  ref: null,
  check: async () => null,
  async run(tx, ctx, userId) {
    await sendTestNotification(tx, ctx, userId);
    return {};
  },
  card: async () => ({ text: tr('ai.card.test_notice'), fields: [] }),
});

const minutes = (sec: number) =>
  sec === 3600
    ? tr('nt.set.burst_hour')
    : sec % 60
      ? tr('nt.set.burst_sec', { n: sec })
      : tr('nt.set.burst_min', { n: sec / 60 });
/** 改了哪几项 */
function notifyChanges(now: NotifySettingsView, after: NotifySettingsView): Change[] {
  const rows = (v: NotifySettingsView): [string, string][] => [
    [tr('nt.set.dnd'), onOff(v.dnd_enabled)],
    [tr('nt.set.dnd_start'), v.dnd_start],
    [tr('nt.set.dnd_end'), v.dnd_end],
    [tr('ai.card.f.timezone'), v.timezone],
    [tr('ai.card.digest_hour'), `${v.digest_hour}:00`],
    [tr('nt.set.burst'), minutes(v.burst_window_sec)],
    ...v.kinds.flatMap((k): [string, string][] =>
      (['desktop', 'mobile'] as const).map((at) => [
        tr('nt.set.switch', { name: kindName(k), col: tr(`nt.set.col.${at}`) }),
        onOff(k[at]),
      ]),
    ),
  ];
  const next = rows(after);
  return rows(now)
    .map(([name, was], i): Change => [name, was, next[i]![1]])
    .filter(([, was, is]) => was !== is);
}
const planned = async (tx: Tx, userId: string, a: UpdateNotifySettings, host?: ActionHost) => {
  const p = await plannedNotify(tx, regOf(host), userId, a);
  return notifyChanges(p.now, p.after);
};

export const notifySettings = defineAction({
  id: 'me.notify_settings',
  page: 'notify',
  description:
    '改自己的通知设置：哪类事提不提醒（桌面、手机分开）、免打扰时段、每天汇总的时间、短时间重复的多久合成一条。只影响本人；只改人说到的那几项。',
  use_when: '人说某类通知别再弹了、要开免打扰、改汇总的时间。',
  not_for: '改别人收到什么；关掉 AI 同事的主动检查；把通知标成已读。',
  examples: [
    { say: '新单别推到我手机上了', args: { kinds: [{ key: '接到新单', mobile: false }] } },
    {
      say: '晚上十点到早上八点别打扰我',
      args: { dnd_enabled: true, dnd_start: '22:00', dnd_end: '08:00' },
    },
    {
      say: '测试结果也推到手机上，每天汇总改成下午五点',
      args: { kinds: [{ key: '测试结果', mobile: true }], digest_hour: 17 },
    },
  ],
  input: Type.Object(
    {
      ...UpdateNotifySettings.properties,
      kinds: Type.Optional(
        Type.Array(
          Type.Object(
            {
              key: said(
                '哪类通知，用页面上的名字：接到新单、停下了 / 需要协助、待我审核、可以复测、测试结果、待原平台确认、AI 同事的定时、AI 主动检查、团队同事、补充信息请求、AI 同事等你确认，或者插件的',
              ),
              desktop: Type.Optional(Type.Boolean({ description: '电脑桌面提醒' })),
              mobile: Type.Optional(Type.Boolean({ description: '手机推送' })),
            },
            closed,
          ),
          { maxItems: 100 },
        ),
      ),
    },
    { ...closed, minProperties: 1 },
  ),
  level: 'undoable',
  no_rev: 'own',
  permission: null,
  on: SPACE,
  ref: null,
  check: (tx, userId, _w, a) => refusalFrom(async () => a && plannedNotify(tx, regOf(), userId, a)),
  async run(tx, ctx, userId, _w, a, { host }) {
    const what = changedNames(await planned(tx, userId, a, host));
    await ensureNotifySettings(tx, ctx, userId);
    await keeping(tx, ctx, userId, 'notify_settings', () =>
      updateNotifySettings(tx, ctx, regOf(host), userId, a),
    );
    return { what };
  },
  undo: undoOwn,
  async card(tx, userId, _w, a, host) {
    return {
      text: tr('ai.card.notify_settings'),
      fields: changes(await planned(tx, userId, a, host)),
    };
  },
});
