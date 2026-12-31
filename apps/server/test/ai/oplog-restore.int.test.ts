// 恢复操作记录里的一条：过一遍共用的检查；连接器这类要在电脑上点确认；说得不清楚的说有哪几条；恢复过的不能再恢复。
import type { OpLogList, RestorePreview } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { restoreRecord } from '../../src/actions/oplog/restore.ts';
import { withWorkspaceTx } from '../../src/db/client.ts';
import { triggers } from '../../src/db/schema/index.ts';
import { softDelete } from '../../src/db/write.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([restoreRecord]);

it('采集规则这类：手机上点的、别的程序点的都不行，电脑上点的才恢复', async () => {
  const b = bench();
  const s = await b.demoSpace(restoreRecord);
  const rule = s.picked.get('不分项目')!;
  await withWorkspaceTx(b.db, s, (tx, ctx) => softDelete(tx, ctx, triggers, rule));
  const { rows } = await b.su.query<{ id: string; at: Date }>(
    "select id, created_at as at from events where entity_id = $1 and action_kind = 'soft_delete'",
    [rule],
  );
  // 卡上写的时间按本人的时区：这里比世界时间早 14 小时
  await b.su.query("update users set timezone = 'Pacific/Kiritimati' where id = $1", [s.userId]);
  const local = new Date(rows[0]!.at.getTime() + 14 * 3_600_000).toISOString();
  const args = { record: rows[0]!.id };
  const shown: string[] = [];
  const by = (from: 'mobile' | 'pc') =>
    b.talk(s, s.userId, restoreRecord, args, {
      unasked: { by: from, card: async (c) => void shown.push(c.text) },
    });
  expect(await by('mobile')).toBe('oplog.ai_forbidden');
  const { key } = await b.newKey(s, s.userId);
  expect((await b.sdk(key, restoreRecord, args)).refused).toBe('oplog.ai_forbidden');
  expect(await by('pc')).toBeNull();
  expect(shown.at(-1)).toContain(local.slice(0, 16).replace('T', ' '));
  expect(await by('pc')).toBe('oplog.not_restorable');
}, 60_000);

it('名字对得上不止一条就说有哪几条；没有的说最近有哪些；页面上看完又变了的要重看', async () => {
  const b = bench();
  const s = await b.demoSpace(restoreRecord);
  const say = (record: string) => b.talk(s, s.userId, restoreRecord, { record });
  expect(await say('修改')).toBe('oplog.named_ambiguous');
  expect(await say('火星基地')).toBe('oplog.named_not_found');

  const at = `/operation-logs/${s.picked.get('预发环境')}`;
  const seen = (await b.call(s, s.userId, 'GET', `${at}/restore-preview`)).body as RestorePreview;
  const restore = (state_digest: string, key?: string) =>
    b.call(s, s.userId, 'POST', `${at}/restore`, { body: { state_digest }, ...(key && { key }) });
  expect(b.refusal(await restore(seen.state_digest))).toBe('oplog.idempotency_key_required');
  expect(b.refusal(await restore('0'.repeat(64), 'a'))).toBe('oplog.state_stale');
  const done = await restore(seen.state_digest, 'b');
  expect(done.status).toBe(200);
  expect((await restore(seen.state_digest, 'b')).body).toEqual(done.body);
  expect(b.refusal(await restore(seen.state_digest, 'c'))).toBe('oplog.already_reverted');
  const { items } = (await b.call(s, s.userId, 'GET', '/operation-logs')).body as OpLogList;
  expect(items.filter((x) => x.restorable && x.id === s.picked.get('预发环境'))).toEqual([]);
}, 60_000);
