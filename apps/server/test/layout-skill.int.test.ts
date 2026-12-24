// 「搭界面」照哪份 Skill（docs/06 §16.19「可搭界面」）：空间里最近发布的团队版，没有才用内置版。
// 按发布时间排，不按版本什么时候写的：先建后发布、重新发布旧版、撤回、软删和恢复、同一时间发布都要选对且稳定。
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { skills } from '../src/db/schema/index.ts';
import { restore, softDelete } from '../src/db/write.ts';
import { activeLayoutSkill } from '../src/repo/layout-repo.ts';
import {
  addSkillVersion,
  createSkill,
  rolloutSkill,
  saveSkillDraft,
  skillDetail,
  workspaceSkillList,
} from '../src/service/skill-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let S: Space;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl);
  su = new pg.Pool({ connectionString: t.superUrl, max: 2 });
});
beforeEach(async () => {
  S = await seedSpace(db, `layout-skill-${++n}`);
});
afterAll(async () => {
  await db?.close();
  await su?.end();
  await t?.drop();
});

const make = (name: string, draft = true) =>
  createSkill(db, S.userId, S.workspaceId, {
    name,
    kind: 'layout',
    body: `${name} 第一版`,
    load_mode: 'on_demand',
    draft,
  });
const detail = (id: string) => skillDetail(db, S.userId, S.workspaceId, id);
const publish = async (id: string, more: { publish_draft?: boolean; version_id?: string } = {}) =>
  rolloutSkill(db, S.userId, S.workspaceId, id, {
    rev: (await detail(id)).rev,
    projects: [],
    ...more,
  });
const picked = () => withWorkspaceTx(db, S, (tx) => activeLayoutSkill(tx));

it('先建后发布的那份算最近发布；没发布过团队版就用内置版', async () => {
  await workspaceSkillList(db, S.userId, S.workspaceId, async () => []);
  const builtin = await picked();
  const early = await make('先建的');
  const late = await make('后建的');
  // 草稿不参与
  expect((await picked())?.skillId).toBe(builtin?.skillId);
  await publish(late.id);
  expect((await picked())?.skillId).toBe(late.id);
  await publish(early.id);
  expect(await picked()).toMatchObject({ skillId: early.id, body: '先建的 第一版' });
});

it('再发布、直接加版本都算发布；存草稿、给没发布的加版本不算', async () => {
  const a = await make('甲', false);
  const b = await make('乙', false);
  const c = await make('丙');
  expect((await picked())?.skillId).toBe(b.id);
  await saveSkillDraft(db, S.userId, S.workspaceId, a.id, {
    rev: (await detail(a.id)).rev,
    name: '甲',
    kind: 'layout',
    description: '',
    body: '甲 第二版',
  });
  await addSkillVersion(db, S.userId, S.workspaceId, c.id, { body: '丙 第二版' });
  expect((await picked())?.skillId).toBe(b.id);
  await publish(a.id, { publish_draft: true });
  expect(await picked()).toMatchObject({ skillId: a.id, skillVersionNo: 2, body: '甲 第二版' });
  await addSkillVersion(db, S.userId, S.workspaceId, b.id, { body: '乙 第二版' });
  expect(await picked()).toMatchObject({ skillId: b.id, skillVersionNo: 2, body: '乙 第二版' });
});

it('重新发布旧版：用旧版正文，页面上写的版本就是实际在用的', async () => {
  const a = await make('甲', false);
  const two = await addSkillVersion(db, S.userId, S.workspaceId, a.id, { body: '甲 第二版' });
  await make('乙', false);
  const old = two.versions.find((v) => v.version_no === 1)!;
  const done = await publish(a.id, { version_id: old.id });
  expect(done.latest).toMatchObject({ version_no: 3, body: '甲 第一版' });
  expect(await picked()).toMatchObject({ skillId: a.id, skillVersionNo: 3, body: '甲 第一版' });
  const list = await workspaceSkillList(db, S.userId, S.workspaceId, async () => []);
  expect(list.items.find((x) => x.id === a.id)?.latest.version_no).toBe(3);
  // 重发最新版不多出一版
  expect((await publish(a.id, { version_id: done.latest.id })).latest.version_no).toBe(3);
});

it('撤回、软删的不选，回到上一份；恢复不改发布时间，重新发布才算最近', async () => {
  const a = await make('甲', false);
  const b = await make('乙', false);
  await su.query("update skills set status='draft' where id=$1", [b.id]);
  expect((await picked())?.skillId).toBe(a.id);
  await publish(b.id);
  expect((await picked())?.skillId).toBe(b.id);
  await withWorkspaceTx(db, S, (tx, ctx) => softDelete(tx, ctx, skills, b.id));
  expect((await picked())?.skillId).toBe(a.id);
  await withWorkspaceTx(db, S, (tx, ctx) => restore(tx, ctx, skills, b.id));
  expect((await picked())?.skillId).toBe(b.id);
  await withWorkspaceTx(db, S, (tx, ctx) => softDelete(tx, ctx, skills, b.id));
  await publish(a.id);
  await withWorkspaceTx(db, S, (tx, ctx) => restore(tx, ctx, skills, b.id));
  expect((await picked())?.skillId).toBe(a.id);
});

it('同一时间发布的，每次都选同一份，且是它的最新版', async () => {
  const a = await make('甲', false);
  const b = await make('乙', false);
  await addSkillVersion(db, S.userId, S.workspaceId, a.id, { body: '甲 第二版' });
  await addSkillVersion(db, S.userId, S.workspaceId, b.id, { body: '乙 第二版' });
  await addSkillVersion(db, S.userId, S.workspaceId, b.id, { body: '乙 第三版' });
  await su.query('update skills set published_at=now() where id = any($1)', [[a.id, b.id]]);
  const first = [a.id, b.id].sort()[0];
  const want = { skillId: first, skillVersionNo: first === a.id ? 2 : 3 };
  expect(await picked()).toMatchObject(want);
  // 改了行的物理顺序也一样
  await su.query('update skills set rev=rev+1 where id=$1', [first]);
  expect(await picked()).toMatchObject(want);
});
