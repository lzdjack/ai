// 操作记录里的「来源」（docs/06 §2.8、docs/10 §2.5）：在手机上登录的记成手机，在电脑上登录的记成电脑端；请求里另外说
// 自己是谁不算。
import { CLIENT_HEADER, type AiSettingsView, type OpLogList } from '@cloudcraft/core-protocol';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Pool;
let A: Space;
let B: Space;
let app: ReturnType<typeof buildApp>;
const { settings } = testAccounts();

async function call<T>(s: Space, phone: boolean, method: string, url: string, payload?: unknown) {
  const res = await app.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: {
      authorization: `Bearer ${signAccessToken(settings, s.userId, Date.now(), phone ? 'mobile' : 'pc')}`,
      // 说的和登录时的相反
      [CLIENT_HEADER]: phone ? 'pc' : 'mobile',
    },
  });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
}
const base = (s: Space) => `/v1/workspaces/${s.workspaceId}`;
/** 改一次全局提示词：带请求正文的写操作 */
async function setPrompt(s: Space, phone: boolean, prompt: string) {
  const { rev } = await call<AiSettingsView>(s, phone, 'GET', `${base(s)}/ai-settings`);
  await call(s, phone, 'PATCH', `${base(s)}/ai-settings`, { rev, prompt });
}
const sourcesOf = async (s: Space) =>
  (
    await su.query<{ client_source: string }>(
      `select client_source from events
        where workspace_id = $1 and entity_type = 'ai_settings' and action_kind = 'update' order by seq`,
      [s.workspaceId],
    )
  ).rows.map((r) => r.client_source);

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Pool({ connectionString: t.superUrl, max: 1 });
  A = await seedSpace(db, 'srca');
  B = await seedSpace(db, 'srcb');
  app = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources: testSources(),
  });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await db?.close();
  await su?.end();
  await t?.drop();
});

it('手机上做的记成手机，电脑上做的记成电脑端，请求头冒充不了；按来源筛得出来', async () => {
  await setPrompt(A, true, '在手机上改的');
  await setPrompt(A, false, '在电脑上改的');
  for (const source of ['mobile_ui', 'pc_ui']) {
    const log = await call<OpLogList>(
      A,
      false,
      'GET',
      `${base(A)}/operation-logs?client_source=${source}`,
    );
    // 第一次改还多一条新建
    const mine = log.items.filter((i) => i.entity_type === 'ai_settings' && i.action === 'update');
    expect(mine.map((i) => i.client_source)).toEqual([source]);
  }
});

it('同时来的请求各记各的', async () => {
  const both = async (i: number) => {
    await Promise.all([setPrompt(A, i % 2 === 0, `甲 ${i}`), setPrompt(B, i % 2 === 1, `乙 ${i}`)]);
  };
  const before = (await sourcesOf(A)).length;
  for (let i = 0; i < 6; i++) await both(i);
  const [m, p] = ['mobile_ui', 'pc_ui'];
  expect((await sourcesOf(A)).slice(before)).toEqual([m, p, m, p, m, p]);
  expect(await sourcesOf(B)).toEqual([p, m, p, m, p, m]);
});
