// 邀请、重置密码：AI 只准备表单；链接和口令只在按钮的回答里。
import { expect, it } from 'vitest';
import { invite, resetPassword } from '../../src/actions/members/people.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([invite, resetPassword]);

it('链接和口令只在按钮的回答里：做过的记录、操作记录、给 AI 的表单里都没有', async () => {
  const b = bench();
  const s = await b.demoSpace(resetPassword);
  const made = await b.call(s, s.userId, 'POST', '/invitations', { body: { role_key: 'member' } });
  const { token, short_code, link } = made.body as Record<string, string>;
  const reset = await b.call(s, s.userId, 'POST', `/members/${s.picked.get('周宁')}/reset-link`);
  const secret = (reset.body as { url: string }).url.split('/').at(-1)!;
  expect(link).toContain(token);
  expect(secret.length).toBeGreaterThan(30);
  const { rows } = await b.su.query<{ all: string }>(
    `select (select string_agg(r::text, '') from action_runs r where workspace_id = $1) ||
            (select string_agg(e::text, '') from events e where workspace_id = $1) as all`,
    [s.workspaceId],
  );
  expect(rows[0]!.all).toContain('members.reset_link');
  for (const x of [token!, short_code!, secret]) expect(rows[0]!.all).not.toContain(x);
}, 60_000);

it('不能给自己重置，也不能邀请成所有者，都不出表单', async () => {
  const b = bench();
  const s = await b.demoSpace(resetPassword);
  expect(await b.talk(s, s.userId, resetPassword, { member: '我' })).toBe('member.self_reset');
  expect(await b.talk(s, s.userId, invite, { role: '所有者' })).toBe('invitation.role_too_high');
  expect(await b.forms(s)).toEqual([]);
}, 60_000);
