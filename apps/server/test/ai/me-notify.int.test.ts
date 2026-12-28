// 通知：过一遍共用的检查；别人的标不了、改不到；第二次改完再撤回，回到第一次改完的样子；后来又改过的不撤。
import { expect, it } from 'vitest';
import type { NotifySettingsView } from '@cloudcraft/core-protocol';
import { notifySettings, readNotice, testNotice } from '../../src/actions/me/notify.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([readNotice, testNotice, notifySettings]);

it('只管自己的：别人的通知标不了，别人的设置不受影响；锁着的那类关不掉，叫错名字的说有哪些', async () => {
  const b = bench();
  const s = await b.demoSpace(readNotice);
  const title = '商城的单修好了';
  expect(await b.talk(s, s.viewer, readNotice, { notice: title })).toBe(
    'notification.named_not_found',
  );
  const other = await b.call(s, s.viewer, 'POST', `/notifications/${s.picked.get(title)}/read`);
  expect(b.refusal(other)).toBe('notification.not_found');

  const mine = async (who: string) =>
    (await b.call(s, who, 'GET', '/notify-settings')).body as NotifySettingsView;
  const was = await mine(s.userId);
  expect(await b.talk(s, s.viewer, notifySettings, { dnd_enabled: true })).toBeNull();
  expect((await mine(s.viewer)).dnd_enabled).toBe(true);
  expect(await mine(s.userId)).toEqual(was);

  const set = (args: object) => b.talk(s, s.userId, notifySettings, args as never);
  const locked = was.kinds.find((k) => k.locked)!;
  expect(await set({ kinds: [{ key: locked.key, mobile: false }] })).toBe('notify.kind_locked');
  expect(await set({ kinds: [{ key: '天气', mobile: false }] })).toBe('notify.kind_not_found');
  expect(await set({ timezone: '火星' })).toBe('notify.bad_timezone');
  expect(await mine(s.userId)).toEqual(was);

  expect(await set({ digest_hour: 9 })).toBeNull();
  expect(await set({ digest_hour: 10 })).toBeNull();
  const runs = (await b.runs(s)).slice(-2);
  expect(await b.undo(s, s.userId, runs[0]!.id)).toBe('action.changed_since');
  expect(await b.undo(s, s.userId, runs[1]!.id)).toBeNull();
  expect((await mine(s.userId)).digest_hour).toBe(9);
  expect(await b.undo(s, s.userId, runs[0]!.id)).toBeNull();
  expect(await mine(s.userId)).toEqual(was);
}, 60_000);
